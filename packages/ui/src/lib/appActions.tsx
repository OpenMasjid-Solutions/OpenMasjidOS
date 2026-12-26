// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Everything an admin can do to an installed app, in one place: the ⋮ menu on an Apps row, the
 * app's panel and the old dashboard's cards all show this list. A confirm or a safety check
 * that differed between them would depend on which button somebody happened to press.
 */
import { Fragment, useState, useSyncExternalStore, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ExternalLink,
  Pin,
  PinOff,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  ScrollText,
  ShieldAlert,
  SquareTerminal,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { AppReviewDialog } from '../components/AppReviewDialog';
import { LazyTerminal } from '../components/LazyTerminal';
import { useWindows } from '../components/Windows';
import { Confirm } from '../console/Dialog';
import { Checkbox } from '../console/fields';
import { Menu, MenuItem, MenuRule } from '../console/Menu';
import { showToast } from '../console/Toast';
import { appUpdates, onAppUpdates, startAppUpdate } from './app-updates';
import { openApp } from './apps';
import { errorText } from './errors';
import { prefsStore, usePrefs } from './prefs';
import { trpc } from './trpc';
import type { InstalledApp, RouterOutputs } from './types';
import type { AppUpdateEnding } from './update-endings';

const TAG: Record<InstalledApp['kind'], { cls: string; key: string }> = {
  catalog: { cls: 'tag--official', key: 'tags.official' },
  community: { cls: 'tag--community', key: 'tags.community' },
  custom: { cls: 'tag--custom', key: 'tags.custom' },
};
/** Where an app came from. `cls` is the old dashboard's tag. An app's record is read from its
 *  folder as it is, so it can name a kind nobody knows. */
export const tagOf = ({ kind }: InstalledApp) => TAG[kind] ?? TAG.custom;

export type UpdateCheck = RouterOutputs['apps']['checkUpdate'];

export interface AppAction {
  id: 'open' | 'restart' | 'stop' | 'start' | 'shell' | 'logs' | 'checkUpdate' | 'pin' | 'uninstall';
  label: string;
  icon: LucideIcon;
  run: () => void;
}

type Ask =
  | { what: 'uninstall' | 'review'; app: InstalledApp; ticked: boolean }
  | { what: 'update'; app: InstalledApp; check: UpdateCheck };

interface Options {
  /** Settings, Advanced: "Enable app shells". */
  webTerminal?: boolean;
  /** Run the update that was agreed to. */
  onUpdate: (app: InstalledApp) => void;
  onLogs?: (app: InstalledApp) => void;
  onUninstalled?: (app: InstalledApp) => void;
}

export function useAppActions({ webTerminal, onUpdate, onLogs, onUninstalled }: Options) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const windows = useWindows();
  const { pinnedApps } = usePrefs();
  const start = trpc.apps.start.useMutation();
  const stop = trpc.apps.stop.useMutation();
  const restart = trpc.apps.restart.useMutation();
  const remove = trpc.apps.remove.useMutation();
  const [working, setWorking] = useState<Record<string, string>>({});
  const runs = useSyncExternalStore(onAppUpdates, appUpdates);
  const updating = (id: string) => runs[id]?.ending === null;
  // One question at a time, and a new one each time: no tick is left over from the last app.
  const [ask, setAsk] = useState<Ask | null>(null);
  const close = () => setAsk(null);

  const refresh = () => Promise.all([utils.apps.list.invalidate(), utils.cloudflare.routes.invalidate()]);

  /** Shows `doing` beside the app until the list says what came of it, and says it is done, or why it isn't. True when done. */
  async function work(app: InstalledApp, doing: string, call: () => Promise<unknown>, done?: string) {
    if (working[app.id]) return false;
    setWorking((w) => ({ ...w, [app.id]: doing }));
    try {
      await call();
      if (done) showToast(done);
      return true;
    } catch (e) {
      showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
      return false;
    } finally {
      await refresh();
      setWorking(({ [app.id]: _, ...rest }) => rest);
    }
  }

  const startNow = (app: InstalledApp, acknowledgeRisk?: true) =>
    work(app, t('common.starting'), () => start.mutateAsync({ id: app.id, acknowledgeRisk }), t('console.apps.started', { name: app.name }));

  function askUpdate(app: InstalledApp, check: UpdateCheck) {
    setAsk({ what: 'update', app, check });
  }

  async function checkForUpdate(app: InstalledApp) {
    await work(app, t('appCard.checking'), async () => {
      const check = await utils.apps.checkUpdate.fetch({ id: app.id });
      if (check.updateAvailable) askUpdate(app, check);
      else if (check.latest === null) showToast(t('console.apps.cantCheck', { name: app.name }), { tone: 'bad' });
      else showToast(t('appCard.upToDate'));
    });
  }

  function openShell(app: InstalledApp) {
    windows.open({
      title: t('settings.appShellTitle', { name: app.name }),
      dedupeKey: `shell:${app.id}`,
      wide: true,
      icon: <SquareTerminal size={15} />,
      node: <LazyTerminal wsPath={`/api/terminal/app/${encodeURIComponent(app.id)}`} />,
    });
  }

  function actionsFor(app: InstalledApp): AppAction[] {
    const held = app.review;
    const pinned = pinnedApps.includes(app.id);
    const list: (AppAction | false | undefined)[] = [
      app.running && app.openPort != null && { id: 'open', label: t('actions.open'), icon: ExternalLink, run: () => void openApp(app) },
      app.running && {
        id: 'restart',
        label: t('actions.restart'),
        icon: RotateCw,
        run: () => void work(app, t('console.apps.restarting'), () => restart.mutateAsync({ id: app.id }), t('console.apps.restarted', { name: app.name })),
      },
      app.running && {
        id: 'stop',
        label: t('actions.shutdown'),
        icon: Power,
        run: () => void work(app, t('console.apps.stopping'), () => stop.mutateAsync({ id: app.id }), t('console.apps.stopped', { name: app.name })),
      },
      // An app held after a restore never starts from a plain click: what it asks for has not
      // been agreed to. A refusal can't be, so it offers the reason and not "Start anyway".
      !app.running && {
        id: 'start',
        label: !held ? t('actions.start') : held.kind === 'refusal' ? t('appReview.whyBlocked') : t('appReview.startAnyway'),
        icon: held ? ShieldAlert : Play,
        run: () => (held ? setAsk({ what: 'review', app, ticked: false }) : void startNow(app)),
      },
      webTerminal && app.running && { id: 'shell', label: t('actions.shell'), icon: SquareTerminal, run: () => openShell(app) },
      onLogs && { id: 'logs', label: t('actions.viewLogs'), icon: ScrollText, run: () => onLogs(app) },
      app.kind === 'catalog' && { id: 'checkUpdate', label: t('appCard.checkUpdate'), icon: RefreshCw, run: () => void checkForUpdate(app) },
      {
        id: 'pin',
        label: pinned ? t('actions.unpin') : t('actions.pin'),
        icon: pinned ? PinOff : Pin,
        run: () => prefsStore.togglePin(app.id),
      },
      { id: 'uninstall', label: t('actions.uninstall'), icon: Trash2, run: () => setAsk({ what: 'uninstall', app, ticked: false }) },
    ];
    // An app the platform runs itself is never listed, but an alert's link can open its panel.
    // Removing or updating one is Settings' job, which does it in the right order.
    const settingsOnly = ['checkUpdate', 'pin', 'uninstall', 'shell'];
    return list.filter((a): a is AppAction => !!a && !(app.managed && settingsOnly.includes(a.id)));
  }

  const name = ask?.app.name ?? '';
  const moves = ask?.what === 'update' && ask.check.reason === 'channel' && ask.check.channel;
  const versions = ask?.what === 'update' ? { name, current: ask.check.current, latest: ask.check.latest } : {};

  return {
    actionsFor,
    askUpdate,
    checkForUpdate,
    /** "Restarting…" while something is being done to it. */
    workingOn: (id: string): string | undefined => working[id] ?? (updating(id) ? t('console.apps.updating') : undefined),
    /** Whether this one waits its turn. Turning an app off never waits for its update. */
    waits: (app: InstalledApp, { id }: AppAction): boolean =>
      !['open', 'logs', 'shell', 'pin'].includes(id) && (!!working[app.id] || (updating(app.id) && id !== 'stop')),
    dialogs: (
      <>
        <Confirm
          open={ask?.what === 'uninstall'}
          onClose={close}
          title={t('appCard.removeTitle', { name })}
          body={
            <>
              <p>{t('appCard.removeBody')}</p>
              <Checkbox
                label={t('appCard.removeData')}
                checked={ask?.what === 'uninstall' && ask.ticked}
                onChange={(ticked) => ask?.what === 'uninstall' && setAsk({ ...ask, ticked })}
              />
            </>
          }
          action={t('appCard.removeConfirm')}
          danger
          onConfirm={async () => {
            if (ask?.what !== 'uninstall') return;
            await remove.mutateAsync({ id: ask.app.id, deleteData: ask.ticked });
            showToast(t('console.apps.removed', { name }));
            onUninstalled?.(ask.app);
            await refresh();
          }}
        />
        <Confirm
          open={ask?.what === 'update'}
          onClose={close}
          title={t('appCard.updateTitle', { name })}
          body={
            moves === 'dev'
              ? t('console.apps.toDevelopment', versions)
              : moves === 'main'
                ? t('console.apps.toStable', versions)
                : t('appCard.updateBody', versions)
          }
          action={t('appCard.updateNow')}
          onConfirm={() => {
            if (ask) onUpdate(ask.app);
          }}
        />
        <AppReviewDialog
          open={ask?.what === 'review'}
          appName={name}
          review={ask?.app.review ?? null}
          pending={!!ask && !!working[ask.app.id]}
          acknowledged={ask?.what === 'review' && ask.ticked}
          onAcknowledgedChange={(ticked) => ask?.what === 'review' && setAsk({ ...ask, ticked })}
          onConfirm={async () => {
            if (ask && (await startNow(ask.app, true))) close();
          }}
          onClose={close}
        />
      </>
    ),
  };
}

export type AppActions = ReturnType<typeof useAppActions>;

/** The ⋮ menu. */
export function AppMenu({ app, actions, trigger }: { app: InstalledApp; actions: AppActions; trigger: ReactElement }) {
  return (
    <Menu trigger={trigger}>
      {actions.actionsFor(app).map((a) => (
        <Fragment key={a.id}>
          {a.id === 'uninstall' && <MenuRule />}
          <MenuItem icon={a.icon} danger={a.id === 'uninstall'} disabled={actions.waits(app, a)} onSelect={a.run}>
            {a.label}
          </MenuItem>
        </Fragment>
      ))}
    </Menu>
  );
}

/** The updates that run in the panel (lib/app-updates.ts), and how each one ended in words. */
export function useAppUpdates() {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const runs = useSyncExternalStore(onAppUpdates, appUpdates);
  const ended = (app: InstalledApp, ending: AppUpdateEnding): string => {
    const { name } = app;
    return {
      updated: t('console.apps.ended.updated', { name }),
      unchanged: t('console.apps.ended.unchanged', { name }),
      notRunning: t('console.apps.ended.notRunning', { name }),
      stopped: t('console.apps.ended.stopped', { name }),
      lost: t('console.apps.ended.lost', { name }),
      unreachable: t('console.apps.ended.unreachable', { name }),
    }[ending];
  };
  return {
    runs,
    ended,
    start(app: InstalledApp) {
      startAppUpdate(app.id, (ending) => {
        void utils.apps.list.invalidate();
        void utils.apps.updates.invalidate();
        void utils.apps.checkUpdate.invalidate();
        showToast(ended(app, ending), { tone: ending === 'updated' ? 'ok' : 'bad' });
      });
    },
  };
}

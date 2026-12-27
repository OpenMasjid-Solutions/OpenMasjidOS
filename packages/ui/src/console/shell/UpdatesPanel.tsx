// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { createContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, X } from 'lucide-react';
import { AppIcon } from '../../components/AppIcon';
import { AppUpdate } from '../../components/AppUpdate';
import { anyModalOpen } from '../../components/Modal';
import { UpdateAllApps } from '../../components/UpdateAllApps';
import { UpdateModal } from '../../components/UpdateModal';
import { useWindows } from '../../components/Windows';
import { cn } from '../../lib/cn';
import { trpc } from '../../lib/trpc';
import { Button, IconButton } from '../Button';
import { Card } from '../Card';
import { Notice } from '../Notice';

const SIX_HOURS = 21_600_000;

/** Opens the updates panel from a page. It is given the button, which gets the focus back. */
export const OpenUpdates = createContext<(from: HTMLElement) => void>(() => undefined);

/** What the updates button counts and its panel lists. */
export function useUpdates() {
  const core = trpc.system.checkUpdate.useQuery(undefined, { refetchInterval: SIX_HOURS });
  const { data: apps = [], isPending: appsPending, isError: appsUnsure } = trpc.apps.updates.useQuery(undefined, { refetchInterval: SIX_HOURS });
  return { core, apps, appsUnsure, appsPending, count: (core.data?.updateAvailable ? 1 : 0) + apps.length };
}

interface UpdatesPanelProps {
  updates: ReturnType<typeof useUpdates>;
  open: boolean;
  onClose: () => void;
  /** Where the focus goes when the panel closes with the focus in it. */
  back: () => HTMLElement | null;
}

/** Slides over the page without blocking it. Always mounted, so a running core update is too. */
export function UpdatesPanel({ updates: { core, apps, appsUnsure }, open, onClose, back }: UpdatesPanelProps) {
  const { t } = useTranslation();
  const windows = useWindows();
  const installed = trpc.apps.list.useQuery().data;
  const [updatingCore, setUpdatingCore] = useState(false);
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!open) return;
    title.current?.focus();
    return () => {
      if (panel.current?.contains(document.activeElement)) back()?.focus();
    };
    // Not `back`: a new one is no reason to move the focus.
  }, [open]);

  const windowInFront = windows.windows.some((w) => !w.minimized);
  useEffect(() => {
    if (!open || windowInFront) return;
    // Escape closes the topmost thing only. A menu or a dialog has already dealt with it, or
    // is about to; in a box it belongs to the box, as in WindowManager.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || anyModalOpen()) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, windowInFront, onClose]);

  /** Locked until it finishes: closed and started again, one update runs over the other. */
  function openUpdate(name: string, dedupeKey: string, node: (onDone: () => void) => ReactNode) {
    let winId = -1;
    winId = windows.open({
      title: name,
      dedupeKey,
      wide: true,
      locked: true,
      icon: <Download size={15} />,
      node: node(() => windows.setLocked(winId, false)),
    });
  }

  const { data } = core;
  const coreUnsure = core.isError || data?.latest === null;
  // Moving an app to the other channel is Settings' job, which brings the platform across too.
  const newer = apps.filter((u) => u.reason === 'version');

  return (
    <>
      <aside ref={panel} id="c-updates" className={cn('c-updates console', open && 'c-updates--open')} aria-labelledby={titleId}>
        <header className="c-updates__head">
          <h2 ref={title} id={titleId} tabIndex={-1}>
            {t('console.shell.updates')}
          </h2>
          <IconButton icon={X} label={t('common.close')} onClick={onClose} />
        </header>
        <div className="c-updates__body">
          {data?.updateAvailable && (
            <Card panel title="OpenMasjidOS" action={<bdi dir="ltr">v{data.current}</bdi>}>
              <p className="c-updates__what">
                {data.reason === 'channel'
                  ? t('dashboard.channelFixTitle', {
                      channel: data.channel === 'dev' ? t('settings.channelDev') : t('settings.channelStable'),
                    })
                  : t('dashboard.updateTitle', { version: data.latest })}
              </p>
              <p>{data.reason === 'channel' ? t('dashboard.channelFixBody', { version: data.latest }) : t('dashboard.updateBody')}</p>
              <Button kind="solid" icon={Download} className="c-updates__go" onClick={() => setUpdatingCore(true)}>
                {t('console.shell.updateNamed', { name: 'OpenMasjidOS' })}
              </Button>
            </Card>
          )}
          {/* Not knowing is not the same as nothing new. */}
          {(coreUnsure || appsUnsure) && (
            <Notice tone="warn">{coreUnsure ? t('settings.updateCheckFailed') : t('console.shell.appsUnsure')}</Notice>
          )}
          {apps.length > 0 && (
            <Card
              panel
              title={t('console.pages.apps')}
              action={
                newer.length > 1 && (
                  <Button
                    size="sm"
                    icon={Download}
                    onClick={() =>
                      openUpdate(t('updateAll.title'), 'update:all-apps', (onDone) => <UpdateAllApps apps={newer} onDone={onDone} />)
                    }
                  >
                    {t('updateAll.button', { count: newer.length })}
                  </Button>
                )
              }
            >
              <ul>
                {apps.map((u) => {
                  const app = installed?.find((a) => a.id === u.id);
                  return (
                    <li key={u.id} className="c-updates__app">
                      {app && <AppIcon app={app} size={20} />}
                      <span className="c-updates__name">
                        {/* An arrow means "newer", and a move between channels can go to an older number. */}
                        {u.reason === 'channel' ? (
                          u.channel === 'dev' ? (
                            t('dashboard.appRowChannelToDev', { name: u.name, latest: u.latest })
                          ) : (
                            t('dashboard.appRowChannelToStable', { name: u.name, latest: u.latest })
                          )
                        ) : (
                          <>
                            <bdi>{u.name}</bdi>
                            <bdi dir="ltr" className="c-updates__versions">
                              v{u.current} → v{u.latest}
                            </bdi>
                          </>
                        )}
                      </span>
                      <button
                        type="button"
                        className="c-link"
                        aria-label={t('console.shell.updateNamed', { name: u.name })}
                        onClick={() =>
                          openUpdate(t('appUpdate.title', { name: u.name }), `update:${u.id}`, (onDone) => (
                            <AppUpdate id={u.id} name={u.name} onDone={onDone} />
                          ))
                        }
                      >
                        {t('console.shell.update')}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </div>
      </aside>
      <UpdateModal open={updatingCore} onClose={() => setUpdatingCore(false)} currentVersion={data?.current ?? ''} />
    </>
  );
}

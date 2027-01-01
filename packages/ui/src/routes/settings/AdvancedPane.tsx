// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Download, GitBranch, Heart, SquareTerminal } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { withKey } from '../../lib/session';
import { errorText } from '../../lib/errors';
import { formatBytes } from '../../lib/format';
import type { RouterOutputs } from '../../lib/types';
import { changelogWindowOptions } from '../../components/ChangelogWindow';
import { ChannelMigrate } from '../../components/ChannelMigrate';
import { LazyTerminal } from '../../components/LazyTerminal';
import { UpdateChannel } from '../../components/UpdateChannel';
import { useWindows } from '../../components/Windows';
import { Button } from '../../console/Button';
import { SaveBar } from '../../console/SaveBar';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { EagerNote } from './EagerNote';
import { NetworkRow } from './NetworkRow';
import { ScheduledBackupPanel } from './ScheduledBackupPanel';
import { Group, Row } from './shared';
import { SshAccess } from './SshAccess';
import { SslSection } from './SslSection';

/**
 * How to word the answer to "is there an update?".
 *
 * "Version X is available" is wrong for a CHANNEL move: going back to Stable targets an
 * OLDER number, so that sentence reads as an update to a lower version. The server tells
 * us which it is.
 */
function updateSentence(info: RouterOutputs['system']['checkUpdate'], t: TFunction): string {
  // `latest === null` means the check could not READ the channel's version. The server
  // catches a failed fetch, logs it and returns normally, so "no update available" is
  // indistinguishable from "we never found out" unless this is checked first. Saying
  // "You're on the latest version" there would be asserting something nobody knows, on the
  // one screen a masjid uses to find out whether they are missing a security release.
  if (info.latest == null) return t('settings.updateCheckFailed');
  if (!info.updateAvailable) return t('settings.upToDate');
  if (info.reason === 'channel') {
    return info.channel === 'dev'
      ? t('settings.updateChannelMoveToDev', { version: info.latest })
      : t('settings.updateChannelMoveToStable', { version: info.latest });
  }
  return t('settings.updateAvailable', { version: info.latest });
}

interface AdvancedPaneProps {
  /** These open a dialog that must outlive this section, so the shell owns them. */
  onUpdate: () => void;
  onRestore: (file: File) => void;
  onReboot: () => void;
  restoring: boolean;
}

/** This server: updates, its network and certificate, the power tools, backups. */
export function AdvancedPane({ onUpdate, onRestore, onReboot, restoring }: AdvancedPaneProps) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const windows = useWindows();
  const settings = trpc.settings.get.useQuery();
  const sysInfo = trpc.system.info.useQuery();
  const stats = trpc.stats.get.useQuery();
  // Asked for by a press; the header's own check fills this in too.
  const updateInfo = trpc.system.checkUpdate.useQuery(undefined, { enabled: false });
  const restoreInput = useRef<HTMLInputElement>(null);
  const updateClicks = useRef<number[]>([]);

  // Move every pending app onto the selected channel, then the OS when returning to
  // Stable. A window (not a dialog) because it streams for minutes and the admin
  // should be able to look at something else while it runs.
  function openChannelMigrate() {
    // Read now, not as it was when this was drawn: a switch has just changed it.
    const ch = utils.system.channel.getData();
    if (!ch || ch.pending.length === 0) return;
    windows.open({
      title: t('settings.channelMigrateTitle', { label: ch.label }),
      icon: <GitBranch size={15} />,
      dedupeKey: 'channel-migrate',
      wide: true,
      // No `apps` prop: ChannelMigrate reads what is still pending itself, so a remount
      // after the OS restart signs everyone out cannot replay a finished migration.
      node: <ChannelMigrate channelLabel={ch.label} revertOs={ch.channel === 'main'} />,
    });
  }

  function openRootTerminal() {
    windows.open({
      title: t('settings.rootTerminalTitle'),
      dedupeKey: 'root-terminal',
      wide: true,
      icon: <SquareTerminal size={15} />,
      node: <LazyTerminal wsPath="/api/terminal/root" />,
    });
  }

  // Check for a core update and clearly report the result. Pressing it again and again
  // opens a small, grateful easter egg: we're only human!
  async function checkUpdates() {
    const now = Date.now();
    updateClicks.current = [...updateClicks.current.filter((ts) => now - ts < 4000), now];
    if (updateClicks.current.length >= 6) {
      updateClicks.current = [];
      windows.open({
        title: t('settings.eagerTitle'),
        dedupeKey: 'update-eager',
        icon: <Heart size={15} />,
        node: <EagerNote sourceUrl={sysInfo.data?.sourceUrl} />,
      });
    }
    if (updateInfo.isFetching) return; // don't stack checks/toasts during a spam burst
    const r = await updateInfo.refetch();
    if (r.data) {
      // A check that could not reach the channel never gets the tick: that is what made
      // "we could not find out" look identical to "you are current".
      showToast(updateSentence(r.data, t), { tone: r.data.latest == null ? 'bad' : 'ok' });
    } else {
      showToast(t('errors.generic'), { tone: 'bad' });
    }
  }

  const updateSettings = trpc.settings.update.useMutation();
  async function save(change: { allowCustomApps?: boolean; webTerminal?: boolean; rootTerminal?: boolean; oneDashboardPilot?: boolean }) {
    await updateSettings.mutateAsync(change);
    await utils.settings.get.invalidate();
    if (change.oneDashboardPilot !== undefined) await utils.apps.list.invalidate(); // where our apps open
  }

  const freeSpace = trpc.system.freeSpace.useMutation({
    onSuccess: (r) => {
      void utils.stats.get.invalidate();
      showToast(r.reclaimed === '0B' ? t('settings.freedNone') : t('settings.freedSpace', { amount: r.reclaimed }));
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });

  // How many off-site backups to keep: the one thing on this page that is typed and saved.
  const backups = trpc.backups.status.useQuery();
  const [retention, setRetention] = useState<string>();
  const updateBackups = trpc.backups.update.useMutation({
    onSuccess: async () => {
      await utils.backups.status.invalidate();
      setRetention(undefined);
      showToast(t('common.saved'));
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });
  function saveRetention() {
    const typed = Math.round(Number(retention));
    // Emptied: back to what is stored, never a number nobody typed.
    if (!retention?.trim() || !Number.isFinite(typed)) return setRetention(undefined);
    updateBackups.mutate({ retention: Math.max(1, Math.min(365, typed)) });
  }

  const info = updateInfo.data;
  const s = settings.data;
  return (
    <>
      <Group title={t('settings.updates')}>
        <Row
          label="OpenMasjidOS"
          // The button says it when there is simply a newer version.
          hint={info && !(info.updateAvailable && info.reason === 'version') ? updateSentence(info, t) : undefined}
        >
          <bdi className="st-value">{sysInfo.data ? `v${sysInfo.data.version}` : '-'}</bdi>
          {info?.updateAvailable && (
            <Button kind="solid" onClick={onUpdate}>
              {info.reason === 'version' ? t('console.settings.updateTo', { version: info.latest }) : t('settings.updateNow')}
            </Button>
          )}
          <button type="button" className="c-link" aria-busy={updateInfo.isFetching} onClick={() => void checkUpdates()}>
            {updateInfo.isFetching ? t('settings.checking') : info ? t('console.settings.checkAgain') : t('settings.checkUpdates')}
          </button>
          <button type="button" className="c-link" onClick={() => windows.open(changelogWindowOptions(t('changelog.title')))}>
            {t('changelog.open')}
          </button>
        </Row>
        <UpdateChannel onUpdateAll={openChannelMigrate} />
      </Group>

      <Group title={t('console.settings.networkSecurity')}>
        <NetworkRow />
        <SslSection />
        <SshAccess />
      </Group>

      <Group title={t('console.settings.powerTools')}>
        <Row label={t('settings.customApps')} info={t('settings.customAppsHint')}>
          <Toggle
            checked={s?.allowCustomApps ?? false}
            disabled={!s}
            onChange={(allowCustomApps) => save({ allowCustomApps })}
            label={t('settings.customApps')}
          />
        </Row>
        <Row label={t('settings.webTerminal')} info={t('settings.webTerminalHint')}>
          <Toggle
            checked={s?.webTerminal ?? false}
            disabled={!s}
            onChange={(webTerminal) => save({ webTerminal })}
            label={t('settings.webTerminal')}
          />
        </Row>
        <Row label={t('settings.rootTerminal')} info={t('settings.rootTerminalHint')}>
          <Toggle
            checked={s?.rootTerminal ?? false}
            disabled={!s}
            onChange={(rootTerminal) => save({ rootTerminal })}
            label={t('settings.rootTerminal')}
          />
          {s?.rootTerminal && (
            <Button kind="quiet" onClick={openRootTerminal}>
              {t('settings.rootTerminalOpen')}
            </Button>
          )}
        </Row>
        <Row label={t('settings.oneDashboard')} info={t('settings.oneDashboardHint')}>
          <Toggle
            checked={s?.oneDashboardPilot ?? false}
            disabled={!s}
            onChange={(oneDashboardPilot) => save({ oneDashboardPilot })}
            label={t('settings.oneDashboard')}
          />
        </Row>
      </Group>

      <Group title={t('console.settings.backups')}>
        {/* The downloaded file is unencrypted and carries everything, so it says so here too. */}
        <Row label={t('console.settings.backupFile')} info={t('settings.backupHint')} hint={t('settings.backupContentsBody')}>
          <a className="c-btn" href={withKey('/api/backup')}>
            <span className="c-btn__body">
              <Download className="c-icon" aria-hidden />
              {t('settings.downloadBackup')}
            </span>
          </a>
          <Button kind="quiet" busy={restoring} onClick={() => restoreInput.current?.click()}>
            {t('settings.restore')}
          </Button>
          <input
            ref={restoreInput}
            type="file"
            accept=".gz,.tgz,application/gzip"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onRestore(f);
              e.target.value = '';
            }}
          />
        </Row>
        <ScheduledBackupPanel retention={retention} onRetention={setRetention} />
      </Group>

      <Group title={t('console.settings.thisMachine')}>
        <Row label={t('settings.storage')} info={t('settings.freeSpaceHint')}>
          <bdi className="st-value">
            {stats.data
              ? t('console.settings.storageUsed', { used: formatBytes(stats.data.diskUsed), total: formatBytes(stats.data.diskTotal) })
              : stats.error
                ? t('console.settings.unknown')
                : t('settings.statusChecking')}
          </bdi>
          <Button kind="quiet" busy={freeSpace.isPending} onClick={() => freeSpace.mutate()}>
            {t('settings.freeSpace')}
          </Button>
        </Row>
        <Row label={t('console.settings.restart')} info={t('settings.rebootHint')}>
          <Button kind="danger" onClick={onReboot}>
            {t('settings.reboot')}
          </Button>
        </Row>
        {sysInfo.data && (
          <Row label={t('settings.sourceCode')}>
            <a className="c-link" href={sysInfo.data.sourceUrl} target="_blank" rel="noopener noreferrer">
              {t('settings.sourceCodeHint')}
            </a>
          </Row>
        )}
      </Group>

      <SaveBar
        dirty={!!backups.data?.configured && retention !== undefined && retention !== String(backups.data?.retention)}
        saving={updateBackups.isPending}
        onSave={saveRetention}
        onUndo={() => setRetention(undefined)}
      />
    </>
  );
}

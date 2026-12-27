// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { Button } from '../../console/Button';
import { Confirm, Dialog } from '../../console/Dialog';
import { Input, TextArea } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { Segmented } from '../../console/Segmented';
import { showToast } from '../../console/Toast';
import { markUnsaved } from '../../console/unsaved';
import { Toggle } from '../../console/Toggle';
import { Row } from './shared';

type BackupKind = 'drive' | 'sftp' | 'smb' | 'webdav';

function useKindLabels(): Record<BackupKind, string> {
  const { t } = useTranslation();
  return {
    drive: t('settings.backupTypeDrive'),
    sftp: t('settings.backupTypeSftp'),
    smb: t('settings.backupTypeSmb'),
    webdav: t('settings.backupTypeWebdav'),
  };
}

interface Props {
  /** How many to keep as typed, or undefined while the box shows what is saved. The page's Save bar owns it. */
  retention: string | undefined;
  onRetention: (typed: string) => void;
}

/** Scheduled off-site backups: the settings and app-data backup, sent to Google Drive or a
 *  NAS (SFTP/SMB/WebDAV) on a schedule. Credentials are entered here but only ever stored
 *  server-side (rclone config); status never echoes them. */
export function ScheduledBackupPanel({ retention, onRetention }: Props) {
  const { t, i18n } = useTranslation();
  const utils = trpc.useUtils();
  const status = trpc.backups.status.useQuery();
  const refresh = () => utils.backups.status.invalidate();
  const kinds = useKindLabels();
  const [setupOpen, setSetupOpen] = useState(false);
  // Removing the destination deletes its saved sign-in details, so it is asked first:
  // it sits one click from the harmless "Change".
  const [askRemove, setAskRemove] = useState(false);

  const failed = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const update = trpc.backups.update.useMutation();
  const clearDest = trpc.backups.clearDestination.useMutation();
  const test = trpc.backups.test.useMutation({
    onSuccess: (r) => showToast(r.message || t('settings.backupTestOk'), { tone: r.ok ? 'ok' : 'bad' }),
    onError: failed,
  });
  const runNow = trpc.backups.runNow.useMutation({
    onSuccess: () => showToast(t('settings.backupRunDone')),
    onError: failed,
    // A failed run is recorded too, and the line below must not go on saying "succeeded".
    onSettled: () => void refresh(),
  });

  const b = status.data;
  if (!b) {
    return (
      <Row label={t('settings.offsiteBackups')}>
        <span className="st-note">{status.error ? t('console.settings.unknown') : t('settings.statusChecking')}</span>
      </Row>
    );
  }

  const ranAt = b.lastRunAt ? new Date(b.lastRunAt).toLocaleString(i18n.language) : '';
  return (
    <>
      <Row
        label={t('settings.offsiteBackups')}
        info={t('settings.offsiteBackupsHint')}
        // What is in the file is said BEFORE choosing somewhere to send it: people's personal
        // details and every saved key, not encrypted.
        hint={b.configured ? undefined : t('settings.backupContentsBody')}
      >
        {b.configured && b.destKind !== 'none' ? (
          <span className="st-value">
            <bdi>{b.destLabel}</bdi> · {kinds[b.destKind as BackupKind]}
          </span>
        ) : (
          <span className="st-warn">{t('console.settings.notSetUp')}</span>
        )}
        <span className="st-acts">
          <Button kind={b.configured ? 'quiet' : 'outline'} onClick={() => setSetupOpen(true)}>
            {b.configured ? t('settings.backupChange') : t('console.settings.setUp')}
          </Button>
          {b.configured && (
            <Button kind="quiet" onClick={() => setAskRemove(true)}>
              {t('settings.backupRemove')}
            </Button>
          )}
        </span>
      </Row>

      {b.configured && (
        <>
          <Row label={t('settings.backupEnable')}>
            <Toggle
              checked={b.enabled}
              onChange={async (enabled) => {
                await update.mutateAsync({ enabled });
                await refresh();
              }}
              label={t('settings.backupEnable')}
            />
          </Row>
          <Row label={t('settings.backupSchedule')}>
            <Segmented
              label={t('settings.backupSchedule')}
              line
              value={b.schedule}
              onChange={(schedule) => update.mutate({ schedule }, { onSuccess: () => void refresh(), onError: failed })}
              options={[
                { value: 'daily', label: t('settings.backupDaily') },
                { value: 'weekly', label: t('settings.backupWeekly') },
              ]}
            />
          </Row>
          <FormRow label={t('settings.backupRetention')} hint={t('settings.backupRetentionHint')}>
            <Input
              className="st-short"
              type="number"
              min={1}
              max={365}
              value={retention ?? String(b.retention)}
              onChange={(e) => onRetention(e.target.value)}
            />
          </FormRow>
          <Row label={t('settings.backupStatus')}>
            <span role="status" className={b.lastResult === 'error' ? 'st-value st-bad' : 'st-value'}>
              {b.lastResult === 'never' || !b.lastRunAt
                ? t('settings.backupLastNever')
                : b.lastResult === 'ok'
                  ? t('settings.backupLastOk', { date: ranAt })
                  : t('settings.backupLastError', { date: ranAt, message: b.lastMessage })}
            </span>
            <span className="st-acts st-line">
              <Button kind="quiet" busy={test.isPending} onClick={() => test.mutate()}>
                {t('settings.backupTest')}
              </Button>
              <Button busy={runNow.isPending} onClick={() => runNow.mutate()}>
                {t('settings.backupRunNow')}
              </Button>
            </span>
          </Row>
        </>
      )}

      {setupOpen && (
        <BackupDestinationForm
          onClose={() => setSetupOpen(false)}
          onSaved={() => {
            setSetupOpen(false);
            void refresh();
            showToast(t('settings.backupSaved'));
          }}
        />
      )}
      <Confirm
        open={askRemove}
        onClose={() => setAskRemove(false)}
        title={t('confirm.backupRemoveTitle')}
        body={
          <div className="st-stack">
            <p>{t('confirm.backupRemoveBody')}</p>
            <p>{t('confirm.backupRemoveCost')}</p>
          </div>
        }
        action={t('confirm.backupRemoveConfirm')}
        danger
        onConfirm={async () => {
          await clearDest.mutateAsync();
          void refresh();
          showToast(t('settings.backupRemoved'));
        }}
      />
    </>
  );
}

const DRIVE_COMMAND = 'rclone authorize "drive"';

function BackupDestinationForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const kinds = useKindLabels();
  const [kind, setKind] = useState<BackupKind>('drive');
  const [folder, setFolder] = useState('OpenMasjidOS-Backups');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [share, setShare] = useState('');
  const [url, setUrl] = useState('');
  const [keyPem, setKeyPem] = useState('');
  const [driveToken, setDriveToken] = useState('');
  const typed = [host, port, user, password, share, url, keyPem, driveToken].some(Boolean);
  useEffect(() => (typed ? markUnsaved() : undefined), [typed]);

  const save = trpc.backups.setDestination.useMutation({ onSuccess: onSaved });

  function submit() {
    const trimmedFolder = folder.trim() || undefined;
    if (kind === 'drive') {
      save.mutate({ kind, folder: trimmedFolder, driveToken: driveToken.trim() });
    } else if (kind === 'sftp') {
      save.mutate({
        kind,
        folder: trimmedFolder,
        host: host.trim(),
        port: port ? Number(port) : undefined,
        user: user.trim(),
        ...(keyPem.trim() ? { keyPem } : { password }),
      });
    } else if (kind === 'smb') {
      save.mutate({ kind, folder: trimmedFolder, host: host.trim(), share: share.trim(), user: user.trim() || undefined, password: password || undefined });
    } else {
      save.mutate({ kind, folder: trimmedFolder, url: url.trim(), user: user.trim() || undefined, password: password || undefined });
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('settings.backupSetupTitle')}
      // A click beside it must not throw away what was typed.
      locked={save.isPending || typed}
      actions={
        <>
          <Button kind="quiet" disabled={save.isPending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button kind="solid" busy={save.isPending} onClick={submit}>
            {t('settings.backupSave')}
          </Button>
        </>
      }
    >
      <Notice tone="warn">{t('settings.backupContentsBody')}</Notice>
      <Row label={t('settings.backupType')}>
        <Segmented
          label={t('settings.backupType')}
          line
          value={kind}
          onChange={(k) => {
            setKind(k);
            save.reset();
          }}
          options={(['drive', 'sftp', 'smb', 'webdav'] as const).map((value) => ({ value, label: kinds[value] }))}
        />
      </Row>

      {kind === 'drive' && (
        <>
          <p>{t('settings.backupDriveIntro')}</p>
          <ol className="st-steps st-gap">
            <li>
              {t('settings.backupDriveStep1')}{' '}
              <a className="c-link" href="https://rclone.org/downloads/" target="_blank" rel="noopener noreferrer">
                {t('settings.backupDriveStep1Link')}
              </a>
            </li>
            <li>
              {t('settings.backupDriveStep2')}
              <span className="st-acts">
                <code className="st-code st-codebox" dir="ltr">
                  {DRIVE_COMMAND}
                </code>
                <Button
                  kind="quiet"
                  size="sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(DRIVE_COMMAND);
                      showToast(t('settings.backupCopied'));
                    } catch {
                      showToast(t('errors.generic'), { tone: 'bad' });
                    }
                  }}
                >
                  {t('settings.backupCopy')}
                </Button>
              </span>
            </li>
            <li>{t('settings.backupDriveStep3')}</li>
          </ol>
          <FormRow label={t('settings.backupDriveTokenLabel')}>
            <TextArea
              className="st-code"
              dir="ltr"
              placeholder='{"access_token":"…","token_type":"Bearer",…}'
              value={driveToken}
              onChange={(e) => setDriveToken(e.target.value)}
            />
          </FormRow>
        </>
      )}

      {(kind === 'sftp' || kind === 'smb') && (
        <FormRow label={t('settings.backupHost')}>
          <Input dir="ltr" value={host} onChange={(e) => setHost(e.target.value)} placeholder="nas.local" />
        </FormRow>
      )}
      {kind === 'sftp' && (
        <FormRow label={t('settings.backupPort')}>
          <Input type="number" value={port} onChange={(e) => setPort(e.target.value)} placeholder="22" />
        </FormRow>
      )}
      {kind === 'smb' && (
        <FormRow label={t('settings.backupShare')}>
          <Input dir="ltr" value={share} onChange={(e) => setShare(e.target.value)} placeholder="backups" />
        </FormRow>
      )}
      {kind === 'webdav' && (
        <FormRow label={t('settings.backupUrl')}>
          <Input type="url" dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://nas.local/remote.php/dav/files/me/" />
        </FormRow>
      )}
      {kind !== 'drive' && (
        <>
          <FormRow label={t('settings.backupUser')}>
            <Input dir="ltr" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" />
          </FormRow>
          <FormRow label={t('settings.backupPassword')}>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </FormRow>
        </>
      )}
      {kind === 'sftp' && (
        <details className="st-more st-gap">
          <summary>{t('settings.backupKeyOptional')}</summary>
          <FormRow label={t('settings.backupKeyLabel')}>
            <TextArea
              className="st-code"
              dir="ltr"
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              value={keyPem}
              onChange={(e) => setKeyPem(e.target.value)}
            />
          </FormRow>
        </details>
      )}

      <FormRow label={t('settings.backupFolder')} hint={t('settings.backupFolderHint')}>
        <Input dir="ltr" value={folder} onChange={(e) => setFolder(e.target.value)} />
      </FormRow>
      {save.error && <Notice tone="bad">{errorText(save.error, t('errors.generic'))}</Notice>}
    </Dialog>
  );
}

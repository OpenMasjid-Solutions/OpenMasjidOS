// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Settings → Advanced → Update channel (CLAUDE.md §13.4).
 *
 * One segmented control governing the OS, the App Store catalogue and every
 * installed app together. Both directions are confirmed, for different reasons:
 *   → Development: untested software on a box a masjid depends on.
 *   → Stable: a DOWNGRADE. Dev may be ahead in ways that don't reverse cleanly,
 *     so this warns about data rather than pretending it's symmetrical.
 *
 * After a switch the apps do not move on their own: the platform lists what is
 * still on the old channel and offers "Update all", reusing the existing per-app
 * update stream. That is deliberate: recreating every container the instant a
 * toggle flips would take a masjid's displays down with no warning.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../lib/trpc';
import { Button } from '../console/Button';
import { Confirm } from '../console/Dialog';
import { Notice } from '../console/Notice';
import { Segmented } from '../console/Segmented';
import { showToast } from '../console/Toast';
import { Row } from '../routes/settings/shared';

type Channel = 'main' | 'dev';

export function UpdateChannel({ onUpdateAll }: { onUpdateAll?: () => void }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const status = trpc.system.channel.useQuery();
  // Which channel the open dialog would switch to; null = no dialog.
  const [target, setTarget] = useState<Channel | null>(null);
  const setChannel = trpc.system.setUpdateChannel.useMutation();

  const label = (c: Channel) => (c === 'dev' ? t('settings.channelDev') : t('settings.channelStable'));
  const current = status.data?.channel;
  const pending = status.data?.pending ?? [];

  // The server refuses rather than half-switching, so its message says the masjid stayed
  // where it was. Confirm shows it.
  async function change(channel: Channel) {
    const res = await setChannel.mutateAsync({ channel });
    void utils.system.checkUpdate.invalidate();
    void utils.system.changelog.invalidate();
    void utils.apps.list.invalidate();
    // The store's catalogue is now a different channel's file.
    void utils.store.catalog.invalidate();
    // The answer itself, not a second request that can fail: moving the apps back starts
    // from what is pending NOW.
    utils.system.channel.setData(undefined, (old) => old && { ...old, channel: res.channel, label: label(res.channel), pending: res.pending });
    void utils.system.channel.invalidate();
    showToast(t('settings.channelSwitched', { label: label(res.channel) }));

    // Asymmetric on purpose, and this is the behaviour Hasan asked for:
    //   → Development is OPT-IN per app. You switched to try something; you decide
    //     which apps come with you, and an app you never update stays untouched.
    //   → Stable is the HOME state. Coming back should restore everything without
    //     a checklist, because "get me back to working software" is one decision,
    //     not one per app.
    // Data is preserved either way: an update rewrites the compose and recreates
    // the container; named volumes and the app's .env are never touched.
    if (res.channel === 'main' && res.pending.length > 0 && onUpdateAll) {
      onUpdateAll();
    }
  }

  return (
    <>
      <Row
        label={t('settings.channel')}
        info={current === 'dev' ? `${t('settings.channelHint')} ${t('settings.channelDevNote')}` : t('settings.channelHint')}
      >
        {current ? (
          <Segmented
            label={t('settings.channel')}
            line
            value={current}
            // Both directions ask first.
            onChange={(c) => c !== current && !setChannel.isPending && setTarget(c)}
            options={[
              { value: 'main', label: t('settings.channelStable') },
              { value: 'dev', label: t('settings.channelDev') },
            ]}
          />
        ) : (
          <span className="st-note">{status.error ? t('console.settings.unknown') : t('settings.statusChecking')}</span>
        )}
        {/* Apps left behind by a switch. Shown until every one has been moved. */}
        {current && pending.length > 0 && (
          <Notice
            tone="warn"
            action={onUpdateAll && <Button onClick={onUpdateAll}>{t('settings.channelUpdateAll', { label: label(current) })}</Button>}
          >
            <p>{t('settings.channelPendingTitle', { count: pending.length })}</p>
            <p>{t('settings.channelPendingBody')}</p>
            <p>
              <bdi>{pending.map((p) => p.name).join(', ')}</bdi>
            </p>
          </Notice>
        )}
      </Row>

      <Confirm
        open={target !== null}
        onClose={() => setTarget(null)}
        title={target === 'dev' ? t('settings.channelDevConfirmTitle') : t('settings.channelStableConfirmTitle')}
        body={
          <div className="st-stack">
            <p>{target === 'dev' ? t('settings.channelDevConfirmBody') : t('settings.channelStableConfirmBody')}</p>
            <p>{target === 'dev' ? t('settings.channelDevConfirmCost') : t('settings.channelStableConfirmCost')}</p>
          </div>
        }
        action={target === 'dev' ? t('settings.channelDevConfirm') : t('settings.channelStableConfirm')}
        danger
        onConfirm={async () => {
          if (target) await change(target);
        }}
      />
    </>
  );
}

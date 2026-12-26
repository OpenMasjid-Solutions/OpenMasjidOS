// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { Button } from '../../console/Button';
import { showToast } from '../../console/Toast';
import { Row } from './shared';

/**
 * Shows the address the CORE believes this machine has, not `window.location.host`: the
 * browser's address bar is what the admin typed, and says nothing about what the platform
 * hands to apps, which is exactly how a stale address went unnoticed after a subnet move.
 */
export function NetworkRow() {
  const { t } = useTranslation();
  const info = trpc.system.info.useQuery();
  const reconnect = trpc.system.reconnectApps.useMutation({
    onSuccess: (r) => showToast(t('settings.reconnectDone', { count: r.updated.length })),
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });
  return (
    <Row label={t('settings.address')} info={t('settings.reconnectHint')}>
      {/* The address alone: no `<name>.local` beside it, because nothing answers to one
          (mDNS is not built, CLAUDE.md §4). */}
      <bdi className="st-value st-strong">{info.data?.network.addresses[0] ?? window.location.host}</bdi>
      <Button kind="quiet" busy={reconnect.isPending} onClick={() => reconnect.mutate()}>
        {t('settings.reconnect')}
      </Button>
    </Row>
  );
}

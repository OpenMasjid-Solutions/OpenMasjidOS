// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * An app's logs, kept fresh while they are showing: in the app's panel on the Apps page, and in
 * a window from Settings → Messaging → WhatsApp.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../console/Button';
import { Card } from '../console/Card';
import { Notice } from '../console/Notice';
import { Skeleton } from '../console/Skeleton';
import { showToast } from '../console/Toast';
import { trpc } from '../lib/trpc';
import { useWindowVisible } from './Windows';
import '../routes/devices-apps.css';

export function AppLogs({ id }: { id: string }) {
  const { t } = useTranslation();
  const [paused, setPaused] = useState(false);
  // Asked for only while somebody can see them: each answer runs `docker compose logs`. A
  // hidden browser tab stops the interval by itself.
  const live = useWindowVisible() && !paused;
  const logs = trpc.apps.logs.useQuery({ id, tail: 400 }, { refetchInterval: live ? 3000 : false });
  const wasLive = useRef(live);
  useEffect(() => {
    if (live && !wasLive.current) void logs.refetch();
    wasLive.current = live;
    // `logs.refetch` is stable; this is about going live again, nothing else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // Follows the newest line, unless somebody has scrolled up to read an older one.
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (box.current && following.current) box.current.scrollTop = box.current.scrollHeight;
  }, [logs.data]);

  function copy() {
    const failed = () => showToast(t('console.apps.copyFailed'), { tone: 'bad' });
    // There is no clipboard at all on a page that is not secure.
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(logs.data ?? '').then(() => showToast(t('console.apps.copied')), failed);
  }

  return (
    <Card
      panel
      title={t('appDetail.logs')}
      action={
        <span className="app-logs__acts">
          <button type="button" className="c-link" onClick={() => setPaused(!paused)}>
            {paused ? t('console.apps.resume') : t('console.apps.pause')}
          </button>
          <button type="button" className="c-link" disabled={!logs.data?.trim()} onClick={copy}>
            {t('common.copy')}
          </button>
        </span>
      }
    >
      {logs.isLoading ? (
        <Skeleton />
      ) : logs.data === undefined ? (
        <Notice tone="bad" action={<Button size="sm" onClick={() => void logs.refetch()}>{t('common.tryAgain')}</Button>}>
          {t('console.apps.logsFailed')}
        </Notice>
      ) : (
        <pre
          ref={box}
          className="app-logs"
          dir="ltr"
          // A scroll box needs the keyboard too.
          tabIndex={0}
          aria-label={t('appDetail.logs')}
          onScroll={(e) => {
            const el = e.currentTarget;
            following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {logs.data.trim() || t('appDetail.noLogs')}
        </pre>
      )}
    </Card>
  );
}

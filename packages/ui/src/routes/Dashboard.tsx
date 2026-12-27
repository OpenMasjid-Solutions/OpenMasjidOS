// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Home: how the server, its apps, its screens and its kiosks are doing. */
import { memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LayoutGrid, Store } from 'lucide-react';
import { format } from '../components/Clock';
import { Button } from '../console/Button';
import { Card } from '../console/Card';
import { emptySlot, fillRange, LIVE, liveSlots, type Range, type Sample, type Value } from '../console/charts/math';
import { EmptyState } from '../console/EmptyState';
import { KeyValue } from '../console/KeyValue';
import { Notice, TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { Skeleton } from '../console/Skeleton';
import { StatusDot } from '../console/StatusDot';
import type { Status } from '../console/types';
import { useAppUsage } from '../lib/app-usage';
import { errorText } from '../lib/errors';
import { percent } from '../lib/format';
import { usePrefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';
import type { StatsSnapshot } from '../lib/types';
import { useTopology } from '../topology/useTopology';
import { useDeviceWords } from '../topology/words';
import { Health, Tiles } from './dashboard/Fleet';
import { Giving } from './dashboard/Giving';
import { History } from './dashboard/History';
import { Internet } from './dashboard/Internet';
import { Failed, LinkButton, Name, usePlace } from './dashboard/parts';
import { ServerCard } from './dashboard/ServerCard';
import { AppUse, StorageUse } from './dashboard/Use';
import './dashboard.css';

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

/** Whether this tab is the one on screen. */
function usePageVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible');
}

const share = (used: number, total: number): Value => (total > 0 ? (used / total) * 100 : null);

/**
 * The newest figures: undefined while they are on their way, null when there are none. And
 * what this page has seen of them, for the chart when the server keeps no history.
 */
function useLiveStats() {
  const [newest, setNewest] = useState<StatsSnapshot | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  // The first paint, and a slow second way for when the stream can't connect or has died.
  const first = trpc.stats.get.useQuery(undefined, { refetchInterval: 30_000 });
  const add = (s: StatsSnapshot) => {
    setNewest(s);
    const t = Date.now();
    const sample = { t, cpu: s.cpuUnread ? null : s.cpuPercent, mem: share(s.memUsed, s.memTotal), disk: share(s.diskUsed, s.diskTotal) };
    setSamples((was) => [...was.filter((o) => o.t > t - LIVE.slots * LIVE.stepMs), sample]);
  };
  useEffect(() => {
    if (first.data) add(first.data);
  }, [first.data]);
  // Only while this tab is in front: a hidden one has nobody watching it, and the server
  // sends a fresh sample the moment the stream is asked for again.
  const visible = usePageVisible();
  trpc.stats.stream.useSubscription(undefined, {
    enabled: visible,
    onData: add,
  });
  return { stats: newest ?? first.data ?? (first.isError ? null : undefined), samples, first };
}

export function Dashboard() {
  const { t } = useTranslation();
  const { stats, samples, first } = useLiveStats();
  const installed = trpc.apps.list.useQuery();
  // Platform-managed apps are engines the OS drives, not places a masjid goes. They are
  // reached from Settings, because opening one directly breaks how its messages are paced.
  // They still count as apps running, which is a fact about the machine.
  const apps = useMemo(() => installed.data?.filter((a) => !a.managed), [installed.data]);
  const topology = useTopology(30_000);
  const usage = useAppUsage(installed.isFetched);

  const [range, setRange] = useState<Range>('1D');
  // The last hour is also how we know whether this server keeps a history at all.
  const hour = trpc.stats.history.useQuery({ range: '1h' }, { refetchInterval: 60_000 });
  const recorded = (hour.data?.points.length ?? 0) > 1;
  const cpu = (recorded ? fillRange(hour.data!, '1h', emptySlot) : liveSlots(samples)).map((s) => s.cpu);

  const diskPercent = stats ? percent(stats.diskUsed, stats.diskTotal) : 0;
  const diskLow = diskPercent >= 80;
  const running = stats?.appsRunning ?? installed.data?.filter((a) => a.running).length;

  return (
    <Page title={t('nav.dashboard')}>
      <div className="dash">
        <Notices diskFull={diskLow ? diskPercent : null} />
        <div className="dash__side">
          <ServerCard stats={stats} cpu={cpu} apps={apps ?? (installed.isError ? null : undefined)} running={running} devices={topology.data?.devices} diskLow={diskLow} range={range} />
          <OnScreens topology={topology.data} />
          <Backups />
        </div>
        <div className="dash__main">
          <Internet range={range} onRange={setRange} />
          <History live={recorded || hour.isPending ? null : { samples, asked: first }} range={range} onRange={setRange} />
          <Giving ready={installed.isFetched} />
          {apps ? (
            apps.length > 0 ? (
              <Tiles apps={apps} usage={usage.data} devices={topology.data?.devices} />
            ) : (
              <NoApps />
            )
          ) : (
            <Card>
              {installed.isError ? (
                <Failed title={t('console.apps.failedTitle')} body={t('console.apps.failedBody')} query={installed} />
              ) : (
                <Skeleton rows={2} />
              )}
            </Card>
          )}
          <Health topology={topology} apps={installed.data} />
          <div className="dash__pair">
            {installed.isPending || usage.isPending ? (
              <Card>
                <Skeleton />
              </Card>
            ) : (
              apps && apps.length > 0 && <AppUse apps={apps} usage={usage.data} />
            )}
            <StorageUse stats={stats} />
          </div>
        </div>
      </div>
    </Page>
  );
}

function NoApps() {
  const { t } = useTranslation();
  return (
    <Card>
      <EmptyState
        icon={LayoutGrid}
        title={t('console.apps.emptyTitle')}
        action={
          <LinkButton to="/store" icon={Store}>
            {t('console.apps.openStore')}
          </LinkButton>
        }
      >
        {t('console.apps.emptyBody')}
      </EmptyState>
    </Card>
  );
}

/* ── What can't wait ────────────────────────────────────── */

const Notices = memo(function Notices({ diskFull }: { diskFull: number | null }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // The restore's own window went when the server restarted, so the apps that need a look are
  // named here until somebody says they have looked.
  const restore = trpc.backups.restoreReport.useQuery().data;
  const dismiss = trpc.backups.dismissRestoreReport.useMutation({
    onSuccess: () => utils.backups.restoreReport.invalidate(),
  });
  // Messages that are silently not going out can't wait for somebody to open Settings.
  const whatsapp = trpc.whatsapp.held.useQuery(undefined, { refetchInterval: 300_000 }).data;
  const down = whatsapp?.health.down === true;
  if (!restore && !down && diskFull === null) return null;
  return (
    <div className="dash__notices">
      {restore && (
        <Notice
          tone="warn"
          action={
            <Button size="sm" busy={dismiss.isPending} onClick={() => dismiss.mutate()}>
              {t('dashboard.restoreReportDismiss')}
            </Button>
          }
        >
          <strong>{t('dashboard.restoreReportTitle')}</strong>
          {restore.appsWithoutData.length > 0 && <p>{t('dashboard.restoreReportNoData', { apps: restore.appsWithoutData.join(', ') })}</p>}
          {restore.appsNotStarted.length > 0 && <p>{t('dashboard.restoreReportNotStarted', { apps: restore.appsNotStarted.join(', ') })}</p>}
          {restore.appsNotPaused.length > 0 && <p>{t('dashboard.restoreReportNotPaused', { apps: restore.appsNotPaused.join(', ') })}</p>}
          {dismiss.isError && <p>{errorText(dismiss.error, t('errors.generic'))}</p>}
        </Notice>
      )}
      {down && (
        <Notice
          tone="warn"
          action={
            <Link className="c-btn c-btn--sm" to="/settings/whatsapp">
              {t('dashboard.whatsappDownAction')}
            </Link>
          }
        >
          <strong>{t('dashboard.whatsappDownTitle')}</strong>
          <p>{whatsapp.total > 0 ? t('dashboard.whatsappDownBodyHeld', { count: whatsapp.total }) : t('dashboard.whatsappDownBody')}</p>
        </Notice>
      )}
      {diskFull !== null && (
        <Notice tone="warn">
          <strong>{t('dashboard.diskWarnTitle', { percent: diskFull })}</strong>
          <p>{t('dashboard.diskWarnBody')}</p>
        </Notice>
      )}
    </div>
  );
});

const OnScreens = memo(function OnScreens({ topology }: { topology: ReturnType<typeof useTopology>['data'] }) {
  const { t } = useTranslation();
  const words = useDeviceWords();
  const { devices, links } = topology ?? { devices: [], links: [] };
  const place = usePlace(devices);
  const screens = devices.filter((d) => d.kind === 'screen');
  if (screens.length === 0) return null;
  return (
    <Card>
      <div className="c-kv">
        <h2>{t('console.dashboard.onScreens')}</h2>
        <Link className="c-link" to="/topology?view=mappings">
          {t('console.dashboard.seeAll')}
        </Link>
      </div>
      {screens.slice(0, 4).map((s) => {
        const from = links.find((l) => l.type === 'shows' && l.to === s.key)?.from;
        const lit = s.state === 'ok' || s.state === 'attention';
        return (
          <KeyValue
            key={s.key}
            label={
              <span className="dash__with">
                <StatusDot status={s.state} label={words.status(s)} />
                <Name>{place(s)}</Name>
              </span>
            }
            value={lit ? <Name>{devices.find((d) => d.key === from)?.name ?? t('console.map.nothing')}</Name> : words.status(s)}
          />
        );
      })}
    </Card>
  );
});

/** Gone once a backup has worked and more are coming. */
const Backups = memo(function Backups() {
  const { t } = useTranslation();
  const { clock24h, timezone } = usePrefs();
  const { data: b, isError } = trpc.backups.status.useQuery(undefined, { refetchInterval: 300_000 });
  if (!b && !isError) return null;
  if (b?.enabled && b.lastResult === 'ok') return null;

  const card = (says: string, tone: Status, body: ReactNode, action = t('console.dashboard.backupsOpen')) => (
    <Card>
      <div className="c-kv">
        <h2>{t('settings.offsiteBackups')}</h2>
        <span className={`c-kv__value c-kv__value--${tone}`}>{says}</span>
      </div>
      <div className="dash__hint">{body}</div>
      <Link className="c-link" to="/settings/advanced">
        {action}
      </Link>
    </Card>
  );
  if (!b) return card(t('console.settings.unknown'), 'unknown', null);
  if (!b.configured) return card(t('console.settings.notSetUp'), 'attention', t('console.dashboard.backupsNone'), t('console.dashboard.backupsSetUp'));
  // Said even when backups were turned off since: the newest copy is still an old one.
  if (b.lastResult === 'error')
    return card(
      t('console.settings.lastFailed'),
      'offline',
      <>
        {b.lastRunAt && <p>{t('console.dashboard.backupsFailed', format(new Date(b.lastRunAt), clock24h, timezone))}</p>}
        {!b.enabled && <p>{t('console.dashboard.backupsOff')}</p>}
        {b.lastMessage && <TechnicalDetails>{b.lastMessage}</TechnicalDetails>}
      </>,
    );
  if (!b.enabled) return card(t('console.settings.off'), 'attention', t('console.dashboard.backupsOff'));
  return card(t('console.dashboard.backupsNever'), 'attention', t('console.dashboard.backupsFirst'));
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Home: how the server, its apps, its screens and its kiosks are doing. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { LayoutGrid, Store } from 'lucide-react';
import { Card } from '../console/Card';
import { emptySlot, fillRange, LIVE, liveSlots, type Range, type Sample, type Value } from '../console/charts/math';
import { EmptyState } from '../console/EmptyState';
import { Page } from '../console/Page';
import { Skeleton } from '../console/Skeleton';
import { useAppUsage } from '../lib/app-usage';
import { percent } from '../lib/format';
import { trpc } from '../lib/trpc';
import type { StatsSnapshot } from '../lib/types';
import { useTopology } from '../topology/useTopology';
import { Attention } from './dashboard/Attention';
import { Health, Tiles } from './dashboard/Fleet';
import { Giving } from './dashboard/Giving';
import { History } from './dashboard/History';
import { Internet } from './dashboard/Internet';
import { OnScreens } from './dashboard/OnScreens';
import { Failed, LinkButton } from './dashboard/parts';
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
  // Docker can't be asked just now. Then nobody knows which apps are on, and none of them is "off".
  const unread = stats?.appsRunning === null || !!installed.data?.some((a) => a.unread);
  const running = unread ? undefined : (stats?.appsRunning ?? installed.data?.filter((a) => a.running).length);

  return (
    <Page title={t('nav.dashboard')}>
      <div className="dash">
        <Attention
          diskPercent={stats && diskPercent}
          apps={installed.data}
          topology={topology.data}
          failed={installed.isError || unread || topology.isError}
          range={range}
          ready={usage.isFetched || apps?.length === 0 || installed.isError}
        />
        <div className="dash__side">
          <ServerCard stats={stats} cpu={cpu} apps={apps ?? (installed.isError ? null : undefined)} running={running} devices={topology.data?.devices} diskLow={diskLow} range={range} />
        </div>
        <div className="dash__main">
          <OnScreens topology={topology.data} asking={topology.isPending} apps={installed.data} />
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
          <Health topology={topology} />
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

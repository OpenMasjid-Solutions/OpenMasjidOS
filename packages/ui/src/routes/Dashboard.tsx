// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Home: how the server, its apps, its screens and its kiosks are doing. */
import { Fragment, memo, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Cloud, LayoutGrid, Network, Server, Settings, Store, TriangleAlert, type LucideIcon } from 'lucide-react';
import { AppIcon } from '../components/AppIcon';
import { format } from '../components/Clock';
import { Button } from '../console/Button';
import { Card } from '../console/Card';
import { DeviceTile } from '../console/charts/DeviceTile';
import { Donut } from '../console/charts/Donut';
import { HealthStages, type HealthStagesProps } from '../console/charts/HealthStages';
import { Legend, LineChart } from '../console/charts/LineChart';
import {
  appColours,
  fillRange,
  LIVE,
  liveSlots,
  RANGES,
  shares,
  stage,
  stepsPath,
  sum,
  tickTimes,
  timeWords,
  uptime,
  type Range,
  type Sample,
  type Slot,
  type Value,
} from '../console/charts/math';
import { UptimeStrip } from '../console/charts/UptimeStrip';
import { EmptyState } from '../console/EmptyState';
import { Checkbox } from '../console/fields';
import { KeyValue } from '../console/KeyValue';
import { Notice, TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { Segmented } from '../console/Segmented';
import { OpenUpdates, useUpdates } from '../console/shell/UpdatesPanel';
import { Skeleton } from '../console/Skeleton';
import { StatusDot } from '../console/StatusDot';
import { Tag } from '../console/Tag';
import { Tip } from '../console/Tip';
import type { Status } from '../console/types';
import { sharesOnline } from '../lib/app-url';
import { useAppUsage } from '../lib/app-usage';
import { deviceRows, needsALook, shortName } from '../lib/device-rows';
import { errorText } from '../lib/errors';
import { formatBytes, formatUptime, percent } from '../lib/format';
import { usePrefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';
import type { InstalledApp, RouterOutputs, StatsSnapshot } from '../lib/types';
import type { Device, DeviceKind } from '../topology/devices';
import { ToApp, TurnOn } from '../topology/panels';
import { useTopology } from '../topology/useTopology';
import { KIND_ICON, useDeviceWords } from '../topology/words';
import './dashboard.css';

type Usage = RouterOutputs['apps']['usage'];
type Topology = ReturnType<typeof useTopology>;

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

  // The last hour is also how we know whether this server keeps a history at all.
  const hour = trpc.stats.history.useQuery({ range: '1h' }, { refetchInterval: 60_000 });
  const recorded = (hour.data?.points.length ?? 0) > 1;
  const cpu = (recorded ? fillRange(hour.data!, '1h') : liveSlots(samples)).map((s) => s.cpu);

  const diskPercent = stats ? percent(stats.diskUsed, stats.diskTotal) : 0;
  const diskLow = diskPercent >= 80;
  const running = stats?.appsRunning ?? installed.data?.filter((a) => a.running).length;

  return (
    <Page title={t('nav.dashboard')}>
      <div className="dash">
        <Notices diskFull={diskLow ? diskPercent : null} />
        <div className="dash__side">
          <ServerCard stats={stats} cpu={cpu} apps={apps ?? (installed.isError ? null : undefined)} running={running} devices={topology.data?.devices} diskLow={diskLow} />
          <OnScreens topology={topology.data} />
          <Backups />
        </div>
        <div className="dash__main">
          <History live={recorded || hour.isPending ? null : { samples, asked: first }} />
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

/* ── Pieces ─────────────────────────────────────────────── */

function LinkButton({ to, icon: Icon, children }: { to: string; icon: LucideIcon; children: string }) {
  return (
    <Link className="c-btn" to={to}>
      <span className="c-btn__body">
        <Icon className="c-icon" aria-hidden />
        {children}
      </span>
    </Link>
  );
}

/** A fact that is on its way is a grey bar. One that nobody could tell us says so: it is never 0. */
function Fact({ label, about, value, tone }: { label: ReactNode; about?: string; value: ReactNode; tone?: Status }) {
  const { t } = useTranslation();
  const soon = <span className="c-skel__bar dash__soon" aria-hidden />;
  const said = about ? (
    <span className="dash__with">
      {label} <bdi className="dash__about">{about}</bdi>
    </span>
  ) : (
    label
  );
  return <KeyValue label={said} tone={tone} value={value === undefined ? soon : value === null ? t('console.dashboard.notReported') : value} />;
}

/** Cut at its end when there is no room for all of it. */
const Name = ({ children }: { children: string }) => (
  <bdi className="dash__name" title={children}>
    {children}
  </bdi>
);

interface Asked {
  error: unknown;
  isError: boolean;
  isFetching: boolean;
  refetch: () => unknown;
}

interface FailedProps {
  title: string;
  body: string;
  query: Asked;
}

function Failed({ title, body, query }: FailedProps) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={TriangleAlert}
      title={title}
      action={
        <Button busy={query.isFetching} onClick={() => void query.refetch()}>
          {t('common.tryAgain')}
        </Button>
      }
      details={<TechnicalDetails>{errorText(query.error, t('errors.generic'))}</TechnicalDetails>}
    >
      {body}
    </EmptyState>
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

/** As tall as the chart that is coming. */
function ChartSoon() {
  return (
    <div className="c-chart">
      <Skeleton rows={8} />
    </div>
  );
}

const Swatch = ({ color }: { color: string }) => <i className="dash__swatch" style={{ background: color }} aria-hidden />;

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

/* ── The column at the side ─────────────────────────────── */

interface ServerCardProps {
  stats: StatsSnapshot | null | undefined;
  cpu: Value[];
  apps: InstalledApp[] | null | undefined;
  running: number | undefined;
  devices: Device[] | undefined;
  diskLow: boolean;
}

function ServerCard({ stats, cpu, apps, running, devices = [], diskLow }: ServerCardProps) {
  const { t } = useTranslation();
  const openUpdates = useContext(OpenUpdates);
  const { core, apps: appUpdates, appsUnsure, appsPending } = useUpdates();
  const info = trpc.system.info.useQuery();
  const tunnel = trpc.cloudflare.status.useQuery(undefined, { refetchInterval: 60_000 });
  const cf = tunnel.data;

  const of = (...kinds: DeviceKind[]) => devices.filter((d) => kinds.includes(d.kind));
  const [screens, kiosks, sources] = [of('screen'), of('kiosk'), of('camera', 'encoder')];
  const counts = [
    { icon: Server, n: 1, to: '/topology', says: t('console.map.thisServer'), trouble: diskLow },
    {
      icon: LayoutGrid,
      n: running ?? '-',
      to: '/apps',
      says: running === undefined ? t('console.pages.apps') : t('console.dashboard.appsRunning', { count: running }),
      trouble: !!apps?.some((a) => a.review),
    },
  ];
  // The kinds nobody told us about are left out: a 0 would claim to know.
  if (screens.length > 0)
    counts.push({
      icon: KIND_ICON.screen,
      n: screens.length,
      to: '/devices?type=screen',
      says: t('console.map.screenCount', { count: screens.length }),
      trouble: screens.some(needsALook),
    });
  if (kiosks.length > 0)
    counts.push({
      icon: KIND_ICON.kiosk,
      n: kiosks.length,
      to: '/devices?type=kiosk',
      says: t('console.map.kioskCount', { count: kiosks.length }),
      // A card reader is seen to at its kiosk.
      trouble: of('kiosk', 'reader').some(needsALook),
    });
  if (sources.length > 0)
    counts.push({
      icon: KIND_ICON.camera,
      n: sources.length,
      to: '/devices?type=camera&type=encoder',
      says: t('console.dashboard.sources', { count: sources.length }),
      trouble: sources.some(needsALook),
    });

  const toUpdates = (words: string) => (
    <button type="button" className="c-link" onClick={(e) => openUpdates(e.currentTarget)}>
      {words}
    </button>
  );
  const coreSays = core.data?.updateAvailable
    ? toUpdates(t(core.data.reason === 'channel' ? 'console.dashboard.switchReady' : 'console.dashboard.updateReady'))
    : core.isError || core.data?.latest === null
      ? t('console.settings.unknown')
      : core.data && t('console.map.upToDate');
  const appsSay =
    appUpdates.length > 0
      ? toUpdates(t('console.dashboard.updates', { count: appUpdates.length }))
      : appsUnsure
        ? t('console.settings.unknown')
        : appsPending
          ? undefined
          : t('console.map.upToDate');
  const [remote, remoteTone]: [ReactNode, Status?] = !cf
    ? [tunnel.isError ? null : undefined]
    : cf.running
      ? [t('console.settings.connected'), 'ok']
      : !cf.hasToken
        ? [t('console.settings.notSetUp')]
        : cf.enabled
          ? [t('console.settings.notConnecting'), 'offline']
          : [t('console.settings.off')];
  const cores = stats?.cpuCores ? t('console.dashboard.cores', { count: stats.cpuCores }) : undefined;
  const processor = cores && stats?.cpuSpeedGHz ? t('console.dashboard.coresSpeed', { cores, speed: stats.cpuSpeedGHz.toFixed(1) }) : cores;
  const graph = stepsPath(cpu, 254, 40);

  return (
    <Card>
      <div className="dash__head">
        <Server className="c-icon" aria-hidden />
        <h2>{t('console.map.thisServer')}</h2>
        <Tip text={t('console.dashboard.serverSettings')}>
          <Link className="c-iconbtn" to="/settings/advanced" aria-label={t('console.dashboard.serverSettings')}>
            <Settings className="c-icon" aria-hidden />
          </Link>
        </Tip>
      </div>
      <div className="dash__counts">
        {counts.map(({ icon: Icon, n, to, says, trouble }, i) => {
          const words = trouble ? t('console.dashboard.needsLook', { what: says }) : says;
          return (
            <Fragment key={to}>
              {i > 0 && <i aria-hidden />}
              <Tip text={words}>
                <Link to={to} aria-label={words}>
                  <Icon className="c-icon" aria-hidden />
                  {n}
                  {trouble && <span className="c-dot c-dot--offline" aria-hidden />}
                </Link>
              </Tip>
            </Fragment>
          );
        })}
      </div>
      <Fact label={t('console.map.address')} value={info.data ? (info.data.network.addresses[0] ?? null) : info.isError ? null : undefined} />
      <Fact label={t('console.map.uptime')} value={stats && (stats.uptimeSec > 0 ? formatUptime(stats.uptimeSec) : null)} />
      <Fact
        label={
          <span className="dash__version">
            <span>
              OpenMasjidOS <bdi>{core.data?.current ?? info.data?.version}</bdi>
            </span>
            {core.data?.channel === 'dev' && <Tag>{t('settings.channelDev')}</Tag>}
          </span>
        }
        value={coreSays}
      />
      <Fact label={t('console.pages.apps')} value={appsSay} />
      <Fact
        label={t('console.dashboard.temperature')}
        value={stats && (stats.cpuTempC === null ? null : t('console.dashboard.degrees', { n: stats.cpuTempC }))}
      />
      <hr className="dash__rule" />
      <Fact
        label={
          <Link className="c-link dash__with" to="/settings/remote">
            <Cloud className="c-icon" aria-hidden />
            {t('console.map.remote')}
          </Link>
        }
        value={remote}
        tone={remoteTone}
      />
      <Fact
        label={t('console.map.shared')}
        value={
          apps &&
          (cf
            ? t('console.dashboard.shared', { shared: sharesOnline(cf) ? apps.filter((a) => a.exposed).length : 0, count: apps.length })
            : tunnel.isError
              ? null
              : undefined)
        }
      />
      <Fact
        label={t('console.map.processor')}
        about={processor}
        value={stats && (stats.cpuUnread ? null : t('console.dashboard.percent', { n: stats.cpuPercent / 100 }))}
      />
      <Fact
        label={t('console.map.memory')}
        value={stats && (stats.memTotal > 0 ? t('console.map.of', { used: formatBytes(stats.memUsed), total: formatBytes(stats.memTotal) }) : null)}
      />
      <svg className="c-steps" viewBox="0 0 254 40" preserveAspectRatio="none" aria-hidden>
        <path d={graph.area} fill="currentColor" fillOpacity={0.18} />
        <path d={graph.line} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="dash__acts">
        {screens.length > 0 && (
          <LinkButton to="/topology" icon={Network}>
            {t('console.dashboard.seeScreens')}
          </LinkButton>
        )}
        <LinkButton to="/store" icon={Store}>
          {t('nav.store')}
        </LinkButton>
      </div>
    </Card>
  );
}

/** "Main hall", unless two of the same kind are in it. */
function usePlace(devices: Device[]) {
  const words = useDeviceWords();
  return (d: Device) =>
    d.room && devices.filter((o) => o.kind === d.kind && o.room === d.room).length === 1 ? d.room : words.name(d);
}

const OnScreens = memo(function OnScreens({ topology }: { topology: Topology['data'] }) {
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

/* ── Over time ──────────────────────────────────────────── */

const TICK_WORDS = { '1h': 'time', '1D': 'time', '1W': 'day', '1M': 'date' } as const;

/** `live`: what this page has seen for itself, from a server that keeps no history. */
const History = memo(function History({ live }: { live: { samples: Sample[]; asked: Asked } | null }) {
  const { t } = useTranslation();
  const zone = usePrefs();
  const [what, setWhat] = useState<'system' | 'storage'>('system');
  const [range, setRange] = useState<Range>('1D');
  const [show, setShow] = useState({ cpu: true, mem: true });
  const kept = trpc.stats.history.useQuery({ range }, { refetchInterval: 60_000, enabled: !live });
  const asked: Asked = live?.asked ?? kept;

  const slots = live ? liveSlots(live.samples) : kept.data && fillRange(kept.data, range);
  const cpu = { id: 'cpu', name: t('console.map.processor'), color: 'var(--cat-1)' } as const;
  const mem = { id: 'mem', name: t('console.map.memory'), color: 'var(--cat-2)' } as const;
  const disk = { id: 'disk', name: t('console.dashboard.storageUsed'), color: 'var(--cat-1)' } as const;
  const lines = what === 'storage' ? [disk] : [cpu, mem].filter((s) => show[s.id]);

  function note({ up }: Slot): string | null {
    if (up === null) return live ? t('console.dashboard.notMeasured') : t('console.dashboard.notRecordedYet');
    if (up <= 0) return t('console.dashboard.serverOff');
    return up < 1 ? t('console.dashboard.serverPartly') : null;
  }

  return (
    <Card>
      <div className="dash__bar">
        <Segmented
          line
          label={t('console.dashboard.chart')}
          value={what}
          onChange={setWhat}
          options={[
            { value: 'system', label: t('console.dashboard.system') },
            { value: 'storage', label: t('console.map.storage') },
          ]}
        />
        {what === 'system' && (
          <div className="dash__keys">
            {[cpu, mem].map((s) => (
              <Checkbox
                key={s.id}
                label={<Legend color={s.color}>{s.name}</Legend>}
                checked={show[s.id]}
                onChange={(on) => setShow((was) => ({ ...was, [s.id]: on }))}
              />
            ))}
          </div>
        )}
        {live ? (
          <h2>{t('console.dashboard.live')}</h2>
        ) : (
          <Segmented
            line
            label={t('console.dashboard.range')}
            value={range}
            onChange={setRange}
            options={[
              { value: '1h', label: t('console.dashboard.range1h') },
              { value: '1D', label: t('console.dashboard.range1D') },
              { value: '1W', label: t('console.dashboard.range1W') },
              { value: '1M', label: t('console.dashboard.range1M') },
            ]}
          />
        )}
      </div>
      {slots?.length ? (
        <>
          <LineChart
            label={what === 'storage' ? t('console.dashboard.storageChart') : t('console.dashboard.systemChart')}
            series={lines.map((s) => ({ ...s, points: slots.map((p) => p[s.id]) }))}
            labels={tickTimes(slots, live ? LIVE.ticks : RANGES[range].ticks).map((at, i, all) =>
              i === all.length - 1 ? t('console.dashboard.now') : timeWords(at, live ? 'time' : TICK_WORDS[range], zone),
            )}
            max={100}
            unit="%"
            at={(i) => timeWords(slots[i]!.t, 'full', zone)}
            note={(i) => note(slots[i]!)}
          />
          {!live && <Uptime slots={slots} />}
        </>
      ) : asked.isError ? (
        <div className="c-chart dash__failed">
          <p>{t('console.dashboard.chartFailed')}</p>
          <Button busy={asked.isFetching} onClick={() => void asked.refetch()}>
            {t('common.tryAgain')}
          </Button>
        </div>
      ) : (
        <ChartSoon />
      )}
    </Card>
  );
});

function Uptime({ slots }: { slots: Slot[] }) {
  const { t } = useTranslation();
  const zone = usePrefs();
  const { spans, outages, lastOff, since } = uptime(slots);
  const says = [
    lastOff === null ? t('console.dashboard.upAll') : t('console.dashboard.upOff', { count: outages, when: timeWords(lastOff, 'full', zone) }),
    since !== null && t('console.dashboard.upSince', { when: timeWords(since, 'full', zone) }),
  ];
  return <UptimeStrip spans={spans} label={says.filter(Boolean).join(' ')} />;
}

/* ── Apps, screens and kiosks ───────────────────────────── */

/** Null for an app that is off: it uses nothing, and nobody measured that. */
function memoryOf(usage: Usage | undefined) {
  const known = new Map(usage?.map((u) => [u.id, u.memBytes]));
  return (app: InstalledApp): Value => (app.running ? (known.get(app.id) ?? null) : null);
}

/** A screen or a kiosk is on, or it isn't, or there is no telling. */
const LIT = { ok: 100, attention: 100, offline: 0, idle: 0, unknown: null } as const satisfies Record<Status, Value>;

interface TilesProps {
  apps: InstalledApp[];
  usage: Usage | undefined;
  devices: Device[] | undefined;
}

const Tiles = memo(function Tiles({ apps, usage, devices = [] }: TilesProps) {
  const { t } = useTranslation();
  const words = useDeviceWords();
  const place = usePlace(devices);
  const memory = memoryOf(usage);
  const most = Math.max(1, ...apps.map((a) => memory(a) ?? 0));
  const app = (a: InstalledApp) => {
    const used = memory(a);
    return (
      <DeviceTile
        key={a.id}
        icon={LayoutGrid}
        picture={<AppIcon app={a} size={24} />}
        name={shortName(a)}
        percent={!a.running ? 0 : used === null ? null : (used / most) * 100}
        says={
          !a.running
            ? t('console.apps.off')
            : used === null
              ? t('console.map.running')
              : t('console.dashboard.usesMemory', { memory: formatBytes(used) })
        }
      />
    );
  };
  const every = (kind: 'screen' | 'kiosk') =>
    devices
      .filter((d) => d.kind === kind)
      .map((d) => <DeviceTile key={d.key} icon={KIND_ICON[kind]} name={place(d)} percent={LIT[d.state]} says={words.status(d)} />);
  return (
    <Card>
      <div className="dash__fleet">
        {[
          { name: t('console.pages.apps'), tiles: apps.map(app) },
          { name: t('console.map.screens'), tiles: every('screen') },
          { name: t('console.map.kiosks'), tiles: every('kiosk') },
        ]
          .filter((g) => g.tiles.length > 0)
          .map((g) => (
            <div key={g.name}>
              <h2>{g.name}</h2>
              <ul className="dash__tiles">{g.tiles}</ul>
            </div>
          ))}
      </div>
    </Card>
  );
});

/* ── Health ─────────────────────────────────────────────── */

const Health = memo(function Health({ topology, apps }: { topology: Topology; apps: InstalledApp[] | undefined }) {
  const { t } = useTranslation();
  const words = useDeviceWords();
  const { devices, links, apps: asked } = topology.data ?? { devices: [], links: [], apps: [] };
  const of = (...kinds: DeviceKind[]) => devices.filter((d) => kinds.includes(d.kind));
  const [screens, kiosks] = [of('screen'), of('kiosk')];
  // This asks Stripe itself, so only where somebody can give by card.
  const stripe = trpc.stripe.status.useQuery(undefined, { enabled: kiosks.length > 0, refetchInterval: 300_000 }).data;

  if (!topology.data) {
    // An older server doesn't know the question, and has no devices to tell about.
    if (!topology.isError || topology.error?.data?.code === 'NOT_FOUND') return null;
    return (
      <Card>
        <Failed title={t('console.map.errorTitle')} body={t('console.devices.failedBody')} query={topology} />
      </Card>
    );
  }

  const some = (label: string, list: Device[]) => {
    const found = stage(list, (d) => d.state === 'ok' || d.state === 'attention');
    return found ? [{ label, ...found }] : [];
  };
  const theirs = asked.filter((a) => screens.some((d) => d.app === a));
  const rows: HealthStagesProps[] = [];
  if (screens.length > 0)
    rows.push({
      title: t('console.map.screens'),
      to: '/topology',
      stages: [
        {
          label: theirs.length === 1 ? t('console.dashboard.appRunning', { app: shortName(theirs[0]!) }) : t('console.map.running'),
          // Whether it is on. One that is slow to answer is what the line under this says.
          good: theirs.filter((a) => a.running).length,
          total: theirs.length,
        },
        ...some(t('console.dashboard.picturesReady'), of('timetable', 'camera', 'encoder')),
        ...some(t('console.dashboard.screensOn'), screens),
      ],
    });
  if (kiosks.length > 0)
    rows.push({
      title: t('console.dashboard.giving'),
      to: '/devices?type=kiosk',
      stages: [
        ...some(t('console.dashboard.kiosksOn'), kiosks),
        ...some(t('console.dashboard.readersConnected'), of('reader')),
        ...(stripe?.length ? [{ label: 'Stripe', good: stripe.filter((a) => a.online).length, total: stripe.length }] : []),
      ],
    });

  // One warning, the most useful: an app that can't tell explains everything under it.
  const silent = asked.find((a) => a.status !== 'ok');
  const worst = deviceRows(devices, links).find((r) => needsALook(r.about));
  let warning: ReactNode = null;
  if (silent) {
    const app = shortName(silent);
    const mine = apps?.find((a) => a.id === silent.id);
    warning =
      silent.status === 'stopped' ? (
        <>
          <span>{t('console.map.appOff', { app })}</span>
          {mine && <TurnOn app={mine} />}
        </>
      ) : silent.status === 'too-old' ? (
        <>
          <span>{t('console.map.appOld', { app })}</span>
          <ToApp id={silent.id}>{t('console.map.goToUpdate')}</ToApp>
        </>
      ) : (
        <span>{t('console.map.appQuiet', { app })}</span>
      );
  } else if (worst) {
    const { device, about } = worst;
    const name = words.name(device);
    const status = words.status(about);
    const see = t('console.dashboard.seeDevice', { name });
    warning = (
      <>
        <span>
          <bdi>
            {about === device
              ? t('console.dashboard.deviceSays', { name, status })
              : t('console.dashboard.partSays', { name, part: words.name(about), status })}
          </bdi>{' '}
          {words.help(about)}
        </span>
        <Tip text={see}>
          <Link className="c-iconbtn" to={`/topology?panel=${encodeURIComponent(device.key)}`} aria-label={see}>
            <ChevronRight className="c-icon flip-rtl" aria-hidden />
          </Link>
        </Tip>
      </>
    );
  }
  if (rows.length === 0 && !warning) return null;
  return (
    <Card>
      {rows.length > 0 && (
        <div className="dash__health">
          {rows.map((r) => (
            <HealthStages key={r.to} {...r} />
          ))}
        </div>
      )}
      {rows.length > 0 && warning && <hr className="dash__rule dash__rule--wide" />}
      {warning && (
        <div className="dash__warning">
          <TriangleAlert className="c-icon" aria-hidden />
          {warning}
        </div>
      )}
      {topology.isError && <p className="dash__hint">{t('console.map.stale')}</p>}
    </Card>
  );
});

/* ── What is using what ─────────────────────────────────── */

const AppUse = memo(function AppUse({ apps, usage }: { apps: InstalledApp[]; usage: Usage | undefined }) {
  const { t } = useTranslation();
  const colours = appColours(apps);
  const memory = memoryOf(usage);
  const processor = new Map(usage?.map((u) => [u.id, u.cpuPercent]));
  const parts = shares(apps, memory, colours);
  const measured = parts.length > 0;
  return (
    <Card>
      <div className="dash__use">
        {measured && (
          <Donut
            parts={parts.map((p) => ({
              name: p.apps.length > 1 ? t('console.dashboard.otherApps', { count: p.apps.length }) : shortName(p.apps[0]!),
              value: p.value,
              color: p.color,
              label: formatBytes(p.value),
            }))}
            big={formatBytes(sum(parts.map((p) => p.value)))}
            small={t('console.dashboard.appMemory')}
          />
        )}
        <div className="c-list c-list--dense dash__table">
          <table className="c-table">
            <thead>
              <tr>
                <th>{t('console.dashboard.app')}</th>
                {measured ? (
                  <>
                    <th className="c-table__end">{t('console.map.processor')}</th>
                    <th className="c-table__end">{t('console.map.memory')}</th>
                  </>
                ) : (
                  <th className="c-table__end">{t('console.map.status')}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {apps.map((a) => {
                const cpu = processor.get(a.id) ?? null;
                const used = memory(a);
                return (
                  <tr key={a.id}>
                    <td>
                      <span className="c-cell">
                        {measured && <Swatch color={colours.get(a.id)!} />}
                        <bdi>{shortName(a)}</bdi>
                      </span>
                    </td>
                    {measured && a.running ? (
                      <>
                        <td className="c-table__end">{cpu === null ? '-' : t('console.dashboard.percent', { n: cpu / 100 })}</td>
                        <td className="c-table__end">
                          <bdi>{used === null ? '-' : formatBytes(used)}</bdi>
                        </td>
                      </>
                    ) : (
                      <td className={a.running ? 'c-table__end' : 'c-table__end c-table__dim'} colSpan={measured ? 2 : 1}>
                        {a.running ? t('console.map.running') : t('console.apps.off')}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
});

function StorageUse({ stats }: { stats: StatsSnapshot | null | undefined }) {
  const { t } = useTranslation();
  // The server starts measuring when it is first asked, so the first answers can be null.
  const asked = trpc.system.storage.useQuery(undefined, { refetchInterval: (q) => (q.state.data ? 300_000 : 15_000) });
  const use = asked.data;
  if (!use) {
    const now = asked.isPending ? undefined : stats;
    const known = now && now.diskTotal > 0;
    return (
      <Card>
        <h2>{t('console.map.storage')}</h2>
        <Fact
          label={t('console.dashboard.storageUsed')}
          value={now && (known ? t('console.map.of', { used: formatBytes(now.diskUsed), total: formatBytes(now.diskTotal) }) : null)}
        />
        {known && (
          <>
            <div className="dash__disk" aria-hidden>
              <i style={{ inlineSize: `${percent(now.diskUsed, now.diskTotal)}%` }} />
            </div>
            <p className="dash__hint">
              {t('console.dashboard.storageFree', { free: formatBytes(Math.max(0, now.diskTotal - now.diskUsed)) })}
            </p>
          </>
        )}
      </Card>
    );
  }
  const parts = [
    { name: t('console.pages.apps'), value: use.apps, color: 'var(--cat-1)', swatch: 'var(--cat-1)' },
    { name: t('console.dashboard.savedData'), value: use.data, color: 'var(--cat-2)', swatch: 'var(--cat-2)' },
    { name: t('console.dashboard.system'), value: use.system, color: 'var(--cat-3)', swatch: 'var(--cat-3)' },
    // The ring's quiet grey can't be seen on a dot.
    { name: t('console.dashboard.free'), value: use.free, color: 'var(--surface-2)', swatch: 'var(--line-strong)' },
  ].map((p) => ({ ...p, label: formatBytes(p.value) }));
  return (
    <Card>
      <div className="dash__use">
        <Donut parts={parts} big={formatBytes(use.total - use.free)} small={t('console.dashboard.ofUsed', { total: formatBytes(use.total) })} />
        <div className="c-list c-list--dense dash__table">
          <table className="c-table">
            <thead>
              <tr>
                <th>{t('console.map.storage')}</th>
                <th className="c-table__end">{t('console.dashboard.size')}</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((p) => (
                <tr key={p.name}>
                  <td>
                    <span className="c-cell">
                      <Swatch color={p.swatch} />
                      {p.name}
                    </span>
                  </td>
                  <td className="c-table__end">
                    <bdi>{p.label}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}

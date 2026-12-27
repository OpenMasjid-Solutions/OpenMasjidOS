// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The server at a glance: its address, its figures, how it is reached and what is on it. */
import { Fragment, useContext, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Cloud, LayoutGrid, Network, Server, Settings, Store } from 'lucide-react';
import { Card } from '../../console/Card';
import { stepsPath, type Range, type Value } from '../../console/charts/math';
import { OpenUpdates, useUpdates } from '../../console/shell/UpdatesPanel';
import { Tag } from '../../console/Tag';
import { Tip } from '../../console/Tip';
import type { Status } from '../../console/types';
import { sharesOnline } from '../../lib/app-url';
import { needsALook } from '../../lib/device-rows';
import { formatBytes, formatUptime } from '../../lib/format';
import { trpc } from '../../lib/trpc';
import type { InstalledApp, StatsSnapshot } from '../../lib/types';
import type { Device, DeviceKind } from '../../topology/devices';
import { KIND_ICON } from '../../topology/words';
import { Fact, LinkButton, useMs } from './parts';

interface ServerCardProps {
  stats: StatsSnapshot | null | undefined;
  cpu: Value[];
  apps: InstalledApp[] | null | undefined;
  running: number | undefined;
  devices: Device[] | undefined;
  diskLow: boolean;
  range: Range;
}

export function ServerCard({ stats, cpu, apps, running, devices = [], diskLow, range }: ServerCardProps) {
  const { t } = useTranslation();
  const openUpdates = useContext(OpenUpdates);
  const { core, apps: appUpdates, appsUnsure, appsPending } = useUpdates();
  const info = trpc.system.info.useQuery();
  const tunnel = trpc.cloudflare.status.useQuery(undefined, { refetchInterval: 60_000 });
  const cf = tunnel.data;
  // The chart's own question, for what it says about now. While another range is on its way, "now" is still what it was.
  const internet = trpc.stats.internet.useQuery({ range }, { placeholderData: (was) => was });
  const ms = useMs();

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
  const line = internet.data?.now;
  const [online, onlineTone]: [string | null | undefined, Status?] = !internet.data
    ? [internet.isError ? null : undefined]
    : line?.up == null
      ? [t('console.dashboard.notMeasured')]
      : line.up <= 0
        ? [t('console.internet.down'), 'offline']
        : line.up < 1
          ? [t('console.internet.unsteady'), 'attention']
          : [t('console.internet.working'), 'ok'];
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
      {internet.error?.data?.code !== 'NOT_FOUND' && <Fact label={t('console.internet.title')} value={online} tone={onlineTone} />}
      {internet.data?.isp && <Fact label={t('console.internet.provider')} value={internet.data.isp} />}
      {line?.latency != null && <Fact label={t('console.internet.speed')} value={ms(line.latency)} />}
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

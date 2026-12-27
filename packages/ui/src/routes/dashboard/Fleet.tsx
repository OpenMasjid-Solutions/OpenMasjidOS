// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Every app, screen and kiosk as a tile, and what has to work for each kind to do its job. */
import { memo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight, LayoutGrid, TriangleAlert } from 'lucide-react';
import { AppIcon } from '../../components/AppIcon';
import { Card } from '../../console/Card';
import { DeviceTile } from '../../console/charts/DeviceTile';
import { HealthStages, type HealthStagesProps } from '../../console/charts/HealthStages';
import { stage, type Value } from '../../console/charts/math';
import { Tip } from '../../console/Tip';
import type { Status } from '../../console/types';
import { deviceRows, needsALook, shortName } from '../../lib/device-rows';
import { formatBytes } from '../../lib/format';
import { trpc } from '../../lib/trpc';
import type { InstalledApp, RouterOutputs } from '../../lib/types';
import type { Device, DeviceKind } from '../../topology/devices';
import { ToApp, TurnOn } from '../../topology/panels';
import type { useTopology } from '../../topology/useTopology';
import { KIND_ICON, useDeviceWords } from '../../topology/words';
import { Failed, memoryOf, usePlace } from './parts';

/** A screen or a kiosk is on, or it isn't, or there is no telling. */
const LIT = { ok: 100, attention: 100, offline: 0, idle: 0, unknown: null } as const satisfies Record<Status, Value>;

interface TilesProps {
  apps: InstalledApp[];
  usage: RouterOutputs['apps']['usage'] | undefined;
  devices: Device[] | undefined;
}

export const Tiles = memo(function Tiles({ apps, usage, devices = [] }: TilesProps) {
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

export const Health = memo(function Health({ topology, apps }: { topology: ReturnType<typeof useTopology>; apps: InstalledApp[] | undefined }) {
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

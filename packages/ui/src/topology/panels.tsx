// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { Binoculars, CalendarClock, ExternalLink, Settings } from 'lucide-react';
import { Button } from '../console/Button';
import { Card } from '../console/Card';
import { DetailPanel, type PanelTab } from '../console/DetailPanel';
import { KeyValue } from '../console/KeyValue';
import { showToast } from '../console/Toast';
import { launchApp } from '../lib/apps';
import { errorText } from '../lib/errors';
import { formatBytes, formatUptime } from '../lib/format';
import { trpc } from '../lib/trpc';
import type { InstalledApp, StatsSnapshot } from '../lib/types';
import type { Device, DeviceKind, DeviceLink } from './devices';
import { isOn, mapping, type MapNode } from './graph';
import { deviceTarget } from './links';
import { NodeIcon, shortName, type NodeWords } from './TopologyMap';
import { KIND_ICON } from './words';

interface NodePanelProps {
  node: MapNode;
  devices: Device[];
  links: DeviceLink[];
  installed: InstalledApp[] | undefined;
  words: NodeWords;
  onOpen: (id: string) => void;
  onClose: () => void;
}

export function NodePanel(props: NodePanelProps) {
  const { node, words, onClose } = props;
  return <DetailPanel id={node.id} title={words.name(node)} tabs={useTabs(props)} onClose={onClose} />;
}

function useTabs({ node, devices, links, installed, words, onOpen }: NodePanelProps): PanelTab[] {
  const { t } = useTranslation();
  const overview = (content: ReactNode): PanelTab => ({ id: 'overview', label: t('console.map.overview'), icon: Binoculars, content });
  const head = (under: ReactNode) => (
    <div className="c-node__head">
      <span className="c-tile c-tile--lg">
        <NodeIcon node={node} installed={installed} large />
      </span>
      <div>
        <div className="c-card__title">
          <bdi>{words.name(node)}</bdi>
        </div>
        <bdi>{under}</bdi>
      </div>
    </div>
  );

  if (node.kind === 'server') return [overview(<ServerFacts head={head(t('console.map.thisServer'))} address={words.says(node)} />)];
  if (node.kind === 'remote')
    return [overview(<RemoteFacts head={head(words.kind(node))} node={node} tunnel={words.tunnel} />)];
  if (node.kind === 'app') return [overview(<AppFacts head={head(node.app.name)} node={node} app={installed?.find((a) => a.id === node.app.id)} words={words} />)];
  if (node.kind === 'more') return [];

  const { device } = node;
  const app = installed?.find((a) => a.id === device.app.id);
  const appName = shortName(device.app.name);
  const find = (key: string | undefined) => devices.find((d) => d.key === key);

  /** Another device, as a way to its own panel. */
  const goTo = (d: Device) => {
    const Icon = KIND_ICON[d.kind];
    return (
      <button type="button" className="c-link c-node__goto" onClick={() => onOpen(d.key)}>
        <Icon className="c-icon" aria-hidden />
        <bdi>{words.device.name(d)}</bdi>
      </button>
    );
  };
  /** Its name, and underneath the other end of it. */
  const rule = (l: DeviceLink, other: Device | undefined, on = false) => (
    <KeyValue
      key={`${l.from} ${l.to} ${l.ruleName} ${l.start} ${l.days}`}
      label={
        <span className="c-node__rule">
          <bdi>{l.ruleName ?? t('console.map.scheduled')}</bdi>
          {other && (
            <small>
              <bdi>{words.device.name(other)}</bdi>
            </small>
          )}
        </span>
      }
      value={
        <span className="c-node__rule">
          {words.device.when(l) ?? '-'}
          {on && <small>{t('console.map.onNow')}</small>}
        </span>
      }
    />
  );

  const settings: PanelTab = {
    id: 'settings',
    label: t('nav.settings'),
    icon: Settings,
    content: (
      <Card panel title={words.kind(node)}>
        <p className="c-node__help">{t('console.map.manage', { app: appName })}</p>
        <OpenIn app={app} to={deviceTarget(device)}>
          {t('console.device.openIn', { app: appName })}
        </OpenIn>
      </Card>
    ),
  };
  const facts = (d: Device, more?: ReactNode) => {
    const help = words.device.help(d);
    return (
      <>
        {help && <p className="c-node__help">{help}</p>}
        <KeyValue label={t('console.map.status')} value={words.device.status(d)} tone={d.state} />
        {more}
      </>
    );
  };
  const quality = (d: Device | undefined) => d?.quality && <KeyValue label={t('console.map.quality')} value={d.quality} />;

  if (device.kind === 'screen') {
    // Only what is on now and which schedules there are, so any time will do.
    const { now, scheduled } = mapping(links, device.key, { day: 0, minutes: 0 });
    const source = find(now?.from);
    const next = words.device.nextOrScheduled(device, devices, links);
    return [
      overview(
        <>
          <Card panel>
            {head(device.room)}
            {facts(
              device,
              <>
                <KeyValue label={t('console.map.showing')} value={source ? goTo(source) : t('console.map.nothing')} />
                {now && <KeyValue label={t('console.map.why')} value={words.device.why(now)} />}
                {next && <KeyValue label={t('console.device.next.label')} value={next} />}
                {quality(source)}
              </>,
            )}
          </Card>
          <DeviceButtons device={device} app={app} />
        </>,
      ),
      {
        id: 'schedule',
        label: t('console.map.schedule'),
        icon: CalendarClock,
        content: (
          <Card panel title={t('console.map.schedules')}>
            {scheduled.map((l) => rule(l, find(l.from), isOn(l, now)))}
            {scheduled.length === 0 && <p>{t('console.map.noSchedules')}</p>}
          </Card>
        ),
      },
      settings,
    ];
  }

  if (device.kind === 'kiosk' || device.kind === 'reader') {
    const kiosk = device.kind === 'kiosk' ? device : find(device.parentKey);
    const readers = device.kind === 'reader' ? [device] : devices.filter((d) => d.parentKey === device.key);
    const about = (d: Device) =>
      d.kind === 'kiosk' ? (
        <>
          {d.lastSeen && <KeyValue label={t('console.map.lastSeen')} value={words.device.ago(d.lastSeen)} />}
          {d.version && <KeyValue label={t('console.map.appVersion')} value={d.version} />}
          {d.rotation && (
            <KeyValue
              label={t('console.map.turned')}
              value={Number(d.rotation) ? t('console.map.degrees', { n: Number(d.rotation) }) : t('console.map.asMounted')}
            />
          )}
        </>
      ) : (
        <>
          {d.battery != null && <KeyValue label={t('console.map.battery')} value={t('console.map.percent', { n: d.battery / 100 })} />}
          {d.serial && <KeyValue label={t('console.map.serial')} value={d.serial} />}
        </>
      );
    const others = device.kind === 'kiosk' ? readers : kiosk ? [kiosk] : [];
    return [
      overview(
        <>
          <Card panel>
            {head(device.room)}
            {facts(device, about(device))}
          </Card>
          {others.map((d) => (
            <Card key={d.key} panel title={goTo(d)}>
              {facts(d, about(d))}
            </Card>
          ))}
          <DeviceButtons device={device} app={app} />
        </>,
      ),
      settings,
    ];
  }

  const on = links.filter((l) => l.type === 'shows' && l.from === device.key);
  const next = links.filter((l) => l.type === 'scheduled' && l.from === device.key && !on.some((now) => now.to === l.to && isOn(l, now)));
  const titled = (l: DeviceLink) => {
    const screen = find(l.to);
    return screen && <KeyValue key={l.to} label={goTo(screen)} value={screen.state === 'ok' ? words.device.why(l) : words.device.status(screen)} />;
  };
  return [
    overview(
      <>
        <Card panel>
          {head(words.kind(node))}
          {facts(
            device,
            <>
              {quality(device)}
              {device.mode && (
                <KeyValue
                  label={t('console.map.compatibility')}
                  value={device.mode === 'normalize' ? t('console.map.compatible') : t('console.map.direct')}
                />
              )}
              {device.link && <KeyValue label={t('console.map.link')} value={<bdi dir="ltr">{device.link}</bdi>} />}
            </>,
          )}
        </Card>
        <Card panel title={on.length ? t('console.map.onScreens', { count: on.length }) : t('console.map.screens')}>
          {on.map(titled)}
          {on.length === 0 && <p>{t('console.map.onNoScreen')}</p>}
        </Card>
        {next.length > 0 && (
          <Card panel title={t('console.map.comingUp')}>
            {next.map((l) => rule(l, find(l.to)))}
          </Card>
        )}
        <DeviceButtons device={device} app={app} />
      </>,
    ),
    settings,
  ];
}

/** Everything that changes a device is done in the app it belongs to. `to`: the place in it. */
function OpenIn({ app, to, children }: { app: InstalledApp | undefined; to?: string; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    app && (
      <Button icon={ExternalLink} onClick={() => launchApp(app, navigate, to)}>
        {children}
      </Button>
    )
  );
}

/** The ways from a device into its app, the same here and in the device list. They only open the place, and say so. */
export function DeviceButtons({ device, app }: { device: Device; app: InstalledApp | undefined }) {
  const { t } = useTranslation();
  if (!app) return null;
  const name = shortName(device.app.name);
  const also: Record<DeviceKind, ['change' | 'show' | 'flash', string] | null> = {
    screen: ['change', t('console.map.change')],
    camera: ['show', t('console.map.showOnScreen')],
    encoder: ['show', t('console.map.showOnScreen')],
    kiosk: ['flash', t('console.map.flash')],
    reader: device.parentId === undefined ? null : ['flash', t('console.map.flash')],
    timetable: null,
  };
  const [open, label] = also[device.kind] ?? [];
  return (
    <>
      <OpenIn app={app} to={deviceTarget(device)}>
        {t('console.device.openIn', { app: name })}
      </OpenIn>
      {open && (
        <>
          <OpenIn app={app} to={deviceTarget(device, open)}>
            {label}
          </OpenIn>
          <p>{t('console.device.opensOnly', { app: name })}</p>
        </>
      )}
    </>
  );
}

/** Turns an app on, or says where to look when it is being held back. */
export function TurnOn({ app }: { app: InstalledApp }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const start = trpc.apps.start.useMutation({
    onSuccess: () => {
      showToast(t('console.map.turnedOn', { app: shortName(app.name) }));
      void utils.topology.get.invalidate();
      return utils.apps.list.invalidate();
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });
  // It asked for something nobody has agreed to yet. The Apps page is where that is read.
  if (app.review) return <ToApp id={app.id}>{t('console.map.seeWhy')}</ToApp>;
  return (
    <Button size="sm" busy={start.isPending} onClick={() => start.mutate({ id: app.id })}>
      {t('common.turnOn')}
    </Button>
  );
}

export function ToApp({ id, children }: { id: string; children: ReactNode }) {
  return (
    <Link className="c-link" to={`/apps?panel=${encodeURIComponent(id)}`}>
      {children}
    </Link>
  );
}

function AppFacts({ head, node, app, words }: { head: ReactNode; node: Extract<MapNode, { kind: 'app' }>; app: InstalledApp | undefined; words: NodeWords }) {
  const { t } = useTranslation();
  const check = trpc.apps.checkUpdate.useQuery({ id: node.app.id }).data;
  const routes = trpc.cloudflare.routes.useQuery().data;
  const address = whileUp(words.tunnel, routes?.apps.find((a) => a.id === node.app.id)?.publicUrl);
  const name = words.name(node);
  return (
    <>
      <Card panel>
        {head}
        <KeyValue label={t('console.map.status')} value={node.app.status === 'ok' ? t('console.map.running') : words.says(node)} tone={node.status} />
        {check?.current && <KeyValue label={t('console.map.version')} value={check.current} />}
        {check?.latest && (
          <KeyValue
            label={t('console.map.update')}
            value={check.updateAvailable ? <ToApp id={node.app.id}>{t('console.map.ready', { version: check.latest })}</ToApp> : t('console.map.upToDate')}
          />
        )}
        {routes && <KeyValue label={t('console.map.shared')} value={address ? <Address url={address} /> : t('console.map.lanOnly')} />}
      </Card>
      {node.app.status === 'too-old' && <p>{t('console.map.appOld', { app: name })}</p>}
      {node.app.status === 'stopped' && app && !app.running ? <TurnOn app={app} /> : <OpenIn app={app}>{t('console.map.openApp', { app: name })}</OpenIn>}
    </>
  );
}

/** An address on the internet, unless the tunnel it needs is off or down: then it leads nowhere. */
const whileUp = (tunnel: NodeWords['tunnel'], url?: string) => (tunnel?.status === 'idle' || tunnel?.status === 'offline' ? '' : url);

function Address({ url }: { url: string }) {
  return (
    <a className="c-link" href={url} target="_blank" rel="noreferrer" dir="ltr">
      {url.replace('https://', '')}
    </a>
  );
}

function ServerFacts({ head, address }: { head: ReactNode; address: string }) {
  const { t } = useTranslation();
  const first = trpc.stats.get.useQuery().data;
  const [live, setLive] = useState<StatsSnapshot>();
  trpc.stats.stream.useSubscription(undefined, { onData: setLive });
  const now = live ?? first;
  const of = (used: number, total: number) => t('console.map.of', { used: formatBytes(used), total: formatBytes(total) });
  return (
    <Card panel>
      {head}
      <KeyValue label={t('console.map.address')} value={address} />
      {now && (
        <>
          <KeyValue label={t('console.map.uptime')} value={formatUptime(now.uptimeSec)} />
          <KeyValue label={t('console.map.processor')} value={t('console.map.percent', { n: now.cpuPercent / 100 })} />
          <KeyValue label={t('console.map.memory')} value={of(now.memUsed, now.memTotal)} />
          <KeyValue label={t('console.map.storage')} value={of(now.diskUsed, now.diskTotal)} />
        </>
      )}
    </Card>
  );
}

function RemoteFacts({ head, node, tunnel }: { head: ReactNode; node: MapNode; tunnel: NodeWords['tunnel'] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const routes = trpc.cloudflare.routes.useQuery().data;
  return (
    <>
      <Card panel>
        {head}
        <KeyValue label={t('console.map.status')} value={tunnel?.says} tone={node.status} />
        {tunnel?.domain && <KeyValue label={t('console.map.address')} value={tunnel.domain} />}
      </Card>
      {routes && routes.apps.length > 0 && (
        <Card panel title={t('console.map.shared')}>
          {routes.apps.map((a) => {
            const url = whileUp(tunnel, a.publicUrl);
            return <KeyValue key={a.id} label={<bdi>{shortName(a.name)}</bdi>} value={url ? <Address url={url} /> : t('console.map.lanOnly')} />;
          })}
        </Card>
      )}
      <Button onClick={() => navigate('/settings/remote')}>{t('console.map.remoteSettings')}</Button>
    </>
  );
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Where everything on the map goes: data in, places and lines out. React-free, so a core test
 * can check it (packages/ui has no test runner).
 *
 * Remote access, the server, the apps, what can be shown (or the kiosks), then the screens (or
 * the card readers). An app is placed by what it has, never by its name.
 */
import type { Status } from '../console/types';
import type { Device, DeviceKind, DeviceLink, TopologyApp } from './devices';

const PITCH = 122;
const APART = 49; // between two apps' devices
const LANE_GUTTER = 104;
export const LANE_WIDTH = 92;
/** The top of each row. */
const ROW = { remote: 30, server: 140, apps: 250, middle: 375, bottom: 540 };
/** From a row to its own second line. */
const LINE = 125;
const BELOW_LAST = 90;
const PER_LINE = 12;
/** More cameras and encoders than this that nobody uses are one node. */
const LOOSE = 4;

/** `x` is its middle and `y` its top. `id` is what `?panel=` holds. */
export type MapNode = { id: string; x: number; y: number; status: Status } & (
  | { kind: 'remote' }
  | { kind: 'server' }
  | { kind: 'app'; app: TopologyApp }
  | { kind: 'more'; app: TopologyApp; folded: Device[] }
  | { kind: 'device'; device: Device }
);

export interface MapEdge {
  id: string;
  from: string;
  to: string;
  /** Belongs to, on this screen now, or will be. */
  type: 'link' | 'shows' | 'scheduled';
  look: 'plain' | 'live' | 'down' | 'sched';
  /** What the app said about it. Two schedules can share a line. */
  links: DeviceLink[];
}

export interface MapGraph {
  /** In reading order. */
  nodes: MapNode[];
  edges: MapEdge[];
  /** The rows' names. `x` is the left edge. */
  lanes: { id: 'apps' | 'sources' | 'screens' | 'kiosks' | 'readers'; x: number; y: number }[];
  w: number;
  h: number;
}

const SOURCES: DeviceKind[] = ['timetable', 'camera', 'encoder'];

export const appNode = (appId: string) => `app:${appId}`;

export function appStatus(app: TopologyApp): Status {
  if (app.status === 'ok') return 'ok';
  return app.status === 'stopped' ? 'offline' : 'attention';
}

/**
 * Side by side. More than twelve go on over as few lines as hold them, column by column, so
 * that the next one is still beside the last. Every other line stands half a step aside: what
 * comes down to it from above passes between two devices.
 */
function arrange(count: number) {
  const lines = Math.ceil(count / PER_LINE);
  const slots = Array.from({ length: count }, (_, i) => ({
    x: (Math.floor(i / lines) + 0.5 + ((i % lines) % 2) / 2) * PITCH,
    y: (i % lines) * LINE,
  }));
  return { slots, width: Math.max(0, ...slots.map((s) => s.x + PITCH / 2)) };
}

const byPlace = (a: MapNode, b: MapNode) => a.y - b.y || a.x - b.x;

interface GraphInput {
  apps: TopologyApp[];
  devices: Device[];
  links: DeviceLink[];
  /** How the tunnel is doing. Left out when there is none. */
  remote?: Status;
  rtl: boolean;
}

export function buildGraph({ apps, devices, links, remote, rtl }: GraphInput): MapGraph {
  const inUse = new Set(links.map((l) => l.from));
  const showing = new Map(links.filter((l) => l.type === 'shows').map((l) => [l.to, l.from]));

  const appNodes: MapNode[] = [];
  const middle: MapNode[] = [];
  const bottom: MapNode[] = [];
  const put = (row: MapNode[], device: Device, x: number, y: number) =>
    row.push({ id: device.key, kind: 'device', device, status: device.state, x, y });

  // Screens and what is on them first, then the apps that sent nothing, then the kiosks.
  const side = (app: TopologyApp) => {
    const kinds = devices.filter((d) => d.app === app).map((d) => d.kind);
    if (kinds.some((k) => k === 'screen' || SOURCES.includes(k))) return 0;
    return kinds.length ? 2 : 1;
  };

  let start = LANE_GUTTER;
  for (const app of [...apps].sort((a, b) => side(a) - side(b))) {
    const own = devices.filter((d) => d.app === app);

    const sources = own.filter((d) => SOURCES.includes(d.kind)).sort((a, b) => Number(inUse.has(b.key)) - Number(inUse.has(a.key)));
    // The device list has no timetables, so folding one away would leave no way to it.
    const loose = sources.filter((d) => !inUse.has(d.key) && d.kind !== 'timetable');
    const folded = loose.length > LOOSE ? loose : [];
    const shown = sources.filter((d) => !folded.includes(d));
    const sourceRow = arrange(shown.length + (folded.length && 1));
    const screens = own.filter((d) => d.kind === 'screen');
    const screenRow = arrange(screens.length);
    const feedWidth = Math.max(sourceRow.width, screenRow.width);

    const place = new Map<string, number>();
    sourceRow.slots.forEach((slot, i) => {
      const x = start + (feedWidth - sourceRow.width) / 2 + slot.x;
      const device = shown[i];
      if (!device) {
        const status = folded.every((d) => d.state === 'unknown') ? 'unknown' : 'idle';
        middle.push({ id: `more:${app.id}`, kind: 'more', app, folded, status, x, y: slot.y });
      } else {
        put(middle, device, x, slot.y);
        place.set(device.key, x);
      }
    });
    // Each screen near what it shows. One that shows nothing goes last.
    const over = (d: Device) => place.get(showing.get(d.key) ?? '') ?? Number.MAX_VALUE;
    screens.sort((a, b) => over(a) - over(b));
    screenRow.slots.forEach((slot, i) => put(bottom, screens[i]!, start + (feedWidth - screenRow.width) / 2 + slot.x, slot.y));

    // A reader stands under its kiosk; a second one, or one whose kiosk has gone, beside it.
    const kiosks = own.filter((d) => d.kind === 'kiosk');
    const readers = own.filter((d) => d.kind === 'reader');
    const stands: { kiosk?: Device; reader?: Device }[] = kiosks.flatMap((kiosk) => {
      const [first, ...rest] = readers.filter((r) => r.parentKey === kiosk.key);
      return [{ kiosk, reader: first }, ...rest.map((reader) => ({ reader }))];
    });
    stands.push(...readers.filter((r) => !kiosks.some((k) => k.key === r.parentKey)).map((reader) => ({ reader })));
    const standRow = arrange(stands.length);
    standRow.slots.forEach((slot, i) => {
      const { kiosk, reader } = stands[i]!;
      const x = start + feedWidth + slot.x;
      if (kiosk) put(middle, kiosk, x, slot.y);
      if (reader) put(bottom, reader, x, slot.y);
    });

    const width = Math.max(PITCH, feedWidth + standRow.width);
    appNodes.push({ id: appNode(app.id), kind: 'app', app, status: appStatus(app), x: start + width / 2, y: ROW.apps });
    start += width + APART;
  }

  const w = appNodes.length ? start - APART : LANE_GUTTER + PITCH;
  const x = appNodes.length ? (appNodes[0]!.x + appNodes.at(-1)!.x) / 2 : LANE_GUTTER + PITCH / 2;
  const top: MapNode[] = [{ id: 'server', kind: 'server', status: 'ok', x, y: ROW.server }];
  if (remote) top.push({ id: 'remote', kind: 'remote', status: remote, x, y: ROW.remote });

  const extra = Math.max(0, ...middle.map((n) => n.y));
  for (const n of middle) n.y += ROW.middle;
  for (const n of bottom) n.y += ROW.bottom + extra;
  const nodes = [...top, ...appNodes, ...middle, ...bottom].sort(byPlace);
  const h = nodes.at(-1)!.y + BELOW_LAST;

  const has = (kind: DeviceKind) => devices.some((d) => d.kind === kind);
  const lanes: MapGraph['lanes'] = [];
  const lane = (id: MapGraph['lanes'][number]['id'], y: number) => lanes.push({ id, x: rtl ? w - LANE_WIDTH : 0, y });
  if (appNodes.length) lane('apps', ROW.apps + 10);
  if (middle.length) lane(SOURCES.some(has) ? 'sources' : 'kiosks', ROW.middle + 3);
  if (bottom.length) lane(has('screen') ? 'screens' : 'readers', ROW.bottom + extra + 12);

  for (const n of nodes) {
    const across = Math.round(n.x);
    n.x = rtl ? w - across : across;
  }

  return { nodes, edges: join(nodes, links), lanes, w, h };
}

function join(nodes: MapNode[], links: DeviceLink[]): MapEdge[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = new Map<string, MapEdge>();

  const add = (from: string, to: string, type: MapEdge['type'], link?: DeviceLink) => {
    const a = byId.get(from);
    const b = byId.get(to);
    if (!a || !b) return;
    const id = `${type} ${from} ${to}`;
    const same = edges.get(id);
    if (same) return void (link && same.links.push(link));
    const ends = [a.status, b.status];
    let look: MapEdge['look'] = 'plain';
    if (type === 'scheduled') look = 'sched';
    // Not known to be on it, so not drawn as on it; and not known to be off either.
    else if (ends.includes('unknown')) look = 'plain';
    else if (ends.includes('offline')) look = 'down';
    else if (type === 'shows' && b.status !== 'idle') look = 'live';
    edges.set(id, { id, from, to, type, look, links: link ? [link] : [] });
  };

  add('remote', 'server', 'link');
  const fed = new Set(links.filter((l) => l.type === 'shows').map((l) => l.to));
  for (const n of nodes) {
    if (n.kind === 'app') add('server', n.id, 'link');
    else if (n.kind === 'more') add(appNode(n.app.id), n.id, 'link');
    // A screen hangs from what it shows, and from its app when it shows nothing.
    else if (n.kind === 'device' && !fed.has(n.id)) add(n.device.parentKey && byId.has(n.device.parentKey) ? n.device.parentKey : appNode(n.device.app.id), n.id, 'link');
  }
  for (const l of links) if (l.type === 'shows') add(l.from, l.to, 'shows', l);
  // One that is on right now has its line already.
  for (const l of links) if (l.type === 'scheduled' && !edges.has(`shows ${l.from} ${l.to}`)) add(l.from, l.to, 'scheduled', l);
  return [...edges.values()];
}

/** From under one device's words, `height` below its top, to just above the other. */
export function linePath(from: MapNode, to: MapNode, height: number): string {
  const y1 = from.y + height + 4;
  const y2 = to.y - 6;
  const m = (y1 + y2) / 2;
  return `M${from.x} ${y1}C${from.x} ${m} ${to.x} ${m} ${to.x} ${y2}`;
}

/** Everything up and down stream of a node, and itself. A schedule isn't a path: nothing is on it yet. */
export function onPathOf(edges: MapEdge[], id: string): Set<string> {
  const lit = new Set([id]);
  const follow = (at: string, from: 'from' | 'to', to: 'from' | 'to') => {
    for (const e of edges)
      if (e[from] === at && e.type !== 'scheduled' && !lit.has(e[to])) {
        lit.add(e[to]);
        follow(e[to], from, to);
      }
  };
  follow(id, 'to', 'from');
  follow(id, 'from', 'to');
  return lit;
}

/** A moment in the masjid's week. Day 0 is Sunday. */
interface WeekTime {
  day: number;
  minutes: number;
}
const WEEK = 7 * 1440;

/** The day and time it is in a zone, which is how a schedule is written. */
export function weekTime(zone: string, now = new Date()): WeekTime {
  let local = now;
  try {
    local = new Date(now.toLocaleString('sv-SE', { timeZone: zone || undefined }).replace(' ', 'T'));
  } catch {
    /* not a zone this browser knows: its own will do, as in components/Clock */
  }
  return { day: local.getDay(), minutes: local.getHours() * 60 + local.getMinutes() };
}

/** Minutes until a schedule next starts. Infinity when the app did not say. */
export function nextStart({ start, days }: DeviceLink, now: WeekTime): number {
  const [h, m] = (start ?? '').split(':').map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h + m)) return Infinity;
  const from = now.day * 1440 + now.minutes;
  return Math.min(...(days?.length ? days : [0, 1, 2, 3, 4, 5, 6]).map((d) => (d * 1440 + h * 60 + m - from + WEEK) % WEEK));
}

/** Whether a schedule is what its screen is showing now. */
export const isOn = (rule: DeviceLink, now: DeviceLink | undefined) =>
  now?.why === 'schedule' && now.from === rule.from && now.ruleName === rule.ruleName;

/** One screen: what is on it, every schedule for it, and the one that starts soonest. */
export function mapping(links: DeviceLink[], screen: string, at: WeekTime) {
  const now = links.find((l) => l.type === 'shows' && l.to === screen);
  const scheduled = links.filter((l) => l.type === 'scheduled' && l.to === screen);
  const [next] = scheduled.filter((l) => !isOn(l, now)).sort((a, b) => nextStart(a, at) - nextStart(b, at));
  return { now, scheduled, next };
}

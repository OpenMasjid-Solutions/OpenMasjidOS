// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What the console's map works out for itself: which devices there are when an app stops
 * answering, where each one goes, and that every line starts and ends on its device. In the
 * core's suite because packages/ui has no test runner, so what is tested here is React-free.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { topologyEveryState, topologyEveryTrouble, topologyFixture } from './fixtures/topology';

const req = createRequire(__filename);
const ui = (...p: string[]) => path.join(__dirname, '..', '..', 'ui', 'src', ...p);
const { ago, flatten, hasGone, withLastKnown } = req(ui('topology', 'devices.ts')) as typeof import('../../ui/src/topology/devices');

test('DISPLAY RESTARTING TURNS NOTHING RED: its devices stay, as "can\'t tell"', () => {
  const memory: Parameters<typeof withLastKnown>[1] = new Map();
  const before = flatten(withLastKnown(topologyFixture.apps, memory));
  const restarting = topologyFixture.apps.map((a) => (a.id === 'display' ? { ...a, status: 'unreachable' as const, snapshot: null } : a));
  const during = flatten(withLastKnown(restarting, memory));

  assert.deepEqual(during.devices.map((d) => d.key), before.devices.map((d) => d.key));
  assert.deepEqual(during.links, before.links);
  const states = (app: string) => [...new Set(during.devices.filter((d) => d.app.id === app).map((d) => `${d.state} ${d.reason}`))];
  assert.deepEqual(states('display'), ['unknown cannot-tell']);
  const off = flatten(withLastKnown(topologyFixture.apps.map((a) => ({ ...a, status: 'stopped' as const, snapshot: null })), new Map(memory)));
  assert.ok(off.devices.length && off.devices.every((d) => d.battery == null), 'nor is an old battery level given as today\'s');
  assert.ok(states('kiosk').includes('ok undefined'), 'the other app is untouched');
  assert.deepEqual(flatten(withLastKnown(topologyFixture.apps, memory)), before, 'and it is all back once it answers');
});

test('an app that never answered, or is too old to, has no devices to show', () => {
  assert.deepEqual(flatten(withLastKnown(topologyEveryTrouble.apps, new Map())), { devices: [], links: [] });

  // Nor one that was put back to a version too old to answer, whatever it had before.
  const memory: Parameters<typeof withLastKnown>[1] = new Map();
  withLastKnown(topologyFixture.apps, memory);
  const old = topologyFixture.apps.map((a) => ({ ...a, status: 'too-old' as const, snapshot: null }));
  assert.deepEqual(flatten(withLastKnown(old, memory)).devices, []);
});

test('A LINK TO A DEVICE THAT HAS GONE SAYS SO, on both pages, but not while its app cannot be asked', () => {
  const now = (apps: typeof topologyFixture.apps) => ({ apps, ...flatten(apps) });
  const all = now(topologyFixture.apps);
  assert.equal(hasGone(all.devices[0]!.key, all), false);
  assert.equal(hasGone('display:taken-down', all), true);
  assert.equal(hasGone('uninstalled:tv', all), true);
  const off = now(topologyFixture.apps.map((a) => (a.id === 'display' ? { ...a, status: 'stopped' as const, snapshot: null } : a)));
  assert.equal(hasGone('display:taken-down', off), false, 'nobody could tell us');
  assert.equal(hasGone('kiosk:taken-down', off), true, 'the other app did answer');
  for (const page of ['Devices', 'Topology']) assert.match(fs.readFileSync(ui('routes', `${page}.tsx`), 'utf8'), /hasGone\(list\.panel, [^)]*\) && \(\s*<Notice[^]*?'console\.devices\.gone'/, page);
});

test('two apps may use the same id: a device, its links and a reader\'s kiosk stay inside their own app', () => {
  const twice = [topologyFixture.apps[1]!, { ...topologyFixture.apps[1]!, id: 'kiosk-2' }];
  const { devices } = flatten(twice);
  assert.equal(new Set(devices.map((d) => d.key)).size, devices.length);
  for (const d of devices) if (d.parentKey) assert.equal(devices.find((x) => x.key === d.parentKey)?.app, d.app);
});

test('"yesterday" is the day before today, not anything up to 48 hours ago', () => {
  const now = new Date(2026, 9, 14, 16, 20).getTime();
  const said = (hours: number) => ago(new Date(now - hours * 3_600_000).toISOString(), now);
  const word = (n: number, unit: Intl.RelativeTimeFormatUnit) => new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(n, unit);
  assert.equal(said(40), word(-1, 'day'), 'just after midnight on Tuesday, asked on Wednesday');
  assert.equal(said(41), word(-2, 'day'), 'just before it, which was still Monday');
  assert.equal(said(23), word(-23, 'hour'));
  assert.equal(said(1), word(-1, 'hour'));
  assert.equal(said(0.5), word(-30, 'minute'));
  assert.equal(said(-1), word(0, 'second'), 'an app whose clock is ahead');
});

const { buildGraph, linePath, mapping, nextStart, onPathOf } = req(ui('topology', 'graph.ts')) as typeof import('../../ui/src/topology/graph');
type Apps = Parameters<typeof flatten>[0];
type Snapshot = NonNullable<Apps[number]['snapshot']>;

const [display, kiosk] = topologyFixture.apps as [Apps[number], Apps[number]];
const graph = (apps: Apps, { rtl = false, remote }: { rtl?: boolean; remote?: 'ok' | 'offline' | 'idle' } = {}) =>
  buildGraph({ apps, ...flatten(apps), remote, rtl });
type Graph = ReturnType<typeof graph>;
const withDevices = (app: Apps[number], devices: Snapshot['devices'], links: Snapshot['links'] = []): Apps[number] => ({ ...app, snapshot: { v: 1, devices, links } });
const screen = (n: number, name = `Screen ${n}`): Snapshot['devices'][number] => ({ id: `tv-${n}`, kind: 'screen', name, state: 'ok' });
const camera = (n: number, state: 'ok' | 'idle' = 'ok'): Snapshot['devices'][number] => ({ id: `cam-${n}`, kind: 'camera', name: `Camera ${n}`, state });
const node = (g: Graph, id: string) => {
  const found = g.nodes.find((n) => n.id === id);
  assert.ok(found, `${id} is drawn`);
  return found;
};
const line = (g: Graph, from: string, to: string, type = 'link') => g.edges.find((e) => e.from === from && e.to === to && e.type === type);

/** What must hold for any masjid at all: lines join devices, and nothing sits on anything else. */
function sound(g: Graph) {
  assert.equal(new Set(g.nodes.map((n) => n.id)).size, g.nodes.length);
  assert.equal(new Set(g.edges.map((e) => e.id)).size, g.edges.length);
  for (const e of g.edges) {
    const from = node(g, e.from);
    const to = node(g, e.to);
    const at = linePath(from, to, 80).match(/-?[\d.]+/g)!.map(Number);
    assert.deepEqual([at[0], at.at(-2)], [from.x, to.x], `${e.id} starts and ends on its own device`);
    assert.ok(at[1]! >= from.y + 80 && at.at(-1)! <= to.y, `${e.id} runs from under one to the top of the other`);
  }
  for (const [i, a] of g.nodes.entries())
    for (const b of g.nodes.slice(i + 1))
      assert.ok(Math.abs(a.x - b.x) >= 104 || Math.abs(a.y - b.y) >= 86, `${a.id} and ${b.id} are apart`);
  for (const n of g.nodes) assert.ok(n.x >= 52 && n.x <= g.w - 52 && n.y >= 0 && n.y < g.h, `${n.id} is on the map`);
  assert.deepEqual(g.edges.filter((e) => e.type === 'link' && e.from === 'remote').length, g.nodes.some((n) => n.id === 'remote') ? 1 : 0);
}

test('the example masjid is laid out as the example page draws it', () => {
  const g = graph(topologyFixture.apps, { remote: 'ok' });
  sound(g);
  assert.deepEqual([g.w, g.h], [104 + 7 * 122 + 49 + 3 * 122, 630]);
  assert.equal(g.nodes.length, 1 + 1 + 2 + 13 + 6);
  const xs = (y: number) => g.nodes.filter((n) => n.y === y).map((n) => n.id);
  assert.deepEqual(xs(250), ['app:display', 'app:kiosk']);
  // In use first (the lecture encoder is only scheduled, which counts), the forgotten camera last.
  assert.deepEqual(xs(375).slice(0, 7).map((id) => id.replace('display:', '')), ['tt-main', 'tt-foyer', 'cam-imam', 'cam-hall', 'enc-lec', 'enc-class', 'cam-park']);
  // Under what each one shows, so the lines cross as little as they can.
  assert.deepEqual(xs(540).slice(0, 6).map((id) => id.replace('display:', '')), ['tv-main', 'tv-foyer', 'tv-sisters', 'tv-over', 'tv-office', 'tv-class1']);
  assert.equal(node(g, 'app:display').x, 104 + (7 * 122) / 2, 'Display is over its own row');
  assert.equal(node(g, 'app:kiosk').x, node(g, 'kiosk:k2').x, 'and Kiosk over its own');
  assert.equal(node(g, 'server').x, Math.round((node(g, 'app:display').x + node(g, 'app:kiosk').x) / 2));
  assert.equal(node(g, 'kiosk:k3-reader').x, node(g, 'kiosk:k3').x, 'a reader is under its kiosk');
  assert.deepEqual(g.lanes.map((l) => l.id), ['apps', 'sources', 'screens']);
});

test('each screen has one line from what it shows, for the right reason, and a schedule that is on is not drawn twice', () => {
  const g = graph(topologyFixture.apps);
  const shows = g.edges.filter((e) => e.type === 'shows');
  assert.deepEqual(
    shows.map((e) => `${e.from} ${e.to} ${e.links[0]!.why} ${e.look}`),
    [
      'display:tt-main display:tv-main default live',
      'display:tt-foyer display:tv-foyer default live',
      'display:cam-imam display:tv-sisters schedule live',
      'display:cam-imam display:tv-over override live',
      'display:enc-class display:tv-class1 default live',
      'display:cam-hall display:tv-office default down',
    ],
  );
  assert.deepEqual(g.edges.filter((e) => e.type === 'scheduled').map((e) => `${e.from} ${e.to} ${e.look}`), [
    'display:enc-lec display:tv-main sched',
    'display:enc-lec display:tv-foyer sched',
  ]);
  assert.equal(line(g, 'app:kiosk', 'kiosk:k3')?.look, 'down');
  assert.equal(line(g, 'app:display', 'display:cam-park')?.look, 'plain', 'a camera nobody watches is not a broken one');
});

test('every state: a red line only for what is offline, a grey one for what we cannot tell, and none loses its place', () => {
  const g = graph(topologyEveryState.apps);
  sound(g);
  const look = (from: string, to: string) => line(g, `display:${from}`, `display:${to}`, 'shows')?.look;
  assert.equal(look('tt-foyer', 'tv-stairs'), 'plain', "can't tell");
  assert.equal(look('tt-foyer', 'tv-annex'), 'live', 'lit up, with old prayer times');
  assert.equal(look('cam-lib', 'tv-lib'), 'down', 'no picture is arriving');
  assert.equal(line(g, 'app:display', 'display:tv-store')?.look, 'plain', 'a screen showing nothing hangs from its app');
  assert.equal(line(g, 'kiosk:k4', 'kiosk:k4-reader')?.look, 'plain');
});

test('DISPLAY RESTARTING, OR OFF, MOVES NOTHING AND CLAIMS NOTHING', () => {
  const memory: Parameters<typeof withLastKnown>[1] = new Map();
  const before = graph(withLastKnown(topologyFixture.apps, memory));
  for (const status of ['unreachable', 'stopped'] as const) {
    const now = graph(withLastKnown([{ ...display, status, snapshot: null }, kiosk], memory));
    sound(now);
    assert.deepEqual(now.nodes.map((n) => [n.id, n.x, n.y]), before.nodes.map((n) => [n.id, n.x, n.y]));
    assert.deepEqual([...new Set(now.edges.filter((e) => e.type === 'shows').map((e) => e.look))], ['plain']);
    assert.equal(line(now, 'server', 'app:display')?.look, status === 'stopped' ? 'down' : 'plain');
  }
});

test('no Display, no Kiosk, or an app that says nothing: what is there is still drawn', () => {
  const only = graph([display]);
  sound(only);
  assert.equal(node(only, 'server').x, node(only, 'app:display').x);

  const tablets = graph([kiosk]);
  sound(tablets);
  assert.deepEqual(tablets.lanes.map((l) => l.id), ['apps', 'kiosks', 'readers']);

  const quiet = graph(topologyEveryTrouble.apps, { remote: 'offline' });
  sound(quiet);
  assert.deepEqual(quiet.nodes.map((n) => `${n.id} ${n.status}`), ['remote offline', 'server ok', 'app:display attention', 'app:kiosk offline', 'app:example-signs attention']);
  assert.equal(line(quiet, 'remote', 'server')?.look, 'down');
  assert.deepEqual(quiet.lanes.map((l) => l.id), ['apps']);

  // Display off and never heard from is still on Display's side.
  const off = graph([{ ...display, status: 'stopped', snapshot: null }, kiosk]);
  assert.ok(node(off, 'app:display').x < node(off, 'app:kiosk').x);
  assert.deepEqual(graph([]).nodes.map((n) => n.id), ['server']);
});

test('an app is placed by what it has, not by its name: one with cameras AND kiosks works too', () => {
  const both = withDevices({ ...display, id: 'signs' }, [...kiosk.snapshot!.devices, camera(1), screen(1)], [{ from: 'cam-1', to: 'tv-1', type: 'shows', why: 'default' }]);
  const g = graph([kiosk, both]);
  sound(g);
  assert.ok(node(g, 'app:signs').x < node(g, 'app:kiosk').x, 'screens come first, whatever order the apps answered in');
  assert.ok(node(g, 'signs:cam-1').x < node(g, 'signs:k1').x);

  // Two readers on one kiosk, and one whose kiosk was removed.
  const [k1, reader] = kiosk.snapshot!.devices as [Snapshot['devices'][number], Snapshot['devices'][number]];
  const readers = graph([withDevices(kiosk, [k1, reader, { ...reader, id: 'second' }, { ...reader, id: 'lost', parentId: 'gone' }])]);
  sound(readers);
  for (const id of ['k1-reader', 'second', 'lost']) node(readers, `kiosk:${id}`);
});

test('one screen', () => {
  const g = graph([withDevices(display, [camera(1), screen(1)], [{ from: 'cam-1', to: 'tv-1', type: 'shows', why: 'default' }])]);
  sound(g);
  assert.equal(new Set(g.nodes.map((n) => n.x)).size, 1, 'straight down');

  const unused = graph([withDevices(display, [camera(1), { ...screen(1), state: 'idle' }], [{ from: 'cam-1', to: 'tv-1', type: 'shows', why: 'default' }])]);
  assert.equal(line(unused, 'display:cam-1', 'display:tv-1', 'shows')?.look, 'plain', 'a screen that is not in use is not lit up');
});

test('30 screens and 15 cameras: a row past twelve goes on below itself, and the rows under it move down', () => {
  const cameras = Array.from({ length: 15 }, (_, i) => camera(i));
  const screens = Array.from({ length: 30 }, (_, i) => screen(i));
  const links = screens.map((s, i) => ({ from: `cam-${(i * 7) % 15}`, to: s.id, type: 'shows' as const, why: 'default' as const }));
  const g = graph([withDevices(display, [...cameras, ...screens], links), kiosk]);
  sound(g);
  const rows = new Map<number, number>();
  for (const n of g.nodes) if (n.id.startsWith('display:')) rows.set(n.y, (rows.get(n.y) ?? 0) + 1);
  assert.deepEqual([...rows], [[375, 8], [500, 7], [665, 10], [790, 10], [915, 10]]);
  // A row still reads from its first device to its last, so a screen is near what it shows.
  const apart = links.map((l) => Math.abs(node(g, `display:${l.from}`).x - node(g, `display:${l.to}`).x));
  assert.ok(Math.max(...apart) < 3 * 122, `the longest line spans ${Math.max(...apart)}px`);
  assert.equal(node(g, 'kiosk:k1-reader').y, 665, 'the two sides share their rows');
  const line2 = new Set(g.nodes.filter((n) => n.y === 790).map((n) => n.x));
  assert.ok(!g.nodes.some((n) => n.y === 665 && line2.has(n.x)), 'a line down to the second row passes between two of the first');
});

test('cameras nobody uses are at the end, and past four they are one node that says how many', () => {
  const used = [camera(1), screen(1)];
  const links = [{ from: 'cam-1', to: 'tv-1', type: 'shows' as const, why: 'default' as const }];
  const spare = (n: number) => Array.from({ length: n }, (_, i) => camera(10 + i, 'idle'));
  const four = graph([withDevices(display, [...spare(4), ...used], links)]);
  assert.equal(four.nodes.filter((n) => n.kind === 'device').length, 6);
  assert.equal(four.nodes.find((n) => n.y === 375)?.id, 'display:cam-1');

  const five = graph([withDevices(display, [...spare(5), { id: 'tt', kind: 'timetable', name: 'Spare timetable', state: 'idle' }, ...used], links)]);
  sound(five);
  const more = five.nodes.find((n) => n.kind === 'more');
  assert.deepEqual(more?.kind === 'more' && more.folded.map((d) => d.id), ['cam-10', 'cam-11', 'cam-12', 'cam-13', 'cam-14']);
  assert.ok(node(five, 'display:tt'), 'the device list has no timetables, so one is never folded away');
  assert.ok(line(five, 'app:display', more!.id));
  assert.equal(more?.status, 'idle');

  // While Display restarts nobody knows whether they are in use.
  const memory: Parameters<typeof withLastKnown>[1] = new Map();
  const app = withDevices(display, [...spare(5), ...used], links);
  withLastKnown([app], memory);
  assert.equal(node(graph(withLastKnown([{ ...app, status: 'unreachable', snapshot: null }], memory)), 'more:display').status, 'unknown');
});

test('right to left mirrors every device, line and row name', () => {
  for (const apps of [topologyFixture.apps, topologyEveryState.apps, topologyEveryTrouble.apps]) {
    const ltr = graph(apps, { remote: 'ok' });
    const rtl = graph(apps, { remote: 'ok', rtl: true });
    sound(rtl);
    // The same order as well: Tab still goes from the first device to the last.
    assert.deepEqual(rtl.nodes.map((n) => [n.id, ltr.w - n.x, n.y]), ltr.nodes.map((n) => [n.id, n.x, n.y]));
    assert.deepEqual([ltr.lanes[0]!.x, rtl.lanes[0]!.x], [0, ltr.w - 92]);
  }
});

test('the spotlight: everything up to the server and down to the screens, and never along a schedule', () => {
  const g = graph(topologyFixture.apps, { remote: 'ok' });
  const lit = (id: string) => [...onPathOf(g.edges, id)].sort();
  assert.deepEqual(lit('display:tv-over'), ['app:display', 'display:cam-imam', 'display:tv-over', 'remote', 'server']);
  assert.deepEqual(lit('display:cam-imam'), ['app:display', 'display:cam-imam', 'display:tv-over', 'display:tv-sisters', 'remote', 'server']);
  assert.deepEqual(lit('display:enc-lec'), ['app:display', 'display:enc-lec', 'remote', 'server']);
  assert.deepEqual(lit('kiosk:k1'), ['app:kiosk', 'kiosk:k1', 'kiosk:k1-reader', 'remote', 'server']);
  assert.equal(lit('server').length, g.nodes.length);
});

test('a screen\'s row: what it shows now, and the schedule that starts soonest', () => {
  const { links } = flatten(topologyFixture.apps);
  const friday = { day: 5, minutes: 16 * 60 + 20 };
  const row = (id: string) => mapping(links, `display:${id}`, friday);
  assert.deepEqual([row('tv-main').now?.from, row('tv-main').next?.from], ['display:tt-main', 'display:enc-lec']);
  assert.deepEqual([row('tv-sisters').now?.why, row('tv-sisters').next], ['schedule', undefined], 'the one that is on now is not also next');
  assert.equal(row('tv-sisters').scheduled.length, 1, 'but it is one of its schedules');
  assert.equal(row('nothing').now, undefined);

  const at = (start: string, days?: number[]) => ({ from: 'a', to: 'tv', type: 'scheduled' as const, start, days });
  assert.equal(nextStart(at('19:00', [5]), friday), 160);
  assert.equal(nextStart(at('12:45', [5]), friday), 7 * 1440 - 215, 'already started today, so next week');
  assert.equal(nextStart(at('06:00'), friday), 820, 'no days is every day');
  assert.equal(nextStart(at('7:pm'), friday), Infinity, 'not a time we can read');
  const late = { day: 6, minutes: 1439 };
  assert.equal(nextStart(at('00:01', [0]), late), 2, 'Saturday night into Sunday');
  const two = [at('19:00', [4]), at('18:00', [5])].map((l) => ({ ...l, to: 'tv' }));
  assert.equal(mapping(two, 'tv', friday).next?.start, '18:00');

  // The same camera twice in a week: one is on now, the other is still to come, and one line says both.
  const weekly = [{ ...at('16:00', [5]), ruleName: 'Friday lesson' }, { ...at('10:00', [6]), ruleName: 'Saturday lesson' }];
  assert.equal(mapping([{ from: 'a', to: 'tv', type: 'shows', why: 'schedule', ruleName: 'Friday lesson' }, ...weekly], 'tv', friday).next?.ruleName, 'Saturday lesson');
  const both = graph([withDevices(display, [camera(1), screen(1)], weekly.map((l) => ({ ...l, from: 'cam-1', to: 'tv-1' })))]);
  assert.deepEqual(line(both, 'display:cam-1', 'display:tv-1', 'scheduled')?.links.map((l) => l.ruleName), ['Friday lesson', 'Saturday lesson']);
});

test('A SCREEN\'S NEXT CHANGE, IN WORDS: when, what and why, and never a guess', () => {
  const React = req('react') as { createElement: (c: unknown) => unknown; useSyncExternalStore: unknown };
  const { renderToStaticMarkup } = req('react-dom/server') as { renderToStaticMarkup: (el: unknown) => string };
  React.useSyncExternalStore = (_: unknown, get: () => unknown) => get(); // the look settings have no server side
  req(ui('lib', 'i18n', 'index.ts'));
  type Device = ReturnType<typeof flatten>['devices'][number];
  type Words = Record<'nextChange' | 'nextOrScheduled', (d: Device, all: Device[], links: []) => string | null>;
  const { useDeviceWords } = req(ui('topology', 'words.ts')) as { useDeviceWords: () => Words };
  let words!: Words;
  renderToStaticMarkup(React.createElement(() => ((words = useDeviceWords()), null)));

  const { devices } = flatten(topologyFixture.apps);
  const main = devices.find((d) => d.key === 'display:tv-main')!;
  const says = (next: typeof main.next) => words.nextChange({ ...main, next }, devices, [])?.replace(/[\u2068\u2069]/g, '') ?? null;
  const at = Date.now() + 2 * 3_600_000;
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', hour12: true }).format(at);

  assert.equal(says({ at, contentId: 'enc-lec', why: 'schedule', ruleName: 'Friday lecture' }), `${time}: Lecture encoder. Schedule: Friday lecture`);
  assert.equal(says({ at, contentId: 'tt-foyer', why: 'default' }), `${time}: Foyer timetable. Usual content`);
  assert.equal(says({ at, contentId: null, why: 'schedule', ruleName: 'Night' }), `${time}: turns off. Schedule: Night`);
  assert.equal(says({ at, contentId: null, why: 'default' }), `${time}: turns off`);
  assert.equal(says({ at, contentId: 'gone', why: 'schedule' }), `${time}. On a schedule`, 'a source we were not told about is not named');
  assert.match(says({ at: at + 3 * 86_400_000, contentId: null, why: 'default' })!, /^\w{3}, \w{3} \d+, .+: turns off$/, 'another day says which');
  assert.equal(says(null), 'Nothing planned this week');
  assert.equal(says(undefined), null, "an older Display doesn't say");
  assert.equal(says({ at: Date.now() - 1000, contentId: null, why: 'default' }), null, 'one that has passed is an old answer, not the next one');
  const planned = { ...main, next: { at, contentId: null, why: 'default' as const } };
  assert.ok(words.nextOrScheduled(planned, devices, []));
  for (const status of ['stopped', 'unreachable', 'too-old'] as const)
    assert.equal(words.nextOrScheduled({ ...planned, app: { ...main.app, status } }, devices, []), null, `nothing is promised while its app is ${status}`);
  // The id is the app's own: another app's device with the same id is not it.
  assert.equal(words.nextChange({ ...main, app: { ...main.app, id: 'signs' }, next: { at, contentId: 'enc-lec', why: 'schedule' } }, devices, []), `${time}. On a schedule`);
});

test('THE MAP MEASURES ITS NODES AGAINST WHAT WAS DRAWN, or an Arabic name can take the page down', () => {
  // Inside the updater `was` stays the old one while another update waits, and the layout effect never ends.
  const map = fs.readFileSync(ui('topology', 'TopologyMap.tsx'), 'utf8');
  assert.match(map, /if \(now\.some\(\(\[id, h\]\) => heights\[id\] !== h\)\) setHeights\(/);
  assert.equal(map.split('setHeights(').length, 2, 'the only place it is set');
});

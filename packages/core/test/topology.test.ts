// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * `topology.get` (src/topology/): the platform asking each app that declares the capability
 * what its devices are. Real loopback servers stand in for the apps and the catalogue, with
 * real records in a temporary data dir; only Docker's container list is swapped.
 *
 * What must hold: one bad app never costs another its answer, "could not ask" is never
 * "turned off", nothing an app sends is passed on unchecked — a camera link with a password
 * least of all — and no name or link reaches the log.
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { topologyEveryState, topologyEveryTrouble, topologyFixture } from './fixtures/topology';
import type { TopologyResult } from '../src/topology/collect';
import type { AppTopologyV1 } from '../src/topology/snapshot';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-topology-'));
process.env.OPENMASJID_DATA_DIR = dataDir;
process.env.OPENMASJID_APP_PROXY_TARGET = '127.0.0.1';

const req = createRequire(__filename);
const { docker } = req('../src/docker/client') as { docker: { listContainers: unknown } };
const manager = req('../src/apps/manager') as typeof import('../src/apps/manager');
const catalog = req('../src/store/catalog') as typeof import('../src/store/catalog');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const { log } = req('../src/logger') as typeof import('../src/logger');
const { registerAppLink } = req('../src/fabric/appLink') as typeof import('../src/fabric/appLink');
const { readSnapshot, isMaskedLink } = req('../src/topology/snapshot') as typeof import('../src/topology/snapshot');

/** collect.ts with nothing remembered: its cache, its last look at the catalogue, its log. */
function fresh(): typeof import('../src/topology/collect') {
  delete req.cache[req.resolve('../src/fabric/ask')];
  delete req.cache[req.resolve('../src/topology/collect')];
  return req('../src/topology/collect') as typeof import('../src/topology/collect');
}

const servers: http.Server[] = [];
after(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

type Handler = (res: http.ServerResponse) => void;
interface Served {
  port: number;
  seen: { url?: string; method?: string; headers: http.IncomingHttpHeaders; body: string }[];
}
function serve(respond: Handler): Promise<Served> {
  const seen: Served['seen'] = [];
  const server = http.createServer((rq, rs) => {
    const chunks: Buffer[] = [];
    rq.on('data', (c: Buffer) => chunks.push(c));
    rq.on('end', () => {
      seen.push({ url: rq.url, method: rq.method, headers: rq.headers, body: Buffer.concat(chunks).toString('utf8') });
      respond(rs);
    });
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, seen }));
  });
}
const json =
  (body: unknown, status = 200): Handler =>
  (res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
const never: Handler = () => undefined;

const [display, kiosk] = topologyFixture.apps.map((a) => a.snapshot) as [AppTopologyV1, AppTopologyV1];
/** What the browser gets: JSON has no `undefined`. */
const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const secretOf = (id: string) => `the-own-secret-of-${id}`;
let containers: Record<string, unknown>[] = [];
let made = 0;

/** An installed app: its record, and what Docker says of it. Installed in the order made. */
function install(id: string, o: { port?: number | number[]; provides?: string[]; running?: boolean; kind?: string; name?: string } = {}) {
  const running = o.running ?? true;
  const provides = o.provides ?? ['topology'];
  const dir = path.join(dataDir, 'apps', id);
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    id,
    name: o.name ?? id,
    kind: o.kind ?? 'catalog',
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, made++)).toISOString(),
    fabricProvides: provides.length ? provides : undefined,
    ssoSecret: provides.length ? secretOf(id) : undefined,
  };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  containers.push({
    Labels: { 'com.docker.compose.project': `omos-${id}` },
    State: running ? 'running' : 'exited',
    Ports: running ? [o.port ?? []].flat().map((p) => ({ PublicPort: p, PrivatePort: 80, Type: 'tcp' })) : [],
  });
  manager.invalidateFabricIndex();
}

let warnings: string[] = [];
const realWarn = log.warn;
after(() => {
  log.warn = realWarn;
});

/** The store's catalogue, as each test wants it. Unreachable unless it says otherwise. */
let catalogue: Handler = json('down', 503);

beforeEach(async () => {
  fs.rmSync(path.join(dataDir, 'apps'), { recursive: true, force: true });
  containers = [];
  docker.listContainers = async () => containers;
  warnings = [];
  log.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
  catalogue = json('down', 503);
  catalog.clearCatalogCache();
  process.env.OPENMASJID_CATALOG_URL ??= `http://127.0.0.1:${(await serve((res) => catalogue(res))).port}/catalog.json`;
});

const statuses = (r: TopologyResult) => Object.fromEntries(r.apps.map((a) => [a.id, a.status]));

// ── who is asked, and how ────────────────────────────────────────────────────────

test('two good apps: each is asked once, on its FIRST port, as the platform, with its OWN secret', async () => {
  // Display publishes three: its control panel, a page for volunteers and the video itself.
  const [d, volunteers] = [await serve(json(display)), await serve(json(display))].sort((a, b) => a.port - b.port) as [Served, Served];
  const k = await serve(json(kiosk));
  const other = await serve(json(display));
  install('display', { port: [volunteers.port, d.port], name: 'OpenMasjid Display' });
  install('donations', { port: other.port, provides: ['billing'] });
  install('kiosk', { port: k.port, name: 'OpenMasjid Kiosk' });

  const r = await fresh().collectTopology();

  assert.deepEqual(wire(r.apps), wire(topologyFixture.apps), 'what the apps said, in the order they were installed');
  assert.match(r.generatedAt, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  assert.equal(d.seen.length, 1);
  assert.equal(volunteers.seen.length, 0);
  assert.equal(other.seen.length, 0, 'an app that does not declare the capability is never asked');
  const call = d.seen[0]!;
  assert.equal(`${call.method} ${call.url}`, 'POST /fabric/topology/snapshot');
  assert.equal(call.headers['x-openmasjid-app-secret'], secretOf('display'));
  assert.equal(k.seen[0]!.headers['x-openmasjid-app-secret'], secretOf('kiosk'));
  assert.equal(call.headers['x-openmasjid-caller-app'], 'omos:platform', 'a caller no app id can ever be');
  assert.equal(call.headers.cookie, undefined);
});

test('an app is found by its capability, whatever it is called', async () => {
  const s = await serve(json({ v: 1, devices: [{ id: 'a', kind: 'screen', name: 'Sign', state: 'ok' }], links: [] }));
  install('somebody-elses-signs', { port: s.port });
  assert.deepEqual(statuses(await fresh().collectTopology()), { 'somebody-elses-signs': 'ok' });
  for (const file of ['topology/collect.ts', 'giving/collect.ts', 'fabric/ask.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
    assert.doesNotMatch(src, /['"`](display|kiosk|donations)['"`]/, 'no app is known by name');
  }
});

// ── one bad app never costs another its answer ───────────────────────────────────

test('ONE APP DOWN, SLOW, OVERSIZED OR BROKEN leaves the others alone', async () => {
  const good = await serve(json(kiosk));
  const closed = await serve(never);
  await new Promise<void>((r) => servers.pop()!.close(() => r())); // nothing listens there now
  const cases: Record<string, Handler | number> = {
    down: closed.port,
    slow: never,
    trickle: (res) => {
      // Always one more byte: an idle timer never fires on this.
      res.writeHead(200);
      const t = setInterval(() => res.write(' '), 10);
      res.on('close', () => clearInterval(t));
    },
    oversized: json({ ...display, padding: 'x'.repeat(300 * 1024) }),
    html: json('<!doctype html><title>Imam camera</title>'),
    error: json({ error: 'Imam camera is broken' }, 500),
    refused: json({ error: 'no' }, 401),
    redirect: (res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${good.port}/` });
      res.end();
    },
    'v1-without-devices': json({ v: 1 }),
    'v1-all-bad': json({ v: 1, devices: [{ kind: 'screen' }, 7], links: [] }),
    'not-an-object': json([display]),
  };
  for (const [id, how] of Object.entries(cases)) {
    install(id, { port: typeof how === 'number' ? how : (await serve(how)).port });
  }
  install('no-port', {});
  install('kiosk', { port: good.port });

  const started = performance.now();
  const r = await fresh().collectTopology({ appTimeoutMs: 200 });
  const took = performance.now() - started;

  assert.ok(took < 2_000, `each is waited for at most its own limit (took ${Math.round(took)} ms)`);
  const { kiosk: kioskStatus, ...bad } = statuses(r);
  assert.equal(kioskStatus, 'ok');
  assert.deepEqual(wire(r.apps.find((a) => a.id === 'kiosk')!.snapshot), kiosk);
  assert.deepEqual(bad, Object.fromEntries([...Object.keys(cases), 'no-port'].map((id) => [id, 'unreachable'])));
  assert.ok(r.apps.filter((a) => a.id !== 'kiosk').every((a) => a.snapshot === null && a.running));
  assert.equal(good.seen.length, 1, 'and a redirect is never followed');
});

test('the apps are asked at the same time, not one after another', async () => {
  // Neither answers until both have been asked.
  const waiting: http.ServerResponse[] = [];
  const both: Handler = (res) => {
    waiting.push(res);
    if (waiting.length === 2) for (const r of waiting) json(display)(r);
  };
  install('one', { port: (await serve(both)).port });
  install('two', { port: (await serve(both)).port });
  assert.deepEqual(statuses(await fresh().collectTopology({ appTimeoutMs: 1_000 })), { one: 'ok', two: 'ok' });
});

test('the limits are 3 seconds an app, 3 for Docker, 1 for the catalogue, and 256 KB', () => {
  const [ask, collect] = ['fabric/ask.ts', 'topology/collect.ts'].map((f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'));
  assert.match(ask!, /const APP_TIMEOUT_MS = 3_000;/);
  assert.match(ask!, /const DOCKER_TIMEOUT_MS = 3_000;/);
  assert.match(collect!, /const CATALOG_TIMEOUT_MS = 1_000;/);
  assert.doesNotMatch(ask! + collect!, /maxResponseBytes|http\.request|fetch\(/, "the shared client, with its own cap, and no other");
});

// ── turned off, too old, and "could not ask" ─────────────────────────────────────

test('an app that is turned off is "stopped", and is not asked', async () => {
  const s = await serve(json(display));
  install('display', { port: s.port, running: false });
  const r = await fresh().collectTopology();
  assert.deepEqual(r.apps, [{ id: 'display', name: 'display', running: false, status: 'stopped', snapshot: null }]);
  assert.equal(s.seen.length, 0);
});

test('TOO OLD: a 404, or a snapshot in another version', async () => {
  install('no-route', { port: (await serve(json({ error: 'Not found' }, 404))).port });
  install('next-version', { port: (await serve(json({ v: 2, screens: [] }))).port });
  assert.deepEqual(statuses(await fresh().collectTopology()), { 'no-route': 'too-old', 'next-version': 'too-old' });
});

test('TOO OLD: a Display from before the map, whose sign-in answers for the route it does not have', async () => {
  install('display', { port: (await serve(json({ error: 'Please sign in.' }, 401))).port });
  install('refused', { port: (await serve(json({ error: 'forbidden' }, 401))).port }); // the secret did not match: not its age
  assert.deepEqual(statuses(await fresh().collectTopology()), { display: 'too-old', refused: 'unreachable' });
});

const STORE = {
  apps: [
    { id: 'display', name: 'D', version: '2.0.0', compose: '', fabric: { provides: [{ capability: 'topology' }] } },
    { id: 'pasted', name: 'P', version: '2.0.0', compose: '', fabric: { provides: [{ capability: 'topology' }] } },
    { id: 'donations', name: 'O', version: '2.0.0', compose: '', fabric: { provides: [{ capability: 'billing' }] } },
    { id: 'students', name: 'S', version: '2.0.0', compose: '', fabric: { provides: 'topology' } },
    { id: 'companion', name: 'C', version: '2.0.0', compose: '', fabric: null },
  ],
};

test('TOO OLD: the installed version does not declare it, but the one in the store does', async () => {
  catalogue = json(STORE);
  await catalog.fetchCatalog(true);
  install('display', { provides: [], port: 1 });
  install('donations', { provides: ['billing'], port: 1 });
  install('students', { provides: [], port: 1 });
  install('companion', { provides: [], port: 1 });
  install('not-in-the-store', { provides: [], port: 1 });
  // Same id, but not the store's app: there is no newer version of it to offer.
  install('pasted', { provides: [], port: 1, kind: 'custom' });
  const r = await fresh().collectTopology();
  assert.deepEqual(r.apps, [{ id: 'display', name: 'display', running: true, status: 'too-old', snapshot: null }]);
});

test('THE FIRST ANSWER AFTER A RESTART already knows an app is too old, if the catalogue answers in time', async () => {
  // Nothing has read the catalogue yet, and it takes a moment. Without the wait this answer
  // is "no app with devices", and the page says so until its next poll.
  catalogue = (res) => void setTimeout(() => json(STORE)(res), 100);
  install('display', { provides: [], port: 1 });
  assert.deepEqual(statuses(await fresh().getTopology()), { display: 'too-old' });
});

test('A CATALOGUE THAT CANNOT BE READ costs one answer a bounded wait, and never fails one', async (t) => {
  const good = await serve(json(kiosk));
  install('display', { provides: [], port: 1 });
  install('kiosk', { port: good.port });
  const { collectTopology } = fresh();
  catalogue = never;
  const timed = async (catalogTimeoutMs: number) => {
    const started = performance.now();
    assert.deepEqual(statuses(await collectTopology({ catalogTimeoutMs })), { kiosk: 'ok' }, 'the app it would have told us about is left out');
    return performance.now() - started;
  };
  const first = await timed(300);
  assert.ok(first > 250 && first < 1_500, `it waits, but not for ever (${Math.round(first)} ms)`);
  assert.ok((await timed(60_000)) < 2_000, 'and the next, ten seconds on, does not wait at all');

  // An offline masjid with the page left open for an hour: every try is a warning with a stack.
  catalogue = json('down', 503);
  const offline = fresh().collectTopology;
  let clock = performance.now();
  t.mock.method(performance, 'now', () => clock);
  for (let i = 0; i < 360; i++, clock += 10_000) assert.deepEqual(statuses(await offline()), { kiosk: 'ok' });
  await new Promise((r) => setTimeout(r, 50));
  const complaints = warnings.filter((w) => /catalog/.test(w)).length;
  assert.ok(complaints >= 1 && complaints <= 6, `not asked, and not complained about, on every poll (${complaints})`);
});

test('COULD NOT ASK DOCKER is "unreachable", never "stopped"', async () => {
  const s = await serve(json(display));
  install('display', { port: s.port, name: 'OpenMasjid Display' });
  docker.listContainers = async () => {
    throw new Error('connect ENOENT /var/run/docker.sock');
  };
  const r = await fresh().collectTopology();
  assert.deepEqual(r.apps, [{ id: 'display', name: 'OpenMasjid Display', running: false, status: 'unreachable', snapshot: null }]);
});

test('A DOCKER THAT NEVER ANSWERS costs a bounded wait, and one request however often we are asked', async () => {
  const s = await serve(json(display));
  install('display', { port: s.port });
  let asked = 0;
  let answer = (_: unknown) => {};
  docker.listContainers = () => {
    asked++;
    return new Promise((resolve) => (answer = resolve));
  };
  const { collectTopology } = fresh();
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(statuses(await collectTopology({ dockerTimeoutMs: 20 })), { display: 'unreachable' });
  }
  assert.equal(asked, 1);
  answer(containers);
  docker.listContainers = async () => containers;
  assert.deepEqual(statuses(await collectTopology()), { display: 'ok' }, 'and it recovers when Docker does');
});

// ── one answer, shared ───────────────────────────────────────────────────────────

test('concurrent callers share one collection, and its answer for 5 seconds', async () => {
  const s = await serve(json(display));
  install('display', { port: s.port });
  const { getTopology } = fresh();
  const [a, b] = await Promise.all([getTopology(), getTopology()]);
  assert.equal(a, b);
  await getTopology(performance.now() + 4_900);
  assert.equal(s.seen.length, 1);
  const later = await getTopology(performance.now() + 5_100);
  assert.equal(s.seen.length, 2);
  assert.notEqual(later, a);
});

test('a collection that failed is not shared: the next caller asks again', async () => {
  const s = await serve(json(display));
  install('display', { port: s.port });
  const { getTopology } = fresh();
  docker.listContainers = async () => null; // not a list: the one way listing the apps throws
  await assert.rejects(getTopology());
  docker.listContainers = async () => containers;
  assert.deepEqual(statuses(await getTopology()), { display: 'ok' });
});

// ── what an app says is checked ──────────────────────────────────────────────────

const read = (devices: unknown[], links: unknown[] = []) => {
  const r = readSnapshot({ v: 1, devices, links });
  assert.ok(r && r !== 'too-old', 'expected a snapshot');
  return { ...wire(r.snapshot), leftOut: r.leftOut, unmasked: r.unmasked };
};
const cam = { id: 'cam', kind: 'camera', name: 'Imam camera', state: 'ok' };
const tv = { id: 'tv', kind: 'screen', name: 'Main hall screen', state: 'ok' };

test('AN UNMASKED url FIELD IS DROPPED, and so is anything else the contract does not have', async () => {
  const s = await serve(
    json({
      ...display,
      secret: 'hunter2',
      devices: [{ ...cam, url: 'rtsp://admin:hunter2@10.0.20.11/stream', password: 'hunter2', webToken: 'hunter2' }, tv],
      links: [{ from: 'cam', to: 'tv', type: 'shows', url: 'rtsp://admin:hunter2@10.0.20.11/stream' }],
    }),
  );
  install('display', { port: s.port });
  const r = await fresh().collectTopology();
  assert.doesNotMatch(JSON.stringify(r), /hunter2|url|rtsp/);
  assert.deepEqual(wire(r.apps[0]!.snapshot), { v: 1, devices: [cam, tv], links: [{ from: 'cam', to: 'tv', type: 'shows' }] });
});

test('A LINK THAT IS NOT FULLY MASKED IS DROPPED — and the camera is kept', () => {
  const B = '••••••';
  const leaky = [
    'rtsp://user:hunter2@10.0.20.11/stream',
    'rtsp://user:hunter2@10.0.20.11:554',
    `rtsp://user:${B}@10.0.20.11:554/${B}`,
    `rtsp://${B}:hunter2@10.0.20.11:554/${B}`,
    `rtsp://${B}@10.0.20.11:554/${B}?token=hunter2`,
    `rtsp://10.0.20.11:554?token=hunter2`,
    'rtsps://10.0.20.11:7441/hunter2',
    'rtsp://10.0.20.11/123456',
    `rtsps://10.0.20.11:7441/${B}/hunter2`,
    `rtsps://10.0.20.11:7441/${B}#hunter2`,
    'rtsp://user%3Ahunter2%4010.0.20.11/',
    'rtsp://user%3Ahunter2@10.0.20.11/',
    `rtsp://10.0.20.11/${B}%68unter2`,
    'rtsp:user:hunter2@10.0.20.11/stream',
    'rtsp:/user:hunter2@10.0.20.11/stream',
    'user:hunter2@10.0.20.11/stream',
    `rtsp://${B}@user:hunter2@10.0.20.11/${B}`,
    `rtsp://10.0.20.11\\@hunter2/${B}`,
    `rtsp://10.0.20.11/${B}\nhunter2`,
    // An ordinary-looking path is not told apart from a password. It has to be masked too.
    'rtsp://10.0.20.31:554/live',
    // Not leaks, only no use to anybody. Display sends the second for an address it cannot read.
    '',
    B,
  ];
  for (const link of leaky) {
    assert.equal(isMaskedLink(link), false, `must be refused: ${link}`);
    const r = read([{ ...cam, link }]);
    assert.deepEqual(r.devices, [cam], 'only the link goes');
    assert.equal(r.unmasked, link !== '' && link !== B, 'and its author can be told');
  }
  const masked = [
    `rtsp://${B}@10.0.20.11:554/${B}`,
    `rtsps://${B}:${B}@cam-1.example:7441/${B}?${B}`,
    `rtsp://10.0.20.31:554/${B}`,
    'rtsp://10.0.20.31',
    `rtsp://${B}@[fd00::12]:554/${B}`,
    `rtsp://${B}`, // Display's answer when it cannot tell the host from the password
  ];
  for (const link of masked) {
    const r = read([{ ...cam, link }]);
    assert.deepEqual(r.devices, [{ ...cam, link }], link);
    assert.equal(r.unmasked, false);
  }
  // A quarter of a megabyte of bullets must not tie the daemon up in the pattern.
  const started = performance.now();
  assert.equal(isMaskedLink(`rtsp://${'•'.repeat(80_000)}!`), false);
  assert.ok(performance.now() - started < 1_000);
});

test('one bad device costs itself, not the others; a bad detail costs only that detail', () => {
  const r = read([
    cam,
    null,
    'Imam camera',
    { ...cam, id: '' },
    { ...cam, id: 'x'.repeat(129) },
    { id: 'no-kind', name: 'x', state: 'ok' },
    { ...cam, id: 'odd', kind: 'toaster' },
    { ...tv, room: 7, reason: 'because', quality: '4k', mode: 'x', lastSeen: 'yesterday', rotation: '45', version: {}, serial: null },
    { ...tv, id: 'tv2', state: 'on fire' },
  ]);
  assert.deepEqual(r.devices, [cam, tv, { ...tv, id: 'tv2', state: 'unknown' }]);
  assert.equal(r.leftOut, true);
  assert.equal(read([cam, tv]).leftOut, false);
});

test('a name nobody could see is no name, and no text can turn the words beside it around', () => {
  // Escapes on purpose: written out, these are invisible here too.
  for (const name of ['', '   ', '\u0000\u202e\u2066', '\u200b', '\u200e']) {
    const r = read([cam, { ...tv, name }]);
    assert.deepEqual(r.devices, [cam], JSON.stringify(name));
    assert.equal(r.leftOut, true);
  }
  const r = read([{ ...cam, name: '\u202egnp.exe\u0000\u0007\n\u2066 x \u2069', room: ' \u202b ' }, { ...tv, name: 'قاعة الصلاة 2', room: '\u{1f468}\u200d\u{1f467}' }]);
  assert.deepEqual(r.devices, [{ ...cam, name: 'gnp.exe     x' }, { ...tv, name: 'قاعة الصلاة 2', room: '\u{1f468}\u200d\u{1f467}' }]);
  assert.equal(r.leftOut, false, 'a blank room costs only the room');
});

test('the first of two devices with the same id is the one', () => {
  assert.deepEqual(read([cam, { ...cam, name: 'Another' }]).devices, [cam]);
});

test('a battery that is not a percentage is "not reported", and only a card reader has one', () => {
  const reader = { id: 'r', kind: 'reader', name: 'Card reader', state: 'ok' };
  const battery = (b: unknown) => read([{ ...reader, battery: b }]).devices[0]!.battery;
  assert.equal(battery(-1), null);
  assert.equal(battery(101), null);
  assert.equal(battery('81'), null);
  assert.equal(battery(null), null);
  assert.equal(battery(0), 0);
  assert.equal(battery(100), 100);
  assert.ok(!('battery' in read([reader]).devices[0]!), 'and none sent is none, not null');
  assert.ok(!('battery' in read([{ id: 'k', kind: 'kiosk', name: 'K', state: 'ok', battery: 92 }]).devices[0]!));
});

test('parentId only ever takes a card reader to a kiosk that is there', () => {
  const kiosk = { id: 'k', kind: 'kiosk', name: 'Kiosk', state: 'ok' };
  const reader = { id: 'r', kind: 'reader', name: 'Card reader', state: 'ok' };
  assert.deepEqual(read([{ ...reader, parentId: 'k' }, kiosk]).devices[0], { ...reader, parentId: 'k' });
  assert.deepEqual(read([{ ...reader, parentId: 'gone' }, kiosk]).devices[0], reader, 'kept, on its own');
  assert.deepEqual(read([{ ...reader, parentId: 'r' }]).devices[0], reader, 'never a loop');
  assert.deepEqual(read([kiosk, { ...tv, parentId: 'k' }]).devices[1], tv);
});

test('a link joins a source to a screen, both of them there, or it goes', () => {
  const shows = { from: 'cam', to: 'tv', type: 'shows' };
  const r = read(
    [cam, tv],
    [
      shows,
      { ...shows, from: 'gone' },
      { ...shows, to: 'gone' },
      { from: 'tv', to: 'cam', type: 'shows' },
      { from: 'tv', to: 'tv', type: 'shows' },
      { ...shows, type: 'mirrors' },
      null,
      { ...shows, type: 'scheduled', why: 'x', ruleName: 7, until: 1e300, days: [5, 9], start: 12, end: '18:00' },
      { ...shows, why: 'override', until: null },
    ],
  );
  assert.deepEqual(r.links, [shows, { ...shows, type: 'scheduled', end: '18:00' }, { ...shows, why: 'override', until: null }]);
  assert.equal(r.leftOut, true);
});

test('every list and every string is bounded', () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ ...tv, id: `tv${i}` }));
  const links = Array.from({ length: 2_100 }, (_, i) => ({ from: 'cam', to: `tv${i % 400}`, type: 'scheduled' }));
  const r = read([cam, ...many], links);
  assert.equal(r.devices.length, 500);
  assert.equal(r.links.length, 2_000);
  assert.equal(r.leftOut, true);

  const long = 'x'.repeat(5_000);
  const wordy = read(
    [{ ...cam, name: long, room: long, version: long, serial: long, parentId: long, lastSeen: `2026-12-25T16:20:00.${'0'.repeat(5_000)}Z` }, tv],
    [{ from: 'cam', to: 'tv', type: 'shows', ruleName: long, start: long, end: long }],
  );
  assert.ok(JSON.stringify(wordy).length < 1_000, 'a name that is too long is cut, not refused');
  assert.equal(wordy.devices[0]!.name.length, 120);
});

// ── who may see it ───────────────────────────────────────────────────────────────

test('ANOTHER APP CANNOT READ IT, OR WHAT WAS GIVEN, THROUGH THE BROKER, even with both grants in place', async () => {
  // Declaring them is how an app is asked, so parseFabric must take them…
  const provides = ['topology', 'giving-stats', 'giving', 'timetable'];
  assert.deepEqual(manager.parseFabric({ provides: provides.map((capability) => ({ capability })) }, 'display').provides, provides);
  // …but grants come from manifests alone, and these name every camera and room, and every total.
  const s = await serve(json(display));
  const base = { sso: false, notify: false, stripe: false, stripeAccounts: [], domain: false, email: false, whatsapp: false };
  const app = Fastify();
  registerAppLink(app, {
    resolveCaller: () => ({ ...base, id: 'nosy', name: 'nosy', provides: [], consumes: provides.map((c) => `display/${c}`) }),
    getTargetApp: () => ({ ...base, id: 'display', name: 'Display', provides, consumes: [] }),
    getTargetSecret: () => secretOf('display'),
    getTarget: async () => ({ running: true, port: s.port }),
    targetHost: '127.0.0.1',
  });
  const call = (p: string) => app.inject({ method: 'POST', url: `/api/fabric/app/display/${p}`, headers: { 'x-openmasjid-app-secret': 'x' }, payload: {} });
  // giving/stats is the one that would reach the address the platform asks, /fabric/giving/stats.
  for (const spelling of ['topology/snapshot', '%74opology/snapshot', 'topology/anything', 'giving-stats/stats', '%67iving-stats/stats', 'giving/stats']) {
    const r = await call(spelling);
    assert.equal(r.statusCode, 403, spelling);
    assert.equal((r.json() as { fabric_error: { code: string } }).fabric_error.code, 'not_granted');
  }
  assert.equal(s.seen.length, 0, 'the app is never even asked');
  assert.equal((await call('timetable/list')).statusCode, 200, 'its other capabilities work as before');
  await app.close();
});

test('topology.get needs somebody signed in', async () => {
  const s = await serve(json(display));
  install('display', { port: s.port });
  const { appRouter } = req('../src/trpc/router') as typeof import('../src/trpc/router');
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  const admin = { username: 'admin', sessionToken: token, csrf, handedOver: false };
  const as = (ctx: object) => appRouter.createCaller(ctx as never).topology.get();
  await assert.rejects(as({ ...admin, username: null }), /sign in/);
  await assert.rejects(as({ ...admin, csrf: 'not-the-key' }), /sign in/);
  await assert.rejects(as({ ...admin, handedOver: true }), /sign in/, 'from outside, only while remote administration is on');
  assert.equal(s.seen.length, 0);
  assert.deepEqual(statuses(await as(admin)), { display: 'ok' });
});

test('NOTHING AN APP SAID IS LOGGED, and the same trouble is written down once', async () => {
  const secret = 'Imam camera rtsp://admin:hunter2@10.0.20.11/stream';
  install('broken', { port: (await serve(json(`{"v":1,"devices":[{"name":"${secret}"`))).port });
  install('failing', { port: (await serve(json({ error: secret }, 500))).port });
  install('untidy', { port: (await serve(json({ v: 1, devices: [{ ...cam, name: secret }, { name: secret }], links: [] }))).port });
  install('leaky', { port: (await serve(json({ v: 1, devices: [{ ...cam, name: secret, link: 'rtsp://admin:hunter2@10.0.20.11/stream' }], links: [] }))).port });
  install('fine', { port: (await serve(json(display))).port });
  const { collectTopology } = fresh();
  for (let i = 0; i < 3; i++) await collectTopology();
  assert.deepEqual(
    warnings.filter((w) => /Topology/.test(w)).sort(),
    [
      'Topology: broken (bad_response).',
      'Topology: failing (http_500).',
      'Topology: leaky (link_not_masked).',
      'Topology: untidy (partly_invalid).',
    ],
  );
  assert.doesNotMatch(warnings.join('\n'), /hunter2|Imam|Main hall|rtsp|10\.0\.20/);
});

// ── the contract, and the fixture the UI is built on ─────────────────────────────

test('the types are the ones in the contract', () => {
  // Checked by `npm run lint`: either direction failing is a compile error here.
  interface Contract {
    v: 1;
    devices: {
      id: string;
      kind: 'timetable' | 'camera' | 'encoder' | 'screen' | 'kiosk' | 'reader';
      name: string;
      room?: string;
      state: 'ok' | 'attention' | 'offline' | 'idle' | 'unknown';
      reason?: 'off' | 'disabled' | 'not-mapped' | 'no-picture' | 'not-seen' | 'battery-low' | 'not-connected' | 'cannot-tell';
      parentId?: string;
      quality?: '720p' | '1080p';
      mode?: 'direct' | 'normalize';
      link?: string;
      battery?: number | null;
      lastSeen?: string;
      version?: string;
      serial?: string;
      rotation?: '0' | '90' | '180' | '270';
      next?: { at: number; contentId: string | null; why: 'default' | 'schedule' | 'override'; ruleName?: string } | null;
    }[];
    links: {
      from: string;
      to: string;
      type: 'shows' | 'scheduled';
      why?: 'default' | 'schedule' | 'override';
      ruleName?: string;
      until?: number | null;
      days?: number[];
      start?: string;
      end?: string;
    }[];
  }
  type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  const device: Same<Contract['devices'][number], AppTopologyV1['devices'][number]> = true;
  const link: Same<Contract['links'][number], AppTopologyV1['links'][number]> = true;
  const v: Same<Contract['v'], AppTopologyV1['v']> = true;
  assert.ok(device && link && v);
});

test("A SCREEN'S NEXT CHANGE is kept as it was said, and a broken one costs only itself", () => {
  const read = (next: unknown, kind = 'screen') => {
    const r = readSnapshot({ v: 1, devices: [{ id: 'a', kind, name: 'Hall', state: 'ok', next }], links: [] });
    assert.ok(r && r !== 'too-old');
    return r.snapshot.devices[0]!;
  };
  const at = Date.UTC(2026, 11, 25, 19);
  assert.deepEqual(read({ at, contentId: 'cam', why: 'schedule', ruleName: 'Jumuah', extra: 1 }).next, { at, contentId: 'cam', why: 'schedule', ruleName: 'Jumuah' });
  assert.deepEqual(read({ at, contentId: null, why: 'default' }).next, { at, contentId: null, why: 'default' }, 'null: it turns off');
  assert.equal(read(null).next, null, 'null: nothing planned');
  for (const bad of [undefined, { at: 'soon', contentId: 'cam', why: 'default' }, { at }, 'later', { at, contentId: 'cam', why: 'magic' }]) {
    assert.equal(read(bad).next, undefined, JSON.stringify(bad));
    assert.equal(read(bad).name, 'Hall');
  }
  assert.equal('next' in read({ at, contentId: 'cam', why: 'schedule' }, 'camera'), false, 'only a screen has one');
});

test('the fixture is what the core would really answer, and has one of everything', () => {
  for (const app of [...topologyFixture.apps, ...topologyEveryState.apps]) {
    const r = readSnapshot(app.snapshot);
    assert.ok(r && r !== 'too-old');
    assert.deepEqual(wire(r.snapshot), wire(app.snapshot), 'it survives the check unchanged, masked links included');
    assert.equal(r.leftOut, false);
  }
  const all = topologyEveryState.apps.flatMap((a) => a.snapshot!.devices);
  const of = (key: 'kind' | 'state' | 'reason') => [...new Set(all.map((d) => d[key]))].filter(Boolean).sort();
  assert.deepEqual(of('kind'), ['camera', 'encoder', 'kiosk', 'reader', 'screen', 'timetable']);
  assert.deepEqual(of('state'), ['attention', 'idle', 'offline', 'ok', 'unknown']);
  assert.deepEqual(of('reason'), [
    'battery-low', 'cannot-tell', 'disabled', 'no-picture', 'not-connected', 'not-mapped', 'not-seen', 'off',
  ]);
  const status = [...topologyEveryState.apps, ...topologyEveryTrouble.apps].map((a) => a.status);
  assert.deepEqual([...new Set(status)].sort(), ['ok', 'stopped', 'too-old', 'unreachable']);
});

test('THE INVENTED MASJID NEVER SHIPS: a page loads the fixture only in development', () => {
  // A plain import builds without a word, and puts it in the product.
  const ships = (src: string) =>
    /\b(?:import|export)\s+(?!type\b)[^'"();]*['"][^'"]*core\/test\//.test(src) ||
    (/\bimport\(\s*['"][^'"]*core\/test\//.test(src) && !src.includes('import.meta.env.DEV'));
  const from = "'../../../core/test/fixtures/topology'";
  assert.ok(ships(`import { topologyFixture } from ${from};`));
  assert.ok(ships(`import {\n  topologyFixture,\n} from ${from};`));
  assert.ok(ships(`const f = await import(${from});`));
  assert.ok(!ships(`if (import.meta.env.DEV) void import(${from}).then(use);`));
  assert.ok(!ships(`import type { topologyFixture } from ${from};`));

  const ui = path.join(__dirname, '..', '..', 'ui', 'src');
  const files = (fs.readdirSync(ui, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 50, 'found the pages');
  assert.deepEqual(files.filter((f) => ships(fs.readFileSync(path.join(ui, f), 'utf8'))), []);
});

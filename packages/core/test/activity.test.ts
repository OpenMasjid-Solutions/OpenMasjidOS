// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The activity log: what it keeps, how much of it, and above all what it never holds — a
 * donor, an amount, a student, the words an app sent, an address, a password tried.
 *
 * Docker is a stand-in: its API on a socket, its command line a script on PATH.
 */
import { after, afterEach, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { ActivityEvent, ActivityItem } from '../src/activity/events';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-activity-'));
process.env.OPENMASJID_DATA_DIR = DATA;
process.env.DOCKER_SOCKET = path.join(DATA, 'docker.sock');

// ── timers this file runs by hand ───────────────────────────────────────────────
// Long waits are parked, the few-second ones (an app settling, a wrong password) are skipped.
const wait = globalThis.setTimeout;
let parked: { run: () => void; ms: number }[] = [];
let ticks: (() => void)[] = [];
globalThis.setTimeout = ((run: () => void, ms = 0) => {
  if (ms <= 60_000) return wait(run, ms >= 400 && ms <= 5_000 ? 0 : ms);
  parked.push({ run, ms });
  return { unref() {} };
}) as never;
globalThis.setInterval = ((run: () => void) => {
  ticks.push(run);
  return { unref() {} };
}) as never;

const settled = () => new Promise((r) => setImmediate(() => setImmediate(r)));
/** Run what is due when five minutes have passed. */
async function fiveMinutes(): Promise<void> {
  await settled();
  for (const p of parked.splice(0)) p.run();
}

afterEach(settled); // no save of one test's log lands on the next one's file

const req = createRequire(__filename);
type Store = typeof import('../src/activity/store');
const STORE = req.resolve('../src/activity/store');
const FILE = path.join(DATA, '.records', 'activity.json');
const onDisk = () => JSON.parse(fs.readFileSync(FILE, 'utf8')) as { version?: string; items: ActivityItem[] };

/** The log as a server starting now would find it, with `file` on its disk. */
function boot(file?: unknown): Store {
  parked = [];
  if (file !== undefined) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, typeof file === 'string' ? file : JSON.stringify(file));
  }
  delete req.cache[STORE];
  return req(STORE) as Store;
}
const fresh = (): Store => boot({ items: [] });
const all = (s: Store) => {
  const out: ActivityItem[] = [];
  let cursor: string | undefined;
  do {
    const page = s.listActivity({ range: '1M', cursor });
    out.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return out;
};
const said = (s: Store) => all(s).map((e) => e.event);

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-10-20T12:00:00.000Z');
/** Run `fn` with the clock in its hands. */
async function atTime(now: number, fn: (go: (ms: number) => void) => void | Promise<void>): Promise<void> {
  mock.timers.enable({ apis: ['Date'], now });
  try {
    await fn((ms) => mock.timers.setTime(ms));
  } finally {
    mock.timers.reset();
  }
}
const entry = (at: number, event: ActivityEvent = 'app.started', params: object = { app: 'Display' }) => ({
  id: String(at),
  at: new Date(at).toISOString(),
  event,
  params,
  importance: 1,
});

// ── what it keeps ───────────────────────────────────────────────────────────────

test('it is written at most every five minutes, for its owner only, and read back at the next start', async () => {
  fs.rmSync(path.dirname(FILE), { recursive: true, force: true });
  const s = boot();
  s.recordActivity('app.installed', { app: 'Donations', version: '1.2.0' }, { app: 'donations' });
  assert.equal(fs.existsSync(FILE), false, 'what is being recorded waited for the disk');
  await settled();
  assert.equal(onDisk().items.length, 1, 'the first one is saved at once');
  if (process.platform !== 'win32') assert.equal(fs.statSync(FILE).mode & 0o777, 0o600);

  for (let i = 0; i < 50; i++) s.recordActivity('app.restarted', { app: 'Donations' }, { app: 'donations' });
  await settled();
  assert.equal(onDisk().items.length, 1, 'and nothing after it for a while');
  assert.equal(parked.length, 1, 'one save is waiting, not fifty');
  assert.ok(parked[0]!.ms > 4 * MIN && parked[0]!.ms <= 5 * MIN);
  await fiveMinutes();
  assert.equal(onDisk().items.length, 51);

  const again = boot();
  assert.deepEqual(all(again), all(s));
  assert.deepEqual(all(again).at(-1), {
    id: onDisk().items[0]!.id,
    at: onDisk().items[0]!.at,
    category: 'apps',
    event: 'app.installed',
    params: { app: 'Donations', version: '1.2.0' },
    importance: 1,
    subject: { type: 'app', id: 'donations' },
  });
});

test('nothing over 30 days old is shown, or kept', async () => {
  await atTime(NOW, async () => {
    const s = boot({ items: [entry(NOW - 31 * DAY), entry(NOW - 29 * DAY), entry(NOW - 2 * DAY), entry(NOW - MIN)] });
    assert.equal(all(s).length, 3);
    assert.equal(s.listActivity({ range: '1W' }).items.length, 2);
    assert.equal(s.listActivity({ range: '3D' }).items.length, 2);
    assert.equal(s.listActivity({ range: '1D' }).items.length, 1);
    // A day on, on a machine where nothing else happens.
    ticks = [];
    s.recordStart();
    await settled();
    mock.method(performance, 'now', () => DAY);
    ticks[0]!();
    assert.equal(onDisk().items.some((e) => Date.parse(e.at) < NOW - 30 * DAY), false);
    assert.equal(onDisk().items.length, 4);
    mock.restoreAll();
  });
});

test('A CLOCK THAT JUMPS DOES NOT LOSE THE LOG, or put it out of order', async () => {
  const kept = [entry(NOW - 3 * DAY, 'app.installed'), entry(NOW - DAY, 'app.stopped'), entry(NOW - 5 * MIN)];
  for (const wrong of [0, NOW + 10 * 365 * DAY]) {
    await atTime(wrong, async (go) => {
      const s = boot({ version: '1.0.0', items: kept });
      s.recordStart('1.0.0');
      s.recordActivity('app.restarted', { app: 'Display' });
      await fiveMinutes();
      assert.equal(onDisk().items.length, 5, 'something was thrown away for its age by a clock that was wrong');
      go(NOW); // the internet told it the time
      s.recordActivity('app.updated', { app: 'Display' });
      const events = said(s).filter((e) => e !== 'system.started' && e !== 'app.restarted');
      assert.deepEqual(events, ['app.updated', 'app.started', 'app.stopped', 'app.installed']);
      const ids = all(s).map((e) => Number(e.id));
      assert.deepEqual(ids, [...ids].sort((a, b) => b - a), 'an id went backwards, which breaks a page’s cursor');
      // What the wrong clock wrote goes once the right one has been running a while.
      mock.method(performance, 'now', () => 2 * 60 * MIN);
      await fiveMinutes();
      assert.deepEqual(onDisk().items.map((e) => e.event), ['app.installed', 'app.stopped', 'app.started', 'app.updated']);
      mock.restoreAll();
    });
  }
  // A machine with no internet never learns the time, however long it runs.
  await atTime(Date.UTC(2020, 0, 1), async () => {
    const s = boot({ items: kept });
    mock.method(performance, 'now', () => 2 * 60 * MIN);
    s.recordActivity('app.restarted', { app: 'Display' });
    await fiveMinutes();
    assert.equal(onDisk().items.length, 4);
    mock.restoreAll();
  });
});

test('at most 5,000 are kept, in pages of at most 500 that stay right while more arrive', () => {
  const s = fresh();
  for (let i = 0; i < 5_200; i++) s.recordActivity('app.started', { app: `App ${i}` });
  const seen: string[] = [];
  let cursor: string | undefined;
  let late = 0;
  do {
    const page = s.listActivity({ range: '1M', cursor });
    assert.ok(page.items.length <= 500);
    seen.push(...page.items.map((e) => String(e.params.app)));
    cursor = page.next;
    for (let i = 0; i < 7; i++) s.recordActivity('app.started', { app: `Late ${late++}` });
  } while (cursor);
  // The oldest make room for the ones that arrive meanwhile, so the end of the list is what moves.
  assert.equal(seen[0], 'App 5199');
  assert.deepEqual(seen, seen.map((_, i) => `App ${5199 - i}`), 'one was repeated or skipped');
  assert.ok(seen.length > 4_900 && seen.length <= 5_000);
  assert.equal(all(s).length, 5_000);
  assert.deepEqual(s.listActivity({ range: '1M', cursor: 'not a cursor' }), { items: [], next: undefined });
  const t = Date.now() - 10_000;
  assert.equal(all(boot({ items: Array.from({ length: 5_100 }, (_, i) => entry(t + i)) })).length, 5_000);
});

test('the filters: category, importance, and words in what fills an event in', () => {
  const s = fresh();
  s.recordActivity('app.installed', { app: 'Donations', version: '1.2.0' });
  s.recordActivity('app.removed', { app: 'Display' });
  s.recordActivity('backup.failed', {});
  const list = (q: object) => s.listActivity({ range: '1D', ...q }).items.map((e) => e.event);
  assert.deepEqual(list({ categories: ['apps'] }), ['app.removed', 'app.installed']);
  assert.deepEqual(list({ categories: ['backups', 'apps'], minImportance: 2 }), ['backup.failed', 'app.removed']);
  assert.deepEqual(list({ categories: [] }).length, 3);
  assert.deepEqual(list({ q: ' DONA ' }), ['app.installed']);
  assert.deepEqual(list({ q: '1.2' }), ['app.installed']);
  assert.deepEqual(list({ q: 'installed' }), [], 'the event itself is a code, not words');
});

// ── what a stranger or an app can do to it ──────────────────────────────────────

test('THE SAME THING AGAIN WITHIN TEN MINUTES IS COUNTED, NOT WRITTEN AGAIN', async () => {
  await atTime(NOW, (go) => {
    const s = fresh();
    for (let i = 0; i < 4; i++) s.recordActivity('account.failed', { where: 'outside' });
    s.recordActivity('app.started', { app: 'Display' });
    assert.deepEqual(all(s)[1]!.params, { where: 'outside', count: 4 });
    assert.equal(all(s)[1]!.importance, 2);
    s.recordActivity('account.failed', { where: 'outside' });
    assert.equal(all(s)[1]!.importance, 3, 'five in ten minutes needs somebody to look');
    s.recordActivity('account.failed', { where: 'here' });
    assert.deepEqual(all(s)[0]!.params, { where: 'here' }, 'from inside is not the same thing');

    go(NOW + 11 * MIN);
    s.recordActivity('account.failed', { where: 'outside' });
    assert.deepEqual(all(s)[0]!.params, { where: 'outside' }, 'later is a new entry');
    assert.equal(all(s).length, 4);
  });
  const s = fresh();
  const alert = (app: string, label: string, importance?: 1 | 3) => s.recordActivity('app.alert', { app, alert: label }, { app, importance });
  alert('kiosk', 'Card reader offline', 1);
  alert('kiosk', 'Card reader offline', 3);
  alert('kiosk', 'Printer offline');
  alert('display', 'Card reader offline');
  assert.deepEqual(all(s).map((e) => [e.params.count, e.importance]), [[undefined, 2], [undefined, 2], [2, 3]]);
  // What the admin does is written every time.
  for (let i = 0; i < 3; i++) s.recordActivity('app.restarted', { app: 'kiosk' });
  assert.equal(all(s).length, 6);
  // Two apps may carry the same name.
  for (const app of ['kiosk', 'kiosk-2']) s.recordActivity('app.crashed', { app: 'Kiosk' }, { app });
  assert.equal(all(s).length, 8);
});

test('A MONTH OF NOISE DOES NOT PUSH THE REST OF THE HISTORY OUT', () => {
  const s = fresh();
  for (let i = 0; i < 2_400; i++) s.recordActivity('app.updated', { app: `App ${i}` });
  for (let i = 0; i < 4_000; i++) s.recordActivity('app.alert', { app: 'Kiosk', alert: `Alert ${i}` }, { app: 'kiosk' });
  const events = said(s);
  assert.equal(events.length, 5_000);
  assert.equal(events.filter((e) => e === 'app.updated').length, 2_400);
  // Remote access that comes and goes is written every time, and still makes room only for itself.
  for (let i = 0; i < 2_000; i++) s.recordActivity(i % 2 ? 'remote.down' : 'remote.up', (i % 2 ? { why: 'lost' } : {}) as never);
  assert.equal(said(s).filter((e) => e === 'app.updated').length, 2_400);
  assert.equal(said(s)[0], 'remote.down', 'the last one says how it is now');
});

// ── a bad file, a bad disk ──────────────────────────────────────────────────────

test('A DAMAGED OR FOREIGN FILE NEVER STOPS A START', () => {
  for (const file of ['', '{"items":[{"id":"1","at"', '[]', 'null', '5', '{"items":5}', '\u0000\u0001', '{"version":7,"items":null}']) {
    const s = boot(file);
    s.recordStart('1.0.0');
    assert.deepEqual(said(s), ['system.started'], JSON.stringify(file));
  }
  // Nothing of ours is this big, and reading it could take the memory of a small machine.
  assert.deepEqual(all(boot(JSON.stringify({ items: [entry(Date.now() - MIN)] }) + ' '.repeat(16 * 1024 * 1024))), []);
  fs.rmSync(FILE);
  fs.mkdirSync(FILE);
  assert.deepEqual(all(boot()), []);
  fs.rmdirSync(FILE);
});

test('only the entries that do not make sense are dropped', () => {
  const t = Date.now() - MIN;
  const good = entry(t);
  const s = boot({
    items: [
      good,
      entry(t + 1, 'constructor' as never),
      entry(t + 2, 'app.exploded' as never),
      entry(t + 3, 'app.started', { app: { html: '<b>' } }),
      entry(t + 4, 'app.started', { app: 'x'.repeat(5_000) }),
      entry(t + 5, 'app.started', []),
      { ...entry(t + 6), importance: 9 },
      { ...entry(t + 7), at: 'yesterday' },
      { ...entry(t + 8), id: '../../etc' },
      { ...entry(t), params: { app: 'Same id again' } },
      { ...entry(t + 9), subject: { type: 'user', id: 'x' } },
      null,
      'text',
      { ...entry(t + 10, 'app.removed'), category: 'nonsense', extra: { secret: 1 } },
    ],
  });
  assert.deepEqual(all(s).map((e) => e.event), ['app.removed', 'app.started']);
  assert.equal(all(s)[0]!.category, 'apps');
  assert.equal('extra' in all(s)[0]!, false);
});

test('writing something down never throws, whatever is wrong', async () => {
  const s = fresh();
  s.recordActivity('app.nonsense' as never, {} as never);
  s.recordActivity('app.started', null as never);
  s.recordActivity('app.started', { app: { name: 'Display' } as never });
  s.recordActivity('app.started', { app: 'n'.repeat(10_000) });
  assert.ok(all(s).every((e) => Object.values(e.params).every((v) => typeof v === 'string' && v.length <= 200)));
  // The records folder cannot be made.
  fs.rmSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(path.dirname(FILE), '');
  s.recordActivity('app.started', { app: 'Display' });
  await fiveMinutes();
  fs.rmSync(path.dirname(FILE));
});

// ── the server's own starts ─────────────────────────────────────────────────────

test('a start is written down, a crash loop once, and an update only when the version changed', async () => {
  let s = fresh();
  s.recordStart('0.51.3');
  assert.deepEqual(said(s), ['system.started'], 'the very first run is not an update');
  await fiveMinutes();
  s = boot();
  s.recordStart('0.51.3');
  assert.deepEqual(all(s).map((e) => [e.event, e.params]), [['system.started', { count: 2 }]]);
  await fiveMinutes();
  s = boot();
  s.recordStart('0.52.0');
  assert.deepEqual(all(s).map((e) => [e.event, e.params]).at(0), ['system.updated', { from: '0.51.3', to: '0.52.0' }]);
  await fiveMinutes();
  s = boot();
  s.recordStart('0.52.0');
  assert.equal(said(s).filter((e) => e === 'system.updated').length, 1);
});

// ── every source, through the code that does it ─────────────────────────────────

const POSIX_ONLY = { skip: process.platform === 'win32' ? 'needs a POSIX shell and a unix socket: run the suite in WSL' : false } as const;

const store = fresh(); // the one everything below writes to
const manager = req('../src/apps/manager') as typeof import('../src/apps/manager');
const lock = req('../src/system/update-lock') as typeof import('../src/system/update-lock');
const suppress = req('../src/system/offline-suppress') as typeof import('../src/system/offline-suppress');
const settings = req('../src/settings/store') as typeof import('../src/settings/store');
const alerts = req('../src/notify/alerts') as typeof import('../src/notify/alerts');
const { startAlertMonitor } = req('../src/system/alert-monitor') as typeof import('../src/system/alert-monitor');
const { startRemoteWatch } = req('../src/activity/remote-watch') as typeof import('../src/activity/remote-watch');
const { runBackup } = req('../src/system/backup-upload') as typeof import('../src/system/backup-upload');
const { registerFabric } = req('../src/api/fabric') as typeof import('../src/api/fabric');
const { appRouter } = req('../src/trpc/router') as typeof import('../src/trpc/router');
const Fastify = req('fastify') as typeof import('fastify').default;

const COMPOSE = 'services:\n  app:\n    image: nginx:1.27\n';
/** What the stand-in Docker says is running, and whether it can be asked at all. */
const docker = { running: new Set<string>(), present: new Set<string>(), tunnel: 'running', up: true };
let asked = 0;
const engine = http.createServer((r, res) => {
  asked++;
  if (!docker.up) return r.socket.destroy();
  const url = r.url ?? '';
  res.setHeader('content-type', 'application/json');
  if (url.includes('/_ping')) return res.end('OK');
  if (url.includes('/containers/json')) {
    return res.end(
      JSON.stringify(
        [...docker.present].map((id) => ({
          Id: id,
          State: docker.running.has(id) ? 'running' : 'exited',
          Labels: { 'com.docker.compose.project': `omos-${id}` },
          Ports: [],
        })),
      ),
    );
  }
  if (url.includes('/containers/openmasjid-cloudflared/json') && docker.tunnel !== 'missing') {
    return res.end(JSON.stringify({ State: { Running: docker.tunnel === 'running', Restarting: docker.tunnel === 'restarting' } }));
  }
  res.statusCode = 404;
  return res.end('{"message":"No such container"}');
});

const BIN = path.join(DATA, 'bin');
/** The stand-in `cmd` on PATH from now on. */
function command(cmd: string, body: string): void {
  fs.mkdirSync(BIN, { recursive: true });
  fs.writeFileSync(path.join(BIN, cmd), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

before(async () => {
  if (process.platform === 'win32') return;
  process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;
  command('docker', 'exit 0');
  await new Promise<void>((r) => engine.listen(process.env.DOCKER_SOCKET, r));
});
after(() => {
  engine.closeAllConnections();
  engine.close();
});

function installed(id: string, name: string, meta: object = {}): void {
  const dir = path.join(DATA, 'apps', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'compose.yml'), COMPOSE);
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({ id, name, kind: 'catalog', version: '1.0.0', createdAt: '2026-01-01T00:00:00.000Z', ...meta }),
  );
  docker.present.add(id);
  manager.invalidateFabricIndex();
}

/** What `fn` wrote down: the new entries, oldest first. */
async function writes(fn: () => unknown): Promise<Pick<ActivityItem, 'event' | 'params' | 'importance' | 'subject'>[]> {
  const before = new Set(all(store).map((e) => e.id));
  await fn();
  await settled();
  return all(store)
    .filter((e) => !before.has(e.id))
    .reverse()
    .map(({ event, params, importance, subject }) => ({ event, params, importance, subject }));
}
const about = (id: string) => ({ type: 'app' as const, id });

test('an app started, stopped, restarted and removed', POSIX_ONLY, async () => {
  installed('display', 'Display');
  assert.deepEqual(
    await writes(async () => {
      await manager.startApp('display');
      docker.running.add('display');
      await manager.restartApp('display');
      await manager.stopApp('display');
      docker.running.delete('display');
      await manager.removeApp('display');
    }),
    [
      { event: 'app.started', params: { app: 'Display' }, importance: 1, subject: about('display') },
      { event: 'app.restarted', params: { app: 'Display' }, importance: 1, subject: about('display') },
      { event: 'app.stopped', params: { app: 'Display' }, importance: 1, subject: about('display') },
      { event: 'app.removed', params: { app: 'Display' }, importance: 2, subject: about('display') },
    ],
  );
});

test('AN ACTION THAT WAS REFUSED, OR FAILED, IS NOT WRITTEN DOWN', POSIX_ONLY, async () => {
  installed('display', 'Display');
  docker.up = false; // whether it was already running cannot be told
  assert.deepEqual(await writes(() => manager.startApp('display')), []);
  docker.up = true;
  command('docker', 'exit 1');
  const app = { id: 'quran', name: 'Quran', version: '1.0.0', compose: COMPOSE } as never;
  assert.deepEqual(
    await writes(async () => {
      for (const act of [
        () => manager.startApp('display'),
        () => manager.stopApp('display'),
        () => manager.restartApp('display'),
        () => manager.removeApp('display'),
        () => manager.installCatalogApp(app, {}),
      ]) {
        await assert.rejects(act());
      }
      command('docker', 'exit 0');
      await lock.withUpdateLock('restore', 'busy', async () => {
        await assert.rejects(manager.startApp('display'));
        await assert.rejects(manager.removeApp('display'));
      });
    }),
    [],
  );
});

test('nor is what the platform does by itself: a new address, a restore', POSIX_ONLY, async () => {
  installed('display', 'Display');
  docker.running.add('display');
  assert.deepEqual(
    await writes(async () => {
      await manager.startApp('display'); // what the address monitor and Remote access do to a running app
      await manager.stopAllApps(() => {});
      await manager.reupAllApps(() => {});
    }),
    [],
  );
});

test('an app installed, from the store and by hand', POSIX_ONLY, async () => {
  assert.deepEqual(
    await writes(async () => {
      docker.present.add('quran');
      await manager.installCatalogApp({ id: 'quran', name: 'Quran', version: '2.1.0', compose: COMPOSE } as never, {});
      docker.present.add('custom-notes');
      await manager.installCustomApp({ id: 'custom-notes', name: 'Notes', composeText: COMPOSE, env: { PIN: '4321' } });
    }),
    [
      { event: 'app.installed', params: { app: 'Quran', version: '2.1.0' }, importance: 1, subject: about('quran') },
      { event: 'app.installed', params: { app: 'Notes' }, importance: 1, subject: about('custom-notes') },
    ],
  );
});

test('an app updated, but not one that was put back', POSIX_ONLY, async () => {
  installed('hello', 'Hello');
  docker.running.add('hello');
  const real = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ apps: [{ id: 'hello', name: 'Hello', version: '1.1.0', compose: COMPOSE }] }))) as typeof fetch;
  try {
    command('docker', 'case "$*" in *" pull"*) exit 1 ;; esac\nexit 0');
    assert.deepEqual(await writes(async () => assert.equal(await manager.updateCatalogApp('hello', () => {}), 'unchanged')), []);
    command('docker', 'exit 0');
    assert.deepEqual(await writes(async () => assert.equal(await manager.updateCatalogApp('hello', () => {}), 'updated')), [
      { event: 'app.updated', params: { app: 'Hello', from: '1.0.0', to: '1.1.0' }, importance: 1, subject: about('hello') },
    ]);
    assert.deepEqual(await writes(async () => assert.equal(await manager.updateCatalogApp('hello', () => {}), 'unchanged')), []);
  } finally {
    globalThis.fetch = real;
  }
});

/** One turn of a monitor: its timer, then until it has stopped asking Docker things. */
async function turn(tick: () => void): Promise<void> {
  tick();
  for (let quiet = 0, last = -1; quiet < 5; last = asked) {
    await new Promise((r) => wait(r, 10));
    quiet = asked === last ? quiet + 1 : 0;
  }
}

test('AN APP THAT STOPS BY ITSELF IS WRITTEN DOWN, even with its alert switched off', POSIX_ONLY, async () => {
  installed('kiosk', 'Kiosk');
  docker.running.add('kiosk');
  alerts.setAlertChannel('os', 'app-offline', 'email', false);
  alerts.setAlertChannel('os', 'app-offline', 'webhook', false);
  ticks = [];
  await turn(startAlertMonitor);
  const tick = ticks[0]!;
  assert.deepEqual(
    await writes(async () => {
      docker.up = false;
      await turn(tick); // Docker cannot be asked: nothing went down
      docker.up = true;
      await turn(tick);
      suppress.suppressOfflineAlert('kiosk'); // somebody turned it off
      docker.running.delete('kiosk');
      await turn(tick);
      docker.running.add('kiosk');
      await turn(tick);
      suppress.allowOfflineAlert('kiosk');
    }),
    [],
  );
  assert.deepEqual(
    await writes(async () => {
      docker.running.delete('kiosk');
      await turn(tick);
      await turn(tick);
    }),
    [{ event: 'app.crashed', params: { app: 'Kiosk' }, importance: 3, subject: about('kiosk') }],
  );
});

test('remote access up and down: two looks before "down", and none when Docker cannot be asked', POSIX_ONLY, async () => {
  const token = path.join(DATA, 'config', 'cloudflare', '.env');
  fs.mkdirSync(path.dirname(token), { recursive: true });
  fs.writeFileSync(token, 'CF_TUNNEL_TOKEN=a-secret-token\n');
  ticks = [];
  startRemoteWatch();
  const tick = ticks[0]!;
  const down = { event: 'remote.down', params: { why: 'lost' }, importance: 3, subject: undefined };
  const up = { event: 'remote.up', params: {}, importance: 1, subject: undefined };
  /** That many looks, one after another. */
  const look = async (times: number) => {
    for (let i = 0; i < times; i++) await turn(tick);
  };

  assert.deepEqual(await writes(() => turn(tick)), [], 'switched off, and it never was on');
  settings.updateCloudflare({ enabled: true, domain: 'omos.example.org' });
  assert.deepEqual(await writes(() => look(3)), [up]);

  docker.tunnel = 'restarting';
  assert.deepEqual(await writes(() => look(1)), [], 'one look is not enough');
  docker.tunnel = 'running';
  assert.deepEqual(await writes(() => look(2)), []);
  docker.up = false;
  assert.deepEqual(await writes(() => look(3)), [], 'could not ask is not down');
  docker.up = true;
  docker.tunnel = 'missing';
  assert.deepEqual(
    await writes(() => lock.withUpdateLock('restore', 'busy', () => look(3))),
    [],
    'nothing is said during a restore',
  );
  assert.deepEqual(await writes(() => look(3)), [down]);
  // The loop a refused token ends in: it runs for a moment now and then.
  assert.deepEqual(
    await writes(async () => {
      for (const now of ['running', 'restarting', 'restarting', 'running', 'restarting', 'restarting']) {
        docker.tunnel = now;
        await look(1);
      }
    }),
    [],
    'it never came back',
  );
  docker.tunnel = 'running';
  assert.deepEqual(await writes(() => look(2)), [up]);
  settings.updateCloudflare({ enabled: false });
  assert.deepEqual(await writes(() => look(2)), [{ ...down, params: { why: 'off' }, importance: 1 }], 'switched off on purpose');
});

// ── what it must never hold ─────────────────────────────────────────────────────

const PRIVATE = {
  donor: 'Yusuf Rahman',
  amount: '$1,250.00',
  student: 'Maryam Siddiqui',
  address: '203.0.113.77',
  user: 'treasurer',
};
/** None of it in memory, in the file, or in `answers`. */
async function holdsNothingPrivate(...answers: string[]): Promise<void> {
  await fiveMinutes();
  const kept = [fs.readFileSync(FILE, 'utf8'), JSON.stringify(all(store)), ...answers];
  for (const [what, secret] of Object.entries(PRIVATE)) {
    for (const text of kept) assert.equal(text.toLowerCase().includes(secret.toLowerCase()), false, `the ${what} is in ${text.slice(0, 300)}`);
  }
}

test('AN APP’S ALERT IS ITS LABEL AND ITS LEVEL — never what it says', POSIX_ONLY, async () => {
  const secret = `kiosk-secret-${'k'.repeat(40)}`;
  installed('kiosk', 'Kiosk', { ssoSecret: secret, appAlerts: [{ id: 'payment-failed', label: 'A payment failed' }] });
  alerts.setAlertChannel('kiosk', 'payment-failed', 'email', false);
  alerts.setAlertChannel('kiosk', 'payment-failed', 'webhook', false);
  const app = Fastify();
  registerFabric(app);
  const send = async (body: object, key = secret) =>
    app.inject({
      method: 'POST',
      url: '/api/fabric/alert',
      headers: { 'x-openmasjid-app-secret': key },
      payload: {
        title: `${PRIVATE.donor}’s card was declined`,
        text: `${PRIVATE.donor} tried to give ${PRIVATE.amount} for ${PRIVATE.student} from ${PRIVATE.address}`,
        donor: PRIVATE.donor,
        ...body,
      },
    });
  const answers: string[] = [];
  const seen = await writes(async () => {
    for (const level of ['info', 'success', undefined, 'warning', 'error', PRIVATE.donor]) {
      const r = await send({ alert: 'payment-failed', level });
      assert.equal(r.statusCode, 200);
      answers.push(r.body);
    }
    // Turned away by the route: not written down.
    assert.equal((await send({ alert: PRIVATE.donor })).statusCode, 400);
    assert.equal((await send({ alert: 'payment-failed', text: ' ' })).statusCode, 400);
    assert.equal((await send({ alert: 'payment-failed' }, 'wrong')).statusCode, 403);
  });
  assert.deepEqual(seen, [
    { event: 'app.alert', params: { app: 'Kiosk', alert: 'A payment failed', count: 6 }, importance: 3, subject: about('kiosk') },
  ]);
  await holdsNothingPrivate(...answers);
  await app.close();
});

test('A BACKUP IS DONE OR IT FAILED — never why, which can name a host, a folder or a person', POSIX_ONLY, async () => {
  fs.writeFileSync(path.join(DATA, 'config', 'rclone.conf'), '[omosbackup]\ntype = sftp\n');
  settings.updateBackups({ configured: true, remotePath: `Backups/${PRIVATE.user}` });
  command('rclone', `cat >/dev/null\necho "couldn't connect SSH: ${PRIVATE.user}@${PRIVATE.address}: no route to host" >&2\nexit 1`);
  const quiet = mock.method(console, 'error', () => {});
  assert.deepEqual(await writes(async () => assert.equal((await runBackup()).ok, false)), [
    { event: 'backup.failed', params: {}, importance: 3, subject: undefined },
  ]);
  quiet.mock.restore();
  command('rclone', 'cat >/dev/null\nexit 0');
  assert.deepEqual(await writes(async () => assert.equal((await runBackup()).ok, true)), [
    { event: 'backup.done', params: {}, importance: 1, subject: undefined },
  ]);
  await holdsNothingPrivate();
});

test('activity.list is for somebody signed in', async () => {
  const caller = appRouter.createCaller({ username: null, sessionToken: null, csrf: null, handedOver: false } as never);
  await assert.rejects(caller.activity.list({ range: '1D' }), (e: { code?: string }) => e.code === 'UNAUTHORIZED');
});

// ── signing in, watched from outside ────────────────────────────────────────────

const signIns = req('../src/activity/sign-ins') as typeof import('../src/activity/sign-ins');
const { createContext } = req('../src/trpc/context') as typeof import('../src/trpc/context');
const { fastifyTRPCPlugin } = req('@trpc/server/adapters/fastify') as typeof import('@trpc/server/adapters/fastify');
const tf = req('../src/auth/twofactor') as typeof import('../src/auth/twofactor');
const ra = req('../src/system/remote-admin') as typeof import('../src/system/remote-admin');
const { CSRF_HEADER } = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const { WebSocket } = req('ws') as typeof import('ws');

/** The two options exactly as index.ts passes them: its own text, not a copy that could drift. */
const INDEX = fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8');
const WIRING = /^ {6}onError\([\s\S]*?^ {6}\},\n(?= {4}\},)/m.exec(INDEX)?.[0] ?? '';
const quietly = { debug() {}, error() {} };
const watching = new Function('noteError', 'noteAnswers', 'log', `return {${WIRING}}`)(signIns.noteError, signIns.noteAnswers, quietly) as object;

const open: { close(): unknown }[] = [];
after(() => Promise.all(open.map((a) => a.close())));
async function dashboard(options: object) {
  const app = Fastify();
  app.addHook('onRequest', (r, _reply, done) => {
    if (r.headers['x-test-handed-over']) ra.markHandedOver(r.raw); // stands in for the front door
    done();
  });
  await app.register(req('@fastify/cookie'));
  await app.register(req('@fastify/websocket'));
  await app.register(fastifyTRPCPlugin, { prefix: '/trpc', useWSS: true, trpcOptions: { router: appRouter, createContext, ...options } });
  open.push(app);
  return app;
}
type App = Awaited<ReturnType<typeof dashboard>>;
const OUT = {
  'cf-ray': '7a1b2c3d4e5f-LHR',
  'cf-visitor': '{"scheme":"https"}',
  'cf-connecting-ip': PRIVATE.address,
  host: 'omos.example.org',
  'x-test-handed-over': '1',
};
const post = (app: App, calls: string, body: unknown, headers: object = {}) =>
  app.inject({ method: 'POST', url: `/trpc/${calls}`, headers: { ...headers }, payload: body as object });
const data = (r: { json(): never }) => (r.json() as { result: { data: Record<string, never> } }).result.data;

const PASSWORD = 'Bismillah-1447-hijri';
const ADMIN = { username: 'Imam Zayd', password: PASSWORD };
const WRONG = { username: PRIVATE.user, password: `${PASSWORD}!` };
const failed = (where: string, count?: number) => ({ event: 'account.failed', params: { where, ...(count ? { count } : {}) } });
const signedIn = (where: string) => ({ event: 'account.signedIn', params: { where } });
/** What `fn` wrote down, in a log of its own so that nothing is counted on an earlier entry. */
async function account(fn: () => unknown): Promise<object[]> {
  store.recordActivity('app.removed', { app: 'Marker' });
  await atTime(Date.now() + 11 * MIN * ++later, async () => void (await fn()));
  const items = all(store);
  return items
    .slice(0, items.findIndex((e) => e.params.app === 'Marker'))
    .reverse()
    .map(({ event, params }) => ({ event, params }));
}
let later = 0;
let app: App;

test('index.ts hands the observer a name, a code and the hand-over, and gives tRPC nothing back', async () => {
  assert.ok(WIRING.includes('noteError(path, error.code, ctx?.handedOver === true);'));
  assert.match(WIRING, /responseMeta\(\{ paths, data, ctx \}\) \{\s+noteAnswers\(paths, data, ctx\?\.handedOver === true\);\s+return \{\};\s+\}/);
  // What was typed is in `input`, and `viaTunnel` is also true behind a proxy at the masjid.
  assert.doesNotMatch(WIRING, /\binput\b|viaTunnel|remoteIp|username/);
  app = await dashboard(watching);
});

test('the account set up, signed in to, and its password changed', async () => {
  const seen = await account(async () => {
    const setup = await post(app, 'auth.setup', { name: ADMIN.username, email: 'imam@masjid.example', password: PASSWORD });
    assert.equal(setup.statusCode, 200);
    const login = await post(app, 'auth.login', ADMIN);
    const auth = { cookie: String(login.headers['set-cookie']).split(';')[0], [CSRF_HEADER]: data(login).csrf };
    assert.equal((await post(app, 'auth.changePassword', { currentPassword: 'not it at all', newPassword: `${PASSWORD}-2` }, auth)).statusCode, 401);
    const changed = await post(app, 'auth.changePassword', { currentPassword: PASSWORD, newPassword: PASSWORD }, auth);
    assert.equal(changed.statusCode, 200, changed.body);
    // Asking who is signed in is not signing in, and nor is signing out.
    await app.inject({ method: 'GET', url: '/trpc/auth.me', headers: { cookie: String(changed.headers['set-cookie']).split(';')[0]! } });
    await post(app, 'auth.logout', undefined, auth);
  });
  assert.deepEqual(seen, [signedIn('here'), signedIn('here'), { event: 'account.password', params: {} }]);
});

test('A WRONG PASSWORD IS A FAILED SIGN-IN, one at a time, in a batch and over the WebSocket', async () => {
  assert.deepEqual(await account(() => post(app, 'auth.login', WRONG)), [failed('here')]);
  // Three calls in one request: two wrong, one right.
  const batch = await account(async () => {
    const r = await post(app, 'auth.login,auth.login,auth.login?batch=1', { 0: WRONG, 1: ADMIN, 2: WRONG });
    assert.equal(r.statusCode, 207);
  });
  assert.deepEqual(new Set(batch.map((e) => JSON.stringify(e))), new Set([failed('here', 2), signedIn('here')].map((e) => JSON.stringify(e))));
  // A streamed answer, which the dashboard never asks for: a wrong password is seen, and a
  // right one is not, but it hands out no cookie either.
  const stream = { 'trpc-accept': 'application/jsonl' };
  assert.deepEqual(await account(async () => (await post(app, 'auth.login?batch=1', { 0: WRONG }, stream), await settled())), [failed('here')]);
  assert.equal((await post(app, 'auth.login?batch=1', { 0: ADMIN }, stream)).headers['set-cookie'], undefined);
  // Nothing typed at all is not an attempt.
  assert.deepEqual(await account(() => post(app, 'auth.login', { username: '', password: '' })), []);

  const at = await app.listen({ port: 0, host: '127.0.0.1' });
  const ws = new WebSocket(`${at.replace('http', 'ws')}/trpc`, { origin: at });
  await new Promise((r, no) => ws.once('open', r).once('error', no));
  assert.deepEqual(
    await account(async () => {
      ws.send(JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'mutation', params: { path: 'auth.login', input: WRONG } }));
      const answer = JSON.parse(String(await new Promise((r) => ws.once('message', r)))) as { error?: object };
      assert.ok(answer.error);
    }),
    [failed('here')],
  );
  ws.terminate();
});

test('FROM OUTSIDE, THE PASSWORD ALONE IS NOT A SIGN-IN: the code is', async () => {
  settings.updateCloudflare({ enabled: true, remoteAdmin: true, domain: OUT.host });
  const totp = req('../src/auth/totp') as typeof import('../src/auth/totp');
  const { secret } = tf.beginEnrolment('admin');
  const backup = tf.confirmEnrolment(totp.totp(secret, Date.now()))!;
  assert.equal(ra.remoteAdminEnabled(), true);
  const challenge = async () => String(data(await post(app, 'auth.login', ADMIN, OUT)).challenge);
  const code = (challenge: string, code: string) => post(app, 'auth.completeLogin', { challenge, code }, OUT);

  let held = '';
  assert.deepEqual(await account(challenge), [], 'half a sign-in was written down as one');
  assert.deepEqual(
    await account(async () => {
      held = await challenge();
      assert.equal((await code(held, '000000')).statusCode, 401);
      assert.equal(data(await code(held, backup[0]!)).authenticated, true);
      assert.equal(data(await code(held, backup[1]!)).restart, true, 'spent');
    }),
    [failed('outside', 2), signedIn('outside')],
  );
  // Five wrong codes: four are refused, and the fifth sends them back to the start.
  const five = await account(async () => {
    held = await challenge();
    for (let i = 0; i < 5; i++) await code(held, '000000');
  });
  assert.deepEqual(five, [failed('outside', 5)]);
  assert.equal(all(store)[0]!.importance, 3);
  assert.deepEqual(await account(() => post(app, 'auth.login', WRONG, OUT)), [failed('outside')]);
  // Through a reverse proxy at the masjid: it looks like the tunnel, and is not outside.
  const { 'x-test-handed-over': _, ...proxied } = OUT;
  assert.deepEqual(await account(() => post(app, 'auth.login', WRONG, proxied)), [failed('here')]);
  // Above all: none of what was typed, nor where from.
  Object.assign(PRIVATE, { password: PASSWORD, admin: ADMIN.username, code: backup[0], code2: backup[1], challenge: held, session: 'omos_session' });
  await holdsNothingPrivate();
});

test('WATCHING CHANGES NOTHING ABOUT AN ANSWER: status, headers, body', async () => {
  const plain = await dashboard({ onError() {} });
  const calls: [string, unknown, object?][] = [
    ['auth.login', WRONG],
    ['auth.login', ADMIN],
    ['auth.login', ADMIN, OUT],
    ['auth.login', {}],
    ['auth.login,auth.logout?batch=1', { 0: WRONG }],
    ['auth.completeLogin', { challenge: 'none', code: '123456' }],
    ['auth.setup', { name: 'Again', email: 'a@b.example', password: PASSWORD }],
    ['auth.nothing', {}],
  ];
  const seen = async (a: App, [call, body, headers]: (typeof calls)[number]) => {
    const r = await post(a, call, body, headers);
    // Random on every answer: the key, the token, the challenge. And the stack an error carries
    // outside production, which names whatever happened to be running (so its length too).
    const same = (s: string) =>
      s.replace(/("csrf":|"challenge":|_session=)"?[\w-]{20,}"?/g, '$1*').replace(/"stack":"(?:[^"\\]|\\.)*"/g, '');
    const headers = JSON.stringify({ ...r.headers, date: '', 'content-length': '' });
    return { status: r.statusCode, headers: same(headers), body: same(r.body) };
  };
  for (const call of calls) assert.deepEqual(await seen(app, call), await seen(plain, call), call[0]);
});

test('the observer never throws, whatever it is shown', async () => {
  const odd: unknown[] = [null, undefined, 5, '', [], {}, { result: null }, { result: { data: null } }, { error: {} }];
  for (const path of [undefined, '', 'auth.login', 'auth.changePassword', '__proto__']) {
    for (const answer of odd) assert.equal(signIns.seenInAnswer(path, answer), null);
    signIns.noteAnswers(path === undefined ? undefined : [path], odd, false);
  }
  assert.equal(signIns.seenInError(undefined, 'FORBIDDEN'), null);
  assert.equal(signIns.seenInError('auth.me', 'UNAUTHORIZED'), null);
  assert.equal(signIns.seenInError('auth.login', 'BAD_REQUEST'), null);
});

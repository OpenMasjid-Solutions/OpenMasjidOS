// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The internet check: what counts as down, lost and slow, what is only "we could not ask",
 * and that the masjid's address never leaves the provider lookup.
 *
 * NOTHING HERE REACHES THE INTERNET: every connection and every fetch is an invented one,
 * on an invented clock.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import type { StatsSnapshot } from '../src/stats/collector';
import type { HistoryRange, InternetMinute } from '../src/stats/history';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-internet-'));
process.env.OPENMASJID_DATA_DIR = DATA;
const RECORDS = path.join(DATA, '.records');
const FILE = path.join(RECORDS, 'stats-history.json');
const req = createRequire(__filename);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The start of a 4 hour step, so also of an hour and of five minutes. */
const T0 = Math.ceil(Date.UTC(2026, 9, 1) / (4 * HOUR)) * 4 * HOUR;
const LOST = Infinity;

const fresh = () => {
  fs.rmSync(RECORDS, { recursive: true, force: true });
  return start();
};
/** OpenMasjidOS just started: nothing in memory, only what is on the disk. */
function start() {
  for (const m of ['history', 'internet']) delete req.cache[req.resolve(`../src/stats/${m}`)];
  const history = req('../src/stats/history') as typeof import('../src/stats/history');
  const internet = req('../src/stats/internet') as typeof import('../src/stats/internet');
  history.loadStatsHistory();
  return { ...history, ...internet };
}
type Core = ReturnType<typeof start>;

const snap = (uptimeSec = 1e9) =>
  ({ cpuPercent: 20, memUsed: 40, memTotal: 100, diskUsed: 60, diskTotal: 100, uptimeSec }) as StatsSnapshot;

// ── The arithmetic ───────────────────────────────────────────────────────────

test('WHAT A MINUTE COMES TO', () => {
  const { sumUp } = fresh();
  const is = (rounds: number[][], minute: InternetMinute | null, why: string) => assert.deepEqual(sumUp(rounds), minute, why);
  is([], null, 'nothing was asked: not a minute without internet');
  is([[10, 20], [12.34, 20]], [623, 4, 0, 4, 2, 2], 'both answer');
  is([[LOST, LOST], [LOST, LOST]], [0, 0, 4, 4, 0, 2], 'neither ever answers: down');
  is([[10, LOST], [10, LOST]], [200, 2, 0, 2, 2, 2], 'ONE ADDRESS SILENT ALL MINUTE is that address, not half the packets');
  is([[10, 20], [LOST, 20], [10, LOST], [10, 20]], [900, 6, 2, 8, 4, 4], 'both answer, and two tries are lost');
  is([[LOST, LOST], [LOST, LOST], [LOST, LOST], [10, LOST]], [100, 1, 3, 4, 1, 4], 'back for the last quarter');
  is([[10, 20], [1015, 20]], [500, 3, 1, 4, 2, 2], 'AN ANSWER AFTER A SECOND is to the packet sent again: lost, and not slow');
  is([[1200, 1300], [1400, LOST]], [39_000, 3, 1, 4, 2, 2], 'nothing quicker all minute: the line is that slow');
});

/** A minute as `sumUp` gives it. */
const GOOD: InternetMinute = [160 * 8, 8, 0, 8, 4, 4];
const DOWN: InternetMinute = [0, 0, 8, 8, 0, 4];
const run = (h: Core, from: number, to: number, minute: (t: number) => InternetMinute | null) => {
  for (let t = from; t < to; t += MINUTE) h.recordStats(snap(), t + 1000, minute(t));
};
const points = (h: Core, range: HistoryRange, now: number) => h.getInternetHistory(range, now).points;

test('LATENCY IS OVER THE ANSWERS, LOSS OVER ALL TRIES, and a longer range adds both up', () => {
  const h = fresh();
  // An hour: 45 minutes that work, with one try in eight lost, then 15 down.
  run(h, T0, T0 + HOUR, (t) => (t < T0 + 45 * MINUTE ? [200 * 7, 7, 1, 8, 4, 4] : DOWN));
  const now = T0 + HOUR - 1;
  const minutes = points(h, '1h', now);
  assert.deepEqual(minutes[0], { t: T0, latency: 20, loss: 12.5, up: 1 });
  assert.deepEqual(minutes[59], { t: now + 1 - MINUTE, latency: null, loss: 100, up: 0 }, 'no answer has no latency');
  assert.deepEqual(points(h, '1W', now), [{ t: T0, latency: 20, loss: 34.4, up: 0.75 }], '45 lost + 120 of 480');
  assert.deepEqual(
    (['1h', '1D', '1W', '1M'] as const).map((r) => points(h, r, now).map((p) => p.t)),
    (['1h', '1D', '1W', '1M'] as const).map((r) => h.getHistory(r, now).points.map((p) => p.t)),
    'the same steps as the other chart',
  );
});

test('THE SERVER OFF, OR NOT MEASURING, IS NULL: never 0, never down', () => {
  const h = fresh();
  const none = { latency: null, loss: null, up: null };
  run(h, T0, T0 + 10 * MINUTE, () => GOOD);
  // Off for 20 minutes, then on; its first sample comes before anything was asked.
  h.recordStats(snap(30), T0 + 30 * MINUTE + 1000);
  run(h, T0 + 31 * MINUTE, T0 + 40 * MINUTE, () => GOOD);
  const now = T0 + 40 * MINUTE - 1;
  const hour = points(h, '1h', now);
  for (const p of hour.slice(10, 31)) assert.deepEqual(p, { t: p.t, ...none });
  assert.ok(hour.slice(0, 10).concat(hour.slice(31)).every((p) => p.up === 1 && p.loss === 0 && p.latency === 16));
  assert.deepEqual(points(h, '1W', now), [{ t: T0, latency: 16, loss: 0, up: 1 }], 'of the time that was measured');
});

test('NOW is the newest minute measured, and nothing once that is old, or the clock is behind it', () => {
  const h = fresh();
  const none = { now: null, stepSec: 60, points: [] };
  assert.deepEqual(h.getInternetHistory('1h', T0), none, 'before the first');
  h.recordStats(snap(), T0 + 1000);
  assert.deepEqual(h.getInternetHistory('1h', T0 + 2000), none, 'only the machine so far');

  run(h, T0 + MINUTE, T0 + 5 * MINUTE, () => GOOD);
  h.recordStats(snap(), T0 + 5 * MINUTE + 1000, [150, 1, 3, 4, 1, 4]);
  const last = { latency: 15, loss: 75, up: 0.25 };
  const at = (t: number) => h.getInternetHistory('1M', t).now;
  assert.deepEqual(at(T0 + 5 * MINUTE + 2000), last, 'whatever the range');
  // A restart: this minute has its sample, but nothing was asked yet.
  h.recordStats(snap(), T0 + 6 * MINUTE + 1000);
  assert.deepEqual(at(T0 + 6 * MINUTE + 2000), last);
  assert.deepEqual(at(T0 + 8 * MINUTE - 1), last);
  assert.equal(at(T0 + 8 * MINUTE), null, 'too old to be now');
  assert.equal(at(T0 + 4 * MINUTE), null, 'the clock is behind: that was the last time it was this late');
});

test('WHERE NEITHER ADDRESS EVER ANSWERED THERE IS NOTHING TO SAY, not a month without internet', () => {
  const h = fresh();
  run(h, T0, T0 + 30 * MINUTE, () => DOWN);
  assert.deepEqual(h.getInternetHistory('1h', T0 + 30 * MINUTE), { now: null, stepSec: 60, points: [] });
  run(h, T0 + 30 * MINUTE, T0 + 31 * MINUTE, () => GOOD);
  assert.equal(points(h, '1h', T0 + 31 * MINUTE - 1).filter((p) => p.up === 0).length, 30);
});

test('A FILE FROM BEFORE THIS IS READ, and what is added to it is read back', () => {
  const m = T0 / MINUTE;
  const old = [m, 1, 200, 1, 400, 1, 600, 1];
  fs.mkdirSync(RECORDS, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ first: m, steps: { '1h': [old], '1D': [[m / 5, ...old.slice(1)]], '1W': [], '1M': [] } }));
  const h = start();
  assert.deepEqual(h.getHistory('1h', T0 + 1000).points, [{ t: T0, cpu: 20, mem: 40, disk: 60, up: 1 }]);
  h.recordStats(snap(), T0 + MINUTE, GOOD); // the first save is at once
  for (const core of [h, start()]) {
    assert.deepEqual(points(core, '1h', T0 + MINUTE), [
      { t: T0, latency: null, loss: null, up: null },
      { t: T0 + MINUTE, latency: 16, loss: 0, up: 1 },
    ]);
    assert.equal(core.getHistory('1D', T0 + MINUTE).points[0].cpu, 20, 'and it was added to the old step');
    assert.deepEqual(points(core, '1D', T0 + MINUTE), [{ t: T0, latency: 16, loss: 0, up: 1 }]);
  }
});

test('A WRONG CLOCK IS NOT AN OUTAGE', () => {
  const h = fresh();
  run(h, T0, T0 + HOUR, () => GOOD);
  const before = points(h, '1D', T0 + HOUR - 1);
  run(h, 0, 30 * MINUTE, () => DOWN); // 1970
  assert.deepEqual(points(h, '1D', T0 + HOUR - 1), before);
  assert.equal(h.getInternetHistory('1h', 30 * MINUTE).now, null);
  run(h, T0 + HOUR + 30 * MINUTE, T0 + 2 * HOUR, () => GOOD);
  assert.ok(points(h, '1D', T0 + 2 * HOUR - 1).every((p) => p.up !== 0 && p.loss !== 100));
});

// ── The asking, on an invented clock and an invented network ─────────────────

type Answer = number | 'silent' | { code: string };

/** The checks running, and a sample a minute as startStatsHistory takes one. */
async function online(body: (o: {
  h: Core;
  net: { answer: (host: string) => Answer; now: number; most: number; open: number; asked: string[] };
  /** Let time go by. */
  pass: (ms: number) => Promise<void>;
  /** The machine sleeps: the wall clock goes on, everything else stands still. */
  sleep: (ms: number) => void;
}) => Promise<void>): Promise<void> {
  const world = { answer: (_host: string): Answer => 10, now: 0, most: 0, open: 0, asked: [] as string[] };
  let slept = 0;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
  let ran = 0;
  const clock = mock.method(performance, 'now', () => ran);
  const wall = mock.method(Date, 'now', () => T0 + ran + slept);
  const connect = mock.method(net, 'connect', ({ host, port }: { host: string; port: number }) => {
    world.asked.push(`${host}:${port}`);
    world.open += 1;
    world.most = Math.max(world.most, world.open);
    let gone = false;
    const socket = Object.assign(new EventEmitter(), {
      destroy: () => {
        if (!gone) world.open -= 1;
        gone = true;
      },
    });
    const a = world.answer(host);
    if (typeof a === 'number') setTimeout(() => gone || socket.emit('connect'), a);
    else if (a !== 'silent') setTimeout(() => socket.emit('error', Object.assign(new Error('no'), a)), 10);
    return socket;
  });
  const h = fresh();
  const pass = async (ms: number) => {
    for (const end = ran + ms; ran < end; ) {
      ran += 10;
      mock.timers.tick(10);
      await new Promise((r) => setImmediate(r));
    }
  };
  try {
    const take = h.startInternetChecks();
    const sample = () => {
      setTimeout(sample, MINUTE - (Date.now() % MINUTE) + 1000);
      h.recordStats(snap(), Date.now(), take());
    };
    setTimeout(sample, 2000);
    await body({ h, net: world, pass, sleep: (ms) => void (slept += ms) });
  } finally {
    for (const m of [clock, wall, connect]) m.mock.restore();
    mock.timers.reset();
  }
}

const quiet = () => mock.method(globalThis, 'fetch', () => Promise.reject(new Error('no lookups in this test')));

test('UP, HALF DOWN, DOWN AND BACK, four times a minute and never two at once', async () => {
  const fetches = quiet();
  try {
    await online(async ({ h, net: world, pass }) => {
      const now = () => h.getInternet('1h').now;
      await pass(59_000);
      assert.equal(now(), null, 'the first minute is not over');
      await pass(4000);
      assert.deepEqual(now(), { latency: 10, loss: 0, up: 1 });
      assert.deepEqual([...new Set(world.asked)], ['1.1.1.1:443', '8.8.8.8:443'], 'by number, so no name is looked up');

      world.asked = [];
      world.answer = (host) => (host === '8.8.8.8' ? 'silent' : 30);
      await pass(MINUTE);
      assert.equal(world.asked.length, 8);
      assert.deepEqual(now(), { latency: 30, loss: 0, up: 1 }, 'one address silent is not the internet');

      world.answer = (host) => (host === '8.8.8.8' ? 'silent' : { code: 'ENETUNREACH' });
      await pass(MINUTE);
      assert.deepEqual(now(), { latency: null, loss: 100, up: 0 });

      world.answer = () => 20;
      await pass(MINUTE);
      assert.deepEqual(now(), { latency: 20, loss: 0, up: 1 });
      assert.equal(world.most, 2, 'a round is over before the next begins');
      assert.equal(world.open, 0, 'and nothing is left open');
    });
  } finally {
    fetches.mock.restore();
  }
});

test('A MACHINE THAT SLEPT, OR HAD NO SOCKET TO SPARE, DID NOT LOSE THE INTERNET', async () => {
  const fetches = quiet();
  try {
    await online(async ({ h, net: world, pass, sleep }) => {
      await pass(3 * MINUTE + 25_000);
      // The lid closes 25 seconds into a minute. After it opens the network takes 12 to wake up.
      sleep(3 * HOUR);
      world.answer = () => 'silent';
      await pass(12_000);
      world.answer = () => 10;
      await pass(3 * MINUTE);
      const all = h.getInternet('1D').points;
      assert.ok(all.some((p) => p.up === null), 'the hours it slept');
      assert.ok(all.every((p) => p.up === null || (p.up === 1 && p.loss === 0)), JSON.stringify(all.filter((p) => p.up !== null)));

      world.answer = () => ({ code: 'EMFILE' });
      await pass(5 * MINUTE);
      assert.equal(h.getInternet('1h').now, null, 'could not ask is no answer');
      assert.ok(h.getInternet('1h').points.every((p) => p.up !== 0));
    });
  } finally {
    fetches.mock.restore();
  }
});

// ── The provider's name ──────────────────────────────────────────────────────

test("THE NETWORK'S CODE NAME IS DROPPED, when there is a name after it", () => {
  const { providerName } = fresh();
  for (const [holder, name] of [
    ['COMCAST-7922 - Comcast Cable Communications, LLC', 'Comcast Cable Communications, LLC'],
    ['BT-UK-AS British Telecommunications Limited', 'British Telecommunications Limited'],
    ['NTL Virgin Media Limited', 'Virgin Media Limited'],
    ['EXAMPLE', 'EXAMPLE'],
    ['EXAMPLE -', 'EXAMPLE -'],
    ['STC-AS شركة الاتصالات', 'شركة الاتصالات'],
  ]) assert.equal(providerName(holder), name);
});

test("THE PROVIDER IS ASKED FOR ONCE A DAY, AND THE MASJID'S ADDRESS IS KEPT NOWHERE", async () => {
  const ADDRESS = '192.0.2.77';
  const said: string[] = [];
  const outs = (['log', 'error', 'warn', 'info'] as const).map((k) =>
    mock.method(console, k, (...a: unknown[]) => said.push(a.map((x) => (x instanceof Error ? `${x.stack} ${String(x.cause)}` : String(x))).join(' '))),
  );
  let holder: unknown = 'EXAMPLE-AS - Example\u202E Broadband\u0007 Ltd';
  let broken = false;
  const urls: URL[] = [];
  const fetches = mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    urls.push(url);
    if (broken && url.searchParams.get('resource') === ADDRESS) throw new TypeError(`fetch failed: ${url}`);
    const data = {
      '/data/whats-my-ip/data.json': { ip: ADDRESS },
      '/data/network-info/data.json': { asns: ['64500'], prefix: '192.0.2.0/24' },
      '/data/as-overview/data.json': { holder },
    }[url.pathname];
    return new Response(JSON.stringify({ status: 'ok', data }));
  });
  try {
    await online(async ({ h, net: world, pass }) => {
      const everything = () => JSON.stringify([said, h.getInternet('1M'), fs.readdirSync(RECORDS).map((f) => fs.readFileSync(path.join(RECORDS, f), 'utf8'))]);
      world.answer = () => 'silent';
      await pass(2 * MINUTE);
      assert.equal(urls.length, 0, 'not while the internet is down');

      world.answer = () => 10;
      await pass(MINUTE);
      assert.equal(h.getInternet('1h').isp, 'Example  Broadband  Ltd', 'nothing that turns the text around, or rings');
      assert.deepEqual(urls.map((u) => `${u.origin}${u.pathname} ${u.searchParams.get('resource')}`), [
        'https://stat.ripe.net/data/whats-my-ip/data.json null',
        `https://stat.ripe.net/data/network-info/data.json ${ADDRESS}`,
        'https://stat.ripe.net/data/as-overview/data.json AS64500',
      ]);
      for (const u of urls) {
        assert.equal(u.searchParams.get('sourceapp'), 'openmasjidos');
        assert.ok([...u.searchParams.keys()].every((k) => k === 'resource' || k === 'sourceapp'));
      }
      await pass(10 * MINUTE);
      assert.equal(urls.length, 3, 'once');
      assert.ok(!everything().includes(ADDRESS), 'not in the log, the answer or the records');
    });

    // A lookup that fails, with the address in its error: no name, no loop, and it is not said.
    for (const bad of [null, '', '\u202E', { evil: 1 }, 'throws']) {
      broken = bad === 'throws';
      holder = bad;
      urls.length = 0;
      said.length = 0;
      await online(async ({ h, pass }) => {
        await pass(20 * MINUTE);
        assert.equal(h.getInternet('1h').isp, null, JSON.stringify(bad));
        assert.equal(urls.length, broken ? 2 : 3, 'not again for an hour');
        assert.equal(said.filter((s) => s.includes('provider')).length, 1);
        assert.ok(!said.join().includes(ADDRESS) && !said.join().includes('stat.ripe.net'));
      });
    }
  } finally {
    for (const m of [...outs, fetches]) m.mock.restore();
  }
});

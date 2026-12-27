// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The history behind the dashboard's chart: what each range averages, what is a gap, what
 * a wrong clock may not do, and how often it touches the SD card.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import type { HistoryRange } from '../src/stats/history';
import type { StatsSnapshot } from '../src/stats/collector';
import { throttledSave } from '../src/util/json-store';

test('a record is saved at once, then at most once per interval, and a refused save is tried again', async () => {
  let saves = 0;
  const save = throttledSave(() => {
    saves += 1;
    if (saves === 1) throw new Error('disk full');
  }, 200);
  save();
  assert.equal(saves, 1);
  save();
  save();
  assert.equal(saves, 1, 'two changes inside the interval wait for one save');
  await new Promise((r) => setTimeout(r, 600)); // the held one at 200, and its own interval over by 400
  assert.equal(saves, 2);
  save();
  assert.equal(saves, 3, 'the interval has passed, so this one is saved at once');
});

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-history-'));
process.env.OPENMASJID_DATA_DIR = DATA;
const FILE = path.join(DATA, '.records', 'stats-history.json');
const req = createRequire(__filename);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The start of a 4 hour step, so also of an hour and of five minutes. */
const T0 = Math.ceil(Date.UTC(2026, 9, 1) / (4 * HOUR)) * 4 * HOUR;

/** OpenMasjidOS just started: nothing in memory, only what is on the disk. */
function start() {
  delete req.cache[req.resolve('../src/stats/history')];
  const h = req('../src/stats/history') as typeof import('../src/stats/history');
  h.loadStatsHistory();
  return h;
}
function fresh() {
  fs.rmSync(path.dirname(FILE), { recursive: true, force: true });
  return start();
}
type History = ReturnType<typeof start>;

const snap = (o: Partial<StatsSnapshot> = {}) =>
  ({ cpuPercent: 20, memUsed: 40, memTotal: 100, diskUsed: 60, diskTotal: 100, uptimeSec: 1e9, ...o }) as StatsSnapshot;

/** One sample a minute over [from, to). */
function run(h: History, from: number, to: number, of: (t: number) => Partial<StatsSnapshot> = () => ({})): void {
  for (let t = from; t < to; t += MINUTE) h.recordStats(snap(of(t)), t + 1000);
}
const ups = (h: History, range: HistoryRange, now: number) => h.getHistory(range, now).points.map((p) => p.up);

test('nothing recorded yet is no points, not an outage', () => {
  assert.deepEqual(fresh().getHistory('1D', T0), { stepSec: 300, points: [] });
});

test('each longer range is the average of the shorter one', () => {
  const h = fresh();
  // 4 hours: the processor climbs by 10 each hour, and alternates 5 below and 5 above.
  run(h, T0, T0 + 4 * HOUR, (t) => ({
    cpuPercent: 10 * Math.floor((t - T0) / HOUR) + 5 + ((t / MINUTE) % 2 ? 5 : -5),
    memUsed: 33.36,
  }));
  const now = T0 + 4 * HOUR - 1;
  const minutes = h.getHistory('1h', now);
  assert.equal(minutes.stepSec, 60);
  assert.equal(minutes.points.length, 60, 'an hour of minutes');
  assert.deepEqual(minutes.points.slice(0, 2).map((p) => p.cpu), [30, 40]);
  assert.equal(minutes.points[0].t, T0 + 3 * HOUR);
  const hours = h.getHistory('1W', now);
  assert.equal(hours.stepSec, 3600);
  assert.deepEqual(hours.points.map((p) => p.cpu), [5, 15, 25, 35]);
  const month = h.getHistory('1M', now);
  assert.equal(month.stepSec, 14_400);
  assert.deepEqual(month.points, [{ t: T0, cpu: 20, mem: 33.4, disk: 60, up: 1 }]);
  assert.equal(h.getHistory('1D', now).points.length, 48);
});

test('A PERCENTAGE THAT COULD NOT BE READ IS NULL, never 0', () => {
  const h = fresh();
  h.recordStats(snap({ cpuPercent: 0, cpuUnread: true, memUsed: 0, memTotal: 0, diskUsed: 0, diskTotal: 0 }), T0);
  h.recordStats(snap({ cpuPercent: 0, memUsed: 0, diskUsed: 130 }), T0 + MINUTE);
  const [unread, zero] = h.getHistory('1h', T0 + MINUTE).points;
  assert.deepEqual(unread, { t: T0, cpu: null, mem: null, disk: null, up: 1 }, 'the server was on all the same');
  assert.deepEqual(zero, { t: T0 + MINUTE, cpu: 0, mem: 0, disk: 100, up: 1 }, 'a real 0 stays 0, and 130% is 100');
  assert.equal(h.getHistory('1D', T0 + MINUTE).points[0].cpu, 0, 'an average is over what was read');
});

test('THE COLLECTOR SAYS WHEN IT COULD NOT READ THE PROCESSOR', async () => {
  process.env.HOST_PROC = path.join(DATA, 'no-proc');
  const si = req('systeminformation') as { currentLoad: () => Promise<unknown> };
  const real = si.currentLoad;
  const collector = req('../src/stats/collector') as typeof import('../src/stats/collector');
  try {
    si.currentLoad = () => Promise.reject(new Error('no'));
    const s = await collector.collectStats(1_000_000);
    assert.equal(s.cpuPercent, 0);
    assert.equal(s.cpuUnread, true);
    si.currentLoad = () => Promise.resolve({ currentLoad: 0 });
    assert.equal('cpuUnread' in (await collector.collectStats(2_000_000)), false, 'an idle processor was read');
  } finally {
    si.currentLoad = real;
  }
});

test('WHILE THE SERVER WAS OFF THERE IS NOTHING: not 0, not a line across', () => {
  const h = fresh();
  run(h, T0, T0 + 20 * MINUTE);
  // Off for 20 minutes; the machine says it started 30 seconds before the next sample.
  run(h, T0 + 40 * MINUTE, T0 + 50 * MINUTE, (t) => ({ uptimeSec: (t - T0) / 1000 - 40 * 60 + 30 }));
  const { points } = h.getHistory('1h', T0 + 50 * MINUTE - 1);
  assert.equal(points.length, 50, 'every step is there, from the first one recorded');
  for (const p of points.slice(20, 40)) assert.deepEqual(p, { t: p.t, cpu: null, mem: null, disk: null, up: 0 });
  assert.ok(points.slice(0, 20).concat(points.slice(40)).every((p) => p.up === 1 && p.cpu === 20));
  assert.deepEqual(ups(h, '1W', T0 + 50 * MINUTE - 1), [0.6], '30 of the 50 minutes so far');

  // Nothing for longer than a busy minute or two: the answer goes on to now, and says so.
  assert.deepEqual(ups(h, '1h', T0 + 65 * MINUTE).slice(-16), [1, ...Array(15).fill(0)]);
});

test('the first step and the one in progress count only the minutes there have been', () => {
  const h = fresh();
  run(h, T0 + 50 * MINUTE, T0 + 70 * MINUTE);
  assert.deepEqual(ups(h, '1W', T0 + 70 * MINUTE - 1), [1, 1]);
  assert.deepEqual(ups(h, '1M', T0 + 70 * MINUTE - 1), [1]);
  // The next minute has begun and its sample is on its way: not a step yet.
  assert.deepEqual(ups(h, '1h', T0 + 70 * MINUTE + 500), Array(20).fill(1));
});

test('A MINUTE LOST TO A BUSY MACHINE, OR TO AN UPDATE, IS NOT AN OUTAGE — a restart of the machine is', () => {
  const lost = (minutes: number, uptimeSec: number) => {
    const h = fresh();
    run(h, T0, T0 + 5 * MINUTE);
    const next = T0 + (5 + minutes) * MINUTE;
    h.recordStats(snap({ uptimeSec }), next + 1000);
    const points = h.getHistory('1h', next + 1000).points.slice(5, -1);
    assert.equal(points.length, minutes);
    assert.ok(points.every((p) => p.cpu === null), 'nothing is made up for it');
    return points.map((p) => p.up);
  };
  assert.deepEqual(lost(1, 1e6), [1]);
  assert.deepEqual(lost(6, 1e6), Array(6).fill(1), 'updating, and the minutes it had not saved');
  assert.deepEqual(lost(1, 30), [0], 'the machine started half a minute ago');
  assert.deepEqual(lost(11, 1e6), Array(11).fill(0), 'longer than that is a gap whatever the machine says');
});

test('A SECOND SAMPLE IN ONE MINUTE COUNTS ONCE', () => {
  const h = fresh();
  h.recordStats(snap({ cpuPercent: 10 }), T0);
  h.recordStats(snap({ cpuPercent: 90 }), T0 + 30_000);
  assert.equal(h.getHistory('1h', T0 + 30_000).points[0].cpu, 10);
  assert.equal(h.getHistory('1h', T0 + 30_000).points.length, 1);
});

test('IT STAYS THE SAME SIZE FOR EVER', () => {
  const clock = mock.method(performance, 'now', () => 0);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const h = fresh();
    for (let t = T0; t < T0 + 40 * DAY; t += MINUTE) {
      clock.mock.mockImplementation(() => t - T0);
      h.recordStats(snap({ memUsed: 33.3 }), t);
      mock.timers.tick(MINUTE);
    }
    const now = T0 + 40 * DAY - 1;
    const sizes = (['1h', '1D', '1W', '1M'] as const).map((r) => h.getHistory(r, now).points.length);
    assert.deepEqual(sizes, [60, 288, 168, 180]);
    const saved = JSON.parse(fs.readFileSync(FILE, 'utf8')) as { steps: Record<string, unknown[]> };
    assert.deepEqual(Object.values(saved.steps).map((s) => s.length), [60, 288, 168, 180]);
    const bytes = fs.statSync(FILE).size;
    assert.ok(bytes < 55_000, `${bytes} bytes`);
  } finally {
    clock.mock.restore();
    mock.timers.reset();
  }
});

test('IT IS WRITTEN AT MOST EVERY FIVE MINUTES, AND COMES BACK AFTER A RESTART', () => {
  let ran = 0;
  const clock = mock.method(performance, 'now', () => ran);
  mock.timers.enable({ apis: ['setTimeout'] });
  const writes: number[] = [];
  const rename = fs.renameSync;
  const renames = mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === FILE) writes.push(ran);
    rename(from, to);
  });
  try {
    const h = fresh();
    for (let i = 0; i <= 60; i++) {
      h.recordStats(snap({ cpuPercent: i }), T0 + ran);
      ran += MINUTE;
      mock.timers.tick(MINUTE);
    }
    assert.ok(writes.length >= 12 && writes.length <= 13, `an hour took ${writes.length} writes`);
    for (let i = 1; i < writes.length; i++) assert.ok(writes[i] - writes[i - 1] >= 5 * MINUTE, String(writes));

    const again = start();
    const back = again.getHistory('1D', T0 + ran).points;
    const was = h.getHistory('1D', T0 + ran).points;
    assert.deepEqual(back.slice(0, 12), was.slice(0, 12));
    // What it had not saved yet is lost, and does not become an outage: the machine was on.
    again.recordStats(snap({ cpuPercent: 7 }), T0 + ran);
    assert.ok(ups(again, '1D', T0 + ran).every((u) => u === 1));
    assert.ok(ups(again, '1h', T0 + ran).every((u) => u === 1));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(FILE).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(FILE)).mode & 0o777, 0o700);
    }
  } finally {
    clock.mock.restore();
    renames.mock.restore();
    mock.timers.reset();
  }
});

test('A DAMAGED OR FOREIGN FILE NEVER STOPS THE START, AND IS NOT BELIEVED', () => {
  const m = T0 / MINUTE;
  const good = [m, 1, 200, 1, 400, 1, 600, 1];
  const file = (o: object) => JSON.stringify({ first: m, steps: { '1h': [good] }, ...o });
  const read = (text: string) => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, text);
    return start().getHistory('1h', T0 + 30_000).points;
  };
  assert.deepEqual(read(file({})), [{ t: T0, cpu: 20, mem: 40, disk: 60, up: 1 }], 'a sound file is read');
  assert.deepEqual(read(file({ steps: { '1h': [[...good, 160, 8, 0, 8, 4, 4]] } })), [{ t: T0, cpu: 20, mem: 40, disk: 60, up: 1 }], 'one that also held the internet too');
  for (const text of [
    '', '{"first":1', 'null', '[]', '"x"', '{}',
    file({ first: '1' }), file({ first: m + 1 }), file({ first: -1 }), file({ steps: null }), file({ steps: { '1h': {} } }),
    file({}) + ' '.repeat(600_000),
  ]) assert.deepEqual(read(text), [], text.slice(0, 60));
  for (const bad of [
    null, 'x', [], [m, 1], [...good, 1], [m, 0, 0, 0, 0, 0, 0, 0], [m, 2, 0, 0, 0, 0, 0, 0], [m, 1, 2000, 1, 0, 0, 0, 0],
    [...good, 0, 0, 1, 1, 1],
    [m, 1, 1, 0, 0, 0, 0, 0], [m, 1, -5, 1, 0, 0, 0, 0], [m, 1, 1.5, 1, 0, 0, 0, 0], [m + 0.5, 1, 0, 0, 0, 0, 0, 0], ['1', 1, 0, 0, 0, 0, 0, 0],
  ]) {
    const points = read(file({ first: m - 1, steps: { '1h': [[m - 1, 1, 100, 1, 0, 0, 0, 0], bad] } }));
    assert.equal(points[0].cpu, 10, 'the step beside it is kept');
    assert.ok(points.slice(1).every((p) => p.cpu === null && p.up === 0), JSON.stringify(bad));
  }
  // Too many, and out of order.
  const many = Array.from({ length: 500 }, (_, i) => [m - i, 1, 10, 1, 0, 0, 0, 0]);
  const points = read(file({ first: m - 499, steps: { '1h': many } }));
  assert.equal(points.length, 60);
  assert.ok(points.every((p, i) => p.up === 1 && p.t === T0 - (59 - i) * MINUTE));
});

// ── The clock ────────────────────────────────────────────────────────────────

/** Six hours of real history, saved, and OpenMasjidOS started again. */
function sixHours(): { h: History; end: number; before: ReturnType<History['getHistory']>[] } {
  const clock = mock.method(performance, 'now', () => 0);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const h = fresh();
    run(h, T0, T0 + 6 * HOUR);
    mock.timers.tick(5 * MINUTE);
  } finally {
    clock.mock.restore();
    mock.timers.reset();
  }
  const h = start();
  const end = T0 + 6 * HOUR;
  return { h, end, before: all(h, end - 1) };
}
const all = (h: History, now: number) => (['1h', '1D', '1W', '1M'] as const).map((r) => h.getHistory(r, now));

test('A START IN 1970, OR AN HOUR AGO, LOSES NOTHING AND WRITES NOTHING OUT OF ORDER', () => {
  // A clock that was never set is not believed however long it lasts.
  for (const [wrong, minutes] of [[0, 180], [Date.UTC(2025, 3, 1), 180], [T0 + 5 * HOUR, 10]]) {
    const { h, end, before } = sixHours();
    run(h, wrong, wrong + minutes * MINUTE, () => ({ cpuPercent: 99, uptimeSec: 60 }));
    assert.deepEqual(all(h, end - 1), before, 'the history is as it was');
    if (wrong < T0) assert.deepEqual(h.getHistory('1h', wrong + minutes * MINUTE).points, [], 'and there is no answer about 1970');

    // The network has told it the time: off for 3 minutes, then on with the wrong clock.
    const now = end + (3 + minutes) * MINUTE;
    h.recordStats(snap({ cpuPercent: 50, uptimeSec: (minutes + 1) * 60 }), now + 1000);
    const points = h.getHistory('1h', now + 1000).points;
    assert.equal(points.length, 60);
    assert.ok(points.every((p, i) => i === 0 || p.t === points[i - 1].t + MINUTE), 'in order');
    assert.ok(points.every((p) => p.cpu !== 99), 'nothing from the wrong clock');
    const on = points.slice(-minutes - 1).map((p) => p.up);
    assert.deepEqual(on, Array(on.length).fill(1), 'it was on while it waited');
    if (minutes < 57) assert.deepEqual(points.slice(-minutes - 4, -minutes - 1).map((p) => p.up), [0, 0, 0]);
    assert.equal(points.at(-1)!.cpu, 50);
  }
  const h = fresh();
  run(h, 0, 5 * MINUTE);
  run(h, T0 + 5 * MINUTE, T0 + 10 * MINUTE);
  assert.deepEqual(ups(h, '1M', T0 + 10 * MINUTE), [1], 'a history does not begin in 1970');
});

test('A CLOCK AN HOUR BEHIND FOR GOOD CATCHES UP, and nothing is dropped', () => {
  const { h, end, before } = sixHours();
  run(h, end - HOUR, end, () => ({ cpuPercent: 99 }));
  assert.deepEqual(all(h, end - 1), before);
  run(h, end, end + 5 * MINUTE);
  assert.ok(ups(h, '1h', end + 5 * MINUTE - 1).every((u) => u === 1));
});

test('A CLOCK ONCE IN THE FUTURE DOES NOT STOP THE RECORDING FOR EVER, nor empty the history', () => {
  for (const wrongFor of [5, 180]) {
    const { h, end } = sixHours();
    run(h, end + 3650 * DAY, end + 3650 * DAY + wrongFor * MINUTE, () => ({ cpuPercent: 99 }));
    // The right time again.
    const now = end + (wrongFor + 5 * 60) * MINUTE;
    const day = h.getHistory('1D', end - 1).points;
    assert.equal(day.length, 72);
    assert.ok(day.slice(1).every((p) => p.cpu === 20), 'six real hours are still there');
    run(h, end + wrongFor * MINUTE, now, () => ({ cpuPercent: 30 }));
    const hour = h.getHistory('1h', now - 1).points;
    assert.ok(hour.length === 60 && hour.every((p) => p.cpu === 30 && p.up === 1), 'recording again');
    assert.ok(h.getHistory('1D', now - 1).points.every((p) => p.cpu !== 99), 'the wrong future is gone');
    const off = h.getHistory('1D', now - 1).points.filter((p) => p.up < 1).length;
    assert.ok(off <= wrongFor / 5 + 1, `${off} steps: the two hours it waited are not called an outage`);
  }
});

test('told to stop, the core writes what it was still holding back, and a disk that refuses does not keep it running', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8'), /^  saveOnStop\(\);$/m);
  const src = (file: string) => JSON.stringify(path.join(__dirname, '../src', file));
  // The first of each is saved at once and the second held for five minutes; the stop comes in
  // the same turn as the last one.
  const core = `
    require(${src('util/json-store.ts')}).saveOnStop();
    const { recordActivity } = require(${src('activity/store.ts')});
    const { recordStats } = require(${src('stats/history.ts')});
    const stats = { cpuPercent: 20, memUsed: 40, memTotal: 100, diskUsed: 60, diskTotal: 100, uptimeSec: 1e9 };
    recordStats(stats, ${T0});
    recordActivity('app.started', { app: 'First' });
    setTimeout(() => {
      recordStats(stats, ${T0 + MINUTE});
      recordActivity('app.started', { app: 'Second' });
      process.kill(process.pid, process.argv[1]);
    }, 50);
    setTimeout(() => process.exit(9), 10_000);`;
  for (const [signal, refused] of [['SIGTERM', false], ['SIGINT', false], ['SIGTERM', true]] as const) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-stop-'));
    if (refused) fs.writeFileSync(path.join(dir, '.records'), 'not a folder');
    const run = spawnSync(process.execPath, ['--import', 'tsx', '-e', core, signal], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, OPENMASJID_DATA_DIR: dir },
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(run.status, 0, `${signal}: ${run.stderr}`);
    if (refused) continue;
    const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, '.records', file), 'utf8'));
    assert.deepEqual(read('activity.json').items.map((e: { params: { app: string } }) => e.params.app), ['First', 'Second']);
    assert.equal(read('stats-history.json').steps['1h'].length, 2);
  }
});

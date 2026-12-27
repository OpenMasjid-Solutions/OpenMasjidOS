// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The arithmetic behind the dashboard's charts: a missing measurement is a gap and never a 0, and an app keeps its colour.
 * In the core's suite because packages/ui has no test runner.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const {
  appColours,
  arcs,
  barPath,
  emptyNetSlot,
  emptySlot,
  fillRange,
  LIVE,
  linePath,
  mean,
  niceTicks,
  liveSlots,
  OTHER,
  RANGES,
  shares,
  stage,
  stepsPath,
  tickTimes,
  timeWords,
  uptime,
} = createRequire(__filename)(path.join(__dirname, '..', '..', 'ui', 'src', 'console', 'charts', 'math.ts')) as typeof import('../../ui/src/console/charts/math');

const { money } = createRequire(__filename)(path.join(__dirname, '..', '..', 'ui', 'src', 'routes', 'dashboard', 'money.ts')) as typeof import('../../ui/src/routes/dashboard/money');

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 5, 12);
/** Steps a minute apart, all measured, with the given `up` each. */
const steps = (...ups: number[]) => ups.map((up, i) => ({ t: T0 + i * MIN, cpu: up ? 10 : null, mem: up ? 20 : null, disk: up ? 30 : null, up }));

test('A LINE STOPS AT A MISSING VALUE AND STARTS AGAIN AFTER IT, and a value alone between two gaps is a dot', () => {
  const { d, dots } = linePath([1, 2, null, 5, null, null, 0, 3], (i) => i * 10, (v) => 100 - v);
  assert.equal(d, 'M0.0 99.0L10.0 98.0M60.0 100.0L70.0 97.0');
  assert.deepEqual(dots, [{ x: 30, y: 95 }]);
  assert.deepEqual(linePath([null, null], (i) => i, (v) => v), { d: '', dots: [] });
});

test('the little graph leaves the same gaps, and a resting server does not fill it', () => {
  const { line, area } = stepsPath([5, null, 5, 5], 40, 24);
  assert.equal(line, 'M0.0 12.0L10.0 12.0M20.0 12.0L30.0 12.0L30.0 12.0L40.0 12.0', '5% is half of the lowest scale, 10%');
  assert.equal(area.split('Z').length - 1, 2);
  assert.deepEqual(stepsPath([], 40, 24), { line: '', area: '' });
});

test('TIME BEFORE THE FIRST RECORD IS IN THE CHART AS NOT KNOWN, never as off', () => {
  const slots = fillRange({ stepSec: 60, points: steps(1, 1, 0) }, '1h', emptySlot);
  assert.equal(slots.length, 60);
  assert.equal(slots[59]!.t - slots[0]!.t, 59 * MIN);
  assert.deepEqual(slots[0], { t: T0 - 57 * MIN, cpu: null, mem: null, disk: null, up: null });
  const { spans, outages, lastOff, since } = uptime(slots);
  assert.deepEqual(spans, [
    { state: 'unknown', weight: 57 },
    { state: 'up', weight: 2 },
    { state: 'down', weight: 1 },
  ]);
  assert.deepEqual({ outages, lastOff, since }, { outages: 1, lastOff: T0 + 2 * MIN, since: T0 });
  assert.deepEqual(fillRange({ stepSec: 60, points: [] }, '1h', emptySlot), []);
  // The internet's chart says the same of its own: nothing measured is not "nothing lost" and not "not working".
  const net = fillRange({ stepSec: 60, points: [{ t: T0, latency: 20, loss: 0, up: 1 }] }, '1h', emptyNetSlot);
  assert.deepEqual(net[58], { t: T0 - MIN, latency: null, loss: null, up: null });
  assert.equal(uptime(net).outages, 0);
});

test('the uptime strip: off, off for part of it, and on, with an outage counted once however long', () => {
  const { spans, outages, lastOff, since } = uptime(steps(1, 0.4, 0, 0, 0.9, 1, 1, 0.5));
  assert.deepEqual(spans.map((s) => `${s.state} ${s.weight}`), ['up 1', 'partial 1', 'down 2', 'partial 1', 'up 2', 'partial 1']);
  assert.deepEqual({ outages, lastOff, since }, { outages: 2, lastOff: T0 + 7 * MIN, since: null });
  assert.deepEqual(uptime(steps(1, 1)), { spans: [{ state: 'up', weight: 2 }], outages: 0, lastOff: null, offUntil: null, since: null });
  assert.equal(uptime([...steps(1, 0), { t: T0 + 2 * MIN, up: null }, { t: T0 + 3 * MIN, up: 0 }]).outages, 1, 'still off after a gap nobody measured is the same time');
});

test('WHERE A STEP IS HOURS LONG, THE COUNT IS "AT LEAST" AND ONLY THE DAY IS SAID, both days when it runs past midnight', () => {
  const HOUR = 60 * MIN;
  const every = (hours: number, ...ups: number[]) => ups.map((up, i) => ({ t: T0 + i * hours * HOUR, up }));
  assert.equal(uptime(steps(1, 0)).offUntil, null, 'a minute is exact enough');
  assert.equal(uptime(every(1, 1, 1)).offUntil, null, 'never off');
  assert.equal(uptime(every(1, 1, 0.5, 1)).offUntil, T0 + 2 * HOUR - 1);
  const { lastOff, offUntil } = uptime(every(4, 1, 0.9, 1)); // 16:00 to 20:00 UTC, two outages or ten
  const day = (timezone: string, to = offUntil!) => timeWords(lastOff!, 'date', { clock24h: true, timezone }, to);
  assert.equal(day('UTC'), 'Jan 5');
  assert.match(day('Asia/Karachi'), /^Jan 5\s*–\s*6$/, '21:00 to 01:00 there');
  assert.equal(day('Asia/Karachi', lastOff! + HOUR), 'Jan 5', 'a step still filling has not reached midnight');
  assert.equal(day('UTC', lastOff! - HOUR), 'Jan 5', 'this browser’s clock is behind the server’s');
});

test('live figures: one place every five seconds, and a gap where nobody was looking', () => {
  const at = (sec: number, cpu: number | null) => ({ t: T0 + sec * 1000, cpu, mem: 1, disk: 1 });
  const slots = liveSlots([at(0, 1), at(2, 2), at(5, 3), at(20, null)]);
  assert.equal(slots.length, LIVE.slots);
  assert.deepEqual(slots.slice(-5).map((s) => [s.cpu, s.up]), [[2, 1], [3, 1], [null, null], [null, null], [null, 1]]);
  assert.deepEqual(liveSlots([]), []);
});

test('the labels run evenly from the first step to the last, in the masjid’s own time', () => {
  assert.deepEqual(tickTimes(steps(1, 1, 1, 1, 1), 3), [T0, T0 + 2 * MIN, T0 + 4 * MIN]);
  const zone = { clock24h: true, timezone: 'Asia/Karachi' };
  assert.match(timeWords(T0, 'time', zone), /^17:00$/);
  assert.match(timeWords(T0, 'time', { ...zone, clock24h: false }), /^5:00\sPM$/i);
  assert.equal(timeWords(T0, 'day', zone), 'Mon');
  assert.match(timeWords(T0, 'full', zone), /Mon.*5.*17:00/);
  assert.doesNotThrow(() => timeWords(T0, 'full', { ...zone, timezone: 'Not/AZone' }));
  for (const { ticks } of Object.values(RANGES)) assert.ok(ticks >= 6 && ticks <= 8);
});

const apps = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => ({ id, createdAt: `2026-01-0${i + 1}T00:00:00.000Z` }));

test('THE NUMBERS AT THE SIDE ARE ROUND, REACH THE HIGHEST VALUE, AND GO BELOW ZERO WHEN AN AMOUNT DOES', () => {
  assert.deepEqual(niceTicks(100), [0, 25, 50, 75, 100]);
  assert.deepEqual(niceTicks(47), [0, 20, 40, 60]);
  assert.deepEqual(niceTicks(180), [0, 50, 100, 150, 200]);
  assert.deepEqual(niceTicks(9000, -2500), [-5000, 0, 5000, 10000]);
  for (const [high, low] of [[1, 0], [13, 0], [999, -1], [123456, -98765]] as const) {
    const ticks = niceTicks(high, low);
    assert.ok(ticks[0]! <= low && ticks.at(-1)! >= high && ticks.includes(0), `${low} to ${high}: ${ticks}`);
    assert.ok(ticks.length >= 3 && ticks.length <= 7, `${ticks}`);
  }
});

test('a bar starts at zero and is rounded at its end only, up or down', () => {
  assert.match(barPath(10, 8, 100, 40), /^M10\.0 100\.0V44\.0Q10\.0 40\.0 .*V100\.0Z$/);
  assert.match(barPath(10, 8, 100, 130), /^M10\.0 100\.0V126\.0Q10\.0 130\.0 .*V100\.0Z$/);
});

test('an average is of what was measured, and of nothing it is nothing', () => {
  assert.equal(mean([10, null, 20]), 15);
  assert.equal(mean([null, null]), null);
});

test('MONEY IS WHOLE MINOR UNITS, and how many of those make one is the currency’s own', () => {
  assert.match(money('usd', 2).say(125000), /^\$1,250\.00$/);
  assert.match(money('jpy', 0).say(1250), /1,250$/);
  assert.match(money('kwd', 3).say(12500), /12\.500$/);
  assert.match(money('usd', 2).say(-2000), /^-\$20\.00$/, 'after refunds');
  assert.equal(money('usd', 2).sign, '$');
  assert.equal(money('kwd', 3).sign, 'KWD');
  assert.equal(money('usd', 2).short(1500), '1.5K');
});

test('AN APP’S COLOUR GOES WITH THE APP: not with its size, its place in the list, or who else is measured', () => {
  const all = appColours(apps);
  assert.deepEqual([...all.values()], [1, 2, 3, 4, 5].map((n) => `var(--cat-${n})`).concat(OTHER, OTHER));
  assert.deepEqual(new Map([...appColours([...apps].reverse())].sort()), all, 'the order they are listed in');
  assert.deepEqual(appColours([...apps, { id: 'new', createdAt: '2026-02-01T00:00:00.000Z' }]).get('e'), all.get('e'), 'a new app takes nobody’s colour');
  const size: Record<string, number | null> = { a: null, b: 5, c: 900, d: 1, e: 2 };
  const parts = shares(apps.slice(0, 5), (x) => size[x.id] ?? null, all);
  assert.deepEqual(parts.map((p) => [p.apps[0]!.id, p.color]), ['b', 'c', 'd', 'e'].map((id) => [id, all.get(id)]), 'one that was not measured moves nobody');
  const ours = appColours(['companion', 'a', 'openmasjid-display', 'b', 'display', 'kiosk'].map((id, i) => ({ id, createdAt: `2026-01-0${i}` })));
  assert.deepEqual(Object.fromEntries(ours), {
    'openmasjid-display': 'var(--cat-1)', kiosk: 'var(--cat-4)', companion: 'var(--cat-5)', // the hues of their symbols
    a: 'var(--cat-2)', b: 'var(--cat-3)', display: OTHER, // and everybody else what is left
  });
});

test('the donut: apps past the fifth share one part, and one nobody could measure is in none of them', () => {
  const size: Record<string, number | null> = { a: 10, b: 20, c: 0, d: null, e: 5, f: 7, g: 8 };
  const parts = shares(apps, (a) => size[a.id]!, appColours(apps));
  assert.deepEqual(parts.map((p) => [p.apps.map((a) => a.id).join('+'), p.value]), [['a', 10], ['b', 20], ['c', 0], ['e', 5], ['f+g', 15]]);
  assert.equal(parts.at(-1)!.color, OTHER);
  assert.deepEqual(shares(apps, () => null, appColours(apps)), [], 'nothing measured is no donut, not an empty one');
});

test('the ring goes once round, with 2px between its parts, and a tiny part still shows', () => {
  const ring = arcs([3, 0, 1, 0.001], 400);
  assert.ok(Math.abs(ring[0]!.length - (400 * 3) / 4.001 + 2) < 1e-9);
  assert.equal(ring[1]!.length, 0);
  assert.equal(ring[3]!.length, 1);
  assert.ok(ring[3]!.offset + ring[3]!.length <= 401);
  assert.deepEqual(arcs([7], 400), [{ length: 400, offset: 0 }], 'one part alone is a whole ring');
  assert.deepEqual(arcs([0, 0], 400), [{ length: 0, offset: 0 }, { length: 0, offset: 0 }]);
});

test('A STAGE COUNTS ONLY WHAT IS KNOWN: “can’t tell” is not “doesn’t work”', () => {
  const of = (...states: ('ok' | 'attention' | 'offline' | 'idle' | 'unknown')[]) => stage(states.map((state) => ({ state })), (d) => d.state !== 'offline');
  assert.deepEqual(of('ok', 'attention', 'offline', 'idle', 'unknown'), { good: 2, total: 3 });
  assert.deepEqual(of('unknown', 'unknown'), { good: null, total: 0 });
  assert.equal(of('idle'), null);
  assert.equal(of(), null);
});

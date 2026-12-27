// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Processor, memory and storage over the last hour, day, week and month.
 *
 * One sample a minute is added to a step of each range, so a longer range is the average of
 * the shorter one's, and each range keeps a fixed number of steps.
 *
 * THE CLOCK CAN BE WRONG: a Pi has no clock chip, so it starts in 1970, or at the hour it
 * last saved, until the network tells it the time. One rule covers every case: a sample
 * from before the newest one we have is not recorded. A clock up to two hours behind
 * catches up by itself and loses nothing. One still behind after two hours is believed: it
 * is the newer samples that came from a wrong clock, and only those are dropped. Old steps
 * go by count, never by date, so a wrong date cannot empty the history either.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CLOCK_SET_MS, RECORDS_DIR } from '../config';
import { log } from '../logger';
import { throttledSave, writeFileAtomic } from '../util/json-store';
import { collectStats, type StatsSnapshot } from './collector';

export const HISTORY_RANGES = ['1h', '1D', '1W', '1M'] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

export interface HistoryPoint {
  /** When this step begins, in ms since 1970. */
  t: number;
  /** Percent, 0 to 100. Null when it was not measured: the server was off, or could not read it. */
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  /** How much of this step the server was on, 0 to 1. */
  up: number;
}

export interface History {
  stepSec: number;
  /** Oldest first, one per step up to now. Starts at the first step ever recorded: before
   *  that nobody was measuring, which is not the same as the server being off. */
  points: HistoryPoint[];
}

const MINUTE_MS = 60_000;

/** Minutes in a step, and how many steps are kept. */
const RANGES: Record<HistoryRange, { step: number; keep: number }> = {
  '1h': { step: 1, keep: 60 },
  '1D': { step: 5, keep: 288 },
  '1W': { step: 60, keep: 168 },
  '1M': { step: 240, keep: 180 },
};

/** Minutes a clock may stay behind the newest sample before it is believed. */
const BELIEVE_AFTER = 120;
/** Longest run of lost minutes that is not called an outage when the machine was on for all
 *  of it: a busy minute, or a restart of OpenMasjidOS and the 5 minutes it had not saved. */
const LOST_MINUTES = 10;

/** `[which step, minutes sampled, then the sum in tenths of a percent and how many of
 *  processor, memory and storage]`: whole numbers, so nothing drifts and the file is small. */
type Step = number[];

const steps: Record<HistoryRange, Map<number, Step>> = {
  '1h': new Map(),
  '1D': new Map(),
  '1W': new Map(),
  '1M': new Map(),
};
/** The first and the newest minute ever sampled, in minutes since 1970. */
let first: number | null = null;
let newest: number | null = null;
/** Samples not recorded since the newest one, because the clock was behind it. */
let waited = 0;

const FILE = path.join(RECORDS_DIR, 'stats-history.json');
/** Many times what a full history takes. */
const MAX_FILE_BYTES = 512 * 1024;

const save = throttledSave(() => {
  fs.mkdirSync(RECORDS_DIR, { recursive: true, mode: 0o700 });
  const kept = Object.fromEntries(HISTORY_RANGES.map((r) => [r, [...steps[r].values()]]));
  writeFileAtomic(FILE, JSON.stringify({ first, steps: kept }));
});

/** Add one minute the server was on to its step in every range. */
function count(minute: number, values: (number | null)[] = []): void {
  for (const range of HISTORY_RANGES) {
    const { step, keep } = RANGES[range];
    const kept = steps[range];
    const at = Math.floor(minute / step);
    const s = kept.get(at) ?? [at, 0, 0, 0, 0, 0, 0, 0];
    if (s[1] >= step) continue; // already whole: a clock put back went over it again
    s[1] += 1;
    values.forEach((v, i) => {
      if (v === null) return;
      s[2 + i * 2] += v;
      s[3 + i * 2] += 1;
    });
    kept.set(at, s);
    if (kept.size > keep) kept.delete(kept.keys().next().value!); // the oldest: they are in order
  }
}

const tenths = (part: number, whole: number): number | null =>
  whole > 0 && Number.isFinite(part) ? Math.round(Math.max(0, Math.min(1, part / whole)) * 1000) : null;

export function recordStats(s: StatsSnapshot, now = Date.now()): void {
  const minute = Math.floor(now / MINUTE_MS);
  if (minute === newest) return; // it has its sample: OpenMasjidOS restarted within the minute
  const behind = newest !== null && minute < newest;
  if (now < CLOCK_SET_MS || (behind && waited < BELIEVE_AFTER)) {
    waited += 1;
    return;
  }
  if (behind) {
    for (const range of HISTORY_RANGES) {
      for (const at of steps[range].keys()) if (at * RANGES[range].step >= minute) steps[range].delete(at);
    }
    newest = [...steps['1h'].keys()].at(-1) ?? null;
  }

  // Minutes with no sample that the server was nevertheless on for: it was only busy, or
  // waiting for the right time. They count as on, with nothing measured.
  const lost = newest === null ? waited : minute - newest - 1;
  const onSince = now - s.uptimeSec * 1000;
  const short = newest !== null && lost <= LOST_MINUTES && onSince <= (newest + 1) * MINUTE_MS;
  const on = short ? lost : Math.min(lost, waited);
  for (let m = minute - on; m < minute; m++) count(m);

  count(minute, [
    s.cpuUnread ? null : tenths(s.cpuPercent, 100),
    tenths(s.memUsed, s.memTotal),
    tenths(s.diskUsed, s.diskTotal),
  ]);
  first = Math.min(first ?? minute, minute - on);
  newest = minute;
  waited = 0;
  save();
}

export function getHistory(range: HistoryRange, now = Date.now()): History {
  const { step, keep } = RANGES[range];
  const points: HistoryPoint[] = [];
  const minute = Math.floor(now / MINUTE_MS);
  if (first !== null && newest !== null) {
    // Where the answer ends. The last few minutes may only be late, so at the newest sample
    // until they are too many for that; behind it, where the wait for the right time began.
    const late = minute - newest;
    const end = late < 0 ? minute - waited : late <= LOST_MINUTES ? newest : minute - 1;
    const from = Math.max(Math.floor(first / step), Math.floor(minute / step) - keep + 1);
    for (let at = from; at <= Math.floor(end / step) && end >= first; at++) {
      const s = steps[range].get(at);
      const mean = (i: number) => (s && s[i + 1] > 0 ? Math.round(s[i] / s[i + 1]) / 10 : null);
      // Of a step that began before the first sample, or is not over, only what could be sampled.
      const minutes = Math.min(at * step + step - 1, end) - Math.max(at * step, first) + 1;
      points.push({
        t: at * step * MINUTE_MS,
        cpu: mean(2),
        mem: mean(4),
        disk: mean(6),
        up: s ? Math.min(1, s[1] / minutes) : 0,
      });
    }
  }
  return { stepSec: step * 60, points };
}

const whole = (n: unknown, max = Number.MAX_SAFE_INTEGER): n is number =>
  Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= max;

/** The steps of one range worth keeping from the file, in order. */
function readSteps(range: HistoryRange, saved: unknown): Map<number, Step> {
  const { step, keep } = RANGES[range];
  // For a while a step ended in six figures about the internet. Those are left behind.
  const rows = (Array.isArray(saved) ? saved : []).map((s) => (Array.isArray(s) && s.length === 14 ? s.slice(0, 8) : s));
  const good = rows.filter(
    (s): s is Step =>
      Array.isArray(s) &&
      s.length === 8 &&
      whole(s[0]) &&
      whole(s[1], step) &&
      s[1] > 0 &&
      [2, 4, 6].every((i) => whole(s[i + 1], s[1]) && whole(s[i], s[i + 1] * 1000)),
  );
  return new Map(good.sort((a, b) => a[0] - b[0]).slice(-keep).map((s) => [s[0], s]));
}

/** Steps later than the clock are kept: the clock may be what is wrong (see the top). They
 *  are not in any answer, and `recordStats` drops them if they stay later. */
export function loadStatsHistory(): void {
  try {
    if (!fs.existsSync(FILE)) return;
    if (fs.statSync(FILE).size > MAX_FILE_BYTES) throw new Error('it is far too big');
    const saved = JSON.parse(fs.readFileSync(FILE, 'utf8')) as { first?: unknown; steps?: Record<string, unknown> };
    const read = HISTORY_RANGES.map((r) => [r, readSteps(r, saved.steps?.[r])] as const);
    const last = [...read[0][1].keys()].at(-1);
    if (last === undefined || !whole(saved.first, last)) throw new Error('it is not a stats history');
    for (const [range, kept] of read) steps[range] = kept;
    first = saved.first;
    newest = last;
  } catch (err) {
    log.warn(`The stats history could not be read, so it starts again: ${(err as Error).message}`);
  }
}

export function startStatsHistory(): void {
  loadStatsHistory();
  const sample = () => {
    // A second into the next minute, aimed at afresh each time so drift never skips one.
    setTimeout(sample, MINUTE_MS - (Date.now() % MINUTE_MS) + 1000).unref();
    collectStats().then(
      (s) => recordStats(s),
      (err: Error) => log.warn(`No stats were recorded this minute: ${err.message}`),
    );
  };
  // The processor is measured between two readings: this is the first.
  void collectStats().catch(() => undefined);
  setTimeout(sample, 2000).unref();
}

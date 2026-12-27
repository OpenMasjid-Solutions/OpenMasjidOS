// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Processor, memory, storage and the internet over the last hour, day, week and month.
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
import type { Internet } from './internet';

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

/** `[which step, minutes sampled, then pairs: a sum, and how many it is the sum of]`, for
 *  processor, memory and storage (tenths of a percent) and then an `InternetMinute`. Whole
 *  numbers, so nothing drifts and the file is small. */
type Step = number[];

/** What a minute of asking the internet came to (stats/internet.ts), to be added up. */
export type InternetMinute = [
  /** Tenths of a millisecond, of the tries that were answered. */
  latency: number,
  answered: number,
  lost: number,
  tries: number,
  /** Rounds of tries in which the internet worked. */
  worked: number,
  rounds: number,
];

/** The most one can add to the sum in each pair. */
const MOST = [1000, 1000, 1000, 60_000, 1, 1];
const STEP_LENGTH = 2 + MOST.length * 2;
/** A step from before the internet was measured. */
const OLD_STEP_LENGTH = 8;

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

/** Add one minute the server was on, and what was measured in it, to its step in every range. */
function count(minute: number, measured: number[] = []): void {
  for (const range of HISTORY_RANGES) {
    const { step, keep } = RANGES[range];
    const kept = steps[range];
    const at = Math.floor(minute / step);
    const s = kept.get(at) ?? [at, ...Array<number>(STEP_LENGTH - 1).fill(0)];
    if (s[1] >= step) continue; // already whole: a clock put back went over it again
    s[1] += 1;
    measured.forEach((n, i) => (s[2 + i] += n));
    kept.set(at, s);
    if (kept.size > keep) kept.delete(kept.keys().next().value!); // the oldest: they are in order
  }
}

const tenths = (part: number, whole: number): number | null =>
  whole > 0 && Number.isFinite(part) ? Math.round(Math.max(0, Math.min(1, part / whole)) * 1000) : null;

/** `internet`: the minute that ended as this sample was taken, as the processor's is. */
export function recordStats(s: StatsSnapshot, now = Date.now(), internet: InternetMinute | null = null): void {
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

  const machine = [
    s.cpuUnread ? null : tenths(s.cpuPercent, 100),
    tenths(s.memUsed, s.memTotal),
    tenths(s.diskUsed, s.diskTotal),
  ];
  count(minute, [...machine.flatMap((v) => (v === null ? [0, 0] : [v, 1])), ...(internet ?? [])]);
  first = Math.min(first ?? minute, minute - on);
  newest = minute;
  waited = 0;
  save();
}

/** The average of the pair at `i`, to one decimal. Null when there is nothing to average. */
const mean = (s: Step | undefined, i: number, scale = 1): number | null =>
  s && s[i + 1] > 0 ? Math.round((s[i] * scale) / s[i + 1]) / 10 : null;

/** One point per step of a range, up to now. `minutes`: how many of the step there have been. */
function pointsOf<P>(range: HistoryRange, now: number, point: (t: number, s: Step | undefined, minutes: number) => P): P[] {
  const { step, keep } = RANGES[range];
  const points: P[] = [];
  const minute = Math.floor(now / MINUTE_MS);
  if (first !== null && newest !== null) {
    // Where the answer ends. The last few minutes may only be late, so at the newest sample
    // until they are too many for that; behind it, where the wait for the right time began.
    const late = minute - newest;
    const end = late < 0 ? minute - waited : late <= LOST_MINUTES ? newest : minute - 1;
    const from = Math.max(Math.floor(first / step), Math.floor(minute / step) - keep + 1);
    for (let at = from; at <= Math.floor(end / step) && end >= first; at++) {
      // Of a step that began before the first sample, or is not over, only what could be sampled.
      const minutes = Math.min(at * step + step - 1, end) - Math.max(at * step, first) + 1;
      points.push(point(at * step * MINUTE_MS, steps[range].get(at), minutes));
    }
  }
  return points;
}

export function getHistory(range: HistoryRange, now = Date.now()): History {
  return {
    stepSec: RANGES[range].step * 60,
    points: pointsOf(range, now, (t, s, minutes) => ({
      t,
      cpu: mean(s, 2),
      mem: mean(s, 4),
      disk: mean(s, 6),
      up: s ? Math.min(1, s[1] / minutes) : 0,
    })),
  };
}

/** The same steps as `getHistory`, so the charts line up. */
export function getInternetHistory(range: HistoryRange, now = Date.now()): Omit<Internet, 'isp'> {
  const read = (s: Step | undefined) => ({
    latency: mean(s, 8),
    loss: mean(s, 10, 1000),
    up: s && s[13] > 0 ? s[12] / s[13] : null,
  });
  // Never one answer in all that is kept: a network that blocks both addresses, not a month
  // without internet, so there is nothing to say about it.
  const everWorked = [...steps['1M'].values()].some((s) => s[12] > 0);
  const minute = Math.floor(now / MINUTE_MS);
  // With the clock behind, the minutes around now are from the last time it was this late.
  const recent = newest !== null && newest <= minute ? [minute, minute - 1, minute - 2] : [];
  const latest = recent.map((m) => steps['1h'].get(m)).find((s) => s && s[13] > 0);
  return {
    now: everWorked && latest ? read(latest) : null,
    stepSec: RANGES[range].step * 60,
    points: everWorked ? pointsOf(range, now, (t, s) => ({ t, ...read(s) })) : [],
  };
}

const whole = (n: unknown, max = Number.MAX_SAFE_INTEGER): n is number =>
  Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= max;

/** The steps of one range worth keeping from the file, in order. */
function readSteps(range: HistoryRange, saved: unknown): Map<number, Step> {
  const { step, keep } = RANGES[range];
  const good = (Array.isArray(saved) ? saved : []).filter(
    (s): s is Step =>
      Array.isArray(s) &&
      (s.length === STEP_LENGTH || s.length === OLD_STEP_LENGTH) &&
      whole(s[0]) &&
      whole(s[1], step) &&
      s[1] > 0 &&
      MOST.slice(0, s.length / 2 - 1).every((most, p) => {
        const [sum, of] = [s[2 + p * 2], s[3 + p * 2]];
        return whole(of, p < 3 ? s[1] : undefined) && whole(sum, of * most);
      }),
  );
  const padded = good.map((s) => [...s, ...Array<number>(STEP_LENGTH - s.length).fill(0)]);
  return new Map(padded.sort((a, b) => a[0] - b[0]).slice(-keep).map((s) => [s[0], s]));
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

export function startStatsHistory(takeInternetMinute: () => InternetMinute | null): void {
  loadStatsHistory();
  const sample = () => {
    // A second into the next minute, aimed at afresh each time so drift never skips one.
    setTimeout(sample, MINUTE_MS - (Date.now() % MINUTE_MS) + 1000).unref();
    const internet = takeInternetMinute();
    collectStats().then(
      (s) => recordStats(s, Date.now(), internet),
      (err: Error) => log.warn(`No stats were recorded this minute: ${err.message}`),
    );
  };
  // The processor is measured between two readings: this is the first.
  void collectStats().catch(() => undefined);
  setTimeout(sample, 2000).unref();
}

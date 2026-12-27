// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The arithmetic behind the dashboard's charts. React-free, so a core test can check it
 * (packages/ui has no test runner).
 */
import type { RouterOutputs } from '../../lib/types';
import { knownApp } from '../appIcon';
import type { Status } from '../types';

/** A measurement that failed is null. It is never drawn as 0, and never drawn across. */
export type Value = number | null;

/** One step of the chart. `up` is null where nobody was measuring yet. */
export type Slot = Omit<RouterOutputs['stats']['history']['points'][number], 'up'> & { up: number | null };
export const emptySlot = (t: number): Slot => ({ t, cpu: null, mem: null, disk: null, up: null });

/** The same, of the internet. */
export type NetSlot = RouterOutputs['stats']['internet']['points'][number];
export const emptyNetSlot = (t: number): NetSlot => ({ t, latency: null, loss: null, up: null });

/** [first, last] of each unbroken stretch of values. */
export function runs(points: readonly Value[]): [number, number][] {
  const out: [number, number][] = [];
  points.forEach((v, i) => {
    if (v === null) return;
    const last = out[out.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else out.push([i, i]);
  });
  return out;
}

const at = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`;

/** The line, broken where a value is missing. One value alone between two gaps has no line to be on, so it is a dot. */
export function linePath(points: readonly Value[], x: (i: number) => number, y: (v: number) => number) {
  const all = runs(points);
  return {
    d: all
      .filter(([a, b]) => b > a)
      .map(([a, b]) => 'M' + points.slice(a, b + 1).map((v, k) => at(x(a + k), y(v!))).join('L'))
      .join(''),
    dots: all.filter(([a, b]) => a === b).map(([a]) => ({ x: x(a), y: y(points[a]!) })),
  };
}

/** The little stepped graph: its top edge, and the area under it. `max` is never under 10, or a resting server looks busy. */
export function stepsPath(points: readonly Value[], width: number, height: number) {
  const max = Math.max(10, ...points.map((v) => v ?? 0));
  const step = width / points.length;
  const y = (v: number) => 2 + (height - 4) * (1 - v / max);
  const each = runs(points).map(([a, b]) => ({
    from: a * step,
    to: (b + 1) * step,
    top: points.slice(a, b + 1).map((v, k) => `${at((a + k) * step, y(v!))}L${at((a + k + 1) * step, y(v!))}`).join('L'),
  }));
  return {
    line: each.map((r) => `M${r.top}`).join(''),
    area: each.map((r) => `M${at(r.from, height)}L${r.top}L${at(r.to, height)}Z`).join(''),
  };
}

/** Round numbers from at or under `low` to at or over `high`, about four steps apart. */
export function niceTicks(high: number, low = 0): number[] {
  const rough = (high - low) / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * size >= rough)! * size;
  const from = Math.floor(low / step);
  return Array.from({ length: Math.ceil(high / step) - from + 1 }, (_, i) => (from + i) * step);
}

/** A bar from the zero line to its value, up or down, with the corners at its end rounded. */
export function barPath(x: number, width: number, zero: number, end: number): string {
  const r = Math.min(4, width / 2, Math.abs(end - zero));
  const back = end < zero ? r : -r;
  const right = x + width;
  return `M${at(x, zero)}V${(end + back).toFixed(1)}Q${at(x, end)} ${at(x + r, end)}H${(right - r).toFixed(1)}Q${at(right, end)} ${at(right, end + back)}V${zero.toFixed(1)}Z`;
}

const HOUR = 3600;
/** How far each range looks back, and how many labels it has under it. */
export const RANGES = {
  '1h': { seconds: HOUR, ticks: 7 },
  '1D': { seconds: 24 * HOUR, ticks: 7 },
  '1W': { seconds: 7 * 24 * HOUR, ticks: 8 },
  '1M': { seconds: 30 * 24 * HOUR, ticks: 6 },
} as const;
export type Range = keyof typeof RANGES;

/** The whole range, up to the server's latest step. The part before its first record is there, and is marked as not known. */
export function fillRange<T extends { t: number }>(
  { points, stepSec }: { points: readonly T[]; stepSec: number },
  range: Range,
  empty: (t: number) => T,
): T[] {
  const first = points[0];
  if (!first) return [];
  const before = Math.max(0, Math.round(RANGES[range].seconds / stepSec) - points.length);
  return [
    ...Array.from({ length: before }, (_, i) => empty(first.t - (before - i) * stepSec * 1000)),
    ...points,
  ];
}

export type Sample = Omit<Slot, 'up'>;
export const LIVE = { stepMs: 5000, slots: 121, ticks: 6 } as const;

/** Ten minutes of what this page has seen for itself. A tab nobody looked at leaves a gap. */
export function liveSlots(samples: readonly Sample[]): Slot[] {
  const step = (t: number) => Math.floor(t / LIVE.stepMs);
  const last = samples[samples.length - 1];
  if (!last) return [];
  const seen = new Map(samples.map((s) => [step(s.t), s]));
  return Array.from({ length: LIVE.slots }, (_, i) => {
    const n = step(last.t) - (LIVE.slots - 1 - i);
    const s = seen.get(n);
    return s ? { ...s, t: n * LIVE.stepMs, up: 1 } : emptySlot(n * LIVE.stepMs);
  });
}

/** `count` moments spread evenly from the first slot to the last. */
export function tickTimes(slots: readonly { t: number }[], count: number): number[] {
  const from = slots[0]?.t ?? 0;
  const to = slots[slots.length - 1]?.t ?? 0;
  return Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));
}

export interface Zone {
  clock24h: boolean;
  timezone: string;
}

/** A moment in words, no finer than the range needs. With `to`, somewhere between the two: "Dec 26", or "Dec 26 – 27" across midnight. */
export function timeWords(t: number, kind: 'time' | 'day' | 'date' | 'full', { clock24h, timezone }: Zone, to?: number): string {
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: !clock24h };
  const options: Intl.DateTimeFormatOptions = ({
    time,
    day: { weekday: 'short' },
    date: { month: 'short', day: 'numeric' },
    full: { weekday: 'short', month: 'short', day: 'numeric', ...time },
  } satisfies Record<typeof kind, Intl.DateTimeFormatOptions>)[kind];
  const say = (f: Intl.DateTimeFormat) => (to === undefined ? f.format(t) : f.formatRange(t, Math.max(t, to)));
  try {
    return say(new Intl.DateTimeFormat(undefined, { ...options, timeZone: timezone || undefined }));
  } catch {
    return say(new Intl.DateTimeFormat(undefined, options)); // a time zone this browser doesn't know
  }
}

export type UpState = 'up' | 'partial' | 'down' | 'unknown';
export interface UpSpan {
  state: UpState;
  weight: number;
}

/** A step this long can hide a second outage, and says the day something happened but not the time. */
const COARSE_MS = 3_600_000;

const upState = (up: number | null): UpState => (up === null ? 'unknown' : up <= 0 ? 'down' : up < 1 ? 'partial' : 'up');

/**
 * The strip under a chart, and what it says: how often it was off or partly off, when that last ended, and
 * since when anybody was measuring. `offUntil`: the end of that last step when steps are long, and then
 * `outages` is the fewest there can have been.
 */
export function uptime(slots: readonly { t: number; up: number | null }[]) {
  const spans: UpSpan[] = [];
  let outages = 0;
  let lastOff: number | null = null;
  let was: UpState = 'unknown';
  for (const slot of slots) {
    const state = upState(slot.up);
    const off = state === 'down' || state === 'partial';
    if (off) {
      if (was !== 'down' && was !== 'partial') outages++;
      lastOff = slot.t;
    }
    const last = spans[spans.length - 1];
    if (last?.state === state) last.weight++;
    else spans.push({ state, weight: 1 });
    // Still off after a gap nobody measured is not known to be another time.
    if (state !== 'unknown') was = state;
  }
  const since = slots[0]?.up === null ? (slots.find((s) => s.up !== null)?.t ?? null) : null;
  const step = slots.length > 1 ? slots[1]!.t - slots[0]!.t : 0;
  return { spans, outages, lastOff, offUntil: lastOff !== null && step >= COARSE_MS ? lastOff + step - 1 : null, since };
}

const CATEGORY = ['var(--cat-1)', 'var(--cat-2)', 'var(--cat-3)', 'var(--cat-4)', 'var(--cat-5)'] as const;
export const OTHER = 'var(--cat-other)';

/** Whose hue each of them is: the apps with a symbol of their own (--app-… in tokens.css). */
const OWNERS = ['display', 'donations', 'students', 'kiosk', 'companion'];

/**
 * One of our own apps has the hue of its symbol. The rest take what is left by when they were
 * installed: a colour never goes with an app's size or with who is being shown.
 */
export function appColours(apps: readonly { id: string; createdAt: string }[]): Map<string, string> {
  const order = [...apps].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const left: string[] = [...CATEGORY];
  const colours = new Map<string, string>();
  for (const { id } of order) {
    const own = left.indexOf(CATEGORY[OWNERS.indexOf(knownApp(id) ?? '')] ?? '');
    if (own !== -1) colours.set(id, left.splice(own, 1)[0]!);
  }
  for (const { id } of order) if (!colours.has(id)) colours.set(id, left.shift() ?? OTHER);
  return colours;
}

/** The donut's parts: the apps with a colour of their own, then the rest in one. An app nobody could measure is in none of them. */
export function shares<T extends { id: string }>(apps: readonly T[], value: (app: T) => Value, colours: Map<string, string>) {
  const known = apps.flatMap((app) => {
    const v = value(app);
    return v === null ? [] : [{ apps: [app], value: v, color: colours.get(app.id) ?? OTHER }];
  });
  const rest = known.filter((p) => p.color === OTHER);
  return [
    ...known.filter((p) => p.color !== OTHER),
    ...(rest.length ? [{ apps: rest.flatMap((p) => p.apps), value: sum(rest.map((p) => p.value)), color: OTHER }] : []),
  ];
}

export const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

/** Of the values there are. Null when there are none. */
export function mean(values: readonly Value[]): Value {
  const known = values.filter((v) => v !== null);
  return known.length ? sum(known) / known.length : null;
}

/** Where each part of a ring starts and how long it is, with 2px between them. A tiny part still shows. */
export function arcs(values: readonly number[], round: number): { length: number; offset: number }[] {
  const total = sum(values);
  if (total <= 0) return values.map(() => ({ length: 0, offset: 0 }));
  const gap = values.filter((v) => v > 0).length > 1 ? 2 : 0;
  let offset = 0;
  return values.map((v) => {
    const size = (v / total) * round;
    const arc = { length: v > 0 ? Math.max(1, size - gap) : 0, offset };
    offset += size;
    return arc;
  });
}

/** How many of the ones in use work. Null when none is in use; `good` is null when nobody can tell about any of them. */
export function stage<T extends { state: Status }>(devices: readonly T[], works: (device: T) => boolean) {
  const used = devices.filter((d) => d.state !== 'idle');
  if (used.length === 0) return null;
  const known = used.filter((d) => d.state !== 'unknown');
  return { good: known.length ? known.filter(works).length : null, total: known.length };
}

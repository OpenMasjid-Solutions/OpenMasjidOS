// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Whether the masjid's internet works, how quickly it answers, and who provides it.
 *
 * Four times a minute a connection is opened to each of two addresses that are always
 * there, and closed as soon as it is answered. No name is looked up and nothing is sent, so
 * the time is the distance and nothing else. What a minute of that comes to (`sumUp`):
 *
 * - UP: the rounds in which either address answered. One of them not answering is that
 *   address's trouble; neither answering is the internet's.
 * - LOST: the tries nobody answered. An address that was silent all minute while the other
 *   answered is left out, or a network that blocks one would lose half its packets for ever.
 *   A lost first packet is sent again by the machine itself after a second, so a try answered
 *   later than that lost one too — unless nothing was quicker all minute: then the line is
 *   that slow.
 * - LATENCY: the average of the tries that were not lost.
 *
 * WHAT COULD NOT BE ASKED IS NOT AN OUTAGE. The machine slept, its clock was put right, the
 * core was too busy to look, or had no socket to spare: that counts for nothing. And while
 * neither address has ever answered there is no answer at all (stats/history.ts).
 */
import net from 'node:net';
import { z } from 'zod';
import { log } from '../logger';
import { text } from '../topology/snapshot';
import { getInternetHistory, type HistoryRange, type InternetMinute } from './history';

export interface InternetPoint {
  /** When this step begins, in ms since 1970. */
  t: number;
  /** Average time to an answer, in ms. Null: nothing answered, or nobody was measuring. */
  latency: number | null;
  /** Percent of tries that got no answer, 0 to 100. Null when nobody was measuring. */
  loss: number | null;
  /** How much of the time measured the internet worked, 0 to 1. Null when the server was off. */
  up: number | null;
}

export interface Internet {
  /** The provider's name, or null when we could not find out. Never an address. */
  isp: string | null;
  /** The newest measurement, whatever the range asked for. Null before the first, or when it is too old to be "now". */
  now: Omit<InternetPoint, 't'> | null;
  stepSec: number;
  /** Oldest first, one per step, like `stats.history`. Empty before the first measurement. */
  points: InternetPoint[];
}

const ADDRESSES = ['1.1.1.1', '8.8.8.8'];
/** Eight tries a minute: losing one is 12% of its minute and 0.2% of an hour, an outage shows
 *  within 15 seconds, and it all comes to about 4 MB a day on a connection paid by the MB. */
const ROUND_MS = 15_000;
const GIVE_UP_MS = 2000;
/** When Linux sends the first packet of a connection again. */
const SENT_AGAIN_MS = 1000;
/** The machine's own trouble, not the internet's. */
const OUR_OWN = new Set(['EMFILE', 'ENFILE', 'ENOBUFS', 'ENOMEM', 'EADDRNOTAVAIL']);

/** Milliseconds until `host` answered, Infinity when it did not, null when we could not ask. */
function timeToAnswer(host: string): Promise<number | null> {
  return new Promise((resolve) => {
    const began = performance.now();
    const end = (ms: number | null) => {
      clearTimeout(timer);
      socket.destroy();
      // Long past the limit: the core was busy, and an answer may have been waiting for it.
      resolve(performance.now() - began > GIVE_UP_MS + 500 ? null : ms);
    };
    const socket = net.connect({ host, port: 443 });
    const timer = setTimeout(() => end(Infinity), GIVE_UP_MS).unref();
    socket.once('connect', () => end(performance.now() - began));
    socket.on('error', (err: NodeJS.ErrnoException) => end(OUR_OWN.has(err.code ?? '') ? null : Infinity));
  });
}

const sum = (ms: number[]) => ms.reduce((a, b) => a + b, 0);

/** A minute's rounds, each the time every address took, as what is stored. See the top. */
export function sumUp(rounds: number[][]): InternetMinute | null {
  if (rounds.length === 0) return null;
  const worked = rounds.filter((r) => r.some(Number.isFinite)).length;
  const tries = ADDRESSES.map((_, i) => rounds.map((r) => r[i]))
    .filter((address) => worked === 0 || address.some(Number.isFinite))
    .flat();
  const limit = tries.some((ms) => ms < SENT_AGAIN_MS) ? SENT_AGAIN_MS : Infinity;
  const answered = tries.filter((ms) => ms < limit);
  return [Math.round(sum(answered) * 10), answered.length, tries.length - answered.length, tries.length, worked, rounds.length];
}

/** Start asking. What it returns hands over the rounds since it was last called. */
export function startInternetChecks(): () => InternetMinute | null {
  let rounds: number[][] = [];
  // Between the clock on the wall and the one that stops while the machine sleeps.
  const gap = () => Date.now() - performance.now();
  let before = gap();
  const jumped = () => Math.abs(gap() - before) > 2000;

  const round = async () => {
    const slept = jumped();
    before = gap();
    if (slept) {
      rounds = []; // and nothing now: the network may still be waking up
      return;
    }
    const ms = await Promise.all(ADDRESSES.map(timeToAnswer));
    if (ms.includes(null)) return;
    rounds.push(ms as number[]);
    if (ms.some(Number.isFinite)) void askProvider();
  };
  // At 5, 20, 35 and 50 seconds past: the minute is handed over at 1. The next is aimed at
  // when this one is over, so two never run at once.
  const next = () => {
    setTimeout(() => void round().catch(() => undefined).finally(next), ROUND_MS - (Date.now() % ROUND_MS) + 5000).unref();
  };
  next();

  return () => {
    const minute = jumped() ? null : sumUp(rounds);
    rounds = [];
    return minute;
  };
}

// ── Who provides it ──────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

let isp: string | null = null;
let askAt = 0;
let failed = false;

/** "COMCAST-7922 - Comcast Cable Communications, LLC": the first word is the network's code
 *  name, dropped when there is a name after it. */
export function providerName(holder: string): string {
  const rest = holder.replace(/^\S+\s+(-\s+)?/, '');
  return /[\p{L}\p{N}]/u.test(rest) ? rest : holder;
}

/** One question to RIPEstat, the internet registry's public API. It needs no account, and is
 *  told which software asks, never which masjid. */
async function ripe<T>(question: string, resource: string | null, answer: z.ZodType<T>): Promise<T> {
  const query = new URLSearchParams({ ...(resource && { resource }), sourceapp: 'openmasjidos' });
  const res = await fetch(`https://stat.ripe.net/data/${question}/data.json?${query}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return z.object({ data: answer }).parse(await res.json()).data;
}

/**
 * Once a day, or an hour after it failed. THE MASJID'S ADDRESS STAYS IN HERE: it is not kept,
 * not returned and not logged, and nor is why this failed, because an error can quote it.
 */
async function askProvider(): Promise<void> {
  if (performance.now() < askAt) return;
  askAt = performance.now() + DAY_MS;
  try {
    const { ip } = await ripe('whats-my-ip', null, z.object({ ip: z.string().refine((s) => net.isIP(s) > 0) }));
    const { asns } = await ripe('network-info', ip, z.object({ asns: z.array(z.string().regex(/^\d{1,10}$/)).min(1) }));
    const { holder } = await ripe('as-overview', `AS${asns[0]}`, z.object({ holder: text(120) }));
    isp = providerName(holder);
    failed = false;
  } catch {
    askAt = performance.now() + HOUR_MS;
    if (!failed) log.info("Could not find out the internet provider's name. Asking again every hour.");
    failed = true;
  }
}

export function getInternet(range: HistoryRange): Internet {
  return { isp, ...getInternetHistory(range) };
}

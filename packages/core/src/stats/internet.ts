// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Whether the masjid's internet works, and how quickly it answers.
 *
 * Four times a minute a connection is opened to each of two addresses that are always
 * there, and closed as soon as it is answered. No name is looked up and nothing is sent.
 * One of them not answering is that address's trouble; neither answering, twice running, is
 * the internet's.
 *
 * WHAT COULD NOT BE ASKED IS NOT AN OUTAGE: a core too busy to look, or with no socket to
 * spare, counts for nothing. Nor is a network that has never let either address answer: it
 * may simply block them, so that is "unknown".
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { RECORDS_DIR } from '../config';
import { log } from '../logger';

export interface Internet {
  /** `starting`: not asked yet. `unknown`: neither address has ever answered on this machine. */
  state: 'starting' | 'working' | 'offline' | 'unknown';
  /** The quickest of the latest answers, in ms. Null unless it is working. */
  ms: number | null;
}

const ADDRESSES = ['1.1.1.1', '8.8.8.8'];
/** An outage shows within half a minute, and it comes to about 4 MB a day. */
const ROUND_MS = 15_000;
const GIVE_UP_MS = 2000;
/** The machine's own trouble, not the internet's. */
const OUR_OWN = new Set(['EMFILE', 'ENFILE', 'ENOBUFS', 'ENOMEM', 'EADDRNOTAVAIL']);
/** There once either address has answered: a power cut that takes the router too must not read as "unknown". */
const ANSWERED = path.join(RECORDS_DIR, 'internet-answered');

let now: Internet = { state: 'starting', ms: null };
let silent = 0;
let answered = false;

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

async function round(): Promise<void> {
  const times = await Promise.all(ADDRESSES.map(timeToAnswer));
  const ms = Math.min(...times.map((t) => t ?? Infinity));
  if (Number.isFinite(ms)) {
    silent = 0;
    now = { state: 'working', ms };
    if (!answered) remember();
  } else if (!times.includes(null) && ++silent >= 2) {
    now = { state: answered ? 'offline' : 'unknown', ms: null };
  }
}

function remember(): void {
  answered = true;
  try {
    fs.mkdirSync(RECORDS_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(ANSWERED, '');
  } catch (err) {
    log.warn(`Could not note that the internet works: ${(err as Error).message}`);
  }
}

export function startInternetChecks(): void {
  answered = fs.existsSync(ANSWERED);
  // The next is timed from when this one is over, so two never run at once.
  const next = () => void round().catch(() => undefined).finally(() => setTimeout(next, ROUND_MS).unref());
  next();
}

export const getInternet = (): Internet => now;

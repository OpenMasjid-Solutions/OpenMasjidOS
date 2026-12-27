// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Whether the masjid's internet works, how quickly it answers, and who provides it. */
import type { HistoryRange } from './history';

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

export function getInternet(_range: HistoryRange): Internet {
  return { isp: null, now: null, stepSec: 60, points: [] };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Processor, memory and storage over the last hour, day, week and month.
 */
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

export function getHistory(_range: HistoryRange): History {
  return { stepSec: 60, points: [] };
}

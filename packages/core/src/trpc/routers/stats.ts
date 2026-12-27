// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Live system stats. `get` is a plain query (instant first paint / fallback);
 * `stream` is a WebSocket subscription that yields a fresh snapshot every ~2s
 * (CLAUDE.md §12). Both are protected.
 */
import { z } from 'zod';
import { router, protectedProcedure } from '../trpc';
import { collectStats } from '../../stats/collector';
import { HISTORY_RANGES, getHistory } from '../../stats/history';
import { getInternet } from '../../stats/internet';

const CADENCE_MS = 2000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const statsRouter = router({
  get: protectedProcedure.query(() => collectStats()),

  /** The last hour, day, week or month, for the dashboard's chart. */
  history: protectedProcedure
    .input(z.object({ range: z.enum(HISTORY_RANGES) }))
    .query(({ input }) => getHistory(input.range)),

  /** Whether the internet works just now, and how quickly it answers. */
  internet: protectedProcedure.query(() => getInternet()),

  stream: protectedProcedure.subscription(async function* (opts) {
    yield await collectStats();
    while (!opts.signal?.aborted) {
      await sleep(CADENCE_MS);
      if (opts.signal?.aborted) break;
      yield await collectStats();
    }
  }),
});

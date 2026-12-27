// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What was given through the masjid's apps, for the dashboard's chart. */
import { z } from 'zod';
import { router, protectedProcedure } from '../trpc';
import { getGiving, GIVING_RANGES } from '../../giving/collect';

export const givingRouter = router({
  stats: protectedProcedure.input(z.object({ range: z.enum(GIVING_RANGES) })).query(({ input }) => getGiving(input.range)),
});

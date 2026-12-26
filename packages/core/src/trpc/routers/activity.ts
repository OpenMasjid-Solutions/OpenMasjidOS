// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { z } from 'zod';
import { router, protectedProcedure } from '../trpc';
import { ACTIVITY_CATEGORIES } from '../../activity/events';
import { ACTIVITY_RANGES, listActivity } from '../../activity/store';

export const activityRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        range: z.enum(ACTIVITY_RANGES),
        categories: z.array(z.enum(ACTIVITY_CATEGORIES)).max(ACTIVITY_CATEGORIES.length).optional(),
        minImportance: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
        q: z.string().max(200).optional(),
        cursor: z.string().max(100).optional(),
      }),
    )
    .query(({ input }) => listActivity(input)),
});

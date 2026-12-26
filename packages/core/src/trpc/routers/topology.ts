// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Screens, cameras, kiosks and what is playing where, for the Topology and Devices pages. */
import { router, protectedProcedure } from '../trpc';
import { getTopology } from '../../topology/collect';

export const topologyRouter = router({
  get: protectedProcedure.query(() => getTopology()),
});

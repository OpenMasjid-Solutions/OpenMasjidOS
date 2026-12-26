// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useMemo } from 'react';
import { trpc } from '../lib/trpc';
import { flatten, withLastKnown } from './devices';

/** Each app's last good answer, for as long as this tab is open. */
const lastKnown: Parameters<typeof withLastKnown>[1] = new Map();

/** The devices of every app that has any. Asks again every `everyMs`, only while the page is visible. */
export function useTopology(everyMs = 10_000) {
  const query = trpc.topology.get.useQuery(undefined, { refetchInterval: everyMs });
  const apps = useMemo(() => query.data && withLastKnown(query.data.apps, lastKnown), [query.data]);
  const all = useMemo(() => apps && { apps, ...flatten(apps) }, [apps]);
  return { ...query, data: all };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What is on every screen, asked of the apps that own it (the console's Topology and
 * Devices pages). How they are asked is fabric/ask.ts.
 */
import { askApps, shared, type Answer } from '../fabric/ask';
import { fetchCatalog } from '../store/catalog';
import { within } from '../util/within';
import { readSnapshot, TOPOLOGY_CAPABILITY, type AppTopologyV1 } from './snapshot';

export interface TopologyResult {
  generatedAt: string;
  apps: {
    id: string;
    name: string;
    /** What Docker said. False too when Docker could not be asked, so go by `status`. */
    running: boolean;
    /** too-old: the installed version has no snapshot, so updating it is the way out. */
    status: Answer<unknown>['status'];
    snapshot: AppTopologyV1 | null;
  }[];
}

const CATALOG_TIMEOUT_MS = 1_000;
const CACHE_MS = 5_000;
const CATALOG_EVERY_MS = 10 * 60_000;

let catalogAskedAt = -Infinity;
let offered: ReadonlySet<string> = new Set();

/**
 * Remember which apps the STORE's version puts on the map, so an installed one that does
 * not declare the capability can be called too old rather than left out. Every ten minutes
 * at most: an unreachable catalogue takes 15 seconds to say so, and logs it with a stack.
 *
 * The read is handed back to be waited for, briefly: otherwise a masjid with an older app
 * would open the page after a restart and be told it has no devices at all.
 *
 * shortcut: a read slower than CATALOG_TIMEOUT_MS is made up for by the page's next poll,
 * but one that FAILS (the router still starting after a power cut) only by the next read, ten
 * minutes on; try again sooner after a failure if a masjid ever notices.
 */
function refreshOffered(): Promise<void> | null {
  const now = performance.now();
  if (now - catalogAskedAt < CATALOG_EVERY_MS) return null;
  catalogAskedAt = now;
  return fetchCatalog()
    .then((apps) => {
      // The catalogue is outside data: `provides` may be anything.
      const provides = (a: (typeof apps)[number]) =>
        Array.isArray(a.fabric?.provides) && a.fabric.provides.some((p) => p?.capability === TOPOLOGY_CAPABILITY);
      offered = new Set(apps.filter(provides).map((a) => a.id));
    })
    .catch(() => undefined); // fetchCatalog says so itself
}

export async function collectTopology({
  catalogTimeoutMs = CATALOG_TIMEOUT_MS,
  ...limits
}: { appTimeoutMs?: number; dockerTimeoutMs?: number; catalogTimeoutMs?: number } = {}): Promise<TopologyResult> {
  const reading = refreshOffered();
  const catalogue = reading && within(reading, catalogTimeoutMs); // beside the calls below, not after
  const apps = await askApps(
    {
      label: 'Topology',
      capability: TOPOLOGY_CAPABILITY,
      path: `/fabric/${TOPOLOGY_CAPABILITY}/snapshot`,
      body: {},
      read(reply, note) {
        const said = readSnapshot(reply);
        if (!said || said === 'too-old') return said;
        if (said.leftOut) note('partly_invalid');
        if (said.unmasked) note('link_not_masked');
        return said.snapshot;
      },
    },
    limits,
  );
  await catalogue;

  return {
    generatedAt: new Date().toISOString(),
    apps: apps.flatMap(({ id, name, kind, running, answer }) => {
      const status = answer?.status ?? (kind === 'catalog' && offered.has(id) ? 'too-old' : null);
      return status ? [{ id, name, running, status, snapshot: answer?.value ?? null }] : [];
    }),
  };
}

/** The last answer for 5 seconds, and one collection however many tabs are asking. */
export const getTopology = shared(() => collectTopology(), CACHE_MS);

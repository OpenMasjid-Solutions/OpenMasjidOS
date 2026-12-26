// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What is on every screen, asked of the apps that own it (the console's Topology and
 * Devices pages).
 *
 *   POST http://<appHost()>:<published port>/fabric/topology/snapshot
 *     X-OpenMasjid-App-Secret: <the app's OWN secret>
 *     X-OpenMasjid-Caller-App: omos:platform
 *
 * Apps are found by the capability they declare, never by name. Every installed one gets
 * an answer of its own: one that is down, slow or broken never blanks the others.
 *
 * Camera, room and kiosk names describe the building. A log line here holds an app id and
 * a reason code, and nothing the app said.
 */
import { getFabricApp, getFabricSecret, listInstalledWithHealth, listMetaSummaries } from '../apps/manager';
import type { InstalledApp } from '../apps/types';
import { CodedError, PLATFORM_CALLER_ID, proxyToTarget } from '../fabric/proxy';
import { log } from '../logger';
import { fetchCatalog } from '../store/catalog';
import { appHost } from '../system/app-host';
import { readSnapshot, TOPOLOGY_CAPABILITY, type AppTopologyV1 } from './snapshot';

export interface TopologyResult {
  generatedAt: string;
  apps: {
    id: string;
    name: string;
    /** What Docker said. False too when Docker could not be asked, so go by `status`. */
    running: boolean;
    /** too-old: the installed version has no snapshot, so updating it is the way out. */
    status: 'ok' | 'stopped' | 'unreachable' | 'too-old';
    snapshot: AppTopologyV1 | null;
  }[];
}
type Answer = Pick<TopologyResult['apps'][number], 'status' | 'snapshot'>;
const TOO_OLD: Answer = { status: 'too-old', snapshot: null };

const APP_TIMEOUT_MS = 3_000;
const DOCKER_TIMEOUT_MS = 3_000;
const CATALOG_TIMEOUT_MS = 1_000;
const CACHE_MS = 5_000;
const CATALOG_EVERY_MS = 10 * 60_000;
const LOG_EVERY_MS = 10 * 60_000;

const lastLogged = new Map<string, number>();

/** The page asks every 10 seconds, so the same trouble is written down once in ten minutes. */
function note(appId: string, code: string): void {
  const key = `${appId} (${code})`;
  const now = performance.now();
  if (now - (lastLogged.get(key) ?? -Infinity) < LOG_EVERY_MS) return;
  lastLogged.set(key, now);
  log.warn(`Topology: ${key}.`);
}

function unreachable(appId: string, code: string): Answer {
  note(appId, code);
  return { status: 'unreachable', snapshot: null };
}

async function ask(app: Pick<InstalledApp, 'id' | 'ports'>, timeoutMs: number): Promise<Answer> {
  const port = app.ports[0];
  const targetSecret = getFabricSecret(app.id);
  if (port == null || !targetSecret) return unreachable(app.id, 'no_port');
  try {
    const res = await proxyToTarget({
      host: appHost(),
      port,
      path: `/fabric/${TOPOLOGY_CAPABILITY}/snapshot`,
      body: Buffer.from('{}'),
      targetSecret,
      callerId: PLATFORM_CALLER_ID,
      timeoutMs,
    });
    if (res.status === 404) return TOO_OLD;
    // A Display from before the map has no such route, so its sign-in answers instead of a 404.
    // A real refusal says "forbidden".
    if (res.status === 401 && res.body.toString('utf8').includes('"Please sign in."')) return TOO_OLD;
    if (res.status !== 200) return unreachable(app.id, `http_${res.status}`);
    const read = readSnapshot(JSON.parse(res.body.toString('utf8')));
    if (read === 'too-old') return TOO_OLD;
    if (!read) return unreachable(app.id, 'bad_response');
    if (read.leftOut) note(app.id, 'partly_invalid');
    if (read.unmasked) note(app.id, 'link_not_masked');
    return { status: 'ok', snapshot: read.snapshot };
  } catch (err) {
    // JSON.parse quotes what it could not read, so the error itself is never logged.
    return unreachable(app.id, err instanceof CodedError ? err.code : 'bad_response');
  }
}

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

/** What `work` gives, or null when it has not in `ms`. */
function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, ms, null);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

let listing: ReturnType<typeof listInstalledWithHealth> | null = null;

/** The installed apps. A request that is stuck is left to finish rather than joined by
 *  another on every poll. */
function listApps() {
  listing ??= listInstalledWithHealth().finally(() => {
    listing = null;
  });
  return listing;
}

export async function collectTopology({
  appTimeoutMs = APP_TIMEOUT_MS,
  dockerTimeoutMs = DOCKER_TIMEOUT_MS,
  catalogTimeoutMs = CATALOG_TIMEOUT_MS,
} = {}): Promise<TopologyResult> {
  const reading = refreshOffered();
  const catalogue = reading && within(reading, catalogTimeoutMs); // beside the calls below, not after
  const live = await within(listApps(), dockerTimeoutMs);
  // Docker stuck: our own records still say which apps there are.
  const installed = live?.apps ?? listMetaSummaries().map((a) => ({ ...a, running: false, ports: [] }));

  const answers = await Promise.all(
    installed.map(async (app): Promise<Answer | null> => {
      if (!getFabricApp(app.id)?.provides.includes(TOPOLOGY_CAPABILITY)) return null;
      // "Could not ask Docker" is not "turned off".
      if (!live?.discoveryOk) return unreachable(app.id, 'docker_unreachable');
      if (!app.running) return { status: 'stopped', snapshot: null };
      return ask(app, appTimeoutMs);
    }),
  );
  await catalogue;

  return {
    generatedAt: new Date().toISOString(),
    apps: installed.flatMap(({ id, name, kind, running }, i) => {
      const answer = answers[i] ?? (kind === 'catalog' && offered.has(id) ? TOO_OLD : null);
      return answer ? [{ id, name, running, ...answer }] : [];
    }),
  };
}

let current: { result: Promise<TopologyResult>; until: number } | null = null;

/** The last answer for 5 seconds, and one collection however many tabs are asking. */
export function getTopology(now = performance.now()): Promise<TopologyResult> {
  if (current && now < current.until) return current.result;
  const entry = { result: collectTopology(), until: Infinity };
  current = entry;
  entry.result.then(
    () => {
      entry.until = performance.now() + CACHE_MS;
    },
    () => {
      if (current === entry) current = null; // a failure is not an answer to share
    },
  );
  return entry.result;
}

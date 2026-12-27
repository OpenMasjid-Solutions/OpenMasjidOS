// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What each installed app is using right now. Nothing here runs unless somebody asks. */
import type { ContainerStats } from 'dockerode';
import { listMetaSummaries } from '../apps/manager';
import { readContainer } from '../docker/client';
import { discoverAppsResult, type DiscoveryResult } from '../docker/discovery';
import { boundedSource } from './collector';

export interface AppUsage {
  id: string;
  /** Percent of the whole machine's processor, 0 to 100. Null when Docker can't say. */
  cpuPercent: number | null;
  memBytes: number | null;
  startedAt: string | null;
}

const CACHE_MS = 10_000;
/** How long one answer from Docker is waited for. */
const READ_MS = 3000;
/** Between the two processor readings when there is no recent one to measure from. */
const SETTLE_MS = 1000;
/** A reading older than this would give the average since then, not what is used now. */
const RECENT_MS = 60_000;

interface Reading {
  at: number;
  /** Processor time used so far: by the container, and by the whole machine, every core added up. */
  cpu: { used: number; machine: number } | null;
  mem: number | null;
  started: number | null;
}

/** Memory as `docker stats` shows it: without the file cache the system can take back. No
 *  usage at all means the memory controller is off, as it often is on a Raspberry Pi. */
function memoryOf(memory: ContainerStats['memory_stats'] | undefined): number | null {
  const usage = memory?.usage;
  if (!usage) return null;
  const stats: Partial<Record<string, number>> = { ...memory.stats };
  const cache = stats.total_inactive_file ?? stats.inactive_file ?? 0; // cgroup v1, v2
  return cache < usage ? usage - cache : usage;
}

async function read(id: string, ms: number): Promise<[string, Reading]> {
  const { stats, startedAt } = await readContainer(id, ms);
  const used = stats?.cpu_stats?.cpu_usage?.total_usage;
  const machine = stats?.cpu_stats?.system_cpu_usage;
  const started = Date.parse(startedAt ?? '');
  return [
    id,
    {
      at: performance.now(),
      cpu: used && machine ? { used, machine } : null,
      mem: memoryOf(stats?.memory_stats),
      started: started > 0 ? started : null, // "0001-01-01…" is Docker's "never"
    },
  ];
}

function cpuBetween(before: Reading | undefined, now: Reading): number | null {
  if (!before?.cpu || !now.cpu) return null;
  const used = now.cpu.used - before.cpu.used;
  const machine = now.cpu.machine - before.cpu.machine;
  return used >= 0 && machine > 0 ? (used / machine) * 100 : null; // less than before: it restarted
}

/** An app's containers put together, or null when one of them could not be read: part of an
 *  app is not the app. */
function together(values: (number | null)[], add: (a: number, b: number) => number): number | null {
  const known = values.filter((v) => v !== null);
  return known.length > 0 && known.length === values.length ? known.reduce((a, b) => add(a, b)) : null;
}

/** The apps' containers. A listing that is stuck is not asked for again on every poll. */
const containers = boundedSource<DiscoveryResult>(discoverAppsResult, { apps: new Map(), ok: false }, READ_MS);
let readings = new Map<string, Reading>();

export async function measureUsage({ readMs = READ_MS, settleMs = SETTLE_MS } = {}): Promise<AppUsage[]> {
  const running = new Map([...(await containers()).apps.values()].map((a) => [a.id, a.runningIds]));
  const all = [...running.values()].flat();

  const unmeasured = all.filter((id) => !(performance.now() - (readings.get(id)?.at ?? -Infinity) < RECENT_MS));
  if (unmeasured.length > 0) {
    for (const [id, reading] of await Promise.all(unmeasured.map((id) => read(id, readMs)))) readings.set(id, reading);
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }
  const before = readings;
  readings = new Map(await Promise.all(all.map((id) => read(id, readMs))));

  // Our own records say which apps there are, whether or not Docker can be asked.
  const ids = new Set([...listMetaSummaries().map((a) => a.id), ...running.keys()]);
  return [...ids].map((id) => {
    const parts = running.get(id) ?? [];
    const now = parts.map((c) => readings.get(c)!);
    const sum = (a: number, b: number) => a + b;
    const cpu = together(parts.map((c, i) => cpuBetween(before.get(c), now[i])), sum);
    const started = together(now.map((r) => r.started), Math.max);
    return {
      id,
      cpuPercent: cpu === null ? null : Math.round(Math.min(100, cpu) * 10) / 10,
      memBytes: together(now.map((r) => r.mem), sum),
      startedAt: started === null ? null : new Date(started).toISOString(),
    };
  });
}

let current: { usage: Promise<AppUsage[]>; until: number } | null = null;

/** The last answer for 10 seconds, and one reading of Docker however many pages ask. */
export function getAppUsage(now = performance.now()): Promise<AppUsage[]> {
  if (current && now < current.until) return current.usage;
  const entry = { usage: measureUsage(), until: Infinity };
  current = entry;
  const settle = () => {
    entry.until = performance.now() + CACHE_MS;
  };
  entry.usage.then(settle, settle);
  return entry.usage;
}

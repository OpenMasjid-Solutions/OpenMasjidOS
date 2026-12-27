// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The single dockerode handle. All Docker Engine API access goes through here
 * (CLAUDE.md §15: no ad-hoc Docker access scattered around). The host socket is
 * mounted into the container by the installer's compose file.
 */
import Docker from 'dockerode';
import { within } from '../util/within';

const socketPath = process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';

export const docker = new Docker({ socketPath });

/** Cheap reachability check used by readiness reporting. */
export async function dockerReachable(): Promise<boolean> {
  try {
    await docker.ping();
    return true;
  } catch {
    return false;
  }
}

/* The two below stop asking at `ms` AND stop waiting: docker-modem never answers when the
   connection is cut part-way through a reply, and its abort signal does nothing by then. */

/** What one container is using, straight from Docker. Null where it did not say in `ms`. */
export async function readContainer(id: string, ms: number) {
  const container = docker.getContainer(id);
  const abortSignal = AbortSignal.timeout(ms);
  // One shot: without it Docker takes a second or two to measure the processor itself.
  const options = { stream: false, 'one-shot': true, abortSignal } as { stream: false };
  const [stats, info] = await Promise.all([
    within(container.stats(options), ms).catch(() => null),
    within(container.inspect({ abortSignal }), ms).catch(() => null),
  ]);
  return { stats, startedAt: info?.State?.StartedAt ?? null };
}

export interface DockerDisk {
  /** Every image layer on the disk, each counted once. */
  layers: number;
  images: { Id: string; Size: number; SharedSize?: number }[];
  containers: { ImageID: string; Labels?: Record<string, string> | null; SizeRw?: number }[];
  volumes: { Name: string; UsageData?: { Size: number } | null }[];
}

/** What Docker keeps on the disk. SLOW: it measures every volume. Rejects after `ms`. */
export async function readDockerDisk(ms: number): Promise<DockerDisk> {
  const asked = new Promise<DockerDisk>((resolve, reject) => {
    docker.modem.dial(
      // Not `docker.df()`: Docker 29 and later list what they counted only when asked to.
      {
        path: '/system/df?',
        method: 'GET',
        options: { verbose: 1 },
        abortSignal: AbortSignal.timeout(ms),
        statusCodes: { 200: true, 500: 'server error' },
      },
      // `any`: the answer has two shapes, by Docker's version.
      (err: unknown, df: any) => {
        if (err) return reject(err);
        const disk = {
          layers: df.LayersSize ?? df.ImageUsage?.TotalSize,
          images: df.Images ?? df.ImageUsage?.Items,
          containers: df.Containers ?? df.ContainerUsage?.Items,
          volumes: df.Volumes ?? df.VolumeUsage?.Items ?? [], // left out when there are none
        };
        // OpenMasjidOS itself is an image and a container, so neither list can be missing.
        if (!Number.isFinite(disk.layers) || !disk.images || !disk.containers) return reject(new Error('Docker gave no figures'));
        resolve(disk);
      },
    );
  });
  const disk = await within(asked, ms);
  if (!disk) throw new Error('Docker did not answer in time');
  return disk;
}

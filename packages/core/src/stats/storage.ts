// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What is filling the disk the masjid's data is on, measured in the background and only
 * once somebody has asked: Docker has to go through every app's data for it.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { DATA_DIR } from '../config';
import { readDockerDisk, type DockerDisk } from '../docker/client';
import { appProject } from '../docker/discovery';
import { log } from '../logger';
import { isAppVolume } from '../system/backup';
import { collectStats } from './collector';

/** Bytes. The first four add up to `total`. */
export interface StorageUse {
  /** The apps themselves: their images and their containers' own files. */
  apps: number;
  /** What the apps keep (their volumes), and OpenMasjidOS's own data folder. */
  data: number;
  /** Everything else that is used. */
  system: number;
  free: number;
  total: number;
  measuredAt: string;
}

const KEEP_MS = 10 * 60_000;
const RETRY_MS = 60_000;
/** A slow Docker needs minutes; after this one is given up on, so they never pile up. */
const DOCKER_MS = 5 * 60_000;
const FOLDER_MS = 30_000;

const sum = <T>(list: T[], of: (item: T) => number): number => list.reduce((n, item) => n + of(item), 0);

/**
 * `disk` is the dashboard's own figures, `folder` the platform's data folder. Null when the
 * parts are more than is used, so they cannot all be on this disk.
 */
export function splitStorage(
  docker: DockerDisk,
  disk: { used: number; total: number },
  folder: number,
): Omit<StorageUse, 'measuredAt'> | null {
  const containers = docker.containers.filter((c) => appProject(c.Labels));
  const theirs = new Set(containers.map((c) => c.ImageID));
  const images = docker.images.filter((i) => theirs.has(i.Id));

  // Images share layers, and each one's size counts those again. Its own layers are its
  // alone; the shared ones are on the disk once, whichever images they belong to.
  const shared = (i: (typeof images)[number]) => Math.max(0, i.SharedSize ?? 0);
  const own = (i: (typeof images)[number]) => Math.max(0, i.Size - shared(i));
  const sharedOnce = Math.max(0, docker.layers - sum(docker.images, own));
  const imageBytes = Math.min(docker.layers, sum(images, own) + Math.min(sharedOnce, sum(images, shared)));

  const apps = imageBytes + sum(containers, (c) => c.SizeRw ?? 0);
  // Docker says -1 for a volume that is not on this machine's disks.
  const data = folder + sum(docker.volumes.filter((v) => isAppVolume(v.Name)), (v) => Math.max(0, v.UsageData?.Size ?? 0));

  const used = Math.round(disk.used);
  // The dashboard's total leaves out a reserve for the system. A disk filled into it is full,
  // and its total is then what is used.
  const total = Math.max(Math.round(disk.total), used);
  const system = used - apps - data;
  return system < 0 ? null : { apps, data, system, free: total - used, total };
}

/** The platform's data folder: settings, files, apps' folders. Left in `system` when it is
 *  too much to add up in FOLDER_MS. */
function folderBytes(): Promise<number> {
  return new Promise((resolve) => {
    execFile('du', ['-skx', DATA_DIR], { timeout: FOLDER_MS }, (_err, out) => resolve((Number.parseInt(out, 10) || 0) * 1024));
  });
}

/** Docker's own store is what `/` is on, inside this container. On another disk than the
 *  data folder, what Docker keeps is no part of the figures the dashboard shows. */
function onOneDisk(): boolean {
  const [docker, data] = ['/', DATA_DIR].map((p) => fs.statfsSync(p));
  // Two disks of one model are the same size, but not as full as each other.
  return docker.blocks * docker.bsize === data.blocks * data.bsize && Math.abs(docker.bfree - data.bfree) * 100 < data.blocks;
}

async function measure(): Promise<StorageUse | null> {
  if (!onOneDisk()) return null;
  const [docker, folder] = await Promise.all([readDockerDisk(DOCKER_MS), folderBytes()]);
  const { diskUsed: used, diskTotal: total } = await collectStats();
  if (!(total > 0)) throw new Error('the disk could not be read');
  const parts = splitStorage(docker, { used, total }, folder);
  return parts && { ...parts, measuredAt: new Date().toISOString() };
}

let last: StorageUse | null = null;
let due = -Infinity;
let measuring = false;

/** Null until it has been measured, or when it can't be. The last answer stands while the
 *  next is being measured, but not from a visit long before. */
export function getStorage(now = performance.now()): StorageUse | null {
  if (!measuring && now >= due) {
    measuring = true;
    void measure()
      .then(
        (use) => {
          last = use;
          due = performance.now() + KEEP_MS;
        },
        (err: Error) => {
          last = null;
          due = performance.now() + RETRY_MS;
          log.warn(`What is using the disk could not be measured: ${err.message}`);
        },
      )
      .finally(() => {
        measuring = false;
      });
  }
  return now < due + KEEP_MS ? last : null;
}

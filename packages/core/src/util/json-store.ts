// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Tiny JSON persistence helpers. Writes go through a temp file + rename so a
 * crash mid-write can never leave a half-written config on disk.
 */
import fs from 'node:fs';
import path from 'node:path';
import { log } from '../logger';

export function readJson<T>(file: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    return fallback;
  }
}

export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(value, null, 2));
}

/**
 * Replace `file` with `data` whole or not at all: written to a temp file beside it, then
 * renamed over it. A write the disk refuses part-way (ENOSPC, EIO) leaves the old file as
 * it was — a plain writeFileSync truncates first and leaves it cut short.
 */
export function writeFileAtomic(file: string, data: string, mode = 0o600): void {
  const tmp = `${file}.tmp`;
  try {
    // Create the temp file with its mode from the first byte so secrets (auth.json's
    // password hash, settings.json's notification webhook, stripe.json) are never
    // world-readable — not even briefly. openSync's mode is masked by umask, and is
    // ignored entirely if the tmp survived a prior crashed write, so also chmod
    // explicitly before the atomic rename (rename preserves the inode's mode).
    const fd = fs.openSync(tmp, 'w', mode);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true }); // it holds what failed to land
    } catch {
      /* the write's own error is the one to report */
    }
    throw err;
  }
}

const waiting: Array<() => void> = [];

/** Write now whatever `throttledSave` is still holding back. Never throws. */
export function saveWaiting(): void {
  for (const write of waiting) write();
}

/**
 * When the core is told to stop (a core update, a reboot, Ctrl+C in development), write what
 * is waiting and stop. As Node is PID 1 in its container, a signal nobody handles is ignored
 * and only Docker's kill, ten seconds later, ended it.
 */
export function saveOnStop(): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () =>
      // After any save `recordActivity` has just put off to the end of this turn.
      setImmediate(() => {
        saveWaiting();
        process.exit(0);
      }),
    );
  }
}

/**
 * `save`, but at most once every `everyMs`, for a file that changes all day on an SD card:
 * at once when the last save is older than that, otherwise when it falls due. A save the
 * disk refuses is logged, and tried again at the next change. `saveWaiting` writes one that
 * has not fallen due yet, for a shutdown.
 */
export function throttledSave(save: () => void, everyMs = 5 * 60_000): () => void {
  let due = -Infinity;
  let timer: NodeJS.Timeout | null = null;
  const run = () => {
    timer = null;
    due = performance.now() + everyMs;
    try {
      save();
    } catch (err) {
      log.warn(`Could not save a record: ${(err as Error).message}`);
    }
  };
  waiting.push(() => {
    if (!timer) return;
    clearTimeout(timer);
    run();
  });
  return () => {
    if (timer) return;
    const wait = due - performance.now();
    if (wait <= 0) return run();
    timer = setTimeout(run, wait);
    timer.unref?.();
  };
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Backup = a gzipped tar of platform config + per-app data, streamed straight to
 * the browser (CLAUDE.md §13.3). Read-only, so it can never harm a running app.
 *
 * IMPORTANT: apps keep their real data in named Docker VOLUMES (e.g. a SQLite db
 * at `data:/data`), which live in Docker's storage — NOT under the data dir. So
 * tarring `config/` + `apps/` alone misses every app's data. We therefore also
 * stage each app volume (a throwaway container tars its contents) into a temp dir
 * and fold it into the archive under `volumes/<name>.tar.gz`. Restore recreates
 * those volumes (system/restore.ts). Result: settings, Stripe/Cloudflare creds
 * (config/) AND all app data (volumes/) are captured and restorable.
 *
 * A BACKUP THAT SILENTLY LOST DATA IS WORSE THAN A BACKUP THAT FAILED. Two rules
 * follow, and both are load-bearing (a partial archive that reports success is
 * how the off-site retention prune evicts the last good copy):
 *   1. Any volume we cannot archive fails the WHOLE backup, and its truncated
 *      staging file is deleted rather than folded into the archive.
 *   2. The outer tar's exit code is reported through `BackupHandle.done`, and a
 *      non-zero exit destroys the stream so no consumer can mistake a truncated
 *      archive for a complete one.
 * Callers MUST await `done` and treat `ok === false` as "there is no backup":
 * never record success, and never prune older archives, on a failed run.
 *
 * KNOWN, UNFIXED, AND NOT DETECTABLE HERE: volumes are tarred while the app is
 * running, so an app using SQLite in WAL mode can be captured mid-checkpoint —
 * a `db` newer than its `-wal`, or a main file torn by a checkpoint that landed
 * between two tar reads. Note carefully what that means for the rules above:
 * **tar exits 0 on a torn capture**, because tar read every byte it was asked
 * for and nothing failed. So `BackupResult.ok` CANNOT see this class of damage,
 * and a `ok: true` backup is not by itself proof the databases inside it will
 * open. The rules above make *detectable* failures loud; they do not make the
 * archive byte-consistent.
 *
 * The real fix is app-side and is being done there: each app snapshots its own
 * SQLite with `VACUUM INTO` (or the backup API) so the volume always contains a
 * byte-consistent copy no matter when tar runs. The platform cannot do this for
 * an app — it has no idea which files in a volume are databases, nor a safe way
 * to open them. Do not "solve" it here by adding a plausible-looking check; it
 * would only move the false confidence somewhere harder to see.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { DATA_DIR } from '../config';
import { log } from '../logger';
import { finishing, finishingMessage, isUpdating } from './update-lock';

const STAGING = path.join(DATA_DIR, '.backup-staging');
// A tiny image with `tar` to copy volume contents in/out. Pulled once; override
// for offline/air-gapped installs that pre-load a different tar-capable image.
const VOL_IMAGE = process.env.OPENMASJID_BACKUP_IMAGE ?? 'alpine';

function sh(cmd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args);
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.on('error', () => resolve({ code: -1, stdout }));
    child.on('close', (code) => resolve({ code: code ?? -1, stdout }));
  });
}

/** Raised when a second backup starts while one is already running. The two would
 *  share the single fixed staging path and corrupt each other's archive. */
export class BackupBusyError extends Error {
  constructor(message = 'A backup is already running. Please wait for it to finish and try again.') {
    super(message);
    this.name = 'BackupBusyError';
  }
}

/** How the archive ended. `ok: false` means THERE IS NO USABLE BACKUP. */
export interface BackupResult {
  ok: boolean;
  /** Friendly reason when ok is false; empty on success. */
  message: string;
}

export interface BackupHandle {
  /** The gzipped tar. Destroyed with an error if the archive fails to complete. */
  stream: Readable;
  /** Resolves once the archive is finished. Never treat a run as successful —
   *  and never prune older archives — until this resolves with `ok: true`. */
  done: Promise<BackupResult>;
}

/** Only one backup at a time: manual download and the scheduler share STAGING. */
let running = false;

/** Is a backup being made right now? Lets a caller refuse before committing to a response. */
export function backupInProgress(): boolean {
  return running;
}

/**
 * Why a backup cannot be made right now, or null. Not while a restore runs: it stops the
 * apps and refills their data, so a backup taken then copies data half replaced — and
 * reports success, which the admin would trust (the off-site scheduler skips the same).
 */
export function backupRefusal(): string | null {
  if (isUpdating('restore')) {
    return finishing('restore')
      ? finishingMessage('restore')
      : 'A backup is being restored right now. Please make a backup once it has finished.';
  }
  // The backup runs in this core, which a core update replaces: one started now (the
  // update's hold included) would be cut off part-way.
  if (isUpdating('core')) {
    return finishing('core')
      ? finishingMessage('core')
      : 'OpenMasjidOS is being updated right now. Please make a backup once it has finished.';
  }
  return running ? new BackupBusyError().message : null;
}

function cleanupStaging(): void {
  try {
    fs.rmSync(STAGING, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

/** Remove the staging copy — every app's data — of a backup cut off by a restart or a crash.
 *  For boot, when no backup can be running. */
export function removeBackupLeftovers(): void {
  if (!fs.existsSync(STAGING)) return;
  cleanupStaging();
  log.warn('Removed .backup-staging left behind by a backup that did not finish.');
}

/** Is this Docker volume an app's? Not the platform's own (the Cloudflare tunnel's). */
export const isAppVolume = (name: string): boolean => name.startsWith('omos-') && !name.startsWith('omos-cloudflared');

/** Named Docker volumes that belong to installed apps (compose project omos-*),
 *  excluding OpenMasjidOS's own infra (e.g. the Cloudflare tunnel). `ok: false`
 *  means we could not ASK Docker — very different from "there are none", since
 *  treating it as "none" would quietly produce a backup with no app data.
 *  By NAME, not compose's project label: a volume an older restore created has no label,
 *  and every backup after it left that app's data out while saying it had worked. */
async function appVolumeNames(): Promise<{ ok: boolean; names: string[] }> {
  const res = await sh('docker', ['volume', 'ls', '--format', '{{.Name}}']);
  if (res.code !== 0) return { ok: false, names: [] };
  return {
    ok: true,
    names: res.stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(isAppVolume),
  };
}

/** Tar one volume's contents into outFile via a throwaway container. Returns an
 *  error message on failure (and removes the truncated file, so a half-written
 *  archive can never be folded into the backup and restored over good data). */
function tarVolume(vol: string, outFile: string): Promise<string | null> {
  return new Promise((resolve) => {
    // No log driver: the archive goes to stdout, which Docker would otherwise also write,
    // escaped and several times over, into the container's log until --rm removed it.
    const child = spawn('docker', [
      'run', '--rm', '--log-driver', 'none', '-v', `${vol}:/from:ro`, VOL_IMAGE, 'tar', '-czf', '-', '-C', '/from', '.',
    ]);
    const out = fs.createWriteStream(outFile);
    let err = '';
    let settled = false;
    // Wait for BOTH the container to exit AND the file to be flushed to disk;
    // resolving on the child alone can leave the last chunk unwritten.
    let code: number | null = null;
    let closed = false;
    // A write failure is tracked SEPARATELY from the exit code, because the two
    // are independent: `docker run` can tar every byte and exit 0 while the last
    // flush to our staging file fails (ENOSPC is the likely one — we are writing
    // a copy of every app volume to the same disk). Folding it into `code` with
    // `??=` silently lost exactly that case, since `code` was already 0.
    let writeFailed = false;

    const finish = () => {
      if (settled || !closed || code === null) return;
      settled = true;
      if (code === 0 && !writeFailed) return resolve(null);
      const why = err.trim().split('\n').pop() || (writeFailed ? 'could not be written' : `exit ${code}`);
      log.warn(`Backup: could not archive volume ${vol}: ${why}`);
      try {
        fs.rmSync(outFile, { force: true });
      } catch {
        /* best effort — the whole staging dir is removed anyway */
      }
      resolve(why);
    };

    child.stdout.pipe(out);
    child.stderr.on('data', (d) => (err += d.toString()));
    out.on('close', () => {
      closed = true;
      finish();
    });
    out.on('error', (e) => {
      err += String(e.message);
      closed = true;
      writeFailed = true;
      code ??= -1;
      // Nothing reads its output any more: the client would block on a full pipe for ever,
      // and its container with it, the volume still mounted. Every retry leaked another.
      child.kill('SIGKILL');
      finish();
    });
    child.on('error', (e) => {
      err += String(e.message);
      code = -1;
      out.destroy();
    });
    child.on('close', (c) => {
      code = c ?? -1;
      finish();
    });
  });
}

/** Stage every app volume into STAGING/volumes/. Throws if the app data could not
 *  be captured in full — an incomplete backup must never look like a good one. */
async function stageVolumes(): Promise<{ any: boolean }> {
  cleanupStaging();
  const { ok, names } = await appVolumeNames();
  if (!ok) {
    throw new Error("We couldn't ask Docker which app data to save, so the backup was stopped rather than saved without it.");
  }
  if (names.length === 0) return { any: false };
  const dir = path.join(STAGING, 'volumes');
  fs.mkdirSync(dir, { recursive: true });
  const failed: string[] = [];
  for (const v of names) {
    if (await tarVolume(v, path.join(dir, `${v}.tar.gz`))) failed.push(v);
  }
  if (failed.length > 0) {
    throw new Error(
      `Some app data couldn't be saved (${failed.join(', ')}), so the backup was stopped — an incomplete backup is not safe to rely on.`,
    );
  }
  return { any: true };
}

/**
 * The `tar` arguments for a backup. Exported so a test can run them through the
 * real `tar` binary rather than checking the order by reading this file.
 *
 * Sign-in sessions are left OUT of every backup (auth/sessions.ts says why: a bearer
 * credential, an unencrypted archive, and a restore that would otherwise sign the
 * admin out at some unpredictable later moment).
 *
 * The `--exclude` MUST come before the paths. In GNU tar ≥1.29 — which is the `tar`
 * the runtime image installs (`apk add … tar` in the Dockerfile) — exclusion options
 * are POSITIONAL and affect only the operands that follow them, so the natural-looking
 * spot at the end of this array would exclude nothing and print a warning nobody
 * reads. `test/session-persistence.test.ts` archives a real directory with these
 * exact arguments and lists what came out.
 */
export function backupTarArgs(haveVolumes: boolean): string[] {
  const targets: string[] = [];
  for (const dir of ['config', 'apps']) {
    if (fs.existsSync(`${DATA_DIR}/${dir}`)) targets.push(dir);
  }
  const args = [
    '-cf',
    '-',
    // Still gzip, which a restore reads with -xzf, but fast: the app data in it is gzipped
    // already, so the default level only spent minutes of a Pi's CPU for next to nothing.
    '-I',
    'gzip -1',
    // ANCHORED, and switched back off straight after. GNU tar matches exclusion
    // patterns ANYWHERE in a member name by default, so a bare
    // `--exclude=config/sessions.json` also silently dropped any app's own
    // `apps/<id>/config/sessions.json` — app data, missing from a backup that
    // reported success. The anchoring options are positional too.
    '--anchored',
    '--exclude=config/sessions.json',
    // The atomic-write temp file holds the same tokens and lingers after a failed
    // write (auth/sessions.ts removes it, best-effort — this is the backstop).
    '--exclude=config/sessions.json.tmp',
    '--no-anchored',
    '-C',
    DATA_DIR,
    ...targets,
  ];
  if (haveVolumes) args.push('-C', STAGING, 'volumes');
  return args;
}

/**
 * Produce a tar.gz stream of config/ + apps/ + each app's volume data. Stages
 * volumes first (async), then streams; the staging dir is removed when the stream
 * ends. Throws BackupBusyError if one is already running, or a friendly Error if
 * the app data couldn't be staged in full (nothing is streamed in that case).
 */
export async function backupStream(): Promise<BackupHandle> {
  const refused = backupRefusal();
  if (refused) throw new BackupBusyError(refused);
  running = true;

  let haveVolumes = false;
  try {
    haveVolumes = (await stageVolumes()).any;
  } catch (err) {
    cleanupStaging();
    running = false;
    throw err;
  }

  const args = backupTarArgs(haveVolumes);

  const child = spawn('tar', args);
  const stream = child.stdout as Readable;

  let settled = false;
  const done = new Promise<BackupResult>((resolve) => {
    const finish = (result: BackupResult) => {
      if (settled) return;
      settled = true;
      cleanupStaging();
      running = false;
      if (!result.ok) {
        log.warn(`Backup failed: ${result.message}`);
        // Break the stream so a consumer (the browser download, rclone) sees a
        // failure instead of quietly accepting a truncated archive.
        stream.destroy(new Error(result.message));
      }
      resolve(result);
    };
    child.on('error', (e) =>
      finish({ ok: false, message: `The backup could not be created: ${e.message}` }),
    );
    child.on('close', (code) =>
      finish(
        code === 0
          ? { ok: true, message: '' }
          : { ok: false, message: `The backup file did not finish writing (tar exited ${code}).` },
      ),
    );
  });

  return { stream, done };
}

/** A friendly, sortable default filename for the download. */
export function backupFilename(): string {
  const d = new Date().toISOString().slice(0, 10);
  return `openmasjidos-backup-${d}.tar.gz`;
}

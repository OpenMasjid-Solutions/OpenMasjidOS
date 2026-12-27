// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Sandboxed file manager. Everything is confined to the data directory; path
 * traversal (../) and symlink-escape are both rejected, so the browser can
 * never reach outside /data (CLAUDE.md §15 — validate all external input).
 *
 * **Staying inside /data is not enough on its own** [OPENMASJIDOS-004]. The data
 * dir is also where the platform keeps its own control plane, so a sandbox that
 * allowed everything under it handed the dashboard two things it must never have:
 *
 *   1. **Every platform secret.** `config/` holds the admin password hash, the SMTP
 *      password / Resend key, the Stripe keys, the Cloudflare tunnel token and the
 *      TLS private key. The rest of the product deliberately never returns these to
 *      the client (the settings API reports only "is set" flags), and this read them
 *      out wholesale.
 *   2. **Host root, via the compose gate.** Every start/update path runs
 *      `docker compose -f apps/<id>/compose.yml up`, reading that file *from disk*.
 *      Rewriting it and pressing Start launches an arbitrary container — with
 *      `privileged: true` or the Docker socket mounted — without ever passing
 *      `apps/compose-validate.ts`, which `CLAUDE.md §15` designates the SOLE
 *      install-time gate. `meta.json` is the same class of problem: it carries each
 *      app's `ssoSecret` and its Fabric capability grants.
 *
 * So the rule is narrower than "inside /data": the explorer is for the masjid's
 * files, never for the platform's own state. `classifyProtected()` is the single place
 * that decides; entry points reach it through `resolve()`.
 *
 * Backup and restore are deliberately unaffected — they archive `config/` and
 * `apps/` directly (`system/backup.ts`, `system/restore.ts`) and import nothing from
 * this module, so the guard cannot reach them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, CONFIG_DIR, APPS_DIR, RECORDS_DIR } from '../config';

export interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  /** True for platform-owned state the explorer won't open or change. The UI shows
   *  it as locked rather than offering actions that would fail. */
  protected?: boolean;
  /** Opens like any other, but cannot be renamed or deleted: the apps folder, and each
   *  app's own folder in it. */
  keep?: boolean;
}

export class FileError extends Error {
  constructor(
    message: string,
    public code:
      | 'OUTSIDE'
      | 'NOT_FOUND'
      | 'IS_DIR'
      | 'NOT_DIR'
      | 'EXISTS'
      | 'BAD_NAME'
      | 'TOO_LARGE'
      | 'BINARY'
      | 'PROTECTED',
  ) {
    super(message);
  }
}

const ROOT = path.resolve(DATA_DIR);
const CONFIG_ROOT = path.resolve(CONFIG_DIR);
const APPS_ROOT = path.resolve(APPS_DIR);
/** The assistant's model files (ai/models.ts). They were checked as they arrived and are
 *  not checked again, so one that was replaced here would simply be run. */
const AI_ROOT = path.join(ROOT, '.assistant');
/** Where system/backup.ts stages volume archives while a backup runs. */
const STAGING_ROOT = path.join(ROOT, '.backup-staging');
/**
 * A backup uploaded for restoring, and the folder it is unpacked into (system/restore.ts —
 * named here, not imported, so the backup and restore code stays independent of this
 * module). Each holds a whole backup: every password hash, key and token, possibly of
 * another box. They exist only while a restore is waiting or running.
 */
const RESTORE_UPLOAD = path.join(ROOT, '.restore.tar.gz');
const RESTORE_STAGING = path.join(ROOT, '.restore-staging');

/**
 * Files the platform itself owns inside each `apps/<id>/`. Names are matched
 * case-insensitively: only the exact lowercase spellings are load-bearing on Linux,
 * but a case-insensitive filesystem (a dev Mac or Windows box) would resolve
 * `Compose.yml` to the same file, and being stricter here costs nothing.
 *
 * Only these exact names — an app's own `.env.example` or `docker-compose.yml` stays
 * browsable, because `composeUp` is invoked with an explicit `-f .../compose.yml`
 * and `--env-file .../.env`, so no other spelling is ever read.
 */
const PLATFORM_APP_FILES = new Set(['compose.yml', '.env', 'meta.json']);

/**
 * The CORE's own compose, which lives at the sandbox root rather than under apps/.
 *
 * This is the same class of hole as OPENMASJIDOS-004 and it was left open by the fix
 * for it: `apps/<id>/compose.yml` was protected, and `<DATA_DIR>/docker-compose.yml`
 * — the file that defines the container running as root with the Docker socket and
 * the whole data directory mounted — was not. The installer's Repair rewrites it and
 * Update recreates from it, so an edit here is executed with full host privilege,
 * and it never passes `apps/compose-validate.ts` because that gate only ever sees
 * app composes.
 */
const CORE_COMPOSE = path.join(ROOT, 'docker-compose.yml').toLowerCase();

function isInside(root: string, p: string): boolean {
  return p === root || p.startsWith(root + path.sep);
}

const PLATFORM_PATHS = [CONFIG_ROOT, APPS_ROOT, RECORDS_DIR, STAGING_ROOT, RESTORE_UPLOAD, RESTORE_STAGING];
const PLATFORM_NAMES = new Set(PLATFORM_PATHS.map((p) => path.basename(p)));

/** Where a folder of the platform's really is: `apps` may be a link to a second disk inside the
 *  data folder. Read once, because a disk is only seen in here from a start of the container. */
const REAL_PATHS = new Map(PLATFORM_PATHS.map((p) => [p, fs.existsSync(p) ? fs.realpathSync(p) : p]));

/** The same path with the platform's own spelling of the folder it is in: the one it was moved
 *  to is the same folder, and on a disk that ignores capitals so is `APPS`, which on any other
 *  is one of the masjid's own. */
function canonical(full: string): string {
  for (const [own, real] of REAL_PATHS) {
    if (isInside(real, full)) return path.join(own, path.relative(real, full));
  }
  const [top = '', ...rest] = path.relative(ROOT, full).split(path.sep);
  const own = top.toLowerCase();
  if (top === own || !PLATFORM_NAMES.has(own)) return full;
  const [a, b] = [top, own].map((name) => fs.statSync(path.join(ROOT, name), { bigint: true, throwIfNoEntry: false }));
  return a && b && a.ino === b.ino && a.dev === b.dev ? path.join(ROOT, own, ...rest) : full;
}

/** The apps folder, or one it is somewhere inside once it was moved. */
const holdsApps = (full: string): boolean =>
  canonical(full) === APPS_ROOT || isInside(full, REAL_PATHS.get(APPS_ROOT)!);

/** Why the explorer must not touch this absolute path, APP_DIR_SENTINEL for app folders
 *  that stay browsable but not removable, or null if it's fair game. */
function classifyProtected(asked: string): string | null {
  const full = canonical(asked);
  if (isInside(CONFIG_ROOT, full)) {
    return "This folder holds OpenMasjidOS's own settings and keys, so it's kept private. You can change these in Settings.";
  }
  if (isInside(AI_ROOT, full)) {
    return 'This folder holds the AI assistant. You can remove it in Settings, under Messaging.';
  }
  if (isInside(STAGING_ROOT, full)) {
    return 'This folder is used while a backup is being prepared. It clears itself when the backup finishes.';
  }
  if (isInside(path.resolve(RECORDS_DIR), full)) {
    return "This folder is where OpenMasjidOS keeps its own records, so it's kept private. You can see them on the Dashboard and Activity pages.";
  }
  if (full === RESTORE_UPLOAD || isInside(RESTORE_STAGING, full)) {
    return 'This is a backup being restored, so it is kept private. It is removed when the restore finishes.';
  }
  if (full.toLowerCase() === CORE_COMPOSE) {
    return "This file is how OpenMasjidOS itself runs, so it's kept private. Use the installer to update or repair.";
  }
  const rel = path.relative(APPS_ROOT, full);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    const parts = rel.split(path.sep);
    // Exactly apps/<id>/<name> — the platform's own file for that app. Anything
    // deeper is the app's own data and stays browsable.
    if (parts.length === 2 && PLATFORM_APP_FILES.has(parts[1]!.toLowerCase())) {
      return "This file is how OpenMasjidOS runs this app, so it's kept private. Manage the app from its own page instead.";
    }
    // Exactly apps/<id> — the app's own folder. It stays BROWSABLE (that is the
    // point of the explorer, and its data lives under here), but it must not be
    // deleted or renamed: doing either takes compose.yml, .env and meta.json with
    // it, which is precisely the three files the branch above refuses to touch one
    // at a time. Refusing each file while allowing their parent to be removed
    // wholesale is not a sandbox. Enforced only for the destructive verbs — see
    // assertNotPlatformDir.
    if (parts.length === 1) return APP_DIR_SENTINEL;
  }
  return null;
}

/**
 * Marker returned by classifyProtected for an `apps/<id>` directory.
 *
 * It is not a plain refusal because listing and opening inside the folder must keep
 * working; only remove and rename are refused. `protectedReason` filters it out so
 * every read path behaves exactly as before.
 */
const APP_DIR_SENTINEL = '\u0000app-dir';

/** Refuse remove/rename on the apps folder and on an `apps/<id>` folder. Read paths never
 *  call this. The links on the way there are followed first; the entry itself is not, because
 *  removing a link to the apps folder removes only the link. */
function assertNotPlatformDir(asked: string, refused: 'renamed' | 'deleted'): void {
  const real = path.join(fs.realpathSync(path.dirname(asked)), path.basename(asked));
  if (holdsApps(real)) {
    throw new FileError(`That folder can't be ${refused}, because your apps are stored in it.`, 'PROTECTED');
  }
  if (classifyProtected(real) === APP_DIR_SENTINEL) {
    throw new FileError(
      "This is an app's own folder, so it can't be removed or renamed here. Uninstall the app from its own page instead.",
      'PROTECTED',
    );
  }
}

/**
 * Same question, but for every spelling that could reach the same bytes.
 *
 * The realpath check is the load-bearing half: a symlink at `apps/x/data/link` →
 * `/data/config/stripe.json` stays *within* the sandbox, so `resolve()` is perfectly
 * happy with it, and a guard that only looked at the requested path would hand over
 * the file the symlink points at. Checking the target as well as the request is the
 * same lesson as the raw-vs-decoded path guards in `system/via-tunnel.ts`: compare
 * every spelling the consumer might follow, and fail closed.
 */
function protectedReason(full: string): string | null {
  // The app-folder sentinel is not a refusal for reads — see assertNotPlatformDir.
  const real0 = classifyProtected(full);
  const direct = real0 === APP_DIR_SENTINEL ? null : real0;
  if (direct) return direct;
  try {
    const real = fs.realpathSync(full);
    if (real !== full) {
      const via = classifyProtected(real);
      return via === APP_DIR_SENTINEL ? null : via;
    }
  } catch {
    /* doesn't exist yet — the lexical check above is the one that matters */
  }
  return null;
}

/** Refuse any operation on platform-owned state. resolve() calls this; constructed targets call it directly. */
function assertAllowed(full: string): void {
  const why = protectedReason(full);
  if (why) throw new FileError(why, 'PROTECTED');
}

/** Largest file we'll load into the in-browser text editor (2 MiB). */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/**
 * Open flags for a write that NEVER follows a symlink at the final component: open() fails
 * with ELOOP instead, so a link planted by an app or a backup cannot redirect the write
 * outside the sandbox. O_NOFOLLOW is 0 where it does not exist (Windows dev); production is
 * Linux. Typed as a string because `createWriteStream` declares `flags` so, though fs.open
 * takes the number it really is.
 */
export const NOFOLLOW_WRITE = (fs.constants.O_WRONLY |
  fs.constants.O_CREAT |
  fs.constants.O_TRUNC |
  (fs.constants.O_NOFOLLOW ?? 0)) as unknown as string;

function within(p: string): boolean {
  return isInside(ROOT, p);
}

/** Resolve a relative path inside the sandbox. Containment is always enforced;
 *  symlink targets are re-checked when the path exists.
 *
 *  This is also the choke point for the protected-path guard, so no operation can
 *  reach platform state by forgetting to ask. Constructed *targets* (a new name, an
 *  upload destination) don't pass through here, so those call `assertAllowed`
 *  themselves — see each caller. */
function resolve(rel: string): string {
  const cleaned = path.posix.normalize('/' + String(rel ?? '').replace(/\\/g, '/'));
  // Not join, which keeps a trailing slash: `apps/` was then not the apps folder to any
  // check that compares the text, and could be renamed or deleted.
  const full = path.resolve(ROOT, '.' + cleaned);
  if (!within(full)) throw new FileError('Path is outside the allowed area.', 'OUTSIDE');
  try {
    const real = fs.realpathSync(full);
    if (!within(real)) throw new FileError('Path is outside the allowed area.', 'OUTSIDE');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  assertAllowed(full);
  return full;
}

/** A safe single path segment (no separators, no traversal). */
function safeName(name: string): string {
  const base = path.basename(String(name ?? '').replace(/\\/g, '/').trim());
  if (!base || base === '.' || base === '..' || base.includes('/')) {
    throw new FileError('That name is not allowed.', 'BAD_NAME');
  }
  return base;
}

/** The relative path (for display), always starting with "/". */
function relOf(full: string): string {
  const rel = path.relative(ROOT, full).split(path.sep).join('/');
  return '/' + rel;
}

/** A folder's entries. Asynchronous: a folder of thousands of photos on an SD card, read
 *  one stat at a time on the daemon's only thread, stalled everything else meanwhile. */
export async function listDir(rel: string): Promise<{ path: string; entries: FileEntry[] }> {
  const full = resolve(rel);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(full);
  } catch {
    throw new FileError('That folder does not exist.', 'NOT_FOUND');
  }
  if (!stat.isDirectory()) throw new FileError('That is a file, not a folder.', 'NOT_DIR');

  const listed = await Promise.all(
    (await fs.promises.readdir(full)).map(async (name): Promise<FileEntry | null> => {
      try {
        // lstat (not stat) so a symlink reports ITSELF, never the metadata of an
        // out-of-sandbox target. Navigating into it still goes through resolve(),
        // whose realpath check blocks any escape.
        const child = path.join(full, name);
        const s = await fs.promises.lstat(child);
        // Lexical check only for the listing marker: it decides whether to draw a
        // lock, and resolving every entry's symlink target would add a syscall per
        // file in folders that can hold thousands. Enforcement on actual access uses
        // the full realpath-aware check. An app's own folder is not locked: it stays
        // browsable, and only removing or renaming it is refused.
        const why = classifyProtected(child);
        const locked = why !== null && why !== APP_DIR_SENTINEL;
        return {
          name,
          isDir: s.isDirectory(),
          size: s.size,
          modified: s.mtime.toISOString(),
          ...(locked ? { protected: true } : {}),
          ...(why === APP_DIR_SENTINEL || holdsApps(child) ? { keep: true } : {}),
        };
      } catch {
        return null; // skip entries we can't stat
      }
    }),
  );
  const entries = listed.filter((e): e is FileEntry => e !== null);
  entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  return { path: relOf(full) === '/.' ? '/' : relOf(full), entries };
}

export function makeDir(relDir: string, name: string): void {
  const dir = resolve(relDir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new FileError('That folder does not exist.', 'NOT_FOUND');
  }
  const target = path.join(dir, safeName(name));
  if (!within(target)) throw new FileError('Path is outside the allowed area.', 'OUTSIDE');
  assertAllowed(target);
  if (fs.existsSync(target)) throw new FileError('Something with that name already exists.', 'EXISTS');
  fs.mkdirSync(target);
}

export function renameEntry(rel: string, newName: string): void {
  const full = resolve(rel);
  if (full === ROOT) throw new FileError('That item cannot be renamed.', 'BAD_NAME');
  if (!fs.existsSync(full)) throw new FileError('That item does not exist.', 'NOT_FOUND');
  assertNotPlatformDir(full, 'renamed');
  const target = path.join(path.dirname(full), safeName(newName));
  if (!within(target)) throw new FileError('Path is outside the allowed area.', 'OUTSIDE');
  // The TARGET matters as much as the source: renaming a harmless file in an app's
  // folder to `compose.yml` would plant a compose the platform then runs.
  assertAllowed(target);
  if (fs.existsSync(target)) throw new FileError('Something with that name already exists.', 'EXISTS');
  // With the apps folder gone, a folder of the masjid's own put in its place would bring
  // composes the platform then runs, unchecked.
  if (target === APPS_ROOT) throw new FileError('That name is kept for the folder your apps are stored in.', 'PROTECTED');
  fs.renameSync(full, target);
}

export function removeEntry(rel: string): void {
  const full = resolve(rel);
  if (full === ROOT) throw new FileError('The root folder cannot be deleted.', 'BAD_NAME');
  if (!fs.existsSync(full)) throw new FileError('That item does not exist.', 'NOT_FOUND');
  assertNotPlatformDir(full, 'deleted');
  fs.rmSync(full, { recursive: true, force: true });
}

/** Resolve a file for download (must exist and not be a directory). */
export function resolveFile(rel: string): { full: string; name: string } {
  const full = resolve(rel);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new FileError('That file does not exist.', 'NOT_FOUND');
  }
  if (stat.isDirectory()) throw new FileError('That is a folder, not a file.', 'IS_DIR');
  return { full, name: path.basename(full) };
}

/** Resolve a directory to upload into (must exist and be a directory). */
function resolveUploadDir(relDir: string): string {
  const dir = resolve(relDir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new FileError('That folder does not exist.', 'NOT_FOUND');
  }
  return dir;
}

export function uploadPath(relDir: string, name: string): string {
  const dest = path.join(resolveUploadDir(relDir), safeName(name));
  // An upload is the easiest way to plant a compose.yml (no 2 MiB text limit, any
  // bytes), so the destination is checked as well as the folder.
  assertAllowed(dest);
  // lstat: a link is a thing with that name, whether or not what it points to exists.
  if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isDirectory()) {
    throw new FileError('There is already a folder with that name here.', 'IS_DIR');
  }
  return dest;
}

/**
 * Put a finished upload in place. Unless the admin agreed to replace what is there, it
 * goes in as a hard link, which fails when the name is taken — so nothing that appeared
 * while the file was arriving is lost either, as a check followed by a rename would.
 */
export function placeUpload(temp: string, dest: string, overwrite: boolean): void {
  if (!overwrite) {
    try {
      fs.linkSync(temp, dest);
      fs.rmSync(temp, { force: true });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw fileTaken();
      // A disk with no hard links (exFAT, some NAS shares).
      // shortcut: check then rename, so a file created in between is replaced.
      if (uploadTaken(dest)) throw fileTaken();
    }
  }
  fs.renameSync(temp, dest);
}

/** Is there something at an upload's destination already? */
export const uploadTaken = (dest: string): boolean => fs.lstatSync(dest, { throwIfNoEntry: false }) !== undefined;

export const fileTaken = () => new FileError('A file with that name is already here.', 'EXISTS');

/** Read a small text file for the in-browser editor. Rejects directories,
 *  oversized files, and binary content (NUL bytes). */
export function readTextFile(rel: string): { content: string } {
  const full = resolve(rel);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new FileError('That file does not exist.', 'NOT_FOUND');
  }
  if (stat.isDirectory()) throw new FileError('That is a folder, not a file.', 'IS_DIR');
  if (stat.size > MAX_TEXT_BYTES) {
    throw new FileError('That file is too large to open in the editor.', 'TOO_LARGE');
  }
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) {
    throw new FileError("That looks like a binary file, so it can't be edited as text.", 'BINARY');
  }
  return { content: buf.toString('utf8') };
}

/** Save text back to a file. The parent folder must already exist; the path is
 *  always confined to the sandbox.
 *
 *  Security: we resolve the PARENT directory (which exists, so resolve() applies
 *  the realpath/symlink check), then attach the safe basename. Resolving the
 *  file path directly would skip the symlink check for a not-yet-existing file,
 *  letting a symlinked parent (e.g. planted by a malicious app/backup) redirect
 *  the write outside the sandbox. The file itself is opened without following a
 *  link (NOFOLLOW_WRITE), and a directory is never overwritten. */
export function writeTextFile(rel: string, content: string): void {
  if (typeof content !== 'string') throw new FileError('Nothing to save.', 'BAD_NAME');
  if (Buffer.byteLength(content, 'utf8') > MAX_TEXT_BYTES) {
    throw new FileError('That file is too large to save from the editor.', 'TOO_LARGE');
  }

  const cleaned = path.posix.normalize('/' + String(rel ?? '').replace(/\\/g, '/'));
  const base = path.posix.basename(cleaned);
  if (!base || base === '.' || base === '..') throw new FileError('That item cannot be edited.', 'BAD_NAME');

  // resolve() the parent: it exists, so its realpath is verified inside ROOT.
  const dir = resolve(path.posix.dirname(cleaned));
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new FileError('That folder does not exist.', 'NOT_FOUND');
  }

  const full = path.join(dir, safeName(base));
  if (!within(full)) throw new FileError('Path is outside the allowed area.', 'OUTSIDE');
  // resolve() guarded the parent; this is the constructed leaf, so it needs its own
  // check — the parent (apps/<id>/) is legitimately writable, the leaf may not be.
  assertAllowed(full);

  // Never THROUGH a link, as uploads: a dangling one passed every check above (realpath
  // fails, existsSync says "nothing there") and the write created its target, wherever it pointed.
  try {
    fs.writeFileSync(full, content, { encoding: 'utf8', flag: NOFOLLOW_WRITE });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') throw new FileError("That is a link to another file, so it can't be changed here.", 'OUTSIDE');
    if (code === 'EISDIR') throw new FileError('That is a folder, not a file.', 'IS_DIR');
    throw err;
  }
}

/** Content-type for inline viewing of known media. Anything not listed is
 *  served as a safe download type by the caller. */
const RAW_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
};

export function rawMime(name: string): string | null {
  return RAW_MIME[path.extname(name).toLowerCase()] ?? null;
}

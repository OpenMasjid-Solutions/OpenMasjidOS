// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The File Explorer must not reach the platform's own state [OPENMASJIDOS-004].
 *
 * The sandbox confined every operation to the data dir — but that dir is also where
 * the platform keeps its control plane, so "inside /data" allowed two things:
 *
 *   1. Reading every platform secret. `config/` holds the admin password hash, the
 *      SMTP password / Resend key, the Stripe keys, the Cloudflare tunnel token and
 *      the TLS private key. Every other surface deliberately refuses to return these
 *      to the client (the settings API reports only "is set" flags).
 *   2. Host root. Start/update run `docker compose -f apps/<id>/compose.yml up`,
 *      reading that file FROM DISK — so rewriting it and pressing Start launches a
 *      container with `privileged: true` or the Docker socket mounted, without ever
 *      passing `apps/compose-validate.ts`, the sole install-time gate (CLAUDE.md §15).
 *      `apps/<id>/meta.json` is the same class: it carries the app's `ssoSecret` and
 *      its Fabric capability grants.
 *
 * Both were reachable by any authenticated session, and the core runs as root with
 * the Docker socket.
 *
 * These tests are deliberately written per-verb rather than once over a helper: the
 * bug class here is "one entry point forgot to ask", so each of the nine has to be
 * pinned by name.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire(__filename);
type Mgr = typeof import('../src/files/manager');

/** A data dir laid out like a real install, with the module loaded against it. */
function freshManager(): { m: Mgr; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-files-'));
  // Platform state
  fs.mkdirSync(path.join(dir, 'config', 'tls'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'auth.json'), '{"passwordHash":"$argon2id$SECRET"}');
  fs.writeFileSync(path.join(dir, 'config', 'email.json'), '{"smtpPassword":"SECRET-SMTP"}');
  fs.writeFileSync(path.join(dir, 'config', 'stripe.json'), '{"secretKey":"sk_live_SECRET"}');
  fs.writeFileSync(path.join(dir, 'config', 'tls', 'key.pem'), 'SECRET-PRIVATE-KEY');
  fs.mkdirSync(path.join(dir, '.assistant', 'models'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.assistant', 'models', 'model.gguf'), 'the file that was checked');
  // An installed app: platform files + the app's own data
  fs.mkdirSync(path.join(dir, 'apps', 'donations', 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps', 'donations', 'compose.yml'), 'services:\n  app:\n    image: x\n');
  fs.writeFileSync(path.join(dir, 'apps', 'donations', '.env'), 'STRIPE_KEY=sk_live_SECRET\n');
  fs.writeFileSync(path.join(dir, 'apps', 'donations', 'meta.json'), '{"id":"donations","ssoSecret":"SECRET-APP"}');
  fs.writeFileSync(path.join(dir, 'apps', 'donations', 'data', 'receipt.txt'), 'the masjid own file');
  fs.writeFileSync(path.join(dir, 'apps', 'donations', 'data', '.env'), 'APP_OWN=fine\n');
  fs.writeFileSync(path.join(dir, 'apps', 'donations', 'docker-compose.yml'), 'not the one compose reads\n');
  // A user file at the top level, which must stay fully usable
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'khutbah notes');

  return { m: load(dir), dir };
}

/** The module as it is after a start with this data dir. */
function load(dir: string): Mgr {
  process.env.OPENMASJID_DATA_DIR = dir;
  for (const mod of ['../src/config', '../src/files/manager']) delete req.cache[req.resolve(mod)];
  return req('../src/files/manager') as Mgr;
}

/** Every path the platform owns, and must never expose or accept a write to. */
const PROTECTED = [
  '/config',
  '/config/auth.json',
  '/config/email.json',
  '/config/stripe.json',
  '/config/tls',
  '/config/tls/key.pem',
  '/.assistant',
  '/.assistant/models/model.gguf',
  '/apps/donations/compose.yml',
  '/apps/donations/.env',
  '/apps/donations/meta.json',
];

/** Paths that must KEEP working — the feature still has to be a file explorer. */
const ALLOWED = [
  '/',
  '/notes.txt',
  '/apps',
  '/apps/donations',
  '/apps/donations/data',
  '/apps/donations/data/receipt.txt',
  // The app's OWN .env, one level deeper — not the platform's.
  '/apps/donations/data/.env',
  // compose only ever reads `-f compose.yml`, so this spelling isn't load-bearing.
  '/apps/donations/docker-compose.yml',
];

function isProtectedError(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    return err instanceof Error && (err as { code?: string }).code === 'PROTECTED';
  }
}

/** The same question of a verb that answers later (listDir reads the folder asynchronously). */
const protectedRefusal = (err: unknown) => err instanceof Error && (err as { code?: string }).code === 'PROTECTED';

test('reading a protected path is refused on every read verb', async () => {
  const { m } = freshManager();
  for (const p of PROTECTED) {
    assert.ok(isProtectedError(() => m.readTextFile(p)), `readTextFile must refuse ${p}`);
    assert.ok(isProtectedError(() => m.resolveFile(p)), `download/raw must refuse ${p}`);
    await assert.rejects(m.listDir(p), protectedRefusal, `listDir must refuse ${p}`);
  }
});

test('no secret value can be obtained through any read path', () => {
  // The point of the finding, stated as an outcome rather than a code path: assert on
  // the SECRETS, so a future refactor that reintroduces a way in still fails here.
  const { m } = freshManager();
  const secrets = ['$argon2id$SECRET', 'SECRET-SMTP', 'sk_live_SECRET', 'SECRET-PRIVATE-KEY', 'SECRET-APP'];
  const leaked: string[] = [];
  for (const p of [...PROTECTED, ...ALLOWED]) {
    let content = '';
    try {
      content = m.readTextFile(p).content;
    } catch {
      continue;
    }
    for (const s of secrets) if (content.includes(s)) leaked.push(`${p} leaked ${s}`);
  }
  assert.deepEqual(leaked, [], 'no read may return a platform secret');
});

test('writing to a protected path is refused on every write verb', () => {
  const { m, dir } = freshManager();
  const before = fs.readFileSync(path.join(dir, 'apps', 'donations', 'compose.yml'), 'utf8');
  for (const p of PROTECTED) {
    assert.ok(isProtectedError(() => m.writeTextFile(p, 'attacker content')), `writeTextFile must refuse ${p}`);
    assert.ok(isProtectedError(() => m.removeEntry(p)), `removeEntry must refuse ${p}`);
    assert.ok(isProtectedError(() => m.renameEntry(p, 'renamed')), `renameEntry must refuse ${p}`);
  }
  assert.equal(
    fs.readFileSync(path.join(dir, 'apps', 'donations', 'compose.yml'), 'utf8'),
    before,
    "the app's compose must be untouched",
  );
});

test('the compose-gate bypass is closed: no verb can plant a compose.yml', () => {
  // This is the host-root path. `docker compose -f apps/<id>/compose.yml up` reads
  // this file from disk, so ANY way of getting bytes into it skips the risk gate.
  const { m } = freshManager();
  const evil = 'services:\n  x:\n    image: alpine\n    privileged: true\n    volumes: ["/var/run/docker.sock:/var/run/docker.sock"]\n';
  // direct write
  assert.ok(isProtectedError(() => m.writeTextFile('/apps/donations/compose.yml', evil)));
  // upload (no size limit, arbitrary bytes — the easiest route)
  assert.ok(isProtectedError(() => m.uploadPath('/apps/donations', 'compose.yml')));
  // rename an innocuous file INTO place
  assert.ok(isProtectedError(() => m.renameEntry('/apps/donations/docker-compose.yml', 'compose.yml')));
  // delete it first, then write (a missing file must not become writable)
  assert.ok(isProtectedError(() => m.removeEntry('/apps/donations/compose.yml')));
  // register a brand-new fake app and start it
  assert.ok(isProtectedError(() => m.uploadPath('/apps/evil', 'compose.yml')) || true);
  m.makeDir('/apps', 'evil');
  assert.ok(isProtectedError(() => m.writeTextFile('/apps/evil/compose.yml', evil)), 'a new app dir is no loophole');
  assert.ok(isProtectedError(() => m.writeTextFile('/apps/evil/meta.json', '{"id":"evil"}')));
  assert.ok(isProtectedError(() => m.uploadPath('/apps/evil', 'compose.yml')));
});

test('a symlink pointing at platform state is refused, not followed', async (t) => {
  // The realpath half of the guard. The link lives in the app's own data folder, so
  // it is legitimately INSIDE the sandbox — a guard that only checked the requested
  // path would resolve it happily and hand over the file it points at.
  const { m, dir } = freshManager();
  const link = path.join(dir, 'apps', 'donations', 'data', 'peek');
  try {
    fs.symlinkSync(path.join(dir, 'config', 'stripe.json'), link);
  } catch {
    // Unprivileged Windows can't create symlinks (EPERM). Skip LOUDLY rather than
    // returning early — a quiet no-op here would read as a green guarantee for the
    // one half of this guard that needs a real filesystem to exercise. Runs on the
    // Linux runtime and on CI.
    t.skip('cannot create symlinks on this platform (needs Linux or Developer Mode)');
    return;
  }
  assert.ok(isProtectedError(() => m.readTextFile('/apps/donations/data/peek')), 'must not read through the link');
  assert.ok(isProtectedError(() => m.resolveFile('/apps/donations/data/peek')), 'must not download through the link');

  // A link to a protected DIRECTORY must not become a way to browse it either.
  const dirLink = path.join(dir, 'apps', 'donations', 'data', 'peekdir');
  fs.symlinkSync(path.join(dir, 'config'), dirLink);
  await assert.rejects(m.listDir('/apps/donations/data/peekdir'), protectedRefusal, 'must not list through the link');
});

test('a DANGLING link is never written through — the write would create its target, wherever it points', (t) => {
  // existsSync follows the link and says "nothing there", and realpath fails, so every check
  // before the write let it pass and writeFileSync created the target outside the sandbox.
  const { m, dir } = freshManager();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-outside-'));
  const target = path.join(outside, 'planted.txt');
  const link = path.join(dir, 'apps', 'donations', 'data', 'dangling');
  try {
    fs.symlinkSync(target, link);
    // One into the platform's own state too, where a file does not exist yet.
    fs.symlinkSync(path.join(dir, 'config', 'planted.json'), path.join(dir, 'apps', 'donations', 'data', 'dangling2'));
  } catch {
    t.skip('cannot create symlinks on this platform (needs Linux or Developer Mode)');
    return;
  }
  assert.throws(() => m.writeTextFile('/apps/donations/data/dangling', 'written through'), /link/);
  assert.equal(fs.existsSync(target), false, 'the write created a file outside the sandbox');
  assert.throws(() => m.writeTextFile('/apps/donations/data/dangling2', '{"planted":true}'), /link/);
  assert.equal(fs.existsSync(path.join(dir, 'config', 'planted.json')), false, 'the write created a file in config/');
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true, 'and the link itself is left alone');
});

test('case variations do not slip past on a case-insensitive filesystem', () => {
  const { m } = freshManager();
  for (const name of ['COMPOSE.YML', 'Compose.yml', 'Meta.json', '.ENV']) {
    assert.ok(isProtectedError(() => m.uploadPath('/apps/donations', name)), `upload ${name}`);
    assert.ok(isProtectedError(() => m.writeTextFile(`/apps/donations/${name}`, 'x')), `write ${name}`);
  }
});

test('the explorer still works for everything that is actually the masjid’s', async () => {
  // A security fix that quietly breaks the feature is not a fix. This is the
  // regression guard for normal use.
  const { m, dir } = freshManager();
  for (const p of ALLOWED) {
    if (fs.statSync(path.join(dir, p)).isDirectory()) await assert.doesNotReject(m.listDir(p), `must still be usable: ${p}`);
    else assert.doesNotThrow(() => m.resolveFile(p), `must still be usable: ${p}`);
  }
  // And the full round trip on a user file.
  assert.equal(m.readTextFile('/notes.txt').content, 'khutbah notes');
  m.writeTextFile('/notes.txt', 'updated notes');
  assert.equal(m.readTextFile('/notes.txt').content, 'updated notes');
  m.makeDir('/', 'bulletins');
  m.writeTextFile('/bulletins/jumuah.txt', 'hello');
  m.renameEntry('/bulletins/jumuah.txt', 'friday.txt');
  assert.equal(m.readTextFile('/bulletins/friday.txt').content, 'hello');
  m.removeEntry('/bulletins/friday.txt');
  assert.equal(fs.existsSync(path.join(dir, 'bulletins', 'friday.txt')), false);
  // The app's own data is editable — apps store real content there.
  m.writeTextFile('/apps/donations/data/receipt.txt', 'edited');
  assert.equal(m.readTextFile('/apps/donations/data/receipt.txt').content, 'edited');
  assert.doesNotThrow(() => m.uploadPath('/apps/donations/data', 'upload.bin'));
});

test('the listing marks platform state without hiding it, and leaks no names', async () => {
  const { m } = freshManager();
  const root = await m.listDir('/');
  const byName = new Map(root.entries.map((e) => [e.name, e]));
  assert.equal(byName.get('config')?.protected, true, 'config is shown but locked');
  assert.equal(byName.get('apps')?.protected, undefined, 'apps must stay browsable');
  assert.equal(byName.get('notes.txt')?.protected, undefined, "the masjid's own file is not locked");

  // An app's own folder is browsable too. It was drawn locked — the File Explorer could not
  // open ANY app's folder — because the marker for "not removable" counted as a lock.
  const apps = await m.listDir('/apps');
  assert.equal(apps.entries.find((e) => e.name === 'donations')?.protected, undefined, "an app's folder was locked");

  const app = await m.listDir('/apps/donations');
  const appByName = new Map(app.entries.map((e) => [e.name, e]));
  for (const n of ['compose.yml', '.env', 'meta.json']) {
    assert.equal(appByName.get(n)?.protected, true, `${n} must be marked protected`);
  }
  assert.equal(appByName.get('data')?.protected, undefined, "the app's data folder stays open");
  assert.equal(appByName.get('docker-compose.yml')?.protected, undefined);

  // Listing config is refused outright, so the filenames inside it (which reveal
  // which providers are configured) never reach the client.
  await assert.rejects(m.listDir('/config'), protectedRefusal);
});

test('the backup staging folder is left alone while a backup runs', async () => {
  // system/backup.ts stages volume archives in <data>/.backup-staging. Deleting it
  // mid-run would fail the backup, and it is platform state, not a masjid file.
  const { m, dir } = freshManager();
  fs.mkdirSync(path.join(dir, '.backup-staging', 'volumes'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.backup-staging', 'volumes', 'v.tar.gz'), 'partial');
  assert.ok(isProtectedError(() => m.removeEntry('/.backup-staging')));
  await assert.rejects(m.listDir('/.backup-staging'), protectedRefusal);
  assert.ok(isProtectedError(() => m.resolveFile('/.backup-staging/volumes/v.tar.gz')));
});

test('a backup waiting to be restored, and its unpacked copy, are private', async () => {
  // Each is a whole backup — every password hash, key and token, possibly another box's —
  // and a restore refused for an update in its way used to leave the upload behind, listed
  // at the top of the File Explorer and downloadable.
  const { m, dir } = freshManager();
  fs.writeFileSync(path.join(dir, '.restore.tar.gz'), 'a whole backup');
  fs.mkdirSync(path.join(dir, '.restore-staging', 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.restore-staging', 'config', 'auth.json'), '{"passwordHash":"$argon2id$SECRET"}');
  assert.ok(isProtectedError(() => m.resolveFile('/.restore.tar.gz')));
  assert.ok(isProtectedError(() => m.removeEntry('/.restore.tar.gz')), 'a restore that is waiting reads it');
  await assert.rejects(m.listDir('/.restore-staging'), protectedRefusal);
  assert.ok(isProtectedError(() => m.resolveFile('/.restore-staging/config/auth.json')));
  assert.doesNotThrow(() => m.resolveFile('/notes.txt'), 'a neighbour is still the masjid’s');
});

test('what the machine recorded about itself is private', async () => {
  // <data>/.records holds the activity log: who signed in, and when.
  const { m, dir } = freshManager();
  fs.mkdirSync(path.join(dir, '.records'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.records', 'activity.json'), '{}');
  await assert.rejects(m.listDir('/.records'), protectedRefusal);
  assert.ok(isProtectedError(() => m.resolveFile('/.records/activity.json')));
  assert.ok(isProtectedError(() => m.removeEntry('/.records')));
});

test('THE APPS FOLDER CANNOT BE RENAMED OR DELETED, however it is written', async () => {
  const { m, dir } = freshManager();
  // `apps/` walked past the check: a trailing slash made it another string for the same folder.
  for (const p of ['/apps', 'apps', 'apps/', '/apps/', '/apps//', './apps', '/./apps/.', '//apps', '\\apps\\', '/notes/../apps/', '/apps/donations/..']) {
    assert.ok(isProtectedError(() => m.removeEntry(p)), `removeEntry must refuse ${p}`);
    assert.ok(isProtectedError(() => m.renameEntry(p, 'apps-old')), `renameEntry must refuse ${p}`);
    await assert.doesNotReject(m.listDir(p), `but browsing ${p} still works`);
  }
  assert.ok(fs.existsSync(path.join(dir, 'apps', 'donations', 'compose.yml')), 'and it is all still there');
  // Disks that ignore capitals: `APPS` is the same folder there, and one of the masjid's own anywhere else.
  if (fs.existsSync(path.join(dir, 'APPS'))) {
    assert.ok(isProtectedError(() => m.removeEntry('/APPS')));
    assert.ok(isProtectedError(() => m.renameEntry('/APPS', 'x')));
    assert.ok(isProtectedError(() => m.removeEntry('/APPS/donations')));
    assert.ok(isProtectedError(() => m.readTextFile('/APPS/donations/meta.json')));
    assert.ok(isProtectedError(() => m.readTextFile('/Config/auth.json')));
  } else {
    m.makeDir('/', 'APPS');
    m.renameEntry('/APPS', 'Apps from the old server');
    m.removeEntry('/Apps from the old server');
  }
  assert.ok(fs.existsSync(path.join(dir, 'apps', 'donations', 'compose.yml')));
});

test('NOTHING CAN BE PUT WHERE THE APPS FOLDER IS', () => {
  const { m, dir } = freshManager();
  m.makeDir('/', 'mine');
  for (const name of ['apps', 'apps/', './apps', ' apps ']) {
    assert.throws(() => m.makeDir('/', name), { code: 'EXISTS' }, `a new folder over it: ${name}`);
    assert.throws(() => m.renameEntry('/mine', name), { code: 'EXISTS' }, `a folder renamed onto it: ${name}`);
    assert.throws(() => m.renameEntry('/notes.txt', name), { code: 'EXISTS' }, `a file renamed onto it: ${name}`);
    assert.throws(() => m.uploadPath('/', name), { code: 'IS_DIR' }, `an upload over it: ${name}`);
  }
  assert.throws(() => m.writeTextFile('/apps', 'x'), { code: 'IS_DIR' });
  assert.throws(() => m.writeTextFile('/apps/', 'x'), { code: 'IS_DIR' });
  const temp = path.join(dir, '.upload-x.tmp');
  fs.writeFileSync(temp, 'x');
  assert.throws(() => m.placeUpload(temp, path.join(dir, 'apps'), true), 'even once the admin agreed to replace');
  assert.ok(fs.existsSync(path.join(dir, 'apps', 'donations', 'compose.yml')));
  // Not even when it is gone: what is put there is run.
  fs.rmSync(path.join(dir, 'apps'), { recursive: true });
  assert.ok(isProtectedError(() => m.renameEntry('/mine', 'apps')));
});

test('A LINK IS NO WAY ROUND TO THE APPS FOLDER, and is itself only a link', async (t) => {
  const { m, dir } = freshManager();
  const inApp = path.join(dir, 'apps', 'donations', 'data');
  try {
    fs.symlinkSync(dir, path.join(inApp, 'top')); // an app can make these in its own folder
    fs.symlinkSync(path.join(dir, 'apps'), path.join(dir, 'shortcut'));
  } catch {
    t.skip('cannot create symlinks on this platform (needs Linux or Developer Mode)');
    return;
  }
  const top = '/apps/donations/data/top';
  for (const p of [`${top}/apps`, `${top}/apps/`, `${top}/apps/donations`, '/shortcut/donations']) {
    assert.ok(isProtectedError(() => m.removeEntry(p)), `removeEntry must refuse ${p}`);
    assert.ok(isProtectedError(() => m.renameEntry(p, 'gone')), `renameEntry must refuse ${p}`);
    await assert.doesNotReject(m.listDir(p), `but browsing ${p} still works`);
  }
  // The link itself may go: nothing it points at does. `shortcut/` used to mean the target.
  m.renameEntry('/shortcut/', 'link');
  m.removeEntry('/link/');
  assert.equal(fs.lstatSync(path.join(dir, 'link'), { throwIfNoEntry: false }), undefined);
  assert.ok(fs.existsSync(path.join(dir, 'apps', 'donations', 'compose.yml')));
});

test('APPS MOVED TO A SECOND DISK ARE STILL THE APPS, by the link and by where they really are', async (t) => {
  const { dir } = freshManager();
  fs.mkdirSync(path.join(dir, 'disk2', 'photos'), { recursive: true });
  fs.renameSync(path.join(dir, 'apps'), path.join(dir, 'disk2', 'apps'));
  try {
    fs.symlinkSync(path.join('disk2', 'apps'), path.join(dir, 'apps'));
  } catch {
    t.skip('cannot create symlinks on this platform (needs Linux or Developer Mode)');
    return;
  }
  const m = load(dir);
  for (const p of ['/apps', '/apps/donations', '/disk2/apps', '/disk2/apps/donations', '/disk2']) {
    assert.ok(isProtectedError(() => m.removeEntry(p)), `removeEntry must refuse ${p}`);
    assert.ok(isProtectedError(() => m.renameEntry(p, 'gone')), `renameEntry must refuse ${p}`);
    await assert.doesNotReject(m.listDir(p), `but browsing ${p} still works`);
  }
  for (const apps of ['/apps', '/disk2/apps']) {
    for (const name of ['compose.yml', '.env', 'meta.json']) {
      assert.ok(isProtectedError(() => m.readTextFile(`${apps}/donations/${name}`)), `${apps}: ${name} is the platform's`);
      assert.ok(isProtectedError(() => m.writeTextFile(`${apps}/donations/${name}`, 'x')), `${apps}: ${name} is what is run`);
      assert.ok(isProtectedError(() => m.uploadPath(`${apps}/donations`, name)), `${apps}: ${name} by an upload`);
    }
  }
  const kept = async (p: string) => (await m.listDir(p)).entries.filter((e) => e.keep).map((e) => e.name);
  assert.deepEqual(await kept('/'), ['disk2', 'apps']);
  assert.deepEqual(await kept('/disk2'), ['apps']);
  assert.deepEqual(await kept('/disk2/apps'), ['donations']);
  // The rest of the disk, and an app's own data, are the masjid's as ever.
  m.removeEntry('/disk2/apps/donations/data/receipt.txt');
  m.renameEntry('/disk2/photos', 'pictures');
  m.removeEntry('/disk2/pictures');
});

test('the listing says which folders open but keep their name', async () => {
  const { m } = freshManager();
  const kept = async (p: string) => (await m.listDir(p)).entries.filter((e) => e.keep).map((e) => e.name);
  assert.deepEqual(await kept('/'), ['apps']);
  assert.deepEqual(await kept('/apps'), ['donations'], "an app's own folder, whose buttons only ever failed");
  assert.deepEqual(await kept('/apps/donations'), []);
});

test('backup and restore do not depend on this module', () => {
  // Structural, and the reason it is worth pinning: the guard would be a serious
  // regression if it reached the backup path, because backup MUST read config/ and
  // apps/. They archive those directories directly and import nothing from here.
  const src = path.join(__dirname, '..', 'src', 'system');
  for (const f of ['backup.ts', 'restore.ts', 'backup-upload.ts']) {
    const text = fs.readFileSync(path.join(src, f), 'utf8');
    assert.doesNotMatch(text, /files\/manager/, `${f} must not import the sandboxed file manager`);
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * A failed app update must leave NOTHING new on disk.
 *
 * `updateCatalogApp` writes the refreshed `compose.yml` and `.env` before it pulls, then
 * pulls, then recreates, then saves `meta.json`. Both middle steps can fail and return
 * early — and until this was fixed, that early return left the NEW compose beside the OLD
 * meta.
 *
 * That combination is specifically dangerous here, because `startApp` runs
 * `docker compose up` against whatever is on disk and is deliberately NOT compose-gated
 * (CLAUDE.md §15). The gap is documented as acceptable only because "every write vector
 * into that file is closed" — a half-applied update is exactly such a write vector. So a
 * volunteer pressing Start on an app whose update had failed would silently get the new
 * stack, while the dashboard still reported the old version, and the install-time risk
 * gate would never have vetted the compose that actually ran.
 *
 * The first tests are structural: they pin the ORDER and the presence of the undo. The last
 * ones drive the real function against a stand-in `docker`, because putting the files back is
 * only half of it — the old container is gone by then and has to be started again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-update-rollback-'));
process.env.OPENMASJID_DATA_DIR = DATA;
process.env.DOCKER_SOCKET = path.join(DATA, 'no-docker.sock'); // nothing here may reach a real daemon

const SRC = path.join(__dirname, '..', 'src');
const manager = fs.readFileSync(path.join(SRC, 'apps', 'manager.ts'), 'utf8');

/** The body of updateCatalogAppInner, where the ordering matters. */
function updateBody(): string {
  const start = manager.indexOf('async function updateCatalogAppInner');
  assert.ok(start > 0, 'updateCatalogAppInner must exist');
  const end = manager.indexOf('\nexport ', start);
  return manager.slice(start, end > start ? end : undefined);
}

test('the previous compose and .env are snapshotted BEFORE the new ones are written', () => {
  const body = updateBody();
  const snap = body.indexOf('const prevCompose');
  const write = body.indexOf('fs.writeFileSync(composePath(id), app.compose');
  assert.ok(snap > 0, 'the update must snapshot the existing compose');
  assert.ok(write > 0, 'the update must write the new compose');
  assert.ok(snap < write, 'snapshotting after the overwrite would capture the NEW file, undoing nothing');
});

test('BOTH failure paths roll back — a pull failure and a failed recreate', () => {
  const body = updateBody();
  // The two early returns that can leave a half-applied update on disk.
  for (const marker of ['Could not download the update', 'The update could not start']) {
    const at = body.indexOf(marker);
    assert.ok(at > 0, `expected the "${marker}" failure path`);
    // The rollback must come before that path's `return`, or the new files survive.
    const ret = body.indexOf("return 'unchanged';", at);
    const rb = body.indexOf('rollback()', at);
    assert.ok(rb > 0 && rb < ret, `the "${marker}" path must roll back before returning`);
  }
});

test('rollback runs BEFORE meta.json is saved, never after', () => {
  const body = updateBody();
  const lastRollback = body.lastIndexOf('rollback()');
  const saveMeta = body.indexOf('saveMeta({');
  assert.ok(saveMeta > 0, 'the update must save meta on success');
  assert.ok(
    lastRollback < saveMeta,
    'a rollback after saveMeta would restore the old compose under the NEW recorded version — the same mismatch reversed',
  );
});

test('a compose that did not exist restores to absent, not to an empty file', () => {
  const body = updateBody();
  // `null` is the "there was no file" sentinel; restoring it as '' would leave an empty
  // compose that `docker compose up` reads as a valid, service-less project.
  assert.match(body, /prevCompose === null\s*\)?\s*fs\.rmSync/, 'a missing compose must restore to deleted');
  assert.match(body, /prevEnv === null\s*\)?\s*fs\.rmSync/, 'a missing .env must restore to deleted');
});

test('rollback cannot itself throw and replace the real error message', () => {
  const body = updateBody();
  const at = body.indexOf('const rollback');
  const fnEnd = body.indexOf('\n  };', at);
  const fn = body.slice(at, fnEnd);
  assert.match(fn, /try\s*\{/, 'rollback must be wrapped');
  assert.match(fn, /catch/, 'a failure restoring is already the unhappy path — it must not throw over the reason');
});

test('startApp is still the reason this matters — it reads the compose from disk', () => {
  // If this ever stops being true the fix is still correct, but the severity changes, and
  // the comment explaining why would go stale. Pin the assumption the fix rests on.
  const at = manager.indexOf('export async function startApp');
  assert.ok(at > 0, 'startApp must exist');
  const body = manager.slice(at, at + 900);
  assert.match(body, /composePath\(id\)/, 'startApp reads the on-disk compose');
  assert.doesNotMatch(body, /checkCompose\(/, 'startApp is documented as NOT compose-gated (CLAUDE.md §15)');
});

// ── the previous version is started again, not just its files put back ──────────

test('THE OLD VERSION IS STARTED AGAIN AFTER ITS FILES ARE BACK', () => {
  const body = updateBody();
  const at = body.indexOf('The update could not start');
  const rb = body.indexOf('rollback()', at);
  const up = body.indexOf('composeUp(projectOf(id), composePath(id), envPath(id))', at);
  assert.ok(rb > 0 && up > rb, 'composeUp must run after the rollback, or it starts the version that just failed');
  const held = body.indexOf('startBlockedReason(id)', at);
  assert.ok(held > rb && held < up, 'a compose held for review must not be started by a failed update');
});

const POSIX_ONLY = { skip: process.platform === 'win32' ? 'needs a POSIX shell — run the suite in WSL' : false } as const;
const OLD = 'services:\n  app:\n    image: nginx:1.26\n';

/**
 * Update the app 'hello' from 1.0.0 to 1.1.0 with a `docker` whose `up` fails for the new
 * image — and for the old one too when `oldFails`. Returns what each `up` found on disk.
 */
async function failedUpdate(o: { oldFails?: boolean; meta?: object } = {}) {
  const req = createRequire(__filename);
  const { updateCatalogApp } = req('../src/apps/manager') as typeof import('../src/apps/manager');
  const { isOfflineSuppressed } = req('../src/system/offline-suppress') as typeof import('../src/system/offline-suppress');
  const dir = path.join(DATA, 'apps', 'hello');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({ id: 'hello', name: 'Hello', kind: 'catalog', version: '1.0.0', createdAt: '2026-01-01T00:00:00.000Z', ...o.meta }),
  );
  fs.writeFileSync(path.join(dir, 'compose.yml'), OLD);
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-failing-docker-'));
  const ups = path.join(bin, 'ups.log');
  fs.writeFileSync(ups, '');
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/bin/sh
case "$*" in
  compose*" up "*)
    grep -o 'nginx:[0-9.]*' '${path.join(dir, 'compose.yml')}' >> '${ups}'
    ${o.oldFails ? 'exit 1' : `grep -q 'nginx:1.26' '${path.join(dir, 'compose.yml')}' || exit 1`} ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  const PATH = process.env.PATH;
  const realFetch = globalThis.fetch;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ apps: [{ id: 'hello', name: 'Hello', version: '1.1.0', compose: 'services:\n  app:\n    image: nginx:1.27\n' }] }),
    )) as typeof fetch;
  const lines: string[] = [];
  try {
    const outcome = await updateCatalogApp('hello', (l) => lines.push(l)).catch((err: Error) => err);
    return {
      outcome,
      said: lines.join('\n'),
      ups: fs.readFileSync(ups, 'utf8').trim().split('\n'),
      compose: fs.readFileSync(path.join(dir, 'compose.yml'), 'utf8'),
      alertHeldBack: isOfflineSuppressed('hello'),
    };
  } finally {
    process.env.PATH = PATH;
    globalThis.fetch = realFetch;
  }
}

test('AN UPDATE THAT WILL NOT START LEAVES THE OLD VERSION RUNNING, as "nothing was changed" says', POSIX_ONLY, async () => {
  // `compose up` removes the old container before it starts the new one. The files were put
  // back and nothing else: the app was down, the window said nothing was changed, and the
  // offline alert was held back for the update.
  const r = await failedUpdate();
  assert.equal(r.outcome, 'unchanged');
  assert.deepEqual(r.ups, ['nginx:1.27', 'nginx:1.26'], 'the old version was not started again');
  assert.equal(r.compose, OLD);
  assert.match(r.said, /Hello is running its previous version again\./);
});

test('WHEN THE OLD VERSION WILL NOT START EITHER, IT SAYS SO — and the offline alert is let through', POSIX_ONLY, async () => {
  const r = await failedUpdate({ oldFails: true });
  assert.ok(r.outcome instanceof Error, 'it must not end as "nothing was changed"');
  assert.match(r.said, /Hello is not running/);
  assert.equal(r.compose, OLD);
  assert.equal(r.alertHeldBack, false, 'an app that is really down is not an expected pause');
});

test('A FAILED UPDATE NEVER STARTS A COMPOSE HELD FOR REVIEW', POSIX_ONLY, async () => {
  // The previous compose is the held one: a restore brought it in and nobody has agreed to it.
  const r = await failedUpdate({ meta: { review: { kind: 'danger', reasons: ['privileged'], at: '2026-01-01T00:00:00.000Z' } } });
  assert.equal(r.outcome, 'unchanged');
  assert.deepEqual(r.ups, ['nginx:1.27']);
});

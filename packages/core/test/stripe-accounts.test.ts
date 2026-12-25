// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * An app sees and fetches only the Stripe accounts the ADMIN gave it.
 *
 * Holding the `stripe` capability used to be enough for every configured account's live
 * keys: the account came straight from the query string, and `/accounts` listed the names
 * to ask for. These drive the real Fabric routes, the real vault and the real records.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { FastifyInstance } from 'fastify';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-stripe-accounts-'));
process.env.OPENMASJID_DATA_DIR = DATA;

const req = createRequire(__filename);
const Fastify = req('fastify') as typeof import('fastify').default;
const { registerFabric, __resetFabricRateForTests } = req('../src/api/fabric') as typeof import('../src/api/fabric');
const manager = req('../src/apps/manager') as typeof import('../src/apps/manager');
const vault = req('../src/store/stripe') as typeof import('../src/store/stripe');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const { stripeRouter } = req('../src/trpc/routers/stripe') as typeof import('../src/trpc/routers/stripe');

const APPS = path.join(DATA, 'apps');
const metaFile = (id: string) => path.join(APPS, id, 'meta.json');
const secretOf = (id: string) => `${id}-secret-${'x'.repeat(40)}`;
const recorded = (id: string) => (JSON.parse(fs.readFileSync(metaFile(id), 'utf8')) as { stripeAccounts?: string[] }).stripeAccounts;

/** An installed app's record; `extra` without `stripeAccounts` is one from before this. */
function app(id: string, extra: object = { stripe: true }): void {
  fs.mkdirSync(path.join(APPS, id), { recursive: true });
  fs.writeFileSync(
    metaFile(id),
    JSON.stringify({ id, name: id, kind: 'catalog', createdAt: '2026-01-01T00:00:00.000Z', ssoSecret: secretOf(id), ...extra }),
  );
  manager.invalidateFabricIndex();
}

const account = (id: string, label: string) => ({
  id, label, publishableKey: `pk_test_${id}`, secretKey: `sk_test_${id}`, webhookSecret: `whsec_${id}`,
});
function setVault(...accounts: ReturnType<typeof account>[]): void {
  fs.writeFileSync(path.join(DATA, 'config', 'stripe.json'), JSON.stringify({ accounts }));
  vault.reloadStripeConfig();
}

async function ask(id: string, query = ''): Promise<{ status: number; body: Record<string, unknown>; raw: string }> {
  const server: FastifyInstance = Fastify();
  registerFabric(server);
  try {
    const res = await server.inject({ method: 'GET', url: `/api/fabric/stripe${query}`, headers: { 'x-openmasjid-app-secret': secretOf(id) } });
    return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown>, raw: res.body };
  } finally {
    await server.close();
  }
}
const names = async (id: string) =>
  ((await ask(id, '/accounts')).body.accounts as { id: string }[]).map((a) => a.id);

function admin() {
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  return stripeRouter.createCaller({
    username: 'admin', sessionToken: token, csrf, isWebSocket: false, ip: '192.168.1.20', host: null,
    viaTunnel: false, remoteIp: null, setSessionCookie: () => {}, clearSessionCookie: () => {},
  } as never);
}

beforeEach(() => {
  __resetFabricRateForTests();
  fs.rmSync(APPS, { recursive: true, force: true });
  fs.mkdirSync(APPS, { recursive: true });
  fs.mkdirSync(path.join(DATA, 'config'), { recursive: true });
  setVault(account('donations', 'Donations'), account('school', 'School fees'), account('building', 'Building Fund'));
});

test('AN APP CANNOT READ A STRIPE ACCOUNT IT WAS NOT GIVEN — by id, by label, or by asking for nothing', async () => {
  app('students', { stripe: true, stripeAccounts: ['school'] });
  app('donations', { stripe: true, stripeAccounts: ['donations', 'building'] });
  const unknown = await ask('students', '?account=no-such-account');
  assert.equal(unknown.status, 404);

  for (const name of ['donations', 'Donations', 'DONATIONS', '%20donations%20', 'building', 'Building%20Fund']) {
    const r = await ask('students', `?account=${name}`);
    assert.equal(r.status, 404, `${name}: ${r.raw}`);
    assert.doesNotMatch(r.raw, /sk_test|whsec|pk_test/, name);
    // The same answer as an account that does not exist, so the names cannot be probed.
    assert.equal(
      String(r.body.error).replace(decodeURIComponent(name).trim(), '*'),
      String(unknown.body.error).replace('no-such-account', '*'),
    );
  }
  assert.deepEqual(await names('students'), ['school'], 'the list names accounts it was not given');

  // Naming none, or naming two, gives its own — not the first in the vault.
  for (const query of ['', '?account=', '?account=donations&account=building']) {
    assert.equal((await ask('students', query)).body.secretKey, 'sk_test_school', query);
  }
});

test('the accounts an app WAS given work as they always did', async () => {
  app('donations', { stripe: true, stripeAccounts: ['building', 'donations'] });
  app('kiosk', { stripe: true, stripeAccounts: ['donations'] });
  app('students', { stripe: true, stripeAccounts: ['school'] });
  assert.deepEqual((await ask('donations', '?account=building')).body, account('building', 'Building Fund'));
  assert.equal((await ask('donations', '?account=Building%20Fund')).body.secretKey, 'sk_test_building', 'by label');
  assert.equal((await ask('donations')).body.secretKey, 'sk_test_donations', 'its first one, in the vault\'s order');
  assert.equal((await ask('kiosk', '?account=donations')).body.secretKey, 'sk_test_donations', 'one account shared by two apps');
  assert.equal((await ask('students', '?account=school')).body.secretKey, 'sk_test_school');
  assert.deepEqual(await names('donations'), ['donations', 'building']);
});

test('an app given none gets none, and one without the capability is refused whatever its record says', async () => {
  app('kiosk', { stripe: true, stripeAccounts: [] });
  app('odd', { stripe: true, stripeAccounts: 'donations' });
  app('display', { sso: true, stripeAccounts: ['donations'] });
  for (const id of ['kiosk', 'odd']) {
    const r = await ask(id, '?account=donations');
    assert.equal(r.status, 404);
    assert.match(String(r.body.error), /Settings → Payments/);
    assert.deepEqual(await names(id), []);
  }
  assert.equal((await ask('display', '?account=donations')).status, 403);
});

test('AN UPGRADE KEEPS EVERY PAYMENTS APP WORKING, and gives it nothing added later', async () => {
  // The platform cannot see which account an app picked inside its own settings, so an app
  // from before this keeps the ones that existed — written down, never "all" from then on.
  for (const id of ['donations', 'kiosk', 'students']) app(id);
  app('display', { sso: true });
  app('narrowed', { stripe: true, stripeAccounts: ['school'] });
  manager.adoptStripeAccounts();
  for (const id of ['donations', 'kiosk', 'students']) {
    for (const a of ['donations', 'school', 'building']) {
      assert.equal((await ask(id, `?account=${a}`)).body.secretKey, `sk_test_${a}`, `${id} lost ${a}`);
    }
  }
  assert.deepEqual(recorded('narrowed'), ['school'], 'a choice already made is left alone');
  assert.equal(recorded('display'), undefined);

  const { id } = await admin().save({ label: 'Zakat', publishableKey: 'pk_test_z', secretKey: 'sk_test_zakat' });
  manager.adoptStripeAccounts(); // the next restart
  for (const a of ['donations', 'kiosk', 'students']) assert.equal((await ask(a, `?account=${id}`)).status, 404, a);
});

test('an upgrade with no account to be seen settles nothing: it may be a vault that could not be read', async () => {
  app('donations');
  setVault();
  manager.adoptStripeAccounts();
  assert.equal(recorded('donations'), undefined);
  setVault(account('donations', 'Donations'));
  assert.equal((await ask('donations')).status, 404, 'an unsettled app gets nothing');
  manager.adoptStripeAccounts();
  assert.equal((await ask('donations')).body.secretKey, 'sk_test_donations');
});

test('it runs at every start, before anything can ask, and after a restore put its files in place', () => {
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  const boot = src('index.ts');
  const at = boot.indexOf('  adoptStripeAccounts();');
  assert.ok(at > 0 && at < boot.indexOf('.listen({'));
  const restore = src('system/restore.ts');
  const reload = restore.indexOf('reloadStripeConfig();');
  assert.ok(reload > 0 && restore.indexOf('adoptStripeAccounts();') > reload, 'it must read the RESTORED vault');
});

test('the admin says which apps may use an account, in Settings → Payments', async () => {
  app('donations', { stripe: true, stripeAccounts: ['donations'] });
  app('students', { stripe: true, stripeAccounts: ['school'] });
  app('display', { sso: true });
  const caller = admin();
  assert.deepEqual((await caller.apps()).map((a) => [a.id, a.accounts]), [['donations', ['donations']], ['students', ['school']]]);
  assert.doesNotMatch(JSON.stringify(await caller.apps()), /secret/i);

  const zakat = await caller.save({ label: 'Zakat', publishableKey: 'pk_test_z', secretKey: 'sk_test_zakat', apps: ['donations', 'display', 'nobody'] });
  assert.equal((await ask('donations', `?account=${zakat.id}`)).body.secretKey, 'sk_test_zakat');
  assert.equal((await ask('students', `?account=${zakat.id}`)).status, 404);
  assert.equal(recorded('display'), undefined, 'an app that takes no payments is given nothing');

  // Editing the account without the list leaves it; with it, the list is what counts.
  await caller.save({ id: zakat.id, label: 'Zakat al-Fitr', publishableKey: '' });
  assert.equal((await ask('donations', `?account=${zakat.id}`)).status, 200);
  await caller.save({ id: zakat.id, label: 'Zakat al-Fitr', publishableKey: '', apps: ['students'] });
  assert.equal((await ask('donations', `?account=${zakat.id}`)).status, 404, 'taken away at once');
  assert.equal((await ask('students', `?account=${zakat.id}`)).body.secretKey, 'sk_test_zakat');
  assert.equal((await ask('donations', '?account=donations')).status, 200, 'its other account is untouched');
});

test('A NEW ACCOUNT THAT TAKES A REMOVED ONE\'S ID IS NOT INHERITED BY THE APPS THAT HAD THE OLD ONE', async () => {
  app('donations', { stripe: true, stripeAccounts: ['donations', 'school'] });
  const caller = admin();
  await caller.remove({ id: 'donations' });
  assert.deepEqual(recorded('donations'), ['school']);
  const again = await caller.save({ label: 'Donations', publishableKey: 'pk_test_o', secretKey: 'sk_test_other' });
  assert.equal(again.id, 'donations', 'precondition: the same id again');
  assert.equal((await ask('donations', '?account=donations')).status, 404);
  // Nor by a record that still names it, from a backup made before the account was removed.
  await caller.remove({ id: 'donations' });
  app('donations', { stripe: true, stripeAccounts: ['donations'] });
  await caller.save({ label: 'Donations', publishableKey: 'pk_test_o', secretKey: 'sk_test_other' });
  assert.equal((await ask('donations', '?account=donations')).status, 404);
});

test('an install gives an app only the accounts ticked for it', async () => {
  // `docker` is not needed: the record is written before the app is started.
  const PATH = process.env.PATH;
  process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-no-docker-'));
  const install = (id: string, over: object, settings: Record<string, string>, given?: string[]) =>
    manager
      .installCatalogApp({ id, name: id, version: '1.0.0', compose: 'services: {}\n', stripe: true, ...over } as never, settings, null, false, given)
      .catch(() => undefined);
  try {
    await install('kiosk', {}, {}, ['donations', 'made-up']);
    assert.deepEqual(recorded('kiosk'), ['donations']);
    await install('nothing', {}, {});
    assert.deepEqual(recorded('nothing'), [], 'no answer must be "none", not "settle it at the next start"');
    await install('picker', { settings: [{ key: 'ACCOUNT', label: 'Account', type: 'stripe-account' }, { key: 'NOTE', label: 'Note', type: 'text' }] }, { ACCOUNT: 'school', NOTE: 'building' });
    assert.deepEqual(recorded('picker'), ['school'], 'the account picked in its own setting, and no other setting');
    await install('display', { stripe: false, sso: true }, {}, ['donations']);
    assert.equal(recorded('display'), undefined);
  } finally {
    process.env.PATH = PATH;
  }
});

test('an update keeps the accounts, and one that ADDS payments brings none with it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'apps', 'manager.ts'), 'utf8');
  const update = src.slice(src.indexOf('async function updateCatalogAppInner'));
  assert.match(update, /stripeAccounts: stripe && !meta\.stripe \? \(meta\.stripeAccounts \?\? \[\]\) : meta\.stripeAccounts,/);
});

// ── finding an account ─────────────────────────────────────────────────────────

test('AN ID IS NEVER BEATEN BY ANOTHER ACCOUNT\'S LABEL', async () => {
  // First in the vault, and since renamed to exactly the second one's id. Whichever came
  // first used to win, so the app that had chosen `zakat` charged the renamed account.
  setVault(account('general', 'Zakat'), account('zakat', 'Zakat 2025'));
  assert.equal(vault.getAccountFull('zakat')?.secretKey, 'sk_test_zakat');
  app('donations', { stripe: true, stripeAccounts: ['general', 'zakat'] });
  assert.equal((await ask('donations', '?account=zakat')).body.secretKey, 'sk_test_zakat');
  // Its own account taken away, the renamed one must not quietly take the payments instead.
  app('donations', { stripe: true, stripeAccounts: ['general'] });
  assert.equal((await ask('donations', '?account=zakat')).status, 404);
});

test('a label finds an account only when it can mean just one', () => {
  setVault(account('a', 'Main Masjid'), account('b', ' main masjid'), account('c', 'School'));
  assert.equal(vault.getAccountFull('Main Masjid'), null, 'guessed between two accounts with the same name');
  assert.equal(vault.getAccountFull(' SCHOOL ')?.id, 'c');
  assert.equal(vault.getAccountFull('b')?.id, 'b');
  assert.equal(vault.getAccountFull(''), null);
});

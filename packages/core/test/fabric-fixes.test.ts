// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Regression tests for a review of the Fabric, mail, alerts and their monitors — each
 * one pinned against the real code path rather than a description of it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-fabric-fixes-'));
process.env.OPENMASJID_DATA_DIR = DATA;

const req = createRequire(__filename);
const Fastify = req('fastify') as typeof import('fastify').default;
const fabric = req('../src/api/fabric') as typeof import('../src/api/fabric');
const manager = req('../src/apps/manager') as typeof import('../src/apps/manager');
const email = req('../src/notify/email') as typeof import('../src/notify/email');
const emailStore = req('../src/store/email') as typeof import('../src/store/email');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');

const BUS = '172.17.0.1'; // what EVERY app presents, behind Docker's published port

/** Answer every `fetch` in `fn` with `handler`, then put the real one back. */
async function withFetch<T>(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  fn: () => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The context the dashboard's own requests carry: a genuine session and its key. */
function dashboardContext(): never {
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  return {
    username: 'admin',
    sessionToken: token,
    csrf,
    isWebSocket: false,
    ip: '192.168.1.20',
    host: 'openmasjidos.local',
    viaTunnel: false,
    remoteIp: null,
    setSessionCookie: () => {},
    clearSessionCookie: () => {},
  } as never;
}

function installApp(id: string, secret: string, caps: Record<string, boolean>): void {
  const dir = path.join(DATA, 'apps', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({ id, name: id, kind: 'catalog', createdAt: '2026-01-01T00:00:00.000Z', ssoSecret: secret, ...caps }),
  );
  manager.invalidateFabricIndex();
}

const POLLER = `poller-secret-${'p'.repeat(40)}`;
const SENDER = `sender-secret-${'s'.repeat(40)}`;
installApp('poller', POLLER, { whatsapp: true });
installApp('sender', SENDER, { notify: true });

async function fabricServer() {
  const app = Fastify();
  fabric.registerFabric(app);
  await app.ready();
  return app;
}

const notify = (app: Awaited<ReturnType<typeof fabricServer>>, secret: string | null) =>
  app.inject({
    method: 'POST',
    url: '/api/fabric/notify',
    remoteAddress: BUS,
    headers: { 'content-type': 'application/json', ...(secret ? { 'x-openmasjid-app-secret': secret } : {}) },
    payload: { text: 'hello' },
  });

// ── the per-IP bucket every app shares ───────────────────────────────────────────

test("ONE APP'S ALLOWED TRAFFIC CANNOT REFUSE ANOTHER APP'S CALLS", async () => {
  // Every route charged identified apps to the per-IP bucket too, and every app arrives
  // from the same address: one app polling its message outcomes at its allowed rate
  // emptied it, and every other app's email, WhatsApp, alerts and Stripe calls got 429.
  fabric.__resetFabricRateForTests();
  const app = await fabricServer();
  try {
    let polled = 0;
    for (let i = 0; i < 605; i++) {
      const r = await app.inject({
        method: 'GET',
        url: '/api/fabric/whatsapp/status/no-such-message',
        remoteAddress: BUS,
        headers: { 'x-openmasjid-app-secret': POLLER },
      });
      if (r.statusCode === 404) polled++;
    }
    assert.ok(polled >= 600, `precondition: the poller used its whole read budget (${polled})`);
    const r = await notify(app, SENDER);
    assert.notEqual(r.statusCode, 429, "another app's polling refused this app's notification");
  } finally {
    await app.close();
  }
});

test('a caller with no valid secret is still bounded by the shared tier', async () => {
  fabric.__resetFabricRateForTests();
  const app = await fabricServer();
  try {
    let last = 0;
    for (let i = 0; i < 605; i++) last = (await notify(app, null)).statusCode;
    assert.equal(last, 429, 'an unidentified flood must still be refused');
    // ...and an identified app is not refused by that flood.
    assert.notEqual((await notify(app, SENDER)).statusCode, 429);
  } finally {
    await app.close();
  }
});

// ── Settings → Email: Save checks what sending will actually do ──────────────────

type EmailConfig = import('../src/store/email').EmailConfig;
const resendConfig = (apiKey: string): EmailConfig => ({
  ...emailStore.getEmailConfig(),
  provider: 'resend',
  fromEmail: 'alerts@masjid.test',
  resend: { apiKey },
});

test('SAVE ACCEPTS A SENDING-ONLY RESEND KEY AND REFUSES A BAD ONE', async () => {
  // It was the other way round: an invalid key answers 400 (or 403) and was stored, so
  // every alert email then failed with only a log line; the least-privilege key Resend
  // recommends answers 401 restricted_api_key and was refused.
  const cases: [number, unknown, boolean][] = [
    [200, { data: [] }, true],
    [401, { statusCode: 401, name: 'restricted_api_key', message: 'This API key is restricted to only send emails' }, true],
    [400, { statusCode: 400, name: 'validation_error', message: 'API key is invalid' }, false],
    [403, { statusCode: 403, name: 'invalid_api_key', message: 'API key is invalid' }, false],
    [403, { statusCode: 403, name: 'restricted_api_key', message: 'API key is not active' }, false],
    [401, { statusCode: 401, name: 'missing_api_key', message: 'Missing API key' }, false],
  ];
  for (const [status, body, ok] of cases) {
    const v = await withFetch(() => jsonResponse(status, body), () => email.verifyEmailConfig(resendConfig('re_test')));
    assert.equal(v.ok, ok, `HTTP ${status} ${JSON.stringify(body)}`);
  }
  // Load or an outage is "try again", not "your key is wrong".
  for (const status of [429, 503]) {
    const v = await withFetch(() => jsonResponse(status, {}), () => email.verifyEmailConfig(resendConfig('re_test')));
    assert.equal(v.ok, false);
    assert.match(v.error ?? '', /try again/, `HTTP ${status}`);
  }
});

/** A mail server that does not offer STARTTLS, recording every line it is sent. */
async function plainSmtpServer(): Promise<{ port: number; lines: string[]; close: () => Promise<void> }> {
  const lines: string[] = [];
  const server = net.createServer((sock) => {
    sock.on('error', () => undefined);
    sock.write('220 fake.test ESMTP\r\n');
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        lines.push(line);
        const verb = line.split(' ')[0]!.toUpperCase();
        if (verb === 'EHLO') sock.write('250-fake.test\r\n250 AUTH PLAIN\r\n');
        else if (verb === 'STARTTLS') sock.write('502 5.5.1 Not supported\r\n');
        else if (verb === 'AUTH') sock.write('235 2.7.0 Accepted\r\n');
        else if (verb === 'QUIT') sock.end('221 Bye\r\n');
        else sock.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    lines,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('SAVE NEVER SENDS THE MAIL PASSWORD WHERE SENDING WOULD REFUSE TO', async () => {
  // Save's check logged in without requireTLS, so a server (or an attacker stripping the
  // STARTTLS offer) got the password in the clear on every Save — and a server with no
  // STARTTLS passed Save, then every send failed.
  const s = await plainSmtpServer();
  try {
    const cfg: EmailConfig = {
      ...emailStore.getEmailConfig(),
      provider: 'smtp',
      fromEmail: 'alerts@masjid.test',
      smtp: { host: '127.0.0.1', port: s.port, secure: false, user: 'masjid', pass: 'the-mail-password' },
    };
    const v = await email.verifyEmailConfig(cfg);
    assert.equal(v.ok, false, 'a server that cannot encrypt must not pass Save');
    assert.equal(s.lines.some((l) => /^AUTH/i.test(l)), false, 'the password was sent in the clear');
    // A relay with no login has no password to protect, and still passes.
    const relay = await email.verifyEmailConfig({ ...cfg, smtp: { ...cfg.smtp, user: '', pass: '' } });
    assert.equal(relay.ok, true, relay.error);
  } finally {
    await s.close();
  }
});

test('APP MAIL OVER THE SIZE LIMIT IS REFUSED, NOT CUT OFF AND CALLED SENT', async () => {
  emailStore.saveEmailConfig({ provider: 'resend', fromEmail: 'alerts@masjid.test', resend: { apiKey: 're_test' } });
  let sends = 0;
  try {
    await withFetch(
      () => {
        sends++;
        return jsonResponse(200, { id: 'sent' });
      },
      async () => {
        const html = `<p>${'x'.repeat(100_001)}</p>`;
        const r = await email.sendEmail({ to: 'donor@masjid.test', subject: 'Receipt', text: '', html }, 'donations');
        assert.deepEqual(r, { sent: false, reason: 'too_large' });
        assert.equal(sends, 0, 'nothing may go out');
        const ok = await email.sendEmail({ to: 'donor@masjid.test', subject: 'Receipt', text: 'x'.repeat(100_000) }, 'donations');
        assert.deepEqual(ok, { sent: true }, 'a body at the limit still sends');
      },
    );
  } finally {
    emailStore.saveEmailConfig({ provider: 'none' });
  }
});

test('a failed test email says why in words, never as an internal code', async () => {
  const { emailRouter } = req('../src/trpc/routers/email') as typeof import('../src/trpc/routers/email');
  emailStore.saveEmailConfig({ provider: 'none' });
  await assert.rejects(
    () => emailRouter.createCaller(dashboardContext()).test({ to: 'admin@masjid.test' }),
    (e: Error) => /isn't set up yet/.test(e.message) && !/not_configured|\(/.test(e.message),
  );
});

// ── admin alerts ────────────────────────────────────────────────────────────────

const alerts = req('../src/notify/alerts') as typeof import('../src/notify/alerts');

test("A BURST OF ONE APP'S ALERTS CANNOT SILENCE THE PLATFORM'S OWN", async () => {
  // App-raised alert emails were rate-limited as 'os', so thirty from one app (the Fabric
  // lets an app raise 120 a minute) spent the platform's budget, and the next chargeback
  // or app-offline email was dropped — and the chargeback monitor never retries.
  const auth = req('../src/auth/store') as typeof import('../src/auth/store');
  auth.createAdminIfUnset({ username: 'admin', passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb', email: 'admin@masjid.test' });
  emailStore.saveEmailConfig({ provider: 'resend', fromEmail: 'alerts@masjid.test', resend: { apiKey: 're_test' } });
  try {
    await withFetch(
      () => jsonResponse(200, { id: 'sent' }),
      async () => {
        let appEmails = 0;
        for (let i = 0; i < 35; i++) {
          const r = await alerts.deliverAlert({ source: 'reader-app', sourceName: 'Reader', alertId: 'reader-offline', text: 'The reader is offline.' });
          if (r.email) appEmails++;
        }
        assert.ok(appEmails < 35, `precondition: the app reached its own mail limit (${appEmails} sent)`);
        const own = await alerts.deliverAlert({ source: 'os', alertId: 'stripe-chargeback', title: 'A payment has been disputed', text: 'A card payment has been disputed.' });
        assert.equal(own.email, true, "an app's burst dropped the platform's own alert");
      },
    );
  } finally {
    emailStore.saveEmailConfig({ provider: 'none' });
  }
});

test('a subject made from an alert is shortened even when its text has no early space', () => {
  // `lastIndexOf` found no space, so the text was "shortened" by one character; a lone
  // space near the start left just "A…".
  const unbroken = alerts.firstSentence('x'.repeat(200));
  assert.ok(unbroken.length <= 78 && unbroken.endsWith('…'), `${unbroken.length} chars`);
  const early = alerts.firstSentence(`A ${'y'.repeat(200)}`);
  assert.notEqual(early, 'A…');
  assert.ok(early.length > 20 && early.length <= 78, early);
  // A word boundary is still preferred when there is one.
  assert.equal(alerts.firstSentence(`${'word '.repeat(30)}end`), `${'word '.repeat(15).trim()}…`);
});

// ── Settings → Payments ─────────────────────────────────────────────────────────

test("A STRIPE KEY JUST SAVED SHOWS ITS OWN STATUS, NOT THE OLD KEY'S", async () => {
  // The green/red dot was cached for a minute per account, and saving or removing one did
  // not clear it: a corrected key stayed red, a broken one green, for up to 60 s more.
  const { stripeRouter } = req('../src/trpc/routers/stripe') as typeof import('../src/trpc/routers/stripe');
  const caller = stripeRouter.createCaller(dashboardContext());
  const validKey = 'sk_test_the_right_one';
  await withFetch(
    (_url, init) => jsonResponse((init?.headers as Record<string, string>)?.authorization === `Bearer ${validKey}` ? 200 : 401, {}),
    async () => {
      const { id } = await caller.save({ label: 'Donations', publishableKey: 'pk_test_x', secretKey: 'sk_test_mistyped' });
      assert.deepEqual(await caller.status(), [{ id, online: false }]);
      await caller.save({ id, label: 'Donations', publishableKey: '', secretKey: validKey });
      assert.deepEqual(await caller.status(), [{ id, online: true }], 'the corrected key still shows the old answer');
      await caller.remove({ id });
      const again = await caller.save({ label: 'Donations', publishableKey: 'pk_test_x', secretKey: 'sk_test_another' });
      assert.equal(again.id, id, 'precondition: re-added under the same name, so the same id');
      assert.deepEqual(await caller.status(), [{ id, online: false }], 'a removed account\'s answer stood in for the new one');
      await caller.remove({ id });
    },
  );
});

// ── the masjid's own details (Settings → Masjid profile) ─────────────────────────

const EMPTY = { name: '', address: '', timezone: '', currency: '', email: '', phone: '', website: '', latitude: null, longitude: null };
const settingsStore = req('../src/settings/store') as typeof import('../src/settings/store');
const { settingsRouter } = req('../src/trpc/routers/settings') as typeof import('../src/trpc/routers/settings');
const saveMasjid = (p: Partial<Record<keyof typeof EMPTY, unknown>>) =>
  settingsRouter.createCaller(dashboardContext()).saveMasjid({ ...EMPTY, ...p } as never);

test("AN APP READS THE MASJID'S DETAILS WITH ITS OWN SECRET, AND NOTHING ELSE DOES", async (t) => {
  fabric.__resetFabricRateForTests();
  const PLAIN = `plain-secret-${'q'.repeat(40)}`;
  installApp('plain', PLAIN, {}); // it asked for nothing in its manifest
  const app = await fabricServer();
  const ask = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/fabric/masjid', remoteAddress: BUS, headers });
  const said: string[] = [];
  for (const way of ['log', 'warn', 'error', 'info'] as const) t.mock.method(console, way, (...a: unknown[]) => void said.push(a.join(' ')));
  try {
    for (const headers of [{}, { 'x-openmasjid-app-secret': '' }, { 'x-openmasjid-app-secret': `${PLAIN}x` }]) {
      assert.equal((await ask(headers as Record<string, string>)).statusCode, 403);
    }
    const mine = { 'x-openmasjid-app-secret': PLAIN };
    assert.deepEqual((await ask(mine)).json(), { v: 1, ...EMPTY, hasLogo: false }, 'a new install says nothing is filled in');

    const env = path.join(DATA, 'apps', 'plain', '.env');
    fs.writeFileSync(env, 'CURRENCY=usd\n');
    const before = fs.readFileSync(path.join(DATA, 'apps', 'plain', 'meta.json'), 'utf8');
    await saveMasjid({ name: 'Masjid An-Noor', timezone: 'Europe/London', currency: 'GBP', phone: '+44 20 7946 0958', latitude: 51.5, longitude: -0.12 });
    const r = await ask({ ...mine, origin: 'http://192.168.1.50:8080' });
    assert.deepEqual(r.json(), {
      v: 1,
      ...EMPTY,
      name: 'Masjid An-Noor',
      timezone: 'Europe/London',
      currency: 'gbp',
      phone: '+442079460958',
      latitude: 51.5,
      longitude: -0.12,
      hasLogo: false,
    });
    assert.equal(r.headers['access-control-allow-origin'], undefined, 'contact details are not for a page');
    assert.equal(fs.readFileSync(env, 'utf8'), 'CURRENCY=usd\n', "saving it wrote into an app's settings");
    assert.equal(fs.readFileSync(path.join(DATA, 'apps', 'plain', 'meta.json'), 'utf8'), before);
    assert.doesNotMatch(said.join('\n'), /Noor|7946|London/, 'and none of it is in the log');

    // Read by the next start, and a file from before there was one has none.
    settingsStore.reloadSettings();
    assert.equal(settingsStore.getSettings().masjid.name, 'Masjid An-Noor');
    fs.writeFileSync(path.join(DATA, 'config', 'settings.json'), '{"allowCustomApps":true}');
    settingsStore.reloadSettings();
    assert.deepEqual(settingsStore.getSettings().masjid, EMPTY);
    assert.deepEqual((await ask(mine)).json(), { v: 1, ...EMPTY, hasLogo: false });
  } finally {
    settingsStore.updateSettings({ masjid: EMPTY });
    await app.close();
  }
});

// ── the dashboard's top bar, for an app's own admin pages ────────────────────────

const { docker } = req('../src/docker/client') as { docker: { listContainers: unknown } };
const { registerFabricTunnelGuard } = req('../src/system/via-tunnel') as typeof import('../src/system/via-tunnel');

test('AN APP CAN DRAW THE TOP BAR: the masjid and its apps, without the ones the platform drives', async () => {
  fabric.__resetFabricRateForTests();
  const SHELL = `shell-secret-${'h'.repeat(40)}`;
  installApp('display', SHELL, {}); // it asked for nothing in its manifest
  for (const id of ['donations', 'openwa', 'signal-gateway']) installApp(id, `${id}-${'z'.repeat(40)}`, {});
  for (const [id, name] of [['display', 'OpenMasjid Display'], ['donations', 'OpenMasjid Donations']] as const) {
    const file = path.join(DATA, 'apps', id, 'meta.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), name }));
  }
  const container = (id: string) => ({ Labels: { 'com.docker.compose.project': `omos-${id}` }, State: 'running', Ports: [] });
  const realList = docker.listContainers;
  docker.listContainers = async () => ['display', 'openwa', 'signal-gateway'].map(container);
  settingsStore.updateSettings({ masjid: { ...EMPTY, name: ' Masjid An-Noor ', timezone: 'Europe/London' } });

  const app = Fastify();
  registerFabricTunnelGuard(app);
  fabric.registerFabric(app);
  await app.ready();
  const ask = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/api/fabric/shell', remoteAddress: BUS, headers });
  const mine = { 'x-openmasjid-app-secret': SHELL };
  try {
    for (const headers of [{}, { 'x-openmasjid-app-secret': '' }, { 'x-openmasjid-app-secret': `${SHELL}x` }]) {
      const refused = await ask(headers as Record<string, string>);
      assert.equal(refused.statusCode, 403);
      assert.doesNotMatch(refused.body, /Noor|display/i);
    }
    for (const outside of [{ 'cf-ray': 'abc-LHR' }, { 'x-forwarded-proto': 'https' }]) {
      assert.equal((await ask({ ...mine, ...(outside as object) })).statusCode, 404, 'never through the tunnel, secret or not');
    }

    const r = await ask({ ...mine, origin: 'http://192.168.1.50:8080' });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.headers['access-control-allow-origin'], undefined, 'for a backend, not a page');
    const { apps, ...rest } = r.json() as { apps: { id: string }[] };
    assert.deepEqual(rest, {
      v: 1,
      masjidName: 'Masjid An-Noor',
      timezone: 'Europe/London',
      style: 'colorful',
      clock: { show: true, hour24: false, timezone: '' },
    });
    assert.deepEqual(apps.filter((a) => ['display', 'donations'].includes(a.id)), [
      { id: 'display', name: 'Display', running: true },
      { id: 'donations', name: 'Donations', running: false },
    ]);
    assert.ok(!apps.some((a) => ['openwa', 'signal-gateway'].includes(a.id)), 'an app the platform drives is not a tab');

    docker.listContainers = () => Promise.reject(new Error('docker is busy'));
    const unread = await ask(mine);
    assert.equal(unread.statusCode, 200);
    assert.deepEqual(unread.json().apps, apps, 'Docker could not be read, which does not mean the apps are off');

    let last = 200;
    for (let i = 0; i < 125 && last === 200; i++) last = (await ask(mine)).statusCode;
    assert.equal(last, 429, 'an app has a budget here as everywhere');
  } finally {
    docker.listContainers = realList;
    settingsStore.updateSettings({ masjid: EMPTY });
    fabric.__resetFabricRateForTests();
    await app.close();
  }
});

test("THE MASJID'S DETAILS ARE CHECKED, and every one may be left empty", async () => {
  assert.deepEqual(await saveMasjid({}), EMPTY);
  assert.deepEqual(
    await saveMasjid({
      name: '  مسجد النور  ',
      address: '12 High Street, Leeds',
      timezone: 'Asia/Karachi',
      currency: ' PKR ',
      email: ' office@example.org ',
      phone: '+1 (555) 010-1234',
      website: 'www.example.org/visit',
      latitude: -90,
      longitude: 180,
    }),
    {
      name: 'مسجد النور',
      address: '12 High Street, Leeds',
      timezone: 'Asia/Karachi',
      currency: 'pkr',
      email: 'office@example.org',
      phone: '15550101234',
      website: 'https://www.example.org/visit',
      latitude: -90,
      longitude: 180,
    },
  );

  const kept = settingsStore.getSettings().masjid;
  const bad: Array<[Partial<Record<keyof typeof EMPTY, unknown>>, RegExp]> = [
    [{ name: 'x'.repeat(121) }, /^The name is too long/],
    [{ name: 'Masjid\u0000An-Noor' }, /^The name has a character/],
    [{ address: '12 High Street\nLeeds' }, /^The address has a character/],
    [{ timezone: 'Mars/Olympus' }, /time zone/],
    [{ timezone: '+05:30' }, /time zone/],
    [{ currency: 'pounds' }, /^The currency is three letters/],
    [{ currency: '£' }, /^The currency is three letters/],
    [{ email: 'office@' }, /valid email/],
    [{ phone: '0113 496 0000' }, /country code/],
    [{ phone: '4412' }, /check the country code and the number/], // +44 was picked: it is not the code that is missing
    [{ phone: '925' }, /check the country code and the number/], // this one was dropped, and the page said "saved"
    [{ website: 'ftp://example.org' }, /website/],
    [{ website: 'javascript:alert(1)' }, /website/],
    [{ website: 'https://someone:secret@example.org' }, /website/],
    [{ website: 'example' }, /website/],
    [{ website: 'https://example.org/"><b>' }, /website/],
    [{ latitude: 90.1, longitude: 0 }, /^The latitude is a number between -90 and 90/],
    [{ latitude: 0, longitude: -181 }, /^The longitude is a number between -180 and 180/],
    [{ latitude: '51.5', longitude: 0 }, /^The latitude is a number/],
    [{ latitude: 51.5 }, /both the latitude and the longitude/],
    [{ longitude: 0 }, /both the latitude and the longitude/],
  ];
  for (const [patch, says] of bad) {
    await assert.rejects(saveMasjid(patch), (error: never) => {
      // As the page gets it: the words, and which box they belong beside. Half a pair belongs to neither.
      const { message, data } = settingsRouter._def._config.errorFormatter({
        error,
        shape: { message: 'raw', code: -32600, data: { code: 'BAD_REQUEST', httpStatus: 400 } },
        type: 'mutation',
        path: 'saveMasjid',
        input: patch,
        ctx: undefined,
      });
      assert.match(message, says, JSON.stringify(patch));
      assert.doesNotMatch(message, /[—–]/);
      const box = Object.keys(patch).find((k) => k !== 'latitude' || message.includes(k));
      assert.deepEqual(data.fields, message.includes('both') ? {} : { [box!]: message }, JSON.stringify(patch));
      return true;
    });
  }
  assert.deepEqual(settingsStore.getSettings().masjid, kept, 'a refused save changes nothing');
  await saveMasjid({});
});

test('TWO WRONG BOXES ARE BOTH NAMED, and a refusal that is not about a box names none', async () => {
  const fieldsOf = async (call: Promise<unknown>) => {
    const error = (await call.then(() => assert.fail('it was accepted'), (e: unknown) => e)) as never;
    const shape = { message: 'raw', code: -32600, data: { code: 'BAD_REQUEST', httpStatus: 400 } } as const;
    return settingsRouter._def._config.errorFormatter({ error, shape, type: 'mutation', path: 'saveMasjid', input: {}, ctx: undefined }).data.fields;
  };
  assert.deepEqual(Object.keys(await fieldsOf(saveMasjid({ email: 'bad', latitude: 999, longitude: 0 }))).sort(), ['email', 'latitude']);
  const signedOut = settingsRouter.createCaller({ ...(dashboardContext() as object), username: null } as never);
  assert.deepEqual(await fieldsOf(signedOut.get()), {});
});

test('SAVING ONE FIELD OF THE PROFILE LEAVES THE OTHERS AS ANOTHER DEVICE SAVED THEM', async () => {
  // The page sent all of it: one left open since before put the old email and number back.
  await saveMasjid({ name: 'Masjid A', email: 'new@example.org', phone: '447700900999', latitude: 53.8, longitude: -1.5 });
  const part = settingsRouter.createCaller(dashboardContext()).saveMasjid;
  const now = { ...EMPTY, name: 'Masjid B', email: 'new@example.org', phone: '447700900999', latitude: 53.8, longitude: -1.5 };
  assert.deepEqual(await part({ name: 'Masjid B' }), now, 'and the answer is all of it, for the page to show');
  // Half of a place is no place, whatever the other half on file is.
  for (const half of [{ latitude: 51.5 }, { longitude: 0 }, { latitude: null }, { latitude: null, longitude: 0 }])
    await assert.rejects(part(half), /both the latitude and the longitude/, JSON.stringify(half));
  assert.deepEqual(await part({ latitude: null, longitude: null }), { ...now, latitude: null, longitude: null });
  await saveMasjid({});
});

// ── the address monitor ─────────────────────────────────────────────────────────

const POSIX_ONLY = { skip: process.platform === 'win32' ? 'needs a POSIX shell for the fake docker — run the suite in WSL' : false } as const;

test('AN APP NOT RUNNING WHEN THE ADDRESS CHANGED IS RESTARTED ONCE IT IS', POSIX_ONLY, async () => {
  // The repair ran once: it rewrote every app's .env but restarted only the apps running
  // at that moment, so one caught between crash-loop restarts kept the old address for good.
  const client = req('../src/docker/client') as { docker: { listContainers: unknown } };
  const monitor = req('../src/system/address-monitor') as typeof import('../src/system/address-monitor');
  const dir = path.join(DATA, 'apps', 'display');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: 'display', name: 'Display', kind: 'catalog', createdAt: '2026-01-01T00:00:00.000Z' }));
  fs.writeFileSync(path.join(dir, 'compose.yml'), 'services:\n  app:\n    image: nginx:1.27\n    environment:\n      OPENMASJID_BASE_URL: ${OPENMASJID_BASE_URL}\n');
  fs.writeFileSync(path.join(dir, '.env'), 'OPENMASJID_BASE_URL=http://10.0.0.5\n');

  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-fake-docker-'));
  const calls = path.join(bin, 'calls.log');
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\necho "$*" >> "${calls}"\nexit 0\n`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH, base: process.env.OPENMASJID_BASE_URL, list: client.docker.listContainers };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
  process.env.OPENMASJID_BASE_URL = 'http://192.168.7.20';
  let state = 'restarting';
  client.docker.listContainers = async () => [{ Labels: { 'com.docker.compose.project': 'omos-display' }, State: state, Ports: [] }];
  try {
    const first = await monitor.reconcileNow();
    assert.ok(first.updated.includes('display'), 'precondition: the new address was written');
    assert.deepEqual(first.restarted, [], 'caught between restarts, so not restarted yet');
    state = 'running';
    const second = await monitor.reconcileNow();
    assert.deepEqual(second.restarted, ['display'], 'it was forgotten once its .env had been rewritten');
    assert.match(fs.readFileSync(calls, 'utf8'), /compose -p omos-display .*up -d/);
    assert.deepEqual((await monitor.reconcileNow()).restarted, [], 'and it is done once it has been recreated');
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.base === undefined) delete process.env.OPENMASJID_BASE_URL;
    else process.env.OPENMASJID_BASE_URL = saved.base;
    client.docker.listContainers = saved.list;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

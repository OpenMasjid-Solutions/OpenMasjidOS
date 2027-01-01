// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * One Dashboard: our five apps shown inside the dashboard, each from a port of its own
 * (system/embed.ts). What the SERVER does, over real sockets against the real daemon; what a
 * hostile page can do in a real browser is in embed-browser.test.ts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import { APPS, HOST, ask, officialCompose, officialComposes, startBox, type AppId, type Box } from './embed-box';
import { framedPage, fromApp, leftAt, placeInApp, returnTo, withoutOpening } from '../../ui/src/lib/embed';

let box: Box;
let port: number;
before(async () => {
  box = await startBox();
});
after(() => box.close());

/** The same of every one of them: each has to hold by itself. */
const each = (name: string, run: (app: AppId) => Promise<void>) => {
  for (const app of APPS) test(`${app}: ${name}`, () => run(app));
};
/** The port open for this app, whatever the test before this one did. */
async function on(app: AppId = 'display') {
  for (const id of APPS) box.install(id);
  box.running.set(app, true);
  port = (await box.framePort(app))!;
  assert.ok(port, `${app} has a port to be shown from`);
  // It listens a moment after it is given.
  for (let i = 0; i < 40 && !(await ask(port, '/').then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 50));
}
const own = () => ({ host: `${HOST}:${port}`, cookie: box.admin.cookie });
/** The headers of the dashboard putting the app in its frame. */
const framing = () => ({ ...own(), 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', referer: `${box.origin}/` });
const cookieSeen = () => box.seen.at(-1)!.headers.cookie ?? '';
const tokenSeen = () => cookieSeen().split('; ').find((c) => c.startsWith('omos_session='))!;
/** Refused, and the app never heard of it. */
async function refused(headers: Record<string, string>, status: number, method = 'GET', url = '/') {
  const before = box.seen.length;
  const a = await ask(port, url, headers, method);
  assert.equal(a.status, status, JSON.stringify(headers));
  assert.equal(box.seen.length, before, 'the app was asked');
}

function upgrade(headers: Record<string, string>, at = port): Promise<Duplex | null> {
  return new Promise((resolve) => {
    const r = https.request({
      host: HOST, port: at, path: '/live', rejectUnauthorized: false, agent: false,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), ...headers },
    });
    r.on('upgrade', (res, socket) => {
      assert.equal(res.headers['set-cookie'], undefined, 'an app cannot set a platform cookie on a socket either');
      resolve(socket.on('error', () => {}).resume());
    });
    r.on('response', () => resolve(null)).on('error', () => resolve(null));
    r.end();
  });
}
const closed = (s: Duplex, ms: number) =>
  new Promise<boolean>((resolve) => {
    if (s.destroyed) return resolve(true);
    s.once('close', () => resolve(true));
    setTimeout(() => resolve(false), ms).unref();
  });

test('ALL FIVE, WITH NOTHING TO TURN ON: what the old switch left behind means nothing', async () => {
  const file = `${box.data}/config/settings.json`;
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).oneDashboardPilot, false, 'it was off');
  await on();
  const open = (await box.apps()).map((a) => a.framePort!);
  assert.ok(open.every(Boolean) && open.length === APPS.length);
  for (const p of open) assert.equal((await ask(p, '/', { ...framing(), host: `${HOST}:${p}` })).status, 200);
  assert.ok(!('oneDashboardPilot' in (await box.call(box.admin, 'settings.get')).data));
  // A dashboard left open across the update still has the switch. It is not refused, and does nothing.
  assert.equal((await box.call(box.admin, 'settings.update', { oneDashboardPilot: false, webTerminal: false })).status, 200);
  assert.deepEqual((await box.apps()).map((a) => a.framePort), open);
  assert.equal((await ask(port, '/', framing())).status, 200);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /oneDashboard/, 'and it is out of the file');
});

test('ONES THAT MAY NO LONGER BE SHOWN ARE CLOSED', async () => {
  await on();
  const open = (await box.apps()).map((a) => a.framePort!);
  await box.closeFrames();
  for (const p of open) await assert.rejects(ask(p, '/', framing()));
  assert.ok((await box.apps()).every((a) => a.framePort === undefined));
});

test('FIVE PORTS FOR FIVE APPS, BESIDE FOUR THAT APPS HAVE FOR THEMSELVES, AND THE SAME ONES EVERY TIME', async () => {
  await on();
  const given = async () => Object.fromEntries((await box.apps()).map((a) => [a.id, a.framePort]));
  const first = await given();
  // Of the ten: the apps' own from the front, the dashboard's from the far end, one left over.
  assert.deepEqual(first, Object.fromEntries(APPS.map((id, i) => [id, box.min + 9 - i])));
  for (const app of APPS) {
    const p: number = first[app]!;
    assert.equal((await ask(p, '/', { ...framing(), host: `${HOST}:${p}` })).body, app, 'and each is that app');
    const direct = box.direct(app);
    if (direct) assert.equal((await ask(direct, '/')).body, app, 'whose own address still works');
  }
  await box.closeFrames();
  await on();
  assert.deepEqual(await given(), first);
});

test('WHEN THERE ARE TOO FEW PORTS, the apps’ own come first and the rest open as before', async () => {
  const { framePortPool } = await import('../src/system/app-proxy');
  const last = (used: number[], count = 5) => framePortPool(new Set(used), count);
  assert.deepEqual(last([8443, 8444, 8445, 8446]), [8452, 8451, 8450, 8449, 8448]);
  assert.deepEqual(last([8443, 8444, 8445, 8446, 8447, 8448, 8449, 8450]), [8452, 8451], 'never one an app has');
  assert.deepEqual(last(Array.from({ length: 10 }, (_, i) => 8443 + i)), []);

  // For real, with four taken by our own apps: another one of the masjid's has the one left over, and then
  // one that was ours to give.
  await on();
  const given = async () => {
    await box.closeFrames();
    for (const id of APPS) box.install(id);
    return (await box.apps()).flatMap((a) => a.framePort ?? []).sort();
  };
  box.install('custom-till', { kind: 'custom', https: true, httpsPort: box.min + 9 }, officialCompose('display'));
  assert.deepEqual(await given(), [4, 5, 6, 7, 8].map((i) => box.min + i), 'moved along, and all five still there');
  box.install('custom-till-2', { kind: 'custom', https: true, httpsPort: box.min + 4 }, officialCompose('display'));
  assert.deepEqual(await given(), [5, 6, 7, 8].map((i) => box.min + i), 'one of them opens as it always has');
  await box.apps();
  assert.equal(box.log().match(/No free HTTPS port to show/g)?.length, 1, 'and it is said once');
  for (const id of ['custom-till', 'custom-till-2']) fs.rmSync(`${box.data}/apps/${id}`, { recursive: true });
  await box.closeFrames();
});

each("THE ADMIN'S SESSION NEVER REACHES THE APP: only a token for that app", async (app) => {
  await on(app);
  await ask(port, '/x', { ...framing(), cookie: `theme=1; ${box.admin.cookie}; ${app}_sid=mine`, 'x-omos-csrf': box.admin.key });
  assert.equal(box.seen.at(-1)!.app, app);
  assert.ok(!JSON.stringify(box.seen.at(-1)).includes(box.admin.session), 'the session is in nothing the app received');
  assert.ok(!JSON.stringify(box.seen.at(-1)).includes(box.admin.key), 'nor is the dashboard key');
  assert.match(tokenSeen(), /^omos_session=l1\./);
  assert.match(cookieSeen(), /theme=1/);
  assert.ok(cookieSeen().includes(`${app}_sid=mine`));

  const socket = await upgrade({ ...own(), origin: `https://${HOST}:${port}` });
  assert.ok(socket);
  assert.equal(box.seen.at(-1)!.method, 'UPGRADE');
  assert.ok(!JSON.stringify(box.seen.at(-1)).includes(box.admin.session), 'nor on a live connection');
  assert.match(tokenSeen(), /^omos_session=l1\./);
  socket.destroy();
});

each("ITS TOKEN SIGNS THE ADMIN IN TO THAT APP AND NOTHING ELSE", async (app) => {
  await on(app);
  await ask(port, '/', framing());
  const token = tokenSeen();
  assert.deepEqual(await box.sso(app, token), { status: 200, authenticated: true });
  for (const other of APPS.filter((a) => a !== app)) {
    assert.equal((await box.sso(other, box.admin.cookie)).authenticated, true, `${other} signs the admin in with a real session`);
    assert.equal((await box.sso(other, token)).authenticated, false, other);
  }
  assert.equal((await box.sso('nobody', token)).authenticated, false, 'an unknown app secret');
  assert.equal((await box.sso(app, token, { 'cf-ray': '1-LHR' })).authenticated, false, 'through the tunnel');
  // As the dashboard's own cookie, even with the key.
  const asAdmin = { cookie: token, key: box.admin.key };
  assert.equal((await box.call(asAdmin, 'apps.list')).status, 401);
  assert.equal((await box.call(asAdmin, 'settings.update', { rootTerminal: true })).status, 401);
  assert.equal((await ask(box.tls, '/api/backup', { cookie: token })).status, 401);
  // And back at the framed port it is not a sign-in either.
  await refused({ ...framing(), cookie: token }, 401);
  for (const other of APPS) {
    const p = (await box.framePort(other))!;
    const before = box.seen.length;
    assert.equal((await ask(p, '/', { ...framing(), host: `${HOST}:${p}`, cookie: token })).status, 401, `at ${other}'s port`);
    assert.equal(box.seen.length, before);
  }
  box.install(app, { kind: 'custom' });
  assert.equal((await box.sso(app, token)).authenticated, false, 'nor for an app that may no longer be shown here');
});

test('THE TOKEN ITSELF NAMES THE APP, whatever else is checked', async () => {
  process.env.OPENMASJID_DATA_DIR = fs.mkdtempSync(`${box.data}-sessions-`);
  const s = await import('../src/auth/sessions');
  (await import('../src/auth/store')).setCredentials('admin', '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb');
  const { token } = s.createSession('admin', s.currentCredential());
  for (const app of APPS) {
    const of = s.embedToken(token, app)!;
    for (const at of APPS) assert.equal(s.embedUser(of, at), at === app ? 'admin' : null, `${app} at ${at}`);
  }
  const mine = s.embedToken(token, 'display')!;
  assert.equal(s.embedUser(mine.replace(/.$/, (c) => (c === 'A' ? 'E' : 'A')), 'display'), null);
  assert.equal(s.appAccessUser(mine, 'display'), null, 'it is not the token of an app opened from outside');
  assert.equal(s.getSessionUser(mine), null, 'nor a session');
  s.destroySession(token);
  assert.equal(s.embedUser(mine, 'display'), null);
});

test('SIGNING OUT ENDS IT FOR ALL OF THEM: the token, the port and what was live on it', async () => {
  await on();
  const other = await box.signIn();
  const open = await Promise.all(
    APPS.map(async (app) => {
      const p = (await box.framePort(app))!;
      const at = { host: `${HOST}:${p}` };
      const live = { ...at, origin: `https://${HOST}:${p}` };
      const mine = { ...framing(), ...at, cookie: other.cookie };
      assert.equal((await ask(p, '/', mine)).status, 200);
      const token = box.seen.filter((r) => r.app === app).at(-1)!.headers.cookie!;
      assert.equal((await box.sso(app, token)).authenticated, true);
      const socket = (await upgrade({ ...live, cookie: other.cookie }, p))!;
      const adminSocket = (await upgrade({ ...live, cookie: box.admin.cookie }, p))!;
      assert.ok(socket && adminSocket);
      return { app, p, mine, token, socket, adminSocket };
    }),
  );
  await box.call(other, 'auth.logout', {});
  await Promise.all(
    open.map(async ({ app, p, mine, token, socket, adminSocket }) => {
      assert.equal((await box.sso(app, token)).authenticated, false);
      assert.equal((await ask(p, '/', mine)).status, 401);
      assert.equal(await closed(socket, 8000), true, 'its live connection ends');
      assert.equal(adminSocket.destroyed, false, "another device's goes on");
    }),
  );
  await box.closeFrames();
  assert.deepEqual(await Promise.all(open.map(({ adminSocket }) => closed(adminSocket, 8000))), APPS.map(() => true), 'until the app may no longer be shown here');
});

each('NOBODY SIGNED OUT, AND NOTHING THROUGH THE TUNNEL', async (app) => {
  await on(app);
  const { cookie: _, ...nobody } = framing();
  await refused(nobody, 401);
  await refused({ ...nobody, cookie: 'omos_session=made-up' }, 401);
  const ways: Record<string, string>[] = [{ 'cf-ray': '7a1b-LHR' }, { 'x-forwarded-proto': 'https' }];
  for (const via of ways) {
    await refused({ ...framing(), ...via }, 404);
    assert.equal(await upgrade({ ...own(), ...via, origin: `https://${HOST}:${port}` }), null);
  }
  // And from outside nobody is told there is such a port.
  const outside = (await box.apps({ 'x-forwarded-proto': 'https' })) ?? [];
  assert.ok(outside.every((a) => a.framePort === undefined));
});

each('ONLY THE DASHBOARD FRAMES IT, AND ONLY ITS OWN PAGES ASK IT FOR ANYTHING', async (app) => {
  await on(app);
  const here = `https://${HOST}:${port}`;
  // The next of our own, shown inside the dashboard beside it.
  const next = (await box.framePort(APPS[(APPS.indexOf(app) + 1) % APPS.length]))!;
  const app2 = `https://${HOST}:${next}`;
  const from = (site: string, dest: string, more: Record<string, string> = {}) => ({ ...own(), 'sec-fetch-site': site, 'sec-fetch-dest': dest, ...more });

  // Another app's page on this machine: same host, so the admin's cookie comes along.
  await refused(from('same-site', 'iframe', { referer: `${app2}/` }), 403);
  await refused(from('same-site', 'iframe'), 403);
  await refused(from('same-site', 'empty', { origin: app2, referer: `${app2}/` }), 403);
  await refused(from('same-site', 'empty', { origin: app2 }), 403, 'POST');
  await refused(from('same-site', 'script', { referer: `${app2}/` }), 403);
  await refused(from('same-site', 'image'), 403);
  await refused(from('cross-site', 'iframe', { referer: 'https://evil.test/' }), 403);
  // The dashboard only puts it in the frame. It asks nothing of it.
  await refused(from('same-site', 'empty', { origin: box.origin, referer: `${box.origin}/` }), 403, 'POST');
  // A browser that sends none of the Sec-Fetch headers.
  await refused({ ...own(), origin: app2 }, 403, 'POST');
  await refused({ ...own(), referer: `${app2}/` }, 403);
  // Nor any of the others, by any of the ways one could ask.
  for (const other of APPS.filter((a) => a !== app)) {
    const origin = `https://${HOST}:${await box.framePort(other)}`;
    await refused(from('same-site', 'iframe', { referer: `${origin}/` }), 403);
    await refused(from('same-site', 'empty', { origin, referer: `${origin}/` }), 403);
    await refused(from('same-site', 'empty', { origin }), 403, 'POST');
    assert.equal(await upgrade({ ...own(), origin }), null, other);
  }
  await refused(own(), 403, 'POST');
  await refused({ ...own(), referer: 'nonsense' }, 403);
  await refused({ ...own(), host: `evil.test:${port}` , origin: here }, 403);
  await refused({ ...own(), host: `${HOST}:${next}` }, 404);
  for (const origin of [app2, box.origin, 'null', 'https://evil.test']) assert.equal(await upgrade({ ...own(), origin }), null, origin);
  assert.equal(await upgrade(own()), null, 'no Origin');

  // Its own pages.
  assert.equal((await ask(port, '/api', from('same-origin', 'empty', { origin: here }), 'POST')).status, 200);
  assert.equal((await ask(port, '/logo.png', from('same-origin', 'image'))).status, 200);
  assert.equal((await ask(port, '/form', from('same-origin', 'iframe', { origin: 'null' }), 'POST')).status, 200);
});

each('OPENED AS A PAGE OF ITS OWN IT GOES BACK TO THE DASHBOARD', async (app) => {
  await on(app);
  const before = box.seen.length;
  const a = await ask(port, '/anything?x=1', { host: `${HOST}:${port}`, 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-site' });
  assert.equal(a.status, 302);
  assert.equal(a.headers.location, `${box.origin}/apps/${app}`);
  assert.equal(box.seen.length, before);
});

each('WHAT THE BROWSER IS TOLD: framed by the dashboard alone, and no platform cookie', async (app) => {
  await on(app);
  const { headers } = await ask(port, '/', framing());
  assert.equal(headers['content-security-policy'], `default-src 'self', frame-ancestors ${box.origin}`);
  assert.equal(headers['x-frame-options'], undefined);
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['strict-transport-security'], undefined);
  assert.equal(headers['clear-site-data'], undefined);
  assert.deepEqual(headers['set-cookie'], [`${app}_sid=abc; Path=/; HttpOnly`]);
  // A preview: one of its own pages inside another. The dashboard is still at the top.
  const nested = await ask(port, '/', { ...own(), 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' });
  assert.equal(nested.headers['content-security-policy'], `default-src 'self', frame-ancestors ${box.origin} 'self'`);
  // The dashboard's page may hold the five ports in a frame, and nothing else.
  const csp = (await ask(box.tls, '/api/health', { host: `${HOST}:${box.tls}` })).headers['content-security-policy'];
  const five = Array.from({ length: 5 }, (_, i) => `https://${HOST}:${box.min + 5 + i}`).join(' ');
  assert.equal(csp, `frame-ancestors 'self'; frame-src 'self' ${five}`);
  await box.closeFrames();
  assert.equal((await ask(box.tls, '/api/health')).headers['content-security-policy'], "frame-ancestors 'self'");
});

each('ONLY FROM THE STORE, WITH OUR IMAGES, AND NOT HELD: read again for every request', async (app) => {
  await on(app);
  const ours = officialCompose(app);
  const image = /ghcr\.io\/openmasjid-solutions\/\S+/;
  const cases: Record<string, [Record<string, unknown>?, string?]> = {
    'a custom app with its name': [{ kind: 'custom' }],
    'a community app with its name': [{ kind: 'community' }],
    'held for review': [{ review: { kind: 'danger', reasons: ['x'], at: new Date().toISOString() } }],
    'somebody else’s image': [{}, ours.replace(image, 'ghcr.io/evil/openmasjid:1')],
    'an image that only starts like ours': [{}, ours.replace(image, 'ghcr.io/openmasjid-solutions.evil.test/display:1')],
    'an image inside our name': [{}, ours.replace(image, 'ghcr.io/openmasjid-solutions/../evil/display:1')],
    'an image from a variable': [{}, ours.replace(image, 'ghcr.io/openmasjid-solutions/${IMAGE}')],
    'a second service with another image': [{}, ours.replace('services:', 'services:\n  extra:\n    image: evil/thing:1')],
    'a dangerous setting': [{}, ours.replace('    restart:', '    privileged: true\n    restart:')],
    'a compose that cannot be read': [{}, '{{{'],
  };
  for (const [what, [meta, compose]] of Object.entries(cases)) {
    await on(app);
    box.install(app, meta, compose);
    await refused(framing(), 404); // before the list is asked for again
    assert.equal(await box.framePort(app), undefined, what);
    await assert.rejects(ask(port, '/', framing()), what);
  }
  // Each version of ours in the store passes, or it would quietly open as before.
  for (const compose of officialComposes(app)) {
    box.install(app, {}, compose);
    assert.ok(await box.framePort(app));
  }
});

test('NO OTHER APP HAS A PORT, whoever made it', async () => {
  await on();
  const others = { openwa: {}, 'custom-openmasjid-display': { kind: 'custom' }, 'display-2': {}, whatsapp: {} };
  for (const [id, meta] of Object.entries(others)) box.install(id, meta, officialCompose('display'));
  // With ours out of the way, so that all five ports are there for the taking.
  for (const id of APPS) box.install(id, { kind: 'custom' });
  const list = await box.apps();
  for (const id of Object.keys(others)) assert.ok(list.some((a) => a.id === id), `${id} is installed`);
  assert.deepEqual(list.filter((a) => a.framePort), []);
  for (const id of APPS) box.install(id);
  assert.deepEqual((await box.apps()).filter((a) => a.framePort).map((a) => a.id).sort(), [...APPS].sort());
  for (const id of Object.keys(others)) fs.rmSync(`${box.data}/apps/${id}`, { recursive: true });
});

test('A DASHBOARD THAT WAS OPEN BEFORE AN APP WAS INSTALLED CAN SHOW IT: its page already names all five ports', async () => {
  await on();
  box.install('kiosk', { kind: 'custom' });
  assert.equal(await box.framePort('kiosk'), undefined);
  const csp = (await ask(box.tls, '/api/health', { host: `${HOST}:${box.tls}` })).headers['content-security-policy'] as string;
  box.install('kiosk');
  assert.ok(csp.includes(`:${await box.framePort('kiosk')}`), csp);
  assert.equal(csp.match(/https:/g)?.length, 5);
});

test('AN APP THAT IS OFF ANSWERS THAT IT IS, never the platform’s own port 80', async () => {
  await on();
  box.running.set('display', false);
  assert.equal(await box.framePort(), port, 'the page that starts it is inside the dashboard too');
  await refused(framing(), 502);
});

test('AN APP THAT NEEDS THE PORT GETS IT', async () => {
  const proxy = await import('../src/system/app-proxy');
  let ended = false;
  proxy.frames.set('display', { httpsPort: 8452, server: { close: () => (ended = true), closeAllConnections() {} } as never });
  await Promise.resolve(proxy.ensureProxy('donations', 8452, 1)).catch(() => {}); // no certificate in this folder
  assert.equal(proxy.frames.has('display'), false);
  assert.equal(ended, true);
  proxy.stopProxy('donations');
});

test('WHAT THE APP SAYS IS CHECKED BY WHO SAYS IT AND WHERE IT POINTS', () => {
  const window = {};
  const frame = { origin: 'https://10.0.0.5:8452', window };
  const said = (data: unknown, more = {}) => fromApp({ origin: frame.origin, source: window, data, ...more }, frame);
  const ok = { ns: 'omos-embed', v: 1, type: 'open-os', path: '/settings/profile' };
  assert.deepEqual(said(ok), { type: 'open-os', path: '/settings/profile' });
  assert.deepEqual(said({ ...ok, type: 'route', path: '/screens?screen=1&action=change', title: '<b>' }), { type: 'route', path: '/screens?screen=1&action=change' });
  assert.deepEqual(said({ ...ok, type: 'search', path: 'https://evil.test' }), { type: 'search' });
  for (const dirty of [true, false]) assert.deepEqual(said({ ...ok, type: 'unsaved', dirty }), { type: 'unsaved', dirty });
  for (const dirty of ['true', 1, 0, null, undefined, {}, []]) assert.equal(said({ ...ok, type: 'unsaved', dirty }), null, String(dirty));
  // Not it speaking.
  for (const origin of ['https://10.0.0.5', 'https://10.0.0.5:8443', 'http://10.0.0.5:8452', 'https://evil.test', 'null', '']) for (const data of [ok, { ...ok, type: 'route' }, { ...ok, type: 'unsaved', dirty: true }, { ...ok, type: 'search' }]) assert.equal(said(data, { origin }), null, origin);
  assert.equal(said(ok, { source: {} }), null, 'another window on its address');
  assert.equal(fromApp({ origin: frame.origin, source: null, data: ok }, { ...frame, window: null }), null);
  // Not something it may say.
  for (const data of [null, 'ready', 1, [], {}, { ...ok, ns: 'x' }, { ...ok, v: 2 }, { ...ok, type: 'navigate' }, { ...ok, type: '__proto__' }]) assert.equal(said(data), null);
  const bad = ['https://evil.test', '//evil.test', '/\\evil.test', '\\\\evil.test', 'javascript:alert(1)', 'data:text/html,x', '', 'settings', '/../api', '/a#b', '/%2f%2fevil.test', '/\tevil', ' /x', null, 5, ['/x'], undefined];
  for (const type of ['ready', 'route', 'open-os']) for (const path of bad) assert.equal(said({ ...ok, type, path }), null, `${type} ${String(path)}`);
});

test('AN ADDRESS OF THE DASHBOARD AND THE PLACE IN THE APP SAY THE SAME', () => {
  const there = (id: string, to?: string) => {
    const { pathname, search } = new URL(framedPage(id, to), 'https://x');
    return placeInApp(id, { pathname, search });
  };
  for (const id of ['display', 'kiosk', 'students']) for (const to of ['/', '/timetables/abc', '/?go=kiosks&item=1', '/?tab=2']) assert.equal(there(id, to), to);
  assert.equal(placeInApp('display', { pathname: '/apps/display//evil.test', search: '' }), '/');
  assert.equal(placeInApp('display', { pathname: '/apps/display/', search: '' }), '/');
});

test('DONATIONS AND COMPANION ARE ONLY EVER AT THEIR ADMIN PAGES, never at the public’s', () => {
  for (const id of ['donations', 'companion']) {
    const at = (rest: string, search = '') => placeInApp(id, { pathname: `/apps/${id}${rest}`, search });
    for (const rest of ['', '/', '/admin', '/give', '/administrator', '/ramadan-appeal', '//evil.test']) assert.equal(at(rest), '/admin', rest);
    assert.equal(at('', '?go=appeals'), '/admin?go=appeals');
    assert.equal(at('/admin/poster'), '/admin/poster');
    assert.equal(at('/admin', '?go=appeals&item=1'), '/admin?go=appeals&item=1');
    assert.equal(framedPage(id), `/apps/${id}`);
    assert.equal(framedPage(id, '/admin'), `/apps/${id}`);
    assert.equal(framedPage(id, '/admin?go=appeals'), `/apps/${id}/admin?go=appeals`);
  }
});

test('A LINK TO ONE OF THEM GOES STRAIGHT THERE, without the page that opens apps', () => {
  const ours = (id: string) => (APPS as readonly string[]).includes(id);
  const go = (path: string) => withoutOpening(path, ours);
  leftAt.clear();
  assert.equal(go('/open/display'), '/apps/display');
  assert.equal(go('/open/donations'), '/apps/donations');
  assert.equal(go('/app/kiosk?to=%2F%3Fgo%3Dkiosks%26item%3D1'), '/apps/kiosk/?go=kiosks&item=1');
  assert.equal(go('/open/students?to=/billing'), '/apps/students/billing');
  // Any other page is itself, and a place no link may ask for still gets the page that says so.
  for (const path of ['/settings/payments', '/open/openwa', '/open/custom-x?to=/a', '/open/display?to=https://evil.test', '/open/display?to=//evil.test', '/?search=1&q=fajr', '/apps/kiosk', '/open'])
    assert.equal(go(path), path);
  // One that is loaded already is gone back to where it was left, unless the link names a place.
  leftAt.set('kiosk', '/?go=kiosks');
  leftAt.set('donations', '/admin/poster');
  assert.equal(go('/open/kiosk'), '/apps/kiosk/?go=kiosks');
  assert.equal(go('/open/kiosk?to=%2F%3Ftab%3D2'), '/apps/kiosk/?tab=2');
  assert.equal(returnTo('kiosk', '/'), '/apps/kiosk');
  assert.equal(returnTo('donations'), '/apps/donations/admin/poster');
  assert.equal(returnTo('display'), '/apps/display');
  leftAt.clear();
});

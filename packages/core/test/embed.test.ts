// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * One Dashboard, the trial: Display shown inside the dashboard from a port of its own
 * (system/embed.ts). What the SERVER does, over real sockets against the real daemon; what a
 * hostile page can do in a real browser is in embed-browser.test.ts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import { HOST, ask, officialCompose, officialComposes, startBox, type Box } from './embed-box';
import { framedPage, fromApp, placeInApp } from '../../ui/src/lib/embed';

let box: Box;
let port: number;
before(async () => {
  box = await startBox();
});
after(() => box.close());

/** The port open for Display, whatever the test before this one did. */
async function on() {
  box.install('display');
  box.running.set('display', true);
  await box.pilot(true);
  port = (await box.framePort())!;
  assert.ok(port, 'Display has a port to be shown from');
  // It listens a moment after it is given.
  for (let i = 0; i < 40 && !(await ask(port, '/').then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 50));
}
const own = () => ({ host: `${HOST}:${port}`, cookie: box.admin.cookie });
/** The headers of the dashboard putting Display in its frame. */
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

function upgrade(headers: Record<string, string>): Promise<Duplex | null> {
  return new Promise((resolve) => {
    const r = https.request({
      host: HOST, port, path: '/live', rejectUnauthorized: false, agent: false,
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

test('OFF UNTIL IT IS TURNED ON, AND OFF AGAIN AT ONCE', async () => {
  assert.equal((await box.call(box.admin, 'settings.get')).data.oneDashboardPilot, false);
  assert.equal(await box.framePort(), undefined);
  await on();
  assert.equal((await ask(port, '/', framing())).status, 200);
  await box.pilot(false);
  await assert.rejects(ask(port, '/', framing()), 'the port is closed, before anybody asks for the list again');
  assert.equal(await box.framePort(), undefined);
});

test("THE ADMIN'S SESSION NEVER REACHES THE APP: only a token for that app", async () => {
  await on();
  await ask(port, '/x', { ...framing(), cookie: `theme=1; ${box.admin.cookie}; display_sid=mine`, 'x-omos-csrf': box.admin.key });
  assert.ok(!JSON.stringify(box.seen.at(-1)).includes(box.admin.session), 'the session is in nothing the app received');
  assert.ok(!JSON.stringify(box.seen.at(-1)).includes(box.admin.key), 'nor is the dashboard key');
  assert.match(tokenSeen(), /^omos_session=l1\./);
  assert.match(cookieSeen(), /theme=1/);
  assert.match(cookieSeen(), /display_sid=mine/);

  const socket = await upgrade({ ...own(), origin: `https://${HOST}:${port}` });
  assert.ok(socket);
  assert.equal(box.seen.at(-1)!.method, 'UPGRADE');
  assert.ok(!JSON.stringify(box.seen.at(-1)).includes(box.admin.session), 'nor on a live connection');
  assert.match(tokenSeen(), /^omos_session=l1\./);
  socket.destroy();
});

test("DISPLAY'S TOKEN SIGNS THE ADMIN IN TO DISPLAY AND NOTHING ELSE", async () => {
  await on();
  await ask(port, '/', framing());
  const token = tokenSeen();
  assert.deepEqual(await box.sso('display', token), { status: 200, authenticated: true });
  for (const other of ['donations', 'kiosk']) {
    assert.equal((await box.sso(other, box.admin.cookie)).authenticated, true, `${other} signs the admin in with a real session`);
    assert.equal((await box.sso(other, token)).authenticated, false, other);
  }
  assert.equal((await box.sso('nobody', token)).authenticated, false, 'an unknown app secret');
  assert.equal((await box.sso('display', token, { 'cf-ray': '1-LHR' })).authenticated, false, 'through the tunnel');
  // As the dashboard's own cookie, even with the key.
  const asAdmin = { cookie: token, key: box.admin.key };
  assert.equal((await box.call(asAdmin, 'apps.list')).status, 401);
  assert.equal((await box.call(asAdmin, 'settings.update', { rootTerminal: true })).status, 401);
  assert.equal((await ask(box.tls, '/api/backup', { cookie: token })).status, 401);
  // And back at the framed port it is not a sign-in either.
  await refused({ ...framing(), cookie: token }, 401);
  await box.pilot(false);
  assert.equal((await box.sso('display', token)).authenticated, false, 'after the switch is turned off');
});

test('THE TOKEN ITSELF NAMES THE APP, whatever else is checked', async () => {
  process.env.OPENMASJID_DATA_DIR = fs.mkdtempSync(`${box.data}-sessions-`);
  const s = await import('../src/auth/sessions');
  (await import('../src/auth/store')).setCredentials('admin', '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb');
  const { token } = s.createSession('admin', s.currentCredential());
  const mine = s.embedToken(token, 'display')!;
  assert.equal(s.embedUser(mine, 'display'), 'admin');
  assert.equal(s.embedUser(mine, 'donations'), null);
  assert.equal(s.embedUser(mine.replace(/.$/, (c) => (c === 'A' ? 'E' : 'A')), 'display'), null);
  assert.equal(s.appAccessUser(mine, 'display'), null, 'it is not the token of an app opened from outside');
  assert.equal(s.getSessionUser(mine), null, 'nor a session');
  s.destroySession(token);
  assert.equal(s.embedUser(mine, 'display'), null);
});

test('SIGNING OUT ENDS IT: the token, the port and what was live on it', async () => {
  await on();
  const other = await box.signIn();
  const mine = { ...framing(), cookie: other.cookie };
  await ask(port, '/', mine);
  const token = tokenSeen();
  assert.equal((await box.sso('display', token)).authenticated, true);
  const socket = (await upgrade({ ...own(), cookie: other.cookie, origin: `https://${HOST}:${port}` }))!;
  const adminSocket = (await upgrade({ ...own(), origin: `https://${HOST}:${port}` }))!;
  assert.ok(socket && adminSocket);
  await box.call(other, 'auth.logout', {});
  assert.equal((await box.sso('display', token)).authenticated, false);
  await refused(mine, 401);
  assert.equal(await closed(socket, 8000), true, 'its live connection ends');
  assert.equal(adminSocket.destroyed, false, "another device's goes on");
  await box.pilot(false);
  assert.equal(await closed(adminSocket, 8000), true, 'until the switch is turned off');
});

test('NOBODY SIGNED OUT, AND NOTHING THROUGH THE TUNNEL', async () => {
  await on();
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

test('ONLY THE DASHBOARD FRAMES IT, AND ONLY ITS OWN PAGES ASK IT FOR ANYTHING', async () => {
  await on();
  const here = `https://${HOST}:${port}`;
  const app2 = `https://${HOST}:${port + 1}`;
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
  await refused(own(), 403, 'POST');
  await refused({ ...own(), referer: 'nonsense' }, 403);
  await refused({ ...own(), host: `evil.test:${port}` , origin: here }, 403);
  await refused({ ...own(), host: `${HOST}:${port + 1}` }, 404);
  for (const origin of [app2, box.origin, 'null', 'https://evil.test']) assert.equal(await upgrade({ ...own(), origin }), null, origin);
  assert.equal(await upgrade(own()), null, 'no Origin');

  // Its own pages.
  assert.equal((await ask(port, '/api', from('same-origin', 'empty', { origin: here }), 'POST')).status, 200);
  assert.equal((await ask(port, '/logo.png', from('same-origin', 'image'))).status, 200);
  assert.equal((await ask(port, '/form', from('same-origin', 'iframe', { origin: 'null' }), 'POST')).status, 200);
});

test('OPENED AS A PAGE OF ITS OWN IT GOES BACK TO THE DASHBOARD', async () => {
  await on();
  const before = box.seen.length;
  const a = await ask(port, '/anything?x=1', { host: `${HOST}:${port}`, 'sec-fetch-dest': 'document', 'sec-fetch-site': 'same-site' });
  assert.equal(a.status, 302);
  assert.equal(a.headers.location, `${box.origin}/apps/display`);
  assert.equal(box.seen.length, before);
});

test('WHAT THE BROWSER IS TOLD: framed by the dashboard alone, and no platform cookie', async () => {
  await on();
  const { headers } = await ask(port, '/', framing());
  assert.equal(headers['content-security-policy'], `default-src 'self', frame-ancestors ${box.origin}`);
  assert.equal(headers['x-frame-options'], undefined);
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['strict-transport-security'], undefined);
  assert.equal(headers['clear-site-data'], undefined);
  assert.deepEqual(headers['set-cookie'], ['display_sid=abc; Path=/; HttpOnly']);
  // A preview: one of its own pages inside another. The dashboard is still at the top.
  const nested = await ask(port, '/', { ...own(), 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' });
  assert.equal(nested.headers['content-security-policy'], `default-src 'self', frame-ancestors ${box.origin} 'self'`);
  // The dashboard's page may hold that one port in a frame, and nothing else.
  const csp = (await ask(box.tls, '/api/health', { host: `${HOST}:${box.tls}` })).headers['content-security-policy'];
  assert.equal(csp, `frame-ancestors 'self'; frame-src 'self' https://${HOST}:${port}`);
  await box.pilot(false);
  assert.equal((await ask(box.tls, '/api/health')).headers['content-security-policy'], "frame-ancestors 'self'");
});

test('ONLY DISPLAY, FROM THE STORE, WITH OUR IMAGES, AND NOT HELD: read again for every request', async () => {
  await on();
  assert.deepEqual((await box.apps()).filter((a) => a.framePort).map((a) => a.id), ['display'], 'no other app of ours');
  const ours = officialCompose('display');
  const image = /ghcr\.io\/openmasjid-solutions\/\S+/;
  const cases: Record<string, [Record<string, unknown>?, string?]> = {
    'a custom app called display': [{ kind: 'custom' }],
    'a community app called display': [{ kind: 'community' }],
    'held for review': [{ review: { kind: 'danger', reasons: ['x'], at: new Date().toISOString() } }],
    'somebody else’s image': [{}, ours.replace(image, 'ghcr.io/evil/openmasjiddisplay:1')],
    'an image that only starts like ours': [{}, ours.replace(image, 'ghcr.io/openmasjid-solutions.evil.test/display:1')],
    'an image inside our name': [{}, ours.replace(image, 'ghcr.io/openmasjid-solutions/../evil/display:1')],
    'an image from a variable': [{}, ours.replace(image, 'ghcr.io/openmasjid-solutions/${IMAGE}')],
    'a second service with another image': [{}, ours.replace('services:', 'services:\n  extra:\n    image: evil/thing:1')],
    'a dangerous setting': [{}, ours.replace('    restart:', '    privileged: true\n    restart:')],
    'a compose that cannot be read': [{}, '{{{'],
  };
  for (const [what, [meta, compose]] of Object.entries(cases)) {
    await on();
    box.install('display', meta, compose);
    await refused(framing(), 404); // before the list is asked for again
    assert.equal(await box.framePort(), undefined, what);
    await assert.rejects(ask(port, '/', framing()), what);
  }
  // Each version of ours in the store passes, or this would be a switch that does nothing.
  for (const compose of officialComposes('display')) {
    box.install('display', {}, compose);
    assert.ok(await box.framePort());
  }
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
  assert.equal(proxy.allocateFramePort(new Set([8452, 8451])), 8450, 'from the far end, past every app');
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
  // Not it speaking.
  for (const origin of ['https://10.0.0.5', 'https://10.0.0.5:8443', 'http://10.0.0.5:8452', 'https://evil.test', 'null', '']) assert.equal(said(ok, { origin }), null, origin);
  assert.equal(said(ok, { source: {} }), null, 'another window on its address');
  assert.equal(fromApp({ origin: frame.origin, source: null, data: ok }, { ...frame, window: null }), null);
  // Not something it may say.
  for (const data of [null, 'ready', 1, [], {}, { ...ok, ns: 'x' }, { ...ok, v: 2 }, { ...ok, type: 'navigate' }, { ...ok, type: '__proto__' }]) assert.equal(said(data), null);
  const bad = ['https://evil.test', '//evil.test', '/\\evil.test', '\\\\evil.test', 'javascript:alert(1)', 'data:text/html,x', '', 'settings', '/../api', '/a#b', '/%2f%2fevil.test', '/\tevil', ' /x', null, 5, ['/x'], undefined];
  for (const type of ['ready', 'route', 'open-os']) for (const path of bad) assert.equal(said({ ...ok, type, path }), null, `${type} ${String(path)}`);
});

test('AN ADDRESS OF THE DASHBOARD AND THE PLACE IN THE APP SAY THE SAME', () => {
  for (const to of ['/', '/timetables/abc', '/screens?screen=1&action=change', '/?tab=2']) {
    const { pathname, search } = new URL(framedPage('display', to), 'https://x');
    assert.equal(placeInApp('display', { pathname, search }), to);
  }
  assert.equal(placeInApp('display', { pathname: '/apps/display//evil.test', search: '' }), '/');
  assert.equal(placeInApp('display', { pathname: '/apps/display/', search: '' }), '/');
});

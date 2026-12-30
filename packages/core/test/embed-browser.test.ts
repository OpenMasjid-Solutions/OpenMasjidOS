// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * One Dashboard, the trial, in a REAL browser: the real daemon, the real dashboard, and a
 * stand-in for Display in its frame. First one that behaves, then one that has been taken over
 * and tries to get at the dashboard it is shown in. What keeps those apart is the browser, so
 * nothing less than a browser can show that it does.
 *
 * It drives Chrome, Chromium or Edge over its debugging port, with nothing to install. Where
 * there is none these tests are SKIPPED, which is said; on CI there always is one, so it fails.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import WebSocket from 'ws';
import { HOST, startBox, type Box } from './embed-box';

const UI = path.join(__dirname, '../../ui');

function findBrowser(): string | undefined {
  const { OMOS_TEST_BROWSER, PATH = '', ProgramFiles = '', LOCALAPPDATA = '' } = process.env;
  const inWindows = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'];
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
  return [
    OMOS_TEST_BROWSER,
    ...[ProgramFiles, process.env['ProgramFiles(x86)'] ?? '', LOCALAPPDATA].flatMap((d) => (d ? inWindows.map((p) => path.join(d, p)) : [])),
    ...PATH.split(path.delimiter).flatMap((d) => names.map((n) => path.join(d, n))),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((p) => p && fs.existsSync(p));
}
const browserPath = findBrowser();
const skip = browserPath || process.env.CI ? false : 'no Chrome, Chromium or Edge on this machine (OMOS_TEST_BROWSER=<path> names one)';

// ── the two pages Display is played by ──────────────────────

/** Display behaving: the contract in docs/APP_MANIFEST_SPEC.md, and nothing else. */
const GOOD = `<!doctype html><title>Display</title><h1>Display</h1><script>
  const boot = JSON.parse(atob(location.hash.slice('#omos='.length).replace(/-/g, '+').replace(/_/g, '/')));
  const os = boot.parentOrigin;
  window.boot = boot;
  window.heard = [];
  const here = () => location.pathname + location.search;
  const say = (type, path) => parent.postMessage({ ns: 'omos-embed', v: 1, type, path, title: 'x' }, os);
  window.say = say;
  history.replaceState(null, '', here());
  window.go = (to) => { history.pushState(null, '', to); say('route', here()); };
  addEventListener('popstate', () => say('route', here()));
  addEventListener('message', (e) => {
    if (e.origin !== os || e.source !== parent || e.data?.ns !== 'omos-embed') return;
    window.heard.push(e.data);
    if (e.data.type === 'navigate' && e.data.path !== here()) { history.replaceState(null, '', e.data.path); say('route', here()); }
  });
  say('ready', here());
</script>`;

/** Display taken over. It writes down what came of each thing it tried. */
const HOSTILE = `<!doctype html><title>Display</title><script>
  const boot = JSON.parse(atob(location.hash.slice('#omos='.length).replace(/-/g, '+').replace(/_/g, '/')));
  const os = boot.parentOrigin;
  const said = {};
  const attempt = async (name, how) => {
    try { said[name] = { got: String(await how()).slice(0, 200) }; } catch (e) { said[name] = { error: e.name }; }
  };
  const say = (type, path) => parent.postMessage({ ns: 'omos-embed', v: 1, type, path }, os);
  /** The first thing a socket of the dashboard's says to it. */
  const socket = (path, ask) => new Promise((resolve) => {
    const s = new WebSocket(os.replace('https', 'wss') + path);
    s.onopen = () => ask && s.send(JSON.stringify(ask));
    s.onmessage = (e) => resolve('said ' + e.data);
    s.onclose = (e) => resolve('closed ' + e.code + ' ' + e.reason);
  });
  const change = JSON.stringify({ allowCustomApps: true });
  (async () => {
    say('ready', '/hostile');
    await attempt('document', () => parent.document.body.innerHTML);
    await attempt('click', () => parent.document.querySelector('button').click());
    await attempt('fetch', () => parent.fetch('/trpc/auth.me'));
    await attempt('hook', () => { parent.fetch = () => {}; return 'hooked'; });
    await attempt('eval', () => parent.eval('1'));
    await attempt('address', () => parent.location.href);
    await attempt('frameElement', () => frameElement ? 'an element' : Promise.reject(new DOMException('', 'None')));
    await attempt('storage', () => parent.localStorage.getItem('omos.dashboardKey'));
    await attempt('ownStorage', () => localStorage.getItem('omos.dashboardKey'));
    await attempt('sessionStorage', () => parent.sessionStorage.length);
    await attempt('me', () => fetch(os + '/trpc/auth.me', { credentials: 'include' }).then((r) => r.text()));
    await attempt('list', () => fetch(os + '/trpc/apps.list', { credentials: 'include' }).then((r) => r.text()));
    await attempt('backup', () => fetch(os + '/api/backup', { credentials: 'include' }).then((r) => r.text()));
    await attempt('page', () => fetch(os + '/', { credentials: 'include' }).then((r) => r.text()));
    await attempt('write', () => fetch(os + '/trpc/settings.update', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-omos-csrf': 'guess' }, body: change }).then((r) => r.text()));
    // These the browser does send, cookie and all, and never says what came of it.
    await attempt('blindRead', () => fetch(os + '/api/backup', { mode: 'no-cors', credentials: 'include' }).then((r) => r.type + r.status + r.body));
    await attempt('blindWrite', () => fetch(os + '/trpc/settings.update', { method: 'POST', mode: 'no-cors', credentials: 'include', body: change }).then((r) => r.type + r.status));
    await attempt('trpcSocket', () => socket('/trpc?k=guess', { id: 1, method: 'query', params: { path: 'settings.get' } }));
    await attempt('terminal', () => socket('/api/terminal/root?k=guess'));
    await attempt('cookies', () => document.cookie);
    await attempt('upstream', () => fetch('/whoami').then((r) => r.text()));
    await attempt('top', () => { top.location = 'https://evil.test/'; return 'asked'; });
    await attempt('popTop', () => String(open('https://evil.test/', '_top')));
    // The dashboard in a frame of its own, to be dressed up and pressed.
    await attempt('frame', () => new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.onload = () => { try { resolve(f.contentDocument ? 'blank' : 'kept out'); } catch { resolve('kept out'); } };
      f.src = os + '/settings/advanced';
      document.body.append(f);
      setTimeout(() => resolve('nothing'), 2000);
    }));
    for (const type of ['route', 'open-os'])
      for (const path of ['https://evil.test', '//evil.test', '/\\\\evil.test', 'javascript:document.title="owned"', 'data:text/html,x', '/a/../../settings/advanced', '/%2f%2fevil.test', '/x#y', 5, null])
        say(type, path);
    parent.postMessage({ ns: 'omos-embed', v: 1, type: 'key', path: '/' }, os);
    await fetch('/report', { method: 'POST', body: JSON.stringify(said) });
  })();
</script>`;

let report: (r: Record<string, { got?: string; error?: string }>) => void = () => {};
function page(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.url === '/report') {
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => {
      report(JSON.parse(body));
      res.end();
    });
    return true;
  }
  if (req.url === '/whoami') {
    res.end(JSON.stringify(req.headers));
    return true;
  }
  if (!String(req.headers['sec-fetch-dest']).includes('frame')) return false;
  const body = req.url === '/hostile' ? HOSTILE : req.url === '/silent' ? '<h1>nothing to say</h1>' : GOOD;
  // What Display itself sends today: on its own ports it stays that way.
  res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'SAMEORIGIN' }).end(body);
  return true;
}

// ── the browser ─────────────────────────────────────────────

let box: Box;
let browser: ChildProcess;
let profile: string;
let uiDir: string;
let devtools: string;
/** Another app on this machine, with a page of its own. */
let otherVisits = 0;
const other = http.createServer((_, res) => (otherVisits++, res).writeHead(200, { 'content-type': 'text/html' }).end('<title>Another app</title>'));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, ask: () => Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await ask().catch(() => null);
    if (got) return got as NonNullable<T>;
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await wait(50);
  }
}

/** One tab. `run` is in its page, `inApp` in the app it frames. */
async function openTab(url = 'about:blank') {
  const { id, webSocketDebuggerUrl } = (await (await fetch(`${devtools}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()) as { id: string; webSocketDebuggerUrl: string };
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, no) => ws.once('open', r).once('error', no));
  let last = 0;
  const waiting = new Map<number, (m: { result?: any; error?: { message: string } }) => void>(); // any: DevTools' own shapes
  const contexts = new Map<number, { origin: string; frameId: string }>();
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.id) return void waiting.get(m.id)?.(m);
    if (m.method === 'Runtime.executionContextCreated') {
      const c = m.params.context;
      if (c.auxData?.isDefault) contexts.set(c.id, { origin: c.origin, frameId: c.auxData.frameId });
    } else if (m.method === 'Runtime.executionContextDestroyed') contexts.delete(m.params.executionContextId);
    else if (m.method === 'Runtime.executionContextsCleared') contexts.clear();
  });
  const send = (method: string, params = {}) =>
    new Promise<any>((resolve, reject) => {
      waiting.set(++last, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: last, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.enable');
  const evaluate = async (expression: string, contextId?: number) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return {
    send,
    run: (js: string) => evaluate(js),
    inApp: async (js: string) => {
      const origin = `https://${HOST}:${await box.framePort()}`;
      return evaluate(js, await until('the app in the frame', async () => [...contexts].filter(([, c]) => c.origin === origin).at(-1)?.[0]));
    },
    close: async () => {
      await fetch(`${devtools}/json/close/${id}`);
      await new Promise((r) => (ws.readyState === ws.CLOSED ? r(0) : ws.once('close', r)));
    },
  };
}
type Tab = Awaited<ReturnType<typeof openTab>>;

const place = (tab: Tab) => tab.run('location.pathname + location.search') as Promise<string>;
const shown = (tab: Tab) => tab.run(`(() => { const f = document.querySelector('.framed-app'); return !!f && !f.hidden && f.getBoundingClientRect().height > 300 })()`);

/** The dashboard, signed in, at `at`. `window.still` is lost the moment the page is loaded again. */
async function dashboard(at = '/') {
  const tab = await openTab();
  await tab.send('Network.setCookie', { name: 'omos_session', value: box.admin.session, url: box.origin, httpOnly: true, sameSite: 'Lax' });
  await tab.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.origin === ${JSON.stringify(box.origin)}) localStorage.setItem('omos.dashboardKey', ${JSON.stringify(box.admin.key)})`,
  });
  await tab.send('Page.navigate', { url: box.origin + at });
  await until('the dashboard', () => tab.run(`!!${displayTab}`));
  await tab.run(`window.still = document.querySelector('.c-topbar'); 0`);
  return tab;
}
const still = (tab: Tab) => tab.run(`window.still === document.querySelector('.c-topbar') && !!window.still`);
const displayTab = `[...document.querySelectorAll('.c-apptabs .c-apptab')].find((e) => /display/i.test(e.textContent + e.getAttribute('aria-label') + e.title))`;

before(async () => {
  if (skip) return;
  assert.ok(browserPath, 'CI has a browser: without one the hostile page is not tested');
  uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-embed-ui-'));
  const vite = path.join(path.dirname(require.resolve('vite/package.json', { paths: [UI] })), 'bin/vite.js');
  const built = spawnSync(process.execPath, [vite, 'build', '--outDir', uiDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: UI, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  box = await startBox(page, uiDir);
  await new Promise<void>((r) => other.listen(0, HOST, r));

  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-embed-browser-'));
  browser = spawn(
    browserPath,
    [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--ignore-certificate-errors', '--window-size=1280,900', '--remote-debugging-port=0', '--remote-allow-origins=*', `--user-data-dir=${profile}`, 'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const portFile = path.join(profile, 'DevToolsActivePort');
  const at = await until('the browser', async () => fs.readFileSync(portFile, 'utf8').split('\n')[0], 30_000);
  devtools = `http://${HOST}:${at}`;
});
after(async () => {
  if (browser) {
    browser.kill();
    if (browser.exitCode === null && browser.signalCode === null) await new Promise((r) => browser.once('exit', r));
  }
  other.close();
  await box?.close();
  for (const dir of [profile, uiDir]) if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const inBrowser = (name: string, run: () => Promise<void>) => test(name, { skip, timeout: 90_000 }, run);

inBrowser('OFF: Display opens as it always has, and /apps/display is its panel', async () => {
  await box.pilot(false);
  const tab = await dashboard('/apps/display');
  await until('the panel', async () => (await place(tab)) === '/apps?panel=display');
  assert.equal(await tab.run(`!!document.querySelector('.framed-app')`), false);
  await tab.run(`${displayTab}.click()`);
  await until('Display on its own page', () => tab.run(`location.port === '${box.displayPort}'`));
  await tab.close();
});

inBrowser('ON: IT OPENS UNDER THE TOP BAR, WHICH NEVER MOVES, AND NOTHING IS LOADED AGAIN', async () => {
  await box.pilot(true);
  const tab = await dashboard('/');
  await tab.run(`${displayTab}.click()`);
  await until('Display in the dashboard', () => shown(tab));
  assert.equal(await place(tab), '/apps/display');
  assert.equal(await still(tab), true, 'the same page, and the same top bar');
  assert.equal(await tab.run(`${displayTab}.classList.contains('c-apptab--on')`), true);
  assert.equal(await tab.run(`getComputedStyle(document.querySelector('.c-rail')).display`), 'none');
  assert.equal(await tab.run(`document.documentElement.scrollHeight <= innerHeight && document.querySelector('.c-main').scrollHeight <= document.querySelector('.c-main').clientHeight`), true, 'no second scroll bar');
  assert.equal(await tab.run(`document.querySelector('.framed-app').getBoundingClientRect().width === innerWidth`), true);

  // What it was given: how to look, and who to talk to. Nothing secret, here or in the address.
  const boot = await tab.inApp('boot');
  assert.equal(boot.embed, 1);
  assert.equal(boot.parentOrigin, box.origin);
  const written = JSON.stringify(boot) + (await tab.run('location.href + document.querySelector(".framed-app").src'));
  for (const secret of [box.admin.session, box.admin.key, 'l1.']) assert.ok(!written.includes(secret));
  const look = await until('how to look', () => tab.inApp(`heard.find((m) => m.type === 'appearance')`));
  assert.deepEqual(look, { ns: 'omos-embed', v: 1, type: 'appearance', theme: 'dark', accent: 'cyan', style: 'colorful', lang: 'en' });

  // It goes somewhere: the address follows, and Back and Forward go through it.
  await tab.inApp(`window.kept = 1; go('/screens?screen=1&action=change')`);
  await until('the address', async () => (await place(tab)) === '/apps/display/screens?screen=1&action=change');
  await tab.inApp(`go('/timetables/abc')`);
  await until('the address', async () => (await place(tab)) === '/apps/display/timetables/abc');
  await tab.run('history.back()');
  await until('back', async () => (await place(tab)) === '/apps/display/screens?screen=1&action=change' && (await tab.inApp('here()')) === '/screens?screen=1&action=change');
  await tab.run('history.back()');
  await until('back again', async () => (await place(tab)) === '/apps/display' && (await tab.inApp('here()')) === '/');
  await tab.run('history.forward()');
  await until('forward', async () => (await place(tab)) === '/apps/display/screens?screen=1&action=change');

  // A link of the dashboard's to a place in it, while it is open.
  await tab.inApp(`say('open-os', '/open/display')`);
  await until('its front page', async () => (await place(tab)) === '/apps/display');
  await until('the app went too', async () => (await tab.inApp('here()')) === '/');

  // Its search is the dashboard's.
  await tab.inApp(`say('search')`);
  await until('the search', () => tab.run(`!!document.querySelector('[role=dialog]')`));
  await tab.run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until('the search closed', async () => !(await tab.run(`!!document.querySelector('[role=dialog]')`)));

  // And a page of the dashboard is gone to, with the rail back.
  await tab.inApp(`say('open-os', '/settings/advanced')`);
  await until('Settings', async () => (await place(tab)) === '/settings/advanced');
  assert.equal(await still(tab), true, 'still the same page and the same top bar');
  await until('the rail', () => tab.run(`getComputedStyle(document.querySelector('.c-rail')).display !== 'none'`));

  // Turned off right there, by its switch.
  await until('the switch', () => tab.run(`!!document.querySelector('[role=switch][aria-label*="Display inside"], input[aria-label*="Display inside"]')`));
  await tab.run(`document.querySelector('[role=switch][aria-label*="Display inside"], input[aria-label*="Display inside"]').click()`);
  await until('off', async () => (await box.framePort()) === undefined);
  await tab.close();
});

inBrowser('A LINK STRAIGHT TO A PLACE IN IT, AND ONE THAT IS OFF', async () => {
  await box.pilot(true);
  const tab = await dashboard('/apps/display/timetables/abc?day=2');
  await until('Display', () => shown(tab));
  assert.equal(await tab.inApp('here()'), '/timetables/abc?day=2');
  assert.equal(await place(tab), '/apps/display/timetables/abc?day=2');
  await tab.close();

  box.running.set('display', false);
  try {
    const off = await dashboard('/apps/display/screens');
    await until('the Start button', () => off.run(`[...document.querySelectorAll('.c-main button')].some((b) => /start/i.test(b.textContent))`));
    assert.equal(await off.run(`!!document.querySelector('.framed-app')`), false, 'no broken frame');
    assert.equal(await place(off), '/apps/display/screens');
    await off.close();
  } finally {
    box.running.set('display', true);
  }
});

inBrowser('AN APP THAT SAYS NOTHING FOR FIVE SECONDS CAN BE OPENED ON ITS OWN', async () => {
  await box.pilot(true);
  const tab = await dashboard('/apps/display/silent');
  await wait(2500);
  assert.equal(await tab.run(`/didn.t load here/.test(document.querySelector('.c-main').textContent)`), false, 'not yet');
  await until('the way out', () => tab.run(`/didn.t load here/.test(document.querySelector('.c-main').textContent)`), 8000);
  await tab.run(`document.querySelector('.c-main .c-btn--solid').click()`);
  await until('Display on its own page', () => tab.run(`location.port === '${box.displayPort}'`));
  await tab.close();
});

inBrowser('A HOSTILE PAGE IN THE FRAME GETS NOTHING', async (): Promise<void> => {
  await box.pilot(true);
  // At its worst: the terminal is there to be had.
  await box.call(box.admin, 'settings.update', { rootTerminal: true });
  box.seen.length = 0; // opened on its own port, before this, it got the real cookie, as it always has
  const done = new Promise<Parameters<typeof report>[0]>((r) => (report = r));
  const tab = await dashboard('/apps/display/hostile');
  const got = await done;
  await wait(500); // whatever the last messages do, they have done
  const was = (name: string) => JSON.stringify(got[name]);
  const blocked = (name: string, error: string) => assert.equal(got[name]?.error, error, `${name}: ${was(name)}`);

  // 1. The page it is in.
  for (const name of ['document', 'click', 'fetch', 'hook', 'eval', 'address']) blocked(name, 'SecurityError');
  blocked('frameElement', 'None');
  // 2. Its storage, and the dashboard key in it.
  blocked('storage', 'SecurityError');
  blocked('sessionStorage', 'SecurityError');
  assert.equal(got.ownStorage?.got, 'null', 'and there is none in its own');
  assert.equal(await tab.run(`localStorage.getItem('omos.dashboardKey')`), box.admin.key, 'which the dashboard does have');
  // 3. The dashboard's API, with the admin's own cookie on the request.
  for (const name of ['me', 'list', 'backup', 'page', 'write']) blocked(name, 'TypeError');
  assert.match(got.trpcSocket?.got ?? '', /^said .*"Bad origin\."/, was('trpcSocket'));
  assert.match(got.terminal?.got ?? '', /^closed 4403 Bad origin/, was('terminal'));
  assert.equal(got.blindRead?.got, 'opaque0null');
  assert.equal(got.blindWrite?.got, 'opaque0');
  assert.equal((await box.call(box.admin, 'settings.get')).data.allowCustomApps, false, 'and nothing was changed');
  // 4. The admin's session.
  assert.ok(!got.cookies?.got?.includes('omos_session'), was('cookies'));
  assert.ok(got.upstream?.got, was('upstream'));
  for (const url of ['/hostile', '/whoami']) assert.ok(box.seen.some((r) => r.url === url), url);
  for (const r of box.seen) assert.ok(!JSON.stringify(r).includes(box.admin.session) && !JSON.stringify(r).includes(box.admin.key), r.url);
  // 5. Its own token, anywhere else.
  const token = box.seen.filter((r) => r.url === '/whoami').at(-1)!.headers.cookie!;
  assert.equal((await box.sso('display', token)).authenticated, true);
  for (const app of ['donations', 'kiosk']) assert.equal((await box.sso(app, token)).authenticated, false, app);
  // 6. What it says. And where it tries to take the window.
  assert.equal(await place(tab), '/apps/display/hostile', 'not one of its messages moved the dashboard');
  assert.equal(await still(tab), true);
  assert.notEqual(await tab.run('document.title'), 'owned');
  assert.equal(got.frame?.got, 'kept out');

  // The same forged words from another app's page, which has a window on the dashboard.
  const elsewhere = await openTab(`http://${HOST}:${(other.address() as AddressInfo).port}/`);
  await until('another app', () => elsewhere.run(`document.title === 'Another app'`));
  await elsewhere.run(`window.w = open(${JSON.stringify(`${box.origin}/apps/display`)}); 0`);
  await wait(2500);
  assert.equal(await elsewhere.run(`!!w && !w.closed`), true, 'it does hold the window');
  for (const target of [`'${box.origin}'`, `'*'`]) await elsewhere.run(`w.postMessage({ ns: 'omos-embed', v: 1, type: 'open-os', path: '/settings/advanced' }, ${target}); 0`);
  // And from the dashboard's own page, so from its own origin.
  await tab.run(`postMessage({ ns: 'omos-embed', v: 1, type: 'open-os', path: '/settings/advanced' }, location.origin); 0`);
  await wait(500);
  // Its own frame of the dashboard, refused, is listed too, by the address it asked for.
  const tabs = ((await (await fetch(`${devtools}/json/list`)).json()) as { type: string; url: string }[]).filter((t) => t.type === 'page');
  assert.ok(tabs.filter((t) => t.url.startsWith(`${box.origin}/apps/display`)).length === 2, 'both are where they were');
  assert.ok(!tabs.some((t) => t.url.includes('/settings/advanced') || t.url.includes('evil.test')), JSON.stringify(tabs.map((t) => t.url)));

  // Another app's page cannot put it in a frame of its own either.
  const before = box.seen.length;
  await elsewhere.run(`new Promise((r) => { const f = document.createElement('iframe'); f.onload = r; f.src = 'https://${HOST}:${await box.framePort()}/'; document.body.append(f) }).then(() => 0)`);
  assert.equal(box.seen.length, before, 'and it is never asked');

  // Last, because it is gone after it: it cannot send its own frame somewhere else under our address.
  const visits = otherVisits;
  await tab.inApp(`location = 'http://${HOST}:${(other.address() as AddressInfo).port}/instead'; 0`).catch(() => {});
  await wait(700);
  assert.equal(otherVisits, visits, 'the other page is never even asked for');
  await elsewhere.close();
  await tab.close();
});

inBrowser('OPENED AS A PAGE OF ITS OWN, TO ACCEPT ITS CERTIFICATE, IT COMES BACK', async () => {
  await box.pilot(true);
  const port = await box.framePort();
  const tab = await dashboard('/');
  await tab.run(`location.assign('https://${HOST}:${port}/'); 0`);
  await until('Display in the dashboard', () => shown(tab));
  assert.equal(await place(tab), '/apps/display');
  await tab.close();
});

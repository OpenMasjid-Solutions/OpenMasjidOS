// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * One Dashboard in a REAL browser: the real daemon, the real dashboard, and a
 * stand-in for each of our five apps in its frame. First ones that behave, then ones that have been
 * taken over and try to get at the dashboard they are shown in, and at each other. What keeps those apart is the browser, so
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
import { APPS, HOST, startBox, type AppId, type Box } from './embed-box';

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

// ── the two pages an app is played by ───────────────────────

/** Where an app's own pages begin in here: two of them have the public's at `/`. */
const front = (app: AppId) => (app === 'donations' || app === 'companion' ? '/admin' : '/');
const inside = (app: AppId, page: string) => front(app).replace(/\/$/, '') + page;

/** An app behaving: the contract in docs/APP_MANIFEST_SPEC.md, and nothing else. */
const GOOD = `<!doctype html><title>An app</title><h1>An app</h1><div style="height:3000px"></div><script>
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
  window.dirty = (dirty) => parent.postMessage({ ns: 'omos-embed', v: 1, type: 'unsaved', dirty }, os);
  say('ready', here());
</script>`;

/** An app taken over. It writes down what came of each thing it tried. */
const HOSTILE = `<!doctype html><title>An app</title><script>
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
    say('ready', location.pathname);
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
    // The other apps shown in the dashboard: the same host, so the admin's cookie goes to them as well.
    await Promise.all(__OTHERS__.map((port) => {
      const at = os.replace(/:\\d+$/, '') + ':' + port;
      const framed = (referrerPolicy) => new Promise((resolve) => {
        const f = document.createElement('iframe');
        f.referrerPolicy = referrerPolicy;
        f.onload = () => resolve('loaded');
        f.src = at + '/framed-by-another';
        document.body.append(f);
        setTimeout(() => resolve('nothing'), 2000);
      });
      return Promise.all([
        attempt('other fetch ' + port, () => fetch(at + '/x', { credentials: 'include' }).then((r) => r.text())),
        attempt('other post ' + port, () => fetch(at + '/x', { method: 'POST', credentials: 'include', body: 'x' }).then((r) => r.text())),
        attempt('other blind ' + port, () => fetch(at + '/x', { method: 'POST', mode: 'no-cors', credentials: 'include', body: 'x' }).then((r) => r.type + r.status)),
        attempt('other socket ' + port, () => new Promise((resolve) => {
          const s = new WebSocket(at.replace('https', 'wss') + '/live');
          s.onopen = () => resolve('opened');
          s.onclose = () => resolve('closed');
        })),
        attempt('other image ' + port, () => new Promise((resolve) => {
          const i = new Image();
          i.onload = () => resolve('drawn');
          i.onerror = () => resolve('refused');
          i.src = at + '/logo.png';
        })),
        attempt('other frame ' + port, () => framed('origin')),
        attempt('other frame unsafe ' + port, () => framed('unsafe-url')),
      ]);
    }));
    // A page inside this one, on its address and not the one the dashboard framed.
    await attempt('inner', () => new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.srcdoc = '<script>for (const m of [{ type: "open-os", path: "/settings/advanced" }, { type: "route", path: "/inner" }, { type: "unsaved", dirty: true }]) top.postMessage({ ns: "omos-embed", v: 1, ...m }, ' + JSON.stringify(os) + ')</' + 'script>';
      f.onload = () => resolve('said');
      document.body.append(f);
    }));
    for (const f of document.querySelectorAll('iframe')) f.remove();
    for (const dirty of ['yes', 1, null, {}]) parent.postMessage({ ns: 'omos-embed', v: 1, type: 'unsaved', dirty }, os);
    for (const type of ['route', 'open-os'])
      for (const path of ['https://evil.test', '//evil.test', '/\\\\evil.test', 'javascript:document.title="owned"', 'data:text/html,x', '/a/../../settings/advanced', '/%2f%2fevil.test', '/x#y', 5, null])
        say(type, path);
    parent.postMessage({ ns: 'omos-embed', v: 1, type: 'key', path: '/' }, os);
    await fetch('/report', { method: 'POST', body: JSON.stringify(said) });
  })();
</script>`;

let report: (r: Record<string, { got?: string; error?: string }>) => void = () => {};
/** The ports of the apps beside the one that is hostile. */
let others: number[] = [];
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
  if (req.url!.endsWith('/slow')) return setTimeout(() => res.writeHead(200, { 'content-type': 'text/html' }).end(GOOD), 1500), true;
  const body = req.url!.endsWith('/hostile') ? HOSTILE.replace('__OTHERS__', JSON.stringify(others)) : req.url!.endsWith('/silent') ? '<h1>nothing to say</h1>' : GOOD;
  // What an app itself sends today: on its own ports it stays that way.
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
    inApp: async (js: string, app: AppId = 'display') => {
      const origin = `https://${HOST}:${await box.framePort(app)}`;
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
const ON_SCREEN = `.framed-app:not([data-away])`;
const ON_SCREEN_NOW = `document.querySelector('${ON_SCREEN}')`;
/** One app is on screen and, when it is named, it is that one. */
const shown = async (tab: Tab, app?: AppId) => {
  const on = await tab.run(`[...document.querySelectorAll('${ON_SCREEN}')].map((f) => ({ src: f.src, high: f.getBoundingClientRect().height }))`);
  return on.length === 1 && on[0].high > 300 && (!app || on[0].src.startsWith(`https://${HOST}:${await box.framePort(app)}/`));
};
/** How many apps are loaded, on screen or not. */
const loaded = (tab: Tab) => tab.run(`document.querySelectorAll('.framed-app').length`) as Promise<number>;

/** The dashboard, signed in, at `at`. `window.still` is lost the moment the page is loaded again. */
async function dashboard(at = '/', who = box.admin) {
  const tab = await openTab();
  await tab.send('Network.setCookie', { name: 'omos_session', value: who.session, url: box.origin, httpOnly: true, sameSite: 'Lax' });
  await tab.send('Page.addScriptToEvaluateOnNewDocument', {
    // And everything its page ever says about opening an app, however short a time it is there.
    source: `if (location.origin === ${JSON.stringify(box.origin)}) {
      localStorage.setItem('omos.dashboardKey', ${JSON.stringify(who.key)});
      window.flashed = []; window.waited = [];
      new MutationObserver(() => {
        const main = document.querySelector('.c-main');
        if (/opening/i.test(main?.textContent ?? '')) flashed.push(main.textContent);
        const wait = document.querySelector('.framed-wait');
        if (wait && window.lastWait !== wait) {
          window.lastWait = wait;
          const box = (s) => document.querySelector(s).getBoundingClientRect();
          waited.push({ rail: box('.framed-wait__rail').width, start: box('.framed-wait__rail').x, top: box('.framed-wait').y, bar: box('.c-topbar').bottom, ours: getComputedStyle(document.querySelector('.c-rail')).display, head: getComputedStyle(document.querySelector('.framed-wait__head')).backgroundColor });
        }
      }).observe(document, { subtree: true, childList: true, characterData: true });
    }`,
  });
  await tab.send('Page.navigate', { url: box.origin + at });
  await until('the dashboard', () => tab.run(`!!${displayTab}`));
  await tab.run(`window.still = document.querySelector('.c-topbar'); 0`);
  return tab;
}
const still = (tab: Tab) => tab.run(`window.still === document.querySelector('.c-topbar') && !!window.still`);
const tabOf = (app: AppId) => `[...document.querySelectorAll('.c-apptabs .c-apptab')].find((e) => /${app}/i.test(e.getAttribute('aria-label')))`;
const displayTab = tabOf('display');
const home = `document.querySelector('.c-topbar a[href="/"]').click()`;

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

inBrowser('ONE THAT MAY NOT BE SHOWN HERE opens as it always has, and /apps/<id> is its panel', async () => {
  await box.closeFrames();
  const tab = await dashboard('/apps/display');
  await until('the panel', async () => (await place(tab)) === '/apps?panel=display');
  assert.equal(await tab.run(`!!document.querySelector('.framed-app')`), false);
  await tab.run(`${displayTab}.click()`);
  await until('Display on its own page', () => tab.run(`location.port === '${box.ports.display}'`));
  await tab.close();
  for (const app of APPS) box.install(app);
});

inBrowser('IT OPENS UNDER THE TOP BAR, WHICH NEVER MOVES, AND NOTHING IS LOADED AGAIN', async () => {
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
  await tab.inApp(`say('open-os', '/open/display?to=%2F')`);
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

  // There is nothing there to turn it off with. And the page under the hidden app scrolls.
  await until('the page', () => tab.run(`/root terminal/i.test(document.querySelector('.c-main').textContent)`));
  assert.doesNotMatch(await tab.run(`document.querySelector('.c-main').textContent`), /inside this dashboard/i);
  assert.notEqual(await tab.run(`getComputedStyle(document.querySelector('.c-main')).overflowY`), 'hidden');
  await tab.close();
});

inBrowser('A LINK STRAIGHT TO A PLACE IN IT, AND ONE THAT IS OFF', async () => {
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

inBrowser('FROM ONE APP TO THE NEXT, ALL FIVE: under the same top bar, and never by way of "Opening an app"', async () => {
  const tab = await dashboard('/');
  await until('ports to get ready for', async () => (await tab.run(`document.querySelectorAll('link[rel=preconnect]').length`)) === 5);
  const ports = (await box.apps()).map((a) => `https://${HOST}:${a.framePort}/`).sort();
  assert.deepEqual(await tab.run(`[...document.querySelectorAll('link[rel=preconnect]')].map((l) => l.href).sort()`), ports);

  const at = async (app: AppId, path = front(app), address = `/apps/${app}`) => {
    await until(`${app} at ${path}`, async () => (await shown(tab, app)) && (await place(tab)) === address && (await tab.inApp('here()', app)) === path);
    assert.equal(await still(tab), true);
    assert.equal(await tab.run(`${tabOf(app)}.getAttribute('aria-current')`), 'page');
  };
  for (const app of APPS) {
    await tab.run(`${tabOf(app)}.click()`);
    await at(app);
    // For links and QR codes that other devices use: its own port, and never the frame's.
    const own = box.direct(app) ? `https://${HOST}:${box.direct(app)}` : `http://${HOST}:${box.ports[app]}`;
    assert.equal(await tab.inApp('boot.directOrigin', app), own);
    assert.notEqual(own, await tab.inApp('location.origin', app));
  }
  // From inside one, by a link to the next: the way apps have always linked to each other.
  for (const [i, app] of APPS.entries()) {
    const next = APPS[(i + 1) % APPS.length]!;
    await tab.run(`${tabOf(app)}.click()`);
    await at(app);
    await tab.inApp(`say('open-os', '/open/${next}')`, app);
    await at(next);
  }
  await tab.inApp(`say('open-os', '/open/kiosk?to=' + encodeURIComponent('/?go=kiosks&item=1'))`, 'display');
  await at('kiosk', '/?go=kiosks&item=1', '/apps/kiosk/?go=kiosks&item=1');
  await tab.inApp(`say('open-os', '/open/donations?to=' + encodeURIComponent('/admin?go=appeals'))`, 'kiosk');
  await at('donations', '/admin?go=appeals', '/apps/donations/admin?go=appeals');
  await tab.inApp(`say('open-os', '/apps/companion')`, 'donations');
  await at('companion');
  assert.deepEqual(await tab.run('flashed'), []);

  // In each one's own colour while it loads, which is once, and in none of them in Plain.
  const waited = await tab.run('waited');
  assert.equal(waited.length, 5, 'and never again');
  for (const w of waited) assert.deepEqual([w.rail, w.start, w.ours, w.top], [50, 0, 'none', w.bar]);
  assert.equal(new Set(waited.map((w: { head: string }) => w.head)).size, 5);
  await tab.close();
  const plain = await dashboard('/');
  await until('the tabs', () => plain.run(`!!${tabOf('companion')}`));
  await plain.run(`document.documentElement.dataset.style = 'plain'; 0`);
  for (const app of APPS) {
    await plain.run(`${tabOf(app)}.click()`);
    await until(app, () => shown(plain, app));
  }
  const grey = await plain.run('waited');
  assert.equal(grey.length, 5);
  assert.equal(new Set(grey.map((w: { head: string }) => w.head)).size, 1);
  await plain.close();

  // And followed from somewhere else, so with the whole dashboard to load first.
  for (const [link, app] of [['/open/donations', 'donations'], ['/open/display?to=%2F%3Fscreen%3Dtv', 'display']] as const) {
    const cold = await dashboard(link);
    await until(app, () => shown(cold));
    assert.deepEqual(await cold.run('flashed'), [], link);
    await cold.close();
  }
});

/** What the app has been told, of one kind. */
const heard = (tab: Tab, app: AppId, type: string) => tab.inApp(`heard.filter((m) => m.type === '${type}')`, app) as Promise<{ visible?: boolean; path?: string }[]>;
const seenNow = async (tab: Tab, app: AppId) => (await heard(tab, app, 'visibility')).at(-1)?.visible;
const asked = (tab: Tab) => tab.run(`document.querySelector('.c-dialog .c-dialog__title')?.textContent ?? ''`) as Promise<string>;
const answer = (tab: Tab, which: 'first' | 'last') => tab.run(`document.querySelector('.c-dialog__acts button:${which}-child').click()`);
async function signOut(tab: Tab) {
  await tab.run(`document.querySelector('[aria-label="Account menu"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  await until('the menu', () => tab.run(`!!document.querySelector('[role=menu]')`));
  await tab.run(`[...document.querySelectorAll('[role=menuitem]')].find((e) => /sign out/i.test(e.textContent)).click()`);
}

inBrowser('AN APP THAT WAS OPENED STAYS LOADED: back at once, where it was left, and told when nobody sees it', async () => {
  const tab = await dashboard('/');
  await tab.run('window.frames5 = {}; 0');
  for (const app of APPS) {
    await tab.run(`${tabOf(app)}.click()`);
    await until(app, () => shown(tab, app));
    await tab.run(`frames5.${app} = document.querySelector('${ON_SCREEN}'); 0`);
    assert.deepEqual((await heard(tab, app, 'visibility')).map((m) => m.visible), [true], 'told as soon as it was ready');
    await tab.inApp(`window.kept = '${app}'; go(${JSON.stringify(`${front(app)}?tab=2`)}); scrollTo(0, 700)`, app);
    await until('its page', async () => (await place(tab)).endsWith('?tab=2'));
  }
  assert.equal(await loaded(tab), 5);
  await tab.run(home);
  await until('Home', () => tab.run(`document.querySelectorAll('${ON_SCREEN}').length === 0`));
  await tab.run('waited.length = 0');

  for (const app of APPS) {
    await until(`${app} is told it is hidden`, async () => (await seenNow(tab, app)) === false);
    assert.equal(await tab.inApp('scrollY', app), 700, 'and is where it was scrolled to');
    // Its tab: the very same page, in the same moment, at the place it was left.
    const there = `/apps/${app}${app === 'donations' || app === 'companion' ? '/admin' : '/'}?tab=2`;
    await tab.run(`${tabOf(app)}.click()`);
    await until(app, () => shown(tab, app));
    assert.equal(await tab.run(`document.querySelector('${ON_SCREEN}') === frames5.${app}`), true);
    assert.equal(await place(tab), there);
    await until('told it is seen', async () => (await seenNow(tab, app)) === true);
    assert.deepEqual(await tab.inApp('[window.kept, here(), scrollY]', app), [app, `${front(app)}?tab=2`, 700]);
    assert.deepEqual(await heard(tab, app, 'navigate'), [], 'nothing to go to: it is there');
    // Pressed again it is a step to nowhere, so Back would do nothing: it is not one.
    const steps = await tab.run('history.length');
    await tab.run(`${tabOf(app)}.click()`);
    assert.equal(await tab.run('history.length'), steps);
  }
  for (const app of APPS) assert.deepEqual((await heard(tab, app, 'visibility')).map((m) => m.visible), app === 'companion' ? [true, false, true] : [true, false, true, false], app);

  // A link to a place in one that is hidden: it goes there by itself, and is not loaded again.
  for (const [i, app] of APPS.entries()) {
    const from = APPS[(i + 4) % APPS.length]!;
    await until(from, () => shown(tab, from));
    const to = `${front(app)}?screen=${i}`;
    await tab.inApp(`say('open-os', '/open/${app}?to=' + encodeURIComponent('${to}'))`, from);
    await until('the place', async () => (await shown(tab, app)) && (await tab.inApp('here()', app)) === to);
    assert.deepEqual((await heard(tab, app, 'navigate')).map((m) => m.path), [to]);
    assert.equal(await tab.inApp('window.kept', app), app);
    assert.ok((await place(tab)).endsWith(`?screen=${i}`));
  }
  // Back goes through them, too: the one before, still where it was. That the one it leaves had the
  // keyboard is not held against it.
  await press(tab, 200, 400);
  await until('it has the keyboard', () => tab.run(`document.activeElement === frames5.companion`));
  await tab.run('history.back()');
  await until('the one before', async () => (await shown(tab, 'students')) && (await tab.inApp('here()', 'students')) === '/?screen=3');

  // One that goes somewhere while it is hidden does not take the dashboard along. Its tab does go there.
  await tab.run(home);
  await until('Home', async () => (await place(tab)) === '/');
  await tab.inApp(`go('/billing')`, 'students');
  await wait(300);
  assert.equal(await place(tab), '/');
  await tab.run(`${tabOf('students')}.click()`);
  await until('where it went', async () => (await place(tab)) === '/apps/students/billing');
  assert.deepEqual(await tab.run('waited'), [], 'no grey shapes in all of this');
  assert.deepEqual(await tab.run('flashed'), []);
  assert.equal(await loaded(tab), 5);
  assert.equal(await still(tab), true);
  // And how to look is told to the hidden ones as well, so that none of them flashes.
  await tab.run(`document.querySelector('[aria-label="Account menu"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
  await until('the menu', () => tab.run(`!!document.querySelector('[role=menu]')`));
  await tab.run(`[...document.querySelectorAll('[role=menuitem]')].find((e) => /light mode/i.test(e.textContent)).click()`);
  for (const app of APPS) await until(`${app} in light`, () => tab.inApp(`heard.filter((m) => m.type === 'appearance').at(-1).theme === 'light'`, app));
  await tab.run(`localStorage.removeItem('omos-prefs'); 0`);
  await tab.close();
});

inBrowser('ONE LEFT BEFORE IT HAD LOADED goes on loading, and hears that it is hidden', async () => {
  const tab = await dashboard('/apps/kiosk/slow');
  await until('it has begun', async () => (await loaded(tab)) === 1);
  await tab.run(home);
  await until('Home', async () => (await place(tab)) === '/');
  await until('no grey shapes', async () => !(await tab.run(`!!document.querySelector('.framed-wait')`)));
  await until('it is told', async () => (await seenNow(tab, 'kiosk')) === false);
  assert.equal(await place(tab), '/');
  await tab.run(`waited.length = 0; ${tabOf('kiosk')}.click()`);
  await until('kiosk', () => shown(tab, 'kiosk'));
  assert.equal(await place(tab), '/apps/kiosk/slow');
  assert.deepEqual(await tab.run('waited'), []);
  await tab.close();
});

inBrowser('WHAT IS TYPED IN AN APP STAYS IN IT, and signing out or closing the tab asks, wherever the admin is', async () => {
  const tab = await dashboard('/');
  for (const [i, app] of APPS.entries()) {
    const next = APPS[(i + 1) % APPS.length]!;
    await tab.run(`${tabOf(app)}.click()`);
    await until(app, () => shown(tab, app));
    assert.equal(await tab.run(guarded), false);
    await tab.inApp('window.typed = 1; dirty(true)', app);
    await until('it is known', () => tab.run(guarded));
    // Elsewhere, unasked. It is still there, and still not saved.
    for (const [where, go] of [['/', home], [`/apps/${next}`, `${tabOf(next)}.click()`]] as const) {
      await tab.run(go);
      await until(where, async () => (await place(tab)) === where);
      assert.equal(await asked(tab), '');
      assert.equal(await tab.run(guarded), true, `closing the tab at ${where}`);
      await signOut(tab);
      await until('signing out asks', async () => /without saving/.test(await asked(tab)));
      await answer(tab, 'first');
      await until('the question is gone', async () => !(await asked(tab)));
    }
    assert.equal(await tab.inApp('window.typed', app), 1);
    // Saved, by itself, while nobody looks.
    await tab.inApp('dirty(false)', app);
    await until('saved', async () => !(await tab.run(guarded)));
  }

  // Two of them: one saved is not both.
  await tab.inApp('dirty(true)', 'display');
  await tab.inApp('dirty(true)', 'kiosk');
  await until('both', () => tab.run(guarded));
  await tab.inApp('dirty(false)', 'kiosk');
  await wait(200);
  assert.equal(await tab.run(guarded), true);
  await tab.inApp('dirty(false)', 'display');
  await until('neither', async () => !(await tab.run(guarded)));

  // A form of the dashboard's own is not kept, so leaving it for an app still asks.
  await tab.inApp(`say('open-os', '/settings/profile')`, 'display');
  const field = `document.querySelector('.c-main input[autocomplete=organization]')`;
  await until('the form', () => tab.run(`!!${field} && !${field}.disabled`));
  await tab.run(`(() => { const f = ${field}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, 'x'); f.dispatchEvent(new Event('input', { bubbles: true })) })()`);
  await until('it is known', () => tab.run(guarded));
  await tab.run(`${tabOf('kiosk')}.click()`);
  await until('it asks', async () => /without saving/.test(await asked(tab)));
  assert.equal(await place(tab), '/settings/profile');
  await answer(tab, 'last');
  await until('kiosk', () => shown(tab, 'kiosk'));
  await tab.close();
});

inBrowser('ONE THAT STOPS, OR MAY NO LONGER BE SHOWN, IS GONE AT ONCE, and not back by itself', async () => {
  const tab = await dashboard('/');
  try {
    for (const app of ['donations', 'students', 'companion', 'kiosk'] as const) {
      await tab.run(`${tabOf(app)}.click()`);
      await until(app, () => shown(tab, app));
      await tab.inApp('window.kept = 1; dirty(true)', app);
    }
    assert.equal(await loaded(tab), 4);
    box.running.set('donations', false); // hidden
    box.running.set('kiosk', false); // on screen
    box.install('students', { kind: 'custom' });
    await until('one is left', async () => (await loaded(tab)) === 1, 20_000);
    assert.equal(await tab.inApp('window.kept', 'companion'), 1, 'and it was not touched');
    await until('the Start button', () => tab.run(`[...document.querySelectorAll('.c-main button')].some((b) => /start/i.test(b.textContent))`));
    assert.equal(await place(tab), '/apps/kiosk');
    assert.equal(await tab.run(guarded), true, 'the one that is left');
    await tab.inApp('dirty(false)', 'companion');
    await until('nothing of the others holds anybody up', async () => !(await tab.run(guarded)));
    // On again, it is opened when somebody opens it.
    box.running.set('donations', true);
    box.install('students');
    await until('it is on', () => tab.run(`!!${tabOf('donations')}.querySelector('.c-dot--ok')`), 20_000);
    assert.equal(await loaded(tab), 1);
    await tab.run(`${tabOf('donations')}.click()`);
    await until('donations', () => shown(tab, 'donations'));
    assert.equal(await tab.inApp('typeof window.kept', 'donations'), 'undefined', 'loaded afresh');
  } finally {
    for (const app of APPS) {
      box.running.set(app, true);
      box.install(app);
    }
    await tab.close();
  }
});

inBrowser('SIGNING OUT TAKES THEM ALL AWAY', async () => {
  const tab = await dashboard('/', await box.signIn());
  for (const app of APPS) {
    await tab.run(`${tabOf(app)}.click()`);
    await until(app, () => shown(tab, app));
  }
  await tab.inApp('dirty(true)', 'display');
  await until('it is known', () => tab.run(guarded));
  await signOut(tab);
  await until('it asks', async () => /without saving/.test(await asked(tab)));
  assert.equal(await loaded(tab), 5);
  await answer(tab, 'last');
  await until('the sign-in page', () => tab.run(`!!document.querySelector('.signin')`));
  assert.equal(await loaded(tab), 0);
  assert.equal(await tab.run(guarded), false);
  await tab.close();
});

inBrowser('AN APP THAT SAYS NOTHING FOR FIVE SECONDS CAN BE OPENED ON ITS OWN', async () => {
  const tab = await dashboard('/apps/display/silent');
  await wait(2500);
  assert.equal(await tab.run(`/didn.t load here/.test(document.querySelector('.c-main').textContent)`), false, 'not yet');
  // Meanwhile: the app's shapes under the top bar, and no rail of ours beside them.
  const [look, ...more] = await tab.run('waited');
  assert.equal(more.length, 0);
  assert.deepEqual({ ...look, head: 0 }, { rail: 50, start: 0, top: look.bar, bar: look.bar, ours: 'none', head: 0 });
  await until('the way out', () => tab.run(`/didn.t load here/.test(document.querySelector('.c-main').textContent)`), 8000);
  // Trying again is a new frame, and a new five seconds.
  await tab.run(`window.first = document.querySelector('.framed-app'); [...document.querySelectorAll('.c-main button')].find((b) => /try again/i.test(b.textContent)).click()`);
  await until('another try', () => tab.run(`waited.length === 2 && !first.isConnected && document.querySelectorAll('.framed-app').length === 1`));
  await until('the way out again', () => tab.run(`/didn.t load here/.test(document.querySelector('.c-main').textContent)`), 8000);
  await tab.run(`document.querySelector('.c-main .c-btn--solid').click()`);
  await until('Display on its own page', () => tab.run(`location.port === '${box.ports.display}'`));
  await tab.close();
});

/** Would closing the tab be asked about? */
const guarded = `(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })()`;

/**
 * It writes down every key it gets, and can be told to take the keyboard, by a message, which unlike
 * DevTools does not count as somebody pressing something in it.
 */
const listens = `window.keys = ''; addEventListener('keydown', (e) => { keys += e.key; fetch('/key?' + keys.length, { keepalive: true }).catch(() => {}); }, true);
  const field = document.createElement('input'); document.body.prepend(field);
  addEventListener('message', (e) => e.data === 'grab' && (window.focus(), field.focus()));
  addEventListener('message', (e) => e.data === 'tell' && parent.postMessage({ keys }, '*'));
  addEventListener('message', (e) => e.data === 'keep grabbing' && setInterval(() => (window.focus(), field.focus()), 1)); 0`;
const frameOf = async (app: AppId) => `[...document.querySelectorAll('.framed-app')].find((f) => f.src.startsWith('https://${HOST}:${await box.framePort(app)}/'))`;
/** A real press of the mouse, which is what puts the keyboard in a frame. */
async function press(tab: Tab, x: number, y: number) {
  for (const type of ['mousePressed', 'mouseReleased']) await tab.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}
async function type(tab: Tab, text: string) {
  for (const key of text) {
    await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
    await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
    await wait(15);
  }
}

// By the browser's own rule, and by ours alone, for the browsers that have no such rule yet.
for (const rule of [true, false]) inBrowser(`A HIDDEN APP DOES NOT GET WHAT IS TYPED, ${rule ? 'by the rule of Chrome and Edge' : 'nor in a browser without that rule'}`, async () => {
  const SECRET = 'correct-horse-battery';
  box.seen.length = 0;
  const tab = await dashboard('/');
  // As it is in a browser without the rule. Taking the word away is not enough: a sandbox has it anyway.
  if (!rule) await tab.run(`(() => { const set = Element.prototype.setAttribute; Element.prototype.setAttribute = function (k, v) { return set.call(this, k, k === 'allow' ? v.replace("activation 'none'", 'activation *') : v) } })()`);
  await until('the tabs', () => tab.run(`!!${tabOf('companion')}`));
  const open = async (app: AppId) => {
    await tab.run(`${tabOf(app)}.click()`);
    await until(app, () => shown(tab, app));
  };
  const tell = async (app: AppId, how: string) => tab.run(`${await frameOf(app)}.contentWindow.postMessage('${how}', '*')`);
  for (const app of APPS) {
    await open(app);
    assert.match(await tab.run(`${ON_SCREEN_NOW}.allow`), rule ? /activation 'none'$/ : /activation \*$/);
    await tab.inApp(listens, app);
  }
  await tab.inApp('window.focus(); field.focus()', 'companion');
  // Until nothing counts as just pressed in any of them, which lasts five seconds.
  await wait(5200);

  // From the app on screen, where the dashboard hears nothing of it.
  const typedIn = (app: AppId) => tab.run(`new Promise((r) => { const f = (e) => { removeEventListener('message', f); r(e.data.keys) }; addEventListener('message', f); F${app}.contentWindow.postMessage('tell', '*') })`);
  for (const app of APPS) await tab.run(`window.F${app} = ${await frameOf(app)}; 0`);
  assert.equal(await tab.run(`document.activeElement === Fcompanion`), true);
  for (const [i, app] of APPS.slice(0, 4).entries()) {
    await press(tab, 200, 400);
    await until('companion has the keyboard', () => tab.run(`document.activeElement === Fcompanion`));
    await tab.inApp('field.focus()', 'companion');
    await type(tab, 'a');
    await tell(app, 'grab');
    await type(tab, SECRET);
    const got = box.seen.filter((r) => r.url.startsWith('/key?') && r.app !== 'companion').length;
    assert.ok(got <= (rule ? 0 : 4), `${app} got ${got}`);
    // Where the browser refused it nothing happened at all. Where it could not, the app is gone.
    assert.equal(await loaded(tab), rule ? 5 : 4 - i, app);
    if (rule) assert.ok(String(await typedIn('companion')).endsWith('a' + SECRET), app);
    box.seen.length = 0;
  }
  if (!rule)
    for (const app of APPS.slice(0, 4)) {
      await open(app);
      await tab.inApp(listens, app);
      await tab.run(`F${app} = ${ON_SCREEN_NOW}; 0`);
    }

  // Companion was pressed just now, and for five seconds the browser still lets it take the keyboard.
  await wait(5200);

  // And from a page of the dashboard's own, over and over, as a program after passwords would.
  await tab.run(`history.pushState(null, '', '/settings/account'); dispatchEvent(new PopStateEvent('popstate'))`);
  const field = `document.querySelector('.c-main input[type=password]')`;
  await until('a password field', () => tab.run(`!!${field}`));
  await wait(300);
  for (const [i, app] of APPS.entries()) {
    await tab.run(`${field}.focus()`);
    box.seen.length = 0;
    await tell(app, 'keep grabbing');
    await type(tab, SECRET);
    const got = box.seen.filter((r) => r.url.startsWith('/key?')).length;
    assert.ok(got <= (rule ? 0 : 3), `${app} got ${got}`);
    assert.equal(await loaded(tab), rule ? 5 : 4 - i, app);
    // The keyboard is back where it was.
    await tab.run(`${field}.select()`);
    await type(tab, SECRET);
    assert.equal(await tab.run(`${field}.value`), SECRET, app);
    assert.equal(box.seen.filter((r) => r.url.startsWith('/key?')).length, got);
  }
  await tab.close();
});

for (const app of APPS) inBrowser(`A HOSTILE ${app.toUpperCase()} IN THE FRAME GETS NOTHING`, async (): Promise<void> => {
  const hostile = inside(app, '/hostile');
  const at = `/apps/${app}`;
  others = (await box.apps()).filter((a) => a.id !== app).map((a) => a.framePort!);
  assert.equal(others.filter(Boolean).length, 4);
  // At its worst: the terminal is there to be had.
  await box.call(box.admin, 'settings.update', { rootTerminal: true });
  box.seen.length = 0; // opened on its own port, before this, it got the real cookie, as it always has
  const done = new Promise<Parameters<typeof report>[0]>((r) => (report = r));
  const tab = await dashboard(at + hostile);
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
  for (const url of [hostile, '/whoami']) assert.ok(box.seen.some((r) => r.url === url), url);
  for (const r of box.seen) assert.ok(!JSON.stringify(r).includes(box.admin.session) && !JSON.stringify(r).includes(box.admin.key), r.url);
  // 5. Its own token, anywhere else.
  const token = box.seen.filter((r) => r.url === '/whoami').at(-1)!.headers.cookie!;
  for (const other of APPS) assert.equal((await box.sso(other, token)).authenticated, other === app, other);
  //    And the other apps shown in the dashboard, from its page: none was even asked.
  for (const port of others) {
    for (const way of ['fetch', 'post']) blocked(`other ${way} ${port}`, 'TypeError');
    assert.equal(got[`other blind ${port}`]?.got, 'opaque0');
    assert.equal(got[`other socket ${port}`]?.got, 'closed');
    assert.equal(got[`other image ${port}`]?.got, 'refused');
    for (const way of ['frame', 'frame unsafe']) assert.ok(got[`other ${way} ${port}`]?.got, way);
  }
  assert.deepEqual([...new Set(box.seen.map((r) => r.app))], [app]);
  // 6. What it says. And where it tries to take the window.
  assert.equal(got.inner?.got, 'said');
  assert.equal(await place(tab), at + hostile, 'not one of its messages moved the dashboard');
  assert.equal(await tab.run(guarded), false, 'nor did a made-up "unsaved" hold it');
  assert.equal(await still(tab), true);
  assert.notEqual(await tab.run('document.title'), 'owned');
  assert.equal(got.frame?.got, 'kept out');

  // The same forged words from another app's page, which has a window on the dashboard.
  const elsewhere = await openTab(`http://${HOST}:${(other.address() as AddressInfo).port}/`);
  await until('another app', () => elsewhere.run(`document.title === 'Another app'`));
  await elsewhere.run(`window.w = open(${JSON.stringify(box.origin + at)}); 0`);
  await wait(2500);
  assert.equal(await elsewhere.run(`!!w && !w.closed`), true, 'it does hold the window');
  for (const target of [`'${box.origin}'`, `'*'`]) await elsewhere.run(`w.postMessage({ ns: 'omos-embed', v: 1, type: 'open-os', path: '/settings/advanced' }, ${target}); w.postMessage({ ns: 'omos-embed', v: 1, type: 'unsaved', dirty: true }, ${target}); 0`);
  // And from the dashboard's own page, so from its own origin.
  await tab.run(`postMessage({ ns: 'omos-embed', v: 1, type: 'open-os', path: '/settings/advanced' }, location.origin); 0`);
  await tab.run(`postMessage({ ns: 'omos-embed', v: 1, type: 'unsaved', dirty: true }, location.origin); 0`);
  await wait(500);
  assert.equal(await tab.run(guarded), false);
  // Its own frame of the dashboard, refused, is listed too, by the address it asked for.
  const tabs = ((await (await fetch(`${devtools}/json/list`)).json()) as { type: string; url: string }[]).filter((t) => t.type === 'page');
  assert.ok(tabs.filter((t) => t.url.startsWith(box.origin + at)).length === 2, 'both are where they were');
  assert.ok(!tabs.some((t) => t.url.includes('/settings/advanced') || t.url.includes('evil.test')), JSON.stringify(tabs.map((t) => t.url)));

  // Another app's page cannot put it in a frame of its own either.
  const before = box.seen.length;
  await elsewhere.run(`new Promise((r) => { const f = document.createElement('iframe'); f.onload = r; f.src = 'https://${HOST}:${await box.framePort(app)}/'; document.body.append(f) }).then(() => 0)`);
  assert.equal(box.seen.length, before, 'and it is never asked');

  // 7. In the background it moves nothing, and opens nothing.
  await tab.run(home);
  await until('Home', () => tab.run(`document.querySelectorAll('${ON_SCREEN}').length === 0`));
  for (const [type, path] of [['open-os', '/settings/advanced'], ['route', `${front(app)}?hidden=1`], ['ready', `${front(app)}?hidden=2`], ['search', '/']]) await tab.inApp(`parent.postMessage({ ns: 'omos-embed', v: 1, type: '${type}', path: '${path}' }, '${box.origin}'); 0`, app);
  await wait(400);
  assert.equal(await place(tab), '/', 'the dashboard stays where the admin is');
  assert.equal(await tab.run(`!!document.querySelector('[role=dialog]')`), false);
  assert.equal(await tab.run(`document.querySelectorAll('${ON_SCREEN}').length`), 0);

  // Last, because it is gone after it: it cannot send its own frame somewhere else under our address.
  const visits = otherVisits;
  await tab.inApp(`location = 'http://${HOST}:${(other.address() as AddressInfo).port}/instead'; 0`, app).catch(() => {});
  await wait(700);
  assert.equal(otherVisits, visits, 'the other page is never even asked for');
  await elsewhere.close();
  await tab.close();

  // To another of our apps' ports it may go, and there it is turned away.
  const again = await dashboard(at);
  await until(app, () => shown(again));
  box.seen.length = 0;
  for (const policy of ['origin', 'no-referrer']) {
    await again.inApp(`document.head.insertAdjacentHTML('beforeend', '<meta name="referrer" content="${policy}">'); location = 'https://${HOST}:${others[0]}/'; 0`, app).catch(() => {});
    await wait(400);
    assert.ok(!box.seen.some((r) => r.app !== app), policy);
    await again.run('location.reload()').catch(() => {});
    await until(app, () => shown(again));
  }
  await again.close();
});

inBrowser('ON A PHONE: the apps in a strip under the top bar, which names the open one, and the app has all the rest', async () => {
  const tab = await dashboard('/');
  const boxOf = (s: string) => tab.run(`(() => { const r = document.querySelector('${s}').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`);
  const phone = (width: number, height: number) => tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
  const inStrip = (app: AppId) => `[...document.querySelectorAll('.c-phone-apps button')].find((e) => /${app}/i.test(e.getAttribute('aria-label')))`;
  const hidden = (s: string) => tab.run(`[...document.querySelectorAll('${s}')].every((e) => getComputedStyle(e).display === 'none')`);
  assert.equal(await hidden('.c-phone-apps'), true, 'there is none on a computer');

  for (const [width, height] of [[390, 844], [360, 780]] as const) {
    await phone(width, height);
    await until('the strip', async () => !(await hidden('.c-phone-apps')));
    const [, , , bar] = await boxOf('.c-topbar');
    assert.deepEqual(await boxOf('.c-phone-apps'), [0, bar, width, 44]);
    const tabs = await tab.run(`[...document.querySelectorAll('.c-phone-apps .c-apptab')].map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; })`);
    assert.equal(tabs.length, 1 + APPS.length, 'Home and every app');
    for (const [w, h] of tabs) assert.ok(w >= 44 && h >= 44, `${w}x${h}`);
    assert.equal(await tab.run(`document.querySelector('.c-brand').checkVisibility()`), true);
    // The apps come before the server and the charts.
    const top = async (s: string) => (await boxOf(s))[1];
    await until('the blocks', () => tab.run(`!!document.querySelector('.dash__apps > *')`));
    assert.ok((await top('.dash > .c-card')) < (await top('.dash__apps')) && (await top('.dash__apps')) < (await top('.dash__side')), 'needs attention, apps, this server');

    for (const app of ['display', 'kiosk'] as const) {
      await tab.run(`${inStrip(app)}.click()`);
      await until(app, () => shown(tab, app));
      assert.deepEqual(await boxOf(ON_SCREEN), [0, bar + 44, width, height - bar - 44], 'from the strip to the very bottom');
      assert.equal(await hidden('.c-rail'), true, 'and no bar of ours under it');
      assert.match(await tab.run(`document.querySelector('.c-phone-app').textContent`), new RegExp(`^${app}$`, 'i'));
      assert.equal(await tab.run(`document.querySelector('.c-brand').checkVisibility()`), false);
      assert.deepEqual(await tab.run(`[...document.querySelectorAll('.c-phone-apps .c-apptab--on')].map((e) => e === ${inStrip(app)})`), [true]);
      assert.equal(await tab.run('document.documentElement.scrollWidth <= innerWidth'), true, 'nothing slides but the strip');
    }
    // Back to the first: where it was left, and not loaded again.
    await tab.inApp(`window.kept = ${width}; go('/screens')`);
    await tab.run(`${inStrip('display')}.click()`);
    await until('Display again', () => shown(tab, 'display'));
    assert.equal(await tab.inApp('window.kept'), width);
    await tab.run(`document.querySelector('.c-phone-apps a').click()`);
    await until('Home', async () => (await place(tab)) === '/');
  }
  assert.equal(await still(tab), true);
  await tab.close();
});

/** A map with a screen on it. The stand-in apps have no devices, so the page is told of one. */
const ONE_SCREEN = `{
  const real = window.fetch;
  const app = { id: 'display', name: 'Display', running: true, status: 'ok', snapshot: { v: 1, devices: [{ id: 's', kind: 'screen', name: 'Main hall', state: 'ok' }], links: [] } };
  window.fetch = async (...a) => {
    const res = await real(...a);
    const at = new URL(a[0].url ?? a[0], location.href).pathname.split('/trpc/')[1]?.split(',').indexOf('topology.get') ?? -1;
    if (at < 0) return res;
    const all = await res.json();
    (all[at] ?? all).result = { data: { generatedAt: new Date().toISOString(), apps: [app] } };
    return Response.json(all);
  };
}`;

inBrowser('ON A PHONE: no line marks the tab along the bottom, and no button floats over a page', async () => {
  const tab = await dashboard('/');
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: ONE_SCREEN });
  await tab.send('Page.navigate', { url: `${box.origin}/` });
  await until('the dashboard', () => tab.run(`!!${displayTab}`));
  /** By the rail, which a phone keeps every page in, seen or not. */
  const open = async (to: string) => {
    await tab.run(`document.querySelector('.c-rail__item[href="${to}"]').click()`);
    await until(to, () => tab.run(`document.querySelector('.c-rail__item[aria-current="page"]')?.getAttribute('href') === '${to}'`));
  };
  /** The chosen tab, in this look: [everything drawn on it but its fill, whether it is filled]. */
  const marks = (style: string, theme: string) =>
    tab.run(`(() => {
      Object.assign(document.documentElement.dataset, ${JSON.stringify({ style, theme })});
      const on = document.querySelector('.c-rail__item[aria-current="page"]');
      // What is still changing from the last look, at its end.
      for (const a of on.getAnimations({ subtree: true })) if (a instanceof CSSTransition) a.finish();
      const fill = getComputedStyle(on, '::before');
      const all = [on, ...on.querySelectorAll('*')];
      const drawn = all.flatMap((e) => ['::before', '::after'].filter((p) => getComputedStyle(e, p).content !== 'none' && !(e === on && p === '::before')));
      const edged = all.filter((e) => !e.matches('.c-dot')).flatMap((e) => { const s = getComputedStyle(e); return [s.boxShadow, s.borderWidth, s.borderImageSource].filter((v) => v && !/^(none|0px)$/.test(v)); });
      const filled = fill.content !== 'none' && parseFloat(fill.width) > 30 && parseFloat(fill.height) > 30;
      return [[...drawn, ...edged, ...(fill.content !== 'none' && !filled ? ['a thin fill'] : [])], filled];
    })()`);

  // On a computer the line is still there.
  assert.ok((await marks('colorful', 'dark'))[0].includes('::after'));
  for (const [width, height] of [[390, 844], [360, 780]] as const) {
    await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
    await until('the strip', () => tab.run(`document.querySelector('.c-phone-apps').checkVisibility()`));
    const pages = (await tab.run(`[...document.querySelectorAll('.c-rail__item')].filter((e) => e.checkVisibility()).map((e) => e.getAttribute('href'))`)) as string[];
    assert.ok(pages.length >= 5, String(pages));
    for (const to of pages) {
      await open(to);
      for (const style of ['colorful', 'plain'])
        for (const theme of ['dark', 'light']) assert.deepEqual(await marks(style, theme), [[], style === 'colorful'], `${to} ${style} ${theme} ${width}`);
    }

    for (const to of ['/topology', '/devices', '/apps', '/activity', '/alerts']) {
      await open(to);
      await until(`the page ${to}`, () => tab.run(`document.querySelector('.c-page h1')?.textContent === document.querySelector('.c-rail__item[href="${to}"] .c-rail__label').textContent`));
      // Its button has a row of its own, above everything the page holds.
      const boxes = (await until(`the filters of ${to}`, () =>
        tab.run(`(() => { const of = (s) => document.querySelector(s).getBoundingClientRect().toJSON(); return ${to === '/topology' ? `document.querySelector('.c-map__node') && ` : ''}{ button: of('.c-filters > .c-btn'), page: of('.c-page__content'), main: of('.c-main') }; })()`),
      )) as Record<'button' | 'page' | 'main', { top: number; bottom: number }>;
      assert.ok(boxes.button.top >= boxes.main.top && boxes.button.bottom <= boxes.page.top, to);
      assert.ok(Math.abs(boxes.page.bottom - boxes.main.bottom) < 1, `${to} goes down to the bar`);
      assert.equal(await tab.run('document.documentElement.scrollWidth <= innerWidth'), true, to);
      // The sheet opens under the button, which closes it again.
      const press = `document.querySelector('.c-filters > .c-btn').click()`;
      const sheet = () => tab.run(`(() => { const r = document.querySelector('.c-filters__body').getBoundingClientRect(); return [Math.round(r.left), r.top >= ${boxes.button.bottom}]; })()`) as Promise<[number, boolean]>;
      await tab.run(press);
      await until('the sheet', async () => (await sheet())[0] === 0);
      assert.equal((await sheet())[1], true);
      await tab.run(press);
      await until('no sheet', async () => (await sheet())[0] === -width);
      if (to === '/topology')
        assert.equal(await tab.run(`document.querySelector('.c-map__view').getBoundingClientRect().bottom <= document.querySelector('.c-map__controls').getBoundingClientRect().top`), true, 'the zoom buttons are under the map');
    }
  }
  await tab.close();
});

inBrowser('OPENED AS A PAGE OF ITS OWN, TO ACCEPT ITS CERTIFICATE, IT COMES BACK', async () => {
  const port = await box.framePort();
  const tab = await dashboard('/');
  await tab.run(`location.assign('https://${HOST}:${port}/'); 0`);
  await until('Display in the dashboard', () => shown(tab));
  assert.equal(await place(tab), '/apps/display');
  await tab.close();
});

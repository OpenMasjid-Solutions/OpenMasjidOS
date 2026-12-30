// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Links to a place inside an app (`/open/<app>?to=…`). A link may only choose a place in the
 * app it names: never another host, another app, or a scheme. The dashboard and the server
 * each check, so the two copies of the rule are held together here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire(__filename);
const core = req('../src/apps/paths') as typeof import('../src/apps/paths');
const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const ui = req(path.join(UI, 'lib', 'app-url.ts')) as typeof import('../../ui/src/lib/app-url');
const links = req(path.join(UI, 'topology', 'links.ts')) as typeof import('../../ui/src/topology/links');

/** Every kind of place the apps publish. */
const GOOD = [
  '/',
  '/?screen=tv-main',
  '/?screen=tv-main&open=change',
  '/?source=cam%20one&open=show',
  '/?page=settings&section=advanced',
  '/?go=kiosks&item=k1&open=flash',
  '/?go=settings/school/wording&open=family:12',
  '/admin?go=donations/large-gifts',
  '/admin/times?focus=contact',
  '/admin/',
  '/?q=a..b',
];

const BAD = [
  '',
  'screen=1',
  'https://example.org/',
  'javascript:alert(1)',
  '//example.org',
  '/\\example.org',
  '/a//example.org',
  '/?next=https://example.org', // an address whole in a query has to be encoded
  '/#/settings',
  '/?a=1#omos=x',
  '/..',
  '/../donations/',
  '/a/../../donations',
  '/./x',
  '/.env',
  '/%2e%2e/donations',
  '/%2E./x',
  '/a%2f..%2fdonations',
  '/%5cexample.org',
  '/a b',
  '/?a=1 2',
  '/?a=\n1',
  '/\r\nset-cookie: a=1',
  '/?a=\u0000',
  '/?name=مسجد', // must arrive encoded: this goes in a header
  `/?a=${'x'.repeat(2050)}`,
];

test('A LINK CAN ONLY CHOOSE A PLACE INSIDE THE APP IT NAMES', () => {
  for (const to of GOOD) assert.equal(core.isAppTarget(to), true, `refused ${JSON.stringify(to)}`);
  for (const to of BAD) assert.equal(core.isAppTarget(to), false, `accepted ${JSON.stringify(to)}`);
});

test("the dashboard's copy of the rule is the server's", () => {
  const rule = (fn: (to: string) => boolean) => fn.toString().replace(/\s+/g, '');
  assert.equal(rule(ui.isAppTarget), rule(core.isAppTarget));
});

test('whatever a good link is put after, the browser ends up inside that app', () => {
  for (const to of GOOD) {
    for (const base of ['http://10.0.0.31:8085', 'https://apps.example.org/display']) {
      const at = new URL(base + to);
      assert.equal(at.origin, new URL(base).origin, to);
      assert.ok(at.pathname.startsWith(new URL(base).pathname), to);
      assert.equal(at.hash, '', to);
    }
  }
});

test('A LINK OPENS ONLY AN APP THAT IS HERE, ON, AND HAS A PAGE, and otherwise says which it is', () => {
  const app = { running: true, openPort: 8085 };
  for (const to of GOOD) assert.equal(ui.openStep(app, to, false), 'go', to);
  for (const remote of [false, true]) {
    for (const to of BAD) assert.equal(ui.openStep(app, to, remote), 'bad-place', JSON.stringify(to));
    assert.equal(ui.openStep(undefined, '/', remote), 'missing');
    assert.equal(ui.openStep({ running: false, openPort: null }, '/', remote), 'off', 'an app that is off has no port, and is not one without a page');
    assert.equal(ui.openStep({ running: true, openPort: null }, '/', remote), 'no-page');
  }
});

test('FROM OUTSIDE A LINK OPENS NO APP UNTIL SOMEBODY PRESSES THE BUTTON', () => {
  // Opening one there signs the browser in to it, on the address every app shares: a page of one
  // app that sent the admin to `/open/<another>` could then act in that one as the admin.
  for (const to of GOOD) assert.equal(ui.openStep({ running: true, openPort: 8085 }, to, true), 'ask', to);
  const page = fs.readFileSync(path.join(UI, 'routes', 'OpenApp.tsx'), 'utf8');
  assert.match(page, /openStep\(app, to, isRemoteSession\(\)\)/, 'the page has to say where it is being used from');
  const byItself = page.replaceAll('onClick={() => void go()}', '');
  assert.equal(byItself.match(/\bgo\(\)/g)?.length, 2, 'go() is called from buttons, and once from the effect');
  assert.match(byItself, /if \(step === 'go' && .*\n.*\n\s*void go\(\);/, 'which never does it for "ask"');
});

test('EVERY DEVICE HAS THE PLACE IN ITS APP that was agreed with Display and Kiosk', () => {
  const at = (kind: string, open?: 'change' | 'show' | 'flash', parentId?: string) =>
    links.deviceTarget({ id: 'x1', kind, parentId } as Parameters<typeof links.deviceTarget>[0], open);
  assert.equal(at('screen'), '/?screen=x1');
  assert.equal(at('screen', 'change'), '/?screen=x1&open=change');
  assert.equal(at('camera'), '/?source=x1');
  assert.equal(at('encoder', 'show'), '/?source=x1&open=show');
  assert.equal(at('timetable'), '/?timetable=x1');
  assert.equal(at('kiosk'), '/?go=kiosks&item=x1');
  assert.equal(at('kiosk', 'flash'), '/?go=kiosks&item=x1&open=flash');
  assert.equal(at('reader', undefined, 'k1'), '/?go=kiosks&item=k1', "a reader goes to its kiosk's card");
  assert.equal(at('reader'), '/?go=kiosks');
  assert.equal(links.ADD_SOURCE, '/?page=media&open=add');
  assert.equal(links.PAIR_KIOSK, '/?go=kiosks&open=pair');
  // An id is text from an app: none may break a link or steer it anywhere else.
  for (const id of ['a&open=flash', '#x', '//example.org', '\\', 'مسجد '.repeat(25), '\ud800', '../..', 'a\r\nb', '{{x}}']) {
    const to = links.deviceTarget({ id, kind: 'screen', parentId: undefined });
    assert.ok(core.isAppTarget(to), JSON.stringify(id));
    assert.deepEqual([...new URL(to, 'http://x').searchParams.keys()], ['screen'], JSON.stringify(id));
  }
});

test('a long path of names is checked at once', () => {
  const started = performance.now();
  core.isAppTarget('/' + 'a/'.repeat(500) + '!');
  core.isAppTarget('/' + 'a'.repeat(1000) + '!');
  assert.ok(performance.now() - started < 100);
});

/** Every file of the dashboard, with its text. */
const sources = fs
  .readdirSync(UI, { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => [f, fs.readFileSync(path.join(UI, f), 'utf8')] as const);

test("EVERY APP OPENS IN THE SAME TAB: only a link to somebody else's site opens another", () => {
  let outside = 0;
  for (const [file, src] of sources) {
    assert.doesNotMatch(src, /window\.open\(/, file);
    for (const [, href] of src.matchAll(/href=("[^"]*"|\{[^}]*\})\s+target="_blank"/g)) {
      // Two are not written out: this project on GitHub, and Discord's page for adding the bot.
      assert.match(href!, /^"https:\/\/|^\{(sysInfo\.data\.sourceUrl|inviteUrl|sourceUrl \?\? 'https:\/\/github\.com\/.*')\}$/, `${file}: ${href}`);
      outside++;
    }
  }
  const all = sources.reduce((n, [, src]) => n + (src.match(/_blank/g)?.length ?? 0), 0);
  assert.equal(all, outside, 'every one was looked at');
});

test('AN APP THAT IS STOPPED IS OPENED AT THE PAGE THAT CAN START IT, never at its dead port', () => {
  const src = fs.readFileSync(path.join(UI, 'lib', 'apps.ts'), 'utf8');
  assert.match(src, /if \(!app\.running\) navigate\(openingPage\('app', app\.id, to\)\);/);
  assert.equal(ui.openingPage('app', 'display'), '/app/display');
  assert.equal(ui.openingPage('app', 'display', '/?screen=tv&open=change'), '/app/display?to=%2F%3Fscreen%3Dtv%26open%3Dchange');
  for (const to of GOOD) assert.equal(new URL(ui.openingPage('open', 'x', to), 'http://d').searchParams.get('to') ?? '/', to);
});

test('THE PAGE OF A STOPPED APP STARTS IT ONLY WHEN THE BUTTON IS PRESSED', () => {
  const page = fs.readFileSync(path.join(UI, 'routes', 'OpenApp.tsx'), 'utf8');
  assert.equal(page.match(/\bturnOn\(/g)?.length, 2, 'written once, and called once');
  assert.match(page, /onClick=\{\(\) => void turnOn\(\)\}/, 'from the button');
  assert.equal(page.match(/start\.mutate/g)?.length, 1);
  assert.match(page, /!app!\.review && \(\s*<Button/, 'one held after a restore is not started from here');
  // On goes to /open, which from outside still asks first; off comes here. The place goes along.
  assert.match(page, /startPage !== \(step === 'off'\)\)\s*return <Navigate to=\{openingPage\(startPage \? 'open' : 'app', id, to\)\} replace \/>/);
  assert.match(page, /if \(step === 'go' && !startPage/, 'and this page never opens an app by itself');
});

test("A STOPPED APP'S PAGE BELONGS TO ITS TAB, and not to Home", () => {
  const tabs = fs.readFileSync(path.join(UI, 'console', 'shell', 'AppTabs.tsx'), 'utf8');
  assert.match(tabs, /const stopped = useMatch\('\/app\/:id'\)\?\.params\.id;/);
  assert.match(tabs, /const here = stopped \?\? apps\.find\(\(a\) => a\.id === inside && isFramed\(a\)\)\?\.id;/, 'and one shown in the dashboard to its own');
  assert.match(tabs, /here && !order\.includes\(here\) \? \[here\]/, 'one that is off has no tab otherwise, unless it is pinned');
  assert.match(tabs, /app\.id === here && 'c-apptab--on'/);
  assert.match(tabs, /aria-current=\{app\.id === here \? 'page' : undefined\}/);
  assert.match(tabs, /rest\.some\(\(a\) => a\.id === here\) && 'c-apptab--on'/, 'or to "More apps", when its tab is in there');
  assert.match(fs.readFileSync(path.join(UI, 'console', 'shell', 'TopBar.tsx'), 'utf8'), /<NavLink to="\/" end /);
});

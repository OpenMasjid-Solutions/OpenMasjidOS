// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The console shell: which app tabs show and how they move, and the rules in its source that
 *  break without a type error. Here because the UI has no test runner. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire(__filename);
const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const { TAB_W, fitTabs, keepShown, laterHalf, lostContact, moveTab, tabOrder } = req(path.join(UI, 'console', 'shell', 'tabs.ts')) as typeof import('../../ui/src/console/shell/tabs');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');

const app = (id: string, running = true) => ({ id, running });

test('the tabs are the pinned apps, or every app while nothing is pinned, A STOPPED ONE TOO', () => {
  const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => app(id, id !== 'b'));
  assert.deepEqual(tabOrder(seven, []), ['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'what does not fit goes behind "More apps"');
  assert.deepEqual(tabOrder(seven, ['g', 'b']), ['g', 'b'], 'a pinned app that is off keeps its tab');
  assert.deepEqual(tabOrder(seven, ['gone']), ['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'a pin left by a removed app is not a pin');
  assert.deepEqual(tabOrder([], []), []);
  const tabs = read('console', 'shell', 'AppTabs.tsx');
  assert.match(tabs, /filter\(\(a\) => !a\.managed\)/, 'but none the platform drives');
  // Grey for one that is off. One Docker could not be asked about is not called off.
  assert.match(tabs, /app\.running \? 'c-dot--ok' : !app\.unread && 'c-dot--off'/);
  assert.match(tabs, /onClick=\{\(\) => launchApp\(app, navigate\)\}/, 'which takes a stopped one to /app/<id>');
});

test('moving a tab keeps every other pin, one that is not installed just now included', () => {
  assert.deepEqual(moveTab(['a', 'gone', 'b', 'c'], 'a', 'b', true), ['gone', 'b', 'a', 'c']);
  assert.deepEqual(moveTab(['a', 'b', 'c'], 'c', 'a', false), ['c', 'a', 'b']);
  const order = ['a', 'b'];
  assert.equal(moveTab(order, 'a', 'b', false), order, 'nothing moved, so nothing is saved');
  assert.equal(moveTab(order, 'a', 'a', true), order);
  assert.equal(moveTab(order, 'x', 'a', true), order);
  assert.equal(moveTab(order, 'a', 'x', true), order);
});

test('THE FIRST PIN CLEARS NO TAB AWAY, whether it was showing already or not', () => {
  const apps = ['a', 'b', 'c'].map((id) => app(id));
  const change = (before: string[], after: string[]) => keepShown({ pinned: before, order: tabOrder(apps, before) }, after);
  assert.deepEqual(change([], ['b']), ['a', 'b', 'c'], 'one of the default tabs, in its place');
  assert.deepEqual(change([], ['off']), ['a', 'b', 'c', 'off']);
  assert.deepEqual(change(['gone'], ['gone', 'off']), ['a', 'b', 'c', 'gone', 'off'], 'a removed app was the only pin');
  for (const [before, after] of [[['a'], ['a', 'off']], [['a', 'b'], ['b']], [['a'], []], [[], ['c', 'a', 'b']]]) {
    assert.equal(change(before, after), after, `${before} to ${after}: what was asked for, as it is`);
  }
  const same = ['gone'];
  assert.equal(keepShown({ pinned: same, order: ['a', 'b', 'c'] }, same), same, 'an app came back: nobody pinned anything');
  assert.match(read('console', 'shell', 'AppTabs.tsx'), /const pins = keepShown\(last\.current, pinnedApps\);/);
});

test('LOST CONTACT IS NO ANSWER AT ALL, not an error the server sent', () => {
  const poll = (fetchStatus: string, error: Parameters<typeof lostContact>[0]['error'] = null) => lostContact({ fetchStatus, error });
  assert.equal(poll('idle'), false);
  assert.equal(poll('fetching'), false, 'slow is not lost');
  assert.equal(poll('idle', { data: { code: 'INTERNAL_SERVER_ERROR' } }), false, 'the server answered');
  assert.equal(poll('idle', {}), true, 'no connection, or the page a proxy sends in its place');
  assert.equal(poll('fetching', { data: null }), true, 'still lost while it tries again');
  assert.equal(poll('paused'), true, 'the browser is offline: the poll waits, and never fails');
  const shell = read('console', 'shell', 'ConsoleShell.tsx');
  assert.match(shell, /apps\.list\.useQuery\(undefined, \{ refetchInterval: \d+ \}\);\n\s+const lost = lostContact\(poll\);/, 'it has to go on trying');
});

test('an app that is let go past the last tab trades places with the next one behind "More apps"', () => {
  let order = ['a', 'b', 'c', 'd', 'e'];
  const out: string[] = [];
  for (let i = 0; i < 3; i++) {
    order = moveTab(order, order[1], order[4], true); // Two places in the bar.
    out.push(order[1]);
  }
  assert.deepEqual(out, ['c', 'd', 'e'], 'every hidden app can be brought out');
  assert.match(read('console', 'shell', 'AppTabs.tsx'), /onward && i === shown\.length - 1 \? tabs\[tabs\.length - 1\]/);
});

test('a dragged tab goes to the side the pointer is on, in the reading direction', () => {
  const tab = { left: 100, width: 44 };
  assert.deepEqual([110, 135].map((x) => laterHalf(x, tab, false)), [false, true]);
  assert.deepEqual([110, 135].map((x) => laterHalf(x, tab, true)), [true, false]);
});

test('AT NO WIDTH DO THE TABS RUN PAST THEIR ROOM, OR THE MASJID’S NAME TOUCH THEM OR THE TRAY', () => {
  for (let count = 0; count <= 20; count++) {
    for (let bar = 900; bar <= 2600; bar += 7) {
      const [lead, tray] = [260, 430];
      const room = bar - lead - tray;
      const fit = fitTabs(count, { bar, lead, room });
      const drawn = (fit.shown + (fit.shown < count ? 1 : 0)) * TAB_W;
      assert.ok(fit.shown <= count && drawn <= room, `${count} apps at ${bar}: ${drawn} in ${room}`);
      if (fit.shown < count) assert.ok(drawn + TAB_W > room, `${count} apps at ${bar}: another one fits`);
      const { start, width } = fit.name;
      if (!width) {
        assert.ok(room - drawn - 32 < 80, `${count} apps at ${bar}: there is room for the name`);
        continue;
      }
      assert.ok(width >= 80, `${count} apps at ${bar}: a few letters say nothing`);
      assert.ok(start >= lead + drawn + 16 && start + width <= bar - tray - 16, `${count} apps at ${bar}`);
      if (bar >= 1200 && count <= 5) assert.equal(start + width / 2, bar / 2, `${count} apps at ${bar}: in the middle`);
      if (bar < 1200) assert.equal(start, lead + drawn + 16, `${count} apps at ${bar}: all of what is free`);
    }
  }
});

test('THE BAR SAYS OPENMASJID ONCE, and nothing at all in the middle until the masjid has a name', () => {
  const [bar, tabs] = [read('console', 'shell', 'TopBar.tsx'), read('console', 'shell', 'AppTabs.tsx')];
  const header = bar.slice(bar.indexOf('<header'), bar.indexOf('</header>'));
  assert.equal(header.match(/OpenMasjid/g)?.length, 1);
  assert.match(header, /<Link to="\/" className="c-brand">\s*<MasjidMark size=\{22\} \/>\s*OpenMasjidOS\s*<\/Link>/);
  assert.match(read('console', 'shell', 'shell.css'), /\.c-brand > span \{ flex: none;/, 'a narrow phone takes the word away, never the mark');
  assert.match(header, /<NavLink to="\/" end [\s\S]*?<House [^>]*\/>\s*\{t\('console\.shell\.home'\)\}/, 'lit on the home page, and only there');
  assert.match(tabs, /const masjid = trpc\.settings\.get\.useQuery\(\)\.data\?\.masjid\.name\.trim\(\);/);
  assert.match(tabs, /\{masjid && fit\.name\.width > 0 && \(\s*<span className="c-masjid" style=\{\{ insetInlineStart: fit\.name\.start, inlineSize: fit\.name\.width \}\}>\s*<bdi>\{masjid\}<\/bdi>/);
  assert.doesNotMatch(tabs, /'OpenMasjid|>\s*OpenMasjid/);
});

test('signing out forgets the dashboard key before anything else is told', () => {
  const src = read('console', 'shell', 'TopBar.tsx');
  assert.match(src, /auth\.logout\.useMutation\(\{\s*onSettled: \(\) => \{\s*clearCsrf\(\);\s*onSignedOut\(\);/);
});

test('SIGNING OUT WITH SOMETHING UNSAVED ASKS FIRST, and with nothing unsaved it does not', () => {
  const src = read('console', 'shell', 'TopBar.tsx');
  assert.match(src, /icon=\{LogOut\} onSelect=\{\(\) => \(anyUnsaved\(\) \? setAsking\(true\) : logout\.mutate\(\)\)\}/);
  assert.match(src, /<Confirm\s+open=\{asking\}[\s\S]*?signOutTitle[\s\S]*?onConfirm=\{\(\) => logout\.mutate\(\)\}/);
  assert.equal(src.split('logout.mutate').length, 3, 'no other way to sign out');
  // Settings, Files' editor and the webhook in Alerts say so through their SaveBar, which console-shared.test.ts holds to it.
  for (const f of [['components', 'FileViewer.tsx'], ['routes', 'settings', 'NotificationsPanel.tsx']]) assert.match(read(...f), /<SaveBar\s+dirty=\{/);
  assert.match(read('routes', 'StoreCustom.tsx'), /typed \? markUnsaved\(\) : undefined/);
});

test('the windows belong to the sign-in, and nothing in the shell is drawn over them', () => {
  const src = read('console', 'shell', 'ConsoleShell.tsx');
  const [open, grid, windows, close] = ['<WindowsProvider>', "<div className={cn('c-shell',", '<WindowManager />', '</WindowsProvider>'].map((s) => src.indexOf(s));
  assert.ok(open > 0 && open < grid && grid < windows && windows < close);
  // `isolation` keeps the shell's own stacking to itself, so a window at 110 is above all of it.
  assert.match(read('console', 'shell', 'shell.css'), /\.c-shell \{[^}]*isolation: isolate/);
  assert.match(src, /<AppearanceSync \/>/);
  assert.match(read('Root.tsx'), /<ConsoleShell onSignedOut=\{reload\}>/);
  assert.match(read('console', 'shell', 'TopBar.tsx'), /onSelect=\{\(\) => restore\(w\.id\)\}/, 'a minimised window must have a way back');
});

test('a new page opens at its top with the focus in it', () => {
  const src = read('console', 'shell', 'ConsoleShell.tsx');
  const change = /if \(lastPath\.current === pathname\) return;([\s\S]*?)\}, \[pathname/.exec(src)?.[1] ?? '';
  assert.match(change, /main\.current\?\.scrollTo\(0, 0\)/);
  assert.match(change, /main\.current\?\.focus\(/);
});

test('THE FIRST SCREEN IS NEVER BLANK, and nothing has to be sat through', () => {
  // The page itself holds the name, for as long as the dashboard's code takes to arrive (a
  // phone on a slow line); the dashboard then shows the same until it knows who is signed in.
  const html = fs.readFileSync(path.join(UI, '..', 'index.html'), 'utf8');
  assert.match(html, /<div id="root"><div class="c-boot"><b>OpenMasjidOS<\/b><\/div><\/div>/);
  const root = read('Root.tsx');
  assert.match(root, /if \(me\.isLoading\) return <Loading \/>;/);
  assert.match(root, /<div className="c-boot" role="status">\s*<b>OpenMasjidOS<\/b>/);
  assert.doesNotMatch(read('styles', 'console.css').match(/\.c-boot[^}]*\}/g)!.join(), /animation|transition/);
});

test('the updates panel says so when either check could not be made', () => {
  const src = read('console', 'shell', 'UpdatesPanel.tsx');
  assert.match(src, /isError: appsUnsure \} = trpc\.apps\.updates/);
  assert.match(src, /coreUnsure = core\.isError \|\| data\?\.latest === null;/);
  assert.match(src, /\(coreUnsure \|\| appsUnsure\) && \(\s*<Notice/);
});

test('the app list is polled by the shell, which every page relies on', () => {
  assert.match(read('console', 'shell', 'AppTabs.tsx'), /apps\.list\.useQuery\(undefined, \{ refetchInterval: 8000 \}\)/);
});

test('every page in the rail has a route', () => {
  const root = read('Root.tsx');
  const pages = [...read('console', 'shell', 'pages.ts').matchAll(/\{ to: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(pages, ['/', '/topology', '/devices', '/apps', '/store', '/files', '/settings', '/activity', '/alerts']);
  for (const to of pages) assert.ok(root.includes(`<Route path="${to}" `), to);
});

test("AN APP'S SEARCH HANDS OVER TO THIS ONE: /?search=1&q=… opens it with the words, and leaves the address clean", () => {
  const { handedSearch } = req(path.join(UI, 'lib', 'search.ts')) as typeof import('../../ui/src/lib/search');
  assert.deepEqual(handedSearch('?search=1&q=main%20hall'), { words: 'main hall', rest: '' });
  assert.deepEqual(handedSearch('?search=1'), { words: '', rest: '' });
  assert.deepEqual(handedSearch('?a=b&search=1&q=x'), { words: 'x', rest: '?a=b' });
  assert.equal(handedSearch('?search=1&q=' + 'x'.repeat(5000))!.words.length, 200);
  for (const none of ['', '?q=x', '?search=0&q=x', '?search=']) assert.equal(handedSearch(none), null, none);
  const src = read('console', 'shell', 'Search.tsx');
  assert.match(src, /pathname === '\/' \? handedSearch\(query\) : null/);
  assert.match(src, /window\.history\.replaceState\(/);
  assert.match(src, /useState\(start\)/);
});

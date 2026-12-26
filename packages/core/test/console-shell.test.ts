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
const { TAB_W, fitTabs, moveTab, tabOrder } = req(path.join(UI, 'console', 'shell', 'tabs.ts')) as typeof import('../../ui/src/console/shell/tabs');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');

const app = (id: string, running = true) => ({ id, running });

test('the tabs are the pinned apps, or the first five running ones while nothing is pinned', () => {
  const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => app(id, id !== 'b'));
  assert.deepEqual(tabOrder(seven, []), ['a', 'c', 'd', 'e', 'f']);
  assert.deepEqual(tabOrder(seven, ['g', 'b']), ['g', 'b'], 'a pinned app that is off keeps its tab');
  assert.deepEqual(tabOrder(seven, ['gone']), ['a', 'c', 'd', 'e', 'f'], 'a pin left by a removed app is not a pin');
  assert.deepEqual(tabOrder([], []), []);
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

test('AT NO WIDTH DO THE TABS RUN PAST THEIR ROOM OR UNDER THE WORDMARK', () => {
  for (let count = 0; count <= 20; count++) {
    for (let bar = 900; bar <= 2600; bar += 7) {
      const [lead, tray, wordmark] = [380, 230, 77];
      const room = bar - lead - tray;
      const fit = fitTabs(count, { bar, lead, room, wordmark });
      const drawn = (fit.shown + (fit.shown < count ? 1 : 0)) * TAB_W;
      assert.ok(fit.shown <= count && drawn <= room, `${count} apps at ${bar}: ${drawn} in ${room}`);
      if (fit.shown < count) assert.ok(drawn + TAB_W > room, `${count} apps at ${bar}: another one fits`);
      if (fit.wordmark) assert.ok(lead + drawn < (bar - wordmark) / 2 && bar - tray > (bar + wordmark) / 2, `${count} apps at ${bar}`);
      else assert.ok(count > 0 || bar < 1000, `nothing in the way at ${bar}`);
    }
  }
});

test('signing out forgets the dashboard key before anything else is told', () => {
  const src = read('console', 'shell', 'TopBar.tsx');
  assert.match(src, /auth\.logout\.useMutation\(\{\s*onSettled: \(\) => \{\s*clearCsrf\(\);\s*onSignedOut\(\);/);
});

test('the windows belong to the sign-in, and nothing in the shell is drawn over them', () => {
  const src = read('console', 'shell', 'ConsoleShell.tsx');
  const [open, grid, windows, close] = ['<WindowsProvider>', '<div className="c-shell">', '<WindowManager />', '</WindowsProvider>'].map((s) => src.indexOf(s));
  assert.ok(open > 0 && open < grid && grid < windows && windows < close);
  // `isolation` keeps the shell's own stacking to itself, so a window at 110 is above all of it.
  assert.match(read('console', 'shell', 'shell.css'), /\.c-shell \{[^}]*isolation: isolate/);
  assert.match(src, /<AppearanceSync \/>/);
  assert.match(read('Root.tsx'), /<ConsoleShell onSignedOut=\{reload\}>/);
  assert.match(read('console', 'shell', 'TopBar.tsx'), /onSelect=\{\(\) => restore\(w\.id\)\}/, 'a minimised window must have a way back');
});

test('the app list is polled by the shell, which every page relies on', () => {
  assert.match(read('console', 'shell', 'AppTabs.tsx'), /apps\.list\.useQuery\(undefined, \{ refetchInterval: 8000 \}\)/);
});

test('every page in the rail has a route, and Activity stays out until there is any', () => {
  const root = read('Root.tsx');
  const pages = [...read('console', 'shell', 'pages.ts').matchAll(/\{ to: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(pages, ['/', '/topology', '/devices', '/apps', '/store', '/files', '/settings', '/alerts']);
  for (const to of pages) assert.ok(root.includes(`<Route path="${to}" `), to);
});

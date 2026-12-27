// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The dashboard's shell rules that break without a type error or a failed build. Read from
 *  the source, like `settings-nav.test.ts`, because the UI has no test runner. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');

test('an older page keeps its width and its room at the end, and no bar is drawn over it', () => {
  const css = read('console', 'shell', 'shell.css');
  assert.match(css, /\.c-shell \{[^}]*--dock-clearance:\s*calc\(/, 'an undefined variable drops the padding silently');
  assert.match(css, /\.c-main > :not\(\.c-page\) \{[^}]*max-inline-size[^}]*var\(--dock-clearance\)/);
  // The rail is a place in the grid: beside the page, and on a phone a row under it.
  assert.match(css, /grid-template: 'top' [^;]*'main' minmax\(0, 1fr\) 'rail' var\(--phonebar-h\)/);
  const rail = [...css.matchAll(/\.c-rail \{([^}]*)\}/g)].map((m) => m[1]).join();
  assert.match(rail, /grid-area: rail/);
  assert.doesNotMatch(rail, /position:\s*(fixed|absolute|sticky)/);
});

test('the dashboard always shows all six system figures', () => {
  const part = (name: string, ...file: string[]) => {
    const src = read('routes', ...file);
    return src.slice(src.indexOf(`function ${name}(`), src.indexOf('\n}\n', src.indexOf(`function ${name}(`)));
  };
  const server = part('ServerCard', 'dashboard', 'ServerCard.tsx');
  for (const key of ['map.processor', 'map.memory', 'dashboard.temperature', 'map.uptime']) {
    // Straight inside the card, not behind a condition.
    assert.match(server, new RegExp(`\\n      <Fact\\s+label=\\{t\\('console\\.${key.replace('.', '\\.')}'\\)\\}`), key);
  }
  assert.match(server, /says: running === undefined \? [^:]+ : t\('console\.dashboard\.appsRunning', \{ count: running \}\)/);
  assert.match(part('Dashboard', 'Dashboard.tsx'), /\n            <StorageUse stats=\{stats\} \/>/, 'storage is not behind a condition either');
  assert.match(part('StorageUse', 'dashboard', 'Use.tsx'), /console\.dashboard\.storageUsed/, 'and says how much is used when nobody could say by what');
});

test('“Display running” counts the apps that are running, not the ones that answer or should be', () => {
  assert.match(read('routes', 'dashboard', 'Fleet.tsx'), /good: theirs\.filter\(\(a\) => a\.running\)\.length,/);
});

test('FROM OUTSIDE, THE CONTROLS THAT COULD CUT THE TUNNEL ARE LOCKED', () => {
  const src = read('routes', 'settings', 'CloudflarePanel.tsx');
  // What acts, once each, and the lock on the only way to it. Save is the page's own bar,
  // shared with the apps' addresses, so its lock is in what it sends; Remove asks first, so
  // its lock is on the button that asks.
  for (const [name, call, locked] of [
    ['the switch', 'setEnabled.mutate', /<Toggle\s+checked=\{cf\.enabled\}\s+disabled=\{remote \|\|[^/]*?setEnabled\.mutateAsync\(/],
    ['Save', 'save.mutate', /if \(!remote && \([^)]*\)\) \{\s*const r = await save\.mutateAsync\(/],
    ['Remove tunnel', 'clear.mutate', /<Button kind="danger" disabled=\{remote \|\| [^}]*\} onClick=\{\(\) => setRemoving\(true\)\}/],
  ] as const) {
    assert.equal(src.split(call).length, 2, `${name} has one place that acts`);
    assert.match(src, locked, `${name} must be locked from outside`);
  }
  assert.equal(src.split('setRemoving(true)').length, 2, 'only the locked button asks to remove the tunnel');
  const address = src.slice(src.indexOf('setDomain(e.target.value)'));
  assert.match(address.slice(0, address.indexOf('/>')), /disabled=\{remote\}/, 'the address must be locked from outside');
});

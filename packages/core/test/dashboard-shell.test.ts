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

test('the dashboard shows all six system cards, always open, above the apps', () => {
  const src = read('routes', 'Dashboard.tsx');
  const strip = src.indexOf('className="stat-strip"');
  assert.ok(strip > 0 && src.indexOf('className="app-grid"') > strip);
  const cards = src.slice(strip, src.indexOf('</motion.section>', strip));
  for (const key of ['cpu', 'memory', 'disk', 'temp', 'uptime', 'apps']) {
    assert.ok(cards.includes(`label={t('dashboard.stats.${key}')}`), key);
  }
});

test('FROM OUTSIDE, THE CONTROLS THAT COULD CUT THE TUNNEL ARE LOCKED', () => {
  const src = read('routes', 'settings', 'CloudflarePanel.tsx');
  // Each control, from its opening tag to the handler that acts.
  for (const [name, call] of [
    ['the switch', 'setEnabled.mutate('],
    ['Save', 'save.mutate('],
    ['Remove tunnel', 'clear.mutate('],
  ] as const) {
    assert.equal(src.split(call).length, 2, `${name} has one place that acts`);
    const at = src.indexOf(call);
    const tag = src.slice(Math.max(src.lastIndexOf('<button', at), src.lastIndexOf('<Toggle', at)), at);
    assert.match(tag, /disabled=\{remote \|\|/, `${name} must be locked from outside`);
  }
  const address = src.slice(src.indexOf('setDomain(e.target.value)'));
  assert.match(address.slice(0, address.indexOf('/>')), /disabled=\{remote\}/, 'the address must be locked from outside');
});

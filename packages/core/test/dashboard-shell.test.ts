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

test('pages leave room for the dock, and the dock is centred without a transform', () => {
  assert.match(read('styles', 'tokens.css'), /--dock-clearance:\s*calc\(/, 'an undefined variable drops the padding silently');
  const css = read('styles', 'app.css');
  assert.match(css, /\.app-main \{[^}]*var\(--dock-clearance\)/);
  const dock = /\n\.dock \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(dock, /margin-inline:\s*auto/);
  assert.doesNotMatch(dock, /translate|left:/);
});

test('the dashboard shows the apps before the machine', () => {
  const src = read('routes', 'Dashboard.tsx');
  const apps = src.indexOf('className="app-grid"');
  const status = src.indexOf('className="status-strip glass"');
  assert.ok(apps > 0 && status > apps);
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

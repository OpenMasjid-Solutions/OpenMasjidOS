// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The symbols of the masjid's own apps: which app has which, where they are shown, and that they can be seen. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire(__filename);
const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const { knownApp } = req(path.join(UI, 'console', 'appIcon.ts')) as typeof import('../../ui/src/console/appIcon');
const read = (file: string) => fs.readFileSync(path.join(UI, file), 'utf8');
const OURS = ['display', 'donations', 'students', 'kiosk', 'companion'];

test('an app is known by its id, a copy the masjid added itself included', () => {
  for (const id of OURS) assert.equal(knownApp(id), id);
  for (const id of ['openmasjid-kiosk', 'custom-openmasjid-kiosk-2', 'community-openmasjid-kiosk']) assert.equal(knownApp(id), 'kiosk', id);
  for (const id of ['constructor', '__proto__', 'custom-', 'digital-display', 'kiosk-mode', 'nextcloud']) assert.equal(knownApp(id), undefined, id);
});

test('AN APP THAT ONLY SHARES A NAME WITH ONE OF OURS KEEPS ITS OWN ICON', () => {
  for (const id of ['custom-display', 'custom-kiosk', 'custom-kiosk-2', 'community-students', 'custom-whatsapp']) assert.equal(knownApp(id), undefined, id);
});

test('EVERY PLACE THAT SHOWS AN INSTALLED APP USES THE ONE SYMBOL, and only the App Store shows the logos', () => {
  const files = fs.readdirSync(UI, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).map((f) => f.replaceAll('\\', '/'));
  const using = (what: RegExp) => files.filter((f) => what.test(read(f))).sort();
  const shown = using(/<AppIcon\b/);
  for (const place of [
    'console/shell/AppTabs.tsx',
    'console/shell/Search.tsx',
    'console/shell/UpdatesPanel.tsx',
    'routes/Activity.tsx',
    'routes/Apps.tsx',
    'routes/dashboard/Fleet.tsx',
    'routes/dashboard/Use.tsx',
    'routes/settings/CloudflarePanel.tsx',
    'topology/TopologyMap.tsx',
  ])
    assert.ok(shown.includes(place), place);
  assert.deepEqual(using(/<AppLogo\b/), ['components/AppIcon.tsx', 'routes/Store.tsx']);
  assert.ok(!shown.some((f) => /routes\/Store/.test(f)), 'the App Store keeps the real logos');
  // A picture of an app drawn any other way would be one more look for it.
  assert.deepEqual(using(/\bapp\.icon\b/), ['components/AppIcon.tsx']);
});

test('each symbol is 3:1 or better on every surface, in both themes', () => {
  const css = read('styles/tokens.css');
  const theme = (name: string) => [...css.matchAll(new RegExp(`\\[data-theme="${name}"\\] \\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join();
  const value = (block: string, name: string) => new RegExp(`${name}: (#[0-9a-f]{6})\\b`).exec(block)?.[1] ?? assert.fail(name);
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  for (const block of [theme('dark'), theme('light')])
    for (const app of OURS)
      for (const surface of ['--bg', '--surface-1', '--surface-2', '--surface-3', '--row-hover']) {
        const [low, high] = [luminance(value(block, `--app-${app}`)), luminance(value(block, surface))].sort((a, b) => a - b);
        assert.ok((high! + 0.05) / (low! + 0.05) >= 3, `${app} on ${surface}`);
      }
});

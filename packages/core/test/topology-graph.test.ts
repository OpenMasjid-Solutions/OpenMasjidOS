// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What the console's map works out for itself: which devices there are when an app stops
 * answering, where each one goes, and that every line starts and ends on its device. In the
 * core's suite because packages/ui has no test runner, so what is tested here is React-free.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { topologyEveryTrouble, topologyFixture } from './fixtures/topology';

const req = createRequire(__filename);
const ui = (...p: string[]) => path.join(__dirname, '..', '..', 'ui', 'src', ...p);
const { flatten, withLastKnown } = req(ui('topology', 'devices.ts')) as typeof import('../../ui/src/topology/devices');

test('DISPLAY RESTARTING TURNS NOTHING RED: its devices stay, as "can\'t tell"', () => {
  const memory: Parameters<typeof withLastKnown>[1] = new Map();
  const before = flatten(withLastKnown(topologyFixture.apps, memory));
  const restarting = topologyFixture.apps.map((a) => (a.id === 'display' ? { ...a, status: 'unreachable' as const, snapshot: null } : a));
  const during = flatten(withLastKnown(restarting, memory));

  assert.deepEqual(during.devices.map((d) => d.key), before.devices.map((d) => d.key));
  assert.deepEqual(during.links, before.links);
  const states = (app: string) => [...new Set(during.devices.filter((d) => d.app.id === app).map((d) => `${d.state} ${d.reason}`))];
  assert.deepEqual(states('display'), ['unknown cannot-tell']);
  assert.ok(states('kiosk').includes('ok undefined'), 'the other app is untouched');
  assert.deepEqual(flatten(withLastKnown(topologyFixture.apps, memory)), before, 'and it is all back once it answers');
});

test('an app that never answered, or is too old to, has no devices to show', () => {
  assert.deepEqual(flatten(withLastKnown(topologyEveryTrouble.apps, new Map())), { devices: [], links: [] });
});

test('two apps may use the same id: a device, its links and a reader\'s kiosk stay inside their own app', () => {
  const twice = [topologyFixture.apps[1]!, { ...topologyFixture.apps[1]!, id: 'kiosk-2' }];
  const { devices } = flatten(twice);
  assert.equal(new Set(devices.map((d) => d.key)).size, devices.length);
  for (const d of devices) if (d.parentKey) assert.equal(devices.find((x) => x.key === d.parentKey)?.app, d.app);
});

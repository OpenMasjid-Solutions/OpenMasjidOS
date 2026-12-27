// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * There are no wallpapers, and an app that matches the dashboard has to be TOLD so: it may
 * have kept the picture it was last given. It hears it twice, in GET /api/public/appearance
 * and in the `#omos=` part of the address it is opened at, and both must always say so,
 * whatever an old settings.json, an old browser or a tab left open across an update holds.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import Fastify, { type FastifyInstance } from 'fastify';

const req = createRequire(__filename);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-plain-'));
process.env.OPENMASJID_DATA_DIR = DATA;
const SETTINGS = path.join(DATA, 'config', 'settings.json');
fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
// As a dashboard with wallpapers left it.
fs.writeFileSync(
  SETTINGS,
  JSON.stringify({ appearance: { theme: 'light', wallpaper: 'aurora', wallpaperImage: 'https://example.org/old.jpg', accent: 'gold', lang: 'en' } }),
);

const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const { registerFabric } = req('../src/api/fabric') as typeof import('../src/api/fabric');
const { settingsRouter } = req('../src/trpc/routers/settings') as typeof import('../src/trpc/routers/settings');

let app: FastifyInstance;
before(async () => {
  app = Fastify();
  registerFabric(app);
  await app.ready();
});
after(() => app.close());

const appearance = async () => (await app.inject({ method: 'GET', url: '/api/public/appearance' })).json();
const PLAIN = { v: 1, wallpaper: 'none', wallpaperImage: '' };

test('AN APP IS ALWAYS TOLD THE BACKGROUND IS PLAIN, and an old tab that still sends a wallpaper is not refused', async () => {
  assert.deepEqual(await appearance(), { ...PLAIN, theme: 'light', accent: 'gold', lang: 'en', logo: '' });

  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  const caller = settingsRouter.createCaller({ username: 'admin', sessionToken: token, csrf } as never);
  const saved = await caller.update({
    // Exactly what a tab from before the update sends.
    appearance: { theme: 'dark', wallpaper: 'ocean', wallpaperImage: 'https://example.org/new.jpg', accent: 'teal', lang: 'en' } as never,
  });
  assert.deepEqual(saved.appearance, { theme: 'dark', accent: 'teal', lang: 'en' });
  assert.deepEqual(await appearance(), { ...PLAIN, theme: 'dark', accent: 'teal', lang: 'en', logo: '' });
  assert.doesNotMatch(fs.readFileSync(SETTINGS, 'utf8'), /wallpaper|example\.org/, 'the old values are gone from the file');
});

test('AN APP OPENED FROM THE DASHBOARD IS TOLD THE SAME, and an old browser forgets its wallpaper', async () => {
  // A browser an older dashboard was used in.
  const kept = new Map([
    ['omos-prefs', JSON.stringify({ theme: 'light', accent: 'gold', wallpaper: 'ocean', wallpaperImage: 'https://example.org/old.jpg', pinnedApps: ['display'], timezone: null })],
    ['omos.ambient', '1'],
  ]);
  const here = globalThis as Record<string, unknown>;
  here.localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  here.window = { location: { hostname: '192.168.1.50' }, matchMedia: () => ({ matches: false, addEventListener: () => {} }) };
  here.document = { documentElement: { setAttribute: () => {} } };

  // Not `typeof import(...)`: that would check the browser's files against Node's types.
  const { prefsStore } = req('../../ui/src/lib/prefs') as { prefsStore: { hydrate(): void; get(): Record<string, unknown> } };
  const { appAddress } = req('../../ui/src/lib/apps') as { appAddress(app: object, to: string): Promise<string | null> };
  prefsStore.hydrate();
  assert.doesNotMatch([...kept].join(), /wallpaper|example\.org|ambient/);
  assert.deepEqual(prefsStore.get().pinnedApps, ['display'], 'and nothing else is lost');
  assert.equal(prefsStore.get().timezone, '', 'a value that is not there is the usual one');

  const url = await appAddress({ id: 'display', openPort: 8080, fabric: true }, '/?screen=1');
  const [address, hash] = url!.split('#omos=');
  assert.equal(address, 'http://192.168.1.50:8080/?screen=1');
  assert.deepEqual(JSON.parse(Buffer.from(hash!, 'base64url').toString()), { ...PLAIN, theme: 'light', accent: 'gold', lang: 'en' });
});

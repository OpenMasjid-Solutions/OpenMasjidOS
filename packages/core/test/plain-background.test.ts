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
const CLOCK = { show: true, hour24: false, timezone: '' };
const LOOKS = { style: 'colorful', clock: CLOCK };

test('AN APP IS ALWAYS TOLD THE BACKGROUND IS PLAIN, and an old tab that still sends a wallpaper is not refused', async () => {
  assert.deepEqual(await appearance(), { ...PLAIN, ...LOOKS, theme: 'light', accent: 'gold', lang: 'en', logo: '' });

  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  const caller = settingsRouter.createCaller({ username: 'admin', sessionToken: token, csrf } as never);
  const saved = await caller.update({
    // Exactly what a tab from before the update sends.
    appearance: { theme: 'dark', wallpaper: 'ocean', wallpaperImage: 'https://example.org/new.jpg', accent: 'teal', lang: 'en' } as never,
  });
  assert.deepEqual(saved.appearance, { theme: 'dark', accent: 'teal', lang: 'en' });
  assert.deepEqual(await appearance(), { ...PLAIN, ...LOOKS, theme: 'dark', accent: 'teal', lang: 'en', logo: '' });
  assert.doesNotMatch(fs.readFileSync(SETTINGS, 'utf8'), /wallpaper|example\.org/, 'the old values are gone from the file');
});

test('THE STYLE AND THE CLOCK ARE KEPT FOR EVERY APP, and an old tab does not reset them', async () => {
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  const caller = settingsRouter.createCaller({ username: 'admin', sessionToken: token, csrf } as never);
  const old = { theme: 'dark', accent: 'teal', lang: 'en' } as const;
  assert.equal((await caller.get()).appearance.clock, undefined, 'nobody has chosen: a dashboard then sends the clock it was showing');

  const clock = { show: false, hour24: true, timezone: 'Europe/London' };
  await caller.update({ appearance: { ...old, style: 'plain', clock } });
  await caller.update({ appearance: { ...old, theme: 'light' } });
  await caller.update({ webTerminal: false });
  const now = await appearance();
  assert.deepEqual([now.theme, now.style, now.clock], ['light', 'plain', clock]);
  const store = req('../src/settings/store') as typeof import('../src/settings/store');
  store.reloadSettings();
  assert.deepEqual((await appearance()).clock, clock, 'it is on disk');

  await assert.rejects(caller.update({ appearance: { ...old, style: 'neon' as never } }));
  const odd = await caller.update({ appearance: { ...old, style: 'colorful', clock: { ...clock, timezone: 'Mars/Base' } } });
  assert.deepEqual([odd.appearance.style, odd.appearance.clock?.timezone], ['colorful', ''], 'a zone nobody knows does not hold up the rest');

  // A file somebody has edited by hand.
  fs.writeFileSync(SETTINGS, JSON.stringify({ appearance: { ...old, style: 7, clock: 'noon' } }));
  store.reloadSettings();
  assert.deepEqual(await appearance(), { ...PLAIN, ...LOOKS, ...old, logo: '' });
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
  assert.deepEqual(JSON.parse(Buffer.from(hash!, 'base64url').toString()), { ...PLAIN, theme: 'light', accent: 'gold', s: 'colorful', lang: 'en' });

  (prefsStore as unknown as { patch(p: object): void }).patch({ style: 'plain' });
  const again = (await appAddress({ id: 'display', openPort: 8080, fabric: true }, '/'))!.split('#omos=')[1]!;
  assert.equal(JSON.parse(Buffer.from(again, 'base64url').toString()).s, 'plain', 'an app knows the style before it has asked anybody');

  // Shown inside the dashboard, it is told its own address as well: never the frame's port. An app
  // opened any other way is not (above).
  (here.window as { location: object }).location = { hostname: '192.168.1.50', origin: 'https://192.168.1.50' };
  const { framedHash } = req('../../ui/src/lib/apps') as { framedHash(app: object): string };
  const told = (app: object) => JSON.parse(Buffer.from(framedHash({ id: 'display', framePort: 8452, ...app }).slice('#omos='.length), 'base64url').toString());
  const framed = told({ https: false, openPort: 7860 });
  assert.deepEqual([framed.embed, framed.parentOrigin, framed.directOrigin], [1, 'https://192.168.1.50', 'http://192.168.1.50:7860']);
  assert.equal(told({ https: true, openPort: 8443 }).directOrigin, 'https://192.168.1.50:8443');
  assert.equal(told({ https: false, openPort: 80 }).directOrigin, 'http://192.168.1.50', 'as a browser writes it: the apps take nothing else');
  assert.ok(!('directOrigin' in told({ openPort: null })), 'no port of its own, nothing said');
});

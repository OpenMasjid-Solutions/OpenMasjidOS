// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The search in the top bar: what it finds, in which order, and which keys open it. Here
 *  because the UI has no test runner. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire(__filename);
const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const { aim, asksForSomething, fold, mentions, opensSearch, search } = req(path.join(UI, 'lib', 'search.ts')) as typeof import('../../ui/src/lib/search');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');

const thing = (name: string, ...also: string[]) => ({ names: [name], also });
const MASJID = [
  {
    title: 'Devices',
    items: [
      thing('Main hall screen', 'Screen', 'Main hall', 'OpenMasjid Display'),
      thing('Office screen', 'Screen', 'Office', 'OpenMasjid Display'),
      thing('Café camera', 'Camera', 'OpenMasjid Display'),
      thing('Card reader', 'Card reader', 'Office kiosk', 'OpenMasjid Kiosk'),
      thing('شاشة القاعة الرئيسية', 'Screen', 'القاعة', 'OpenMasjid Display'),
      thing('مدرسہ کی سکرین ۲', 'Screen', 'OpenMasjid Display'),
    ],
  },
  { title: 'Apps', items: [{ names: ['Display', 'OpenMasjid Display'], also: [] }, { names: ['Kiosk', 'OpenMasjid Kiosk'], also: [] }] },
  { title: 'Settings', items: [{ names: ['Advanced', 'Certificate', 'Backup'], also: ['Settings', 'This server'] }] },
];
const found = (query: string) => search(query, MASJID).flatMap((s) => s.items.map((i) => i.names[0]));

test('every word typed has to be there, in any order and in any of its name, room, kind and app', () => {
  assert.deepEqual(found('screen office'), ['Office screen']);
  assert.deepEqual(found('reader office kiosk'), ['Card reader']);
  assert.deepEqual(found('hall display screen'), ['Main hall screen']);
  assert.deepEqual(found('office garage'), []);
  assert.deepEqual(found('certificate'), ['Advanced'], 'what is inside a section finds the section');
});

test('nothing typed finds nothing, rather than everything', () => {
  for (const query of ['', '   ', "'", '\u200f']) {
    assert.deepEqual(search(query, MASJID), [], JSON.stringify(query));
    assert.equal(asksForSomething(query), false);
  }
});

test('capitals, accents and apostrophes make no difference', () => {
  assert.deepEqual(found('CAFE'), ['Café camera']);
  assert.equal(fold('Sisters’ Hall'), fold("sisters' hall"));
  assert.equal(fold('Jumuʿah'), 'jumuah');
});

test('ARABIC AND URDU NAMES ARE FOUND however the keyboard writes them', () => {
  const hall = 'شاشة القاعة الرئيسية';
  const school = 'مدرسہ کی سکرین ۲';
  for (const query of ['شاشة', 'شاشه', 'شَاشَة', 'قاعة', 'الرئيسيه', 'القاعة شاشة']) assert.deepEqual(found(query), [hall], query);
  // The same words from an Arabic keyboard: another kaf, yeh and heh, and another 2.
  for (const query of ['مدرسہ', 'مدرسه', 'سكرين', 'كي سكرين', 'سکرین 2', 'سكرين ٢']) assert.deepEqual(found(query), [school], query);
});

test('the best match comes first, and its section before the others', () => {
  const order = (query: string) => search(query, MASJID).map((s) => s.title);
  assert.deepEqual(order('display'), ['Apps', 'Devices'], 'the app itself, then what it looks after');
  assert.deepEqual(order('kiosk'), ['Apps', 'Devices']);
  const items = ['A thing in the hall', 'Fall hallway', 'Hall', 'Hall screen', 'Marshall room'].map((n) => thing(n)).concat(thing('Projector', 'Hall'));
  assert.deepEqual(
    search('hall', [{ title: '', items }])[0]!.items.map((i) => i.names[0]),
    ['Hall', 'Hall screen', 'A thing in the hall', 'Fall hallway', 'Marshall room', 'Projector'],
  );
});

test('a section says which of the things inside it was meant', () => {
  assert.deepEqual(mentions('certif', ['Updates', 'Certificate', 'Backup']), ['Certificate']);
  assert.deepEqual(mentions('advanced', ['Updates', 'Certificate']), []);
});

const ACCOUNT = { label: 'Account', inside: ['Your name', 'Change password', 'Backup codes'] };
const SERVER = { label: 'Advanced', inside: ['Updates', 'Address', 'Backups', 'Restore', 'Off-site backups'] };

test('A SETTING FOUND BY NAME IS GONE TO, not only the top of the page it is on', () => {
  const find = (query: string) => aim(query, SERVER).state?.find;
  assert.equal(find('backup'), 'Backups', 'the best match, not the first or the last');
  assert.equal(find('OFF-SITE'), 'Off-site backups');
  assert.equal(find('advanced'), undefined, 'the section itself opens at its top');
  assert.equal(find('advanced backups'), undefined, 'no one thing in it was meant');
  for (const query of ['', ' ']) assert.equal(find(query), undefined, 'the list in Settings, with nothing typed');

  assert.match(read('console', 'shell', 'Search.tsx'), /navigate\(to, aim\(query, /);
  assert.match(read('routes', 'Settings.tsx'), /<Link to=\{item\.to\} \{\.\.\.aim\(search, item\)\}/);
  assert.match(read('routes', 'Settings.tsx'), /return pointAt\(pane\.current!, find\)/);
  assert.doesNotMatch(read('routes', 'settings', 'pointAt.ts'), /\.click\(|dispatchEvent|\.value\b/, 'it points, and presses nothing');
});

test('what the search names inside a section is written on the page, or it could not be gone to', () => {
  const sections = read('routes', 'settings', 'sections.ts');
  const keys = [...sections.matchAll(/^ {8}t\('([^']+)'\),$/gm)].map((m) => m[1]!);
  assert.ok(keys.length > 50);
  const files = fs.readdirSync(UI, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx$/.test(f));
  const pages = files.map((f) => read(f)).join('\n');
  assert.deepEqual(keys.filter((key) => !pages.includes(`t('${key}')`)), []);
});

test('of two that match as well, the one with more of it comes first: "backup" is backups, then backup codes', () => {
  const items = [ACCOUNT, SERVER].map(({ label, inside }) => ({ names: [label, ...inside], also: [] }));
  assert.deepEqual(search('backup', [{ title: '', items }])[0]!.items.map((i) => i.names[0]), ['Advanced', 'Account']);
});

test('"/" OPENS IT, BUT IS ONLY A LETTER WHILE SOMEBODY IS TYPING', () => {
  const press = (key: string, more: object = {}) => ({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
  assert.equal(opensSearch(press('/'), false), true);
  assert.equal(opensSearch(press('/', { shiftKey: true }), false), true, 'Shift+7 on a German keyboard');
  assert.equal(opensSearch(press('/'), true), false);
  assert.equal(opensSearch(press('/', { ctrlKey: true }), false), false);
  assert.equal(opensSearch(press('k'), false), false);
  for (const held of ['ctrlKey', 'metaKey']) {
    assert.equal(opensSearch(press('k', { [held]: true }), true), true, 'from a box too');
    assert.equal(opensSearch(press('K', { [held]: true }), false), true, 'Caps Lock');
    assert.equal(opensSearch(press('ن', { [held]: true, code: 'KeyK' }), false), true, 'an Arabic keyboard');
    assert.equal(opensSearch(press('t', { [held]: true, code: 'KeyK' }), false), false, 'Dvorak: that is another shortcut');
    assert.equal(opensSearch(press('k', { [held]: true, shiftKey: true }), false), false);
    assert.equal(opensSearch(press('k', { [held]: true, altKey: true }), false), false);
  }
});

test('one rule for "/": no page takes it for a box of its own', () => {
  const files = fs.readdirSync(UI, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 100);
  const takers = files.filter((f) => /\.key [!=]== '\/'/.test(fs.readFileSync(path.join(UI, f), 'utf8')));
  assert.deepEqual(takers.map((f) => f.replace(/\\/g, '/')), ['lib/search.ts']);
});

test('NOTHING WAITS BETWEEN THE KEY PRESS AND OPENING AN APP, or its new tab is a blocked pop-up', () => {
  const src = read('console', 'shell', 'Search.tsx');
  assert.doesNotMatch(src, /\bawait\b|\.then\(|setTimeout|requestAnimationFrame|startTransition/);
  assert.match(src, /launchApp\(app, navigate, deviceTarget\(d\)\)/, 'a device opens at its place in its app');
  assert.match(src, /filter\(\(a\) => !a\.managed\)/, 'an app the platform drives is not offered');
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/);
});

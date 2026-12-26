// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The console's App Store, Files and sign-in screens: what must still be there after the restyle.
 * In the core's suite because packages/ui has no test runner.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');
const store = read('routes', 'Store.tsx');
const custom = read('routes', 'StoreCustom.tsx');
const files = read('routes', 'Files.tsx');
const auth = read('components', 'AuthScreen.tsx');

/** Every one of these, in this order. */
function inOrder(src: string, parts: string[], what: string) {
  let from = 0;
  for (const part of parts) {
    const at = src.indexOf(part, from);
    assert.notEqual(at, -1, `${what}: "${part}" is missing or out of order`);
    from = at + part.length;
  }
}

test('SHARING ONLINE STARTS TICKED ONLY FOR A STORE APP THAT ASKS FOR IT', () => {
  assert.match(store, /const wantsTunnel = app\.tunnel === true;\s*const \[expose, setExpose\] = useState\(wantsTunnel\);/);
  assert.equal(custom.match(/\[expose, setExpose\] = useState\(false\)/g)?.length, 2, 'never for a community app or a pasted file');
  assert.match(store, /onInstall\(\{ settings: values, expose, stripeAccounts: hasStripeField \? \[\] : mayUse \}\)/);
});

test('a Stripe account starts ticked only when there is just one to choose', () => {
  assert.match(store, /ticked \?\? \(stripeAccounts\.data\?\.length === 1 \? \[stripeAccounts\.data\[0\]!\.id\] : \[\]\)/);
  assert.match(store, /to="\/settings\/payments"/, 'and with none yet, the way to add one');
});

test('/store?install=<id> still opens that app, and never one that is installed already', () => {
  assert.match(store, /searchParams\.get\('install'\)/);
  assert.match(store, /apps\.some\(\(a\) => a\.id === wanted\) && !mineById\.has\(wanted\)/);
  assert.match(store, /setSearchParams\(wants \? \{ panel: wanted \} : \{\}, \{ replace: true \}\)/);
});

test('AN INSTALL SAYS HOW IT ENDED WHEN ITS PANEL OR ITS PAGE IS CLOSED', () => {
  for (const [name, src, call] of [
    ['Store', store, 'trpc.store.install'],
    ['StoreCustom', custom, 'trpc.community.install'],
  ] as const) {
    assert.ok(src.includes(`getMutationKey(${call})`), `${name}: "Installing…" is read from the cache, so it survives leaving the page`);
    const at = src.indexOf(`${call}.useMutation(`);
    inOrder(src.slice(at), ['onSuccess', "t('console.store.installed'", 'onError', 'panelShows(', "t('console.store.notInstalled'"], name);
    // The page's own hook, not the panel's: React Query drops a `mutate` callback when its component goes.
    assert.ok(at < src.indexOf('<DetailPanel'), `${name}: the install belongs to the page`);
  }
  inOrder(custom.slice(custom.indexOf('trpc.custom.install.useMutation(')), ["t('console.store.installed'", 'here.current', "t('console.store.notInstalled'"], 'a pasted file');
});

test('NOTHING RISKY INSTALLS WITHOUT ITS OWN TICK, and what is refused has none', () => {
  assert.equal(
    custom.match(/disabled=\{!check\.data \|\| refusals\.length > 0 \|\| \(dangers\.length > 0 && !ack\)\}/g)?.length,
    2,
    'both ways in wait for the check, for no refusal, and for the tick',
  );
  assert.equal(custom.match(/\[ack, setAck\] = useState\(false\)/g)?.length, 2);
  assert.equal(custom.match(/acknowledgeRisk: ack,/g)?.length, 2);
  inOrder(custom.slice(custom.indexOf('function openConfirm')), ['setAck(false)', 'setExpose(false)', 'check.reset()', 'check.mutate('], 'the next app starts from nothing');
  inOrder(custom, ['setCompose(e.target.value);', 'check.reset();', 'setAck(false);'], 'an edited file has to be checked and accepted again');
  assert.match(custom, /\{refusals\.length === 0 && \(\s*<div className="store-check">\s*<Checkbox/, 'a refusal offers nothing to accept');
  assert.equal(custom.match(/portRemap: conflicts\.length > 0 \? portRemap : undefined/g)?.length, 2);
  assert.match(custom, /if \(!settings\.data\?\.allowCustomApps\) \{\s*return/, 'and none of it is there while custom apps are off');
  assert.match(store, /\{settings\.data\?\.allowCustomApps && \(\s*<Link to="\/store\/custom"/);
});

test('PRIVATE FILES HAVE NO ACTIONS AND CANNOT BE OPENED', () => {
  inOrder(files, ['if (e.protected) return <Badge>', 'filesDownloadUrl(full)', 'askName(e.name)', 'setConfirmDelete(e.name)'], 'the actions of a row');
  inOrder(files, ['{e.protected ? (', '<bdi>{e.name}</bdi>', ') : (', 'openEntry(e)'], 'the name of a row');
  assert.match(files, /console\.files\.privateNote/, 'and the page says why');
});

test('TEXT THAT IS NOT SAVED IS ASKED ABOUT however it is left', () => {
  assert.match(files, /const leaving = dirty && url\.panel !== openFile;/, 'another file, the close button, Escape, Back');
  assert.match(files, /if \(!dirty && url\.panel !== openFile\) setOpenFile\(url\.panel\);/, 'the text stays on screen until it is answered');
  assert.equal(files.match(/letGo\(full\) && /g)?.length, 2, 'renaming or deleting the open file asks first');
  const viewer = read('components', 'FileViewer.tsx');
  assert.match(viewer, /<SaveBar\s+dirty=\{dirty\}/, 'and leaving the page');
  assert.doesNotMatch(`${files}${viewer}`, /[`'"]\/api\/files/, 'the addresses that carry the key are made in lib/files.ts alone');
});

test('an upload refused for its size from outside says why, and what it replaces is asked about', () => {
  assert.match(files, /e instanceof TooBigFromOutside \? t\('files\.tooBigRemote'\)/);
  assert.match(files, /if \(replace && !\(await mayReplace\(f\.name\)\)\) continue;/);
});

test('THE SIGN-IN CALLS, WHAT THEY SEND AND THEIR ORDER', () => {
  inOrder(
    auth,
    [
      'if (setupRequired) {',
      'setup.mutateAsync({ name, email, password })',
      'setCsrf(res.csrf)',
      'onAuthed()',
      'login.mutateAsync({ username, password })',
      'if (res.needsSecondFactor) {',
      'setChallenge({ id: res.challenge, factors: res.factors })',
      "setPassword('')",
      'setCsrf(res.csrf)',
      'onAuthed()',
      'complete.mutateAsync({ challenge, code })',
      'if (res.restart) {',
      'onStartOver(res.message',
      'setCsrf(res.csrf)',
      'onDone()',
      'sendCode.mutateAsync({ challenge })',
    ],
    'AuthScreen',
  );
  assert.match(auth, /setChallenge\(null\);[\s\S]{0,200}setError\(reason \? \{ text: reason \} : null\)/, 'back at the password, with the reason');
  assert.match(auth, /fetch\('\/api\/restore\/upload'[\s\S]{0,160}'x-omos-csrf': getCsrf\(\)/, 'first-run restore');
  assert.match(auth, /<RestoreModal open=\{restoreOpen\}/);
});

test('the sign-in screen asks whether there is a logo before asking for one', () => {
  assert.match(auth, /fetch\('\/api\/public\/appearance'\)/);
  assert.doesNotMatch(auth, /['"`]\/api\/public\/logo/, 'an install without one would log an error on every visit');
});

test('the words of these screens carry no em dash', () => {
  const en = JSON.parse(read('lib', 'i18n', 'en.json')) as Record<string, unknown> & { console: Record<string, unknown> };
  const dashes = JSON.stringify([en.store, en.custom, en.community, en.files, en.auth, en.ports, en.console.store, en.console.files]).match(/[^"]*—[^"]*/g);
  assert.equal(dashes, null);
});

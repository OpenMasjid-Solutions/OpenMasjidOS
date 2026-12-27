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

test('INSTALL COMES AFTER THE LAST QUESTION, so nothing goes online with its tick unseen', () => {
  // Kept in reach at the bottom of the panel, over a description as long as OpenMasjid
  // Companion's, it could be pressed before the ticked share box had been on the screen.
  assert.match(store, /const unread = asks && !failed && \(fields\.length > 0 \|\| takesPayments \|\| wantsTunnel\);/);
  assert.match(store, /cn\('store-acts', !unread && 'store-acts--stay'\)/);
  const css = read('routes', 'store-files-signin.css');
  assert.deepEqual(css.match(/[^\n{]*\{[^}]*position: sticky/g)?.map((rule) => rule.split(' {')[0]), ['.store-acts--stay']);
});

test('what an install asks, and what it sends, is all still there', () => {
  assert.match(store, /Object\.fromEntries\(fields\.map\(\(f\) => \[f\.key, f\.default \?\? ''\]\)\)/, 'the answers start as the app set them');
  assert.match(store, /disabled=\{\(hasStripeField \|\| takesPayments\) && stripeAccounts\.isLoading\}/, 'not before the accounts are known');
  assert.match(store, /if \(app\.comingSoon\) \{\s*return \(\s*<Button size="sm" disabled>/);
  assert.match(store, /\) : app\.comingSoon \? \(\s*<Button disabled>/);
  assert.match(store, /if \(app\.managed\) \{\s*return \(\s*<Link to=\{app\.id === 'signal-gateway' \? '\/settings\/messaging\/signal' : '\/settings\/messaging\/whatsapp'\}/, 'an engine the platform drives is not opened from here');
  assert.equal(custom.match(/<PortConflicts conflicts=\{conflicts\} remap=\{portRemap\} onChange=\{setPortRemap\} \/>/g)?.length, 2);
  assert.equal(custom.match(/<ShareOnlineChoice\s+value=\{expose\}\s+onChange=\{setExpose\}/g)?.length, 2);
  assert.match(custom, /\^https\?:\\\/\\\/\/i\.test\(confirmApp\.icon\) \? confirmApp\.icon : undefined/, 'the server refuses an icon that is not an address');
  assert.match(custom, /env: parseEnv\(env\),/);
});

test('what could not be asked, or has not been yet, is not said to be so', () => {
  inOrder(store, ["if (shown === 'updates') {", 'if (updates.isPending) return <Skeleton', "t('console.store.noUpdates')"], 'the Updates tab');
  assert.match(store, /Promise\.all\(\[utils\.store\.catalog\.invalidate\(\), utils\.apps\.updates\.invalidate\(\)\]\)/, 'Refresh asks for the updates again too');
  assert.match(store, /up\?\.reason === 'channel' && \(/, 'a move to the other channel, maybe to an older version, says that it is one');
  assert.match(read('components', 'ShareOnlineChoice.tsx'), /const noRemote = cf\.data !== undefined && /);
  assert.match(custom, /repos\.data\?\.length === 0 \? t\('community\.noRepos'\) : t\('community\.noApps'\)/);
});

test('THE FOCUS STAYS BESIDE A BUTTON THAT IS DISABLED WHILE IT WORKS', () => {
  assert.equal(store.match(/keepFocus\(e\);\s*onInstall\(/g)?.length, 1);
  assert.equal(custom.match(/keepFocus\(e\);\s*(check\.mutate|confirmInstall|setError|install\.mutate)\(/g)?.length, 4, 'try again, install, check, install');
  assert.equal(`${store}${custom}`.match(/className=[^\n]*(store-acts|"store-bar")[^\n]* tabIndex=\{-1\}>/g)?.length, 3, 'and has somewhere to stay');
  inOrder(files, ['type="file"', 'crumbs.current?.focus();', 'onUpload(e.target.files)'], 'Upload');
});

test('an app update started from the store is locked until it is done', () => {
  inOrder(store, ['locked: true', '<AppUpdate', 'onDone={() => windows.setLocked(winId, false)}'], 'as from every other page (update-lock.test.ts)');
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
  inOrder(
    custom,
    ['const panelOpen = confirmApp !== null && url.panel === confirmApp.id;', 'if (panelOpen) return;', 'setAck(false);', 'setExpose(false);', '}, [panelOpen]);', 'panelOpen && (', '<DetailPanel'],
    'and so does the same one opened again with Forward, which never runs openConfirm',
  );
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

test('THE APPS FOLDER OPENS, and has no rename or delete button', () => {
  inOrder(files, ['filesDownloadUrl(full)', '{!e.keep && (', 'askName(e.name)', 'setConfirmDelete(e.name)', '</>'], 'the actions of a row');
  assert.match(files, /entries\.some\(\(e\) => e\.keep\) && [^\n]*console\.files\.keepNote/, 'and the page says why');
});

test('A PASTED FILE IS ASKED ABOUT before it is lost', () => {
  assert.match(custom, /const typed = \(compose \+ env\)\.trim\(\) !== '' && !install\.isPending && !install\.isSuccess;/, 'not while it installs, and not once it has');
  assert.match(custom, /useEffect\(\(\) => \(typed \? markUnsaved\(\) : undefined\), \[typed\]\);/);
  assert.match(custom, /<div hidden=\{tab !== 'compose'\}>\s*<ComposeTab/, 'and a look at the other tab does not lose it');
  // Not asked about while it installs, so an install that fails after the page was left keeps it.
  assert.match(custom, /if \(!form\.current\) unfinished = \{ name: vars\.name, compose: vars\.compose, env \};/);
  assert.match(custom, /useState<'community' \| 'compose'>\(unfinished \? 'compose' : 'community'\)/, 'and the page opens on it');
  for (const box of ['name', 'compose', 'env']) assert.ok(custom.includes(`useState(unfinished?.${box} ?? '')`), box);
});

test('TEXT THAT IS NOT SAVED IS ASKED ABOUT however it is left', () => {
  assert.match(files, /const leaving = dirty && url\.panel !== openFile;/, 'another file, the close button, Escape, Back');
  assert.match(files, /if \(!dirty && url\.panel !== openFile\) setOpenFile\(url\.panel\);/, 'the text stays on screen until it is answered');
  assert.equal(files.match(/letGo\(full\) && /g)?.length, 2, 'renaming or deleting the open file asks first');
  const viewer = read('components', 'FileViewer.tsx');
  assert.match(viewer, /<SaveBar\s+dirty=\{dirty\}/, 'and leaving the page');
  assert.match(viewer, /utils\.files\.read\.setData\(\{ path: vars\.path \}/, 'a saved file opens again as it was saved');
  assert.match(viewer, /if \(read\.error && !read\.data\) return/, 'a later read that fails leaves the text, and the question, where they are');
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

test('a wrong password is said under the password, anything else above the button', () => {
  assert.match(auth, /const wrong = err instanceof TRPCClientError && err\.data\?\.code === 'UNAUTHORIZED';\s*setError\(\{ at: wrong \? 'password' : undefined,/);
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

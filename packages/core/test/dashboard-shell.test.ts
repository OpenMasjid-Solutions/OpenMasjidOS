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

test('what stands in for a page has room round it, and no bar is drawn over a page', () => {
  const css = read('console', 'shell', 'shell.css');
  assert.match(css, /\.c-main > :not\(\.c-page\) \{[^}]*padding:/);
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

test('“Display running” counts the apps that are running, not the ones that answer or should be, and none at all when Docker can’t be asked', () => {
  const src = read('routes', 'dashboard', 'Fleet.tsx');
  assert.match(src, /const known = theirs\.filter\(\(a\) => a\.running \|\| a\.status === 'stopped'\);/);
  assert.match(src, /good: known\.length \? known\.filter\(\(a\) => a\.running\)\.length : null,/);
});

test('NO PAGE CALLS AN APP OFF WHEN DOCKER COULD NOT BE ASKED ABOUT IT', () => {
  // `offWords` is where that is decided (console-apps.test.ts). Said without it, an app that is fine reads as turned off.
  const said = fs
    .readdirSync(UI, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && fs.readFileSync(path.join(UI, f), 'utf8').includes("'console.apps.off'"))
    .map((f) => f.replace(/\\/g, '/'));
  // Apps.tsx names its filter with it.
  assert.deepEqual(said.sort(), ['lib/device-rows.ts', 'routes/Apps.tsx']);
  assert.equal(read('routes', 'Apps.tsx').split("t('console.apps.off')").length, 2, 'the filter, and nothing else');
  assert.match(read('routes', 'Dashboard.tsx'), /failed=\{installed\.isError \|\| unread \|\|/, 'and the all-clear is not given');
});

test('WHAT THE STRIP SAYS OVER A WEEK OR A MONTH IS “AT LEAST”, AND A DAY WITHOUT A TIME', () => {
  assert.match(
    read('routes', 'dashboard', 'History.tsx'),
    /offUntil === null\s*\? t\('console\.\w+\.upOff',[^\n]*'full'[^\n]*\n\s*: t\('console\.\w+\.upOffLeast',[^\n]*'date'/,
  );
});

test('THE DASHBOARD IS ABOUT THE SERVER: its chart comes first, and the internet is one line at the side', () => {
  assert.match(read('routes', 'Dashboard.tsx'), /<OnScreens [^\n]*\n\s*<History [^\n]*\n\s*<Giving /);
  const card = read('routes', 'dashboard', 'ServerCard.tsx');
  assert.equal(card.match(/<Fact label=\{t\('console\.internet\./g)?.length, 1);
  // A time is only ever one that was measured.
  assert.match(card, /line\.ms === null \? t\('console\.internet\.working'\) : t\('console\.internet\.workingIn', \{ n: Math\.max\(1, Math\.round\(line\.ms\)\) \}\)/);
});

test('“NEEDS ATTENTION” NEVER SAYS ALL IS WELL WHILE THE INTERNET IS DOWN, nor that there is an older copy when there is none', () => {
  const src = read('routes', 'dashboard', 'Attention.tsx');
  assert.match(src, /internet\.data\?\.state === 'offline'\) say\('internet', 'offline', null, /, 'and never measured is not down');
  assert.match(src, /const others = \[[^\]]*\binternet\b/, 'nor before it has been asked');
  assert.match(src, /copy\.lastBackupName \? t\('console\.dashboard\.backupsOlder'\) : t\('console\.dashboard\.backupsNoCopy'\)/);
  // The rows come together, and what is asked after them goes under them: nobody presses a row that has just moved.
  assert.match(src, /shown\.length > 0 && !waiting \? \(/);
  for (const late of ['alerts', 'stripe']) assert.match(src, new RegExp(`say\\(\\s*'${late}',[^;]*\\{ late: true \\}`), late);
  assert.match(src, /const asking = waiting \|\| alerts\.isPending \|\| \(kiosks && stripe\.isPending\);/, 'and all is not well before they are in');
  assert.match(src, /n\.key === 'backup' \? \{ find: t\('settings\.offsiteBackups'\) \}/, 'and the backup rows go to the backups, not to the top of Advanced');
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

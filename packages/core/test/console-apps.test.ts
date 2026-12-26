// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The console's Devices and Apps pages: what they work out for themselves, and the app actions that must stay reachable.
 * In the core's suite because packages/ui has no test runner.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { topologyEveryState, topologyFixture } from './fixtures/topology';

const req = createRequire(__filename);
const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');
const { flatten } = req(path.join(UI, 'topology', 'devices.ts')) as typeof import('../../ui/src/topology/devices');
const { deviceRows, needsALook, shortName } = req(path.join(UI, 'lib', 'device-rows.ts')) as typeof import('../../ui/src/lib/device-rows');

const rowsOf = (from: typeof topologyFixture) => {
  const { devices, links } = flatten(from.apps);
  return deviceRows(devices, links);
};
const row = (from: typeof topologyFixture, id: string) => {
  const found = rowsOf(from).find((r) => r.device.id === id);
  assert.ok(found, id);
  return found;
};

test('every device has one row, but for timetables and the card readers in their kiosk’s row', () => {
  const { devices } = flatten(topologyFixture.apps);
  const rows = rowsOf(topologyFixture);
  assert.equal(rows.length, 14);
  const inRows = rows.flatMap((r) => [r.device, ...r.readers]).map((d) => d.key);
  assert.deepEqual(inRows.sort(), devices.filter((d) => d.kind !== 'timetable').map((d) => d.key).sort(), 'none lost, none twice');
});

test('offline comes first, then what needs attention, what we can’t tell, what works, and what is not in use', () => {
  const states = rowsOf(topologyEveryState).map((r) => r.state);
  const order = ['offline', 'attention', 'unknown', 'ok', 'idle'];
  assert.deepEqual([...new Set(states)], order);
});

test('A KIOSK THAT IS FINE WITH A CARD READER THAT IS NOT needs attention, and says which', () => {
  const flat = row(topologyFixture, 'k2');
  assert.equal(flat.device.state, 'ok', 'the kiosk itself is fine');
  assert.equal(flat.state, 'attention');
  assert.equal(flat.about.id, 'k2-reader');

  const off = row(topologyFixture, 'k3');
  assert.equal(off.state, 'offline', 'a kiosk that is off is not softened by its reader');
  assert.equal(off.about, off.device);

  const fine = row(topologyFixture, 'k1');
  assert.deepEqual([fine.state, fine.about], ['ok', fine.device]);
});

test('a camera’s row names the screens it is on, and a screen’s what it shows', () => {
  const links = topologyFixture.apps.flatMap((a) => a.snapshot?.links ?? []).filter((l) => l.type === 'shows');
  assert.ok(links.length > 0);
  for (const { from, to } of links) {
    const rows = rowsOf(topologyFixture);
    for (const [one, other] of [[from, to], [to, from]]) {
      const r = rows.find((x) => x.device.id === one);
      if (r) assert.ok(r.linked.some((d) => d.id === other), `${one} and ${other}`);
    }
  }
});

test('the dot on Devices is for something to go and see to, and stays quiet when nobody could tell us', () => {
  const { devices } = flatten(topologyEveryState.apps);
  assert.deepEqual([...new Set(devices.filter(needsALook).map((d) => d.state))].sort(), ['attention', 'offline']);
  assert.ok(!devices.filter(needsALook).some((d) => d.kind === 'timetable'));
  const rail = read('console', 'shell', 'Rail.tsx');
  assert.match(rail, /const trouble = !devices\.isError && !!devices\.data\?\.devices\.some\(needsALook\);/);
  assert.match(rail, /to === '\/devices' && trouble && \(/);
});

test('an app has its short name beside its devices, as in the top bar, so two can be told apart in a narrow column', () => {
  assert.equal(shortName({ name: 'OpenMasjid Display' }), 'Display');
  assert.equal(shortName({ name: 'My OpenMasjid radio' }), 'My OpenMasjid radio');
  assert.equal(shortName({ name: 'OpenMasjid' }), 'OpenMasjid', 'never nothing at all');
});

test('AN APP THAT COULDN’T TELL US ABOUT ITS DEVICES IS NOT AN APP WITH NONE', () => {
  const page = read('routes', 'Devices.tsx');
  assert.match(page, /const unsure = !rows\.length && apps\.some\(\(a\) => a\.status !== 'ok'\);/);
  assert.match(page, /data && !unsure \? t\('console\.devices\.count'/, 'no "0 devices"');
  assert.match(page, /unsure \? 'console\.devices\.unsureTitle' : 'console\.devices\.emptyTitle'/, 'and no "No devices yet"');
  assert.match(page, /unsure \? 'console\.devices\.unsureBody' : 'console\.devices\.emptyBody'/);
  assert.match(page, /app\.status === 'stopped' && row\?\.running \? 'unreachable'/, 'nor is one just turned on still called off');
  assert.match(page, /const button = [^;]*?=>\s+row && \(/, 'a button that could do nothing is not there');
});

// ── Updates that run in the panel ────────────────────────────────────────────

test('AN UPDATE GOES ON WITHOUT ITS PANEL, AND A SECOND PRESS NEVER STARTS A SECOND ONE', () => {
  const opened: FakeSocket[] = [];
  class FakeSocket {
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    onclose?: (e: { code: number }) => void;
    constructor(readonly url: string) {
      opened.push(this);
    }
  }
  const before = { window: Reflect.get(globalThis, 'window'), WebSocket: globalThis.WebSocket };
  Object.assign(globalThis, { window: { location: { protocol: 'https:', host: 'box.example' } }, WebSocket: FakeSocket });
  try {
    // `any`: its types would bring session.ts, which needs the browser's, into the core's typecheck.
    const { appUpdates, onAppUpdates, startAppUpdate } = req(path.join(UI, 'lib', 'app-updates.ts'));
    const ended: string[] = [];
    let told = 0;
    const leave = onAppUpdates(() => told++);

    startAppUpdate('display', (e: string) => ended.push(e));
    startAppUpdate('display', (e: string) => ended.push(e));
    assert.equal(opened.length, 1, 'one socket: the server would refuse a second, but nobody should see that');
    assert.match(opened[0].url, /^wss:\/\/box\.example\/api\/apps\/update\?id=display/);
    assert.deepEqual(appUpdates().display, { lines: '', ending: null });

    opened[0].onopen?.();
    opened[0].onmessage?.({ data: 'Downloading\n' });
    leave(); // the panel is closed
    startAppUpdate('kiosk', (e: string) => ended.push(e)); // and another app's update starts meanwhile
    opened[0].onmessage?.({ data: 'Starting\n' });
    assert.deepEqual(appUpdates().display, { lines: 'Downloading\nStarting\n', ending: null }, 'nothing said meanwhile is lost');
    assert.ok(told > 0);

    opened[0].onclose?.({ code: 1000 });
    opened[1].onclose?.({ code: 1006 }); // never connected
    assert.deepEqual(ended, ['updated', 'unreachable']);
    assert.deepEqual(appUpdates().display, { lines: 'Downloading\nStarting\n', ending: 'updated' }, 'and it is still there to read');

    startAppUpdate('display', () => {});
    assert.equal(opened.length, 3, 'one that has ended can be started again');
    assert.deepEqual(appUpdates().display, { lines: '', ending: null }, 'with lines of its own');
  } finally {
    Object.assign(globalThis, before);
  }
});

test('every way an update can end has words, and the panel and the toast use the same ones', () => {
  const en = JSON.parse(read('lib', 'i18n', 'en.json')) as { console: { apps: { ended: Record<string, string> } } };
  const endings = [...read('lib', 'update-endings.ts').matchAll(/'(updated|unchanged|notRunning|stopped|lost|unreachable)'/g)].map((m) => m[1]);
  assert.equal(new Set(endings).size, 6);
  assert.deepEqual(Object.keys(en.console.apps.ended).sort(), [...new Set(endings)].sort());
  assert.match(read('lib', 'appActions.tsx'), /showToast\(ended\(app, ending\)/);
  assert.match(read('routes', 'Apps.tsx'), /\{updates\.ended\(app, run\.ending\)\}/);
  // Also what the server answers when the top bar's window, or somebody else, is updating it right now.
  assert.doesNotMatch(en.console.apps.ended.unchanged, /not updated/);
});

test('updating every app is locked in its window until it ends, as it is from the top bar', () => {
  assert.match(read('routes', 'Apps.tsx'), /dedupeKey: 'update:all-apps',\s+wide: true,\s+locked: true,/);
});

// ── The app actions ──────────────────────────────────────────────────────────

const actions = read('lib', 'appActions.tsx');

test('ONE LIST OF ACTIONS: the menu, the panel and the old dashboard’s card all show it', () => {
  for (const [file, what] of [
    [read('routes', 'Apps.tsx'), 'the Apps page'],
    [read('components', 'AppCard.tsx'), 'the card'],
  ]) {
    assert.match(file, /useAppActions\(/, what);
    assert.match(file, /<AppMenu\b/, what);
    assert.doesNotMatch(file, /trpc\.apps\.(start|stop|restart|remove)\b/, `${what} has no second way to do it`);
  }
  for (const id of ['open', 'restart', 'stop', 'start', 'shell', 'logs', 'checkUpdate', 'pin', 'uninstall']) {
    assert.ok(actions.includes(`id: '${id}', label:`) || actions.includes(`id: '${id}',\n`), id);
  }
});

test('AN APP IS NEVER SHOWN AS IT WAS BEFORE WHAT WAS JUST DONE TO IT', () => {
  // The list takes a second or two. Without waiting for it the row said "Running" beside "… is turned off."
  assert.match(actions, /const refresh = \(\) => Promise\.all\(\[utils\.apps\.list\.invalidate\(\), /);
  assert.match(actions, /finally \{\s+await refresh\(\);\s+setWorking\(/);
  // The panel first, or it would say the app can't be found.
  assert.match(actions, /onUninstalled\?\.\(ask\.app\);\s+await refresh\(\);/);
});

test('while an app is being updated it can be turned off, and nothing else that changes it can be pressed', () => {
  assert.match(actions, /!\['open', 'logs', 'shell', 'pin'\]\.includes\(id\) && \(!!working\[app\.id\] \|\| \(updating\(app\.id\) && id !== 'stop'\)\)/);
  assert.match(actions, /disabled=\{actions\.waits\(app, a\)\}/, 'the menu');
  assert.equal(read('routes', 'Apps.tsx').match(/actions\.waits\(app, /g)?.length, 3, 'the row, the panel’s first button and its Settings tab');
});

test('ONE APP WITH A RECORD NOBODY UNDERSTANDS DOES NOT TAKE THE PAGE DOWN', () => {
  assert.match(actions, /export const tagOf = \(\{ kind \}: InstalledApp\) => TAG\[kind\] \?\? TAG\.custom;/);
  assert.equal(actions.match(/TAG\[/g)?.length, 1, 'and there is no other way to its tag');
  assert.doesNotMatch(actions, /export const TAG\b/);
});

test('NO APP IS CALLED SHARED ONLINE BEFORE THERE IS AN INTERNET ADDRESS TO SHARE IT AT', () => {
  const page = read('routes', 'Apps.tsx');
  assert.match(page, /return !cf \|\| \(cf\.enabled && !!cf\.domain\);/);
  assert.match(page, /const onlineAt = \(app: InstalledApp\) => \(app\.exposed && sharesOnline \? /);
  assert.match(page, /cell: \(app\) => onlineAt\(app\) \?\? '-'/, 'the column');
  assert.equal(page.match(/facts\(\w+, onlineAt\(/g)?.length, 2, 'the filter and its counts');
  assert.match(page, /sharesOnline \? 'settings\.cfExposedOn' : 'appDetail\.internetPending'/, 'and the toast');
});

test('sharing is asked about again until the server answers', () => {
  assert.match(read('routes', 'Apps.tsx'), /cloudflare\.routes\.useQuery\(undefined, \{ refetchInterval: \(q\) => !q\.state\.data && 8_000 \}\)/);
});

test('an app’s logs are asked for only while somebody can see them', () => {
  const logs = read('components', 'AppLogs.tsx');
  assert.match(logs, /const live = useWindowVisible\(\) && !paused;/);
  assert.match(logs, /refetchInterval: live \? 3000 : false/);
});

test('THIS PACKAGE’S STYLES STAY IN IT: every page loads them, for the old dashboard’s log window', () => {
  const css = read('routes', 'devices-apps.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].trim().split(/,(?![^(]*\))/));
  assert.ok(selectors.length > 15);
  for (const s of selectors) assert.match(s, /\.(apps-|app-logs|app-review)/, s);
});

test('UNINSTALLING NEVER DELETES DATA UNLESS THE BOX WAS TICKED FOR THAT APP, THAT TIME', () => {
  const opens = [...actions.matchAll(/setAsk\(\{ what: '(uninstall|review)', app, ticked: (\w+) \}\)/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(opens.sort(), [['review', 'false'], ['uninstall', 'false']], 'each opens with its box off');
  assert.match(actions, /remove\.mutateAsync\(\{ id: ask\.app\.id, deleteData: ask\.ticked \}\)/);
  assert.match(actions, /title=\{t\('appCard\.removeTitle', \{ name \}\)\}/, 'and it asks first');
});

test('AN APP HELD AFTER A RESTORE NEVER STARTS FROM A PLAIN CLICK', () => {
  assert.match(actions, /run: \(\) => \(held \? setAsk\(\{ what: 'review'/);
  assert.equal(actions.match(/startNow\(ask\.app, true\)/g)?.length, 1, 'only the review dialog agrees to the risk');
  assert.equal(actions.match(/acknowledgeRisk/g)?.length, 2, 'the parameter and the call, and nowhere it is assumed');
  const dialog = read('components', 'AppReviewDialog.tsx');
  assert.match(dialog, /disabled=\{!acknowledged\}/);
  assert.match(read('routes', 'Apps.tsx'), /app\.review\.reasons\.map/, 'the panel says why');
});

test('an app that could not be checked is never called up to date', () => {
  assert.match(actions, /else if \(check\.latest === null\) showToast\(t\('console\.apps\.cantCheck'/);
});

test('an app the platform runs itself is never listed, and its panel offers nothing that is Settings’ job', () => {
  const page = read('routes', 'Apps.tsx');
  assert.match(page, /const apps = installed\.data\?\.filter\(\(a\) => !a\.managed\) \?\? \[\];/);
  assert.match(page, /rows=\{rows\}/);
  assert.match(page, /const rows = apps\.filter\(/);
  assert.match(actions, /const settingsOnly = \['checkUpdate', 'pin', 'uninstall', 'shell'\];/);
});

test('/apps/<id>, in a bookmark or an alert already sent, still opens that app', () => {
  const root = read('Root.tsx');
  assert.match(root, /path="\/apps\/:id" element=\{<ToAppPanel \/>\}/);
  assert.match(read('routes', 'Apps.tsx'), /const params = new URLSearchParams\(useLocation\(\)\.search\);\s+params\.set\('panel', id\);/, 'other parameters stay');
});

test('nobody is told to pin an app to a dock that is no longer there', () => {
  const en = JSON.parse(read('lib', 'i18n', 'en.json')) as { actions: Record<string, string> };
  assert.equal(en.actions.pin, 'Pin to top bar');
  assert.equal(en.actions.unpin, 'Remove from top bar');
});

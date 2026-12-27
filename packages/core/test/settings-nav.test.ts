// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Settings is split into sections, and the two ways that can silently break.
 *
 * It used to be eleven panels stacked on one scrolling page. Splitting them into
 * addressable sections is a better page, but it introduces a failure the old layout
 * could not have: a panel can now be **orphaned** — still defined, still compiling, just
 * never rendered because no section gates it in. Nothing catches that. `tsc` sees a used
 * component, the tests pass, the build is clean, and a masjid simply cannot find their
 * Stripe keys any more.
 *
 * So this reads the source and checks the wiring end to end: every section in the nav
 * renders something, every section has a label, and every panel that existed is still
 * reachable from somewhere.
 *
 * Structural, like `theme-tokens.test.ts` and `i18n-keys.test.ts`, and in the core's
 * suite for the same reason — it is the only suite that runs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
// The shell: the gates and the dialogs.
const settings = fs.readFileSync(path.join(UI, 'routes', 'Settings.tsx'), 'utf8');
// The panels the shell renders, one file each.
const PANES = path.join(UI, 'routes', 'settings');
const sections = fs.readFileSync(path.join(PANES, 'sections.ts'), 'utf8');
const whatsapp = fs.readFileSync(path.join(PANES, 'WhatsAppPanel.tsx'), 'utf8');
const messaging = fs.readFileSync(path.join(PANES, 'MessagingPane.tsx'), 'utf8');
const en = JSON.parse(fs.readFileSync(path.join(UI, 'lib', 'i18n', 'en.json'), 'utf8')) as {
  settings: { nav?: Record<string, string>; whatsappTab?: Record<string, string> };
  messaging: { tab: Record<string, string> };
};

/** Every .tsx file under `dir`, subdirectories included. */
function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
  });
}

/** The ids declared in the SECTIONS table, read from the source itself. */
function sectionIds(): string[] {
  const block = sections.slice(sections.indexOf('const SECTIONS = ['), sections.indexOf('] as const;'));
  return [...block.matchAll(/id:\s*'([a-z]+)'/g)].map((m) => m[1]!);
}

/** The tabs of Settings → Messaging, read the same way. */
function messagingTabs(): string[] {
  const block = messaging.slice(messaging.indexOf('const TABS = ['), messaging.indexOf('] as const;'));
  return [...block.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!);
}

test('the section table is not empty (the test below is worthless if it is)', () => {
  const ids = sectionIds();
  assert.ok(ids.length >= 5, `expected the SECTIONS table to parse, got ${JSON.stringify(ids)}`);
});

test('EVERY section in the nav actually renders something', () => {
  // The orphan case: an entry in the nav whose pane is empty, because nothing is gated
  // on it. You can click it, the URL changes, and you get a blank page.
  for (const id of sectionIds()) {
    assert.match(
      settings,
      new RegExp(`show\\('${id}'\\)`),
      `the nav offers "${id}" but nothing is rendered under show('${id}') — that section would be blank`,
    );
  }
});

test('every section has a label, and there are no labels for sections that do not exist', () => {
  const ids = sectionIds();
  const nav = en.settings.nav ?? {};
  for (const id of ids) {
    assert.ok(nav[id], `settings.nav.${id} is missing from en.json — the nav would show the raw key`);
  }
  // The other direction, so a removed section does not leave a dead string behind.
  for (const key of Object.keys(nav)) {
    assert.ok(ids.includes(key), `settings.nav.${key} has no matching section`);
  }
});

test('NO PANEL WAS ORPHANED by the split', () => {
  // Each of these was reachable on the old single page. If a future reshuffle drops one
  // out of every section gate, the setting disappears from the product with nothing
  // failing — this is the only thing that would notice.
  const panels = [
    'BrandingPanel',
    'ChangePassword',
    'TwoFactorPanel',
    'NotificationsPanel',
    'EmailPanel',
    'MessagingPane',
    'WhatsAppPanel',
    'WhatsAppGroups',
    'WhatsAppCommands',
    'DiscordPanel',
    'SignalPanel',
    'PeoplePanel',
    'AssistantPanel',
    'AlertsPanel',
    'StripePanel',
    'CloudflarePanel',
    'ScheduledBackupPanel',
    'UpdateChannel',
    'NetworkRow',
    'SslSection',
    'SshAccess',
  ];
  // The shell, every panel file and the Alerts page: a panel may be rendered by another
  // panel (the logo by the Appearance pane), as Groups and Commands always were.
  const files = [path.join(UI, 'routes', 'Alerts.tsx'), ...tsxFiles(PANES)];
  const everywhere = [settings, ...files.map((f) => fs.readFileSync(f, 'utf8'))].join('\n');
  for (const p of panels) {
    assert.match(everywhere, new RegExp(`<${p}[\\s/>]`), `${p} is defined but no longer rendered anywhere`);
  }
  // And the Appearance pane — which carries the logo panel — is itself under its gate.
  assert.match(settings, /\{show\('appearance'\) && <AppearancePane \/>\}/, 'the Appearance pane is not rendered');
});

test("the WhatsApp sub-tabs each render, and only once a phone is linked", () => {
  const tabs = en.settings.whatsappTab ?? {};
  for (const id of ['setup', 'groups', 'commands']) {
    assert.ok(tabs[id], `settings.whatsappTab.${id} is missing from en.json`);
  }
  // Groups and Commands error before a phone is linked, so both are gated on `waLinked`
  // as well as on the tab. Showing three tabs where two of them fail is worse than
  // showing none.
  assert.match(whatsapp, /waLinked && waTab === 'groups' && <WhatsAppGroups/);
  assert.match(whatsapp, /waLinked && waTab === 'commands' && <WhatsAppCommands/);
  // And the strip itself only appears then.
  assert.match(whatsapp, /\{on && waLinked && \(/);
});

test('EVERY messaging tab renders its panel, and has a label', () => {
  const tabs = messagingTabs();
  assert.deepEqual(tabs, ['whatsapp', 'discord', 'signal', 'people', 'assistant']);
  for (const id of tabs) {
    assert.match(messaging, new RegExp(`show\\('${id}'\\) && <[A-Z]`), `the "${id}" tab would be blank`);
  }
  assert.deepEqual(Object.keys(en.messaging.tab), tabs, 'every tab needs a label, and only the tabs do');
});

test('the address WhatsApp had before it was a tab still opens it', () => {
  // Every "WhatsApp needs linking again" email sent before this links to it.
  const root = fs.readFileSync(path.join(UI, 'Root.tsx'), 'utf8');
  assert.match(root, /path="\/settings\/whatsapp" element=\{<Navigate to="\/settings\/messaging\/whatsapp" replace \/>\}/);
});

test('the section routes exist, or every nav link is a 404', () => {
  const root = fs.readFileSync(path.join(UI, 'Root.tsx'), 'utf8');
  assert.match(root, /path="\/settings"/, 'bare /settings must still resolve');
  assert.match(root, /path="\/settings\/:section"/, 'the per-section route is what the nav links to');
  assert.match(root, /path="\/settings\/:section\/:tab"/, 'the messaging tabs each have their own address');
});

test('an unknown section falls back rather than showing nothing', () => {
  // A stale bookmark, or a section renamed later, must land somewhere useful. Without
  // the guard every `show()` is false and the pane renders empty.
  assert.match(settings, /isSectionId\(sectionParam\)\s*\?\s*sectionParam\s*:\s*DEFAULT_SECTION/);
});

test('the dialogs stay outside the section panes', () => {
  // Several are opened from one section and must survive navigating away — the restore
  // upload especially, which would abandon a file mid-flight if it unmounted.
  //
  // Where the pane ENDS is found by counting <div> depth from where it opens. (This used
  // to look for the first `</div>\n      </div>` in the file, which was the end of an
  // unrelated panel near the top, so it passed whatever the dialogs did.) Arrow functions
  // are blanked first, same length, so an `=>` in an attribute is not read as a tag's end.
  const src = settings.replace(/=>/g, '=~');
  const open = src.indexOf('<div className="settings-pane"');
  assert.ok(open > 0, 'expected to find the section pane');
  let depth = 0;
  let paneEnd = -1;
  const tags = /<div\b[^>]*?(\/)?>|<\/div>/g;
  tags.lastIndex = open;
  for (let m = tags.exec(src); m; m = tags.exec(src)) {
    if (m[0] === '</div>') depth--;
    else if (!m[1]) depth++;
    if (depth === 0) {
      paneEnd = m.index;
      break;
    }
  }
  assert.ok(paneEnd > open, 'expected to find where the section pane closes');
  const dialogs: Array<[string, string]> = [
    ['UpdateModal', '<UpdateModal'],
    ['RestoreModal', '<RestoreModal'],
    ['the restore confirmation', "title={t('settings.restoreConfirmTitle')}"],
    ['the reboot confirmation', "title={t('settings.rebootConfirmTitle')}"],
  ];
  for (const [name, marker] of dialogs) {
    const at = src.indexOf(marker);
    assert.ok(at > 0, `expected to find ${name}`);
    assert.ok(at > paneEnd, `${name} must render outside the section panes, not inside one`);
  }
});

test('IN-PRODUCT LINKS point at the section they name, not at bare /settings', () => {
  // Splitting Settings into panes silently broke every existing cross-page link: they all
  // pointed at `/settings`, which now renders only the Overview. A link whose own
  // text says "Settings → Payments" landing on a summary of everything is the page telling the
  // admin where it is taking them and then not doing it.
  //
  // The rail is the deliberate exception: it is the generic way in, not a link to any
  // particular setting, so bare /settings is correct there and it lives in console/.
  const routes = path.join(UI, 'routes');
  const offenders: string[] = [];
  // Subdirectories included: the Settings panels live in routes/settings/.
  for (const file of tsxFiles(routes)) {
    const src = fs.readFileSync(file, 'utf8');
    const f = path.relative(routes, file).replace(/\\/g, '/');
    src.split('\n').forEach((line, i) => {
      if (line.includes('to="/settings"')) offenders.push(`routes/${f}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'these link to bare /settings and will land on the Overview');
});

test('every section a deep link targets actually exists', () => {
  // A link to /settings/billing when the section is called "payments" falls back to
  // the Overview silently — the same failure, just spelled differently.
  const ids = sectionIds();
  const targets = new Set<string>();
  for (const dir of ['routes', 'components']) {
    for (const file of tsxFiles(path.join(UI, dir))) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/['"]\/settings\/([a-z]+(?:\/[a-z]+)?)['"]/g)) targets.add(m[1]!);
    }
  }
  for (const target of targets) {
    const [section, tab] = target.split('/');
    assert.ok(ids.includes(section!), `a link points at /settings/${target}, which is not a section`);
    if (tab) assert.ok(section === 'messaging' && messagingTabs().includes(tab), `/settings/${target} is not a tab`);
  }
  assert.ok(targets.size >= 3, 'expected the retargeted deep links to be present');
});

test('the unconfirmed-unlink notice lives OUTSIDE the linked-number block', () => {
  // It used to render inside `{linkedPhone && ...}` — and unlinking clears `linkedPhone`,
  // so the action that raises the warning unmounted it. The admin got a closed dialog, no
  // toast (suppressed on purpose, because this was meant to carry the message) and a
  // paragraph that flashed for under a second, for the one outcome where their phone may
  // still hold a device they can no longer revoke from here.
  const src = whatsapp;
  const warn = src.indexOf('{unlinkWarning && (');
  assert.ok(warn > 0, 'the warning block must exist');
  const linkedBlock = src.indexOf('{linkedPhone && showSetup && (');
  assert.ok(linkedBlock > 0, 'the linked-number block must exist');
  const linkedBlockEnd = src.indexOf('\n      )}', linkedBlock);
  assert.ok(
    warn > linkedBlockEnd,
    'the warning must render after the linked-number block closes, or unlinking unmounts it',
  );
});

test('an unconfirmed unlink is decided by `unlinked`, never by `stillLinked` alone', () => {
  // There are TWO ways to fail: a 502 (tried, could not confirm) sets `stillLinked`; not
  // reaching the gateway at all sets neither — and that is a common reason to be deleting
  // in the first place. Branching on `stillLinked` treated "we never asked" as success.
  const src = whatsapp;
  assert.match(src, /const confirmed = r\.unlinked;/, 'both handlers must key off `unlinked`');
  assert.doesNotMatch(
    src,
    /setUnlinkWarning\(r\.stillLinked\)/,
    'keying the warning off stillLinked misses the unreachable-gateway case',
  );
  assert.doesNotMatch(
    src,
    /toast\(\s*r\.stillLinked \?/,
    'the delete toast must not branch on stillLinked either',
  );
});

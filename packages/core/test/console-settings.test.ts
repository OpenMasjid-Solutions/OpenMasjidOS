// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The console's Settings and Alerts pages: every control that must still be there after the restyle.
 * In the core's suite because packages/ui has no test runner.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const PANES = path.join(UI, 'routes', 'settings');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');
const en = JSON.parse(read('lib', 'i18n', 'en.json')) as {
  settings: Record<string, unknown>;
  console: Record<string, Record<string, string>>;
};

/** Everything the two pages are made of, by file. */
const files = new Map(
  [
    ['routes', 'Settings.tsx'],
    ['routes', 'Alerts.tsx'],
    ...fs.readdirSync(PANES).filter((f) => /\.tsx?$/.test(f)).map((f) => ['routes', 'settings', f]),
    ...['TwoFactorPanel', 'UpdateChannel', 'ChannelMigrate', 'RestoreModal', 'PhoneField'].map((f) => ['components', `${f}.tsx`]),
  ].map((p) => [p.at(-1)!, read(...p)]),
);
const all = [...files.values()].join('\n');
const src = (name: string) => files.get(name) ?? assert.fail(`${name} is gone`);

test('EVERY CHANGE THE OLD PAGES COULD MAKE CAN STILL BE MADE', () => {
  const changes: Record<string, string[]> = {
    alerts: ['setChannel'],
    auth: ['changePassword', 'updateProfile'],
    'auth.twoFactor': ['begin', 'confirm', 'disable', 'regenerateBackupCodes', 'setEmailFactor'],
    backups: ['clearDestination', 'runNow', 'setDestination', 'test', 'update'],
    cloudflare: ['clear', 'save', 'setEnabled', 'setExposed', 'setPath', 'setRemoteAdmin'],
    commands: ['addPerson', 'probe', 'removePerson', 'setEnabled', 'setScope'],
    email: ['save', 'test'],
    notifications: ['test'],
    settings: ['update'],
    stripe: ['remove', 'save'],
    system: ['addSshKey', 'freeSpace', 'reboot', 'reconnectApps', 'regenerateCert', 'setCustomCert', 'setUpdateChannel'],
    whatsapp: [
      'approveGroup',
      'disable',
      'discardHeld',
      'link',
      'releaseHeld',
      'renameGroup',
      'restartGateway',
      'save',
      'test',
      'testGroup',
      'unapproveGroup',
      'unlink',
    ],
  };
  for (const [router, names] of Object.entries(changes)) {
    for (const name of names) {
      const at = new RegExp(`const (\\w+) = trpc\\.${router.replace('.', '\\.')}\\.${name}\\.useMutation\\(`).exec(all);
      assert.ok(at, `nothing on Settings or Alerts can call ${router}.${name} any more`);
      // Declared and never pressed is the same as gone.
      const file = [...files.values()].find((f) => f.includes(at[0]))!;
      assert.match(file, new RegExp(`\\b${at[1]}\\.mutate(Async)?\\(`), `${router}.${name} is never called`);
    }
  }
  for (const address of ['/api/branding/logo', '/api/restore/upload', '/api/restore/run', '/api/backup', '/api/terminal/root', '/api/update', '/api/apps/update'])
    assert.ok(all.includes(address), `${address} is no longer reachable from Settings`);
});

test('WHAT CANNOT BE TAKEN BACK ASKS FIRST', () => {
  // [file, what acts, the question it waits behind]
  for (const [file, call, title] of [
    ['Settings.tsx', 'reboot.mutate(', 'settings.rebootConfirmTitle'],
    ['Settings.tsx', 'uploadAndRestore(restoreFile)', 'settings.restoreConfirmTitle'],
    ['SslSection.tsx', '.mutateAsync()', 'confirm.sslRegenerateTitle'],
    ['UpdateChannel.tsx', 'change(target)', 'settings.channelDevConfirmTitle'],
    ['CloudflarePanel.tsx', 'clear.mutateAsync(', 'console.settings.removeTunnelTitle'],
    ['StripePanel.tsx', 'remove.mutateAsync(', 'confirm.stripeRemoveTitle'],
    ['ScheduledBackupPanel.tsx', 'clearDest.mutateAsync(', 'confirm.backupRemoveTitle'],
    ['WhatsAppPanel.tsx', "save.mutateAsync({ provider: 'openwa' })", 'settings.whatsappRiskTitle'],
    ['WhatsAppPanel.tsx', 'unlink.mutateAsync(', 'settings.whatsappUnlinkTitle'],
    ['WhatsAppPanel.tsx', 'discardHeld.mutateAsync(', 'settings.whatsappHeldDiscardTitle'],
    ['WhatsAppGroups.tsx', 'testGroup.mutateAsync(', 'settings.whatsappGroupTestTitle'],
    ['WhatsAppCommands.tsx', 'setEnabled.mutateAsync({ enabled: true })', 'settings.commandsRiskTitle'],
    ['WhatsAppCommands.tsx', 'removePerson.mutateAsync(', 'settings.commandsRemoveTitle'],
  ] as const) {
    const s = src(file);
    assert.equal(s.split(call).length, 2, `${file}: ${call} must have one place that calls it`);
    const at = s.indexOf(call);
    const dialog = Math.max(s.lastIndexOf('<Confirm', at), s.lastIndexOf('<Dialog', at));
    assert.ok(dialog > 0 && s.slice(dialog, at + 400).includes(title), `${file}: ${call} no longer waits for ${title}`);
  }
  // Turning WhatsApp off asks which "off", and the tick never outlives the question.
  const wa = src('WhatsAppPanel.tsx');
  assert.match(wa, /disable\.mutate\(\{ deleteEverything: deleteAll \}\)/);
  assert.match(wa, /onClose=\{\(\) => \{\s*setAskDisable\(false\);\s*setDeleteAll\(false\);/);
});

test('A SAVED SECRET IS NEVER SHOWN, AND LEFT BLANK IT IS NEVER SENT', () => {
  // The server only ever says that one is saved, so each box starts empty and says so.
  for (const [file, saved] of [
    ['EmailPanel.tsx', ['was.hasSmtpPass', 'was.hasResendKey']],
    ['StripePanel.tsx', ['account?.hasSecret', 'account?.hasWebhook']],
    ['CloudflarePanel.tsx', ['cf.hasToken']],
    ['WhatsAppPanel.tsx', ['cfg.hasApiKey']],
  ] as const) {
    for (const flag of saved)
      assert.ok(src(file).includes(`${flag} ? t('console.settings.secretKept')`), `${file}: ${flag} must say one is saved`);
  }
  for (const [file, blank] of [
    ['EmailPanel.tsx', 'pass: form.pass || undefined'],
    ['EmailPanel.tsx', 'apiKey: form.apiKey || undefined'],
    ['CloudflarePanel.tsx', 'token: token.trim() || undefined'],
    ['WhatsAppPanel.tsx', 'apiKey: apiKey.trim() || undefined'],
  ] as const)
    assert.ok(src(file).includes(blank), `${file}: a blank box must leave the saved one alone (${blank})`);
});

test('which alert may go where is the server’s to say', () => {
  const table = src('AlertsPanel.tsx');
  assert.match(table, /r\.whatsappAvailable \?/);
  assert.doesNotMatch(table, /whatsapp-link-lost/, 'the page must not keep a list of its own');
  assert.equal(en.settings.alertsWhatsappInApp, 'Set in the app');
});

test('Settings opens on the Overview, and Alerts is still one press away', () => {
  const shell = src('Settings.tsx');
  assert.match(shell, /const DEFAULT_SECTION: SectionId = 'overview'/);
  assert.match(shell, /to: '\/alerts'/);
  // An old bookmark, and every alert email sent before the pages were split.
  assert.match(read('Root.tsx'), /path="\/settings\/alerts" element=\{<Navigate to="\/alerts" replace \/>\}/);
});

test('the logo is only asked for when there is one', () => {
  // Asking for one that isn't there answers 404, and every visit to Settings logged it.
  const pane = src('AppearancePane.tsx');
  assert.match(pane, /setPresent\(!!a\.logo\)/);
  assert.match(pane, /\{present \? \(\s*<img/, 'the picture must wait until we know there is one');
});

test('the words on these pages are plain ones', () => {
  const words = (o: Record<string, unknown>): string[] =>
    Object.values(o).flatMap((v) => (typeof v === 'string' ? [v] : words(v as Record<string, unknown>)));
  for (const w of [...words(en.settings), ...words(en.console.settings!), ...words(en.console.alerts!)]) {
    assert.doesNotMatch(w, /[—–]/, w);
    assert.doesNotMatch(w, /\(s\)/, `count it with _one and _other: ${w}`);
  }
});

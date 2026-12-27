// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Settings → Messaging: the warning in front of the AI assistant, and that every tab can be found.
 * What the server refuses without that warning is in ai-engine.test.ts. In the core's suite because
 * packages/ui has no test runner.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { hasEveryWord } from '../../ui/src/lib/search';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const read = (...p: string[]) => fs.readFileSync(path.join(UI, ...p), 'utf8');
const pane = (name: string) => read('routes', 'settings', name);
const en = JSON.parse(read('lib', 'i18n', 'en.json')) as {
  messaging: Record<'assistant' | 'tab' | 'signal' | 'discord' | 'people', Record<string, string>>;
};
const say = en.messaging.assistant;

/** The one dialog that stands in front of downloading it and of switching it on. */
const panel = pane('AssistantPanel.tsx');
const from = panel.indexOf('open={asking !== null}');
const warning = panel.slice(from, panel.indexOf('/>\n', panel.indexOf('onConfirm={', from)));

test('THE ASSISTANT IS NEITHER DOWNLOADED NOR SWITCHED ON WITHOUT ITS WARNING', () => {
  assert.ok(from > 0 && panel.lastIndexOf('<Confirm', from) > from - 40, 'the warning is a question that has to be answered');
  for (const key of ['heavyTitle', 'heavyBody', 'heavyCost', 'heavyAfter', 'heavySetUp', 'heavyEnable'])
    assert.ok(warning.includes(`t('messaging.assistant.${key}'`), `the dialog no longer says ${key}`);
  // One place does each, and it is that dialog's button.
  for (const call of ['setUp.mutateAsync({ ...use, accepted: true })', 'save.mutateAsync({ ...use, enabled: true, accepted: true })'])
    assert.ok(warning.includes(call), `${call} must wait for the warning`);
  assert.equal(panel.match(/\bsetUp\.mutate/g)?.length, 1);
  assert.equal(panel.match(/enabled: true/g)?.length, 1);
  assert.equal(panel.match(/accepted: true/g)?.length, 2);
  // Its figures are for the very thing it goes on to do.
  for (const figure of ['ramBytes', 'diskBytes']) assert.ok(warning.includes(`total('${figure}', use.model, use.voice)`), figure);
  // The switch and the button only open it, and nothing opens it by itself.
  assert.match(panel, /onChange=\{\(on\) => \(on \? setAsking\('enable'\) : save\.mutateAsync\(\{ enabled: false \}\)\)\}/);
  assert.match(panel, /onClick=\{\(\) => setAsking\('setUp'\)\}/);
  assert.match(panel, /useState<'setUp' \| 'enable' \| null>\(null\)/);
  assert.doesNotMatch(panel, /useEffect/);
  // No other page can do either.
  const others = fs
    .readdirSync(UI, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('AssistantPanel.tsx') && /trpc\.ai\.|utils\.ai\./.test(read(f)));
  assert.deepEqual(others, []);
});

test('THE WARNING SAYS WHAT IT COSTS, in plain words: optional, processor, memory, disk, and slower on a small server', () => {
  // On the page before anything is pressed, and again in the dialog.
  assert.ok(panel.indexOf("t('messaging.assistant.optional', { prefix })") < panel.indexOf('<Toggle'));
  for (const text of [`${say.optionalTitle} ${say.optional}`, `${say.heavyTitle} ${say.heavyBody} ${say.heavyCost}`]) {
    assert.match(text, /optional/i);
    for (const word of [/processor/, /memory/, /disk space/, /slow/, /N100 or N150/, /8 to 16 GB/]) assert.match(text, word);
    assert.match(text, /Commands starting with \{\{prefix\}\}/, 'and what they already have without it');
  }
  assert.match(say.optional!, /Until you set it up, nothing is downloaded and it stays off/);
  assert.match(say.heavyCost!, /\{\{ram\}\}.*\{\{disk\}\}/, 'the figures for what was chosen');
});

test('the larger model is marked as the heavier choice, and voice notes promise nothing about WhatsApp', () => {
  assert.match(panel, /m\.id === 'qwen3-4b' && <Badge tone="warn">\{t\('messaging\.assistant\.heavier'\)\}/);
  assert.match(panel, /recommended\.id === m\.id && <Badge tone="accent">\{t\('messaging\.assistant\.recommended'\)\}/);
  assert.equal(say.heavier, 'Optional, heavier');
  assert.match(panel, /hint=\{t\('messaging\.assistant\.voiceWhere'\)\}/);
  assert.match(say.voiceWhere!, /Works on Discord and Signal\. WhatsApp voice notes do not work yet/);
});

test('EVERY MESSAGING TAB IS FOUND BY BOTH SEARCHES, AND OPENED AT ITS OWN ADDRESS', () => {
  const sections = pane('sections.ts');
  const tabs = [...sections.matchAll(/^ {6}id: '([a-z]+)',$/gm)].map((m) => m[1]!);
  assert.deepEqual(tabs, Object.keys(en.messaging.tab));
  assert.match(sections, /to: `\/settings\/messaging\/\$\{tab\.id\}`/);
  // Settings: only while something is typed, or the list would show them twice over.
  const settings = read('routes', 'Settings.tsx');
  assert.match(settings, /asksForSomething\(search\) \? hasEveryWord\(search, \[i\.label, i\.under \?\? '', \.\.\.i\.inside\]\) : !i\.under/);
  assert.ok(hasEveryWord('WhatsApp  groups', ['WhatsApp', 'Messaging', 'Groups you can post to']), 'words from two of its lines');
  assert.ok(!hasEveryWord('whatsapp invoices', ['WhatsApp', 'Messaging', 'Groups you can post to']));
  assert.match(settings, /item\.under \? item\.to === pathname : item\.id === active/);
  // The top bar: "messaging" finds them all, and each says where it is.
  assert.match(read('console', 'shell', 'Search.tsx'), /also: \[t\('nav\.settings'\), server, under\],\s*about: \[server, under, /);
});

// ── Signal: one page that agrees with itself, and no linked phone anywhere ───────

test('SIGNAL SAYS ONE THING ABOUT ITS APP: "Install now" where it can be, and not two answers at once', () => {
  const signal = pane('SignalPanel.tsx');
  const core = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'signal-gateway.ts'), 'utf8');
  // The status line says only what is so. Whether the store has it is said once, beside the button.
  assert.match(core, /if \(!app\) return problem\('no-gateway', "The Signal app isn't installed yet\."\);/);
  assert.doesNotMatch(core, /problem\([^)]*App Store/);
  const { gatewayHint, gatewayMissing, gatewayInstall } = en.messaging.signal;
  assert.equal(gatewayInstall, 'Install now');
  assert.match(signal, /hint=\{inStore \|\| !catalog\.data \? t\('messaging\.signal\.gatewayHint'\) : t\('messaging\.signal\.gatewayMissing'\)\}/);
  assert.doesNotMatch(gatewayHint!, /not in|isn't in|yet/i);
  assert.match(gatewayMissing!, /isn't available .* yet/);
  assert.doesNotMatch(gatewayMissing!, /install it/i);
  assert.match(signal, /\{inStore && \(\s*<Link [^>]*to=\{`\/store\?install=\$\{SIGNAL_APP_ID\}`\}/);
  assert.match(signal, /const SIGNAL_APP_ID = 'signal-gateway'/);
});

test('NOTHING LINKS A PHONE TO SIGNAL ANY MORE: a number is registered, in two steps', () => {
  const words = JSON.stringify(en.messaging.signal);
  assert.doesNotMatch(words, /\bQR\b|linked devices?|scan|link your phone/i);
  const signal = pane('SignalPanel.tsx');
  assert.doesNotMatch(signal, /signal\.link|linkStatus|qr/i);
  for (const call of ['register', 'verify', 'cancelRegister', 'setName', 'setPin', 'unregister', 'test'])
    assert.match(signal, new RegExp(`trpc\\.signal\\.${call}\\.useMutation`), call);
});

test('THE PREFIX IS SET UNDER PEOPLE, with an example for each chat app, and Discord says what it needs', () => {
  const people = pane('PeoplePanel.tsx');
  assert.match(people, /commands\.setPrefix\.useMutation/);
  for (const key of ['exampleWhatsapp', 'exampleSignal', 'exampleDiscord']) assert.ok(people.includes(`messaging.people.${key}`), key);
  const { intentWhy } = en.messaging.discord;
  assert.match(intentWhy!, /\{\{prefix\}\}/);
  assert.ok(pane('DiscordPanel.tsx').includes('messaging.discord.intentWhy'));
  assert.match(JSON.stringify(en.messaging.discord), /Message Content Intent/);
});

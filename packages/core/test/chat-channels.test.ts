// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// One list of people, three chat apps. What must never happen: an answer on one app
// confirming a question asked on another, or an account on one passing for a person on
// another.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-channels-'));
process.env.OPENMASJID_DATA_DIR = dataDir;
const configDir = path.join(dataDir, 'config');
fs.mkdirSync(configDir, { recursive: true });

// eslint-disable-next-line @typescript-eslint/no-require-imports -- OPENMASJID_DATA_DIR must be set first
const req = require;
const store = req('../src/store/commands') as typeof import('../src/store/commands');
const discord = req('../src/store/discord') as typeof import('../src/store/discord');
const signal = req('../src/store/signal') as typeof import('../src/store/signal');
const pairing = req('../src/commands/pairing') as typeof import('../src/commands/pairing');
const convo = req('../src/commands/conversation') as typeof import('../src/commands/conversation');
const channels = req('../src/commands/channels') as typeof import('../src/commands/channels');
const auth = req('../src/auth/store') as typeof import('../src/auth/store');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const { commandsRouter } = req('../src/trpc/routers/commands') as typeof import('../src/trpc/routers/commands');
const { gateMessage, __resetGateForTests } = req('../src/commands/gate') as typeof import('../src/commands/gate');
type Msg = Parameters<typeof gateMessage>[0];

const PHONE = '15550101234';
const DISCORD = '123456789012345678';
const SIGNAL = '0b6f1e2a-1111-4222-8333-444455556666';
const NOW = 1_760_000_000_000;
let seq = 0;

function msg(channel: Msg['channel'], senderId: string, body: string, over: Partial<Msg> = {}): Msg {
  return {
    id: `m${++seq}`, channel, senderId, chatId: senderId, authorId: null, fromMe: false, isDirect: true,
    timestampMs: NOW, body, type: 'text', hasMedia: false, shape: channel, senderJid: null, ...over,
  };
}
const at = { now: NOW, connectedAt: NOW - 60_000 };

beforeEach(() => {
  for (const p of [...store.listCommandPeople()]) store.removeCommandPerson(p.id);
  store.setCommandsEnabled(true);
  discord.saveDiscordConfig({ enabled: true, token: 'bot-token' });
  signal.saveSignalConfig({ enabled: true });
  convo.resetConversations();
  __resetGateForTests();
});

test('A COMMANDS.JSON FROM BEFORE DISCORD AND SIGNAL READS EXACTLY AS IT DID', () => {
  fs.writeFileSync(
    path.join(configDir, 'commands.json'),
    JSON.stringify({ commands: { enabled: true, people: [{ phone: PHONE, label: 'Yusuf', scopes: ['os:read'], addedAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null }] } }),
  );
  store.reloadCommandConfig();
  const [p] = store.listCommandPeople();
  assert.equal(p!.phone, PHONE);
  assert.equal(p!.id, PHONE, 'and it keeps one id across loads, without being rewritten');
  assert.deepEqual([p!.discordId, p!.signalId], [null, null]);
  assert.deepEqual(p!.scopes, ['os:read']);
  assert.equal(store.authoriseSender(PHONE)?.label, 'Yusuf');
});

test('Discord and Signal are off until somebody switches them on', () => {
  discord.saveDiscordConfig({ enabled: false });
  signal.saveSignalConfig({ enabled: false });
  const [p] = store.addCommandPerson(PHONE, 'Yusuf', ['os:read']);
  store.setPersonIdentity(p!.id, 'discord', DISCORD);
  for (const [channel, id] of [['discord', DISCORD], ['signal', SIGNAL]] as const) {
    const r = gateMessage(msg(channel, id, '!os stats'), at);
    assert.equal(!r.pass && r.drop, 'commands-off');
  }
  assert.equal(gateMessage(msg('whatsapp', PHONE, '!os stats'), at).pass, true, 'and WhatsApp has its own switch');
});

test('AN ACCOUNT ONLY EVER MATCHES ON ITS OWN CHANNEL', () => {
  const [p] = store.addCommandPerson(PHONE, 'Yusuf', ['os:read']);
  store.setPersonIdentity(p!.id, 'discord', DISCORD);
  assert.equal(gateMessage(msg('discord', DISCORD, '!os stats'), at).pass, true);
  for (const [channel, id] of [['discord', PHONE], ['signal', PHONE], ['signal', DISCORD], ['whatsapp', DISCORD]] as const) {
    assert.equal(gateMessage(msg(channel, id, '!os stats'), at).pass, false, `${id} on ${channel}`);
  }
});

test('one account cannot belong to two people', () => {
  const [a] = store.addCommandPerson(PHONE, 'Yusuf');
  store.addCommandPerson(null, 'Maryam');
  const b = store.listCommandPeople().find((p) => p.label === 'Maryam')!;
  store.setPersonIdentity(a!.id, 'discord', DISCORD);
  assert.throws(() => store.setPersonIdentity(b.id, 'discord', DISCORD), /already linked to Yusuf/);
});

test('A YES ON ONE CHANNEL NEVER ANSWERS A QUESTION ASKED ON ANOTHER', () => {
  const action = { kind: 'os', command: { id: 'stop' }, appId: 'display', appName: 'Display' } as never;
  // The same digits on every channel: the key is the channel AND the id.
  const keys = channels.CHAT_CHANNELS.map((c) => channels.senderKey(c, DISCORD));
  convo.setPending(keys[0]!, action, NOW);
  for (const other of keys.slice(1)) {
    assert.equal(convo.awaitingReply(other, NOW), false);
    assert.equal(convo.takeConfirmed(other, NOW).ok, false);
  }
  assert.equal(convo.takeConfirmed(keys[0]!, NOW).ok, true, 'and the real answer still works');
});

test('a code links the account it was sent from, once, and only where it was made for', () => {
  store.addCommandPerson(null, 'Maryam');
  const [p] = store.listCommandPeople();
  const { code } = pairing.createPairing('discord', p!.id, NOW);

  const wrongPlace = gateMessage(msg('signal', SIGNAL, code), at);
  assert.equal(!wrongPlace.pass && wrongPlace.drop, 'unknown-sender', 'a Discord code sent on Signal is just a stranger');
  const wrong = gateMessage(msg('discord', DISCORD, 'ZZZZZZZZ'), at);
  assert.equal(!wrong.pass && wrong.drop, 'unknown-sender', 'and so is a wrong one');

  // As people type them: lower case, with a dash and the prefix.
  const typed = `!${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`;
  const r = gateMessage(msg('discord', DISCORD, typed), at);
  assert.ok(!r.pass && r.drop === 'pairing-code' && r.code === code);
  assert.equal(pairing.takePairing(code, NOW)?.personId, p!.id);
  assert.equal(pairing.takePairing(code, NOW), null, 'spent');
  const again = gateMessage(msg('discord', '223456789012345678', code), at);
  assert.equal(!again.pass && again.drop, 'unknown-sender', 'a used code is a stranger again');
});

test('A CODE NOBODY CAN SEE ANY MORE IS NOT LEFT LIVE: linked by hand, or taken off the list', async () => {
  auth.setCredentials('admin', '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb');
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  const admin = commandsRouter.createCaller({
    username: 'admin', sessionToken: token, csrf, viaTunnel: false, handedOver: false,
  } as never);
  store.addCommandPerson(null, 'Maryam');
  const { id } = store.listCommandPeople()[0]!;

  await admin.pair({ id, channel: 'discord' });
  await admin.setIdentity({ id, channel: 'discord', value: DISCORD });
  assert.deepEqual(pairing.openPairings(Date.now()), [], 'or whoever has it could take her place');

  for (const channel of ['discord', 'signal'] as const) await admin.pair({ id, channel });
  await admin.removePerson({ id });
  assert.deepEqual(pairing.openPairings(Date.now()), []);
});

test('a code dies after ten minutes, and when another is made', () => {
  const first = pairing.createPairing('signal', 'p1', NOW).code;
  const second = pairing.createPairing('signal', 'p1', NOW).code;
  assert.equal(pairing.matchPairing('signal', first, NOW), null);
  assert.ok(pairing.matchPairing('signal', second, NOW + pairing.PAIRING_TTL_MS - 1));
  assert.equal(pairing.matchPairing('signal', second, NOW + pairing.PAIRING_TTL_MS), null);
});

test('deleting WhatsApp takes the phone numbers and leaves everybody else', () => {
  store.addCommandPerson(PHONE, 'Only WhatsApp', ['os:read']);
  store.addCommandPerson('15550109999', 'Both', ['os:read', 'os:control']);
  const both = store.listCommandPeople().find((p) => p.label === 'Both')!;
  store.setPersonIdentity(both.id, 'discord', DISCORD);
  store.clearChannelIdentities('whatsapp');
  const left = store.listCommandPeople();
  assert.deepEqual(left.map((p) => p.label), ['Both']);
  assert.equal(left[0]!.phone, null);
  assert.deepEqual(left[0]!.scopes, ['os:read', 'os:control']);
  assert.equal(store.authoriseSender(DISCORD, 'discord')?.id, both.id);
});

test('removing a chat app keeps somebody who has not linked an account anywhere yet', () => {
  store.addCommandPerson(null, 'New', ['os:read']);
  store.addCommandPerson(null, 'Only Discord', ['os:read']);
  store.setPersonIdentity(store.listCommandPeople().find((p) => p.label === 'Only Discord')!.id, 'discord', DISCORD);
  store.clearChannelIdentities('discord');
  assert.deepEqual(store.listCommandPeople().map((p) => p.label), ['New']);
});

test('with the assistant off, plain words from a listed person are still just conversation', () => {
  const [p] = store.addCommandPerson(PHONE, 'Yusuf', ['os:read']);
  store.setPersonIdentity(p!.id, 'signal', SIGNAL);
  for (const [channel, id] of [['whatsapp', PHONE], ['signal', SIGNAL]] as const) {
    const r = gateMessage(msg(channel, id, 'is the server ok?'), at);
    assert.equal(!r.pass && r.drop, 'no-prefix');
  }
});

test('A VOICE NOTE IS DROPPED UNREAD WHILE VOICE NOTES ARE OFF', () => {
  store.addCommandPerson(PHONE, 'Yusuf', ['os:read']);
  let fetched = 0;
  const voice = { mimeType: 'audio/ogg', bytes: 10, seconds: 2, fetch: async () => { fetched++; return Buffer.alloc(0); } };
  const r = gateMessage(msg('whatsapp', PHONE, '', { voice }), at);
  assert.equal(!r.pass && r.drop, 'not-text');
  assert.equal(fetched, 0);
});

test('tokens stay on the server: 0600 on disk, "is set" everywhere else', () => {
  discord.saveDiscordConfig({ token: 'super-secret-token' });
  signal.saveSignalConfig({ token: 'signal-secret-token' });
  assert.ok(!JSON.stringify(discord.getDiscordConfigPublic()).includes('super-secret'));
  assert.ok(!JSON.stringify(signal.getSignalConfigPublic()).includes('signal-secret'));
  if (process.platform === 'win32') return;
  for (const f of ['discord.json', 'signal.json', 'commands.json']) {
    assert.equal(fs.statSync(path.join(configDir, f)).mode & 0o777, 0o600, f);
  }
});

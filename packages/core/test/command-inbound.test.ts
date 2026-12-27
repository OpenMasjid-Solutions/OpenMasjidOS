// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The inbound path: reading a message off the gateway, and the ordered gate that
 * decides whether it is allowed to do anything.
 *
 * OpenWA's real-time event payload is NOT in its public API docs, so the normaliser
 * is written to accept several plausible shapes and to fail closed on the rest. These
 * tests are the specification of "fail closed" — each one is a way a partially
 * understood payload could otherwise have been treated as a valid command.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-inb-'));
process.env.OPENMASJID_DATA_DIR = dataDir;

const req = createRequire(__filename);
const store = req('../src/store/commands') as typeof import('../src/store/commands');
const { normaliseInbound } = req('../src/commands/normalise') as typeof import('../src/commands/normalise');
const { gate, gateMessage, __resetGateForTests, REPLAY_QUIET_MS, MAX_AGE_MS } =
  req('../src/commands/gate') as typeof import('../src/commands/gate');
const convo = req('../src/commands/conversation') as typeof import('../src/commands/conversation');
const { isMessageEvent } = req('../src/notify/whatsapp-inbound') as typeof import('../src/notify/whatsapp-inbound');

const ALICE = '15550101234';
const ALICE_KEY = 'whatsapp:15550101234';
const NOW = 1_700_000_000_000;
/** Far enough after connect that the replay window and the no-timestamp rule pass. */
const CONNECTED = NOW - 10 * 60_000;

function enable(): void {
  fs.rmSync(path.join(dataDir, 'config', 'commands.json'), { force: true });
  store.reloadCommandConfig();
  store.setCommandsEnabled(true);
  store.addCommandPerson(ALICE, 'Alice', [store.OS_READ, store.OS_CONTROL]);
  __resetGateForTests();
  convo.resetConversations();
}

/** A well-formed 1:1 text message from Alice. */
function msg(over: Record<string, unknown> = {}): unknown[] {
  return [{ id: `m${Math.random()}`, chatId: `${ALICE}@c.us`, body: '!os stats', fromMe: false, timestamp: Math.floor(NOW / 1000), type: 'chat', ...over }];
}

const run = (args: unknown[], now = NOW) => gate(args, { now, connectedAt: CONNECTED });

// ── event-name filtering ─────────────────────────────────────────────────────────

test('the event filter takes messages and rejects everything that only sounds like one', () => {
  for (const e of ['message', 'messages', 'message.received', 'wa:new-message', 'session.message', 'onMessage']) {
    assert.equal(isMessageEvent(e), true, `${e} should be a message`);
  }
  // message.ack matters most: treating it as a message would re-execute a command on
  // every delivery receipt of our own reply.
  for (const e of ['message.ack', 'message.status', 'message.reaction.add', 'message.edited', 'presence.update', 'call.incoming', 'group.participant.add', 'session.status']) {
    assert.equal(isMessageEvent(e), false, `${e} must NOT be a message`);
  }
});

// ── the normaliser ───────────────────────────────────────────────────────────────

test('several plausible payload shapes all read the same', () => {
  const shapes: unknown[][] = [
    [{ chatId: `${ALICE}@c.us`, body: 'hi', fromMe: false }],
    [{ from: `${ALICE}@c.us`, text: 'hi', fromMe: false }],
    [{ data: { chatId: `${ALICE}@c.us`, body: 'hi', fromMe: false } }],
    [{ key: { remoteJid: `${ALICE}@c.us`, fromMe: false }, message: { conversation: 'hi' } }],
    [[{ chatId: `${ALICE}@c.us`, body: 'hi', fromMe: false }]],
  ];
  for (const s of shapes) {
    const r = normaliseInbound(s);
    assert.equal(r.ok, true, `shape not understood: ${JSON.stringify(s)}`);
    if (r.ok) {
      assert.equal(r.msg.body, 'hi');
      assert.equal(r.msg.senderId, ALICE);
      assert.equal(r.msg.isDirect, true);
    }
  }
});

test('an absent fromMe means OURS, so a reply can never loop back in', () => {
  const r = normaliseInbound([{ chatId: `${ALICE}@c.us`, body: '!os stats' }]);
  assert.equal(r.ok && r.msg.fromMe, true, 'unknown must read as our own message');
});

test('a device suffix on the sender is still the same person', () => {
  const r = normaliseInbound([{ chatId: `${ALICE}:12@c.us`, body: 'hi', fromMe: false }]);
  assert.equal(r.ok && r.msg.senderId, ALICE);
  assert.equal(r.ok && r.msg.isDirect, true);
});

test('address spaces that are not a phone are refused, not guessed at', () => {
  // A negative "not @g.us" test would let every one of these through.
  for (const jid of [`${ALICE}@g.us`, '123456@lid', '999@newsletter', 'status@broadcast', `${ALICE}@broadcast`]) {
    const r = normaliseInbound([{ chatId: jid, body: 'hi', fromMe: false }]);
    assert.equal(r.ok && r.msg.isDirect, false, `${jid} must not be direct`);
    assert.equal(r.ok && r.msg.senderId, null, `${jid} must not yield a number`);
  }
});

test('a separate author means a group shape, whatever the chat id looks like', () => {
  const r = normaliseInbound([{ chatId: `${ALICE}@c.us`, author: '447700900123@c.us', body: 'hi', fromMe: false }]);
  assert.equal(r.ok && r.msg.isDirect, false);
});

test('seconds and milliseconds are both understood', () => {
  const secs = normaliseInbound([{ chatId: `${ALICE}@c.us`, body: 'hi', fromMe: false, timestamp: 1_700_000_000 }]);
  const ms = normaliseInbound([{ chatId: `${ALICE}@c.us`, body: 'hi', fromMe: false, timestamp: 1_700_000_000_000 }]);
  assert.equal(secs.ok && secs.msg.timestampMs, 1_700_000_000_000);
  assert.equal(ms.ok && ms.msg.timestampMs, 1_700_000_000_000);
});

test('an unreadable payload reports its KEY NAMES only, never its values', () => {
  const r = normaliseInbound([{ mystery: 'a secret', other: 42 }]);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.deepEqual(r.keys, ['mystery', 'other']);
    assert.ok(!JSON.stringify(r).includes('a secret'), 'values must never travel to the log');
  }
  assert.equal(normaliseInbound([]).ok, false);
  assert.equal(normaliseInbound(['just a string']).ok, false);
});

// ── the gate, in order ───────────────────────────────────────────────────────────

test('the master switch is re-read per message', () => {
  enable();
  assert.equal(run(msg()).pass, true);
  store.setCommandsEnabled(false);
  const r = run(msg());
  assert.equal(r.pass, false);
  assert.equal(r.pass === false && r.drop, 'commands-off');
});

test('our own messages are dropped', () => {
  enable();
  const r = run(msg({ fromMe: true }));
  assert.equal(r.pass === false && r.drop, 'from-me');
});

test('a group message is dropped even from an authorised sender', () => {
  enable();
  // The single most important drop: a command in a group would hand the restart
  // button to every member of a 200-person announcement group.
  const r = gate(
    [{ id: 'g1', chatId: '120363012345678901@g.us', author: `${ALICE}@c.us`, body: '!os stats', fromMe: false, timestamp: Math.floor(NOW / 1000) }],
    { now: NOW, connectedAt: CONNECTED },
  );
  assert.equal(r.pass === false && r.drop, 'not-direct(g.us)', 'the reason names the address space');
});

test('media and non-text types are dropped', () => {
  enable();
  assert.equal(run(msg({ hasMedia: true }))['drop' as never], 'not-text');
  assert.equal(run(msg({ mimetype: 'image/png' }))['drop' as never], 'not-text');
  assert.equal(run(msg({ type: 'image' }))['drop' as never], 'not-text');
  assert.equal(run(msg({ type: 'sticker' }))['drop' as never], 'not-text');
  // A gateway that omits `type` entirely must still work.
  assert.equal(run(msg({ type: undefined })).pass, true);
});

test('the replay quiet window swallows a reconnect backlog', () => {
  enable();
  const justConnected = { now: NOW, connectedAt: NOW - (REPLAY_QUIET_MS - 500) };
  assert.equal(gate(msg(), justConnected)['drop' as never], 'replay-window');
  assert.equal(gate(msg(), { now: NOW, connectedAt: NOW - (REPLAY_QUIET_MS + 500) }).pass, true);
});

test('a stale or future-dated message is dropped', () => {
  enable();
  // This morning's `!os restart`, replayed after a six-hour outage.
  assert.equal(run(msg({ timestamp: Math.floor((NOW - MAX_AGE_MS - 5000) / 1000) }))['drop' as never], 'stale');
  assert.equal(run(msg({ timestamp: Math.floor((NOW + 5 * 60_000) / 1000) }))['drop' as never], 'future');
  // No timestamp is only trusted once the socket has outlived the staleness window.
  __resetGateForTests();
  assert.equal(gate(msg({ timestamp: undefined }), { now: NOW, connectedAt: NOW - 5_000 })['drop' as never], 'stale');
  __resetGateForTests();
  assert.equal(gate(msg({ timestamp: undefined }), { now: NOW, connectedAt: CONNECTED }).pass, true);
});

test('an unknown sender is dropped and gets NO reply', () => {
  enable();
  const r = run(msg({ chatId: '447700900999@c.us' }));
  assert.equal(r.pass, false);
  assert.equal(r.pass === false && r.drop, 'unknown-sender');
  // The whole outcome must carry nothing that could become a reply.
  assert.equal(r.pass === false && r.notice, undefined);
});

test('someone on the list with nothing granted gets the same silence', () => {
  // Settings adds people with nothing ticked, and they are kept on the list. There is
  // nothing they may run, so nothing reaches the executor and nothing replies.
  enable();
  const SCOPELESS = '447700900321';
  store.addCommandPerson(SCOPELESS, 'Not yet', []);
  const r = run(msg({ chatId: `${SCOPELESS}@c.us`, body: '!help' }));
  assert.equal(r.pass === false && r.drop, 'no-grants');
  assert.equal(r.pass === false && r.notice, undefined, 'nothing that could become a reply');
});

test('a command behind a zero-width space reaches the parser', () => {
  // String.trim keeps U+200B, so the gate saw no prefix and dropped a command the
  // parser would have run.
  enable();
  const r = run(msg({ body: '\u200B!os stats' }));
  assert.equal(r.pass, true);
  assert.equal(r.pass && r.msg.body, '!os stats');
});

test('a message longer than any command is dropped at the gate, unanswered', () => {
  // Where the length limit actually lives: the parser never sees a body this long.
  enable();
  const r = run(msg({ body: `!display post-notice ${'x'.repeat(600)}` }));
  assert.equal(r.pass === false && r.drop, 'too-long');
});

test('a refill keeps the part of an interval already waited', () => {
  // The bucket used to restart its clock on every refill, so a sender who waited 29
  // seconds got one token and lost the other 14 seconds of waiting.
  convo.resetConversations();
  for (let i = 0; i < 5; i++) assert.equal(convo.takeToken(ALICE_KEY, NOW), true);
  assert.equal(convo.takeToken(ALICE_KEY, NOW), false, 'empty');
  assert.equal(convo.takeToken(ALICE_KEY, NOW + 29_000), true, 'one interval: one token');
  assert.equal(convo.takeToken(ALICE_KEY, NOW + 30_000), true, 'the second interval completed at 30 s');
  assert.equal(convo.takeToken(ALICE_KEY, NOW + 30_000), false);
});

test('the same message twice runs once', () => {
  enable();
  const m = msg({ id: 'fixed-id' });
  assert.equal(run(m).pass, true);
  assert.equal(run(m)['drop' as never], 'duplicate');
  // Without an id, the content is the key — a redelivery still collides.
  const noId = msg({ id: undefined, body: '!os apps' });
  assert.equal(run(noId).pass, true);
  assert.equal(run(noId)['drop' as never], 'duplicate');
});

test('duplicate suppression sits AFTER the whitelist', () => {
  // If a stranger could fill the dedupe table, their flood would evict the entries
  // that stop a real command running twice.
  enable();
  for (let i = 0; i < 600; i++) run(msg({ id: `stranger-${i}`, chatId: '447700900999@c.us' }));
  const mine = msg({ id: 'mine' });
  assert.equal(run(mine).pass, true);
  assert.equal(run(mine)['drop' as never], 'duplicate', 'my entry was not evicted by the flood');
});

test('ordinary conversation is untouched, and does not cost a rate-limit token', () => {
  enable();
  // Five chatty messages — more than the bucket holds — then a real command.
  for (let i = 0; i < 8; i++) {
    const r = run(msg({ id: `chat-${i}`, body: `Assalamu alaikum, message ${i}` }));
    assert.equal(r.pass === false && r.drop, 'no-prefix');
  }
  assert.equal(run(msg({ id: 'cmd' })).pass, true, 'the bucket was never touched by conversation');
});

test('too many commands in a row is throttled, with one notice', () => {
  enable();
  let throttled = 0;
  let notices = 0;
  for (let i = 0; i < 10; i++) {
    const r = run(msg({ id: `c-${i}` }));
    if (r.pass === false && r.drop === 'rate-limited') {
      throttled += 1;
      if (r.notice) notices += 1;
    }
  }
  assert.ok(throttled > 0, 'the bucket must run out');
  assert.equal(notices, 1, 'exactly one "slow down", never one per message');
});

// ── conversation state ───────────────────────────────────────────────────────────

test('a confirmation code is single-use and expires', () => {
  convo.resetConversations();
  const action = { kind: 'os', command: { id: 'restart' }, appId: 'a', appName: 'A' } as never;
  const code = convo.setPending(ALICE_KEY, action, NOW);
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/, 'no 0/O/1/I to mistype');

  assert.equal(convo.takePending(ALICE_KEY, 'ZZZZ', NOW).ok, false, 'wrong code does nothing');
  assert.equal(convo.takePending(ALICE_KEY, code.toLowerCase(), NOW).ok, true, 'case-insensitive');
  assert.deepEqual(convo.takePending(ALICE_KEY, code, NOW), { ok: false, why: 'none' }, 'single use');

  const c2 = convo.setPending(ALICE_KEY, action, NOW);
  assert.deepEqual(convo.takePending(ALICE_KEY, c2, NOW + convo.CONFIRM_TTL_MS + 1), { ok: false, why: 'expired' });
});

test('asking a second question kills the first code', () => {
  // Two live codes is how the wrong one gets confirmed.
  convo.resetConversations();
  const action = { kind: 'os', command: { id: 'stop' }, appId: 'a', appName: 'A' } as never;
  const first = convo.setPending(ALICE_KEY, action, NOW);
  convo.setPending(ALICE_KEY, action, NOW);
  assert.equal(convo.takePending(ALICE_KEY, first, NOW).ok, false);
});

test('the reply window is what makes a reply structurally safe', () => {
  convo.resetConversations();
  assert.equal(convo.recentlyInbound(ALICE_KEY, NOW), false, 'never messaged us');
  convo.touch(ALICE_KEY, NOW);
  assert.equal(convo.recentlyInbound(ALICE_KEY, NOW + 60_000), true);
  assert.equal(convo.recentlyInbound(ALICE_KEY, NOW + convo.REPLY_WINDOW_MS + 1), false);
});

test('idle senders are evicted, and the map is bounded', () => {
  convo.resetConversations();
  for (let i = 0; i < 80; i++) convo.touch(`whatsapp:1555010${1000 + i}`, NOW + i);
  assert.ok(convo.__conversationSizeForTests() <= 64, 'hard cap holds');
  convo.touch(ALICE_KEY, NOW + 60 * 60_000);
  assert.equal(convo.__conversationSizeForTests(), 1, 'everything idle was swept');
});

// ── the gateway's real wire protocol ─────────────────────────────────────────────
// None of this is in OpenWA's public docs. It was read out of the gateway source
// after a first attempt connected cleanly and then received nothing at all, forever.
// Each of the three is independently sufficient to reproduce that silence, so each
// gets its own assertion rather than being covered by one happy-path test.

test('we connect to the /events namespace, not the root', () => {
  // The root namespace accepts the connection and is never emitted to, so getting
  // this wrong looks exactly like a healthy connection.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  assert.match(code, /const EVENTS_NAMESPACE = '\/events'/);
  assert.match(code, /io\(`\$\{d\.origin\}\$\{EVENTS_NAMESPACE\}`/, 'the namespace must be part of the URL');
});

test('we subscribe on connect, because rooms are the only delivery path', () => {
  // A connected socket that never subscribes belongs to zero rooms and receives
  // nothing, forever. There is no firehose and no auto-join.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  // Comments stripped first. An earlier version of this test matched prose in a
  // comment that merely MENTIONED the wildcard, and failed on a correct change.
  const onConnect = code
    .slice(code.indexOf("s.on('connect'"), code.indexOf("s.on('connect_error'"))
    .replace(/^\s*\/\/.*$/gm, '');
  assert.match(onConnect, /type: 'subscribe'/, 'connecting must be followed by subscribing');
  // The explicit SESSION id, never the session wildcard: a key scoped to particular
  // sessions is refused it, and refused as an error frame rather than a visible
  // failure. The EVENT wildcard is a different field and is deliberately used.
  assert.match(onConnect, /sessionId,/);
  assert.ok(!/sessionId: '\*'/.test(onConnect), 'must not subscribe with the session wildcard');
  assert.match(onConnect, /events: \['\*'\]/, 'subscribes to every event for this session');
});

test('the inbound filter runs on payload.event, never the channel name', () => {
  // Every frame arrives on the single channel `message`; the WhatsApp event name is
  // inside the payload. Filtering on the channel would match every frame — including
  // message.ack, which fires for every message WE send, so a command would re-run on
  // the delivery receipt of its own reply.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  assert.match(code, /const FRAME_CHANNEL = 'message'/);
  assert.match(code, /isMessageEvent\(name\)/, 'the inner name is what gets filtered');
  assert.equal(isMessageEvent('message.received'), true);
  assert.equal(isMessageEvent('message.ack'), false, 'our own delivery receipts must not re-run commands');
  assert.equal(isMessageEvent('message.sent'), false);
});

test('an auth failure arrives as a frame, and must be surfaced', () => {
  // A bad key is NOT refused at the handshake here: the connection is accepted, an
  // error frame is sent on the same channel, and the socket is closed. Not listening
  // for it is why "connected, no auth error" was misleading.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  const fn = code.slice(code.indexOf('function handleFrame'));
  assert.match(fn, /type === 'error'/, 'error frames must be handled');
  assert.match(fn, /UNAUTHORIZED\|FORBIDDEN/, 'an auth refusal must count as an auth failure');
  assert.match(fn, /refused the connection/, 'and must reach the admin');
});

test('the subscribe passes an ack callback, and the reply is what confirms it', () => {
  // The gateway's subscribe handler RETURNS its reply rather than emitting it, and
  // NestJS's socket.io adapter routes a returned value as
  // `if (response.event) socket.emit(...) else ack(response)`. The reply carries
  // `type`, not `event` — so with no callback the adapter drops it on the floor.
  //
  // The room join happens BEFORE that return, so messages arrive regardless. That is
  // what made this so misleading on a real install: commands worked while the panel
  // reported "did not confirm our subscription" forever, pointing the next
  // investigation straight at the one part that was fine.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  const onConnect = code.slice(code.indexOf("s.on('connect'"), code.indexOf("s.on('connect_error'"));
  assert.match(onConnect, /\.timeout\(SUBSCRIBE_ACK_MS\)\.emit\(/, 'the emit must carry a timeout + callback');
  assert.match(onConnect, /\(err: Error \| null, reply: unknown\)/, 'and an ack callback');
  assert.match(onConnect, /handleFrame\(reply\)/, 'the reply goes through the same handler as a channel frame');
  // A missing ack must not stop us listening — the rooms may well be joined anyway.
  assert.match(onConnect, /ackState = 'timed-out'/);
  assert.ok(!/teardown\(\)/.test(onConnect), 'a missing ack must never tear the socket down');
});

test('"silent" means broken, not merely quiet', () => {
  // A subscribed socket with no traffic is the NORMAL state of a masjid nobody has
  // messaged yet. Flagging that as a fault trains an admin to ignore the dot, and it
  // was wrong on the first install it ran on.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  const fn = code.slice(code.indexOf('async function reconcileInner'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(!/!lastEventAt/.test(body), 'no-traffic must NOT be reported as a fault');
  assert.match(body, /!subscribed && state === 'connected'/, 'only an unconfirmed subscription is');
  // And it must not latch: a late ack has to be able to clear it.
  assert.match(body, /state === 'silent' && subscribed/);
});

test('every drop reason is counted, so a discarded message is not invisible', () => {
  // Most of the gate's drops are debug-only, so "it arrived and we threw it away"
  // looked exactly like "nothing arrived" — the ambiguity that cost a round trip.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  const handler = code.slice(code.indexOf('async function handleInbound'));
  const counted = handler.indexOf('dropped[outcome.drop]');
  const switched = handler.indexOf('switch (outcome.drop)');
  assert.ok(counted > 0, 'drops must be counted');
  assert.ok(counted < switched, 'counted BEFORE the switch, so no reason can be missed');
});

test('a reconcile failure is logged, and cannot run twice at once', () => {
  // desired() shells to Docker and makes an HTTP call. Every call site used a bare
  // `void reconcile()`, so a throw was an unhandled rejection with no log line and no
  // state change — the panel froze on its last value, indistinguishable from a live
  // connection. And two concurrent entries could each build a socket, orphaning one
  // with its listeners still attached.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  assert.match(code, /void reconcile\(\)\.catch\(/, 'failures must be caught and logged');
  assert.match(code, /if \(reconciling\)/, 'and it must not run reentrantly');
  // No bare call sites left.
  const bare = code.split('\n').filter((l) => /void reconcile\(\)/.test(l) && !/\.catch\(/.test(l) && !/^\s*\*/.test(l));
  assert.deepEqual(bare, [], `these call sites bypass kick(): ${bare.join(' | ')}`);
});

// ── the gateway's own answer beats guessing at JIDs ──────────────────────────────
// The first real install dropped a perfectly good command as `not-direct`. WhatsApp is
// migrating chats to `@lid` privacy ids, which are neither a group nor a phone number,
// so inferring "is this one-to-one" from the JID shape got it wrong. The gateway
// already tells us, engine-neutrally.

test('isGroup from the gateway is authoritative, both ways', () => {
  // A LID chat is NOT a group, however little it looks like a phone number.
  const lid = normaliseInbound([
    { chatId: '188889999@lid', isGroup: false, isLidSender: true, senderPhone: ALICE, body: '!help', fromMe: false },
  ]);
  assert.equal(lid.ok && lid.msg.isDirect, true, 'a lid chat is one-to-one');
  assert.equal(lid.ok && lid.msg.senderId, ALICE, 'the resolved number identifies the sender');
  assert.equal(lid.ok && lid.msg.shape, 'lid');

  // And a group stays a group even when the chat id looks like a person.
  const grp = normaliseInbound([{ chatId: `${ALICE}@c.us`, isGroup: true, body: 'hi', fromMe: false }]);
  assert.equal(grp.ok && grp.msg.isDirect, false, 'the flag wins over the JID shape');
});

test('a privacy id with no resolved number is refused, and says so distinctly', () => {
  // RESOLVE_LID_TO_PHONE is off by default on the gateway, so senderPhone is null and
  // there is no identity to check against the list. Refusing is right — but it must
  // not be reported as "not-direct", because that sends the admin looking at the wrong
  // thing entirely. The fix here is a gateway setting, not a wrong chat.
  enable();
  const r = gate(
    [{ id: 'l1', chatId: '188889999@lid', isGroup: false, isLidSender: true, body: '!help', fromMe: false, timestamp: Math.floor(NOW / 1000) }],
    { now: NOW, connectedAt: CONNECTED },
  );
  assert.equal(r.pass, false);
  assert.equal(r.pass === false && r.drop, 'no-sender-number(lid)');
});

test('the sender is resolved from the most authoritative field available', () => {
  // senderPhone beats the JID, and the contact cache is the last resort — a `@lid`
  // JID contains no phone number at all, so without one of these we cannot say who
  // sent it.
  const viaContact = normaliseInbound([
    { chatId: '188889999@lid', isGroup: false, body: 'hi', fromMe: false, contact: { number: ALICE } },
  ]);
  assert.equal(viaContact.ok && viaContact.msg.senderId, ALICE);

  // An ordinary @c.us chat still resolves from the JID with nothing else present.
  const plain = normaliseInbound([{ chatId: `${ALICE}@c.us`, isGroup: false, body: 'hi', fromMe: false }]);
  assert.equal(plain.ok && plain.msg.senderId, ALICE);
  assert.equal(plain.ok && plain.msg.shape, 'c.us');
});

test('a status broadcast is never a command, whatever else it claims', () => {
  const r = normaliseInbound([
    { chatId: `${ALICE}@c.us`, isGroup: false, isStatusBroadcast: true, body: '!help', fromMe: false },
  ]);
  assert.equal(r.ok && r.msg.isDirect, false);
});

test('a privacy-id sender is flagged for resolution, not silently accepted', () => {
  // The platform resolves it over the gateway's REST lookup before gating — so the
  // normaliser's job is to say "this is a real 1:1 chat whose sender I cannot name",
  // and to hand over the JID to ask about.
  const r = normaliseInbound([
    { chatId: '188889999@lid', isGroup: false, isLidSender: true, body: '!help', fromMe: false },
  ]);
  assert.equal(r.ok && r.msg.isDirect, true);
  assert.equal(r.ok && r.msg.senderId, null, 'a lid carries no number');
  assert.equal(r.ok && r.msg.senderJid, '188889999@lid', 'and the JID to resolve is handed over');

  // Nothing to resolve when the number is already known, or when it is not 1:1.
  const known = normaliseInbound([{ chatId: `${ALICE}@c.us`, isGroup: false, body: 'hi', fromMe: false }]);
  assert.equal(known.ok && known.msg.senderJid, null);
  const grp = normaliseInbound([{ chatId: '120363@g.us', isGroup: true, body: 'hi', fromMe: false }]);
  assert.equal(grp.ok && grp.msg.senderJid, null);
});

test('resolution happens BEFORE the gate, never as a retry', () => {
  // The gate's duplicate LRU and rate-limit bucket have side effects, so gating a
  // message twice — once to discover it needs resolving, once after — would
  // double-count both and eventually throttle a sender for one message.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'notify', 'whatsapp-inbound.ts'), 'utf8');
  const fn = code.slice(code.indexOf('async function handleInbound'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(
    body.indexOf('resolveLidPhone(') < body.indexOf('gateMessage('),
    'resolve first, then gate exactly once',
  );
  // And the enriched message is what gets gated.
  assert.match(body, /msg = \{ \.\.\.msg, senderId: phone \}/);
});

test('an authorised sender behind a privacy id passes once resolved', () => {
  // The whole point: with a number attached, a lid sender is an ordinary sender.
  enable();
  const r = gateMessage(
    {
      id: 'lid-ok',
      chatId: '188889999@lid',
      authorId: null,
      channel: 'whatsapp',
      senderId: ALICE, // as the resolver would have filled in
      fromMe: false,
      isDirect: true,
      timestampMs: NOW,
      body: '!os stats',
      type: 'chat',
      hasMedia: false,
      shape: 'lid',
      senderJid: null,
    },
    { now: NOW, connectedAt: CONNECTED },
  );
  assert.equal(r.pass, true, 'a resolved lid sender is just a sender');
});

// ── conversational replies ───────────────────────────────────────────────────────
// The one relaxation of the `!` prefix, and the narrowest that works: when the
// platform has just ASKED something, the next message is unambiguously an answer.
// Everything below is about that exemption staying narrow.

test('a bare message is dropped unless we are waiting on an answer', () => {
  enable();
  convo.resetConversations();
  assert.equal(run(msg({ body: 'Maghrib' }))['drop' as never], 'no-prefix');

  // Now an app is mid-question.
  convo.touch(ALICE_KEY, NOW);
  convo.openSession(ALICE_KEY, { word: 'display', appLabel: 'Notice Board', commandId: 'sched', token: 't1' }, NOW);
  __resetGateForTests();
  assert.equal(run(msg({ id: 'a1', body: 'Maghrib' })).pass, true, 'an answer needs no prefix');

  // And the exemption dies with the exchange.
  convo.clearSession(ALICE_KEY);
  __resetGateForTests();
  assert.equal(run(msg({ id: 'a2', body: 'Maghrib' }))['drop' as never], 'no-prefix');
});

test('a session expires on idle, on age, and on turns', () => {
  const open = (now: number) =>
    convo.openSession(ALICE_KEY, { word: 'd', appLabel: 'D', commandId: 'c', token: 't' }, now);

  convo.resetConversations();
  open(NOW);
  assert.ok(convo.getSession(ALICE_KEY, NOW + convo.SESSION_IDLE_MS - 1));
  assert.equal(convo.getSession(ALICE_KEY, NOW + convo.SESSION_IDLE_MS + 1), null, 'idle closes it');

  // Turns accumulate across the exchange — resetting per question would make the cap
  // meaningless.
  convo.resetConversations();
  for (let i = 0; i <= 13; i++) open(NOW + i);
  assert.equal(convo.getSession(ALICE_KEY, NOW + 14), null, 'the turn cap closes it');
});

test('exit ends an exchange, and a prefixed command abandons it', () => {
  convo.resetConversations();
  convo.openSession(ALICE_KEY, { word: 'd', appLabel: 'D', commandId: 'c', token: 't' }, NOW);
  assert.ok(convo.getSession(ALICE_KEY, NOW));
  convo.clearSession(ALICE_KEY);
  assert.equal(convo.getSession(ALICE_KEY, NOW), null);

  // The exit words are handled in execute.ts, so pin that they are all recognised
  // there rather than only in one branch.
  const exec = fs.readFileSync(path.join(__dirname, '..', 'src', 'commands', 'execute.ts'), 'utf8');
  for (const w of ['exit', 'quit', 'done', 'cancel', 'stop']) {
    assert.match(exec, new RegExp(`'${w}'`), `"${w}" must end an exchange`);
  }
  // A prefixed message must clear the session rather than being read as an answer.
  assert.match(exec, /if \(convo\.getSession\(ctx\.key, now\)\) \{\s*convo\.clearSession\(ctx\.key\);/);
});

test('a plain yes confirms only while a confirmation is actually held', () => {
  convo.resetConversations();
  const action = { kind: 'os', command: { id: 'restart' }, appId: 'a', appName: 'A' } as never;
  assert.equal(convo.takeConfirmed(ALICE_KEY, NOW).ok, false, 'nothing pending, nothing to confirm');

  convo.setPending(ALICE_KEY, action, NOW);
  assert.equal(convo.takeConfirmed(ALICE_KEY, NOW).ok, true);
  assert.equal(convo.takeConfirmed(ALICE_KEY, NOW).ok, false, 'single use, exactly like the code path');

  convo.setPending(ALICE_KEY, action, NOW);
  assert.equal(convo.takeConfirmed(ALICE_KEY, NOW + convo.CONFIRM_TTL_MS + 1).ok, false, 'and it still expires');
});

test('awaitingReply is the only thing that relaxes the prefix', () => {
  convo.resetConversations();
  assert.equal(convo.awaitingReply(ALICE_KEY, NOW), false);
  convo.openSession(ALICE_KEY, { word: 'd', appLabel: 'D', commandId: 'c', token: 't' }, NOW);
  assert.equal(convo.awaitingReply(ALICE_KEY, NOW), true);
  convo.clearSession(ALICE_KEY);
  assert.equal(convo.awaitingReply(ALICE_KEY, NOW), false);
  convo.setPending(ALICE_KEY, { kind: 'os', command: { id: 'stop' }, appId: 'a', appName: 'A' } as never, NOW);
  assert.equal(convo.awaitingReply(ALICE_KEY, NOW), true, 'a held confirmation counts too');
});

test('an ignored confirmation stops relaxing the prefix once it expires', () => {
  // The prompt itself says "Ignore this to cancel", so ignoring one is the NORMAL path —
  // and `hasPending` had no clock while both consumers expired at CONFIRM_TTL_MS. That
  // left `awaitingReply` true for ever, so every ordinary message that person sent
  // afterwards was treated as a command attempt: it spent a rate-limit token and drew an
  // automated reply. Nothing swept it either, because `touch` refreshes the idle timer on
  // every inbound, so chatting kept it alive indefinitely.
  convo.resetConversations();
  const action = { kind: 'os', command: { id: 'stop' }, appId: 'a', appName: 'A' } as never;
  convo.setPending(ALICE_KEY, action, NOW);

  assert.equal(convo.awaitingReply(ALICE_KEY, NOW + 1_000), true, 'still live a second later');
  assert.equal(convo.awaitingReply(ALICE_KEY, NOW + convo.CONFIRM_TTL_MS), true, 'live right up to the TTL');
  assert.equal(
    convo.awaitingReply(ALICE_KEY, NOW + convo.CONFIRM_TTL_MS + 1),
    false,
    'past the TTL the prefix is required again — ordinary conversation is untouched',
  );
  // And an hour later, which is what actually happened on a real install.
  assert.equal(convo.awaitingReply(ALICE_KEY, NOW + 60 * 60_000), false);

  // The predicate must be PURE: the gate calls it for every bare message from an
  // authorised sender, so it must not quietly mutate per-sender state. Asking about an
  // expired confirmation must not consume it — `!yes CODE` still has to report "expired"
  // rather than "nothing to confirm", because a silent stale code is its own bug.
  const stale = convo.takePending(ALICE_KEY, 'ZZZZ', NOW + convo.CONFIRM_TTL_MS + 2);
  assert.ok(
    !stale.ok && stale.why === 'expired',
    'an expired code must still report expiry, not "there is nothing to confirm"',
  );
});

test('a follow-up token is validated before it is ever echoed back', () => {
  // It becomes part of a later request body, so an app must not be able to smuggle
  // anything through it.
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'fabric', 'appCommands.ts'), 'utf8');
  assert.match(code, /\/\^\[A-Za-z0-9\._:-\]\{1,128\}\$\//, 'the token is charset- and length-checked');
});

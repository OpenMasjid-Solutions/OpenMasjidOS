// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * A WhatsApp voice note, from the gateway's socket to the point where somebody may listen.
 *
 * Driven through the real inbound connection, against a stand-in for OpenWA on this machine:
 * its status route, enough of its Socket.IO endpoint to deliver a message, and the route that
 * hands out a recording. What must never happen is a recording being decoded or asked for
 * before the gate has passed the message it came with.
 */
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import type { InboundMessage } from '../src/commands/types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-wa-voice-'));
process.env.OPENMASJID_DATA_DIR = dataDir;
process.env.OPENMASJID_LOG_LEVEL = 'debug';

const req = createRequire(__filename);
/** The admin's switch, without two gigabytes of model files to stand behind it. */
let voiceOn = true;
const modelsFile = req.resolve('../src/ai/models');
const stand = new Module(modelsFile);
Object.assign(stand, {
  filename: modelsFile,
  loaded: true,
  exports: { voiceNotesOn: () => voiceOn, plainEnglishOn: () => voiceOn },
});
req.cache[modelsFile] = stand;

const store = req('../src/store/whatsapp') as typeof import('../src/store/whatsapp');
const commands = req('../src/store/commands') as typeof import('../src/store/commands');
const inbound = req('../src/notify/whatsapp-inbound') as typeof import('../src/notify/whatsapp-inbound');
const { fetchVoiceNote } = req('../src/notify/whatsapp-gateway') as typeof import('../src/notify/whatsapp-gateway');
const { normaliseInbound } = req('../src/commands/normalise') as typeof import('../src/commands/normalise');

const SESSION = '11111111-2222-3333-4444-555555555555';
const KEY = 'owa-secret-key';
const ALICE = '15550101234';
const STRANGER = '447700900123';
const SOUND = Buffer.from('OggS and then what somebody said, which is nobody else’s business');
const INLINE = SOUND.toString('base64');

// ── the stand-in gateway ─────────────────────────────────────────────────────────

const gateway = {
  polls: [] as http.ServerResponse[],
  waiting: [] as string[],
  /** Everything asked for that is not the socket or the status. */
  asked: [] as { url: string; key: unknown }[],
  media: ((res) => res.writeHead(200, { 'content-type': 'audio/ogg' }).end(SOUND)) as (res: http.ServerResponse) => void,
};
/** Engine.IO v4 over long polling: packets in one answer are joined by \x1e. */
function flush(): void {
  if (gateway.waiting.length === 0 || gateway.polls.length === 0) return;
  const res = gateway.polls.shift()!;
  res.writeHead(200, { 'content-type': 'text/plain; charset=UTF-8' });
  res.end(gateway.waiting.splice(0).join('\x1e'));
}
const emit = (frame: unknown) => {
  gateway.waiting.push(`42/events,${JSON.stringify(['message', frame])}`);
  flush();
};
const server = http.createServer((r, res) => {
  const url = r.url ?? '';
  let raw = '';
  r.on('data', (c) => (raw += c));
  r.on('end', () => {
    if (url.startsWith('/socket.io/')) {
      if (!new URL(url, 'http://x').searchParams.get('sid')) {
        return res.end(`0${JSON.stringify({ sid: 'S1', upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1e6 })}`);
      }
      if (r.method === 'GET') {
        gateway.polls.push(res);
        return flush();
      }
      res.end('ok');
      if (raw.includes('40/events')) gateway.waiting.push('40/events,{"sid":"N1"}');
      if (raw.includes('"subscribe"')) emit({ type: 'subscribed' });
      return flush();
    }
    if (url === `/api/sessions/${SESSION}`) return res.end(JSON.stringify({ id: SESSION, status: 'ready', engineLoaded: true }));
    gateway.asked.push({ url, key: r.headers['x-api-key'] });
    gateway.media(res);
  });
});

const passed: InboundMessage[] = [];
const logged: string[] = [];
const real = { log: console.log, error: console.error, from: Buffer.from };
/** Every time anything turns the recording back into bytes. */
let decoded = 0;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await sleep(10);
  }
  assert.fail(`timed out waiting for ${what}`);
}

let seq = 0;
/** A message as OpenWA sends it. */
const message = (over: Record<string, unknown> = {}) => ({
  id: `false_${ALICE}@c.us_3EB0${++seq}`,
  chatId: `${ALICE}@c.us`,
  from: `${ALICE}@c.us`,
  body: '',
  type: 'voice',
  timestamp: Math.floor(Date.now() / 1000),
  fromMe: false,
  isGroup: false,
  kind: 'individual',
  media: { mimetype: 'audio/ogg; codecs=opus', data: INLINE },
  ...over,
});
/** Deliver one, and wait until it has been passed on or dropped. Returns the reason. */
async function deliver(data: Record<string, unknown>): Promise<string> {
  const before = inbound.inboundStatus();
  const count = (s: typeof before) => s.counters.seen + Object.values(s.dropped).reduce((a, b) => a + b, 0);
  emit({ type: 'event', payload: { event: 'message.received', sessionId: SESSION, data } });
  await waitFor('the message to be dealt with', () => count(inbound.inboundStatus()) > count(before));
  const now = inbound.inboundStatus().dropped;
  return Object.keys(now).find((k) => now[k] !== (before.dropped[k] ?? 0)) ?? 'passed';
}

before(async () => {
  console.log = console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
  Buffer.from = ((v: never, ...rest: never[]) => {
    if (v === INLINE) decoded += 1;
    return real.from(v, ...rest);
  }) as unknown as typeof Buffer.from;
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  store.saveWhatsAppConfig({ provider: 'openwa', apiKey: KEY, baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
  store.recordSessionId(SESSION);
  commands.setCommandsEnabled(true);
  commands.addCommandPerson(ALICE, 'Alice', ['os:read']);
  inbound.setInboundHandler((outcome) => void (outcome.pass && passed.push(outcome.msg)));
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  inbound.startWhatsAppInbound();
  await waitFor('the subscription', () => inbound.inboundStatus().subscribeAck === 'confirmed');
  mock.timers.setTime(Date.now() + 10_000); // past the gate's quiet moment after connecting
});
after(() => {
  inbound.stopWhatsAppInbound();
  mock.timers.reset();
  Object.assign(console, { log: real.log, error: real.error });
  Buffer.from = real.from;
  server.closeAllConnections();
  server.close();
});
const media = gateway.media;
beforeEach(() => {
  voiceOn = true;
  passed.length = 0;
  gateway.asked.length = 0;
  gateway.media = media;
  decoded = 0;
  // A minute between tests, so one test's messages never use up the next one's allowance.
  mock.timers.setTime(Date.now() + 120_000);
});

// ── recognising one ──────────────────────────────────────────────────────────────

test('only OpenWA’s own word for a voice note makes one, and nothing else about a message changes', () => {
  const read = (over: Record<string, unknown>) => {
    const r = normaliseInbound([message(over)]);
    assert.ok(r.ok);
    return r;
  };
  const note = read({});
  assert.deepEqual([note.msg.type, note.msg.hasMedia], ['voice', true]);
  assert.equal(note.voice?.data, INLINE);
  assert.deepEqual(read({ media: undefined }).voice, {}, 'the gateway could not download it');
  for (const type of ['audio', 'ptt', 'Voice', 'image', 'text']) assert.equal(read({ type }).voice, null, type);
  assert.equal(read({ type: 'audio' }).msg.hasMedia, true);
});

// ── who may be listened to ───────────────────────────────────────────────────────

test('WITH VOICE NOTES OFF, ONE IS DROPPED UNHEARD AS IT ALWAYS WAS', async () => {
  voiceOn = false;
  assert.equal(await deliver(message()), 'not-text');
  assert.equal(await deliver(message({ media: { mimetype: 'audio/ogg', omitted: true, sizeBytes: 1_500_000 } })), 'not-text');
  assert.equal(await deliver(message({ media: undefined })), 'not-text');
  assert.deepEqual([passed.length, decoded, gateway.asked.length], [0, 0, 0]);
});

test('A STRANGER’S VOICE NOTE IS NEVER DECODED OR FETCHED, nor one from a group or a listed person’s song', async () => {
  const from = (jid: string) => ({ chatId: jid, from: jid });
  const shed = { media: { mimetype: 'audio/ogg', omitted: true, sizeBytes: 1_500_000 } };
  assert.equal(await deliver(message(from(`${STRANGER}@c.us`))), 'unknown-sender');
  assert.equal(await deliver(message({ ...from(`${STRANGER}@c.us`), ...shed })), 'unknown-sender');
  assert.equal(await deliver(message({ ...from('120363012345678901@g.us'), author: `${ALICE}@c.us`, isGroup: true })), 'not-direct(g.us)');
  assert.equal(await deliver(message({ fromMe: true })), 'from-me');
  assert.equal(await deliver(message({ timestamp: Math.floor(Date.now() / 1000) - 600 })), 'stale');
  assert.equal(await deliver(message({ type: 'audio' })), 'not-text');
  const once = message();
  assert.equal(await deliver(once), 'passed');
  assert.equal(await deliver(once), 'duplicate');
  assert.equal(passed.length, 1);
  assert.deepEqual([decoded, gateway.asked.length], [0, 0], 'and passing the gate fetches nothing by itself');
});

// ── listening ────────────────────────────────────────────────────────────────────

test('a listed person’s voice note can be heard, from inside the message', async () => {
  assert.equal(await deliver(message()), 'passed');
  const voice = passed[0]!.voice!;
  assert.equal(voice.mimeType, 'audio/ogg; codecs=opus');
  assert.ok(Math.abs(voice.bytes! - SOUND.length) <= 2, 'its size is known before anything is decoded');
  assert.equal(voice.seconds, null);
  assert.equal(decoded, 0);
  assert.ok((await voice.fetch(1000)).equals(SOUND));
  assert.deepEqual([decoded, gateway.asked.length], [1, 0]);
  // Taken off the message as it was read: only the gateway still has it.
  await voice.fetch(1000);
  assert.deepEqual([decoded, gateway.asked.length], [1, 1]);
});

test('one bigger than it should be is refused before it is decoded', async () => {
  await deliver(message());
  await assert.rejects(passed[0]!.voice!.fetch(SOUND.length - 3));
  assert.equal(decoded, 0);
});

test('one the gateway kept back is asked for: that one, with the key', async () => {
  const id = `false_${ALICE}@c.us_3EB0/../x?y`;
  await deliver(message({ id, media: { mimetype: 'audio/ogg', omitted: true, sizeBytes: 1_500_000 } }));
  const voice = passed[0]!.voice!;
  assert.equal(voice.bytes, 1_500_000);
  assert.ok((await voice.fetch(1000)).equals(SOUND));
  const url = `/api/sessions/${SESSION}/messages/${encodeURIComponent(`${ALICE}@c.us`)}/${encodeURIComponent(id)}/media`;
  assert.deepEqual(gateway.asked, [{ url, key: KEY }]);
});

test('A RECORDING THAT DOES NOT ARRIVE WHOLE, OR AT ALL, IS NEVER HANDED ON', async () => {
  await deliver(message({ media: undefined }));
  const voice = passed[0]!.voice!;
  assert.equal(voice.bytes, null);
  const answers: Record<string, (res: http.ServerResponse) => void> = {
    'nothing stored': (res) => res.writeHead(404).end('{"message":"No media stored for this message"}'),
    'a redirect': (res) => res.writeHead(302, { location: `/api/sessions/${SESSION}` }).end(),
    'cut off part-way': (res) => {
      res.writeHead(200, { 'content-length': 500 }).write(SOUND);
      setTimeout(() => res.destroy(), 20);
    },
  };
  for (const [name, answer] of Object.entries(answers)) {
    gateway.media = answer;
    await assert.rejects(voice.fetch(1000), name);
  }
  let closed = false;
  gateway.media = (res) => {
    const more = () => { while (res.write(Buffer.alloc(16_384, 1))); };
    res.on('drain', more).on('close', () => (closed = true));
    more();
  };
  await assert.rejects(voice.fetch(1000), 'an endless one');
  await waitFor('the endless one to be hung up on', () => closed);
  gateway.asked.length = 0;
  for (const id of ['', '..']) await assert.rejects(fetchVoiceNote(`${ALICE}@c.us`, id, 1000));
  assert.equal(gateway.asked.length, 0, 'and with no id there is nothing to ask for');
});

test('A GATEWAY THAT NEVER ANSWERS IS GIVEN UP ON', async () => {
  await deliver(message({ media: undefined }));
  gateway.media = () => {};
  const { timeout } = AbortSignal;
  AbortSignal.timeout = () => timeout.call(AbortSignal, 50); // it asks for fifteen seconds
  try {
    await assert.rejects(passed[0]!.voice!.fetch(1000), /did not answer in time/);
  } finally {
    AbortSignal.timeout = timeout;
  }
});

test('NOTHING IS KEPT OR LOGGED OF THE RECORDING, OR OF WHO SENT IT', async () => {
  // Our own voice notes come back as `message.sent`, recording and all.
  emit({ type: 'event', payload: { event: 'message.sent', sessionId: SESSION, data: message({ fromMe: true }) } });
  await waitFor('the frame', () => inbound.observedEventShapes().some((s) => s.event === 'message.sent'));
  const kept = JSON.stringify([inbound.inboundStatus(), inbound.observedEventShapes()]) + logged.join('\n');
  assert.match(kept, /a voice note could not be fetched — the gateway returned 404/, 'the log does say why');
  for (const secret of [INLINE.slice(0, 20), SOUND.toString().slice(0, 12), ALICE, STRANGER, KEY, '/media']) {
    assert.ok(!kept.includes(secret), secret);
  }
  const onDisk = (fs.readdirSync(dataDir, { recursive: true }) as string[]).map((f) => path.join(dataDir, f)).filter((f) => fs.statSync(f).isFile());
  assert.ok(onDisk.length > 0);
  for (const f of onDisk) assert.ok(!fs.readFileSync(f).includes(INLINE.slice(0, 20)), f);
});

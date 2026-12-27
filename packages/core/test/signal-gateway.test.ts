// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The Signal client against a stand-in gateway: a real HTTP and WebSocket server on this
 * machine. Nothing here can reach the internet, or Docker.
 *
 * What must never happen: a gateway that asks for no key being used; the key going
 * anywhere but the gateway; somebody not on the list being listened to or having their
 * voice note fetched; "could not ask" being read as "signed out"; and a key, a link code,
 * a message or a whole number leaving in a log line.
 */
import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Module, { createRequire } from 'node:module';
import { WebSocketServer, type WebSocket } from 'ws';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-signal-'));
process.env.OPENMASJID_DATA_DIR = DATA;
process.env.OPENMASJID_APP_PROXY_TARGET = '127.0.0.1';
const SIGNAL_FILE = path.join(DATA, 'config', 'signal.json');
const HEALTH_FILE = path.join(DATA, 'config', 'signal-health.json');

const req = createRequire(__filename);
function stub(rel: string, exports: Record<string, unknown>): void {
  const file = req.resolve(rel);
  const m = new Module(file);
  m.filename = file;
  m.loaded = true;
  m.exports = exports;
  req.cache[file] = m;
}

const alerts: { alert: Record<string, unknown>; onDisk: unknown }[] = [];
let clearedAlerts: string[] = [];
const onDisk = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
stub('../src/notify/alerts', {
  deliverAlert: async (alert: Record<string, unknown>) => void alerts.push({ alert, onDisk: onDisk(HEALTH_FILE) }),
  clearChatAlerts: (c: string) => void clearedAlerts.push(c),
});
let voiceOn = false;
stub('../src/ai/models', { plainEnglishOn: () => false, voiceNotesOn: () => voiceOn });

/** The apps on this machine. */
const machine = {
  app: null as { id: string; running: boolean; ports: number[] } | null,
  dockerAnswers: true,
  did: [] as unknown[],
  fails: null as Error | null,
};
const act = (...what: unknown[]) => {
  machine.did.push(what);
  if (machine.fails) throw machine.fails;
};
stub('../src/apps/manager', {
  listInstalledWithHealth: async () => ({ apps: machine.app ? [machine.app] : [], discoveryOk: machine.dockerAnswers }),
  getInstalled: async (id: string) => (machine.app?.id === id ? machine.app : null),
  getFabricSecret: (id: string) => (machine.app?.id === id ? KEY : null),
  startApp: async (id: string) => act('start', id),
  removeApp: async (id: string, data: boolean) => act('remove', id, data),
});

const config = req('../src/store/signal') as typeof import('../src/store/signal');
const people = req('../src/store/commands') as typeof import('../src/store/commands');
const pairing = req('../src/commands/pairing') as typeof import('../src/commands/pairing');
const convo = req('../src/commands/conversation') as typeof import('../src/commands/conversation');
const lock = req('../src/system/update-lock') as typeof import('../src/system/update-lock');
const auth = req('../src/auth/store') as typeof import('../src/auth/store');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const signal = req('../src/notify/signal-gateway') as typeof import('../src/notify/signal-gateway');
const loadMonitor = () => {
  delete req.cache[req.resolve('../src/system/signal-monitor')];
  return req('../src/system/signal-monitor') as typeof import('../src/system/signal-monitor');
};
const monitor = loadMonitor();
const { signalRouter } = req('../src/trpc/routers/signal') as typeof import('../src/trpc/routers/signal');
type Outcome = Parameters<Parameters<typeof signal.startSignal>[0]>[0];

/** A new one for each test, so a connection the last one hung up on cannot count in this one. */
let KEY = '';
let keys = 0;
const OTHER_KEY = 'gateway-key-0d1e8b44';
const ME = '+15550100001';
const MY_ACI = '0a0a0a0a-1111-4222-8333-444444444444';
const YUSUF = 'b5b5b5b5-1111-4222-8333-555555555555';
const YUSUF_PHONE = '447700900123';
const STRANGER = 'c6c6c6c6-1111-4222-8333-666666666666';
const LINK_CODE = 'sgnl://linkdevice?uuid=bGluay1zZWNyZXQ%3D&pub_key=BQsecretpart';
const APP = 'signal-gateway';

// ── the clock, the log and the network ───────────────────────────────────────────

// The gate is quiet for three seconds after connecting. Move the clock, not the test.
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

let logged = '';
for (const k of ['log', 'info', 'warn', 'error'] as const) {
  console[k] = (...a: unknown[]) => {
    logged += `${a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`;
  };
}

const realFetch = globalThis.fetch;
const elsewhere: string[] = [];
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const u = new URL(String(input));
  if (u.hostname !== '127.0.0.1') {
    elsewhere.push(u.host);
    throw new Error('the internet is not available here');
  }
  return realFetch(u, init);
}) as typeof fetch;

// ── the stand-in ─────────────────────────────────────────────────────────────────

interface Call {
  method: string;
  url: string;
  auth: string | undefined;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- whatever was sent, to be compared
}
interface Reply {
  status: number;
  body?: unknown;
  location?: string;
}
interface Link {
  url: string;
  auth: string | undefined;
  ws: WebSocket;
  open: boolean;
}

const fresh = () => ({
  calls: [] as Call[],
  links: [] as Link[],
  /** The start of "METHOD /path" -> what to say instead of the usual. */
  answers: {} as Record<string, (c: Call) => Reply>,
  /** Asks nobody for a key, as signal-cli-rest-api itself does. */
  open: false,
  key: KEY,
  accounts: [{ number: ME, aci: MY_ACI }] as { number: string; aci: string }[],
  /** Bytes sent of an attachment that never ends. */
  sent: 0,
  socketMoved: '',
});
let world = fresh();
let url = '';
let foreignUrl = '';
const foreignVisits: { url: string; auth: string | undefined }[] = [];
const devices = (c: { url: string }) => {
  const id = decodeURIComponent(c.url.split('/')[3]!);
  return world.accounts.some((a) => (a.number || a.aci) === id);
};

function usual(c: Call): Reply {
  if (c.url === '/v1/about') return { status: 200, body: { versions: ['v1', 'v2'], build: 2, mode: 'json-rpc', version: '0.102' } };
  if (c.url === '/v1/accounts') return { status: 200, body: world.accounts };
  if (c.url.endsWith('/local-data')) {
    if (!devices(c)) return { status: 400, body: { error: 'Specified account does not exist' } };
    const id = decodeURIComponent(c.url.split('/')[3]!);
    world.accounts = world.accounts.filter((a) => (a.number || a.aci) !== id);
    return { status: 204 };
  }
  if (c.url.startsWith('/v1/devices/')) {
    return devices(c) ? { status: 200, body: [] } : { status: 400, body: { error: 'Specified account does not exist' } };
  }
  if (c.url.startsWith('/v1/qrcodelink/raw')) return { status: 200, body: { device_link_uri: LINK_CODE } };
  if (c.url === '/v2/send') return { status: 201, body: { timestamp: '1' } };
  if (c.url.startsWith('/v1/attachments/') && c.method === 'DELETE') return { status: 204 };
  return { status: 404, body: { error: 'not found' } };
}

const server = http.createServer((rq, rs) => {
  let raw = '';
  rq.on('data', (d) => (raw += d));
  rq.on('end', () => {
    const c: Call = { method: rq.method!, url: rq.url!, auth: rq.headers.authorization, body: raw ? JSON.parse(raw) : undefined };
    world.calls.push(c);
    const rule = Object.keys(world.answers).find((k) => `${c.method} ${c.url}`.startsWith(k));
    const a = rule
      ? world.answers[rule]!(c)
      : world.open || c.auth === `Bearer ${world.key}`
        ? c.method === 'GET' && c.url.startsWith('/v1/attachments/')
          ? null
          : usual(c)
        : { status: 401, body: { error: 'a key is needed' } };
    if (!a) return serveFile(c.url, rs);
    if (a.status === 0) return void rs.destroy();
    rs.writeHead(a.status, { 'content-type': 'application/json', ...(a.location ? { location: a.location } : {}) });
    rs.end(a.body === undefined ? '' : JSON.stringify(a.body));
  });
});

function serveFile(at: string, rs: http.ServerResponse): void {
  if (!at.endsWith('/endless')) return void rs.writeHead(200).end('OggS-note');
  const mine = world;
  let closed = false;
  rs.on('close', () => (closed = true));
  rs.writeHead(200);
  const more = () => {
    while (!closed && rs.write(Buffer.alloc(16_384))) mine.sent += 16_384;
  };
  rs.on('drain', more);
  more();
}

const sockets = new WebSocketServer({ noServer: true });
server.on('upgrade', (rq, raw, head) => {
  raw.on('error', () => undefined); // the client may hang up before it is answered
  if (world.socketMoved) return raw.end(`HTTP/1.1 302 Found\r\nLocation: ${world.socketMoved}\r\nConnection: close\r\n\r\n`);
  const given = rq.headers.authorization;
  if (!world.open && given !== `Bearer ${world.key}`) return raw.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  sockets.handleUpgrade(rq, raw, head, (ws) => {
    const link: Link = { url: rq.url!, auth: given, ws, open: true };
    ws.on('close', () => (link.open = false));
    world.links.push(link);
  });
});

const foreign = http.createServer((rq, rs) => {
  foreignVisits.push({ url: rq.url!, auth: rq.headers.authorization });
  rs.end('{}');
});

async function until(what: () => unknown, why: string): Promise<void> {
  for (const end = realNow() + 3000; realNow() < end; ) {
    if (what()) return;
    await new Promise((r) => setTimeout(r, 4));
  }
  assert.fail(`never happened: ${why} (${JSON.stringify(signal.signalStatus())})`);
}
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// ── what people send ─────────────────────────────────────────────────────────────

let made = 0;
/** One message as signal-cli delivers it. The number is hidden, as Signal's default is. */
function frame(data: Record<string, unknown> | null, env: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  const timestamp = Date.now() - 1000 + ++made;
  return {
    envelope: {
      source: YUSUF, sourceNumber: null, sourceUuid: YUSUF, sourceName: 'Yusuf', sourceDevice: 1, timestamp,
      ...(data ? { dataMessage: { timestamp, message: null, expiresInSeconds: 0, isExpirationUpdate: false, viewOnce: false, ...data } } : {}),
      ...env,
    },
    account: ME,
    ...top,
  };
}
const says = (message: string, env: Record<string, unknown> = {}) => frame({ message }, env);
const attachment = (id: string, over: Record<string, unknown> = {}) => ({ id, contentType: 'audio/aac', size: 9, isVoiceNote: true, ...over });
const voiceNote = (id: string, env: Record<string, unknown> = {}) => frame({ attachments: [attachment(id)] }, env);

let outcomes: Outcome[] = [];
let onOutcome: (o: Outcome) => Promise<void> = async () => {};
const bodies = () => outcomes.map((o) => (o.pass ? o.msg.body : o.drop));
const link = () => world.links.at(-1)!;
const calls = (start: string) => world.calls.filter((c) => `${c.method} ${c.url}`.startsWith(start));

const on = (over = {}) => {
  config.saveSignalConfig({ enabled: true, baseUrl: url, token: KEY, account: ME, ...over });
  signal.reconcileSignal();
};
const state = () => signal.signalStatus().state;

/** Switch Signal on and wait until it is listening, with the quiet window behind it. */
async function online(): Promise<Link> {
  on();
  await until(() => state() === 'connected' && link().open, 'connected');
  ahead += 10_000;
  return link();
}

/** Send something, then a real command, and wait for the command: whatever was going to
 *  happen to the first has happened by then. */
let marks = 0;
async function deliver(l: Link, ...frames: unknown[]): Promise<void> {
  for (const f of frames) l.ws.send(typeof f === 'string' ? f : JSON.stringify(f));
  const mark = `!mark ${++marks}`;
  convo.resetConversations(); // the marker must not be rate limited
  l.ws.send(JSON.stringify(says(mark)));
  await until(() => bodies().includes(mark), 'the marker');
  outcomes = outcomes.filter((o) => !(o.pass && o.msg.body === mark));
}

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => foreign.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  foreignUrl = `http://127.0.0.1:${(foreign.address() as AddressInfo).port}`;
  auth.setCredentials('admin', '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb');
  signal.__timingsForTests.tickMs = 20;
  signal.startSignal(async (o) => {
    outcomes.push(o);
    await onOutcome(o);
  });
});

beforeEach(() => {
  KEY = `gateway-key-7f3a9c2e-${++keys}`;
  world = fresh();
  outcomes = [];
  onOutcome = async () => {};
  voiceOn = false;
  logged = '';
  alerts.length = 0;
  clearedAlerts = [];
  foreignVisits.length = 0;
  Object.assign(machine, { app: null, dockerAnswers: true, did: [], fails: null });
  Object.assign(signal.__timingsForTests, { backoffMinMs: 5, backoffMaxMs: 20 });
  for (const p of [...people.listCommandPeople()]) people.removeCommandPerson(p.id);
  people.addCommandPerson(YUSUF_PHONE, 'Yusuf', ['os:read']);
  people.setPersonIdentity(people.listCommandPeople()[0]!.id, 'signal', YUSUF);
  convo.resetConversations();
});

afterEach(async () => {
  config.clearSignalConfig();
  monitor.clearSignalIncident();
  signal.reconcileSignal();
  await until(() => state() === 'off' && world.links.every((l) => !l.open), 'every connection closed');
  assert.deepEqual(elsewhere, [], 'something tried to reach the internet');
  assert.deepEqual(foreignVisits, [], 'a redirect was followed');
  for (const secret of [KEY, OTHER_KEY, LINK_CODE, 'secretpart', ME, ME.slice(1), YUSUF, YUSUF_PHONE, STRANGER, MY_ACI, 'os stats', '!mark']) {
    assert.ok(!logged.includes(secret), `the log says ${secret}`);
  }
});

after(() => {
  for (const s of sockets.clients) s.terminate();
  for (const s of [server, foreign]) {
    s.close();
    s.closeAllConnections();
  }
});

// ── a gateway that must not be used ──────────────────────────────────────────────

test('A GATEWAY THAT ANSWERS WITHOUT A KEY IS REFUSED, and is never sent the key or a message', async () => {
  world.open = true;
  on();
  await until(() => state() === 'open-gateway', 'refused');
  assert.match(signal.signalStatus().detail, /anyone on your network/);
  assert.deepEqual(await signal.sendSignalMessage(YUSUF, 'hello'), { ok: false, error: 'open-gateway' });
  config.saveSignalConfig({ account: '' });
  await assert.rejects(signal.startSignalLink(), /answers without a key/);
  assert.ok(world.calls.length >= 3);
  assert.ok(world.calls.every((c) => c.auth === undefined && c.method === 'GET' && c.url === '/v1/about'));
  assert.equal(world.links.length, 0);
});

test('a gateway that stops asking for the key is refused at the next connection', async () => {
  const l = await online();
  world.open = true;
  world.calls = [];
  l.ws.terminate();
  await until(() => state() === 'open-gateway', 'refused');
  assert.ok(world.calls.every((c) => c.auth === undefined));
  assert.equal(world.links.length, 1);
});

test('"COULD NOT ASK" IS NOT "IT ASKS FOR A KEY": the key is not sent until a stranger is clearly refused', async () => {
  for (const status of [0, 404, 429, 500, 302]) {
    world.calls = [];
    world.answers['GET /v1/about'] = () => ({ status, location: `${foreignUrl}/v1/about` });
    on();
    await until(() => state() === 'waiting' && world.calls.length > 0, `waiting (${status})`);
    assert.ok(world.calls.every((c) => c.auth === undefined), `the key was sent after a ${status}`);
    assert.deepEqual(await signal.sendSignalMessage(YUSUF, 'hello'), { ok: false, error: 'waiting' });
  }
  assert.equal(world.links.length, 0);
});

test('A REDIRECT IS NEVER FOLLOWED, for a request, a message or the socket', async () => {
  await online();
  for (const status of [301, 302, 307, 308]) {
    world.answers['POST /v2/send'] = () => ({ status, location: `${foreignUrl}/v2/send` });
    assert.deepEqual(await signal.sendSignalMessage(YUSUF, 'hello'), { ok: false, error: 'send-failed' });
  }
  world.socketMoved = foreignUrl.replace('http', 'ws');
  link().ws.terminate();
  await until(() => calls('GET /v1/accounts').length > 2, 'tried again');
  assert.equal(world.links.length, 1);
  // afterEach checks that nobody visited the other address.
});

test('a wrong key says so', async () => {
  on({ token: OTHER_KEY });
  await until(() => state() === 'bad-key', 'refused');
  assert.equal(world.links.length, 0);
  assert.equal(calls('GET /v1/accounts').length, 0);
});

// ── the connection ───────────────────────────────────────────────────────────────

test('THE KEY GOES WITH EVERYTHING BUT THE FIRST QUESTION, the socket included', async () => {
  const l = await online();
  await signal.sendSignalMessage(YUSUF, 'hello');
  assert.deepEqual([world.calls[0]!.url, world.calls[0]!.auth], ['/v1/about', undefined]);
  assert.ok(world.calls.length >= 4);
  assert.ok(world.calls.slice(1).every((c) => c.auth === `Bearer ${KEY}`));
  assert.equal(l.auth, `Bearer ${KEY}`);
  assert.equal(l.url, `/v1/receive/${encodeURIComponent(ME)}`, 'the account exactly as the gateway names it');
  assert.ok(!world.calls.some((c) => c.url.includes(KEY)) && !l.url.includes(KEY), 'never in an address');
  const s = signal.signalStatus();
  assert.deepEqual([s.state, s.account, s.retryInMs], ['connected', ME, null]);
  assert.ok(s.connectedAt);
});

test('a message goes to one account id, as plain text', async () => {
  await online();
  assert.deepEqual(await signal.sendSignalMessage(YUSUF.toUpperCase(), 'line one\n*two*'), { ok: true });
  assert.deepEqual(calls('POST /v2/send')[0]!.body, { number: ME, recipients: [YUSUF], message: 'line one\n*two*', text_mode: 'normal' });
  world.answers['POST /v2/send'] = () => ({ status: 429 });
  assert.deepEqual(await signal.sendSignalMessage(YUSUF, 'x'), { ok: false, error: 'rate-limited' });
  world.answers['POST /v2/send'] = () => ({ status: 400, body: { error: `Failed to send to ${YUSUF}` } });
  assert.deepEqual(await signal.sendSignalMessage(YUSUF, 'x'), { ok: false, error: 'send-failed' });
  world.answers['POST /v2/send'] = () => ({ status: 0 });
  assert.deepEqual(await signal.sendSignalMessage(YUSUF, 'x'), { ok: false, error: 'unreachable' });
  world.calls = [];
  for (const to of ['', ME, 'group.abc', `${YUSUF}/x`]) {
    assert.deepEqual(await signal.sendSignalMessage(to, 'x'), { ok: false, error: 'bad-recipient' });
  }
  assert.deepEqual(calls('POST'), []);
});

test('SWITCHING IT OFF CLOSES THE CONNECTION and stops every message', async () => {
  const l = await online();
  config.saveSignalConfig({ enabled: false });
  signal.reconcileSignal();
  await until(() => !l.open, 'closed');
  assert.equal(state(), 'off');
  world.calls = [];
  assert.deepEqual(await signal.sendSignalMessage(YUSUF, 'hello'), { ok: false, error: 'off' });
  await settle();
  assert.deepEqual([world.calls.length, world.links.length], [0, 1], 'and nothing is tried again');
});

test('a dropped connection waits longer each time, and a change in Settings tries at once', async () => {
  world.answers['GET /v1/about'] = () => ({ status: 0 });
  on();
  await until(() => world.calls.length >= 5, 'several tries');
  Object.assign(signal.__timingsForTests, { backoffMinMs: 5_000, backoffMaxMs: 300_000 });
  signal.reconcileSignal();
  await until(() => (signal.signalStatus().retryInMs ?? 0) > 1_000, 'a wait');
  const wait = signal.signalStatus().retryInMs!;
  assert.ok(wait > 3_000 && wait <= 6_000, `${wait} ms`);
  world.answers = {};
  signal.reconcileSignal();
  await until(() => state() === 'connected', 'connected without the wait');
});

test('A CONNECTION THAT HAS GONE QUIET IS OPENED AGAIN; the gateway\'s own pings keep it', async () => {
  const l = await online();
  ahead += 100_000;
  const answered = new Promise((r) => l.ws.once('pong', r));
  l.ws.ping();
  await answered;
  ahead += 100_000;
  await settle();
  assert.equal(world.links.length, 1, 'heard from it since');
  ahead += 200_000;
  await until(() => world.links.length === 2 && !l.open, 'opened again');
});

test('THE CONNECTION IS RENEWED NOW AND THEN, for pings do not prove signal-cli is still listening', async () => {
  const l = await online();
  logged = '';
  for (let i = 0; i < 9 && l.open; i++) {
    const answered = new Promise((r) => l.ws.once('pong', r));
    l.ws.ping();
    await answered;
    ahead += 110_000;
  }
  await until(() => world.links.length === 2 && !l.open && link().open && signal.signalStatus().connectedAt, 'renewed');
  assert.equal(state(), 'connected');
  assert.equal(logged, '', 'nothing to tell anybody');
  // No quiet spell: this is not a fresh start with old messages waiting.
  link().ws.send(JSON.stringify(says('!os stats')));
  await until(() => bodies().includes('!os stats'), 'heard straight away');
});

test('a message larger than any real one ends the connection rather than being read', async () => {
  const l = await online();
  l.ws.send(JSON.stringify(says(`!os stats ${'x'.repeat(1_200_000)}`)));
  await until(() => !l.open && world.links.length === 2, 'opened again');
  assert.deepEqual(bodies(), []);
});

test('an account the gateway cannot use is waited for, and nobody is told it was signed out', async () => {
  world.accounts = [];
  world.answers['GET /v1/devices/'] = () => ({ status: 500, body: { error: 'no network' } });
  on();
  await until(() => state() === 'waiting' && calls('GET /v1/devices/').length > 0, 'waiting');
  assert.match(signal.signalStatus().detail, /hasn't loaded your Signal account yet/);
  assert.equal(world.links.length, 0, 'a listener for it would be accepted, and hear nothing');
  delete world.answers['GET /v1/devices/'];
  await until(() => state() === 'not-linked', 'signed out');
  // The very same answer as for an account it could not load for want of internet.
  assert.match(signal.signalStatus().detail, /Check the internet connection first/);
  world.accounts = [{ number: ME, aci: MY_ACI }];
  await until(() => state() === 'connected', 'back by itself');
});

// ── who is listened to ───────────────────────────────────────────────────────────

test('A LISTED ACCOUNT ID IS HEARD WITH ITS NUMBER HIDDEN; THE RIGHT NUMBER ON ANOTHER ACCOUNT IS NOT', async () => {
  const l = await online();
  await deliver(l, says('!os stats', { sourceNumber: `+${YUSUF_PHONE}`, source: `+${YUSUF_PHONE}`, sourceUuid: STRANGER }));
  assert.deepEqual(bodies(), []);
  await deliver(l, says('!os stats', { sourceUuid: `+${YUSUF_PHONE}` }), says('!os stats', { sourceUuid: null }), says('!os stats', { sourceUuid: undefined }));
  assert.deepEqual(bodies(), []);
  await deliver(l, says('!os stats'));
  const [o] = outcomes;
  assert.ok(o!.pass);
  assert.equal(o.person.label, 'Yusuf');
  assert.deepEqual([o.msg.channel, o.senderId, o.msg.chatId, o.msg.isDirect, o.msg.addressed], ['signal', YUSUF, YUSUF, true, undefined]);
});

test('NOTHING BUT A LISTED PERSON\'S OWN NEW MESSAGE IS EVER ACTED ON', async () => {
  const l = await online();
  const text = { message: '!os stats' };
  const refused: Record<string, unknown> = {
    'a stranger': says('!os stats', { sourceUuid: STRANGER }),
    'our own message, from the phone': frame(null, { sourceUuid: MY_ACI, syncMessage: { sentMessage: { ...text, destinationUuid: YUSUF } } }),
    'our own account': says('!os stats', { sourceUuid: MY_ACI }),
    'our own number': says('!os stats', { sourceNumber: ME }),
    'a group': frame({ ...text, groupInfo: { groupId: 'abc=', type: 'DELIVER' } }),
    'an edit': frame(null, { editMessage: { targetSentTimestamp: 1, dataMessage: text } }),
    'an edit beside a message': frame(text, { editMessage: { targetSentTimestamp: 1, dataMessage: text } }),
    'a reaction': frame({ ...text, reaction: { emoji: 'x', targetAuthorUuid: MY_ACI } }),
    'a receipt': frame(null, { receiptMessage: { when: 1, isDelivery: true } }),
    'typing': frame(null, { typingMessage: { action: 'STARTED' } }),
    'a story': frame(null, { storyMessage: text }),
    'a reply to a story': frame({ ...text, storyContext: { authorUuid: MY_ACI } }),
    'a message shown once': frame({ ...text, viewOnce: true }),
    'a deletion': frame({ ...text, remoteDelete: { timestamp: 1 } }),
    'a timer change': frame({ ...text, isExpirationUpdate: true }),
    'a picture with words': frame({ ...text, attachments: [attachment('p1.jpg', { isVoiceNote: false })] }),
    'a sticker': frame({ ...text, sticker: { packId: 'a', stickerId: 1 } }),
    'a contact': frame({ ...text, contacts: [{}] }),
    'nothing': frame({}),
    'words that are not text': frame({ message: { toString: '!os stats' } }),
    'one from last week': frame({ ...text, timestamp: Date.now() - 7 * 86_400_000 }),
    'another account at the same gateway': frame(text, {}, { account: '+15550100099' }),
    'no account at all': frame(text, {}, { account: undefined }),
    'not JSON': 'not json',
    'a list': '[1,2]',
    'null': 'null',
  };
  await deliver(l, ...Object.values(refused));
  assert.deepEqual(bodies(), []);
  const once = says('!os apps');
  await deliver(l, once, once);
  assert.deepEqual(bodies(), ['!os apps'], 'the same one twice runs once');
  assert.equal(calls('POST').length, 0, 'and nobody was answered');
});

test('HOW OLD A MESSAGE IS GOES BY SIGNAL\'S CLOCK, not the phone\'s', async () => {
  const l = await online();
  const written = (ago: number, received: number) => {
    const f = says(`!os ${ago}`, { serverReceivedTimestamp: Date.now() - received });
    f.envelope.timestamp = f.envelope.dataMessage!.timestamp = Date.now() - ago;
    return f;
  };
  await deliver(l, written(600_000, 200), written(200, 600_000));
  assert.deepEqual(bodies(), ['!os 600000']);
});

test('a code from Settings links an account that is not on the list yet', async () => {
  const l = await online();
  const person = people.addCommandPerson(null, 'Maryam', ['os:read']).find((p) => p.label === 'Maryam')!;
  const { code } = pairing.createPairing('signal', person.id, Date.now());
  await deliver(l, says(code, { sourceUuid: STRANGER }));
  const [o] = outcomes;
  assert.ok(o && !o.pass);
  assert.deepEqual([o.drop, o.code, o.senderId, o.msg?.channel], ['pairing-code', code, STRANGER, 'signal']);
  pairing.cancelPairing('signal', person.id);
});

test('A LISTED PERSON WHOSE KEY HAS CHANGED IS NOT TRUSTED, and Settings says why they are ignored', async () => {
  const l = await online();
  const changed = (sourceUuid: string) =>
    frame(null, { sourceUuid }, { exception: { message: `Untrusted identity ${sourceUuid}`, type: 'UntrustedIdentityException' } });
  await deliver(l, changed(STRANGER));
  assert.equal(signal.signalStatus().detail, 'Listening for commands.', 'a stranger cannot put words there');
  await deliver(l, changed(YUSUF));
  assert.match(signal.signalStatus().detail, /new phone/);
  assert.equal(state(), 'connected');
  assert.deepEqual(bodies(), []);
});

// ── voice notes and files ────────────────────────────────────────────────────────

test('A STRANGER\'S VOICE NOTE IS NEVER DOWNLOADED, and is deleted unheard', async () => {
  voiceOn = true;
  const l = await online();
  await deliver(l, voiceNote('stranger.aac', { sourceUuid: STRANGER }));
  await until(() => calls('DELETE /v1/attachments/stranger.aac').length === 1, 'deleted');
  assert.deepEqual(calls('GET /v1/attachments/'), []);
  assert.deepEqual(bodies(), []);
});

test('every file nobody uses is deleted, whoever sent it, and none is fetched', async () => {
  const l = await online(); // voice notes are off
  const two = { attachments: [attachment('two-a.aac'), attachment('two-b.aac')] };
  await deliver(
    l,
    voiceNote('listed.aac'),
    frame({ message: 'look', attachments: [attachment('photo.jpg', { isVoiceNote: false })] }),
    frame({ ...two, groupInfo: { groupId: 'abc=' } }, { sourceUuid: STRANGER }),
    frame(null, { editMessage: { dataMessage: { attachments: [attachment('edit.jpg')] } } }),
    frame({ message: 'a link', previews: [{ url: 'https://example.org', image: attachment('link.jpg') }], quote: { id: 1, attachments: [{ thumbnail: attachment('quote.jpg') }] } }, { sourceUuid: STRANGER }),
    frame(null, { sourceUuid: MY_ACI, syncMessage: { sentMessage: { attachments: [attachment('sync.jpg')] } } }),
  );
  await until(() => calls('DELETE /v1/attachments/').length === 8, 'deleted');
  assert.deepEqual(
    calls('DELETE /v1/attachments/').map((c) => c.url.split('/')[3]).sort(),
    ['edit.jpg', 'link.jpg', 'listed.aac', 'photo.jpg', 'quote.jpg', 'sync.jpg', 'two-a.aac', 'two-b.aac'],
  );
  assert.deepEqual(calls('GET /v1/attachments/'), []);
  assert.deepEqual(bodies(), []);
});

test('A FILE NAME FROM OUTSIDE NEVER BECOMES A PATH', async () => {
  voiceOn = true;
  const l = await online();
  world.calls = [];
  for (const id of ['../accounts', '..', '.hidden', 'a/b', 'a?b', '%2e%2e', '', 'x'.repeat(300), null, { a: 1 }]) {
    await deliver(l, frame({ attachments: [attachment(id as string)] }));
  }
  await settle();
  assert.deepEqual(bodies(), []);
  assert.deepEqual(world.calls, []);
});

test('a listed person\'s voice note is fetched only when it is asked for, and deleted once read', async () => {
  voiceOn = true;
  const l = await online();
  let heard = '';
  onOutcome = async (o) => {
    if (!o.pass || !o.msg.voice) return;
    assert.deepEqual([o.msg.voice.mimeType, o.msg.voice.bytes, o.msg.body], ['audio/aac', 9, '']);
    assert.deepEqual(calls('GET /v1/attachments/'), [], 'nothing before the gate has passed it');
    heard = (await o.msg.voice.fetch(1000)).toString();
  };
  await deliver(l, voiceNote('note.aac'));
  await until(() => heard, 'fetched');
  assert.equal(heard, 'OggS-note');
  await until(() => calls('DELETE /v1/attachments/note.aac').length > 0, 'deleted');
  await settle();
  assert.equal(calls('DELETE /v1/attachments/note.aac').length, 1);
});

test('A VOICE NOTE LARGER THAN THE LIMIT IS CUT OFF THERE, and is still deleted', async () => {
  voiceOn = true;
  const l = await online();
  let problem = '';
  onOutcome = async (o) => {
    if (o.pass && o.msg.voice) await o.msg.voice.fetch(100_000).catch((e: Error) => (problem = e.message));
  };
  await deliver(l, voiceNote('endless'));
  await until(() => problem, 'cut off');
  assert.match(problem, /too large/);
  await until(() => calls('DELETE /v1/attachments/endless').length === 1, 'deleted');
  const { sent } = world;
  await settle();
  assert.equal(world.sent, sent, 'the download really stopped');
  assert.ok(sent < 20_000_000, `${sent} bytes`);
});

// ── the lost link ────────────────────────────────────────────────────────────────

const lost = () => {
  world.accounts = [];
};

test('A LOOK THAT GOT NO ANSWER NEVER COUNTS AS A LOST LINK', async () => {
  await online();
  const cannotAsk: Record<string, (c: Call) => Reply>[] = [
    { 'GET /v1/devices/': () => ({ status: 0 }) },
    { 'GET /v1/devices/': () => ({ status: 500 }) },
    { 'GET /v1/devices/': () => ({ status: 401 }) },
    { 'GET /v1/devices/': () => ({ status: 400, body: { error: 'Failed to connect to Signal' } }) },
    { 'GET /v1/devices/': () => ({ status: 400, body: { error: 'Specified account does not exist' } }), 'GET /v1/accounts': () => ({ status: 500 }) },
    { 'GET /v1/devices/': () => ({ status: 400, body: { error: 'Specified account does not exist' } }) }, // still listed
  ];
  for (const answers of cannotAsk) {
    world.answers = answers;
    for (let i = 0; i < 3; i++) await monitor.checkSignalHealthNow();
  }
  assert.deepEqual(alerts, []);
  assert.equal(monitor.signalIncident().down, false);
  assert.equal(fs.existsSync(HEALTH_FILE), false, 'and nothing was recorded');

  // One "lost", one "no answer", one "lost" is not two that agree.
  world.answers = {};
  lost();
  await monitor.checkSignalHealthNow();
  world.answers['GET /v1/devices/'] = () => ({ status: 0 });
  await monitor.checkSignalHealthNow();
  world.answers = {};
  await monitor.checkSignalHealthNow();
  assert.deepEqual(alerts, []);
});

test('TWO LOOKS THAT AGREE ARE ONE ALERT: saved before it is sent, and not sent again after a restart', async () => {
  await online();
  lost();
  await monitor.checkSignalHealthNow();
  assert.equal(alerts.length, 0);
  await monitor.checkSignalHealthNow();
  assert.equal(alerts.length, 1);
  const { alert, onDisk: saved } = alerts[0]!;
  assert.equal(alert.alertId, 'signal-link-lost');
  assert.equal((saved as { down: boolean }).down, true, 'a crash while sending cannot send it twice');
  assert.ok(!JSON.stringify(alert).includes(ME.slice(1)), 'no number in an alert');
  for (let i = 0; i < 3; i++) await monitor.checkSignalHealthNow();

  const restarted = loadMonitor();
  assert.equal(restarted.signalIncident().down, true);
  for (let i = 0; i < 3; i++) await restarted.checkSignalHealthNow();
  assert.equal(alerts.length, 1);

  world.accounts = [{ number: ME, aci: MY_ACI }];
  await restarted.checkSignalHealthNow();
  assert.equal(restarted.signalIncident().down, false);
  assert.equal(onDisk(HEALTH_FILE).down, false);
});

test('a restore, or Signal being switched off, is not a lost link', async () => {
  await online();
  lost();
  await lock.withUpdateLock('restore', 'busy', async () => {
    for (let i = 0; i < 3; i++) await monitor.checkSignalHealthNow();
  });
  config.saveSignalConfig({ enabled: false });
  for (let i = 0; i < 3; i++) await monitor.checkSignalHealthNow();
  assert.deepEqual(alerts, []);
});

// ── linking ──────────────────────────────────────────────────────────────────────

test('the account that appears after the code was shown is the one that is linked', async () => {
  world.accounts = [{ number: '+15550100077', aci: STRANGER }]; // somebody else's, at a gateway of their own
  on({ account: '' });
  await until(() => state() === 'not-linked', 'nothing linked');
  assert.deepEqual(await signal.startSignalLink(), { uri: LINK_CODE });
  assert.equal(calls('GET /v1/qrcodelink/raw')[0]!.url, '/v1/qrcodelink/raw?device_name=OpenMasjidOS');
  assert.deepEqual(calls('DELETE'), [], 'nothing is deleted at a gateway that is not ours');
  assert.deepEqual(await signal.linkState(), { linked: false, account: null });
  world.accounts.push({ number: ME, aci: MY_ACI });
  assert.deepEqual(await signal.linkState(), { linked: true, account: ME });
  assert.equal(onDisk(SIGNAL_FILE).signal.account, ME);
  await until(() => state() === 'connected', 'listening');
  await assert.rejects(signal.startSignalLink(), /already linked/);
});

test('a scan is noticed even when the page has been closed', async () => {
  world.accounts = [];
  on({ account: '' });
  await signal.startSignalLink();
  world.accounts.push({ number: ME, aci: MY_ACI });
  await until(() => state() === 'connected', 'listening');
  assert.equal(config.getSignalConfig().account, ME);
});

test('ASKING FOR ANOTHER CODE JUST AFTER A SCAN KEEPS THE ACCOUNT THAT WAS SCANNED', async () => {
  installed();
  world.accounts = [];
  on({ baseUrl: '', token: '', account: '' });
  signal.__timingsForTests.tickMs = 20;
  await signal.startSignalLink();
  world.accounts.push({ number: ME, aci: MY_ACI });
  await assert.rejects(signal.startSignalLink(), /already linked/);
  assert.equal(config.getSignalConfig().account, ME);
  assert.deepEqual(calls('DELETE'), []);
});

test('a code that is not Signal\'s is never shown', async () => {
  on({ account: '' });
  for (const body of [{}, { device_link_uri: 'https://example.org/' }, { device_link_uri: 5 }, 'text', { device_link_uri: 'sgnl://linkdevice?a b' }]) {
    world.answers['GET /v1/qrcodelink/raw'] = () => ({ status: 200, body });
    await assert.rejects(signal.startSignalLink(), /didn't give us a code/);
  }
  assert.deepEqual(await signal.linkState(), { linked: false, account: null });
});

test('an account with no phone number is known by its account id', async () => {
  world.accounts = [{ number: '', aci: MY_ACI.toUpperCase() }];
  assert.deepEqual(await signal.listAccounts({ url, key: KEY }), [{ id: MY_ACI, aci: MY_ACI }]);
  world.answers['GET /v1/accounts'] = () => ({ status: 500 });
  assert.equal(await signal.listAccounts({ url, key: KEY }), null, 'could not ask is not an empty list');

  // Linking one is kept: it used to be reported as linked and then dropped by the store.
  delete world.answers['GET /v1/accounts'];
  world.accounts = [];
  on({ account: '' });
  await signal.startSignalLink();
  world.accounts.push({ number: '', aci: MY_ACI });
  assert.deepEqual(await signal.linkState(), { linked: true, account: MY_ACI });
  assert.equal(onDisk(SIGNAL_FILE).signal.account, MY_ACI);
});

// ── the app on this machine ──────────────────────────────────────────────────────

const installed = (over = {}) => {
  machine.app = { id: APP, running: true, ports: [Number(new URL(url).port)], ...over };
};

test('the installed app is found by itself, with its own key', async () => {
  installed();
  on({ baseUrl: '', token: '' });
  await until(() => state() === 'connected', 'connected');
  assert.equal(link().auth, `Bearer ${KEY}`);
});

test('what is wrong with the installed app is said plainly, and Docker not answering is not "not installed"', async () => {
  on({ baseUrl: '', token: '' });
  await until(() => state() === 'no-gateway', 'none');
  assert.match(signal.signalStatus().detail, /isn't installed yet/);
  installed({ running: false });
  await until(() => /not running/.test(signal.signalStatus().detail), 'stopped');
  machine.dockerAnswers = false;
  await until(() => /Couldn't check/.test(signal.signalStatus().detail), 'not asked');
  machine.dockerAnswers = true;
  installed({ ports: [] });
  await until(() => /can't reach it/.test(signal.signalStatus().detail), 'no port');
  installed();
  await until(() => state() === 'connected', 'found by the ordinary check, once it runs');
});

test('an account left behind at our own app is cleared before a new link, or the phone could not be linked again', async () => {
  installed();
  on({ baseUrl: '', token: '', account: '' });
  await signal.startSignalLink();
  assert.deepEqual(calls('DELETE').map((c) => [c.url, c.body]), [
    [`/v1/devices/${encodeURIComponent(ME)}/local-data`, { ignore_registered: true }],
  ]);
  world.accounts.push({ number: ME, aci: MY_ACI });
  await until(() => state() === 'connected', 'the same phone, linked again');
});

// ── Settings ─────────────────────────────────────────────────────────────────────

function admin() {
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  return signalRouter.createCaller({
    username: 'admin', sessionToken: token, csrf, isWebSocket: false, ip: '192.168.1.20', host: null,
    viaTunnel: false, handedOver: false, remoteIp: null, setSessionCookie: () => {}, clearSessionCookie: () => {},
  } as never);
}
const refusedWith = (code: string, words: RegExp) => (e: unknown) => {
  const err = e as { code: string; message: string };
  assert.equal(err.code, code, err.message);
  assert.match(err.message, words);
  for (const secret of [KEY, OTHER_KEY, 'secretpart', YUSUF]) assert.ok(!err.message.includes(secret));
  return true;
};
const personId = () => people.listCommandPeople()[0]!.id;

test('nobody who is not signed in can ask or change anything', async () => {
  const caller = signalRouter.createCaller({ username: null, sessionToken: null, csrf: null } as never);
  for (const call of [
    () => caller.get(), () => caller.setEnabled({ enabled: true }), () => caller.save({}), () => caller.link(),
    () => caller.linkStatus(), () => caller.unlink(), () => caller.test({ personId: 'x' }), () => caller.remove(),
  ]) await assert.rejects(call(), refusedWith('UNAUTHORIZED', /sign in/));
});

test('Settings is told everything but the key', async () => {
  await online();
  const v = await admin().get();
  assert.ok(!JSON.stringify(v).includes(KEY));
  assert.deepEqual(
    [v.enabled, v.baseUrl, v.account, v.alertPersonId, v.tokenSet, v.status.state, v.incident.down, v.gatewayInstalled],
    [true, url, ME, null, true, 'connected', false, false],
  );
  assert.ok(!('token' in v));
  assert.equal(fs.statSync(SIGNAL_FILE).mode & 0o777, process.platform === 'win32' ? fs.statSync(SIGNAL_FILE).mode & 0o777 : 0o600);
});

test('A GATEWAY THAT FAILS THE CHECK IS NOT SAVED, and nothing else in that save is either', async () => {
  const caller = admin();
  const refuse = (input: Parameters<typeof caller.save>[0], words: RegExp) =>
    assert.rejects(caller.save({ alertPersonId: personId(), ...input }), refusedWith('BAD_REQUEST', words));
  const before = onDisk(SIGNAL_FILE);
  await refuse({ baseUrl: url, token: OTHER_KEY }, /didn't accept the key/);
  world.open = true;
  await refuse({ baseUrl: url, token: KEY }, /anyone on your network/);
  world.open = false;
  world.answers['GET /v1/about'] = () => ({ status: 0 });
  await refuse({ baseUrl: url, token: KEY }, /didn't answer/);
  world.answers = { 'GET /v1/accounts': () => ({ status: 500 }) };
  await refuse({ baseUrl: url, token: KEY }, /didn't answer/);
  world.answers = {};
  world.calls = [];
  await refuse({ baseUrl: url }, /key as well/);
  await refuse({ token: KEY }, /address as well/);
  await refuse({ baseUrl: url, token: 'two words' }, /space or an unusual character/);
  await refuse({ baseUrl: 'ftp://192.168.1.20', token: KEY }, /http:\/\/ or https/);
  await refuse({ baseUrl: 'nonsense', token: KEY }, /web address/);
  await refuse({ baseUrl: `http://user:${KEY}@192.168.1.20`, token: KEY }, /own box/);
  await refuse({ baseUrl: `${url}/v1/about`, token: KEY }, /only the address and port/);
  assert.deepEqual(world.calls, []);
  await assert.rejects(caller.save({ baseUrl: url, token: KEY, alertPersonId: 'gone' }), refusedWith('BAD_REQUEST', /not on your list/));
  assert.deepEqual(onDisk(SIGNAL_FILE), before);
});

test('a gateway that passes is saved, and THE KEY IS NOT SENT TO A NEW ADDRESS UNLESS IT IS TYPED AGAIN', async () => {
  const caller = admin();
  await caller.setEnabled({ enabled: true });
  const v = await caller.save({ baseUrl: `${url}/`, token: KEY });
  assert.deepEqual([v.baseUrl, v.tokenSet, v.account], [url, true, ME], 'the account it holds already');

  world.calls = [];
  await assert.rejects(caller.save({ baseUrl: foreignUrl }), refusedWith('BAD_REQUEST', /key as well/));
  await caller.save({ baseUrl: url }); // unchanged, and the key is kept
  await caller.save({ alertPersonId: personId() });
  assert.deepEqual([config.getSignalConfig().token, config.getSignalConfig().alertPersonId], [KEY, personId()]);

  world.key = OTHER_KEY;
  assert.equal((await caller.save({ token: OTHER_KEY })).account, ME, 'the same gateway keeps its account');
  world.accounts = [];
  world.key = KEY;
  assert.equal((await caller.save({ token: KEY })).account, '', 'one that has never heard of it does not');

  const back = await caller.save({ baseUrl: '' });
  assert.deepEqual([back.baseUrl, back.tokenSet, back.alertPersonId], ['', false, personId()]);
});

test('AN ACCOUNT THE GATEWAY HELD BEFORE US IS NOT OURS TO DELETE, and with several there nobody guesses', async () => {
  const caller = admin();
  await caller.save({ baseUrl: url, token: KEY });
  assert.equal(config.getSignalConfig().account, ME);
  assert.deepEqual(await caller.unlink(), { cleared: true });
  assert.equal(config.getSignalConfig().account, '');
  assert.equal((await caller.save({ baseUrl: url })).account, ME, 'saving again takes it up again');
  await caller.unlink();
  world.accounts.push({ number: '+15550100077', aci: STRANGER });
  assert.equal((await caller.save({ baseUrl: url })).account, '');
  assert.deepEqual(calls('DELETE'), []);
});

test('switching it on starts the hidden app if it is stopped, and says so when it cannot', async () => {
  const caller = admin();
  installed({ running: false });
  await caller.setEnabled({ enabled: true });
  assert.deepEqual(machine.did, [['start', APP]]);
  machine.fails = new Error("This app couldn't be started.");
  await assert.rejects(caller.setEnabled({ enabled: true }), refusedWith('INTERNAL_SERVER_ERROR', /switched on, but/));
  machine.did = [];
  await caller.setEnabled({ enabled: false });
  installed();
  await caller.setEnabled({ enabled: true });
  assert.deepEqual(machine.did, []);
});

test('THE LINK CODE GOES TO THE SCREEN AND NOWHERE ELSE', async () => {
  world.accounts = [];
  on({ account: '' });
  const caller = admin();
  const r = await caller.link();
  assert.equal(r.uri, LINK_CODE);
  assert.ok(r.qr.size > 20 && r.qr.modules.length > 0);
  assert.deepEqual(await caller.linkStatus(), { linked: false, account: null });
  assert.ok(!JSON.stringify([await caller.get(), signal.signalStatus()]).includes('secretpart'));
  assert.ok(!fs.readFileSync(SIGNAL_FILE, 'utf8').includes('secretpart'));
  world.accounts.push({ number: ME, aci: MY_ACI });
  await until(() => config.getSignalConfig().account, 'linked');
  assert.deepEqual(await caller.linkStatus(), { linked: true, account: ME });
  await assert.rejects(caller.link(), refusedWith('BAD_REQUEST', /already linked/));
});

test('unlinking stops listening, forgets the account and clears the warning, even when the gateway cannot be told', async () => {
  const caller = admin();
  let l = await online();
  assert.deepEqual(await caller.unlink(), { cleared: true });
  await until(() => !l.open, 'closed');
  assert.deepEqual([config.getSignalConfig().account, world.accounts], ['', []]);

  world = fresh();
  l = await online();
  lost();
  await monitor.checkSignalHealthNow();
  await monitor.checkSignalHealthNow();
  assert.equal((await caller.get()).incident.down, monitor.signalIncident().down);
  world.answers['DELETE '] = () => ({ status: 0 });
  assert.deepEqual(await caller.unlink(), { cleared: false });
  assert.equal(config.getSignalConfig().account, '');
  assert.equal((await caller.get()).incident.down, false);
});

test('a test message reaches the person, or says why it did not', async () => {
  const caller = admin();
  await assert.rejects(caller.test({ personId: personId() }), refusedWith('PRECONDITION_FAILED', /Switch Signal on/));
  await online();
  assert.deepEqual(await caller.test({ personId: personId() }), { sent: true });
  assert.deepEqual(calls('POST /v2/send').map((c) => c.body.recipients), [[YUSUF]]);
  world.answers['POST /v2/send'] = () => ({ status: 429 });
  await assert.rejects(caller.test({ personId: personId() }), refusedWith('BAD_REQUEST', /slow down/));
  world.answers['POST /v2/send'] = () => ({ status: 400, body: { error: `Failed: ${YUSUF}` } });
  await assert.rejects(caller.test({ personId: personId() }), refusedWith('BAD_REQUEST', /wouldn't take/));
  await assert.rejects(caller.test({ personId: 'gone' }), refusedWith('NOT_FOUND', /not on your list/));
  const maryam = people.addCommandPerson(null, 'Maryam', ['os:read']).find((p) => p.label === 'Maryam')!;
  await assert.rejects(caller.test({ personId: maryam.id }), refusedWith('PRECONDITION_FAILED', /Maryam has not linked/));
});

test('REMOVING SIGNAL FORGETS IT ALL: the account, the key, everybody\'s account id, the alerts, and the app with its data', async () => {
  const caller = admin();
  installed();
  const l = await online();
  await caller.save({ alertPersonId: personId() });
  assert.deepEqual(await caller.remove(), { cleared: true, gatewayInstalled: false });
  await until(() => !l.open, 'closed');
  assert.deepEqual(onDisk(SIGNAL_FILE).signal, { enabled: false, baseUrl: '', token: '', account: '', adopted: false, alertPersonId: null });
  assert.deepEqual([people.listCommandPeople()[0]!.signalId, people.listCommandPeople()[0]!.phone], [null, YUSUF_PHONE]);
  assert.deepEqual(clearedAlerts, ['signal']);
  assert.deepEqual(machine.did, [['remove', APP, true]]);
  assert.equal(calls('DELETE /v1/devices/').length, 1);

  machine.did = [];
  assert.deepEqual(await caller.remove({ deleteGateway: false }), { cleared: false, gatewayInstalled: true });
  assert.deepEqual(machine.did, []);
  machine.fails = new Error("This app couldn't be removed. Please try again.");
  await assert.rejects(caller.remove(), refusedWith('INTERNAL_SERVER_ERROR', /settings were deleted, but/));
});

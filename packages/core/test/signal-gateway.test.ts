// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The Signal client against a stand-in gateway: a real HTTP and WebSocket server on this
 * machine. Nothing here can reach the internet, or Docker.
 *
 * What must never happen: a gateway that asks for no key being used; the key going
 * anywhere but the gateway; somebody not on the list being listened to or having their
 * voice note fetched; "could not ask" being read as "the account is gone"; and a key, a
 * captcha, a code, a PIN, a message or a whole number leaving in a log line.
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
const MARYAM = 'd7d7d7d7-1111-4222-8333-777777777777';
const CAPTCHA = 'signalcaptcha://signal-hcaptcha.5fad97ac.registration.captcha-secretpart';
const CODE = '482913';
const PIN = 'pin-7731';
const OLD_PIN = 'pin-0042';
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
  /** Accounts signal-cli skipped as it started, until somebody listens for them. */
  skipped: [] as { number: string; aci: string }[],
  /** The PIN the number was locked with before. */
  lockedWith: '',
  /** The keys signal-cli knows, as it lists them. */
  identities: [] as Record<string, unknown>[],
  /** Bytes sent of an attachment that never ends. */
  sent: 0,
  socketMoved: '',
});
let world = fresh();
let url = '';
let foreignUrl = '';
const foreignVisits: { url: string; auth: string | undefined }[] = [];
const idIn = (c: { url: string }) => decodeURIComponent(c.url.split('/')[3]!);
const isThere = (c: { url: string }) => world.accounts.some((a) => (a.number || a.aci) === idIn(c));
const NO_ACCOUNT = { status: 400, body: { error: 'Specified account does not exist' } };
const said = (error: string) => () => ({ status: 400, body: { error } });

/** The answers are the ones signal-cli-rest-api 0.102 gives in this mode. */
function registering(c: Call): Reply {
  const code = /\/verify\/([^/]*)$/.exec(c.url)?.[1];
  if (code === undefined) return { status: 201 };
  if (code !== CODE) return said('Verify error: StatusCode: 403')();
  if (world.lockedWith && !c.body?.pin) return said('Verification failed! This number is locked with a pin. Hours remaining until reset: 160')();
  if (world.lockedWith && c.body.pin !== world.lockedWith) return said('Verification failed! Invalid pin, tries remaining: 9')();
  world.accounts.push({ number: idIn(c), aci: MY_ACI });
  return { status: 201 };
}

/** signal-cli checks a safety number against the key it has now, and takes one way or the other. */
function trusting(c: Call): Reply {
  const key = world.identities.find((k) => k.uuid === decodeURIComponent(c.url.split('/')[5]!));
  const { verified_safety_number: number, trust_all_known_keys: all } = c.body;
  if (!key || (number ? all !== undefined || number !== key.safety_number : all !== true)) return said('Failed to trust the identity')();
  key.status = number ? 'TRUSTED_VERIFIED' : 'TRUSTED_UNVERIFIED';
  return { status: 204 };
}

function usual(c: Call): Reply {
  if (c.url === '/v1/about') return { status: 200, body: { versions: ['v1', 'v2'], build: 2, mode: 'json-rpc', version: '0.102' } };
  if (c.url === '/v1/accounts') return { status: 200, body: world.accounts };
  if (c.url.endsWith('/local-data')) {
    if (!isThere(c)) return NO_ACCOUNT;
    world.accounts = world.accounts.filter((a) => (a.number || a.aci) !== idIn(c));
    return { status: 204 };
  }
  if (c.method === 'POST' && c.url.startsWith('/v1/register/')) return registering(c);
  if (c.method === 'POST' && c.url.startsWith('/v1/unregister/')) return isThere(c) ? { status: 204 } : NO_ACCOUNT;
  if (c.method === 'POST' && /^\/v1\/accounts\/[^/]+\/pin$/.test(c.url)) return isThere(c) ? { status: 201 } : NO_ACCOUNT;
  if (c.method === 'PUT' && c.url.startsWith('/v1/profiles/')) return isThere(c) ? { status: 204 } : NO_ACCOUNT;
  if (c.method === 'GET' && c.url.startsWith('/v1/identities/')) return isThere(c) ? { status: 200, body: world.identities } : NO_ACCOUNT;
  if (c.method === 'PUT' && c.url.startsWith('/v1/identities/')) return trusting(c);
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
    world.accounts.push(...world.skipped.splice(0));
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

/** What signal-cli delivers instead of a message, when the sender's key has changed. */
const refusedKey = (sourceUuid = YUSUF) =>
  frame(null, { sourceUuid }, { exception: { message: `Untrusted identity ${sourceUuid}`, type: 'UntrustedIdentityException' } });
const NUMBER = Array.from({ length: 12 }, (_, i) => String(41_300 + i)).join(' ');
const keyOf = (uuid: string, over: Record<string, unknown> = {}) => ({
  number: '', status: 'UNTRUSTED', fingerprint: 'ab cd', added: '1', safety_number: NUMBER, uuid, ...over,
});

/** Send something, then a real command, and wait for the command: whatever was going to
 *  happen to the first has happened by then. */
let marks = 0;
async function deliverAs(who: string, l: Link, ...frames: unknown[]): Promise<void> {
  for (const f of frames) l.ws.send(typeof f === 'string' ? f : JSON.stringify(f));
  const mark = `!mark ${++marks}`;
  convo.resetConversations(); // the marker must not be rate limited
  l.ws.send(JSON.stringify(says(mark, { sourceUuid: who })));
  await until(() => bodies().includes(mark), 'the marker');
  outcomes = outcomes.filter((o) => !(o.pass && o.msg.body === mark));
}
const deliver = (l: Link, ...frames: unknown[]) => deliverAs(YUSUF, l, ...frames);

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
  for (const secret of [KEY, OTHER_KEY, CAPTCHA, NUMBER, NUMBER.slice(0, 11), 'Yusuf', 'secretpart', CODE, PIN, OLD_PIN, ME, ME.slice(1), YUSUF, YUSUF_PHONE, STRANGER, MY_ACI, 'os stats', '!mark']) {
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
  await assert.rejects(signal.startRegistration(ME, CAPTCHA, false), /answers without a key/);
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

test('an account the gateway does not list is waited for, and LISTENING FOR IT IS WHAT BRINGS IT BACK', async () => {
  world.accounts = [];
  on();
  await until(() => state() === 'not-registered' && world.links.length > 1, 'waiting');
  assert.match(signal.signalStatus().detail, /doesn't have your Signal account ready/);
  assert.ok(world.links.every((l) => l.auth === `Bearer ${KEY}`));
  await until(() => world.links.slice(0, -1).every((l) => !l.open), 'none of them kept: it would hear nothing');
  // signal-cli started without the internet, and tries again only when it is asked for the account.
  world.skipped = [{ number: ME, aci: MY_ACI }];
  await until(() => state() === 'connected', 'back by itself');
});

test('no Signal account says so, and nothing is listened for', async () => {
  on({ account: '' });
  await until(() => state() === 'not-registered', 'no number');
  assert.match(signal.signalStatus().detail, /No phone number is registered/);
  assert.equal(world.links.length, 0);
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
  const maryam = people.addCommandPerson(null, 'Maryam', ['os:read']).find((p) => p.label === 'Maryam')!;
  people.setPersonIdentity(maryam.id, 'signal', MARYAM);
  const l = await online();
  await deliverAs(MARYAM, l, refusedKey(STRANGER));
  assert.equal(signal.signalStatus().detail, 'Listening for commands.', 'a stranger cannot put words there');
  assert.deepEqual((await admin().get()).untrusted, []);

  await deliverAs(MARYAM, l, refusedKey());
  assert.match(signal.signalStatus().detail, /new phone/);
  assert.equal(state(), 'connected');
  assert.deepEqual(bodies(), []);
  const { untrusted } = await admin().get();
  assert.deepEqual(untrusted, [{ personId: people.listCommandPeople().find((p) => p.label === 'Yusuf')!.id, label: 'Yusuf' }], 'who, and nothing else');

  // A renewed connection says "listening" again, and must not wipe it.
  ahead += 16 * 60_000;
  await until(() => world.links.length === 2 && link().open && signal.signalStatus().connectedAt, 'renewed');
  assert.match(signal.signalStatus().detail, /new phone/);
  assert.doesNotMatch(signal.signalStatus().detail, /Yusuf|\d/, 'the detail is logged, so it names nobody');
});

/** Yusuf's key has changed: say so, and wait until Settings knows. */
async function changedKey(l: Link): Promise<void> {
  l.ws.send(JSON.stringify(refusedKey()));
  await until(() => signal.untrustedPeople().length === 1, 'the new key');
}

test('TRUSTING A NEW PHONE: the admin compares its number, exactly that key is trusted, and the warning goes', async () => {
  const caller = admin();
  await changedKey(await online());
  world.identities = [
    keyOf(STRANGER, { safety_number: NUMBER.replace('41300', '99999') }),
    keyOf(MY_ACI, { status: 'TRUSTED_VERIFIED' }),
    keyOf(YUSUF),
  ];
  assert.deepEqual(await caller.safetyNumber({ personId: personId() }), { safetyNumber: NUMBER });
  assert.deepEqual(calls('PUT /v1/identities/'), [], 'looking trusts nothing');

  const after = await caller.trustPerson({ personId: personId(), safetyNumber: NUMBER });
  assert.deepEqual(calls('GET /v1/identities/').at(-1)!.url, at('/v1/identities'));
  assert.deepEqual(calls('PUT').map((c) => [c.url, c.body]), [[at('/v1/identities', `/trust/${YUSUF}`), { verified_safety_number: NUMBER }]]);
  assert.deepEqual([after.untrusted, after.status.detail], [[], 'Listening for commands.']);
  assert.deepEqual(world.identities.map((k) => k.status), ['UNTRUSTED', 'TRUSTED_VERIFIED', 'TRUSTED_VERIFIED'], 'nobody else is');
});

test('A KEY THE ADMIN WAS NOT SHOWN IS NEVER TRUSTED', async () => {
  const caller = admin();
  await changedKey(await online());
  const id = { personId: personId() };
  // It changed again while they were comparing, or appeared after they were told there was none.
  world.identities = [keyOf(YUSUF, { safety_number: NUMBER.replace('41300', '99999') })];
  for (const safetyNumber of [NUMBER, null]) await assert.rejects(caller.trustPerson({ ...id, safetyNumber }), refusedWith('BAD_REQUEST', /not the one you were shown/));
  // Until signal-cli has fetched the new key it lists the old one, which IS trusted.
  for (const identities of [[keyOf(YUSUF, { status: 'TRUSTED_UNVERIFIED' })], [keyOf(STRANGER)], []]) {
    world.identities = identities;
    await assert.rejects(caller.safetyNumber(id), refusedWith('BAD_REQUEST', /doesn't have their new key yet/));
    await assert.rejects(caller.trustPerson({ ...id, safetyNumber: null }), refusedWith('BAD_REQUEST', /doesn't have their new key yet/));
  }
  // Could not ask is not "there is no number".
  for (const [status, words] of [[500, /didn't answer/], [0, /didn't answer/], [404, /may need an update/]] as const) {
    world.answers['GET /v1/identities/'] = () => ({ status });
    await assert.rejects(caller.safetyNumber(id), refusedWith('BAD_REQUEST', words));
    await assert.rejects(caller.trustPerson({ ...id, safetyNumber: null }), refusedWith('BAD_REQUEST', words));
  }
  assert.deepEqual(calls('PUT'), []);
  assert.equal((await caller.get()).untrusted.length, 1, 'still waiting');
});

test('a new key with no number to compare can be trusted once the admin was told so, and a refusal changes nothing', async () => {
  const caller = admin();
  await changedKey(await online());
  const id = { personId: personId() };
  for (const none of ['', null, 'not a number']) {
    world.identities = [keyOf(YUSUF, { safety_number: none })];
    assert.deepEqual(await caller.safetyNumber(id), { safetyNumber: null });
  }
  world.answers['PUT /v1/identities/'] = said(`Failed to trust ${YUSUF}`);
  await assert.rejects(caller.trustPerson({ ...id, safetyNumber: null }), refusedWith('BAD_REQUEST', /didn't accept that/));
  assert.equal((await caller.get()).untrusted.length, 1);
  world.answers = {};
  assert.deepEqual((await caller.trustPerson({ ...id, safetyNumber: null })).untrusted, []);
  assert.deepEqual(calls('PUT').at(-1)!.body, { trust_all_known_keys: true });

  await assert.rejects(caller.trustPerson({ personId: 'gone', safetyNumber: null }), refusedWith('NOT_FOUND', /not on your list/));
  const maryam = people.addCommandPerson(null, 'Maryam', ['os:read']).find((p) => p.label === 'Maryam')!;
  await assert.rejects(caller.trustPerson({ personId: maryam.id, safetyNumber: null }), refusedWith('PRECONDITION_FAILED', /Maryam has not linked/));
});

test('THE NEW PHONE WARNING GOES when the person is unlinked, writes again, or the number is unregistered', async () => {
  const caller = admin();
  const l = await online();
  await changedKey(l);
  people.setPersonIdentity(personId(), 'signal', null);
  assert.deepEqual([signal.untrustedPeople(), signal.signalStatus().detail], [[], 'Listening for commands.']);
  people.setPersonIdentity(personId(), 'signal', YUSUF);

  await changedKey(l);
  await deliver(l, says('hello')); // it got through, so the key was trusted at the gateway
  assert.deepEqual(signal.untrustedPeople(), []);

  await changedKey(l);
  await caller.unregister();
  assert.deepEqual((await caller.get()).untrusted, []);
  await assert.rejects(caller.trustPerson({ personId: personId(), safetyNumber: null }), refusedWith('BAD_REQUEST', /Register a phone number first/));
  world.accounts = [{ number: ME, aci: MY_ACI }];
  await signal.startRegistration(ME, CAPTCHA, false);
  assert.deepEqual((await caller.get()).untrusted, [], 'nor does the same number bring it back');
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

// ── the lost account ─────────────────────────────────────────────────────────────

const lost = () => {
  world.accounts = [];
};

test('A LOOK THAT GOT NO ANSWER NEVER COUNTS AS A LOST ACCOUNT', async () => {
  await online();
  const cannotAsk: Record<string, (c: Call) => Reply>[] = [
    { 'GET /v1/accounts': () => ({ status: 0 }) },
    { 'GET /v1/accounts': () => ({ status: 500 }) },
    { 'GET /v1/accounts': () => ({ status: 401 }) },
    { 'GET /v1/accounts': () => ({ status: 404 }) },
    { 'GET /v1/accounts': () => ({ status: 200, body: { error: 'not a list' } }) },
    {}, // still listed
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
  world.answers['GET /v1/accounts'] = () => ({ status: 0 });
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
  assert.doesNotMatch(JSON.stringify(alert), /linked device|unlink|scan/i, 'there is no phone to look at');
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

test('a restore, or Signal being switched off, is not a lost account', async () => {
  await online();
  lost();
  await lock.withUpdateLock('restore', 'busy', async () => {
    for (let i = 0; i < 3; i++) await monitor.checkSignalHealthNow();
  });
  config.saveSignalConfig({ enabled: false });
  for (let i = 0; i < 3; i++) await monitor.checkSignalHealthNow();
  assert.deepEqual(alerts, []);
});

// ── registering the masjid's number ──────────────────────────────────────────────

const finish = { code: CODE, pin: PIN, name: 'Masjid An-Noor' };
const bodyOf = (start: string) => calls(start).map((c) => c.body);
const at = (what: string, rest = '') => `${what}/${encodeURIComponent(ME)}${rest}`;

test('A NUMBER IS REGISTERED IN TWO STEPS: a code, then the PIN and the name, and it is listened to at once', async () => {
  world.accounts = [];
  on({ account: '' });
  assert.deepEqual(await signal.startRegistration(ME, CAPTCHA, false), { registered: false });
  assert.equal(signal.pendingNumber(), ME, 'the page may be loaded again before the code comes');
  assert.equal(config.getSignalConfig().account, '', 'not ours until the code proves it');
  assert.deepEqual(await signal.finishRegistration(finish), { pinSet: true, nameSet: true });
  assert.deepEqual(
    world.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]),
    [
      ['POST', at('/v1/register'), { captcha: CAPTCHA, use_voice: false }],
      ['POST', at('/v1/register', `/verify/${CODE}`), {}],
      ['POST', at('/v1/accounts', '/pin'), { pin: PIN }],
      ['PUT', at('/v1/profiles'), { name: 'Masjid An-Noor' }],
    ],
  );
  const saved = onDisk(SIGNAL_FILE).signal;
  assert.deepEqual([saved.account, saved.displayName, saved.adopted], [ME, 'Masjid An-Noor', false]);
  assert.ok(!JSON.stringify(saved).includes(PIN), 'the PIN is never kept');
  assert.equal(signal.pendingNumber(), null);
  await until(() => state() === 'connected', 'listening');
  await assert.rejects(signal.startRegistration(ME, CAPTCHA, false), /already registered/);
});

test('a call is asked for when it is chosen, and a number locked before needs its old PIN', async () => {
  world.accounts = [];
  world.lockedWith = OLD_PIN;
  on({ account: '' });
  await signal.startRegistration(ME, CAPTCHA, true);
  assert.deepEqual(bodyOf('POST /v1/register/'), [{ captcha: CAPTCHA, use_voice: true }]);
  await assert.rejects(signal.finishRegistration(finish), /locked with a PIN before/);
  await assert.rejects(signal.finishRegistration({ ...finish, existingPin: 'wrong' }), /not the PIN.*Tries left: 9/);
  assert.deepEqual([config.getSignalConfig().account, signal.pendingNumber()], ['', ME], 'and it can be tried again');
  assert.deepEqual(await signal.finishRegistration({ ...finish, existingPin: OLD_PIN }), { pinSet: true, nameSet: true });
  assert.deepEqual(bodyOf('POST /v1/accounts/'), [{ pin: PIN }], 'locked with the new one from now on');
});

test("SIGNAL'S OWN WORDS ARE NEVER SHOWN: every refusal is said plainly, and changes nothing", async () => {
  world.accounts = [];
  on({ account: '' });
  const noCode: [string, RegExp][] = [
    ['Captcha required for verification (null)', /another captcha/],
    ['Invalid captcha given.\nNext Captcha may be provided at 2026-12-27', /Each one works once/],
    ['Rate limit reached\nNext attempt may be tried at 2026-12-28', /too many tries/],
    ['Couldn\'t use SMS verification to register the specified number. Wait 60 seconds and try again with {"use_voice": true}', /choose a voice call/],
    [`Failed to register: ${ME} ${CAPTCHA}`, /wouldn't send a code/],
  ];
  for (const [error, words] of noCode) {
    world.answers['POST /v1/register/'] = said(error);
    await assert.rejects(signal.startRegistration(ME, CAPTCHA, false), (e: Error) => {
      assert.match(e.message, words);
      assert.ok(!e.message.includes(ME) && !e.message.includes('secretpart'));
      return true;
    });
  }
  world.answers['POST /v1/register/'] = said('Before requesting voice verification you need to request SMS verification and wait a minute.');
  await assert.rejects(signal.startRegistration(ME, CAPTCHA, true), /text message first/);
  world.answers['POST /v1/register/'] = () => ({ status: 404 });
  await assert.rejects(signal.startRegistration(ME, CAPTCHA, false), /may need an update/);
  world.answers['POST /v1/register/'] = () => ({ status: 0 });
  await assert.rejects(signal.startRegistration(ME, CAPTCHA, false), /didn't answer/);
  assert.equal(signal.pendingNumber(), null);
  await assert.rejects(signal.finishRegistration(finish), /ask for a new code first/);

  world.answers = {};
  await signal.startRegistration(ME, CAPTCHA, false);
  await assert.rejects(signal.finishRegistration({ ...finish, code: '000000' }), /wasn't accepted/);
  world.answers['POST /v1/register/'] = said('Verify error: No registration verification session active');
  await assert.rejects(signal.finishRegistration(finish), /run out/);
  world.answers['POST /v1/register/'] = said('Account is pin locked, but pin data has been deleted on the server.');
  await assert.rejects(signal.finishRegistration(finish), /no longer keeps/);
  assert.equal(config.getSignalConfig().account, '');
  assert.deepEqual([...calls('POST /v1/accounts/'), ...calls('PUT ')], [], 'no PIN and no name for a number that is not ours');
  signal.cancelRegistration();
  assert.equal(signal.pendingNumber(), null);
});

test('A NUMBER WHOSE CODE WAS ACCEPTED IS REGISTERED, whatever fails after that', async () => {
  world.accounts = [];
  on({ account: '' });
  await signal.startRegistration(ME, CAPTCHA, false);
  // The gateway did it, and its answer was lost on the way back.
  world.answers['POST /v1/register/'] = (c) => {
    registering(c);
    return { status: 0 };
  };
  world.answers['POST /v1/accounts/'] = () => ({ status: 400 });
  world.answers['PUT '] = () => ({ status: 500 });
  assert.deepEqual(await signal.finishRegistration(finish), { pinSet: false, nameSet: false });
  assert.deepEqual([config.getSignalConfig().account, config.getSignalConfig().displayName], [ME, '']);
});

test('a number the gateway already has is used as it is, and Signal is not asked for a code', async () => {
  installed();
  on({ baseUrl: '', token: '', account: '' });
  assert.deepEqual(await signal.startRegistration(ME, CAPTCHA, false), { registered: true });
  assert.deepEqual([config.getSignalConfig().account, config.getSignalConfig().adopted], [ME, false], 'left at our own app');
  config.saveSignalConfig({ baseUrl: url, token: KEY, account: '' });
  assert.deepEqual(await signal.startRegistration(ME, CAPTCHA, false), { registered: true });
  assert.equal(config.getSignalConfig().adopted, true, "somebody else may use it at the masjid's own gateway");
  assert.deepEqual(calls('POST'), []);
});

test('NOTHING OF THE OLD WAY IS LEFT: no route but the ones the gateway allows is ever asked for', async () => {
  world.accounts = [];
  on({ account: '' });
  await signal.startRegistration(ME, CAPTCHA, false);
  await signal.finishRegistration(finish);
  await until(() => state() === 'connected', 'listening');
  await signal.sendSignalMessage(YUSUF, 'hello');
  await monitor.checkSignalHealthNow();
  world.identities = [keyOf(YUSUF)];
  await signal.trustNewPhone(YUSUF, NUMBER);
  await signal.unregisterSignal();
  const allowed = [
    /^GET \/v1\/(about|accounts)$/, /^POST \/v1\/register\/[^/]+(\/verify\/[^/]+)?$/, /^(POST|DELETE) \/v1\/accounts\/[^/]+\/pin$/,
    /^PUT \/v1\/profiles\/[^/]+$/, /^POST \/v1\/unregister\/[^/]+$/, /^DELETE \/v1\/devices\/[^/]+\/local-data$/, /^POST \/v2\/send$/,
    /^(GET|DELETE) \/v1\/attachments\/[^/]+$/, /^GET \/v1\/identities\/[^/]+$/, /^PUT \/v1\/identities\/[^/]+\/trust\/[^/]+$/,
  ];
  for (const c of world.calls) assert.ok(allowed.some((r) => r.test(`${c.method} ${c.url}`)), `${c.method} ${c.url}`);
  const root = path.join(__dirname, '../..');
  for (const f of ['core/src/notify/signal-gateway.ts', 'core/src/trpc/routers/signal.ts', 'core/src/system/signal-monitor.ts', 'ui/src/routes/settings/SignalPanel.tsx']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /qrcode|linked devices?\b|linkdevice|scan/i, f);
  }
});

test('an account with no phone number is known by its account id', async () => {
  world.accounts = [{ number: '', aci: MY_ACI.toUpperCase() }];
  assert.deepEqual(await signal.listAccounts({ url, key: KEY }), [{ id: MY_ACI, aci: MY_ACI }]);
  world.answers['GET /v1/accounts'] = () => ({ status: 500 });
  assert.equal(await signal.listAccounts({ url, key: KEY }), null, 'could not ask is not an empty list');

  // One found at the masjid's own gateway is kept, though it is not a phone number.
  delete world.answers['GET /v1/accounts'];
  assert.equal((await admin().save({ baseUrl: url, token: KEY })).account, MY_ACI);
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
  for (const secret of [KEY, OTHER_KEY, 'secretpart', PIN, OLD_PIN, YUSUF, NUMBER]) assert.ok(!err.message.includes(secret));
  return true;
};
const personId = () => people.listCommandPeople()[0]!.id;

test('nobody who is not signed in can ask or change anything', async () => {
  const caller = signalRouter.createCaller({ username: null, sessionToken: null, csrf: null } as never);
  for (const call of [
    () => caller.get(), () => caller.setEnabled({ enabled: true }), () => caller.save({}), () => caller.cancelRegister(),
    () => caller.register({ number: ME, captcha: CAPTCHA, voice: false }), () => caller.verify(finish), () => caller.unregister(),
    () => caller.setName({ name: 'x' }), () => caller.setPin({ pin: PIN }), () => caller.test({ personId: 'x' }), () => caller.remove(),
    () => caller.safetyNumber({ personId: 'x' }), () => caller.trustPerson({ personId: 'x', safetyNumber: null }),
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
  assert.deepEqual(await caller.unregister(), { cleared: true });
  assert.equal(config.getSignalConfig().account, '');
  assert.equal((await caller.save({ baseUrl: url })).account, ME, 'saving again takes it up again');
  await caller.unregister();
  world.accounts.push({ number: '+15550100077', aci: STRANGER });
  assert.equal((await caller.save({ baseUrl: url })).account, '');
  assert.deepEqual([...calls('DELETE'), ...calls('POST')], [], 'nor to unregister');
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

test('WHAT IS TYPED IS CHECKED BEFORE SIGNAL IS ASKED, and the captcha, the code and the PIN are kept nowhere', async () => {
  world.accounts = [];
  on({ account: '' });
  const caller = admin();
  const bad = (words: RegExp) => refusedWith('BAD_REQUEST', words);
  const step1 = { number: ME, captcha: CAPTCHA, voice: false };
  for (const number of ['', '07700 900123', '0044 7700 900123', '12345']) {
    await assert.rejects(caller.register({ ...step1, number }), bad(/whole phone number/));
  }
  for (const captcha of ['', 'secretpart', 'https://signalcaptchas.org/', 'signalcaptcha://', 'signalcaptcha://a b']) {
    await assert.rejects(caller.register({ ...step1, captcha }), bad(/whole captcha link/));
  }
  assert.deepEqual(calls('POST'), []);
  assert.deepEqual(await caller.register({ ...step1, number: ME.slice(1), captcha: ` ${CAPTCHA}\n` }), { registered: false });
  assert.deepEqual(calls('POST').map((c) => [c.url, c.body.captcha]), [[at('/v1/register'), CAPTCHA]]);
  assert.equal((await caller.get()).pendingNumber, ME);

  for (const code of ['', '12345', '1234567', 'abcdef', '../accounts']) await assert.rejects(caller.verify({ ...finish, code }), bad(/six digits/));
  for (const pin of ['', '123', 'two words', 'x'.repeat(21)]) await assert.rejects(caller.verify({ ...finish, pin }), bad(/4 to 20/));
  await assert.rejects(caller.verify({ ...finish, name: '  ' }), bad(/Type a name/));
  assert.equal(calls('POST').length, 1);
  assert.deepEqual(await caller.verify({ ...finish, code: `${CODE.slice(0, 3)}-${CODE.slice(3)}` }), { pinSet: true, nameSet: true });
  const v = await caller.get();
  assert.deepEqual([v.account, v.displayName, v.pendingNumber], [ME, 'Masjid An-Noor', null]);
  for (const kept of [JSON.stringify([v, signal.signalStatus()]), fs.readFileSync(SIGNAL_FILE, 'utf8')]) {
    for (const secret of ['secretpart', PIN, CODE]) assert.ok(!kept.includes(secret));
  }
});

test('the name and the PIN can be changed later, and are only believed once Signal has them', async () => {
  const caller = admin();
  await assert.rejects(caller.setPin({ pin: PIN }), refusedWith('BAD_REQUEST', /Register a phone number first/));
  await online();
  assert.equal((await caller.setName({ name: ' Masjid Al-Huda ' })).displayName, 'Masjid Al-Huda');
  await caller.setPin({ pin: PIN });
  assert.deepEqual([bodyOf('PUT '), bodyOf('POST ')], [[{ name: 'Masjid Al-Huda' }], [{ pin: PIN }]]);
  world.answers['PUT '] = () => ({ status: 400 });
  world.answers['POST '] = () => ({ status: 400 });
  await assert.rejects(caller.setName({ name: 'Another' }), refusedWith('BAD_REQUEST', /didn't accept that name/));
  await assert.rejects(caller.setPin({ pin: PIN }), refusedWith('BAD_REQUEST', /didn't accept that PIN/));
  assert.equal(config.getSignalConfig().displayName, 'Masjid Al-Huda');
});

test('another gateway is never sent a code that was asked for at the last one', async () => {
  world.accounts = [];
  on({ account: '' });
  await signal.startRegistration(ME, CAPTCHA, false);
  await admin().save({ baseUrl: '' });
  assert.equal(signal.pendingNumber(), null);
});

test('UNREGISTERING TELLS SIGNAL FIRST, THEN DELETES THE KEYS, and stops listening', async () => {
  const caller = admin();
  const l = await online();
  world.calls = [];
  assert.deepEqual(await caller.unregister(), { cleared: true });
  await until(() => !l.open, 'closed');
  assert.deepEqual(world.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]), [
    ['POST', at('/v1/unregister'), undefined],
    ['DELETE', at('/v1/devices', '/local-data'), { ignore_registered: true }],
  ]);
  assert.deepEqual([config.getSignalConfig().account, world.accounts], ['', []]);
});

test('AN ACCOUNT SIGNAL WOULD NOT UNREGISTER KEEPS ITS KEYS, but one that is gone already can always be cleared', async () => {
  const caller = admin();
  await online();
  for (const status of [0, 400]) {
    world.answers['POST /v1/unregister/'] = () => ({ status });
    await assert.rejects(caller.unregister(), refusedWith('BAD_REQUEST', /Nothing was changed/));
  }
  assert.deepEqual([config.getSignalConfig().account, calls('DELETE')], [ME, []]);

  world.answers = {};
  lost();
  await monitor.checkSignalHealthNow();
  await monitor.checkSignalHealthNow();
  assert.equal((await caller.get()).incident.down, true);
  assert.deepEqual(await caller.unregister(), { cleared: false });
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
  assert.deepEqual(onDisk(SIGNAL_FILE).signal, { enabled: false, baseUrl: '', token: '', account: '', displayName: '', adopted: false, alertPersonId: null });
  assert.deepEqual([people.listCommandPeople()[0]!.signalId, people.listCommandPeople()[0]!.phone], [null, YUSUF_PHONE]);
  assert.deepEqual(clearedAlerts, ['signal']);
  assert.deepEqual(machine.did, [['remove', APP, true]]);
  assert.deepEqual([calls('POST /v1/unregister/').length, calls('DELETE /v1/devices/').length], [1, 1]);

  machine.did = [];
  assert.deepEqual(await caller.remove({ deleteGateway: false }), { cleared: true, gatewayInstalled: true });
  assert.deepEqual(machine.did, []);
  // Signal cannot be reached: the app and its data still go, and the admin is told.
  on();
  world.answers['POST /v1/unregister/'] = () => ({ status: 0 });
  assert.deepEqual(await caller.remove(), { cleared: false, gatewayInstalled: false });
  assert.equal(config.getSignalConfig().account, '');
  machine.fails = new Error("This app couldn't be removed. Please try again.");
  await assert.rejects(caller.remove(), refusedWith('INTERNAL_SERVER_ERROR', /settings were deleted, but/));
});

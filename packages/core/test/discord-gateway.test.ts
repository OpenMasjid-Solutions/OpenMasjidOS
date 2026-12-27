// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The Discord bot against a stand-in Discord: a real WebSocket gateway and a real HTTP
 * server on this machine. Nothing here can reach the internet — every request that is not
 * for the stand-in fails the test that made it.
 *
 * What must never happen: somebody not on the list being listened to, answered or fetched
 * from; the bot's token leaving in a log line, a status or an answer; and a loop of logins,
 * which is how Discord comes to reset the token.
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

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-discord-'));
process.env.OPENMASJID_DATA_DIR = DATA;
const DISCORD_FILE = path.join(DATA, 'config', 'discord.json');

const req = createRequire(__filename);
function stub(rel: string, exports: Record<string, unknown>): void {
  const file = req.resolve(rel);
  const m = new Module(file);
  m.filename = file;
  m.loaded = true;
  m.exports = exports;
  req.cache[file] = m;
}

const alerts: { alertId: string; level?: string; detail?: string }[] = [];
let clearedAlerts: string[] = [];
stub('../src/notify/alerts', {
  deliverAlert: async (a: { alertId: string }) => void alerts.push(a),
  clearChatAlerts: (c: string) => void clearedAlerts.push(c),
});
let voiceOn = false;
stub('../src/ai/models', { plainEnglishOn: () => false, voiceNotesOn: () => voiceOn });

const config = req('../src/store/discord') as typeof import('../src/store/discord');
const people = req('../src/store/commands') as typeof import('../src/store/commands');
const pairing = req('../src/commands/pairing') as typeof import('../src/commands/pairing');
const convo = req('../src/commands/conversation') as typeof import('../src/commands/conversation');
const lock = req('../src/system/update-lock') as typeof import('../src/system/update-lock');
const auth = req('../src/auth/store') as typeof import('../src/auth/store');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const bot = req('../src/notify/discord-gateway') as typeof import('../src/notify/discord-gateway');
const { checkDiscordHealth } = req('../src/system/discord-monitor') as typeof import('../src/system/discord-monitor');
const { discordRouter } = req('../src/trpc/routers/discord') as typeof import('../src/trpc/routers/discord');
type Outcome = Parameters<Parameters<typeof bot.startDiscord>[0]>[0];

const TOKEN = 'MTk4NjIyNDgzNDcxOTI1MjQ4.Cl2FMQ.ZnCjm1XVW7vRze4b7Cq4se7kKWs';
const OTHER_TOKEN = 'MTk4NjIyNDgzNDcxOTI1MjQ5.Dl3GNR.YmBil0WUV6uQyd3a6Bp3rd6jJVr';
const APP = '198622483471925248';
const BOT = '198622483471925249';
const YUSUF = '223456789012345678';
const STRANGER = '323456789012345678';
const GUILD = '623456789012345678';
const CHANNEL = '523456789012345678';
const SLASH_TOKEN = 'aW50ZXJhY3Rpb24-secret_token';

// ── the clock, the log and the network ───────────────────────────────────────────

// The gate is quiet for three seconds after a login. Move the clock, not the test.
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

let logged = '';
for (const k of ['log', 'error'] as const) {
  console[k] = (...a: unknown[]) => {
    logged += `${a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')}\n`;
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
  agent: string | undefined;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- whatever was sent, to be compared
}
interface Link {
  url: string;
  ws: WebSocket;
  frames: { op: number; d: any }[]; // eslint-disable-line @typescript-eslint/no-explicit-any -- as above
  open: boolean;
  send: (op: number, d: unknown, t?: string, s?: number) => void;
}

const world = {
  calls: [] as Call[],
  links: [] as Link[],
  answers: {} as Record<string, (c: Call) => { status: number; body?: unknown }>,
  remaining: 1000,
  /** The application's flags. This one says Message Content Intent is on, as it is for a bot in
   *  a few servers. */
  flags: 1 << 19,
  acks: true,
  beatMs: 5_000,
  resumeUrl: '',
  /** What a session is told as it is resumed. */
  missed: [] as [string, unknown][],
  resumable: true,
  downloads: [] as { url: string; auth?: string; bytes: number; closed: boolean }[],
};
/** The commands this Discord holds for the bot. Kept from one test to the next, as it would. */
let registered: unknown[] = [];
let host = '';
let foreign: WebSocketServer;
let foreignVisits = 0;

const server = http.createServer((rq, rs) => {
  if (rq.url!.startsWith('/files/')) return serveFile(rq, rs);
  let raw = '';
  rq.on('data', (c) => (raw += c));
  rq.on('end', () => {
    const call: Call = {
      method: rq.method!,
      url: rq.url!.replace(/^\/api/, ''),
      auth: rq.headers.authorization,
      agent: rq.headers['user-agent'],
      body: raw ? JSON.parse(raw) : undefined,
    };
    world.calls.push(call);
    const key = `${call.method} ${call.url}`;
    const rule = Object.keys(world.answers).find((k) => key.startsWith(k));
    const a = rule ? world.answers[rule]!(call) : usual(call);
    rs.writeHead(a.status, { 'content-type': 'application/json' });
    rs.end(a.body === undefined ? '' : JSON.stringify(a.body));
  });
});

function usual(c: Call): { status: number; body?: unknown } {
  if (c.url === '/gateway/bot') {
    return {
      status: 200,
      body: {
        url: `ws://${host}`,
        shards: 1,
        session_start_limit: { total: 1000, remaining: world.remaining, reset_after: 14_400_000, max_concurrency: 1 },
      },
    };
  }
  if (c.url === '/applications/@me') return { status: 200, body: { id: APP, flags: world.flags, interactions_endpoint_url: null, bot_require_code_grant: false } };
  if (c.url === '/users/@me') return { status: 200, body: { id: BOT, username: 'masjid-bot', global_name: null } };
  if (c.url === `/applications/${APP}/commands`) {
    // As Discord does: POST adds or replaces the one of that name.
    if (c.method === 'POST') registered = [...registered.filter((r) => (r as { name: string }).name !== c.body.name), c.body];
    return { status: 200, body: registered };
  }
  if (c.url === '/users/@me/channels') return { status: 200, body: { id: `9${c.body.recipient_id.slice(1)}`, type: 1 } };
  if (c.url.endsWith('/messages') && c.method === 'POST') return { status: 200, body: { id: '1' } };
  if (c.url.startsWith('/interactions/')) return { status: 204 };
  if (c.url.startsWith('/webhooks/')) return { status: 200, body: { id: '1' } };
  return { status: 404, body: { code: 0 } };
}

function serveFile(rq: http.IncomingMessage, rs: http.ServerResponse): void {
  const d = { url: rq.url!, auth: rq.headers.authorization, bytes: 0, closed: false };
  world.downloads.push(d);
  rs.on('close', () => (d.closed = true));
  if (rq.url!.startsWith('/files/moved')) return void rs.writeHead(302, { location: '/files/note.ogg' }).end();
  if (rq.url!.startsWith('/files/gone')) return void rs.writeHead(404).end('no');
  if (rq.url!.startsWith('/files/endless')) {
    rs.writeHead(200);
    const more = () => {
      while (!d.closed && rs.write(Buffer.alloc(16_384))) d.bytes += 16_384;
    };
    rs.on('drain', more);
    return more();
  }
  rs.writeHead(200).end('OggS-note');
}

const gateway = new WebSocketServer({ server });
gateway.on('connection', (ws, rq) => {
  let s = 0;
  const link: Link = {
    url: rq.url!,
    ws,
    frames: [],
    open: true,
    send: (op, d, t, seq) => {
      if (op === 0) s = seq ?? s + 1;
      ws.send(JSON.stringify({ op, d, s: op === 0 ? s : null, t: t ?? null }));
    },
  };
  world.links.push(link);
  ws.on('close', () => (link.open = false));
  ws.on('message', (raw) => {
    const f = JSON.parse(String(raw));
    link.frames.push(f);
    if (f.op === 1 && world.acks) link.send(11, null);
    if (f.op === 2) {
      link.send(0, { v: 10, session_id: 'session-1', resume_gateway_url: world.resumeUrl || `ws://${host}/resume`, user: { id: BOT }, application: { id: APP } }, 'READY');
    }
    if (f.op === 6) {
      if (!world.resumable) return link.send(9, false);
      s = f.d.seq;
      for (const [t, d] of world.missed) link.send(0, d, t);
      link.send(0, {}, 'RESUMED');
    }
  });
  link.send(10, { heartbeat_interval: world.beatMs });
});

async function until(what: () => unknown, why: string): Promise<void> {
  for (const end = realNow() + 3000; realNow() < end; ) {
    if (what()) return;
    await new Promise((r) => setTimeout(r, 4));
  }
  assert.fail(`never happened: ${why}`);
}
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// ── what people send ─────────────────────────────────────────────────────────────

let made = 0n;
const idAt = (ms: number) => String(((BigInt(ms) - 1_420_070_400_000n) << 22n) | made++);

/** A direct message as Discord delivers one. */
function dm(content: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const id = idAt(Date.now());
  return { id, type: 0, channel_id: '423456789012345678', channel_type: 1, author: { id: YUSUF, username: 'yusuf' }, content, attachments: [], embeds: [], flags: 0, ...over };
}
const voiceMessage = (file: string, over: Record<string, unknown> = {}, attachment: Record<string, unknown> = {}) =>
  dm('', {
    flags: 8192,
    attachments: [{ id: '1', filename: 'voice-message.ogg', size: 9, url: file, proxy_url: file, content_type: 'audio/ogg', duration_secs: 2.5, ...attachment }],
    ...over,
  });
/** The same, written in a channel of a server, where everybody else can read it. */
const inServer = (content: string, over: Record<string, unknown> = {}) =>
  dm(content, { guild_id: GUILD, channel_id: CHANNEL, channel_type: 0, member: { nick: 'Yusuf' }, ...over });
function slash(command: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const id = idAt(Date.now());
  return { id, application_id: APP, type: 2, token: SLASH_TOKEN, version: 1, channel_id: CHANNEL, guild_id: GUILD, member: { user: { id: YUSUF } }, data: { id: '1', name: 'omos', type: 1, options: [{ name: 'command', type: 3, value: command }] }, ...over };
}

let outcomes: Outcome[] = [];
let act: (o: Outcome) => Promise<void> = async () => {};
const bodies = () => outcomes.map((o) => (o.pass ? o.msg.body : o.drop));
const link = () => world.links.at(-1)!;
const calls = (start: string) => world.calls.filter((c) => `${c.method} ${c.url}`.startsWith(start));

/** Switch the bot on and wait until it is listening, with the quiet window behind it. */
async function online(): Promise<Link> {
  config.saveDiscordConfig({ enabled: true, token: TOKEN, applicationId: APP, botName: 'masjid-bot' });
  bot.reconcileDiscord();
  await until(() => bot.discordStatus().state === 'connected', 'connected');
  await until(() => calls(`GET /applications/${APP}/commands`).length > 0 && registered.length > 0, 'the look at /omos');
  ahead += 10_000;
  return link();
}

/** Send something, then a real command, and wait for the command: whatever was going to
 *  happen to the first has happened by then. */
let marks = 0;
async function deliver(l: Link, t: string, ...events: unknown[]): Promise<void> {
  for (const d of events) l.send(0, d, t);
  const mark = `mark ${++marks}`;
  convo.resetConversations(); // the marker must not be rate limited
  l.send(0, dm(mark), 'MESSAGE_CREATE');
  await until(() => bodies().includes(mark), 'the marker');
  outcomes = outcomes.filter((o) => !(o.pass && o.msg.body === mark));
}

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  foreign = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  foreign.on('connection', () => foreignVisits++);
  await new Promise((r) => foreign.once('listening', r));
  auth.setCredentials('admin', '$argon2id$v=19$m=19456,t=2,p=1$aaaa$bbbb');
  bot.startDiscord(async (o) => {
    outcomes.push(o);
    await act(o);
  });
});

beforeEach(() => {
  Object.assign(world, { calls: [], links: [], answers: {}, remaining: 1000, flags: 1 << 19, acks: true, beatMs: 5_000, resumeUrl: '', missed: [], resumable: true, downloads: [] });
  outcomes = [];
  act = async () => {};
  voiceOn = false;
  alerts.length = 0;
  clearedAlerts = [];
  bot.__setDiscordEndpointsForTests({ rest: `http://${host}/api`, gatewayHost: host, cdnHost: host, backoffMs: 5 });
  for (const p of [...people.listCommandPeople()]) people.removeCommandPerson(p.id);
  people.addCommandPerson(null, 'Yusuf', ['os:read']);
  people.setPersonIdentity(people.listCommandPeople()[0]!.id, 'discord', YUSUF);
  people.setCommandPrefix('!');
  convo.resetConversations();
});

afterEach(async () => {
  config.clearDiscordConfig();
  bot.reconcileDiscord();
  await until(() => world.links.every((l) => !l.open), 'every connection closed');
  assert.deepEqual(elsewhere, [], 'something tried to reach the internet');
});

after(() => {
  for (const l of gateway.clients) l.terminate();
  gateway.close();
  foreign.close();
  server.close();
  server.closeAllConnections();
});

// ── the connection ───────────────────────────────────────────────────────────────

test('it logs in for messages and nothing else, stays alive, and hands over a listed person\'s command', async () => {
  world.beatMs = 200;
  const l = await online();
  assert.equal(l.url, '/?v=10&encoding=json');
  assert.equal(world.calls[0]!.url, '/gateway/bot', 'the allowance is read before the login');
  assert.equal(world.calls[0]!.auth, `Bot ${TOKEN}`);
  assert.match(world.calls[0]!.agent!, /^DiscordBot \(https:.+, .+\)$/);
  const identify = l.frames.find((f) => f.op === 2)!;
  assert.equal(identify.d.intents, 37376, 'GUILD_MESSAGES, DIRECT_MESSAGES, MESSAGE_CONTENT and not one bit more');
  assert.equal(identify.d.token, TOKEN);

  await until(() => l.frames.filter((f) => f.op === 1).length >= 2, 'heartbeats');
  assert.equal(l.frames.filter((f) => f.op === 1).at(-1)!.d, 1, 'a heartbeat carries the last event');

  l.send(0, dm('os stats'), 'MESSAGE_CREATE');
  await until(() => outcomes.length === 1, 'the command');
  const [o] = outcomes;
  assert.ok(o!.pass);
  assert.equal(o.person.label, 'Yusuf');
  assert.deepEqual([o.msg.channel, o.senderId, o.msg.isDirect, o.msg.addressed], ['discord', YUSUF, true, true]);

  const status = bot.discordStatus();
  assert.equal(status.state, 'connected');
  assert.equal(status.botName, 'masjid-bot');
  assert.ok(status.connectedAt);
  assert.equal(status.retryInMs, null);
});

test('NOTHING BUT A LISTED PERSON\'S OWN DIRECT MESSAGE IS EVER ACTED ON', async () => {
  const l = await online();
  const from = (author: Record<string, unknown>) => dm('os stats', { author });
  const refused: Record<string, Record<string, unknown>> = {
    'a stranger': from({ id: STRANGER }),
    'a bot': from({ id: YUSUF, bot: true }),
    'Discord itself': from({ id: YUSUF, system: true }),
    'a webhook': dm('os stats', { webhook_id: '723456789012345678' }),
    'our own message': from({ id: BOT }),
    'talk in a server channel': dm('os stats', { guild_id: GUILD, channel_type: 0 }),
    'a group chat': dm('os stats', { channel_type: 3 }),
    'a chat of no stated kind': dm('os stats', { channel_type: undefined }),
    'a notice': dm('os stats', { type: 7 }),
    'a forward': dm('os stats', { message_reference: { type: 1 } }),
    'a forward by its copy': dm('os stats', { message_snapshots: [{ message: { content: 'os stats' } }] }),
    'a forward by its flag': dm('os stats', { flags: 1 << 14 }),
    'a picture with words': dm('os stats', { attachments: [{ id: '1', url: `http://${host}/files/a.png` }] }),
    'a sticker': dm('os stats', { sticker_items: [{ id: '1' }] }),
    'nobody': dm('os stats', { author: undefined }),
    'no id': dm('os stats', { id: undefined }),
  };
  await deliver(l, 'MESSAGE_CREATE', ...Object.values(refused));
  assert.deepEqual(bodies(), []);
  await deliver(l, 'MESSAGE_UPDATE', dm('os stats'));
  assert.deepEqual(bodies(), [], 'an edit runs nothing');
  l.ws.send('not json');
  l.ws.send('[1,2]');
  const reply = dm('os apps', { type: 19, message_reference: { type: 0 } });
  await deliver(l, 'MESSAGE_CREATE', reply, reply);
  assert.deepEqual(bodies(), ['os apps'], 'a reply is their own words, and the same one twice runs once');
  assert.deepEqual(world.downloads, []);
  assert.equal(calls('POST /channels').length, 0, 'and nobody was answered');
});

test('A DROPPED CONNECTION IS RESUMED, NOT LOGGED IN AGAIN, and what was missed still counts', async () => {
  const l = await online();
  l.send(0, {}, 'TYPING_START', 41);
  const late = dm('os old');
  ahead += 5 * 60_000;
  // Sent while the bot was away. The quiet window after a login must not eat it.
  world.missed = [['MESSAGE_CREATE', late], ['MESSAGE_CREATE', dm('os missed')]];
  l.ws.close(4000);
  await until(() => outcomes.length === 1, 'the missed command');
  assert.deepEqual(bodies(), ['os missed'], 'and not the one from five minutes ago');
  await until(() => bot.discordStatus().state === 'connected', 'connected again');
  link().send(0, dm('os straight after'), 'MESSAGE_CREATE');
  await until(() => outcomes.length === 2, 'a command sent the moment it is back');
  assert.equal(link().url, '/resume?v=10&encoding=json');
  assert.deepEqual(link().frames.find((f) => f.op === 6)!.d, { token: TOKEN, session_id: 'session-1', seq: 41 });
  assert.equal(link().frames.some((f) => f.op === 2), false);
  assert.equal(calls('GET /gateway/bot').length, 1, 'a resume is not a login');
});

test('A RESUME ADDRESS THAT IS NOT DISCORD\'S IS NEVER USED', async () => {
  world.resumeUrl = `ws://127.0.0.1:${(foreign.address() as AddressInfo).port}/`;
  const l = await online();
  l.ws.terminate();
  await until(() => world.links.length === 2 && link().frames.some((f) => f.op === 6), 'resumed');
  assert.equal(link().url, '/?v=10&encoding=json', 'the ordinary address instead');
  assert.equal(foreignVisits, 0);
});

test('nor is a gateway address that is not Discord\'s', async () => {
  for (const url of ['wss://gateway.discord.gg.example.org', 'ws://gateway.discord.gg', 'wss://discord.gg:8443', 'nonsense', undefined]) {
    world.answers['GET /gateway/bot'] = () => ({ status: 200, body: { url, session_start_limit: { remaining: 999 } } });
    config.saveDiscordConfig({ enabled: true, token: TOKEN });
    bot.reconcileDiscord();
    await until(() => bot.discordStatus().state === 'waiting', `waiting (${url})`);
    config.clearDiscordConfig();
    bot.reconcileDiscord();
  }
  assert.equal(world.links.length, 0);
});

test('a session Discord will not resume is logged in again, once the allowance has been read', async () => {
  const l = await online();
  world.resumable = false;
  l.send(7, null);
  await until(() => world.links.length === 3 && link().frames.some((f) => f.op === 2), 'a new login');
  assert.ok(world.links[1]!.frames.some((f) => f.op === 6), 'it tried to resume first');
  assert.equal(calls('GET /gateway/bot').length, 2);
});

test('AN EVENT FROM A CONNECTION ALREADY LET GO OF IS IGNORED', async () => {
  const l = await online();
  l.send(7, null);
  l.send(0, dm('os late'), 'MESSAGE_CREATE');
  await until(() => world.links.length === 2 && bot.discordStatus().state === 'connected', 'resumed');
  ahead += 10_000;
  await deliver(link(), 'MESSAGE_CREATE');
  assert.deepEqual(bodies(), []);
});

test('a connection that stops answering heartbeats is replaced', async () => {
  Object.assign(world, { acks: false, beatMs: 20 });
  await online();
  await until(() => world.links.length >= 2 && !world.links[0]!.open, 'a second connection');
  world.acks = true;
});

test('WITH THE DAY\'S LOGINS NEARLY SPENT IT DOES NOT LOG IN', async () => {
  world.remaining = 9;
  config.saveDiscordConfig({ enabled: true, token: TOKEN });
  bot.reconcileDiscord();
  await until(() => bot.discordStatus().state === 'limited', 'limited');
  await settle();
  assert.equal(world.links.length, 0);
  assert.equal(calls('GET /gateway/bot').length, 1, 'and does not keep asking');
  const { retryInMs } = bot.discordStatus();
  assert.ok(retryInMs! > 14_000_000 && retryInMs! <= 14_400_000, `${retryInMs}`);
});

test('A REFUSED TOKEN OR BOT STOPS IT FOR GOOD, until the admin asks again', async () => {
  world.flags = 0; // with it on, 4014 is something it can do without: see below
  for (const [code, state] of [[4004, 'bad-token'], [4014, 'refused']] as const) {
    const l = await online();
    world.calls = [];
    l.ws.close(code);
    await until(() => bot.discordStatus().state === state, state);
    await settle();
    assert.equal(link(), l, `${code}: no reconnect`);
    assert.deepEqual(world.calls, [], `${code}: and no asking`);
    assert.equal(bot.discordStatus().retryInMs, null);
    if (code === 4004) {
      assert.deepEqual(await bot.sendDiscordDm(YUSUF, 'hello'), { ok: false, error: 'bad-token' });
      assert.deepEqual(world.calls, [], 'a dead token is not used to write to people either');
    }
    bot.reconcileDiscord();
    await until(() => bot.discordStatus().state === 'connected', 'connected after being asked');
  }
  world.answers['GET /gateway/bot'] = () => ({ status: 401, body: { message: '401: Unauthorized', code: 0 } });
  config.saveDiscordConfig({ token: OTHER_TOKEN });
  bot.reconcileDiscord();
  await until(() => bot.discordStatus().state === 'bad-token', 'bad token');
  await settle();
  assert.equal(calls('GET /gateway/bot').filter((c) => c.auth === `Bot ${OTHER_TOKEN}`).length, 1);
});

const intents = (l: Link) => l.frames.find((f) => f.op === 2)!.d.intents as number;
const INTENT_IS_OFF = /"Message Content Intent" is on.+Developer Portal/;

test('IT ASKS TO READ CHANNEL MESSAGES ONLY WHEN DISCORD SAYS IT MAY, and says what is missing when it may not', async () => {
  for (const [flags, asked] of [[1 << 18, 37376], [1 << 19, 37376], [(1 << 19) | (1 << 23), 37376], [0, 4608], [1 << 23, 4608], [undefined, 4608]] as const) {
    world.answers['GET /applications/@me'] = () => ({ status: 200, body: { id: APP, flags } });
    assert.equal(intents(await online()), asked, `flags ${flags}`);
    const { problems } = bot.discordStatus();
    assert.equal(problems.length, asked === 4608 ? 1 : 0, `flags ${flags}`);
    if (asked === 4608) assert.match(problems[0]!, INTENT_IS_OFF);
    config.clearDiscordConfig();
    bot.reconcileDiscord();
  }
  // Not being able to ask is not an answer: log in for less, and claim nothing.
  world.answers['GET /applications/@me'] = () => ({ status: 503 });
  assert.equal(intents(await online()), 4608);
});

test('REFUSED FOR ASKING TO READ CHANNEL MESSAGES, IT LOGS IN AGAIN WITHOUT, and says so', async () => {
  const l = await online();
  assert.equal(intents(l), 37376);
  l.ws.close(4014);
  await until(() => world.links.length === 2 && bot.discordStatus().state === 'connected', 'logged in for less');
  assert.equal(intents(link()), 4608, 'whatever its flags still say');
  assert.match(bot.discordStatus().problems[0]!, INTENT_IS_OFF);
  // What does not need it goes on working, and it does not ask again by itself.
  ahead += 10_000;
  await deliver(link(), 'MESSAGE_CREATE', dm('!os stats'), inServer(`<@${BOT}> os apps`));
  assert.deepEqual(bodies(), ['!os stats', 'os apps']);
  world.resumable = false;
  link().send(9, false);
  await until(() => world.links.length === 3 && bot.discordStatus().state === 'connected', 'a third login');
  assert.equal(intents(link()), 4608);
  // Switched off and on by the admin, who may have just put it right.
  config.saveDiscordConfig({ enabled: false });
  bot.reconcileDiscord();
  assert.equal(intents(await online()), 37376);
  assert.deepEqual(bot.discordStatus().problems, []);
});

// ── in a server's channel ────────────────────────────────────────────────────────

test('IN A SERVER CHANNEL IT READS ONLY WHAT STARTS WITH ITS NAME OR THE PREFIX', async () => {
  const l = await online();
  for (const [said, body, addressed] of [
    [`<@${BOT}> os stats`, 'os stats', true],
    [`<@!${BOT}>, os stats`, 'os stats', true],
    [`  <@${BOT}>: !os stats`, '!os stats', true],
    [`<@${BOT}>`, '!', true], // its name alone asks what there is
    ['!os stats', '!os stats', false],
    ['!', '!', false],
  ] as const) {
    outcomes = [];
    await deliver(l, 'MESSAGE_CREATE', inServer(said));
    assert.deepEqual(bodies(), [body], said);
    const { msg } = outcomes[0]!;
    assert.deepEqual([msg!.addressed, msg!.shared, msg!.replyVia], [addressed, true, undefined], said);
  }
  outcomes = [];
  convo.resetConversations();
  await deliver(l, 'MESSAGE_CREATE', ...[
    'os stats', 'is the server ok?', `ask <@${BOT}> os stats`, `<@${STRANGER}> os stats`, '@everyone !os stats', '?os stats', '',
  ].map((s) => inServer(s)));
  assert.deepEqual(outcomes, []);
});

test('A PREFIX CHOSEN IN SETTINGS IS THE ONE IT ANSWERS TO, from the next message', async () => {
  const l = await online();
  people.setCommandPrefix('?');
  await deliver(l, 'MESSAGE_CREATE', inServer('!os stats'), inServer('?os stats'), inServer('??'), inServer(`<@${BOT}>`));
  assert.deepEqual(bodies(), ['?os stats', '??', '?']);
});

test('A STRANGER IN A SERVER CHANNEL GETS SILENCE, and so does somebody allowed nothing', async () => {
  const l = await online();
  people.addCommandPerson(null, 'Nobody yet', []);
  const idle = people.listCommandPeople().find((p) => p.label === 'Nobody yet')!;
  people.setPersonIdentity(idle.id, 'discord', '823456789012345678');
  world.calls = [];
  const from = logged.length;
  for (const author of [{ id: STRANGER }, { id: '823456789012345678' }, { id: YUSUF, bot: true }]) {
    await deliver(l, 'MESSAGE_CREATE', ...['!os stats', `<@${BOT}> os stats`, `<@${BOT}>`].map((s) => inServer(s, { author })));
  }
  await deliver(l, 'MESSAGE_CREATE', inServer('!os stats', { webhook_id: '723456789012345678' }));
  assert.deepEqual(outcomes, []);
  assert.deepEqual(world.calls, []);
  assert.equal(logged.slice(from), '', 'and other bots\' commands do not fill the log');
});

test('ONLY THE CHANNELS THE ADMIN CHOSE ARE READ, and its own messages always are', async () => {
  const l = await online();
  config.saveDiscordConfig({ allowedChannels: ['923456789012345678'] });
  world.calls = [];
  await deliver(l, 'MESSAGE_CREATE', inServer('!os one'), inServer(`<@${BOT}> os two`));
  assert.deepEqual(outcomes, []);
  assert.deepEqual(world.calls, []);
  await deliver(l, 'MESSAGE_CREATE', inServer('!os three', { channel_id: '923456789012345678' }), dm('!os four'));
  assert.deepEqual(bodies(), ['!os three', '!os four']);
});

test('WHAT IS ASKED IN A CHANNEL IS ANSWERED BY DIRECT MESSAGE, AND NEVER IN THE CHANNEL', async () => {
  const { handleInboundCommand } = req('../src/commands/execute') as typeof import('../src/commands/execute');
  act = handleInboundCommand;
  const l = await online();
  const dmTo = `/channels/9${YUSUF.slice(1)}/messages`;
  for (const said of ['!help', `<@${BOT}> help`, `<@${BOT}>`]) {
    world.calls = [];
    l.send(0, inServer(said), 'MESSAGE_CREATE');
    await until(() => calls('POST /channels').length === 1, said);
    assert.equal(calls('POST /channels')[0]!.url, dmTo, said);
  }
  // They take no direct messages: they hear nothing, rather than everybody hearing it.
  world.calls = [];
  world.answers['POST /channels/9'] = () => ({ status: 403, body: { code: 50007 } });
  l.send(0, inServer('!help'), 'MESSAGE_CREATE');
  await until(() => calls('POST /channels').length > 0, 'the attempt');
  await settle();
  assert.ok(world.calls.every((c) => !c.url.includes(CHANNEL)), JSON.stringify(world.calls.map((c) => c.url)));
});

test('NOT BEING ABLE TO ASK DISCORD IS NOT A REFUSAL — it keeps trying', async () => {
  let tries = 0;
  world.answers['GET /gateway/bot'] = (c) => (++tries < 3 ? { status: 503 } : usual(c));
  await online();
  assert.equal(tries, 3);
});

test('SWITCHING DISCORD OFF CLOSES THE CONNECTION, and a new token is a new login', async () => {
  const l = await online();
  config.saveDiscordConfig({ token: OTHER_TOKEN });
  bot.reconcileDiscord();
  await until(() => !l.open && world.links.length === 2 && link().frames.some((f) => f.op === 2), 'a second login');
  assert.equal(link().frames.find((f) => f.op === 2)!.d.token, OTHER_TOKEN);
  await until(() => bot.discordStatus().state === 'connected', 'connected');
  config.saveDiscordConfig({ enabled: false });
  bot.reconcileDiscord();
  assert.equal(bot.discordStatus().state, 'off');
  await until(() => !link().open, 'closed');
  await settle();
  assert.equal(world.links.length, 2);
  assert.deepEqual(await bot.sendDiscordDm(YUSUF, 'hello'), { ok: false, error: 'not-connected' });
});

// ── voice messages ───────────────────────────────────────────────────────────────

test('A STRANGER\'S VOICE MESSAGE IS NEVER FETCHED, nor anybody\'s before it is listened to', async () => {
  const l = await online();
  const file = `http://${host}/files/note.ogg`;
  await deliver(l, 'MESSAGE_CREATE', voiceMessage(file));
  assert.deepEqual(outcomes, [], 'voice notes are off');
  voiceOn = true;
  await deliver(l, 'MESSAGE_CREATE', voiceMessage(file, { author: { id: STRANGER } }));
  // Not voice messages: two files, a document, the flag missing.
  await deliver(l, 'MESSAGE_CREATE',
    dm('', { flags: 8192, attachments: [{ url: file }, { url: file }] }),
    voiceMessage(file, {}, { content_type: 'application/pdf' }),
    voiceMessage(file, { flags: 0 }));
  assert.deepEqual(outcomes, []);
  await deliver(l, 'MESSAGE_CREATE', voiceMessage(`${file}?ex=1&hm=2`), voiceMessage(file, {}, { content_type: undefined }));
  assert.equal(outcomes.length, 2);
  assert.equal(world.downloads.length, 0, 'and the gate passing one still fetches nothing');

  const { voice } = (outcomes[0] as Extract<Outcome, { pass: true }>).msg;
  assert.deepEqual([voice!.mimeType, voice!.bytes, voice!.seconds], ['audio/ogg', 9, 2.5]);
  assert.equal((await voice!.fetch(100)).toString(), 'OggS-note');
  assert.equal(world.downloads.length, 1);
  assert.equal(world.downloads[0]!.url, '/files/note.ogg?ex=1&hm=2', 'the whole signed address');
  assert.equal(world.downloads[0]!.auth, undefined, 'and never the token');
});

/** The recording a listed person's message carries, as ai/voice.ts is given it. */
async function recording(l: Link, file: string) {
  outcomes = [];
  await deliver(l, 'MESSAGE_CREATE', voiceMessage(file));
  return (outcomes[0] as Extract<Outcome, { pass: true }>).msg.voice!;
}

test('A DOWNLOAD IS CUT OFF AT THE CAP, whatever size it said it was', async () => {
  voiceOn = true;
  const l = await online();
  const voice = await recording(l, `http://${host}/files/endless`);
  await assert.rejects(voice.fetch(100_000), /could not be downloaded/);
  await until(() => world.downloads[0]!.closed, 'hung up');
  const { bytes } = world.downloads[0]!;
  await settle(30);
  assert.equal(world.downloads[0]!.bytes, bytes, 'nothing more was taken');
  const note = await recording(l, `http://${host}/files/note.ogg`); // nine bytes
  await assert.rejects(note.fetch(8), /could not be downloaded/);
  assert.equal((await note.fetch(9)).length, 9);
});

test('A RECORDING IS FETCHED FROM DISCORD\'S OWN HOSTS ONLY, over https, and no redirect is followed', async () => {
  voiceOn = true;
  const l = await online();
  for (const url of [
    'https://example.org/attachments/1/2/voice.ogg',
    'https://cdn.discordapp.com.example.org/a.ogg',
    'https://cdn.discordapp.com@example.org/a.ogg',
    'https://user@cdn.discordapp.com/a.ogg',
    'https://cdn.discordapp.com:8443/a.ogg',
    'http://cdn.discordapp.com/a.ogg',
    'file:///etc/passwd',
    'nonsense',
  ]) {
    await assert.rejects((await recording(l, url)).fetch(1000), /not on Discord/, url);
  }
  await assert.rejects((await recording(l, `http://${host}/files/moved`)).fetch(1000), /could not be downloaded/);
  assert.deepEqual(world.downloads.map((d) => d.url), ['/files/moved']);
  await assert.rejects((await recording(l, `http://${host}/files/gone`)).fetch(1000), /could not be downloaded/);
});

// ── /omos ────────────────────────────────────────────────────────────────────────

const say = (...texts: string[]) => async (o: Outcome) => {
  for (const s of texts) await o.msg!.replyVia!(s);
};

test('/omos IS ANSWERED PRIVATELY: taken up at once, then filled in, then followed up', async () => {
  const l = await online();
  world.calls = [];
  act = say('Uptime: 3 days', 'And *one* more thing');
  l.send(0, slash('os stats'), 'INTERACTION_CREATE');
  await until(() => calls('POST /webhooks').length === 1, 'the second answer');
  assert.deepEqual(world.calls.map((c) => c.method), ['POST', 'PATCH', 'POST']);
  const [taken, first, second] = world.calls;
  assert.match(taken!.url, new RegExp(`^/interactions/\\d+/${SLASH_TOKEN}/callback$`));
  assert.deepEqual(taken!.body, { type: 5, data: { flags: 64 } });
  assert.equal(first!.url, `/webhooks/${APP}/${SLASH_TOKEN}/messages/@original`);
  assert.deepEqual(first!.body, { content: 'Uptime: 3 days', allowed_mentions: { parse: [] }, flags: 4 });
  assert.equal(second!.url, `/webhooks/${APP}/${SLASH_TOKEN}`);
  assert.deepEqual(second!.body, { content: 'And \\*one\\* more thing', allowed_mentions: { parse: [] }, flags: 68 });
  assert.ok(world.calls.every((c) => c.auth === undefined), 'the bot\'s token is not needed, so it is not sent');
  assert.deepEqual(bodies(), ['os stats']);
  await settle(20);
  assert.equal(world.calls.length, 3);
});

test('AN ANSWER /omos COULD NOT SHOW IS SAID AGAIN, then sent as a direct message', async () => {
  const l = await online();
  world.answers['PATCH /webhooks'] = () => ({ status: 500 });
  act = say('Donations was updated.');
  l.send(0, slash('os update donations'), 'INTERACTION_CREATE');
  await until(() => calls('POST /channels').length === 1, 'the direct message');
  assert.equal(calls('PATCH /webhooks').length, 2);
  assert.ok(world.calls.filter((c) => c.body?.content).every((c) => c.body.content === 'Donations was updated.'), 'never "nothing more to say"');
});

test('AN ANSWER THAT TOOK LONGER THAN DISCORD WAITS IS SENT AS A DIRECT MESSAGE', async () => {
  const l = await online();
  act = async (o) => {
    await o.msg!.replyVia!('One moment.');
    ahead += 15 * 60_000;
    await o.msg!.replyVia!('Donations was updated.');
  };
  l.send(0, slash('os update donations'), 'INTERACTION_CREATE');
  await until(() => calls('POST /channels').length === 1, 'the direct message');
  assert.equal(calls('POST /channels')[0]!.body.content, 'Donations was updated.');
  assert.equal(calls('POST /users/@me/channels')[0]!.body.recipient_id, YUSUF);
});

test('A LISTED PERSON IGNORED BECAUSE OF THE CLOCK IS WRITTEN IN THE LOG, once; a stranger never is', async () => {
  const l = await online();
  const from = logged.length;
  const old = (id: string) => dm('os stats', { id: idAt(Date.now() - 5 * 60_000), author: { id } });
  await deliver(l, 'MESSAGE_CREATE', old(YUSUF), old(YUSUF), old(STRANGER));
  assert.deepEqual(bodies(), []);
  assert.equal(logged.slice(from).match(/check this server's clock/g)?.length, 1);
  assert.ok(!logged.slice(from).includes(YUSUF));
});

test('an /omos nothing was said about does not go on "thinking"', async () => {
  const l = await online();
  l.send(0, slash('os stats', { member: undefined, user: { id: YUSUF }, guild_id: undefined }), 'INTERACTION_CREATE');
  await until(() => calls('PATCH /webhooks').length === 1, 'the closing line');
});

test('AN /omos THAT COULD NOT BE TAKEN UP IN TIME IS NOT RUN — they were told it failed', async () => {
  const l = await online();
  world.answers['POST /interactions'] = () => ({ status: 404, body: { code: 10062 } });
  l.send(0, slash('os restart display'), 'INTERACTION_CREATE');
  await until(() => calls('POST /interactions').length === 1, 'the attempt');
  await settle(30);
  assert.deepEqual(bodies(), []);
  assert.equal(calls('PATCH').length, 0);
});

test('A STRANGER USING /omos GETS NO ANSWER OF ANY KIND, and neither does a bot', async () => {
  const l = await online();
  world.calls = [];
  people.addCommandPerson(null, 'Nobody yet', []);
  const idle = people.listCommandPeople().find((p) => p.label === 'Nobody yet')!;
  people.setPersonIdentity(idle.id, 'discord', '823456789012345678');
  const events = [
    slash('os stats', { member: { user: { id: STRANGER } } }),
    slash('os stats', { member: { user: { id: YUSUF, bot: true } } }),
    slash('os stats', { member: { user: { id: '823456789012345678' } } }), // on the list, allowed nothing
    slash('os stats', { data: { name: 'other', options: [] } }),
    slash('os stats', { type: 1 }),
  ];
  await deliver(l, 'INTERACTION_CREATE', ...events);
  config.saveDiscordConfig({ allowedChannels: ['923456789012345678'] });
  await deliver(l, 'INTERACTION_CREATE', ...events.slice(0, 3).map((e) => ({ ...e, id: idAt(Date.now()) })));
  assert.deepEqual(bodies(), []);
  assert.deepEqual(world.calls, []);
});

test('/omos IN A CHANNEL THAT IS NOT ALLOWED runs nothing, and only a listed person is told', async () => {
  const l = await online();
  config.saveDiscordConfig({ allowedChannels: ['923456789012345678'] });
  world.calls = [];
  await deliver(l, 'INTERACTION_CREATE', slash('os stats'));
  await until(() => calls('POST /interactions').length === 1, 'told');
  const { type, data } = world.calls[0]!.body;
  assert.equal(type, 4);
  assert.equal(data.flags & 64, 64, 'privately');
  assert.match(data.content, /can't be used in this channel/);
  assert.deepEqual(bodies(), []);
  // The channel that is allowed, and the bot's own messages, which are not a channel of a server.
  await deliver(l, 'INTERACTION_CREATE', slash('os one', { channel_id: '923456789012345678' }), slash('os two', { guild_id: undefined, member: undefined, user: { id: YUSUF } }));
  await until(() => outcomes.length === 2, 'both');
});

test('A LINKING CODE COUNTS ONLY WHERE NOBODY ELSE CAN READ IT', async () => {
  const l = await online();
  const { code } = pairing.createPairing('discord', people.listCommandPeople()[0]!.id, Date.now());
  world.calls = [];
  await deliver(l, 'INTERACTION_CREATE', slash(code, { member: { user: { id: STRANGER } } }));
  await deliver(l, 'MESSAGE_CREATE', ...[code, `!${code}`, `<@${BOT}> ${code}`].map((s) => inServer(s, { author: { id: STRANGER } })));
  assert.deepEqual(outcomes, []);
  assert.deepEqual(world.calls, [], 'and whoever sent it there is told nothing');
  await deliver(l, 'MESSAGE_CREATE', dm(code, { author: { id: STRANGER } }));
  assert.deepEqual(bodies(), ['pairing-code'], 'in a direct message it still works');
});

test('a linking code works through /omos in the bot\'s own messages, and is answered there', async () => {
  const l = await online();
  const { code } = pairing.createPairing('discord', people.listCommandPeople()[0]!.id, Date.now());
  act = say('Linked.');
  l.send(0, slash(code, { guild_id: undefined, member: undefined, user: { id: STRANGER } }), 'INTERACTION_CREATE');
  await until(() => calls('PATCH /webhooks').length === 1, 'the answer');
  assert.deepEqual(bodies(), ['pairing-code']);
  assert.equal((outcomes[0] as { senderId: string }).senderId, STRANGER);
});

test('/omos is put on Discord when it is missing or different, and left alone when it is right', async () => {
  const path_ = `/applications/${APP}/commands`;
  registered = [];
  await online();
  assert.equal(calls(`POST ${path_}`).length, 1);
  const sent = calls(`POST ${path_}`)[0]!.body;
  assert.deepEqual([sent.name, sent.contexts, sent.integration_types, sent.default_member_permissions], ['omos', [0, 1], [0], null]);
  assert.deepEqual([sent.options.length, sent.options[0].name, sent.options[0].type, sent.options[0].required], [1, 'command', 3, true]);

  const again = async (held: unknown, status = 200) => {
    config.saveDiscordConfig({ enabled: false });
    bot.reconcileDiscord();
    world.calls = [];
    world.answers[`GET ${path_}`] = () => ({ status, body: held });
    await online();
    await settle(30);
    return calls(`POST ${path_}`).length;
  };
  const theirs = { id: '9', name: 'timetable', type: 1, description: 'Something else this bot does' };
  assert.equal(await again([theirs, { ...sent, id: '1', version: '2', nsfw: false, contexts: [1, 0] }]), 0);
  assert.equal(await again([{ ...sent, description: 'old words' }]), 1);
  assert.equal(await again({ message: 'no' }, 500), 0, 'could not ask is not "it differs"');
  assert.equal(bot.discordStatus().state, 'connected', 'and it is not fatal');
  assert.deepEqual(world.calls.filter((c) => c.method === 'PUT'), [], 'which would delete a bot\'s other commands');
});

// ── writing to people ────────────────────────────────────────────────────────────

test('A MESSAGE PINGS NOBODY, FORMATS NOTHING AND FITS', async () => {
  await online();
  const text = '@everyone <@1> **bold** [x](http://y) `code` a_b ~~c~~ ||d|| \\\n# big\n> quote\n- item\n12. twelve, at 4.5 GB';
  assert.deepEqual(await bot.sendDiscordDm(YUSUF, text), { ok: true });
  const [open] = calls('POST /users/@me/channels');
  assert.deepEqual(open!.body, { recipient_id: YUSUF });
  const [sent] = calls('POST /channels');
  assert.deepEqual(sent!.body.allowed_mentions, { parse: [] });
  assert.equal(sent!.body.flags, 4);
  assert.equal(sent!.body.enforce_nonce, true);
  assert.ok(sent!.body.nonce.length <= 25);
  assert.equal(
    sent!.body.content,
    '@everyone \\<@1\\> \\*\\*bold\\*\\* \\[x\\]\\(http://y\\) \\`code\\` a\\_b \\~\\~c\\~\\~ \\|\\|d\\|\\| \\\\\n\\# big\n\\> quote\n\\- item\n12\\. twelve, at 4.5 GB',
  );
  await bot.sendDiscordDm(YUSUF, 'again');
  assert.equal(calls('POST /users/@me/channels').length, 1, 'the channel is remembered');
});

test('a long message is cut after escaping, and never through an escape', () => {
  for (let pad = 0; pad < 4; pad++) {
    for (const unit of ['*', '\\', 'a*', '\u{1F54C}', '*\u{1F54C}']) {
      const out = bot.discordText('x'.repeat(pad) + unit.repeat(3000));
      assert.ok(out.length <= 1900 && out.length > 1890, `${out.length}`);
      assert.ok(out.endsWith('…') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out));
      // Undone, it is the start of what was written: no half escape at the end.
      assert.ok(('x'.repeat(pad) + unit.repeat(3000)).startsWith(out.slice(0, -1).replace(/\\([\s\S])/g, '$1')));
      assert.equal(/\\*$/.exec(out.slice(0, -1))![0].length % 2, 0);
    }
  }
});

test('asked to slow down it waits once, and only for a short time', async () => {
  await online();
  let n = 0;
  world.answers['POST /channels'] = () => (++n === 1 ? { status: 429, body: { retry_after: 0.03 } } : { status: 200, body: {} });
  assert.deepEqual(await bot.sendDiscordDm(YUSUF, 'hello'), { ok: true });
  const [a, b] = calls('POST /channels');
  assert.equal(a!.body.nonce, b!.body.nonce, 'the same message, so it cannot arrive twice');
  world.calls = [];
  world.answers['POST /channels'] = () => ({ status: 429, body: { retry_after: 3600 } });
  assert.deepEqual(await bot.sendDiscordDm(YUSUF, 'hello'), { ok: false, error: 'rate-limited' });
  assert.equal(world.calls.length, 1);
});

test('a channel that stopped working is opened again, once', async () => {
  await online();
  await bot.sendDiscordDm(YUSUF, 'hello');
  world.calls = [];
  world.answers['POST /channels'] = () => ({ status: 403, body: { code: 50001 } });
  assert.deepEqual(await bot.sendDiscordDm(YUSUF, 'hello'), { ok: false, error: 'refused 50001' });
  assert.deepEqual(world.calls.map((c) => c.url.split('/')[1]), ['channels', 'users', 'channels']);
});

test('why a message did not go is said in a safe word or two', async () => {
  await online();
  for (const [status, code, error] of [[403, 50007, 'no-shared-server'], [403, 50278, 'no-shared-server'], [500, undefined, 'refused 500'], [401, 0, 'bad-token']] as const) {
    world.answers['POST /channels'] = () => ({ status, body: { code, message: `quoting ${TOKEN}` } });
    assert.deepEqual(await bot.sendDiscordDm(YUSUF, 'hello'), { ok: false, error });
  }
  world.calls = [];
  for (const bad of ['', '../../users/@me', '15550101234', `${YUSUF}/x`]) {
    assert.deepEqual(await bot.sendDiscordDm(bad, 'hello'), { ok: false, error: 'bad-recipient' });
  }
  assert.deepEqual(world.calls, []);
});

// ── Settings ─────────────────────────────────────────────────────────────────────

function admin() {
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  return discordRouter.createCaller({
    username: 'admin', sessionToken: token, csrf, isWebSocket: false, ip: '192.168.1.20', host: null,
    viaTunnel: false, handedOver: false, remoteIp: null, setSessionCookie: () => {}, clearSessionCookie: () => {},
  } as never);
}
const refusedWith = (code: string, words: RegExp) => (e: unknown) => {
  const err = e as { code: string; message: string };
  assert.equal(err.code, code);
  assert.match(err.message, words);
  assert.ok(!err.message.includes(TOKEN) && !err.message.includes(OTHER_TOKEN));
  return true;
};

test('nobody who is not signed in can ask or change anything', async () => {
  const caller = discordRouter.createCaller({ username: null, sessionToken: null, csrf: null } as never);
  for (const call of [
    () => caller.get(), () => caller.save({}), () => caller.setEnabled({ enabled: true }),
    () => caller.test({ personId: 'x' }), () => caller.remove(),
  ]) await assert.rejects(call(), refusedWith('UNAUTHORIZED', /sign in/));
});

test('A TOKEN DISCORD REFUSES IS NOT SAVED, and nothing else in that save is either', async () => {
  const [yusuf] = people.listCommandPeople();
  await admin().save({ token: `  "Bot ${TOKEN}" ` });
  const before = fs.readFileSync(DISCORD_FILE, 'utf8');
  assert.equal(config.getDiscordConfig().token, TOKEN, 'stored without what was pasted round it');

  const save = (input: Parameters<ReturnType<typeof admin>['save']>[0], code: string, words: RegExp) =>
    assert.rejects(admin().save({ alertPersonId: yusuf!.id, ...input }), refusedWith(code, words));
  world.answers['GET /applications/@me'] = () => ({ status: 401, body: { message: '401: Unauthorized', code: 0 } });
  await save({ token: OTHER_TOKEN }, 'BAD_REQUEST', /didn't accept that token/);
  world.answers['GET /applications/@me'] = () => ({ status: 503 });
  await save({ token: OTHER_TOKEN }, 'BAD_REQUEST', /Couldn't reach Discord/);
  world.answers = {};
  world.calls = [];
  for (const notOne of [APP, 'f'.repeat(64), 'abcdefghijklmnopqrstuvwxyz012345', 'a b c']) {
    await save({ token: notOne }, 'BAD_REQUEST', /not a bot token/);
  }
  assert.deepEqual(world.calls, [], 'what is plainly something else is not sent to Discord');
  // An empty list means "any channel", so a mistyped id must not be dropped on the way there.
  await assert.rejects(admin().save({ alertPersonId: yusuf!.id, allowedChannels: ['general'] }), /long number/);
  await assert.rejects(admin().save({ alertPersonId: 'nobody' }), refusedWith('BAD_REQUEST', /not on your list/));
  assert.equal(fs.readFileSync(DISCORD_FILE, 'utf8'), before);
});

test('THE TOKEN IS WRITE-ONLY, and saving anything else keeps it', async () => {
  const [yusuf] = people.listCommandPeople();
  world.answers['GET /applications/@me'] = () => ({ status: 200, body: { id: APP, flags: 1 << 18, interactions_endpoint_url: 'https://example.org/i', bot_require_code_grant: true } });
  const saved = await admin().save({ token: TOKEN });
  assert.equal(saved.status.problems.length, 2);
  assert.deepEqual([saved.tokenSet, saved.botName, saved.enabled, saved.status.state], [true, 'masjid-bot', false, 'off']);
  assert.equal(saved.inviteUrl, `https://discord.com/oauth2/authorize?client_id=${APP}&scope=bot%20applications.commands&permissions=0&integration_type=0`);

  const on = await admin().setEnabled({ enabled: true });
  assert.equal(on.enabled, true);
  await until(() => bot.discordStatus().state === 'connected', 'connected');
  const kept = await admin().save({ token: '', allowedChannels: ['923456789012345678'], alertPersonId: yusuf!.id });
  assert.equal(config.getDiscordConfig().token, TOKEN);
  assert.deepEqual([kept.allowedChannels, kept.alertPersonId], [['923456789012345678'], yusuf!.id]);
  assert.equal(kept.status.problems.length, 2, 'what is wrong at Discord stays on the screen until it is put right');
  assert.equal(world.links.length, 1, 'and does not disturb the connection');

  assert.deepEqual(await admin().test({ personId: yusuf!.id }), { sent: true });
  assert.equal(calls('POST /channels')[0]!.body.content, 'Test message from OpenMasjidOS.');
  world.answers['POST /channels'] = () => ({ status: 403, body: { code: 50278 } });
  await assert.rejects(admin().test({ personId: yusuf!.id }), refusedWith('BAD_REQUEST', /in a server your bot/));

  world.answers = {};
  await admin().setEnabled({ enabled: false });
  await admin().setEnabled({ enabled: true });
  await until(() => bot.discordStatus().problems.length === 0, 'looked at again at the next login');

  const seen = JSON.stringify([saved, on, kept, await admin().get(), bot.discordStatus()]);
  assert.ok(!seen.includes(TOKEN) && !seen.includes(TOKEN.split('.')[2]!));
});

test('it cannot be switched on without a token, or tested on somebody who is not linked', async () => {
  await assert.rejects(admin().setEnabled({ enabled: true }), refusedWith('PRECONDITION_FAILED', /token first/));
  people.addCommandPerson(null, 'Maryam');
  const maryam = people.listCommandPeople().find((p) => p.label === 'Maryam')!;
  await assert.rejects(admin().test({ personId: maryam.id }), refusedWith('PRECONDITION_FAILED', /Maryam has not linked/));
  await assert.rejects(admin().test({ personId: 'gone' }), refusedWith('NOT_FOUND', /not on your list/));
  await assert.rejects(admin().test({ personId: people.listCommandPeople()[0]!.id }), refusedWith('PRECONDITION_FAILED', /Switch Discord on/));
});

test('REMOVING THE BOT FORGETS THE TOKEN, everybody\'s account there and every alert sent there', async () => {
  const l = await online();
  const after_ = await admin().remove();
  assert.deepEqual([after_.tokenSet, after_.enabled, after_.inviteUrl, after_.status.state], [false, false, null, 'off']);
  assert.ok(!fs.readFileSync(DISCORD_FILE, 'utf8').includes(TOKEN));
  assert.deepEqual(people.listCommandPeople(), []);
  assert.deepEqual(clearedAlerts, ['discord']);
  await until(() => !l.open, 'closed');
});

// ── the alert ────────────────────────────────────────────────────────────────────

test('ONE ALERT FOR A REFUSED BOT: after two looks, never for an outage, and not again after a restart', async () => {
  const health = path.join(DATA, 'config', 'discord-health.json');
  const l = await online();
  await checkDiscordHealth();
  l.ws.close(4004);
  await until(() => bot.discordStatus().state === 'bad-token', 'refused');
  await checkDiscordHealth();
  assert.equal(alerts.length, 0, 'one look is not enough');
  await lock.withUpdateLock('restore', 'busy', checkDiscordHealth);
  assert.equal(alerts.length, 0, 'and a restore is no time to look');
  await checkDiscordHealth();
  await checkDiscordHealth();
  assert.deepEqual(alerts.map((a) => a.alertId), ['discord-disconnected']);
  assert.equal(JSON.parse(fs.readFileSync(health, 'utf8')).told, true, 'remembered on disk');

  delete req.cache[req.resolve('../src/system/discord-monitor')];
  const restarted = req('../src/system/discord-monitor') as typeof import('../src/system/discord-monitor');
  await restarted.checkDiscordHealth();
  await restarted.checkDiscordHealth();
  assert.equal(alerts.length, 1);

  // Put right, so the next refusal is news again.
  bot.reconcileDiscord();
  await until(() => bot.discordStatus().state === 'connected', 'connected');
  await restarted.checkDiscordHealth();
  assert.equal(JSON.parse(fs.readFileSync(health, 'utf8')).told, false);

  world.answers['GET /gateway/bot'] = () => ({ status: 503 });
  world.resumable = false;
  bot.__setDiscordEndpointsForTests({ rest: `http://${host}/api`, gatewayHost: host, backoffMs: 500 });
  link().send(9, false);
  await until(() => bot.discordStatus().state === 'waiting', 'an outage');
  await restarted.checkDiscordHealth();
  await restarted.checkDiscordHealth();
  assert.equal(alerts.length, 1, 'which is not the bot\'s fault, and mends itself');
});

test('NO TOKEN, NO ADDRESS WITH ONE IN IT AND NO MESSAGE EVER REACHED THE LOG', () => {
  assert.match(logged, /Connected to Discord/, 'the log was being read');
  assert.match(logged, /was not run/);
  for (const secret of [TOKEN, OTHER_TOKEN, SLASH_TOKEN, 'os stats', 'os restart', '/files/', '/interactions/', YUSUF, STRANGER]) {
    assert.ok(!logged.includes(secret), `the log holds "${secret}"`);
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The masjid's Discord bot: one outbound WebSocket to Discord's Gateway (API v10), so a
 * listed person can send it commands, and a few REST calls to answer them.
 *
 * It dials out, so it opens no port and works with no remote access. In a server there are
 * three ways in: `/omos`, naming the bot first (`@bot os stats`), and the command prefix.
 * Every other message there is let go of unread, and so is everything a stranger writes.
 * Discord only shows the bot what the prefix needs when the admin has switched on Message
 * Content Intent for it; without that it logs in for less, and the other two still work.
 *
 * NOTHING IS EVER ANSWERED IN A CHANNEL: a message there is answered by direct message, or
 * not at all, because everybody in the channel would read it.
 *
 * TWO CREDENTIALS PASS THROUGH HERE, and neither may reach a log line, a status or an
 * error. The bot token is a header. An interaction's token is part of the ADDRESS its
 * answer is sent to, so no address is ever logged, and nor is an error object from a
 * request: a rejected header is quoted in the error's own text.
 *
 * LOGGING IN IS RATIONED. Discord allows 1000 a day and answers the 1001st by resetting
 * the bot's token, so a dropped connection is resumed rather than logged in again, every
 * retry backs off, and the allowance is read before each login.
 *
 * What a message must survive before it does anything is commands/gate.ts, as everywhere.
 */
import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { log } from '../logger';
import { canonicalSenderId } from '../commands/channels';
import { receiveMessage, type CommandHandler } from '../commands/receive';
import type { InboundMessage, VoiceNote } from '../commands/types';
import { authoriseSender, getCommandPrefix } from '../store/commands';
import { getDiscordConfig, isDiscordOn } from '../store/discord';
import { readCapped } from '../util/read-capped';

const TICK_MS = 30_000;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** A connection must last this long before the backoff starts again from the beginning. */
const STABLE_MS = 60_000;
/** Connect, say hello and be let in within this, or it is a dead connection. */
const READY_WITHIN_MS = 30_000;
/** Discord keeps a dropped session for "a few minutes". After this many tries, log in afresh. */
const RESUME_TRIES = 4;
/** Logins never spent, so that nothing here can be what gets the bot's token reset. */
const LOGIN_RESERVE = 10;
/** Messages in servers' channels and direct messages. Without the next one a channel message
 *  arrives empty unless it names the bot, which is all `/omos` and a mention need. */
const INTENTS = (1 << 9) | (1 << 12);
/** What channel messages say. Privileged: Discord hangs up on a bot that asks for it before
 *  its owner has switched it on. */
const MESSAGE_CONTENT = 1 << 15;
/** An application's flags when it IS switched on: for any bot, or for one in under 100 servers. */
const MAY_READ_CONTENT = (1 << 18) | (1 << 19);
/** Far more than anything a bot with one command and no channel messages is sent. */
const MAX_FRAME_BYTES = 4 * 1024 ** 2;
const MAX_ANSWER_BYTES = 1024 ** 2;
const API_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;
/** Longer than this and the answer would come too late to be one. */
const MAX_RATE_WAIT_S = 10;
/** Discord's limit is 2000. */
const MAX_CONTENT_CHARS = 1900;
const MAX_DM_CHANNELS = 64;
/** An interaction can be answered for this long, and no longer. */
const INTERACTION_TTL_MS = 15 * 60_000;
/** Discord asks for this form. The same for every masjid, so it names none of them. */
const USER_AGENT = 'DiscordBot (https://github.com/OpenMasjid-Solutions/OpenMasjidOS, 1.0)';
const CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

const DISCORD = {
  rest: 'https://discord.com/api/v10',
  /** Tests only: one more host (with its port) allowed, over plain ws:// or http://. */
  gatewayHost: '',
  cdnHost: '',
  backoffMs: BACKOFF_BASE_MS,
  readyMs: READY_WITHIN_MS,
};
let endpoints = { ...DISCORD };

/** Point this at a stand-in. There is no environment override: whoever could set one could
 *  have the token sent to them. */
export function __setDiscordEndpointsForTests(patch: Partial<typeof DISCORD>): void {
  endpoints = { ...DISCORD, ...patch };
}

// ── reading Discord's JSON ───────────────────────────────────────────────────────

/** Read field by field: nothing in it is trusted to be there, or to be what it should. */
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const snowflake = (v: unknown): string | null => canonicalSenderId('discord', v);

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** When an id was made: its top 42 bits are milliseconds since the start of 2015. */
const madeAt = (id: string): number => Number(BigInt(id) >> 22n) + 1_420_070_400_000;

// ── REST ─────────────────────────────────────────────────────────────────────────

/** `status` 0: Discord could not be asked, which is never an answer. */
interface Answer {
  status: number;
  body: unknown;
}
const succeeded = (r: Answer): boolean => r.status >= 200 && r.status < 300;

/** One call. Never throws, and never says why it could not: that can quote the token. */
async function api(method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<Answer> {
  for (let again = false; ; again = true) {
    let answer: Answer;
    try {
      const res = await fetch(endpoints.rest + path, {
        method,
        redirect: 'error',
        headers: {
          'User-Agent': USER_AGENT,
          ...(opts.token ? { Authorization: `Bot ${opts.token}` } : {}),
          ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      const body = await readCapped(res.body, MAX_ANSWER_BYTES);
      if (!body) throw new Error('too large');
      answer = { status: res.status, body: parse(body.toString('utf8')) };
    } catch {
      return { status: 0, body: null };
    }
    const wait = answer.status === 429 ? num(obj(answer.body).retry_after) : null; // seconds
    if (again || wait === null || wait > MAX_RATE_WAIT_S) return answer;
    await sleep(Math.max(0, wait) * 1000, undefined, { ref: false });
  }
}

/** Why a message did not go, in a word or two that are safe in a log. */
function sendError(r: Answer): string {
  const code = num(obj(r.body).code);
  if (r.status === 0) return 'unreachable';
  if (r.status === 401) return 'bad-token';
  if (r.status === 429) return 'rate-limited';
  // They share no server with the bot, or take no direct messages there. Discord says
  // these two mean the same thing in practice, and that neither is worth trying again.
  if (code === 50007 || code === 50278) return 'no-shared-server';
  return `refused ${code || r.status}`;
}

// ── what is said ─────────────────────────────────────────────────────────────────

/**
 * Text as Discord will show it: as written, with nothing in it read as formatting, and
 * cut to fit AFTER the escaping has made it longer. One pass, so nothing is escaped twice.
 */
export function discordText(s: string): string {
  const safe = s.replace(/[\\`*_~|[\]()<>#-]|(?<=^[ \t]*\d+)\./gm, '\\$&');
  if (safe.length <= MAX_CONTENT_CHARS) return safe;
  let cut = safe.slice(0, MAX_CONTENT_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '');
  // An odd run of backslashes at the end is an escape that has lost its character.
  if (/\\*$/.exec(cut)![0].length % 2 === 1) cut = cut.slice(0, -1);
  return `${cut}…`;
}

const NO_EMBEDS = 1 << 2;
const ONLY_THEM = 1 << 6;

/** A message body. Without `allowed_mentions`, Discord would ping whoever the text names. */
const message = (s: string, flags = NO_EMBEDS) => ({
  content: discordText(s),
  allowed_mentions: { parse: [] },
  flags,
});

/** Discord user id → the channel this bot writes to them in. */
const dmChannels = new Map<string, string>();

/** Send one direct message to one Discord user. */
export async function sendDiscordDm(userId: string, body: string): Promise<{ ok: boolean; error?: string }> {
  const id = snowflake(userId);
  if (!id) return { ok: false, error: 'bad-recipient' };
  if (!isDiscordOn()) return { ok: false, error: 'not-connected' };
  // Refused already. Asking again and again with a dead token gets the address blocked.
  if (state === 'bad-token') return { ok: false, error: 'bad-token' };
  const { token } = getDiscordConfig();
  // The nonce makes a repeat harmless: Discord returns the first message, not a second.
  const payload = { ...message(body), nonce: crypto.randomBytes(12).toString('hex'), enforce_nonce: true };
  for (let again = false; ; again = true) {
    let channel = dmChannels.get(id) ?? null;
    if (!channel) {
      const opened = await api('POST', '/users/@me/channels', { token, body: { recipient_id: id } });
      channel = snowflake(obj(opened.body).id);
      if (!succeeded(opened) || !channel) return { ok: false, error: sendError(opened) };
      if (dmChannels.size >= MAX_DM_CHANNELS) dmChannels.clear();
      dmChannels.set(id, channel);
    }
    const sent = await api('POST', `/channels/${channel}/messages`, { token, body: payload });
    if (succeeded(sent)) return { ok: true };
    // "Missing access" to a channel that worked before: Discord has given them another.
    if (obj(sent.body).code === 50001 && !again) {
      dmChannels.delete(id);
      continue;
    }
    return { ok: false, error: sendError(sent) };
  }
}

// ── setting it up ────────────────────────────────────────────────────────────────

/** The page where the admin adds the bot to their server. It asks for no permissions: the
 *  bot only answers its own command and direct messages. */
export function inviteUrl(applicationId: string): string {
  return `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot%20applications.commands&permissions=0&integration_type=0`;
}

/** A pasted token without what tends to come with it, or null when it is not one: the
 *  client secret, the public key and the application id sit beside it, and have no dots. */
export function cleanBotToken(raw: string): string | null {
  const t = raw.trim().replace(/^["']|["']$/g, '').replace(/^bot\s+/i, '').trim();
  return t.length <= 200 && /^[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}$/.test(t) ? t : null;
}

export type TokenCheck =
  | { ok: true; applicationId: string; botName: string }
  | { ok: false; message: string };

const COULD_NOT_ASK = "Couldn't reach Discord to check that token, so nothing was changed. Please try again in a minute.";

/** Does the login in use, or about to be made, ask for what channel messages say? */
let readsContent = false;
/** Discord hung up because it was asked for. Not asked again until the admin says so. */
let contentRefused = false;

/** The last look at the bot's own settings at Discord: a sentence for the admin about each
 *  one that would stop it working here. */
let problems: string[] = [];

/** Ask Discord whose token this is, and note what is wrong with the bot's settings there. */
export async function checkToken(token: string): Promise<TokenCheck> {
  const app = await api('GET', '/applications/@me', { token });
  const user = app.status === 200 ? await api('GET', '/users/@me', { token }) : app;
  if (user.status === 401) {
    return {
      ok: false,
      message:
        "Discord didn't accept that token. In the Discord Developer Portal, open your app, choose Bot, press Reset Token, and paste the new one here.",
    };
  }
  const a = obj(app.body);
  const applicationId = snowflake(a.id);
  const botName = text(obj(user.body).global_name) || text(obj(user.body).username);
  if (user.status !== 200 || !applicationId || !botName) return { ok: false, message: COULD_NOT_ASK };
  problems = problemsWith(a, mayReadContent(a));
  return { ok: true, applicationId, botName };
}

const mayReadContent = (a: Json): boolean => ((num(a.flags) ?? 0) & MAY_READ_CONTENT) !== 0;

function problemsWith(a: Json, content: boolean): string[] {
  const found: string[] = [];
  if (!content) {
    found.push(
      'Commands that start with the prefix don\'t work in server channels until "Message Content Intent" is on. In the Discord Developer Portal, open your app, choose Bot, switch it on under Privileged Gateway Intents and save. Then switch Discord off and on again here. Direct messages, /omos and mentioning the bot work without it.',
    );
  }
  if (text(a.interactions_endpoint_url)) {
    found.push(
      "The /omos command won't reach OpenMasjidOS while this bot has an Interactions Endpoint URL. In the Discord Developer Portal, open General Information, empty that box and save.",
    );
  }
  if (a.bot_require_code_grant === true) {
    found.push(
      'The link that adds the bot to your server won\'t work while "Requires OAuth2 Code Grant" is on. In the Discord Developer Portal, open Bot, switch it off and save.',
    );
  }
  return found;
}

/** The one command: `/omos` and what to do. In servers and in the bot's own messages. */
const OMOS = {
  name: 'omos',
  type: 1,
  description: "Check on the masjid's server, or control its apps",
  integration_types: [0],
  contexts: [0, 1],
  // Anyone may see it. Who may USE it is decided here, by the people list.
  default_member_permissions: null,
  options: [
    { type: 3, name: 'command', description: 'What to do, for example: os stats', required: true, max_length: 500 },
  ],
};

/** The parts of a command that we set, so ours can be compared with what Discord holds. */
function commandShape(raw: unknown): string {
  const c = obj(raw);
  const options = list(c.options).map((o) => {
    const { type, name, description, required, max_length } = obj(o);
    return [type, name, description, required, max_length];
  });
  const places = [list(c.contexts).sort(), list(c.integration_types).sort()];
  return JSON.stringify([c.name, c.type, c.description, c.default_member_permissions ?? null, places, options]);
}

/** At every login: put `/omos` at Discord unless it is there already. Everything else works
 *  without it. */
async function putOmos(token: string, applicationId: string): Promise<void> {
  const path = `/applications/${applicationId}/commands`;
  const have = await api('GET', path, { token });
  if (have.status !== 200) return log.warn(`Discord commands: could not check /omos (${sendError(have)}).`);
  if (list(have.body).some((c) => commandShape(c) === commandShape(OMOS))) return;
  // POST adds or replaces the one of this name. PUT would delete every other command of a
  // bot the masjid already uses for something else.
  const made = await api('POST', path, { token, body: OMOS });
  if (succeeded(made)) return log.info('Discord commands: /omos is set up.');
  log.warn(`Discord commands: could not set up /omos (${sendError(made)}).`);
}

// ── what arrives ─────────────────────────────────────────────────────────────────

const IS_VOICE = 1 << 13;
const IS_FORWARD = 1 << 14;

/** Is this one of Discord's own file addresses? The only place anything is fetched from. */
function attachmentUrl(raw: string): URL | null {
  if (!URL.canParse(raw)) return null;
  const u = new URL(raw);
  if (endpoints.cdnHost && u.host === endpoints.cdnHost) return u;
  return u.protocol === 'https:' && CDN_HOSTS.has(u.host) && !u.username && !u.password ? u : null;
}

async function download(raw: string, maxBytes: number): Promise<Buffer> {
  const url = attachmentUrl(raw);
  if (!url) throw new Error('that recording is not on Discord');
  try {
    // The address is signed, so it needs no token — and must never be given ours.
    const res = await fetch(url, {
      redirect: 'error',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (res.ok) {
      const sound = await readCapped(res.body, maxBytes);
      if (sound) return sound;
    } else {
      await res.body?.cancel();
    }
  } catch {
    /* said below, without the address, which is a credential */
  }
  throw new Error('the recording could not be downloaded');
}

/** The voice note in a message, described but not fetched. */
function voiceIn(d: Json, flags: number): VoiceNote | undefined {
  const files = list(d.attachments);
  if (!(flags & IS_VOICE) || files.length !== 1) return undefined;
  const { url, content_type, size, duration_secs } = obj(files[0]);
  const mimeType = text(content_type) || 'audio/ogg'; // what Discord's apps record, when it does not say
  if (!/^audio\//i.test(mimeType)) return undefined;
  return {
    mimeType,
    bytes: num(size),
    seconds: num(duration_secs),
    fetch: (maxBytes) => download(text(url), maxBytes),
  };
}

/** A person's own message to the bot, or null for everything else Discord calls a message.
 *  Anything that does not say what it is, is not one. In a server's channel, only what begins
 *  by naming the bot or with the prefix was written to it. */
function readMessage(d: Json, botId: string): InboundMessage | null {
  const author = obj(d.author);
  const id = snowflake(d.id);
  const senderId = snowflake(author.id);
  const flags = num(d.flags) ?? 0;
  if (!id || !senderId || senderId === botId || author.bot || author.system || d.webhook_id) return null;
  // No guild id alone does not prove a direct message; the channel's own type does.
  const server = Boolean(d.guild_id);
  if (!server && d.channel_type !== 1) return null;
  if (d.type !== 0 && d.type !== 19) return null; // an ordinary message or a reply; the rest are notices
  // A forward carries somebody else's words.
  if (obj(d.message_reference).type === 1 || list(d.message_snapshots).length > 0 || flags & IS_FORWARD) return null;

  const said = text(d.content).trimStart();
  const named = [`<@${botId}>`, `<@!${botId}>`].find((m) => said.startsWith(m));
  if (server) {
    const { allowedChannels } = getDiscordConfig();
    if (allowedChannels.length > 0 && !allowedChannels.includes(text(d.channel_id))) return null;
    if (!named && !said.startsWith(getCommandPrefix())) return null;
    // Checked here as well as in the gate, so other people's `!play` never fills the log.
    if (!authoriseSender(senderId, 'discord')?.scopes.length) return null;
  }
  // "@bot, os stats" is the same as "@bot os stats", and the name alone asks what there is.
  const body = named ? said.slice(named.length).replace(/^[,:]?\s+/, '') || getCommandPrefix() : said;
  const voice = voiceIn(d, flags);
  const media = list(d.attachments).length + list(d.sticker_items).length + (body ? 0 : list(d.embeds).length);
  return {
    channel: 'discord',
    id,
    chatId: text(d.channel_id),
    authorId: senderId,
    senderId,
    fromMe: false,
    isDirect: true,
    timestampMs: madeAt(id),
    body,
    type: 'text',
    hasMedia: !voice && media > 0,
    shape: server ? 'server' : 'dm',
    senderJid: null,
    // By name or directly. With only the prefix it is read as strictly as on WhatsApp.
    addressed: !server || named !== undefined,
    shared: server,
    ...(voice ? { voice } : {}),
  };
}

/** Answers one `/omos`, to the person who used it and nobody else in the channel. */
function privateAnswer(applicationId: string, id: string, interactionToken: string, senderId: string) {
  const callback = `/interactions/${id}/${encodeURIComponent(interactionToken)}/callback`;
  const webhook = `/webhooks/${applicationId}/${encodeURIComponent(interactionToken)}`;
  const until = Date.now() + INTERACTION_TTL_MS;
  let deferred = false;
  let answered = false;
  let unsent = '';

  const reply = async (s: string): Promise<{ ok: boolean; error?: string }> => {
    // An update can take longer than Discord waits, and they must still hear how it ended.
    if (Date.now() >= until) return sendDiscordDm(senderId, s);
    // The first answer replaces "thinking"; only then is there anything to follow up.
    const r = answered
      ? await api('POST', webhook, { body: message(s, NO_EMBEDS | ONLY_THEM) })
      : await api('PATCH', `${webhook}/messages/@original`, { body: message(s) });
    if (!succeeded(r)) {
      unsent = s;
      return { ok: false, error: sendError(r) };
    }
    answered = true;
    return { ok: true };
  };
  return {
    reply,
    /** Discord wants to hear something within 3 seconds, and a command can take minutes. */
    defer: async (): Promise<boolean> => {
      deferred = succeeded(await api('POST', callback, { body: { type: 5, data: { flags: ONLY_THEM } } }));
      return deferred;
    },
    /** Say one thing at once, with no command run. */
    sayNow: (s: string) => api('POST', callback, { body: { type: 4, data: message(s, NO_EMBEDS | ONLY_THEM) } }),
    /** Never leave "thinking" on the screen, nor an answer that did not get through unsaid:
     *  whatever was asked for has been done by now. */
    finish: async (): Promise<void> => {
      if (!deferred || answered) return;
      const said = unsent;
      const r = await reply(said || 'There is nothing more to say about that one.');
      if (!r.ok && said) await sendDiscordDm(senderId, said);
    },
  };
}

async function onInteraction(d: Json, connected: number): Promise<void> {
  const data = obj(d.data);
  if (d.type !== 2 || data.name !== OMOS.name || !handler) return;
  // `member` in a server, `user` in the bot's own messages.
  const user = obj(obj(d.member).user ?? d.user);
  const id = snowflake(d.id);
  const senderId = snowflake(user.id);
  const applicationId = snowflake(d.application_id);
  const interactionToken = text(d.token);
  if (!id || !senderId || !applicationId || !interactionToken || user.bot || user.system) return;
  const answer = privateAnswer(applicationId, id, interactionToken, senderId);

  const { allowedChannels } = getDiscordConfig();
  if (d.guild_id && allowedChannels.length > 0 && !allowedChannels.includes(text(d.channel_id))) {
    // A stranger is told nothing, here as everywhere: Discord says the app did not respond.
    if (authoriseSender(senderId, 'discord')?.scopes.length) {
      await answer.sayNow("I can't be used in this channel. Please send me a direct message instead.");
    }
    return;
  }

  const body = text(obj(list(data.options).find((o) => obj(o).name === 'command')).value);
  const msg: InboundMessage = {
    channel: 'discord',
    id,
    chatId: text(d.channel_id),
    authorId: senderId,
    senderId,
    fromMe: false,
    isDirect: true,
    timestampMs: madeAt(id),
    body,
    type: 'text',
    hasMedia: false,
    shape: 'slash',
    senderJid: null,
    addressed: true,
    shared: Boolean(d.guild_id),
    replyVia: answer.reply,
  };
  const run = handler;
  await receiveMessage(msg, { now: Date.now(), connectedAt: connected }, async (outcome) => {
    // Only a message that may be answered gets this far. One Discord has already given up
    // on is not run: they were told it failed, and would send it again.
    if (!(await answer.defer())) return log.warn('Discord commands: /omos could not be answered in time, so it was not run.');
    await run(outcome);
  });
  await answer.finish();
}

// ── the connection ───────────────────────────────────────────────────────────────

export type DiscordState = 'off' | 'connecting' | 'connected' | 'waiting' | 'bad-token' | 'refused' | 'limited';

export interface DiscordStatus {
  state: DiscordState;
  /** Plain language for the admin. Never the token. */
  detail: string;
  botName: string | null;
  connectedAt: string | null;
  retryInMs: number | null;
  /** What to put right in the bot's own settings at Discord, one sentence each. */
  problems: string[];
}

const DETAIL: Record<DiscordState, string> = {
  off: 'Discord is switched off.',
  connecting: 'Connecting to Discord…',
  connected: 'Connected to Discord.',
  waiting: "Can't reach Discord at the moment. It will be tried again on its own.",
  'bad-token':
    "Discord no longer accepts this bot's token. Make a new one in the Discord Developer Portal and paste it here.",
  refused:
    "Discord refused this bot's connection. Check the bot in the Discord Developer Portal, then switch Discord off and on again here.",
  limited:
    'This bot has connected to Discord too many times today. It will be tried again on its own once Discord allows it.',
};

/** What is needed to pick a dropped connection up where it was. */
interface Session {
  id: string;
  /** The last event we were sent. */
  seq: number;
  url: string;
  botId: string;
  /** When it BEGAN. The gate's quiet window is measured from here, not from a resume:
   *  what Discord replays after one is what people sent while we were away. How old each
   *  message is, is judged from its own id. */
  readyAt: number;
}

interface Connection {
  ws: WebSocket;
  token: string;
  /** The address it was opened on. */
  url: string;
  /** Has Discord answered our last heartbeat? */
  alive: boolean;
  beat?: NodeJS.Timeout;
  /** First the wait to be let in, then the wait to be called stable. */
  settle?: NodeJS.Timeout;
}

let handler: CommandHandler | null = null;
let supervisor: NodeJS.Timeout | null = null;
let current: Connection | null = null;
let session: Session | null = null;
/** The token in use, or last refused. '' = none. */
let using = '';
/** Goes up with every hang-up, so an answer from before one is not acted on after it. */
let generation = 0;
let attempt = 0;
let retryTimer: NodeJS.Timeout | undefined;
let retryAt = 0;
let connectedAt = 0;
let state: DiscordState = 'off';
let logged: DiscordState = 'off';

export function discordStatus(): DiscordStatus {
  return {
    state,
    detail: DETAIL[state],
    botName: getDiscordConfig().botName || null,
    connectedAt: connectedAt ? new Date(connectedAt).toISOString() : null,
    retryInMs: retryAt ? Math.max(0, retryAt - Date.now()) : null,
    problems,
  };
}

/** Every retry passes through `connecting`, so an outage is logged once, not all night. */
function setState(next: DiscordState): void {
  state = next;
  if (next === 'connecting' || next === logged) return;
  logged = next;
  const line = `Discord commands: ${DETAIL[next]}`;
  if (next === 'connected' || next === 'off') log.info(line);
  else log.warn(line);
}

/** A gateway address we may send the token to, asking for plain JSON of the version read here. */
function gatewayUrl(raw: unknown): string | null {
  if (!URL.canParse(text(raw))) return null;
  const u = new URL(text(raw));
  const discords = u.protocol === 'wss:' && !u.port && (u.hostname === 'discord.gg' || u.hostname.endsWith('.discord.gg'));
  if (!discords && !(endpoints.gatewayHost && u.host === endpoints.gatewayHost)) return null;
  u.search = '?v=10&encoding=json';
  return u.toString();
}

/** Let go of the connection and of any retry. Closing with 1000 ends the session at Discord
 *  too, which shows the bot as offline; dropping it leaves the session to be resumed. */
function drop(how: 'end' | 'resume-later'): void {
  generation += 1;
  clearTimeout(retryTimer);
  retryAt = 0;
  connectedAt = 0;
  const c = current;
  current = null;
  if (!c) return;
  clearTimeout(c.beat);
  clearTimeout(c.settle);
  if (how === 'end') c.ws.close(1000);
  else c.ws.terminate();
}

function hangUp(): void {
  drop('end');
  session = null;
  using = '';
  // Another bot writes to the same people in other channels.
  dmChannels.clear();
}

function retryLater(why: 'waiting' | 'limited' | 'connecting', delay: number): void {
  drop('resume-later');
  attempt += 1;
  retryAt = Date.now() + delay;
  retryTimer = setTimeout(() => void connect(), delay);
  retryTimer.unref?.();
  setState(why);
}

function backoff(): number {
  const step = Math.min(BACKOFF_MAX_MS, endpoints.backoffMs * 2 ** attempt);
  return Math.max(endpoints.backoffMs, step * (0.5 + Math.random() / 2));
}

/** Refused for good: trying again would get the same answer, and enough refusals get this
 *  address blocked. A new token, or the admin saying so, is what starts it again. */
function giveUp(why: 'bad-token' | 'refused'): void {
  drop('resume-later');
  session = null;
  setState(why);
}

async function connect(): Promise<void> {
  drop('resume-later');
  const mine = generation;
  const token = using;
  setState('connecting');
  if (attempt >= RESUME_TRIES) session = null;
  if (session) return open(session.url, token);

  // There is nothing to resume, so this will be a login: is one allowed?
  const r = await api('GET', '/gateway/bot', { token });
  if (mine !== generation) return;
  if (r.status === 401) return giveUp('bad-token');
  const url = gatewayUrl(obj(r.body).url);
  const limit = obj(obj(r.body).session_start_limit);
  const left = num(limit.remaining);
  if (!succeeded(r) || !url || left === null) return retryLater('waiting', backoff());
  if (left < LOGIN_RESERVE) {
    const wait = Math.min(num(limit.reset_after) ?? BACKOFF_MAX_MS, 24 * 3_600_000);
    return retryLater('limited', Math.max(wait, 60_000));
  }

  const app = await api('GET', '/applications/@me', { token });
  if (mine !== generation) return;
  // Could not ask: log in for less, and claim nothing about how the bot is set up.
  readsContent = app.status === 200 && mayReadContent(obj(app.body)) && !contentRefused;
  if (app.status === 200) problems = problemsWith(obj(app.body), readsContent);
  open(url, token);
}

function open(url: string, token: string): void {
  const ws = new WebSocket(url, { maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });
  const c: Connection = { ws, token, url, alive: true };
  current = c;
  c.settle = setTimeout(() => lost(c), endpoints.readyMs);
  c.settle.unref?.();
  ws.on('message', (raw) => {
    // One we have let go of may still have had something on its way.
    if (current === c) onFrame(c, obj(parse(String(raw))));
  });
  ws.on('close', (code) => {
    if (current !== c) return;
    if (code === 4004) return giveUp('bad-token');
    // Not allowed what channel messages say. Everything else works without, so log in for less.
    if (code === 4014 && readsContent) {
      contentRefused = true;
      session = null;
      return retryLater('connecting', backoff());
    }
    if (code >= 4010 && code <= 4014) return giveUp('refused');
    // Discord says these three start a new session. Resuming after any other costs nothing.
    if (code === 4003 || code === 4007 || code === 4009) session = null;
    lost(c);
  });
  // 'close' follows every error and does the work; unheard, this would stop the daemon.
  ws.on('error', () => {});
}

/** The connection went, or went quiet. */
function lost(c: Connection): void {
  if (current === c) retryLater('waiting', backoff());
}

function send(c: Connection, op: number, d: unknown): void {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify({ op, d }));
}

function heartbeat(c: Connection, interval: number): void {
  if (current !== c) return;
  // Unanswered since the last one: a dead link that still looks open.
  if (!c.alive) return lost(c);
  c.alive = false;
  send(c, 1, session?.seq ?? null);
  c.beat = setTimeout(() => heartbeat(c, interval), interval);
  c.beat.unref?.();
}

function onFrame(c: Connection, f: Json): void {
  switch (f.op) {
    case 0:
      return onEvent(c, text(f.t), obj(f.d), num(f.s));
    case 1: // asked for a heartbeat now
      return send(c, 1, session?.seq ?? null);
    case 7: // asked to reconnect, which happens every few hours and is not an outage
      return retryLater('connecting', backoff());
    case 9: // the session is not valid, and only `true` means it can still be resumed
      if (f.d !== true) session = null;
      return lost(c);
    case 10: {
      const interval = num(obj(f.d).heartbeat_interval);
      if (!interval || interval <= 0) return lost(c);
      clearTimeout(c.beat);
      // At a random point in the first interval, as Discord asks of everyone.
      c.beat = setTimeout(() => heartbeat(c, interval), interval * Math.random());
      c.beat.unref?.();
      if (session) return send(c, 6, { token: c.token, session_id: session.id, seq: session.seq });
      const properties = { os: 'linux', browser: 'openmasjidos', device: 'openmasjidos' };
      return send(c, 2, { token: c.token, intents: readsContent ? INTENTS | MESSAGE_CONTENT : INTENTS, properties });
    }
    case 11:
      c.alive = true;
  }
}

function onEvent(c: Connection, name: string, d: Json, seq: number | null): void {
  if (session && seq !== null) session.seq = seq;
  switch (name) {
    case 'READY': {
      session = {
        id: text(d.session_id),
        seq: seq ?? 0,
        url: gatewayUrl(d.resume_gateway_url) ?? c.url,
        botId: text(obj(d.user).id),
        readyAt: Date.now(),
      };
      up(c);
      const applicationId = snowflake(obj(d.application).id);
      if (applicationId) void putOmos(c.token, applicationId);
      return;
    }
    case 'RESUMED':
      return up(c);
    case 'MESSAGE_CREATE': {
      const msg = session && handler && readMessage(d, session.botId);
      if (msg) void receiveMessage(msg, { now: Date.now(), connectedAt: session!.readyAt }, handler!);
      return;
    }
    case 'INTERACTION_CREATE':
      if (session) onInteraction(d, session.readyAt).catch(() => log.warn('Discord commands: an /omos could not be read.'));
  }
}

function up(c: Connection): void {
  connectedAt = Date.now();
  setState('connected');
  clearTimeout(c.settle);
  c.settle = setTimeout(() => {
    attempt = 0;
  }, STABLE_MS);
  c.settle.unref?.();
}

/** Make the connection match the settings. `asked`: by the admin, who may have just put
 *  right whatever Discord refused, so what we had given up on is tried again. */
function evaluate(asked: boolean): void {
  if (!handler || !isDiscordOn()) {
    if (state !== 'off') hangUp();
    return setState('off');
  }
  const { token } = getDiscordConfig();
  if (token === using && (!asked || state === 'connected' || state === 'connecting')) return;
  if (token !== using) hangUp();
  using = token;
  attempt = 0;
  contentRefused = false;
  void connect();
}

/** After a change in Settings: act on it now, not at the next look. */
export function reconcileDiscord(): void {
  evaluate(true);
}

/** Look every half minute as well, for a change nobody announced (a restore). */
export function startDiscord(fn: CommandHandler): void {
  handler = fn;
  if (supervisor) return;
  supervisor = setInterval(() => evaluate(false), TICK_MS);
  supervisor.unref?.();
  evaluate(false);
}

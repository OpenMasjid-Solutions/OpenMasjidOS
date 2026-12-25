// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The Signal gateway client: finding the gateway, listening for commands, answering them,
 * and linking the masjid's account.
 *
 * The gateway is signal-cli-rest-api behind a small proxy that asks for a key on every
 * route (docs/SIGNAL_GATEWAY.md). signal-cli-rest-api itself asks for NOTHING: whoever can
 * reach it can read and send the masjid's messages. So an address is asked, WITHOUT the
 * key, whether it answers a stranger, and one that does is never used: no key, no message.
 *
 * Both directions dial out from here, so this adds no way in to the platform.
 */
import WebSocket from 'ws';
import { log } from '../logger';
import { getFabricSecret, listInstalledWithHealth } from '../apps/manager';
import { SIGNAL_APP_ID } from '../apps/managed';
import { appOrigin } from '../system/app-host';
import { authoriseSender } from '../store/commands';
import { getSignalConfig, isSignalOn, saveSignalConfig } from '../store/signal';
import { canonicalSenderId } from '../commands/channels';
import { receiveMessage, type CommandHandler } from '../commands/receive';
import type { InboundMessage } from '../commands/types';
import { readCapped } from '../util/read-capped';

const HTTP_TIMEOUT_MS = 15_000;
/** Sending waits for Signal itself, and the gateway sets no limit of its own. */
const SEND_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_JSON_BYTES = 256 * 1024;
/** One message as JSON. Attachments are never inside it, only named. */
const MAX_FRAME_BYTES = 1024 * 1024;
/** How long a checked gateway is used before it is checked again. */
const CHECKED_MS = 60_000;
/** A connection that lasted this long was a working one, so the next retry starts small. */
const STABLE_MS = 60_000;
/** signal-cli waits two minutes for a scan; the code itself dies after about ninety seconds. */
const LINK_WAIT_MS = 3 * 60_000;
/** Shown in the phone's list of linked devices. */
const DEVICE_NAME = 'OpenMasjidOS';

const timings = {
  tickMs: 30_000,
  backoffMinMs: 5_000,
  backoffMaxMs: 5 * 60_000,
  /** The gateway pings every 54 seconds, so three missed ones mean nobody is there. */
  idleMs: 3 * 60_000,
  /** The pings come from the gateway, not from signal-cli behind it. If that restarts by
   *  itself it has forgotten us, and only a new connection makes the gateway tell it again. */
  renewMs: 15 * 60_000,
};
/** Tests cannot wait for the real ones. */
export const __timingsForTests = timings;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function parse(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
}

// ── finding the gateway ──────────────────────────────────────────────────────────

export interface SignalGateway {
  url: string;
  key: string;
}
export type SignalState =
  | 'off'
  | 'no-gateway'
  | 'open-gateway'
  | 'bad-key'
  | 'not-linked'
  | 'connecting'
  | 'connected'
  | 'waiting';
export interface GatewayProblem {
  gw: null;
  state: 'no-gateway' | 'open-gateway' | 'bad-key' | 'waiting';
  /** Plain words for the admin. */
  detail: string;
}

const problem = (state: GatewayProblem['state'], detail: string): GatewayProblem => ({ gw: null, state, detail });

/** A typed address as the origin the platform will use, or a friendly error. Nothing but a
 *  scheme, a host and a port: every path is built here. */
export function gatewayAddress(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('That does not look like a web address. It should start with http:// or https://');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('The gateway address must start with http:// or https://');
  }
  if (u.username || u.password) throw new Error('Leave the key out of the address and put it in its own box.');
  if (u.pathname !== '/' || u.search || u.hash) {
    throw new Error('Type only the address and port, for example http://192.168.1.20:8093');
  }
  return u.origin;
}

/** Where the gateway is and the key it wants: the typed one, or the app installed here,
 *  whose key is its own Fabric secret. Or why there is none. */
export async function resolveSignalGateway(): Promise<{ gw: SignalGateway } | GatewayProblem> {
  const { baseUrl, token } = getSignalConfig();
  if (baseUrl) {
    if (!token) return problem('no-gateway', 'The gateway needs its key. Type it in below.');
    try {
      return { gw: { url: gatewayAddress(baseUrl), key: token } };
    } catch (err) {
      return problem('no-gateway', (err as Error).message);
    }
  }
  const { apps, discoveryOk } = await listInstalledWithHealth();
  // Docker not answering would otherwise read as "installed but not running".
  if (!discoveryOk) return problem('no-gateway', "Couldn't check the Signal gateway just now. Trying again shortly.");
  const app = apps.find((a) => a.id === SIGNAL_APP_ID);
  if (!app) return problem('no-gateway', "The Signal gateway isn't installed yet. Install it from the App Store.");
  if (!app.running) return problem('no-gateway', 'The Signal gateway is installed but not running. Switch Signal off and on again to start it.');
  const port = app.ports[0];
  if (!port) return problem('no-gateway', "The Signal gateway is running, but this server can't reach it. Remove it and install it again.");
  const key = getFabricSecret(SIGNAL_APP_ID);
  if (!key) return problem('no-gateway', 'The Signal gateway has no key yet. Remove it and install it again.');
  return { gw: { url: appOrigin(port), key } };
}

// ── asking it things ─────────────────────────────────────────────────────────────

interface Answer {
  /** 0 = no answer at all. Never "no": only that we could not ask. */
  status: number;
  body: Buffer;
  timedOut?: boolean;
}
interface AskOptions {
  body?: unknown;
  timeoutMs?: number;
  maxBytes?: number;
}
const NOTHING = Buffer.alloc(0);

/** One request. `key: null` asks as a stranger would. */
async function ask(
  gw: { url: string; key: string | null },
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  { body, timeoutMs = HTTP_TIMEOUT_MS, maxBytes = MAX_JSON_BYTES }: AskOptions = {},
): Promise<Answer> {
  try {
    const res = await fetch(`${gw.url}${path}`, {
      method,
      headers: {
        ...(gw.key === null ? {} : { authorization: `Bearer ${gw.key}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Followed, a redirect would take the key and the message somewhere else.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const answer = await readCapped(res.body, maxBytes);
    if (!answer) throw new Error('too large');
    return { status: res.status, body: answer };
  } catch (err) {
    // The error is not logged or returned: it can quote the request.
    return { status: 0, body: NOTHING, timedOut: (err as Error).name === 'TimeoutError' };
  }
}

const refused = (status: number) => status === 401 || status === 403;
const worked = (status: number) => status >= 200 && status < 300;

/** Why this gateway must not be used, or null when it is safe and takes our key. */
export async function gatewayProblem(gw: SignalGateway): Promise<GatewayProblem | null> {
  const stranger = await ask({ url: gw.url, key: null }, 'GET', '/v1/about');
  if (worked(stranger.status)) {
    return problem(
      'open-gateway',
      "This gateway answers without a key, so anyone on your network could read and send the masjid's Signal messages. OpenMasjidOS won't use it until it asks for one.",
    );
  }
  if (stranger.status === 0) return problem('waiting', "The Signal gateway didn't answer. It may still be starting.");
  // Only a clear refusal proves it asks for a key.
  if (!refused(stranger.status)) {
    return problem('waiting', "Something answered at the gateway's address, but not like a Signal gateway.");
  }
  const about = await ask(gw, 'GET', '/v1/about');
  if (refused(about.status)) return problem('bad-key', "The Signal gateway didn't accept the key.");
  if (about.status !== 200 || !Array.isArray(obj(parse(about.body)).versions)) {
    return problem('waiting', "The Signal gateway isn't ready yet. It may still be starting.");
  }
  return null;
}

/** The last gateway that passed the check, and the settings it was found with. */
let checked: { gw: SignalGateway; from: string; at: number } | null = null;

async function gateway(fresh = false): Promise<{ gw: SignalGateway } | GatewayProblem> {
  const { baseUrl, token } = getSignalConfig();
  const from = `${baseUrl} ${token}`;
  if (!fresh && checked?.from === from && Date.now() - checked.at < CHECKED_MS) return { gw: checked.gw };
  checked = null;
  const found = await resolveSignalGateway();
  if (!found.gw) return found;
  const bad = await gatewayProblem(found.gw);
  if (bad) return bad;
  checked = { gw: found.gw, from, at: Date.now() };
  return found;
}

/** Ask the masjid's own gateway, which has been checked. */
async function call(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  opts?: AskOptions,
): Promise<Answer & { problem?: GatewayProblem }> {
  const found = await gateway();
  if (!found.gw) return { status: 0, body: NOTHING, problem: found };
  const r = await ask(found.gw, method, path, opts);
  // It has moved, or its key has changed: find it and check it again next time.
  if (r.status === 0 || refused(r.status)) checked = null;
  return r;
}

interface Account {
  /** How the gateway names it: the phone number exactly as listed, or the account id when
   *  it has none. Messages are only delivered to a listener using this very spelling. */
  id: string;
  aci: string | null;
}

/** The accounts at a gateway. Null = could not ask. */
export async function listAccounts(gw?: SignalGateway): Promise<Account[] | null> {
  const r = await (gw ? ask(gw, 'GET', '/v1/accounts') : call('GET', '/v1/accounts'));
  const rows = r.status === 200 ? parse(r.body) : null;
  if (!Array.isArray(rows)) return null;
  return rows.flatMap((row) => {
    const { number, aci } = obj(row);
    const account = canonicalSenderId('signal', aci);
    const id = typeof number === 'string' && number ? number : account;
    return id ? [{ id, aci: account }] : [];
  });
}

/** Is the account still linked to the phone? 'unknown' is every answer but a clear one, and
 *  even 'lost' is not certain: signal-cli says the same of an account it could not load
 *  because Signal could not be reached, which puts itself right. So nobody is told to unlink
 *  on the strength of it, only to look at the phone. */
export async function accountHealth(): Promise<'linked' | 'lost' | 'unknown'> {
  const { account } = getSignalConfig();
  if (!account) return 'unknown';
  // The one question that goes through to Signal, and makes the gateway try again to load
  // an account it could not load before. Its own list is only what it has loaded.
  const r = await call('GET', `/v1/devices/${encodeURIComponent(account)}`);
  if (r.status === 200) return 'linked';
  if (r.status !== 400 || obj(parse(r.body)).error !== 'Specified account does not exist') return 'unknown';
  const accounts = await listAccounts();
  return accounts && !accounts.some((a) => a.id === account) ? 'lost' : 'unknown';
}

// ── sending ──────────────────────────────────────────────────────────────────────

/** Send one message to one Signal account. `error` is a short word, safe to log. */
export async function sendSignalMessage(accountId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const to = canonicalSenderId('signal', accountId);
  if (!to) return { ok: false, error: 'bad-recipient' };
  const { account } = getSignalConfig();
  if (!isSignalOn()) return { ok: false, error: 'off' };
  if (!account) return { ok: false, error: 'not-linked' };
  const r = await call('POST', '/v2/send', {
    body: { number: account, recipients: [to], message: text, text_mode: 'normal' },
    timeoutMs: SEND_TIMEOUT_MS,
  });
  if (worked(r.status)) return { ok: true };
  if (r.problem) return { ok: false, error: r.problem.state };
  if (r.status === 429) return { ok: false, error: 'rate-limited' };
  if (refused(r.status)) return { ok: false, error: 'bad-key' };
  if (r.status === 0) return { ok: false, error: r.timedOut ? 'timed-out' : 'unreachable' };
  return { ok: false, error: 'send-failed' };
}

// ── listening ────────────────────────────────────────────────────────────────────

export interface SignalStatus {
  state: SignalState;
  detail: string;
  /** The masjid's own number, which the admin may see. */
  account: string | null;
  connectedAt: string | null;
  retryInMs: number | null;
}

let handler: CommandHandler | null = null;
let socket: WebSocket | null = null;
/** The settings the socket was opened with. */
let openedWith = '';
let connectedAt = 0;
/** When we began listening. A renewed connection carries on from the one before it, so what
 *  is sent in that moment is not taken for an old message sent again. */
let listeningSince = 0;
let lastHeardAt = 0;
let state: SignalState = 'off';
let detail = 'Signal is switched off.';
let attempt = 0;
let retryTimer: NodeJS.Timeout | null = null;
let retryAt = 0;

export function signalStatus(): SignalStatus {
  return {
    state,
    detail,
    account: getSignalConfig().account || null,
    connectedAt: connectedAt ? new Date(connectedAt).toISOString() : null,
    retryInMs: retryAt ? Math.max(0, retryAt - Date.now()) : null,
  };
}

function setState(next: SignalState, why: string): void {
  if (state !== next || detail !== why) log.info(`Signal: ${next} — ${why}`);
  state = next;
  detail = why;
}

const settingsNow = () => {
  const { baseUrl, token, account } = getSignalConfig();
  return `${baseUrl} ${token} ${account}`;
};

function disconnect(): void {
  const old = socket;
  socket = null;
  connectedAt = 0;
  listeningSince = 0;
  old?.terminate();
}

function cancelRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryAt = 0;
}

function retry(next: SignalState, why: string): void {
  cancelRetry();
  attempt += 1;
  const base = Math.min(timings.backoffMaxMs, timings.backoffMinMs * 2 ** (attempt - 1));
  const wait = Math.round(base * (0.8 + 0.4 * Math.random()));
  retryAt = Date.now() + wait;
  retryTimer = setTimeout(() => {
    cancelRetry();
    kick();
  }, wait);
  retryTimer.unref?.();
  setState(next, why);
}

async function connect(): Promise<void> {
  const settings = settingsNow();
  const { account } = getSignalConfig();
  const found = await gateway(true);
  if (!found.gw) {
    // Looking for the app costs nothing, so the ordinary tick does it.
    if (found.state === 'no-gateway') return setState(found.state, found.detail);
    return retry(found.state, found.detail);
  }
  if (!account) {
    // The admin may have left the page while the phone was still finishing.
    if (linking) await linkState();
    return setState('not-linked', 'No Signal account is linked yet.');
  }
  // Listening for an account the gateway does not have is accepted, and then silent for ever.
  const accounts = await listAccounts();
  if (!accounts) return retry('waiting', "The Signal gateway didn't answer. Trying again shortly.");
  const mine = accounts.find((a) => a.id === account);
  if (!mine) {
    // Asking also makes the gateway load an account it skipped at start, so the next try finds it.
    if ((await accountHealth()) === 'lost') {
      return retry(
        'not-linked',
        "The gateway can't use your Signal account. Check the internet connection first. If that is fine, look at Linked devices on the phone: if OpenMasjidOS is not there, unlink Signal here and link it again.",
      );
    }
    return retry('waiting', "The gateway hasn't loaded your Signal account yet. Trying again shortly.");
  }

  // Still 'connected' means this only renews the connection, which is nothing to report.
  if (state !== 'connected') setState('connecting', 'Connecting to Signal…');
  // `ws` follows no redirect unless it is told to.
  const ws = new WebSocket(`${found.gw.url.replace(/^http/, 'ws')}/v1/receive/${encodeURIComponent(account)}`, {
    headers: { authorization: `Bearer ${found.gw.key}` },
    maxPayload: MAX_FRAME_BYTES,
    handshakeTimeout: HTTP_TIMEOUT_MS,
  });
  socket = ws;
  openedWith = settings;
  ws.on('open', () => {
    if (socket !== ws) return;
    connectedAt = lastHeardAt = Date.now();
    listeningSince ||= connectedAt;
    setState('connected', 'Listening for commands.');
  });
  ws.on('ping', () => {
    lastHeardAt = Date.now();
  });
  ws.on('message', (data) => {
    lastHeardAt = Date.now();
    if (socket === ws) void onFrame(data.toString(), mine);
  });
  // 'close' always follows, and does the work.
  ws.on('error', () => undefined);
  ws.on('close', () => {
    if (socket !== ws) return;
    if (connectedAt && Date.now() - connectedAt > STABLE_MS) attempt = 0;
    disconnect();
    retry('waiting', 'The connection to the Signal gateway dropped. Trying again shortly.');
  });
}

async function step(): Promise<void> {
  if (!isSignalOn()) {
    cancelRetry();
    disconnect();
    return setState('off', 'Signal is switched off.');
  }
  if (socket) {
    const now = Date.now();
    const quiet = connectedAt !== 0 && now - lastHeardAt > timings.idleMs;
    if (openedWith === settingsNow() && !quiet) {
      if (connectedAt === 0 || now - connectedAt < timings.renewMs) return;
      const since = listeningSince;
      disconnect();
      listeningSince = since;
    } else {
      disconnect();
      setState('connecting', 'Connecting to Signal again…');
    }
  }
  if (state === 'off') setState('connecting', 'Looking for the Signal gateway…');
  if (!retryTimer) await connect();
}

let busy = false;
let again = false;

/** One pass at a time: two at once could each open a socket and leave one behind. */
async function reconcile(): Promise<void> {
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  try {
    await step();
  } finally {
    busy = false;
    if (again) {
      again = false;
      kick();
    }
  }
}

function kick(): void {
  // The kind of error only: its message can quote an address with the masjid's number in it.
  void reconcile().catch((err) => log.warn(`Signal: a connection check failed (${(err as Error).name}).`));
}

/** Look again now: called after every change in Settings. */
export function reconcileSignal(): void {
  if (!handler) return;
  cancelRetry();
  attempt = 0;
  checked = null;
  kick();
}

export function startSignal(onCommand: CommandHandler): void {
  if (handler) return;
  handler = onCommand;
  setInterval(kick, timings.tickMs).unref?.();
  kick();
}

// ── reading a message ────────────────────────────────────────────────────────────

/** Anything else an envelope can carry: what the masjid's own phone did, edits, receipts. */
const OTHER_ENVELOPES = ['syncMessage', 'editMessage', 'storyMessage', 'callMessage', 'receiptMessage', 'typingMessage'];
/** What makes a "data message" something other than a person writing to us. */
const NOT_WRITING = [
  'isExpirationUpdate', 'viewOnce', 'groupCallUpdate', 'isEndSession', 'isProfileKeyUpdate', 'reaction', 'payment',
  'remoteDelete', 'pollCreate', 'pollVote', 'pollTerminate', 'storyContext', 'pinMessage', 'unpinMessage', 'adminDelete',
];
/** The name of a file at the gateway. It came from outside, so it is held to this. */
const FILE_ID_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/;

const has = (v: unknown) => v !== undefined && v !== null && v !== false;
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
const filesIn = (message: unknown) => rows(obj(message).attachments);
/** Every file the gateway has stored for a message, the small pictures included. */
const storedFor = (message: unknown): Record<string, unknown>[] => [
  ...filesIn(message),
  ...rows(obj(message).previews).map((p) => obj(p.image)),
  ...rows(obj(obj(message).quote).attachments).map((q) => obj(q.thumbnail)),
];

/** An envelope as the gate reads it, or null when nobody wrote us anything. The sender is
 *  the account id and nothing else: a phone number is optional on Signal, and can change. */
function readEnvelope(env: Record<string, unknown>, mine: Account, left: Set<string>): InboundMessage | null {
  const data = obj(env.dataMessage);
  if (!has(env.dataMessage) || OTHER_ENVELOPES.some((k) => has(env[k])) || NOT_WRITING.some((k) => has(data[k]))) return null;
  const from = canonicalSenderId('signal', env.sourceUuid);
  if (!from || from === mine.aci || env.sourceNumber === mine.id) return null;

  const text = typeof data.message === 'string' ? data.message : '';
  const files = filesIn(data);
  const [only] = files;
  const fileId = String(only?.id ?? '');
  const isVoice = !text.trim() && files.length === 1 && only!.isVoiceNote === true && FILE_ID_RE.test(fileId);
  if (!text.trim() && !isVoice) return null;

  const isDirect = !has(data.groupInfo);
  const stamp = Number.isSafeInteger(data.timestamp) ? data.timestamp : env.timestamp;
  const writtenAt = Number.isSafeInteger(stamp) ? (stamp as number) : null;
  // How old it is goes by Signal's own clock when it says: a phone that is a few minutes
  // slow would otherwise be ignored for ever.
  const received = env.serverReceivedTimestamp;
  const timestampMs = Number.isSafeInteger(received) && (received as number) > 0 ? (received as number) : writtenAt;
  return {
    channel: 'signal',
    id: writtenAt === null ? '' : `${from}:${writtenAt}`,
    chatId: isDirect ? from : 'group',
    authorId: from,
    senderId: from,
    fromMe: false,
    isDirect,
    timestampMs,
    body: text,
    type: 'text',
    hasMedia: (files.length > 0 && !isVoice) || has(data.sticker) || (Array.isArray(data.contacts) && data.contacts.length > 0),
    shape: isDirect ? 'dm' : 'group',
    senderJid: null,
    voice: isVoice
      ? {
          mimeType: typeof only!.contentType === 'string' ? only!.contentType : '',
          bytes: Number.isSafeInteger(only!.size) ? (only!.size as number) : null,
          seconds: null,
          fetch: async (maxBytes) => {
            try {
              const r = await call('GET', `/v1/attachments/${encodeURIComponent(fileId)}`, {
                timeoutMs: DOWNLOAD_TIMEOUT_MS,
                maxBytes,
              });
              if (r.status !== 200) throw new Error('The voice note could not be downloaded, or is too large.');
              return r.body;
            } finally {
              // Not kept a moment longer than it takes to read it.
              left.delete(fileId);
              discard([fileId]);
            }
          },
        }
      : undefined,
  };
}

async function onFrame(raw: string, mine: Account): Promise<void> {
  let frame: Record<string, unknown>;
  try {
    frame = obj(JSON.parse(raw));
  } catch {
    return;
  }
  // A gateway can hold more than one account.
  if (frame.account !== mine.id || !handler) return;
  const env = obj(frame.envelope);

  if (obj(frame.exception).type === 'UntrustedIdentityException' && authoriseSender(String(env.sourceUuid ?? ''), 'signal')) {
    // signal-cli refuses a message from an account whose key has changed: a new phone, or
    // somebody who has taken over the number. Nothing arrives to answer, so say it here.
    setState(
      'connected',
      'Listening, but somebody on your list has set Signal up again on a new phone, so their messages are not trusted. If it is really them, unlink Signal here and link it again.',
    );
    return;
  }

  // The gateway has downloaded every attachment already and never deletes one, so whatever
  // is not used goes, whoever sent it: a stranger's photos would otherwise fill the disk.
  const carriers = [env.dataMessage, obj(env.editMessage).dataMessage, obj(env.syncMessage).sentMessage];
  const left = new Set(carriers.flatMap(storedFor).map((f) => String(f.id ?? '')).filter((id) => FILE_ID_RE.test(id)));
  const msg = readEnvelope(env, mine, left);
  if (msg) await receiveMessage(msg, { now: Date.now(), connectedAt: listeningSince }, handler);
  discard(left);
}

const MAX_TO_DELETE = 200;
const toDelete: string[] = [];
let deleting = false;

/** Delete files at the gateway, one at a time. shortcut: best effort, and dropped past 200
 *  waiting; the gateway's own hourly sweep (docs/SIGNAL_GATEWAY.md) is what guarantees it. */
function discard(ids: Iterable<string>): void {
  for (const id of ids) if (toDelete.length < MAX_TO_DELETE) toDelete.push(id);
  if (deleting) return;
  deleting = true;
  void (async () => {
    try {
      for (let id = toDelete.shift(); id !== undefined; id = toDelete.shift()) {
        await call('DELETE', `/v1/attachments/${encodeURIComponent(id)}`);
      }
    } catch {
      /* the sweep has it */
    } finally {
      deleting = false;
    }
  })();
}

// ── linking ──────────────────────────────────────────────────────────────────────

/** The accounts the gateway had before the code was shown: a new one is the masjid's. */
let linking: { before: Set<string>; until: number } | null = null;

/** Delete this server's own copy of an account. The phone is not told: only its owner can
 *  remove a linked device from it. */
async function deleteAccountData(id: string): Promise<boolean> {
  const r = await call('DELETE', `/v1/devices/${encodeURIComponent(id)}/local-data`, { body: { ignore_registered: true } });
  return worked(r.status);
}

/** Ask Signal for a code to scan. Until it is used or expires, whoever has `uri` can link
 *  this server to their account, so it goes to the admin's screen and nowhere else. */
export async function startSignalLink(): Promise<{ uri: string }> {
  // The last code may have just been scanned. Taken for a leftover, that account would be
  // deleted below; at a gateway elsewhere it would never be recognised again.
  if (linking) await linkState();
  const { account, baseUrl } = getSignalConfig();
  if (account) throw new Error('Signal is already linked. Unlink it first, then link it again.');
  const found = await gateway(true);
  if (!found.gw) throw new Error(found.detail);
  const accounts = await listAccounts();
  if (!accounts) throw new Error("The Signal gateway didn't answer. Please try again in a minute.");
  const before = new Set<string>();
  for (const { id } of accounts) {
    // Left behind by an unlink the gateway missed: linking the same phone again would fail
    // without a word. Only at our own app; a gateway elsewhere may hold somebody else's.
    if (baseUrl || !(await deleteAccountData(id))) before.add(id);
  }
  const r = await call('GET', `/v1/qrcodelink/raw?device_name=${DEVICE_NAME}`, { timeoutMs: SEND_TIMEOUT_MS });
  const uri = r.status === 200 ? obj(parse(r.body)).device_link_uri : null;
  if (typeof uri !== 'string' || !/^sgnl:\/\/linkdevice\?[\x21-\x7e]{1,1000}$/.test(uri)) {
    throw new Error("Signal didn't give us a code to scan. Please try again in a minute.");
  }
  linking = { before, until: Date.now() + LINK_WAIT_MS };
  return { uri };
}

/** Has the phone been linked yet? Records the account when it appears. */
export async function linkState(): Promise<{ linked: boolean; account: string | null }> {
  if (linking && Date.now() > linking.until) linking = null;
  if (!linking) {
    const { account } = getSignalConfig();
    return { linked: account !== '', account: account || null };
  }
  const { before } = linking;
  const added = (await listAccounts())?.find((a) => !before.has(a.id));
  if (!added) return { linked: false, account: null };
  saveSignalConfig({ account: added.id, adopted: false });
  linking = null;
  log.info('Signal: an account was linked.');
  reconcileSignal();
  return { linked: true, account: added.id };
}

/** Forget the account, here and at the gateway unless it was there before us. `cleared:
 *  false` = the gateway could not be told, so its copy is still there. */
export async function unlinkSignal(): Promise<{ cleared: boolean }> {
  const { account, adopted } = getSignalConfig();
  const cleared = account !== '' && (adopted || (await deleteAccountData(account)));
  linking = null;
  saveSignalConfig({ account: '', adopted: false });
  reconcileSignal();
  return { cleared };
}

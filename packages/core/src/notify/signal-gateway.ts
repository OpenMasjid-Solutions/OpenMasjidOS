// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The Signal gateway client: finding the gateway, listening for commands, answering them,
 * and registering the masjid's number as an account of its own.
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
import { authoriseSender, peopleOn } from '../store/commands';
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
  | 'not-registered'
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
  if (!app) return problem('no-gateway', "The Signal app isn't installed yet.");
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
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** One request. `key: null` asks as a stranger would. */
async function ask(
  gw: { url: string; key: string | null },
  method: Method,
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
  method: Method,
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

/** Does the gateway still have the account? 'unknown' is every answer but a clear one, and
 *  even 'lost' is not certain: the list is only what signal-cli has loaded, and it skips an
 *  account when Signal could not be reached as it started, which puts itself right. So nobody
 *  is told to register again on the strength of one look. */
export async function accountHealth(): Promise<'ok' | 'lost' | 'unknown'> {
  const { account } = getSignalConfig();
  if (!account) return 'unknown';
  const accounts = await listAccounts();
  if (!accounts) return 'unknown';
  if (accounts.some((a) => a.id === account)) return 'ok';
  await askToLoad(account);
  return 'lost';
}

const receiver = (gw: SignalGateway, account: string) =>
  // `ws` follows no redirect unless it is told to.
  new WebSocket(`${gw.url.replace(/^http/, 'ws')}/v1/receive/${encodeURIComponent(account)}`, {
    headers: { authorization: `Bearer ${gw.key}` },
    maxPayload: MAX_FRAME_BYTES,
    handshakeTimeout: HTTP_TIMEOUT_MS,
  });

/** Listening for an account is what makes signal-cli try again to load one it skipped. The
 *  next look at the list says whether it worked. */
async function askToLoad(account: string): Promise<void> {
  const found = await gateway();
  if (!found.gw) return;
  const ws = receiver(found.gw, account);
  ws.on('error', () => undefined);
  ws.on('open', () => ws.close());
}

// ── sending ──────────────────────────────────────────────────────────────────────

/** Send one message to one Signal account. `error` is a short word, safe to log. */
export async function sendSignalMessage(accountId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const to = canonicalSenderId('signal', accountId);
  if (!to) return { ok: false, error: 'bad-recipient' };
  const { account } = getSignalConfig();
  if (!isSignalOn()) return { ok: false, error: 'off' };
  if (!account) return { ok: false, error: 'not-registered' };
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

/** Listed people Signal has a new key for, by account id: a new phone, or somebody who has
 *  taken over their account. Their messages are refused until an admin trusts it. In memory:
 *  after a restart, the next thing they send puts them back here. */
const newKeys = new Map<string, { account: string; since: number }>();

/** Who that is now. Somebody unlinked or removed drops out, and so does everybody once the
 *  masjid's own number is gone or is another one. */
export function untrustedPeople(): { personId: string; label: string }[] {
  const { account } = getSignalConfig();
  return peopleOn('signal')
    .filter((p) => newKeys.get(p.signalId ?? '')?.account === account)
    .map((p) => ({ personId: p.id, label: p.label }));
}

export function signalStatus(): SignalStatus {
  return {
    state,
    // Worked out here, so renewing the connection cannot wipe it.
    detail:
      state === 'connected' && untrustedPeople().length > 0
        ? 'Listening, but somebody on your list may have a new phone. Their messages are ignored until you trust it.'
        : detail,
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
  if (!account) return setState('not-registered', 'No phone number is registered with Signal yet.');
  // Listening for an account the gateway does not have is accepted, and then silent for ever.
  const accounts = await listAccounts();
  if (!accounts) return retry('waiting', "The Signal gateway didn't answer. Trying again shortly.");
  const mine = accounts.find((a) => a.id === account);
  if (!mine) {
    await askToLoad(account);
    return retry('not-registered', "The gateway doesn't have your Signal account ready. Trying again shortly.");
  }

  // Still 'connected' means this only renews the connection, which is nothing to report.
  if (state !== 'connected') setState('connecting', 'Connecting to Signal…');
  const ws = receiver(found.gw, account);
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

/** Anything else an envelope can carry: what the account itself sent, edits, receipts. */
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

  // signal-cli refuses a message from an account whose key has changed. Nothing arrives to
  // answer, so Settings says it. A stranger's is nobody's business.
  const signalId = canonicalSenderId('signal', env.sourceUuid);
  if (signalId && obj(frame.exception).type === 'UntrustedIdentityException' && authoriseSender(signalId, 'signal')) {
    if (!newKeys.has(signalId)) log.info('Signal: somebody on the list has a new key, so their messages are ignored until an admin trusts it.');
    newKeys.set(signalId, { account: mine.id, since: Date.now() });
    return;
  }

  // The gateway has downloaded every attachment already and never deletes one, so whatever
  // is not used goes, whoever sent it: a stranger's photos would otherwise fill the disk.
  const carriers = [env.dataMessage, obj(env.editMessage).dataMessage, obj(env.syncMessage).sentMessage];
  const left = new Set(carriers.flatMap(storedFor).map((f) => String(f.id ?? '')).filter((id) => FILE_ID_RE.test(id)));
  const msg = readEnvelope(env, mine, left);
  // Signal let it through, so their key is trusted, wherever that was done.
  if (msg?.senderId) newKeys.delete(msg.senderId);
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

// ── registering the number ───────────────────────────────────────────────────────
//
// The captcha, the code, the PIN and the number are never logged, and the PIN is never
// stored. Nor are the gateway's own words shown or logged: they can quote the request.

/** Signal is slow to answer these, and asked twice it counts two tries. */
const REGISTER_TIMEOUT_MS = 60_000;

/** The number a code has been asked for. In memory: after a restart a new code is asked for. */
let pending: string | null = null;
export const pendingNumber = (): string | null => pending;
/** Start again with another number. */
export function cancelRegistration(): void {
  pending = null;
}

const NO_ANSWER = "The Signal gateway didn't answer. Please try again in a minute.";
/** Why nothing came back that Signal said, or null when it did answer. */
function notAsked(r: Answer & { problem?: GatewayProblem }): string | null {
  if (r.problem) return r.problem.detail;
  if (r.timedOut) return 'Signal took too long to answer. Please try again in a minute.';
  if (r.status === 0) return NO_ANSWER;
  if (refused(r.status)) return "The Signal gateway didn't accept the key.";
  return r.status === 404 ? "This Signal gateway can't do that. It may need an update." : null;
}
const said = (r: Answer): string => {
  const { error } = obj(parse(r.body));
  return typeof error === 'string' ? error : '';
};
const TOO_MANY = 'Signal has had too many tries for this number. Please wait a few hours, then try again.';

function whyNoCode(r: Answer, voice: boolean): string {
  const why = said(r);
  if (/invalid captcha/i.test(why)) return "Signal didn't accept that captcha link. Each one works once, and only for a few minutes. Please get a new one.";
  if (/rate limit/i.test(why)) return TOO_MANY;
  if (/captcha required/i.test(why)) return 'Signal wants another captcha. Please get a new link and try again.';
  if (/use_voice|InvalidTransport|SMS verification/i.test(why)) {
    return voice
      ? 'Signal wants to try a text message first. Ask for one, wait a minute, then ask for a call.'
      : "Signal couldn't send a text message to that number. Wait a minute, then choose a voice call.";
  }
  return "Signal wouldn't send a code to that number. Check it is right, and try again in a few minutes.";
}

function whyNotVerified(r: Answer): string {
  const why = said(r);
  if (/pin data has been deleted/i.test(why)) return 'This number is locked with a PIN that Signal no longer keeps. The lock ends after a week without use. Try again then.';
  if (/locked with a pin/i.test(why)) return 'This number was locked with a PIN before. Type that one as the existing PIN and try again. If nobody knows it, the lock ends after a week without use.';
  if (/invalid pin/i.test(why)) {
    const tries = /tries remaining: (\d+)/i.exec(why)?.[1];
    return `That is not the PIN this number was locked with.${tries ? ` Tries left: ${tries}.` : ''}`;
  }
  if (/rate limit/i.test(why)) return TOO_MANY;
  if (/no registration verification session/i.test(why)) return 'That code has run out. Please ask for a new one.';
  return "That code wasn't accepted. Check it, or ask for a new one.";
}

const at = (what: string, number: string) => `/v1/${what}/${encodeURIComponent(number)}`;
const isListed = async (number: string) => (await listAccounts())?.some((a) => a.id === number) === true;

function useAccount(number: string, adopted: boolean): void {
  saveSignalConfig({ account: number, displayName: '', adopted });
  pending = null;
  newKeys.clear();
  log.info('Signal: a number is registered.');
  reconcileSignal();
}

/** Ask Signal to send a code to `number` (+E.164), or start using it at once when the
 *  gateway already has it. */
export async function startRegistration(number: string, captcha: string, voice: boolean): Promise<{ registered: boolean }> {
  if (getSignalConfig().account) throw new Error('A number is already registered. Unregister it first.');
  const found = await gateway(true);
  if (!found.gw) throw new Error(found.detail);
  const accounts = await listAccounts();
  if (!accounts) throw new Error(NO_ANSWER);
  if (accounts.some((a) => a.id === number)) {
    // At a gateway elsewhere, something else may be using it.
    useAccount(number, getSignalConfig().baseUrl !== '');
    return { registered: true };
  }
  const r = await call('POST', at('register', number), { body: { captcha, use_voice: voice }, timeoutMs: REGISTER_TIMEOUT_MS });
  if (!worked(r.status)) throw new Error(notAsked(r) ?? whyNoCode(r, voice));
  // Signal takes back a number this gateway registered before without sending a code.
  if (await isListed(number)) {
    useAccount(number, false);
    return { registered: true };
  }
  pending = number;
  return { registered: false };
}

export interface FinishRegistration {
  code: string;
  /** The one the number was locked with before, if it was. */
  existingPin?: string;
  pin: string;
  name: string;
}

/** Prove the number with its code, then lock it and name it. Once the code is accepted the
 *  number IS registered, so what fails after that is reported and never undoes it. */
export async function finishRegistration({ code, existingPin, pin, name }: FinishRegistration): Promise<{ pinSet: boolean; nameSet: boolean }> {
  const number = pending;
  if (!number) throw new Error('Please ask for a new code first.');
  const r = await call('POST', `${at('register', number)}/verify/${encodeURIComponent(code)}`, {
    body: existingPin ? { pin: existingPin } : {},
    timeoutMs: REGISTER_TIMEOUT_MS,
  });
  // An answer that got lost on the way back is not a wrong code.
  if (!worked(r.status) && !(await isListed(number))) throw new Error(notAsked(r) ?? whyNotVerified(r));
  useAccount(number, false);
  const ok = (p: Promise<void>) => p.then(() => true, () => false);
  return { pinSet: await ok(setSignalPin(pin)), nameSet: await ok(setSignalName(name)) };
}

const registered = (): string => {
  const { account } = getSignalConfig();
  if (!account) throw new Error('Register a phone number first.');
  return account;
};

/** The PIN that stops somebody else registering the number. */
export async function setSignalPin(pin: string): Promise<void> {
  const r = await call('POST', `${at('accounts', registered())}/pin`, { body: { pin }, timeoutMs: SEND_TIMEOUT_MS });
  if (!worked(r.status)) throw new Error(notAsked(r) ?? "Signal didn't accept that PIN. Please try again in a minute.");
}

/** The name people see beside the masjid's messages. */
export async function setSignalName(name: string): Promise<void> {
  const r = await call('PUT', at('profiles', registered()), { body: { name }, timeoutMs: SEND_TIMEOUT_MS });
  if (!worked(r.status)) throw new Error(notAsked(r) ?? "Signal didn't accept that name. Please try again in a minute.");
  saveSignalConfig({ displayName: name });
}

/**
 * Take the number off Signal, delete the gateway's copy of the account, and forget it here.
 * An account that was at the masjid's own gateway before us is only forgotten.
 *
 * The account's keys are only at the gateway, so while it has the account they are kept
 * unless Signal agreed. `force` is for removing Signal altogether, where they go with the
 * app. `cleared: false` = something may be left at Signal or at the gateway.
 */
export async function unregisterSignal({ force = false } = {}): Promise<{ cleared: boolean }> {
  const { account, adopted } = getSignalConfig();
  let cleared = true;
  if (account && !adopted) {
    const r = await call('POST', at('unregister', account), { timeoutMs: REGISTER_TIMEOUT_MS });
    const accounts = worked(r.status) || force ? [] : await listAccounts();
    if (!accounts || accounts.some((a) => a.id === account)) {
      throw new Error(`${notAsked(r) ?? "Signal didn't confirm that the number was unregistered. Please try again in a minute."} Nothing was changed.`);
    }
    const gone = await call('DELETE', `${at('devices', account)}/local-data`, { body: { ignore_registered: true } });
    cleared = worked(r.status) && worked(gone.status);
  }
  pending = null;
  newKeys.clear();
  saveSignalConfig({ account: '', displayName: '', adopted: false });
  reconcileSignal();
  return { cleared };
}

// ── somebody's new phone ─────────────────────────────────────────────────────────
//
// A safety number says who talks to whom, so it is never logged.

/**
 * The safety number of the key Signal is refusing: 60 digits in groups of five, as the Signal
 * app shows it, or null when the gateway has the key but no number for it.
 *
 * There must BE a refused key. signal-cli fetches the new one a moment after it refuses a
 * message, and until then it still has the old key, which is trusted: trusting "whatever is
 * there" would then say it worked and change nothing.
 */
export async function newSafetyNumber(signalId: string): Promise<string | null> {
  const r = await call('GET', at('identities', registered()), { timeoutMs: SEND_TIMEOUT_MS, maxBytes: MAX_FRAME_BYTES });
  const known = r.status === 200 ? parse(r.body) : null;
  if (!Array.isArray(known)) throw new Error(notAsked(r) ?? NO_ANSWER);
  const key = rows(known).find((k) => k.status === 'UNTRUSTED' && canonicalSenderId('signal', k.uuid) === signalId);
  if (!key) throw new Error("Signal doesn't have their new key yet. Ask them to send any message, then try again in a minute.");
  const digits = String(key.safety_number ?? '').replace(/\s/g, '');
  return /^\d{60}$/.test(digits) ? digits.match(/\d{5}/g)!.join(' ') : null;
}

/** Trust the new key of one person. `shown` is what the admin was shown to compare, and only
 *  that key is trusted: signal-cli checks the number against the key it has. */
export async function trustNewPhone(signalId: string, shown: string | null): Promise<void> {
  const startedAt = Date.now();
  const number = await newSafetyNumber(signalId);
  if (number !== shown) throw new Error('Their safety number is not the one you were shown. Close this and press "Trust new phone" again.');
  const r = await call('PUT', `${at('identities', registered())}/trust/${encodeURIComponent(signalId)}`, {
    body: number ? { verified_safety_number: number } : { trust_all_known_keys: true },
    timeoutMs: SEND_TIMEOUT_MS,
  });
  if (!worked(r.status)) throw new Error(notAsked(r) ?? "Signal didn't accept that. Please try again in a minute.");
  // Refused again since we asked: that may be yet another key.
  if ((newKeys.get(signalId)?.since ?? 0) <= startedAt) newKeys.delete(signalId);
  log.info("Signal: an admin trusted somebody's new key.");
}

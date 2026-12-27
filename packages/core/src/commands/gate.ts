// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Everything an inbound message must survive before any command is considered.
 *
 * This is the security boundary for a channel that can stop and update a masjid's
 * apps, on a daemon running as root with the Docker socket, authenticated by nothing
 * stronger than possession of a phone or a chat account. Order matters and is asserted in
 * the tests. WhatsApp, Discord and Signal all pass through here and nowhere else.
 *
 * Pure: `now` and the connection time are injected, nothing here does I/O beyond
 * reading the (already in-memory) config, so every rule below is unit-testable.
 */
import crypto from 'node:crypto';
import { authoriseSender, areCommandsEnabled, getCommandPrefix, type CommandPerson } from '../store/commands';
import { plainEnglishOn, voiceNotesOn } from '../ai/models';
import { senderKey } from './channels';
import { normaliseInbound } from './normalise';
import { awaitingReply, shouldNoticeThrottle, takeToken, touch } from './conversation';
import { matchPairing } from './pairing';
import { tidyBody } from './parse';
import type { InboundMessage } from './types';

/** Backlog replays land in the moments after a socket comes up. Nobody types a
 *  command in the same three seconds, so this costs a real admin nothing. */
export const REPLAY_QUIET_MS = 3_000;
/** A reconnect after a six-hour outage must not run this morning's `!os restart`. */
export const MAX_AGE_MS = 120_000;
/** Future-dating is clock skew or forgery; a little slack for the former. */
const FUTURE_SKEW_MS = 60_000;
const MAX_BODY_CHARS = 512;
const DEDUPE_MAX = 512;
const DEDUPE_TTL_MS = 10 * 60_000;
/** Types we will read as text. Absent is allowed — many gateways omit it entirely. */
const TEXT_TYPES = new Set(['chat', 'text', 'extendedtext', 'extendedtextmessage', 'conversation']);

/**
 * Why a message was discarded.
 *
 * Two of these carry the chat's address SHAPE in brackets — `not-direct(lid)`,
 * `no-sender-number(lid)`. The bare words were ambiguous on a real install: they said
 * a message had been rejected without saying whether the problem was the chat, the
 * address space, or a missing identity, and those have three different fixes. The
 * shape is the domain half of a JID; it is never a number.
 */
export type DropReason =
  | 'commands-off'
  | 'unparseable'
  | 'from-me'
  | 'not-direct'
  | `not-direct(${string})`
  | `no-sender-number(${string})`
  | 'not-text'
  | 'empty'
  | 'too-long'
  | 'replay-window'
  | 'stale'
  | 'future'
  | 'pairing-code'
  | 'unknown-sender'
  | 'no-grants'
  | 'duplicate'
  | 'no-prefix'
  | 'rate-limited';

export type GateOutcome =
  | { pass: true; person: CommandPerson; msg: InboundMessage; senderId: string }
  /**
   * `notice` is set ONLY for 'rate-limited', and `code` ONLY for 'pairing-code' — the two
   * drops that may answer. Both carry `msg`, so the answer goes back the way it came.
   * `prefixed` is set ONLY for 'unknown-sender', and says the ignored message
   * actually began with the command prefix. The whitelist still drops it before
   * anything else is evaluated; this only tells the caller whether the attempt was
   * deliberate enough to be worth a log line.
   */
  | {
      pass: false;
      drop: DropReason;
      notice?: boolean;
      keys?: string[];
      senderId?: string;
      prefixed?: boolean;
      code?: string;
      msg?: InboundMessage;
    };

export interface GateContext {
  now: number;
  /** When the current socket connected, for the replay quiet window. */
  connectedAt: number;
}

// ── duplicate suppression ────────────────────────────────────────────────────────
// At-least-once delivery, a reconnect replay, and a gateway that emits both `message`
// and `message_create` all mean the same command can arrive twice. Deliberately
// AFTER the whitelist check: if a stranger's flood could fill this, it would evict
// the very entries that stop a real command running twice.
const seen = new Map<string, number>();

function isDuplicate(key: string, now: number): boolean {
  for (const [k, t] of seen) if (now - t > DEDUPE_TTL_MS) seen.delete(k);
  if (seen.has(key)) return true;
  if (seen.size >= DEDUPE_MAX) {
    const oldest = [...seen.entries()].sort((a, b) => a[1] - b[1])[0];
    if (oldest) seen.delete(oldest[0]);
  }
  seen.set(key, now);
  return false;
}

export function __resetGateForTests(): void {
  seen.clear();
}

export function gate(args: unknown[], ctx: GateContext): GateOutcome {
  // 1. Re-read the master switch per message: turning it off must stop execution NOW,
  //    not at the next supervisor tick.
  if (!areCommandsEnabled()) return { pass: false, drop: 'commands-off' };

  // 2. A message we cannot read cannot be authorised.
  const parsed = normaliseInbound(args);
  if (!parsed.ok) return { pass: false, drop: 'unparseable', keys: parsed.keys };
  return gateMessage(parsed.msg, ctx);
}

/**
 * The checks, against an already-normalised message.
 *
 * Split out so a caller can enrich the message first — specifically, resolve a `@lid`
 * sender to a phone number over the gateway's REST lookup, which is async while this
 * is not. It must happen BEFORE the gate rather than as a retry: steps 11 and 13 have
 * side effects (the duplicate LRU, the rate-limit bucket), so running the gate twice
 * for one message would double-count both.
 */
export function gateMessage(msg: InboundMessage, ctx: GateContext): GateOutcome {
  if (!areCommandsEnabled(msg.channel)) return { pass: false, drop: 'commands-off' };

  // 3. Our own sends echo back; a reply containing a command would loop forever.
  if (msg.fromMe) return { pass: false, drop: 'from-me' };

  // 4. One-to-one only. A command in a group would hand the restart button to every
  //    member of a 200-person announcement group.
  if (!msg.isDirect) return { pass: false, drop: `not-direct(${msg.shape})` as DropReason };

  // 4b. Direct, but we cannot say WHO from. A `@lid` privacy id carries no phone
  //     number, so unless the gateway resolves it (RESOLVE_LID_TO_PHONE) there is no
  //     identity to check against the list — and an unidentifiable sender must never
  //     be authorised. Reported separately from 'not-direct' because the fix is
  //     completely different: this one is a gateway setting, not a wrong chat.
  const senderId = msg.senderId;
  if (!senderId) return { pass: false, drop: `no-sender-number(${msg.shape})` as DropReason };

  // 5. Text only. An image caption is a plausible place to hide `!os stop x`. The one
  //    exception is a voice note while the admin has voice notes switched on, and it still
  //    has every check below ahead of it: nothing is fetched until all of them have passed.
  const voice = msg.voice !== undefined && voiceNotesOn();
  if (!voice) {
    if (msg.hasMedia || msg.voice) return { pass: false, drop: 'not-text' };
    if (msg.type && !TEXT_TYPES.has(msg.type.toLowerCase().replace(/[^a-z]/g, ''))) {
      return { pass: false, drop: 'not-text' };
    }
  }

  // The parser's own tidy: String.trim keeps a leading zero-width space, which would
  // hide the prefix from the steps below while the parser still saw a command.
  const body = tidyBody(msg.body);
  if (!body && !voice) return { pass: false, drop: 'empty' };
  if (body.length > MAX_BODY_CHARS) return { pass: false, drop: 'too-long', senderId };

  // 7. The replay quiet window.
  if (ctx.now - ctx.connectedAt < REPLAY_QUIET_MS) return { pass: false, drop: 'replay-window' };

  // 8. Age. A timestamp-less message is only trusted once the socket has been up
  //    longer than the staleness window — past that point, no backlog can be arriving.
  if (msg.timestampMs != null) {
    if (msg.timestampMs > ctx.now + FUTURE_SKEW_MS) return { pass: false, drop: 'future' };
    if (ctx.now - msg.timestampMs > MAX_AGE_MS) return { pass: false, drop: 'stale' };
  } else if (ctx.now - ctx.connectedAt < MAX_AGE_MS) {
    return { pass: false, drop: 'stale' };
  }

  // Two people can only collide here within one channel: the id AND the channel are the key.
  const who = senderKey(msg.channel, senderId);
  // Without an id we key on the content so a redelivery still collides.
  const key = msg.id
    ? `${msg.channel}:id:${msg.id}`
    : `${msg.channel}:h:${crypto.createHash('sha256').update(`${msg.chatId}|${msg.timestampMs ?? 0}|${body}`).digest('hex').slice(0, 32)}`;

  // 8b. A one-time code from Settings, which is how somebody NOT on the list yet links an
  //     account. Compared only while a code is open for this channel, and only an exact,
  //     live one gets past here; every other text goes on to the whitelist as before. Never
  //     from a channel other people are in, where any of them could have been first to use it.
  const pairing = voice || msg.shared ? null : matchPairing(msg.channel, body, ctx.now);
  if (pairing) {
    if (isDuplicate(key, ctx.now)) return { pass: false, drop: 'duplicate', senderId };
    return { pass: false, drop: 'pairing-code', senderId, code: pairing.code, msg };
  }

  // 9/10. THE authorisation check. A non-whitelisted sender gets SILENCE: a reply
  //       confirms to a stranger that this number runs a masjid's server, spends the
  //       budget fee reminders need, and replying to unknown numbers is the strongest
  //       spam signal this account can emit. The caller logs it only if it looked like
  //       a deliberate command attempt.
  const person = authoriseSender(senderId, msg.channel);
  if (!person) {
    return {
      pass: false,
      drop: 'unknown-sender',
      senderId,
      // Read, not acted on: the drop above already happened. Ordinary conversation
      // from a stranger stays completely silent; a deliberate `!` attempt is the
      // one an admin should hear about.
      prefixed: body.startsWith(getCommandPrefix()),
    };
  }
  // 10b. On the list with nothing granted: there is nothing they may run, so the same
  //      silence, counted under its own reason so the diagnostics can tell them apart.
  if (person.scopes.length === 0) return { pass: false, drop: 'no-grants' };

  // 11. Duplicate suppression, recorded before execution and kept regardless of outcome.
  if (isDuplicate(key, ctx.now)) return { pass: false, drop: 'duplicate', senderId };

  touch(who, ctx.now);

  // 12. The prefix. MUST come before the rate limiter: otherwise an admin having an
  //     ordinary conversation with the masjid's number drains their own bucket and is
  //     then told "too many commands". With the assistant off, chat is not metered at all.
  //     It is waived only where a message cannot be ordinary conversation, or where the
  //     admin asked for plain words to be read:
  //       - the platform has just asked this person something — an app mid-question, or a
  //         confirmation it is holding — so their next message is an answer;
  //       - it was sent to a bot (`addressed`), which nobody chats to by accident;
  //       - the assistant is on (off by default), for a listed person's text or voice note.
  //         What it makes of an ordinary message is nothing, and nothing is said back.
  const deliberate = body.startsWith(getCommandPrefix()) || msg.addressed === true || voice || awaitingReply(who, ctx.now);
  if (!deliberate && !plainEnglishOn()) return { pass: false, drop: 'no-prefix', senderId };

  // 13. Per-sender rate limit. What may only be conversation has its own allowance: it
  //     bounds the assistant's work, and never leaves an exact command refused.
  if (!takeToken(who, ctx.now, deliberate ? 'commands' : 'chat')) {
    return {
      pass: false,
      drop: 'rate-limited',
      senderId,
      // May answer: the sender IS authorised, and silence here reads as the feature being
      // broken. Not for a message that may only have been conversation.
      notice: deliberate && shouldNoticeThrottle(who, ctx.now),
      msg,
    };
  }

  return { pass: true, person, msg: { ...msg, body }, senderId };
}

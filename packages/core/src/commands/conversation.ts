// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Per-sender state: the menu they were shown, the app list they were shown, a pending
 * confirmation, and their inbound rate-limit bucket.
 *
 * Keyed by channel AND sender (`SenderKey`), so nothing said on one channel can answer
 * something asked on another.
 *
 * One map, one eviction policy, one place to clear — because every one of these has
 * to die the moment a person's access is removed, and three separate stores would
 * eventually forget one.
 *
 * Swept on every inbound message rather than on a timer. The list is at most 64
 * people, so the sweep is free, and there is no interval to leak or forget to unref.
 */
import crypto from 'node:crypto';
import type { AppListSnapshot, CommandEntry, MenuSnapshot } from './types';
import type { SenderKey } from './channels';
import { MENU_TTL_MS } from './parse';

/** Deliberately much shorter than the menu TTL: this is the window in which a risky
 *  action actually fires. Ninety seconds is ample to read a prompt and type a code. */
export const CONFIRM_TTL_MS = 90_000;
/** How long "they just messaged us" holds — the reply lane's structural guard. */
export const REPLY_WINDOW_MS = 15 * 60_000;
const APP_LIST_TTL_MS = MENU_TTL_MS;
const IDLE_EVICT_MS = 30 * 60_000;
const MAX_TRACKED = 64;

const BUCKET_CAP = 5;
const BUCKET_REFILL_MS = 15_000;
const THROTTLE_NOTICE_MS = 10 * 60_000;

/** An action already resolved and validated. Nothing is re-parsed on confirmation —
 *  the sender is answering THIS question, not re-issuing a command. */
export type PendingAction =
  | { kind: 'os'; command: CommandEntry; appId: string; appName: string }
  | { kind: 'app'; word: string; appLabel: string; command: CommandEntry; text?: string };

export interface PendingConfirm {
  code: string;
  /** When the prompt reached them. Null until it has: on WhatsApp it is "typed" for some
   *  seconds first, and a yes in that time is meant for somebody else. */
  askedAt: number | null;
  action: PendingAction;
  /** They typed no command for it. That prompt can turn up in the middle of a conversation
   *  with somebody else, and it asks for a YES and shows no code. */
  chosen: boolean;
}

/**
 * An app is mid-question with this sender.
 *
 * One of two things that relax the `!` prefix rule — the other is a live pending
 * confirmation — and deliberately the narrowest relaxation that works: the platform
 * has just asked something on the app's behalf, so the next message is unambiguously
 * an answer. A prefix is only needed where a
 * message could be either a command or ordinary conversation, and here it cannot.
 *
 * Bounded three ways, because a session that outlives the exchange is exactly how
 * ordinary chat starts getting read as input: idle timeout, absolute lifetime, and a
 * turn cap. Any of them expiring closes it silently — the sender is back to needing
 * a prefix, which is the safe state.
 */
export interface AppSession {
  /** The namespace word — the app id. Re-authorised on every turn. */
  word: string;
  appLabel: string;
  commandId: string;
  /** Opaque to us; the app's own handle on the conversation it is running. */
  token: string;
  turns: number;
  openedAt: number;
  lastAt: number;
}

/** Idle. Short: an abandoned exchange must stop capturing conversation quickly. */
export const SESSION_IDLE_MS = 3 * 60_000;
/** Absolute, however chatty. */
const SESSION_MAX_MS = 15 * 60_000;
/** A question-and-answer flow, not an interface. */
const SESSION_MAX_TURNS = 12;

interface Entry {
  menu: MenuSnapshot | null;
  apps: AppListSnapshot | null;
  pending: PendingConfirm | null;
  session: AppSession | null;
  /** What they had said when the assistant asked them to be clearer. */
  asked: { text: string; at: number } | null;
  lastInboundAt: number;
  /** Which message was their latest, so slow work can tell that a newer one has arrived. */
  turn: number;
  commands: Bucket;
  chat: Bucket;
  throttledAt: number;
}

interface Bucket {
  tokens: number;
  at: number;
}

const state = new Map<SenderKey, Entry>();
/** Numbers every message, and never starts again: `state` is cleared whenever the list of
 *  people changes, and a turn that began at 1 again could match an older message's. */
let turns = 0;

function fresh(now: number): Entry {
  return {
    menu: null,
    apps: null,
    pending: null,
    session: null,
    asked: null,
    lastInboundAt: now,
    turn: 0,
    commands: { tokens: BUCKET_CAP, at: now },
    chat: { tokens: BUCKET_CAP, at: now },
    throttledAt: 0,
  };
}

function sweep(now: number): void {
  for (const [k, e] of state) if (now - e.lastInboundAt > IDLE_EVICT_MS) state.delete(k);
  if (state.size <= MAX_TRACKED) return;
  const oldest = [...state.entries()].sort((a, b) => a[1].lastInboundAt - b[1].lastInboundAt);
  for (const [k] of oldest.slice(0, state.size - MAX_TRACKED)) state.delete(k);
}

function entry(who: SenderKey, now: number): Entry {
  let e = state.get(who);
  if (!e) {
    e = fresh(now);
    state.set(who, e);
  }
  return e;
}

/** Record that this authorised sender just messaged us, and sweep.
 *  Insert BEFORE sweeping, or the cap is always overshot by the new entry — and the
 *  entry just touched is the newest, so it is never the one evicted. */
export function touch(who: SenderKey, now: number): void {
  const e = entry(who, now);
  e.lastInboundAt = now;
  e.turn = ++turns;
  sweep(now);
}

/** Which of their messages is the latest; 0 when nothing is remembered about them. The
 *  assistant can take a minute, and an answer to an older message must not replace what
 *  they have asked since. */
export function turnOf(who: SenderKey): number {
  return state.get(who)?.turn ?? 0;
}

/** The reply lane's guard: we only ever reply to someone who just messaged us, so a
 *  bug that passed the wrong sender still cannot message a stranger. */
export function recentlyInbound(who: SenderKey, now: number): boolean {
  const e = state.get(who);
  return Boolean(e && now - e.lastInboundAt <= REPLY_WINDOW_MS);
}

// ── inbound rate limiting ────────────────────────────────────────────────────────

/** Spend a token. False means "too many commands", not "not allowed". `chat` is for a
 *  message only the assistant might make something of: it has an allowance of its own, so
 *  conversation never uses up what an exact command needs. */
export function takeToken(who: SenderKey, now: number, of: 'commands' | 'chat' = 'commands'): boolean {
  const b = entry(who, now)[of];
  const refill = Math.floor((now - b.at) / BUCKET_REFILL_MS);
  if (refill > 0) {
    b.tokens = Math.min(BUCKET_CAP, b.tokens + refill);
    // Keep the part of an interval already waited, or every refill would lose it.
    b.at = b.tokens === BUCKET_CAP ? now : b.at + refill * BUCKET_REFILL_MS;
  }
  if (b.tokens <= 0) return false;
  b.tokens -= 1;
  return true;
}

/** At most one "slow down" per sender per ten minutes — the notice must not itself
 *  become the flood. */
export function shouldNoticeThrottle(who: SenderKey, now: number): boolean {
  const e = entry(who, now);
  if (now - e.throttledAt < THROTTLE_NOTICE_MS) return false;
  e.throttledAt = now;
  return true;
}

// ── menus ────────────────────────────────────────────────────────────────────────

export function setMenu(who: SenderKey, word: string, ids: string[], now: number): void {
  entry(who, now).menu = { word, ids, at: now };
}

export function getMenu(who: SenderKey): MenuSnapshot | null {
  return state.get(who)?.menu ?? null;
}

export function setAppList(who: SenderKey, ids: string[], now: number): void {
  entry(who, now).apps = { ids, at: now };
}

/** The numbered app list, only while it is the one they are looking at. */
export function getAppList(who: SenderKey, now: number): AppListSnapshot | null {
  const a = state.get(who)?.apps;
  return a && now - a.at <= APP_LIST_TTL_MS ? a : null;
}

// ── confirmations ────────────────────────────────────────────────────────────────

/**
 * Four characters from an alphabet with no 0/O/1/I, so a code read off a phone screen
 * cannot be mistyped into a different valid one.
 *
 * Why a code at all, when the sender is already authorised: the confirmation is not
 * authentication. Its job is to stop the WRONG message executing — a typo, a stale
 * menu number, a forwarded screenshot, a second trustee answering a prompt they never
 * saw. A fixed word like "yes" gets typed reflexively; a code has to be read off that
 * specific prompt.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function makeCode(length = 4): string {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

/** Ask for confirmation. Replaces any previous pending action — two live codes is how
 *  the wrong one gets confirmed. `now` is null while the prompt is still on its way, and
 *  nothing can confirm it until `promptSent`. */
export function setPending(who: SenderKey, action: PendingAction, now: number | null, chosen = false): string {
  const code = makeCode();
  entry(who, now ?? Date.now()).pending = { code, askedAt: now, action, chosen };
  return code;
}

/** The prompt with this code has reached them — or never will (null), and is dropped. Nothing
 *  happens if something newer has taken its place meanwhile. */
export function promptSent(who: SenderKey, code: string, at: number | null): void {
  const e = state.get(who);
  if (e?.pending?.code !== code) return;
  if (at === null) e.pending = null;
  else e.pending.askedAt = at;
}

export type TakePending =
  | { ok: true; action: PendingAction }
  | { ok: false; why: 'none' | 'expired' | 'wrong-code' };

/** Consume a pending confirmation. Single-use: a correct code is spent, so a
 *  re-sent message cannot run the action twice. */
export function takePending(who: SenderKey, code: string, now: number): TakePending {
  const e = state.get(who);
  const p = e?.pending;
  if (!e || !p || p.askedAt === null) return { ok: false, why: 'none' };
  if (now - p.askedAt > CONFIRM_TTL_MS) {
    e.pending = null;
    return { ok: false, why: 'expired' };
  }
  // The assistant's prompt shows no code, so there is none to type after `!yes`.
  if (p.code !== code.toUpperCase() && !(p.chosen && !code)) return { ok: false, why: 'wrong-code' };
  e.pending = null;
  return { ok: true, action: p.action };
}

/**
 * Consume a pending confirmation answered with a plain "yes".
 *
 * Legitimate only because the platform asked THIS question moments ago and is holding
 * exactly one — the ambiguity the code guards against (a stale prompt, the wrong one
 * of two) cannot arise inside a live exchange. `!yes CODE` still works everywhere,
 * including with no exchange open, which is the only path available then.
 */
export function takeConfirmed(who: SenderKey, now: number): TakePending {
  const e = state.get(who);
  const p = e?.pending;
  if (!e || !p || p.askedAt === null) return { ok: false, why: 'none' };
  if (now - p.askedAt > CONFIRM_TTL_MS) {
    e.pending = null;
    return { ok: false, why: 'expired' };
  }
  e.pending = null;
  return { ok: true, action: p.action };
}

/**
 * Is a confirmation being held for this sender, and is it STILL LIVE?
 *
 * The TTL is load-bearing here, not just in the consumers. This used to be a bare
 * `Boolean(pending)` with no clock, while `takePending` and `takeConfirmed` both
 * expired at `CONFIRM_TTL_MS` — so an ignored prompt (which the prompt itself invites:
 * "Ignore this to cancel") left `awaitingReply` true for ever, and `gate.ts` step 12
 * reads exactly that to decide whether the `!` prefix is required. The result was that
 * after one un-answered confirmation, every ordinary message that person ever sent was
 * treated as a command attempt: it spent a rate-limit token and drew an automated
 * reply. Nothing cleared it either — `sweep` only evicts a whole entry after 30 min
 * idle, and `touch` refreshes that on every inbound, so chatting kept it alive.
 *
 * Deliberately a PURE predicate rather than expire-on-read: the gate evaluates this
 * for every bare message from an authorised sender, and a security step should not
 * mutate per-sender state as a side effect.
 */
export function hasPending(who: SenderKey, now: number): boolean {
  const p = state.get(who)?.pending;
  return Boolean(p && p.askedAt !== null && now - p.askedAt <= CONFIRM_TTL_MS);
}

/** Is what is being held something they typed no command for? */
export function pendingWasChosen(who: SenderKey): boolean {
  return state.get(who)?.pending?.chosen === true;
}

// ── app sessions ─────────────────────────────────────────────────────────────────

export function openSession(
  who: SenderKey,
  s: Omit<AppSession, 'turns' | 'openedAt' | 'lastAt'>,
  now: number,
): void {
  const e = entry(who, now);
  const existing = e.session && e.session.word === s.word ? e.session : null;
  e.session = {
    ...s,
    // Turns accumulate across the whole exchange, not per question — the cap is on
    // the conversation, and resetting it each turn would make it meaningless.
    turns: (existing?.turns ?? 0) + 1,
    openedAt: existing?.openedAt ?? now,
    lastAt: now,
  };
}

/** The live session, or null. Expiry is checked on READ so a stale one can never be
 *  used, whatever ran or did not run in the meantime. */
export function getSession(who: SenderKey, now: number): AppSession | null {
  const e = state.get(who);
  const s = e?.session;
  if (!e || !s) return null;
  if (now - s.lastAt > SESSION_IDLE_MS || now - s.openedAt > SESSION_MAX_MS || s.turns > SESSION_MAX_TURNS) {
    e.session = null;
    return null;
  }
  return s;
}

export function clearSession(who: SenderKey): void {
  const e = state.get(who);
  if (e) e.session = null;
}

/**
 * Are we waiting on this person for something?
 *
 * The single question the gate asks before enforcing the `!` prefix. True only when
 * the platform has actually asked them something — an app mid-question, or a
 * confirmation it is holding — so ordinary conversation is untouched at every other
 * moment.
 */
export function awaitingReply(who: SenderKey, now: number): boolean {
  return getSession(who, now) !== null || hasPending(who, now);
}

// ── a question from the assistant ────────────────────────────────────────────────

/** The assistant asked "which one?"; keep what they first said, for their answer. */
export function setAsked(who: SenderKey, text: string, now: number): void {
  entry(who, now).asked = { text, at: now };
}

/** What they first said, once, if they are answering soon enough. */
export function takeAsked(who: SenderKey, now: number): string | null {
  const e = state.get(who);
  const a = e?.asked;
  if (!e || !a) return null;
  e.asked = null;
  return now - a.at <= SESSION_IDLE_MS ? a.text : null;
}

/** Drop what is waiting for a YES. True when it could still have been answered: a live prompt,
 *  or one on its way to them, which must not come alive after they said to leave it. */
export function clearPending(who: SenderKey, now = Date.now()): boolean {
  const e = state.get(who);
  const p = e?.pending;
  if (!e || !p) return false;
  e.pending = null;
  return p.askedAt === null || now - p.askedAt <= CONFIRM_TTL_MS;
}

/** Everything, for a listener teardown or any change to who is allowed in. A removed
 *  person's half-answered confirmation must die with their access. */
export function resetConversations(): void {
  state.clear();
}

/** Test seam. */
export function __conversationSizeForTests(): number {
  return state.size;
}

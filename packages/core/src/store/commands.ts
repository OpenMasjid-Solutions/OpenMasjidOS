// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Who may run admin commands from a chat app, and whether each channel is on at all.
 *
 * This is the security boundary for channels that can start, stop and update a
 * masjid's apps, authenticated by nothing stronger than possession of a phone or a
 * chat account. Every default here is chosen so that the failure mode is "nothing
 * happens":
 *
 *   - `enabled` is WHATSAPP's switch (it is older than the other two). It is false until
 *     an admin turns it on, and is only ever true when the stored value is literally
 *     `true`. Discord and Signal have their own, in store/discord.ts and store/signal.ts.
 *   - One person has ONE list of permissions and up to three identities: a phone number
 *     (WhatsApp), a Discord user id, a Signal account id. An identity only ever matches
 *     on its own channel.
 *   - An empty list means NOBODY. There is no implicit grant, and in particular the
 *     admin's own phone (auth/store.ts) is NOT one — that number was collected as a
 *     destination for alerts, never as an authenticator, and auto-granting it would
 *     hand every existing masjid a live grant the instant they flicked the switch.
 *   - A person with no scopes stays on the list (Settings shows "nothing allowed yet")
 *     but may run nothing, and the gate gives them the same silence as a stranger.
 *
 * The file is written 0600 (writeJson): it is a list of the masjid's trustees and their
 * phone numbers and accounts. Deliberately separate from `whatsapp.json`, whose whole config object is
 * handed to the sender — an authorisation list has no business travelling there.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { log } from '../logger';
import { canonicalSenderId, CHANNEL_LABEL, CHAT_CHANNELS, type ChatChannel } from '../commands/channels';
import { readJson, writeJson } from '../util/json-store';
import { toDigits } from '../util/phone';
import { isDiscordOn } from './discord';
import { isSignalOn } from './signal';

const COMMANDS_PATH = path.join(CONFIG_DIR, 'commands.json');

/** What starts every command until the admin picks something else. */
export const DEFAULT_PREFIX = '!';

/** One to three punctuation marks or symbols. Never a quote or a backtick, which keyboards
 *  rewrite and chat apps turn into formatting, and nothing that cannot be seen (U+2800 is a
 *  blank that Unicode counts as a symbol). */
const PREFIX_RE = /^(?:(?![\p{Pi}\p{Pf}'"`´„‚＂＇｀\u2800])[\p{P}\p{S}]){1,3}$/u;

export function isCommandPrefix(v: unknown): v is string {
  return typeof v === 'string' && PREFIX_RE.test(v);
}

/** The namespace word for the platform's own commands. */
export const OS_SCOPE_WORD = 'os';
/** Read-only OS commands — stats, the app list, which apps have updates. */
export const OS_READ = 'os:read';
/** OS commands that change something — start, stop, restart, update one app. */
export const OS_CONTROL = 'os:control';

const APP_SCOPE_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** A grant is either one of the two OS halves, or an app id. */
export function isScopeKey(v: unknown): v is string {
  return typeof v === 'string' && (v === OS_READ || v === OS_CONTROL || APP_SCOPE_RE.test(v));
}

/** A masjid trusts a handful of people. A longer list is not a real configuration,
 *  and every entry is another phone that can restart the displays. */
const MAX_PEOPLE = 10;

export interface CommandPerson {
  /** Names this entry and nothing else; never matched against a sender. An entry from
   *  before Discord and Signal has none on disk and reads as its phone number. */
  id: string;
  /** WhatsApp: bare digits (toDigits output) — one number, one representation. */
  phone: string | null;
  /** Discord user id. */
  discordId: string | null;
  /** Signal account id (a UUID). Signal can hide the phone number; this never changes. */
  signalId: string | null;
  /** The admin's label for them. Shown in Settings, used to greet them ("Hello <label>")
   *  and to name them in the command-run alert. */
  label: string;
  /** What they may run. Empty means nothing: the gate drops their messages unanswered. */
  scopes: string[];
  addedAt: string;
  /** So an admin can spot a grant nobody has used in a year. */
  lastUsedAt: string | null;
}

export interface CommandConfig {
  enabled: boolean;
  /** What a command starts with, on every chat app. */
  prefix: string;
  people: CommandPerson[];
}

interface CommandFile {
  commands: CommandConfig;
}

const DEFAULT_CONFIG: CommandConfig = { enabled: false, prefix: DEFAULT_PREFIX, people: [] };

function sanitizeScopes(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of v) {
    if (!isScopeKey(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= 64) break;
  }
  return out;
}

/** Which field of a person is their identity on a channel. */
const IDENTITY = { whatsapp: 'phone', discord: 'discordId', signal: 'signalId' } as const;

/** This person's identity on `channel`, or null when they have none there. */
export function identityOn(p: CommandPerson, channel: ChatChannel): string | null {
  return p[IDENTITY[channel]];
}

/** Drop anything malformed or duplicated rather than trusting the file on disk. An
 *  identity already claimed by someone above is dropped from the later entry, so one
 *  account never resolves to two people. A person with no scopes, or not linked to any
 *  app yet, is kept: Settings lists them, and dropping them on load made them vanish at
 *  the next restart. */
function sanitizePeople(list: unknown): CommandPerson[] {
  if (!Array.isArray(list)) return []; // absence means nobody, which is the safe answer
  const seen = new Set<string>();
  const out: CommandPerson[] = [];
  for (const raw of list) {
    const p = raw as Partial<CommandPerson> | null;
    if (!p || typeof p !== 'object') continue;
    // Re-canonicalise on EVERY load. A hand-edited "+44 7700 900123" has to become
    // the same digits the gate compares against, or the entry silently never matches
    // and the admin is left wondering why their commands are ignored.
    const claim = (channel: ChatChannel): string | null => {
      const id = canonicalSenderId(channel, p[IDENTITY[channel]]);
      if (!id || seen.has(`${channel}:${id}`)) return null;
      seen.add(`${channel}:${id}`);
      return id;
    };
    const phone = claim('whatsapp');
    const discordId = claim('discord');
    const signalId = claim('signal');
    const named = typeof p.label === 'string' && p.label.trim() !== '';
    // Nothing that could ever match, and nobody the admin would recognise.
    if (!phone && !discordId && !signalId && (!named || typeof p.id !== 'string')) continue;
    const id = typeof p.id === 'string' && /^[a-z0-9-]{1,60}$/i.test(p.id) ? p.id : (phone ?? crypto.randomUUID());
    if (seen.has(`id:${id}`)) continue;
    seen.add(`id:${id}`);
    out.push({
      id,
      phone,
      discordId,
      signalId,
      label: named ? p.label!.trim().slice(0, 60) : (phone ?? 'No name'),
      scopes: sanitizeScopes(p.scopes),
      addedAt: typeof p.addedAt === 'string' ? p.addedAt : new Date(0).toISOString(),
      lastUsedAt: typeof p.lastUsedAt === 'string' ? p.lastUsedAt : null,
    });
    if (out.length >= MAX_PEOPLE) break;
  }
  return out;
}

function withDefaults(c: Partial<CommandConfig> | undefined): CommandConfig {
  return {
    ...DEFAULT_CONFIG,
    ...(c ?? {}),
    // NOT via the spread: a file holding `"enabled": "yes"` must read as OFF. Same
    // lesson as isTruthyFlag in the compose gate, pointing the other way — there we
    // must not miss a truthy danger flag, here we must not accept a non-`true` as on.
    enabled: c?.enabled === true,
    prefix: isCommandPrefix(c?.prefix) ? c.prefix : DEFAULT_PREFIX,
    people: sanitizePeople(c?.people),
  };
}

function load(): CommandConfig {
  return withDefaults(readJson<CommandFile>(COMMANDS_PATH, { commands: DEFAULT_CONFIG }).commands);
}

let cache: CommandConfig = load();

/** Re-read the commands configuration from disk — for a restore, which replaces it under this process. */
export function reloadCommandConfig(): void {
  cache = load();
}

/** Called after any change so the inbound listener re-evaluates whether to connect
 *  and any pending confirmation from a removed person dies with their access.
 *  Registered rather than imported, to keep this module free of the transport. */
type ChangeHook = () => void;
const hooks: ChangeHook[] = [];
export function onCommandConfigChange(fn: ChangeHook): void {
  hooks.push(fn);
}

/** Write first, then believe it: a write that fails leaves memory as it was, so the
 *  running code never acts on a change the disk does not hold. */
function save(next: CommandConfig): void {
  writeJson(COMMANDS_PATH, { commands: next });
  cache = next;
}

function commit(next: CommandConfig): void {
  save(next);
  for (const fn of hooks) {
    try {
      fn();
    } catch {
      /* a listener must never break a settings save */
    }
  }
}

export function listCommandPeople(): CommandPerson[] {
  return cache.people;
}

/** Is this channel switched on? Read per message, so off means off at once. */
export function areCommandsEnabled(channel: ChatChannel = 'whatsapp'): boolean {
  switch (channel) {
    case 'whatsapp':
      return cache.enabled;
    case 'discord':
      return isDiscordOn();
    case 'signal':
      return isSignalOn();
  }
}

/** The people who can be reached, and recognised, on one channel. */
export function peopleOn(channel: ChatChannel): CommandPerson[] {
  return cache.people.filter((p) => identityOn(p, channel) !== null);
}

/**
 * THE authorisation check for an inbound command sender. Everything else in the
 * inbound path is parsing; this is the boundary.
 *
 * Fail-closed at every step, and a null is a SILENT drop — the caller must not reply.
 * A listed person with no scopes is returned; the gate's next step drops them.
 *
 * A plain linear find is right here: this is ten entries of a phone number or an account
 * id, which is not a secret, so a constant-time compare would buy nothing and cost
 * legibility.
 */
export function authoriseSender(
  rawFrom: string | null | undefined,
  channel: ChatChannel = 'whatsapp',
): CommandPerson | null {
  if (!areCommandsEnabled(channel)) return null;
  if (!rawFrom) return null; // @lid and friends arrive as null — see util/phone.ts
  const id = canonicalSenderId(channel, rawFrom);
  if (!id) return null;
  return cache.people.find((p) => identityOn(p, channel) === id) ?? null;
}

// There is deliberately no `authoriseCommand(from, scope)` here.
//
// One was written alongside this file and never called: dispatch authorises through
// `commands/registry.ts` `namespacesFor`, which resolves membership AND filters each
// namespace down to the commands that sender's scopes actually cover — so a command the
// sender cannot run is never in the list to be picked in the first place. That is the
// stronger shape, because it cannot be forgotten at a call site.
//
// It was worth deleting rather than leaving: the test suite exercised it under the name
// "scope is checked separately from membership", which read as coverage of the security
// boundary while the code that really runs had none. A dead function that tests point at
// is worse than no function.

export function setCommandsEnabled(on: boolean): CommandConfig {
  commit({ ...cache, enabled: on === true });
  return cache;
}

/** What a command starts with right now. Read per message and per reply, never kept. */
export function getCommandPrefix(): string {
  return cache.prefix;
}

export function setCommandPrefix(prefix: string): CommandConfig {
  if (!isCommandPrefix(prefix)) {
    throw new Error('Use one to three symbols, such as ! or ? or :: — no letters, numbers, spaces or quotes.');
  }
  commit({ ...cache, prefix });
  return cache;
}

/** An entry by its id — or by its phone number, which is what an entry from before ids is
 *  known by. */
function findPerson(ref: string): CommandPerson | undefined {
  const byId = cache.people.find((p) => p.id === ref);
  if (byId) return byId;
  const phone = toDigits(ref);
  return phone ? cache.people.find((p) => p.phone === phone) : undefined;
}

/** One person by id, for the alert target and the pairing screen. */
export function getCommandPerson(id: string | null): CommandPerson | null {
  return (id && cache.people.find((p) => p.id === id)) || null;
}

/** Throws a friendly error on a number we cannot canonicalise — the same sentence the
 *  send path uses, so an admin sees one wording for one problem. Adding someone already
 *  listed renames them; their grants are kept unless `scopes` is given. `null` adds
 *  someone who will be linked to Discord or Signal with a code instead. */
export function addCommandPerson(rawPhone: string | null, label: string, scopes?: string[]): CommandPerson[] {
  const phone = rawPhone === null ? null : toDigits(rawPhone);
  if (rawPhone !== null && !phone) {
    throw new Error('That phone number needs a country code, e.g. +1 555 010 1234.');
  }
  const name = String(label ?? '').trim().slice(0, 60);
  if (!name) throw new Error('Give this person a name so you can recognise them later.');
  if (phone && cache.people.some((p) => p.phone === phone)) {
    commit({
      ...cache,
      people: cache.people.map((p) =>
        p.phone === phone ? { ...p, label: name, scopes: scopes ? sanitizeScopes(scopes) : p.scopes } : p,
      ),
    });
    return cache.people;
  }
  if (cache.people.length >= MAX_PEOPLE) {
    throw new Error(`You can have at most ${MAX_PEOPLE} people on this list.`);
  }
  commit({
    ...cache,
    people: [
      ...cache.people,
      {
        // Never the phone number, which an older entry may already have as its id.
        id: crypto.randomUUID(),
        phone,
        discordId: null,
        signalId: null,
        label: name,
        scopes: sanitizeScopes(scopes),
        addedAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    ],
  });
  return cache.people;
}

export function removeCommandPerson(ref: string): CommandPerson[] {
  const gone = findPerson(ref);
  commit({ ...cache, people: cache.people.filter((p) => p !== gone) });
  return cache.people;
}

const BAD_IDENTITY: Record<ChatChannel, string> = {
  whatsapp: 'That phone number needs a country code, e.g. +1 555 010 1234.',
  discord: 'A Discord user ID is a long number, 17 to 20 digits. In Discord it is "Copy User ID".',
  signal: 'That is not a Signal account.',
};

/**
 * Link one account to one person, or unlink it with null. The identity comes from a
 * pairing code the person sent themselves (commands/pairing.ts) or, for a phone number
 * or a Discord user id, from the admin typing it.
 *
 * An account already linked to somebody else is refused, never moved: whichever of the
 * two it answered for would then depend on the order of a list.
 */
export function setPersonIdentity(ref: string, channel: ChatChannel, raw: string | null): CommandPerson {
  const person = findPerson(ref);
  if (!person) throw new Error('That person is not on your list any more.');
  const id = raw === null ? null : canonicalSenderId(channel, raw);
  if (raw !== null && !id) throw new Error(BAD_IDENTITY[channel]);
  const owner = id && cache.people.find((p) => identityOn(p, channel) === id);
  if (owner && owner !== person) {
    throw new Error(`That ${CHANNEL_LABEL[channel]} account is already linked to ${owner.label}.`);
  }
  const next: CommandPerson = { ...person, [IDENTITY[channel]]: id };
  commit({ ...cache, people: cache.people.map((p) => (p === person ? next : p)) });
  return next;
}

/**
 * Unlink EVERYONE from one channel. For the "delete it all" path in Settings.
 *
 * This list is the whole authorisation model for admin commands — a phone on it can
 * start, stop and update a masjid's apps with no password step. Leaving the numbers
 * behind after the masjid has deleted WhatsApp would mean that re-enabling the feature
 * months later silently re-arms whichever numbers were trusted back then, including a
 * volunteer's phone that has since changed hands. So they go with everything else.
 *
 * Only that channel's identities go: somebody still linked on another channel stays, with
 * their permissions, and somebody this leaves with no account at all is removed. Somebody
 * who has not linked an account anywhere yet has nothing here to forget.
 *
 * One `commit()`, not one per person: the hook re-reconciles the connections and
 * resets conversations, and firing that per row would do the same work N times.
 */
export function clearChannelIdentities(channel: ChatChannel): CommandPerson[] {
  const people = cache.people
    .filter((p) => identityOn(p, channel) === null || CHAT_CHANNELS.some((c) => c !== channel && identityOn(p, c) !== null))
    .map((p) => ({ ...p, [IDENTITY[channel]]: null }));
  commit({ ...cache, people });
  return cache.people;
}

/** Grant or revoke one scope for one person. Note this does NOT decide whether the
 *  scope is available — the caller (trpc/routers/commands.ts) refuses a grant for a
 *  scope that does not exist, and `commands/registry.ts` re-checks on READ anyway. */
export function setCommandScope(ref: string, scope: string, allowed: boolean): CommandPerson[] {
  const person = findPerson(ref);
  if (!person || !isScopeKey(scope)) throw new Error('That permission could not be changed.');
  commit({
    ...cache,
    people: cache.people.map((p) => {
      if (p !== person) return p;
      const scopes = p.scopes.filter((s) => s !== scope);
      if (allowed) scopes.push(scope);
      return { ...p, scopes };
    }),
  });
  return cache.people;
}

/** Stamp last-used, at most once a minute — this is a nicety for the Settings list,
 *  not something worth an fsync per message. */
let lastUseWrite = 0;
let useWriteFailing = false;
export function recordCommandUse(id: string, now = Date.now()): void {
  if (now - lastUseWrite < 60_000) return;
  if (!cache.people.some((p) => p.id === id)) return;
  lastUseWrite = now;
  try {
    // No hooks: nothing about reachability or access changed.
    save({
      ...cache,
      people: cache.people.map((p) => (p.id === id ? { ...p, lastUsedAt: new Date(now).toISOString() } : p)),
    });
    useWriteFailing = false;
  } catch (err) {
    // A full or read-only card must not cost the sender their answer. Logged once per run of failures.
    if (!useWriteFailing) {
      log.warn(`Chat commands: could not record when a command was last used — ${(err as Error).message}`);
    }
    useWriteFailing = true;
  }
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Where an authorised message becomes real work, and the only place that replies.
 *
 * The single seam the transport calls. Everything above it (normalise → gate) decides
 * whether a message may be considered; everything below (parse → registry → reply) is
 * pure. This file is the impure middle: it drives the per-sender state, runs the OS
 * verbs, calls apps, and sends at most two messages back.
 *
 * THE REPLY RULE, which several other safeguards depend on:
 *   `reply()` closes over the channel and id of whoever just messaged us. No command may
 *   take a phone number as an argument, and nothing here can address anyone else. That is
 *   what keeps this the lowest-risk traffic the number emits — a solicited answer to a
 *   known contact — rather than a spam gateway with an authorisation check bolted on.
 *   test/command-execute.test.ts pins it structurally.
 *
 * THE ASSISTANT RULE: plain English and voice notes are turned into one of the commands
 * below by ai/interpret.ts, and then go through the same parser, the same permissions and
 * the same confirmation as if they had been typed. The model chooses words; it never runs
 * anything, and it never gets to decide that something needs no confirmation.
 */
import crypto from 'node:crypto';
import { log } from '../logger';
import { collectStats } from '../stats/collector';
import {
  AppNeedsReviewError,
  checkCatalogUpdate,
  listInstalled,
  restartApp,
  startApp,
  stopApp,
  updateCatalogApp,
  verifyStayedUp,
} from '../apps/manager';
import { isPlatformManaged } from '../apps/managed';
import { UpdateBusyError } from '../system/update-lock';
import { deliverAlert } from '../notify/alerts';
import { replyTo } from '../notify/whatsapp';
import { sendDiscordDm } from '../notify/discord-gateway';
import { sendSignalMessage } from '../notify/signal-gateway';
import { AssistantError } from '../ai/errors';
import { interpret } from '../ai/interpret';
import { plainEnglishOn } from '../ai/models';
import { transcribe } from '../ai/voice';
import {
  areCommandsEnabled,
  authoriseSender,
  getCommandPrefix,
  OS_CONTROL,
  OS_READ,
  OS_SCOPE_WORD,
  listCommandPeople,
  recordCommandUse,
  setPersonIdentity,
} from '../store/commands';
import { getAssistantConfig } from '../store/assistant';
import { CHANNEL_LABEL, maskSender, senderKey, type ChatChannel, type SenderKey } from './channels';
import { takePairing } from './pairing';
import { grantedNamespaces, listNamespaces } from './registry';
import { parseCommand } from './parse';
import { runAppCommand } from '../fabric/appCommands';
import * as convo from './conversation';
import {
  appFailureText,
  appListText,
  confirmText,
  heardText,
  helpText,
  intendedText,
  menuText,
  pickAppText,
  say,
  SLASH,
  statsText,
  updatesText,
  cap,
  MAX_REPLY_CHARS,
  type AppRow,
  type UpdateRow,
} from './reply';
import type { GateOutcome } from './gate';
import type { InstalledApp } from '../apps/types';
import type { CommandEntry, CommandNamespace, InboundMessage } from './types';

/** More than this from one message is a bug loop, not a conversation. */
const MAX_REPLIES = 2;
/** How long the assistant may work before the sender is told it is working. */
const PATIENCE_MS = 8_000;

type SendResult = { ok: boolean; error?: string };

/** The one way out on each channel. Every one takes the SENDER's own id and nothing else. */
const SEND: Record<ChatChannel, (senderId: string, text: string) => Promise<SendResult>> = {
  whatsapp: replyTo,
  discord: sendDiscordDm,
  signal: sendSignalMessage,
};

interface Ctx {
  channel: ChatChannel;
  senderId: string;
  /** The key of everything remembered about this sender, on this channel. */
  key: SenderKey;
  /** The sender as the log may name them. */
  who: string;
  /** "WhatsApp commands", … — starts every log line. */
  tag: string;
  name: string;
  now: number;
  sent: number;
  /** Set while acting on a reading of a message rather than on a typed command, and holds
   *  the command it was read as. Everything but a plain look then needs a YES, whatever the
   *  command declares. */
  interpreted: string | null;
  /** What this sender may run, read once for this message. */
  namespaces: CommandNamespace[];
  /** Which of their messages this is (conversation.ts `turnOf`). */
  turn: number;
  /** This message, being a fresh command, ended an exchange that was waiting on them. */
  endedSession: boolean;
  /** What they must type in front of an answer, where a bare one would never reach us. */
  via: string;
  /** Answer them. False when it could not be sent. */
  send: (text: string) => Promise<boolean>;
  reply: (text: string) => Promise<void>;
}

/** Build the bound reply function. It can only ever address whoever sent `msg`. */
function makeCtx(
  msg: InboundMessage,
  senderId: string,
  name: string,
  now: number,
  namespaces: CommandNamespace[] = [],
): Ctx {
  const { channel, replyVia } = msg;
  const key = senderKey(channel, senderId);
  // Structural guard: even a bug that passed the wrong sender cannot message someone
  // who did not just message us. Decided as the message arrives, so the answer to a
  // long update is not refused for the time the update took.
  const repliable = convo.recentlyInbound(key, now);
  const who = maskSender(channel, senderId);
  const tag = `${CHANNEL_LABEL[channel]} commands`;
  const ctx: Ctx = {
    channel,
    senderId,
    key,
    who,
    tag,
    name,
    now,
    sent: 0,
    interpreted: null,
    namespaces,
    turn: convo.turnOf(key),
    endedSession: false,
    via: msg.shape === 'slash' ? SLASH : '',
    send: async (text: string) => {
      if (ctx.sent >= MAX_REPLIES) {
        log.warn(`${tag}: refusing a third reply to one message.`);
        return false;
      }
      if (!repliable) {
        log.warn(`${tag}: refusing to message someone who did not just message us.`);
        return false;
      }
      ctx.sent += 1;
      const out = await (replyVia ? replyVia(cap(text)) : SEND[channel](senderId, cap(text)));
      if (!out.ok) {
        // A reply is prompt or it is nothing. Never re-queue it: a `!os stats` answer
        // arriving forty minutes later is confusing, not helpful.
        log.warn(`${tag}: could not reply to ${who} (${out.error ?? 'unknown'}).`);
      }
      return out.ok;
    },
    reply: async (text: string) => {
      await ctx.send(text);
    },
  };
  return ctx;
}

const withNote = (text: string, note: string) => `${cap(text, MAX_REPLY_CHARS - note.length - 2)}\n\n${note}`;

/** Something that wants an answer, and how to give one where a bare one would not reach us. */
const asking = (text: string, ctx: Ctx) => (ctx.via ? withNote(text, say.answerWithSlash()) : text);

/** The transport's handler. Never throws. */
export async function handleInboundCommand(outcome: GateOutcome): Promise<void> {
  if (!outcome.pass) {
    if (!outcome.msg || !outcome.senderId) return;
    if (outcome.drop === 'rate-limited' && outcome.notice) {
      await makeCtx(outcome.msg, outcome.senderId, '', Date.now()).reply(say.throttled());
    }
    if (outcome.drop === 'pairing-code' && outcome.code) await linkAccount(outcome.code, outcome.msg, outcome.senderId);
    return;
  }

  const { person, msg, senderId } = outcome;
  const now = Date.now();
  // Every app's commands are read once per message, here, then narrowed to this sender.
  const all = listNamespaces();
  const ctx = makeCtx(msg, senderId, person.label, now, grantedNamespaces(person, all));
  recordCommandUse(person.id, now);

  const body = msg.body.trim();
  const prefix = getCommandPrefix();
  const prefixed = body.startsWith(prefix);
  const waiting = convo.awaitingReply(ctx.key, now);
  let doing = 'reply';
  try {
    if (msg.voice) {
      doing = 'voice note';
      // Never an answer: a misheard word must not confirm something or fill in a form.
      if (waiting) return await ctx.reply(say.typeYourAnswer());
      return await handleVoice(msg.voice, ctx);
    }
    // No prefix while we are waiting on an answer: it is a reply, not a command. Deal
    // with that before parsing.
    if (!prefixed && waiting) return await handleBareReply(body, ctx);

    // Starting a fresh command abandons whatever was being asked.
    if (convo.getSession(ctx.key, now)) {
      convo.clearSession(ctx.key);
      ctx.endedSession = true;
    }

    // An exact command always wins, and never goes near the assistant. Without the prefix
    // only where there is no conversation to mistake for one.
    if (prefixed || msg.addressed) {
      const result = parseCommand(prefixed ? msg.body : prefix + msg.body, {
        now,
        namespaces: ctx.namespaces,
        all,
        menu: convo.getMenu(ctx.key),
      });
      doing = result.kind;
      if (!isPlainEnglish(result, body, prefixed)) {
        // A held confirmation answers its own prompt only. Any other command abandons it, so
        // a reflexive "ok" later cannot run it.
        if (result.kind !== 'confirm' && result.kind !== 'cancel') convo.clearPending(ctx.key);
        // The same goes for the assistant's "which app?".
        if (convo.takeAsked(ctx.key, now)) ctx.endedSession = true;
        // Without the prefix, a sentence that begins with an app's name looks just like a
        // command with some text: "display 1 is frozen". It is read back before it is run.
        if (!prefixed && result.kind === 'run' && result.ns.word !== OS_SCOPE_WORD && result.text !== undefined) {
          // From what was parsed, not from what was typed: that is what a yes runs.
          ctx.interpreted = `${prefix}${result.ns.word} ${result.command.id} ${result.text}`;
        }
        return await dispatch(result, ctx);
      }
    }
    doing = 'plain English';
    // Not for something said in passing: a prompt still on its way to them has to survive that.
    if (prefixed || msg.addressed) convo.clearPending(ctx.key);
    let words = body;
    while (words.startsWith(prefix)) words = words.slice(prefix.length).trim();
    await handlePlainEnglish(words, ctx, prefixed || msg.addressed === true);
  } catch (err) {
    // The MESSAGE only. Passing the error object as `extra` would print whatever it
    // closed over, which is how a body leaks into a log that ends up in a backup.
    log.error(`${ctx.tag}: "${doing}" from ${ctx.who} failed — ${(err as Error).message}`);
    await ctx.reply('Something went wrong at my end. Nothing was changed.');
  }
}

/** Spend a pairing code: the account it came from is now that person's on this channel. */
async function linkAccount(code: string, msg: InboundMessage, senderId: string): Promise<void> {
  const pairing = takePairing(code);
  if (!pairing) return; // spent a moment ago by the same message delivered twice
  // Taken off the list since: whoever this is, they are a stranger again.
  if (!listCommandPeople().some((p) => p.id === pairing.personId)) return;
  const now = Date.now();
  // They are not on the list yet, so the gate did not record that they wrote to us.
  convo.touch(senderKey(msg.channel, senderId), now);
  const ctx = makeCtx(msg, senderId, '', now);
  try {
    const person = setPersonIdentity(pairing.personId, msg.channel, senderId);
    log.info(`${ctx.tag}: ${ctx.who} was linked with a code.`);
    await ctx.reply(say.linked(person.label, person.scopes.length > 0));
  } catch (err) {
    log.warn(`${ctx.tag}: a code from ${ctx.who} could not be used — ${(err as Error).message}`);
    await ctx.reply(say.notLinked());
  }
}

// ── plain English and voice notes ────────────────────────────────────────────────

/** Is this for the assistant, rather than a mistyped command the parser can put right? */
function isPlainEnglish(r: ReturnType<typeof parseCommand>, body: string, prefixed: boolean): boolean {
  if (r.kind !== 'unknown-namespace' && r.kind !== 'unknown-command') return false;
  if (!plainEnglishOn()) return false;
  // `!dispaly 1` gets "did you mean !display?", at once and for nothing.
  return !prefixed || (r.suggestion === undefined && /\s/.test(body));
}

/** The admin is told what was heard BEFORE anything is made of it, so a misheard word is
 *  seen beside what it turned into. */
async function handleVoice(voice: NonNullable<InboundMessage['voice']>, ctx: Ctx): Promise<void> {
  let heard: string;
  try {
    heard = await transcribe(voice);
  } catch (err) {
    if (!(err instanceof AssistantError)) throw err;
    log.warn(`${ctx.tag}: a voice note from ${ctx.who} was not used — ${err.code}.`);
    return ctx.reply(err.message);
  }
  await ctx.reply(heardText(heard));
  return handlePlainEnglish(heard, ctx, true);
}

/**
 * Turn plain words into one command, and carry on exactly as if it had been typed.
 *
 * `answer`: say so when nothing could be made of it. Not for an unprefixed message to the
 * masjid's own WhatsApp or Signal, which may just have been conversation — that gets the
 * silence it always got.
 */
async function handlePlainEnglish(text: string, ctx: Ctx, answer: boolean): Promise<void> {
  // A voice note takes a while to hear. Leave what was asked since for its own answer.
  if (overtaken(ctx)) return answer ? ctx.reply(say.overtaken()) : undefined;
  const before = convo.takeAsked(ctx.key, ctx.now);
  // We asked them something, so this is no passing conversation.
  answer ||= Boolean(before);
  // "stop" may be the answer to "start it or stop it?".
  const word = bareWord(text);
  if (before && word !== 'stop' && (EXIT_WORDS.has(word) || BARE_NO_WORDS.has(word))) return ctx.reply(say.cancelled());
  const words = before ? `${before}\n${text}` : text;

  let waiting: Promise<void> | null = null;
  const patience = setTimeout(() => {
    if (answer && ctx.sent === 0) waiting = ctx.reply(say.thinking());
  }, PATIENCE_MS);
  let read: Awaited<ReturnType<typeof interpret>>;
  try {
    read = await interpret(words, ctx.namespaces);
  } catch (err) {
    if (!(err instanceof AssistantError)) throw err;
    log.warn(`${ctx.tag}: plain English from ${ctx.who} was not read — ${err.code}.`);
    // They are about to be told to try again, and will only repeat the answer.
    if (before && !overtaken(ctx)) convo.setAsked(ctx.key, before, Date.now());
    if (answer) await ctx.reply(err.message);
    return;
  } finally {
    clearTimeout(patience);
    if (waiting) await waiting;
  }

  // All of that may have taken a minute. Whatever has changed since the message arrived —
  // who is allowed what, what they have asked meanwhile — is what counts now.
  const person = authoriseSender(ctx.senderId, ctx.channel);
  if (!person || !areCommandsEnabled(ctx.channel)) return;
  if (overtaken(ctx)) {
    // Said whenever it WAS a request, or that request would be lost without a word.
    if (answer || read.kind !== 'unsupported') await ctx.reply(say.overtaken());
    return;
  }
  ctx.now = Date.now();
  const all = listNamespaces();
  ctx.namespaces = grantedNamespaces(person, all);

  if (read.kind === 'unsupported') {
    log.info(`${ctx.tag}: plain English from ${ctx.who} — nothing I can do.`);
    if (answer) await ctx.reply(say.notUnderstood());
    return;
  }
  if (read.kind === 'clarify') {
    convo.setAsked(ctx.key, words, ctx.now);
    log.info(`${ctx.tag}: plain English from ${ctx.who} — asked to be clearer.`);
    return ctx.reply(asking(read.question, ctx));
  }
  // The command it settled on goes through the ordinary parser, against the ordinary
  // permissions. Anything but a clean, runnable command is not run.
  const result = parseCommand(read.command, { now: ctx.now, namespaces: ctx.namespaces, all, menu: null });
  if (result.kind !== 'run') {
    log.warn(`${ctx.tag}: plain English from ${ctx.who} — refused ("${result.kind}").`);
    if (answer) await ctx.reply(say.notUnderstood());
    return;
  }
  ctx.interpreted = read.command;
  return runResolved(result.ns, result.command, result.text, ctx);
}

/** Have they sent something newer? Nothing remembered (0) is not that: a change to the list
 *  of people forgets every conversation, and any message since would have a number. */
function overtaken(ctx: Ctx): boolean {
  const latest = convo.turnOf(ctx.key);
  return latest !== 0 && latest !== ctx.turn;
}

/** Words that end an exchange. Bare, because typing `!exit` mid-conversation is the
 *  friction this whole feature exists to remove. */
const EXIT_WORDS = new Set(['exit', 'quit', 'done', 'cancel', 'stop', 'nevermind', 'never mind']);
/** Plain answers to a held confirmation — wider than the prefixed `!yes`/`!no` the
 *  parser knows, because these only count while the platform is asking. */
const BARE_YES_WORDS = new Set(['yes', 'y', 'yeah', 'yep', 'ok', 'okay']);
const BARE_NO_WORDS = new Set(['no', 'n', 'nope']);
const bareWord = (body: string): string => body.trim().toLowerCase().replace(/[.!?]+$/, '');

/**
 * A message with no prefix, which the gate only let through because we are waiting on
 * an answer. Two things can be waiting: an app mid-question, or a confirmation.
 */
async function handleBareReply(body: string, ctx: Ctx): Promise<void> {
  const word = bareWord(body);

  if (EXIT_WORDS.has(word)) {
    const hadPending = convo.clearPending(ctx.key, ctx.now);
    const hadSession = convo.getSession(ctx.key, ctx.now) !== null;
    convo.clearSession(ctx.key);
    // "stop" said to "Stop Donations?" must read as "left alone", never as "done".
    if (hadPending) return ctx.reply(say.cancelled());
    return ctx.reply(hadSession ? say.sessionEnded() : say.nothingToCancel());
  }

  // A held confirmation takes precedence: it is the more consequential thing waiting,
  // and inside an exchange the platform has just asked THIS question, so a plain yes
  // is unambiguous — which was the only reason the code existed.
  if (convo.hasPending(ctx.key, ctx.now)) {
    // To a prompt nobody typed a command for, only the word it asks for: it can arrive in the
    // middle of a chat with a volunteer, where "ok" is meant for them and "yes?" is a question.
    if (convo.pendingWasChosen(ctx.key) ? word === 'yes' && !body.includes('?') : BARE_YES_WORDS.has(word)) {
      const taken = convo.takeConfirmed(ctx.key, ctx.now);
      if (!taken.ok) return ctx.reply(say.expiredConfirm());
      return runConfirmed(taken.action, ctx);
    }
    if (BARE_NO_WORDS.has(word)) {
      convo.clearPending(ctx.key);
      return ctx.reply(say.cancelled());
    }
    return ctx.reply(asking(say.answerYesOrNo(), ctx));
  }

  const session = convo.getSession(ctx.key, ctx.now);
  if (!session) return; // expired between the gate and here; silence is right

  // Re-authorise on EVERY turn. A grant removed mid-conversation must take effect
  // immediately, not when the session happens to expire.
  const ns = ctx.namespaces.find((n) => n.word === session.word);
  const command = ns?.commands.find((c) => c.id === session.commandId);
  if (!ns || !command) {
    convo.clearSession(ctx.key);
    return ctx.reply(say.sessionLost(session.appLabel));
  }
  return runAppVerb(ns.word, ns.label, command, body, ctx, session.token);
}

async function dispatch(r: ReturnType<typeof parseCommand>, ctx: Ctx): Promise<void> {
  switch (r.kind) {
    case 'ignore':
      return;

    case 'help':
      log.info(`${ctx.tag}: "help" from ${ctx.who}.`);
      return ctx.reply(helpText(ctx.name || 'there', ctx.namespaces, plainEnglishOn()));

    case 'menu': {
      convo.setMenu(ctx.key, r.ns.word, r.ns.commands.map((c) => c.id), ctx.now);
      log.info(`${ctx.tag}: "menu" from ${ctx.who} (${r.ns.word}).`);
      return ctx.reply(menuText(r.ns));
    }

    case 'not-allowed':
      log.warn(`${ctx.tag}: ${ctx.who} asked for ${getCommandPrefix()}${r.word}, which they do not have.`);
      return ctx.reply(say.notAllowed(r.word));

    case 'unknown-namespace':
      // `!exit` mid-exchange: no such namespace, but the exchange did just end.
      if (ctx.endedSession && EXIT_WORDS.has(r.word)) return ctx.reply(say.sessionEnded());
      return ctx.reply(say.unknownNamespace(r.word, r.suggestion));

    case 'unknown-command':
      return ctx.reply(say.unknownCommand(r.ns, r.word, r.suggestion));

    case 'bad-number':
      return ctx.reply(say.badNumber(r.ns, r.max));

    case 'missing-argument':
      return ctx.reply(say.missingArgument(r.ns, r.command));

    case 'unwanted-argument':
      return ctx.reply(say.unwantedArgument(r.ns, r.command));

    case 'cancel': {
      if (convo.clearPending(ctx.key, ctx.now)) return ctx.reply(say.cancelled());
      return ctx.reply(ctx.endedSession ? say.sessionEnded() : say.nothingToCancel());
    }

    case 'confirm': {
      const taken = convo.takePending(ctx.key, r.code, ctx.now);
      if (!taken.ok) {
        if (taken.why === 'expired') return ctx.reply(say.expiredConfirm());
        if (taken.why === 'none') return ctx.reply(say.nothingToCancel());
        // No code at all is not a wrong one: the prompt is still waiting for an answer.
        if (!r.code) return ctx.reply(say.needCode());
        return ctx.reply('That code does not match what I asked. Send the command again.');
      }
      return runConfirmed(taken.action, ctx);
    }

    case 'need-app': {
      const apps = await appRows();
      convo.setAppList(ctx.key, apps.map((a) => a.id), ctx.now);
      return ctx.reply(pickAppText(r.command, apps));
    }

    case 'run':
      return runResolved(r.ns, r.command, r.text, ctx);
  }
}

// ── running things ───────────────────────────────────────────────────────────────

/** Must the sender say yes first? When nobody typed the command, everything but a look at the
 *  server does: an app's command that declares no `confirm` might still change something. */
function mustAsk(command: CommandEntry, ctx: Ctx): boolean {
  if (command.confirm) return true;
  if (ctx.interpreted === null) return false;
  return command.scope !== OS_READ || getAssistantConfig().confirmReadOnly;
}

/** Hold the action and ask. `question` and `consequence` are for a typed command; a reading
 *  of one is always spelled out in full instead. */
async function askFirst(action: convo.PendingAction, question: string, consequence: string, ctx: Ctx): Promise<void> {
  // Finding the app takes a moment, in which they may have asked for something else.
  if (ctx.interpreted !== null && overtaken(ctx)) return ctx.reply(say.overtaken());
  const code = convo.setPending(ctx.key, action, null, ctx.interpreted !== null);
  log.info(`${ctx.tag}: "${action.command.id}" from ${ctx.who} — asked to confirm.`);
  const sent = await ctx.send(
    ctx.interpreted === null
      ? confirmText(question, consequence, code, ctx.via)
      : intendedText(question.replace(/\?$/, ''), ctx.interpreted, consequence, ctx.via),
  );
  // Only now can they have read what a yes would run, and only now do the ninety seconds start.
  convo.promptSent(ctx.key, code, sent ? Date.now() : null);
}

async function runResolved(
  ns: CommandNamespace,
  command: CommandEntry,
  text: string | undefined,
  ctx: Ctx,
): Promise<void> {
  // The OS namespace is handled here, never sent over the Fabric — there is no app
  // called "os" and (RESERVED_ID_WORDS) there never can be.
  if (ns.word === OS_SCOPE_WORD) {
    if (command.argKind === 'none') {
      if (mustAsk(command, ctx)) {
        return askFirst({ kind: 'os', command, appId: '', appName: '' }, `${command.label}?`, '', ctx);
      }
      return runOsRead(command, ctx);
    }

    const target = await resolveApp(text ?? '', ctx);
    if (!target) return; // resolveApp already replied
    if (isPlatformManaged(target.id)) {
      // Updating, stopping or restarting the gateway would sever the connection
      // carrying this very conversation — the admin would see "starting…" and then
      // nothing, forever. Same class of problem as updating the OS itself.
      return ctx.reply(say.managedApp(target.name));
    }
    if (mustAsk(command, ctx)) {
      return askFirst(
        { kind: 'os', command, appId: target.id, appName: target.name },
        ...osConfirmWords(command.id, target.name),
        ctx,
      );
    }
    return runOsVerb(command, target, ctx);
  }

  if (mustAsk(command, ctx)) {
    return askFirst(
      { kind: 'app', word: ns.word, appLabel: ns.label, command, text },
      `${command.label} — ${ns.label}?`,
      command.confirm ? 'This changes what people see.' : '',
      ctx,
    );
  }
  return runAppVerb(ns.word, ns.label, command, text, ctx);
}

/** The OS commands that only look. */
async function runOsRead(command: CommandEntry, ctx: Ctx): Promise<void> {
  const os = ctx.namespaces.find((n) => n.word === OS_SCOPE_WORD);
  const canControl = os?.commands.some((c) => c.scope === OS_CONTROL) ?? false;
  switch (command.id) {
    case 'stats':
      return ctx.reply(await osStats());
    case 'apps':
      return ctx.reply(await osApps(ctx, canControl));
    case 'updates':
      return ctx.reply(await osUpdates(ctx, canControl));
    default:
      return ctx.reply('I know that command but not how to run it. Have a look on the dashboard.');
  }
}

async function runConfirmed(action: convo.PendingAction, ctx: Ctx): Promise<void> {
  // Re-authorise now, as every app turn does: a grant removed since the prompt must not
  // still run, and a restore replaces the list without firing the change hook.
  const word = action.kind === 'os' ? OS_SCOPE_WORD : action.word;
  const granted = ctx.namespaces.find((n) => n.word === word)?.commands.some((c) => c.id === action.command.id);
  if (!granted) {
    log.warn(`${ctx.tag}: ${ctx.who} confirmed ${getCommandPrefix()}${word} ${action.command.id}, which they no longer have.`);
    return ctx.reply(say.notAllowed(`${word} ${action.command.id}`));
  }
  if (action.kind === 'os') {
    if (action.command.argKind === 'none') return runOsRead(action.command, ctx);
    return runOsVerb(action.command, { id: action.appId, name: action.appName }, ctx);
  }
  return runAppVerb(action.word, action.appLabel, action.command, action.text, ctx);
}

function osConfirmWords(id: string, appName: string): [string, string] {
  switch (id) {
    case 'start':
      return [`Start "${appName}"?`, ''];
    case 'stop':
      return [`Stop "${appName}"?`, 'It stays off until someone starts it again.'];
    case 'restart':
      return [`Restart "${appName}"?`, 'It will be unavailable for a moment.'];
    case 'update':
      return [`Update "${appName}"?`, 'It restarts while the new version is applied, and this cannot be undone from here.'];
    default:
      return [`Run "${id}" on "${appName}"?`, ''];
  }
}

/*
 * There is deliberately NO sending-allowance check on a mutating command; don't
 * reintroduce one. One used to refuse commands once an hourly or daily cap was spent,
 * but a reply goes out through `replyTo`, which never applied those caps, so it
 * protected nothing and only locked admins out of the commands they were testing. What
 * bounds commands is the INBOUND rate limit in commands/gate.ts.
 */

async function runOsVerb(command: CommandEntry, target: { id: string; name: string }, ctx: Ctx): Promise<void> {
  // "Is there anything to do?" is a read, answered before any work starts.
  if (command.id === 'update') {
    try {
      const check = await checkCatalogUpdate(target.id);
      // No store version to compare against — not from the store, gone from it, or the
      // store can't be reached. Couldn't ask is not "up to date".
      if (check.latest === null) {
        return ctx.reply(
          `I couldn't check ${target.name} for an update from here, so nothing was changed. Have a look on the dashboard.`,
        );
      }
      if (!check.updateAvailable) return ctx.reply(`${target.name} is already up to date.`);
    } catch {
      // Couldn't ask: the update checks again for itself and changes nothing when it shouldn't.
    }
  }

  const started = Date.now();
  try {
    switch (command.id) {
      case 'start':
        await startApp(target.id);
        break;
      case 'stop':
        await stopApp(target.id);
        break;
      case 'restart':
        await restartApp(target.id);
        break;
      case 'update': {
        await ctx.reply(`Updating ${target.name} now. I'll message you when it's finished.`);
        // The progress lines have nowhere to go in a chat; only the real outcome is
        // reported. updateCatalogApp has already checked that the new version stayed up.
        const outcome = await updateCatalogApp(target.id, () => undefined);
        if (outcome === 'unchanged') {
          log.warn(`${ctx.tag}: "${command.id}" on ${target.id} — nothing was changed.`);
          audit(command, target.name, ctx);
          return ctx.reply(`${target.name} wasn't updated, so nothing was changed. Have a look on the dashboard to see why.`);
        }
        if (outcome === 'not-running') {
          log.warn(`${ctx.tag}: "${command.id}" on ${target.id} — updated, but it did not stay running.`);
          audit(command, target.name, ctx);
          return ctx.reply(
            `${target.name} was updated, but it isn't staying running. Have a look at its logs on the dashboard.`,
          );
        }
        break;
      }
      default:
        return ctx.reply(say.unknownCommand({ word: 'os', label: 'OpenMasjidOS', commands: [] }, command.id));
    }
  } catch (err) {
    if (err instanceof UpdateBusyError) {
      // Information, not a failure. Calling a refusal a failure is what pushes an
      // admin into retrying the very thing that is already running.
      log.warn(`${ctx.tag}: "${command.id}" from ${ctx.who} — refused (already running).`);
      return ctx.reply(say.busy(err.message));
    }
    if (err instanceof AppNeedsReviewError) {
      // Deliberately NOT offerable from a chat. Consenting to a compose that
      // asked for powerful permissions is a decision someone has to read first,
      // and the core runs as root with the Docker socket — so possession of a
      // phone or a chat account must not be enough to make it. Say what is wrong and where to go.
      log.warn(`${ctx.tag}: "${command.id}" on ${target.id} — held for review.`);
      return ctx.reply(
        `I can't start ${target.name} yet. It asks for powerful permissions, so someone ` +
          'needs to look at it and agree on the dashboard first.',
      );
    }
    log.warn(`${ctx.tag}: "${command.id}" on ${target.id} failed — ${(err as Error).message}`);
    return ctx.reply(`I couldn't ${command.id} ${target.name}. Have a look on the dashboard.`);
  }

  // Don't claim it worked until it has stayed up. `compose up` exits 0 the moment a
  // container starts, so a crash-loop would otherwise get "Prayer Times is running
  // again" — and the admin, who cannot see the dashboard, would believe it. An update
  // was already checked inside updateCatalogApp.
  if (command.id !== 'stop' && command.id !== 'update') {
    const stayed = await verifyStayedUp(target.id);
    if (stayed.result === 'down') {
      log.warn(`${ctx.tag}: "${command.id}" on ${target.id} did not stay running.`);
      audit(command, target.name, ctx);
      return ctx.reply(
        `${target.name} started and then stopped again. Something is wrong with it — ` +
          'have a look at its logs on the dashboard.',
      );
    }
    // Docker could not be asked: it was started, and whether it stayed up is not known.
    if (stayed.result === 'unknown') {
      log.warn(`${ctx.tag}: "${command.id}" on ${target.id} — could not check it stayed running.`);
      audit(command, target.name, ctx);
      return ctx.reply(`${target.name} was started, but I couldn't check that it stayed running. Have a look on the dashboard.`);
    }
  }

  log.info(
    `${ctx.tag}: "${command.id}" from ${ctx.who} — done (${target.id}, ${Date.now() - started}ms).`,
  );
  audit(command, target.name, ctx);
  return ctx.reply(doneWords(command.id, target.name));
}

function doneWords(id: string, name: string): string {
  switch (id) {
    case 'start':
      return `${name} is running again.`;
    case 'stop':
      return `${name} is stopped.`;
    case 'restart':
      return `${name} is running again.`;
    case 'update':
      return `${name} is updated and running.`;
    default:
      return 'Done.';
  }
}

/**
 * An out-of-band record of every mutating command.
 *
 * With exactly one admin there is no second pair of eyes and no approval flow, so the
 * compensating control is that "the Donations app was stopped from WhatsApp at 02:14"
 * also reaches the admin's email or webhook, naming the channel and the person. A stolen
 * phone does not have the inbox.
 */
function audit(command: CommandEntry, appName: string, ctx: Ctx): void {
  // Only things that CHANGED something. For OS verbs that is the control scope; for an
  // app command it is `confirm: true`, which is the app author's own signal that this
  // one matters. Read-only commands would just be noise.
  const mutating = command.scope === OS_CONTROL || command.confirm === true;
  if (!mutating) return;
  void deliverAlert({
    source: 'os',
    alertId: 'command-run',
    title: `"${command.label}" was run from ${CHANNEL_LABEL[ctx.channel]}`,
    text: `${ctx.name || 'Someone on your list'} (${ctx.who} on ${CHANNEL_LABEL[ctx.channel]}) ran "${command.label}" on ${appName}.`,
  }).catch(() => undefined);
}

async function runAppVerb(
  word: string,
  nsLabel: string,
  command: CommandEntry,
  text: string | undefined,
  ctx: Ctx,
  followUpToken?: string,
): Promise<void> {
  const out = await runAppCommand({
    appId: word,
    commandId: command.id,
    text,
    requestId: crypto.randomUUID(),
    followUpToken,
  });
  if (out.ok) {
    if (out.followUpToken) {
      // The app is asking for more. Hold the exchange open so their next message
      // needs no prefix — and only theirs, only for this app.
      convo.openSession(
        ctx.key,
        { word, appLabel: nsLabel, commandId: command.id, token: out.followUpToken },
        ctx.now,
      );
      // At the turn or time cap the exchange closes at once, so no answer could ever
      // reach the app. Say so rather than leave the question hanging.
      if (!convo.getSession(ctx.key, ctx.now)) {
        log.info(`${ctx.tag}: "${command.id}" from ${ctx.who} — exchange too long (${word}).`);
        return ctx.reply(withNote(out.text, say.finishOnDashboard()));
      }
      log.info(`${ctx.tag}: "${command.id}" from ${ctx.who} — awaiting a reply (${word}).`);
      return ctx.reply(asking(out.text, ctx));
    }
    convo.clearSession(ctx.key);
    log.info(`${ctx.tag}: "${command.id}" from ${ctx.who} — done (${word}).`);
    audit(command, nsLabel, ctx);
    return ctx.reply(out.text);
  }
  // A failure ends the exchange: continuing to capture bare replies for something
  // that is not listening any more is how ordinary chat gets read as input.
  convo.clearSession(ctx.key);
  log.warn(`${ctx.tag}: "${command.id}" from ${ctx.who} — ${out.code} (${word}).`);
  // When the app explained itself, its own words beat anything we could substitute.
  return ctx.reply(out.code === 'app_error' && out.text ? out.text : appFailureText(nsLabel, out.code, word));
}

// ── app resolution ───────────────────────────────────────────────────────────────

/** The apps a sender sees and numbers. The platform-managed gateway is left out. */
function visibleRows(installed: InstalledApp[]): AppRow[] {
  return installed.filter((a) => !a.managed).map((a) => ({ id: a.id, name: a.name, running: a.running, unread: a.unread }));
}

async function appRows(): Promise<AppRow[]> {
  return visibleRows(await listInstalled());
}

/** Resolve an OS verb's app argument: an id, or a number from the app list we showed. */
async function resolveApp(token: string, ctx: Ctx): Promise<{ id: string; name: string } | null> {
  const installed = await listInstalled();
  const apps = visibleRows(installed);
  if (/^\d{1,3}$/.test(token)) {
    const n = Number.parseInt(token, 10);
    const snapshot = convo.getAppList(ctx.key, ctx.now);
    const ids = snapshot ? snapshot.ids : apps.map((a) => a.id);
    const id = ids[n - 1];
    const found = id ? apps.find((a) => a.id === id) : undefined;
    if (!found) {
      await ctx.reply(say.unknownApp(token));
      return null;
    }
    return { id: found.id, name: found.name };
  }
  // A name or id is matched against EVERY installed app, the managed gateway included,
  // so naming it gets the managed-app refusal rather than "I can't find it".
  const lower = token.toLowerCase();
  const found = installed.find((a) => a.id === lower) ?? installed.find((a) => a.name.toLowerCase() === lower);
  if (!found) {
    await ctx.reply(say.unknownApp(token));
    return null;
  }
  return { id: found.id, name: found.name };
}

// ── read-only OS verbs ───────────────────────────────────────────────────────────

async function osStats(): Promise<string> {
  return statsText(await collectStats());
}

async function osApps(ctx: Ctx, canControl: boolean): Promise<string> {
  const apps = await appRows();
  convo.setAppList(ctx.key, apps.map((a) => a.id), ctx.now);
  return appListText(apps, canControl);
}

async function osUpdates(ctx: Ctx, canControl: boolean): Promise<string> {
  const installed = await listInstalled();
  const rows: UpdateRow[] = [];
  let unchecked = 0;
  for (const a of installed) {
    if (a.managed || a.kind !== 'catalog') continue;
    try {
      const u = await checkCatalogUpdate(a.id);
      // No store version was read, so this app is unknown, never "up to date".
      if (u.latest === null) unchecked += 1;
      else if (u.updateAvailable && u.reason) {
        rows.push({ id: a.id, name: a.name, from: u.current, to: u.latest, reason: u.reason, channel: u.channel });
      }
    } catch {
      unchecked += 1; // one app that cannot be checked must not hide the rest
    }
  }
  // These rows are numbered, so "!os update 1" must mean the first one shown HERE.
  if (rows.length > 0) convo.setAppList(ctx.key, rows.map((r) => r.id), ctx.now);
  return updatesText(rows, { unchecked, canControl });
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Shared shapes for admin commands from a chat app.
 *
 * The vocabulary, because two words here are easy to confuse:
 *   - a NAMESPACE is the word typed after the prefix — `os`, or an app id.
 *   - a SCOPE is what an admin grants a person — `os:read`, `os:control`, or an
 *     app id. The `os` namespace has two scopes; an app namespace has one.
 */
import type { DeclaredCommand } from '../apps/types';
import type { ChatChannel } from './channels';

/** A voice note, described but NOT fetched. `fetch` is only ever called for a message the
 *  gate has passed (ai/voice.ts), so a stranger's recording is never downloaded. */
export interface VoiceNote {
  /** As declared by the sender's app — a hint, checked against the bytes later. */
  mimeType: string;
  /** Declared size and length, when the channel gives them; null when it does not. */
  bytes: number | null;
  seconds: number | null;
  /** Rejects rather than returning more than `maxBytes`. */
  fetch: (maxBytes: number) => Promise<Buffer>;
}

/** One message from any channel, as the gate reads it. */
export interface InboundMessage {
  channel: ChatChannel;
  /** '' when the channel sent none — the gate then derives a dedupe key. */
  id: string;
  chatId: string;
  /** The individual sender. In a WhatsApp group this is `author`, not `chatId`. */
  authorId: string | null;
  /**
   * WHO sent it, in the form the people list is matched on: phone digits on WhatsApp, a
   * user id on Discord, an account id on Signal. Null when that cannot be known — a
   * WhatsApp `@lid`, say — which is never authorised.
   */
  senderId: string | null;
  fromMe: boolean;
  isDirect: boolean;
  timestampMs: number | null;
  /** NEVER logged. */
  body: string;
  type: string | null;
  hasMedia: boolean;
  /**
   * The address space the chat used — `c.us`, `lid`, `g.us`, `dm`, … Diagnostics only,
   * and safe to surface: it is the domain half of the JID, never the number.
   *
   * Earns its place because "we rejected this" and "we could not tell who sent it"
   * were the same drop reason on a real install, and the difference is the whole fix.
   */
  shape: string;
  /**
   * The sender's JID when we could not get a phone number out of it — i.e. a `@lid`
   * privacy id. Set only when `isDirect` is true and `senderId` is null, so it reads
   * as "this is a real one-to-one chat whose sender we cannot yet name". The gateway
   * can resolve it over REST; see `resolveLidPhone`.
   */
  senderJid: string | null;
  /**
   * Certainly meant for the bot: a direct message to a Discord bot, one that names it
   * first, or `/omos`. The prefix
   * exists to tell a command from conversation, and nobody makes conversation with a bot,
   * so it is optional here. Never set for WhatsApp or Signal, where the account belongs to
   * the masjid and people write to it.
   */
  addressed?: boolean;
  /** Sent where other people are: a Discord server's channel. A linking code is never taken
   *  from there. */
  shared?: boolean;
  voice?: VoiceNote;
  /** Answers THIS message in place, where the channel has such a thing (`/omos` answers
   *  privately in the channel it was used in). Otherwise the sender is written to. */
  replyVia?: (text: string) => Promise<{ ok: boolean; error?: string }>;
}

/** How a command reads the text after its name. */
export type ArgKind =
  /** Takes nothing. Text after it is a mistake, and is refused rather than dropped. */
  | 'none'
  /** Free text, passed to the app verbatim. */
  | 'text'
  /** An installed app — by id, or by a number from the app list. OS verbs only. */
  | 'app';

/** A command as the platform sees it: the declaration plus who may run it. */
export interface CommandEntry extends DeclaredCommand {
  /** The scope key that grants it. */
  scope: string;
  argKind: ArgKind;
  /** True when the argument must be present. */
  argRequired: boolean;
}

/** One namespace (`!os`, `!donations`), holding only the commands a given sender may run. */
export interface CommandNamespace {
  /** The word typed after the prefix. */
  word: string;
  /** Display name — 'OpenMasjidOS', or the app's name. */
  label: string;
  commands: CommandEntry[];
}

/** One row of the Settings permission matrix: one thing an admin can grant. */
export interface CommandGrantInfo {
  /** The stored scope key. */
  key: string;
  /** Group heading — 'OpenMasjidOS' or the app's name. */
  group: string;
  /** Row label within the group. Empty for an app: the group already names it. */
  label: string;
  /** The namespace word a person types to reach it. */
  word: string;
  /**
   * False when there is nothing to grant — an app that declares no commands. The UI
   * shows why instead of a dead toggle, and `namespacesFor` enforces it on READ, so
   * a stale grant in the file confers nothing.
   */
  available: boolean;
  reason?: 'no-commands';
  /** Command labels, so a grant is legible before it is ticked. */
  commands: { id: string; label: string }[];
}

/** What a bare number resolves against: the menu this sender was actually shown. */
export interface MenuSnapshot {
  /** The namespace word the menu was for. */
  word: string;
  at: number;
  /** Command ids, in the order they were numbered. */
  ids: string[];
}

/** The numbered app list, consumable only as an OS verb's argument. */
export interface AppListSnapshot {
  at: number;
  ids: string[];
}

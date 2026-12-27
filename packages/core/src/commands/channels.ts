// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The chat apps an admin command can arrive from, and how a sender is named on each.
 *
 * Pure: names and strings only. Who may command is store/commands.ts; who can be
 * answered is commands/execute.ts.
 */
import { maskDigits, toDigits } from '../util/phone';

export const CHAT_CHANNELS = ['whatsapp', 'discord', 'signal'] as const;
export type ChatChannel = (typeof CHAT_CHANNELS)[number];

export const CHANNEL_LABEL: Record<ChatChannel, string> = {
  whatsapp: 'WhatsApp',
  discord: 'Discord',
  signal: 'Signal',
};

/**
 * One person on one channel. Every piece of per-sender state is keyed by this and
 * nothing else, so a "yes" on Discord cannot answer a question asked on WhatsApp — even
 * by the same person. The type makes a bare sender id a compile error.
 */
export type SenderKey = `${ChatChannel}:${string}`;

export function senderKey(channel: ChatChannel, senderId: string): SenderKey {
  return `${channel}:${senderId}`;
}

/** Discord user ids are 64-bit numbers written in decimal ("snowflakes"). */
const SNOWFLAKE_RE = /^[1-9][0-9]{16,19}$/;
/** A Signal account id (ACI). The phone number is optional on Signal and can change. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A sender id in the one form it is stored and compared in, or null when it is not one. */
export function canonicalSenderId(channel: ChatChannel, raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  switch (channel) {
    case 'whatsapp':
      return toDigits(s);
    case 'discord':
      return SNOWFLAKE_RE.test(s) ? s : null;
    case 'signal': {
      const id = s.toLowerCase();
      return UUID_RE.test(id) ? id : null;
    }
  }
}

/** A sender as they may appear in a log or an alert: enough to tell two apart, never the
 *  whole number or id (util/phone.ts maskDigits says why). */
export function maskSender(channel: ChatChannel, senderId: string): string {
  if (channel === 'whatsapp') return maskDigits(senderId);
  return senderId.length <= 8 ? '••' : `${senderId.slice(0, 4)}…${senderId.slice(-2)}`;
}

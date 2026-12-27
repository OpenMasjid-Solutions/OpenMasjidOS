// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * One-time codes that link a chat account to a person on the list.
 *
 * Nobody knows their Discord user id or Signal account id, so the admin gets a short code
 * in Settings, the person sends it to the bot, and the account it came from is saved. The
 * code is the ONLY thing a stranger may usefully send, so it is held to more than the rest:
 * it works once, for ten minutes, on the one channel it was made for, in a direct message.
 * Anything else — wrong, late, used before, wrong channel — is an ordinary message from
 * someone not on the list, which gets silence.
 *
 * In memory only: a restart cancels an open code, and the admin makes another.
 */
import type { ChatChannel } from './channels';
import { getCommandPrefix } from '../store/commands';
import { makeCode } from './conversation';

export const PAIRING_TTL_MS = 10 * 60_000;
/** 32^8 possibilities against a ten-minute window: guessing is not a way in. */
const CODE_LENGTH = 8;

export interface Pairing {
  code: string;
  channel: ChatChannel;
  personId: string;
  expiresAt: number;
}

const open = new Map<string, Pairing>();

function sweep(now: number): void {
  for (const [code, p] of open) if (p.expiresAt <= now) open.delete(code);
}

/** A new code for this person on this channel. Any earlier one for the same pair dies. */
export function createPairing(channel: ChatChannel, personId: string, now = Date.now()): Pairing {
  sweep(now);
  cancelPairing(channel, personId);
  const p: Pairing = { code: makeCode(CODE_LENGTH), channel, personId, expiresAt: now + PAIRING_TTL_MS };
  open.set(p.code, p);
  return p;
}

export function cancelPairing(channel: ChatChannel, personId: string): void {
  for (const [code, p] of open) if (p.channel === channel && p.personId === personId) open.delete(code);
}

/** The codes still waiting, for the admin's own screen. */
export function openPairings(now = Date.now()): Pairing[] {
  sweep(now);
  return [...open.values()];
}

/** Is anybody expected to send a code on this channel? Until then nobody's text is even
 *  compared with one, and WhatsApp with an empty list does not connect at all. */
export function hasOpenPairing(channel: ChatChannel, now = Date.now()): boolean {
  sweep(now);
  return [...open.values()].some((p) => p.channel === channel);
}

/** The open pairing this message answers, if it is nothing but a live code for this
 *  channel. Does not spend it. The dash and the case are ours to forgive, not the sender's
 *  to get right. */
export function matchPairing(channel: ChatChannel, body: string, now = Date.now()): Pairing | null {
  if (!hasOpenPairing(channel, now)) return null;
  const prefix = getCommandPrefix();
  const code = (body.startsWith(prefix) ? body.slice(prefix.length) : body).replace(/[\s-]/g, '').toUpperCase();
  const p = open.get(code);
  return p && p.channel === channel ? p : null;
}

/** Spend a code. Null when it has gone since it was matched, so it can only work once. */
export function takePairing(code: string, now = Date.now()): Pairing | null {
  sweep(now);
  const p = open.get(code) ?? null;
  open.delete(code);
  return p;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What Discord and Signal do with a message once they have read it: the gate, then the
 * executor, then the log. One copy, so neither can forget a step. WhatsApp has its own in
 * notify/whatsapp-inbound.ts, because it also keeps the counters its diagnostics show.
 */
import { log } from '../logger';
import { gateMessage, type DropReason, type GateContext, type GateOutcome } from './gate';
import { CHANNEL_LABEL, maskSender } from './channels';
import type { InboundMessage } from './types';

export type CommandHandler = (outcome: GateOutcome) => void | Promise<void>;

/** One line per stranger per ten minutes, so somebody hammering `!os` cannot fill the log. */
const STRANGER_LOG_MS = 10 * 60_000;
const strangers = new Map<string, number>();

/** Returns why the message was dropped, or null when it was acted on. Never throws. */
export async function receiveMessage(
  msg: InboundMessage,
  ctx: GateContext,
  handler: CommandHandler,
): Promise<DropReason | null> {
  const tag = `${CHANNEL_LABEL[msg.channel]} commands`;
  const outcome = gateMessage(msg, ctx);
  if (!outcome.pass) {
    const who = outcome.senderId ? maskSender(msg.channel, outcome.senderId) : 'someone';
    if (outcome.drop === 'rate-limited') log.warn(`${tag}: too many commands from ${who}.`);
    if (outcome.drop === 'unknown-sender' && outcome.prefixed && outcome.senderId) {
      const key = `${msg.channel}:${outcome.senderId}`;
      if (ctx.now - (strangers.get(key) ?? 0) >= STRANGER_LOG_MS) {
        if (strangers.size > 64) strangers.clear();
        strangers.set(key, ctx.now);
        log.warn(`${tag}: a command from ${who} was ignored — that account is not on your list.`);
      }
    }
    // The only two drops that may answer; every other one is silent.
    if (!(outcome.drop === 'rate-limited' && outcome.notice) && outcome.drop !== 'pairing-code') return outcome.drop;
  }
  try {
    await handler(outcome);
  } catch (err) {
    // Only the message: the error object could print whatever it closed over.
    log.error(`${tag}: handling a command failed — ${(err as Error).message}`);
  }
  return outcome.pass ? null : outcome.drop;
}

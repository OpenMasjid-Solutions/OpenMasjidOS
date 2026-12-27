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
import { authoriseSender } from '../store/commands';
import type { InboundMessage } from './types';

export type CommandHandler = (outcome: GateOutcome) => void | Promise<void>;

/** One line per sender per ten minutes, so somebody hammering `!os` cannot fill the log. */
const LOG_AGAIN_MS = 10 * 60_000;
const loggedAt = new Map<string, number>();

function logOnce(key: string, now: number, line: string): void {
  if (now - (loggedAt.get(key) ?? -Infinity) < LOG_AGAIN_MS) return;
  if (loggedAt.size > 64) loggedAt.clear();
  loggedAt.set(key, now);
  log.warn(line);
}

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
      logOnce(`${msg.channel}:${outcome.senderId}`, ctx.now, `${tag}: a command from ${who} was ignored — that account is not on your list.`);
    }
    // With this server's clock wrong, every message looks old or not sent yet, and Settings
    // still says connected: this line is the only sign of why nothing is answered.
    if ((outcome.drop === 'stale' || outcome.drop === 'future') && msg.senderId && authoriseSender(msg.senderId, msg.channel)) {
      logOnce(
        `${msg.channel}:time:${msg.senderId}`,
        ctx.now,
        `${tag}: a message from ${maskSender(msg.channel, msg.senderId)} was ignored because of when it was sent. If this keeps happening, check this server's clock.`,
      );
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

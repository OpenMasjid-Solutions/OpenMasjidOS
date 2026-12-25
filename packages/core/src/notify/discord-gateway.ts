// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { GateOutcome } from '../commands/gate';

export function startDiscord(_handler: (outcome: GateOutcome) => Promise<void>): void {}

/** Send one direct message to one Discord user. */
export async function sendDiscordDm(_userId: string, _text: string): Promise<{ ok: boolean; error?: string }> {
  return { ok: false, error: 'not-connected' };
}

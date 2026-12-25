// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { GateOutcome } from '../commands/gate';

export function startSignal(_handler: (outcome: GateOutcome) => Promise<void>): void {}

/** Send one message to one Signal account. */
export async function sendSignalMessage(_accountId: string, _text: string): Promise<{ ok: boolean; error?: string }> {
  return { ok: false, error: 'not-connected' };
}

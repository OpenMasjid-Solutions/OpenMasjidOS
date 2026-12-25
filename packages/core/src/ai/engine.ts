// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { AssistantError } from './errors';

export type EngineKind = 'llm' | 'whisper';

/**
 * Run one job against a local engine: wait for its turn (one job at a time, whatever the
 * kind), start the engine if it is stopped, and hand the job its address on the private
 * Docker network. `signal` aborts at the time limit, so pass it to every fetch.
 */
export async function runJob<T>(
  _kind: EngineKind,
  _job: (baseUrl: string, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  throw new AssistantError('not-built', 'The assistant is not set up yet.');
}

/** At boot: stop anything a previous core left running, which has lost its idle timer. */
export function startAssistant(): void {}

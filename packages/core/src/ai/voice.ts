// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { VoiceNote } from '../commands/types';
import { AssistantError } from './errors';

/** What was said in a voice note. Throws an AssistantError when it cannot be used. */
export async function transcribe(_voice: VoiceNote): Promise<string> {
  throw new AssistantError('not-built', "I can't listen to voice notes at the moment. Please type it instead.");
}

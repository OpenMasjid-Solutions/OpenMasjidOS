// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { CommandNamespace } from '../commands/types';
import { AssistantError } from './errors';

/** What a message was read as. `command` is a complete typed command (`!os restart
 *  display`), which still goes through the parser, the permissions and a YES. */
export type Interpretation =
  | { kind: 'command'; command: string }
  | { kind: 'clarify'; question: string }
  | { kind: 'unsupported' };

export async function interpret(_words: string, _namespaces: CommandNamespace[]): Promise<Interpretation> {
  throw new AssistantError('not-built', 'I can only read commands that start with ! at the moment.');
}

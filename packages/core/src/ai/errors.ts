// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Why the assistant could not do something: `code` for the log, `message` for the person
 * who asked. The message is sent to them as it is, so it never holds what they said, a
 * file path or anything an engine answered.
 */
export class AssistantError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AssistantError';
  }
}

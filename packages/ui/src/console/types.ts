// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What a device, app or value is doing. Never shown by colour alone. */
export type Status = 'ok' | 'attention' | 'offline' | 'idle' | 'unknown';

/** 1 routine, 2 worth a look, 3 needs attention, 4 urgent. */
export type Severity = 1 | 2 | 3 | 4;

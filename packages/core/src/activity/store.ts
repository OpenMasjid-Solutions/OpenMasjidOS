// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The activity log. */
import type { ActivityCategory, ActivityEvent, ActivityItem, ActivityParams, Importance } from './events';

export const ACTIVITY_RANGES = ['1D', '3D', '1W', '1M'] as const;

export interface ActivityQuery {
  range: (typeof ACTIVITY_RANGES)[number];
  categories?: ActivityCategory[];
  minImportance?: Importance;
  /** Matched against what fills the event in (an app's name, a version), in any case. */
  q?: string;
  cursor?: string;
}

/** Write something down. Never throws: a log must not stop what it is about. */
export function recordActivity<E extends ActivityEvent>(
  _event: E,
  _params: ActivityParams[E],
  _more: { app?: string; importance?: Importance } = {},
): void {}

/** Newest first. `next` is the cursor for the page after this one. */
export function listActivity(_query: ActivityQuery): { items: ActivityItem[]; next?: string } {
  return { items: [] };
}

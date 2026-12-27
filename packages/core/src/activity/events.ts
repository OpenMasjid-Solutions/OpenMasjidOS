// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Everything the activity log can say. An event is a code and `params` fill it in, so the
 * words are the dashboard's, in the reader's language (console.activity in en.json).
 *
 * THE RULE (spec 11.5 and 16): never a donor's name, an amount, a student or a family, the
 * text an app sent, or an address somebody signed in from. An app's alert is its id and the
 * label from the app's manifest, never its title or text.
 */
export type Importance = 1 | 2 | 3 | 4; // routine, worth a look, needs attention, urgent

export const ACTIVITY_CATEGORIES = ['apps', 'alerts', 'system', 'remote', 'account', 'backups'] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

/** `where` somebody signed in: at this server's own address, or through remote access. The first
 *  is not always the masjid's network: a server can have a public address. */
type Where = 'here' | 'outside';

/** What each event's `params` hold. `app` is the app's name; `count` is there when the same
 *  thing happened again within a few minutes and was not written down twice. */
export interface ActivityParams {
  'app.installed': { app: string; version?: string };
  'app.updated': { app: string; from?: string; to?: string };
  'app.removed': { app: string };
  'app.started': { app: string };
  'app.stopped': { app: string };
  'app.restarted': { app: string };
  'app.crashed': { app: string; count?: number };
  'app.alert': { app: string; alert: string; count?: number };
  'system.started': { count?: number };
  'system.updated': { from: string; to: string };
  'remote.up': Record<string, never>;
  /** `off`: somebody switched it off. `lost`: it is switched on and not connected. */
  'remote.down': { why: 'off' | 'lost' };
  'account.signedIn': { where: Where };
  'account.failed': { where: Where; count?: number };
  'account.password': Record<string, never>;
  'backup.done': Record<string, never>;
  'backup.failed': Record<string, never>;
}
export type ActivityEvent = keyof ActivityParams;

export const ACTIVITY: Record<ActivityEvent, { category: ActivityCategory; importance: Importance }> = {
  'app.installed': { category: 'apps', importance: 1 },
  'app.updated': { category: 'apps', importance: 1 },
  'app.removed': { category: 'apps', importance: 2 },
  'app.started': { category: 'apps', importance: 1 },
  'app.stopped': { category: 'apps', importance: 1 },
  'app.restarted': { category: 'apps', importance: 1 },
  'app.crashed': { category: 'apps', importance: 3 },
  'app.alert': { category: 'alerts', importance: 2 },
  'system.started': { category: 'system', importance: 1 },
  'system.updated': { category: 'system', importance: 1 },
  'remote.up': { category: 'remote', importance: 1 },
  'remote.down': { category: 'remote', importance: 3 },
  'account.signedIn': { category: 'account', importance: 1 },
  'account.failed': { category: 'account', importance: 2 },
  'account.password': { category: 'account', importance: 2 },
  'backup.done': { category: 'backups', importance: 1 },
  'backup.failed': { category: 'backups', importance: 3 },
};

export interface ActivityItem {
  id: string;
  at: string;
  category: ActivityCategory;
  event: ActivityEvent;
  params: Record<string, string | number>;
  /** The event's own, or what an app said its alert was (info 1, warning 2, error 3). */
  importance: Importance;
  /** What it is about, for a link. The app may since have been removed. */
  subject?: { type: 'app'; id: string };
}

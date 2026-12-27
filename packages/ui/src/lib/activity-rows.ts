// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What the activity page works out from the log: the words for an event, when it was, and the
 * file it saves. React-free, so a core test can check it (packages/ui has no test runner).
 */
import type { RouterOutputs } from './types';

type ActivityPage = RouterOutputs['activity']['list'];
export type ActivityItem = ActivityPage['items'][number];
type Params = ActivityItem['params'];
type Translate = (key: string, params?: Params) => string;

export const CATEGORIES: Record<ActivityItem['category'], string> = {
  apps: 'console.activity.categories.apps',
  alerts: 'console.activity.categories.alerts',
  system: 'console.activity.categories.system',
  remote: 'console.activity.categories.remote',
  account: 'console.activity.categories.account',
  backups: 'console.activity.categories.backups',
};

export const IMPORTANCE: Record<ActivityItem['importance'], string> = {
  1: 'console.severity.routine',
  2: 'console.severity.look',
  3: 'console.severity.attention',
  4: 'console.severity.urgent',
};

/**
 * An event's name, and the sentence for what is known about it. Its keys are the server's, so an
 * event without words fails lint. A sentence for something that can happen "3 times" has an
 * `_other` form in en.json as well.
 */
const EVENTS: Record<ActivityItem['event'], { name: string; says: (p: Params) => string }> = {
  'app.installed': {
    name: 'console.activity.appInstalled.name',
    says: (p) => (p.version ? 'console.activity.appInstalled.version' : 'console.activity.appInstalled.says'),
  },
  'app.updated': {
    name: 'console.activity.appUpdated.name',
    says: (p) =>
      !p.to ? 'console.activity.appUpdated.says' : p.from ? 'console.activity.appUpdated.fromTo' : 'console.activity.appUpdated.to',
  },
  'app.removed': { name: 'console.activity.appRemoved.name', says: () => 'console.activity.appRemoved.says' },
  'app.started': { name: 'console.activity.appStarted.name', says: () => 'console.activity.appStarted.says' },
  'app.stopped': { name: 'console.activity.appStopped.name', says: () => 'console.activity.appStopped.says' },
  'app.restarted': { name: 'console.activity.appRestarted.name', says: () => 'console.activity.appRestarted.says' },
  'app.crashed': { name: 'console.activity.appCrashed.name', says: () => 'console.activity.appCrashed.says' },
  'app.alert': { name: 'console.activity.appAlert.name', says: () => 'console.activity.appAlert.says' },
  'system.started': { name: 'console.activity.systemStarted.name', says: () => 'console.activity.systemStarted.says' },
  'system.updated': { name: 'console.activity.systemUpdated.name', says: () => 'console.activity.systemUpdated.says' },
  'remote.up': { name: 'console.activity.remoteUp.name', says: () => 'console.activity.remoteUp.says' },
  'remote.down': {
    name: 'console.activity.remoteDown.name',
    says: (p) => (p.why === 'off' ? 'console.activity.remoteDown.off' : 'console.activity.remoteDown.lost'),
  },
  'account.signedIn': {
    name: 'console.activity.signedIn.name',
    says: (p) => (p.where === 'outside' ? 'console.activity.signedIn.outside' : 'console.activity.signedIn.here'),
  },
  'account.failed': {
    name: 'console.activity.signInFailed.name',
    says: (p) => (p.where === 'outside' ? 'console.activity.signInFailed.outside' : 'console.activity.signInFailed.here'),
  },
  'account.password': { name: 'console.activity.password.name', says: () => 'console.activity.password.says' },
  'backup.done': { name: 'console.activity.backupDone.name', says: () => 'console.activity.backupDone.says' },
  'backup.failed': { name: 'console.activity.backupFailed.name', says: () => 'console.activity.backupFailed.says' },
};

/** From a core newer than this page, which stays open over an update. */
const NEWER: (typeof EVENTS)['app.started'] = { name: 'console.activity.newer.name', says: () => 'console.activity.newer.says' };

/** Marks a name inside a sentence, as <bdi> does, with characters of its own: a name can't end the mark early. */
export const isolate = (name: string) => `\u2068${name.replace(/[\u2066-\u2069]/g, '')}\u2069`;
/** The sentence cut at those marks: every second piece is a name. */
export const pieces = (text: string) => text.split(/[\u2068\u2069]/);

export function eventWords({ event, params }: ActivityItem, t: Translate): { name: string; says: string } {
  const words = EVENTS[event] ?? NEWER;
  const names = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'string' ? isolate(v) : v]));
  return { name: t(words.name), says: t(words.says(params), names) };
}

/**
 * When it was, in the reader's clock and time zone: the time alone for today, or with the day, and
 * in full. Clock's own `format` makes two formatters for each time, half a second for a full log.
 */
export function timeWords(clock24h: boolean, timezone: string) {
  const make = (day: Intl.DateTimeFormatOptions, time = true) => {
    const opts: Intl.DateTimeFormatOptions = {
      ...day,
      ...(time && { hour: 'numeric', minute: '2-digit', hourCycle: clock24h ? 'h23' : 'h12' }),
    };
    try {
      return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: timezone || undefined });
    } catch {
      return new Intl.DateTimeFormat(undefined, opts); // a time zone this browser doesn't know
    }
  };
  const time = make({});
  const short = make({ month: 'short', day: 'numeric' });
  const full = make({ weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  const day = make({ year: 'numeric', month: 'numeric', day: 'numeric' }, false);
  return {
    day: (at: Date) => day.format(at),
    short: (at: Date, today: string) => (day.format(at) === today ? time : short).format(at),
    full: (at: Date) => full.format(at),
  };
}

/** Follows `next` to the end. The log keeps 5,000 entries, so more than that is a fault. */
export async function everyPage(ask: (cursor?: string) => Promise<ActivityPage>): Promise<ActivityItem[]> {
  const items: ActivityItem[] = [];
  let next: string | undefined;
  do {
    const page = await ask(next);
    items.push(...page.items);
    next = page.items.length ? page.next : undefined;
  } while (next && items.length < 5000);
  return items;
}

/** For a spreadsheet, which reads a cell that starts like a sum as one, and an app chooses its own name. */
export function toCsv(rows: string[][]): string {
  const cell = (text: string) => `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
  // The first character tells Excel it is UTF-8.
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

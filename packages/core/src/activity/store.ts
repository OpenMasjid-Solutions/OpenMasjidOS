// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The activity log: in memory, oldest first, and in RECORDS_DIR/activity.json.
 *
 * shortcut: what happened in the last few minutes before the process is killed (a core
 * update, a power cut) is not on disk yet and is lost, save on shutdown once the core
 * handles SIGTERM.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CLOCK_SET_MS, RECORDS_DIR } from '../config';
import { log } from '../logger';
import { ensureDir, throttledSave, writeFileAtomic } from '../util/json-store';
import { VERSION } from '../version';
import { ACTIVITY } from './events';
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

const FILE = path.join(RECORDS_DIR, 'activity.json');
const DAY_MS = 24 * 60 * 60_000;
const RANGE_MS = { '1D': DAY_MS, '3D': 3 * DAY_MS, '1W': 7 * DAY_MS, '1M': 30 * DAY_MS };
const KEEP_MS = RANGE_MS['1M'];
const MAX_ENTRIES = 5_000;
const PAGE = 500;
/** Several times what a full log takes. */
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TEXT = 200;

/** What a stranger, an app or a crash loop can set off all day long. The same one about the
 *  same thing within REPEAT_MS is counted, not written again. */
const NOISY = new Set<ActivityEvent>(['account.failed', 'app.alert', 'app.crashed', 'system.started']);
const REPEAT_MS = 10 * 60_000;
/** What may fill half the log and no more. A connection that comes and goes is not counted
 *  up like the others: its last entry has to say how it is now. */
const CROWDS = new Set<ActivityEvent>([...NOISY, 'remote.up', 'remote.down']);

/** A machine with no clock of its own can start in the wrong year until it has asked the
 *  internet, so nothing is thrown away for its age in the first hour, nor in a year that
 *  is long gone. */
const CLOCK_SETTLES_MS = 60 * 60_000;

const Entry = z.object({
  id: z.string().regex(/^\d{1,16}$/),
  at: z.iso.datetime(),
  event: z.enum(Object.keys(ACTIVITY) as [ActivityEvent, ...ActivityEvent[]]),
  params: z.record(z.string().max(40), z.union([z.string().max(MAX_TEXT), z.number()])),
  importance: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  subject: z.object({ type: z.literal('app'), id: z.string().max(100) }).optional(),
});

interface Log {
  /** The version that last started here. */
  version?: string;
  items: ActivityItem[];
}

function load(): Log {
  const items: ActivityItem[] = [];
  try {
    if (fs.statSync(FILE).size > MAX_FILE_BYTES) throw new Error('it is far too big');
    const file = JSON.parse(fs.readFileSync(FILE, 'utf8')) as { version?: unknown; items?: unknown } | null;
    let last = 0;
    for (const raw of Array.isArray(file?.items) ? file.items : []) {
      const e = Entry.safeParse(raw);
      // Ids only ever go up: a page's cursor is one.
      if (!e.success || Number(e.data.id) <= last) continue;
      last = Number(e.data.id);
      items.push({ ...e.data, category: ACTIVITY[e.data.event].category });
    }
    return { version: typeof file?.version === 'string' ? file.version : undefined, items: items.slice(-MAX_ENTRIES) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('The activity log could not be read, so it starts again.', err);
    return { items };
  }
}

let loaded: Log | undefined;
const current = (): Log => (loaded ??= load());

const save = throttledSave(() => {
  const state = current();
  const now = Date.now();
  if (performance.now() > CLOCK_SETTLES_MS && now >= CLOCK_SET_MS) {
    // Either way round: an entry from a year that hasn't come yet is a wrong clock's too.
    state.items = state.items.filter((e) => Math.abs(now - Date.parse(e.at)) < KEEP_MS);
  }
  ensureDir(RECORDS_DIR);
  writeFileAtomic(FILE, JSON.stringify(state));
});

/** The newest entry about the same thing, if it is recent enough to count this one on. */
function repeated(items: ActivityItem[], entry: ActivityItem): ActivityItem | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const e = items[i]!;
    if (e.event !== entry.event || e.subject?.id !== entry.subject?.id) continue;
    if (!Object.entries(entry.params).every(([k, v]) => e.params[k] === v)) continue;
    return Math.abs(Date.parse(entry.at) - Date.parse(e.at)) < REPEAT_MS ? e : undefined;
  }
  return undefined;
}

/** Write something down. Never throws: a log must not stop what it is about. */
export function recordActivity<E extends ActivityEvent>(
  event: E,
  params: ActivityParams[E],
  more: { app?: string; importance?: Importance } = {},
): void {
  try {
    const { items } = current();
    const now = Date.now();
    const filled: ActivityItem['params'] = {};
    for (const [k, v] of Object.entries(params as Record<string, string | number | undefined>)) {
      if (v !== undefined) filled[k] = typeof v === 'number' ? v : String(v).slice(0, MAX_TEXT);
    }
    const entry: ActivityItem = {
      // The time, so an id is never used twice even when the last few were not saved.
      id: String(Math.max(now, Number(items.at(-1)?.id ?? 0) + 1)),
      at: new Date(now).toISOString(),
      category: ACTIVITY[event].category,
      event,
      params: filled,
      importance: more.importance ?? ACTIVITY[event].importance,
      ...(more.app ? { subject: { type: 'app' as const, id: more.app } } : {}),
    };
    const before = NOISY.has(event) ? repeated(items, entry) : undefined;
    if (before) {
      const count = Number(before.params.count ?? 1) + 1;
      before.params.count = count;
      before.importance = Math.max(before.importance, entry.importance, event === 'account.failed' && count >= 5 ? 3 : 1) as Importance;
    } else {
      items.push(entry);
      if (items.length > MAX_ENTRIES) {
        // So a month of them leaves the rest of the history alone.
        const crowded = items.filter((e) => CROWDS.has(e.event)).length > MAX_ENTRIES / 2;
        items.splice(crowded ? items.findIndex((e) => CROWDS.has(e.event)) : 0, 1);
      }
    }
    setImmediate(save); // the write waits for the disk; what is being recorded does not
  } catch (err) {
    log.warn(`Could not write "${event}" to the activity log.`, err);
  }
}

/** Once, when the server has started. */
export function recordStart(version = VERSION): void {
  const state = current();
  const from = state.version;
  state.version = version;
  if (from && from !== version) recordActivity('system.updated', { from, to: version });
  recordActivity('system.started', {});
  // A machine where nothing happens still lets go of what is over 30 days old.
  setInterval(save, DAY_MS).unref();
}

/** Newest first. `next` is the cursor for the page after this one. */
export function listActivity({ range, categories, minImportance = 1, q, cursor }: ActivityQuery): { items: ActivityItem[]; next?: string } {
  const since = Date.now() - RANGE_MS[range];
  const text = q?.trim().toLowerCase();
  const found = current()
    .items.filter(
      (e) =>
        (!cursor || Number(e.id) < Number(cursor)) &&
        e.importance >= minImportance &&
        (!categories?.length || categories.includes(e.category)) &&
        (!text || Object.values(e.params).some((v) => String(v).toLowerCase().includes(text))) &&
        Date.parse(e.at) >= since,
    )
    .reverse();
  const items = found.slice(0, PAGE);
  return { items, next: found.length > PAGE ? items.at(-1)?.id : undefined };
}

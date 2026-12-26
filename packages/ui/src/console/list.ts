// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What a list page works out from its rows and its address. React-free, so a core test can
 * check it (packages/ui has no test runner; lib/app-url.ts is tested the same way).
 *
 * In the address each ticked box is one `section=value`, and a second box in the same
 * section repeats the name: ?status=offline&status=attention&type=kiosk
 */

/** Every value each section offers, such as { status: ['ok', 'offline'], type: ['kiosk'] }. */
export type FilterOptions = Record<string, readonly string[]>;
/** The ones that are ticked, for every section. */
export type Ticked = Record<string, string[]>;

/** What the address says is ticked. A value no box offers is left out: nobody could untick it. */
export function readTicked(params: URLSearchParams, options: FilterOptions): Ticked {
  return Object.fromEntries(
    Object.entries(options).map(([section, values]) => {
      const asked = params.getAll(section);
      return [section, values.filter((v) => asked.includes(v))];
    }),
  );
}

/** Tick or untick one box. Everything else in the address stays as it was. */
export function setTick(params: URLSearchParams, section: string, value: string, on: boolean): void {
  const rest = params.getAll(section).filter((v) => v !== value);
  params.delete(section);
  for (const v of on ? [...rest, value] : rest) params.append(section, v);
}

/** Any of the ticked boxes inside a section, and every section. Nothing ticked is everything. */
export function matchesTicked(ticked: Ticked, row: Record<string, string>): boolean {
  return Object.entries(ticked).every(([section, values]) => {
    const value = row[section];
    return !values.length || (value !== undefined && values.includes(value));
  });
}

export type SortValue = string | number | null | undefined;

const missing = (v: SortValue): v is null | undefined | '' => v == null || v === '' || Number.isNaN(v);

/**
 * Sorted copy. Equal rows keep the order they were given in, both ways round; numbers go by
 * size, words by the reader's language with "Room 2" before "Room 10"; a row with nothing to
 * sort by goes last either way.
 */
export function sortRows<T>(
  rows: readonly T[],
  value: (row: T) => SortValue,
  descending: boolean,
  language?: string,
): T[] {
  const words = new Intl.Collator(language, { numeric: true });
  const compare = (a: string | number, b: string | number) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'string' && typeof b === 'string') return words.compare(a, b);
    return typeof a === 'number' ? -1 : 1;
  };
  return rows
    .map((row) => ({ row, by: value(row) }))
    .sort((a, b) => {
      if (missing(a.by) || missing(b.by)) return Number(missing(a.by)) - Number(missing(b.by));
      return descending ? compare(b.by, a.by) : compare(a.by, b.by);
    })
    .map(({ row }) => row);
}

/** The page to show, counted from 0, and which rows are on it. Never past the last one. */
export function pageOf(asked: number, total: number, size: number) {
  const last = Math.max(0, Math.ceil(total / size) - 1);
  const page = Math.min(asked, last);
  return { page, last, from: page * size, to: Math.min((page + 1) * size, total) };
}

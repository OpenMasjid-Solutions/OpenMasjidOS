// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../lib/cn';
import { IconButton } from './Button';
import { pageOf, sortRows, type SortValue } from './list';
import { Skeleton } from './Skeleton';

export interface Column<T> {
  id: string;
  header: string;
  /** Tell only a screen reader the header, over dots or buttons. Such a column keeps its full width. */
  headerHidden?: boolean;
  /**
   * Plain words. Coloured ones, or with an icon, go in <span className="c-cell"><Tv … /><bdi>…</bdi></span>,
   * so that a name too long for the column loses its end and not its start on a right-to-left page.
   */
  cell: (row: T) => ReactNode;
  /** What to sort by. Without it the header is not a button. Nothing to sort by goes last. */
  sort?: (row: T) => SortValue;
  align?: 'start' | 'center' | 'end';
  /** Keep on phones, where there is room for two or three. Anywhere wider, up to 200px of it is never cut. */
  phone?: boolean;
  /** Leave out while the list is under 900px wide, such as beside the filters on a small laptop. The panel has it. */
  spare?: boolean;
}

interface DataTableProps<T> {
  /** Already filtered, and in the order to show them until a header is clicked. */
  rows: T[];
  columns: Column<T>[];
  rowId: (row: T) => string;
  /** The row whose details are open. */
  selectedId?: string;
  onOpen?: (row: T) => void;
  dense?: boolean;
  dimmed?: (row: T) => boolean;
  loading?: boolean;
  /** Shown when there are no rows: an <EmptyState>. */
  empty: ReactNode;
  /** What these rows are of: the ticks and the search, or a folder. A new one starts at the first page; fresh rows don't. */
  view?: string;
  /** Past this many rows it is shown a page at a time. */
  pageSize?: number;
}

/** A click meant for a button or link in the row, or in a menu that one of them opened. */
function forControl(e: MouseEvent<HTMLElement>): boolean {
  const target = e.target as Element;
  return !e.currentTarget.contains(target) || target.closest('a, button, input, select, textarea, label') !== null;
}

/** Give it to a <Page>: its header sticks to the page's scroll box, so nothing between may scroll. */
export function DataTable<T>({
  rows,
  columns,
  rowId,
  selectedId,
  onOpen,
  dense,
  dimmed,
  loading,
  empty,
  view,
  pageSize = 100,
}: DataTableProps<T>) {
  const { t, i18n } = useTranslation();
  const table = useRef<HTMLTableElement>(null);
  const [sort, setSort] = useState({ id: '', descending: false });
  const [asked, setAsked] = useState({ page: 0, view });

  const by = columns.find((c) => c.id === sort.id)?.sort;
  const sorted = by ? sortRows(rows, by, sort.descending, i18n.language) : rows;
  const { page, last, from, to } = pageOf(asked.view === view ? asked.page : 0, rows.length, pageSize);

  function sortBy(id: string) {
    setSort({ id, descending: sort.id === id && !sort.descending });
    setAsked({ page: 0, view });
  }
  function turnTo(next: number) {
    if (next < 0 || next > last) return;
    setAsked({ page: next, view });
    table.current?.scrollIntoView();
  }

  // What the row is called. It gives way to the other columns, down to the width console.css keeps for it.
  const name = columns.find((c) => !c.headerHidden);
  const columnClass = (c: Column<T>) =>
    cn(c.align && `c-table__${c.align}`, !c.phone && 'c-table__wide', c.spare && 'c-table__spare', c === name && 'c-table__name');

  return (
    <div className={cn('c-list', dense && 'c-list--dense')}>
      <table ref={table} className="c-table">
        <thead>
          <tr>
            {columns.map((c) => {
              const active = c.id === sort.id;
              const Arrow = sort.descending ? ArrowDown : ArrowUp;
              return (
                <th
                  key={c.id}
                  scope="col"
                  className={columnClass(c)}
                  aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : undefined}
                >
                  {c.sort ? (
                    <button type="button" onClick={() => sortBy(c.id)}>
                      {c.header}
                      {active && <Arrow className="c-icon" aria-hidden />}
                    </button>
                  ) : (
                    <span className={c.headerHidden ? 'visually-hidden' : undefined}>{c.header}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {!loading &&
            sorted.slice(from, to).map((row) => {
              const id = rowId(row);
              return (
                <tr
                  key={id}
                  // DetailPanel gives the focus back to whatever carries the id it shows.
                  data-opens={id}
                  aria-current={id === selectedId || undefined}
                  className={cn(onOpen && 'c-table__open', dimmed?.(row) && 'c-table__dim')}
                  tabIndex={onOpen && 0}
                  onClick={onOpen && ((e) => !forControl(e) && onOpen(row))}
                  onKeyDown={onOpen && ((e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen(row))}
                >
                  {columns.map((c) => {
                    const content = c.cell(row);
                    return (
                      <td key={c.id} className={columnClass(c)}>
                        {c.headerHidden ? (
                          content
                        ) : (
                          <div className="c-table__fit">
                            {/* Plain words read in their own direction, on the page's side. */}
                            <div dir={typeof content === 'string' ? 'auto' : undefined}>{content}</div>
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
        </tbody>
      </table>
      {loading && <Skeleton rows={8} />}
      {!loading && rows.length === 0 && empty}
      {!loading && last > 0 && (
        <nav className="c-pager" aria-label={t('console.lists.pages')}>
          {/* aria-disabled, not disabled: a button that goes away under the finger loses the focus. */}
          <IconButton
            icon={ChevronLeft}
            label={t('console.lists.previous')}
            aria-disabled={page === 0}
            onClick={() => turnTo(page - 1)}
          />
          <bdi role="status">{t('console.lists.shown', { from: from + 1, to, total: rows.length })}</bdi>
          <IconButton
            icon={ChevronRight}
            label={t('console.lists.next')}
            aria-disabled={page === last}
            onClick={() => turnTo(page + 1)}
          />
        </nav>
      )}
    </div>
  );
}

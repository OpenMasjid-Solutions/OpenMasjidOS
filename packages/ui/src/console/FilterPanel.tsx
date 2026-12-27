// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeftToLine, SlidersHorizontal, X } from 'lucide-react';
import { cn } from '../lib/cn';
import { IconButton } from './Button';
import { SearchField } from './fields';
import { textBox, useEscape } from './useEscape';

interface FilterPanelProps {
  /** Which page it is, to remember whether it was left open. */
  id: string;
  /** The page's main switch, a <Segmented lead>. */
  lead?: ReactNode;
  search?: ComponentPropsWithoutRef<typeof SearchField>;
  /** FilterSections. */
  children: ReactNode;
  /** Buttons and links kept at the bottom, each a `c-link`. */
  links?: ReactNode;
}

// The width where console.css turns the column into a sheet over the page.
const phoneQuery = window.matchMedia('(max-width: 899.98px)');
const onPhoneChange = (changed: () => void) => {
  phoneQuery.addEventListener('change', changed);
  return () => phoneQuery.removeEventListener('change', changed);
};

const storageKey = (id: string) => `omos-filters-${id}`;
function wasClosed(id: string): boolean {
  try {
    return localStorage.getItem(storageKey(id)) === 'closed';
  } catch {
    return false;
  }
}

/** The filter column. On a phone it is a sheet over the page, and always starts closed. */
export function FilterPanel({ id, lead, search, children, links }: FilterPanelProps) {
  const { t } = useTranslation();
  const phone = useSyncExternalStore(onPhoneChange, () => phoneQuery.matches);
  const [column, setColumn] = useState(() => !wasClosed(id));
  const [sheet, setSheet] = useState(false);
  // Turned sideways into a wide window and back, it starts closed again.
  if (!phone && sheet) setSheet(false);
  const open = phone ? sheet : column;
  const handle = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);

  function show(next: boolean) {
    if (phone) return setSheet(next);
    setColumn(next);
    try {
      localStorage.setItem(storageKey(id), next ? 'open' : 'closed');
    } catch {
      /* private browsing: it is open again next time */
    }
  }

  useEscape(phone && sheet, () => {
    setSheet(false);
    handle.current?.focus();
  });

  // "/" goes to the search from anywhere on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (!searchBox.current || textBox(e)) return;
      if (document.querySelector('[role=dialog], [role=alertdialog], [role=menu]')) return;
      // Hidden with the rest of the page: on a phone the detail panel covers it all.
      if (getComputedStyle(handle.current!).visibility === 'hidden') return;
      e.preventDefault();
      // Drawn first: a closed column can't take the focus.
      if (!open) flushSync(() => show(true));
      searchBox.current.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <aside className="c-filters" data-open={open} aria-label={t('console.lists.filters')}>
      <IconButton
        ref={handle}
        icon={!phone ? ArrowLeftToLine : open ? X : SlidersHorizontal}
        label={t('console.lists.toggleFilters')}
        aria-expanded={open}
        className={cn('c-filters__handle', !phone && 'c-filters__handle--edge')}
        onClick={() => show(!open)}
      />
      <div className="c-filters__body">
        <div className="c-filters__scroll">
          {lead}
          {search && <SearchField ref={searchBox} {...search} />}
          {children}
        </div>
        {links && <div className="c-filters__links">{links}</div>}
      </div>
    </aside>
  );
}

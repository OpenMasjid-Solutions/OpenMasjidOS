// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftToLine, SlidersHorizontal, X } from 'lucide-react';
import { Button, IconButton } from './Button';
import { SearchField } from './fields';
import { useEscape } from './useEscape';

interface FilterPanelProps {
  /** Which page it is, to remember whether it was left open. */
  id: string;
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
export function FilterPanel({ id, search, children, links }: FilterPanelProps) {
  const { t } = useTranslation();
  const phone = useSyncExternalStore(onPhoneChange, () => phoneQuery.matches);
  const [column, setColumn] = useState(() => !wasClosed(id));
  const [sheet, setSheet] = useState(false);
  // Turned sideways into a wide window and back, it starts closed again.
  if (!phone && sheet) setSheet(false);
  const open = phone ? sheet : column;
  const handle = useRef<HTMLButtonElement>(null);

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

  return (
    <aside className="c-filters" data-open={open} aria-label={t('console.lists.filters')}>
      {phone ? (
        <Button ref={handle} icon={open ? X : SlidersHorizontal} aria-expanded={open} onClick={() => show(!open)}>
          {t('console.lists.filters')}
        </Button>
      ) : (
        <IconButton
          icon={ArrowLeftToLine}
          label={t('console.lists.toggleFilters')}
          aria-expanded={open}
          className="c-filters__handle c-filters__handle--edge"
          onClick={() => show(!open)}
        />
      )}
      <div className="c-filters__body">
        <div className="c-filters__scroll">
          {search && <SearchField {...search} />}
          {children}
        </div>
        {links && <div className="c-filters__links">{links}</div>}
      </div>
    </aside>
  );
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useLocation, useNavigate, type NavigateOptions } from 'react-router-dom';
import { readTicked, setTick, type FilterOptions } from './list';

/** The address now, not as of the last render: two changes in a row must not undo each other. */
const now = () => new URLSearchParams(window.location.search);

/**
 * A list page's ticked filters and open panel, kept in the address so that a link shows the
 * same thing and coming Back to the page finds it as it was left. `panel` is the panel's own
 * name there, so no filter section may use it.
 *
 * Ticking replaces the history entry, so Back leaves the page rather than walking through
 * every box. Opening the panel adds one, so Back closes it: on a phone it is the whole page.
 */
export function useListUrl(options: FilterOptions) {
  const navigate = useNavigate();
  const { key, search, state } = useLocation();
  // The address the panel was opened from. Kept by the browser, so it survives a reload.
  const openedFrom = (state as { openedFrom?: string } | null)?.openedFrom;

  // The router draws a new address a moment after it changes. A box that waited for it would
  // untick itself under the finger, so a change made here shows at once, until the router's
  // next entry takes over.
  const [mine, setMine] = useState<{ key: string; search: string }>();
  if (mine && mine.key !== key) setMine(undefined);
  const params = new URLSearchParams(mine?.key === key ? mine.search : search);
  const panel = params.get('panel') ?? undefined;

  function go(next: URLSearchParams, to: NavigateOptions | 'back') {
    setMine({ key, search: next.toString() });
    if (to === 'back') navigate(-1);
    else navigate(`?${next}`, to);
  }

  return {
    ticked: readTicked(params, options),
    tick(section: string, value: string, on: boolean) {
      const next = now();
      setTick(next, section, value, on);
      go(next, { replace: true, state });
    },
    clear() {
      const next = now();
      for (const section of Object.keys(options)) next.delete(section);
      go(next, { replace: true, state });
    },
    panel,
    openPanel(id: string) {
      // Already open, so nothing would change: take the reader to it.
      if (id === panel) return document.querySelector<HTMLElement>('.c-panel__title')?.focus();
      const next = now();
      const shown = next.get('panel');
      next.delete('panel');
      const from = next.toString();
      next.set('panel', id);
      // One opened here is swapped. One that came with a link, and may show nothing by now, is
      // taken out of its own entry first, so that Back closes the panel then too.
      const swap = shown !== null && (openedFrom !== undefined || shown !== panel);
      if (shown !== null && !swap) navigate(`?${from}`, { replace: true });
      go(next, { replace: swap, state: { openedFrom: openedFrom ?? from } });
    },
    closePanel() {
      const next = now();
      next.delete('panel');
      // Back to the entry it was opened from, unless a box was ticked since: that entry
      // would untick it.
      // shortcut: going Back, ticking a box, then Forward and Close shows that tick, because
      // the entry changed meanwhile. Always replace instead if anybody ever meets it.
      go(next, openedFrom === next.toString() ? 'back' : { replace: true });
    },
  };
}

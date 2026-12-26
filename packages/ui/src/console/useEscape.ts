// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect } from 'react';

/** The box somebody is typing in, if that is where the key went. */
export function textBox(e: KeyboardEvent): Element | null {
  return e.target instanceof Element ? e.target.closest('input:not([type=checkbox], [type=radio]), textarea, select') : null;
}

/** A terminal window that is on screen. It floats above the page and minds its own keys. */
function windowOnTop(): boolean {
  return [...document.querySelectorAll('.win-pos')].some((w) => w.getClientRects().length > 0);
}

/**
 * Escape for something that is part of the page: the detail panel, the filters on a phone.
 * Escape closes the topmost thing only, and menus, tooltips and dialogs are always above
 * these: they stop the key or mark it handled before it gets here.
 */
export function useEscape(active: boolean, onEscape: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || windowOnTop()) return;
      // In a box with something in it, Escape belongs to the box: a search clears, and
      // closing the panel around a half-written name would throw it away.
      if ((textBox(e) as HTMLInputElement | null)?.value) return;
      e.preventDefault();
      onEscape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onEscape]);
}

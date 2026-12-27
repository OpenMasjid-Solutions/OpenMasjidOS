// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useReducer, type RefObject } from 'react';

/** What opens the panel with this id, on the page it is part of. */
export const openerOf = (panel: HTMLElement | null, id: string) =>
  panel?.closest('.c-page')?.querySelector<HTMLElement>(`[data-opens="${CSS.escape(id)}"]`);

/**
 * An element and everything it is in, nearest first: where the focus can go once it has gone.
 * After a panel comes what opened it, and after a page its content, which takes the focus for it.
 */
export function trailOf(el: Element | null | undefined): HTMLElement[] {
  const trail: HTMLElement[] = [];
  for (let at = el as HTMLElement | null | undefined; at && at !== document.body; at = at.parentElement) {
    trail.push(at);
    const next = at.dataset.panel ? openerOf(at, at.dataset.panel) : at.querySelector<HTMLElement>(':scope > .c-page__content');
    if (next) trail.push(next);
  }
  return trail;
}

/** Nothing on the page has the focus: what had it was taken away. */
export const focusIsLost = () => !document.activeElement || document.activeElement === document.body;

/** Focus the first of these that takes it. One that has gone, is hidden or can't be focused lets it pass. */
export function giveFocus(trail: HTMLElement[]) {
  for (const [i, el] of trail.entries()) {
    if (!el.isConnected) continue;
    // What was pressed is brought back into view. The page around it stays where it is.
    el.focus({ preventScroll: i > 0 });
    if (document.activeElement === el) return holdFocus(trail.slice(i));
  }
}

let held: { on: HTMLElement; stop: () => void } | null = null;

/**
 * Until the focus moves on by itself: if what has it is taken off the page, the next in the
 * trail gets it. A list is read again after its dialog has closed, and the row may be gone then.
 */
export function holdFocus(trail: HTMLElement[]) {
  const on = trail[0];
  if (!on || held?.on === on) return;
  held?.stop();
  const watch = new MutationObserver(() => {
    if (on.isConnected && document.activeElement === on) return;
    held?.stop();
    if (!on.isConnected && focusIsLost()) giveFocus(trail);
  });
  watch.observe(document.body, { childList: true, subtree: true });
  held = {
    on,
    stop() {
      watch.disconnect();
      held = null;
    },
  };
}

/**
 * True while a control that was just turned off still has the focus. Native `disabled` would
 * drop it to the top of the page, so mark it `aria-disabled` and ignore it until the focus moves on.
 */
export function useHeld(ref: RefObject<HTMLElement>, off: boolean): boolean {
  const [, movedOn] = useReducer((n: number) => n + 1, 0);
  const holds = off && ref.current !== null && ref.current === document.activeElement;
  useEffect(() => {
    const el = holds ? ref.current : null;
    el?.addEventListener('blur', movedOn);
    return () => el?.removeEventListener('blur', movedOn);
  }, [holds, ref]);
  return holds;
}

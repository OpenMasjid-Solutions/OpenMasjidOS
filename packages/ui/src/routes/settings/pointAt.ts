// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

const WAIT_MS = 5_000;

/**
 * Take the reader to the setting that says this, as soon as the section has drawn it. The focus
 * goes to its label and never to its button: Enter pressed twice must not restart the server.
 * What isn't on the page (a feature nobody has set up) leaves the section as it opened.
 */
export function pointAt(pane: HTMLElement, words: string): () => void {
  const scroller = pane.parentElement!;
  const [top, focused] = [scroller.scrollTop, document.activeElement];
  const stop = () => {
    watch.disconnect();
    clearTimeout(timer);
  };
  const look = () => {
    const now = document.activeElement;
    // They have started on something themselves.
    if (scroller.scrollTop !== top || (now !== focused && pane.contains(now))) return stop();
    const says = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT, (n) =>
      n.nodeValue?.trim() === words && n.parentElement?.getClientRects().length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    ).nextNode()?.parentElement;
    if (!says) return;
    stop();
    const label =
      says.closest('.c-row')?.querySelector<HTMLElement>('.c-row__label > :not(:empty)') ??
      says.closest('.st-group, .c-card')?.querySelector<HTMLElement>('h2') ??
      says.closest<HTMLElement>('button') ?? // a tab of the section, still to be opened
      says;
    if (label.tabIndex < 0) label.tabIndex = -1; // one that couldn't take the focus now can
    label.focus({ preventScroll: true });
    label.scrollIntoView({ block: 'center' });
  };
  const watch = new MutationObserver(look);
  const timer = setTimeout(stop, WAIT_MS);
  watch.observe(pane, { childList: true, subtree: true, characterData: true });
  look();
  return stop;
}

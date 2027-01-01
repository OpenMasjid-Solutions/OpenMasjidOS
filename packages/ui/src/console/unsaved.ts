// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** The forms on screen with unsaved changes. One list for the whole page, so two of them ask once. */
const forms = new Set<object>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

/** Until the function it returns is called, leaving the page asks first. */
export function markUnsaved(): () => void {
  const form = {};
  forms.add(form);
  tell();
  return () => {
    forms.delete(form);
    tell();
  };
}

export const anyUnsaved = () => forms.size > 0;

export function onUnsavedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Whether going there loses what was typed. A filter, a panel or an anchor in the address does
 * not: a page with a form in its panel (Alerts, Files) keeps that open and asks by itself. Nor does
 * another place in the same app shown inside the dashboard, which asks by itself too.
 */
export function losesChanges(from: { pathname: string }, to: { pathname: string }): boolean {
  const app = (at: { pathname: string }) => /^\/apps\/[^/]+/.exec(at.pathname)?.[0] ?? at.pathname;
  return anyUnsaved() && app(from) !== app(to);
}

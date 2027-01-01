// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * What has unsaved changes. One list for the whole page, so two of them ask once. `kept`: an app
 * shown inside the dashboard, which stays loaded while the admin is elsewhere.
 */
const forms = new Set<{ kept: boolean }>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

/** Until the function it returns is called, leaving the page asks first. With `kept`, only signing out and closing the tab do. */
export function markUnsaved(kept = false): () => void {
  const form = { kept };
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
 * not: a page with a form in its panel (Alerts, Files) keeps that open and asks by itself.
 */
export function losesChanges(from: { pathname: string }, to: { pathname: string }): boolean {
  return [...forms].some((form) => !form.kept) && from.pathname !== to.pathname;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** The browser asks, in its own words, before a reload or a link takes this tab away. */
export function askBeforeUnload(): () => void {
  const ask = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener('beforeunload', ask);
  return () => window.removeEventListener('beforeunload', ask);
}

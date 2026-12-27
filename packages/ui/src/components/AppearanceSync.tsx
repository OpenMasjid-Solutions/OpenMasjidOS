// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Mirrors the dashboard's presentation prefs to the server (debounced) so apps
 * can read them at GET /api/public/appearance and match the masjid's look. The
 * prefs themselves still live in the browser (lib/prefs.ts); this is a one-way,
 * best-effort sync. Renders nothing.
 */
import { useEffect, useRef } from 'react';
import { usePrefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';

export function AppearanceSync() {
  const prefs = usePrefs();
  const update = trpc.settings.update.useMutation();
  const mutateRef = useRef(update.mutate);
  mutateRef.current = update.mutate;
  const firstRun = useRef(true);

  const { theme, accent, language } = prefs;

  useEffect(() => {
    // Skip the initial mount: a passive page load shouldn't overwrite the
    // server's appearance with this browser's prefs (it would also fight a
    // second browser). Only deliberate changes during the session sync.
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const id = setTimeout(() => {
      mutateRef.current({ appearance: { theme, accent, lang: language } });
    }, 600);
    return () => clearTimeout(id);
  }, [theme, accent, language]);

  return null;
}

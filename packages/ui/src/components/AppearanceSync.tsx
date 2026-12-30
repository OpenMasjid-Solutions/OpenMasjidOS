// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Keeps the dashboard's look and the server's copy of it together, so apps can match it
 * (GET /api/public/appearance). Theme, accent and language belong to each browser, and only a
 * change made here is sent. The style and the clock belong to the masjid, because every app shows
 * them: they are read back from the server when the dashboard opens. Renders nothing.
 */
import { useEffect, useRef } from 'react';
import { prefsStore, usePrefs, type Prefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';

const look = (p: Prefs) => ({
  theme: p.theme,
  accent: p.accent,
  lang: p.language,
  style: p.style,
  clock: { show: p.showClock, hour24: p.clock24h, timezone: p.timezone },
});

export function AppearanceSync() {
  const now = JSON.stringify(look(usePrefs()));
  const utils = trpc.useUtils();
  const update = trpc.settings.update.useMutation({
    scope: { id: 'appearance' }, // one after another, so the last change made is the last one kept
    onSuccess: (saved) => utils.settings.get.setData(undefined, saved),
  });
  const send = useRef(update.mutate);
  send.current = update.mutate;

  const saved = trpc.settings.get.useQuery().data?.appearance;
  /** The look the server need not be told: the one this browser opened with, or the last one sent. */
  const told = useRef(now);
  const settled = useRef(false);

  useEffect(() => {
    if (!saved) return;
    if (!settled.current) {
      settled.current = true;
      // Not over a change made while the answer was on its way.
      if (now === told.current) {
        const { style, clock } = saved;
        if (style) prefsStore.patch({ style });
        if (clock) prefsStore.patch({ showClock: clock.show, clock24h: clock.hour24, timezone: clock.timezone });
        const mine = look(prefsStore.get());
        told.current = JSON.stringify(mine);
        // From before the server kept a clock: it gets the one this browser has been showing, and
        // keeps its own of the rest.
        if (!clock) send.current({ appearance: { ...mine, theme: saved.theme, accent: saved.accent, lang: saved.lang } });
        return;
      }
    }
    const current = prefsStore.get();
    const next = JSON.stringify(look(current));
    if (next === told.current) return;
    told.current = next;
    // At once, not after a pause: an app opens in this same tab, and would take a waiting change with it.
    send.current({ appearance: look(current) });
  }, [now, saved]);

  return null;
}

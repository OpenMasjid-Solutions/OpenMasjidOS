// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Where a device, or something to do with it, is inside its own app. Every one of these only
 * opens the place: the app asks before it changes anything. Settled with Display and Kiosk
 * (docs/APP_MANIFEST_SPEC.md, "Links into an app"), so change them together. React-free, so
 * a core test can check it.
 */
import type { Device } from './devices';

/** Display: the form for a new camera or encoder. */
export const ADD_SOURCE = '/?page=media&open=add';
/** Kiosk: the panel for a new kiosk. */
export const PAIR_KIOSK = '/?go=kiosks&open=pair';

/** `open`: also open what changes a screen, puts a camera on one, or flashes a kiosk. */
export function deviceTarget(d: Pick<Device, 'id' | 'kind' | 'parentId'>, open?: 'change' | 'show' | 'flash'): string {
  // An id is the app's own text. URLSearchParams takes any of it; encodeURIComponent throws on some.
  const to = (place: Record<string, string>) => `/?${new URLSearchParams(open ? { ...place, open } : place)}`;
  switch (d.kind) {
    case 'screen':
      return to({ screen: d.id });
    case 'camera':
    case 'encoder':
      return to({ source: d.id });
    case 'timetable':
      return to({ timetable: d.id });
    case 'kiosk':
      return to({ go: 'kiosks', item: d.id });
    case 'reader': // a reader has no place of its own: it is on its kiosk's card
      return to(d.parentId === undefined ? { go: 'kiosks' } : { go: 'kiosks', item: d.parentId });
  }
}

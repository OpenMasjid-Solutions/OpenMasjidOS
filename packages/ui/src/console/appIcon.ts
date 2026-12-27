// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The apps that have a symbol of our own (components/AppIcon.tsx draws them). A new one starts here. */
const KNOWN = ['display', 'donations', 'companion', 'kiosk', 'students', 'whatsapp', 'openwa'] as const;
export type KnownApp = (typeof KNOWN)[number];

/** By the app's id. A copy the masjid added itself counts too: `custom-openmasjid-kiosk-2` is a kiosk,
 *  but `custom-kiosk` is only something somebody called "Kiosk". */
export function knownApp(id: string): KnownApp | undefined {
  const name = id.replace(/^(?:(?:custom|community)-)?openmasjid-/, '').replace(/-\d+$/, '');
  return KNOWN.find((known) => known === name);
}

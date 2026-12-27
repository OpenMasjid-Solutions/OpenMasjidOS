// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { Box, GraduationCap, Heart, MessageCircle, Smartphone, Tablet, Tv, type LucideIcon } from 'lucide-react';

/** One plain symbol for each app we know. A new one goes here and nowhere else. */
const ICONS = new Map<string, LucideIcon>([
  ['display', Tv],
  ['donations', Heart],
  ['companion', Smartphone],
  ['kiosk', Tablet],
  ['students', GraduationCap],
  ['whatsapp', MessageCircle],
  ['openwa', MessageCircle],
]);

/** By the app's id. A copy the masjid added itself counts too: `custom-openmasjid-kiosk-2` is a kiosk. */
export function appIcon(id: string): LucideIcon {
  const known = id.replace(/^(?:custom|community)-/, '').replace(/^openmasjid-/, '').replace(/-\d+$/, '');
  return ICONS.get(known) ?? Box;
}

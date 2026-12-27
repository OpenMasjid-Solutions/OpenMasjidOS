// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The totals given through the masjid's own apps, for the dashboard. Totals only: never a donor, never one gift. */

export const GIVING_RANGES = ['24h', '7d', '30d'] as const;
export type GivingRange = (typeof GIVING_RANGES)[number];

/** What every giving app reported in ONE currency, added together. Amounts are whole minor units. */
export interface GivingTotal {
  /** Lower case, such as "usd". */
  currency: string;
  /** How many digits of a minor unit are after the point: 2 for usd, 0 for jpy, 3 for kwd. */
  decimals: number;
  /** The names of the apps in this total. */
  apps: string[];
  /** Those of them that are using Stripe's test mode, so what they report is not real money. */
  testApps: string[];
  today: number;
  month: number;
  /** Oldest first: 24 hours, or 7 or 30 days. The last is still filling. */
  series: { at: string; total: number; count: number }[];
}

export interface Giving {
  /** Installed apps that take donations. None: the dashboard has no money block at all. */
  installed: number;
  /** One for each currency. */
  totals: GivingTotal[];
  /** Installed apps whose figures are missing from `totals`, and why. */
  missing: { id: string; name: string; why: 'stopped' | 'unreachable' | 'too-old' }[];
}

export async function getGiving(_range: GivingRange): Promise<Giving> {
  return { installed: 0, totals: [], missing: [] };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The totals given through the masjid's own apps, for the dashboard. Totals only: never a donor, never one gift.
 *
 *   POST /fabric/giving/stats  { "v": 1, "range": "24h" | "7d" | "30d" }
 *
 * How the apps are asked, and what is logged of it, is fabric/ask.ts.
 */
import { z } from 'zod';
import { askApps, shared } from '../fabric/ask';
import { currencyDecimals } from '../stripe/disputes';

/** The Fabric capability an app declares to be asked. The broker refuses it (fabric/appLink.ts):
 *  only the platform asks, never another app. */
export const GIVING_CAPABILITY = 'giving-stats';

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
  /** One for each currency, the currency of the app installed first at the top. */
  totals: GivingTotal[];
  /** Installed apps whose figures are missing from `totals`, and why. */
  missing: { id: string; name: string; why: 'stopped' | 'unreachable' | 'too-old' }[];
}

/**
 * Version 1 of an app's reply. An app is a separate program and this is money, so one wrong
 * field refuses the whole reply: a total that is half right would still look right.
 */
const reply = (buckets: number) =>
  z.object({
    v: z.literal(1),
    currency: z.string().regex(/^[a-z]{3}$/),
    testMode: z.boolean(),
    // z.int() is a safe integer. After refunds, so any of these can be below zero.
    todayMinor: z.int(),
    monthMinor: z.int(),
    series: z
      .array(z.object({ at: z.iso.datetime({ offset: true }).max(40), totalMinor: z.int(), count: z.int().min(0) }))
      .length(buckets)
      .refine((s) => s.every((b, i) => i === 0 || Date.parse(b.at) > Date.parse(s[i - 1]!.at))),
  });
const REPLY = { '24h': reply(24), '7d': reply(7), '30d': reply(30) };

export async function collectGiving(range: GivingRange, limits?: Parameters<typeof askApps>[1]): Promise<Giving> {
  const apps = await askApps(
    {
      label: 'Giving',
      capability: GIVING_CAPABILITY,
      path: '/fabric/giving/stats',
      body: { v: 1, range },
      read: (said) => REPLY[range].safeParse(said).data ?? null,
    },
    limits,
  );

  const giving: Giving = { installed: 0, totals: [], missing: [] };
  for (const { id, name, answer } of apps) {
    if (!answer) continue;
    giving.installed++;
    if (answer.status !== 'ok') {
      giving.missing.push({ id, name, why: answer.status });
      continue;
    }
    const { currency, testMode, todayMinor, monthMinor, series } = answer.value;
    let total = giving.totals.find((t) => t.currency === currency);
    if (!total) {
      total = {
        currency,
        decimals: currencyDecimals(currency),
        apps: [],
        testApps: [],
        today: 0,
        month: 0,
        series: series.map(({ at }) => ({ at, total: 0, count: 0 })),
      };
      // So in the order the apps were installed. The biggest first would mean comparing two
      // currencies, and the charts would change places as money came in.
      giving.totals.push(total);
    }
    total.apps.push(name);
    if (testMode) total.testApps.push(name);
    total.today += todayMinor;
    total.month += monthMinor;
    // By place, not by time: in some time zones one app's hours start 30 minutes after another's.
    for (const [i, bucket] of total.series.entries()) {
      bucket.total += series[i]!.totalMinor;
      bucket.count += series[i]!.count;
    }
  }
  return giving;
}

/**
 * Every ask makes an app add up a month of gifts and look at its Stripe accounts, so tabs that ask
 * together share one answer. No longer than this, because it is also how long a new gift stays off
 * the chart, and how long an app that was just switched on is still called stopped.
 */
const CACHE_MS = 15_000;
const latest = {
  '24h': shared(() => collectGiving('24h'), CACHE_MS),
  '7d': shared(() => collectGiving('7d'), CACHE_MS),
  '30d': shared(() => collectGiving('30d'), CACHE_MS),
};

export function getGiving(range: GivingRange, now?: number): Promise<Giving> {
  return latest[range](now);
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Platform settings the SERVER owns: the custom-apps gate and the terminal toggles
 * (security-relevant), the mirror of the dashboard's presentation prefs that apps
 * read (`appearance`), the notification webhook, and the masjid's own details. The update
 * channel is NOT changed here — that is system.setUpdateChannel (CLAUDE.md §13.4). Prayer
 * times, and how they are worked out, never live here.
 */
import { z } from 'zod';
import { router, protectedProcedure } from '../trpc';
import { getSettings, updateSettings } from '../../settings/store';
import { stopFrames } from '../../system/embed';
import { toDigits } from '../../util/phone';

/** One line of plain text. `is` names the field, because the message is all the admin sees. */
const line = (is: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${is} is too long. Please keep it under ${max} characters.`)
    .refine((v) => !/\p{Cc}/u.test(v), `${is} has a character in it that can't be used. Please type it again.`);

/** A place, such as Europe/London. Intl also takes "+05:30", which knows no summer time. */
function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return /^[a-z]/i.test(zone);
  } catch {
    return false;
  }
}

function isWebsite(address: string): boolean {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') && !url.username && !url.password && !/[\s<>"\\]/.test(address);
  } catch {
    return false;
  }
}

const degrees = (is: string, most: number) => {
  const message = `The ${is} is a number between -${most} and ${most}.`;
  return z.number({ message }).min(-most, message).max(most, message).nullable();
};

/** Every field may be empty, which means not filled in. One left out keeps what is stored. */
const masjidProfile = z
  .object({
    name: line('The name', 120),
    address: line('The address', 300),
    timezone: line('The time zone', 64).refine((v) => v === '' || isTimeZone(v), "That time zone isn't one we know. Please choose it from the list."),
    currency: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^([a-z]{3})?$/, 'The currency is three letters, such as USD. Please choose it from the list.'),
    email: line('The email', 254).refine((v) => v === '' || z.string().email().safeParse(v).success, 'Please enter a valid email address.'),
    phone: line('The phone number', 24)
      .refine((v) => v === '' || toDigits(v) !== null, "That phone number doesn't look right. Please check the country code and the number.")
      .transform((v) => toDigits(v) ?? ''),
    website: line('The website', 300)
      .transform((v) => (v === '' || v.includes('://') ? v : `https://${v}`))
      .refine((v) => v === '' || isWebsite(v), "That website address doesn't look right. It should be like https://example.org."),
    latitude: degrees('latitude', 90),
    longitude: degrees('longitude', 180),
  })
  .partial()
  // They are one place, so they come together: both numbers, both empty or both left out.
  .refine((p) => typeof p.latitude === typeof p.longitude, 'Please fill in both the latitude and the longitude, or leave both empty.');

export const settingsRouter = router({
  get: protectedProcedure.query(() => getSettings()),

  update: protectedProcedure
    .input(
      z.object({
        allowCustomApps: z.boolean().optional(),
        webTerminal: z.boolean().optional(),
        rootTerminal: z.boolean().optional(),
        oneDashboardPilot: z.boolean().optional(),
        // The channel is NOT settable here. Switching it has side effects — the
        // catalog must be re-read before we commit, and every installed app then
        // needs moving — so it goes through system.setUpdateChannel, which does that
        // in the right order and refuses rather than half-switching. Accepting it
        // here as a plain field would let the UI persist a channel whose catalog we
        // have never successfully read.
        // Presentation mirror, synced from the dashboard so apps can inherit it. A tab from
        // before an update may still send a wallpaper with it: ignored, never refused, so
        // this must not become a strictObject.
        appearance: z
          .object({
            theme: z.enum(['system', 'dark', 'light']),
            accent: z.string().max(32),
            lang: z.string().max(16),
            // Left out by a tab from before an update, which must not reset them.
            style: z.enum(['colorful', 'plain']).optional(),
            clock: z
              .object({
                show: z.boolean(),
                hour24: z.boolean(),
                // One this server doesn't know is no reason to refuse the rest: the clock then shows the browser's own.
                timezone: z.string().max(64).refine((v) => v === '' || isTimeZone(v)).catch(''),
              })
              .optional(),
          })
          .optional(),
        notifications: z
          .object({
            enabled: z.boolean(),
            type: z.enum(['slack', 'discord', 'generic']),
            // A webhook URL the platform POSTs to. http(s) only (LAN webhooks
            // are allowed); apps never see it.
            url: z
              .string()
              .max(2048)
              .refine((v) => v === '' || /^https?:\/\//i.test(v), 'Must be an http(s) URL.'),
            label: z.string().max(80),
          })
          .optional(),
      }),
    )
    .mutation(({ input }) => {
      const saved = updateSettings({ ...input, appearance: { ...getSettings().appearance, ...input.appearance } });
      if (!saved.oneDashboardPilot) stopFrames(); // at once, live connections too
      return saved;
    }),

  /** Changes nothing in any app: they read it (GET /api/fabric/masjid) and keep their own copy. */
  saveMasjid: protectedProcedure.input(masjidProfile).mutation(({ input }) => updateSettings({ masjid: { ...getSettings().masjid, ...input } }).masjid),
});

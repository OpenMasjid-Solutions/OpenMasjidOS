// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What an app says about its devices: version 1 of the `topology` contract
 * (docs/APP_MANIFEST_SPEC.md, "Topology").
 *
 * An app is a separate program, so its reply is checked here before anything reaches the
 * dashboard: unknown fields are dropped, every list and every string is bounded, and one
 * bad device costs that device, not the rest. The types come from these schemas.
 */
import { z } from 'zod';

/** The Fabric capability an app declares to appear on the map. The broker refuses it
 *  (fabric/appLink.ts): only the platform asks, never another app. */
export const TOPOLOGY_CAPABILITY = 'topology';

const MAX_DEVICES = 500;
const MAX_LINKS = 2000; // schedules times screens, so well above the devices
const MAX_LINK_URL = 300;

/**
 * Words to show. A name that is too long is still a name, so it is cut. Control characters
 * and the ones that turn the direction of the text around them become spaces: escaping HTML
 * does nothing about either. What is left has to be something a person can see.
 */
export const text = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, ' ').trim().slice(0, max))
    .refine((s) => /[\p{L}\p{N}\p{P}\p{S}]/u.test(s));
/** A detail that is missing or wrong is left out. It never costs the device. */
const detail = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

/**
 * A camera address with everything but the scheme, host and port hidden behind bullets.
 *
 * The app masks it. This is the core refusing to pass on one that is not: an allow-list of
 * what may be showing, because "is this path a password?" has no answer (`/live` and
 * `/Xk29fQ` look alike, and on some cameras the path IS the only password). So any path,
 * query, login or percent-escape that is not a bullet fails.
 */
const MASKED_LINK =
  /^[a-z][a-z0-9+.-]*:\/\/(?:•+(?::•+)?@)?(?:[a-z0-9._-]+|\[[0-9a-f:.]+\]|•+)(?::\d{1,5})?[/?&=#•]*$/i;

export function isMaskedLink(link: string): boolean {
  return link.length <= MAX_LINK_URL && MASKED_LINK.test(link); // the length first: it bounds the regex
}

const device = z.object({
  /** Unique inside the app, not across apps. */
  id: z.string().min(1).max(128),
  kind: z.enum(['timetable', 'camera', 'encoder', 'screen', 'kiosk', 'reader']),
  name: text(120),
  room: detail(text(120)),
  // A state we have never heard of is one we can't tell, not a device to hide.
  state: z.enum(['ok', 'attention', 'offline', 'idle', 'unknown']).catch('unknown'),
  reason: detail(
    z.enum(['off', 'disabled', 'not-mapped', 'no-picture', 'not-seen', 'battery-low', 'not-connected', 'cannot-tell']),
  ),
  /** A reader's kiosk. */
  parentId: detail(z.string()),
  quality: detail(z.enum(['720p', '1080p'])),
  mode: detail(z.enum(['direct', 'normalize'])),
  /** Masked, always (isMaskedLink). */
  link: detail(z.string().refine(isMaskedLink)),
  /** Card readers only, 0 to 100. null = not reported (a reader says -1). */
  battery: z.number().min(0).max(100).nullable().optional().catch(null),
  lastSeen: detail(z.iso.datetime({ offset: true }).max(40)),
  version: detail(text(64)),
  serial: detail(text(64)),
  rotation: detail(z.enum(['0', '90', '180', '270'])),
  /**
   * A screen's next change by itself. `contentId` is the source it will show, null when it
   * turns off. `null` instead of all this: nothing is planned in the next 7 days. Not there:
   * the app doesn't say.
   */
  next: detail(
    z
      .object({
        at: z.number().min(0).max(8.64e15),
        contentId: z.string().max(128).nullable(),
        why: z.enum(['default', 'schedule', 'override']),
        ruleName: detail(text(120)),
      })
      .nullable(),
  ),
});

const link = z.object({
  /** Source id → screen id. */
  from: z.string(),
  to: z.string(),
  type: z.enum(['shows', 'scheduled']),
  why: detail(z.enum(['default', 'schedule', 'override'])),
  ruleName: detail(text(120)),
  /** Epoch ms; null = until somebody changes it back. The bound is the last real Date. */
  until: detail(z.number().min(0).max(8.64e15).nullable()),
  /** 0 = Sunday. */
  days: detail(z.array(z.number().int().min(0).max(6)).max(7)),
  start: detail(text(16)),
  end: detail(text(16)),
});

const reply = z.object({ v: z.literal(1), devices: z.array(z.unknown()), links: z.array(z.unknown()) });

export type TopologyDevice = z.infer<typeof device>;
export type TopologyLink = z.infer<typeof link>;
export interface AppTopologyV1 extends z.infer<typeof reply> {
  devices: TopologyDevice[];
  links: TopologyLink[];
}

/** The items that are well formed, from the first `max`. */
const keep = <T>(schema: z.ZodType<T>, items: unknown[], max: number): T[] =>
  items.slice(0, max).flatMap((item) => {
    const r = schema.safeParse(item);
    return r.success ? [r.data] : [];
  });

const SOURCES: ReadonlySet<string | undefined> = new Set(['timetable', 'camera', 'encoder']);

/**
 * An app's parsed JSON as a snapshot: 'too-old' when it speaks another version, null when
 * it is not one at all. `leftOut`: a device or a link was not usable. `unmasked`: a camera
 * address was sent that is not masked, which its author needs to hear about.
 */
export function readSnapshot(
  raw: unknown,
): { snapshot: AppTopologyV1; leftOut: boolean; unmasked: boolean } | 'too-old' | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  if ((raw as { v?: unknown }).v !== 1) return 'too-old';
  const parsed = reply.safeParse(raw);
  if (!parsed.success) return null;

  const byId = new Map<string, TopologyDevice>();
  for (const d of keep(device, parsed.data.devices, MAX_DEVICES)) if (!byId.has(d.id)) byId.set(d.id, d);
  // Nothing usable in a list that was not empty is a broken app, not a masjid with no screens.
  if (byId.size === 0 && parsed.data.devices.length > 0) return null;

  // Only a reader hangs off anything, and only off a kiosk; only a source goes to a screen.
  // So no reference points nowhere, and the map can never be handed a loop.
  const kindOf = (id: string | undefined) => byId.get(id ?? '')?.kind;
  const devices = [...byId.values()].map((d) =>
    d.kind === 'reader'
      ? { ...d, parentId: kindOf(d.parentId) === 'kiosk' ? d.parentId : undefined }
      : { ...d, parentId: undefined, battery: undefined },
  );
  for (const d of devices) if (d.kind !== 'screen') delete d.next;
  const links = keep(link, parsed.data.links, MAX_LINKS).filter((l) => SOURCES.has(kindOf(l.from)) && kindOf(l.to) === 'screen');

  return {
    snapshot: { v: 1, devices, links },
    leftOut: devices.length < parsed.data.devices.length || links.length < parsed.data.links.length,
    unmasked: parsed.data.devices.slice(0, MAX_DEVICES).some((d) => {
      const sent = (d as { link?: unknown } | null)?.link;
      return typeof sent === 'string' && /[^•]/.test(sent) && !isMaskedLink(sent); // nothing but bullets shows nothing
    }),
  };
}

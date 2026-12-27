// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What the map and the device list both work out from `topology.get`. React-free, so a core
 * test can check it (packages/ui has no test runner).
 */
import type { RouterOutputs } from '../lib/types';

export type TopologyApp = RouterOutputs['topology']['get']['apps'][number];
type Snapshot = NonNullable<TopologyApp['snapshot']>;
export type DeviceKind = Snapshot['devices'][number]['kind'];

/** An app's own ids are unique inside that app only. This one is unique on the page, and is what `?panel=` holds. */
export const deviceKey = (appId: string, deviceId: string) => `${appId}:${deviceId}`;

/** A device, and the app that told us about it. `parentKey`: a reader's kiosk. */
export type Device = Snapshot['devices'][number] & { key: string; parentKey?: string; app: TopologyApp };
/** `from` and `to` are device keys here. */
export type DeviceLink = Snapshot['links'][number];

/**
 * An app that stops answering keeps its devices on the page, as "can't tell": Display
 * restarting must neither empty the map nor turn every screen red. `memory` is each app's last
 * good answer. One too old to answer never had one.
 */
export function withLastKnown(apps: TopologyApp[], memory: Map<string, Snapshot>): TopologyApp[] {
  return apps.map((app) => {
    if (app.snapshot) memory.set(app.id, app.snapshot);
    const last = !app.snapshot && app.status !== 'too-old' && memory.get(app.id);
    if (!last) return app;
    const devices = last.devices.map((d) => ({ ...d, state: 'unknown' as const, reason: 'cannot-tell' as const, battery: undefined }));
    return { ...app, snapshot: { ...last, devices } };
  });
}

/** A link's device that isn't here any more. Not said while its app can't be asked: it may still be there. */
export const hasGone = (key: string, { apps, devices }: { apps: TopologyApp[]; devices: Device[] }): boolean =>
  !devices.some((d) => d.key === key) && !apps.some((app) => !app.snapshot && key.startsWith(deviceKey(app.id, '')));

/** "2 days ago", in the reader's language. */
export function ago(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  const seconds = (then - now) / 1000;
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (seconds > -60) return relative.format(0, 'second');
  if (seconds > -3600) return relative.format(Math.ceil(seconds / 60), 'minute');
  if (seconds > -86_400) return relative.format(Math.ceil(seconds / 3600), 'hour');
  // By the calendar: 47 hours ago is never "yesterday".
  const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
  return relative.format(Math.round((midnight(then) - midnight(now)) / 86_400_000), 'day');
}

/** Every device and link of every app, in the order they came. */
export function flatten(apps: TopologyApp[]): { devices: Device[]; links: DeviceLink[] } {
  return {
    devices: apps.flatMap((app) =>
      (app.snapshot?.devices ?? []).map((d) => ({
        ...d,
        key: deviceKey(app.id, d.id),
        parentKey: d.parentId === undefined ? undefined : deviceKey(app.id, d.parentId),
        app,
      })),
    ),
    links: apps.flatMap((app) =>
      (app.snapshot?.links ?? []).map((l) => ({ ...l, from: deviceKey(app.id, l.from), to: deviceKey(app.id, l.to) })),
    ),
  };
}

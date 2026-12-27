// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What the device list works out from the devices on the map: one row each, a card reader
 * folded into its kiosk. React-free, so a core test can check it (packages/ui has no test
 * runner).
 */
import type { Device, DeviceKind, DeviceLink } from '../topology/devices';

/** The kinds with a row. A timetable is a picture, not a device: only the map shows those. */
export const LISTED = ['screen', 'kiosk', 'camera', 'encoder', 'reader'] as const satisfies readonly DeviceKind[];

export interface DeviceRow {
  device: Device;
  /** A kiosk's card readers, the one in most trouble first. */
  readers: Device[];
  /** For the dot, the filter and the order. A kiosk that is fine needs attention while its reader does. */
  state: Device['state'];
  /** The one the status words are about: the device, or that reader. */
  about: Device;
  /** What a screen shows, or the screens a camera or encoder is on. */
  linked: Device[];
}

const ORDER = { offline: 0, attention: 1, unknown: 2, ok: 3, idle: 4 } satisfies Record<Device['state'], number>;
const worstFirst = (a: { state: Device['state'] }, b: { state: Device['state'] }) => ORDER[a.state] - ORDER[b.state];

/** Something somebody should go and see to. The dot on the rail says there is one. */
export const needsALook = (d: Device) => d.kind !== 'timetable' && (d.state === 'offline' || d.state === 'attention');

/** "Display", as the top bar and the map call it. With every row starting "OpenMasjid", a narrow column can't tell two apps apart. */
export const shortName = (app: { name: string }) => app.name.replace(/^OpenMasjid\s+/, '');

/** What to say of an app that isn't running, as far as we know: Docker couldn't be asked about an unread one, so it may be fine. */
export const offWords = (app: { unread?: true }) => (app.unread ? 'console.device.state.unknown' : 'console.apps.off');

export function deviceRows(devices: Device[], links: DeviceLink[]): DeviceRow[] {
  const byKey = new Map(devices.map((d) => [d.key, d]));
  return devices
    .filter((d) => d.kind !== 'timetable' && d.parentKey === undefined)
    .map((device): DeviceRow => {
      const readers = devices.filter((d) => d.parentKey === device.key).sort(worstFirst);
      const trouble = device.state === 'ok' ? readers.find(needsALook) : undefined;
      const linked = links
        .filter((l) => l.type === 'shows' && (l.from === device.key || l.to === device.key))
        .flatMap((l) => byKey.get(l.from === device.key ? l.to : l.from) ?? []);
      return { device, readers, state: trouble ? 'attention' : device.state, about: trouble ?? device, linked };
    })
    .sort(worstFirst);
}

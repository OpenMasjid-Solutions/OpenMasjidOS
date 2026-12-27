// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { CalendarClock, Cable, Cctv, Nfc, Tablet, Tv, type LucideIcon } from 'lucide-react';
import { format } from '../components/Clock';
import type { Status } from '../console/types';
import { isolate } from '../lib/activity-rows';
import { usePrefs } from '../lib/prefs';
import { ago, deviceKey, type Device, type DeviceKind, type DeviceLink } from './devices';
import { mapping, weekTime } from './graph';

export const KIND_ICON: Record<DeviceKind, LucideIcon> = {
  timetable: CalendarClock,
  camera: Cctv,
  encoder: Cable,
  screen: Tv,
  kiosk: Tablet,
  reader: Nfc,
};

/** What the map and the device list call things, so the two never disagree. */
export function useDeviceWords() {
  const { t } = useTranslation();
  const { clock24h, timezone } = usePrefs();

  const kinds: Record<DeviceKind, string> = {
    timetable: t('console.device.kind.timetable'),
    camera: t('console.device.kind.camera'),
    encoder: t('console.device.kind.encoder'),
    screen: t('console.device.kind.screen'),
    kiosk: t('console.device.kind.kiosk'),
    reader: t('console.device.kind.reader'),
  };
  const states: Record<Status, string> = {
    ok: t('console.device.state.ok'),
    attention: t('console.device.state.attention'),
    offline: t('console.device.state.offline'),
    idle: t('console.device.state.idle'),
    unknown: t('console.device.state.unknown'),
  };

  /** Lit up but wanting a look, with no reason code: Display sends that when its prayer times are out of date. */
  const staleTimes = (d: Device) => d.kind === 'screen' && d.state === 'attention' && !d.reason;

  /** A time alone is read as the next one, so a later one has its day as well. */
  const moment = (at: number) => {
    const { date, time } = format(new Date(at), clock24h, timezone);
    return at - Date.now() < 86_400_000 ? time : `${date}, ${time}`;
  };

  /** Why a screen shows what it shows. */
  function why(link: Pick<DeviceLink, 'why' | 'ruleName' | 'until'>): string {
    if (link.why === 'schedule')
      return link.ruleName ? t('console.device.why.schedule', { rule: link.ruleName }) : t('console.device.why.onSchedule');
    if (link.why === 'override')
      return link.until == null ? t('console.device.why.byHand') : t('console.device.why.byHandUntil', { time: moment(link.until) });
    return t('console.device.why.usual');
  }

  /** When a scheduled link starts and ends: "Fri, 12:45 PM to 6:00 PM". Null when the app did not say. */
  function when(link: DeviceLink): string | null {
    // A wall-clock time at the masjid, not a moment: 2023-01-01 was a Sunday, read and written in UTC.
    const at = (time?: string) => {
      const [, h, m] = /^(\d{1,2}):(\d{2})$/.exec(time ?? '') ?? [];
      return h ? format(new Date(Date.UTC(2023, 0, 1, Number(h), Number(m))), clock24h, 'UTC').time : null;
    };
    const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
    const days = [...new Set(link.days ?? [])].sort((a, b) => a - b);
    const which =
      days.length === 0 || days.length === 7
        ? t('console.device.when.everyDay')
        : new Intl.ListFormat(undefined, { type: 'unit' }).format(days.map((d) => day.format(new Date(Date.UTC(2023, 0, 1 + d)))));
    const start = at(link.start);
    const end = at(link.end);
    if (!start) return null;
    return end ? t('console.device.when.fromTo', { days: which, start, end }) : t('console.device.when.from', { days: which, start });
  }

  /** "2:00 PM: Lecture encoder. Schedule: Friday lecture". `off`: it turns off; no `source`: we don't know to what. */
  function change(time: string, { off, source, link }: { off?: boolean; source?: Device; link: Parameters<typeof why>[0] }): string {
    const what = off
      ? t('console.device.next.off', { time })
      : source
        ? t('console.device.next.shows', { time, what: isolate(source.name) })
        : time;
    // Off is not anybody's "usual content".
    return off && link.why === 'default' ? what : t('console.device.next.why', { change: what, why: why(link) });
  }

  /**
   * What a screen changes to by itself, and when. Null when the app didn't say. `devices`: all
   * of them, for the name.
   */
  function nextChange({ next, app }: Device, devices: Device[]): string | null {
    if (next === null) return t('console.device.next.none');
    // One that has passed is an old answer: what the app says next will have another.
    if (!next || next.at <= Date.now()) return null;
    const source = devices.find((d) => d.key === deviceKey(app.id, next.contentId ?? ''));
    return change(moment(next.at), { off: next.contentId === null, source, link: next });
  }

  return {
    ago,
    why,
    when,
    nextChange,
    /** The same, and from a Display too old to say, what this screen's schedules do next. */
    nextOrScheduled(d: Device, devices: Device[], links: DeviceLink[]): string | null {
      // Nothing changes by itself while its app is off, and what one that doesn't answer will do is a guess.
      if (d.app.status !== 'ok') return null;
      const said = nextChange(d, devices);
      if (said) return said;
      const { next } = mapping(links, d.key, weekTime(timezone));
      const time = next && when(next);
      return time ? change(time, { source: devices.find((x) => x.key === next.from), link: { ...next, why: 'schedule' } }) : null;
    },
    kind: (kind: DeviceKind) => kinds[kind],
    state: (state: Status) => states[state],
    /** Every reader comes with the same English name, so it is called by its kind. */
    name: (d: Device) => (d.kind === 'reader' ? kinds.reader : d.name),

    /** The state in a few words, saying why when we know: "Battery 18%", "Last seen 2 days ago". */
    status(d: Device): string {
      if (staleTimes(d)) return t('console.device.reason.staleTimes');
      switch (d.reason) {
        case 'off':
        case 'disabled':
          return t('console.device.reason.off');
        case 'not-mapped':
          return t('console.device.reason.notMapped');
        case 'no-picture':
          return t('console.device.reason.noPicture');
        case 'not-seen':
          return d.lastSeen ? t('console.device.reason.lastSeen', { ago: ago(d.lastSeen) }) : states.offline;
        case 'battery-low':
          return d.battery == null ? t('console.device.reason.batteryLow') : t('console.device.reason.battery', { n: d.battery / 100 });
        case 'not-connected':
          return t('console.device.reason.notConnected');
        default:
          return states[d.state];
      }
    },

    /** What to do about it, for the panel. Null when there is nothing to do. */
    help(d: Device): string | null {
      const app = d.app.name;
      if (d.state === 'unknown') {
        // The app did answer: it is the app that can't tell, and the state says that already.
        if (d.app.status === 'ok') return null;
        return d.app.status === 'stopped' ? t('console.map.appOff', { app }) : t('console.device.help.unknown', { app });
      }
      if (staleTimes(d)) return t('console.device.help.staleTimes', { app });
      switch (d.reason) {
        case 'no-picture':
          return t('console.device.help.noPicture');
        case 'not-seen':
          return d.kind === 'screen' ? t('console.device.help.screenNotSeen') : t('console.device.help.notSeen');
        case 'battery-low':
          return t('console.device.help.batteryLow');
        case 'not-connected':
          return t('console.device.help.notConnected');
      }
      if (d.state === 'offline') return d.kind === 'screen' ? t('console.device.help.screenNotSeen') : t('console.device.help.notSeen');
      return d.state === 'attention' ? t('console.device.help.attention', { app }) : null;
    },
  };
}

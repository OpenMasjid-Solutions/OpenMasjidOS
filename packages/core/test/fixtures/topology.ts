// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * `topology.get` answers for working on the console without a Display or a Kiosk. Every
 * name, address and serial number is invented.
 *
 * It must never ship, and being in the test folder does not stop a page from importing it:
 * the build would put this masjid in the product without a word. In `packages/ui/src` load
 * it only with `await import()` behind `import.meta.env.DEV` (topology.test.ts checks).
 *
 * Treat `generatedAt` as "now" when showing how long ago a device was last seen.
 */
import type { TopologyResult } from '../../src/topology/collect';
import type { AppTopologyV1 } from '../../src/topology/snapshot';

const FRIDAY = [5];

const display: AppTopologyV1 = {
  v: 1,
  devices: [
    { id: 'tt-main', kind: 'timetable', name: 'Main timetable', state: 'ok', quality: '1080p' },
    { id: 'tt-foyer', kind: 'timetable', name: 'Foyer timetable', state: 'ok', quality: '720p' },
    { id: 'cam-imam', kind: 'camera', name: 'Imam camera', state: 'ok', quality: '1080p', mode: 'normalize', link: 'rtsps://••••••@10.0.20.11:7441/••••••' },
    { id: 'cam-hall', kind: 'camera', name: 'Main hall camera', state: 'ok', quality: '1080p', mode: 'normalize', link: 'rtsps://••••••@10.0.20.12:7441/••••••' },
    // Direct sources are passed on as they come, so Display has no quality to give.
    { id: 'cam-park', kind: 'camera', name: 'Car park camera', state: 'idle', reason: 'not-mapped', mode: 'direct', link: 'rtsp://••••••@10.0.20.13:554/••••••' },
    { id: 'enc-lec', kind: 'encoder', name: 'Lecture encoder', state: 'idle', reason: 'not-mapped', mode: 'direct', link: 'rtsp://10.0.20.31:554/••••••' },
    { id: 'enc-class', kind: 'encoder', name: 'Classroom encoder', state: 'ok', mode: 'direct', link: 'rtsp://10.0.20.32:554/••••••' },
    { id: 'tv-main', kind: 'screen', name: 'Main hall screen', room: 'Main hall', state: 'ok', next: { at: Date.UTC(2026, 11, 25, 19, 0), contentId: 'enc-lec', why: 'schedule', ruleName: 'Friday lecture' } },
    { id: 'tv-foyer', kind: 'screen', name: 'Foyer screen', room: 'Foyer', state: 'ok', next: { at: Date.UTC(2026, 11, 25, 19, 0), contentId: 'enc-lec', why: 'schedule', ruleName: 'Friday lecture' } },
    { id: 'tv-sisters', kind: 'screen', name: "Sisters' screen", room: "Sisters' hall", state: 'ok', next: { at: Date.UTC(2026, 11, 25, 18, 0), contentId: 'tt-foyer', why: 'default' } },
    { id: 'tv-over', kind: 'screen', name: 'Overflow screen', room: 'Overflow room', state: 'ok', next: { at: Date.UTC(2026, 11, 25, 18, 0), contentId: null, why: 'default' } },
    { id: 'tv-class1', kind: 'screen', name: 'Classroom screen', room: 'Classroom 1', state: 'ok', next: null },
    { id: 'tv-office', kind: 'screen', name: 'Office screen', room: 'Office', state: 'offline' },
  ],
  links: [
    { from: 'tt-main', to: 'tv-main', type: 'shows', why: 'default' },
    { from: 'tt-foyer', to: 'tv-foyer', type: 'shows', why: 'default' },
    { from: 'cam-imam', to: 'tv-sisters', type: 'shows', why: 'schedule', ruleName: 'Jumuah khutbah' },
    { from: 'cam-imam', to: 'tv-over', type: 'shows', why: 'override', until: Date.UTC(2026, 11, 25, 18, 0) },
    { from: 'enc-class', to: 'tv-class1', type: 'shows', why: 'default' },
    { from: 'cam-hall', to: 'tv-office', type: 'shows', why: 'default' },
    // Display sends every enabled schedule, so one that is on right now is here as well as above.
    { from: 'cam-imam', to: 'tv-sisters', type: 'scheduled', ruleName: 'Jumuah khutbah', days: FRIDAY, start: '12:45', end: '18:00' },
    { from: 'enc-lec', to: 'tv-main', type: 'scheduled', ruleName: 'Friday lecture', days: FRIDAY, start: '19:00', end: '21:00' },
    { from: 'enc-lec', to: 'tv-foyer', type: 'scheduled', ruleName: 'Friday lecture', days: FRIDAY, start: '19:00', end: '21:00' },
  ],
};

const kiosk: AppTopologyV1 = {
  v: 1,
  devices: [
    { id: 'k1', kind: 'kiosk', name: 'Foyer kiosk', room: 'Foyer', state: 'ok', lastSeen: '2026-12-25T16:19:51.000Z', version: '0.15.0', rotation: '0' },
    { id: 'k1-reader', kind: 'reader', name: 'Card reader', room: 'Foyer', state: 'ok', parentId: 'k1', battery: 81, serial: 'EX-READER-01' },
    { id: 'k2', kind: 'kiosk', name: "Sisters' entrance kiosk", room: "Sisters' entrance", state: 'ok', lastSeen: '2026-12-25T16:19:44.000Z', version: '0.15.0', rotation: '90' },
    { id: 'k2-reader', kind: 'reader', name: 'Card reader', room: "Sisters' entrance", state: 'attention', reason: 'battery-low', parentId: 'k2', battery: 18, serial: 'EX-READER-02' },
    { id: 'k3', kind: 'kiosk', name: 'Office kiosk', room: 'Office', state: 'offline', reason: 'not-seen', lastSeen: '2026-12-23T17:20:00.000Z', version: '0.14.2', rotation: '0' },
    { id: 'k3-reader', kind: 'reader', name: 'Card reader', room: 'Office', state: 'offline', reason: 'not-connected', parentId: 'k3', battery: null, serial: 'EX-READER-03' },
  ],
  links: [],
};

/** The same masjid as the example pages: 7 sources, 6 screens, 3 kiosks with a reader each. */
export const topologyFixture: TopologyResult = {
  generatedAt: '2026-12-25T16:20:00.000Z', // a Friday
  apps: [
    { id: 'display', name: 'OpenMasjid Display', running: true, status: 'ok', snapshot: display },
    { id: 'kiosk', name: 'OpenMasjid Kiosk', running: true, status: 'ok', snapshot: kiosk },
  ],
};

/** That masjid with the states and reasons it has no example of, so every one appears. */
export const topologyEveryState: TopologyResult = {
  ...topologyFixture,
  apps: [
    {
      ...topologyFixture.apps[0]!,
      snapshot: {
        v: 1,
        devices: [
          ...display.devices,
          { id: 'cam-old', kind: 'camera', name: 'Old entrance camera', state: 'idle', reason: 'disabled', mode: 'direct', link: 'rtsp://••••••@10.0.20.14:554/••••••' },
          { id: 'cam-lib', kind: 'camera', name: 'Library camera', state: 'offline', reason: 'no-picture', quality: '720p', mode: 'normalize', link: 'rtsp://••••••@10.0.20.15:554/••••••' },
          { id: 'tv-lib', kind: 'screen', name: 'Library screen', room: 'Library', state: 'ok' },
          { id: 'tv-store', kind: 'screen', name: 'Store room screen', room: 'Store room', state: 'idle', reason: 'off' },
          { id: 'tv-stairs', kind: 'screen', name: 'Stairs screen', state: 'unknown', reason: 'cannot-tell' },
          // Lit up, with something to look at in Display: there is no reason code for it.
          { id: 'tv-annex', kind: 'screen', name: 'Annex screen', room: 'Annex', state: 'attention' },
        ],
        links: [
          ...display.links,
          { from: 'cam-lib', to: 'tv-lib', type: 'shows', why: 'override', until: null },
          { from: 'tt-foyer', to: 'tv-stairs', type: 'shows', why: 'default' },
          { from: 'tt-foyer', to: 'tv-annex', type: 'shows', why: 'default' },
        ],
      },
    },
    {
      ...topologyFixture.apps[1]!,
      snapshot: {
        v: 1,
        devices: [
          ...kiosk.devices,
          { id: 'k4', kind: 'kiosk', name: 'Annex kiosk', state: 'ok', lastSeen: '2026-12-25T16:19:58.000Z', version: '0.15.0', rotation: '270' },
          { id: 'k4-reader', kind: 'reader', name: 'Card reader', state: 'unknown', reason: 'cannot-tell', parentId: 'k4', battery: null, serial: 'EX-READER-04' },
        ],
        links: [],
      },
    },
  ],
};

/** Every way an app can fail to answer. No snapshot, so nothing to draw but the app itself. */
export const topologyEveryTrouble: TopologyResult = {
  ...topologyFixture,
  apps: [
    { id: 'display', name: 'OpenMasjid Display', running: true, status: 'too-old', snapshot: null },
    { id: 'kiosk', name: 'OpenMasjid Kiosk', running: false, status: 'stopped', snapshot: null },
    { id: 'example-signs', name: 'Example Signs', running: true, status: 'unreachable', snapshot: null },
  ],
};

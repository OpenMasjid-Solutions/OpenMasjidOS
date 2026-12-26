// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The app updates started from the Apps page, and what each one has said. Kept here and not in
 * the panel that shows them, so closing it or opening another app neither ends an update nor
 * loses its lines. React-free, so a core test can check it (packages/ui has no test runner).
 */
import { withKey } from './session';
import { appUpdateEnding, type AppUpdateEnding } from './update-endings';

export interface AppUpdateRun {
  lines: string;
  /** Null while it runs. */
  ending: AppUpdateEnding | null;
}

let runs: Readonly<Record<string, AppUpdateRun>> = {};
const listeners = new Set<() => void>();

function set(id: string, run: AppUpdateRun) {
  runs = { ...runs, [id]: run };
  for (const l of listeners) l();
}

export const appUpdates = () => runs;
export function onAppUpdates(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Does nothing while this app is already being updated: a second run would fight the first. */
export function startAppUpdate(id: string, onEnd: (ending: AppUpdateEnding) => void): void {
  if (runs[id]?.ending === null) return;
  const { protocol, host } = window.location;
  // The handshake can't carry a header, so the dashboard key rides in ?k= (as in LogStream).
  const ws = new WebSocket(
    `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}${withKey(`/api/apps/update?id=${encodeURIComponent(id)}`)}`,
  );
  let lines = '';
  let opened = false;
  set(id, { lines, ending: null });
  ws.onopen = () => {
    opened = true;
  };
  ws.onmessage = (e) => {
    lines += String(e.data);
    set(id, { lines, ending: null });
  };
  ws.onclose = (e) => {
    const ending = appUpdateEnding(e.code, opened);
    set(id, { lines, ending });
    onEnd(ending);
  };
}

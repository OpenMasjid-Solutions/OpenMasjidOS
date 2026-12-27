// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Tells the admin, by email and webhook, when the Signal account stops working here: the
 * device was removed on the phone, or Signal dropped it after some weeks without use. The
 * gateway goes on accepting a listener for an account it no longer has, so nothing else
 * would show it. It says the same of an account it could not load for want of internet,
 * so the alert says to look at the phone, not to unlink.
 *
 * The rules are system/whatsapp-monitor.ts's: two agreeing looks before acting, "could not
 * ask" is never an answer, and what is known is saved BEFORE the alert goes out, so a crash
 * in between cannot send it twice.
 */
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { log } from '../logger';
import { readJson, writeJson } from '../util/json-store';
import { deliverAlert } from '../notify/alerts';
import { accountHealth } from '../notify/signal-gateway';
import { getSignalConfig, isSignalOn } from '../store/signal';
import { isUpdating } from './update-lock';

const CHECK_MS = 5 * 60_000;
/** Long enough for the gateway to be up after a reboot. */
const FIRST_CHECK_MS = 90_000;
const STATE_PATH = path.join(CONFIG_DIR, 'signal-health.json');

export interface SignalIncident {
  down: boolean;
  /** When it was confirmed, in milliseconds. */
  detectedAt: number | null;
}
const FINE: SignalIncident = { down: false, detectedAt: null };

const stored = readJson<SignalIncident>(STATE_PATH, FINE);
let incident: SignalIncident = stored.down === true ? stored : FINE;
/** The last look said lost. In memory on purpose: a restart looks twice again. */
let suspected = false;

function save(next: SignalIncident): void {
  incident = next;
  try {
    writeJson(STATE_PATH, next);
  } catch {
    // A full disk must not stop the alert.
    log.warn('Signal health: could not save the state of the link; it will not survive a restart.');
  }
}

/** The lost link, for Settings. */
export function signalIncident(): SignalIncident {
  return incident;
}

/** It was linked again, or switched off: there is nothing left to warn about. */
export function clearSignalIncident(): void {
  suspected = false;
  if (incident.down) save(FINE);
}

/** One look. Never throws. */
export async function checkSignalHealthNow(): Promise<void> {
  // A restore stops the gateway and refills its data.
  if (isUpdating('restore')) return;
  const { account } = getSignalConfig();
  if (!isSignalOn() || !account) return clearSignalIncident();

  const health = await accountHealth().catch(() => 'unknown' as const);
  // Unlinked, switched off or linked to another number while we were asking.
  if (!isSignalOn() || getSignalConfig().account !== account) return;
  if (health === 'linked') return clearSignalIncident();
  if (health === 'unknown') {
    suspected = false;
    return;
  }
  if (incident.down) return; // already told
  if (!suspected) {
    suspected = true;
    return;
  }
  save({ down: true, detectedAt: Date.now() });
  log.error("Signal health: the gateway can no longer use the masjid's account.");
  const summary = 'Signal has stopped working on this server, so messages and commands are not getting through.';
  await deliverAlert({
    source: 'os',
    alertId: 'signal-link-lost',
    level: 'error',
    title: 'Signal has stopped working',
    text: summary,
    summary,
    detail:
      'This happens when OpenMasjidOS is removed from the linked devices on the phone, or when the link has not been used for some weeks. It can also happen after the internet has been off, and then it puts itself right.',
    action: {
      label: 'Open OpenMasjidOS',
      note: 'On the phone that has the Signal account, look at Settings, Linked devices. If OpenMasjidOS is not there, open Signal under Messaging in the dashboard, press Unlink, and link the phone again.',
      path: '/settings/messaging/signal',
    },
  }).catch(() => log.warn('Signal health: could not deliver the alert.'));
}

export function startSignalMonitor(): void {
  setTimeout(() => void checkSignalHealthNow(), FIRST_CHECK_MS).unref?.();
  setInterval(() => void checkSignalHealthNow(), CHECK_MS).unref?.();
}

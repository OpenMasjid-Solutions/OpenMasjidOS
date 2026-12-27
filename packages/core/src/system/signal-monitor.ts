// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Tells the admin, by email and webhook, when the masjid's Signal account stops working
 * here: the number was registered on a phone, say, or the gateway lost its data. The gateway
 * goes on accepting a listener for an account it no longer has, so nothing else would show
 * it. An account it could not load for want of internet looks the same, so the alert says to
 * check that first.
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
    log.warn('Signal health: could not save the state of the account; it will not survive a restart.');
  }
}

/** The lost account, for Settings. */
export function signalIncident(): SignalIncident {
  return incident;
}

/** It works again, or was switched off: there is nothing left to warn about. */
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
  // Unregistered, switched off or another number registered while we were asking.
  if (!isSignalOn() || getSignalConfig().account !== account) return;
  if (health === 'ok') return clearSignalIncident();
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
      "This happens when the masjid's number is registered with Signal on a phone or another app, which takes it off this server. It can also happen after the internet has been off, and then it puts itself right.",
    action: {
      label: 'Open OpenMasjidOS',
      note: 'If the internet is working and Signal has not come back within half an hour, open Signal under Messaging in the dashboard, unregister the number, and register it again.',
      path: '/settings/messaging/signal',
    },
  }).catch(() => log.warn('Signal health: could not deliver the alert.'));
}

export function startSignalMonitor(): void {
  setTimeout(() => void checkSignalHealthNow(), FIRST_CHECK_MS).unref?.();
  setInterval(() => void checkSignalHealthNow(), CHECK_MS).unref?.();
}

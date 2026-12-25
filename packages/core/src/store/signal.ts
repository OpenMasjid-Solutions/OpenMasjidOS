// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The masjid's Signal link (Settings → Messaging → Signal).
 *
 * The Signal client itself is a separate app (signal-cli behind a small gateway that asks
 * for a key); the platform only talks to it. By default that is the gateway app installed
 * from the App Store, reached with the app's own Fabric secret, so there is nothing to
 * type. `baseUrl` + `token` override that for a gateway on another machine; the token is a
 * secret (config/signal.json, 0600) and is never returned. Off until switched on.
 */
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { readJson, writeJson } from '../util/json-store';
import { canonicalSenderId } from '../commands/channels';

export interface SignalConfig {
  enabled: boolean;
  /** '' = the gateway app installed on this machine. */
  baseUrl: string;
  token: string;
  /** The linked account, recorded from the gateway: its phone number (+E.164), or its account
   *  id when it has no number. */
  account: string;
  /** The gateway already held that account when it was typed in, so something else may use
   *  it: unlinking forgets it here and leaves the gateway's copy alone. */
  adopted: boolean;
  /** The person (store/commands.ts id) who gets the platform's alerts on Signal. */
  alertPersonId: string | null;
}

const SIGNAL_PATH = path.join(CONFIG_DIR, 'signal.json');

const EMPTY: SignalConfig = { enabled: false, baseUrl: '', token: '', account: '', adopted: false, alertPersonId: null };

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function withDefaults(c: Partial<SignalConfig> | undefined): SignalConfig {
  const account = text(c?.account, 40);
  return {
    enabled: c?.enabled === true,
    baseUrl: text(c?.baseUrl, 300),
    token: text(c?.token, 300),
    account: /^\+[1-9][0-9]{6,14}$/.test(account) || canonicalSenderId('signal', account) === account ? account : '',
    adopted: c?.adopted === true,
    alertPersonId: text(c?.alertPersonId, 60) || null,
  };
}

const load = () => withDefaults(readJson<{ signal?: Partial<SignalConfig> }>(SIGNAL_PATH, {}).signal);
let cache = load();

/** Re-read from disk — for a restore, which replaces it under this process. */
export function reloadSignalConfig(): void {
  cache = load();
}

/** Full config incl. the token — ONLY for notify/signal-gateway.ts. */
export function getSignalConfig(): SignalConfig {
  return cache;
}

/** Write first, then believe it. */
export function saveSignalConfig(patch: Partial<SignalConfig>): void {
  const next = withDefaults({ ...cache, ...patch });
  writeJson(SIGNAL_PATH, { signal: next });
  cache = next;
}

/** Forget the link and the gateway's address and token. */
export function clearSignalConfig(): void {
  saveSignalConfig(EMPTY);
}

export function isSignalOn(): boolean {
  return cache.enabled;
}

/** What the dashboard may see: everything but the token. */
export function getSignalConfigPublic(): Omit<SignalConfig, 'token'> & { tokenSet: boolean } {
  const { token, ...rest } = cache;
  return { ...rest, tokenSet: token !== '' };
}

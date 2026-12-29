// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The platform asking every installed app that declares a capability the same thing, on its
 * own behalf: what is on each screen (topology/collect.ts), what was given (giving/collect.ts).
 *
 *   POST http://<appHost()>:<published port>/fabric/<…>
 *     X-OpenMasjid-App-Secret: <the app's OWN secret>
 *     X-OpenMasjid-Caller-App: omos:platform
 *
 * Apps are found by the capability they declare, never by name. Every installed one gets
 * an answer of its own: one that is down, slow or broken never blanks the others.
 *
 * What an app says can name a room or a sum of money. A log line here holds an app id and a
 * reason code, and nothing the app said.
 */
import { getFabricApp, getFabricSecret, listInstalledWithHealth, listMetaSummaries } from '../apps/manager';
import type { InstalledApp } from '../apps/types';
import { log } from '../logger';
import { appHost } from '../system/app-host';
import { within } from '../util/within';
import { CodedError, PLATFORM_CALLER_ID, proxyToTarget } from './proxy';

const APP_TIMEOUT_MS = 3_000;
const DOCKER_TIMEOUT_MS = 3_000;
const LOG_EVERY_MS = 10 * 60_000;

export interface Question<T> {
  /** What its log lines start with. */
  label: string;
  capability: string;
  path: string;
  body: object;
  /** What a reply says, or null when it is not what the contract allows. `note` writes a reason code down. */
  read: (reply: unknown, note: (code: string) => void) => T | 'too-old' | null;
}

export type Answer<T> =
  | { status: 'ok'; value: T }
  /** too-old: the installed version cannot answer this, so updating it is the way out. */
  | { status: 'stopped' | 'unreachable' | 'too-old'; value: null };

const TOO_OLD = { status: 'too-old', value: null } as const;

const lastLogged = new Map<string, number>();

/** A page asks every few seconds, so the same trouble is written down once in ten minutes. */
function warnOnce(line: string): void {
  const now = performance.now();
  if (now - (lastLogged.get(line) ?? -Infinity) < LOG_EVERY_MS) return;
  lastLogged.set(line, now);
  log.warn(line);
}

async function ask<T>(
  q: Question<T>,
  app: Pick<InstalledApp, 'id' | 'running' | 'ports'>,
  dockerOk: boolean,
  timeoutMs: number,
): Promise<Answer<T> | null> {
  if (!getFabricApp(app.id)?.provides.includes(q.capability)) return null;
  const note = (code: string) => warnOnce(`${q.label}: ${app.id} (${code}).`);
  const unreachable = (code: string) => {
    note(code);
    return { status: 'unreachable', value: null } as const;
  };
  // "Could not ask Docker" is not "turned off".
  if (!dockerOk) return unreachable('docker_unreachable');
  if (!app.running) return { status: 'stopped', value: null };
  const port = app.ports[0];
  const targetSecret = getFabricSecret(app.id);
  if (port == null || !targetSecret) return unreachable('no_port');
  try {
    const res = await proxyToTarget({
      host: appHost(),
      port,
      path: q.path,
      body: Buffer.from(JSON.stringify(q.body)),
      targetSecret,
      callerId: PLATFORM_CALLER_ID,
      timeoutMs,
    });
    if (res.status === 404) return TOO_OLD;
    // An app from before the route has no 404 for it: its sign-in answers instead. A real
    // refusal has other words.
    if (res.status === 401 && res.body.toString('utf8').includes('"Please sign in."')) return TOO_OLD;
    if (res.status !== 200) return unreachable(`http_${res.status}`);
    const value = q.read(JSON.parse(res.body.toString('utf8')), note);
    if (value === 'too-old') return TOO_OLD;
    return value === null ? unreachable('bad_response') : { status: 'ok', value };
  } catch (err) {
    // JSON.parse quotes what it could not read, so the error itself is never logged.
    return unreachable(err instanceof CodedError ? err.code : 'bad_response');
  }
}

let listing: ReturnType<typeof listInstalledWithHealth> | null = null;

/** The installed apps, or null when Docker is stuck. A request that is stuck is left to
 *  finish rather than joined by another on every poll. */
export function listApps(timeoutMs = DOCKER_TIMEOUT_MS) {
  listing ??= listInstalledWithHealth().finally(() => {
    listing = null;
  });
  return within(listing, timeoutMs);
}

/** Every installed app, oldest first, asked side by side. `answer` is null for one that does
 *  not declare the capability. */
export async function askApps<T>(
  q: Question<T>,
  { appTimeoutMs = APP_TIMEOUT_MS, dockerTimeoutMs = DOCKER_TIMEOUT_MS } = {},
) {
  const live = await listApps(dockerTimeoutMs);
  // Docker stuck: our own records still say which apps there are.
  const installed = live?.apps ?? listMetaSummaries().map((a) => ({ ...a, running: false, ports: [] }));
  return Promise.all(
    installed.map(async (app) => ({
      id: app.id,
      name: app.name,
      kind: app.kind,
      /** What Docker said. False too when Docker could not be asked, so go by the answer. */
      running: app.running,
      answer: await ask(q, app, live?.discoveryOk ?? false, appTimeoutMs),
    })),
  );
}

/** The last answer for `ms`, and one collection however many tabs are asking. */
export function shared<T>(collect: () => Promise<T>, ms: number): (now?: number) => Promise<T> {
  let current: { result: Promise<T>; until: number } | null = null;
  return (now = performance.now()) => {
    if (current && now < current.until) return current.result;
    const entry = { result: collect(), until: Infinity };
    current = entry;
    entry.result.then(
      () => {
        entry.until = performance.now() + ms;
      },
      () => {
        if (current === entry) current = null; // a failure is not an answer to share
      },
    );
    return entry.result;
  };
}

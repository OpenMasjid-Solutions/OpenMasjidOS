// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Remote access going up and down, for the activity log. */
import { dockerReachable } from '../docker/client';
import { getSettings } from '../settings/store';
import { cloudflaredRunning, hasToken } from '../system/cloudflared';
import { isUpdating } from '../system/update-lock';
import { listActivity, recordActivity } from './store';

type State = 'up' | 'off' | 'lost';

const CHECK_MS = 60_000;
/** What the log last said, so a restart of the server doesn't say it again. */
let up: boolean | undefined;
let seen: State | undefined;
let looks = 0;

/** Undefined when Docker can't be asked, which is not "down". */
async function look(): Promise<State | undefined> {
  if (!getSettings().cloudflare.enabled || !hasToken()) return 'off';
  if (await cloudflaredRunning()) return 'up';
  return (await dockerReachable()) ? 'lost' : undefined;
}

async function tick(): Promise<void> {
  if (isUpdating('restore')) return;
  const now = await look();
  if (!now) return;
  looks = now === seen ? looks + 1 : 1;
  seen = now;
  // Two looks: a tunnel whose token is refused starts, and stops, again and again.
  if (now !== 'off' && looks < 2) return;
  if (up === undefined) {
    const [last] = listActivity({ range: '1M', categories: ['remote'] }).items;
    up = last && last.event === 'remote.up';
  }
  const isUp = now === 'up';
  // Nothing written about it yet: how it is now is where the log starts from, not news.
  if (up !== undefined && isUp !== up) {
    if (now === 'up') recordActivity('remote.up', {});
    else recordActivity('remote.down', { why: now }, now === 'off' ? { importance: 1 } : {}); // switched off: routine
  }
  up = isUp;
}

export function startRemoteWatch(): void {
  setInterval(() => void tick().catch(() => undefined), CHECK_MS).unref();
}

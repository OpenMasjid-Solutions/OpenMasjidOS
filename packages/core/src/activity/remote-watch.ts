// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Remote access going up and down, for the activity log. */
import { dockerReachable } from '../docker/client';
import { getSettings } from '../settings/store';
import { cloudflaredRunning, hasToken } from '../system/cloudflared';
import { isUpdating } from '../system/update-lock';
import { listActivity, recordActivity } from './store';

const CHECK_MS = 60_000;
/** What the log last said, so a restart of the server doesn't say it again. */
let up: boolean | undefined;
let downs = 0;

function say(now: boolean, importance?: 1): void {
  if (now !== up) recordActivity(now ? 'remote.up' : 'remote.down', {}, { importance });
  up = now;
}

async function tick(): Promise<void> {
  if (isUpdating('restore')) return;
  up ??= listActivity({ range: '1M', categories: ['remote'] }).items[0]?.event === 'remote.up';
  if (!getSettings().cloudflare.enabled || !hasToken()) {
    downs = 0;
    return say(false, 1); // switched off on purpose: routine
  }
  if (await cloudflaredRunning()) {
    downs = 0;
    return say(true);
  }
  // `false` is also what it answers when Docker can't be asked, which is not "down".
  if ((await dockerReachable()) && ++downs >= 2) say(false);
}

export function startRemoteWatch(): void {
  setInterval(() => void tick().catch(() => undefined), CHECK_MS).unref();
}

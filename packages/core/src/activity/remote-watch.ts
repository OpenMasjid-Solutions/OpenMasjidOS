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

function say(now: 'up' | 'off' | 'lost'): void {
  const isUp = now === 'up';
  if (isUp !== up) {
    if (now === 'up') recordActivity('remote.up', {});
    else recordActivity('remote.down', { why: now }, now === 'off' ? { importance: 1 } : {}); // switched off: routine
  }
  up = isUp;
}

async function tick(): Promise<void> {
  if (isUpdating('restore')) return;
  up ??= listActivity({ range: '1M', categories: ['remote'] }).items[0]?.event === 'remote.up';
  if (!getSettings().cloudflare.enabled || !hasToken()) {
    downs = 0;
    return say('off');
  }
  if (await cloudflaredRunning()) {
    downs = 0;
    return say('up');
  }
  // `false` is also what it answers when Docker can't be asked, which is not "down".
  if ((await dockerReachable()) && ++downs >= 2) say('lost');
}

export function startRemoteWatch(): void {
  setInterval(() => void tick().catch(() => undefined), CHECK_MS).unref();
}

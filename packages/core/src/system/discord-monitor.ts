// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Tells the admin, by email and webhook, when Discord has stopped accepting the bot.
 *
 * Only for a refusal, which nothing but a person can put right: a new token, or a setting
 * at Discord. Not being able to REACH Discord is not one — that mends itself, and says
 * nothing about the bot. Two looks a minute apart must agree, so a token being changed
 * right now alerts nobody.
 */
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { log } from '../logger';
import { readJson, writeJson } from '../util/json-store';
import { deliverAlert } from '../notify/alerts';
import { discordStatus } from '../notify/discord-gateway';
import { isDiscordOn } from '../store/discord';
import { isUpdating } from './update-lock';

const CHECK_MS = 60_000;
const HEALTH_PATH = path.join(CONFIG_DIR, 'discord-health.json');

/** Has the admin been told about the refusal we are in? On disk, so a restart does not
 *  tell them again. */
let told = readJson(HEALTH_PATH, { told: false }).told === true;
let refusedLastLook = false;

/** What the running copy believes stands even when the disk refuses it: one alert, not one a minute. */
function remember(next: boolean): void {
  if (told === next) return;
  told = next;
  try {
    writeJson(HEALTH_PATH, { told });
  } catch (err) {
    log.warn(`Discord health: could not be saved — ${(err as Error).message}`);
  }
}

/** One look. Exported for the tests. */
export async function checkDiscordHealth(): Promise<void> {
  if (isUpdating('restore')) return;
  const { state } = discordStatus();
  const refused = isDiscordOn() && (state === 'bad-token' || state === 'refused');
  const agreed = refused && refusedLastLook;
  refusedLastLook = refused;
  if (!isDiscordOn() || state === 'connected') return remember(false);
  if (!agreed || told) return;

  remember(true); // first, so that stopping half-way cannot tell them twice
  const summary = 'Discord no longer accepts your bot, so it has stopped answering messages.';
  await deliverAlert({
    source: 'os',
    alertId: 'discord-disconnected',
    level: 'error',
    title: 'Discord has stopped working',
    text: summary,
    summary,
    detail:
      state === 'bad-token'
        ? "The bot's token was changed or cancelled. Make a new one in the Discord Developer Portal, under Bot, and paste it into OpenMasjidOS."
        : 'Check the bot in the Discord Developer Portal, then switch Discord off and on again in OpenMasjidOS.',
    action: {
      label: 'Open OpenMasjidOS',
      note: 'Then go to Settings, choose Messaging, and open Discord.',
      path: '/settings/messaging/discord',
    },
  }).catch((err) => log.warn(`Discord health: the alert could not be sent — ${(err as Error).message}`));
}

export function startDiscordMonitor(): void {
  setInterval(() => void checkDiscordHealth(), CHECK_MS).unref?.();
}

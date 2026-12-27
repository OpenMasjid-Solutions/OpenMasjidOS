// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The masjid's Discord bot (Settings → Messaging → Discord).
 *
 * The bot token is a password for the bot: it lives only here (config/discord.json, 0600),
 * leaves only for the Discord client (notify/discord-gateway.ts), and the admin API says
 * whether one is set, never what it is. Off until the admin switches it on. WHO may send
 * the bot commands is not here — that is store/commands.ts.
 */
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { readJson, writeJson } from '../util/json-store';
import { canonicalSenderId } from '../commands/channels';

export interface DiscordConfig {
  enabled: boolean;
  token: string;
  /** From Discord when the token was checked; needed for the invite link and /omos. */
  applicationId: string;
  botName: string;
  /** The server channels commands may be used in. Empty = any channel the bot can see. */
  allowedChannels: string[];
  /** The person (store/commands.ts id) who gets the platform's alerts on Discord. */
  alertPersonId: string | null;
}

const DISCORD_PATH = path.join(CONFIG_DIR, 'discord.json');
export const MAX_ALLOWED_CHANNELS = 25;

const EMPTY: DiscordConfig = {
  enabled: false,
  token: '',
  applicationId: '',
  botName: '',
  allowedChannels: [],
  alertPersonId: null,
};

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function withDefaults(c: Partial<DiscordConfig> | undefined): DiscordConfig {
  const channels = Array.isArray(c?.allowedChannels) ? c.allowedChannels : [];
  const valid = [...new Set(channels.map((x) => canonicalSenderId('discord', x)).filter((x): x is string => x !== null))];
  return {
    enabled: c?.enabled === true,
    token: text(c?.token, 200),
    applicationId: canonicalSenderId('discord', c?.applicationId) ?? '',
    botName: text(c?.botName, 60),
    allowedChannels: valid.slice(0, MAX_ALLOWED_CHANNELS),
    alertPersonId: text(c?.alertPersonId, 60) || null,
  };
}

const load = () => withDefaults(readJson<{ discord?: Partial<DiscordConfig> }>(DISCORD_PATH, {}).discord);
let cache = load();

/** Re-read from disk — for a restore, which replaces it under this process. */
export function reloadDiscordConfig(): void {
  cache = load();
}

/** Full config incl. the token — ONLY for notify/discord-gateway.ts. */
export function getDiscordConfig(): DiscordConfig {
  return cache;
}

/** Write first, then believe it. */
export function saveDiscordConfig(patch: Partial<DiscordConfig>): void {
  const next = withDefaults({ ...cache, ...patch });
  writeJson(DISCORD_PATH, { discord: next });
  cache = next;
}

/** Forget the bot entirely, its token included. */
export function clearDiscordConfig(): void {
  saveDiscordConfig(EMPTY);
}

/** Is the Discord channel switched on, with a bot to be? */
export function isDiscordOn(): boolean {
  return cache.enabled && cache.token !== '';
}

/** What the dashboard may see: everything but the token. */
export function getDiscordConfigPublic(): Omit<DiscordConfig, 'token'> & { tokenSet: boolean } {
  const { token, ...rest } = cache;
  return { ...rest, tokenSet: token !== '' };
}

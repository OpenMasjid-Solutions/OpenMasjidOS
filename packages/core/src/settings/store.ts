// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Platform settings, and the masjid's own details — NEVER prayer config (that belongs to
 * apps, CLAUDE.md §13). The server owns the security-relevant switches (custom apps,
 * terminals), the community repo list, and a small mirror of the dashboard's
 * PRESENTATION prefs (`appearance`) so apps can inherit the masjid's look via
 * GET /api/public/appearance. Appearance is still authored in the browser
 * (lib/prefs.ts) and synced here — it carries no masjid data.
 */
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { readJson, writeJson } from '../util/json-store';
import { coerceChannel, DEFAULT_CHANNEL, type Channel } from '../system/channel';

/** Presentation only. No masjid data. `style` and `clock` are absent until a dashboard has sent them (`looks`). */
export interface Appearance {
  theme: 'system' | 'dark' | 'light';
  accent: string;
  lang: string;
  style?: 'colorful' | 'plain';
  /** The clock in the top bar. `timezone` "" is the browser's own. */
  clock?: { show: boolean; hour24: boolean; timezone: string };
}

/** What apps are told of the style and the clock, the defaults filled in. */
export function looks(): Required<Pick<Appearance, 'style' | 'clock'>> {
  const { style = 'colorful', clock = { show: true, hour24: false, timezone: '' } } = getSettings().appearance;
  return { style, clock };
}

/**
 * Notification webhook config (OpenMasjidOS Fabric). The admin sets one
 * destination; apps relay messages through the platform (POST /api/fabric/notify)
 * and never see the URL. `url` is a secret — only exposed via the protected
 * settings API, never on the public appearance endpoint.
 */
export interface NotificationConfig {
  enabled: boolean;
  type: 'slack' | 'discord' | 'generic';
  url: string;
  /** Optional short label prefixed to each message (e.g. the masjid's name). */
  label: string;
}

/**
 * Scheduled off-site backup config. This holds only NON-secret metadata — the
 * actual destination credentials (NAS password / SFTP key / Google Drive token)
 * live ONLY in the rclone config file under the data dir (chmod 600), never here
 * and never in any API response. See system/backup-upload.ts.
 */
export interface BackupConfig {
  enabled: boolean;
  schedule: 'daily' | 'weekly';
  /** Keep the newest N backups on the remote; older ones are pruned. */
  retention: number;
  /** Which rclone backend is configured (for display only). 'none' = unset. */
  destKind: 'none' | 'drive' | 'sftp' | 'smb' | 'webdav';
  /** Short human label for the destination, e.g. "Google Drive" or "nas.local". */
  destLabel: string;
  /** Sub-path/folder on the remote where backups are written. */
  remotePath: string;
  /** True once a destination (rclone remote) has been saved. */
  configured: boolean;
  /** Last run status (surfaced in Settings). */
  lastRunAt: string;
  lastResult: 'ok' | 'error' | 'never';
  lastMessage: string;
  lastBackupName: string;
}

/**
 * Cloudflare Tunnel (remote access). The admin sets a tunnel token + their domain
 * once here; the OS runs `cloudflared` so apps are reachable from the internet at
 * that domain (CLAUDE.md §4 remote-access helper). The token is a SECRET and lives
 * only in config/cloudflare/.env (chmod 600), never here — this holds only the
 * non-secret domain + on/off. See system/cloudflared.ts.
 */
export interface CloudflareConfig {
  enabled: boolean;
  /** The public domain the tunnel serves, e.g. "omos.example.org" (no scheme). */
  domain: string;
  /**
   * Serve the DASHBOARD over the tunnel, not just app paths (system/remote-admin.ts).
   *
   * Off by default, and absent in every settings.json written before this existed
   * — so an upgrade can never switch it on. Turning it on requires two-step
   * sign-in to be enrolled, and it stops taking effect the moment that is removed,
   * because `remoteAdminEnabled()` re-reads both on every request rather than
   * trusting what was true when the switch was flipped.
   */
  remoteAdmin: boolean;
}

/**
 * Who the masjid is. Apps read it once as their starting values (GET /api/fabric/masjid) and
 * keep their own copy. Prayer times and how they are worked out stay with the apps.
 * Empty, or null, means not filled in.
 */
export interface MasjidProfile {
  name: string;
  address: string;
  /** IANA, such as "Europe/London". */
  timezone: string;
  /** Three letters, lower case, such as "gbp". */
  currency: string;
  email: string;
  phone: string;
  website: string;
  latitude: number | null;
  longitude: number | null;
}

export interface PlatformSettings {
  /** Gates the App Store "3rd Party App" button (CLAUDE.md §11). */
  allowCustomApps: boolean;
  /** Adds a "Shell" option to each app (a terminal into its container). */
  webTerminal: boolean;
  /** Adds a root terminal into the OpenMasjidOS core itself. */
  rootTerminal: boolean;
  /** Trial: our own apps open inside the dashboard, on the masjid's network only (system/embed.ts). */
  oneDashboardPilot: boolean;
  /** CasaOS-compatible community app-store repo URLs. */
  communityRepos: string[];
  /** Update channel for the OS, the catalog and every installed app together
   *  (system/channel.ts). 'main' = Stable, 'dev' = Development. */
  updateChannel: Channel;
  /** Mirror of the dashboard's presentation prefs, exposed to apps. */
  appearance: Appearance;
  /** Notification webhook for the Fabric (apps relay through it). */
  notifications: NotificationConfig;
  /** Scheduled off-site backup config (non-secret; creds live in rclone.conf). */
  backups: BackupConfig;
  /** Cloudflare Tunnel remote access (non-secret; token lives in cloudflare/.env). */
  cloudflare: CloudflareConfig;
  masjid: MasjidProfile;
}

const SETTINGS_PATH = path.join(CONFIG_DIR, 'settings.json');
const DEFAULTS: PlatformSettings = {
  allowCustomApps: false,
  webTerminal: false,
  rootTerminal: false,
  oneDashboardPilot: false,
  communityRepos: [],
  updateChannel: DEFAULT_CHANNEL,
  appearance: { theme: 'dark', accent: 'cyan', lang: 'en' },
  notifications: { enabled: false, type: 'slack', url: '', label: '' },
  backups: {
    enabled: false,
    schedule: 'daily',
    retention: 7,
    destKind: 'none',
    destLabel: '',
    remotePath: 'OpenMasjidOS-Backups',
    configured: false,
    lastRunAt: '',
    lastResult: 'never',
    lastMessage: '',
    lastBackupName: '',
  },
  cloudflare: { enabled: false, domain: '', remoteAdmin: false },
  masjid: {
    name: '',
    address: '',
    timezone: '',
    currency: '',
    email: '',
    phone: '',
    website: '',
    latitude: null,
    longitude: null,
  },
};

/** Merge persisted settings over defaults so a settings.json written by an older
 *  version (missing newer keys/sections like `backups`) never yields undefined. */
function withDefaults(s: Partial<PlatformSettings>): PlatformSettings {
  // Picked, not spread: an older file still has a wallpaper in it, and the next save drops it.
  const { theme, accent, lang, style, clock } = { ...DEFAULTS.appearance, ...s.appearance };
  const appearance: Appearance = { theme, accent, lang };
  if (style === 'plain' || style === 'colorful') appearance.style = style;
  if (clock && typeof clock === 'object')
    appearance.clock = {
      show: clock.show !== false,
      hour24: clock.hour24 === true,
      timezone: typeof clock.timezone === 'string' ? clock.timezone : '',
    };
  return {
    ...DEFAULTS,
    ...s,
    // MUST come after the spread. `updateChannel` shipped as 'stable' | 'beta' in
    // ≤0.48.x — declared and defaulted but never read — so an upgraded box has the
    // old word persisted, and spreading it over the default would win. Left alone it
    // would be interpolated into a catalog URL that 404s. coerceChannel maps the
    // legacy values and sends anything unrecognisable back to Stable.
    updateChannel: coerceChannel(s.updateChannel),
    webTerminal: s.webTerminal === true, // "false" in a damaged file is not a yes
    rootTerminal: s.rootTerminal === true,
    oneDashboardPilot: s.oneDashboardPilot === true,
    appearance,
    notifications: { ...DEFAULTS.notifications, ...(s.notifications ?? {}) },
    backups: { ...DEFAULTS.backups, ...(s.backups ?? {}) },
    cloudflare: { ...DEFAULTS.cloudflare, ...(s.cloudflare ?? {}) },
    masjid: { ...DEFAULTS.masjid, ...(s.masjid ?? {}) },
  };
}

let cache: PlatformSettings = withDefaults(readJson(SETTINGS_PATH, {} as Partial<PlatformSettings>));

/** Re-read the settings from disk — for a restore, which replaces it under this process. */
export function reloadSettings(): void {
  cache = withDefaults(readJson(SETTINGS_PATH, {} as Partial<PlatformSettings>));
}

export function getSettings(): PlatformSettings {
  return cache;
}

export function updateSettings(patch: Partial<PlatformSettings>): PlatformSettings {
  const next = { ...cache, ...patch };
  writeJson(SETTINGS_PATH, next);
  // Believed only once it is on disk: a write the disk refused must not stay in
  // effect until the next restart and then silently revert.
  cache = next;
  return cache;
}

export function addCommunityRepo(url: string): PlatformSettings {
  const repos = cache.communityRepos.includes(url)
    ? cache.communityRepos
    : [...cache.communityRepos, url];
  return updateSettings({ communityRepos: repos });
}

export function removeCommunityRepo(url: string): PlatformSettings {
  return updateSettings({ communityRepos: cache.communityRepos.filter((r) => r !== url) });
}

export function updateBackups(patch: Partial<BackupConfig>): PlatformSettings {
  return updateSettings({ backups: { ...cache.backups, ...patch } });
}

export function updateCloudflare(patch: Partial<CloudflareConfig>): PlatformSettings {
  return updateSettings({ cloudflare: { ...cache.cloudflare, ...patch } });
}

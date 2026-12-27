// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Central configuration — every path and tunable the daemon needs, resolved
 * once from the environment. The installer mounts persistent data at /data and
 * sets OPENMASJID_DATA_DIR; in local dev we fall back to a ./.data folder.
 */
import path from 'node:path';

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** Absolute path to the persistent data directory (config, app state, volumes). */
export const DATA_DIR = process.env.OPENMASJID_DATA_DIR
  ? path.resolve(process.env.OPENMASJID_DATA_DIR)
  : path.resolve(process.cwd(), '.data');

/** Where platform config files (auth.json, settings.json…) live. */
export const CONFIG_DIR = path.join(DATA_DIR, 'config');

/** Where each installed app keeps its compose, env, metadata, and volumes. */
export const APPS_DIR = path.join(DATA_DIR, 'apps');

/** What this machine recorded about itself: the stats history and the activity log. Not in
 *  CONFIG_DIR, so a backup carries neither (who signed in, and when) and a restore keeps
 *  this machine's own. */
export const RECORDS_DIR = path.join(DATA_DIR, '.records');

/** Before this the machine's clock has plainly not been set yet. */
export const CLOCK_SET_MS = Date.UTC(2026, 0, 1);

/** TCP port the daemon binds to. 8723 is the local-development default (the Vite dev
 *  server proxies to it); the installer, the compose file and the image all set 80.
 *  In production this is the HTTP front door (health, Fabric, and a redirect to
 *  HTTPS); the dashboard itself is served over TLS_PORT. */
export const PORT = envInt('OPENMASJID_PORT', 8723);

/** HTTPS port the dashboard is served on (forced HTTPS in production). */
export const TLS_PORT = envInt('OPENMASJID_TLS_PORT', 443);

/** Bind address — all interfaces, so the LAN can reach the dashboard. */
export const HOST = process.env.OPENMASJID_HOST ?? '0.0.0.0';

/**
 * The built React UI. The monorepo layout is preserved in the runtime image,
 * so the daemon at packages/core/{dist,src} finds the UI two levels up.
 */
export const UI_DIR = process.env.OPENMASJID_UI_DIR
  ? path.resolve(process.env.OPENMASJID_UI_DIR)
  : path.resolve(__dirname, '../../ui/dist');

/** True when running the production build inside the container. */
export const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Opening an installed app. */
import { prefsStore } from './prefs';
import { returnTo } from './embed';
import { appBaseUrl, appOpenUrl, isAppTarget, openingPage, type OpenableApp, type Viewpoint } from './app-url';

/**
 * Is this dashboard being used from outside the masjid, and where are the apps from
 * there? Set by Root from `auth.me` whenever it is read, so it is right before
 * anything can be clicked. It changes HOW an app opens (below, and lib/app-url.ts),
 * and nothing else — what a remote request may do is decided by the server, from the
 * session it carries.
 */
let remoteSession = false;
let remoteAppOrigin: string | null = null;
export function setRemoteSession(remote: boolean, appOrigin: string | null = null): void {
  remoteSession = remote;
  remoteAppOrigin = appOrigin;
}

/** Is this dashboard being used from outside the masjid? */
export function isRemoteSession(): boolean {
  return remoteSession;
}

/**
 * How the dashboard asks the platform for a one-use address that opens an app from
 * outside (`apps.openRemote`). Set by Root, which has the tRPC client and the toast —
 * this file has neither and should not grow them. `onFail` says so to the admin.
 */
type RemoteOpener = (id: string, to: string) => Promise<string>;
let remoteOpener: { open: RemoteOpener; onFail: (err: unknown) => void } | null = null;
export function setRemoteOpener(open: RemoteOpener, onFail: (err: unknown) => void): void {
  remoteOpener = { open, onFail };
}

function viewpoint(): Viewpoint {
  return { remote: remoteSession, appOrigin: remoteAppOrigin, hostname: window.location.hostname };
}

/**
 * Appearance hand-off (OpenMasjidOS Fabric, A1). We pass the viewer's
 * presentation prefs (theme/accent/style/language) to the app as a URL
 * FRAGMENT (`#omos=…`) — the part after `#` is never sent to a server or logged,
 * and is cross-origin safe. An integrated app reads it on load to match the
 * dashboard's look; apps that don't understand it just ignore the hash.
 */
export function appearanceHash(more: { embed?: 1; parentOrigin?: string; directOrigin?: string } = {}): string {
  const p = prefsStore.get();
  const payload = {
    v: 1,
    theme: p.theme,
    // Said out loud, not left out: an app that matches the dashboard may have kept the
    // picture it was last sent, and this is what clears it.
    wallpaper: 'none',
    wallpaperImage: '',
    accent: p.accent,
    s: p.style,
    lang: p.language,
    ...more,
  };
  // base64url(JSON) — no padding, URL-safe.
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
  return `#omos=${b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/**
 * The same for an app shown inside the dashboard, which is also told who frames it and its own
 * address (`directOrigin`), for links and QR codes other devices use: the frame's port answers
 * nobody but the admin. As the browser writes an origin, because the apps accept nothing else.
 */
export function framedHash(app: OpenableApp): string {
  const own = appOpenUrl(app, viewpoint());
  return appearanceHash({ embed: 1, parentOrigin: window.location.origin, ...(own && { directOrigin: new URL(own).origin }) });
}

/** Best-effort favicon URL for an app (used as its icon when none is set). */
export function appFaviconUrl(app: OpenableApp): string | null {
  const base = appBaseUrl(app, viewpoint());
  return base ? `${base}/favicon.ico` : null;
}

export function appInitial(name: string): string {
  return (name.trim()[0] || '?').toUpperCase();
}

/** Deterministic colourful gradient per app id (umbrelOS-style variety). */
export function appColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  const h2 = (h + 40) % 360;
  return `linear-gradient(150deg, hsl(${h} 70% 55%), hsl(${h2} 75% 45%))`;
}

type AnApp = OpenableApp & { id: string; fabric?: boolean };

// Only hand the appearance prefs (the OpenMasjidOS Fabric `#omos=` fragment) to
// apps that opted into the Fabric. A community/custom 3rd-party app (e.g. Homarr)
// never declared support and must NOT receive the platform's prefs in its URL.
const withPrefs = (app: AnApp, url: string) => (app.fabric ? url + appearanceHash() : url);

/**
 * Open an app in this tab, at `to` inside it (docs/APP_MANIFEST_SPEC.md, "Links into an app").
 * Returns false when it has no web page to open. A page with unsaved changes asks first
 * (console/LeaveGuard.tsx): it is the browser that is leaving.
 */
export function openApp(app: AnApp, to = '/'): boolean {
  if (!isAppTarget(to) || app.openPort == null) return false;
  if (remoteSession && !remoteOpener) return false;
  appAddress(app, to).then(
    (url) => url && window.location.assign(url),
    (err: unknown) => remoteOpener?.onFail(err),
  );
  return true;
}

/**
 * The address that takes this tab into an app. Null when it has none.
 *
 * From outside it is a one-use one the platform hands out: it signs this browser in to that one
 * app, with a token for that app alone — never the dashboard's own session (core
 * system/app-access.ts). The `#omos=` fragment survives the platform's redirect.
 */
export async function appAddress(app: AnApp, to: string): Promise<string | null> {
  if (!isAppTarget(to) || app.openPort == null) return null;
  if (remoteSession) return remoteOpener && withPrefs(app, await remoteOpener.open(app.id, to));
  const url = appOpenUrl(app, viewpoint());
  return url && withPrefs(app, url + to);
}

/** Is this app shown inside the dashboard? The server says so, and never from outside. */
export const isFramed = (app: { framePort?: number }) => !remoteSession && app.framePort !== undefined;

/** Open a running app. One that is stopped goes to the page that can start it, and one with no
 *  web page to its own on Apps. */
export function launchApp(
  app: AnApp & { running: boolean; framePort?: number },
  navigate: (path: string) => void,
  to?: string,
): void {
  const { pathname, search } = window.location;
  if (isFramed(app)) {
    const page = returnTo(app.id, to);
    if (page !== pathname + search) navigate(page); // or Back would have a step that does nothing
  } else if (!app.running) navigate(openingPage('app', app.id, to));
  else if (!openApp(app, to)) navigate(`/apps?panel=${encodeURIComponent(app.id)}`);
}

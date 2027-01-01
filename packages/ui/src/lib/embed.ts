// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * An app shown inside the dashboard (`/apps/<app>/…`): its addresses here, and what it and the
 * dashboard may say to each other. The app is on an origin of its own (core system/embed.ts), so
 * messages are the only way between the two, and everything it says is checked here.
 *
 * React-free, so a core test can check it (packages/ui has no test runner).
 */
import { isAppTarget } from './app-url';

/** Apps whose front page is the public's. In here they are only ever at their admin pages. */
const ADMIN_AT: Partial<Record<string, string>> = { donations: '/admin', companion: '/admin' };

/** Where the dashboard shows an app at `to` inside it. */
export const framedPage = (id: string, to = '/') =>
  `/apps/${encodeURIComponent(id)}${to === '/' || to === ADMIN_AT[id] ? '' : to}`;

/** Where each app that is still loaded was left. One that is not loaded is not in it. */
export const leftAt = new Map<string, string>();

/** The page that shows the app at `to`, or, when no place was asked for, where it was left. */
export const returnTo = (id: string, to = leftAt.get(id)) => framedPage(id, to);

/** The place inside the app that an address of the dashboard is about. A bad one is its front page. */
export function placeInApp(id: string, at: { pathname: string; search: string }): string {
  const front = ADMIN_AT[id] ?? '/';
  let path = at.pathname.slice(framedPage(id).length) || front;
  if (ADMIN_AT[id] && !`${path}/`.startsWith(`${front}/`)) path = front;
  return isAppTarget(path + at.search) ? path + at.search : front;
}

/** `/open/<app>?to=…` as the page it comes to, when that app is shown in the dashboard: straight
 *  there, without the page that says an app is being opened. Any other address as it is. */
export function withoutOpening(path: string, framed: (id: string) => boolean): string {
  const at = new URL(path, 'https://dashboard');
  const id = /^\/(?:open|app)\/([^/]+)\/?$/.exec(at.pathname)?.[1];
  const to = at.searchParams.get('to') || undefined;
  return id && framed(id) && (!to || isAppTarget(to)) ? returnTo(id, to) : path;
}

export type FromApp =
  /** The app is up, or went somewhere, or wants a page of the dashboard. Always a checked place. */
  | { type: 'ready' | 'route' | 'open-os'; path: string }
  | { type: 'search' }
  /** Whether leaving it now would lose something typed. */
  | { type: 'unsaved'; dirty: boolean };

/**
 * What the framed app just said, or null for anything that is not it speaking, or not something it
 * may say. `isAppTarget` is an allow-list: one `/`, then plain names and maybe a query, so no
 * scheme, no host and no `//` gets through, in the app or in the dashboard.
 */
export function fromApp(
  event: { origin: string; source: unknown; data: unknown },
  frame: { origin: string; window: unknown },
): FromApp | null {
  if (event.origin !== frame.origin || !frame.window || event.source !== frame.window) return null;
  const said = event.data as { ns?: unknown; v?: unknown; type?: unknown; path?: unknown; dirty?: unknown } | null;
  if (typeof said !== 'object' || said?.ns !== 'omos-embed' || said.v !== 1) return null;
  if (said.type === 'search') return { type: 'search' };
  if (said.type === 'unsaved') return typeof said.dirty === 'boolean' ? { type: 'unsaved', dirty: said.dirty } : null;
  if (said.type !== 'ready' && said.type !== 'route' && said.type !== 'open-os') return null;
  return typeof said.path === 'string' && isAppTarget(said.path) ? { type: said.type, path: said.path } : null;
}

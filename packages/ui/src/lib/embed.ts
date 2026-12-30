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

/** Where the dashboard shows an app at `to` inside it. */
export const framedPage = (id: string, to = '/') => `/apps/${encodeURIComponent(id)}${to === '/' ? '' : to}`;

/** The place inside the app that an address of the dashboard is about. A bad one is its front page. */
export function placeInApp(id: string, at: { pathname: string; search: string }): string {
  const to = `${at.pathname.slice(framedPage(id).length) || '/'}${at.search}`;
  return isAppTarget(to) ? to : '/';
}

export type FromApp =
  /** The app is up, or went somewhere, or wants a page of the dashboard. Always a checked place. */
  { type: 'ready' | 'route' | 'open-os'; path: string } | { type: 'search' };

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
  const said = event.data as { ns?: unknown; v?: unknown; type?: unknown; path?: unknown } | null;
  if (typeof said !== 'object' || said?.ns !== 'omos-embed' || said.v !== 1) return null;
  if (said.type === 'search') return { type: 'search' };
  if (said.type !== 'ready' && said.type !== 'route' && said.type !== 'open-os') return null;
  return typeof said.path === 'string' && isAppTarget(said.path) ? { type: said.type, path: said.path } : null;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState, type ReactNode } from 'react';
import { Box } from 'lucide-react';
import { knownApp, type KnownApp } from '../console/appIcon';
import { appFaviconUrl, appInitial, appColor } from '../lib/apps';

interface IconApp {
  id: string;
  name: string;
  icon?: string;
  https?: boolean;
  openPort?: number | null;
  running: boolean;
  /** Its path through the tunnel, and whether it is shared online — from outside,
   *  only a shared app's icon can be loaded (lib/app-url.ts). */
  path?: string;
  exposed?: boolean;
}

const chat = <path d="M10 2.25a7.75 7.75 0 1 1-3.6 14.6L2.25 17.75l.9-4.15A7.75 7.75 0 0 1 10 2.25z" />;

/** Drawn on 20 units, not 24: at 20px, the size they are read at most, the edges fall on whole pixels. */
const SYMBOLS: Record<KnownApp, ReactNode> = {
  // A screen with a clock in it.
  display: (
    <>
      <rect x="1.25" y="1.75" width="17.5" height="13.5" rx="1.75" />
      <path d="M6 18.25h8" />
      <path fill="currentColor" stroke="none" fillRule="evenodd" d="M5 8.5a5 5 0 1 0 10 0a5 5 0 1 0-10 0zM9 5v5h4V9h-3V5z" />
    </>
  ),
  // A payment card.
  donations: (
    <>
      <rect x="1.25" y="3.25" width="17.5" height="13.5" rx="1.75" />
      <path fill="currentColor" stroke="none" d="M1 6h18v3H1zM4 12h5v2H4z" />
    </>
  ),
  // A phone with a clock over its corner.
  companion: (
    <>
      <path d="M12.25 5V3a1.75 1.75 0 0 0-1.75-1.75H4A1.75 1.75 0 0 0 2.25 3v14A1.75 1.75 0 0 0 4 18.75h3" />
      <path fill="currentColor" stroke="none" fillRule="evenodd" d="M5 3h4v1H5zM7 13a6 6 0 1 0 12 0a6 6 0 1 0-12 0zM12 9v5h4v-1h-3V9z" />
    </>
  ),
  // A card reader and the waves of tapping it.
  kiosk: (
    <>
      <rect x="1.25" y="5.25" width="9.5" height="13.5" rx="1.5" />
      <path fill="currentColor" stroke="none" d="M3 7h6v4H3zM3 12h2v2H3zM7 12h2v2H7zM3 15h2v2H3zM7 15h2v2H7z" />
      <path strokeWidth="2" d="M13.5 5.5a5 5 0 0 1 0 4.5M16.5 2.5a10.5 10.5 0 0 1 0 10.5" />
    </>
  ),
  // An open book.
  students: (
    <>
      <path d="M10 5.5C8.5 3.75 6.5 3.25 1.25 3.25v12.5c5.25 0 7.25.5 8.75 2c1.5-1.5 3.5-2 8.75-2V3.25C13.5 3.25 11.5 3.75 10 5.5z" />
      <path strokeWidth="2" d="M10 6v11" />
      <path strokeWidth="1" d="M4 7.5h3M4 10.5h3M13 7.5h3M13 10.5h3" />
    </>
  ),
  whatsapp: chat,
  openwa: chat,
};

/**
 * An app, wherever the dashboard shows one: our own symbol for the apps that have one, else the
 * app's own icon. The App Store is the exception, with the real logo for every app (`AppLogo`).
 */
export function AppIcon({ app, size, plain }: { app: IconApp; size: number; /** A box, not a picture, for an app without a symbol. */ plain?: boolean }) {
  const known = knownApp(app.id);
  if (known)
    return (
      <svg
        className="app-symbol"
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flex: 'none', color: `var(--app-${known}, currentColor)` }}
        aria-hidden
      >
        {SYMBOLS[known]}
      </svg>
    );
  if (plain) return <Box size={size} strokeWidth={1.5} aria-hidden />;
  return <AppLogo app={app} size={size} />;
}

/** The app's own logo, else the running app's favicon from its own port, else a colourful initial. */
export function AppLogo({ app, size }: { app: IconApp; size: number }) {
  const [failed, setFailed] = useState(false);
  const favicon = !app.icon && app.running ? appFaviconUrl(app) : null;
  const src = app.icon ?? (failed ? null : favicon);

  return (
    <div
      className="app-icon"
      style={{
        width: size,
        height: size,
        background: src ? 'var(--surface-1)' : appColor(app.id),
      }}
    >
      {src ? <img src={src} alt="" onError={() => setFailed(true)} /> : appInitial(app.name)}
    </div>
  );
}

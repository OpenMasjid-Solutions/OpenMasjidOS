// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The authenticated desktop shell: the top bar (brand at the start, clock and account at
 * the end — the same header every OpenMasjid app has), the page content, and the floating
 * dock. A fresh tab gets a flash of the mark, too brief to wait for.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import { ProfileMenu } from './ProfileMenu';
import { Dock } from './Dock';
import { Splash } from './Splash';
import { WindowManager } from './WindowManager';
import { Clock } from './Clock';
import { MasjidMark } from './Glyphs';
import { AppearanceSync } from './AppearanceSync';
import { WindowsProvider } from './Windows';
import { usePrefs } from '../lib/prefs';

const SPLASH_FLAG = 'omos-splash-shown';

export function AppShell({ children, onSignedOut }: { children: ReactNode; onSignedOut: () => void }) {
  const prefs = usePrefs();
  // Show the welcome splash at most once per tab session, so reloads and
  // navigation feel instant while a fresh visit still gets the nice intro.
  const [showSplash, setShowSplash] = useState(() => {
    if (!prefs.showSplash) return false;
    try {
      return sessionStorage.getItem(SPLASH_FLAG) !== '1';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (!showSplash) return;
    try {
      sessionStorage.setItem(SPLASH_FLAG, '1');
    } catch {
      /* private mode — just shows each load */
    }
    const id = setTimeout(() => setShowSplash(false), 250);
    return () => clearTimeout(id);
  }, [showSplash]);

  return (
    // The windows belong to this sign-in. Held above the sign-in screen, they outlived a
    // sign-out, and signing back in remounted every one — an app's update window ran
    // its update again, and "Update all" started over from the first app.
    <WindowsProvider>
      <div className="app-shell">
        <AnimatePresence>
          {showSplash && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'var(--scene-base)' }}>
              <Splash onSkip={() => setShowSplash(false)} />
            </div>
          )}
        </AnimatePresence>

        <div className="topbar">
          <div className="brand">
            <MasjidMark size={26} />
            <b>OpenMasjidOS</b>
          </div>
          <Clock />
          <ProfileMenu onSignedOut={onSignedOut} />
        </div>
        <main className="app-main">{children}</main>
        <WindowManager />
        <Dock />
        <AppearanceSync />
      </div>
    </WindowsProvider>
  );
}

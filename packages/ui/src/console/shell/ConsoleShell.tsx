// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Everything around the page once somebody has signed in: top bar, rail, updates panel, windows. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AnimatePresence } from 'motion/react';
import { AppearanceSync } from '../../components/AppearanceSync';
import { format } from '../../components/Clock';
import { Splash } from '../../components/Splash';
import { WindowManager } from '../../components/WindowManager';
import { WindowsProvider } from '../../components/Windows';
import { cn } from '../../lib/cn';
import { usePrefs } from '../../lib/prefs';
import { trpc } from '../../lib/trpc';
import { Notice } from '../Notice';
import { Rail } from './Rail';
import { lostContact } from './tabs';
import { TopBar } from './TopBar';
import { OpenUpdates, UpdatesPanel, useUpdates } from './UpdatesPanel';
import './shell.css';

const SPLASH_FLAG = 'omos-splash-shown';

export function ConsoleShell({ children, onSignedOut }: { children: ReactNode; onSignedOut: () => void }) {
  const { t } = useTranslation();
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
    const id = setTimeout(() => setShowSplash(false), 700); // long enough to read the greeting
    return () => clearTimeout(id);
  }, [showSplash]);

  const user = trpc.auth.me.useQuery().data?.username;
  const [hour] = useState(() => new Date().getHours());
  const greeting = t(
    hour < 12 ? 'console.shell.goodMorning' : hour < 18 ? 'console.shell.goodAfternoon' : 'console.shell.goodEvening',
    { name: prefs.dashboardName.trim() || user || 'OpenMasjidOS' },
  );

  // The app tabs' poll. It goes on trying, so this clears by itself.
  const poll = trpc.apps.list.useQuery(undefined, { refetchInterval: 8000 });
  const lost = lostContact(poll);

  const main = useRef<HTMLElement>(null);
  const updatesButton = useRef<HTMLButtonElement>(null);
  const updates = useUpdates();
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const closeUpdates = useCallback(() => setUpdatesOpen(false), []);
  /** The button on the page that opened it, when it wasn't the one in the bar. */
  const opener = useRef<HTMLElement | null>(null);
  const openUpdates = useCallback((from: HTMLElement) => {
    opener.current = from;
    setUpdatesOpen(true);
  }, []);
  // The last one is done, and its button has gone.
  useEffect(() => {
    if (updates.count === 0) closeUpdates();
  }, [updates.count, closeUpdates]);

  const { pathname } = useLocation();
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    closeUpdates();
    // `main` is what scrolls, and it stays mounted, so without this a new page opens where
    // the last one was left. The focus follows, or the arrow keys would not scroll it.
    main.current?.scrollTo(0, 0);
    if (!main.current?.contains(document.activeElement)) main.current?.focus({ preventScroll: true });
  }, [pathname, closeUpdates]);

  return (
    // The windows belong to this sign-in. Held above the sign-in screen, they outlived a
    // sign-out, and signing back in remounted every one — an app's update window ran
    // its update again, and "Update all" started over from the first app.
    <WindowsProvider>
      <AnimatePresence>
        {showSplash && (
          <div style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'var(--scene-base)' }}>
            <Splash greeting={greeting} onSkip={() => setShowSplash(false)} />
          </div>
        )}
      </AnimatePresence>
      <div className={cn('c-shell', lost && 'c-shell--lost')}>
        <button type="button" className="c-skip console" onClick={() => main.current?.focus()}>
          {t('console.shell.skip')}
        </button>
        <TopBar
          onSignedOut={onSignedOut}
          updateCount={updates.count}
          updatesOpen={updatesOpen}
          onUpdates={() => {
            opener.current = null;
            setUpdatesOpen((open) => !open);
          }}
          updatesButton={updatesButton}
        />
        <Rail />
        {lost && (
          <div className="c-lost console">
            <Notice tone="bad">
              {t('console.shell.lost')}{' '}
              {poll.dataUpdatedAt > 0 &&
                t('console.shell.lostSince', format(new Date(poll.dataUpdatedAt), prefs.clock24h, prefs.timezone))}
            </Notice>
          </div>
        )}
        <main ref={main} className="c-main" tabIndex={-1}>
          <OpenUpdates.Provider value={openUpdates}>{children}</OpenUpdates.Provider>
        </main>
        <UpdatesPanel
          updates={updates}
          open={updatesOpen}
          onClose={closeUpdates}
          back={() => (opener.current?.isConnected ? opener.current : (updatesButton.current ?? main.current))}
        />
      </div>
      {/* Outside the shell's grid: a window goes above all of it. */}
      <WindowManager />
      <AppearanceSync />
    </WindowsProvider>
  );
}

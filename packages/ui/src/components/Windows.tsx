// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * A small window manager for in-dashboard windows (terminals, logs, file
 * viewers). Windows are owned at the top level (see WindowManager, mounted in
 * the shell) so they survive route changes — minimizing a terminal and walking to
 * Settings keeps it alive in the top bar. Window content stays mounted while
 * minimized (hidden with CSS) so live connections (a terminal, a log stream)
 * are never dropped.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

export interface OpenWindowOptions {
  title: string;
  node: ReactNode;
  /** Wider frame (terminals, logs, file editors). */
  wide?: boolean;
  /** Beside its name, on its bar and in the top bar's list. */
  icon?: ReactNode;
  /** Reopening with the same key focuses the existing window instead of duplicating it. */
  dedupeKey?: string;
  /**
   * Hide the close control: the window cannot be dismissed until `setLocked(id, false)`.
   *
   * ONLY for work that must not be interrupted or repeated — an update in progress.
   * Closing an update window and pressing the button again used to start a second update
   * over the first, which is how an app stopped coming back. Minimizing is still allowed:
   * the work is unaffected and the top bar brings it back, so it is not a way "out".
   */
  locked?: boolean;
}

export interface WindowState {
  id: number;
  title: string;
  node: ReactNode;
  wide: boolean;
  icon?: ReactNode;
  dedupeKey?: string;
  locked: boolean;
  minimized: boolean;
  fullscreen: boolean;
  /** Monotonic focus order — higher is more recently focused (front). */
  z: number;
}

interface WindowsApi {
  windows: WindowState[];
  open: (opts: OpenWindowOptions) => number;
  close: (id: number) => void;
  minimize: (id: number) => void;
  restore: (id: number) => void;
  focus: (id: number) => void;
  toggleFullscreen: (id: number) => void;
  /** Release a locked window once its work is finished. */
  setLocked: (id: number, locked: boolean) => void;
}

const noop = () => {};
const WindowsCtx = createContext<WindowsApi>({
  windows: [],
  open: () => -1,
  close: noop,
  minimize: noop,
  restore: noop,
  focus: noop,
  toggleFullscreen: noop,
  setLocked: noop,
});

export function useWindows(): WindowsApi {
  return useContext(WindowsCtx);
}

/**
 * Whether the window something is rendered in is showing — true outside a window. A
 * minimised window stays mounted (a terminal keeps its connection), which also kept
 * anything inside it polling for a screen nobody could see. WindowManager provides it.
 */
const WindowVisibleCtx = createContext(true);
export const WindowVisibleProvider = WindowVisibleCtx.Provider;
export function useWindowVisible(): boolean {
  return useContext(WindowVisibleCtx);
}

export function WindowsProvider({ children }: { children: ReactNode }) {
  const [windows, setWindows] = useState<WindowState[]>([]);
  // A ref mirror so open()/dedupe can read the current list synchronously.
  const ref = useRef<WindowState[]>([]);
  const idRef = useRef(1);
  const zRef = useRef(1);

  const setWins = useCallback((updater: (list: WindowState[]) => WindowState[]) => {
    setWindows((list) => {
      const next = updater(list);
      ref.current = next;
      return next;
    });
  }, []);

  const focus = useCallback(
    (id: number) => {
      // Already in front and showing: nothing to change. Every pointerdown inside a
      // window lands here, and a new list re-rendered the dock, the dashboard and every
      // app card on each click in a terminal.
      const win = ref.current.find((w) => w.id === id);
      if (win && !win.minimized && ref.current.every((w) => w.z <= win.z)) return;
      const z = ++zRef.current;
      setWins((list) => list.map((w) => (w.id === id ? { ...w, z, minimized: false } : w)));
    },
    [setWins],
  );

  const open = useCallback(
    (opts: OpenWindowOptions) => {
      if (opts.dedupeKey) {
        const existing = ref.current.find((w) => w.dedupeKey === opts.dedupeKey);
        // A new piece of work (a locked request) replaces a window whose work has
        // finished (unlocked): pressing Update again only brought the finished window
        // to the front. Anything else — work still running, a window that just shows
        // something — is brought to the front as it is.
        if (existing && !(opts.locked && !existing.locked)) {
          focus(existing.id);
          return existing.id;
        }
        if (existing) setWins((list) => list.filter((w) => w.id !== existing.id));
      }
      const id = idRef.current++;
      const z = ++zRef.current;
      setWins((list) => [
        ...list,
        {
          id,
          title: opts.title,
          node: opts.node,
          wide: opts.wide ?? false,
          icon: opts.icon,
          dedupeKey: opts.dedupeKey,
          locked: opts.locked ?? false,
          minimized: false,
          fullscreen: false,
          z,
        },
      ]);
      return id;
    },
    [focus, setWins],
  );

  // A locked window ignores close() entirely, wherever it is called from — the frame's
  // control, the Escape handler, or any future caller. Enforcing it here rather than only
  // hiding the button means there is one rule, not one per entry point.
  const close = useCallback(
    (id: number) => setWins((list) => (list.find((w) => w.id === id)?.locked ? list : list.filter((w) => w.id !== id))),
    [setWins],
  );
  const setLocked = useCallback(
    (id: number, locked: boolean) => setWins((list) => list.map((w) => (w.id === id ? { ...w, locked } : w))),
    [setWins],
  );
  const minimize = useCallback(
    (id: number) => setWins((list) => list.map((w) => (w.id === id ? { ...w, minimized: true } : w))),
    [setWins],
  );
  const toggleFullscreen = useCallback(
    (id: number) => setWins((list) => list.map((w) => (w.id === id ? { ...w, fullscreen: !w.fullscreen } : w))),
    [setWins],
  );

  // Stable context value: the callbacks are useCallback-stable, so this only
  // changes when the window list does — consumers don't re-render every render.
  const value = useMemo(
    () => ({ windows, open, close, minimize, restore: focus, focus, toggleFullscreen, setLocked }),
    [windows, open, close, minimize, focus, toggleFullscreen, setLocked],
  );

  return <WindowsCtx.Provider value={value}>{children}</WindowsCtx.Provider>;
}

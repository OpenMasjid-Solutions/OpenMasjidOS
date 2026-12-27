// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Renders every open window (terminals, logs, file viewers). Mounted once in the
 * shell, above the routed page, so windows persist across navigation. Minimized
 * ones stay mounted but hidden; the top bar's list of open windows restores them.
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Minus, Maximize2 } from 'lucide-react';
import { useWindows, WindowVisibleProvider, type WindowState } from './Windows';
import { IconButton } from '../console/Button';
import { cn } from '../lib/cn';
import { ErrorBoundary } from './ErrorBoundary';

export function WindowManager() {
  const { windows, close } = useWindows();
  // Stack by focus order so the most-recently-focused window is on top.
  const ordered = [...windows].sort((a, b) => a.z - b.z);

  // Escape closes only the front-most (highest-z) non-minimized window — one
  // listener here, not one per frame (which would close them all at once).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Already handled by whatever it was meant for — a menu closing (Radix marks the
      // event handled but lets it travel on). Closing the window too took a live
      // terminal with it. A dialog's Escape never gets here at all (console/Dialog.tsx).
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Escape typed into a box belongs to the box: in the file editor it threw away
      // unsaved text with the window, and in a rename box it closed the file manager.
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.closest('input, textarea, select'))) return;
      const visible = windows.filter((w) => !w.minimized);
      if (visible.length === 0) return;
      const front = visible.reduce((a, b) => (b.z > a.z ? b : a));
      close(front.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [windows, close]);

  return (
    <>
      {ordered.map((w, i) => (
        <WindowFrame key={w.id} win={w} zIndex={110 + i} />
      ))}
    </>
  );
}

/** Pressing one of the bar's buttons is not a drag, nor half of a double-click on the bar. */
const onButton = (e: { target: EventTarget }) => !!(e.target as HTMLElement).closest('button');

function WindowFrame({ win, zIndex }: { win: WindowState; zIndex: number }) {
  const { t } = useTranslation();
  const { close, minimize, focus, toggleFullscreen } = useWindows();
  const frameRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  // Tear down any in-flight drag listeners if the window unmounts mid-drag,
  // so a closed window can't leak a pointermove handler.
  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanup.current?.(), []);

  function startDrag(e: ReactPointerEvent) {
    if (win.fullscreen || onButton(e)) return;
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    const start = pos ?? { x: rect.left, y: rect.top };
    const offX = e.clientX - start.x;
    const offY = e.clientY - start.y;
    setPos(start);

    const onMove = (ev: PointerEvent) => {
      const x = Math.max(0, Math.min(window.innerWidth - 120, ev.clientX - offX));
      const y = Math.max(0, Math.min(window.innerHeight - 60, ev.clientY - offY));
      setPos({ x, y });
    };
    // A touch the browser takes over ends in pointercancel, never pointerup — so both end
    // the drag, or the move listener stays attached for good.
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragCleanup.current = null;
    };
    dragCleanup.current = onUp;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    e.preventDefault();
  }

  const positionStyle: CSSProperties = win.fullscreen
    ? { left: '2vw', top: '4vh', width: '96vw', height: '92vh', transform: 'none' }
    : pos
      ? { left: pos.x, top: pos.y, transform: 'none' }
      : {};

  return (
    <div
      ref={frameRef}
      className={cn('console win-pos', !win.fullscreen && !pos && 'win-pos--center')}
      style={{ ...positionStyle, zIndex, display: win.minimized ? 'none' : undefined }}
      onPointerDown={() => focus(win.id)}
    >
      <div className={cn('win', win.wide && 'win--wide')} style={win.fullscreen ? { width: '100%', height: '100%', maxHeight: 'none' } : undefined}>
        <header className="win-head" onPointerDown={startDrag} onDoubleClick={(e) => onButton(e) || toggleFullscreen(win.id)}>
          <h2 className="win-title">
            <span aria-hidden>{win.icon}</span>
            <span dir="auto">{win.title}</span>
          </h2>
          <IconButton icon={Minus} label={t('windows.minimize')} onClick={() => minimize(win.id)} />
          <IconButton icon={Maximize2} label={t('windows.fullscreen')} onClick={() => toggleFullscreen(win.id)} />
          {/* No close control while the window is locked (an update in progress). The
              manager's close() refuses it anyway; hiding the button stops it being an
              invitation. Minimize stays: the work is unaffected, and the top bar brings
              it back, so it is not a way out of it. */}
          {!win.locked && <IconButton icon={X} label={t('common.close')} onClick={() => close(win.id)} />}
        </header>
        <div className="win-body">
          <ErrorBoundary>
            <WindowVisibleProvider value={!win.minimized}>{win.node}</WindowVisibleProvider>
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}

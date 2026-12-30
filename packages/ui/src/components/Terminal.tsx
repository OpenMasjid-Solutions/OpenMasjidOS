// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * An xterm.js terminal wired to a core WebSocket terminal endpoint. Used for
 * the root shell and per-app shells (both gated server-side).
 */
import { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
// Bundled with this lazy chunk (not the initial load) — xterm's JS is already
// loaded on demand, so its stylesheet should ride along with it.
import '@xterm/xterm/css/xterm.css';
import { askBeforeUnload } from '../console/unload';
import { withKey } from '../lib/session';
import i18n from '../lib/i18n';

export function Terminal({ wsPath }: { wsPath: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const css = getComputedStyle(el);
    const term = new XTerm({
      fontFamily: css.getPropertyValue('--mono'),
      fontSize: 13,
      cursorBlink: true,
      theme: { background: css.getPropertyValue('--bg'), foreground: css.getPropertyValue('--text-1') },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // The handshake can't carry a header, so the dashboard key rides in ?k=.
    const ws = new WebSocket(`${proto}//${window.location.host}${withKey(wsPath)}`);
    ws.binaryType = 'arraybuffer';

    const sendResize = () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ __resize: [term.cols, term.rows] }));
      }
    };

    // An app opens in this tab, which would end the shell and whatever runs in it.
    let stopAsking = () => {};
    ws.onopen = () => {
      stopAsking = askBeforeUnload();
      sendResize();
      term.focus();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') term.write(ev.data);
      else term.write(new Uint8Array(ev.data as ArrayBuffer));
    };
    // Written into the xterm buffer rather than rendered by React, so it takes the i18n
    // instance directly. Still has to be translated — it is the last thing an admin sees
    // when a shell drops.
    ws.onclose = () => {
      stopAsking();
      term.write(`\r\n\x1b[2m[${i18n.t('common.sessionClosed')}]\x1b[0m\r\n`);
    };

    const onData = term.onData((d) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(d);
    });

    const onResize = () => {
      try {
        fit.fit();
      } catch {
        /* element not measurable yet */
      }
      sendResize();
    };
    window.addEventListener('resize', onResize);
    const ro = new ResizeObserver(() => onResize());
    ro.observe(el);

    return () => {
      stopAsking();
      window.removeEventListener('resize', onResize);
      ro.disconnect();
      onData.dispose();
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      term.dispose();
    };
  }, [wsPath]);

  // Asks for 60vh and takes what the window has: more when it fills the screen, less on a
  // short laptop, where a fixed height put a scrollbar round a pane that scrolls itself.
  return <div ref={ref} className="c-term" data-theme="dark" />;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * `/apps/<app>/…`: an app shown under the dashboard's own top bar (One Dashboard, a trial:
 * Settings → Advanced). Only for an app the server gave a port for it, which it never does from
 * outside. For every other app this address is its panel on Apps, as it always was.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { Button } from '../console/Button';
import { EmptyState } from '../console/EmptyState';
import { Page } from '../console/Page';
import { Skeleton } from '../console/Skeleton';
import { OPEN_SEARCH } from '../console/shell/Search';
import { framedPage, fromApp, placeInApp } from '../lib/embed';
import { appearanceHash, isFramed, openApp } from '../lib/apps';
import { shortName } from '../lib/device-rows';
import { usePrefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';
import type { InstalledApp } from '../lib/types';
import { ToAppPanel } from './Apps';
import { OpenApp } from './OpenApp';
import './framed-app.css';

/** How long the app has to say it is there. Firefox shows its warning in the frame, and says nothing. */
const READY_MS = 5000;

export function FramedApp() {
  const { id = '' } = useParams();
  const list = trpc.apps.list.useQuery();
  const app = list.data?.find((a) => a.id === id);
  const to = placeInApp(id, useLocation());
  // Docker says it is running before its page is there.
  const [starting, setStarting] = useState(false);
  const [again, setAgain] = useState(0);

  if (list.isPending) return <Skeleton rows={3} />;
  if (!app || !isFramed(app)) return <ToAppPanel />;
  if (starting || (!app.running && !app.unread)) return <OpenApp framedAt={to} onStarting={setStarting} />;
  return <Frame key={`${app.framePort} ${again}`} app={app} to={to} tryAgain={() => setAgain(again + 1)} />;
}

function Frame({ app, to, tryAgain }: { app: InstalledApp; to: string; tryAgain: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const prefs = usePrefs();
  const box = useRef<HTMLIFrameElement>(null);
  const origin = `https://${window.location.hostname}:${app.framePort}`;
  // Only where it starts: a new address would load the app again.
  const [src] = useState(() => origin + to + appearanceHash({ embed: 1, parentOrigin: window.location.origin }));
  /** How often it has said it is there: once, and again whenever it loads itself again. */
  const [loads, setLoads] = useState(0);
  const ready = loads > 0;
  const [late, setLate] = useState(false);
  /** Where the app is, as far as it has said or been told. */
  const at = useRef(to);

  const tell = (message: { type: 'navigate'; path: string } | { type: 'appearance'; [look: string]: string }) =>
    box.current?.contentWindow?.postMessage({ ns: 'omos-embed', v: 1, ...message }, origin);

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setLate(true), READY_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  const hear = useRef<(e: MessageEvent) => void>(() => {});
  hear.current = (e) => {
    const said = fromApp(e, { origin, window: box.current?.contentWindow });
    if (!said) return;
    if (said.type === 'search') return void window.dispatchEvent(new Event(OPEN_SEARCH));
    if (said.type === 'open-os') return navigate(said.path);
    if (said.type === 'ready') {
      setLoads((n) => n + 1);
      if (to !== at.current) return; // asked for since it began to load: the effect below says so
    }
    if (said.path === at.current) return;
    at.current = said.path;
    // Replaced: the app's own step is in this tab's history already, so Back has one to undo.
    navigate(framedPage(app.id, said.path), { replace: true });
  };
  useEffect(() => {
    const listen = (e: MessageEvent) => hear.current(e);
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);

  // Back, Forward, or a link in the dashboard to another place in this app.
  useEffect(() => {
    if (!ready || to === at.current) return;
    at.current = to;
    tell({ type: 'navigate', path: to });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, loads]);

  useEffect(() => {
    if (!ready) return;
    const say = () =>
      tell({
        type: 'appearance',
        // As it was settled: the app cannot know what "Follow system" came to here.
        theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
        accent: prefs.accent,
        style: prefs.style,
        lang: prefs.language,
      });
    say();
    const system = window.matchMedia('(prefers-color-scheme: light)');
    system.addEventListener('change', say);
    return () => system.removeEventListener('change', say);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loads, prefs.theme, prefs.accent, prefs.style, prefs.language]);

  const name = { app: shortName(app) };
  return (
    <>
      {!ready && !late && (
        <div className="console">
          <p className="c-empty framed-wait" role="status">
            {t('console.open.opening', name)}
          </p>
        </div>
      )}
      {!ready && late && (
        <Page title={name.app}>
          <EmptyState
            icon={CircleAlert}
            title={t('console.framed.lateTitle', name)}
            action={
              <>
                <Button kind="solid" onClick={() => openApp(app, to)}>
                  {t('console.map.openApp', name)}
                </Button>
                {/* The port sends the browser straight back here once its warning is accepted. */}
                <Button onClick={() => window.location.assign(`${origin}/`)}>{t('console.framed.allow')}</Button>
                <button type="button" className="c-link" onClick={tryAgain}>
                  {t('common.tryAgain')}
                </button>
              </>
            }
          >
            {t('console.framed.lateBody', name)}
          </EmptyState>
        </Page>
      )}
      <iframe
        ref={box}
        className="framed-app c-page"
        hidden={!ready}
        title={name.app}
        src={src}
        // Everything an app's own page does but one: it cannot move this window anywhere.
        // It keeps its own origin, which is not the dashboard's.
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
        allow="fullscreen; clipboard-write"
        // Our address and nothing after it, so the port can tell the dashboard from another app's page.
        referrerPolicy="origin"
      />
    </>
  );
}

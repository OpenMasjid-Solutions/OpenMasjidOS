// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * `/apps/<app>/…`: an app shown under the dashboard's own top bar (One Dashboard). Only for an app
 * the server gave a port for it, which it never does from outside. For every other app this address
 * is its panel on Apps, as it always was.
 *
 * Once opened, an app stays loaded until signing out, hidden while the admin is elsewhere, so
 * coming back to it is instant and nothing typed in it is lost. Hidden, it can say where it is and
 * whether something is unsaved, and nothing it says moves the dashboard.
 */
import { createContext, lazy, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { knownApp } from '../console/appIcon';
import { Button } from '../console/Button';
import { EmptyState } from '../console/EmptyState';
import { Page } from '../console/Page';
import { Skeleton } from '../console/Skeleton';
import { OPEN_SEARCH } from '../console/shell/Search';
import { markUnsaved } from '../console/unsaved';
import { framedPage, fromApp, leftAt, placeInApp, withoutOpening } from '../lib/embed';
import { framedHash, isFramed, openApp } from '../lib/apps';
import { shortName } from '../lib/device-rows';
import { usePrefs } from '../lib/prefs';
import { trpc } from '../lib/trpc';
import type { InstalledApp } from '../lib/types';
import './framed-app.css';

const ToAppPanel = lazy(() => import('./Apps').then((m) => ({ default: m.ToAppPanel })));
const OpenApp = lazy(() => import('./OpenApp').then((m) => ({ default: m.OpenApp })));

/** How long the app has to say it is there. Firefox shows its warning in the frame, and says nothing. */
const READY_MS = 5000;

/** An app on screen, and the place in it the address is about. */
interface Shown {
  id: string;
  port: number;
  to: string;
}
const ShowApp = createContext<(app: Shown | null) => void>(() => {});

const isUp = (app: InstalledApp) => app.running || app.unread;

/** The page at `/apps/<app>/…`. The frame itself is drawn by AppFrames, so that it outlives this. */
export function FramedApp() {
  const { id = '' } = useParams();
  const list = trpc.apps.list.useQuery();
  const app = list.data?.find((a) => a.id === id);
  const to = placeInApp(id, useLocation());
  // Docker says it is running before its page is there.
  const [starting, setStarting] = useState<string>();

  if (list.isPending) return <Skeleton rows={3} />;
  if (!app || !isFramed(app)) return <ToAppPanel />;
  if (starting === id || !isUp(app)) return <OpenApp key={id} framedAt={to} onStarting={(now) => setStarting(now ? id : undefined)} />;
  return <Show id={id} port={app.framePort!} to={to} />;
}

function Show({ id, port, to }: Shown) {
  const show = useContext(ShowApp);
  // Before anything is painted, so an app that is loaded already is there at once.
  useLayoutEffect(() => {
    show({ id, port, to });
    return () => show(null);
  }, [show, id, port, to]);
  return null;
}

/** Around the pages: every app opened since signing in, the one on screen and the hidden ones. */
export function AppFrames({ children }: { children: ReactNode }) {
  const apps = trpc.apps.list.useQuery().data;
  const [shown, setShown] = useState<Shown | null>(null);
  // In the order they were opened. A frame that is moved in the page is loaded again.
  const [opened, setOpened] = useState<{ id: string; port: number; again: number }[]>([]);
  const [show] = useState(() => (app: Shown | null) => {
    setShown(app);
    if (app) setOpened((all) => (all.some((o) => o.id === app.id && o.port === app.port) ? all : [...all.filter((o) => o.id !== app.id), { id: app.id, port: app.port, again: 0 }]));
  });

  // Stopped, removed, or no longer one that may be shown here: it is gone, and not back by itself.
  const may = (o: { id: string; port: number }) => apps?.find((a) => a.id === o.id && isFramed(a) && a.framePort === o.port && isUp(a));
  const gone = !!apps && opened.some((o) => !may(o));
  useEffect(() => {
    if (gone) setOpened((all) => all.filter(may));
  });

  // A hidden app that took the keyboard would read what is typed in the dashboard, or in another app.
  // Chrome and Edge refuse it that (`allow`, below). Elsewhere it is unloaded, at once: giving the
  // keyboard back was tried, and the browser can go on sending the keys to the app. So was `inert`.
  const any = opened.length > 0;
  useEffect(() => {
    if (!any) return;
    let last: Element | null = null;
    const look = () => {
      const has = document.activeElement;
      const id = has instanceof HTMLIFrameElement && has.dataset.away;
      // For a moment, while it is being taken, nothing has it.
      if (!id) return void (last = has === document.body ? last : has);
      // The frame first, so that its keyboard goes with it.
      flushSync(() => setOpened((all) => all.filter((o) => o.id !== id)));
      window.focus();
      // Never into an app, which the browser can get wrong: the next one to take it would not be seen.
      if (last instanceof HTMLElement && !(last instanceof HTMLIFrameElement)) last.focus({ preventScroll: true });
    };
    // Taken from the dashboard, which hears of it, and from the app on screen, which does not.
    window.addEventListener('blur', look);
    const timer = setInterval(look, 50);
    return () => {
      window.removeEventListener('blur', look);
      clearInterval(timer);
    };
  }, [any]);

  return (
    <ShowApp.Provider value={show}>
      {children}
      {opened.map((o) => {
        const app = may(o);
        return (
          app && (
            <Frame
              key={`${o.id} ${o.port} ${o.again}`}
              app={app}
              apps={apps!}
              to={shown?.id === o.id ? shown.to : undefined}
              tryAgain={() => setOpened((all) => all.map((x) => (x.id === o.id ? { ...x, again: x.again + 1 } : x)))}
            />
          )
        );
      })}
    </ShowApp.Provider>
  );
}

/** `to`: where the address says it should be. None while it is hidden. */
function Frame({ app, apps, to, tryAgain }: { app: InstalledApp; apps: InstalledApp[]; to?: string; tryAgain: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const prefs = usePrefs();
  const box = useRef<HTMLIFrameElement>(null);
  const origin = `https://${window.location.hostname}:${app.framePort}`;
  // Only where it starts: a new address would load the app again. It is always opened to be shown.
  const [start] = useState(to ?? '/');
  const [src] = useState(() => origin + start + framedHash(app));
  const onScreen = to !== undefined;
  /** How often it has said it is there: once, and again whenever it loads itself again. */
  const [loads, setLoads] = useState(0);
  const ready = loads > 0;
  const [late, setLate] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => (dirty ? markUnsaved(true) : undefined), [dirty]);
  /** Where the app is, as far as it has said or been told. */
  const at = useRef(start);
  // And where coming back to it goes, for as long as it is loaded.
  useEffect(() => () => void leftAt.delete(app.id), [app.id]);
  useEffect(() => {
    if (to !== undefined) leftAt.set(app.id, to);
  }, [app.id, to]);

  const tell = (message: { type: 'navigate'; path: string } | { type: 'visibility'; visible: boolean } | { type: 'appearance'; [look: string]: string }) =>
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
    // Hidden, it has no say in what is on screen.
    if (!onScreen && (said.type === 'search' || said.type === 'open-os')) return;
    if (said.type === 'search') return void window.dispatchEvent(new Event(OPEN_SEARCH));
    if (said.type === 'unsaved') return setDirty(said.dirty);
    if (said.type === 'open-os') return navigate(withoutOpening(said.path, (id) => apps.some((a) => a.id === id && isFramed(a))));
    if (said.type === 'ready') {
      setLoads((n) => n + 1);
      setDirty(false); // it was loaded again, and begins with nothing typed
      if (leftAt.get(app.id) !== at.current) return; // asked for since it began to load: the effect below says so
    }
    if (said.path === at.current) return;
    at.current = said.path;
    leftAt.set(app.id, said.path);
    if (!onScreen) return;
    // Replaced: the app's own step is in this tab's history already, so Back has one to undo.
    navigate(framedPage(app.id, said.path), { replace: true });
  };
  useEffect(() => {
    const listen = (e: MessageEvent) => hear.current(e);
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);

  // It had the keyboard when it was left (the Back button), which is no fault of its own.
  useLayoutEffect(() => {
    if (onScreen || document.activeElement !== box.current) return;
    box.current?.blur();
    window.focus();
  }, [onScreen]);

  // So it can stop its previews and its polling while nobody sees them.
  useEffect(() => {
    if (ready) tell({ type: 'visibility', visible: onScreen });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onScreen, loads]);

  // Back, Forward, or a link in the dashboard to another place in this app.
  useEffect(() => {
    if (!ready || to === undefined || to === at.current) return;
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
      {onScreen && !ready && !late && <Waiting id={app.id} />}
      {onScreen && !ready && late && (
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
        // Not `hidden`, which is display: none to our styles and would lose where it was scrolled to.
        data-away={!onScreen ? app.id : ready ? undefined : ''}
        title={name.app}
        src={src}
        // Everything an app's own page does but one: it cannot move this window anywhere.
        // It keeps its own origin, which is not the dashboard's.
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
        // And it takes the keyboard only when somebody presses something in it.
        allow="fullscreen; clipboard-write; focus-without-user-activation 'none'"
        // Our address and nothing after it, so the port can tell the dashboard from another app's page.
        referrerPolicy="origin"
      />
    </>
  );
}

/** Grey shapes where the app's own rail, header and cards will be (colorful.css tints them). */
function Waiting({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <div className="console c-page framed-wait" role="status" style={{ '--app': `var(--app-${knownApp(id)}, var(--accent))` } as CSSProperties}>
      <span className="visually-hidden">{t('common.loading')}</span>
      <div className="framed-wait__rail" aria-hidden>
        {[1, 2, 3, 4, 5].map((n) => (
          <i key={n} />
        ))}
      </div>
      <div className="framed-wait__page" aria-hidden>
        <div className="framed-wait__head">
          <span className="c-skel__bar" />
        </div>
        <div className="framed-wait__cards">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n}>
              <span className="c-skel__bar" />
              <span className="c-skel__bar" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

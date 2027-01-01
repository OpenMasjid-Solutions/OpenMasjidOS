// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { NavLink, useMatch, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { EllipsisVertical, House } from 'lucide-react';
import { AppIcon } from '../../components/AppIcon';
import { isFramed, launchApp } from '../../lib/apps';
import { cn } from '../../lib/cn';
import { shortName } from '../../lib/device-rows';
import { prefsStore, usePrefs } from '../../lib/prefs';
import { trpc } from '../../lib/trpc';
import type { InstalledApp } from '../../lib/types';
import { knownApp } from '../appIcon';
import { IconButton } from '../Button';
import { pageDir } from '../dir';
import { Menu, MenuItem } from '../Menu';
import { Tip } from '../Tip';
import { fitTabs, keepShown, laterHalf, moveTab, tabOrder } from './tabs';

/** The apps somebody can go to, and the one on screen now. */
export function useAppsHere() {
  // The poll the whole dashboard shares: this is the one user of the list that is always here.
  const list = trpc.apps.list.useQuery(undefined, { refetchInterval: 8000 });
  // An app the platform drives is not somewhere the masjid goes (core apps/managed.ts).
  const apps = (list.data ?? []).filter((a) => !a.managed);
  // The page of an app that is stopped (/app/<id>) belongs to that app's tab, so it has one there
  // even when it is not one of the pins. So does an app shown inside the dashboard (/apps/<id>/…).
  const stopped = useMatch('/app/:id')?.params.id;
  const inside = useMatch('/apps/:id/*')?.params.id;
  const here = stopped ?? apps.find((a) => a.id === inside && isFramed(a))?.id;
  return { list, apps, here };
}

/** What a tab is called. */
function useLabel() {
  const { t } = useTranslation();
  return (app: InstalledApp) => (app.running || app.unread ? shortName(app) : t('console.shell.appOff', { name: shortName(app) }));
}

const dot = (app: InstalledApp) => <i className={cn('c-dot', app.running ? 'c-dot--ok' : !app.unread && 'c-dot--off')} aria-hidden />;

/** The colour of an app's own symbol, for its tab while it is open (colorful.css). */
const tint = (app: InstalledApp) => {
  const known = knownApp(app.id);
  return known && ({ '--tab': `var(--app-${known}, var(--accent))` } as CSSProperties);
};

const waiting = (count: number) =>
  Array.from({ length: count }, (_, i) => (
    <span key={i} className="c-apptab c-apptab--wait" aria-hidden>
      <span className="c-skel__bar" />
    </span>
  ));

/** The masjid's apps in the top bar, and its name in the middle, which makes way for them. */
export function AppTabs() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hintId = useId();
  const { pinnedApps } = usePrefs();
  const { list, apps, here } = useAppsHere();
  const order = tabOrder(apps, pinnedApps);
  const tabs = [...order, ...(here && !order.includes(here) ? [here] : [])].flatMap((id) => apps.filter((a) => a.id === id));
  const last = useRef({ pinned: pinnedApps, order });
  useLayoutEffect(() => {
    const pins = keepShown(last.current, pinnedApps);
    last.current = { pinned: pinnedApps, order };
    if (pins !== pinnedApps) prefsStore.setPins(pins);
  });

  // Apps shown inside the dashboard are got ready for: a connection to each one's port (below).
  const framed = apps.filter((a) => isFramed(a) && a.running);

  const masjid = trpc.settings.get.useQuery().data?.masjid.name.trim();

  const box = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ bar: 0, lead: 0, room: 0 });
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      const bar = el.parentElement!.getBoundingClientRect();
      const room = el.getBoundingClientRect();
      const lead = pageDir() === 'rtl' ? bar.right - room.right : room.left - bar.left;
      setSpace({ bar: bar.width, lead, room: room.width });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // Until the list is here, grey shapes hold the places it will most likely fill.
  const fit = fitTabs(list.isPending ? pinnedApps.length || 5 : tabs.length, space);
  const shown = tabs.slice(0, fit.shown);
  const rest = tabs.slice(fit.shown);

  const [dragId, setDragId] = useState<string | null>(null);
  const place = (src: string, target: string, after: boolean) => {
    const next = moveTab(order, src, target, after);
    if (next !== order) prefsStore.setPins(next);
  };
  const onArrow = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (!e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const onward = (e.key === 'ArrowRight') !== (pageDir() === 'rtl');
    // Past the last place it goes behind "More apps", to the end, so the next app there comes out.
    const beside = onward && i === shown.length - 1 ? tabs[tabs.length - 1] : shown[i + (onward ? 1 : -1)];
    if (!beside) return;
    const tab = e.currentTarget;
    flushSync(() => place(shown[i].id, beside.id, onward));
    // React moves the tab by taking it out and putting it back, which drops the focus. One that
    // has gone into the menu leaves it to the app that took its place.
    (tab.isConnected ? tab : box.current!.querySelectorAll<HTMLElement>('[draggable]')[i]).focus();
  };

  const label = useLabel();

  return (
    <>
      {framed.map((a) => (
        <link key={a.id} rel="preconnect" href={`https://${window.location.hostname}:${a.framePort}`} />
      ))}
      <div
        ref={box}
        className="c-apptabs"
        role="group"
        aria-label={t('dashboard.installedApps')}
        onDrop={(e) => {
          e.preventDefault();
          // A tab dropped on "More apps" is gone from the bar, and its dragend with it.
          setDragId(null);
        }}
      >
        {list.isPending && waiting(fit.shown)}
        {shown.map((app, i) => (
          <Tip key={app.id} text={label(app)}>
            <button
              type="button"
              className={cn('c-apptab', app.id === here && 'c-apptab--on', dragId === app.id && 'c-apptab--dragging')}
              style={app.id === here ? tint(app) : undefined}
              aria-current={app.id === here ? 'page' : undefined}
              aria-label={label(app)}
              aria-describedby={hintId}
              aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight"
              onClick={() => launchApp(app, navigate)}
              onKeyDown={(e) => onArrow(e, i)}
              draggable
              onDragStart={(e) => {
                setDragId(app.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', app.id);
              }}
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                place(dragId, app.id, laterHalf(e.clientX, e.currentTarget.getBoundingClientRect(), pageDir() === 'rtl'));
              }}
              onDragEnd={() => setDragId(null)}
            >
              <AppIcon app={app} size={20} plain />
              {dot(app)}
            </button>
          </Tip>
        ))}
        {rest.length > 0 && (
          <Menu
            trigger={
              <IconButton
                icon={EllipsisVertical}
                label={t('console.shell.moreApps')}
                className={cn('c-apptab', rest.some((a) => a.id === here) && 'c-apptab--on')}
                onDragOver={(e) => dragId && e.preventDefault()}
                onDrop={() => dragId && place(dragId, tabs[tabs.length - 1].id, true)}
              />
            }
          >
            <div className="c-menu__scroll">
              {rest.map((app) => (
                <MenuItem key={app.id} current={app.id === here} onSelect={() => launchApp(app, navigate)}>
                  <AppIcon app={app} size={20} plain />
                  <bdi>{label(app)}</bdi>
                  {dot(app)}
                </MenuItem>
              ))}
            </div>
          </Menu>
        )}
        <span id={hintId} hidden>
          {t('console.shell.moveHint')}
        </span>
      </div>
      {masjid && fit.name.width > 0 && (
        <span className="c-masjid" style={{ insetInlineStart: fit.name.start, inlineSize: fit.name.width }}>
          <bdi>{masjid}</bdi>
        </span>
      )}
    </>
  );
}

/** The same on a phone: a strip under the top bar that a finger slides, with Home and every app. */
export function PhoneApps() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pinnedApps } = usePrefs();
  const { list, apps, here } = useAppsHere();
  const label = useLabel();
  const pins = tabOrder(apps, pinnedApps);
  const shown = [...pins.flatMap((id) => apps.filter((a) => a.id === id)), ...apps.filter((a) => !pins.includes(a.id))];

  const strip = useRef<HTMLElement>(null);
  const count = shown.length;
  useEffect(() => {
    strip.current?.querySelector('.c-apptab--on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [here, count]);

  return (
    <nav ref={strip} className="c-phone-apps console" aria-label={t('dashboard.installedApps')}>
      <NavLink to="/" end aria-label={t('console.shell.home')} className={({ isActive }) => cn('c-apptab', isActive && 'c-apptab--on')}>
        <House size={20} strokeWidth={1.5} aria-hidden />
      </NavLink>
      {list.isPending && waiting(5)}
      {shown.map((app) => (
        <button
          key={app.id}
          type="button"
          className={cn('c-apptab', app.id === here && 'c-apptab--on')}
          style={app.id === here ? tint(app) : undefined}
          aria-current={app.id === here ? 'page' : undefined}
          aria-label={label(app)}
          onClick={() => launchApp(app, navigate)}
        >
          <AppIcon app={app} size={20} plain />
          {dot(app)}
        </button>
      ))}
    </nav>
  );
}

/** On a phone the top bar says which app is open, where OpenMasjidOS's own name is on its pages. */
export function PhoneAppName() {
  const { apps, here } = useAppsHere();
  const app = apps.find((a) => a.id === here);
  return (
    app && (
      <span className="c-phone-app">
        <AppIcon app={app} size={22} plain />
        <bdi>{shortName(app)}</bdi>
      </span>
    )
  );
}

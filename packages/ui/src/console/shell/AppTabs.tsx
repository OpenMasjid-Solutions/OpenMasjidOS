// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { EllipsisVertical } from 'lucide-react';
import { launchApp } from '../../lib/apps';
import { cn } from '../../lib/cn';
import { prefsStore, usePrefs } from '../../lib/prefs';
import { trpc } from '../../lib/trpc';
import type { InstalledApp } from '../../lib/types';
import { appIcon } from '../appIcon';
import { IconButton } from '../Button';
import { pageDir } from '../dir';
import { Menu, MenuItem } from '../Menu';
import { Tip } from '../Tip';
import { fitTabs, keepShown, laterHalf, moveTab, tabOrder } from './tabs';

/** Set on the drag by an app's card on the dashboard. */
const APP_MIME = 'application/omos-app';

/** On a tab in this bar, "OpenMasjid" says nothing. */
const shortName = (name: string) => name.replace(/^OpenMasjid\s+/, '');

/** The masjid's apps in the top bar, and the wordmark that makes way for them. */
export function AppTabs() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hintId = useId();
  const { pinnedApps } = usePrefs();
  // The poll the whole dashboard shares: this is the one user of the list that is always here.
  const list = trpc.apps.list.useQuery(undefined, { refetchInterval: 8000 });
  // An app the platform drives is not somewhere the masjid goes (core apps/managed.ts).
  const apps = (list.data ?? []).filter((a) => !a.managed);
  const order = tabOrder(apps, pinnedApps);
  const tabs = order.flatMap((id) => apps.filter((a) => a.id === id));
  const last = useRef({ pinned: pinnedApps, order });
  useLayoutEffect(() => {
    const pins = keepShown(last.current, pinnedApps);
    last.current = { pinned: pinnedApps, order };
    if (pins !== pinnedApps) prefsStore.setPins(pins);
  });

  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const [space, setSpace] = useState({ bar: 0, lead: 0, room: 0, wordmark: 0 });
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      const bar = el.parentElement!.getBoundingClientRect();
      const room = el.getBoundingClientRect();
      const lead = pageDir() === 'rtl' ? bar.right - room.right : room.left - bar.left;
      setSpace({ bar: bar.width, lead, room: room.width, wordmark: mark.current!.offsetWidth });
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
  const [dropHint, setDropHint] = useState(false);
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

  const label = (app: InstalledApp) =>
    app.running ? shortName(app.name) : t('console.shell.appOff', { name: shortName(app.name) });
  const symbol = (app: InstalledApp) => {
    const Icon = appIcon(app.id);
    return <Icon size={20} strokeWidth={1.5} aria-hidden />;
  };
  const dot = (app: InstalledApp) => <i className={cn('c-dot', app.running && 'c-dot--ok')} aria-hidden />;

  return (
    <>
      <div
        ref={box}
        className={cn('c-apptabs', dropHint && 'c-apptabs--drop')}
        role="group"
        aria-label={t('dashboard.installedApps')}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(APP_MIME)) return;
          e.preventDefault();
          setDropHint(true);
        }}
        onDragLeave={() => setDropHint(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDropHint(false);
          // A tab dropped on "More apps" is gone from the bar, and its dragend with it.
          setDragId(null);
          const id = e.dataTransfer.getData(APP_MIME);
          if (id) prefsStore.pin(id);
        }}
      >
        {list.isPending &&
          Array.from({ length: fit.shown }, (_, i) => (
            <span key={i} className="c-apptab c-apptab--wait" aria-hidden>
              <span className="c-skel__bar" />
            </span>
          ))}
        {shown.map((app, i) => (
          <Tip key={app.id} text={label(app)}>
            <button
              type="button"
              className={cn('c-apptab', dragId === app.id && 'c-apptab--dragging')}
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
              {symbol(app)}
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
                className="c-apptab"
                onDragOver={(e) => dragId && e.preventDefault()}
                onDrop={() => dragId && place(dragId, tabs[tabs.length - 1].id, true)}
              />
            }
          >
            <div className="c-menu__scroll">
              {rest.map((app) => (
                <MenuItem key={app.id} onSelect={() => launchApp(app, navigate)}>
                  {symbol(app)}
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
      <span ref={mark} className={cn('c-wordmark', !fit.wordmark && 'c-wordmark--off')} aria-hidden>
        OpenMasjid
      </span>
    </>
  );
}

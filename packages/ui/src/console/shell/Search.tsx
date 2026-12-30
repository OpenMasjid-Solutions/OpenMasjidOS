// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The search in the top bar: any device, app, page or setting, from any page. */
import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent as KeyPress, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Dialog } from 'radix-ui';
import { Network, Search as Glass, X } from 'lucide-react';
import { AppIcon } from '../../components/AppIcon';
import { launchApp } from '../../lib/apps';
import { offWords, shortName } from '../../lib/device-rows';
import { aim, asksForSomething, handedSearch, mentions, opensSearch, search, type Findable } from '../../lib/search';
import { trpc } from '../../lib/trpc';
import { useSettingsSections } from '../../routes/settings/sections';
import { deviceTarget } from '../../topology/links';
import type { DeviceKind } from '../../topology/devices';
import { useTopology } from '../../topology/useTopology';
import { KIND_ICON, useDeviceWords } from '../../topology/words';
import { Button, IconButton } from '../Button';
import { focusIsLost, giveFocus, trailOf } from '../focus';
import { Tip } from '../Tip';
import { textBox } from '../useEscape';
import { usePages } from './pages';
import './search.css';

const COMBO = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K';

/** On window: the app shown inside the dashboard was asked for the search (routes/FramedApp.tsx). */
export const OPEN_SEARCH = 'omos:open-search';

/** The button in the bar, and the keys. */
export function Search() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const cameFrom = useRef<HTMLElement[]>([]);
  // Opened with a key while nothing had the focus: to the page then, not to the search button,
  // where Enter held a moment too long would open the search again.
  const goBack = () => giveFocus([...cameFrom.current, document.querySelector<HTMLElement>('.c-main')!]);

  /** What it opens with: words another app's search passed on, or nothing. */
  const [start, setStart] = useState('');

  const show = (words = '') => {
    setStart(words);
    cameFrom.current = trailOf(document.activeElement);
    setOpen(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !opensSearch(e, !!textBox(e))) return;
      // The same keys again put it away. Under any other dialog or menu they do nothing.
      if (!open && document.querySelector('[role=dialog], [role=alertdialog], [role=menu]')) return;
      e.preventDefault();
      if (open) setOpen(false);
      else show();
    };
    const onAsk = () => {
      if (!document.querySelector('[role=dialog], [role=alertdialog], [role=menu]')) show();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_SEARCH, onAsk);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_SEARCH, onAsk);
    };
  }, [open]);

  // Whichever way another page was reached, the Back button included.
  const { key, pathname, search: query, hash } = useLocation();
  useEffect(() => {
    const asked = pathname === '/' ? handedSearch(query) : null;
    if (!asked) return setOpen(false);
    // Off the address, so a reload or the Back button does not open it again.
    window.history.replaceState(window.history.state, '', `/${asked.rest}${hash}`);
    show(asked.words);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Tip text={t('console.find.tip', { keys: COMBO })}>
        <button
          type="button"
          className="c-iconbtn c-roundbtn c-find__open"
          aria-label={t('console.find.label')}
          aria-haspopup="dialog"
          aria-keyshortcuts="/ Control+K Meta+K"
          onClick={() => show()}
        >
          <Glass className="c-icon" aria-hidden />
          <span>{t('console.find.label')}</span>
          <kbd>/</kbd>
        </button>
      </Tip>
      <Dialog.Portal>
        <Dialog.Overlay className="c-scrim c-find__scrim">
          <Dialog.Content
            className="c-dialog c-find"
            aria-describedby={undefined}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              if (focusIsLost()) goBack();
            }}
            onEscapeKeyDown={(e) => {
              // Escape closes the topmost thing only: WindowManager listens on window too.
              e.stopPropagation();
              // The end of a word being composed (Arabic, Urdu) is not somebody leaving.
              if (e.repeat || e.isComposing) e.preventDefault();
            }}
          >
            <Dialog.Title className="visually-hidden">{t('console.find.label')}</Dialog.Title>
            <Finder
              start={start}
              choose={(go) => {
                // Shut first, with the focus back: a form with unsaved changes asks before its page
                // is left, and "Stay" comes back to here.
                flushSync(() => setOpen(false));
                goBack();
                go();
              }}
            />
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface Found extends Findable {
  /** Unique in the whole list. */
  id: string;
  icon: ReactNode;
  /** The small line under its name. */
  about: (string | undefined)[];
  go: () => void;
  onMap?: () => void;
}

/** Only there while the search is open, so nothing here is asked for or worked out before. */
function Finder({ start, choose }: { start: string; choose: (go: () => void) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const words = useDeviceWords();
  const pages = usePages();
  const settings = useSettingsSections();
  const apps = trpc.apps.list.useQuery();
  const topology = useTopology(60_000); // the rail's own pace

  const [query, setQuery] = useState(start);
  const [picked, setPicked] = useState('');
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);

  // An app the platform drives is not somewhere the masjid goes (core apps/managed.ts).
  const installed = (apps.data ?? []).filter((a) => !a.managed);
  const devices = topology.data?.devices ?? [];
  const plural: Record<DeviceKind, string> = {
    screen: t('console.devices.screens'),
    kiosk: t('console.devices.kiosks'),
    camera: t('console.devices.cameras'),
    encoder: t('console.devices.encoders'),
    reader: t('console.devices.readers'),
    timetable: t('console.map.timetables'),
  };

  const sections = search<Found>(query, [
    {
      title: t('console.pages.devices'),
      items: devices.map((d) => {
        const Icon = KIND_ICON[d.kind];
        const app = installed.find((a) => a.id === d.app.id);
        const kiosk = d.parentKey === undefined ? undefined : devices.find((p) => p.key === d.parentKey)?.name;
        const onMap = () => navigate(`/topology?panel=${encodeURIComponent(d.key)}`);
        return {
          id: `device ${d.key}`,
          icon: <Icon className="c-icon" aria-hidden />,
          names: [words.name(d)],
          also: [words.kind(d.kind), plural[d.kind], d.room, kiosk, d.app.name],
          about: [words.kind(d.kind), kiosk ?? d.room, d.state === 'ok' || d.state === 'idle' ? undefined : words.status(d), shortName(d.app)],
          go: app ? () => launchApp(app, navigate, deviceTarget(d)) : onMap,
          onMap,
        };
      }),
    },
    {
      title: t('console.pages.apps'),
      items: installed.map((app) => ({
        id: `app ${app.id}`,
        icon: <AppIcon app={app} size={20} />,
        names: [shortName(app), app.name],
        also: [t('console.pages.apps')],
        about: [app.running ? undefined : t(offWords(app))],
        go: () => launchApp(app, navigate),
      })),
    },
    {
      title: t('console.find.pages'),
      items: pages.map(({ to, label, icon: Icon }) => ({
        id: `page ${to}`,
        icon: <Icon className="c-icon" aria-hidden />,
        names: [label],
        also: [],
        about: [],
        go: () => navigate(to),
      })),
    },
    {
      title: t('nav.settings'),
      items: settings.map(({ to, label, inside, group, under, icon: Icon }) => {
        // Under its own heading in Settings too.
        const server = group === 4 ? t('console.settings.thisServer') : undefined;
        return {
          id: `setting ${to}`,
          icon: <Icon className="c-icon" aria-hidden />,
          names: [label, ...inside],
          also: [t('nav.settings'), server, under],
          about: [server, under, ...mentions(query, inside)],
          go: () => navigate(to, aim(query, { label, inside })),
        };
      }),
    },
  ]);

  // Two for a device: its place in the app, then the map.
  const options = sections.flatMap((s) =>
    s.items.flatMap(({ id, go, onMap }) => (onMap ? [{ id, go }, { id: `map ${id}`, go: onMap }] : [{ id, go }])),
  );
  const at = Math.max(0, options.findIndex((o) => o.id === picked));
  let drawn = 0; // They are drawn in this same order.
  const option = () => {
    const i = drawn++;
    return { id: `${listId}-${i}`, role: 'option', 'aria-selected': i === at, onClick: () => choose(options[i]!.go) } as const;
  };

  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at, query]);

  function onKeyDown(e: KeyPress) {
    const n = options.length;
    if (!n || e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    const to = { ArrowDown: (at + 1) % n, ArrowUp: (at + n - 1) % n, Home: 0, End: n - 1, Enter: at }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (e.key === 'Enter') choose(options[to]!.go);
    else setPicked(options[to]!.id);
  }

  const asked = asksForSomething(query);
  const count = sections.reduce((n, s) => n + s.items.length, 0);
  const silent = topology.data?.apps.filter((a) => !a.snapshot).map(shortName) ?? [];
  const loading = apps.isPending || topology.isPending;
  const missing = [
    loading && t('console.find.loading'),
    apps.isError && t('console.find.noApps'),
    topology.isError && t('console.find.noDevices'),
    silent.length > 0 && t('console.find.silent', { apps: new Intl.ListFormat(undefined, { type: 'conjunction' }).format(silent) }),
  ].filter((note) => note !== false);

  return (
    <>
      <div className="c-find__bar">
        <Glass className="c-icon" aria-hidden />
        <input
          type="text"
          role="combobox"
          aria-label={t('console.find.label')}
          aria-autocomplete="list"
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-activedescendant={options.length > 0 ? `${listId}-${at}` : undefined}
          placeholder={t('console.find.placeholder')}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked('');
          }}
          onKeyDown={onKeyDown}
        />
        <Dialog.Close asChild>
          <IconButton icon={X} label={t('common.close')} />
        </Dialog.Close>
      </div>
      {options.length > 0 && (
        // A press must not take the focus from the box: a phone's keyboard would fold away under the finger.
        <div ref={list} id={listId} role="listbox" aria-label={t('console.find.results')} className="c-find__list" onMouseDown={(e) => e.preventDefault()}>
          {sections.map(({ title, items }) => (
            <div key={title} role="group" aria-label={title}>
              <div className="c-find__title" aria-hidden>
                {title}
              </div>
              {items.map(({ id, icon, names, about, onMap }) => (
                <div key={id} role="presentation" className="c-find__row">
                  <div {...option()} className="c-find__option">
                    {icon}
                    <span>
                      <bdi>{names[0]}</bdi>
                      <small>
                        {about.filter(Boolean).map((part, i) => (
                          <Fragment key={i}>
                            {i > 0 && ' · '}
                            <bdi>{part}</bdi>
                          </Fragment>
                        ))}
                      </small>
                    </span>
                  </div>
                  {onMap && (
                    <div {...option()} aria-label={t('console.find.onMapNamed', { name: names[0] })} className="c-find__option c-find__map">
                      <Network className="c-icon" aria-hidden />
                      {t('console.find.onMap')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <p role="status" className={asked && !count && !loading ? 'c-find__note' : 'visually-hidden'}>
        {asked && !loading && (count ? t('console.find.count', { count }) : t('console.find.none'))}
      </p>
      {asked && missing.map((note) => (
        <p key={note} role="status" className="c-find__note">
          {note}
        </p>
      ))}
      {asked && !count && !loading && (
        <div className="c-find__note">
          <Button onClick={() => choose(() => navigate('/store'))}>{t('console.find.store')}</Button>
        </div>
      )}
    </>
  );
}

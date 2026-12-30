// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Platform-only presentation preferences, persisted per-browser in
 * localStorage. NONE of this is masjid/prayer config (CLAUDE.md §13). Exposed to
 * React via useSyncExternalStore so changes apply live everywhere.
 */
import { useSyncExternalStore } from 'react';
import i18n from './i18n';

export interface Prefs {
  theme: 'dark' | 'light' | 'system';
  accent: string;
  /** Plain, or Colorful: raised cards and more of the accent (styles/colorful.css). The apps follow it. */
  style: 'colorful' | 'plain';
  dashboardName: string;
  language: string;
  pinnedApps: string[];
  /** Show the clock in the top bar. */
  showClock: boolean;
  /** 24-hour clock when true, else 12-hour. */
  clock24h: boolean;
  /** IANA time zone for the clock; "" = the device's local zone. */
  timezone: string;
}

const KEY = 'omos-prefs';

const DEFAULTS: Prefs = {
  theme: 'dark',
  accent: 'cyan',
  style: 'colorful',
  dashboardName: '',
  language: 'en',
  pinnedApps: [],
  showClock: true,
  clock24h: false,
  timezone: '',
};

/**
 * The accents Settings offers. The colours themselves are in styles/tokens.css, one
 * `[data-accent]` rule per id for each theme; `primary` here only paints the swatch
 * (`theme-tokens.test.ts` keeps the two in step).
 *
 * `label` is an en.json KEY, translated where it is shown;
 * `i18n-keys.test.ts` checks every one exists.
 */
export const ACCENTS: Record<string, { label: string; primary: string }> = {
  cyan: { label: 'settings.accentNames.cyan', primary: '#22D3EE' },
  teal: { label: 'settings.accentNames.teal', primary: '#2DD4BF' },
  sky: { label: 'settings.accentNames.sky', primary: '#38BDF8' },
  violet: { label: 'settings.accentNames.violet', primary: '#A78BFA' },
  gold: { label: 'settings.accentNames.gold', primary: '#FBBF24' },
};

const RTL_LANGS = new Set(['ar', 'ur']);

// ── side effects ────────────────────────────────────────────────────────────
/** The stylesheet does the rest, so an accent's ink and its background can't come apart. */
export function applyAccent(id: string): void {
  document.documentElement.setAttribute('data-accent', ACCENTS[id] ? id : 'cyan');
}

export function applyTheme(theme: Prefs['theme']): void {
  const resolved =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : theme;
  document.documentElement.setAttribute('data-theme', resolved);
}

export function applyStyle(style: Prefs['style']): void {
  document.documentElement.setAttribute('data-style', style === 'plain' ? 'plain' : 'colorful');
}

/** The browser's own tab. The sign-in page says it too. */
function applyName(name: string): void {
  document.title = name.trim() || 'OpenMasjidOS';
}

export function applyLanguage(lang: string): void {
  document.documentElement.setAttribute('lang', lang);
  document.documentElement.setAttribute('dir', RTL_LANGS.has(lang) ? 'rtl' : 'ltr');
  void i18n.changeLanguage(lang);
}

// ── store ───────────────────────────────────────────────────────────────────
/** Only what is still a preference: a browser may hold the wallpaper and the welcome animation an older dashboard had. */
function load(): Prefs {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, kept[k] ?? v])) as unknown as Prefs;
  } catch {
    return { ...DEFAULTS };
  }
}

let state: Prefs = load();
const listeners = new Set<() => void>();

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode — just won't persist */
  }
}
function emit() {
  for (const l of listeners) l();
}

export const prefsStore = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  patch(part: Partial<Prefs>) {
    state = { ...state, ...part };
    persist();
    if (part.accent !== undefined) applyAccent(state.accent);
    if (part.theme !== undefined) applyTheme(state.theme);
    if (part.style !== undefined) applyStyle(state.style);
    if (part.language !== undefined) applyLanguage(state.language);
    if (part.dashboardName !== undefined) applyName(state.dashboardName);
    emit();
  },
  togglePin(id: string) {
    const pinned = state.pinnedApps.includes(id)
      ? state.pinnedApps.filter((x) => x !== id)
      : [...state.pinnedApps, id];
    state = { ...state, pinnedApps: pinned };
    persist();
    emit();
  },
  /** Replace the pinned order (dragging a tab in the top bar). The caller passes
   *  the full intended order. */
  setPins(ids: string[]) {
    state = { ...state, pinnedApps: ids };
    persist();
    emit();
  },
  /** Apply all persisted side effects on first load. */
  hydrate() {
    try {
      if (localStorage.getItem(KEY)) persist(); // now without what `load` left out
      localStorage.removeItem('omos.ambient'); // whether the hidden video background was on
    } catch {
      /* private mode */
    }
    applyAccent(state.accent);
    applyTheme(state.theme);
    applyStyle(state.style);
    applyLanguage(state.language);
    applyName(state.dashboardName);
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (state.theme === 'system') applyTheme('system');
    });
  },
};

export function usePrefs(): Prefs {
  return useSyncExternalStore(prefsStore.subscribe, prefsStore.get, prefsStore.get);
}

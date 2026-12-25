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
  wallpaper: string;
  /** Optional custom wallpaper image URL — overrides the preset when set. */
  wallpaperImage: string;
  dashboardName: string;
  language: string;
  showSplash: boolean;
  pinnedApps: string[];
  /** Show the glass clock widget on the dashboard. */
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
  wallpaper: 'aurora',
  wallpaperImage: '',
  dashboardName: '',
  language: 'en',
  showSplash: true,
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
 * `label` here and in WALLPAPERS is an en.json KEY, translated where it is shown;
 * `i18n-keys.test.ts` checks every one exists.
 */
export const ACCENTS: Record<string, { label: string; primary: string }> = {
  cyan: { label: 'settings.accentNames.cyan', primary: '#22D3EE' },
  teal: { label: 'settings.accentNames.teal', primary: '#2DD4BF' },
  sky: { label: 'settings.accentNames.sky', primary: '#38BDF8' },
  violet: { label: 'settings.accentNames.violet', primary: '#A78BFA' },
  gold: { label: 'settings.accentNames.gold', primary: '#FBBF24' },
};

export const WALLPAPERS: Record<string, { label: string; preview: string }> = {
  aurora: { label: 'settings.wallpaperNames.aurora', preview: 'radial-gradient(circle at 30% 25%, #22D3EE, #0A1828 70%)' },
  ocean: { label: 'settings.wallpaperNames.ocean', preview: 'linear-gradient(150deg, #38BDF8, #2563EB 55%, #0a1838 100%)' },
  twilight: { label: 'settings.wallpaperNames.twilight', preview: 'linear-gradient(150deg, #C084FC, #7C3AED 55%, #0a0618 100%)' },
  berry: { label: 'settings.wallpaperNames.berry', preview: 'linear-gradient(150deg, #F472B6, #A21CAF 55%, #1a0518 100%)' },
  sunset: { label: 'settings.wallpaperNames.sunset', preview: 'linear-gradient(150deg, #FBBF24, #FB7185 55%, #1a0d08 100%)' },
  ember: { label: 'settings.wallpaperNames.ember', preview: 'linear-gradient(150deg, #FB923C, #DC2626 55%, #190806 100%)' },
  forest: { label: 'settings.wallpaperNames.forest', preview: 'linear-gradient(150deg, #4ADE80, #15803D 55%, #04140e 100%)' },
  night: { label: 'settings.wallpaperNames.night', preview: 'linear-gradient(150deg, #60A5FA, #1E3A8A 55%, #02060f 100%)' },
  graphite: { label: 'settings.wallpaperNames.graphite', preview: 'linear-gradient(150deg, #64748B, #334155 55%, #0b0f17 100%)' },
};

const RTL_LANGS = new Set(['ar', 'ur']);

// ── side effects ────────────────────────────────────────────────────────────
/** The stylesheet does the rest, so an accent's ink and its background can't come apart. */
export function applyAccent(id: string): void {
  document.documentElement.setAttribute('data-accent', ACCENTS[id] ? id : 'cyan');
}

export function applyWallpaper(id: string): void {
  document.documentElement.setAttribute('data-wallpaper', WALLPAPERS[id] ? id : 'aurora');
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

export function applyLanguage(lang: string): void {
  document.documentElement.setAttribute('lang', lang);
  document.documentElement.setAttribute('dir', RTL_LANGS.has(lang) ? 'rtl' : 'ltr');
  void i18n.changeLanguage(lang);
}

// ── store ───────────────────────────────────────────────────────────────────
function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) } : { ...DEFAULTS };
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
    if (part.wallpaper !== undefined) applyWallpaper(state.wallpaper);
    if (part.theme !== undefined) applyTheme(state.theme);
    if (part.language !== undefined) applyLanguage(state.language);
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
  pin(id: string) {
    if (state.pinnedApps.includes(id)) return;
    state = { ...state, pinnedApps: [...state.pinnedApps, id] };
    persist();
    emit();
  },
  /** Replace the pinned order (drag-to-reorder in the dock). The caller passes
   *  the full intended order. */
  setPins(ids: string[]) {
    state = { ...state, pinnedApps: ids };
    persist();
    emit();
  },
  /** Apply all persisted side effects on first load. */
  hydrate() {
    applyAccent(state.accent);
    applyWallpaper(state.wallpaper);
    applyTheme(state.theme);
    applyLanguage(state.language);
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (state.theme === 'system') applyTheme('system');
    });
  },
};

export function usePrefs(): Prefs {
  return useSyncExternalStore(prefsStore.subscribe, prefsStore.get, prefsStore.get);
}

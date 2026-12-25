// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Light mode has to survive the wallpaper picker.
 *
 * It did not, and the reason was a cascade accident rather than a colour choice. Every
 * `[data-wallpaper]` block is a DARK gradient, they sit after `[data-theme="light"]`
 * with the SAME specificity, and `data-wallpaper` is always set (prefs.ts defaults it
 * to "aurora"). So light theme never got its own light scene: white glass at 55% alpha
 * over a near-black wallpaper composites to mid-grey, and then dark-blue ink went on
 * top of that — well under AA, on every screen at once, with nothing in the
 * light-theme block itself wrong.
 *
 * A new wallpaper added without its light counterpart reintroduces it silently and
 * only in one theme, which is exactly the kind of thing nobody checks. Hence a test
 * rather than a comment.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const tokens = fs.readFileSync(path.join(UI, 'styles', 'tokens.css'), 'utf8');
const wallpapers = fs.readFileSync(path.join(UI, 'styles', 'wallpapers.css'), 'utf8');
const prefs = fs.readFileSync(path.join(UI, 'lib', 'prefs.ts'), 'utf8');

/** Wallpaper ids that have a (dark) scene block. */
function darkWallpapers(): string[] {
  return [...wallpapers.matchAll(/^\[data-wallpaper="([a-z]+)"\]/gm)].map((m) => m[1]!);
}
/** Wallpaper ids that have a light-theme counterpart. */
function lightWallpapers(): string[] {
  return [...wallpapers.matchAll(/^\[data-theme="light"\]\[data-wallpaper="([a-z]+)"\]/gm)].map((m) => m[1]!);
}

test('every wallpaper has a light-theme counterpart', () => {
  const dark = darkWallpapers();
  const light = lightWallpapers();
  assert.ok(dark.length >= 9, `expected the wallpaper set, found ${dark.length}`);
  const missing = dark.filter((w) => !light.includes(w));
  assert.deepEqual(
    missing,
    [],
    `these wallpapers have no light-theme scene, so light mode paints its glass over a dark ` +
      `gradient and its ink becomes unreadable: ${missing.join(', ')}`,
  );
});

test('the picker offers exactly the wallpapers the stylesheet defines', () => {
  // A wallpaper offered but not styled falls back to whatever the previous one set; a
  // wallpaper styled but not offered is dead weight. Either way the two lists drifting
  // is how a theme ends up half-applied.
  // Scoped to the WALLPAPERS object. A looser match also caught the ACCENTS list,
  // which is a different set with the same shape.
  const from = prefs.indexOf('export const WALLPAPERS');
  assert.ok(from > 0, 'WALLPAPERS must still be exported from prefs.ts');
  const block = prefs.slice(from, prefs.indexOf('\n};', from));
  const offered = [...block.matchAll(/^\s{2}([a-z]+): \{ label:/gm)].map((m) => m[1]!);
  assert.ok(offered.length >= 9, `expected the picker list, found ${offered.length}`);
  assert.deepEqual([...offered].sort(), [...darkWallpapers()].sort());
});

test('the light counterparts win on specificity, not on file order', () => {
  // Order is what caused the bug. Relying on order again would only hide it: the fix
  // has to be a two-attribute selector so it wins wherever it sits.
  for (const w of lightWallpapers()) {
    assert.ok(
      wallpapers.includes(`[data-theme="light"][data-wallpaper="${w}"]`),
      `${w} must be selected by BOTH attributes together`,
    );
  }
});

test('a light wallpaper is actually light, and keeps its hue', () => {
  // The point is not "make it pale" — the picker has to mean the same thing in both
  // themes, so ocean stays blue and forest stays green. What must change is lightness.
  const blocks = [...wallpapers.matchAll(/\[data-theme="light"\]\[data-wallpaper="([a-z]+)"\]\s*\{([^}]*)\}/g)];
  assert.equal(blocks.length, lightWallpapers().length, 'every counterpart must parse');
  for (const [, name, body] of blocks) {
    const base = /--scene-base:\s*#([0-9A-Fa-f]{6})/.exec(body!);
    assert.ok(base, `${name} must set --scene-base`);
    const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(base![1]!.slice(i, i + 2), 16));
    // Rec. 601 luma; a light scene needs to be genuinely light for dark ink to read.
    const luma = (0.299 * r! + 0.587 * g! + 0.114 * b!) / 255;
    assert.ok(luma > 0.85, `${name}'s scene base is too dark for light mode (luma ${luma.toFixed(2)})`);
    assert.match(body!, /--scene-gradient:\s*linear-gradient/, `${name} must set a gradient too`);
  }
});

// ── the ink that goes ON the accent ──────────────────────────────────────────
//
// Two separate ways a button's own icon and label become unreadable, both invisible
// to `tsc` and to the build, and both reported as "I can only see it when I hover".

const appCss = fs.readFileSync(path.join(UI, 'styles', 'app.css'), 'utf8');

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const ch = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const THEMES = ['dark', 'light'] as const;
type Theme = (typeof THEMES)[number];

/** Every rule in tokens.css, with its comments gone. */
const rules = [...tokens.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(
  ([, selector, body]) => ({
    selectors: selector!.split(',').map((x) => x.trim()),
    vars: [...body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()] as const),
  }),
);

/** What `<html data-theme data-accent>` resolves to: later wins, two attributes beat one. */
function palette(theme: Theme, accent: string): (name: string) => string {
  const one = [':root', `[data-theme="${theme}"]`, `[data-accent="${accent}"]`];
  const both = `[data-theme="${theme}"][data-accent="${accent}"]`;
  const vars = new Map<string, string>();
  for (const r of rules) if (r.selectors.some((x) => one.includes(x))) for (const [k, v] of r.vars) vars.set(k, v);
  for (const r of rules) if (r.selectors.includes(both)) for (const [k, v] of r.vars) vars.set(k, v);
  const colour = (value: string): string => {
    const v = value.trim();
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const ref = /^var\((--[\w-]+)\)$/.exec(v);
    if (ref) {
      assert.ok(vars.has(ref[1]!), `${ref[1]} is not defined`);
      return colour(vars.get(ref[1]!)!);
    }
    const mix = /^color-mix\(in srgb, (.+?) (var\(--[\w-]+\)|[\d.]+%), (.+)\)$/.exec(v);
    assert.ok(mix, `cannot read the colour "${v}"`);
    const inner = /^var\((--[\w-]+)\)$/.exec(mix[2]!);
    const share = Number.parseFloat(inner ? vars.get(inner[1]!)! : mix[2]!) / 100;
    const [a, b] = [colour(mix[1]!), colour(mix[3]!)];
    return `#${[1, 3, 5]
      .map((i) => Number.parseInt(a.slice(i, i + 2), 16) * share + Number.parseInt(b.slice(i, i + 2), 16) * (1 - share))
      .map((n) => Math.round(n).toString(16).padStart(2, '0'))
      .join('')}`;
  };
  return (name) => colour(`var(${name})`);
}

/** The accents Settings offers, with the swatch each is shown as. */
function accents(): Array<{ id: string; primary: string }> {
  const from = prefs.indexOf('export const ACCENTS');
  assert.ok(from > 0, 'ACCENTS must still be exported from prefs.ts');
  const block = prefs.slice(from, prefs.indexOf('\n};', from));
  return [...block.matchAll(/^\s{2}(\w+): \{[^}]*primary: '(#[0-9A-Fa-f]{6})'/gm)].map((m) => ({ id: m[1]!, primary: m[2]! }));
}

test('EVERY PAIR OF TEXT AND SURFACE READS IN BOTH THEMES, WITH EVERY ACCENT', () => {
  // A filled danger button was once white on a pale red (2.77:1) and a gold one white on
  // gold (1.67:1): the two clicks that most need reading. So the pairs are measured.
  const PAIRS: Array<[string, string]> = [
    ['--on-accent', '--accent-fill'],
    ['--color-on-danger', '--color-danger'],
    ['--color-danger-ink', '--color-danger-subtle'],
    ['--on-solid', '--ok-solid'],
    ['--on-solid', '--warn-solid'],
    ['--on-solid', '--bad-solid'],
    ['--accent', '--accent-soft'],
    ['--text-4', '--surface-1'],
  ];
  for (const text of ['--text-1', '--text-2', '--text-3']) {
    for (const on of ['--bg', '--surface-1', '--surface-2', '--row-hover', '--row-selected']) PAIRS.push([text, on]);
  }
  for (const text of ['--text-4', '--accent', '--ok', '--warn', '--bad']) PAIRS.push([text, '--bg']);

  const ids = accents().map((a) => a.id);
  assert.ok(ids.length >= 5, `expected the accent list, found ${ids.length}`);
  const low: string[] = [];
  for (const theme of THEMES) {
    for (const id of ids) {
      const c = palette(theme, id);
      for (const [text, on] of PAIRS) {
        const ratio = contrast(c(text), c(on));
        if (ratio < 4.5) low.push(`${theme}/${id}: ${text} on ${on} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(low, [], 'below the 4.5:1 of WCAG AA');
  assert.match(
    appCss,
    /\.btn--danger\s*\{[^}]*color:\s*var\(--color-on-danger\)/,
    '.btn--danger must take its ink from the token',
  );
});

test('the accents Settings offers are the ones the stylesheet has', () => {
  const all = accents();
  const styled = new Set([...tokens.matchAll(/^\[data-accent="(\w+)"\]/gm)].map((m) => m[1]!));
  assert.deepEqual(all.map((a) => a.id).sort(), [...styled].sort());
  for (const a of all) {
    assert.equal(a.primary.toLowerCase(), palette('dark', a.id)('--accent'), `${a.id}'s swatch must be its colour`);
  }
  // Inline colours on <html> beat the light theme's rules, which is how a bright accent
  // once ended up under white ink. The attribute lets the stylesheet decide all three.
  const from = prefs.indexOf('export function applyAccent');
  const fn = prefs.slice(from, prefs.indexOf('\n}', from));
  assert.match(fn, /setAttribute\('data-accent'/);
  assert.doesNotMatch(fn, /setProperty/, 'no inline colours');
});

test('A BANNER NEVER REPAINTS THE ICON INSIDE ITS OWN BUTTONS', () => {
  // `.warn-banner--update svg` was meant for the banner's leading icon, but as a
  // DESCENDANT selector it also hit the icon inside the banner's "Update now" button
  // — and a rule that targets the svg directly beats the colour it would inherit from
  // .btn--primary. That painted the icon --color-primary on a --color-btn background,
  // and `applyAccent` sets both from the SAME value, so on every accent the icon was
  // exactly the button colour: perfectly invisible until :hover changed the
  // background out from under it.
  const icons = [...appCss.matchAll(/^(\.warn-banner[^{\n]*\bsvg)\s*\{([^}]*)\}/gm)];
  assert.ok(icons.length >= 2, `expected the banner icon rules, found ${icons.length}`);
  for (const [, selector, body] of icons) {
    if (!/color:/.test(body!)) continue;
    assert.match(
      selector!,
      />\s*svg$/,
      `"${selector}" colours every svg it contains, including the ones inside buttons — ` +
        `scope it to the banner's own icon with a child combinator`,
    );
  }
  // And the fallback those button icons land on has to still exist.
  assert.match(
    appCss,
    /\.btn--primary\s*\{[^}]*color: var\(--color-on-primary\)/,
    'a primary button must set the on-accent ink its icon inherits',
  );
});

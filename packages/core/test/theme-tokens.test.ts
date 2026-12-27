// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The colours in tokens.css, measured. They are only variables until a browser resolves
 * them, so `tsc` and the build are happy with any pair of them, readable or not, and a pair
 * that fails usually fails in one theme or with one accent: the one nobody looked at.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const tokens = fs.readFileSync(path.join(UI, 'styles', 'tokens.css'), 'utf8');
const prefs = fs.readFileSync(path.join(UI, 'lib', 'prefs.ts'), 'utf8');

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
  ];
  for (const text of ['--text-1', '--text-2', '--text-3', '--text-4']) {
    for (const on of ['--bg', '--surface-1', '--surface-2', '--row-hover', '--row-selected']) PAIRS.push([text, on]);
  }
  for (const text of ['--accent', '--ok', '--warn', '--bad']) PAIRS.push([text, '--bg']);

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

test('A BOX STANDS APART FROM THE PAGE, AND THE EDGE OF A CONTROL IS 3:1', () => {
  // Card, table and panel edges were once 1.2:1 in both themes, and the owner could not tell
  // where one ended. The least each may be, a little under what it is.
  const EDGES: Array<[string, string[], number]> = [
    ['--line', ['--bg'], 1.5],
    ['--line', ['--surface-1'], 1.35],
    ['--line-strong', ['--bg', '--surface-1'], 1.9],
    // What WCAG asks of the edge of something you can use, and of what shows it is chosen or focused.
    ['--control-line', ['--bg', '--surface-1', '--surface-2'], 3],
    ['--accent', ['--bg', '--surface-1', '--surface-2'], 3],
  ];
  const faint: string[] = [];
  for (const theme of THEMES) {
    for (const { id } of accents()) {
      const c = palette(theme, id);
      for (const [line, surfaces, least] of EDGES) {
        for (const on of surfaces) {
          const ratio = contrast(c(line), c(on));
          if (ratio < least) faint.push(`${theme}/${id}: ${line} on ${on} is ${ratio.toFixed(2)}:1, not ${least}`);
        }
      }
    }
  }
  assert.deepEqual(faint, []);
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

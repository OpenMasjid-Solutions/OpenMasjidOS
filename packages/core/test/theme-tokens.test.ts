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

const consoleCss = fs.readFileSync(path.join(UI, 'styles', 'console.css'), 'utf8');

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
const STYLES = ['plain', 'colorful'] as const;
type Style = (typeof STYLES)[number];

/** Every rule in tokens.css, with its comments gone. */
const rules = [...tokens.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(
  ([, selector, body]) => ({
    selectors: selector!.split(',').map((x) => x.trim()),
    vars: [...body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()] as const),
  }),
);

/** What `<html data-theme data-accent data-style>` resolves to: later wins, and more attributes beat fewer. */
function palette(theme: Theme, accent: string, style: Style): (name: string) => string {
  const on: Record<string, string> = { theme, accent, style };
  const vars = new Map<string, string>();
  /** How many attributes a selector asks for, or -1 when this page is not what it asks for. */
  const weight = (selector: string): number => {
    if (selector === ':root') return 1;
    if (!/^(\[data-\w+(="\w+")?\])+$/.test(selector)) return -1;
    const asks = [...selector.matchAll(/\[data-(\w+)(?:="(\w+)")?\]/g)];
    return asks.every(([, name, value]) => (value === undefined ? name! in on : on[name!] === value)) ? asks.length : -1;
  };
  for (let n = 1; n <= 3; n++) for (const r of rules) if (r.selectors.some((x) => weight(x) === n)) for (const [k, v] of r.vars) vars.set(k, v);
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
  return (name) => colour(name.startsWith('--') ? `var(${name})` : name);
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
    ['--destructive-foreground', '--destructive'],
    ['--bad', 'color-mix(in srgb, var(--bad-fill) 12%, var(--bg))'], // `.c-btn--danger` under a pointer
    ['--on-solid', '--ok-solid'],
    ['--on-solid', '--warn-solid'],
    ['--on-solid', '--bad-solid'],
    ['--accent', '--accent-soft'],
  ];
  for (const text of ['--text-1', '--text-2', '--text-3', '--text-4']) {
    for (const on of ['--bg', '--surface-1', '--surface-2', '--row-hover', '--row-selected']) PAIRS.push([text, on]);
  }
  for (const text of ['--accent', '--ok', '--warn', '--bad']) PAIRS.push([text, '--bg']);

  // Where Plain and Colorful differ, and each app's own tab (colorful.css).
  for (const on of ['--raised', '--inset', '--hover', '--chosen', '--accent-soft']) for (const text of ['--text-1', '--text-2', '--text-3']) PAIRS.push([text, on]);
  for (const text of ['--accent', '--ok', '--warn', '--bad', '--text-4']) PAIRS.push([text, '--raised']);
  PAIRS.push(['--accent', '--chosen']);
  const TABS = ['display', 'donations', 'kiosk', 'students', 'companion'].map(
    (app): [string, string] => [`--app-${app}`, `color-mix(in srgb, var(--app-${app}) var(--accent-soft-mix), var(--surface-1))`],
  );

  const ids = accents().map((a) => a.id);
  assert.ok(ids.length >= 5, `expected the accent list, found ${ids.length}`);
  const low: string[] = [];
  for (const [theme, style] of THEMES.flatMap((t) => STYLES.map((s) => [t, s] as const))) {
    for (const id of ids) {
      const c = palette(theme, id, style);
      for (const [text, on] of style === 'colorful' ? [...PAIRS, ...TABS] : PAIRS) {
        const ratio = contrast(c(text), c(on));
        if (ratio < 4.5) low.push(`${theme}/${style}/${id}: ${text} on ${on} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(low, [], 'below the 4.5:1 of WCAG AA');
  assert.match(
    consoleCss,
    /\.c-dialog__acts \.c-btn--danger \{[^}]*background: var\(--bad-solid\); color: var\(--on-solid\)/,
    'the filled danger button must be the pair measured above',
  );
});

test('A BOX STANDS APART FROM THE PAGE, AND THE EDGE OF A CONTROL IS 3:1', () => {
  // Card, table and panel edges were once 1.2:1 in both themes, and the owner could not tell
  // where one ended. The least each may be, a little under what it is.
  const EDGES: Array<[string, string[], number]> = [
    ['--line', ['--raised'], 1.4], // round a card, on its own side
    ['--line', ['--bg', '--surface-1'], 1.35],
    ['--line-strong', ['--bg', '--surface-1'], 1.9],
    // What WCAG asks of the edge of something you can use, and of what shows it is chosen or focused.
    ['--control-line', ['--bg', '--surface-1', '--surface-2', '--surface-3'], 3],
    ['--accent', ['--bg', '--surface-1', '--surface-2', '--surface-3'], 3],
  ];
  const faint: string[] = [];
  for (const [theme, style] of THEMES.flatMap((t) => STYLES.map((s) => [t, s] as const))) {
    for (const { id } of accents()) {
      const c = palette(theme, id, style);
      for (const [line, surfaces, least] of EDGES) {
        for (const on of surfaces) {
          const ratio = contrast(c(line), c(on));
          if (ratio < least) faint.push(`${theme}/${style}/${id}: ${line} on ${on} is ${ratio.toFixed(2)}:1, not ${least}`);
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
    assert.equal(a.primary.toLowerCase(), palette('dark', a.id, 'plain')('--accent'), `${a.id}'s swatch must be its colour`);
  }
  // Inline colours on <html> beat the light theme's rules, which is how a bright accent
  // once ended up under white ink. The attribute lets the stylesheet decide all three.
  const from = prefs.indexOf('export function applyAccent');
  const fn = prefs.slice(from, prefs.indexOf('\n}', from));
  assert.match(fn, /setAttribute\('data-accent'/);
  assert.doesNotMatch(fn, /setProperty/, 'no inline colours');
});

test('A BANNER NEVER REPAINTS THE ICON INSIDE ITS OWN BUTTONS', () => {
  // A rule once coloured a banner's icon with a DESCENDANT selector, so it also hit the
  // icon inside the banner's own "Update now" button and beat the colour that one inherits:
  // the accent on the accent, invisible until a pointer was over it.
  const icons = [...consoleCss.matchAll(/^(\.c-notice[^{\n]*(?:\bsvg|\.c-icon))\s*\{([^}]*)\}/gm)];
  assert.ok(icons.length >= 2, `expected the banner icon rules, found ${icons.length}`);
  for (const [, selector, body] of icons) {
    if (!/color:/.test(body!)) continue;
    assert.match(
      selector!,
      />\s*(?:svg|\.c-icon)$/,
      `"${selector}" colours every svg it contains, including the ones inside buttons — ` +
        `scope it to the banner's own icon with a child combinator`,
    );
  }
  // And the fallback those button icons land on has to still exist.
  assert.match(
    consoleCss,
    /\.c-btn--solid \{[^}]*color: var\(--on-accent\)/,
    'a primary button must set the on-accent ink its icon inherits',
  );
});

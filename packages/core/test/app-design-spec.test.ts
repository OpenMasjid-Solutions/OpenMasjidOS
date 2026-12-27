// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * App authors cannot import tokens.css, so docs/APP_UI_DESIGN_SPEC.md carries a copy of the
 * values. The last copy described a look the dashboard had not had for weeks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(__dirname, '..', '..', '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** `selector { --name: value }` as "selector --name" -> value, comments gone. */
function values(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      for (const s of selectors!.split(',')) out.set(`${s.trim()} ${name}`, value!.trim());
    }
  }
  return out;
}

test('the colours app authors are told to use are the dashboard\'s own', () => {
  const ours = values(read('packages/ui/src/styles/tokens.css'));
  const blocks = [...read('docs/APP_UI_DESIGN_SPEC.md').matchAll(/```css\r?\n([\s\S]*?)```/g)].map((m) => m[1]!);
  const theirs = [...blocks.map(values)].flatMap((m) => [...m]);
  assert.ok(theirs.length > 60, `only ${theirs.length} values were found in the guide`);
  for (const [name, value] of theirs) assert.equal(value, ours.get(name), name);
});

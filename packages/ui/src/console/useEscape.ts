// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef } from 'react';

/** The box somebody is typing in, if that is where the key went. */
export function textBox(e: KeyboardEvent): Element | null {
  return e.target instanceof Element ? e.target.closest('input:not([type=checkbox], [type=radio]), textarea, select') : null;
}

/** What the box that has the focus said when it got it. */
let found = { box: null as EventTarget | null, value: '' };
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    found = { box: e.target, value: (e.target as HTMLInputElement).value ?? '' };
  });
}

/**
 * An Escape that closes nothing: the key still held down after it closed something, the end of
 * a word being composed (Arabic, Urdu), or one in a half-typed box, whose words would be lost.
 */
export function keepsOpen(e: KeyboardEvent): boolean {
  if (e.repeat || e.isComposing) return true;
  const box = textBox(e) as HTMLInputElement | null;
  return !!box?.value && (box.type === 'search' || box !== found.box || box.value !== found.value);
}

/** A terminal window that is on screen. It floats above the page and minds its own keys. */
function windowOnTop(): boolean {
  return [...document.querySelectorAll('.win-pos')].some((w) => w.getClientRects().length > 0);
}

/** What is open on the page, the last one on top. */
const layers: object[] = [];

/** Until the function it returns is called, Escape closes this and nothing under it. */
export function openLayer(close: () => void): () => void {
  const layer = {};
  layers.push(layer);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || layers.at(-1) !== layer || windowOnTop() || keepsOpen(e)) return;
    e.preventDefault();
    close();
  };
  window.addEventListener('keydown', onKey);
  return () => {
    window.removeEventListener('keydown', onKey);
    layers.splice(layers.indexOf(layer), 1);
  };
}

/**
 * Escape for something that is part of the page: the detail panel, the filters on a phone.
 * Escape closes the topmost thing only, and menus, tooltips and dialogs are always above
 * these: they stop the key or mark it handled before it gets here.
 */
export function useEscape(active: boolean, onEscape: () => void) {
  const close = useRef(onEscape);
  useEffect(() => {
    close.current = onEscape;
  });
  useEffect(() => (active ? openLayer(() => close.current()) : undefined), [active]);
}

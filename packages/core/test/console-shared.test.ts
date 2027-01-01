// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What every page of the console gets from the parts it is built of: one press of Escape
 * closes one thing, the focus is never dropped to the top of the page, a button that is
 * working can't be pressed again, unsaved changes are asked about once, and a name too long
 * for its place is cut at its end.
 *
 * packages/ui has no test runner, so the logic runs here against a page of a few made-up
 * elements, and what is only style or wiring is read from the source.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const UI = path.join(__dirname, '..', '..', 'ui', 'src');
const read = (file: string) => fs.readFileSync(path.join(UI, file), 'utf8').replace(/\r\n/g, '\n');
const css = read('styles/console.css');

/* ── A page of a few elements ───────────────────────────── */

class El {
  parentElement: El | null = null;
  children: El[] = [];
  dataset: Record<string, string> = {};
  isConnected = true;
  value = '';
  type = 'text';
  constructor(
    readonly kind: string,
    parent?: El,
    readonly takesFocus = true,
  ) {
    this.parentElement = parent ?? null;
    parent?.children.push(this);
  }
  focus() {
    if (this.takesFocus && this.isConnected) page.activeElement = this;
  }
  closest(selector: string): El | null {
    if (selector.startsWith('input')) return this.kind === 'input' ? this : null;
    return this.kind === selector ? this : (this.parentElement?.closest(selector) ?? null);
  }
  /** Only ever asked for a panel's opener, or for a page's content. */
  querySelector(selector: string): El | null {
    const opener = /^\[data-opens="(.*)"\]$/.exec(selector)?.[1];
    const all = (el: El): El[] => el.children.flatMap((c) => [c, ...all(c)]);
    if (opener) return all(this).find((e) => e.dataset.opens === opener) ?? null;
    return selector === ':scope > .c-page__content' ? (this.children.find((c) => c.kind === '.c-page__content') ?? null) : null;
  }
  /** Taken off the page, and the focus with it. The browser does that without telling anyone. */
  remove() {
    const gone = (el: El) => {
      el.isConnected = false;
      if (page.activeElement === el) page.activeElement = page.body;
      el.children.forEach(gone);
    };
    gone(this);
    [...watching].forEach((changed) => changed());
  }
}

type Listener = (e: unknown) => void;
const watching = new Set<() => void>();
const keys = new Set<Listener>();
let focusin: Listener = () => {};
const body = new El('body', undefined, false);
const page = {
  body,
  activeElement: body,
  addEventListener: (_: string, listener: Listener) => void (focusin = listener),
  querySelectorAll: () => [],
};
Object.assign(globalThis, {
  Element: El,
  document: page,
  window: {
    addEventListener: (_: string, listener: Listener) => keys.add(listener),
    removeEventListener: (_: string, listener: Listener) => keys.delete(listener),
  },
  CSS: { escape: (id: string) => id },
  MutationObserver: class {
    constructor(readonly changed: () => void) {}
    observe() {
      watching.add(this.changed);
    }
    disconnect() {
      watching.delete(this.changed);
    }
  },
});

const req = createRequire(__filename);
const { keepsOpen, openLayer } = req(path.join(UI, 'console', 'useEscape.ts')) as {
  keepsOpen: (e: unknown) => boolean;
  openLayer: (close: () => void) => () => void;
};
const { giveFocus, trailOf } = req(path.join(UI, 'console', 'focus.ts')) as {
  giveFocus: (trail: El[]) => void;
  trailOf: (el: El | null) => El[];
};
const unsaved = req(path.join(UI, 'console', 'unsaved.ts')) as typeof import('../../ui/src/console/unsaved');

function escape(target: El = body, extra: object = {}) {
  const e = {
    key: 'Escape',
    target,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    preventDefault: () => void (e.defaultPrevented = true),
    ...extra,
  };
  [...keys].forEach((listener) => listener(e));
}

/* ── Escape ─────────────────────────────────────────────── */

test('ONE PRESS OF ESCAPE CLOSES ONE THING, the last one opened first', () => {
  const closed: string[] = [];
  const open = (name: string) => {
    const gone = openLayer(() => {
      closed.push(name);
      gone(); // what React does once the state behind it has changed
    });
  };
  open('filters');
  open('panel');
  escape();
  assert.deepEqual(closed, ['panel']);
  escape();
  assert.deepEqual(closed, ['panel', 'filters']);
  escape();
  assert.equal(closed.length, 2, 'and then there is nothing left to close');
});

test('an Escape something above has dealt with, or one still held down, closes nothing here', () => {
  let closed = 0;
  const gone = openLayer(() => closed++);
  escape(body, { defaultPrevented: true });
  escape(body, { repeat: true });
  escape(body, { isComposing: true });
  assert.equal(closed, 0);
  escape();
  assert.equal(closed, 1);
  gone();
});

test('A HALF-TYPED BOX IS NOT THROWN AWAY BY ESCAPE', () => {
  const box = new El('input', body);
  box.value = 'as saved';
  focusin({ target: box });
  const press = { key: 'Escape', target: box, repeat: false, isComposing: false };
  assert.equal(keepsOpen(press), false, 'nothing typed in it yet');
  box.value = 'as saved, and more';
  assert.equal(keepsOpen(press), true);
  box.value = '';
  assert.equal(keepsOpen(press), false, 'emptied: nothing to lose');
});

test('the panel, the filters and the dialogs all go by it', () => {
  for (const file of ['DetailPanel.tsx', 'FilterPanel.tsx', 'shell/UpdatesPanel.tsx']) assert.match(read(`console/${file}`), /useEscape\(/, file);
  assert.match(read('console/Dialog.tsx'), /onEscapeKeyDown=\{\(e\) => \{\s*e\.stopPropagation\(\);\s*if \(keepsOpen\(e\)\) e\.preventDefault\(\);/);
});

/* ── Focus ──────────────────────────────────────────────── */

function listPage() {
  const main = new El('main', body);
  const list = new El('.c-page', main, false);
  const content = new El('.c-page__content', list);
  const row = new El('tr', content);
  row.dataset.opens = 'k1';
  const button = new El('button', row);
  const panel = new El('.c-panel', list, false);
  panel.dataset.panel = 'k1';
  const action = new El('button', panel);
  return { content, row, button, panel, action };
}

test('THE FOCUS GOES BACK TO WHAT OPENED IT, or to the nearest thing left', () => {
  const { row, button, content } = listPage();
  const trail = trailOf(button);
  giveFocus(trail);
  assert.equal(page.activeElement, button);
  button.isConnected = false;
  giveFocus(trail);
  assert.equal(page.activeElement, row);
  row.isConnected = false;
  giveFocus(trail);
  assert.equal(page.activeElement, content);
});

test('from inside a panel that has gone, that is the row it was about', () => {
  const { row, panel, action } = listPage();
  const trail = trailOf(action);
  panel.isConnected = action.isConnected = false;
  giveFocus(trail);
  assert.equal(page.activeElement, row);
});

test('A ROW THAT GOES AFTER ITS DIALOG DID leaves the focus in the list, not at the top of the page', () => {
  const { row, button, content } = listPage();
  giveFocus(trailOf(button)); // the dialog has closed, and the list is being read again
  row.remove();
  assert.equal(page.activeElement, content);
});

test('and not once somebody has moved on by themselves', () => {
  const { row, button, action } = listPage();
  giveFocus(trailOf(button));
  action.focus();
  row.remove();
  assert.equal(page.activeElement, action);
});

/* ── A button that is working ───────────────────────────── */

interface Drawn {
  ref: { current: El };
  props: { onClick: (e: object) => void };
}
function draw(props: object): { drawn: Drawn; html: string } {
  const React = req('react') as { createElement: (...a: unknown[]) => unknown };
  const { renderToStaticMarkup } = req('react-dom/server') as { renderToStaticMarkup: (el: unknown) => string };
  Object.assign(globalThis, { React }); // tsx turns the JSX of a file outside its tsconfig into React.createElement
  const { Button } = req(path.join(UI, 'console', 'Button.tsx')) as { Button: { render: (props: object, ref: null) => Drawn } };
  let drawn!: Drawn;
  const html = renderToStaticMarkup(React.createElement(() => (drawn = Button.render({ children: 'Save', ...props }, null))));
  return { drawn, html };
}

test('A BUTTON THAT GOES BECAUSE IT WAS PRESSED leaves the focus nearby: “Clear filters”, “Try again”, “Remove”', () => {
  const { content } = listPage();
  const empty = new El('.c-empty', content, false);
  const clear = new El('button', empty);
  const { drawn } = draw({ onClick: () => empty.remove() });
  drawn.ref.current = clear;
  clear.focus();
  drawn.props.onClick({});
  assert.equal(page.activeElement, content);
});

test('A BUSY BUTTON KEEPS THE FOCUS AND STILL CANNOT RUN TWICE', () => {
  const press = (props: object) => {
    let ran = 0;
    let stopped = 0;
    const { drawn, html } = draw({ onClick: () => ran++, ...props });
    drawn.props.onClick({ preventDefault: () => stopped++, stopPropagation: () => stopped++ });
    return { ran, stopped, off: / disabled=""/.test(html), marked: / aria-disabled="true"/.test(html) };
  };
  assert.deepEqual(press({}), { ran: 1, stopped: 0, off: false, marked: false });
  // preventDefault is what keeps a form it belongs to from being sent a second time.
  assert.deepEqual(press({ busy: true, type: 'submit' }), { ran: 0, stopped: 2, off: false, marked: true });
  assert.deepEqual(press({ busy: true, disabled: true }), { ran: 0, stopped: 2, off: false, marked: true });
  assert.deepEqual(press({ disabled: true }), { ran: 0, stopped: 2, off: true, marked: false });
});

/* ── Unsaved changes ────────────────────────────────────── */

test('LEAVING A PAGE WITH UNSAVED CHANGES ASKS, once for the whole page', () => {
  const at = (pathname: string) => ({ pathname });
  let told = 0;
  const stop = unsaved.onUnsavedChange(() => told++);
  assert.equal(unsaved.losesChanges(at('/settings/account'), at('/apps')), false, 'nothing unsaved');
  const first = unsaved.markUnsaved();
  const second = unsaved.markUnsaved();
  assert.equal(unsaved.losesChanges(at('/settings/account'), at('/apps')), true);
  assert.equal(unsaved.losesChanges(at('/alerts'), at('/alerts')), false, 'a filter, a panel or an anchor is the same page');
  first();
  assert.equal(unsaved.anyUnsaved(), true, 'the other form still has some');
  second();
  assert.equal(unsaved.anyUnsaved(), false);
  assert.equal(told, 4);
  // An app shown in here stays loaded, so leaving it loses nothing. Signing out still does.
  const app = unsaved.markUnsaved(true);
  assert.equal(unsaved.anyUnsaved(), true);
  for (const to of ['/', '/apps/kiosk', '/settings/account']) assert.equal(unsaved.losesChanges(at('/apps/display'), at(to)), false, to);
  const form = unsaved.markUnsaved();
  assert.equal(unsaved.losesChanges(at('/settings/account'), at('/apps/display')), true, 'a form of ours is asked about beside it');
  form();
  app();
  stop();
});

test('every way out is asked about in ONE place, and the bar only says there is something to lose', () => {
  const files = (fs.readdirSync(UI, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  const asking = files.filter((f) => /\buseBlocker\(/.test(read(f))).map((f) => path.basename(f));
  assert.deepEqual(asking, ['LeaveGuard.tsx'], 'the router has room for one');
  const guard = read('console/LeaveGuard.tsx');
  assert.match(guard, /useBlocker\(\(\{ currentLocation, nextLocation \}\) => losesChanges\(currentLocation, nextLocation\)\)/);
  assert.match(guard, /useEffect\(askBeforeUnload, \[\]\);/, 'a reload, closing the tab, and an app opened in it');
  assert.match(read('console/unload.ts'), /addEventListener\('beforeunload', ask\)/);
  // Neither can be picked up again once an app has taken this tab.
  assert.match(read('routes/Files.tsx'), /busy \? askBeforeUnload\(\)/);
  assert.match(read('components/Terminal.tsx'), /ws\.onopen = \(\) => \{\s*stopAsking = askBeforeUnload\(\);/);
  assert.match(guard, /if \(!leaving\.current\) blocker\.reset\?\.\(\);/, 'agreeing to leave is not also staying');
  assert.match(read('console/SaveBar.tsx'), /useEffect\(\(\) => \(dirty \? markUnsaved\(\) : undefined\), \[dirty\]\);/);
});

test('THE ROUTER NEVER SHOWS ITS OWN ERROR PAGE, which has the stack in it', () => {
  const app = read('App.tsx');
  assert.match(app, /createBrowserRouter\(\[/, 'only this kind of router can ask before Back');
  assert.doesNotMatch(app, /\bBrowserRouter\b/);
  assert.equal(app.match(/<LeaveGuard \/>/g)?.length, 1);
  assert.match(app, /errorElement: \(\s*<div className="signin">\s*<PageLoadFailed \/>\s*<\/div>\s*\)/);
  assert.ok(app.indexOf('createBrowserRouter([') < app.indexOf('export function App'), 'made once: StrictMode renders App twice');
});

/* ── Looks that carry meaning ───────────────────────────── */

test('A FILTER WITH NOTHING BEHIND IT CAN STILL BE READ, and a ticked one can be unticked', () => {
  // theme-tokens.test.ts holds --text-4 to 4.5:1 on both backgrounds, in both themes and every accent.
  assert.match(css, /\.c-check:has\(input:is\(:disabled, \[aria-disabled='true'\]\)\) \{ color: var\(--text-4\);/);
  assert.match(read('console/FilterCheck.tsx'), /disabled=\{count === 0 && !checked\}/);
  assert.match(read('console/fields.tsx'), /disabled=\{disabled && !held\}\s*aria-disabled=\{held \|\| undefined\}\s*onChange=\{\(e\) => !held && onChange/);
});

test('on a phone a box is as tall as a finger needs, and only there', () => {
  assert.match(css, /@media \(pointer: coarse\) and \(max-width: 899\.98px\) \{\n {2}\.c-input \{ min-block-size: 44px; \}\n\}/);
  assert.match(css, /\n\.c-input \{[^}]*block-size: var\(--control-h\);/);
});

test('A FINGER GETS 44px ON EVERY TEXT LINK, and a switch keeps its words in', () => {
  const finger = css.match(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/g)?.join('') ?? '';
  assert.match(finger, /\.c-link, \.c-details summary \{ position: relative; \}/);
  assert.match(finger, /\.c-link::after, \.c-details summary::after \{[^}]*inset: calc\(50% - 22px\) min\(0px, 50% - 22px\);/);
  assert.match(finger, /\.c-cell > \.c-link \{[^}]*min-inline-size: 44px; min-block-size: 44px;/, 'a cell clips the unseen margin');
  assert.match(finger, /\n {2}:is\(a\.c-kv, \.c-kv:has\(\.c-link\)\) \{ min-block-size: 44px; \}/, 'in a list the next row would cover the margin');
  assert.match(finger, /\.c-seg button \{ flex: 1 0 44px; \}/);
  assert.doesNotMatch(css, /\.c-seg button[^{]*\{[^}]*min-inline-size/, 'it would replace the width of the words');
});

test('A MESSAGE NEVER LIES OVER UNDO AND SAVE, and a tap on it does not keep it there', () => {
  const toast = read('console/Toast.tsx');
  assert.match(toast, /for \(const bar of document\.querySelectorAll\('\.c-savebar'\)\)/);
  assert.match(toast, /\}, \[list, unsaved\]\);/, 'asked again when a message or a bar comes or goes');
  assert.match(toast, /onPointerEnter=\{\(e\) => setHeld\(e\.pointerType === 'mouse'\)\}/);
  assert.doesNotMatch(toast, /onMouse/, 'a tap fires those too');
  assert.match(css, /\n\.c-toasts \{[^}]*transition: none;/, 'with reduced motion it would be measured before it has moved back');
});

test('a hint and an error sit where the drawings have them', () => {
  assert.match(css, /\n\.c-row__control \{[^}]*gap: var\(--pad\);/);
  assert.match(css, /\n\.c-row__note \{ flex-basis: 100%; color: var\(--text-4\); font-size: var\(--fs-small\); \}/);
  const signin = read('routes/store-files-signin.css');
  assert.match(signin, /\.signin \.c-row__note--bad \{ font-size: var\(--fs-body\); \}/);
  assert.match(signin, /\.signin \.c-row__control \{ row-gap: calc\(var\(--gap\) \* 1\.75\); \}/);
});

test('A LONG NAME IS CUT AT ITS END, whichever way it and the page read', () => {
  // text-overflow cuts the side of the page the line ends on, which for a name with both
  // directions in it can be its middle. A line broken first and ordered after has no such trouble.
  const [, selectors, rule] = /\n(\.c-table__fit > \[dir='auto'\][^{]*)\{([^}]*)\}/.exec(css) ?? [];
  assert.deepEqual(selectors?.trim().split(', '), [
    ".c-table__fit > [dir='auto']",
    ':where(.c-table__fit) .c-cell bdi', // any heavier and it beats the rule below
    '.c-panel__title bdi',
    '.c-masjid bdi',
  ]);
  for (const line of ['-webkit-line-clamp: 1', 'inline-size: fit-content', 'text-align: start', 'white-space: normal', 'word-break: break-all'])
    assert.ok(rule?.includes(`${line};`), line);
  assert.match(read('console/DetailPanel.tsx'), /<bdi>\{title\}<\/bdi>/);
  assert.match(read('routes/activity.css'), /\n\.c-cell bdi > bdi \{ display: inline; \}/, 'a sentence with names in it is one line');
  // What a device or an app says of itself is not a name: "Battery 1…" would be another number.
  for (const page of ['Apps', 'Devices']) assert.match(read(`routes/${page}.tsx`), /<span className="apps-attention">\s*<bdi>/);
  assert.match(read('console/DataTable.tsx'), /dir=\{typeof content === 'string' \? 'auto' : undefined\}/);
  assert.match(read('console/shell/AppTabs.tsx'), /className="c-masjid"[\s\S]{0,200}<bdi>\{masjid\}<\/bdi>/);
});

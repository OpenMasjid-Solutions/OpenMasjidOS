// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What the app tabs do, without React, so packages/core/test/console-shell.test.ts can cover it. */

/** One tab, and the "More apps" button: 44px wide, as `.c-apptab` is. */
export const TAB_W = 44;

/** Clear space kept on each side of the masjid's name, and the least of it that still says something. */
const AIR = 16;
const NAME_MIN = 80;
/** From this width the name is in the middle of the bar. */
const WIDE = 1200;

/** The ids behind the tabs: the pins, or the first five running apps while nothing is pinned. One nobody could ask about may be running. */
export function tabOrder(apps: { id: string; running: boolean; unread?: true }[], pinned: string[]): string[] {
  if (pinned.some((id) => apps.some((a) => a.id === id))) return pinned;
  return apps.filter((a) => a.running || a.unread).slice(0, 5).map((a) => a.id);
}

/**
 * The pins to keep once they have changed. The first one is saved alone, by an app's menu or a
 * drop, and joins the tabs that were showing by default instead of clearing them away.
 */
export function keepShown(was: { pinned: string[]; order: string[] }, pinned: string[]): string[] {
  // `tabOrder` hands the pins themselves back when it used them.
  if (pinned === was.pinned || was.order === was.pinned || was.order.every((id) => pinned.includes(id))) return pinned;
  return [...was.order, ...pinned.filter((id) => !was.order.includes(id))];
}

/** Whether a drag at `x` is over the half of a tab that comes later in the reading direction. */
export function laterHalf(x: number, tab: { left: number; width: number }, rtl: boolean): boolean {
  return (x > tab.left + tab.width / 2) !== rtl;
}

/** `order` with `src` put beside `target`. The same array when that changes nothing. */
export function moveTab(order: string[], src: string, target: string, after: boolean): string[] {
  const next = order.filter((id) => id !== src);
  const at = next.indexOf(target);
  if (at === -1 || next.length === order.length) return order;
  next.splice(after ? at + 1 : at, 0, src);
  return next.every((id, i) => id === order[i]) ? order : next;
}

/**
 * Whether the tabs' own poll shows the server has stopped answering. An error the server sent
 * is still an answer. A browser that knows it is offline holds the poll back: it never fails.
 */
export function lostContact(poll: { fetchStatus: string; error: { data?: { code?: unknown } | null } | null }): boolean {
  return poll.fetchStatus === 'paused' || (poll.error !== null && !poll.error.data?.code);
}

/** Widths in px. `lead` is what sits before the tabs, `room` what they may fill. */
export interface TabSpace {
  bar: number;
  lead: number;
  room: number;
}

/**
 * How many tabs show, and where the masjid's name may be: `start` from the bar's edge, `width` wide
 * (0: it doesn't show). The tabs come first. On a wide bar it is centred, so whichever is nearer,
 * tabs or tray, decides for both sides. Where that leaves too little it has what is free between them.
 */
export function fitTabs(count: number, { bar, lead, room }: TabSpace): { shown: number; name: { start: number; width: number } } {
  const slots = Math.floor(room / TAB_W);
  const all = count <= slots;
  // When they don't all fit, one place goes to the "More apps" button.
  const shown = all ? count : Math.max(0, slots - 1);
  const end = lead + (all ? count : shown + 1) * TAB_W;
  const centred = bar >= WIDE ? Math.floor(2 * (Math.min(bar / 2 - end, lead + room - bar / 2) - AIR)) : 0;
  if (centred >= NAME_MIN) return { shown, name: { start: (bar - centred) / 2, width: centred } };
  const free = Math.floor(lead + room - end - 2 * AIR);
  return { shown, name: { start: end + AIR, width: free < NAME_MIN ? 0 : free } };
}

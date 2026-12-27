// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What the Alerts page and the dashboard's "Needs attention" work out. React-free, so a core
 * test can check it (packages/ui has no test runner).
 */

interface Way {
  id: 'email' | 'webhook' | 'whatsapp' | 'discord' | 'signal';
  /** Undefined until we know: not known yet is not a problem. */
  on: boolean | undefined;
}

/** Which ways out are off although alerts are sent that way, and which alerts that leaves with nobody to read them. */
export function reach<A extends { channels: Record<Way['id'], boolean> }, W extends Way>(alerts: readonly A[], ways: readonly W[]) {
  return {
    off: ways.filter((w) => w.on === false && alerts.some((a) => a.channels[w.id])),
    /** No way out works at all. */
    nothing: ways.every((w) => w.on === false),
    /** An alert the admin switched off everywhere is not one of them. */
    lost: alerts.filter((a) => {
      const sent = ways.filter((w) => a.channels[w.id]);
      return sent.length > 0 && sent.every((w) => w.on === false);
    }),
  };
}

const AT_MOST = 6;

/**
 * Worst first, then what is only known a while later: put in above the others it would move the one being pressed.
 * Past six, only devices are left out: they have a page that lists them all.
 */
export function worstOf<R extends { tone: 'offline' | 'attention'; device?: boolean; late?: boolean }>(rows: readonly R[]): { shown: R[]; more: number } {
  const soon = rows.filter((r) => !r.late);
  const sorted = [...soon.filter((r) => r.tone === 'offline'), ...soon.filter((r) => r.tone === 'attention'), ...rows.filter((r) => r.late)];
  let more = 0;
  for (let i = sorted.length - 1; i >= 0 && sorted.length > AT_MOST; i--) {
    if (!sorted[i]!.device) continue;
    sorted.splice(i, 1);
    more++;
  }
  return { shown: sorted, more };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Sign-ins, failed sign-ins and password changes, for the activity log. Watched from
 * outside through two of tRPC's own options (index.ts), so the sign-in code knows nothing
 * of it: this only reads, and is told a call's name, how it ended and where it came from.
 * Never the username, password or code tried, and never an address.
 *
 * What tRPC passes them (11.18): `onError` runs once for each call that failed, alone, in a
 * batch or over the WebSocket. `responseMeta` runs once per HTTP answer, `data[i]` being
 * what `paths[i]` gave; a failed call is in there again, as `{ error }`.
 *
 * shortcut: a call that WORKED over the WebSocket, or in a streamed answer (`trpc-accept:
 * application/jsonl`), is not seen, because tRPC tells `responseMeta` nothing of those.
 * The dashboard sends neither. A sign-in made that way hands out no cookie, so it opens
 * nothing; a password changed that way is not written down. Upgrade when either is used.
 */
import { recordActivity } from './store';

const SIGN_INS = new Set(['auth.setup', 'auth.login', 'auth.completeLogin']);
/** Wrong, not allowed, or turned away unread after too many. */
const REFUSED = new Set(['UNAUTHORIZED', 'FORBIDDEN', 'TOO_MANY_REQUESTS']);

type Seen = 'account.signedIn' | 'account.failed' | 'account.password' | null;

/** What a call that threw `code` says happened. */
export function seenInError(path: string | undefined, code: string): Seen {
  return SIGN_INS.has(path ?? '') && REFUSED.has(code) ? 'account.failed' : null;
}

/** What a call that answered says happened. The right password from outside is not a
 *  sign-in yet: a second factor comes next, and `restart` is that one failing for good. */
export function seenInAnswer(path: string | undefined, answer: unknown): Seen {
  const data = (answer as { result?: { data?: { authenticated?: unknown; restart?: unknown; ok?: unknown } } } | null)?.result?.data;
  if (path === 'auth.changePassword') return data?.ok === true ? 'account.password' : null;
  if (!SIGN_INS.has(path ?? '')) return null;
  if (data?.authenticated === true) return 'account.signedIn';
  return data?.restart === true ? 'account.failed' : null;
}

function note(seen: Seen, outside: boolean): void {
  if (seen === 'account.password') recordActivity(seen, {});
  else if (seen) recordActivity(seen, { where: outside ? 'outside' : 'here' });
}

/** For `onError`. */
export function noteError(path: string | undefined, code: string, outside: boolean): void {
  note(seenInError(path, code), outside);
}

/** For `responseMeta`, which must be given nothing back to change. */
export function noteAnswers(paths: readonly string[] | undefined, answers: readonly unknown[], outside: boolean): void {
  answers.forEach((answer, i) => note(seenInAnswer(paths?.[i], answer), outside));
}

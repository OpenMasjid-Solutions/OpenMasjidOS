// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Chargeback monitor. Polls each configured Stripe account for new disputes and
 * raises the OS `stripe-chargeback` alert, gated by the admin's per-alert ×
 * per-channel matrix like every other OS alert.
 *
 * Why the platform does this rather than a donations app: see the note at the top of
 * `stripe/disputes.ts`. Short version — a chargeback belongs to the ACCOUNT, which
 * several apps deliberately share, and it lands days or weeks after the payment when
 * the app may be stopped. Doing it here also means it works with whatever apps a
 * masjid already has installed, with no app change and no new public route.
 *
 * A dispute is only marked as seen once its alert has gone out on some channel, so mail
 * or a webhook that is down when a chargeback arrives means the next check tries again —
 * it used to be marked first, and that warning was then lost for good.
 *
 * State is PERSISTED (unlike the update monitor's in-memory tracking, which is fine
 * for "an update is pending" because that stays true). A chargeback is a one-shot
 * event, so in-memory tracking would re-alert about every open dispute on each
 * restart. The file lives in `config/`, which the File Explorer refuses to touch.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { readJson, writeJson } from '../util/json-store';
import { listAccountsInternal } from '../store/stripe';
import { deliverAlert, type AlertResult } from '../notify/alerts';
import { stripeChargeback, stripeChargebacksMany } from '../notify/alert-copy';
import {
  fetchDisputes,
  needsResponse,
  formatAmount,
  formatDueBy,
  reasonText,
  type Dispute,
} from '../stripe/disputes';
import { log } from '../logger';

const CHECK_MS = 30 * 60_000; // every 30 minutes — a dispute deadline is days away
const FIRST_CHECK_MS = 45_000; // shortly after boot, staggered behind the update monitor
/** Above this many new disputes in one poll, send one grouped alert, not a flood. */
const INDIVIDUAL_ALERT_LIMIT = 5;
/** Keep the seen list bounded; far more than any masjid will ever accumulate. */
const MAX_SEEN = 500;

const STATE_PATH = path.join(CONFIG_DIR, 'stripe-disputes.json');

interface AccountState {
  /** Dispute ids already alerted about (or absorbed on first run). */
  seen: string[];
  /** True once this account has completed one poll, so we know history is absorbed. */
  initialised: boolean;
  /** SHA-256 of the secret key the state was built with. Absent in a file written before
   *  it was recorded, which is then adopted as the current key's. */
  keyHash?: string;
}

const keyHashOf = (secretKey: string) => crypto.createHash('sha256').update(secretKey).digest('hex');
interface StateFile {
  accounts?: Record<string, AccountState>;
}

function loadState(): StateFile {
  const f = readJson<StateFile>(STATE_PATH, {});
  return f && typeof f === 'object' ? f : {};
}

/**
 * Which of the fetched disputes to alert about, and the seen-set to persist.
 *
 * Pure, so the awkward first-run rule can be tested without touching Stripe or disk.
 *
 * **The first-run rule.** On the very first poll for an account we must not email a
 * masjid about disputes that are months old and already dealt with — but we also must
 * not silently swallow one that is still open with a deadline attached, because that
 * is real money the masjid can still lose by doing nothing. So: absorb history
 * quietly, EXCEPT disputes that still need a response, which alert.
 *
 * `seen` leaves out the ones in `toAlert`: they are added as each is delivered.
 */
export function selectNewDisputes(
  fetched: Dispute[],
  state: AccountState | undefined,
): { toAlert: Dispute[]; seen: string[]; firstRun: boolean } {
  const prior = new Set(state?.seen ?? []);
  const firstRun = !state?.initialised;
  const fresh = fetched.filter((d) => !prior.has(d.id));
  const toAlert = firstRun ? fresh.filter((d) => needsResponse(d.status)) : fresh;
  // Newest first from Stripe; keep the newest ids and cap the list.
  const pending = new Set(toAlert.map((d) => d.id));
  const seen = markSeen(fetched.map((d) => d.id).filter((id) => !pending.has(id)), state?.seen ?? []);
  return { toAlert, seen, firstRun };
}

const markSeen = (ids: string[], seen: string[]) => [...new Set([...ids, ...seen])].slice(0, MAX_SEEN);

/** Alerted by THIS process, so a state file the disk refuses cannot turn one chargeback
 *  into the same email at every check. */
const alerted = new Set<string>();

/** Went out on at least one channel — or the admin switched this alert off, which is an
 *  answer too: turning it on again later must not replay what they chose not to hear. */
const handled = (r: AlertResult) => r.delivered || r.reason === 'disabled_by_admin';

/** Sum amounts that share a currency; null if they don't (mixed → no total shown). */
function combinedTotal(disputes: Dispute[]): string | null {
  const withAmount = disputes.filter((d) => d.amount != null);
  if (withAmount.length === 0) return null;
  const currencies = new Set(withAmount.map((d) => (d.currency ?? '').toLowerCase()));
  if (currencies.size !== 1) return null; // adding GBP to JPY would be nonsense
  // Same currency, so the minor units add up directly — they're whole numbers of
  // pence/cents/fils, which is exactly why Stripe quotes them that way.
  const total = withAmount.reduce((sum, d) => sum + (d.amount ?? 0), 0);
  return formatAmount(total, withAmount[0]!.currency);
}

/** The earliest reply deadline across a batch, in words. */
function soonestDueBy(disputes: Dispute[]): string | null {
  const dues = disputes.map((d) => d.dueBy).filter((v): v is number => v != null);
  if (dues.length === 0) return null;
  return formatDueBy(Math.min(...dues));
}

async function alertOne(accountLabel: string, d: Dispute): Promise<boolean> {
  const copy = stripeChargeback({
    accountLabel,
    amount: formatAmount(d.amount, d.currency),
    reason: reasonText(d.reason),
    dueBy: formatDueBy(d.dueBy),
    needsResponse: needsResponse(d.status),
    reference: d.id,
  });
  // The webhook channel is text-only — `facts` reach the email but not Slack/Discord.
  // So the account name is appended HERE rather than folded into `summary`: a masjid
  // running two Stripe accounts (donations and a bookshop, say) has to be able to
  // tell which one was hit, and `summary` is also the email's inbox snippet, which
  // has to stay short enough to survive untruncated.
  return handled(
    await deliverAlert({
      source: 'os',
      text: `${copy.summary} (Stripe account: ${accountLabel})`,
      ...copy,
    }),
  );
}

async function alertMany(accountLabel: string, disputes: Dispute[]): Promise<boolean> {
  const copy = stripeChargebacksMany({
    count: disputes.length,
    accountLabel,
    total: combinedTotal(disputes),
    soonest: soonestDueBy(disputes),
  });
  // This summary already names the account, so no need to append it for the webhook.
  return handled(await deliverAlert({ source: 'os', text: copy.summary, ...copy }));
}

async function checkAccount(
  account: { id: string; label: string; secretKey: string },
  state: StateFile,
): Promise<void> {
  const res = await fetchDisputes(account.secretKey);
  if (!res.ok) {
    // Could not ASK Stripe. Record NOTHING — treating an unreachable API as "no
    // disputes" would mark unseen chargebacks as seen and lose them permanently.
    // Never alert about this either: a flaky network must not page the admin.
    log.warn(`Stripe dispute check failed for "${account.label}": ${res.error ?? 'unknown error'}`);
    return;
  }

  // A different key behind the same entry may be a different Stripe account (test keys
  // swapped for live ones, or an entry removed and re-added under the same name), whose
  // whole history would otherwise alert as new. So it is a first check again; the ids
  // already seen stay seen, so nothing is alerted twice.
  const keyHash = keyHashOf(account.secretKey);
  const stored = state.accounts?.[account.id];
  const keyChanged = stored?.keyHash !== undefined && stored.keyHash !== keyHash;
  const before = stored && keyChanged ? { ...stored, initialised: false } : stored;
  const { toAlert: selected, seen, firstRun } = selectNewDisputes(res.disputes, before);
  const toAlert = selected.filter((d) => !alerted.has(d.id));

  // Written now for the history just absorbed, then after EACH alert that went out: a
  // crash part-way repeats at most the one being sent, and one that did not go out is
  // still new at the next check. A disk that refuses must not hold the warning back.
  let known = markSeen(selected.filter((d) => alerted.has(d.id)).map((d) => d.id), seen);
  const save = () => {
    state.accounts = { ...(state.accounts ?? {}), [account.id]: { seen: known, initialised: true, keyHash } };
    try {
      writeJson(STATE_PATH, state);
    } catch (err) {
      log.warn('Could not record which Stripe disputes have been alerted.', err);
    }
  };
  const settle = (disputes: Dispute[], sent: boolean) => {
    if (!sent) {
      log.warn(`Stripe "${account.label}": the alert about ${disputes.length} dispute(s) could not be sent on any channel. Trying again at the next check.`);
      return;
    }
    const ids = disputes.map((d) => d.id);
    for (const id of ids) alerted.add(id);
    known = markSeen(ids, known);
    save();
  };
  save();

  if (firstRun) {
    const absorbed = res.disputes.length - selected.length;
    if (absorbed > 0) {
      log.info(
        `Stripe "${account.label}": ${absorbed} existing dispute(s) recorded without alerting (first check). ` +
          `${toAlert.length} still awaiting a reply will be alerted.`,
      );
    }
  }
  if (toAlert.length === 0) return;

  if (toAlert.length > INDIVIDUAL_ALERT_LIMIT) {
    log.warn(`Stripe "${account.label}": ${toAlert.length} new disputes — sending one grouped alert.`);
    settle(toAlert, await alertMany(account.label, toAlert));
    return;
  }
  for (const d of toAlert) settle([d], await alertOne(account.label, d));
}

let running: Promise<void> | null = null;

/** One check at a time: a second one alongside a slow send would alert the same dispute again. */
function tick(): Promise<void> {
  running ??= checkAll().finally(() => {
    running = null;
  });
  return running;
}

async function checkAll(): Promise<void> {
  const accounts = listAccountsInternal().filter((a) => a.secretKey);
  if (accounts.length === 0) return; // no Stripe configured — nothing to do
  const state = loadState();
  for (const a of accounts) {
    try {
      await checkAccount(a, state);
    } catch (err) {
      // One bad account must not stop the others being checked.
      log.warn(`Stripe dispute check errored for "${a.label}": ${(err as Error).message}`);
    }
  }
}

export function startStripeMonitor(): void {
  const first = setTimeout(() => void tick(), FIRST_CHECK_MS);
  first.unref?.();
  const timer = setInterval(() => void tick(), CHECK_MS);
  timer.unref?.();
  log.info('Stripe chargeback alert monitor started.');
}

/** Run one check immediately, rather than waiting for the next interval. */
export async function checkStripeDisputesNow(): Promise<void> {
  await tick();
}

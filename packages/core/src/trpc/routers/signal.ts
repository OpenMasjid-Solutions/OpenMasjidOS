// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The masjid's Signal account (Settings → Messaging → Signal). Admin-only. The gateway's
 * key is a secret (config/signal.json, 0600) and is never returned: `get` says whether one
 * is set. Who may command it is the one list in commands.ts.
 *
 * The gateway app is started and removed from here because it is hidden everywhere else
 * (apps/managed.ts).
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure } from '../trpc';
import {
  clearSignalConfig,
  getSignalConfig,
  getSignalConfigPublic,
  isSignalOn,
  saveSignalConfig,
  type SignalConfig,
} from '../../store/signal';
import { clearChannelIdentities, getCommandPerson } from '../../store/commands';
import {
  gatewayAddress,
  gatewayProblem,
  linkState,
  listAccounts,
  reconcileSignal,
  sendSignalMessage,
  signalStatus,
  startSignalLink,
  unlinkSignal,
} from '../../notify/signal-gateway';
import { clearChatAlerts } from '../../notify/alerts';
import { clearSignalIncident, signalIncident } from '../../system/signal-monitor';
import { getInstalled, removeApp, startApp } from '../../apps/manager';
import { SIGNAL_APP_ID } from '../../apps/managed';
import { UpdateBusyError } from '../../system/update-lock';
import { qrMatrix } from '../../auth/qr';

const view = async () => ({
  ...getSignalConfigPublic(),
  status: signalStatus(),
  /** Set once the link is known to be lost, until it is linked again. */
  incident: signalIncident(),
  gatewayInstalled: (await getInstalled(SIGNAL_APP_ID)) !== null,
});

function bad(message: string): never {
  throw new TRPCError({ code: 'BAD_REQUEST', message });
}

/** What was done is said first: by the time the app is touched, the settings are saved. */
const appError = (err: unknown, done: string) =>
  new TRPCError({
    code: err instanceof UpdateBusyError ? 'CONFLICT' : 'INTERNAL_SERVER_ERROR',
    message: `${done}. ${(err as Error).message}`,
  });

/**
 * The settings a typed gateway would be saved with, once it has been shown to answer, to
 * want a key, and to take this one. A new address needs its key typed again: the old one
 * is not sent somewhere it was never meant for.
 */
async function checkedGateway(typedUrl: string | undefined, typedToken: string): Promise<Partial<SignalConfig>> {
  const now = getSignalConfig();
  if (typedUrl === '') return now.baseUrl ? { baseUrl: '', token: '', account: '', adopted: false } : {};
  if (typedUrl === undefined && !now.baseUrl) bad("Type the gateway's address as well as its key.");
  let url: string;
  try {
    url = gatewayAddress(typedUrl ?? now.baseUrl);
  } catch (err) {
    bad((err as Error).message);
  }
  const key = typedToken || (url === now.baseUrl ? now.token : '');
  if (!key) bad("Type the gateway's key as well as its address.");
  if (!/^[\x21-\x7e]+$/.test(key)) bad('That key has a space or an unusual character in it. Copy it again.');
  if (url === now.baseUrl && key === now.token && now.account) return {};

  const problem = await gatewayProblem({ url, key });
  if (problem) bad(`${problem.detail} Nothing was saved.`);
  const accounts = await listAccounts({ url, key });
  if (!accounts) bad("The gateway didn't answer when asked which accounts it has. Nothing was saved.");
  // The same gateway at a new address keeps its account.
  if (accounts.some((a) => a.id === now.account)) return { baseUrl: url, token: key };
  // One that already holds exactly one account is already linked. Otherwise a code is scanned.
  const adopted = accounts.length === 1;
  return { baseUrl: url, token: key, account: adopted ? accounts[0]!.id : '', adopted };
}

const NOT_SENT: Record<string, string> = {
  'not-linked': 'Link a Signal account first.',
  'rate-limited': 'Signal asked us to slow down. Please wait a few minutes and try again.',
  'no-gateway': "The Signal gateway isn't running, so nothing was sent.",
  'open-gateway': "The Signal gateway answers without a key, so OpenMasjidOS won't use it.",
  'bad-key': "The Signal gateway didn't accept the key, so nothing was sent.",
  waiting: "The Signal gateway didn't answer. Please try again in a minute.",
  unreachable: "The Signal gateway didn't answer. Please try again in a minute.",
  'timed-out': 'Signal took too long to answer, so it may or may not have arrived. Check the phone.',
};

export const signalRouter = router({
  get: protectedProcedure.query(view),

  setEnabled: protectedProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ input }) => {
    saveSignalConfig({ enabled: input.enabled });
    if (!input.enabled) clearSignalIncident();
    try {
      // The only Start button a stopped gateway has.
      if (input.enabled && !getSignalConfig().baseUrl) {
        const app = await getInstalled(SIGNAL_APP_ID);
        if (app && !app.running) await startApp(SIGNAL_APP_ID);
      }
    } catch (err) {
      throw appError(err, 'Signal is switched on, but its gateway app could not be started');
    } finally {
      reconcileSignal();
    }
    return view();
  }),

  /** Everything is checked before anything is written, so a refused save changes nothing. */
  save: protectedProcedure
    .input(
      z.object({
        /** '' = the gateway app installed on this machine. */
        baseUrl: z.string().trim().max(300, 'That address is too long.').optional(),
        /** Blank = keep the stored one. */
        token: z.string().trim().max(300, 'That is too long to be a gateway key.').optional(),
        alertPersonId: z.string().max(60).nullable().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (input.alertPersonId && !getCommandPerson(input.alertPersonId)) {
        bad('That person is not on your list any more.');
      }
      const patch =
        input.baseUrl !== undefined || input.token ? await checkedGateway(input.baseUrl, input.token ?? '') : {};
      if (input.alertPersonId !== undefined) patch.alertPersonId = input.alertPersonId;
      saveSignalConfig(patch);
      reconcileSignal();
      return view();
    }),

  /** A code for the phone to scan. It works for about ninety seconds. */
  link: protectedProcedure.mutation(async () => {
    try {
      const { uri } = await startSignalLink();
      return { uri, qr: qrMatrix(uri) };
    } catch (err) {
      bad((err as Error).message);
    }
  }),

  /** Asked every few seconds while the code is on screen. */
  linkStatus: protectedProcedure.query(() => linkState()),

  /** The gateway can only forget its own copy, so the admin still has to remove
   *  OpenMasjidOS from the linked devices on the phone. */
  unlink: protectedProcedure.mutation(async () => {
    const { cleared } = await unlinkSignal();
    clearSignalIncident();
    return { cleared };
  }),

  /** One real message, to show it arrives. */
  test: protectedProcedure.input(z.object({ personId: z.string().min(1).max(60) })).mutation(async ({ input }) => {
    const person = getCommandPerson(input.personId);
    if (!person) throw new TRPCError({ code: 'NOT_FOUND', message: 'That person is not on your list any more.' });
    if (!person.signalId) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `${person.label} has not linked a Signal account yet.` });
    }
    if (!isSignalOn()) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Switch Signal on first.' });
    const r = await sendSignalMessage(person.signalId, 'Test message from OpenMasjidOS.');
    if (!r.ok) bad(NOT_SENT[r.error ?? ''] ?? "Signal wouldn't take the message. Please try again in a minute.");
    return { sent: true };
  }),

  /**
   * Forget Signal: the account, the gateway's key, everybody's Signal account and every
   * alert sent there. Setting Signal up again later must not quietly trust, or message,
   * whoever was linked today. The app goes last, with its data (the account's own keys),
   * because it is asked to forget the account first.
   */
  remove: protectedProcedure
    .input(z.object({ deleteGateway: z.boolean() }).default({ deleteGateway: true }))
    .mutation(async ({ input }) => {
      const { cleared } = await unlinkSignal();
      clearSignalConfig();
      clearChannelIdentities('signal');
      clearChatAlerts('signal');
      clearSignalIncident();
      reconcileSignal();
      let gatewayInstalled = (await getInstalled(SIGNAL_APP_ID)) !== null;
      if (gatewayInstalled && input.deleteGateway) {
        try {
          await removeApp(SIGNAL_APP_ID, true);
          gatewayInstalled = false;
        } catch (err) {
          throw appError(err, 'Your Signal settings were deleted, but the gateway app could not be removed');
        }
      }
      return { cleared, gatewayInstalled };
    }),
});

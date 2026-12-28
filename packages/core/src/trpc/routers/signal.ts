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
  cancelRegistration,
  finishRegistration,
  gatewayAddress,
  gatewayProblem,
  listAccounts,
  newSafetyNumber,
  pendingNumber,
  reconcileSignal,
  sendSignalMessage,
  setSignalName,
  setSignalPin,
  signalStatus,
  startRegistration,
  trustNewPhone,
  unregisterSignal,
  untrustedPeople,
} from '../../notify/signal-gateway';
import { clearChatAlerts } from '../../notify/alerts';
import { clearSignalIncident, signalIncident } from '../../system/signal-monitor';
import { getInstalled, removeApp, startApp } from '../../apps/manager';
import { SIGNAL_APP_ID } from '../../apps/managed';
import { UpdateBusyError } from '../../system/update-lock';
import { toDigits } from '../../util/phone';

const view = async () => ({
  ...getSignalConfigPublic(),
  status: signalStatus(),
  /** The number a code was asked for and has not been typed in for yet. */
  pendingNumber: pendingNumber(),
  /** Set once the account is known to be lost, until it works again. */
  incident: signalIncident(),
  /** People whose messages are refused until their new phone is trusted. */
  untrusted: untrustedPeople(),
  gatewayInstalled: (await getInstalled(SIGNAL_APP_ID)) !== null,
});

function bad(message: string): never {
  throw new TRPCError({ code: 'BAD_REQUEST', message });
}

/** The gateway module's errors are already plain words, with nothing secret in them. */
const orSay = <T>(work: Promise<T>): Promise<T> => work.catch((err) => bad((err as Error).message));

/** Somebody on the list, with the Signal account they linked. */
function linkedPerson(id: string): { label: string; signalId: string } {
  const person = getCommandPerson(id);
  if (!person) throw new TRPCError({ code: 'NOT_FOUND', message: 'That person is not on your list any more.' });
  const { label, signalId } = person;
  if (!signalId) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `${label} has not linked a Signal account yet.` });
  return { label, signalId };
}

const PERSON = z.object({ personId: z.string().min(1).max(60) });
const PIN = z.string().trim().regex(/^[\x21-\x7e]{4,20}$/, 'A PIN is 4 to 20 letters or digits, with no spaces.');
const NAME = z.string().trim().min(1, 'Type a name for people to see.').max(60, 'That name is too long.');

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
  if (typedUrl === '') return now.baseUrl ? { baseUrl: '', token: '', account: '', displayName: '', adopted: false } : {};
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
  // One that already holds exactly one account is ready to use. Otherwise a number is registered.
  const adopted = accounts.length === 1;
  return { baseUrl: url, token: key, account: adopted ? accounts[0]!.id : '', displayName: '', adopted };
}

const NOT_SENT: Record<string, string> = {
  'not-registered': 'Register a phone number first.',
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
      // A code that was asked for belongs to the gateway it was asked through.
      if (patch.baseUrl !== undefined) cancelRegistration();
      reconcileSignal();
      return view();
    }),

  /** Step 1: have Signal send a code to the number. */
  register: protectedProcedure
    .input(
      z.object({
        /** E.164, with or without its `+`. */
        number: z.string().max(40),
        captcha: z
          .string()
          .trim()
          .regex(/^signalcaptcha:\/\/[\x21-\x7e]{1,8000}$/, 'Paste the whole captcha link. It starts with signalcaptcha://'),
        voice: z.boolean(),
      }),
    )
    .mutation(async ({ input }) => {
      const digits = toDigits(input.number);
      if (!digits) bad('Type the whole phone number, with its country code.');
      const r = await orSay(startRegistration(`+${digits}`, input.captcha, input.voice));
      if (r.registered) clearSignalIncident();
      return r;
    }),

  /** Step 2: the code, the PIN and the name. */
  verify: protectedProcedure
    .input(
      z.object({
        code: z
          .string()
          .max(40)
          .transform((v) => v.replace(/[\s-]/g, ''))
          .refine((v) => /^[0-9]{6}$/.test(v), 'The code is six digits, like 123-456.'),
        pin: PIN,
        existingPin: z.string().trim().max(100).optional(),
        name: NAME,
      }),
    )
    .mutation(async ({ input }) => {
      const r = await orSay(finishRegistration(input));
      clearSignalIncident();
      return r;
    }),

  /** Back to step 1, for another number or another code. */
  cancelRegister: protectedProcedure.mutation(() => {
    cancelRegistration();
    return view();
  }),

  setName: protectedProcedure.input(z.object({ name: NAME })).mutation(async ({ input }) => {
    await orSay(setSignalName(input.name));
    return view();
  }),

  setPin: protectedProcedure.input(z.object({ pin: PIN })).mutation(async ({ input }) => {
    await orSay(setSignalPin(input.pin));
    return { ok: true };
  }),

  unregister: protectedProcedure.mutation(async () => {
    const { cleared } = await orSay(unregisterSignal());
    clearSignalIncident();
    return { cleared };
  }),

  /** One real message, to show it arrives. */
  test: protectedProcedure.input(PERSON).mutation(async ({ input }) => {
    const { signalId } = linkedPerson(input.personId);
    if (!isSignalOn()) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Switch Signal on first.' });
    const r = await sendSignalMessage(signalId, 'Test message from OpenMasjidOS.');
    if (!r.ok) bad(NOT_SENT[r.error ?? ''] ?? "Signal wouldn't take the message. Please try again in a minute.");
    return { sent: true };
  }),

  /** The safety number of somebody's new phone, for the admin to compare with them. */
  safetyNumber: protectedProcedure.input(PERSON).query(async ({ input }) => ({
    safetyNumber: await orSay(newSafetyNumber(linkedPerson(input.personId).signalId)),
  })),

  /** Accept somebody's new phone, once the admin has checked that it is theirs. */
  trustPerson: protectedProcedure
    // Null = the admin was told there was no number to compare.
    .input(PERSON.extend({ safetyNumber: z.string().max(100).nullable() }))
    .mutation(async ({ input }) => {
      await orSay(trustNewPhone(linkedPerson(input.personId).signalId, input.safetyNumber));
      return view();
    }),

  /**
   * Forget Signal: the account, the gateway's key, everybody's Signal account and every
   * alert sent there. Setting Signal up again later must not quietly trust, or message,
   * whoever was linked today. The app goes last, with its data (the account's own keys),
   * because it is asked to unregister the number first.
   */
  remove: protectedProcedure
    .input(z.object({ deleteGateway: z.boolean() }).default({ deleteGateway: true }))
    .mutation(async ({ input }) => {
      const { cleared } = await unregisterSignal({ force: true });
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

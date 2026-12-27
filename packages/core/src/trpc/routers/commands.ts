// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Admin commands from a chat app (Settings → Messaging → People): who may send them, which
 * accounts are theirs, and a per-scope × per-person grid — one list for WhatsApp, Discord
 * and Signal alike. Also WhatsApp's own on/off switch, which is older than the other two
 * (theirs are in discord.ts and signal.ts). Admin-only, like every other router here.
 *
 * The one rule worth stating: `setScope` refuses a grant for a scope that cannot
 * currently be granted, rather than storing one the reader would ignore — the same
 * discipline setAlertChannel follows. Availability is ALSO enforced on read in
 * commands/registry.ts, so a stale grant left in the file by a hand edit still
 * confers nothing.
 */
import { z } from 'zod';
import { router, protectedProcedure } from '../trpc';
import { TRPCError } from '@trpc/server';
import {
  addCommandPerson,
  areCommandsEnabled,
  getCommandPrefix,
  listCommandPeople,
  removeCommandPerson,
  setCommandPrefix,
  setCommandScope,
  setCommandsEnabled,
  setPersonIdentity,
} from '../../store/commands';
import { CHAT_CHANNELS, type ChatChannel } from '../../commands/channels';
import { cancelPairing, createPairing, openPairings } from '../../commands/pairing';
import { isGrantable, listGrants } from '../../commands/registry';
import { inboundStatus, observedEventShapes, reconcileWhatsAppInbound } from '../../notify/whatsapp-inbound';
import { gatewayTraffic } from '../../notify/whatsapp-gateway';
import { alertRecipient } from '../../notify/alerts';
import { isWhatsAppConfigured } from '../../store/whatsapp';
import { getAdminName, getAdminPhone } from '../../auth/store';

const phone = z
  .string()
  .trim()
  .min(6, 'Enter the whole number, with its country code.')
  .max(24, 'That number is too long.');
const label = z.string().trim().min(1, 'Give this person a name.').max(60, 'Keep the name under 60 characters.');
const personId = z.string().min(1).max(60);
const chatChannel = z.enum(CHAT_CHANNELS);
const scopeKey = z.string().min(1).max(80);

/** Its own switch outlives WhatsApp being switched off, so that turning it back on restores
 *  the setup. Until then no command or code sent there would ever be heard. */
const isOn = (channel: ChatChannel): boolean =>
  areCommandsEnabled(channel) && (channel !== 'whatsapp' || isWhatsAppConfigured());

/** Turn a store error ("that needs a country code") into a friendly 400. */
function bad(err: unknown): never {
  throw new TRPCError({ code: 'BAD_REQUEST', message: (err as Error).message });
}

export const commandsRouter = router({
  get: protectedProcedure.query(() => ({
    enabled: areCommandsEnabled(),
    /** What a command starts with, on every chat app. */
    prefix: getCommandPrefix(),
    /** Which chat apps take commands, and whether an alert sent there has anybody to go to.
     *  `enabled` above is WhatsApp's own switch. */
    channels: CHAT_CHANNELS.map((channel) => ({
      channel,
      enabled: isOn(channel),
      hasAlertPerson: alertRecipient(channel) !== null,
    })),
    people: listCommandPeople(),
    /** Codes waiting to be used, so a reloaded page still shows the one it made. */
    pairings: openPairings(Date.now()),
    grants: listGrants(),
    /** Offered as a one-click "add my number" — never granted automatically. That
     *  number was collected as an alert destination, not as an authenticator. */
    adminPhone: getAdminPhone(),
    adminName: getAdminName(),
  })),

  status: protectedProcedure.query(() => inboundStatus()),

  /**
   * Ask the GATEWAY what it has received from WhatsApp, and pair it with what WE
   * received from the gateway.
   *
   * The two numbers together are the whole diagnosis, and neither is enough alone:
   *   gateway heard nothing        → the engine is deaf; nothing on our side matters
   *   gateway heard it, we did not → the emit or our socket
   *   both heard it, none ran      → our gate dropped it, and `dropped` says why
   *
   * Read-only, and it reads counts and timestamps — never a message body.
   */
  probe: protectedProcedure.mutation(async () => ({
    gateway: await gatewayTraffic(),
    inbound: inboundStatus(),
    // The shapes of frames the filter discarded — key names only, never values. Purely
    // diagnostic: it is how we find out whether WhatsApp delivery receipts reach this
    // socket, since OpenWA documents neither its event names nor their payloads.
    shapes: observedEventShapes(),
  })),

  setEnabled: protectedProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(({ input }) => {
      setCommandsEnabled(input.enabled);
      return { ok: true };
    }),

  /** One prefix for WhatsApp, Discord and Signal. Anything held for an answer is let go:
   *  what it told people to type may no longer be right. */
  setPrefix: protectedProcedure.input(z.object({ prefix: z.string().max(12) })).mutation(({ input }) => {
    try {
      return { prefix: setCommandPrefix(input.prefix).prefix };
    } catch (err) {
      bad(err);
    }
  }),

  /** Grants nothing: scopes are given one at a time through setScope, which checks each.
   *  Adding a phone number already listed renames them and keeps their grants. With no
   *  phone number they are linked with a code instead. */
  addPerson: protectedProcedure
    .input(z.object({ phone: phone.nullish(), label }))
    .mutation(({ input }) => {
      try {
        return { people: addCommandPerson(input.phone ?? null, input.label) };
      } catch (err) {
        bad(err);
      }
    }),

  removePerson: protectedProcedure
    .input(z.object({ id: personId }))
    .mutation(({ input }) => {
      const people = removeCommandPerson(input.id);
      for (const channel of CHAT_CHANNELS) cancelPairing(channel, input.id);
      return { people };
    }),

  /** A one-time code this person sends from their own account, which links it to them. */
  pair: protectedProcedure
    .input(z.object({ id: personId, channel: chatChannel }))
    .mutation(({ input }) => {
      if (!isOn(input.channel)) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Switch that chat app on first.' });
      }
      if (!listCommandPeople().some((p) => p.id === input.id)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'That person is not on your list any more.' });
      }
      const pairing = createPairing(input.channel, input.id, Date.now());
      // WhatsApp only listens once somebody could be answered, and somebody now can.
      if (input.channel === 'whatsapp') reconcileWhatsAppInbound();
      return pairing;
    }),

  cancelPair: protectedProcedure
    .input(z.object({ id: personId, channel: chatChannel }))
    .mutation(({ input }) => {
      cancelPairing(input.channel, input.id);
      return { ok: true };
    }),

  /** Type an identity in by hand (a phone number, a Discord user ID), or unlink one. */
  setIdentity: protectedProcedure
    .input(z.object({ id: personId, channel: chatChannel, value: z.string().trim().max(80).nullable() }))
    .mutation(({ input }) => {
      try {
        setPersonIdentity(input.id, input.channel, input.value);
        // Settled by hand. A code still out there would let whoever has it replace this.
        cancelPairing(input.channel, input.id);
        return { people: listCommandPeople() };
      } catch (err) {
        bad(err);
      }
    }),

  setScope: protectedProcedure
    .input(z.object({ id: personId, scope: scopeKey, allowed: z.boolean() }))
    .mutation(({ input }) => {
      if (input.allowed && !isGrantable(input.scope)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'That app does not offer any chat commands.',
        });
      }
      try {
        return { people: setCommandScope(input.id, input.scope, input.allowed) };
      } catch (err) {
        bad(err);
      }
    }),
});

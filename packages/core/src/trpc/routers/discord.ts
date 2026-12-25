// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The masjid's Discord bot (Settings → Messaging → Discord). Admin-only. The bot's token is
 * a secret (config/discord.json, 0600) and is never returned: `get` says whether one is
 * set. Who may command the bot is the one list in commands.ts.
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure } from '../trpc';
import {
  clearDiscordConfig,
  getDiscordConfigPublic,
  isDiscordOn,
  MAX_ALLOWED_CHANNELS,
  saveDiscordConfig,
  type DiscordConfig,
} from '../../store/discord';
import { clearChannelIdentities, getCommandPerson } from '../../store/commands';
import { canonicalSenderId } from '../../commands/channels';
import {
  checkToken,
  cleanBotToken,
  discordStatus,
  inviteUrl,
  reconcileDiscord,
  sendDiscordDm,
} from '../../notify/discord-gateway';
import { clearChatAlerts } from '../../notify/alerts';

const view = () => {
  const config = getDiscordConfigPublic();
  return {
    ...config,
    status: discordStatus(),
    /** Adds the bot to a server. Known once a token has been checked. */
    inviteUrl: config.applicationId ? inviteUrl(config.applicationId) : null,
  };
};

const channelId = z
  .string()
  .trim()
  .refine((v) => canonicalSenderId('discord', v) !== null, {
    // Refused, not dropped: a list left empty by a typo would mean "any channel".
    message: 'A Discord channel ID is a long number, 17 to 20 digits. In Discord it is "Copy Channel ID".',
  });

const NOT_SENT: Record<string, string> = {
  'no-shared-server':
    'Discord would not deliver it. They need to be in a server your bot has been added to, with direct messages from that server allowed.',
  'bad-token': 'Discord no longer accepts the bot\'s token. Paste a new one first.',
  'rate-limited': 'Discord asked us to slow down. Please wait a minute and try again.',
  unreachable: "Couldn't reach Discord. Check the masjid's internet connection and try again.",
};

export const discordRouter = router({
  get: protectedProcedure.query(view),

  /** Everything is checked before anything is written, so a refused save changes nothing. */
  save: protectedProcedure
    .input(
      z.object({
        /** Blank = keep the stored one. */
        token: z.string().max(400, 'That is too long to be a bot token.').optional(),
        allowedChannels: z
          .array(channelId)
          .max(MAX_ALLOWED_CHANNELS, `You can list at most ${MAX_ALLOWED_CHANNELS} channels.`)
          .optional(),
        alertPersonId: z.string().max(60).nullable().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { token: pasted, ...patch }: { token?: string } & Partial<DiscordConfig> = input;
      if (input.alertPersonId && !getCommandPerson(input.alertPersonId)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'That person is not on your list any more.' });
      }
      if (pasted?.trim()) {
        const token = cleanBotToken(pasted);
        if (!token) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message:
              'That is not a bot token. In the Discord Developer Portal, open your app, choose Bot, press Reset Token, and paste what it shows you.',
          });
        }
        const checked = await checkToken(token);
        if (!checked.ok) throw new TRPCError({ code: 'BAD_REQUEST', message: checked.message });
        Object.assign(patch, { token, applicationId: checked.applicationId, botName: checked.botName });
      }
      saveDiscordConfig(patch);
      reconcileDiscord();
      return view();
    }),

  setEnabled: protectedProcedure.input(z.object({ enabled: z.boolean() })).mutation(({ input }) => {
    if (input.enabled && !getDiscordConfigPublic().tokenSet) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "Paste your bot's token first." });
    }
    saveDiscordConfig({ enabled: input.enabled });
    reconcileDiscord();
    return view();
  }),

  /** One real message, to show it arrives. */
  test: protectedProcedure.input(z.object({ personId: z.string().min(1).max(60) })).mutation(async ({ input }) => {
    const person = getCommandPerson(input.personId);
    if (!person) throw new TRPCError({ code: 'NOT_FOUND', message: 'That person is not on your list any more.' });
    if (!person.discordId) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `${person.label} has not linked a Discord account yet.`,
      });
    }
    if (!isDiscordOn()) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Switch Discord on first.' });
    const r = await sendDiscordDm(person.discordId, 'Test message from OpenMasjidOS.');
    if (!r.ok) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: NOT_SENT[r.error ?? ''] ?? "Discord wouldn't take the message. Please try again in a minute.",
      });
    }
    return { sent: true };
  }),

  /** Forget the bot, everybody's Discord account and every alert sent there. Setting Discord
   *  up again later must not quietly trust, or message, whoever was linked today. */
  remove: protectedProcedure.mutation(() => {
    clearDiscordConfig();
    clearChannelIdentities('discord');
    clearChatAlerts('discord');
    reconcileDiscord();
    return view();
  }),
});

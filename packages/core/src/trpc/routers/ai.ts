// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The local assistant (Settings → Messaging → AI assistant): what this machine can run,
 * fetching it, switching it on, and trying a sentence out. Trying one says what it was read
 * as and stops there: nothing in this file can run a command.
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, protectedProcedure } from '../trpc';
import { cancelSetUp, removeAssistant, setUpProgress, startSetUp } from '../../ai/download';
import { enginePresent, engineState, stopAssistant, unavailableReason } from '../../ai/engine';
import { AssistantError } from '../../ai/errors';
import { modelDiskBytes, modelDownloadBytes, modelFit, readHardware, recommendModel, voiceSupported } from '../../ai/hardware';
import { interpret } from '../../ai/interpret';
import { hasModel, MODEL_FILES, plainEnglishOn, voiceNotesOn, type ModelId } from '../../ai/models';
import { listNamespaces } from '../../commands/registry';
import { log } from '../../logger';
import { getAssistantConfig, LLM_IDS, saveAssistantConfig } from '../../store/assistant';

const model = z.enum(LLM_IDS);

/** An AssistantError is written for a person; anything else is not. */
function refuse(err: unknown): never {
  if (err instanceof AssistantError) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: err.message });
  log.error(`Assistant: ${(err as Error).name} in Settings.`);
  throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: "That didn't work just now. Please try again in a moment." });
}

/** Refuse to switch on what is not on this machine: its model, or the engine that runs it. */
async function mustHave(id: ModelId, message: string): Promise<void> {
  if (!hasModel(id) || (await enginePresent(MODEL_FILES[id].engine)) === false) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message });
  }
}

/** Optional, and heavy for a small server: nothing is fetched and it is never switched on until
 *  the admin has read that and said yes. Held here as well as by the dialog in Settings. */
const accepted = z.literal(true).optional();
function mustAccept(said: true | undefined): void {
  if (said) return;
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'Please read what the assistant needs from this machine, and accept it, first. Nothing was changed.',
  });
}

export const aiRouter = router({
  status: protectedProcedure.query(async () => {
    const [hardware, unavailable, llm, whisper] = await Promise.all([
      readHardware(),
      unavailableReason(),
      enginePresent('llm'),
      enginePresent('whisper'),
    ]);
    const engine = engineState();
    const present = { llm, whisper };
    const config = getAssistantConfig();
    /** The other language model is not in memory because this one is. */
    const loaded = (id: ModelId) => engine[MODEL_FILES[id].engine] === 'running' && (id === 'whisper-small' || id === config.model);
    return {
      config,
      /** Why it cannot work on this machine at all, or null. */
      unavailable,
      hardware,
      voiceSupported: voiceSupported(),
      recommended: recommendModel(hardware.totalRam),
      models: Object.values(MODEL_FILES).map((m) => ({
        id: m.id,
        engine: m.engine,
        name: m.name,
        licence: m.licence,
        ramBytes: m.ramBytes,
        diskBytes: modelDiskBytes(m.id),
        /** What "Set up" would still fetch. 0 when it is all here. */
        downloadBytes: modelDownloadBytes(m.id, present[m.engine] !== false),
        downloaded: hasModel(m.id),
        /** The model and the engine that runs it. */
        ready: hasModel(m.id) && present[m.engine] !== false,
        ...modelFit(m.id, hardware, loaded(m.id)),
      })),
      /** Is there anything for "Remove" to remove? An engine arrives before its model. */
      anythingHere: llm === true || whisper === true || Object.values(MODEL_FILES).some((m) => hasModel(m.id)),
      setUp: setUpProgress(),
      engine,
      plainEnglishOn: plainEnglishOn(),
      voiceNotesOn: voiceNotesOn(),
    };
  }),

  /** Starts the downloads and returns; `status().setUp` says how they go. */
  setUp: protectedProcedure.input(z.object({ model, voice: z.boolean(), accepted })).mutation(async ({ input }) => {
    mustAccept(input.accepted);
    await startSetUp(input.model, input.voice).catch(refuse);
    return setUpProgress();
  }),

  cancelSetUp: protectedProcedure.mutation(async () => {
    await cancelSetUp();
    return setUpProgress();
  }),

  save: protectedProcedure
    .input(
      z.object({
        enabled: z.boolean().optional(),
        model: model.optional(),
        voice: z.boolean().optional(),
        confirmReadOnly: z.boolean().optional(),
        accepted,
      }),
    )
    .mutation(async ({ input: { accepted: said, ...input } }) => {
      const before = getAssistantConfig();
      const next = { ...before, ...input };
      if (next.enabled && !before.enabled) mustAccept(said);
      if (next.enabled && (input.enabled || input.model)) {
        await mustHave(next.model, 'Please set the assistant up first, so its model is on this machine.');
      }
      if (input.voice) {
        await mustHave('whisper-small', 'Please set up voice notes first, so their model is on this machine.');
      }
      saveAssistantConfig(input);
      // The next message starts whatever is wanted now.
      if (next.enabled !== before.enabled || next.model !== before.model || next.voice !== before.voice) {
        await stopAssistant();
      }
      return getAssistantConfig();
    }),

  /** Off, and everything it brought is gone from this machine. */
  remove: protectedProcedure.mutation(async () => {
    await removeAssistant().catch(refuse);
    return { ok: true as const };
  }),

  tryIt: protectedProcedure
    .input(z.object({ text: z.string().trim().min(1, 'Type something to try.').max(512, 'Please keep it shorter than that.') }))
    .mutation(({ input }) => interpret(input.text, listNamespaces()).catch(refuse)),
});

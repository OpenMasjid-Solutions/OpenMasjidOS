// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The local assistant's settings (Settings → Messaging → AI assistant): whether plain
 * English and voice notes are understood, and which model does it. Everything is off
 * until the admin switches it on. Nothing here is a secret, and nothing here grants
 * anything: what a person may do is store/commands.ts, whatever they say it in.
 */
import path from 'node:path';
import { CONFIG_DIR } from '../config';
import { readJson, writeJson } from '../util/json-store';

/** The language models on offer. Sizes, sources and checksums are in ai/models.ts. */
export const LLM_IDS = ['qwen3-1.7b', 'qwen3-4b'] as const;
export type LlmId = (typeof LLM_IDS)[number];

export interface AssistantConfig {
  /** Understand messages written in plain English. */
  enabled: boolean;
  model: LlmId;
  /** Understand voice notes too. Does nothing on its own: it needs `enabled`. */
  voice: boolean;
  /** Also ask before running something that only looks (stats, the app list). */
  confirmReadOnly: boolean;
}

const ASSISTANT_PATH = path.join(CONFIG_DIR, 'assistant.json');

function withDefaults(c: Partial<AssistantConfig> | undefined): AssistantConfig {
  return {
    enabled: c?.enabled === true,
    model: LLM_IDS.find((id) => id === c?.model) ?? LLM_IDS[0],
    voice: c?.voice === true,
    confirmReadOnly: c?.confirmReadOnly === true,
  };
}

const load = () => withDefaults(readJson<{ assistant?: Partial<AssistantConfig> }>(ASSISTANT_PATH, {}).assistant);
let cache = load();

/** Re-read from disk — for a restore, which replaces it under this process. */
export function reloadAssistantConfig(): void {
  cache = load();
}

export function getAssistantConfig(): AssistantConfig {
  return cache;
}

/** Write first, then believe it. */
export function saveAssistantConfig(patch: Partial<AssistantConfig>): void {
  const next = withDefaults({ ...cache, ...patch });
  writeJson(ASSISTANT_PATH, { assistant: next });
  cache = next;
}

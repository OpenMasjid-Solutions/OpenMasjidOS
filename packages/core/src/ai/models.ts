// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The model files the assistant can use: what they are, what they cost, and whether they
 * are on this machine.
 *
 * Pinned to one commit and checked against a SHA-256 after download (ai/download.ts), so
 * what runs is what was reviewed. Kept in DATA_DIR/ai, outside `config/` and `apps/`, so a
 * backup never carries gigabytes that can be downloaded again.
 *
 * Every licence here allows a masjid to use it: Qwen3 is Apache-2.0, Whisper is MIT. NOT
 * Qwen2.5-3B, which looks like the natural middle size but is licensed for research and
 * evaluation only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';
import { getAssistantConfig, type LlmId } from '../store/assistant';

export const AI_DIR = path.join(DATA_DIR, 'ai');
export const MODELS_DIR = path.join(AI_DIR, 'models');

export type ModelId = LlmId | 'whisper-small';

export interface ModelFile {
  id: ModelId;
  name: string;
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  licence: string;
  /** Memory while it is loaded, for the warning before a download and the check before a job. */
  ramBytes: number;
}

const MB = 1024 ** 2;

export const MODEL_FILES: Record<ModelId, ModelFile> = {
  'qwen3-1.7b': {
    id: 'qwen3-1.7b',
    name: 'Qwen3 1.7B (Q4_K_M)',
    file: 'Qwen3-1.7B-Q4_K_M.gguf',
    url: 'https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/resolve/daeb8e2d528a760970442092f6bf1e55c3b659eb/Qwen3-1.7B-Q4_K_M.gguf',
    bytes: 1_282_439_264,
    sha256: 'd2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5',
    licence: 'Apache-2.0',
    // The file, its working memory for a 4096-token context, and the server itself.
    ramBytes: 1900 * MB,
  },
  'qwen3-4b': {
    id: 'qwen3-4b',
    name: 'Qwen3 4B (Q4_K_M)',
    file: 'Qwen3-4B-Q4_K_M.gguf',
    url: 'https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/bc640142c66e1fdd12af0bd68f40445458f3869b/Qwen3-4B-Q4_K_M.gguf',
    bytes: 2_497_280_256,
    sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
    licence: 'Apache-2.0',
    ramBytes: 3400 * MB,
  },
  'whisper-small': {
    id: 'whisper-small',
    name: 'Whisper small (all languages)',
    file: 'ggml-small.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.bin',
    bytes: 487_601_967,
    sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
    licence: 'MIT',
    // whisper.cpp's own figure for `small` is ~852 MB.
    ramBytes: 1000 * MB,
  },
};

export function modelPath(id: ModelId): string {
  return path.join(MODELS_DIR, MODEL_FILES[id].file);
}

/** Is this model here, whole? The checksum was verified before the file got this name, so
 *  the size is enough for a question asked on every message. */
export function hasModel(id: ModelId): boolean {
  try {
    return fs.statSync(modelPath(id)).size === MODEL_FILES[id].bytes;
  } catch {
    return false;
  }
}

/** May a listed person write in plain English? Off, or without its model here (a restore
 *  onto another machine), the answer is no and the `!` rule stands exactly as before. */
export function plainEnglishOn(): boolean {
  const cfg = getAssistantConfig();
  return cfg.enabled && hasModel(cfg.model);
}

/** May a listed person send a voice note? */
export function voiceNotesOn(): boolean {
  return getAssistantConfig().voice && plainEnglishOn() && hasModel('whisper-small');
}

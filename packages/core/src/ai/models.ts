// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The model files the assistant can use, and the engines that run them: what they are, what
 * they cost, and whether the files are on this machine.
 *
 * Pinned to one commit and checked against a SHA-256 after download (ai/download.ts), so
 * what runs is what was reviewed; the engine images are pinned by digest for the same
 * reason. Kept outside `config/` and `apps/`, so a backup never carries gigabytes that can be
 * downloaded again, and under a name no masjid would give a folder of its own, because Remove
 * deletes it whole.
 *
 * Every licence here allows a masjid to use it: Qwen3 is Apache-2.0, Whisper is MIT. NOT
 * Qwen2.5-3B, which looks like the natural middle size but is licensed for research and
 * evaluation only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';
import { getAssistantConfig, type LlmId } from '../store/assistant';
import type { EngineKind } from './engine';

export const AI_DIR = path.join(DATA_DIR, '.assistant');
export const MODELS_DIR = path.join(AI_DIR, 'models');

export type ModelId = LlmId | 'whisper-small';

export interface ModelFile {
  id: ModelId;
  /** Which engine runs it. */
  engine: EngineKind;
  name: string;
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  licence: string;
  /** Memory while it is loaded: the warning before a download, the check before a job, and
   *  the most its container may use. Too low and it is killed part-way, so these round up. */
  ramBytes: number;
}

const MB = 1024 ** 2;

export const MODEL_FILES: Record<ModelId, ModelFile> = {
  'qwen3-1.7b': {
    id: 'qwen3-1.7b',
    engine: 'llm',
    name: 'Qwen3 1.7B (Q4_K_M)',
    file: 'Qwen3-1.7B-Q4_K_M.gguf',
    url: 'https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/resolve/daeb8e2d528a760970442092f6bf1e55c3b659eb/Qwen3-1.7B-Q4_K_M.gguf',
    bytes: 1_282_439_264,
    sha256: 'd2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5',
    licence: 'Apache-2.0',
    // Measured at 1795 MB: the file (1223 MB), its memory of a 4096-token conversation
    // (448 MB: 28 layers), and the server's own.
    ramBytes: 2200 * MB,
  },
  'qwen3-4b': {
    id: 'qwen3-4b',
    engine: 'llm',
    name: 'Qwen3 4B (Q4_K_M)',
    file: 'Qwen3-4B-Q4_K_M.gguf',
    url: 'https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/bc640142c66e1fdd12af0bd68f40445458f3869b/Qwen3-4B-Q4_K_M.gguf',
    bytes: 2_497_280_256,
    sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
    licence: 'Apache-2.0',
    // Measured at 3075 MB: the file (2382 MB), its memory of a conversation (576 MB: 36
    // layers), and the server's own.
    ramBytes: 3500 * MB,
  },
  'whisper-small': {
    id: 'whisper-small',
    engine: 'whisper',
    name: 'Whisper small (all languages)',
    file: 'ggml-small.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.bin',
    bytes: 487_601_967,
    sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
    licence: 'MIT',
    // Measured at 730 MB with a minute of speech; whisper.cpp's own figure is ~852 MB.
    ramBytes: 1100 * MB,
  },
};

export interface EngineImage {
  /** By digest, never by tag: whisper.cpp's tags are published again over the same name. */
  ref: string;
  downloadBytes: number;
  /** On disk: unpacked, plus the download itself, which newer Docker keeps as well. */
  diskBytes: number;
}

// llama.cpp server-b13709: one index for both processors.
const LLAMA: EngineImage = {
  ref: 'ghcr.io/ggml-org/llama.cpp@sha256:0bdbfe8a95b3dfb83830697b688eaf14dbd2ca890eab3eb88626d7d42e28d1e9',
  downloadBytes: 316_344_112,
  diskBytes: 1250 * MB,
};

const ENGINE_IMAGES: Partial<Record<string, Record<EngineKind, EngineImage>>> = {
  // whisper.cpp v1.9.6 (commit 96ec4d98) publishes one image for each processor.
  x64: {
    llm: LLAMA,
    whisper: {
      ref: 'ghcr.io/ggml-org/whisper.cpp@sha256:4dfb768b5c2bbdffb327ef4cd9cb49e7e93e15762309c0fdc57c8bf387401deb',
      downloadBytes: 506_058_786,
      diskBytes: 1650 * MB,
    },
  },
  arm64: {
    llm: LLAMA,
    whisper: {
      ref: 'ghcr.io/ggml-org/whisper.cpp@sha256:8f1d6016b751d506e98bd5369ca2fbeff77c16789f9827d4228a52ce5316a9bf',
      downloadBytes: 480_595_267,
      diskBytes: 1650 * MB,
    },
  },
};

/** The image that runs this kind of model here, or null on a processor neither is built for. */
export function engineImage(kind: EngineKind, arch: string = process.arch): EngineImage | null {
  return ENGINE_IMAGES[arch]?.[kind] ?? null;
}

export function modelPath(id: ModelId): string {
  return path.join(MODELS_DIR, MODEL_FILES[id].file);
}

/** Where a model is while it is still arriving. Never the name anything would run. */
export function partPath(id: ModelId): string {
  return `${modelPath(id)}.part`;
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

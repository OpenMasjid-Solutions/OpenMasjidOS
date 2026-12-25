// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What this machine can spare for the assistant, and which model suits it.
 *
 * Memory comes from the stats collector and not `os.totalmem()`, which inside a Proxmox
 * container reports the whole host's.
 */
import fs from 'node:fs';
import { DATA_DIR } from '../config';
import { collectStats } from '../stats/collector';
import type { LlmId } from '../store/assistant';
import { engineImage, hasModel, MODEL_FILES, type ModelId } from './models';

const GB = 1024 ** 3;

/** Memory always left free for everything else on the box. */
export const RAM_RESERVE = 1 * GB;
/** Disk always left free after a download. */
export const DISK_RESERVE = 2 * GB;

/** What a "6 GB" and a "12 GB" machine report, less what the firmware keeps for itself. */
const SMALLEST_RAM = 5.5 * GB;
const ROOMY_RAM = 11.5 * GB;

export interface Hardware {
  totalRam: number;
  freeRam: number;
  /** Null when the disk would not say. */
  freeDisk: number | null;
  cpuThreads: number;
  arch: string;
}

/** `now` ahead of the clock asks for figures newer than the ones shared between callers. */
export async function readHardware(now?: number): Promise<Hardware> {
  const s = await collectStats(now);
  return {
    totalRam: s.memTotal,
    // With the cache given back: loading a model twice would otherwise make it look too big.
    freeRam: Math.max(0, Math.min(s.memTotal, s.memTotal - s.memUsed + s.memCacheCounted)),
    freeDisk: freeDisk(),
    cpuThreads: s.cpuCores,
    arch: process.arch,
  };
}

function freeDisk(): number | null {
  try {
    const st = fs.statfsSync(DATA_DIR);
    return st.bsize * st.bavail;
  } catch {
    return null;
  }
}

/** The published Whisper image is built for processors with AVX2, and dies on the spot on
 *  one without: an older Celeron, say. The language engine picks what the processor has. */
export function voiceSupported(cpuinfo = '/proc/cpuinfo'): boolean {
  if (process.arch !== 'x64') return true;
  try {
    return /^flags\s*:.*\bavx2\b/m.test(fs.readFileSync(cpuinfo, 'utf8'));
  } catch {
    return true; // could not look, which is not "no"
  }
}

export interface Recommendation {
  id: LlmId | null;
  reason: string;
}

export function recommendModel(totalRam: number): Recommendation {
  if (totalRam < SMALLEST_RAM) {
    return {
      id: null,
      reason: "This machine doesn't have enough memory to run the assistant beside your apps. It needs 6 GB or more.",
    };
  }
  return totalRam < ROOMY_RAM
    ? { id: 'qwen3-1.7b', reason: 'The smaller model, so your apps keep the memory they need.' }
    : { id: 'qwen3-4b', reason: 'This machine has room for the larger model. It understands more but is slower: on a small mini PC the first answer can take a couple of minutes.' };
}

export interface ModelFit {
  /** Would it start right now, with what everything else is using? */
  fitsNow: boolean;
  /** One plain sentence for the person choosing, or null when there is nothing to say. */
  warning: string | null;
}

/** `inUse`: its engine is running, so its memory is already taken and it plainly fits. */
export function modelFit(id: ModelId, hw: Hardware, inUse: boolean): ModelFit {
  const model = MODEL_FILES[id];
  const need = model.ramBytes + RAM_RESERVE;
  const fitsNow = inUse || hw.freeRam >= need;
  let warning: string | null = null;
  if (model.engine === 'whisper' && !voiceSupported()) {
    warning = "This machine's processor is too old for voice notes. Plain English still works.";
  } else if (hw.totalRam < need + 2 * GB) {
    warning = "This machine doesn't have enough memory for this one.";
  } else if (!fitsNow) {
    warning = `This needs about ${gb(need)} of free memory and only ${gb(hw.freeRam)} is free right now, so it may not start while your apps are busy.`;
  }
  return { fitsNow, warning };
}

/** Disk this model and its engine take once they are here. */
export function modelDiskBytes(id: ModelId): number {
  return MODEL_FILES[id].bytes + (engineImage(MODEL_FILES[id].engine)?.diskBytes ?? 0);
}

/** What `setUp` would still have to download for this model. */
export function modelDownloadBytes(id: ModelId, enginePresent: boolean): number {
  const model = MODEL_FILES[id];
  return (hasModel(id) ? 0 : model.bytes) + (enginePresent ? 0 : (engineImage(model.engine)?.downloadBytes ?? 0));
}

/** 3435973837 → "3.2 GB". */
export function gb(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

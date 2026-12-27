// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Settings → AI assistant → Set up: fetch the models and the engines that run them.
 *
 * Nothing here happens until the admin asks, and nothing is used until it is whole: a model
 * arrives under another name, is measured and checksummed as it comes, and gets its real
 * name only when both match what was reviewed (ai/models.ts). Both are fetched in the same
 * step, so the first message is never a surprise download.
 *
 * Never logged: an address. Hugging Face hands the download to its CDN with a signed one.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { docker } from '../docker/client';
import { log } from '../logger';
import { getAssistantConfig, saveAssistantConfig, type LlmId } from '../store/assistant';
import { enginePresent, removeEngines, unavailableReason, updateInTheWay, type EngineKind } from './engine';
import { AssistantError } from './errors';
import { DISK_RESERVE, gb, readHardware, voiceSupported } from './hardware';
import { AI_DIR, engineImage, hasModel, MODEL_FILES, modelPath, partPath, type ModelFile, type ModelId } from './models';

const MAX_REDIRECTS = 5;
/** How long nothing may arrive before a download is given up on. Docker is quiet for longer
 *  while it unpacks an image on a slow card. */
const TIMING = { model: 60_000, engine: 10 * 60_000 };
export const __timingForTests = TIMING;
/** Written through to the disk this often. Left to pile up in memory, gigabytes land at once
 *  and every other write on the box waits for them: a payment, a camera's recording. */
const SYNC_EVERY = 64 * 1024 ** 2;

export interface SetUpProgress {
  state: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  /** What is being fetched now. */
  id: ModelId | 'llm-engine' | 'whisper-engine' | null;
  receivedBytes: number;
  totalBytes: number;
  /** For the person watching. Empty when idle. */
  message: string;
}

const IDLE: SetUpProgress = { state: 'idle', id: null, receivedBytes: 0, totalBytes: 0, message: '' };
let progress = IDLE;
let run: { ac: AbortController; done: Promise<void> } | null = null;

export function setUpProgress(): SetUpProgress {
  return progress;
}

const OFFLINE = (why: string) =>
  new AssistantError(why, "The download didn't finish. Please check the internet connection and try again.");
const DAMAGED = (why: string) =>
  new AssistantError(why, "What arrived wasn't the file we expected, so it was thrown away. Please try again.");

/** `signal`, or nothing heard for `ms`. Call `heard` whenever something arrives. */
function orStalled(signal: AbortSignal, ms: number) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(OFFLINE('stalled')), ms);
  timer.unref?.();
  return {
    signal: AbortSignal.any([signal, ac.signal]),
    heard: () => void timer.refresh(),
    done: () => clearTimeout(timer),
  };
}

/** Asked on every piece that arrives, so a restore is never short of the disk this is filling. */
function throwIfInTheWay(signal: AbortSignal): void {
  signal.throwIfAborted();
  const busy = updateInTheWay();
  if (busy) throw busy;
}

// ── one model ────────────────────────────────────────────────────────────────────

/** Hugging Face and its CDN, whose exact host depends on where the masjid is. */
function allowed(url: URL): boolean {
  return url.protocol === 'https:' && url.port === '' && /(?:^|\.)(?:huggingface\.co|hf\.co)$/.test(url.hostname);
}

/** By hand, because each step has to be checked before it is taken. */
async function open(address: string, signal: AbortSignal): Promise<Response> {
  let url = new URL(address);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!allowed(url)) throw DAMAGED('foreign-host');
    // The bytes as they are stored: a compressed reply would not be the pinned size.
    const res = await fetch(url, { redirect: 'manual', signal, headers: { 'accept-encoding': 'identity' } });
    if (res.status === 200 && res.body) return res;
    await res.body?.cancel();
    const to = res.headers.get('location');
    if (res.status < 300 || res.status > 399 || !to) throw OFFLINE(`status-${res.status}`);
    url = new URL(to, url);
  }
  throw OFFLINE('too-many-redirects');
}

/** Fetch one model into place, or leave nothing behind. */
export async function downloadModel(
  model: ModelFile,
  signal: AbortSignal,
  onBytes: (received: number) => void,
): Promise<void> {
  const part = partPath(model.id);
  const wire = orStalled(signal, TIMING.model);
  let file: fs.promises.FileHandle | null = null;
  try {
    fs.mkdirSync(path.dirname(part), { recursive: true, mode: 0o700 });
    const res = await open(model.url, wire.signal);
    const declared = res.headers.get('content-length');
    if (declared !== null && Number(declared) !== model.bytes) {
      await res.body?.cancel();
      throw DAMAGED('wrong-size');
    }

    file = await fs.promises.open(part, 'w', 0o600);
    const hash = createHash('sha256');
    let received = 0;
    let synced = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      throwIfInTheWay(wire.signal);
      received += chunk.length;
      if (received > model.bytes) throw DAMAGED('too-long');
      hash.update(chunk);
      await file.writeFile(chunk);
      if (received - synced >= SYNC_EVERY) {
        await file.datasync();
        synced = received;
      }
      wire.heard();
      onBytes(received);
    }
    if (received !== model.bytes) throw DAMAGED('too-short');
    if (hash.digest('hex') !== model.sha256) throw DAMAGED('wrong-checksum');
    // Readable by the engine, which does not run as root. The folders stay closed.
    await file.chmod(0o644);
    await file.sync();
    await file.close();
    file = null;
    fs.renameSync(part, modelPath(model.id));
  } catch (err) {
    await file?.close().catch(() => {});
    fs.rmSync(part, { force: true });
    throw wire.signal.aborted ? wire.signal.reason : err;
  } finally {
    wire.done();
  }
}

// ── one engine ───────────────────────────────────────────────────────────────────

/** Fetch an engine's image. Docker checks it against the digest in its name. */
async function pullEngine(kind: EngineKind, signal: AbortSignal, onBytes: (received: number) => void): Promise<void> {
  const image = engineImage(kind);
  if (!image) throw OFFLINE('no-image');
  const wire = orStalled(signal, TIMING.engine);
  /** Bytes so far, by layer: they arrive side by side. */
  const layers = new Map<string, number>();
  let partLine = '';
  try {
    for await (const chunk of await docker.pull(image.ref, { abortSignal: wire.signal })) {
      throwIfInTheWay(wire.signal);
      wire.heard();
      const lines = (partLine + String(chunk)).split('\n');
      partLine = lines.pop() ?? '';
      for (const text of lines.filter((l) => l.trim())) {
        const e = JSON.parse(text) as { id?: string; status?: string; error?: string; progressDetail?: { current?: number } };
        // Docker's own disk, which need not be the one that was measured.
        if (/no space left/i.test(e.error ?? '')) throw Object.assign(new Error('docker-disk-full'), { code: 'ENOSPC' });
        if (e.error) throw OFFLINE('refused-by-registry');
        if (e.status === 'Downloading' && e.id) {
          layers.set(e.id, e.progressDetail?.current ?? 0);
          onBytes(Math.min(image.downloadBytes, [...layers.values()].reduce((a, b) => a + b, 0)));
        }
      }
    }
  } catch (err) {
    throw wire.signal.aborted ? wire.signal.reason : err;
  } finally {
    wire.done();
  }
  // The stream ends the same way whether or not the image arrived.
  if ((await enginePresent(kind)) !== true) throw OFFLINE('image-missing');
}

// ── the whole step ───────────────────────────────────────────────────────────────

interface Step {
  id: NonNullable<SetUpProgress['id']>;
  what: string;
  totalBytes: number;
  diskBytes: number;
  fetch: (signal: AbortSignal, onBytes: (received: number) => void) => Promise<void>;
}

/** What is still missing for this choice. */
async function missing(ids: ModelId[]): Promise<Step[]> {
  const steps: Step[] = [];
  for (const id of ids) {
    const model = MODEL_FILES[id];
    const kind = model.engine;
    const image = engineImage(kind);
    if (image && !(await enginePresent(kind))) {
      steps.push({
        id: `${kind}-engine`,
        what: kind === 'llm' ? 'the program that runs the model' : 'the program that listens to voice notes',
        totalBytes: image.downloadBytes,
        diskBytes: image.diskBytes,
        fetch: (signal, onBytes) => pullEngine(kind, signal, onBytes),
      });
    }
    if (!hasModel(id)) {
      steps.push({
        id,
        what: model.name,
        totalBytes: model.bytes,
        diskBytes: model.bytes,
        fetch: (signal, onBytes) => downloadModel(model, signal, onBytes),
      });
    }
  }
  return steps;
}

/**
 * Start fetching what this choice needs, and return: `setUpProgress` says how it goes.
 * Throws, with nothing started, when it cannot be done here.
 */
export async function startSetUp(model: LlmId, voice: boolean): Promise<void> {
  if (run) throw new AssistantError('busy', 'A download is already running. Please wait for it to finish, or cancel it first.');
  const busy = updateInTheWay();
  if (busy) throw busy;
  if (voice && !voiceSupported()) {
    throw new AssistantError('unsupported', "This machine's processor is too old for voice notes. You can still set up plain English on its own.");
  }
  // Taken before the first wait, so a second press cannot start a second download.
  const mine = { ac: new AbortController(), done: Promise.resolve() };
  run = mine;
  try {
    const why = await unavailableReason();
    if (why) throw new AssistantError('unavailable', why);
    const steps = await missing(voice ? [model, 'whisper-small'] : [model]);
    const need = steps.reduce((sum, s) => sum + s.diskBytes, 0) + DISK_RESERVE;
    const { freeDisk } = await readHardware();
    if (steps.length > 0 && freeDisk !== null && freeDisk < need) {
      throw new AssistantError(
        'disk-full',
        `This needs ${gb(need)} of free storage, which is more than this machine has. Please free up some space and try again.`,
      );
    }
    mine.done = fetchAll(steps, { model, voice }, mine.ac.signal).finally(() => {
      run = null;
    });
  } catch (err) {
    run = null;
    throw err;
  }
}

async function fetchAll(steps: Step[], chosen: { model: LlmId; voice: boolean }, signal: AbortSignal): Promise<void> {
  try {
    for (const [i, step] of steps.entries()) {
      signal.throwIfAborted();
      const message = `Downloading ${step.what} (${i + 1} of ${steps.length})…`;
      const report = (receivedBytes: number) => {
        progress = { state: 'running', id: step.id, receivedBytes, totalBytes: step.totalBytes, message };
      };
      report(0);
      await step.fetch(signal, report);
      log.info(`Assistant: ${step.id} downloaded.`);
    }
    // What was just set up is what its switch turns on. One already in use keeps its model until
    // the admin picks the new one.
    if (!getAssistantConfig().enabled) saveAssistantConfig(chosen);
    progress = { ...IDLE, state: 'done', message: 'Everything is here. You can switch the assistant on.' };
  } catch (err) {
    const why = signal.aborted ? signal.reason : err;
    progress = { ...IDLE, ...explain(why) };
    log.warn(`Assistant: the set-up stopped (${codeOf(why)}).`);
  }
}

function explain(err: unknown): Pick<SetUpProgress, 'state' | 'message'> {
  if (err instanceof AssistantError) return { state: err.code === 'cancelled' ? 'cancelled' : 'failed', message: err.message };
  if (codeOf(err) === 'ENOSPC') {
    return { state: 'failed', message: 'This machine ran out of storage part-way. Please free up some space and try again.' };
  }
  return { state: 'failed', message: OFFLINE('').message };
}

/** The kind of failure and nothing else: a message could quote the signed address. */
function codeOf(err: unknown): string {
  const { code, name, cause } = err as { code?: unknown; name?: string; cause?: { code?: unknown } };
  return String(code ?? cause?.code ?? name ?? 'unknown');
}

/** Stop the download, and say so. Resolves once nothing half-arrived is left; an engine that
 *  is already whole stays, and `removeAssistant` takes it. */
export async function cancelSetUp(): Promise<void> {
  const mine = run;
  mine?.ac.abort(new AssistantError('cancelled', 'Cancelled. The part that was still arriving was thrown away.'));
  await mine?.done;
}

/**
 * Switch the assistant off and take everything it brought off this machine. The models go
 * first and the setting is written last: this may be how somebody is freeing a full disk, on
 * which not even a setting can be saved. Without its model nothing can start meanwhile.
 */
export async function removeAssistant(): Promise<void> {
  await cancelSetUp();
  fs.rmSync(AI_DIR, { recursive: true, force: true });
  await removeEngines();
  saveAssistantConfig({ enabled: false, voice: false });
  progress = IDLE;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The local engines behind the assistant: a language model (llama.cpp) and speech-to-text
 * (whisper.cpp), each a container of its own.
 *
 * THE PROMISE THIS FILE KEEPS: the Display's cameras and the Kiosk's card payments come
 * first. An engine runs only while there is something to answer and for a few minutes after,
 * one job at a time, on at most two cores that give way to everything else, inside a memory
 * limit it cannot swap its way past, and it is not started at all when the machine is short.
 * Off or idle, both containers are stopped: no memory, no processor.
 *
 * Nothing can reach them but this process. They publish no port and sit on an `internal`
 * network of their own, with no way out to the masjid's network or the internet, which the
 * core joins. The project is not named `omos-…`, which is what makes a container an app
 * (docker/discovery.ts) and a volume part of a backup (system/backup.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stringify } from 'yaml';
import { CONFIG_DIR, DATA_DIR } from '../config';
import { docker } from '../docker/client';
import { composeUp } from '../docker/compose';
import { coreContainer } from '../docker/update';
import { log } from '../logger';
import { getAssistantConfig } from '../store/assistant';
import { isUpdating } from '../system/update-lock';
import { writeFileAtomic } from '../util/json-store';
import { AssistantError } from './errors';
import { RAM_RESERVE, readHardware } from './hardware';
import {
  engineImage,
  MODEL_FILES,
  modelPath,
  partPath,
  plainEnglishOn,
  voiceNotesOn,
  type ModelId,
} from './models';

export type EngineKind = 'llm' | 'whisper';
const KINDS: EngineKind[] = ['llm', 'whisper'];

const PROJECT = 'openmasjid-ai';
const NETWORK = 'openmasjid-ai';
const CONTAINERS: Record<EngineKind, string> = { llm: 'openmasjid-ai-llm', whisper: 'openmasjid-ai-whisper' };
const PORT = 8080;
const COMPOSE_PATH = path.join(CONFIG_DIR, 'assistant', 'docker-compose.yml');

/** Jobs that may wait behind the one running. Past this the answer is "not now". */
const MAX_WAITING = 3;
const THREADS = 2;

const TIMING = {
  /**
   * The most one job may take, starting the engine included. Long on purpose: the first
   * message after a rest loads the model and reads the whole list of commands, which may be
   * two minutes for the larger model on two cores of an N100 (estimated, not measured there).
   * Any shorter, and it would be stopped just before every first answer.
   */
  llm: 180_000,
  whisper: 120_000,
  /** Of that, how long an engine may take to load its model: 1.3 GB off a slow SD card. */
  start: 60_000,
  poll: 500,
  /** Rest after the last job before the engines are stopped. */
  idle: 5 * 60_000,
  /** How often a loaded engine is checked on: has it rested long enough, has a restore begun? */
  watch: 2_000,
  /** Before asking again when Docker would not stop one. */
  retry: 30_000,
};
export const __timingForTests = TIMING;

const FAILED = () =>
  new AssistantError('engine-failed', "The assistant couldn't start just now. Please use a command that starts with ! instead.");
const CHANGED = () =>
  new AssistantError('changed', "The assistant's settings have just been changed. Please try again in a moment.");

// ── what may run, and when ───────────────────────────────────────────────────────

/** Work that replaces the core or stops every app, and must not share the machine with this. */
export function updateInTheWay(): AssistantError | null {
  if (!isUpdating('restore') && !isUpdating('core')) return null;
  return new AssistantError(
    'updating',
    'OpenMasjidOS is busy with an update or a restore right now. Please try again in a little while.',
  );
}

function refuseUnlessAllowed(kind: EngineKind): void {
  const busy = updateInTheWay();
  if (busy) throw busy;
  if (!(kind === 'llm' ? plainEnglishOn() : voiceNotesOn())) {
    throw new AssistantError('off', 'The assistant is switched off at the moment. Please use a command that starts with !.');
  }
}

async function requireCore() {
  if (!engineImage('llm')) {
    throw new AssistantError('unsupported', "This machine's processor isn't one the assistant can run on.");
  }
  let core;
  try {
    core = await coreContainer();
  } catch {
    throw new AssistantError('docker', "OpenMasjidOS couldn't reach Docker just now. Please try again in a moment.");
  }
  // No private network to share, so the only way to reach an engine would be a published port.
  if (!core) {
    throw new AssistantError('not-installed', 'The assistant only works when OpenMasjidOS was set up with its installer.');
  }
  return core;
}

/** Why the assistant cannot work on this machine at all, or null when it can. */
export async function unavailableReason(): Promise<string | null> {
  try {
    await requireCore();
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Is this engine's image on the machine? Null when Docker would not say. */
export async function enginePresent(kind: EngineKind): Promise<boolean | null> {
  const image = engineImage(kind);
  if (!image) return false;
  try {
    await docker.getImage(image.ref).inspect();
    return true;
  } catch (err) {
    return (err as { statusCode?: number }).statusCode === 404 ? false : null;
  }
}

// ── the containers ───────────────────────────────────────────────────────────────

/**
 * What compose is given. `wanted` is the engine to start; the other sits behind a profile
 * nobody asks for, so starting one neither starts nor removes its neighbour.
 */
export function renderCompose(wanted: EngineKind, hostDataDir: string, cpus: number): string {
  const service = (kind: EngineKind, id: ModelId, target: string, run: Record<string, unknown>) => ({
    ...(kind === wanted ? {} : { profiles: ['not-now'] }),
    container_name: CONTAINERS[kind],
    image: engineImage(kind)?.ref,
    // Downloaded when the admin asked for it, never as a surprise during a message.
    pull_policy: 'never',
    ...run,
    volumes: [
      {
        type: 'bind',
        // The model alone, so the engine sees nothing else and need not own the folder.
        source: path.posix.join(hostDataDir, path.relative(DATA_DIR, modelPath(id)).split(path.sep).join('/')),
        target,
        read_only: true,
        bind: { create_host_path: false },
      },
    ],
    restart: 'no',
    // `nobody`. Neither image sets a user, so both would run as root.
    user: '65534:65534',
    environment: { HOME: '/tmp' },
    read_only: true,
    // In memory, and gone at the stop. ffmpeg works on the recording here.
    tmpfs: ['/tmp:size=64m,mode=1777'],
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    cpus,
    cpu_shares: 128,
    mem_limit: MODEL_FILES[id].ramBytes,
    memswap_limit: MODEL_FILES[id].ramBytes,
    pids_limit: 128,
    oom_score_adj: 1000,
    // An engine may print what it was asked, or the answer it could not parse. Kept nowhere.
    logging: { driver: 'none' },
    healthcheck: { disable: true },
  });
  const listen = ['--host', '0.0.0.0', '--port', String(PORT), '--threads', String(THREADS)];
  const file = {
    services: {
      llm: service('llm', getAssistantConfig().model, '/model.gguf', {
        command: [
          '--model', '/model.gguf', ...listen,
          '--ctx-size', '4096',
          '--parallel', '1',
          // The default keeps up to 8 GB of old prompts in memory.
          '--cache-ram', '0',
          // The default maps the file and keeps a second copy arranged for this processor.
          // Both are in use, which measured over the limit below: the model was read off the
          // disk again and again, at a third of the speed.
          '--load-mode', 'none',
          '--reasoning', 'off',
          '--no-ui',
          '--no-slots',
          '--offline',
        ],
      }),
      whisper: service('whisper', 'whisper-small', '/model.bin', {
        // The image's own entrypoint is `bash -c`, which takes one string.
        entrypoint: ['/app/build/bin/whisper-server'],
        // --convert: a WhatsApp voice note is Opus, which it cannot read without ffmpeg.
        command: ['--model', '/model.bin', ...listen, '--language', 'auto', '--convert', '--tmp-dir', '/tmp'],
      }),
    },
    networks: { default: { name: NETWORK, internal: true } },
  };
  // YAML 1.1 quotes "no" and "off", which an older compose would read as false.
  return stringify(file, { version: '1.1' });
}

/** 'idle' is stopped: no memory, no processor. */
type State = 'idle' | 'starting' | 'running' | 'stopping';
const states: Record<EngineKind, State> = { llm: 'idle', whisper: 'idle' };

/** Docker work on the engines, one piece at a time and in order: a stop asked for while
 *  compose is still starting a container has to come after it, or the container outlives it. */
let dockerWork: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = dockerWork.then(work);
  dockerWork = turn.catch(() => {});
  return turn;
}

/** True once it is not running, a container that was never made included. */
async function stopContainer(kind: EngineKind): Promise<boolean> {
  try {
    await docker.getContainer(CONTAINERS[kind]).stop({ t: 3 });
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    if (code !== 304 && code !== 404) {
      log.warn(`Assistant: could not stop the ${kind} engine (${code ?? 'no answer from Docker'}).`);
      return false;
    }
  }
  return true;
}

function stopEngine(kind: EngineKind): Promise<void> {
  if (states[kind] === 'idle') return Promise.resolve();
  states[kind] = 'stopping';
  return inTurn(async () => {
    if (states[kind] !== 'stopping') return; // asked for twice, and the first has done it
    const stopped = await stopContainer(kind);
    states[kind] = stopped ? 'idle' : 'running';
    if (!stopped) rested = TIMING.idle - TIMING.retry;
  });
}

const baseUrl = (kind: EngineKind) => `http://${CONTAINERS[kind]}:${PORT}`;

/** 200 is the only yes: llama.cpp answers 503 while it loads, whisper.cpp does not answer. */
async function isReady(kind: EngineKind, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl(kind)}/health`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
    });
    await res.body?.cancel();
    return res.status === 200;
  } catch {
    return false;
  }
}

/** Enough free memory for this engine, giving up the other one if that is what it takes. */
async function makeRoom(kind: EngineKind): Promise<number> {
  const id = kind === 'llm' ? getAssistantConfig().model : 'whisper-small';
  const need = MODEL_FILES[id].ramBytes + RAM_RESERVE;
  let hw = await readHardware();
  const other = kind === 'llm' ? 'whisper' : 'llm';
  if (hw.freeRam < need && states[other] !== 'idle') {
    await stopEngine(other);
    // Not the figures from before the stop. A collection already running (an open dashboard
    // asks every two seconds) is handed out whatever is asked for, so that one is let finish.
    await readHardware();
    hw = await readHardware(performance.now() + 1_000);
  }
  if (hw.freeRam < need) {
    throw new AssistantError(
      'low-memory',
      "There isn't enough free memory for the assistant right now, and your apps come first. Please use a command that starts with ! instead.",
    );
  }
  return hw.cpuThreads;
}

async function bringUp(kind: EngineKind, cpuThreads: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  // Before the first wait: from here on, a stop has something to come after.
  states[kind] = 'starting';
  rested = 0;
  watcher ??= setInterval(watch, TIMING.watch);
  watcher.unref?.();
  const core = await requireCore();
  if ((await enginePresent(kind)) === false) {
    throw new AssistantError(
      'engine-missing',
      'The assistant needs setting up again before it can answer. In the dashboard, open Settings, then Messaging, then AI assistant, and choose Set up.',
    );
  }
  // Written every time, so a copy somebody edited, or one a backup brought, is never run.
  fs.mkdirSync(path.dirname(COMPOSE_PATH), { recursive: true });
  // Docker refuses to start a container allowed more cores than the machine has.
  writeFileAtomic(COMPOSE_PATH, renderCompose(kind, core.hostDataDir, Math.min(THREADS, Math.max(1, cpuThreads))));
  const up = await composeUp(PROJECT, COMPOSE_PATH);
  if (up.code !== 0) {
    log.warn(`Assistant: the ${kind} engine could not be started: ${up.stderr.trim().split('\n').pop()?.slice(0, 200) ?? ''}`);
    throw FAILED();
  }
  // An update recreates the core, which leaves the new one off this network.
  if (!core.networks.includes(NETWORK)) await docker.getNetwork(NETWORK).connect({ Container: core.id });
}

async function waitUntilReady(kind: EngineKind, signal: AbortSignal): Promise<void> {
  const deadline = performance.now() + TIMING.start;
  while (performance.now() < deadline) {
    if (await isReady(kind, signal)) return;
    signal.throwIfAborted();
    const { State: s } = await docker.getContainer(CONTAINERS[kind]).inspect();
    if (!s.Running) {
      // The exit code is all there is to go on: 132 is a processor too old for the image.
      log.warn(`Assistant: the ${kind} engine stopped while starting (exit code ${s.ExitCode}${s.OOMKilled ? ', out of memory' : ''}).`);
      throw FAILED();
    }
    await sleep(TIMING.poll, undefined, { signal, ref: false });
  }
  log.warn(`Assistant: the ${kind} engine did not finish loading in time.`);
  throw FAILED();
}

async function ensureReady(kind: EngineKind, signal: AbortSignal): Promise<string> {
  if (states[kind] === 'running' && (await isReady(kind, signal))) return baseUrl(kind);
  // Up but not answering: stop it, or compose would find it running and leave it be.
  await stopEngine(kind);
  const cpuThreads = await makeRoom(kind);
  try {
    await inTurn(() => bringUp(kind, cpuThreads, signal));
    await waitUntilReady(kind, signal);
  } catch (err) {
    if (signal.aborted) throw err; // runNow has asked for the stop
    void stopEngine(kind);
    if (err instanceof AssistantError) throw err;
    log.warn(`Assistant: the ${kind} engine could not be started (${(err as { statusCode?: number }).statusCode ?? (err as Error).name}).`);
    throw FAILED();
  }
  signal.throwIfAborted();
  states[kind] = 'running';
  log.info(`Assistant: the ${kind} engine is running.`);
  return baseUrl(kind);
}

// ── jobs ─────────────────────────────────────────────────────────────────────────

let last: Promise<unknown> = Promise.resolve();
/** The job running and those behind it. */
let pending = 0;
let current: AbortController | null = null;

/**
 * Run one job against a local engine: wait for its turn (one job at a time, whatever the
 * kind), start the engine if it is stopped, and hand the job its address on the private
 * Docker network. `signal` aborts at the time limit, so pass it to every fetch. What the job
 * itself throws comes back as it is.
 */
export async function runJob<T>(
  kind: EngineKind,
  job: (baseUrl: string, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  refuseUnlessAllowed(kind);
  if (pending > MAX_WAITING) {
    throw new AssistantError('busy', "I'm still working through some other messages. Please try again in a minute.");
  }
  pending += 1;
  const turn = last.then(() => runNow(kind, job));
  last = turn.catch(() => {});
  try {
    return await turn;
  } finally {
    pending -= 1;
  }
}

async function runNow<T>(kind: EngineKind, job: (baseUrl: string, signal: AbortSignal) => Promise<T>): Promise<T> {
  refuseUnlessAllowed(kind); // again: it may have waited a while
  const ac = new AbortController();
  const { signal } = ac;
  const limit = setTimeout(() => {
    log.warn(`Assistant: the ${kind} engine took too long, so it was stopped.`);
    ac.abort(new AssistantError('timeout', 'That took too long, so I stopped. Please try again, or use a command that starts with !.'));
  }, TIMING[kind]);
  limit.unref?.();
  current = ac;
  try {
    // Raced, so a Docker that never answers, or a job that ignores its signal, cannot hold up
    // the queue behind it.
    return await Promise.race([
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
      }),
      ensureReady(kind, signal).then((url) => job(url, signal)),
    ]);
  } catch (err) {
    if (!signal.aborted) {
      // whisper.cpp leaves a recording it could not read in its /tmp. The stop empties that.
      if (kind === 'whisper') void stopEngine(kind);
      throw err;
    }
    // Dropping the connection may not end a generation. Stopping the container does.
    void stopEngine(kind);
    throw signal.reason;
  } finally {
    clearTimeout(limit);
    current = null;
    rested = 0;
  }
}

/** How long nothing has been asked, counted by the watcher: a wall clock set back an hour
 *  would keep a model in memory for that hour. */
let rested = 0;
/** Only exists while an engine is up, so an idle assistant costs not even a timer. */
let watcher: NodeJS.Timeout | null = null;

function watch(): void {
  const busy = updateInTheWay();
  if (busy) current?.abort(busy);
  if (!current) {
    rested += TIMING.watch;
    if (busy || rested >= TIMING.idle) for (const kind of KINDS) if (states[kind] === 'running') void stopEngine(kind);
  }
  if (watcher && KINDS.every((kind) => states[kind] === 'idle')) {
    clearInterval(watcher);
    watcher = null;
  }
}

// ── for Settings and boot ────────────────────────────────────────────────────────

export interface EngineState {
  llm: 'off' | State;
  whisper: 'off' | State;
  /** Messages waiting behind the one being worked on. */
  queued: number;
}

export function engineState(): EngineState {
  const shown = (kind: EngineKind, on: boolean) => (states[kind] === 'idle' && !on ? 'off' : states[kind]);
  return {
    llm: shown('llm', plainEnglishOn()),
    whisper: shown('whisper', voiceNotesOn()),
    queued: Math.max(0, pending - 1),
  };
}

/** Stop both engines and whatever one of them is doing: switched off, or given another model. */
export async function stopAssistant(): Promise<void> {
  current?.abort(CHANGED());
  await Promise.all(KINDS.map(stopEngine));
}

/** Take the containers, their network and their images off the machine. */
export async function removeEngines(): Promise<void> {
  current?.abort(CHANGED());
  /** Already gone is what was wanted. */
  const gone = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode !== 404) throw err;
    }
  };
  await inTurn(async () => {
    for (const kind of KINDS) {
      await gone(docker.getContainer(CONTAINERS[kind]).remove({ force: true, v: true }));
      states[kind] = 'idle';
    }
    const network = docker.getNetwork(NETWORK);
    const core = await coreContainer();
    // Docker keeps a network for as long as anything is on it.
    if (core?.networks.includes(NETWORK)) await gone(network.disconnect({ Container: core.id, Force: true }));
    await gone(network.remove());
    for (const kind of KINDS) {
      const image = engineImage(kind);
      // Refused when something else uses it, which is no reason to stop here. Settings →
      // Advanced → Free up space takes whatever nothing uses.
      if (image) await docker.getImage(image.ref).remove().catch(() => {});
    }
    fs.rmSync(path.dirname(COMPOSE_PATH), { recursive: true, force: true });
  });
}

/** At boot: stop anything a previous core left running, which has lost its idle timer. */
export function startAssistant(): void {
  try {
    // And what is left of a download that core never finished: up to 2.5 GB nothing will use.
    for (const id of Object.keys(MODEL_FILES) as ModelId[]) fs.rmSync(partPath(id), { force: true });
  } catch (err) {
    log.warn(`Assistant: could not clear an unfinished download (${(err as NodeJS.ErrnoException).code}).`);
  }
  // Never set up, so there is nothing to look for.
  if (fs.existsSync(COMPOSE_PATH)) void stopLeftovers();
}

async function stopLeftovers(): Promise<void> {
  const stopped = await inTurn(async () => {
    let all = true;
    // One this core has started in the meantime is not a leftover.
    for (const kind of KINDS) if (states[kind] === 'idle' && !(await stopContainer(kind))) all = false;
    return all;
  });
  if (!stopped) setTimeout(() => void stopLeftovers(), 60_000).unref?.();
}

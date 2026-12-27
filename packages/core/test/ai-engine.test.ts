// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The assistant's engines share a small machine with a masjid's cameras and card payments.
 * What must never happen: an engine that runs when nobody asked, that runs beside another,
 * that will not stop, that takes the memory the apps need, or that anything but the core
 * can reach.
 *
 * Docker, compose and the stats are stand-ins. No engine is run here.
 */
import { after, afterEach, beforeEach, mock, test as nodeTest, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { parse } from 'yaml';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-ai-engine-'));
process.env.OPENMASJID_DATA_DIR = dataDir;
const req = createRequire(__filename);

/** Put a stand-in in the require cache before anything loads the real module. */
function stub(rel: string, exports: Record<string, unknown>): void {
  const file = req.resolve(rel);
  const m = new Module(file);
  m.filename = file;
  m.loaded = true;
  m.exports = exports;
  req.cache[file] = m;
}

/** With a limit, so that a stop or a refusal that stops working fails here, not hangs. */
const test = (name: string, fn: (t: TestContext) => unknown) =>
  nodeTest(name, { timeout: 5_000 }, async (t) => void (await fn(t)));

const GB = 1024 ** 3;
const LLM = 'openmasjid-ai-llm';
const WHISPER = 'openmasjid-ai-whisper';
const NETWORK = 'openmasjid-ai';
const notFound = () => Object.assign(new Error('no such thing'), { statusCode: 404 });

const fresh = () => ({
  totalRam: 16 * GB,
  freeRam: 12 * GB,
  cores: 4,
  images: true,
  running: new Set<string>(),
  coreNetworks: ['openmasjid', NETWORK],
  /** What Docker was asked to do, in order. */
  did: [] as string[],
  /** What compose was given each time. */
  files: [] as string[],
  projects: new Set<string>(),
  /** Hooks a test may set. */
  onUp: async () => {},
  onStop: () => {},
  healthy: true,
  startExit: null as number | null,
  /** Free memory as a collection already running would still report it. */
  inFlight: [] as number[],
});
let world = fresh();

stub('../src/docker/client', {
  docker: {
    getContainer: (name: string) => ({
      stop: async () => {
        world.did.push(`stop ${name}`);
        world.onStop();
        world.running.delete(name);
      },
      inspect: async () => ({ State: { Running: world.running.has(name), ExitCode: world.startExit ?? 0, OOMKilled: false } }),
      remove: async () => {
        world.did.push(`remove ${name}`);
        world.running.delete(name);
      },
    }),
    getNetwork: (name: string) => ({
      connect: async () => void world.did.push(`connect ${name}`),
      disconnect: async () => void world.did.push(`disconnect ${name}`),
      remove: async () => void world.did.push(`remove network ${name}`),
    }),
    getImage: (ref: string) => ({
      inspect: async () => {
        if (!world.images) throw notFound();
      },
      remove: async () => void world.did.push(`remove image ${ref.split('@')[0]}`),
    }),
  },
});
stub('../src/docker/compose', {
  composeUp: async (project: string, file: string) => {
    const text = fs.readFileSync(file, 'utf8');
    world.projects.add(project);
    world.files.push(text);
    await world.onUp();
    const services = Object.values(parse(text).services as Record<string, { container_name: string; profiles?: string[] }>);
    for (const s of services.filter((x) => !x.profiles)) {
      world.did.push(`up ${s.container_name}`);
      if (world.startExit === null) world.running.add(s.container_name);
    }
    return { code: 0, stdout: '', stderr: '' };
  },
});
stub('../src/docker/update', {
  coreContainer: async () => ({ id: 'the-core', hostDataDir: '/opt/openmasjid', networks: world.coreNetworks }),
});
stub('../src/stats/collector', {
  collectStats: async () => {
    const stale = world.inFlight.pop();
    return { memTotal: world.totalRam, memUsed: world.totalRam - (stale ?? world.freeRam), memCacheCounted: 0, cpuCores: world.cores };
  },
});
/** What the model "said", for Try it. */
let interpreted: unknown = { kind: 'unsupported' };
stub('../src/ai/interpret', { interpret: async () => interpreted });

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL) => {
  const { hostname, port, pathname } = new URL(input);
  assert.ok([LLM, WHISPER].includes(hostname) && port === '8080' && pathname === '/health', 'only the engines are ever asked');
  if (!world.running.has(hostname)) throw new TypeError('fetch failed');
  return new Response('{}', { status: world.healthy ? 200 : 503 });
}) as typeof fetch;

const engine = req('../src/ai/engine') as typeof import('../src/ai/engine');
const models = req('../src/ai/models') as typeof import('../src/ai/models');
const { AssistantError } = req('../src/ai/errors') as typeof import('../src/ai/errors');
const { saveAssistantConfig, getAssistantConfig, reloadAssistantConfig } = req('../src/store/assistant') as typeof import('../src/store/assistant');
const { withUpdateLock } = req('../src/system/update-lock') as typeof import('../src/system/update-lock');
const { modelFit, recommendModel, voiceSupported } = req('../src/ai/hardware') as typeof import('../src/ai/hardware');

/** The timers under test are unref'd, so something has to keep this process here. */
const alive = setInterval(() => {}, 1_000);
const REAL = { ...engine.__timingForTests };
const FAST = { ...REAL, poll: 5, watch: 5 };

/** A file of the right size, and no disk used: only its size is ever asked for here. */
function putModel(id: keyof typeof models.MODEL_FILES): void {
  fs.mkdirSync(models.MODELS_DIR, { recursive: true });
  fs.writeFileSync(models.modelPath(id), '');
  fs.truncateSync(models.modelPath(id), models.MODEL_FILES[id].bytes);
}

const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await sleep(5);
  assert.ok(what(), 'it never happened');
};
const refusedWith = (code: string) => (e: unknown) => e instanceof AssistantError && e.code === code;
const ok = async () => 'answered';
const ups = () => world.did.filter((d) => d.startsWith('up '));

beforeEach(() => {
  world = fresh();
  Object.assign(engine.__timingForTests, FAST);
  putModel('qwen3-1.7b');
  putModel('whisper-small');
  saveAssistantConfig({ enabled: true, voice: true, model: 'qwen3-1.7b' });
});
afterEach(async () => {
  await engine.stopAssistant();
  await sleep(20); // the watcher sees both stopped, and ends itself
});
after(() => {
  clearInterval(alive);
  globalThis.fetch = realFetch;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ── what is run ──────────────────────────────────────────────────────────────────

test('NOBODY BUT THE CORE CAN REACH AN ENGINE, AND IT CAN REACH NOTHING', () => {
  const file = parse(engine.renderCompose('llm', '/opt/openmasjid', 2));
  assert.deepEqual(file.networks, { default: { name: NETWORK, internal: true } });
  assert.deepEqual(Object.keys(file.services), ['llm', 'whisper']);
  for (const s of Object.values(file.services) as Record<string, any>[]) {
    for (const key of ['ports', 'expose', 'network_mode', 'networks', 'privileged', 'devices', 'cap_add', 'pid', 'ipc', 'env_file']) {
      assert.equal(key in s, false, `${s.container_name} sets ${key}`);
    }
    assert.deepEqual(s.cap_drop, ['ALL']);
    assert.deepEqual(s.security_opt, ['no-new-privileges:true']);
    assert.equal(s.read_only, true);
    assert.equal(s.user, '65534:65534');
    assert.equal(s.restart, 'no');
    assert.deepEqual(s.logging, { driver: 'none' }, 'what was said is kept nowhere');
  }
});

test('an engine sees one model file, read-only, and nothing else of the machine', () => {
  const { services } = parse(engine.renderCompose('whisper', '/srv/masjid', 2));
  for (const [name, file] of [['llm', 'Qwen3-1.7B-Q4_K_M.gguf'], ['whisper', 'ggml-small.bin']] as const) {
    const { volumes } = services[name];
    assert.equal(volumes.length, 1);
    assert.equal(volumes[0].type, 'bind');
    assert.equal(volumes[0].read_only, true);
    assert.equal(volumes[0].source, `/srv/masjid/.assistant/models/${file}`);
  }
});

test('EVERY ENGINE HAS A LIMIT ON MEMORY, PROCESSOR AND PROCESSES, and gives way to the apps', () => {
  const { services } = parse(engine.renderCompose('llm', '/opt/openmasjid', 2));
  for (const s of Object.values(services) as Record<string, any>[]) {
    assert.ok(s.mem_limit > GB && s.mem_limit < 4 * GB);
    assert.equal(s.memswap_limit, s.mem_limit, 'it cannot swap its way past the limit');
    assert.equal(s.cpus, 2);
    assert.ok(s.cpu_shares < 1024);
    assert.equal(s.pids_limit, 128);
    assert.equal(s.oom_score_adj, 1000, 'the first to go when the machine runs out');
  }
  assert.equal(services.llm.command[services.llm.command.indexOf('--threads') + 1], '2');
  assert.equal(services.llm.command[services.llm.command.indexOf('--cache-ram') + 1], '0');
  assert.equal(services.llm.command[services.llm.command.indexOf('--load-mode') + 1], 'none', 'one copy of the model, not two');
});

test('the images are pinned by digest on both processors, and never pulled by a message', () => {
  for (const arch of ['x64', 'arm64']) {
    for (const kind of ['llm', 'whisper'] as const) {
      assert.match(models.engineImage(kind, arch)!.ref, /^ghcr\.io\/ggml-org\/[a-z.]+@sha256:[0-9a-f]{64}$/);
    }
  }
  assert.equal(models.engineImage('llm', 'arm'), null);
  const { services } = parse(engine.renderCompose('llm', '/opt/openmasjid', 2));
  for (const s of Object.values(services) as Record<string, any>[]) assert.equal(s.pull_policy, 'never');
});

test('THE ENGINES ARE NOT AN APP: no name of theirs starts with omos-, so no app list or backup takes them in', async () => {
  await engine.runJob('llm', ok);
  assert.deepEqual([...world.projects], ['openmasjid-ai']);
  const text = world.files[0]!;
  assert.doesNotMatch(text, /omos-/);
  assert.doesNotMatch(text, /labels:/);
});

test('starting one engine does not start the other', async () => {
  await engine.runJob('whisper', ok);
  assert.deepEqual(world.did, [`up ${WHISPER}`]);
});

test('a machine with one core is not asked for two, which Docker refuses', async () => {
  world.cores = 1;
  await engine.runJob('llm', ok);
  assert.equal(parse(world.files[0]!).services.llm.cpus, 1);
});

test('a core that an update has replaced joins the private network again', async () => {
  world.coreNetworks = ['openmasjid'];
  await engine.runJob('llm', ok);
  assert.deepEqual(world.did, [`up ${LLM}`, `connect ${NETWORK}`]);
});

test('the installer removes the same containers and network this starts', () => {
  const installer = fs.readFileSync(path.join(__dirname, '../../../install.sh'), 'utf8');
  assert.match(installer, new RegExp(`docker rm -f ${LLM} ${WHISPER} `));
  assert.match(installer, new RegExp(`docker network rm ${NETWORK} `));
});

// ── one at a time ────────────────────────────────────────────────────────────────

test('JOBS NEVER OVERLAP, whichever engine they are for, and are answered in order', async () => {
  let now = 0;
  let most = 0;
  const order: number[] = [];
  const job = (n: number) => async () => {
    now += 1;
    most = Math.max(most, now);
    await sleep(10);
    now -= 1;
    order.push(n);
  };
  await Promise.all([
    engine.runJob('llm', job(1)),
    engine.runJob('whisper', job(2)),
    engine.runJob('llm', job(3)),
    engine.runJob('whisper', job(4)),
  ]);
  assert.equal(most, 1);
  assert.deepEqual(order, [1, 2, 3, 4]);
});

test('A FIFTH MESSAGE IS REFUSED, not queued: one running and three waiting is the most', async () => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const jobs = [1, 2, 3, 4].map(() => engine.runJob('llm', () => held));
  await until(() => engine.engineState().llm === 'running');
  assert.equal(engine.engineState().queued, 3);
  await assert.rejects(engine.runJob('llm', ok), refusedWith('busy'));
  await assert.rejects(engine.runJob('whisper', ok), refusedWith('busy'), 'the two engines share one queue');
  release();
  await Promise.all(jobs);
  assert.equal(await engine.runJob('llm', ok), 'answered', 'and there is room again');
  assert.equal(engine.engineState().queued, 0);
});

test('a job that fails gets its own error back, and does not hold up the next', async () => {
  const mine = new AssistantError('bad-answer', 'I could not read that.');
  const failing = engine.runJob('llm', async () => {
    throw mine;
  });
  const next = engine.runJob('llm', ok);
  await assert.rejects(failing, (e) => e === mine);
  assert.equal(await next, 'answered');
  assert.equal(ups().length, 1, 'and the engine was not started again for it');
});

test('A RECORDING THE SPEECH ENGINE COULD NOT READ IS NOT LEFT IN IT: the engine is stopped, which empties its /tmp', async () => {
  const mine = new AssistantError('whisper-400', 'I could not read that.');
  await assert.rejects(engine.runJob('whisper', async () => Promise.reject(mine)), (e) => e === mine);
  await until(() => engine.engineState().whisper === 'idle');
  assert.ok(world.did.includes(`stop ${WHISPER}`));
  assert.equal(await engine.runJob('whisper', ok), 'answered', 'and the next one starts it again');
});

// ── stopping ─────────────────────────────────────────────────────────────────────

test('AFTER FIVE MINUTES OF REST THE ENGINES ARE STOPPED, and not even a timer is left', async (t) => {
  Object.assign(engine.__timingForTests, REAL, { poll: 5 });
  mock.timers.enable({ apis: ['setInterval'] });
  const mocked = globalThis.clearInterval;
  let cleared = 0;
  globalThis.clearInterval = (timer) => {
    cleared += 1;
    mocked(timer);
  };
  t.after(() => {
    globalThis.clearInterval = mocked;
    mock.timers.reset();
  });

  await engine.runJob('llm', ok);
  await engine.runJob('whisper', ok);
  mock.timers.tick(4 * 60_000);
  // A long answer is not rest, and the count starts again after it.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const long = engine.runJob('llm', () => held);
  await sleep(20);
  mock.timers.tick(6 * 60_000);
  assert.deepEqual(world.did.filter((d) => d.startsWith('stop')), []);
  release();
  await long;
  mock.timers.tick(5 * 60_000 - 2_000);
  assert.deepEqual(world.did.filter((d) => d.startsWith('stop')), []);

  mock.timers.tick(2_000);
  await until(() => engine.engineState().llm === 'idle' && engine.engineState().whisper === 'idle');
  assert.deepEqual(world.did.filter((d) => d.startsWith('stop')), [`stop ${LLM}`, `stop ${WHISPER}`]);
  assert.equal(world.running.size, 0);
  assert.equal(cleared, 0);
  mock.timers.tick(2_000);
  assert.equal(cleared, 1);
});

test('A JOB THAT TAKES TOO LONG IS ABORTED AND ITS ENGINE STOPPED, and the next one still works', async () => {
  engine.__timingForTests.llm = 60;
  let seen: AbortSignal | undefined;
  // It ignores its signal, as a stuck connection might.
  const stuck = engine.runJob('llm', (_url, signal) => {
    seen = signal;
    return new Promise(() => {});
  });
  await assert.rejects(stuck, refusedWith('timeout'));
  assert.equal(seen!.aborted, true);
  await until(() => engine.engineState().llm === 'idle');
  assert.deepEqual(world.did, [`up ${LLM}`, `stop ${LLM}`]);

  engine.__timingForTests.llm = REAL.llm;
  assert.equal(await engine.runJob('llm', ok), 'answered');
});

test('an engine that never finishes loading, or dies trying, is stopped and said plainly', async () => {
  world.healthy = false;
  engine.__timingForTests.start = 40;
  await assert.rejects(engine.runJob('llm', ok), refusedWith('engine-failed'));
  await until(() => engine.engineState().llm === 'idle');

  world.startExit = 132;
  await assert.rejects(engine.runJob('llm', ok), refusedWith('engine-failed'));
  await until(() => engine.engineState().llm === 'idle');
  assert.equal(world.running.size, 0);
});

test('one that has stopped answering is started afresh', async () => {
  await engine.runJob('llm', ok);
  world.running.delete(LLM);
  assert.equal(await engine.runJob('llm', ok), 'answered');
  assert.deepEqual(world.did, [`up ${LLM}`, `stop ${LLM}`, `up ${LLM}`]);
});

test('A STOP ASKED FOR WHILE DOCKER IS STARTING ONE COMES AFTER IT, so no engine outlives it', async () => {
  let release = () => {};
  world.onUp = () => new Promise<void>((r) => (release = r));
  const job = engine.runJob('llm', ok);
  const refused = assert.rejects(job, refusedWith('changed'));
  await until(() => world.files.length === 1);
  const stopped = engine.stopAssistant();
  await refused;
  release();
  await stopped;
  assert.deepEqual(world.did, [`up ${LLM}`, `stop ${LLM}`]);
  assert.equal(world.running.size, 0);
});

test('AN ENGINE DOCKER WOULD NOT STOP IS ASKED AGAIN, not left in memory', async () => {
  engine.__timingForTests.retry = 20;
  await engine.runJob('llm', ok);
  world.onStop = () => {
    world.onStop = () => {};
    throw new Error('Docker is busy');
  };
  await engine.stopAssistant();
  assert.equal(engine.engineState().llm, 'running', 'it is not said to be stopped');
  await until(() => engine.engineState().llm === 'idle');
  assert.equal(world.running.size, 0);
});

test('at boot, engines a previous core left running are stopped and a half-finished download is cleared', async () => {
  fs.writeFileSync(models.partPath('qwen3-4b'), 'half');
  fs.mkdirSync(path.join(dataDir, 'config', 'assistant'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'config', 'assistant', 'docker-compose.yml'), '');
  world.running.add(LLM);
  engine.startAssistant();
  await until(() => world.did.length === 2);
  assert.deepEqual(world.did, [`stop ${LLM}`, `stop ${WHISPER}`]);
  assert.equal(fs.existsSync(models.partPath('qwen3-4b')), false);
});

test('at boot, a machine that never set it up is not even asked about', async () => {
  fs.rmSync(path.join(dataDir, 'config', 'assistant'), { recursive: true, force: true });
  engine.startAssistant();
  await sleep(20);
  assert.deepEqual(world.did, []);
});

// ── the apps come first ──────────────────────────────────────────────────────────

test('SHORT OF MEMORY, NOTHING IS STARTED: the cameras and the card reader come first', async () => {
  world.freeRam = 2.5 * GB; // the model alone would fit, with nothing left for anyone else
  await assert.rejects(engine.runJob('llm', ok), refusedWith('low-memory'));
  assert.deepEqual(world.did, []);
  assert.equal(engine.engineState().llm, 'idle');
});

test('on a small machine one engine makes room for the other', async () => {
  await engine.runJob('whisper', ok);
  world.freeRam = 2.5 * GB;
  world.onStop = () => (world.freeRam = 4 * GB);
  await engine.runJob('llm', ok);
  assert.deepEqual(world.did, [`up ${WHISPER}`, `stop ${WHISPER}`, `up ${LLM}`]);
});

test('and is not refused over figures from before the other one was stopped', async () => {
  await engine.runJob('whisper', ok);
  world.freeRam = 2.5 * GB;
  world.onStop = () => {
    world.freeRam = 4 * GB;
    // A dashboard's collection that began before the stop is handed to whoever asks next.
    world.inFlight.push(2.5 * GB);
  };
  assert.equal(await engine.runJob('llm', ok), 'answered');
});

test('SWITCHED OFF MEANS NOTHING IS STARTED, a message already waiting included', async () => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const first = engine.runJob('llm', () => held);
  const waiting = engine.runJob('whisper', ok);
  const refused = assert.rejects(waiting, refusedWith('off'));
  await until(() => engine.engineState().llm === 'running');
  saveAssistantConfig({ enabled: false });
  release();
  await first;
  await refused;
  await assert.rejects(engine.runJob('llm', ok), refusedWith('off'));
  assert.deepEqual(ups(), [`up ${LLM}`]);

  await engine.stopAssistant();
  assert.deepEqual(engine.engineState(), { llm: 'off', whisper: 'off', queued: 0 });
});

test('voice notes switched off never start the speech engine, nor does a model that is missing', async () => {
  saveAssistantConfig({ voice: false });
  await assert.rejects(engine.runJob('whisper', ok), refusedWith('off'));
  fs.rmSync(models.modelPath('qwen3-1.7b'));
  await assert.rejects(engine.runJob('llm', ok), refusedWith('off'));
  assert.deepEqual(world.did, []);
});

test('an image that has gone is said, not fetched', async () => {
  world.images = false;
  await assert.rejects(engine.runJob('llm', ok), refusedWith('engine-missing'));
  assert.deepEqual(ups(), []);
});

for (const key of ['restore', 'core']) {
  test(`NOTHING IS STARTED DURING A ${key === 'core' ? 'CORE UPDATE' : 'RESTORE'}, and one that is running is stopped`, async () => {
    const stuck = engine.runJob('llm', () => new Promise(() => {}));
    const refused = assert.rejects(stuck, refusedWith('updating'));
    await until(() => engine.engineState().llm === 'running');
    await withUpdateLock(key, 'busy', async () => {
      await refused;
      await until(() => engine.engineState().llm === 'idle');
      await assert.rejects(engine.runJob('llm', ok), refusedWith('updating'));
      await assert.rejects(engine.runJob('whisper', ok), refusedWith('updating'));
    });
    assert.deepEqual(world.did, [`up ${LLM}`, `stop ${LLM}`]);
  });
}

test('an app being updated is no reason to stop answering', async () => {
  await withUpdateLock('app:display', 'busy', async () => {
    assert.equal(await engine.runJob('llm', ok), 'answered');
  });
});

test('THE SMALLER MODEL IS THE ONE RECOMMENDED, on every machine that can run one', () => {
  assert.equal(recommendModel(4 * GB).id, null);
  for (const size of [6, 8, 12, 16, 32]) assert.equal(recommendModel((size - 0.5) * GB).id, 'qwen3-1.7b', `${size} GB`);
  const hw = { totalRam: 7.6 * GB, freeRam: 2 * GB, freeDisk: null, cpuThreads: 4, arch: 'x64' };
  const fit = modelFit('qwen3-1.7b', hw, false);
  assert.equal(fit.fitsNow, false);
  assert.match(fit.warning!, /3\.1 GB of free memory and only 2\.0 GB is free/);
  assert.equal(modelFit('qwen3-1.7b', hw, true).fitsNow, true, 'its own memory is not held against it');
});

test('voice notes are not offered on a processor that would crash on them', (t) => {
  if (process.arch !== 'x64') return t.skip();
  const cpu = path.join(dataDir, 'cpuinfo');
  fs.writeFileSync(cpu, 'model name\t: Intel(R) Celeron(R) N5105\nflags\t\t: fpu sse4_2 aes\n');
  assert.equal(voiceSupported(cpu), false);
  fs.writeFileSync(cpu, 'model name\t: Intel(R) N100\nflags\t\t: fpu sse4_2 aes avx avx2 bmi2\n');
  assert.equal(voiceSupported(cpu), true);
  assert.equal(voiceSupported(path.join(dataDir, 'none')), true, 'could not look is not "no"');
});

// ── Settings ─────────────────────────────────────────────────────────────────────

const { aiRouter } = req('../src/trpc/routers/ai') as typeof import('../src/trpc/routers/ai');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');

function caller(signedIn = true) {
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  return aiRouter.createCaller({ username: signedIn ? 'admin' : null, sessionToken: token, csrf, viaTunnel: false } as never);
}

test('nothing here answers without signing in', async () => {
  const out = caller(false);
  const calls = [
    () => out.status(),
    () => out.setUp({ model: 'qwen3-1.7b', voice: false }),
    () => out.cancelSetUp(),
    () => out.save({ enabled: true }),
    () => out.remove(),
    () => out.tryIt({ text: 'restart the display' }),
  ];
  assert.equal(calls.length, Object.keys(aiRouter._def.procedures).length, 'a new procedure belongs in this list');
  for (const call of calls) await assert.rejects(call(), { code: 'UNAUTHORIZED' });
});

test('A MACHINE NOBODY SET IT UP ON HAS IT OFF, on a new install and after an update from before it existed', async () => {
  const file = path.join(dataDir, 'config', 'assistant.json');
  // No file at all, one from a version that knew none of this, and one that is not even JSON.
  for (const old of [null, '{}', '{"assistant":{}}', '{"assistant":{"enabled":"yes","voice":1}}', 'not json']) {
    fs.rmSync(file, { force: true });
    if (old !== null) fs.writeFileSync(file, old);
    reloadAssistantConfig();
    assert.deepEqual(getAssistantConfig(), { enabled: false, model: 'qwen3-1.7b', voice: false, confirmReadOnly: false }, String(old));
  }
  assert.deepEqual([models.plainEnglishOn(), models.voiceNotesOn()], [false, false]);
  await assert.rejects(engine.runJob('llm', ok), refusedWith('off'));
  assert.deepEqual(world.did, []);
});

test('NOTHING IS DOWNLOADED OR SWITCHED ON UNTIL THE WARNING HAS BEEN ACCEPTED, whoever asks', async () => {
  saveAssistantConfig({ enabled: false, voice: false });
  const refused = { code: 'PRECONDITION_FAILED', message: /read what the assistant needs from this machine, and accept it/ };
  const from = fs.readdirSync(models.MODELS_DIR);
  for (const model of ['qwen3-1.7b', 'qwen3-4b'] as const) await assert.rejects(caller().setUp({ model, voice: true }), refused);
  await assert.rejects(caller().setUp({ model: 'qwen3-4b', voice: false, accepted: false } as never), { code: 'BAD_REQUEST' });
  assert.equal((await caller().status()).setUp.state, 'idle');
  assert.deepEqual(fs.readdirSync(models.MODELS_DIR), from);
  assert.deepEqual(world.did, [], 'and nothing was asked of Docker');

  await assert.rejects(caller().save({ enabled: true }), refused);
  await assert.rejects(caller().save({ enabled: true, model: 'qwen3-1.7b', voice: true }), refused);
  assert.equal(getAssistantConfig().enabled, false);
  // Everything that spends nothing goes on without it.
  assert.equal((await caller().save({ confirmReadOnly: true })).confirmReadOnly, true);
  const on = await caller().save({ enabled: true, accepted: true });
  assert.equal(on.enabled, true);
  assert.equal('accepted' in on, false, 'a yes is for this once, never kept');
  assert.doesNotMatch(fs.readFileSync(path.join(dataDir, 'config', 'assistant.json'), 'utf8'), /accepted/);
  assert.equal((await caller().save({ enabled: true, confirmReadOnly: false })).enabled, true, 'it is on already');
});

test('TRY IT NEVER RUNS ANYTHING: it says what the words were read as, and stops', async () => {
  interpreted = { kind: 'command', command: '!os restart display' };
  assert.deepEqual(await caller().tryIt({ text: 'restart the display please' }), interpreted);
  assert.deepEqual(world.did, []);
  // Not by care, but because the one thing that runs a command is not within its reach.
  const loaded = Object.keys(req.cache).map((f) => f.split(path.sep).join('/'));
  assert.ok(loaded.some((f) => f.endsWith('/src/commands/registry.ts')));
  assert.equal(loaded.some((f) => f.endsWith('/src/commands/execute.ts')), false);
});

test('the assistant cannot be switched on before its model and engine are here', async () => {
  saveAssistantConfig({ enabled: false, voice: false });
  fs.rmSync(models.modelPath('qwen3-1.7b'));
  const notHere = { code: 'PRECONDITION_FAILED', message: /set the assistant up first/ };
  await assert.rejects(caller().save({ enabled: true, accepted: true }), notHere);
  putModel('qwen3-1.7b');
  world.images = false;
  await assert.rejects(caller().save({ enabled: true, accepted: true }), notHere);
  assert.equal(getAssistantConfig().enabled, false);
  world.images = true;
  assert.equal((await caller().save({ enabled: true, accepted: true })).enabled, true);
  await assert.rejects(caller().save({ model: 'qwen3-4b' }), { code: 'PRECONDITION_FAILED' });
  assert.equal(getAssistantConfig().model, 'qwen3-1.7b');
});

test('switching it off stops the engines at once', async () => {
  await engine.runJob('llm', ok);
  await engine.runJob('whisper', ok);
  await caller().save({ enabled: false });
  assert.equal(world.running.size, 0);
});

test('Settings can tell what is here, what it would take, and what is running', async () => {
  await engine.runJob('llm', ok);
  const s = await caller().status();
  assert.equal(s.unavailable, null);
  assert.equal(s.recommended.id, 'qwen3-1.7b');
  assert.deepEqual(s.engine, { llm: 'running', whisper: 'idle', queued: 0 });
  assert.equal(s.setUp.state, 'idle');
  assert.deepEqual([s.plainEnglishOn, s.voiceNotesOn], [true, true]);
  const by = Object.fromEntries(s.models.map((m) => [m.id, m]));
  assert.deepEqual([by['qwen3-1.7b']!.ready, by['qwen3-1.7b']!.downloadBytes], [true, 0]);
  assert.deepEqual([by['qwen3-4b']!.ready, by['qwen3-4b']!.downloadBytes], [false, 2_497_280_256]);
});

test('the larger model is not said to fit because the smaller one is loaded', async () => {
  world.totalRam = 8 * GB;
  await engine.runJob('llm', ok);
  world.freeRam = 2 * GB;
  const by = Object.fromEntries((await caller().status()).models.map((m) => [m.id, m]));
  assert.equal(by['qwen3-1.7b']!.warning, null);
  assert.match(by['qwen3-4b']!.warning!, /only 2\.0 GB is free right now/);
});

test('an engine left by a set-up that was cancelled can be removed too', async () => {
  fs.rmSync(models.AI_DIR, { recursive: true });
  assert.equal((await caller().status()).anythingHere, true);
  world.images = false;
  assert.equal((await caller().status()).anythingHere, false);
});

test('REMOVING IT WORKS ON A FULL DISK, where not even a setting can be saved', async (t) => {
  t.mock.method(fs, 'openSync', () => {
    throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
  });
  t.mock.method(fs, 'writeFileSync', () => {
    throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
  });
  await assert.rejects(caller().remove());
  assert.equal(fs.existsSync(models.AI_DIR), false, 'the gigabytes are what matters');
  assert.ok(world.did.includes('remove image ghcr.io/ggml-org/llama.cpp'));
  assert.equal(models.plainEnglishOn(), false);
});

test('removing it takes the containers, the network, the images and the models', async () => {
  await engine.runJob('llm', ok);
  world.did = [];
  await caller().remove();
  assert.deepEqual(world.did, [
    `remove ${LLM}`,
    `remove ${WHISPER}`,
    `disconnect ${NETWORK}`,
    `remove network ${NETWORK}`,
    'remove image ghcr.io/ggml-org/llama.cpp',
    'remove image ghcr.io/ggml-org/whisper.cpp',
  ]);
  assert.equal(fs.existsSync(models.AI_DIR), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'config', 'assistant')), false);
  assert.deepEqual([getAssistantConfig().enabled, getAssistantConfig().voice], [false, false]);
});

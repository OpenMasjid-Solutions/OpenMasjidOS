// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Fetching the assistant's models. A model is a gigabyte from the internet that a program on
 * the masjid's server then reads, so what must never happen is one being used that is not,
 * byte for byte, the one that was reviewed, or this machine being sent somewhere else for it.
 *
 * Hugging Face is a server on this machine, and Docker a stand-in: nothing here goes near
 * the internet.
 */
import { after, before, beforeEach, test as nodeTest, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-ai-download-'));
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

// ── Docker ───────────────────────────────────────────────────────────────────────

const images = new Set<string>();
const pulled: string[] = [];
let pullLines = async function* (ref: string, _signal: AbortSignal): AsyncGenerator<string> {
  images.add(ref);
};
stub('../src/docker/client', {
  docker: {
    getImage: (ref: string) => ({
      inspect: async () => {
        if (!images.has(ref)) throw Object.assign(new Error('no such image'), { statusCode: 404 });
      },
    }),
    pull: async (ref: string, opts: { abortSignal: AbortSignal }) => {
      pulled.push(ref);
      return pullLines(ref, opts.abortSignal);
    },
  },
});
stub('../src/docker/compose', {});
let core: object | null = { id: 'the-core', hostDataDir: '/opt/openmasjid', networks: [] };
stub('../src/docker/update', { coreContainer: async () => core });
stub('../src/stats/collector', { collectStats: async () => ({ memTotal: 16e9, memUsed: 4e9, memCacheCounted: 0, cpuCores: 4 }) });

const { MODEL_FILES, engineImage, hasModel, modelPath, partPath, MODELS_DIR } = req('../src/ai/models') as typeof import('../src/ai/models');
const dl = req('../src/ai/download') as typeof import('../src/ai/download');
const { getAssistantConfig, saveAssistantConfig } = req('../src/store/assistant') as typeof import('../src/store/assistant');
const { AssistantError } = req('../src/ai/errors') as typeof import('../src/ai/errors');
const { withUpdateLock } = req('../src/system/update-lock') as typeof import('../src/system/update-lock');

// ── Hugging Face ─────────────────────────────────────────────────────────────────

/** Stands in for the model: what is pinned is its size and its checksum. */
const GOOD = randomBytes(300_000);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const SIGNATURE = 'X-Amz-Signature=do-not-log-me';
const CDN = `https://cas-bridge.xethub.hf.co/file?${SIGNATURE}`;

type Handler = (url: URL, res: http.ServerResponse, headers: http.IncomingHttpHeaders) => void;
/** What each host was asked for, in order. */
let asked: string[] = [];
let handler: Handler;
const server = http.createServer((q, res) => {
  const url = new URL(`https://${q.headers['x-was-for']}${q.url}`);
  asked.push(url.hostname);
  handler(url, res, q.headers);
});

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(input);
  assert.equal(url.protocol, 'https:');
  assert.equal(init.redirect, 'manual', 'no redirect may be followed without being looked at');
  const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}${url.pathname}${url.search}`;
  return realFetch(here, { ...init, headers: { ...(init.headers as object), 'x-was-for': url.hostname } });
}) as typeof fetch;

const redirect = (to: string): Handler => (_url, res) => void res.writeHead(302, { location: to }).end();
/** The real thing: Hugging Face answers with a signed address on its CDN. */
const viaCdn = (send: (res: http.ServerResponse) => void): Handler => (url, res, headers) =>
  url.hostname === 'huggingface.co' ? redirect(CDN)(url, res, headers) : send(res);

const logged: string[] = [];
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
}

const GB = 1024 ** 3;
let freeDisk = 0;
const realStatfs = fs.statfsSync;
fs.statfsSync = (() => ({ bsize: 1, bavail: freeDisk })) as never;

const alive = setInterval(() => {}, 1_000);
const REAL = { ...dl.__timingForTests };
const quiet = () => new AbortController().signal;
const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await sleep(5);
  assert.ok(what(), 'it never happened');
};
const refusedWith = (code: string) => (e: unknown) => e instanceof AssistantError && e.code === code;
/** Nothing a later message could load, and nothing taking up the disk. */
function nothingLeft(): void {
  assert.equal(hasModel('qwen3-1.7b'), false);
  assert.deepEqual(fs.existsSync(MODELS_DIR) ? fs.readdirSync(MODELS_DIR) : [], []);
}
const fetchIt = (signal = quiet()) => dl.downloadModel(MODEL_FILES['qwen3-1.7b'], signal, () => {});
const finished = async () => {
  await until(() => dl.setUpProgress().state !== 'running');
  return dl.setUpProgress();
};

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
beforeEach(() => {
  fs.rmSync(MODELS_DIR, { recursive: true, force: true });
  images.clear();
  pulled.length = 0;
  asked = [];
  freeDisk = 100 * GB;
  core = { id: 'the-core', hostDataDir: '/opt/openmasjid', networks: [] };
  Object.assign(dl.__timingForTests, REAL);
  Object.assign(MODEL_FILES['qwen3-1.7b'], { bytes: GOOD.length, sha256: sha(GOOD) });
  handler = viaCdn((res) => res.writeHead(200, { 'content-length': GOOD.length }).end(GOOD));
  pullLines = async function* (ref) {
    // As Docker sends it: JSON lines, cut anywhere.
    yield '{"status":"Pulling from ggml-org"}\n{"status":"Downloading","id":"a","progress';
    yield 'Detail":{"current":100}}\n{"status":"Downloading","id":"b","progressDetail":{"current":50}}\n';
    images.add(ref);
  };
});
after(() => {
  clearInterval(alive);
  globalThis.fetch = realFetch;
  fs.statfsSync = realStatfs;
  server.closeAllConnections();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ── what arrives ─────────────────────────────────────────────────────────────────

test('a model that arrives whole is put in place, readable by the engine and by nobody through its folder', async () => {
  const seen: number[] = [];
  await dl.downloadModel(MODEL_FILES['qwen3-1.7b'], quiet(), (n) => seen.push(n));
  assert.equal(hasModel('qwen3-1.7b'), true);
  assert.ok(fs.readFileSync(modelPath('qwen3-1.7b')).equals(GOOD));
  assert.deepEqual(asked, ['huggingface.co', 'cas-bridge.xethub.hf.co']);
  assert.equal(seen.at(-1), GOOD.length);
  assert.equal(fs.existsSync(partPath('qwen3-1.7b')), false);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(modelPath('qwen3-1.7b')).mode & 0o777, 0o644);
    assert.equal(fs.statSync(MODELS_DIR).mode & 0o777, 0o700);
  }
});

test('A CORRUPTED DOWNLOAD IS DELETED AND NEVER USED: one byte wrong is enough', async () => {
  const bad = Buffer.from(GOOD);
  bad[150_000]! ^= 1;
  handler = viaCdn((res) => res.writeHead(200, { 'content-length': bad.length }).end(bad));
  await assert.rejects(fetchIt(), refusedWith('wrong-checksum'));
  nothingLeft();
});

test('AN OVERSIZED DOWNLOAD IS CUT OFF AND DELETED, however much it goes on to send', async () => {
  let gone = false;
  handler = viaCdn((res) => {
    res.writeHead(200); // it does not say how long it is
    res.on('close', () => (gone = true));
    const more = setInterval(() => (res.destroyed ? clearInterval(more) : res.write(GOOD)), 5);
  });
  await assert.rejects(fetchIt(), refusedWith('too-long'));
  nothingLeft();
  await until(() => gone);
});

test('A TRUNCATED DOWNLOAD IS DELETED AND NEVER USED, cut off or ended early', async () => {
  handler = viaCdn((res) => res.writeHead(200).end(GOOD.subarray(0, 200_000)));
  await assert.rejects(fetchIt(), refusedWith('too-short'));
  nothingLeft();

  handler = viaCdn((res) => {
    res.writeHead(200, { 'content-length': GOOD.length });
    res.write(GOOD.subarray(0, 200_000), () => setTimeout(() => res.destroy(), 20));
  });
  await assert.rejects(fetchIt());
  nothingLeft();
});

test('one that says it is another size is refused before a byte is written', async () => {
  handler = viaCdn((res) => res.writeHead(200, { 'content-length': 5 }).end('hello'));
  await assert.rejects(fetchIt(), refusedWith('wrong-size'));
  nothingLeft();
});

test('an old copy of the wrong size does not pass for the model', async () => {
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  fs.writeFileSync(modelPath('qwen3-1.7b'), GOOD.subarray(1));
  assert.equal(hasModel('qwen3-1.7b'), false);
  await fetchIt();
  assert.equal(hasModel('qwen3-1.7b'), true);
});

// ── where it comes from ──────────────────────────────────────────────────────────

test('A REDIRECT TO ANOTHER HOST OR OUT OF HTTPS IS REFUSED, and that address is never asked', async () => {
  for (const to of [
    'https://example.com/model.gguf',
    'http://huggingface.co/model.gguf',
    'https://huggingface.co.example.com/model.gguf',
    'https://evilhuggingface.co/model.gguf',
    'https://evil-hf.co/model.gguf',
    'https://huggingface.co@example.com/model.gguf',
    'https://huggingface.co:8443/model.gguf',
    'https://172.17.0.1/model.gguf',
    'https://localhost/model.gguf',
    'file:///etc/passwd',
    '//example.com/model.gguf',
  ]) {
    asked = [];
    handler = redirect(to);
    await assert.rejects(fetchIt(), refusedWith('foreign-host'), to);
    assert.deepEqual(asked, ['huggingface.co'], to);
    nothingLeft();
  }
});

test('redirects that never end are given up on', async () => {
  handler = redirect('/again');
  await assert.rejects(fetchIt(), refusedWith('too-many-redirects'));
  assert.equal(asked.length, 6);
  nothingLeft();
});

test('an error page is not a model', async () => {
  for (const status of [404, 403, 500]) {
    handler = (_url, res) => void res.writeHead(status, { 'content-length': GOOD.length }).end(GOOD);
    await assert.rejects(fetchIt(), refusedWith(`status-${status}`));
    nothingLeft();
  }
});

test('every model is asked for at Hugging Face, at one exact version, with a checksum', () => {
  for (const m of Object.values(MODEL_FILES)) {
    assert.match(m.url, /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w.-]+$/);
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
  }
});

// ── stopping ─────────────────────────────────────────────────────────────────────

/** Half the model, then silence. */
const halfThenNothing = viaCdn((res) => {
  res.writeHead(200, { 'content-length': GOOD.length });
  res.write(GOOD.subarray(0, 150_000));
});

test('CANCELLING LEAVES NOTHING BEHIND, and is not called a failure', async () => {
  images.add(engineImage('llm')!.ref);
  handler = halfThenNothing;
  await dl.startSetUp('qwen3-1.7b', false);
  await until(() => dl.setUpProgress().receivedBytes > 0);
  assert.equal(fs.existsSync(partPath('qwen3-1.7b')), true);
  assert.equal(hasModel('qwen3-1.7b'), false, 'half a model is not a model');
  await dl.cancelSetUp();
  assert.equal(dl.setUpProgress().state, 'cancelled');
  nothingLeft();
});

test('a download that goes quiet is given up on', async () => {
  dl.__timingForTests.model = 60;
  handler = halfThenNothing;
  await assert.rejects(fetchIt(), refusedWith('stalled'));
  nothingLeft();
});

test('A RESTORE OR A CORE UPDATE STOPS A DOWNLOAD, and none starts during one', async () => {
  images.add(engineImage('llm')!.ref);
  for (const key of ['restore', 'core']) {
    handler = viaCdn((res) => {
      res.writeHead(200, { 'content-length': GOOD.length });
      const more = setInterval(() => (res.destroyed ? clearInterval(more) : res.write(GOOD.subarray(0, 100))), 5);
    });
    await dl.startSetUp('qwen3-1.7b', false);
    await withUpdateLock(key, 'busy', async () => {
      assert.equal((await finished()).state, 'failed');
      assert.match(dl.setUpProgress().message, /busy with an update or a restore/);
      await assert.rejects(dl.startSetUp('qwen3-1.7b', false), refusedWith('updating'));
    });
    nothingLeft();
  }
});

// ── the whole step ───────────────────────────────────────────────────────────────

test('setting up fetches the engine and the model, once, and says how it went', async () => {
  await dl.startSetUp('qwen3-1.7b', false);
  await assert.rejects(dl.startSetUp('qwen3-1.7b', false), refusedWith('busy'), 'one download at a time');
  assert.equal((await finished()).state, 'done');
  assert.deepEqual(pulled, [engineImage('llm')!.ref]);
  assert.equal(hasModel('qwen3-1.7b'), true);

  await dl.startSetUp('qwen3-1.7b', false);
  assert.equal((await finished()).state, 'done');
  assert.equal(pulled.length, 1, 'what is here already is not fetched again');
  assert.equal(asked.length, 2);
});

test('WHAT WAS SET UP IS WHAT THE SWITCH TURNS ON, and setting up never turns it on or swaps one in use', async () => {
  const kept = { enabled: false, confirmReadOnly: false };
  saveAssistantConfig({ ...kept, model: 'qwen3-4b', voice: true });
  await dl.startSetUp('qwen3-1.7b', false);
  assert.equal((await finished()).state, 'done');
  assert.deepEqual(getAssistantConfig(), { ...kept, model: 'qwen3-1.7b', voice: false });

  saveAssistantConfig({ enabled: true, model: 'qwen3-4b' });
  await dl.startSetUp('qwen3-1.7b', false);
  assert.equal((await finished()).state, 'done');
  assert.equal(getAssistantConfig().model, 'qwen3-4b');
  saveAssistantConfig(kept);
});

test('AN ENGINE THAT DID NOT ARRIVE IS NOT CALLED DONE', async () => {
  pullLines = async function* () {
    yield '{"error":"toomanyrequests"}\n';
  };
  await dl.startSetUp('qwen3-1.7b', false);
  assert.equal((await finished()).state, 'failed');
  // Or it ends without a word.
  pullLines = async function* () {
    yield '{"status":"Pulling"}\n';
  };
  await dl.startSetUp('qwen3-1.7b', false);
  assert.equal((await finished()).state, 'failed');
  assert.deepEqual(asked, [], 'and the model is not fetched for an engine that is not here');
  // Docker's own disk may be another one, and full. That is not the internet connection.
  pullLines = async function* () {
    yield '{"error":"failed to register layer: write /usr/lib/x.so: no space left on device"}\n';
  };
  await dl.startSetUp('qwen3-1.7b', false);
  assert.match((await finished()).message, /ran out of storage/);
});

test('NOTHING IS FETCHED THAT WOULD FILL THE DISK', async () => {
  freeDisk = 3 * GB; // it all fits, without the 2 GB to spare
  await assert.rejects(dl.startSetUp('qwen3-1.7b', false), (e: Error) => {
    assert.ok(refusedWith('disk-full')(e));
    assert.match(e.message, /This needs 3\.2 GB of free storage/);
    return true;
  });
  assert.deepEqual([asked, pulled], [[], []]);
});

test('a machine it cannot work on is told so before anything is fetched', async () => {
  core = null;
  await assert.rejects(dl.startSetUp('qwen3-1.7b', false), refusedWith('unavailable'));
  assert.deepEqual([asked, pulled], [[], []]);
});

test('THE SIGNED DOWNLOAD ADDRESS IS NEVER LOGGED OR SHOWN', async () => {
  images.add(engineImage('llm')!.ref);
  for (const bad of [redirect(`https://example.com/x?${SIGNATURE}`), viaCdn((res) => void res.destroy()), viaCdn((res) => res.writeHead(403).end())]) {
    handler = bad;
    await dl.startSetUp('qwen3-1.7b', false);
    assert.equal((await finished()).state, 'failed');
    assert.doesNotMatch(JSON.stringify(dl.setUpProgress()), /https?:|Signature|xethub/);
  }
  assert.ok(logged.some((l) => /the set-up stopped/.test(l)), 'the reason is logged');
  assert.doesNotMatch(logged.join('\n'), /https?:|Signature|xethub/);
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The internet check: what counts as offline, what is only "we could not ask", and that
 * nobody is asked anything about the masjid.
 *
 * NOTHING HERE REACHES THE INTERNET: every connection is an invented one, on an invented clock.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-internet-'));
process.env.OPENMASJID_DATA_DIR = DATA;
const RECORDS = path.join(DATA, '.records');
const req = createRequire(__filename);
const forget = () => fs.rmSync(RECORDS, { recursive: true, force: true });

type Answer = number | 'silent' | { code: string };
interface World {
  answer: (host: string) => Answer;
  asked: string[];
  open: number;
  most: number;
  now: () => { state: string; ms: number | null };
  pass: (ms: number) => Promise<void>;
}

/** OpenMasjidOS just started, on a network that answers as `answer` says. */
async function started(answer: World['answer'], body: (w: World) => Promise<void>): Promise<void> {
  mock.timers.enable({ apis: ['setTimeout'] });
  let ran = 0;
  const clock = mock.method(performance, 'now', () => ran);
  const world: World = {
    answer,
    asked: [],
    open: 0,
    most: 0,
    now: () => core.getInternet(),
    pass: async (ms) => {
      for (const end = ran + ms; ran < end; ) {
        ran += 10;
        mock.timers.tick(10);
        await new Promise((r) => setImmediate(r));
      }
    },
  };
  const connect = mock.method(net, 'connect', ({ host, port }: { host: string; port: number }) => {
    world.asked.push(`${host}:${port}`);
    world.most = Math.max(world.most, ++world.open);
    let gone = false;
    const socket = Object.assign(new EventEmitter(), {
      destroy: () => {
        if (!gone) world.open -= 1;
        gone = true;
      },
    });
    const a = world.answer(host);
    if (typeof a === 'number') setTimeout(() => gone || socket.emit('connect'), a);
    else if (a !== 'silent') setTimeout(() => socket.emit('error', Object.assign(new Error('no'), a)), 10);
    return socket;
  });
  delete req.cache[req.resolve('../src/stats/internet')];
  const core = req('../src/stats/internet') as typeof import('../src/stats/internet');
  try {
    core.startInternetChecks();
    await body(world);
  } finally {
    clock.mock.restore();
    connect.mock.restore();
    mock.timers.reset();
  }
}

test('WORKING, WITH THE TIME IT TOOK, OFFLINE AND BACK, and never two rounds at once', async () => {
  forget();
  await started(
    (host) => (host === '8.8.8.8' ? 20 : 40),
    async (w) => {
      assert.deepEqual(w.now(), { state: 'starting', ms: null }, 'no time before one was measured');
      await w.pass(100);
      assert.deepEqual(w.now(), { state: 'working', ms: 20 });
      assert.deepEqual(w.asked, ['1.1.1.1:443', '8.8.8.8:443'], 'by number, so no name is looked up');

      w.answer = (host) => (host === '8.8.8.8' ? 'silent' : 40);
      await w.pass(40_000);
      assert.deepEqual(w.now(), { state: 'working', ms: 40 }, 'one address silent is not the internet');

      let rounds = 0;
      w.answer = (host) => (host === '8.8.8.8' && ++rounds === 1 ? 'silent' : host === '8.8.8.8' ? 30 : { code: 'ENETUNREACH' });
      await w.pass(36_000);
      assert.equal(w.now().state, 'working', 'a single miss is not an outage');

      w.answer = (host) => (host === '8.8.8.8' ? 'silent' : { code: 'ENETUNREACH' });
      await w.pass(40_000);
      assert.deepEqual(w.now(), { state: 'offline', ms: null }, 'and no time is kept from before');

      w.answer = () => 20;
      await w.pass(20_000);
      assert.deepEqual(w.now(), { state: 'working', ms: 20 });
      assert.equal(w.most, 2);
      assert.equal(w.open, 0, 'nothing is left open');
    },
  );
});

test('A NETWORK THAT NEVER LET THE CHECK THROUGH IS NOT OFFLINE, but one that did is, after a restart too', async () => {
  forget();
  const silent = () => 'silent' as const;
  await started(silent, async (w) => {
    await w.pass(60_000);
    assert.deepEqual(w.now(), { state: 'unknown', ms: null });
    w.answer = () => 10;
    await w.pass(20_000);
    assert.equal(w.now().state, 'working');
  });
  // The power came back, and the router did not.
  await started(silent, async (w) => {
    await w.pass(60_000);
    assert.equal(w.now().state, 'offline');
  });
});

test('NO SOCKET TO SPARE IS OUR OWN TROUBLE, not an outage', async () => {
  forget();
  await started(
    () => 10,
    async (w) => {
      await w.pass(100);
      w.answer = () => ({ code: 'EMFILE' });
      await w.pass(120_000);
      assert.equal(w.now().state, 'working');
    },
  );
});

test('NOBODY IS ASKED WHOSE NETWORK THIS IS, OR WHAT ITS ADDRESS IS', () => {
  const src = path.join(__dirname, '..', 'src');
  for (const f of fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')))
    assert.doesNotMatch(fs.readFileSync(path.join(src, f), 'utf8'), /stat\.ripe\.net|ripestat|ipinfo\.io|whats-my-ip|ipify|ip-api\.com|icanhazip/i, f);
  assert.doesNotMatch(fs.readFileSync(path.join(src, 'stats', 'internet.ts'), 'utf8'), /fetch\(|https?:\/\//);
});

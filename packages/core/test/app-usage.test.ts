// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * What each app is using, and what is filling the disk. Docker is a stub here: what matters
 * is that a figure it did not give is null, never 0, and that nothing it does or fails to do
 * can hang or break the page.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';
import type { DockerDisk } from '../src/docker/client';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-usage-'));
process.env.OPENMASJID_DATA_DIR = DATA;
const req = createRequire(__filename);
const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** One pretend container. `stats` is what Docker answers next; a promise that never settles is a stuck one. */
interface Fake {
  app: string;
  state?: string;
  started?: string;
  stats?: () => unknown;
}
let fakes: Record<string, Fake> = {};
let asked: string[] = [];
let listing: () => Promise<unknown> = () => Promise.resolve([]);
let df: () => unknown = () => ({});

const { docker, readDockerDisk } = req('../src/docker/client') as Pick<typeof import('../src/docker/client'), 'readDockerDisk'> & {
  docker: Record<string, unknown> & { modem: Record<string, unknown> };
};
docker.listContainers = () => {
  asked.push('list');
  return listing();
};
const aborted = (signal: AbortSignal) =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
docker.getContainer = (id: string) => ({
  stats: async (o: Record<string, unknown>) => {
    asked.push(`stats ${id}`);
    assert.deepEqual([o.stream, o['one-shot']], [false, true], 'Docker must not take a second or two per container');
    const answer = fakes[id].stats?.() ?? {};
    if (answer === 'cut') return new Promise(() => {}); // the connection broke half-way: dockerode never says so
    return answer === 'stuck' ? aborted(o.abortSignal as AbortSignal) : answer;
  },
  inspect: async () => ({ State: { StartedAt: fakes[id].started ?? '2026-10-01T08:00:00.123456789Z' } }),
});
docker.modem.dial = (o: { path: string; options: object }, cb: (err: unknown, data: unknown) => void) => {
  asked.push('df');
  assert.equal(o.path, '/system/df?');
  assert.deepEqual(o.options, { verbose: 1 });
  Promise.resolve()
    .then(df)
    .then((d) => cb(null, d), (e) => cb(e, null));
};

// A real request holds the process open; these pretend ones do not.
const open = setInterval(() => {}, 1000);
after(() => clearInterval(open));

const usage = req('../src/stats/usage') as typeof import('../src/stats/usage');

function install(id: string): void {
  const dir = path.join(DATA, 'apps', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, name: id, kind: 'catalog', createdAt: '2026-01-01T00:00:00Z' }));
}
/** A container's counters: `cpu` percent of the whole machine since the read before. */
function counters(cpu: () => number, memory: object = { usage: 100 * MB, stats: { inactive_file: 40 * MB } }) {
  let used = 5e9;
  let machine = 1e12;
  return () => {
    used += cpu() * 1e7;
    machine += 1e9;
    return { cpu_stats: { cpu_usage: { total_usage: used }, system_cpu_usage: machine, online_cpus: 4 }, memory_stats: memory };
  };
}
beforeEach(() => {
  asked = [];
  fakes = {};
  fs.rmSync(path.join(DATA, 'apps'), { recursive: true, force: true });
  listing = async () =>
    Object.entries(fakes).map(([Id, f]) => ({
      Id,
      State: f.state ?? 'running',
      Labels: { 'com.docker.compose.project': f.app.includes('/') ? f.app.slice(1) : `omos-${f.app}` },
    }));
});
const measure = async (o = {}) => new Map((await usage.measureUsage({ settleMs: 1, readMs: 60, ...o })).map((a) => [a.id, a]));

test("an app is its running containers together, as a share of the whole machine's processor", async () => {
  install('donations');
  fakes = {
    a1: { app: 'donations', stats: counters(() => 12.34), started: '2026-10-01T08:00:00.123456789Z' },
    a2: { app: 'donations', stats: counters(() => 3), started: '2026-10-02T09:30:00Z' },
    a3: { app: 'donations', stats: counters(() => 50), state: 'exited', started: '2026-10-03T00:00:00Z' },
    t1: { app: 'cloudflared', stats: counters(() => 50) },
    c1: { app: '/openmasjid', stats: counters(() => 50) },
  };
  assert.deepEqual([...(await measure()).values()], [
    { id: 'donations', cpuPercent: 15.3, memBytes: 120 * MB, startedAt: '2026-10-02T09:30:00.000Z' },
  ]);
  assert.ok(!asked.some((a) => /a3|t1|c1/.test(a)), "a stopped container, and the platform's own, are not asked");
});

test('THE FIRST ANSWER IS MEASURED, never a 0 that means "do not know yet"; later ones use the last reading', async () => {
  install('kiosk');
  let cpu = 8;
  fakes = { k1: { app: 'kiosk', stats: counters(() => cpu) } };
  assert.equal((await measure()).get('kiosk')!.cpuPercent, 8);
  assert.equal(asked.filter((a) => a === 'stats k1').length, 2);
  cpu = 0;
  assert.equal((await measure()).get('kiosk')!.cpuPercent, 0, 'really idle');
  assert.equal(asked.filter((a) => a === 'stats k1').length, 3, 'one read is enough now');
  cpu = 250;
  assert.equal((await measure()).get('kiosk')!.cpuPercent, 100);
  // Restarted: its own counter starts again from nothing.
  fakes.k1.stats = () => ({ cpu_stats: { cpu_usage: { total_usage: 5 }, system_cpu_usage: 9e12 } });
  assert.equal((await measure()).get('kiosk')!.cpuPercent, null);
});

test('memory is what `docker stats` shows; NOTHING FROM DOCKER (a Raspberry Pi) is null, not 0', async () => {
  const memories: [string, object | undefined, number | null][] = [
    ['v1', { usage: 100 * MB, stats: { total_inactive_file: 30 * MB, inactive_file: 5 * MB } }, 70 * MB],
    ['v2', { usage: 100 * MB, stats: { inactive_file: 40 * MB } }, 60 * MB],
    ['odd', { usage: 100 * MB, stats: { inactive_file: 200 * MB } }, 100 * MB],
    ['pi', {}, null],
    ['pi-old', undefined, null],
    ['zero', { usage: 0, stats: {} }, null],
  ];
  for (const [id, memory] of memories) {
    install(id);
    const read = counters(() => 1);
    fakes[id] = { app: id, stats: () => ({ ...read(), memory_stats: memory }) };
  }
  const got = await measure();
  for (const [id, , bytes] of memories) assert.equal(got.get(id)!.memBytes, bytes, id);
  assert.equal(got.get('pi')!.cpuPercent, 1, 'the processor is known all the same');
});

test('a stopped app is nulls, and so is one Docker never started', async () => {
  install('library');
  install('rota');
  fakes = { l1: { app: 'library', state: 'exited' }, r1: { app: 'rota', stats: counters(() => 1), started: '0001-01-01T00:00:00Z' } };
  const got = await measure();
  assert.deepEqual(got.get('library'), { id: 'library', cpuPercent: null, memBytes: null, startedAt: null });
  assert.equal(got.get('rota')!.startedAt, null);
});

test('ONE STUCK CONTAINER HOLDS NOBODY UP, and part of an app is not called the app', async () => {
  install('display');
  install('students');
  fakes = {
    d1: { app: 'display', stats: counters(() => 5) },
    d2: { app: 'display', stats: () => 'stuck' },
    s1: { app: 'students', stats: counters(() => 5) },
    s2: { app: 'students', stats: () => { throw new Error('no such container'); } },
    k1: { app: 'kiosk', stats: () => 'cut' },
    n1: { app: 'notices', stats: counters(() => 5) },
  };
  const from = performance.now();
  const got = await measure();
  assert.ok(performance.now() - from < 1000);
  for (const id of ['display', 'students']) {
    assert.equal(got.get(id)!.cpuPercent, null, id);
    assert.equal(got.get(id)!.memBytes, null, id);
    assert.ok(got.get(id)!.startedAt, 'Docker did say when it started');
  }
  assert.equal(got.get('kiosk')!.cpuPercent, null);
  assert.equal(got.get('notices')!.cpuPercent, 5, 'found by Docker, with no record of ours');
  df = () => new Promise(() => {});
  await assert.rejects(readDockerDisk(20), 'nor does a disk question that was cut off');
});

test('DOCKER UNREACHABLE IS NULLS FOR EVERY APP, not "nothing is installed", and never an error', async () => {
  install('donations');
  install('kiosk');
  const nothing = ['donations', 'kiosk'].map((id) => ({ id, cpuPercent: null, memBytes: null, startedAt: null }));
  listing = () => Promise.reject(new Error('connect ENOENT /var/run/docker.sock'));
  assert.deepEqual([...(await measure()).values()], nothing);
  // Stuck, asked twice: one request stays out, not one per ask.
  listing = () => new Promise(() => {});
  asked = [];
  assert.deepEqual((await Promise.all([measure(), measure()])).map((m) => [...m.values()]), [nothing, nothing]);
  assert.deepEqual(asked, ['list']);
});

// ── The disk ─────────────────────────────────────────────────────────────────

const label = (project: string) => ({ 'com.docker.compose.project': project });
const disk = (o: Partial<DockerDisk> = {}): DockerDisk => ({
  layers: 5 * GB,
  images: [
    { Id: 'core', Size: 1 * GB, SharedSize: 0.2 * GB },
    { Id: 'display', Size: 1.2 * GB, SharedSize: 0.2 * GB },
    { Id: 'kiosk', Size: 1.2 * GB, SharedSize: 0.2 * GB },
    { Id: 'old', Size: 2 * GB, SharedSize: 0 },
  ],
  containers: [
    { ImageID: 'core', Labels: label('openmasjid'), SizeRw: 7 * GB },
    { ImageID: 'display', Labels: label('omos-display'), SizeRw: 0.1 * GB },
    { ImageID: 'kiosk', Labels: label('omos-kiosk') },
    { ImageID: 'old', Labels: label('omos-cloudflared') },
    { ImageID: 'gone', Labels: label('omos-kiosk'), SizeRw: 0.1 * GB },
    { ImageID: 'core', Labels: null },
  ],
  volumes: [
    { Name: 'omos-display_data', UsageData: { Size: 2 * GB } },
    { Name: 'omos-kiosk_data', UsageData: { Size: 1 * GB } },
    { Name: 'omos-kiosk_nas', UsageData: { Size: -1 } },
    { Name: 'omos-cloudflared_x', UsageData: { Size: 9 * GB } },
    { Name: 'somebody-elses', UsageData: { Size: 9 * GB } },
  ],
  ...o,
});
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 10, `${what}: ${a / GB} is not ${b / GB}`);
const si = req('systeminformation') as { fsSize: () => Promise<unknown> };
si.fsSize = async () => [{ mount: path.parse(DATA).root, size: 100 * GB, used: 20 * GB, available: 46 * GB }];
const storage = req('../src/stats/storage') as typeof import('../src/stats/storage');

test('the disk is split into apps, their data, the rest and what is free, and it adds up', () => {
  const s = storage.splitStorage(disk(), { used: 20 * GB, total: 50 * GB }, 0.5 * GB)!;
  // Each app's own 1 GB, the 0.2 GB both are built on ONCE, and 0.2 GB of containers' files.
  near(s.apps, 2.4 * GB, 'apps');
  near(s.data, 3.5 * GB, 'data: the two volumes and our own folder');
  near(s.system, 14.1 * GB, 'system');
  assert.equal(s.free, 30 * GB);
  assert.equal(s.total, 50 * GB, 'the total the dashboard shows');
  near(s.apps + s.data + s.system + s.free, s.total, 'the parts');
});

test('no app images, or sizes Docker did not work out, are still no more than Docker has', () => {
  const s = storage.splitStorage(disk({ images: disk().images.map((i) => ({ ...i, SharedSize: -1 })), layers: 2 * GB }), { used: 20 * GB, total: 50 * GB }, 0)!;
  near(s.apps, 2.2 * GB, 'apps');
  const none = storage.splitStorage(disk({ containers: [], volumes: [] }), { used: 20 * GB, total: 50 * GB }, 0)!;
  assert.deepEqual([none.apps, none.data, none.system], [0, 0, 20 * GB]);
});

test('PARTS THAT ARE MORE THAN IS USED ARE NOT ON THIS DISK: no answer, never a negative one', () => {
  assert.equal(storage.splitStorage(disk(), { used: 5 * GB, total: 50 * GB }, 0), null);
});

test('a disk filled into the reserve is full, and still adds up', () => {
  const s = storage.splitStorage(disk(), { used: 12 * GB, total: 11 * GB }, 0)!;
  assert.deepEqual([s.free, s.total], [0, 12 * GB]);
  near(s.apps + s.data + s.system, 12 * GB, 'the parts');
});

test('IT IS MEASURED IN THE BACKGROUND, ONCE, AND KEPT TEN MINUTES', async () => {
  const statfs = fs.statfsSync;
  const { getStorage } = storage;
  let blocks = (_p: string) => 1000;
  let free = (_p: string) => 400;
  (fs as { statfsSync: unknown }).statfsSync = (p: string) => ({ bsize: 4096, blocks: blocks(p), bfree: free(p) });
  const pause = () => new Promise((r) => setTimeout(r, 200));
  const until = async (done: () => unknown) => {
    for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(done());
  };
  const dfs = () => asked.filter((a) => a === 'df').length;
  const minutes = (n: number) => performance.now() + n * 60_000;
  try {
    // Docker 28 and before.
    const { layers, images, containers, volumes } = disk();
    let answer: (() => void) | undefined;
    df = () => new Promise((ok) => (answer = () => ok({ LayersSize: layers, Images: images, Containers: containers, Volumes: volumes })));
    assert.equal(getStorage(), null, 'not measured yet');
    await until(() => answer);
    assert.equal(getStorage(minutes(60)), null);
    await pause();
    assert.equal(dfs(), 1, 'never two at once, however slow Docker is');
    answer!();
    await until(() => getStorage());
    const first = getStorage()!;
    assert.equal(first.total, 50 * GB);
    assert.ok(Date.now() - Date.parse(first.measuredAt) < 60_000);
    assert.equal(getStorage(minutes(9)), first);
    assert.equal(dfs(), 1, 'kept for ten minutes');

    // Docker 29: the same under other names, and no list at all for what there is none of.
    df = () => ({ ImageUsage: { TotalSize: layers, Items: images }, ContainerUsage: { Items: containers }, VolumeUsage: {} });
    assert.equal(getStorage(minutes(11)), first, 'the last answer stands while the next is measured');
    await until(() => getStorage() !== first);
    assert.equal(getStorage()!.apps, first.apps);
    assert.ok(getStorage()!.data < first.data);

    // Docker says no: that is null, and it is asked again sooner.
    df = () => { throw new Error('a disk usage operation is already running'); };
    getStorage(minutes(11));
    await until(() => getStorage() === null);
    await pause();
    df = () => ({ LayersSize: 0, Images: null, Containers: null, Volumes: null });
    getStorage(minutes(2));
    await pause();
    assert.equal(dfs(), 4);
    assert.equal(getStorage(), null, 'an answer with no figures is not "nothing is used"');

    // Docker's own store on another disk: its parts would be taken off the wrong one.
    df = () => ({ LayersSize: layers, Images: images, Containers: containers, Volumes: volumes });
    blocks = (p) => (p === '/' ? 500 : 1000);
    getStorage(minutes(2));
    await pause();
    assert.equal(getStorage(), null);
    assert.equal(dfs(), 4, 'and Docker is not even asked');
    blocks = () => 1000;
    free = (p) => (p === '/' ? 900 : 400); // a second disk of the same model
    getStorage(minutes(4));
    await pause();
    assert.equal(getStorage(), null);
    assert.equal(dfs(), 4);
    free = (p) => (p === '/' ? 401 : 400); // the same one, written to between the two questions
    getStorage(minutes(11));
    await until(() => getStorage());
    assert.equal(getStorage(minutes(60)), null, 'an answer from a visit long before is not shown as now');
    await pause();
  } finally {
    fs.statfsSync = statfs;
  }
});

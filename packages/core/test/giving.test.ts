// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * `giving.stats` (src/giving/collect.ts): the platform asking each app that takes donations for
 * its totals, and adding them together. Real loopback servers stand in for the apps, with real
 * records in a temporary data dir; only Docker's container list is swapped.
 *
 * What must hold: this is money, so a reply that is wrong anywhere is not used at all, an app that
 * could not answer is named as missing rather than counted as nothing, two currencies are never
 * added together, and no figure reaches the log. (That another app cannot ask is in
 * topology.test.ts, with the one rule for both.)
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { GivingRange } from '../src/giving/collect';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-giving-'));
process.env.OPENMASJID_DATA_DIR = dataDir;
process.env.OPENMASJID_APP_PROXY_TARGET = '127.0.0.1';

const req = createRequire(__filename);
const { docker } = req('../src/docker/client') as { docker: { listContainers: unknown } };
const manager = req('../src/apps/manager') as typeof import('../src/apps/manager');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const { log } = req('../src/logger') as typeof import('../src/logger');

/** collect.ts with nothing remembered: its answers and its log. */
function fresh(): typeof import('../src/giving/collect') {
  delete req.cache[req.resolve('../src/fabric/ask')];
  delete req.cache[req.resolve('../src/giving/collect')];
  return req('../src/giving/collect') as typeof import('../src/giving/collect');
}

type Handler = (res: http.ServerResponse) => void;
interface Served {
  port: number;
  seen: { url?: string; method?: string; headers: http.IncomingHttpHeaders; body: string }[];
}
const servers: http.Server[] = [];
function serve(respond: Handler): Promise<Served> {
  const seen: Served['seen'] = [];
  const server = http.createServer((rq, rs) => {
    let body = '';
    rq.on('data', (c: Buffer) => (body += c.toString('utf8')));
    rq.on('end', () => {
      seen.push({ url: rq.url, method: rq.method, headers: rq.headers, body });
      respond(rs);
    });
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, seen }));
  });
}
const json =
  (body: unknown, status = 200): Handler =>
  (res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

let containers: Record<string, unknown>[] = [];
let made = 0;

/** An installed app that says `how`: its record, and what Docker says of it. Installed in the order made. */
async function install(id: string, how: unknown, o: { provides?: string[]; running?: boolean; name?: string } = {}): Promise<Served> {
  const served = await serve(typeof how === 'function' ? (how as Handler) : json(how));
  const dir = path.join(dataDir, 'apps', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'meta.json'),
    JSON.stringify({
      id,
      name: o.name ?? id,
      kind: 'catalog',
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, made++)).toISOString(),
      fabricProvides: o.provides ?? ['giving-stats'],
      ssoSecret: `the-own-secret-of-${id}`,
    }),
  );
  containers.push({
    Labels: { 'com.docker.compose.project': `omos-${id}` },
    State: o.running === false ? 'exited' : 'running',
    Ports: o.running === false ? [] : [{ PublicPort: served.port, PrivatePort: 80, Type: 'tcp' }],
  });
  manager.invalidateFabricIndex();
  return served;
}

const STEPS = { '24h': [24, 3_600_000], '7d': [7, 86_400_000], '30d': [30, 86_400_000] } as const;
const START = Date.UTC(2026, 11, 1);

/** A reply in the contract's shape. Bucket `i` is `each * i`, so a bucket in the wrong place shows. */
function said(o: { range?: GivingRange; each?: number; from?: number } & Record<string, unknown> = {}) {
  const { range = '7d', each = 100, from = START, ...over } = o;
  const [n, step] = STEPS[range];
  const series = Array.from({ length: n }, (_, i) => ({ at: new Date(from + i * step).toISOString(), totalMinor: each * i, count: i }));
  return { v: 1, currency: 'usd', testMode: false, todayMinor: series.at(-1)!.totalMinor, monthMinor: each * 1_000, series, ...over };
}

let warnings: string[] = [];
const realWarn = log.warn;
after(() => {
  log.warn = realWarn;
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(path.join(dataDir, 'apps'), { recursive: true, force: true });
  containers = [];
  docker.listContainers = async () => containers;
  warnings = [];
  log.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
});

// ── who is asked, and how ────────────────────────────────────────────────────────

test('each app that takes donations is asked once, as the platform, with its OWN secret', async () => {
  const donations = await install('donations', said({ range: '30d' }), { provides: ['appeals', 'giving-stats'], name: 'OpenMasjid Donations' });
  const kiosk = await install('kiosk', said({ range: '30d' }), { name: 'OpenMasjid Kiosk' });
  const display = await install('display', said({ range: '30d' }), { provides: ['topology'] });

  const r = await fresh().collectGiving('30d');

  assert.equal(r.installed, 2);
  assert.deepEqual(r.totals.map((t) => t.apps), [['OpenMasjid Donations', 'OpenMasjid Kiosk']]);
  assert.equal(display.seen.length, 0, 'an app that does not declare the capability is never asked');
  for (const [id, app] of Object.entries({ donations, kiosk })) {
    assert.equal(app.seen.length, 1);
    const call = app.seen[0]!;
    assert.equal(`${call.method} ${call.url}`, 'POST /fabric/giving/stats');
    assert.deepEqual(JSON.parse(call.body), { v: 1, range: '30d' });
    assert.equal(call.headers['content-type'], 'application/json');
    assert.equal(call.headers['x-openmasjid-app-secret'], `the-own-secret-of-${id}`);
    assert.equal(call.headers['x-openmasjid-caller-app'], 'omos:platform');
    assert.equal(call.headers.cookie, undefined);
  }
});

test('NO GIVING APP is nothing at all, and an older Donations that does not declare it is not guessed from its name', async () => {
  const nothing = { installed: 0, totals: [], missing: [] };
  assert.deepEqual(await fresh().collectGiving('7d'), nothing);
  const old = await install('donations', said(), { provides: ['appeals'] });
  assert.deepEqual(await fresh().collectGiving('7d'), nothing);
  assert.equal(old.seen.length, 0);
});

// ── adding them together ─────────────────────────────────────────────────────────

test('THE SAME CURRENCY IS ADDED BUCKET BY BUCKET, BY PLACE: the hours of one start 30 minutes after the other', async () => {
  // Donations uses whole UTC hours, Kiosk the masjid's own: half past, for a masjid in India.
  await install('donations', said({ range: '24h', each: 100, todayMinor: 5_000, monthMinor: 70_000 }), { name: 'Donations' });
  await install('kiosk', said({ range: '24h', each: 7, from: START + 30 * 60_000, todayMinor: 40, monthMinor: 600 }), { name: 'Kiosk' });

  const r = await fresh().collectGiving('24h');

  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.totals, [
    {
      currency: 'usd',
      decimals: 2,
      apps: ['Donations', 'Kiosk'],
      testApps: [],
      today: 5_040,
      month: 70_600,
      series: Array.from({ length: 24 }, (_, i) => ({ at: new Date(START + i * 3_600_000).toISOString(), total: 107 * i, count: 2 * i })),
    },
  ]);
});

test('TWO CURRENCIES ARE NEVER ADDED: one total each, in the order the apps were installed', async () => {
  await install('small', said({ currency: 'kwd', each: 1 }));
  await install('large', said({ currency: 'jpy', each: 90_000 }));
  await install('third', said({ currency: 'usd', each: 5 }));
  await install('also-small', said({ currency: 'kwd', each: 2 }));
  const r = await fresh().collectGiving('7d');
  assert.deepEqual(
    r.totals.map((t) => [t.currency, t.decimals, t.apps, t.month, t.series[6]!.total]),
    [
      ['kwd', 3, ['small', 'also-small'], 3_000, 18],
      ['jpy', 0, ['large'], 90_000_000, 540_000],
      ['usd', 2, ['third'], 5_000, 30],
    ],
  );
  assert.equal(r.installed, 4);
});

test('TEST MODE names the app that is in it, and only in its own currency', async () => {
  await install('donations', said(), { name: 'Donations' });
  await install('kiosk', said({ testMode: true }), { name: 'Kiosk' });
  await install('abroad', said({ currency: 'gbp' }), { name: 'Abroad' });
  const r = await fresh().collectGiving('7d');
  assert.deepEqual(r.totals.map((t) => [t.currency, t.apps, t.testApps]), [
    ['usd', ['Donations', 'Kiosk'], ['Kiosk']],
    ['gbp', ['Abroad'], []],
  ]);
});

test('MORE GIVEN BACK THAN TAKEN is below zero, and stays below zero', async () => {
  const back = said({ each: 0, todayMinor: -2_500, monthMinor: -40_000 });
  back.series[6] = { ...back.series[6]!, totalMinor: -2_500, count: 1 };
  await install('donations', back);
  await install('kiosk', said({ each: 100, todayMinor: 600, monthMinor: 1_000 }));
  const [t] = (await fresh().collectGiving('7d')).totals;
  assert.deepEqual([t!.today, t!.month, t!.series[6]!.total, t!.series[6]!.count, t!.series[5]!.total], [-1_900, -39_000, -1_900, 7, 500]);
});

// ── an app that did not answer is missing, never zero ────────────────────────────

test('ONE APP STOPPED, TOO OLD, SLOW OR BROKEN is named, and leaves the others alone', async () => {
  const month = said({ range: '30d' });
  const bucket = (i: number, change: object) => ({ ...month, series: month.series.map((b, at) => (at === i ? { ...b, ...change } : b)) });
  const { currency: _currency, ...noCurrency } = month;
  const cases: Record<string, unknown> = {
    slow: () => undefined,
    error: json({ error: 'You were given 4242 usd' }, 500),
    refused: json({ error: 'Not authorized.' }, 401),
    'bad-range': json({ error: 'Unknown range.' }, 400),
    html: '<!doctype html>',
    'other-version': { ...month, v: 2 },
    'no-version': { ...month, v: undefined },
    'twenty-nine': { ...month, series: month.series.slice(1) },
    'thirty-one': { ...month, series: [...month.series, { at: new Date(START + 30 * 86_400_000).toISOString(), totalMinor: 1, count: 1 }] },
    'another-range': said({ range: '24h' }),
    'newest-first': { ...month, series: [...month.series].reverse() },
    float: bucket(4, { totalMinor: 12.5 }),
    huge: bucket(4, { totalMinor: 2 ** 53 }),
    'text-total': bucket(4, { totalMinor: '100' }),
    'no-total': bucket(4, { totalMinor: null }),
    'half-a-gift': bucket(4, { count: 0.5 }),
    'less-than-no-gifts': bucket(4, { count: -1 }),
    'no-time': bucket(4, { at: 'yesterday' }),
    'no-such-day': bucket(4, { at: '2026-02-30T00:00:00.000Z' }),
    'float-today': { ...month, todayMinor: 0.1 },
    'huge-month': { ...month, monthMinor: 1e300 },
    'no-currency': noCurrency,
    'long-currency': { ...month, currency: 'dollars' },
    'capital-currency': { ...month, currency: 'USD' },
    'maybe-test': { ...month, testMode: 'false' },
    list: [month],
    nothing: 'null',
  };
  for (const [id, how] of Object.entries(cases)) await install(id, how);
  const off = await install('off', month, { running: false });
  await install('old', json({ error: 'Not found' }, 404));
  await install('older', json({ error: 'Please sign in.' }, 401)); // no such route: its sign-in answers
  await install('good', said({ range: '30d', each: 3 }));

  const started = performance.now();
  const r = await fresh().collectGiving('30d', { appTimeoutMs: 300 });
  assert.ok(performance.now() - started < 2_000, 'side by side, and nobody is waited for longer than the limit');

  assert.deepEqual(
    Object.fromEntries(r.missing.map((m) => [m.id, m.why])),
    { ...Object.fromEntries(Object.keys(cases).map((id) => [id, 'unreachable'])), off: 'stopped', old: 'too-old', older: 'too-old' },
  );
  assert.equal(r.installed, Object.keys(cases).length + 4);
  assert.equal(off.seen.length, 0);
  assert.equal(r.totals.length, 1);
  assert.deepEqual([r.totals[0]!.apps, r.totals[0]!.month, r.totals[0]!.series[29]!.total], [['good'], 3_000, 87], 'nothing of a bad reply is used');
});

test('COULD NOT ASK DOCKER is "unreachable": never "stopped", and never "no app installed"', async () => {
  const s = await install('donations', said(), { name: 'OpenMasjid Donations' });
  const cannotAsk = { installed: 1, totals: [], missing: [{ id: 'donations', name: 'OpenMasjid Donations', why: 'unreachable' }] };
  docker.listContainers = async () => {
    throw new Error('connect ENOENT /var/run/docker.sock');
  };
  assert.deepEqual(await fresh().collectGiving('7d'), cannotAsk);
  docker.listContainers = () => new Promise(() => undefined);
  assert.deepEqual(await fresh().collectGiving('7d', { dockerTimeoutMs: 30 }), cannotAsk);
  assert.equal(s.seen.length, 0);
});

// ── one answer, shared ───────────────────────────────────────────────────────────

test('however many tabs ask, each range is asked for once in 15 seconds', async () => {
  let range: GivingRange = '7d';
  const s = await install('donations', (res: http.ServerResponse) => json(said({ range }))(res));
  const { getGiving } = fresh();
  const [a, b] = await Promise.all([getGiving('7d'), getGiving('7d')]);
  assert.equal(a, b);
  await getGiving('7d', performance.now() + 14_900);
  assert.equal(s.seen.length, 1);
  range = '24h';
  assert.equal((await getGiving('24h')).totals[0]!.series.length, 24, 'and never answered with another range');
  assert.equal(s.seen.length, 2);
  range = '7d';
  await getGiving('7d', performance.now() + 15_100);
  assert.equal(s.seen.length, 3);
});

// ── who may see it, and what is written down ─────────────────────────────────────

test('giving.stats needs somebody signed in, and a range it knows', async () => {
  const s = await install('donations', said());
  const { appRouter } = req('../src/trpc/router') as typeof import('../src/trpc/router');
  const { token, csrf } = sessions.createSession('admin', sessions.currentCredential());
  const admin = { username: 'admin', sessionToken: token, csrf, handedOver: false };
  const as = (ctx: object, range = '7d') => appRouter.createCaller(ctx as never).giving.stats({ range } as never);
  await assert.rejects(as({ ...admin, username: null }), /sign in/);
  await assert.rejects(as({ ...admin, csrf: 'not-the-key' }), /sign in/);
  await assert.rejects(as({ ...admin, handedOver: true }), /sign in/, 'from outside, only while remote administration is on');
  await assert.rejects(as(admin, '1y'), { code: 'BAD_REQUEST' });
  assert.equal(s.seen.length, 0);
  assert.equal((await as(admin)).totals[0]!.month, 100_000);
});

test('NO FIGURE, CURRENCY OR WORD OF A REPLY IS LOGGED, and the same trouble is written down once', async () => {
  await install('cut-off', json(`{"v":1,"currency":"usd","todayMinor":424242`));
  await install('failing', json({ error: 'You were given 424242 usd' }, 500));
  await install('float', said({ monthMinor: 4242.42 }));
  await install('fine', said({ monthMinor: 424_242 }));
  const { collectGiving } = fresh();
  for (let i = 0; i < 3; i++) assert.equal((await collectGiving('7d')).totals[0]!.month, 424_242);
  assert.deepEqual(warnings.sort(), ['Giving: cut-off (bad_response).', 'Giving: failing (http_500).', 'Giving: float (bad_response).']);
});

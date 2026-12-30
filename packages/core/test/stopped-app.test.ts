// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * `GET /open/<app>` for an app that is stopped, through the real static UI: a link from another
 * app lands on the page that can start it, and only for somebody signed in.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-stopped-'));
process.env.OPENMASJID_DATA_DIR = DATA;
process.env.OPENMASJID_APP_PROXY_TARGET = 'localhost';

const req = createRequire(__filename);
const Fastify = req('fastify') as typeof import('fastify').default;
const { registerStaticUI } = req('../src/api/static-ui') as typeof import('../src/api/static-ui');
const { appAnswers } = req('../src/apps/manager') as typeof import('../src/apps/manager');
const sessions = req('../src/auth/sessions') as typeof import('../src/auth/sessions');
const { docker } = req('../src/docker/client') as { docker: { listContainers: unknown } };

const UI = path.join(DATA, 'ui');
fs.mkdirSync(UI);
fs.writeFileSync(path.join(UI, 'index.html'), '<title>OpenMasjidOS</title>');
for (const id of ['display', 'kiosk']) {
  fs.mkdirSync(path.join(DATA, 'apps', id), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'apps', id, 'meta.json'), JSON.stringify({ id, name: id, kind: 'catalog', createdAt: '2026-01-01T00:00:00.000Z' }));
}
const container = (id: string, State: string, port?: number) => ({
  Labels: { 'com.docker.compose.project': `omos-${id}` },
  State,
  Ports: port ? [{ PublicPort: port }] : [],
});
/** Display is stopped, Kiosk is on. */
const usual = async () => [container('display', 'exited'), container('kiosk', 'running', 8086)];
docker.listContainers = usual;

const server = Fastify();
before(() => registerStaticUI(server, UI));
after(() => server.close());
const signedIn = { cookie: `omos_session=${sessions.createSession('admin', sessions.currentCredential()).token}` };
const open = (url: string, headers: Record<string, string> = signedIn) => server.inject({ method: 'GET', url, headers });

test('A LINK TO AN APP THAT IS STOPPED LANDS ON THE PAGE THAT CAN START IT, with the place it asked for', async () => {
  const plain = await open('/open/display');
  assert.equal(plain.statusCode, 302);
  assert.equal(plain.headers.location, '/app/display');
  assert.equal(plain.headers['cache-control'], 'no-store', 'it may be on again in a minute');
  const place = '/?screen=tv-main&open=change';
  const placed = await open(`/open/display?to=${encodeURIComponent(place)}`);
  assert.equal(placed.headers.location, `/app/display?to=${encodeURIComponent(place)}`);
  // A place no link may ask for is dropped, whatever it is.
  for (const to of ['https://example.org', '//example.org', '/a\r\nset-cookie: x=1']) {
    assert.equal((await open(`/open/display?to=${encodeURIComponent(to)}`)).headers.location, '/app/display', to);
  }
  assert.equal((await open('/open/display?to=/a&to=/b')).headers.location, '/app/display');
});

test('ONE THAT IS ON, NOT HERE, OR COULD NOT BE ASKED ABOUT gets the dashboard, which says which', async () => {
  for (const url of ['/open/kiosk', '/open/nothing-here', '/open/..%2fx', '/open/UPPER', '/app/display']) {
    const r = await open(url);
    assert.equal(r.statusCode, 200, url);
    assert.match(r.body, /OpenMasjidOS/, url);
  }
  docker.listContainers = () => Promise.reject(new Error('docker is busy'));
  try {
    assert.equal((await open('/open/display')).statusCode, 200, 'a failure to ask is not "stopped"');
  } finally {
    docker.listContainers = usual;
  }
});

test('A STRANGER IS TOLD NOTHING ABOUT WHICH APPS ARE HERE', async () => {
  const cookies: Record<string, string>[] = [{}, { cookie: 'omos_session=made-up' }, { ...signedIn, 'cf-ray': 'abc-LHR' }];
  for (const headers of cookies) {
    const [stopped, missing] = [await open('/open/display', headers), await open('/open/nothing-here', headers)];
    assert.equal(stopped.statusCode, 200);
    assert.equal(stopped.body, missing.body);
  }
});

test('A STARTED APP IS NOT OPENED UNTIL ITS PAGE ANSWERS', async () => {
  const app = http.createServer((_q, r) => r.writeHead(503).end());
  await new Promise<void>((done) => app.listen(0, () => done()));
  const { port } = app.address() as AddressInfo;
  docker.listContainers = async () => [container('display', 'running', port), container('kiosk', 'running')];
  try {
    assert.equal(await appAnswers('display'), true, 'any answer will do: it is there');
    assert.equal(await appAnswers('kiosk'), true, 'one with no web page is not waited for');
    app.closeAllConnections();
    await new Promise((done) => app.close(done));
    assert.equal(await appAnswers('display'), false, 'running, and nobody at the door yet');
    docker.listContainers = usual;
    assert.equal(await appAnswers('display'), false);
  } finally {
    docker.listContainers = usual;
    app.close();
  }
});

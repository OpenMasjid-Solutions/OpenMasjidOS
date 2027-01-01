// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * A whole OpenMasjidOS for the One Dashboard tests (embed*.test.ts): the REAL daemon as its own
 * process, with a stand-in for Docker and stand-ins for the apps. Nothing in the daemon is
 * stubbed, because what these tests are about is what really goes over each port.
 */
import fs from 'node:fs';
import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { parse } from 'yaml';

const CORE = path.join(__dirname, '..');
export const HOST = '127.0.0.1';

/** Our own apps' real compose files: what the gate has to let through. */
const composes = parse(fs.readFileSync(path.join(__dirname, 'fixtures/official-composes.yml'), 'utf8')) as Record<string, string>;
export const officialComposes = (id: string) => Object.keys(composes).filter((k) => k.startsWith(`${id}@`)).map((k) => composes[k]!);
export const officialCompose = (id: string) => officialComposes(id)[0]!;

/** The five apps that can be shown inside the dashboard. */
export const APPS = ['display', 'donations', 'kiosk', 'students', 'companion'] as const;
export type AppId = (typeof APPS)[number];

export interface Seen {
  app: AppId;
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
}
export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

const secretOf = (id: string) => `the-fabric-secret-of-${id}`;

const free = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer().once('error', () => resolve(false));
    s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)));
  });
async function freePorts(count: number): Promise<number> {
  for (;;) {
    const first = 20_000 + Math.floor(Math.random() * 12_000);
    const all = await Promise.all(Array.from({ length: count }, (_, i) => free(first + i)));
    if (all.every(Boolean)) return first;
  }
}

/** One HTTPS request, to any port of the machine, with exactly these headers. */
export function ask(port: number, url: string, headers: Record<string, string> = {}, method = 'GET', body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const r = https.request({ host: HOST, port, path: url, method, headers, rejectUnauthorized: false, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c: string) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

export async function startBox(page: (req: http.IncomingMessage, res: http.ServerResponse, app: AppId) => boolean = () => false, uiDir?: string) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-embed-'));
  // What a masjid has: ten ports for apps, and here four of them are apps' own.
  const base = await freePorts(12);
  const [tls, front, min] = [base, base + 1, base + 2];

  // ── the apps ──
  const seen: Seen[] = [];
  const live = new Set<net.Socket>();
  const theirs = {} as Record<AppId, http.Server>;
  const ports = {} as Record<AppId, number>;
  for (const app of APPS) {
    const server = (theirs[app] = http.createServer((req, res) => {
      seen.push({ app, method: req.method!, url: req.url!, headers: req.headers });
      if (page(req, res, app)) return;
      res.writeHead(200, {
        'content-type': 'text/plain',
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': "default-src 'self'; frame-ancestors 'self' https://evil.test",
        'referrer-policy': 'unsafe-url',
        'strict-transport-security': 'max-age=1',
        'clear-site-data': '"cookies"',
        'set-cookie': ['omos_session=planted; Path=/', '__Host-omos_session=planted; Path=/; Secure', `${app}_sid=abc; Path=/; HttpOnly; Secure`],
      });
      res.end(app);
    }));
    server.on('upgrade', (req, socket) => {
      seen.push({ app, method: 'UPGRADE', url: req.url!, headers: req.headers });
      live.add(socket as net.Socket);
      socket.on('error', () => {}).on('close', () => live.delete(socket as net.Socket));
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: omos_session=planted\r\n\r\nhello');
    });
    await new Promise<void>((r) => server.listen(0, HOST, r));
    ports[app] = (server.address() as AddressInfo).port;
  }

  // ── Docker ──
  const running = new Map<AppId, boolean>(APPS.map((id) => [id, true]));
  const docker = http.createServer((req, res) => {
    const list = req.url!.includes('/containers/json')
      ? [...running].map(([id, on]) => ({
          Id: id,
          State: on ? 'running' : 'exited',
          Labels: { 'com.docker.compose.project': `omos-${id}` },
          Ports: on ? [{ PublicPort: ports[id] }] : [],
        }))
      : null;
    res.writeHead(list ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(list ?? { message: 'no' }));
  });
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\omos-embed-${base}` : path.join(data, 'docker.sock');
  await new Promise<void>((r) => docker.listen(socket, r));

  // ── what is installed ──
  const appDir = (id: string) => path.join(data, 'apps', id);
  /** Every one but Display has an HTTPS address of its own too, as an app that takes cards does. */
  const direct = (id: string) => (APPS.indexOf(id as AppId) > 0 ? min + APPS.indexOf(id as AppId) - 1 : undefined);
  function install(id: string, meta: Record<string, unknown> = {}, compose = officialCompose(id)) {
    fs.mkdirSync(appDir(id), { recursive: true });
    fs.writeFileSync(path.join(appDir(id), 'compose.yml'), compose);
    fs.writeFileSync(
      path.join(appDir(id), 'meta.json'),
      JSON.stringify({ id, name: `OpenMasjid ${id}`, kind: 'catalog', version: '1.0.0', createdAt: new Date().toISOString(), sso: true, ssoSecret: secretOf(id), ...(direct(id) && { https: true, httpsPort: direct(id) }), ...meta }),
    );
  }
  for (const id of APPS) install(id);
  // As a masjid that had the trial switched off left it.
  fs.mkdirSync(path.join(data, 'config'), { recursive: true });
  fs.writeFileSync(path.join(data, 'config', 'settings.json'), JSON.stringify({ oneDashboardPilot: false }));

  // ── the platform ──
  let log = '';
  const nowhere = 'http://127.0.0.1:9/';
  const core: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: CORE,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: 'production', // as the image runs it: where a request came from is only checked there
      OPENMASJID_DATA_DIR: data,
      OPENMASJID_HOST: HOST,
      OPENMASJID_PORT: String(front),
      OPENMASJID_TLS_PORT: String(tls),
      OPENMASJID_APP_TLS_MIN: String(min),
      OPENMASJID_APP_TLS_MAX: String(min + 9),
      OPENMASJID_APP_PROXY_TARGET: HOST,
      OPENMASJID_CATALOG_URL: nowhere,
      OPENMASJID_CHANGELOG_URL: nowhere,
      OPENMASJID_VERSION_CHECK_URL: nowhere,
      DOCKER_SOCKET: socket,
      ...(uiDir && { OPENMASJID_UI_DIR: uiDir }),
    },
  });
  for (const s of [core.stdout!, core.stderr!]) s.setEncoding('utf8').on('data', (c: string) => (log += c));

  async function close() {
    core.kill();
    if (core.exitCode === null && core.signalCode === null) await new Promise((r) => core.once('exit', r));
    for (const s of live) s.destroy();
    for (const s of Object.values(theirs)) s.closeAllConnections(), s.close();
    docker.closeAllConnections();
    docker.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  }

  for (let i = 0; ; i++) {
    if (await ask(tls, '/api/health').then((a) => a.status === 200, () => false)) break;
    if (i > 240 || core.exitCode !== null) {
      await close();
      throw new Error(`the daemon did not start:\n${log.slice(-3000)}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  const origin = `https://${HOST}:${tls}`;
  /** Call the dashboard's API, as the browser of whoever holds this sign-in does. */
  async function call(who: { cookie: string; key: string } | null, name: string, input?: unknown, more: Record<string, string> = {}) {
    const query = input === undefined;
    const a = await ask(
      tls,
      `/trpc/${name}`,
      { ...(who && { cookie: who.cookie, 'x-omos-csrf': who.key }), ...(!query && { 'content-type': 'application/json', origin }), ...more },
      query ? 'GET' : 'POST',
      query ? undefined : JSON.stringify(input),
    );
    return { ...a, data: JSON.parse(a.body).result?.data };
  }
  const signedIn = (a: Answer & { data: { csrf: string } }) => {
    const cookie = a.headers['set-cookie']![0]!.split(';')[0]!;
    return { cookie, key: a.data.csrf, session: cookie.slice('omos_session='.length) };
  };
  const account = { name: 'admin', email: 'admin@example.org', password: 'correct horse battery' };
  const admin = signedIn(await call(null, 'auth.setup', account));
  const signIn = async () => signedIn(await call(null, 'auth.login', { username: account.name, password: account.password }));

  type Listed = { id: string; framePort?: number };
  const apps = async (more?: Record<string, string>): Promise<Listed[]> => (await call(admin, 'apps.list', undefined, more)).data;
  return {
    data, tls, front, min, origin, ports, direct, seen, live, running, admin, signIn, call, install, apps, close,
    log: () => log,
    framePort: async (id: AppId = 'display') => (await apps()).find((a) => a.id === id)?.framePort,
    /** Every port closed, as when none of the apps may be shown in the dashboard. */
    closeFrames: async () => {
      for (const id of APPS) install(id, { kind: 'custom' });
      await apps();
    },
    /** What an app's server asks: who does this cookie belong to? */
    sso: async (app: string, cookie: string, more: Record<string, string> = {}) => {
      const a = await ask(tls, '/api/auth/session', { 'x-openmasjid-app-secret': secretOf(app), cookie, ...more });
      return { status: a.status, authenticated: a.status === 200 && JSON.parse(a.body).authenticated === true };
    },
  };
}
export type Box = Awaited<ReturnType<typeof startBox>>;

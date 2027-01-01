// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * One Dashboard, a trial: our own apps shown INSIDE the dashboard, on the masjid's network only.
 *
 * The dashboard's page frames each app from an HTTPS port of its own. That port is the whole
 * boundary: to a browser it is another origin, so nothing in the app can read the dashboard's page,
 * its storage or the dashboard key kept there (auth/sessions.ts), nor any other app's. An app must NEVER be served on
 * the dashboard's own address instead: there any script in it could open a root terminal.
 *
 * Cookies ignore ports, so the admin's session does arrive here. It is checked, taken out, and
 * replaced by a token that signs the admin in to this one app and nothing else (`embedToken`).
 *
 * There is nothing to start at boot or after an install: only a dashboard uses the port, and
 * asking for the list of apps is what opens or closes it (`withFrames`). Every request asks again
 * whether the app may be here.
 */
import http, { type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import { appHttpsPorts, isOwnApp } from '../apps/manager';
import type { InstalledApp } from '../apps/types';
import {
  COOKIE_NAME,
  CSRF_HEADER,
  REMOTE_COOKIE_NAME,
  cookieValues,
  embedToken,
  embedUser,
  getSessionUser,
} from '../auth/sessions';
import { TLS_PORT } from '../config';
import { log } from '../logger';
import { getSettings } from '../settings/store';
import { cookieHeaderForApp } from './app-access';
import { TARGET_HOST, framePortPool, frames, stopFrame, trustedHeaders } from './app-proxy';
import { sweepHandedOverSockets, trackFrameSocket } from './remote-sockets';
import { closeTogether } from './socket-relay';
import { loadCert } from './tls';
import { isViaTunnel, isViaTunnelHeaders } from './via-tunnel';

/** The apps in the trial. Another one is added only once test/embed*.test.ts cover it. */
const FRAME_APPS: ReadonlySet<string> = new Set(['display', 'donations', 'kiosk', 'students', 'companion']);

/** May this app be shown inside the dashboard? Read again for every request. */
export const mayFrame = (id: string): boolean =>
  getSettings().oneDashboardPilot && FRAME_APPS.has(id) && isOwnApp(id);

/** Where each app is on this machine. None while it is off. */
const targets = new Map<string, number | undefined>();
/** Ports that could not be listened on: not tried again until the switch is. */
const failed = new Set<number>();
/** The ports the apps are shown from, one each: the whole set, open yet or not (`dashboardCsp`). */
let pool: number[] = [];
/** Said once: this is asked every few seconds. */
let saidFull = false;

/** The list of apps, with the port of each that can be shown inside the dashboard. */
export function withFrames(apps: InstalledApp[]): InstalledApp[] {
  for (const id of FRAME_APPS) if (!apps.some((a) => a.id === id)) stopFrame(id);
  if (getSettings().oneDashboardPilot) pool = framePortPool(new Set([...appHttpsPorts(), ...failed]), FRAME_APPS.size);
  return apps.map((app) => {
    if (!FRAME_APPS.has(app.id)) return app;
    if (!mayFrame(app.id)) {
      stopFrame(app.id);
      return app;
    }
    // Docker not answering is not the app having moved.
    if (!app.unread) targets.set(app.id, app.ports[0]);
    const framePort = frames.get(app.id)?.httpsPort ?? startFrame(app.id);
    return framePort === null ? app : { ...app, framePort };
  });
}

/** The switch was turned off: the ports close, and what is live on them ends. */
export function stopFrames(): void {
  failed.clear();
  saidFull = false;
  for (const id of [...frames.keys()]) stopFrame(id);
  sweepHandedOverSockets();
}

/** For the Fabric's sign-in check: who this forwarded token belongs to, for this app. */
export const embedSsoUser = (value: string | null | undefined, appId: string): string | null => {
  const user = embedUser(value, appId);
  return user && mayFrame(appId) ? user : null;
};

/** A Host header we can repeat in a policy or a redirect: a name or an address, and a port. */
const HOST_RE = /^([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?$/;
const dashboardOrigin = (hostname: string) => `https://${hostname}${TLS_PORT === 443 ? '' : `:${TLS_PORT}`}`;

/**
 * The dashboard's own policy. While apps are shown in it, its frame may hold their ports and
 * nothing else, so an app cannot send the frame to somebody else's page under this address. One
 * app's port refuses another's page by itself (`admit`).
 */
export function dashboardCsp(req: FastifyRequest): string {
  const own = "frame-ancestors 'self'";
  const hostname = HOST_RE.exec(req.headers.host ?? '')?.[1];
  // A policy cannot name an IPv6 address.
  if (frames.size === 0 || !hostname || hostname.startsWith('[') || isViaTunnel(req)) return own;
  // All of them, because a page keeps the policy it was loaded with, and an app may be added later.
  const ports = [...new Set([...[...frames.values()].map((f) => f.httpsPort), ...pool])].sort();
  return `${own}; frame-src 'self' ${ports.map((p) => `https://${hostname}:${p}`).join(' ')}`;
}

type Admitted = { target: number; session: string; token: string; dashboard: string; nested: boolean };

/** Let a request through, or say what to answer: a status, or where to send the browser. */
function admit(id: string, port: number, req: IncomingMessage, upgrade: boolean): Admitted | number | string {
  const h = req.headers;
  if (isViaTunnelHeaders(h) || !mayFrame(id)) return 404;
  const [, hostname, at] = HOST_RE.exec(h.host ?? '') ?? [];
  if (!hostname || Number(at) !== port) return 404;
  const dashboard = dashboardOrigin(hostname);
  const here = `https://${h.host}`;

  const site = h['sec-fetch-site'];
  const dest = h['sec-fetch-dest'];
  // Opened as a page of its own from outside the app, which is how a browser that asks about the
  // certificate for each port is told to accept this one. Then on to where it is shown.
  if (dest === 'document' && site !== 'same-origin') return `${dashboard}/apps/${id}`;

  const session = cookieValues(h.cookie, COOKIE_NAME).slice(0, 8).find((v) => getSessionUser(v));
  const token = session && embedToken(session, id);
  if (!session || !token) return 401;

  // Started by this app's own page, or it is the dashboard putting it in its frame. Every other
  // app here is on the same host, so the admin's cookie comes with what its pages ask for too.
  const refererOrigin = h.referer && (URL.canParse(h.referer) ? new URL(h.referer).origin : 'null');
  const reads = req.method === 'GET' || req.method === 'HEAD';
  const framing = !upgrade && reads && dest === 'iframe' && site === 'same-site' && refererOrigin === dashboard;
  // "null" is a form posted under our no-referrer policy: the browser still says it is the app's own.
  const originOk = h.origin === undefined ? reads && !upgrade : h.origin === here || (h.origin === 'null' && site === 'same-origin');
  const refererOk = refererOrigin === undefined || refererOrigin === here || refererOrigin === dashboard;
  if (!framing && !(originOk && refererOk && (site === undefined || site === 'same-origin'))) return 403;

  // Never left to a default: Node's is port 80, which here is the platform's own front door.
  const target = targets.get(id);
  return target ? { target, session, token, dashboard, nested: dest === 'iframe' && !framing } : 502;
}

/** What the app receives: never the admin's session, and never the dashboard key. */
function toApp(req: IncomingMessage, token: string): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = trustedHeaders(req);
  delete headers[CSRF_HEADER];
  headers.cookie = cookieHeaderForApp(req.headers.cookie, token);
  return headers;
}

/** What the browser receives: the app's own answer, that only the dashboard can frame. */
function toBrowser(headers: IncomingHttpHeaders, { dashboard, nested }: Admitted): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = { ...headers };
  delete out['x-frame-options'];
  // These two are about the whole host, every other app and the dashboard's session included.
  delete out['strict-transport-security'];
  delete out['clear-site-data'];
  const policies = [headers['content-security-policy'] ?? []]
    .flat()
    .flatMap((p) => p.split(','))
    .map((p) => p.split(';').map((d) => d.trim()).filter((d) => d && !/^frame-ancestors(\s|$)/i.test(d)).join('; '))
    .filter(Boolean);
  // One of the app's pages inside another (a preview) has the app itself above it as well.
  out['content-security-policy'] = [...policies, `frame-ancestors ${dashboard}${nested ? " 'self'" : ''}`];
  out['referrer-policy'] = 'no-referrer';
  out['x-content-type-options'] = 'nosniff';
  const cookies = (headers['set-cookie'] ?? [])
    .filter((c) => ![COOKIE_NAME, REMOTE_COOKIE_NAME].includes(c.split(/[=;]/)[0]!.trim()))
    // Kept Secure, it could not be replaced or read at the app's own http:// port, where the same
    // browser would then be asked to sign in for ever. Some cookies are nothing without it.
    .map((c) => (/^\s*__|;\s*samesite\s*=\s*none/i.test(c) ? c : c.replace(/;\s*secure\s*(?=;|$)/gi, '')));
  if (cookies.length) out['set-cookie'] = cookies;
  else delete out['set-cookie'];
  return out;
}

/**
 * Listen for this app, on a port nothing else uses. Null when there is none, or no certificate.
 * Each app has a place of its own in the pool, so it comes back to the same port after a restart:
 * Firefox asks about the certificate again for each new one.
 */
function startFrame(id: string): number | null {
  const taken = new Set([...frames.values()].map((f) => f.httpsPort));
  const port = [pool[[...FRAME_APPS].indexOf(id)], ...pool].find((p) => p !== undefined && !taken.has(p));
  if (port === undefined) {
    if (!saidFull) log.warn(`No free HTTPS port to show "${id}" inside the dashboard; it opens as before. Widen OPENMASJID_APP_TLS_MAX to show every app there.`);
    saidFull = true;
    return null;
  }
  let cert: ReturnType<typeof loadCert>;
  try {
    cert = loadCert();
  } catch {
    return null; // local development
  }
  const server = https.createServer(cert, (req, res) => {
    const entry = admit(id, port, req, false);
    if (typeof entry !== 'object') {
      const headers = { 'content-type': 'text/plain', 'cache-control': 'no-store' };
      if (typeof entry === 'string') res.writeHead(302, { ...headers, location: entry }).end();
      else res.writeHead(entry, headers).end(entry === 502 ? 'This app is not reachable right now.' : 'Not available.');
      return;
    }
    const upstream = http.request(
      { host: TARGET_HOST, port: entry.target, method: req.method, path: req.url, headers: toApp(req, entry.token) },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, toBrowser(answer.headers, entry));
        answer.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('This app is not reachable right now.');
    });
    res.once('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const entry = admit(id, port, req, true);
    if (typeof entry !== 'object') return void socket.destroy();
    // A socket outlives the check made when it opened: signing out ends it, and so does the switch.
    const keep = () => frames.get(id)?.server === server && getSessionUser(entry.session) !== null;
    if (!trackFrameSocket(socket, keep)) return void socket.destroy();
    const upstream = http.request({
      host: TARGET_HOST,
      port: entry.target,
      path: req.url,
      headers: { ...toApp(req, entry.token), connection: 'Upgrade', upgrade: req.headers.upgrade },
    });
    socket.once('close', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    upstream.on('response', () => socket.destroy()); // the app said no
    upstream.on('upgrade', (answer, appSocket, appHead) => {
      const lines = Object.entries(toBrowser(answer.headers, entry)).flatMap(([k, v]) => [v ?? []].flat().map((x) => `${k}: ${x}\r\n`));
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('')}\r\n`);
      if (appHead.length) socket.write(appHead);
      if (head.length) appSocket.write(head);
      closeTogether(socket, appSocket);
      appSocket.pipe(socket);
      socket.pipe(appSocket);
    });
    upstream.end();
  });

  server.on('error', (err) => {
    log.error(`Could not open port ${port} to show "${id}" inside the dashboard; it opens as before.`, err);
    failed.add(port);
    stopFrame(id);
  });
  server.listen(port, '0.0.0.0');
  frames.set(id, { server, httpsPort: port });
  log.info(`Showing "${id}" inside the dashboard on :${port}.`);
  return port;
}

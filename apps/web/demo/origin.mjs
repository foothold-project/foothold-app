import sites from './sites.json' with { type: 'json' };
import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { apiRoutes, json, rejectUpgrade, routeOf, screenSocket } from './shared.mjs';

const username = 'demo';
const user = { id: 'demo-operator', username, display_name: '데모 운영자', role: 'OPERATOR',
  locked: false, robot_ids: [], created_at: '2026-01-01T00:00:00Z', notify_prefs: {} };
const empty = { items: [], next_cursor: null, unread_count: 0 };
const sessionLifetimeMs = 30 * 60 * 1000;
const hash = (value) => createHash('sha256').update(value).digest();
const nonce = () => randomBytes(24).toString('hex');
const cookie = (value, age) => 'fh_s=' + value + '; Path=/api/v1; Max-Age=' + age + '; Secure; HttpOnly; SameSite=Strict';
const unauthenticated = { error: { code: 'UNAUTHENTICATED', message: '로그인이 필요합니다.', detail: {} } };

async function loginBody(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) return null;
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > 4096) return null;
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString()); } catch { return null; }
}

export function makeOrigin({ publicOrigin, password }) {
  if (typeof password !== 'string' || password.length < 12) throw new Error('Configure the dedicated demo password (at least 12 characters)');
  const passwordHash = hash(password);
  const sessions = new Map();
  let loginWindow = 0;
  let attempts = 0;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const dispose = (id, entry) => {
    sessions.delete(id);
    for (const ws of entry.clients) ws.close(1008);
  };
  const identify = (req) => {
    const value = (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith('fh_s='));
    const id = value?.slice(5);
    const entry = id && sessions.get(id);
    if (!entry) return null;
    if (entry.expires <= Date.now()) { dispose(id, entry); return null; }
    return { id, entry };
  };
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const path = routeOf(req);
    if (!apiRoutes.has(req.method + ' ' + path)) return json(res, 404);
    if (req.headers.authorization || (req.method === 'POST' && req.headers.origin !== publicOrigin)) return json(res, 403);
    if (path === '/api/v1/auth/login') {
      const now = Date.now();
      if (now - loginWindow >= 60_000) { loginWindow = now; attempts = 0; }
      if (++attempts > 120) return json(res, 429, undefined, { 'Retry-After': '60' });
      const request = await loginBody(req).catch(() => null);
      if (request?.client !== 'web' || request?.username !== username || typeof request?.password !== 'string' ||
          !timingSafeEqual(hash(request.password), passwordHash)) return json(res, 401, unauthenticated);
      for (const [id, entry] of sessions) if (entry.expires <= now) dispose(id, entry);
      const prior = identify(req);
      if (prior) dispose(prior.id, prior.entry);
      if (sessions.size >= 256) return json(res, 503);
      const id = nonce();
      const entry = { csrf: nonce(), expires: now + sessionLifetimeMs, clients: new Set() };
      sessions.set(id, entry);
      return json(res, 200, { ...user, csrf_token: entry.csrf }, { 'Set-Cookie': cookie(id, sessionLifetimeMs / 1000) });
    }
    const session = identify(req);
    if (!session) return json(res, 401, unauthenticated);
    if (path === '/api/v1/auth/logout') {
      if (req.headers['x-fh-csrf'] !== session.entry.csrf) return json(res, 403);
      dispose(session.id, session.entry);
      return json(res, 204, undefined, { 'Set-Cookie': cookie('', 0) });
    }
    if (path === '/api/v1/auth/session') return json(res, 200, { client: 'web', csrf_token: session.entry.csrf, features: {} });
    if (path === '/api/v1/sites') return json(res, 200, sites);
    if (path === '/api/v1/me') return json(res, 200, user);
    if (path === '/api/v1/dashboard') return json(res, 200, { robots: [], events: [], notices: [] });
    return json(res, 200, empty);
  });
  server.on('upgrade', (req, socket, head) => {
    if (req.method !== 'GET' || req.url !== screenSocket) return rejectUpgrade(socket, 404);
    if (req.headers.authorization || req.headers.origin !== publicOrigin) return rejectUpgrade(socket, 403);
    const session = identify(req);
    if (!session) return rejectUpgrade(socket, 401);
    if (session.entry.clients.size >= 3) return rejectUpgrade(socket, 403);
    sockets.handleUpgrade(req, socket, head, (ws) => {
      session.entry.clients.add(ws);
      const deadline = setTimeout(() => ws.close(1008), Math.max(1, session.entry.expires - Date.now()));
      let frames = 0;
      let frameWindow = Date.now();
      ws.on('error', () => ws.terminate());
      ws.on('close', () => { clearTimeout(deadline); session.entry.clients.delete(ws); });
      ws.on('message', (packet, binary) => {
        const now = Date.now();
        if (now - frameWindow >= 1000) { frameWindow = now; frames = 0; }
        if (binary || ++frames > 10 || !identify(req)) return ws.close(1008);
        let frame;
        try { frame = JSON.parse(packet.toString()); } catch { return ws.close(1008); }
        const valid = frame?.proto === 'fh-rt/1' && typeof frame.id === 'string' && frame.id.length <= 80 &&
          (frame.t === 'ping' || (frame.t === 'sub' && Array.isArray(frame.robots) && frame.robots.length === 0 &&
            Array.isArray(frame.streams) && frame.streams.length === 1 && frame.streams[0] === 'state'));
        if (!valid) return ws.close(1008);
        ws.send(JSON.stringify({ t: 'reply', proto: 'fh-rt/1', id: frame.id, ok: true, data: {} }));
      });
    });
  });
  return server;
}

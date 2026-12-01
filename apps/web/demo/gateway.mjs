import { createServer, request } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { apiRoutes, json, rejectUpgrade, routeOf, screenSocket } from './shared.mjs';

const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary',
}));
const staticRoots = /^\/(?:assets|art|brand\/assets|brand\/tokens|go2)\/[A-Za-z0-9/_\-.~]+$/;
const publicFiles = new Set(['/manifest.webmanifest', '/fh-push-sw.js']);
const headersFor = (req, keys) => Object.fromEntries(keys.flatMap((key) => req.headers[key] === undefined ? [] : [[key, req.headers[key]]]));
const browserHeaders = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };

export function makeGateway({ publicOrigin, originPort, releaseRoot }) {
  const authority = new URL(publicOrigin).host;
  const releases = resolve(releaseRoot, 'releases');
  const forward = (req, keys) => ({ host: '127.0.0.1', port: originPort, method: req.method,
    path: req.url, headers: headersFor(req, keys) });
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    if (req.headers.host !== authority || req.headers.authorization) return json(res, 403);
    const path = routeOf(req);
    if (apiRoutes.has(req.method + ' ' + path)) {
      const upstream = request(forward(req, ['origin', 'cookie', 'content-type', 'content-length', 'x-fh-csrf']), (reply) => {
        res.writeHead(reply.statusCode, { ...headersFor(reply, ['content-type', 'cache-control', 'set-cookie', 'retry-after']), ...browserHeaders });
        reply.pipe(res);
      });
      upstream.on('error', () => { if (res.headersSent) res.destroy(); else json(res, 502); });
      res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
      req.pipe(upstream);
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method) || (!staticRoots.test(path) && path !== '/' && !publicFiles.has(path))) return json(res, 404);
    const requested = path === '/' ? '/index.html' : path;
    const contentType = types.get(extname(requested));
    if (!contentType || requested.split('/').some((part) => part === '..' || part === '.' || part.startsWith('.'))) return json(res, 404);
    let file;
    let metadata;
    try {
      const current = await realpath(resolve(releaseRoot, 'current/dist'));
      if (!current.startsWith(releases + sep)) return json(res, 503);
      file = await realpath(resolve(current, '.' + requested));
      if (!file.startsWith(current + sep)) return json(res, 404);
      metadata = await stat(file);
      if (!metadata.isFile()) return json(res, 404);
    } catch (error) {
      return json(res, error.code === 'ENOENT' ? 404 : 503);
    }
    res.writeHead(200, { ...browserHeaders, 'Content-Type': contentType, 'Content-Length': metadata.size, 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
  server.on('upgrade', (req, socket, head) => {
    if (req.headers.host !== authority || req.headers.authorization) return rejectUpgrade(socket, 403);
    if (req.method !== 'GET' || req.url !== screenSocket) return rejectUpgrade(socket, 404);
    if (req.headers['sec-websocket-protocol']) return rejectUpgrade(socket, 400);
    const upstream = request(forward(req, ['connection', 'upgrade', 'origin', 'cookie',
      'sec-websocket-version', 'sec-websocket-key']));
    upstream.on('response', (reply) => { reply.resume(); rejectUpgrade(socket, [400, 401, 403, 404].includes(reply.statusCode) ? reply.statusCode : 502); });
    upstream.on('error', () => rejectUpgrade(socket, 502));
    upstream.on('upgrade', (reply, channel, initial) => {
      if (socket.destroyed) return channel.destroy();
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        reply.headers['sec-websocket-accept'] + '\r\n\r\n');
      if (head.length) channel.write(head);
      if (initial.length) socket.write(initial);
      socket.on('error', () => channel.destroy());
      channel.on('error', () => socket.destroy());
      socket.on('close', () => channel.destroy());
      channel.on('close', () => socket.destroy());
      channel.pipe(socket).pipe(channel);
    });
    socket.on('close', () => upstream.destroy());
    socket.on('error', () => upstream.destroy());
    upstream.end();
  });
  return server;
}

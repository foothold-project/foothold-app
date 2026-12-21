// 채용 데모 로컬 미리보기 서버. 빌드한 hiring-demo/dist 의 정적 파일만 준다.
// - 127.0.0.1 에만 묶는다. 운영 포트(5180 · 5183 · 5195 · 8810 · 8830 · 8840 · 18810 · 18811)는 거절한다.
// - /api 아래 요청은 410, WebSocket 업그레이드는 403 으로 거절한다. 다른 서버로 넘기는(프록시) 코드가 없다.
// - 응답마다 CSP(connect-src 'none')를 헤더로도 싣는다(HTML 안 meta 와 같은 값).
// 사용: node hiring-demo/serve.mjs [포트]   (기본 18930)
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; font-src 'self' data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const BLOCKED_PORTS = [5180, 5183, 5195, 8810, 8830, 8840, 18810, 18811];
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const headers = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cache-Control': 'no-store' };

export function makeServer(root) {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent((req.url || '/').split('?', 1)[0]);
    const end = (code, text) => { res.writeHead(code, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }); res.end(text); };
    if (path === '/api' || path.startsWith('/api/')) return end(410, '이 데모에는 API 가 없습니다.');
    if (!['GET', 'HEAD'].includes(req.method || '')) return end(405, '읽기만 됩니다.');
    const want = path === '/' ? '/index.html' : path;
    const type = types[extname(want)];
    if (!type || want.split('/').some((p) => p === '..' || p.startsWith('.'))) return end(404, '없음');
    try {
      const file = await realpath(resolve(root, '.' + want));
      if (!file.startsWith(root + sep)) return end(404, '없음');
      const info = await stat(file);
      if (!info.isFile()) return end(404, '없음');
      res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': info.size });
      if (req.method === 'HEAD') return res.end();
      createReadStream(file).pipe(res);
    } catch { end(404, '없음'); }
  });
  // WebSocket 은 받지 않는다: 업그레이드 요청은 곧바로 403 으로 닫는다
  server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? process.env.FH_HIRING_DEMO_PORT ?? 18930);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || BLOCKED_PORTS.includes(port)) throw new Error('이 포트는 쓸 수 없습니다: ' + port);
  const root = await realpath(fileURLToPath(new URL('./dist', import.meta.url)));
  makeServer(root).listen(port, '127.0.0.1', () => console.log(`채용 데모 미리보기 http://127.0.0.1:${port}/`));
}

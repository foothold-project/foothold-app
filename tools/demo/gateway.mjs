// 채용 데모 게이트웨이. 127.0.0.1 에만 묶는다 (공개 경로 · 터널 · DNS 는 이 파일 밖, 팀장 결정).
// - 정적: 운영 웹 빌드 (apps/web/dist) 를 / 에, 영상 쪽 (apps/web/hiring-demo/dist) 을 /video/ 에. index.html 에 <meta name="fh-demo"> 를 넣는다
// - API · WS: 허용 목록만 데모 서버 (127.0.0.1:FH_DEMO_API_PORT) 로 넘긴다. /api/v1/agent/* 와 목록 밖은 404
// - 데모 서버가 죽었거나 되돌리는 중이면 「다시 준비하는 중입니다」 와 영상 쪽 링크
// - 30 분 초기화: 서버의 reset_at (마지막 초기화 뒤 첫 데모 시작 + 주기) 이 지나면 stack.py reset 을 부른다.
//   아무도 안 오면 reset_at 이 없고, 그때는 25 분마다 되돌린다: 순찰하는 시뮬 로봇의 배터리가 줄고 (약 40 %/시간) 기록이 쌓이기 때문
//   node tools/demo/gateway.mjs            (FH_DEMO_GATEWAY_PORT 기본 18960)
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const PORT = Number(process.env.FH_DEMO_GATEWAY_PORT || 18960);
const API = Number(process.env.FH_DEMO_API_PORT || 18950);
const ROOT = process.env.FH_DEMO_ROOT || '/home/jay/data/foothold-demo';
const WEB = join(REPO, 'apps/web/dist'), VIDEO = join(REPO, 'apps/web/hiring-demo/dist');
const ASSETS = process.env.FH_DEMO_ASSETS || join(ROOT, 'assets');   // 저장소 밖 그림 · 3D (/proto-assets/, 운영 공개 빌드에 든 것만 복사해 둠)
const PY = process.env.FH_DEMO_PYTHON || 'python3';
const BLOCKED_PORTS = new Set([5180, 5183, 5195, 8810, 8830, 8840, 18810, 18811]);
if (BLOCKED_PORTS.has(PORT)) throw new Error(`운영 포트 ${PORT} 는 쓰지 않습니다`);

const ID = '[^/]+';
// 읽기: 데모 화면이 부르는 GET. 쓰기: 설계안 4 절 「둠」 (조종 · 정지 · 임무 · 일정 · 예행 · 시뮬 로봇).
const READ = ['/demo', '/auth/session', '/me', '/robots(/.*)?', '/dashboard(/.*)?', '/maps(/.*)?', '/floors(/.*)?', '/map-versions/.*',
  '/sites(/.*)?', '/zones(/.*)?', '/missions(/.*)?', '/mission-reports(/.*)?', '/scenarios(/.*)?', '/schedule(/.*)?', '/runs(/.*)?',
  '/run-day(/.*)?', '/assignments(/.*)?', '/approvals(/.*)?', '/events(/.*)?', '/notifications(/.*)?', '/records(/.*)?',
  '/simulation(/.*)?', '/terrains(/.*)?', '/org(/.*)?', '/users', '/push/config', '/trash(/.*)?', '/day-rehearsals?(/.*)?',
  '/rehearsals?(/.*)?', '/precheck(/.*)?', '/stop-requests(/.*)?', '/handover(/.*)?', '/photos(/.*)?', '/sensor-logs(/.*)?', '/actions'];
const WRITE = ['/demo/session', '/auth/logout', `/robots/${ID}/(stop|stop-requests(/.*)?|lease(/.*)?|mode|gait|voice|precheck(/.*)?|mission(/.*)?|sim(/.*)?)`,
  '/missions(/.*)?', '/scenarios(/.*)?', '/schedule(/.*)?', '/assignments(/.*)?', '/runs(/.*)?', '/run-day(/.*)?', '/simulation(/.*)?',
  '/day-rehearsals?(/.*)?', '/rehearsals?(/.*)?', '/notifications(/.*)?', '/events(/.*)?', '/stop-requests(/.*)?', '/precheck(/.*)?',
  '/estimates', '/mission-reports', `/floors/${ID}/zone-overlaps`];   // 셋은 apps/web/src/api.ts 와 대조해 더함 (예상 · 예행 보고서 저장 · 구역 겹침 계산)
const WS = ['/ws', `/robots/${ID}/drive-media/lidar`];
const rx = (list) => new RegExp(`^/api/v1(?:${list.join('|')})/?$`);
const READ_RX = rx(READ), WRITE_RX = rx(WRITE), WS_RX = rx(WS);
export function allowed(method, path, upgrade = false) {
  if (path.startsWith('/api/v1/agent')) return false;
  if (upgrade) return method === 'GET' && WS_RX.test(path);
  if (method === 'GET' || method === 'HEAD') return READ_RX.test(path);
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return WRITE_RX.test(path);
  return false;
}

// 데모 세션 발급 한도: 방문자 주소마다 1 분에 5 번 (서버는 127.0.0.1 뒤라 주소를 모른다)
const hits = new Map();
const rateOk = (ip) => { const now = Date.now(), list = (hits.get(ip) || []).filter((t) => now - t < 60_000); list.push(now); hits.set(ip, list); return list.length <= 5; };

let upstreamOk = false, resetting = false, resetBusy = false;
const resettingNow = () => resetting || existsSync(join(ROOT, 'resetting'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.json': 'application/json', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };

const waitPage = (why) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FOOTHOLD 채용 데모</title><meta http-equiv="refresh" content="15"></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font:16px/1.6 system-ui,sans-serif">
<main style="max-width:520px;padding:24px;text-align:center"><h1 style="font-size:22px">다시 준비하는 중입니다</h1>
<p style="color:rgba(255,255,255,.7)">${why} 잠시 뒤 이 쪽이 저절로 다시 열립니다.</p>
<p><a href="/video/" style="color:#fff">영상으로 보기</a></p></main></body></html>`;

function sendFile(res, file, inject) {
  const type = TYPES[extname(file)] || 'application/octet-stream';
  if (inject) {
    const html = readFileSync(file, 'utf8').replace('<head>', '<head><meta name="fh-demo" content="1">');
    res.writeHead(200, { ...HEAD, 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(html); return;
  }
  res.writeHead(200, { ...HEAD, 'Content-Type': type, 'Cache-Control': file.includes('/assets/') ? 'public, max-age=3600' : 'no-cache' });
  createReadStream(file).pipe(res);
}
function staticFrom(base, rel, res, inject) {
  const file = normalize(join(base, rel));
  if (!file.startsWith(base)) { res.writeHead(404, HEAD).end(); return true; }
  if (existsSync(file) && statSync(file).isFile()) { sendFile(res, file, inject && file.endsWith('index.html')); return true; }
  return false;
}

const forwardHeaders = (req) => {
  // Origin 은 그대로 넘긴다: 서버가 FH_WS_ORIGIN (게이트웨이 주소) 과 견준다 (바꿔 넘기면 남의 쪽 WS 도 통과한다)
  return { ...req.headers, host: `127.0.0.1:${API}`, 'x-forwarded-for': req.socket.remoteAddress || 'unknown' };
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), path = url.pathname;
  if (path === '/video' || path.startsWith('/video/')) {
    const rel = path.slice('/video'.length) || '/';
    if (!staticFrom(VIDEO, rel === '/' ? '/index.html' : rel, res, false)) staticFrom(VIDEO, '/index.html', res, false);
    return;
  }
  if (path.startsWith('/api/')) {
    if (resettingNow() || !upstreamOk) { res.writeHead(503, { ...HEAD, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: { code: 'DEMO_RESETTING', message: '다시 준비하는 중입니다.', detail: {} } })); return; }
    if (!allowed(req.method, path)) { res.writeHead(404, { ...HEAD, 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'NOT_FOUND', message: '없는 경로입니다.', detail: {} } })); return; }
    if (path === '/api/v1/demo/session' && !rateOk(req.socket.remoteAddress)) { res.writeHead(429, { ...HEAD, 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { code: 'RATE_LIMITED', message: '잠시 뒤 다시 시도하세요.', detail: {} } })); return; }
    const up = http.request({ host: '127.0.0.1', port: API, method: req.method, path: url.pathname + url.search, headers: forwardHeaders(req) }, (r) => {
      res.writeHead(r.statusCode, r.headers); r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, HEAD); res.end(); });
    req.pipe(up);
    return;
  }
  if (resettingNow() || !upstreamOk) { res.writeHead(503, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(waitPage(resettingNow() ? '체험을 처음 상태로 되돌리고 있습니다.' : '데모 서버가 응답하지 않습니다.')); return; }
  if (path === '/' || path === '/index.html') { sendFile(res, join(WEB, 'index.html'), true); return; }
  if (path.startsWith('/proto-assets/')) { if (!staticFrom(ASSETS, path.slice('/proto-assets'.length), res, false)) res.writeHead(404, HEAD).end(); return; }   // 없으면 404: 첫 쪽을 주면 앱이 3D 파일로 읽다 빈 칸이 된다
  if (!staticFrom(WEB, path, res, true)) sendFile(res, join(WEB, 'index.html'), true);   // 화면 주소 (#/ 는 서버로 안 옴) 외 모르는 길 = 첫 쪽
});

server.on('upgrade', (req, socket, head) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (resettingNow() || !upstreamOk || !allowed(req.method, path, true)) { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
  const up = net.connect(API, '127.0.0.1', () => {
    const h = forwardHeaders(req);
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
    if (head?.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
});

// 서버 살핌 · 30 분 초기화 · 시뮬 로봇 채우기
const getDemo = () => new Promise((ok) => {
  const r = http.get({ host: '127.0.0.1', port: API, path: '/api/v1/demo', timeout: 3000 }, (s) => { let b = ''; s.on('data', (d) => { b += d; }); s.on('end', () => { try { ok(s.statusCode === 200 ? JSON.parse(b) : null); } catch { ok(null); } }); });
  r.on('error', () => ok(null)); r.on('timeout', () => { r.destroy(); ok(null); });
});
const run = (cmd) => new Promise((ok) => { const p = spawn(PY, [join(REPO, 'tools/demo/stack.py'), cmd], { cwd: REPO, stdio: 'inherit' }); p.on('exit', ok); });
const IDLE_MS = Number(process.env.FH_DEMO_IDLE_RESET_SECONDS || 1500) * 1000;
let freshAt = Date.now();   // 마지막 되돌리기 (또는 이 게이트웨이 시작)
let lastEnsure = 0, resetRetryAt = 0;   // 되돌리기가 실패하면 (처음 상태 묶음 없음 등) 5 분 뒤에 다시 한다
async function tick() {
  const info = await getDemo();
  upstreamOk = !!info?.demo;
  const due = info?.reset_at ? Date.now() >= Date.parse(info.reset_at) : upstreamOk && Date.now() - freshAt >= IDLE_MS;
  if (due && !resetBusy && !resettingNow() && Date.now() >= resetRetryAt) {
    resetBusy = resetting = true;
    console.log(new Date().toTimeString().slice(0, 8), '초기화 시작', info.reset_at || '방문 없음');
    const code = await run('reset');
    resetting = resetBusy = false; lastEnsure = Date.now(); if (code === 0) freshAt = Date.now();
    if (code !== 0) resetRetryAt = Date.now() + 300_000;
    console.log(new Date().toTimeString().slice(0, 8), code === 0 ? '초기화 끝' : `초기화 실패 (${code}), 5 분 뒤 다시`);
  } else if (upstreamOk && !resetBusy && !resettingNow() && Date.now() - lastEnsure > 300_000) {
    lastEnsure = Date.now(); await run('ensure');
    if (!(await getDemo())?.reset_at) await run('settle');   // 아직 아무도 안 왔으면 채우기가 남긴 줄을 지운다
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setInterval(() => { tick().catch(() => {}); }, 5000); tick().catch(() => {});
  server.listen(PORT, '127.0.0.1', () => console.log(`채용 데모 게이트웨이 http://127.0.0.1:${PORT}/ → API 127.0.0.1:${API}`));
}
export { server };

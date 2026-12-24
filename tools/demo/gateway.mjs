// 채용 데모 게이트웨이. 127.0.0.1 에만 묶는다 (공개는 Cloudflare 터널이 이 포트로 http 를 넘긴다. 터널 · DNS 는 이 파일 밖).
// - 정적: 운영 웹 빌드 (apps/web/dist) 를 / 에, 영상 쪽 (apps/web/hiring-demo/dist) 을 /video/ 에. index.html 에 <meta name="fh-demo"> 를 넣는다
// - API · WS: 허용 목록만 데모 서버 (127.0.0.1:FH_DEMO_API_PORT) 로 넘긴다. /api/v1/agent/* 와 목록 밖은 404
// - 데모 서버가 죽었거나 되돌리는 중이면 「다시 준비하는 중입니다」 와 영상 쪽 링크. 10 초 넘게 연결이 안 되면 (재부팅 뒤 · 죽음) stack.py reset 으로 다시 올린다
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
  '/estimates', '/mission-reports', `/floors/${ID}/zone-overlaps`,   // 셋은 apps/web/src/api.ts 와 대조해 더함 (예상 · 예행 보고서 저장 · 구역 겹침 계산)
  // 운영 사본 데모 (H16): 지도 편집 · 현장 · 건물 · 층 · 지형 · 결재 · 휴지통 · 로봇 이름 (api.ts 의 쓰기 길과 대조). 실기 연결 · 등록 · 설치 · 계정 · 조직 · 파일 올리기는 그대로 뺀다
  `/sites(/${ID}(/(buildings|floors))?)?`, `/buildings/${ID}(/floors)?`, `/floors/${ID}(/map-versions)?`,
  `/map-versions/${ID}/(meta|rollback)`, `/terrains/${ID}(/(restore|simulate))?`,   // 파일 본문 (uploads · model · derived-upload · voxel-maps) 은 뺀다
  `/approvals/${ID}/(approve|reject|cancel)`, `/trash/${ID}/${ID}(/restore)?`, `/robots/${ID}`];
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

// 주소를 못 읽는 요청 (`//` 등) 은 null. 던지게 두면 한 번의 요청으로 게이트웨이가 죽는다 (12/21)
const parseUrl = (raw) => { try { return new URL(raw, 'http://x'); } catch { return null; } };

// 데모 세션 발급 한도: 방문자 주소마다 1 분에 10 번. 한 회사에서 여럿이 함께 열 수 있다 (서버는 127.0.0.1 뒤라 주소를 모른다)
// 이 포트는 127.0.0.1 에만 열려 있어 CF-Connecting-IP 는 이 PC 의 터널이 붙인 값이다. IPv6 는 한 회선이 쥔 /64 를 한 방문자로 본다
export function visitor(req) {
  const ip = req.headers['cf-connecting-ip'];
  if (typeof ip !== 'string' || !net.isIP(ip)) return req.socket.remoteAddress || 'unknown';
  if (net.isIPv4(ip)) return ip;
  const [a, b] = ip.toLowerCase().split('::').map((x) => x.split(':').filter(Boolean));
  const groups = b ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}
const hits = new Map();
function rateOk(who) {
  const now = Date.now();
  for (const [k, l] of hits) if (now - l.at(-1) >= 60_000) hits.delete(k);
  const list = (hits.get(who) || []).filter((t) => now - t < 60_000);
  if (list.length >= 10) return false;
  list.push(now); hits.set(who, list); return true;
}
const BODY_MAX = 256 * 1024;   // 데모 화면이 보내는 가장 큰 글 (임무 저장) 도 수 KB

let upstreamOk = false, resetting = false, resetBusy = false;
// stack.py 가 올리거나 되돌리는 동안 두는 파일. 도중에 전원이 나가면 남으므로 3 분이 지난 것은 보지 않는다
const resettingNow = () => { if (resetting) return true; try { return Date.now() - statSync(join(ROOT, 'resetting')).mtimeMs < 180_000; } catch { return false; } };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.json': 'application/json', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow' };   // 검색에 잡히지 않게. robots.txt 로 막으면 검색기가 이 머리글을 못 읽어 주소만 남을 수 있다
const fail = (res, status, code, message) => res.writeHead(status, { ...HEAD, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: { code, message, detail: {} } }));

const waitPage = (why) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FOOTHOLD 채용 데모</title><meta http-equiv="refresh" content="15"></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font:16px/1.6 system-ui,sans-serif">
<main style="max-width:520px;padding:24px;text-align:center"><h1 style="font-size:22px">다시 준비하는 중입니다</h1>
<p style="color:rgba(255,255,255,.7)">${why} 잠시 뒤 이 쪽이 저절로 다시 열립니다.</p>
<p><a href="https://foothold-project.vercel.app/hiring-demo#/video" style="color:#fff">영상으로 보기</a></p></main></body></html>`;

function sendFile(res, file, inject) {
  const type = TYPES[extname(file)] || 'application/octet-stream';
  if (inject) {
    const html = readFileSync(file, 'utf8').replace('<head>', '<head><meta name="fh-demo" content="1">');
    res.writeHead(200, { ...HEAD, 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(html); return;
  }
  res.writeHead(200, { ...HEAD, 'Content-Type': type, 'Cache-Control': file.includes('/assets/') ? 'public, max-age=3600' : 'no-cache' });
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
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

function handle(req, res) {
  const url = parseUrl(req.url);
  if (!url) { res.writeHead(400, HEAD).end(); return; }
  const path = url.pathname;
  if (path === '/robots.txt') { res.writeHead(200, { ...HEAD, 'Content-Type': 'text/plain' }).end('User-agent: *\nDisallow:\n'); return; }
  if (path === '/video' || path.startsWith('/video/')) {
    const rel = path.slice('/video'.length) || '/';
    if (!staticFrom(VIDEO, rel === '/' ? '/index.html' : rel, res, false)) staticFrom(VIDEO, '/index.html', res, false);
    return;
  }
  if (path.startsWith('/api/')) {
    if (resettingNow() || !upstreamOk) { fail(res, 503, 'DEMO_RESETTING', '다시 준비하는 중입니다.'); return; }
    if (!allowed(req.method, path)) { fail(res, 404, 'NOT_FOUND', '없는 경로입니다.'); return; }
    if (Number(req.headers['content-length']) > BODY_MAX) { fail(res, 413, 'TOO_LARGE', '보낸 내용이 너무 큽니다.'); return; }
    if (path === '/api/v1/demo/session' && !rateOk(visitor(req))) { fail(res, 429, 'RATE_LIMITED', '잠시 뒤 다시 시도하세요.'); return; }
    const up = http.request({ host: '127.0.0.1', port: API, method: req.method, path: url.pathname + url.search, headers: forwardHeaders(req) }, (r) => {
      res.writeHead(r.statusCode, { ...r.headers, 'x-robots-tag': HEAD['X-Robots-Tag'] }); r.on('error', () => res.destroy()); r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, HEAD); res.end(); });
    res.on('close', () => up.destroy());   // 방문자가 떠나면 데모 서버 쪽도 놓는다
    let size = 0;
    req.on('data', (d) => { size += d.length; if (size > BODY_MAX && !res.headersSent) { fail(res, 413, 'TOO_LARGE', '보낸 내용이 너무 큽니다.'); up.destroy(); } });   // 길이를 안 밝힌 (chunked) 요청
    req.pipe(up);
    return;
  }
  if (resettingNow() || !upstreamOk) { res.writeHead(503, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(waitPage(resettingNow() ? '체험을 처음 상태로 되돌리고 있습니다.' : '데모 서버가 응답하지 않습니다.')); return; }
  if (path === '/' || path === '/index.html') { sendFile(res, join(WEB, 'index.html'), true); return; }
  if (path.startsWith('/proto-assets/')) { if (!staticFrom(ASSETS, path.slice('/proto-assets'.length), res, false)) res.writeHead(404, HEAD).end(); return; }   // 없으면 404: 첫 쪽을 주면 앱이 3D 파일로 읽다 빈 칸이 된다
  if (!staticFrom(WEB, path, res, true)) sendFile(res, join(WEB, 'index.html'), true);   // 화면 주소 (#/ 는 서버로 안 옴) 외 모르는 길 = 첫 쪽
}
const server = http.createServer((req, res) => {
  try { handle(req, res); } catch (e) { console.error('요청 처리 실패', e.message); if (!res.headersSent) res.writeHead(500, HEAD); res.end(); }
});

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});   // 거절하는 길에서도: 듣는 곳이 없으면 끊긴 연결 하나로 게이트웨이가 죽는다
  const url = parseUrl(req.url);
  if (!url || resettingNow() || !upstreamOk || !allowed(req.method, url.pathname, true)) { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
  const up = net.connect(API, '127.0.0.1', () => {
    const h = forwardHeaders(req);
    up.write(`${req.method} ${url.pathname}${url.search} HTTP/1.1\r\n` + Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
    if (head?.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on('error', () => socket.destroy()); up.on('close', () => socket.destroy()); socket.on('close', () => up.destroy());
});

// 서버 살핌 · 30 분 초기화 · 시뮬 로봇 채우기. 답이 늦으면 null, 연결을 거절당하면 (서버 없음) undefined
const getDemo = () => new Promise((ok) => {
  const r = http.get({ host: '127.0.0.1', port: API, path: '/api/v1/demo', timeout: 3000 }, (s) => { let b = ''; s.on('data', (d) => { b += d; }); s.on('end', () => { try { ok(s.statusCode === 200 ? JSON.parse(b) : null); } catch { ok(null); } }); });
  r.on('timeout', () => { ok(null); r.destroy(); }); r.on('error', (e) => ok(e.code === 'ECONNREFUSED' ? undefined : null));
});
const run = (cmd) => new Promise((ok) => { const p = spawn(PY, [join(REPO, 'tools/demo/stack.py'), cmd], { cwd: REPO, stdio: 'inherit' }); p.on('exit', ok); });
const IDLE_MS = Number(process.env.FH_DEMO_IDLE_RESET_SECONDS || 1500) * 1000;
let freshAt = Date.now();   // 마지막 되돌리기 (또는 이 게이트웨이 시작)
let misses = 0, goneAt = 0;   // 이어서 답을 못 받은 횟수 · 못 받기 시작한 때
let lastEnsure = 0, resetRetryAt = 0;   // 되돌리기가 실패하면 (처음 상태 묶음 없음 등) 1 분 뒤에 다시 한다
async function tick() {
  const info = await getDemo();
  misses = info?.demo ? 0 : misses + 1;
  if (info === null) console.log(new Date().toTimeString().slice(0, 8), '데모 서버 답이 늦음', misses);
  if (!misses) goneAt = 0; else goneAt ||= Date.now();
  // 한 번 늦은 답으로 모든 방문자에게 503 을 내지 않는다 (12/21 15:59 에 20 초). 연결이 거절되면 바로, 늦은 답은 세 번 이어지면
  upstreamOk = !misses || (upstreamOk && info === null && misses < 3);
  const due = !upstreamOk ? Date.now() - goneAt >= 10_000 : !info ? false : info.reset_at ? Date.now() >= Date.parse(info.reset_at) : Date.now() - freshAt >= IDLE_MS;
  if (due && !resetBusy && !resettingNow() && Date.now() >= resetRetryAt) {
    resetBusy = resetting = true;
    console.log(new Date().toTimeString().slice(0, 8), '초기화 시작', info?.reset_at || (upstreamOk ? '방문 없음' : '데모 서버 없음'));
    const code = await run('reset');
    resetting = resetBusy = false; lastEnsure = Date.now(); if (code === 0) freshAt = Date.now();
    if (code !== 0) resetRetryAt = Date.now() + 60_000;
    console.log(new Date().toTimeString().slice(0, 8), code === 0 ? '초기화 끝' : `초기화 실패 (${code}), 1 분 뒤 다시`);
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

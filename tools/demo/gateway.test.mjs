// 채용 데모 게이트웨이 시험: 가짜 데모 서버 앞에 진짜 게이트웨이를 띄워 본다 (빌드 · DB 없이)
//   node --test tools/demo/gateway.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = mkdtempSync(join(tmpdir(), 'fh-demo-gw-')), seen = [];
const PY = join(ROOT, 'py');   // stack.py 대신: 불린 명령을 적기만 한다
writeFileSync(PY, `#!/bin/sh\necho "$2" >> ${ROOT}/calls\n`, { mode: 0o755 });
let gw, port, late = 0;
const api = http.createServer((req, res) => {
  seen.push(req);
  if (req.url === '/api/v1/demo' && late > 0) { late--; return; }   // 답을 주지 않는다 (게이트웨이가 3 초 뒤 그만둔다)
  req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ demo: true, reset_at: '2099-01-01T00:00:00Z' }));
});
api.on('upgrade', (req, s) => { seen.push(req); s.on('error', () => {}); s.end('HTTP/1.1 101 Switching Protocols\r\n\r\n'); });
const listen = (s, p = 0) => new Promise((ok) => s.listen(p, '127.0.0.1', () => ok(s.address().port)));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ask = (path, o = {}) => new Promise((ok, no) => {
  const r = http.request({ host: '127.0.0.1', port, path, method: o.method || 'GET', headers: o.headers || {} }, (s) => { let b = ''; s.on('data', (d) => { b += d; }); s.on('end', () => ok({ status: s.statusCode, headers: s.headers, body: b })); });
  r.on('error', no); if (o.chunks) for (const c of o.chunks) r.write(c); r.end(o.body);
});
const raw = (text) => new Promise((ok) => { const s = net.connect(port, '127.0.0.1', () => s.write(text)); let b = ''; s.on('data', (d) => { b += d; }); s.on('close', () => ok(b)); s.on('error', () => ok(b)); });
const until = async (f, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await sleep(200); } return false; };
const session = (ip) => ask('/api/v1/demo/session', { method: 'POST', headers: { 'cf-connecting-ip': ip } });

before(async () => {
  const apiPort = await listen(api), probe = net.createServer(); port = await listen(probe); await new Promise((ok) => probe.close(ok));
  gw = spawn(process.execPath, [fileURLToPath(new URL('./gateway.mjs', import.meta.url))], { stdio: 'inherit',
    env: { ...process.env, FH_DEMO_GATEWAY_PORT: port, FH_DEMO_API_PORT: apiPort, FH_DEMO_ROOT: ROOT, FH_DEMO_PYTHON: PY, FH_DEMO_IDLE_RESET_SECONDS: 0.001 } });
  assert.ok(await until(() => ask('/api/v1/demo').then((r) => r.status === 200, () => false), 5000));
});
after(() => { gw.kill(); api.closeAllConnections(); api.close(); rmSync(ROOT, { recursive: true, force: true }); });

test('읽지 못할 주소와 끊긴 연결에도 죽지 않는다', async () => {
  assert.match(await raw('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /^HTTP\/1.1 400/);
  await raw('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  await new Promise((ok) => { const s = net.connect(port, '127.0.0.1', () => { s.write('GET /api/v1/agent/ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'); s.resetAndDestroy(); ok(); }); s.on('error', () => {}); });
  await sleep(200);
  assert.equal((await ask('/api/v1/demo')).status, 200); assert.equal(gw.exitCode, null);
});

test('목록 밖은 404, 검색에 잡히지 않는 머리글, 큰 글은 413', async () => {
  for (const p of ['/api/v1/agent/ws', '/api/v1/auth/login', '/api/v1/pairing', '/api/v1/system/apps', '/api/docs']) assert.equal((await ask(p)).status, 404, p);
  for (const p of ['/api/v1/demo', '/robots.txt', '/api/nope']) assert.match((await ask(p)).headers['x-robots-tag'], /noindex/, p);
  const n = seen.length, big = 'x'.repeat(300 * 1024);
  assert.equal((await ask('/api/v1/missions', { method: 'POST', headers: { 'content-length': big.length }, body: big }).catch(() => ({ status: 413 }))).status, 413);
  assert.equal(seen.length, n, '데모 서버까지 가지 않는다');
  assert.equal((await ask('/api/v1/missions', { method: 'POST', chunks: Array(10).fill(big.slice(0, 40_000)) }).catch(() => ({ status: 413 }))).status, 413);
});

test('세션 한도는 터널이 알려 준 방문자마다 따로', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await session('203.0.113.1')).status, 200);
  assert.equal((await session('203.0.113.1')).status, 429);
  assert.equal((await session('203.0.113.2')).status, 200);
  for (let i = 0; i < 10; i++) assert.equal((await session(`2001:db8:0:1::${i + 1}`)).status, 200);
  assert.equal((await session('2001:db8::1:9:9:9:9')).status, 429, '같은 /64');
  assert.equal((await session('2001:db8:0:2::1')).status, 200);
});

test('WS 는 검사한 주소 그대로 넘긴다', async () => {
  await raw('GET /api/v1/agent/ws/../../ws?x=1 HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  assert.equal(seen.at(-1).url, '/api/v1/ws?x=1');
});

test('늦은 답 한 번은 503 이 아니다. 서버가 없어지면 503, 이어지면 되돌리기를 부른다', { timeout: 60_000 }, async () => {
  late = 1; const end = Date.now() + 9000;
  while (Date.now() < end) { assert.notEqual((await ask('/api/v1/me')).status, 503); await sleep(300); }
  assert.equal(late, 0);
  assert.doesNotMatch(existsSync(join(ROOT, 'calls')) ? readFileSync(join(ROOT, 'calls'), 'utf8') : '', /reset/, '늦은 답을 「방문 없음」 으로 보고 되돌리지 않는다');
  api.close(); api.closeAllConnections();
  assert.ok(await until(async () => (await ask('/api/v1/me')).status === 503, 8000));
  const page = await ask('/'); assert.equal(page.status, 503); assert.match(page.body, /foothold-project\.vercel\.app\/hiring-demo#\/video"[^>]*>영상으로 보기/);
  assert.ok(await until(() => /reset/.test(readFileSync(join(ROOT, 'calls'), 'utf8')), 20_000));
});

test('운영 사본 데모: 시뮬 범위 쓰기는 넘기고 실기 · 계정 · 조직 · 설치는 막는다', async () => {
  const { allowed } = await import('./gateway.mjs');
  for (const [m, p] of [['POST', '/api/v1/sites'], ['PATCH', '/api/v1/floors/f1'], ['POST', '/api/v1/buildings/b1/floors'],
    ['POST', '/api/v1/floors/f1/map-versions'], ['PATCH', '/api/v1/map-versions/v1/meta'], ['POST', '/api/v1/map-versions/v1/rollback'],
    ['PUT', '/api/v1/terrains/t1'], ['POST', '/api/v1/approvals/a1/approve'], ['POST', '/api/v1/trash/floor/f1/restore'],
    ['PATCH', '/api/v1/robots/r1']]) assert.equal(allowed(m, p), true, `${m} ${p}`);
  for (const [m, p] of [['POST', '/api/v1/robots'], ['POST', '/api/v1/robots/r1/connection'], ['POST', '/api/v1/pairing/claim'],
    ['POST', '/api/v1/system/apps/agent/install'], ['PATCH', '/api/v1/me'], ['POST', '/api/v1/me/password'], ['POST', '/api/v1/users'],
    ['PATCH', '/api/v1/org/settings'], ['POST', '/api/v1/floors/f1/voxel-maps'], ['POST', '/api/v1/robots/r1/slam/start'],
    ['POST', '/api/v1/agent/robots/r1/ws'], ['POST', '/api/v1/uploads'], ['PUT', '/api/v1/map-versions/v1/model'],
    ['POST', '/api/v1/map-versions/v1/derived-upload']]) assert.equal(allowed(m, p), false, `${m} ${p}`);
});

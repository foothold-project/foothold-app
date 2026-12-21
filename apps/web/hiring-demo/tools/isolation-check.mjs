// 채용 데모 격리 점검 (요청서 5 절). 이 PC 의 127.0.0.1 새 포트에서만 돈다. 운영 호스트 · 로봇에는 어떤 요청도 보내지 않는다.
// 사용: node hiring-demo/tools/isolation-check.mjs <결과 폴더> [포트]
//  - 방문자마다 새 브라우저 문맥(시크릿 창과 같음), 새 임시 Chrome 프로필. 사용자 브라우저 프로필 · 로그인 정보는 쓰지 않는다
//  - 「기존 로그인 브라우저」 는 가짜 쿠키 · 가짜 저장소 값으로 흉내 낸다(실제 값 아님)
//  - 직접 호출 시험의 대상은 같은 출처 /api 와 127.0.0.1:9(닫힌 포트) 뿐이다
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeServer } from '../serve.mjs';
import { launch, visitor } from './cdp.mjs';

const out = process.argv[2];
if (!out) throw new Error('결과 폴더를 주세요');
const port = Number(process.argv[3] ?? 18930);
const base = `http://127.0.0.1:${port}/`;
await mkdir(out, { recursive: true });
const root = await realpath(fileURLToPath(new URL('../dist', import.meta.url)));
const srv = makeServer(root);
await new Promise((r) => srv.listen(port, '127.0.0.1', r));
const results = [];
const check = (name, pass, detail) => { results.push({ name, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + JSON.stringify(detail) : ''}`); };
const allowedHost = `127.0.0.1:${port}`;
const offHost = (v) => v.net.requests.filter((r) => { try { const u = new URL(r.url); return !['data:', 'blob:'].includes(u.protocol) && u.host !== allowedHost; } catch { return true; } });
const netSummary = (v) => ({ requests: v.net.requests.length, hosts: [...new Set(v.net.requests.map((r) => { try { return new URL(r.url).host || new URL(r.url).protocol; } catch { return r.url; } }))], websockets: v.net.sockets.length, api: v.net.requests.filter((r) => r.url.includes('/api')).length });

const b = await launch();
try {
  // ① 데스크톱 시크릿: 첫 화면 · 영상 쪽 · 띠
  const v = await visitor(b);
  const shot = (n) => v.shot(join(out, n));
  await v.goto(base); await shot('01-home-desktop.png');
  const liveHref = await v.evaluate('document.querySelector("[data-cta=try]").getAttribute("href")');
  check('첫 화면: 「채용 데모 체험」 은 공개 데모 주소로', liveHref === 'https://demo.foothold-project.dev', liveHref);
  await v.click('[data-cta="video"]'); await v.sleep(800); await shot('02-video-desktop.png');
  const bandAll = await v.evaluate('document.querySelectorAll("[data-mock-band]").length');
  check('데스크톱: 띠 「모의 기체 · 실제 로봇 미연결」 하나', bandAll === 1, { bandAll });
  const storageKeys = await v.evaluate('({ session: Object.keys(sessionStorage), local: Object.keys(localStorage), cookie: document.cookie })');
  check('저장: 저장소 · 쿠키를 쓰지 않음', storageKeys.session.length === 0 && storageKeys.local.length === 0 && storageKeys.cookie === '', storageKeys);
  check('데스크톱: 운영 호스트 · 바깥 요청 0', offHost(v).length === 0, netSummary(v));
  check('데스크톱: WebSocket 0', v.net.sockets.length === 0);

  // ② 모바일 시크릿
  const m = await visitor(b, { width: 390, height: 844, mobile: true });
  await m.goto(base); await m.shot(join(out, '11-home-mobile.png'));
  await m.goto(base + '#/video'); await m.sleep(800); await m.shot(join(out, '12-video-mobile.png'));
  const overflow = await m.evaluate('document.documentElement.scrollWidth - innerWidth');
  check('모바일: 가로 넘침 없음', overflow <= 0, { overflow });
  check('모바일: 운영 호스트 · 바깥 요청 0 · WebSocket 0', offHost(m).length === 0 && m.net.sockets.length === 0, netSummary(m));
  // ④ 기존 로그인 브라우저 흉내: 가짜 운영 쿠키 · 가짜 저장소 값을 먼저 심는다
  const o = await visitor(b);
  await o.send('Network.setCookie', { name: 'fh_s', value: 'FAKE-TEST-ONLY', domain: '127.0.0.1', path: '/api/v1', httpOnly: true, secure: false, sameSite: 'Strict' });
  await o.send('Network.setCookie', { name: 'fh_s', value: 'FAKE-TEST-ONLY-ROOT', domain: '127.0.0.1', path: '/', httpOnly: true });
  await o.goto(base + 'favicon-none.svg');   // 같은 출처 빈 쪽에서 저장소 값을 심는다
  await o.evaluate('localStorage.setItem("fh.session", "FAKE-TEST-ONLY"); localStorage.setItem("fh.user", "{\\"display_name\\":\\"가짜 운영자\\",\\"role\\":\\"ORG_ADMIN\\"}"); sessionStorage.setItem("fh.csrf", "FAKE")');
  o.net.requests.length = 0;
  await o.goto(base + '#/video'); await o.sleep(500);
  const page = await o.evaluate('document.body.innerText');
  const apiCalls = o.net.requests.filter((r) => r.url.includes('/api'));
  check('기존 로그인 흉내: 화면에 운영 계정 정보 없음', !/가짜 운영자|ORG_ADMIN|FAKE/.test(page));
  check('기존 로그인 흉내: /api 요청 0 (쿠키가 실릴 요청 없음)', apiCalls.length === 0, netSummary(o));
  check('기존 로그인 흉내: 바깥 요청 0 · WebSocket 0', offHost(o).length === 0 && o.net.sockets.length === 0);
  const demoKeys = await o.evaluate('Object.keys(sessionStorage).sort()');
  check('기존 로그인 흉내: 데모는 저장소 열쇠를 더하지 않음', JSON.stringify(demoKeys) === JSON.stringify(['fh.csrf']), demoKeys);

  // ⑥ 영상 실패: gif 요청을 브라우저에서 실패시킨다
  const f = await visitor(b);
  await f.send('Fetch.enable', { patterns: [{ urlPattern: '*.gif' }] });
  b.on((msg) => { if (msg.method === 'Fetch.requestPaused') b.send('Fetch.failRequest', { requestId: msg.params.requestId, errorReason: 'Failed' }, msg.sessionId).catch(() => {}); });
  await f.goto(base + '#/video'); await f.sleep(800);
  const fail = await f.evaluate('({ notice: document.querySelectorAll("[data-video-failed]").length, stills: document.querySelectorAll(".hd-stills img").length, loaded: [...document.querySelectorAll(".hd-stills img")].filter((i) => i.complete && i.naturalWidth > 0).length })');
  await f.shot(join(out, '14-video-failed-stills.png'), true);
  check('영상 실패: 두 편 모두 설명 붙은 스틸컷으로', fail.notice === 2 && fail.stills === 8 && fail.loaded === 8, fail);

  // ⑦ 직접 호출 거절: 브라우저 안(CSP) · 서버(410 · 403)
  const p = await visitor(b);
  await p.goto(base);
  const probe = await p.evaluate(`(async () => {
    const r = {};
    try { await fetch('/api/v1/robots'); r.fetchSame = 'sent'; } catch (e) { r.fetchSame = 'blocked: ' + e.name; }
    try { await fetch('http://127.0.0.1:9/api/v1/robots'); r.fetchOther = 'sent'; } catch (e) { r.fetchOther = 'blocked: ' + e.name; }
    r.ws = await new Promise((ok) => { try { const s = new WebSocket('ws://127.0.0.1:${port}/api/v1/ws'); s.onopen = () => ok('open'); s.onerror = () => ok('error'); setTimeout(() => ok('timeout'), 2000); } catch (e) { ok('blocked: ' + e.name); } });
    r.xhr = await new Promise((ok) => { const q = new XMLHttpRequest(); q.open('GET', '/api/v1/me'); q.onload = () => ok('loaded ' + q.status); q.onerror = () => ok('error'); try { q.send(); } catch (e) { ok('blocked: ' + e.name); } });
    return r;
  })()`);
  await p.sleep(300);
  const reached = p.net.requests.filter((r) => r.url.includes('/api') || r.url.includes(':9/'));
  check('직접 호출(브라우저): fetch · XHR · WebSocket 모두 막힘', !/sent|open|loaded/.test(JSON.stringify(probe)), { probe, cspReports: p.net.csp.length });
  check('직접 호출(브라우저): CSP 가 막아 네트워크로 나간 /api 응답 0', reached.every((r) => p.net.failed.length > 0), { attempts: reached.length, failed: p.net.failed.map((x) => x.reason) });
  const apiStatus = await new Promise((ok) => { const s = connect(port, '127.0.0.1', () => s.write('GET /api/v1/robots HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')); let t = ''; s.on('data', (d) => { t += d; }); s.on('end', () => ok(t.split('\r\n')[0])); });
  const wsStatus = await new Promise((ok) => { const s = connect(port, '127.0.0.1', () => s.write('GET /api/v1/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n')); let t = ''; s.on('data', (d) => { t += d; }); s.on('end', () => ok(t.split('\r\n')[0])); s.on('close', () => ok(t.split('\r\n')[0])); });
  const postStatus = await new Promise((ok) => { const s = connect(port, '127.0.0.1', () => s.write('POST /index.html HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')); let t = ''; s.on('data', (d) => { t += d; }); s.on('end', () => ok(t.split('\r\n')[0])); });
  check('직접 호출(서버): /api 410 · WebSocket 403 · 쓰기 405', /410/.test(apiStatus) && /403/.test(wsStatus) && /405/.test(postStatus), { apiStatus, wsStatus, postStatus });

  // 묶음 글자 검사: 운영 주소 · 네트워크 API 가 빌드 결과에 없는지
  const { readdir } = await import('node:fs/promises');
  const js = (await Promise.all((await readdir(join(root, 'assets'))).filter((n) => n.endsWith('.js')).map((n) => readFile(join(root, 'assets', n), 'utf8')))).join('\n').replaceAll('https://demo.foothold-project.dev', '');   // 공개 데모 링크는 뺀다
  const hits = Object.fromEntries(['foothold-project.dev', 'fetch(', 'XMLHttpRequest', 'new WebSocket', 'EventSource', '/api/', 'localStorage', 'document.cookie', '8830'].map((k) => [k, js.split(k).length - 1]));
  check('빌드 묶음: 운영 주소 · 네트워크 API 글자 0', Object.values(hits).every((n) => n === 0), hits);

  const all = [v, m, o, f];
  const total = { requests: all.reduce((n, y) => n + y.net.requests.length, 0), offHost: all.reduce((n, y) => n + offHost(y).length, 0), websockets: all.reduce((n, y) => n + y.net.sockets.length, 0) };
  check('전체(시험 호출 제외 방문자 넷): 운영 호스트 · 바깥 요청 0 · WebSocket 0', total.offHost === 0 && total.websockets === 0, total);
  await writeFile(join(out, 'isolation-result.json'), JSON.stringify({ base, at: new Date().toISOString(), results, network: Object.fromEntries([['desktop', v], ['mobile', m], ['loggedin-fake', o], ['video-fail', f], ['probe', p]].map(([k, y]) => [k, { ...netSummary(y), urls: y.net.requests.map((r) => r.url), csp: y.net.csp }])) }, null, 2));
} finally {
  await b.close();
  srv.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);

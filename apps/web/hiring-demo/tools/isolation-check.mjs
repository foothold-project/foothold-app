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
  // ① 데스크톱 시크릿: 90 초 흐름을 그대로 따라가며 캡처
  const v = await visitor(b);
  const shot = (n) => v.shot(join(out, n));
  await v.goto(base); await shot('01-home-desktop.png');
  await v.click('[data-cta="try"]'); await v.sleep(300); await shot('02-fleet.png');
  await v.click('[data-robot="A1"]'); await shot('03-fleet-selected.png');
  await v.click('[data-next]');
  await v.click('[data-move="forward"]'); const rejectNoLease = await v.text('[data-reply]');
  await v.click('[data-lease]'); await v.click('[data-move="forward"]'); await v.sleep(600); await shot('04-robot-moving.png');
  await v.click('[data-stop]'); await v.click('[data-move="left"]'); const rejectStopped = await v.text('[data-reply]');
  await shot('05-robot-stop-first.png');
  const bandSeen = await v.evaluate('(() => { const r = document.querySelector("[data-mock-band]").getBoundingClientRect(); return { scrolled: scrollY, top: Math.round(r.top), seen: scrollY > 0 && r.top >= 0 && r.bottom <= innerHeight }; })()');
  await v.click('[data-sensor="lidar"]'); await v.sleep(300); const lidar = await v.evaluate('!!document.querySelector("[data-sensor-view=lidar] canvas")');
  await v.click('[data-sensor="rgb"]'); await v.sleep(300); const rgb = await v.evaluate('!!document.querySelector("[data-sensor-view=rgb] img")');
  await v.click('[data-next]');
  await v.click('[data-slot="10:00"]'); await shot('06-mission-slot.png');
  await v.click('[data-rehearse]'); await v.sleep(1500); await shot('07-rehearsal-running.png');
  await v.sleep(2600);
  const report = await v.text('[data-report]'); await shot('08-rehearsal-report.png');
  await v.click('[data-next]'); await v.sleep(300); await shot('09-record.png');
  const snapshot = await v.text('[data-snapshot]');
  const bandAll = await v.evaluate('document.querySelectorAll("[data-mock-band]").length');
  check('데스크톱: 조종권 없을 때 이동 거절', /조종권이 없습니다/.test(rejectNoLease ?? ''), rejectNoLease);
  check('데스크톱: 정지 뒤 이동 거절 (정지 우선)', /정지 중/.test(rejectStopped ?? ''), rejectStopped);
  check('데스크톱: Depth · LiDAR · RGB 열림', lidar && rgb);
  check('데스크톱: 예행 보고서에 멈춘 지점과 까닭', /지점 4 앞/.test(report ?? '') && /마주침/.test(report ?? ''));
  check('데스크톱: 기록에서 그 시점 상태', /모의 A-1/.test(snapshot ?? '') && /멈춤/.test(snapshot ?? ''));
  check('데스크톱: 띠 「모의 기체 · 실제 로봇 미연결」 하나 · 스크롤해도 보임', bandAll === 1 && bandSeen.seen, bandSeen);
  // 새로고침: 상태 유지
  await v.reload();
  const afterReload = await v.evaluate('JSON.parse(sessionStorage.getItem("fh-hiring-demo.v1")).selected');
  check('새로고침: 탭 상태 유지', afterReload === 'A1', afterReload);
  // 초기화
  await v.click('[data-reset]'); await v.sleep(300);
  const afterReset = await v.evaluate('({ sel: JSON.parse(sessionStorage.getItem("fh-hiring-demo.v1")).selected, step: document.querySelector("[data-stage]")?.dataset.stage })');
  await shot('10-reset.png');
  check('초기화: 첫 장면', afterReset.sel === null && afterReset.step === '0', afterReset);
  const storageKeys = await v.evaluate('({ session: Object.keys(sessionStorage), local: Object.keys(localStorage), cookie: document.cookie })');
  check('저장: 탭 저장소 열쇠 하나 · localStorage · 쿠키 없음', storageKeys.session.length === 1 && storageKeys.local.length === 0 && storageKeys.cookie === '', storageKeys);
  check('데스크톱: 운영 호스트 · 바깥 요청 0', offHost(v).length === 0, netSummary(v));
  check('데스크톱: WebSocket 0', v.net.sockets.length === 0);

  // ② 모바일 시크릿
  const m = await visitor(b, { width: 390, height: 844, mobile: true });
  await m.goto(base); await m.shot(join(out, '11-home-mobile.png'));
  await m.click('[data-cta="try"]'); await m.click('[data-robot="B2"]'); await m.click('[data-next]'); await m.sleep(300);
  await m.shot(join(out, '12-robot-mobile.png'));
  const overflow = await m.evaluate('document.documentElement.scrollWidth - innerWidth');
  check('모바일: 가로 넘침 없음', overflow <= 0, { overflow });
  check('모바일: 운영 호스트 · 바깥 요청 0 · WebSocket 0', offHost(m).length === 0 && m.net.sockets.length === 0, netSummary(m));

  // ③ 두 방문자 분리: m 은 B2 를 골랐다. 새 방문자는 처음 상태여야 한다
  const w = await visitor(b);
  await w.goto(base + '#/try'); await w.sleep(300);
  const wSel = await w.evaluate('sessionStorage.getItem("fh-hiring-demo.v1") && JSON.parse(sessionStorage.getItem("fh-hiring-demo.v1")).selected');
  const mSel = await m.evaluate('JSON.parse(sessionStorage.getItem("fh-hiring-demo.v1")).selected');
  check('두 방문자: 서로의 상태가 보이지 않음', mSel === 'B2' && wSel === null, { mSel, wSel });

  // ④ 기존 로그인 브라우저 흉내: 가짜 운영 쿠키 · 가짜 저장소 값을 먼저 심는다
  const o = await visitor(b);
  await o.send('Network.setCookie', { name: 'fh_s', value: 'FAKE-TEST-ONLY', domain: '127.0.0.1', path: '/api/v1', httpOnly: true, secure: false, sameSite: 'Strict' });
  await o.send('Network.setCookie', { name: 'fh_s', value: 'FAKE-TEST-ONLY-ROOT', domain: '127.0.0.1', path: '/', httpOnly: true });
  await o.goto(base + 'favicon-none.svg');   // 같은 출처 빈 쪽에서 저장소 값을 심는다
  await o.evaluate('localStorage.setItem("fh.session", "FAKE-TEST-ONLY"); localStorage.setItem("fh.user", "{\\"display_name\\":\\"가짜 운영자\\",\\"role\\":\\"ORG_ADMIN\\"}"); sessionStorage.setItem("fh.csrf", "FAKE")');
  o.net.requests.length = 0;
  await o.goto(base + '#/try'); await o.sleep(300);
  await o.click('[data-robot="A2"]'); await o.click('[data-next]');
  const page = await o.evaluate('document.body.innerText');
  const apiCalls = o.net.requests.filter((r) => r.url.includes('/api'));
  check('기존 로그인 흉내: 화면에 운영 계정 정보 없음', !/가짜 운영자|ORG_ADMIN|FAKE/.test(page));
  check('기존 로그인 흉내: /api 요청 0 (쿠키가 실릴 요청 없음)', apiCalls.length === 0, netSummary(o));
  check('기존 로그인 흉내: 바깥 요청 0 · WebSocket 0', offHost(o).length === 0 && o.net.sockets.length === 0);
  const demoKeys = await o.evaluate('Object.keys(sessionStorage).sort()');
  check('기존 로그인 흉내: 데모는 자기 열쇠만 더함', JSON.stringify(demoKeys) === JSON.stringify(['fh-hiring-demo.v1', 'fh.csrf']), demoKeys);

  // ⑤ 만료: 31 분 전에 시작한 상태를 심고 다시 연다
  const x = await visitor(b);
  await x.goto(base + '#/try');
  await x.evaluate(`sessionStorage.setItem("fh-hiring-demo.v1", JSON.stringify({ ...JSON.parse(sessionStorage.getItem("fh-hiring-demo.v1")), started: Date.now() - 31 * 60 * 1000, selected: "A2", step: 2 }))`);
  await x.reload();
  const expired = await x.evaluate('({ toast: document.querySelector("[data-toast]")?.innerText ?? null, sel: JSON.parse(sessionStorage.getItem("fh-hiring-demo.v1")).selected })');
  await x.shot(join(out, '13-expired.png'));
  check('만료: 30 분 넘은 상태는 처음으로', expired.sel === null && /30 분/.test(expired.toast ?? ''), expired);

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
  const js = (await Promise.all((await readdir(join(root, 'assets'))).filter((n) => n.endsWith('.js')).map((n) => readFile(join(root, 'assets', n), 'utf8')))).join('\n');
  const hits = Object.fromEntries(['foothold-project.dev', 'fetch(', 'XMLHttpRequest', 'new WebSocket', 'EventSource', '/api/', 'localStorage', 'document.cookie', '8830'].map((k) => [k, js.split(k).length - 1]));
  check('빌드 묶음: 운영 주소 · 네트워크 API 글자 0', Object.values(hits).every((n) => n === 0), hits);

  const all = [v, m, w, o, x, f];
  const total = { requests: all.reduce((n, y) => n + y.net.requests.length, 0), offHost: all.reduce((n, y) => n + offHost(y).length, 0), websockets: all.reduce((n, y) => n + y.net.sockets.length, 0) };
  check('전체(시험 호출 제외 방문자 여섯): 운영 호스트 · 바깥 요청 0 · WebSocket 0', total.offHost === 0 && total.websockets === 0, total);
  await writeFile(join(out, 'isolation-result.json'), JSON.stringify({ base, at: new Date().toISOString(), results, network: Object.fromEntries([['desktop', v], ['mobile', m], ['second', w], ['loggedin-fake', o], ['expired', x], ['video-fail', f], ['probe', p]].map(([k, y]) => [k, { ...netSummary(y), urls: y.net.requests.map((r) => r.url), csp: y.net.csp }])) }, null, 2));
} finally {
  await b.close();
  srv.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);

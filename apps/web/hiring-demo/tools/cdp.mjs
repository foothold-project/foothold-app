// 격리 점검용 작은 CDP 도구. 새 임시 프로필의 headless Chrome 을 띄우고(사용자 프로필 · 로그인 정보 안 씀),
// 방문자마다 따로 브라우저 문맥(시크릿 창과 같음)을 만들어 그 쪽의 모든 네트워크 요청 · WebSocket 생성을 기록한다.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(chrome = process.env.CHROME || 'google-chrome') {
  const dir = await mkdtemp(join(tmpdir(), 'fh-hiring-demo-chrome-'));
  const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-component-update', '--disable-default-apps',
    '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i++) { await sleep(100); port = await readFile(join(dir, 'DevToolsActivePort'), 'utf8').then((t) => t.split('\n'), () => null); }
  if (!port) throw new Error('Chrome 이 디버그 포트를 열지 않았습니다');
  const ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let seq = 0;
  const wait = new Map(), listeners = new Set();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && wait.has(msg.id)) { const w = wait.get(msg.id); wait.delete(msg.id); msg.error ? w.no(new Error(JSON.stringify(msg.error))) : w.ok(msg.result); }
    else for (const f of listeners) f(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { const id = ++seq; wait.set(id, { ok, no }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  return {
    send, on: (f) => { listeners.add(f); return () => listeners.delete(f); },
    async close() { try { await send('Browser.close'); } catch { /* 이미 닫힘 */ } proc.kill(); await sleep(300); await rm(dir, { recursive: true, force: true }); },
  };
}

/** 방문자 하나 = 새 브라우저 문맥(쿠키 · 저장소 따로) + 탭 하나. net 에 이 탭의 모든 요청이 쌓인다 */
export async function visitor(b, { width = 1440, height = 900, mobile = false } = {}) {
  const { browserContextId } = await b.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await b.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => b.send(m, p, sessionId);
  const net = { requests: [], sockets: [], failed: [], csp: [], console: [] };
  b.on((msg) => {
    if (msg.sessionId !== sessionId) return;
    const p = msg.params;
    if (msg.method === 'Network.requestWillBeSent') net.requests.push({ url: p.request.url, method: p.request.method, type: p.type, cookie: p.request.headers?.Cookie ?? null });
    if (msg.method === 'Network.webSocketCreated') net.sockets.push(p.url);
    if (msg.method === 'Network.loadingFailed') net.failed.push({ id: p.requestId, reason: p.blockedReason || p.errorText });
    if (msg.method === 'Log.entryAdded' && /Content Security Policy/i.test(p.entry.text)) net.csp.push(p.entry.text.slice(0, 200));
    if (msg.method === 'Runtime.consoleAPICalled') net.console.push(p.args.map((a) => a.value).join(' '));
  });
  await s('Network.enable'); await s('Page.enable'); await s('Runtime.enable'); await s('Log.enable');
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) {
    await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await s('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0 Mobile Safari/537.36' });
  }
  const evaluate = async (expression) => {
    const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return {
    send: s, net, browserContextId, evaluate,
    async goto(url) {
      let off; const done = new Promise((ok) => { off = b.on((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { off(); ok(); } }); });
      const r = await s('Page.navigate', { url });
      if (r.loaderId) await Promise.race([done, sleep(15000)]); else { off(); }   // 같은 문서 안(# 만 바뀜)이면 load 가 없다
      await sleep(400);
    },
    async reload() { const done = new Promise((ok) => { const off = b.on((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { off(); ok(); } }); }); await s('Page.reload', {}); await Promise.race([done, sleep(15000)]); await sleep(400); },
    async click(sel) { const ok = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.scrollIntoView({ block: 'center' }); e.click(); return true; })()`); if (!ok) throw new Error('없는 요소: ' + sel); await sleep(250); },
    text: (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`),
    async shot(path, full = false) {
      const { data } = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full });
      const { writeFile } = await import('node:fs/promises'); await writeFile(path, Buffer.from(data, 'base64'));
    },
    sleep,
  };
}

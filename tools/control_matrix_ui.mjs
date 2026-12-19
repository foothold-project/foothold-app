// 분류 · 조종 행렬 ④ PC 로봇 탭 실제 누름 (tools/control_matrix.sh UI=1 이 부름)
// 작성 · 2026-12-06 Claude 작업자 (task_d0fb192236f0) · 근거 · 팀장 12/06 05:46 조종 변수 시험
// 요지 · BASE 스택에 local-admin 으로 들어가 시뮬 로봇 하나의 로봇 탭에서 키보드 이동 · 돌기 · 두 키 · 앱 STOP · 조종 시작 · 행동 일곱 · 모드 넷을 누르고
//        /api/v1/robots 위치 · 잠금으로 몸까지 갔는지 본다. 줄마다 ROW|칸|기대|결과|PASS·FAIL. STEP=after_restart 는 서버 재시작 뒤 칸
// 상태 · 계정 값은 ACCOUNTS 파일에서 읽고 출력하지 않는다. 1920×1080 기준 좌표 (행동 단추 줄)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const PW = process.env.NODE_PW || '/home/jay/mai/tmp/mai/deliver-1129/a12-browser-tools/node_modules/playwright-core/index.mjs';
const { chromium } = await import(PW);
const base = process.env.BASE, out = (process.env.OUTDIR || '.') + '/shots'; mkdirSync(out, { recursive: true });
const env = Object.fromEntries(readFileSync(process.env.ACCOUNTS, 'utf8').split('\n').filter(l => l.includes('=') && !l.startsWith('#')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const loc = (p) => p.evaluate(async () => { const j = await (await fetch('/api/v1/robots', { credentials: 'same-origin' })).json(); const it = (j.items || j)[0];
  return { x: it.location?.x, y: it.location?.y, yaw: it.location?.yaw, status: it.status, latch: it.latch_reason, lease: !!it.lease }; });
const dist = (a, b) => Math.hypot((b.x ?? 0) - (a.x ?? 0), (b.y ?? 0) - (a.y ?? 0));
const rows = [];
const row = (cell, expect, got, ok) => { rows.push({ cell, expect, got, ok }); console.log(`ROW|${cell}|${expect}|${got}|${ok ? 'PASS' : 'FAIL'}`); };
const text = (p) => p.evaluate(() => document.body.innerText);
async function hold(p, key, ms) { await p.mouse.click(960, 600); await p.keyboard.down(key); await p.waitForTimeout(ms); await p.keyboard.up(key); await p.waitForTimeout(1500); }
async function take(p, wait) {
  const b = p.locator('text="조종 시작" >> visible=true'); if (await b.count()) { await b.first().click(); await wait(3500); }
  for (const name of ['확인', '일어서기']) {   // 다시 시작 확인 창 (「일으킬까요?」) 은 일어서기
    const ok = p.locator(`[role=dialog] >> text="${name}" >> visible=true`); if (await ok.count()) { await ok.first().click(); await wait(2500); break; }
  }
}
async function drive(p, wait, tag, key = 'ArrowUp', ms = 2500) {
  const a = await loc(p); const t0 = Date.now(); await hold(p, key, ms); const b = await loc(p);
  return { d: dist(a, b), dyaw: Math.abs((b.yaw ?? 0) - (a.yaw ?? 0)), a, b };
}
async function run({ p, wait, shot }) {
  await p.getByText('로봇', { exact: true }).first().click(); await wait(6000);
  await shot('m00-before');
  await take(p, wait); await shot('m01-taken');
  let r = await drive(p, wait); await shot('m02-drive');
  row('정상 · 키보드 위 2.5 s', '몸이 앞으로 감 · 잠금 없음', `${r.d.toFixed(2)} m · ${r.b.status} · latch ${r.b.latch}`, r.d > .1 && !r.b.latch);
  r = await drive(p, wait, 'turn', 'KeyA', 2000);
  row('정상 · 키보드 A 돌기 2 s', '몸이 돎', `yaw ${r.dyaw.toFixed(2)} rad`, r.dyaw > .2);
  // 두 입력 동시: 위 + D
  await p.mouse.click(960, 600); const a2 = await loc(p); await p.keyboard.down('ArrowUp'); await p.keyboard.down('KeyD'); await wait(3000);
  await p.keyboard.up('KeyD'); await p.keyboard.up('ArrowUp'); await wait(1500); const b2 = await loc(p);
  row('두 입력 동시 · 위 + D', '앞+돌기 · 잠금 없음', `${dist(a2, b2).toFixed(2)} m · yaw ${Math.abs(b2.yaw - a2.yaw).toFixed(2)} · latch ${b2.latch}`, dist(a2, b2) > .1 && !b2.latch);
  // 앱 STOP (Space) → 잠금 → 입력 안 먹음 → 조종 시작 → 다시 감
  await p.mouse.click(960, 600); await p.keyboard.press('Space'); await wait(2500); await shot('m03-stop');
  let s = await loc(p); const t3 = await text(p);
  row('앱 STOP (Space)', '잠금 (사람 STOP) · 화면에 조종 시작', `status ${s.status} · latch ${s.latch} · 「조종 시작」 ${t3.includes('조종 시작')}`, t3.includes('조종 시작'));
  r = await drive(p, wait);
  row('STOP 뒤 키보드 위', '몸 안 움직임', `${r.d.toFixed(2)} m`, r.d < .15);
  await take(p, wait); r = await drive(p, wait); await shot('m04-resumed');
  row('「조종 시작」 으로 풀기 → 위', '다시 감', `${r.d.toFixed(2)} m · latch ${r.b.latch}`, r.d > .1 && !r.b.latch);
  // 행동 단추 일곱
  // 자세가 바뀌는 단추는 끝 자세까지 본다 (12/06 Codex 검수: 두 번째 앉기 = 일어섬 「서 있음」)
  for (const [name, after, want] of [['앉기', 3500, '앉아 있음'], ['앉기', 4500, '서 있음'], ['엎드리기', 4000, '엎드려 있음'], ['일어서기', 4500, '서 있음'], ['기지개', 5000], ['악수', 5000], ['하트', 5000], ['인사', 5000]]) {
    const X = { 앉기: 737, 일어서기: 811, 엎드리기: 885, 기지개: 959, 악수: 1033, 하트: 1107, 인사: 1181 }[name];
    await p.mouse.click(X, 940);   // 조종 중 전체 배치의 행동 단추 줄 (1920x1080)
    await wait(after);
    const t = await text(p); const refused = (t.match(/거부[^\n]*/) || [''])[0];
    const pose = (t.match(/(서 있음|앉아 있음|엎드려 있음|바뀌는 중|자세 모름)/) || [''])[0];
    await shot(`m05-${name}`);
    row(`행동 「${name}」`, want ? `거부 띠 없음 · 자세 ${want}` : '서버 접수 · 거부 띠 없음', `자세 ${pose || '-'} ${refused}`, !refused && (!want || pose === want));
  }
  r = await drive(p, wait); row('행동 뒤 위', '다시 감', `${r.d.toFixed(2)} m`, r.d > .1);
  // 모드 전환 Shift+n → 확인 창 「<모드> 로 바꾸기」 → 위
  for (const [n, name] of [['1', 'Classic'], ['2', 'Sports'], ['4', 'AME-2'], ['3', 'START']]) {
    await p.mouse.click(960, 600); await p.keyboard.press(`Shift+Digit${n}`); await wait(1200);
    const go = p.locator(`text="${name} 로 바꾸기" >> visible=true`); if (await go.count()) await go.first().click();
    await wait(8000);
    const t = await text(p); const mode = (t.match(/모드\s*\n\s*(\S+)/) || ['', '?'])[1];
    r = await drive(p, wait); await shot(`m06-mode-${name}`);
    row(`모드 ${name} (Shift+${n}) → 위`, '모드 바뀜 · 몸 감 · 잠금 없음', `모드 칸 ${mode} · ${r.d.toFixed(2)} m · latch ${r.b.latch}`, mode === name && r.d > .1 && !r.b.latch);
  }
  console.log('ROWS', JSON.stringify(rows));
}
async function after_restart({ p, wait, shot }) {
  await p.getByText('로봇', { exact: true }).first().click(); await wait(8000);
  const t = await text(p); await shot('m10-after-restart');
  const s = await loc(p);
  row('서버 재시작 뒤 화면', '「정지 잠금」 글 없음', `status ${s.status} · latch ${s.latch} · 정지 잠금 글 ${t.includes('정지 잠금')}`, !t.includes('정지 잠금') && !s.latch);
  await take(p, wait); const r = await drive(p, wait); await shot('m11-after-restart-drive');
  row('서버 재시작 뒤 조종 시작 → 위', '몸 감', `${r.d.toFixed(2)} m · latch ${r.b.latch}`, r.d > .1 && !r.b.latch);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--headless=new', '--no-proxy-server'] });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
const p = await ctx.newPage(); const wait = (ms) => p.waitForTimeout(ms);
const shot = async (name) => { await p.screenshot({ path: `${out}/${name}.png`, timeout: 60000 }).catch((e) => console.log("SHOT_FAIL", name, String(e).slice(0, 60))); };
await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
await p.locator('input[type=password]').first().waitFor({ timeout: 30000 });
await p.locator('input[autocomplete=username], input[name=username], input[type=text]').first().fill('local-admin');
await p.locator('input[type=password]').fill(env.FH_BOOTSTRAP_PASSWORD);
await p.locator('input[type=password]').press('Enter');
await wait(6000);
await (process.env.STEP === 'after_restart' ? after_restart : run)({ p, wait, shot });
await browser.close();

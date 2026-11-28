// cmd TTL 길 (MuJoCo 없이, 11/29 07:23): 끊긴 cmd 는 실제 시간 0.5 s (CMD_TTL_S) 뒤 0. 걸음이 느려도 (부하 흉내) 규칙은 cmd_age_s 로 본다.
// child.mjs 의 world.mjs 만 tests/stub 로 바꾸고 나머지 (posture · vitals · 루프 · emit) 는 그대로 돈다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const loader = new URL('./stub/loader.mjs', import.meta.url).href;

function run(stepMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--import', loader, 'child.mjs'], { cwd: here, env: { ...process.env, STUB_STEP_MS: String(stepMs) }, stdio: ['pipe', 'pipe', 'pipe'] });
    const send = (m) => p.stdin.write(JSON.stringify(m) + '\n');
    let n = 0, keep = null, cut = false, on = null, err = '', lastSent = null, lastSentAt = null;
    const steps = []; // { at: 벽시계 ms, cmd } 스텁 걸음이 몸에 넣은 명령
    const done = (v, e) => { clearInterval(keep); clearTimeout(guard); p.kill(); e ? reject(e) : resolve(v); };
    const guard = setTimeout(() => done(null, new Error(`시간 초과 · stderr ${err.slice(0, 200)}`)), 4000);
    let buf = '';
    p.stderr.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line.startsWith('STUBCMD ')) steps.push(JSON.parse(line.slice(8))); else err += line + '\n';
      }
    });
    createInterface({ input: p.stdout }).on('line', (l) => {
      const s = JSON.parse(l); n++;
      if (n === 1) send({ t: 'resume' });
      if (!keep && s.stop_requested === false) {
        keep = setInterval(() => { send({ t: 'cmd', v: [0.6, 0, 0] }); lastSent = performance.now(); lastSentAt = Date.now(); }, 50);
        setTimeout(() => { clearInterval(keep); cut = true; }, 1000);
      }
      if (s.cmd_applied[0] === 0.6) on = s;
      // 끊긴 뒤 0.5 s + 한 걸음이 지나 몇 걸음 더 볼 때까지 기다린다
      if (cut && on && s.cmd_applied[0] === 0 && s.ttl_expired && Date.now() - lastSentAt > 500 + stepMs + 200)
        done({ on, off: s, wall: (performance.now() - lastSent) / 1000, steps, lastSentAt });
    });
  });
}

for (const stepMs of [0, 100]) {
  test(`cmd 끊김 → 0 은 cmd_age_s 로 TTL 뒤 (정책 걸음 ${stepMs} ms)`, { timeout: 5000 }, async () => {
    const { on, off, wall, steps, lastSentAt } = await run(stepMs);
    // 몸에 들어간 명령 (M1): 끊기기 전에는 0.6 이 들어갔고, 끊긴 뒤 TTL 0.5 s + 한 걸음 (stepMs + 정책 주기 20 ms) + 루프 여유 30 ms 가 지난
    // 걸음은 모두 0. 보고 값 (cmd_applied) 만 0 이고 몸은 계속 걷는 잘못을 막는다.
    assert.ok(steps.some((s) => s.at <= lastSentAt && s.cmd[0] === 0.6), '끊기기 전 몸에 0.6');
    const late = steps.filter((s) => s.at > lastSentAt + 500 + stepMs + 20 + 30);
    assert.ok(late.length > 0, '끊긴 뒤 걸음 없음');
    const moving = late.filter((s) => s.cmd.some((v) => v !== 0));
    assert.equal(moving.length, 0, `TTL 뒤 몸에 들어간 명령 ${JSON.stringify(moving[0])} (끊긴 뒤 ${moving[0] && moving[0].at - lastSentAt} ms)`);
    // 벽시계 상한 = TTL 0.5 + 상태 줄 간격 0.05 + 여유 0.25. 걸음 100 ms 는 부하 흉내라 늘어나는 것이 제품 성질 (1.17 s 잼): 하한만 본다
    assert.ok(wall > 0.5 && (stepMs > 0 || wall < 0.8), `마지막 cmd → 0 ${wall.toFixed(3)} s`);
    assert.ok(on.cmd_age_s <= on.ttl_s, `마지막 0.6 줄 cmd_age_s ${on.cmd_age_s}`);
    assert.ok(off.cmd_age_s > off.ttl_s && off.cmd_age_s < 3, `첫 0 줄 cmd_age_s ${off.cmd_age_s}`);
  });
}

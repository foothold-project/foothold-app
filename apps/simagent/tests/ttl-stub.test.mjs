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
    let n = 0, keep = null, cut = false, on = null, err = '', lastSent = null;
    const done = (v, e) => { clearInterval(keep); clearTimeout(guard); p.kill(); e ? reject(e) : resolve(v); };
    const guard = setTimeout(() => done(null, new Error(`시간 초과 · stderr ${err.slice(0, 200)}`)), 4000);
    p.stderr.on('data', (d) => { err += d; });
    createInterface({ input: p.stdout }).on('line', (l) => {
      const s = JSON.parse(l); n++;
      if (n === 1) send({ t: 'resume' });
      if (!keep && s.stop_requested === false) {
        keep = setInterval(() => { send({ t: 'cmd', v: [0.6, 0, 0] }); lastSent = performance.now(); }, 50);
        setTimeout(() => { clearInterval(keep); cut = true; }, 1000);
      }
      if (s.cmd_applied[0] === 0.6) on = s;
      if (cut && on && s.cmd_applied[0] === 0 && s.ttl_expired) done({ on, off: s, wall: (performance.now() - lastSent) / 1000 });
    });
  });
}

for (const stepMs of [0, 100]) {
  test(`cmd 끊김 → 0 은 cmd_age_s 로 TTL 뒤 (정책 걸음 ${stepMs} ms)`, { timeout: 5000 }, async () => {
    const { on, off, wall } = await run(stepMs);
    // 벽시계 상한 = TTL 0.5 + 상태 줄 간격 0.05 + 여유 0.25. 걸음 100 ms 는 부하 흉내라 늘어나는 것이 제품 성질 (1.17 s 잼): 하한만 본다
    assert.ok(wall > 0.5 && (stepMs > 0 || wall < 0.8), `마지막 cmd → 0 ${wall.toFixed(3)} s`);
    assert.ok(on.cmd_age_s <= on.ttl_s, `마지막 0.6 줄 cmd_age_s ${on.cmd_age_s}`);
    assert.ok(off.cmd_age_s > off.ttl_s && off.cmd_age_s < 3, `첫 0 줄 cmd_age_s ${off.cmd_age_s}`);
  });
}

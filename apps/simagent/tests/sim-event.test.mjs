// 현실 사건 모의 줄 (child.mjs 'event', 서버 sim.event · fh_server/sim_events.py). 실제 자식 프로세스를 띄워 잰다.
// FH_SIM_SRC 필요. 서버 · 실기 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const simSrc = process.env.FH_SIM_SRC;
const skip = simSrc ? false : 'FH_SIM_SRC 없음';
const here = fileURLToPath(new URL('../', import.meta.url));

function startChild(args = []) {
  const p = spawn(process.execPath, ['child.mjs', '--map', 'collapsed-house-v2', ...args], { cwd: here, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const states = [], waiters = [];
  let stderr = '';
  p.stderr.on('data', (b) => { stderr += b; });
  createInterface({ input: p.stdout }).on('line', (line) => {
    const s = JSON.parse(line); s._rx = performance.now(); states.push(s);
    for (const w of waiters.splice(0)) if (!w.done) w.check();
  });
  const until = (pred, ms = 8000) => new Promise((resolve, reject) => {
    const w = { done: false, check() { const hit = states.find((s) => s._rx >= w.from && pred(s)); if (hit) { w.done = true; clearTimeout(w.t); resolve(hit); } else waiters.push(w); } };
    w.from = performance.now(); w.t = setTimeout(() => { w.done = true; reject(new Error('시간 초과: ' + pred)); }, ms);
    w.check();
  });
  const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
  return { p, until, send, stderr: () => stderr };
}

test('방전 · 과열 · 넘어짐 줄은 몸으로 일어나고 잘못된 값은 버린다', { skip, timeout: 90000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    const stand = await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
    assert.equal(stand.fallen, false);
    assert.ok(stand.battery_soc > 90);
    c.send({ t: 'event', kind: 'BATTERY_DRAIN', value: 15 });
    const drained = await c.until((s) => s.battery_soc <= 15);
    assert.ok(drained.battery_soc > 14, `방전 뒤 ${drained.battery_soc}`);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 65 });
    const hot = await c.until((s) => Math.max(...s.joint_temp_c) >= 64.5);
    assert.ok(Math.max(...hot.joint_temp_c) <= 65.01);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 900 });  // 범위 밖: 버림
    c.send({ t: 'event', kind: 'FALL', value: null });
    const fell = await c.until((s) => s.fallen === true, 20000);
    assert.equal(fell.fallen, true);
    assert.match(c.stderr(), /SIM_EVENT_IGNORED/);
    assert.equal(c.p.exitCode, null);  // 잘못된 줄로 자식이 죽지 않는다
  } finally { c.p.kill(); }
});

test('길 막힘 줄은 그 초 동안 걷기 명령을 0 으로 두고 (보고도 0) 지나면 다시 걷는다', { skip, timeout: 90000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true, 30000);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.posture === 'STANDING', 20000);
    const walk = setInterval(() => c.send({ t: 'cmd', v: [0.4, 0, 0] }), 50);
    try {
      await c.until((s) => s.cmd_applied.some((v) => v !== 0), 10000);
      c.send({ t: 'event', kind: 'PATH_BLOCKED', value: 3 });
      const held = await c.until((s) => s.cmd_applied.every((v) => v === 0), 5000);
      const t0 = performance.now();
      const again = await c.until((s) => s.cmd_applied.some((v) => v !== 0), 10000);
      const waited = (performance.now() - t0) / 1000;
      assert.ok(held && again && waited > 2 && waited < 6, `막힘 ${waited.toFixed(1)} 초`);
    } finally { clearInterval(walk); }
  } finally { c.p.kill(); }
});

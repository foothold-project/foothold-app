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

// 팀장 12/06 15:52 「Go2 X 는 안전상 로봇 자체에서 80 도 정도면 주저앉아. 퍼져서. 일부러」: 시뮬 몸도 가장 뜨거운 관절이
// 80 °C (HEAT_GUARD.sitC) 에 닿으면 스스로 엎드려 힘을 빼고, 걷기 명령을 받지 않으며, 모형 상한 85 °C 를 넘지 않는다.
test('과열 보호: 80 °C 에 닿으면 스스로 엎드리고 걷기 명령을 받지 않는다 · 85 °C 위로 오르지 않는다', { skip, timeout: 90000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING', 20000);
    c.send({ t: 'event', kind: 'OVERHEAT', value: 120 });
    const hot = await c.until((s) => Math.max(...s.joint_temp_c) >= 80);
    assert.ok(Math.max(...hot.joint_temp_c) <= 85.01, `${Math.max(...hot.joint_temp_c)}`);
    const lying = await c.until((s) => s.posture === 'LYING', 20000);
    assert.ok(Math.max(...lying.joint_temp_c) <= 85.01);
    c.send({ t: 'cmd', v: [0.5, 0, 0] });
    const still = await c.until((s) => s._rx > lying._rx + 1500, 8000);
    assert.equal(still.posture, 'LYING');
    assert.deepEqual(still.cmd_applied, [0, 0, 0]);
  } finally { c.p.kill(); }
});

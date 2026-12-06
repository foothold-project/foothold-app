// child.mjs 한 줄 JSON 계약 (README.md). 실제 자식 프로세스를 띄워 stdin/stdout 으로만 잰다.
// FH_SIM_SRC 필요. 서버 · 실기 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { BATTERY, AMBIENT_C, THERMAL, WEAK, individualThermal } from '../vitals.mjs';
import { loadavg } from 'node:os';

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
  const send = (o) => p.stdin.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n');
  const exited = new Promise((r) => p.on('exit', (code, signal) => r({ code, signal, at: performance.now() })));
  return { p, states, until, send, exited, stderr: () => stderr };
}

test('Sit 은 앉은 채 유지 (이동 명령 · 다른 동작 · 엎드리기 · 일어서기 줄로 안 움직임) · RiseSit 만 세운다', { skip, timeout: 120000 }, async (t) => {
  const c = startChild();
  const request = (action, id = action) => c.send({ t: 'action', action, request_id: id });
  const result = async (id) => (await c.until((s) => s.action_result?.request_id === id && s.action_result.status !== 'RUNNING', 18000));
  const delta = (a, b) => Math.max(...a.joint_q.map((v, i) => Math.abs(v - b.joint_q[i])));
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    const stand = await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still && s.posture === 'STANDING');
    request('Sit');
    const sat = await result('Sit');
    assert.equal(sat.action_result.status, 'SUCCEEDED', sat.action_result.code);
    assert.equal(sat.posture, 'SITTING');
    assert.equal(sat.fallen, false);
    assert.ok(sat.base_height < stand.base_height - 0.05, `앉은 몸 높이 ${sat.base_height} · 선 몸 ${stand.base_height}`);
    // 앉은 채 3 s: 관절이 앉은 자세에 머문다 (예전에는 0.45 s 뒤 서기 자세로 돌아갔다)
    const settled = await c.until((s) => s.sim_t > sat.sim_t + 0.5);
    const drive = setInterval(() => c.send({ t: 'cmd', v: [0.5, 0, 0.5] }), 50);
    let walked;
    try { walked = await c.until((s) => s.sim_t > settled.sim_t + 1.5); } finally { clearInterval(drive); }
    assert.ok(Math.hypot(walked.x - settled.x, walked.y - settled.y) < 0.03, `앉은 몸이 이동 명령으로 ${Math.hypot(walked.x - settled.x, walked.y - settled.y)} m 움직임`);
    assert.deepEqual(walked.cmd_applied, [0, 0, 0]);
    assert.equal(walked.policy_running, false);
    await c.until((s) => s.cmd_age_s > 0.6 && s.body_still);
    for (const name of ['Stretch', 'Sit', 'StandDown', 'StandUp']) {
      request(name, 'sitting-' + name);
      const no = await result('sitting-' + name);
      assert.deepEqual([no.action_result.status, no.action_result.code], ['REJECTED', 'WRONG_POSTURE'], name);
    }
    c.send({ t: 'posture', action: 'stand_up' }); // 서버가 SITTING 이라 거절하는 줄이지만, 와도 앉은 몸은 그대로
    c.send({ t: 'posture', action: 'stand_down' });
    const held = await c.until((s) => s.sim_t > settled.sim_t + 3);
    assert.equal(held.posture, 'SITTING');
    assert.ok(delta(held, settled) < 0.05, `앉은 자세에서 관절이 ${delta(held, settled).toFixed(3)} rad 벗어남`);
    assert.ok(held.base_height < stand.base_height - 0.05);
    request('RiseSit');
    const rose = await result('RiseSit');
    assert.equal(rose.action_result.status, 'SUCCEEDED', rose.action_result.code);
    assert.equal(rose.posture, 'STANDING');
    assert.equal(rose.policy_running, true);
    assert.equal(rose.fallen, false);
    assert.ok(Math.abs(rose.base_height - stand.base_height) < 0.05, `선 몸 높이 ${rose.base_height} · 처음 ${stand.base_height}`);
    await c.until((s) => s.body_still);
    request('RiseSit', 'standing-rise');
    const again = await result('standing-rise');
    assert.deepEqual([again.action_result.status, again.action_result.code], ['REJECTED', 'WRONG_POSTURE']);
  } catch (error) {
    const last = c.states.at(-1);
    t.diagnostic(JSON.stringify({ posture: last?.posture, sim_t: last?.sim_t, h: last?.base_height, action: last?.action_result, stderr: c.stderr().slice(-200) }));
    throw error;
  } finally {
    c.p.stdin.end();
    await c.exited;
  }
});

test('stock actions move measured joints, release the policy and yield to STOP', { skip, timeout: 90000 }, async (t) => {
  const c = startChild();
  const request = (action, id = action) => c.send({ t: 'action', action, request_id: id });
  const result = async (id, status) => {
    const next = await c.until((s) => s.action_result?.request_id === id &&
      (s.action_result.status === status || s.action_result.status === 'FAILED' || s.action_result.status === 'REJECTED'), 18000);
    assert.equal(next.action_result.status, status, `${id}: ${next.action_result.code} (upright=${next.upright})`);
    return next;
  };
  const delta = (a, b) => Math.max(...a.joint_q.map((v, i) => Math.abs(v - b.joint_q[i])));
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.sim_t > 2 && s.body_still);
    for (const action of ['Sit', 'RiseSit', 'Stretch', 'Hello', 'Heart', 'Greet', 'StandDown', 'StandUp']) {
      const before = await c.until((s) => s.body_still);
      request(action);
      const running = await result(action, 'RUNNING');
      assert.equal(running.policy_running, false, action);
      const previous = c.states[c.states.indexOf(running) - 1];
      if (previous?.policy_running) assert.ok(running.sim_t > previous.sim_t, `${action}: PD hold has a new physics stamp`);
      const moved = await c.until((s) => s.action_result?.request_id === action && delta(s, before) > .28);
      assert.deepEqual(moved.cmd_applied, [0, 0, 0]);
      const done = await result(action, 'SUCCEEDED');
      // 앉아 유지는 계약 PostureState 'SITTING' (화면이 이 값으로 RiseSit 만 연다)
      assert.equal(done.posture, action === 'StandDown' ? 'LYING' : action === 'Sit' ? 'SITTING' : 'STANDING', action);
      assert.equal(done.policy_running, action !== 'StandDown' && action !== 'Sit');
      assert.equal(done.fallen, false, action);
      const peak = Math.max(delta(moved, before), ...c.states
        .filter((s) => s.action_result?.request_id === action && s.sim_t <= done.sim_t)
        .map((s) => delta(s, before)));
      t.diagnostic(`${action}: max Δq=${peak.toFixed(3)} rad, ${(done.sim_t-running.sim_t).toFixed(2)} sim s`);
    }
    await c.until((s) => s.body_still);
    request('Stretch', 'interrupted');
    await result('interrupted', 'RUNNING');
    c.send({ t: 'cmd', v: [0.4, 0, 0] });
    c.send({ t: 'stop' });
    const stopped = await result('interrupted', 'FAILED');
    assert.equal(stopped.action_result.code, 'STOPPED');
    assert.equal(stopped.stop_requested, true);
    assert.equal(stopped.posture, 'TRANSITIONING');
    assert.equal(stopped.policy_running, false);
    assert.deepEqual(stopped.cmd_applied, [0, 0, 0]);
    const later = await c.until((s) => s.sim_t > stopped.sim_t + 1.5);
    assert.deepEqual(later.action_result, stopped.action_result);
    assert.deepEqual(later.cmd_applied, [0, 0, 0]);
    c.send({ t: 'posture', action: 'stand_up' });
    await c.until((s) => s.stop_requested && s.posture === 'STANDING');
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested && s.body_still);
    request('StandDown', 'interrupted-posture');
    await result('interrupted-posture', 'RUNNING');
    c.send({ t: 'stop' });
    const held = await result('interrupted-posture', 'FAILED');
    assert.equal(held.action_result.code, 'STOPPED');
    assert.equal(held.posture, 'TRANSITIONING');
    assert.equal(held.policy_running, false);
    c.send({ t: 'posture', action: 'stand_up' });
    const recovered = await c.until((s) => s.posture === 'STANDING' && s.sim_t > held.sim_t);
    assert.equal(recovered.stop_requested, true);
    c.send({ t: 'resume' });
    await c.until((s) => !s.stop_requested);
    const drive = setInterval(() => c.send({ t: 'cmd', v: [0.2, 0, 0] }), 50);
    try {
      await c.until((s) => s.cmd_applied[0] === 0.2);
    } finally {
      clearInterval(drive);
    }
  } catch (error) {
    const last = c.states.at(-1);
    t.diagnostic(JSON.stringify({ posture: last?.posture, sim_t: last?.sim_t, still: last?.body_still,
      stopped: last?.stop_requested, upright: last?.upright, action: last?.action_result, stderr: c.stderr().slice(-200) }));
    throw error;
  } finally {
    c.p.stdin.end();
    await c.exited;
  }
});

test('시작은 STOP 상태 · v2_live/state/1 · 20 Hz 안팎', { skip, timeout: 30000 }, async () => {
  const c = startChild();
  try {
    const first = await c.until(() => true);
    assert.equal(first.schema, 'v2_live/state/1');
    assert.equal(first.stop_requested, true);
    assert.equal(first.policy_running, true);
    assert.deepEqual(first.cmd_applied, [0, 0, 0]);
    const t0 = performance.now(); const n0 = c.states.length;
    await new Promise((r) => setTimeout(r, 1000));
    const hz = (c.states.length - n0) / ((performance.now() - t0) / 1000);
    assert.ok(hz > 15 && hz < 25, `상태 ${hz.toFixed(1)} Hz`);
    const last = c.states.at(-1);
    assert.ok(last.sim_t > first.sim_t, 'sim_t 증가');
    assert.ok(last.upright > 0.9 && last.fallen === false);
  } finally { c.p.kill(); }
});

test('resume 뒤 cmd 는 적용 · STOP 은 즉시 0 · STOP 중 cmd 무시', { skip, timeout: 30000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'cmd', v: [0.6, 0, 0] });
    const ignored = await c.until(() => true);
    assert.deepEqual(ignored.cmd_applied, [0, 0, 0], 'STOP 중에는 cmd 무시');
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false);
    const timer = setInterval(() => c.send({ t: 'cmd', v: [0.6, 0, 0] }), 50);
    const moving = await c.until((s) => s.cmd_applied[0] === 0.6);
    await new Promise((r) => setTimeout(r, 1500));
    clearInterval(timer);
    const sent = performance.now(); c.send({ t: 'stop' });
    const stopped = await c.until((s) => s.stop_requested === true);
    assert.deepEqual(stopped.cmd_applied, [0, 0, 0]);
    assert.ok(stopped._rx - sent < 150, `STOP → 상태 ${(stopped._rx - sent).toFixed(0)} ms`);
    assert.ok(Math.hypot(stopped.x - moving.x, stopped.y - moving.y) > 0.5, '앞으로 걸음');
  } finally { c.p.kill(); }
});

test('잘못된 줄은 STOP 으로 잠그고 stderr 에 알린다', { skip, timeout: 30000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false);
    for (const bad of ['not json', '{"t":"cmd","v":[1e9,0,0]}', '{"t":"cmd","v":[0.6,0]}', '{"t":"warp"}', '[]']) {
      c.send({ t: 'resume' });
      await c.until((s) => s.stop_requested === false);
      c.send(bad);
      const s = await c.until((x) => x.stop_requested === true);
      assert.deepEqual(s.cmd_applied, [0, 0, 0], bad);
    }
    assert.match(c.stderr(), /bad_line/);
  } finally { c.p.kill(); }
});

// 알려진 실패 (부하): MuJoCo 한 걸음이 늦어지면 상태 줄이 루프 사이에만 나가 끊김 → 0 줄이 0.8 s 를 넘긴다.
// c92dde5a · bfd5a15d 두 판 모두 부하 26~28 에서 8/8 실패 (0.84~1.07 s) 라 회귀가 아니고 제품 성질이다.
// 끄지 않고, 1 분 부하 평균이 FH_TTL_LOAD_MAX (기본 8) 를 넘을 때만 까닭을 찍고 건너뛴다.
// 부하와 무관한 TTL 회귀 (몸에 들어간 명령 포함) 는 tests/ttl-stub.test.mjs 가 잡는다.
const ttlLoad = loadavg()[0], ttlLoadMax = Number(process.env.FH_TTL_LOAD_MAX ?? 8);
const ttlSkip = skip || (ttlLoad > ttlLoadMax
  ? `알려진 실패 (부하): 1 분 부하 ${ttlLoad.toFixed(1)} > ${ttlLoadMax} · 벽시계 경계가 부하에 늘어남 · ttl-stub 이 대신 잡음`
  : false);
if (ttlSkip && !skip) console.log(`# TTL 시험 건너뜀: ${ttlSkip}`);
test('cmd 가 0.5 s 넘게 안 오면 (부모 늦음) 0 으로 [부하 때 알려진 실패]', { skip: ttlSkip, timeout: 30000 }, async () => {
  const c = startChild();
  let keep = null, lastSent = null;
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false);
    keep = setInterval(() => { c.send({ t: 'cmd', v: [0.6, 0, 0] }); lastSent = performance.now(); }, 50);
    await c.until((s) => s.cmd_applied[0] === 0.6, 30000);
    clearInterval(keep);
    const on = c.states.filter((s) => s.cmd_applied[0] === 0.6).at(-1);
    const off = await c.until((s) => s.cmd_applied[0] === 0 && s.ttl_expired === true);
    // 벽시계: 마지막 cmd 를 보낸 뒤 0 줄까지 = TTL 0.5 s + 상태 줄 간격 한 번 (STATE_S 0.05 s) + 여유 0.25 s (줄 전달 · 루프 한 번) → 0.8 s 안.
    // 부하로 정책 걸음이 느리면 이 값이 늘어난다 (11/29 스텁 잼: 걸음 100 ms 면 1.17 s, 제품 성질). 규칙 자체는 아래 cmd_age_s 로도 본다.
    const wall = (off._rx - lastSent) / 1000;
    assert.ok(wall > 0.5 && wall < 0.8, `마지막 cmd → 0 ${wall.toFixed(3)} s`);
    assert.ok(on.cmd_age_s <= on.ttl_s, `마지막 0.6 줄 cmd_age_s ${on.cmd_age_s}`);
    assert.ok(off.cmd_age_s > off.ttl_s && off.cmd_age_s < 3, `첫 0 줄 cmd_age_s ${off.cmd_age_s}`);
  } finally { clearInterval(keep); c.p.kill(); }
});

test('cmd_applied 는 받은 cmd (TTL 안 · STOP 아님 · 정책 걸음): 다음 물리 걸음을 기다리지 않는다 (f46daf04 회귀, 11/29 06:54)', { skip, timeout: 60000 }, async () => {
  // 부하가 크면 한 루프 (최대 10 걸음) 가 수 초 걸린다. 받은 cmd 를 마지막 물리 걸음 값으로 보이면 TTL 안의 줄도 0 이 된다.
  const c = startChild();
  let keep = null;
  try {
    await c.until(() => true);
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false);
    keep = setInterval(() => c.send({ t: 'cmd', v: [0.6, 0, 0] }), 50);
    // sim_t < 0.9: 출발 뒤 이동 명령 0 이 1 s 이어지기 전이라 반듯이 서기 · 넘기기 (0 이 맞는 때) 와 섞이지 않는다.
    // 걸음이 입력을 읽은 뒤 온 cmd 의 시점은 posture.test 의 reportedCmd 시험이 정해서 본다.
    const fresh = await c.until((s) => s.stop_requested === false && s.ttl_expired === false && s.policy_running === true && s.sim_t < 0.9, 45000);
    assert.deepEqual(fresh.cmd_applied, [0.6, 0, 0], `TTL 안 줄 (sim_t ${fresh.sim_t}) 의 cmd_applied`);
  } finally { clearInterval(keep); c.p.kill(); }
});

test('부모가 사라지면 (stdin 닫힘) 자식도 1 s 안에 끝난다', { skip, timeout: 30000 }, async () => {
  const c = startChild();
  await c.until(() => true);
  const closed = performance.now(); c.p.stdin.end();
  const r = await c.exited;
  assert.ok(r.at - closed < 1000, `${(r.at - closed).toFixed(0)} ms`);
  assert.equal(r.code, 0);
});

test('reset 은 새 episode · STOP 상태 · 출발 자리', { skip, timeout: 30000 }, async () => {
  const c = startChild();
  try {
    const first = await c.until(() => true);
    c.send({ t: 'reset' });
    const r = await c.until((s) => s.episode === first.episode + 1 && s.reset_in_progress === false);
    assert.equal(r.stop_requested, true);
    assert.ok(Math.hypot(r.x - first.x, r.y - first.y) < 0.1);
    assert.ok(c.states.some((s) => s.reset_in_progress === true));
  } finally { c.p.kill(); }
});

test('시뮬 배터리 · 관절 온도는 MuJoCo 토크 · 속도를 적분한 값 (서 있으면 대기 전력 언저리)', { skip, timeout: 30000 }, async () => {
  const c = startChild(['--battery-start', '80', '--ambient-c', '30']);
  try {
    const a = await c.until(() => true);
    await new Promise((r) => setTimeout(r, 1500));
    const b = c.states.at(-1);
    assert.ok(a.battery_soc <= 80 && a.battery_soc > 79.9, `시작 ${a.battery_soc}`);
    const rate = (a.battery_soc - b.battery_soc) / (b.sim_t - a.sim_t); // %/s
    const standby = 100 * BATTERY.standbyW / 3600 / BATTERY.capacityWh;
    assert.ok(rate >= standby * 0.999 && rate < standby * 3, `줄어듦 ${rate} · 대기만 ${standby}`);
    assert.ok(Array.isArray(b.joint_temp_c) && b.joint_temp_c.length === 12);
    for (const t of b.joint_temp_c) assert.ok(Number.isFinite(t) && t >= 30 && t < 31, `관절 온도 ${t}`);
    // 남은 분: 80 % × 236.8 Wh ÷ (서 있는 전력, 대기 언저리) → 약 290 분
    const full = Math.floor(0.8 * BATTERY.capacityWh / BATTERY.standbyW * 60);
    assert.ok(Number.isInteger(b.battery_minutes_left) && b.battery_minutes_left <= full && b.battery_minutes_left > full / 3, `남은 분 ${b.battery_minutes_left}`);
    // 자세: 몸 사원수에서 낸 roll · pitch (rad). 서 있으니 작고, 넘어짐 아님
    assert.ok(Math.abs(b.roll) < 0.2 && Math.abs(b.pitch) < 0.2, `roll ${b.roll} pitch ${b.pitch}`);
    assert.equal(b.fallen, false);
  } finally { c.p.kill(); }
});

test('joint_q: 관절 각 12 개 rad, SDK 순서 · 시작 줄은 정책 기본 자세 그대로 · 걸음마다 바뀐다', { skip, timeout: 60000 }, async () => {
  const c = startChild();
  try {
    // 첫 줄 (sim_t 0) 은 물리 걸음 전이라 qpos = sim.reset 의 기본 자세 (start-demo-adapter defaults) 그대로: 알려진 자세.
    // 엉덩이 왼쪽 +0.1 · 오른쪽 -0.1, 허벅지 앞 0.8 · 뒤 1.0, 종아리 -1.5. SDK 순서 FR · FL · RR · RL 이면 아래와 같고,
    // MuJoCo 순서 (FL · FR · RL · RR) 로 남으면 엉덩이 부호 · 앞뒤 허벅지가 어긋난다.
    const first = await c.until((s) => s.sim_t === 0);
    assert.deepEqual(first.joint_q, [-0.1, 0.8, -1.5, 0.1, 0.8, -1.5, -0.1, 1, -1.5, 0.1, 1, -1.5]);
    // 살아 있는 값: 물리가 돌면 기본 자세에서 벗어난다 (고정값 아님). 부하에 따라 상태가 느릴 수 있어 sim_t 로 기다린다.
    const later = await c.until((s) => s.sim_t >= 0.3, 30000);
    assert.ok(later.joint_q.length === 12 && later.joint_q.every((v) => Number.isFinite(v) && v === +v.toFixed(4)), `joint_q ${later.joint_q}`);
    assert.ok(later.joint_q.some((v, i) => Math.abs(v - first.joint_q[i]) > 1e-3), `움직임 없음 ${later.joint_q}`);
  } finally { c.p.kill(); }
});

test('같은 몸 다시 띄우기: --joint-temp-start · --rest-s 로 마지막 관절 온도에서 식은 값부터', { skip, timeout: 30000 }, async () => {
  const start = '52,51,50,49,48,47,46,45,44,43,42,';
  const c = startChild(['--battery-start', '73', '--ambient-c', '25', '--joint-temp-start', start, '--rest-s', '600']);
  try {
    const a = await c.until(() => true);
    assert.ok(a.battery_soc <= 73 && a.battery_soc > 72.9, `시작 ${a.battery_soc}`);
    const hip0 = 25 + 27 * Math.exp(-600 / 3050);
    assert.ok(Math.abs(a.joint_temp_c[0] - hip0) < 0.2, `FR_hip ${a.joint_temp_c[0]} vs ${hip0}`);
    assert.ok(a.joint_temp_c[11] < 26, `모르는 관절은 주변 온도 ${a.joint_temp_c[11]}`);
  } finally { c.p.kill(); }
});

test('관절 주변 온도: robot id 별 개체 값 · 명시한 --ambient-c 가 이김 · --vitals-spread off 면 25', { skip, timeout: 60000 }, async () => {
  const first = async (args) => { const c = startChild(args); try { return (await c.until(() => true)).joint_temp_c; } finally { c.p.kill(); } };
  const id = '842943c0-5580-5ef1-9ab1-860d9bbaab11', own = individualThermal(id).ambientC;
  assert.notEqual(own, AMBIENT_C);
  for (const t of await first(['--robot-id', id])) assert.equal(t, own);
  for (const t of await first(['--robot-id', id, '--ambient-c', '30'])) assert.equal(t, 30);
  for (const t of await first(['--robot-id', id, '--vitals-spread', 'off'])) assert.equal(t, AMBIENT_C);
  for (const t of await first([])) assert.equal(t, individualThermal('seed:0').ambientC); // robot id 없으면 seed
  const bad = startChild(['--vitals-spread', 'maybe']);
  assert.notEqual((await bad.exited).code, 0);
});

test('--weak-joint: 고른 단계의 약한 관절 (RL 엉덩이) 만 그 시정수로 식는다 · 없으면 없음 · 잘못된 값은 끝남', { skip, timeout: 60000 }, async () => {
  const first = async (args) => { const c = startChild(args); try { return (await c.until(() => true)).joint_temp_c; } finally { c.p.kill(); } };
  const base = ['--ambient-c', '25', '--joint-temp-start', new Array(12).fill(60).join(','), '--rest-s', '600'];
  const hip = 25 + 35 * Math.exp(-600 / THERMAL.hip.tauS), weakHip = 25 + 35 * Math.exp(-600 / WEAK.warn.tauS);
  const warn = await first([...base, '--weak-joint', 'warn']), plain = await first(base);
  assert.ok(Math.abs(warn[9] - weakHip) < 0.02, `RL 엉덩이 ${warn[9]} vs ${weakHip}`); // SDK 9 = RL hip
  assert.ok(Math.abs(warn[6] - hip) < 0.02 && Math.abs(plain[9] - hip) < 0.02, `RR ${warn[6]} · 설정 없음 RL ${plain[9]}`);
  const bad = startChild(['--weak-joint', 'danger']);
  assert.notEqual((await bad.exited).code, 0);
});

test('자세: stand_down 은 정책을 멈추고 엎드림 (몸이 내려가고 이동 cmd 는 0) · stand_up 뒤 정책 보행 복귀', { skip, timeout: 240000 }, async () => {
  const c = startChild();
  try {
    // 부하가 높으면 상태가 느리다: 모두 sim_t 로 기다린다.
    const stand = await c.until((s) => s.sim_t >= 1.0, 60000);
    assert.equal(stand.posture, 'STANDING');
    assert.equal(stand.policy_running, true);
    c.send({ t: 'posture', action: 'stand_up' }); // 서 있는데 일어서기: 아무것도 안 함 (STOP 아님)
    c.send({ t: 'posture', action: 'stand_down' });
    const moving = await c.until((s) => s.posture === 'TRANSITIONING', 30000);
    assert.equal(moving.policy_running, false);
    const lying = await c.until((s) => s.posture === 'LYING', 60000);
    assert.equal(lying.policy_running, false);
    assert.equal(lying.stop_requested, true, '자세 줄은 STOP 상태를 바꾸지 않는다');
    const settled = await c.until((s) => s.sim_t >= lying.sim_t + 1.0, 60000);
    assert.ok(settled.z < stand.z - 0.15 && settled.base_height < 0.15, `몸 z ${stand.z.toFixed(3)} → ${settled.z.toFixed(3)} · 높이 ${settled.base_height.toFixed(3)}`);
    assert.ok(settled.upright > 0.9 && settled.fallen === false);
    assert.equal(settled.body_still, true);
    // 엎드린 채 resume · cmd: 적용 명령은 0, 몸은 제자리
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false, 30000);
    const timer = setInterval(() => c.send({ t: 'cmd', v: [0.6, 0, 0] }), 50);
    const pushed = await c.until((s) => s.sim_t >= settled.sim_t + 1.5, 60000);
    clearInterval(timer);
    assert.deepEqual(pushed.cmd_applied, [0, 0, 0]);
    assert.ok(Math.hypot(pushed.x - settled.x, pushed.y - settled.y) < 0.02, '엎드린 채 걷지 않음');
    assert.doesNotMatch(c.stderr(), /bad_line/);
    c.send({ t: 'stop' });
    c.send({ t: 'posture', action: 'stand_up' });
    const up = await c.until((s) => s.posture === 'STANDING' && s.sim_t > pushed.sim_t, 60000);
    assert.equal(up.policy_running, true);
    const tall = await c.until((s) => s.sim_t >= up.sim_t + 1.0, 60000);
    assert.ok(tall.base_height > 0.25 && tall.upright > 0.9, `일어선 높이 ${tall.base_height}`);
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false, 30000);
    const go = setInterval(() => c.send({ t: 'cmd', v: [0.6, 0, 0] }), 50);
    // 반듯이 서 있던 몸: 정책에 넘긴 뒤 (길어야 0.3 s) 걷는다
    const walked = await c.until((s) => s.sim_t >= tall.sim_t + 3.5, 90000);
    clearInterval(go);
    assert.ok(Math.hypot(walked.x - tall.x, walked.y - tall.y) > 0.4, `일어선 뒤 걸음 ${Math.hypot(walked.x - tall.x, walked.y - tall.y).toFixed(2)} m`);
    assert.ok(walked.fallen === false);
  } finally { c.p.kill(); }
});

test('자세: 모르는 action 은 잘못된 줄 (STOP)', { skip, timeout: 60000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true, 30000);
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false, 30000);
    c.send({ t: 'posture', action: 'sit' });
    const s = await c.until((x) => x.stop_requested === true, 30000);
    assert.equal(s.posture, 'STANDING');
    assert.match(c.stderr(), /bad_line/);
  } finally { c.p.kill(); }
});

test('자세 멈춤: 일어서는 도중 {"t":"posture","action":"halt"} 면 몇 줄 안에 관절이 멈추고 TRANSITIONING · STOP 줄만으로는 자세가 멈추지 않는다', { skip, timeout: 240000 }, async () => {
  const c = startChild();
  try {
    await c.until((s) => s.sim_t >= 0.5, 60000);
    c.send({ t: 'posture', action: 'stand_down' });
    const going = await c.until((s) => s.posture === 'TRANSITIONING', 30000);
    c.send({ t: 'stop' }); // 수락 때 부모가 잠그며 보내는 STOP · 0.5 s 재전송과 같은 줄: 자세를 끊지 않는다
    const lying = await c.until((s) => s.posture === 'LYING', 60000);
    assert.ok(lying.sim_t - going.sim_t < 1.5);
    c.send({ t: 'posture', action: 'stand_up' });
    const half = await c.until((s) => s.posture === 'TRANSITIONING' && s.sim_t >= lying.sim_t + 0.05, 30000);
    c.send({ t: 'posture', action: 'halt' });
    const a = await c.until((s) => s.sim_t >= half.sim_t + 0.3, 30000); // 멈춤 뒤 몇 줄
    const b = await c.until((s) => s.sim_t >= a.sim_t + 0.5, 30000);
    const drift = Math.max(...a.joint_q.map((x, i) => Math.abs(x - b.joint_q[i])));
    assert.ok(drift < 0.02, `멈춘 뒤 관절 ${drift.toFixed(3)} rad`);
    assert.equal(b.posture, 'TRANSITIONING');
    assert.equal(b.policy_running, false);
    assert.deepEqual(b.cmd_applied, [0, 0, 0]);
    c.send({ t: 'posture', action: 'stand_up' });
    const up = await c.until((s) => s.posture === 'STANDING', 60000);
    assert.equal(up.policy_running, true);
    assert.doesNotMatch(c.stderr(), /bad_line/);
  } finally { c.p.kill(); }
});

test('policy_hz: 정책이 도는 동안 유한한 양수 · 엎드리면 null (정확한 값은 rate.test.mjs 의 정한 시각으로)', { skip, timeout: 60000 }, async () => {
  const c = startChild();
  try {
    await c.until(() => true);
    // 시작 자세 (STOP 상태 서기) 에서도 정책이 돈다. 부하가 큰 기계에서는 벽시계 걸음이 50 Hz 보다 적다 (11/29 load 35: 10 Hz 안팎) · 그 값 그대로.
    // 첫 값은 두 걸음으로 낼 수 있어 따라잡기 걸음이면 50 을 넘을 수 있다: 위 끝은 보지 않는다
    const running = await c.until((s) => s.policy_hz !== null, 15000);
    assert.ok(Number.isFinite(running.policy_hz) && running.policy_hz > 0, `policy_hz ${running.policy_hz}`);
    c.send({ t: 'posture', action: 'stand_down' });
    await c.until((s) => s.posture === 'LYING', 30000);
    const lying = await c.until((s) => s.posture === 'LYING' && s.policy_hz === null, 5000);
    assert.equal(lying.policy_hz, null, '정책이 돌지 않으면 null (0 이 아님)');
  } finally { c.p.kill(); }
});

// S16 (11/29): 빈 배터리 · 충전 중에는 움직이지 않는다 (명령 0 · 엎드림 · 일어서기 거절).
test('빈 배터리 (--battery-start 0): 명령 0 · 엎드림 · stand_up 거절 · battery_empty 참', { skip, timeout: 120000 }, async () => {
  const c = startChild(['--battery-start', '0']);
  try {
    const first = await c.until(() => true, 30000);
    assert.equal(first.battery_empty, true);
    assert.equal(first.battery_charging, false);
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false, 30000);
    const timer = setInterval(() => c.send({ t: 'cmd', v: [0.6, 0, 0] }), 50);
    const lying = await c.until((s) => s.posture === 'LYING', 60000);
    const later = await c.until((s) => s.sim_t >= lying.sim_t + 1.0, 60000);
    c.send({ t: 'posture', action: 'stand_up' });
    const after = await c.until((s) => s.sim_t >= later.sim_t + 1.5, 60000);
    clearInterval(timer);
    for (const s of c.states.filter((x) => x.sim_t >= 0.1)) assert.deepEqual(s.cmd_applied, [0, 0, 0], `sim_t ${s.sim_t}`);
    assert.equal(after.posture, 'LYING', '빈 배터리로는 일어서지 않는다');
    assert.equal(after.policy_running, false);
    assert.ok(Math.hypot(after.x - first.x, after.y - first.y) < 0.1, '걷지 않음');
    assert.doesNotMatch(c.stderr(), /bad_line/);
  } finally { c.p.kill(); }
});

test('충전 줄: {"t":"charge","on":true} 면 엎드려 SoC 가 오르고 · off 면 다시 일어설 수 있다 · 잘못된 on 은 잘못된 줄', { skip, timeout: 180000 }, async () => {
  const c = startChild(['--battery-start', '50']);
  try {
    await c.until((s) => s.sim_t >= 0.5, 30000);
    c.send({ t: 'charge', on: true, for_s: 3600 });
    const on = await c.until((s) => s.battery_charging === true, 30000);
    const lying = await c.until((s) => s.posture === 'LYING', 60000);
    const later = await c.until((s) => s.sim_t >= lying.sim_t + 2.0, 60000);
    assert.ok(later.battery_soc > on.battery_soc, `충전 중 ${on.battery_soc} → ${later.battery_soc}`);
    c.send({ t: 'posture', action: 'stand_up' });
    const still = await c.until((s) => s.sim_t >= later.sim_t + 1.5, 60000);
    assert.equal(still.posture, 'LYING', '충전 중에는 일어서지 않는다');
    c.send({ t: 'charge', on: false });
    await c.until((s) => s.battery_charging === false, 30000);
    c.send({ t: 'posture', action: 'stand_up' });
    await c.until((s) => s.posture === 'STANDING' && s.sim_t > still.sim_t, 60000);
    assert.doesNotMatch(c.stderr(), /bad_line/);
    c.send({ t: 'charge', on: true }); // 끝 시각 없는 충전은 받지 않는다 (놓친 off 가 충전을 늘리지 않게)
    await c.until((s) => s.stop_requested === true, 30000);
    await new Promise((r) => setTimeout(r, 200));
    assert.match(c.stderr(), /bad_line/);
  } finally { c.p.kill(); }
});

// Codex P2 (197805a3): 충전이 끝나면 (off 줄 · 끝 시각) 엎드렸던 몸이 스스로 다시 선다. STOP 이면 풀릴 때까지 기다린다.
test('충전 끝: for_s 가 지나면 스스로 off · STOP 동안은 엎드린 채 · 자세 요청으로 STOP 그대로 일어선다', { skip, timeout: 240000 }, async () => {
  const c = startChild(['--battery-start', '50']);
  try {
    await c.until((s) => s.sim_t >= 0.5, 30000);
    c.send({ t: 'charge', on: true, for_s: 4 });
    const lying = await c.until((s) => s.posture === 'LYING' && s.battery_charging === true, 60000);
    const off = await c.until((s) => s.battery_charging === false, 60000);
    assert.ok(off.sim_t > lying.sim_t);
    const held = await c.until((s) => s.sim_t >= off.sim_t + 1.5, 60000);
    assert.equal(held.stop_requested, true);
    assert.equal(held.posture, 'LYING', 'STOP 중에는 스스로 일어서지 않는다');
    // 에이전트 길 (Codex P1, d80b7259): STOP 은 resume 으로 풀리지 않는다 (Core 가 엎드림을 거절). 권한 있는 자세 요청
    // (SimPosture 가 받은 stand_up 줄) 이 STOP 을 풀지 않고 몸을 세운다.
    c.send({ t: 'posture', action: 'stand_up' });
    const up = await c.until((s) => s.posture === 'STANDING' && s.sim_t > held.sim_t, 60000);
    assert.equal(up.stop_requested, true, '서도 STOP 은 그대로');
    assert.deepEqual(up.cmd_applied, [0, 0, 0]);
    assert.doesNotMatch(c.stderr(), /bad_line/);
  } finally { c.p.kill(); }
});

test('충전 뒤 스스로 일어서는 도중 STOP 이 오면 그 자리에서 멈춘다 (Codex P1, d80b7259)', { skip, timeout: 240000 }, async () => {
  const c = startChild(['--battery-start', '50']);
  try {
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false, 30000);
    c.send({ t: 'charge', on: true, for_s: 3 });
    await c.until((s) => s.posture === 'LYING' && s.battery_charging === true, 60000);
    const rising = await c.until((s) => s.battery_charging === false && s.posture === 'TRANSITIONING', 60000);
    c.send({ t: 'stop' });
    const after = await c.until((s) => s.sim_t >= rising.sim_t + 2.5, 60000);
    assert.equal(after.stop_requested, true);
    assert.equal(after.posture, 'TRANSITIONING', 'STOP 뒤 끝까지 일어서지 않는다 (붙잡힘)');
  } finally { c.p.kill(); }
});

// 12/06 8830 무너진 집: 충전 칸 끝 스스로 일어서기가 걷기 칸 실행의 STOP 에 붙잡힌 뒤 영영 서지 않아 (정책 미실행) 실행마다
// NAV_TIMEOUT. STOP 이 풀리면 (resume) 붙잡힌 자리에서 다시 일어서 걷기 명령을 받아야 한다.
test('충전 뒤 스스로 일어서기가 STOP 에 붙잡혀도 resume 뒤 다시 일어서 걷는다 (8830 무너진 집 12/06)', { skip, timeout: 240000 }, async () => {
  const c = startChild(['--battery-start', '50']);
  try {
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false, 30000);
    c.send({ t: 'charge', on: true, for_s: 3 });
    await c.until((s) => s.posture === 'LYING' && s.battery_charging === true, 60000);
    const rising = await c.until((s) => s.battery_charging === false && s.posture === 'TRANSITIONING', 60000);
    c.send({ t: 'stop' });
    const held = await c.until((s) => s.sim_t >= rising.sim_t + 2.5, 60000);
    assert.equal(held.posture, 'TRANSITIONING', 'STOP 동안은 붙잡힘 그대로');
    c.send({ t: 'resume' });
    const up = await c.until((s) => s.posture === 'STANDING' && s.stop_requested === false, 60000);
    assert.ok(up.sim_t > held.sim_t);
    const t0 = up.sim_t;
    const walk = setInterval(() => c.send({ t: 'cmd', v: [0.4, 0, 0] }), 100);
    try {
      const moving = await c.until((s) => s.sim_t >= t0 + 1.5 && s.policy_running === true && s.cmd_applied.some((v) => v !== 0), 60000);
      assert.equal(moving.posture, 'STANDING');
    } finally { clearInterval(walk); }
    assert.doesNotMatch(c.stderr(), /bad_line/);
  } finally { c.p.kill(); }
});

test('스스로 일어서는 도중 거절된 자세 줄 뒤에도 STOP 은 그 자리에서 멈춘다 (Codex P2, 8a8dbf93)', { skip, timeout: 240000 }, async () => {
  const c = startChild(['--battery-start', '50']);
  try {
    c.send({ t: 'resume' });
    await c.until((s) => s.stop_requested === false, 30000);
    c.send({ t: 'charge', on: true, for_s: 3, seq: 7 });
    const lying = await c.until((s) => s.posture === 'LYING' && s.battery_charging === true, 60000);
    assert.equal(lying.charge_ack, 7, '읽은 charge 줄의 seq 를 상태 줄로 확인 (부모 충전 관문, Codex P2 8a8dbf93)');
    const rising = await c.until((s) => s.battery_charging === false && s.posture === 'TRANSITIONING', 60000);
    c.send({ t: 'posture', action: 'stand_up' }); // 이미 일어서는 중: posture.request 가 거절 (아무것도 안 함)
    c.send({ t: 'stop' });
    const after = await c.until((s) => s.sim_t >= rising.sim_t + 2.5, 60000);
    assert.equal(after.stop_requested, true);
    assert.equal(after.posture, 'TRANSITIONING', '거절된 자세 줄이 자동 일어서기 표시를 지우지 않는다');
  } finally { c.p.kill(); }
});

test('빈 배터리로 엎드린 몸은 충전 없이 스스로 일어서지 않는다', { skip, timeout: 120000 }, async () => {
  const c = startChild(['--battery-start', '0']);
  try {
    c.send({ t: 'resume' });
    const lying = await c.until((s) => s.posture === 'LYING', 60000);
    const later = await c.until((s) => s.sim_t >= lying.sim_t + 2.0, 60000);
    assert.equal(later.posture, 'LYING');
  } finally { c.p.kill(); }
});

// posture.mjs 를 실제 MuJoCo 월드 (world.mjs, START m15500) 에서 잰다. FH_SIM_SRC · FH_SIM_ORT_NODE 필요.
// 엎드리면 몸이 내려가고, 관절 토크 합이 서 있을 때보다 작고, 같은 시뮬 시간 뒤 엉덩이 관절이 더 식는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorld } from '../world.mjs';
import { createPosture, STAND_SDK, reportedCmd } from '../posture.mjs';
import { createVitals, sdkOrder, SDK_FROM_MJ } from '../vitals.mjs';

const skip = process.env.FH_SIM_SRC ? false : 'FH_SIM_SRC 없음';
const sdkToMj = (sdk) => { const out = new Array(12); SDK_FROM_MJ.forEach((mj, i) => { out[mj] = sdk[i]; }); return out; };

// 부모 루프 (child.mjs) 와 같은 순서: 주기마다 이동 명령을 알리고, 정책이 걸으면 정책 · 아니면 자세 tick.
async function drive(w, p, cmd, seconds) {
  const t0 = w.sim.t, moving = cmd.some((v) => v !== 0);
  while (w.sim.t - t0 < seconds - 1e-9) {
    const use = p.command(cmd, w.upright());
    if (p.policy) { w.sim.cmd = use; await w.sim.step(); } else p.tick();
  }
}

async function body(w, lie, seconds) {
  const sim = w.sim, v = createVitals({ ambientC: 25, jointStartC: new Array(12).fill(57) }); // 02:29 K-04 와 같은 57 °C 에서
  let tau = 0, n = 0, measure = false;
  const add = () => {
    const t = Array.from(sim.d.qfrc_actuator.subarray(6, 18));
    v.add(t, Array.from(sim.d.qvel.subarray(6, 18)), sim.m.opt.timestep, p.state === 'LYING');
    if (measure) { tau += t.reduce((a, x) => a + Math.abs(x), 0); n++; }
  };
  const physStep = sim.physStep;
  sim.physStep = () => { physStep(); add(); };
  const p = createPosture(w.mj, sim, { onPhys: add });
  try {
    await w.run(1, [0, 0, 0]);
    const stand = { z: sim.d.qpos[2], h: w.baseHeight() };
    if (lie) assert.equal(p.request('stand_down'), true);
    const t0 = sim.t;
    while (sim.t - t0 < seconds - 1e-9) {
      measure = sim.t - t0 >= 2; // 옮기는 1 s 와 가라앉는 1 s 뒤
      p.command([0, 0, 0], w.upright()); // 서 있는 몸은 이동 명령 0 이 이어지면 반듯이 선다 (지금 데모 · 시뮬이 서 있는 모습)
      if (p.policy) await sim.step(); else p.tick();
    }
    return { stand, state: p.state, z: sim.d.qpos[2], h: w.baseHeight(), upright: w.upright(), tau: tau / n, temps: v.jointTempsC() };
  } finally { sim.physStep = physStep; }
}

test('엎드림: 몸 높이 ↓ · 토크 합 ↓ · 허벅지 · 종아리 온도 ↓ (서 있을 때 대비, 같은 sim_t)', { skip, timeout: 900000 }, async () => {
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const lying = await body(w, true, 40);
    w.sim.reset();
    const standing = await body(w, false, 40);
    assert.equal(lying.state, 'LYING');
    assert.equal(standing.state, 'STANDING');
    assert.ok(lying.z < lying.stand.z - 0.15 && lying.h < 0.15 && lying.upright > 0.9, `z ${lying.stand.z.toFixed(3)} → ${lying.z.toFixed(3)} · 높이 ${lying.h.toFixed(3)}`);
    assert.ok(lying.tau < standing.tau * 0.5, `Σ|τ| 엎드림 ${lying.tau.toFixed(2)} · 서기 ${standing.tau.toFixed(2)} N·m`);
    console.log(JSON.stringify({ sim_s: 40, lying_tau: +lying.tau.toFixed(2), standing_tau: +standing.tau.toFixed(2),
      lying_c: lying.temps.map((c) => +c.toFixed(3)), standing_c: standing.temps.map((c) => +c.toFixed(3)) }));
    // SDK 순서 FR · FL · RR · RL × 엉덩이 (벌림) · 허벅지 (고관절 앞뒤) · 종아리 (무릎). 무게를 지는 허벅지 · 종아리는 더 식는다.
    // 엉덩이 벌림은 서 있을 때도 토크가 작아 (열이 거의 없음) 엎드리는 1 s 동안 잠깐 든 열만큼 0.01 °C 안에서 같다.
    lying.temps.forEach((c, i) => {
      const kind = i % 3, label = `관절 ${i} 엎드림 ${c.toFixed(3)} · 서기 ${standing.temps[i].toFixed(3)} °C`;
      assert.ok(kind === 0 ? c < standing.temps[i] + 0.01 : c < standing.temps[i], label);
    });
  } finally { w.dispose(); }
});

test('일어서기: 엎드림에서만 · SDK 서기 자세로 일어서고 이동 명령이 오면 정책 보행으로', { skip, timeout: 600000 }, async () => {
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const p = createPosture(w.mj, w.sim);
    await w.run(0.5, [0, 0, 0]);
    assert.equal(p.request('stand_up'), false); // 서 있음
    assert.equal(p.request('stand_down'), true);
    assert.equal(p.request('stand_down'), false); // 옮기는 중
    while (p.state !== 'LYING') p.tick();
    for (let k = 0; k < 50; k++) p.tick();
    assert.equal(p.request('stand_up'), true);
    while (p.state !== 'STANDING') p.tick();
    assert.equal(p.still, true);
    assert.ok(w.baseHeight() > 0.25 && w.upright() > 0.95, `일어선 높이 ${w.baseHeight()}`);
    const x0 = w.sim.d.qpos[0], y0 = w.sim.d.qpos[1];
    await drive(w, p, [0.6, 0, 0], 3.5); // 기본 자세로 1 s · 0.5 s 버팀 · 그 뒤 2 s 걸음
    assert.ok(p.policy && Math.hypot(w.sim.d.qpos[0] - x0, w.sim.d.qpos[1] - y0) > 0.5 && w.upright() > 0.8);
  } finally { w.dispose(); }
});

test('멈춤 (halt): 옮기는 도중 그 자리 관절 각을 붙잡고 (TRANSITIONING) · 거기서 일어서기 · 엎드리기 둘 다', { skip, timeout: 600000 }, async () => {
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  const q = () => Array.from(w.sim.d.qpos.subarray(7, 19));
  const moved = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));
  try {
    const p = createPosture(w.mj, w.sim);
    await w.run(0.5, [0, 0, 0]);
    assert.equal(p.halt(), false); // 서 있음: 멈출 것 없음
    for (const [first, then, end] of [['stand_down', 'stand_up', 'STANDING'], ['stand_down', 'stand_down', 'LYING']]) {
      if (p.state === 'LYING') { p.request('stand_up'); while (p.state !== 'STANDING') p.tick(); await drive(w, p, [0, 0, 0], 0.5); }
      assert.equal(p.request(first), true);
      for (let k = 0; k < 20; k++) p.tick(); // 0.4 s: 반쯤
      assert.equal(p.halt(), true);
      assert.equal(p.state, 'TRANSITIONING');
      assert.equal(p.policy, false);
      for (let k = 0; k < 10; k++) p.tick(); // 붙잡힌 자세가 가라앉을 때까지
      const held = q();
      for (let k = 0; k < 25; k++) p.tick(); // 0.5 s 더
      assert.ok(moved(q(), held) < 0.02, `붙잡은 뒤 관절이 ${moved(q(), held).toFixed(3)} rad 움직임`);
      assert.equal(p.request(then), true, `붙잡힘에서 ${then}`);
      while (p.state === 'TRANSITIONING') p.tick();
      assert.equal(p.state, end);
    }
    // 일어서는 도중 멈춤도 같다
    assert.equal(p.request('stand_up'), true);
    for (let k = 0; k < 30; k++) p.tick();
    assert.equal(p.halt(), true);
    for (let k = 0; k < 25; k++) p.tick(); // 반쯤 선 몸은 무게로 조금 더 가라앉는다 (붙잡은 목표는 그대로)
    const held = q();
    for (let k = 0; k < 25; k++) p.tick();
    assert.ok(moved(q(), held) < 0.02 && p.state === 'TRANSITIONING', `일어서기 붙잡음 ${moved(q(), held).toFixed(3)}`);
    assert.equal(p.request('stand_up'), true);
    while (p.state !== 'STANDING') p.tick();
    assert.ok(w.baseHeight() > 0.25 && w.upright() > 0.95);
  } finally { w.dispose(); }
});

test('일어서기 끝 → 이동 명령 = 정책이 넘겨받는 순간: 관절은 SDK 서기 자세 ±0.15 rad · 관절 속도 |dq| < 0.2 rad/s · 그 뒤 정책이 넘어지지 않고 선다', { skip, timeout: 600000 }, async () => {
  // 검토 J2 (2618eea7) 는 정책 기본 자세 ±0.15 에서 넘겼다. 리뷰 0aee3633 중간 (누르면 곧 움직임) 뒤로는 반듯한 서기 자세에서
  // 관절이 멈추면 바로 넘긴다 (posture.mjs WALK_DQ): 기본 자세와는 약 0.33~0.39 rad 차이. 관절 속도 조건 · 넘어지지 않음은 그대로.

  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const sim = w.sim, p = createPosture(w.mj, sim);
    const stand = sdkToMj(STAND_SDK);
    await w.run(0.5, [0, 0, 0]);
    p.request('stand_down');
    while (p.state !== 'LYING') p.tick();
    for (let k = 0; k < 25; k++) p.tick();
    p.request('stand_up');
    while (p.state !== 'STANDING') p.tick(); // 반듯한 서기 자세
    for (let k = 0; k < 25; k++) p.tick();
    while (!p.policy) { p.command([0.5, 0, 0], w.upright()); if (!p.policy) p.tick(); } // 이동 명령 → 관절이 멈추면 정책
    const qErr = Math.max(...stand.map((g, i) => Math.abs(sim.d.qpos[7 + i] - g)));
    const dq = Math.max(...Array.from(sim.d.qvel.subarray(6, 18), Math.abs));
    console.log(JSON.stringify({ handover_q_err_rad: +qErr.toFixed(4), handover_max_dq: +dq.toFixed(4) }));
    assert.ok(qErr < 0.15, `서기 자세와 ${qErr.toFixed(3)} rad`);
    assert.ok(dq < 0.2, `관절 속도 ${dq.toFixed(3)} rad/s`);
    await w.run(1, [0, 0, 0]); // 정책이 넘겨받아 선다
    assert.ok(p.policy && w.baseHeight() > 0.25 && w.upright() > 0.95, `넘겨받은 뒤 높이 ${w.baseHeight()}`);
  } finally { w.dispose(); }
});

test('반듯이 서기: 평평한 바닥에서 이동 명령 0 이 1 s 이어지면 네 다리가 같은 SDK 서기 자세 (±0.05 rad) · 기운 바닥은 정책 그대로 · 0 이 아닌 명령이면 다시 걷는다', { skip, timeout: 600000 }, async () => {
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const p = createPosture(w.mj, w.sim);
    const legs = () => { const s = sdkOrder(Array.from(w.sim.d.qpos.subarray(7, 19))); return [0, 1, 2, 3].map((l) => s.slice(l * 3, l * 3 + 3)); };
    // 잔해 위로 걸어 올라가 기운 몸 (곧추섬 약 0.956, 11/29 잼) 은 반듯이 서지 않고 정책이 균형을 잡는다
    await drive(w, p, [0.6, 0, 0], 2);
    await drive(w, p, [0, 0, 0], 4);
    assert.ok(p.policy && !p.still && w.upright() < 0.98, `기운 바닥 곧추섬 ${w.upright()}`);
    w.sim.reset(); p.reset();
    await drive(w, p, [0, 0, 0.8], 2); // 평평한 출발 자리에서 제자리 돌기 뒤
    assert.equal(p.policy, true);
    await drive(w, p, [0, 0, 0], 0.9);
    assert.equal(p.policy, true, '1 s 전에는 정책 그대로');
    // 0 이 1 s 넘고 몸이 멈춰 곧추서면 → 1 s 옮김 → 붙잡음. 걷다 멈춘 몸이 가라앉는 시간까지 6 s 안
    const t0 = w.sim.t;
    while (!p.still && w.sim.t - t0 < 6) await drive(w, p, [0, 0, 0], 0.1);
    const tStill = w.sim.t - t0;
    await drive(w, p, [0, 0, 0], 1);
    assert.equal(p.state, 'STANDING');
    assert.equal(p.still, true, `6 s 안에 반듯이 서지 않음 (곧추섬 ${w.upright()})`);
    const target = [0, 0.67, -1.3]; // [SDK] _targetPos_2
    const err = Math.max(...legs().flatMap((leg) => leg.map((v, j) => Math.abs(v - target[j]))));
    console.log(JSON.stringify({ still_after_s: +tStill.toFixed(2), still_legs_sdk: legs().map((l) => l.map((v) => +v.toFixed(3))), max_err_rad: +err.toFixed(4),
      base_height: +w.baseHeight().toFixed(3), upright: +w.upright().toFixed(4) }));
    assert.ok(err < 0.05, `네 다리 서기 자세와 ${err.toFixed(3)} rad`);
    assert.ok(w.baseHeight() > 0.28 && w.upright() > 0.99, `높이 ${w.baseHeight()} · 곧추섬 ${w.upright()}`);
    const x0 = w.sim.d.qpos[0], y0 = w.sim.d.qpos[1];
    await drive(w, p, [0.6, 0, 0], 3.5);
    assert.equal(p.policy, true);
    assert.ok(Math.hypot(w.sim.d.qpos[0] - x0, w.sim.d.qpos[1] - y0) > 0.5 && w.upright() > 0.8, '다시 걷는다');
    assert.equal(p.request('stand_down'), true); // 서 있으면 (걷기 · 반듯이) 엎드리기를 받는다
  } finally { w.dispose(); }
});

// 출발 자리 (평평) 에서 이동 명령 0 으로 반듯이 서게 한다
async function stillAtStart(w, p) {
  const t0 = w.sim.t;
  while (!p.still && w.sim.t - t0 < 6) await drive(w, p, [0, 0, 0], 0.1);
  assert.equal(p.still, true, '6 s 안에 반듯이 서지 않음');
  await drive(w, p, [0, 0, 0], 0.5);
}
// 주기마다 부모처럼: 누르는 동안 cmd, 그 뒤 0. 정책이 넘겨받는 첫 순간의 관절 · 속도를 잰다
async function press(w, p, cmd, pressS, totalS) {
  const sim = w.sim, t0 = sim.t, x0 = sim.d.qpos[0], y0 = sim.d.qpos[1];
  const stand = sdkToMj(STAND_SDK);
  let handover = null;
  while (sim.t - t0 < totalS - 1e-9) {
    const c = sim.t - t0 < pressS - 1e-9 ? cmd : [0, 0, 0];
    const use = p.command(c, w.upright());
    if (p.policy) {
      if (!handover) handover = { s: sim.t - t0, qErr: Math.max(...stand.map((g, i) => Math.abs(sim.d.qpos[7 + i] - g))),
        dq: Math.max(...Array.from(sim.d.qvel.subarray(6, 18), Math.abs)) };
      sim.cmd = use; await sim.step();
    } else p.tick();
  }
  return { handover, moved: Math.hypot(sim.d.qpos[0] - x0, sim.d.qpos[1] - y0), upright: w.upright() };
}

test('반듯이 서기 → 걷기 (리뷰 0aee3633 중간): vx 0.5 에 0.3 s 안에 정책 · 1 s 안에 몸이 앞으로 · 넘겨받을 때 |dq| < 0.2', { skip, timeout: 600000 }, async () => {
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const p = createPosture(w.mj, w.sim);
    await stillAtStart(w, p);
    const r = await press(w, p, [0.5, 0, 0], 1, 1);
    assert.ok(r.handover && r.handover.s <= 0.3 + 1e-9, `넘겨받기 ${r.handover?.s} s`);
    console.log(JSON.stringify({ walk_handover_s: +r.handover.s.toFixed(3), q_err: +r.handover.qErr.toFixed(4), dq: +r.handover.dq.toFixed(4), moved_1s: +r.moved.toFixed(3) }));
    assert.ok(r.handover.dq < 0.2 && r.handover.qErr < 0.15, `넘겨받을 때 |dq| ${r.handover.dq} · 서기 자세와 ${r.handover.qErr}`);
    assert.ok(r.moved > 0.1 && r.upright > 0.9, `1 s 에 ${r.moved} m`);
  } finally { w.dispose(); }
});

test('반듯이 서기 → 짧은 누름 0.2 s: 정책에 넘어가고 몸 위치가 바뀐다 (관절만 아님)', { skip, timeout: 600000 }, async () => {
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const p = createPosture(w.mj, w.sim);
    await stillAtStart(w, p);
    const r = await press(w, p, [0.5, 0, 0], 0.2, 1.5);
    console.log(JSON.stringify({ short_handover_s: r.handover && +r.handover.s.toFixed(3), short_moved: +r.moved.toFixed(3) }));
    assert.ok(r.handover && r.handover.s <= 0.2, `짧은 누름 넘겨받기 ${r.handover?.s} s`);
    assert.ok(r.moved > 0.03 && r.upright > 0.9, `짧은 누름에 몸 ${r.moved} m`);
    // 관절이 아직 떨리는 (일어선 직후) 몸은 멈출 때까지 (길어야 0.3 s) 기다렸다 넘기고, 그동안 눌린 시간만큼 넘긴 뒤 걷는다.
    // STOP · 끊김 (live=false) 이면 그 누름은 버린다.
    for (const live of [true, false]) {
      p.request('stand_down'); while (p.state !== 'LYING') p.tick();
      p.request('stand_up'); while (p.state !== 'STANDING') p.tick();
      assert.deepEqual(p.command([0.5, 0, 0], w.upright()), [0, 0, 0], '떨리는 관절: 아직 넘기기 전');
      p.tick();
      p.command([0, 0, 0], w.upright(), live); // 손 뗌 (또는 STOP)
      let waited = 0.04;
      while (!p.policy) { p.tick(); waited += 0.02; if (!p.policy) p.command([0, 0, 0], w.upright(), live); }
      assert.ok(waited <= 0.3 + 0.04 + 1e-9, `기다림 ${waited}`);
      assert.equal(p.replaying, live, '이어 걸을 누름이 남음 (live 일 때만)');
      assert.deepEqual(p.command([0, 0, 0], w.upright(), live), live ? [0.5, 0, 0] : [0, 0, 0], live ? '누른 만큼 이어 걷기' : 'STOP 이면 버림');
      assert.equal(p.replaying, false, '이어 걷기 끝');
      await drive(w, p, [0, 0, 0], 0.5);
    }
  } finally { w.dispose(); }
});

test('반듯이 서다 곧추섬 0.95 아래면 곧바로 정책 (P2) · 적분 0 · 기다림 없이 넘겨도 1 s 서 있음', { skip, timeout: 600000 }, async () => {
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const p = createPosture(w.mj, w.sim);
    await stillAtStart(w, p);
    assert.ok(p.integralAbsMax() > 0, '붙잡는 동안 적분이 쌓인다');
    p.command([0, 0, 0], 0.94); // 기운 것으로 알림 (몸 자체는 평평한 바닥)
    assert.equal(p.policy, true);
    assert.equal(p.still, false);
    assert.equal(p.integralAbsMax(), 0);
    await drive(w, p, [0, 0, 0], 0.9); // IDLE_S 안: 다시 반듯이 서기 전
    assert.ok(p.policy && w.upright() > 0.9 && w.baseHeight() > 0.25, `돌려준 뒤 곧추섬 ${w.upright()}`);
  } finally { w.dispose(); }
});

// MuJoCo 없이 (물리 걸음은 비움) 자세 상태 기계 · 보고 값만 본다. 리뷰 3848bfe3 (Codex 11/29 07:11) P2 · P3.
function stubPosture() {
  const d = { qpos: new Float64Array(19), qvel: new Float64Array(18), ctrl: new Float64Array(12) };
  const sim = { d, I2M: Array.from({ length: 12 }, (_, i) => i), t: 0, hold() {}, clearPolicyState() {}, cancelPolicyStep() {}, linB: [0, 0], angB: [0, 0, 0] };
  return { d, p: createPosture({ mj_step() {} }, sim) };
}

test('이어 걷기 마지막 걸음도 cmd_applied 는 되풀이한 명령 (P2): 남은 누름이 비어도 그 걸음이 쓴 값', () => {
  const { d, p } = stubPosture();
  p.request('stand_down'); while (p.state !== 'LYING') p.tick();
  p.request('stand_up'); while (p.state !== 'STANDING') p.tick();
  d.qvel[6] = 1; // 관절이 아직 떨림: 넘기기를 기다린다
  assert.deepEqual(p.command([0.5, 0, 0]), [0, 0, 0]);
  assert.equal(p.policy, false);
  d.qvel[6] = 0; p.tick(); // 멈춤 → 정책에 넘김
  assert.equal(p.policy, true);
  const used = p.command([0, 0, 0]); // 손 뗌: 한 걸음 남은 누름을 되풀이하고 바닥남
  assert.deepEqual(used, [0.5, 0, 0]);
  assert.equal(p.replayed, true, '이번 걸음은 되풀이한 명령');
  assert.deepEqual(reportedCmd({ blocked: false, policy: p.policy, replayed: p.replayed, cmd: [0, 0, 0], lastApplied: used }), [0.5, 0, 0]);
  const next = p.command([0, 0, 0]);
  assert.equal(p.replayed, false);
  assert.deepEqual(reportedCmd({ blocked: false, policy: p.policy, replayed: p.replayed, cmd: [0, 0, 0], lastApplied: next }), [0, 0, 0]);
});

test('cmd_applied 시점 (P3): 걸음이 입력 A 를 읽은 뒤 B 가 오면 다음 상태는 B · 서기 → 걷기 넘기는 동안은 0', () => {
  const A = [0.6, 0, 0], B = [0.3, 0, 0.2];
  // 정책 걸음이 A 를 읽음 (lastApplied = A) → 그 걸음이 끝나기 전에 B 를 받음 → emit
  assert.deepEqual(reportedCmd({ blocked: false, policy: true, replayed: false, cmd: B, lastApplied: A }), B);
  assert.deepEqual(reportedCmd({ blocked: true, policy: true, replayed: false, cmd: B, lastApplied: A }), [0, 0, 0], 'STOP · 리셋 · 끊김');
  // 넘기는 동안 (정책이 아직 걷지 않음) 은 받은 cmd 가 있어도 0 이 맞다
  const { d, p } = stubPosture();
  p.request('stand_down'); while (p.state !== 'LYING') p.tick();
  p.request('stand_up'); while (p.state !== 'STANDING') p.tick();
  d.qvel[6] = 1;
  const used = p.command(B);
  assert.equal(p.policy, false);
  assert.deepEqual(reportedCmd({ blocked: false, policy: p.policy, replayed: p.replayed, cmd: B, lastApplied: used }), [0, 0, 0]);
});

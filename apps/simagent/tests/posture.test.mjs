// posture.mjs 를 실제 MuJoCo 월드 (world.mjs, START m15500) 에서 잰다. FH_SIM_SRC · FH_SIM_ORT_NODE 필요.
// 엎드리면 몸이 내려가고, 관절 토크 합이 서 있을 때보다 작고, 같은 시뮬 시간 뒤 엉덩이 관절이 더 식는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorld } from '../world.mjs';
import { createPosture } from '../posture.mjs';
import { createVitals, sdkOrder } from '../vitals.mjs';

const skip = process.env.FH_SIM_SRC ? false : 'FH_SIM_SRC 없음';

// 부모 루프 (child.mjs) 와 같은 순서: 주기마다 이동 명령을 알리고, 정책이 걸으면 정책 · 아니면 자세 tick.
async function drive(w, p, cmd, seconds) {
  const t0 = w.sim.t, moving = cmd.some((v) => v !== 0);
  while (w.sim.t - t0 < seconds - 1e-9) {
    p.command(moving, w.upright());
    if (p.policy) { w.sim.cmd = cmd.slice(); await w.sim.step(); } else p.tick();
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
      p.command(false, w.upright()); // 서 있는 몸은 이동 명령 0 이 이어지면 반듯이 선다 (지금 데모 · 시뮬이 서 있는 모습)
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

test('일어서기 끝 = 정책이 넘겨받는 순간: 관절은 정책 기본 자세 ±0.15 rad · 관절 속도 |dq| < 0.2 rad/s · 그 뒤 정책이 돈다', { skip, timeout: 600000 }, async () => {
  // 정책은 기본 자세 · 속도 0 에서 시작하도록 학습됐다 (sim.reset 과 같은 출발). SETTLE_S 가 이를 지킨다 (검토 J2).
  // 11/29 잼: SETTLE_S 0.5 → 기본 자세와 0.114 rad (몸무게로 PD 가 처짐) · |dq| 0.067. SETTLE_S 0 → 0.240 rad · 1.33 rad/s.
  const { POLICY_MODES } = await import('../../../mobile/sim/policy-modes.js');
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    const sim = w.sim, p = createPosture(w.mj, sim);
    const stand = Array.from({ length: 12 }, (_, i) => POLICY_MODES.start.action.defaultPose[sim.I2M[i]]);
    await w.run(0.5, [0, 0, 0]);
    p.request('stand_down');
    while (p.state !== 'LYING') p.tick();
    for (let k = 0; k < 25; k++) p.tick();
    p.request('stand_up');
    while (p.state !== 'STANDING') p.tick(); // 반듯한 서기 자세
    for (let k = 0; k < 25; k++) p.tick();
    while (!p.policy) { p.command(true, w.upright()); p.tick(); } // 이동 명령 → 기본 자세 · 버팀 → 정책
    const qErr = Math.max(...stand.map((g, i) => Math.abs(sim.d.qpos[7 + i] - g)));
    const dq = Math.max(...Array.from(sim.d.qvel.subarray(6, 18), Math.abs));
    console.log(JSON.stringify({ handover_q_err_rad: +qErr.toFixed(4), handover_max_dq: +dq.toFixed(4) }));
    assert.ok(qErr < 0.15, `기본 자세와 ${qErr.toFixed(3)} rad`);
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

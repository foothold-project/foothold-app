// 하트 (Heart, 실기 love) · 인사 (Greet) 를 실기 기록 그대로 재생한다 (팀장 11/30 16:10 「로봇 뷰는 실제 로봇 움직임과 같아야 한다.
// 앉은 자세 대역은 받지 않는다」). 이 모델은 물리로 뒷발로 서지 못하니 (K08-MOTION-1130.md 8 절) 동작 동안 몸 자세를 기록에 묶는다.
// 실제 MuJoCo 월드 (FH_SIM_SRC · FH_SIM_ORT_NODE 필요) 에서 잰다.
// 기준:
//   관절 = STOCK_KEYFRAMES (moves_dog_sit.hpp love_body · greet_body 기록 행), 허용 0.15 rad (posture-real-motion 과 같음)
//   몸 기울기 = STOCK_GRAV (같은 기록 파일의 IMU grav), 행마다 몸 좌표 중력 방향이 0.08 rad 안 · pitch (asin gx) 0.08 rad 안
//   몸 방향 (몸 y 축의 수평 방향) 은 시작 때 그대로 0.08 rad 안 (기록에 방향이 없다. 몸이 뒤집혀 그려지면 여기서 걸린다)
//   뒷발로 선 동안 pitch 가운데값 하트 -1.34 · 인사 -1.36 ±0.08 (팀장 지시 값)
//   끝나면 물리로 돌아와 곧추 선다 · STOP 이면 그 자리에서 재생을 끊고 물리로 돌아온다
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPosture } from '../posture.mjs';
import { STOCK_KEYFRAMES, STOCK_GRAV } from '../stock-keyframes.mjs';

const skip = process.env.FH_SIM_SRC ? false : 'FH_SIM_SRC 없음';
const JOINT_TOL = 0.15, PITCH_TOL = 0.08, BLEND_S = 0.35; // BLEND_S = posture.mjs ACTION_BLEND_S (몸짓 첫 행 앞 섞기)
const pitchOf = ([w, x, y, z]) => Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));
const headingOf = ([w, x, y, z]) => Math.atan2(-2 * (x * y - w * z), 1 - 2 * (x * x + z * z));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

test('기록 몸 기울기 표: 하트 · 인사 키프레임 행마다 한 행 · 단위 벡터', () => {
  for (const name of ['Heart', 'Greet']) {
    assert.equal(STOCK_GRAV[name].length, STOCK_KEYFRAMES[name].length, name);
    for (const g of STOCK_GRAV[name]) assert.ok(Math.abs(Math.hypot(...g) - 1) < 0.01, `${name} ${g}`);
  }
});

async function world() {
  const { loadWorld } = await import('../world.mjs');
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  const p = createPosture(w.mj, w.sim);
  const step = async () => { p.command([0, 0, 0], w.upright()); if (p.policy) await w.sim.step(); else p.tick(); };
  const policyQ = () => { const mj = Array.from(w.sim.d.qpos.subarray(7, 19)); return w.sim.M2I.map((j) => mj[j]); };
  const quat = () => Array.from(w.sim.d.qpos.subarray(3, 7));
  await w.run(1, [0, 0, 0]);
  return { w, p, step, policyQ, quat };
}

async function replay(name, reference) {
  const { w, p, step, policyQ, quat } = await world();
  try {
    assert.equal(p.requestAction(name, name), true, name);
    const rows = STOCK_KEYFRAMES[name], grav = STOCK_GRAV[name], trace = [];
    let t = 0, joint = { err: 0 }, tilt = { err: 0 }, turn = { err: 0 }, minUp = 1;
    const heading0 = headingOf(quat());
    for (let i = 0; i < 3000 && p.actionResult?.status === 'RUNNING'; i++) {
      await step();
      t += 0.02;
      const pitch = pitchOf(quat());
      trace.push({ t, pitch });
      const r = rows.findIndex((row) => Math.abs(row[0] - (t - BLEND_S)) < 0.011);
      if (r < 0) continue;
      minUp = Math.min(minUp, w.upright());
      policyQ().forEach((v, k) => {
        const err = Math.abs(v - rows[r][k + 1]);
        if (err > joint.err) joint = { err, t: rows[r][0], k, sim: v, rec: rows[r][k + 1] };
      });
      const g = w.sim.grav, rec = grav[r], recPitch = Math.asin(rec[0]);
      const err = Math.max(Math.abs(pitch - recPitch), Math.acos(Math.min(1, g.reduce((a, v, k) => a + v * rec[k], 0) / Math.hypot(...rec))));
      if (err > tilt.err) tilt = { err, t: rows[r][0], pitch, recPitch, g, rec };
      const dh = Math.abs(wrap(headingOf(quat()) - heading0));
      if (dh > turn.err) turn = { err: dh, t: rows[r][0] };
    }
    // 넘어짐 없이 끝까지: 동작 결과 SUCCEEDED (FALLEN 이면 FAILED)
    assert.equal(p.actionResult.status, 'SUCCEEDED', `${name}: ${p.actionResult.code}`);
    assert.ok(joint.err <= JOINT_TOL, `관절 ${JSON.stringify(joint)}`);
    assert.ok(tilt.err <= PITCH_TOL, `몸 기울기 ${JSON.stringify(tilt)}`);
    assert.ok(turn.err <= PITCH_TOL, `몸 방향 ${JSON.stringify(turn)}`);
    const xs = trace.filter((s) => s.t - BLEND_S >= reference.from && s.t - BLEND_S <= reference.to).map((s) => s.pitch).sort((a, b) => a - b);
    const held = xs[Math.floor(xs.length / 2)];
    assert.ok(Math.abs(held - reference.pitch) <= PITCH_TOL, `선 동안 pitch ${held}`);
    // 끝난 뒤 물리로 3 s: 넘어지지 않고 곧추 서 있다
    const physT0 = w.sim.d.time;
    let after = 1;
    for (let i = 0; i < 150; i++) { await step(); after = Math.min(after, w.upright()); }
    assert.ok(w.sim.d.time - physT0 > 2.9, `끝난 뒤 물리 시간 ${w.sim.d.time - physT0}`);
    assert.ok(after > 0.9, `끝난 뒤 가장 기운 곧추섬 ${after}`);
    assert.ok(Math.abs(pitchOf(quat())) < 0.1, `끝난 뒤 pitch ${pitchOf(quat())}`);
    assert.ok(w.baseHeight() > 0.25, `끝난 뒤 높이 ${w.baseHeight()}`);
    assert.equal(p.state, 'STANDING');
    return { joint, tilt, turn, held, after, minUp };
  } finally { w.dispose(); }
}

test('하트: 관절 · 몸 기울기가 기록 행대로 · 선 동안 pitch -1.34 · 넘어지지 않음 · 끝나면 물리로 곧추 섬', { skip, timeout: 600000 }, async (t) => {
  t.diagnostic(JSON.stringify(await replay('Heart', { from: 1.0, to: 4.2, pitch: -1.34 })));
});

test('인사: 관절 · 몸 기울기가 기록 행대로 · 선 동안 pitch -1.36 · 넘어지지 않음 · 끝나면 물리로 곧추 섬', { skip, timeout: 600000 }, async (t) => {
  t.diagnostic(JSON.stringify(await replay('Greet', { from: 1.0, to: 5.0, pitch: -1.36 })));
});

test('STOP: 하트 · 인사를 뒷발로 선 채 끊으면 그 걸음에 재생을 멈추고 물리로 돌아온다', { skip, timeout: 600000 }, async (t) => {
  for (const name of ['Heart', 'Greet']) {
    const { w, p, step, quat } = await world();
    try {
      assert.equal(p.requestAction(name, name), true);
      for (let i = 0; i < 100; i++) await step(); // 2.0 s: 기록에서 뒷발로 서 있는 때
      assert.ok(pitchOf(quat()) < -1.2, `${name} 2 s pitch ${pitchOf(quat())}`);
      p.cancelAction('STOPPED'); // child.mjs stop() 과 같은 부름
      assert.deepEqual([p.actionResult.status, p.actionResult.code, p.actionBusy], ['FAILED', 'STOPPED', false]);
      const t0 = w.sim.d.time, z0 = w.sim.d.qpos[2];
      await step();
      // 물리 걸음이 돈다 (기록 재생은 mj_forward 만이라 MuJoCo 시간이 가지 않는다)
      assert.ok(Math.abs(w.sim.d.time - t0 - 0.02) < 1e-9, `${name} STOP 뒤 물리 시간 ${w.sim.d.time - t0}`);
      for (let i = 0; i < 150; i++) await step();
      const qp = Array.from(w.sim.d.qpos);
      assert.ok(qp.every(Number.isFinite), `${name} qpos`);
      assert.ok(w.sim.d.qpos[2] < z0, `${name} 물리로 내려옴 z ${w.sim.d.qpos[2]} · 끊을 때 ${z0}`);
      assert.equal(p.state, 'TRANSITIONING'); // 붙잡힘: 일어서기 · 엎드리기 둘 다 받는다
      t.diagnostic(`${name} STOP 3 s 뒤 곧추섬 ${w.upright().toFixed(3)} · pitch ${pitchOf(quat()).toFixed(3)} · 높이 ${w.baseHeight().toFixed(3)}`);
      assert.equal(p.request('stand_up'), true, `${name} STOP 뒤 일어서기`);
    } finally { w.dispose(); }
  }
});

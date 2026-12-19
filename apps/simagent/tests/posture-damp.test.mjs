// Damp (힘 빼기, 팀장 11/30 13:40 「시뮬 · 데모 · 실기 같은 동작」): 실기 Go2 처럼 관절 위치 강성 0 · 감쇠만 남겨 몸이 주저앉는다.
// 근거: START 실행기 Runner::damp 가 send(q, kp 0, kd 3) (runner_cpp/src/runner.cpp), 실기 순정 Damp 는 DANGEROUS (확인 필요 ·
// 서 있을 때만, go2_direct/actions.py). 순정 펌웨어 Damp 의 감쇠 값은 재지 않았다 (실행기 값 3 을 쓴다).
// 이름 고르기 (isStockAction) 는 물리 없이, 주저앉음 · 다시 일어서기는 실제 MuJoCo 월드 (FH_SIM_SRC 필요) 에서 잰다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPosture, isStockAction, DAMP_PD } from '../posture.mjs';

const skip = process.env.FH_SIM_SRC ? false : 'FH_SIM_SRC 없음';

test('Damp 는 자식이 받는 동작 이름 · 감쇠는 실행기 값 kp 0 · kd 3', () => {
  assert.equal(isStockAction('Damp'), true);
  assert.deepEqual(DAMP_PD, { kp: 0, kd: 3 });
});

test('Damp: 서 있으면 힘을 빼 주저앉아 LYING · 토크는 감쇠뿐 · 거기서 일어서기 · 앉아 있으면 WRONG_POSTURE', { skip, timeout: 600000 }, async () => {
  const { loadWorld } = await import('../world.mjs');
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  try {
    // 물리 한 걸음마다: 이번 걸음 토크 (ctrl) 는 바로 앞 걸음 뒤 관절 속도로 정해졌다
    let prevV = null, check = false, checked = 0;
    const onPhys = () => {
      const v = Array.from(w.sim.d.qvel.subarray(6, 18));
      if (check && prevV) {
        Array.from(w.sim.d.ctrl).forEach((x, i) => assert.ok(Math.abs(x + DAMP_PD.kd * prevV[i]) < 1e-6, `관절 ${i} 토크 ${x} · 속도 ${prevV[i]}`));
        checked++;
      }
      prevV = v;
    };
    const p = createPosture(w.mj, w.sim, { onPhys });
    const step = async () => { p.command([0, 0, 0], w.upright()); if (p.policy) await w.sim.step(); else p.tick(); };
    await w.run(1, [0, 0, 0]);
    const standZ = w.sim.d.qpos[2];
    assert.equal(p.requestAction('d1', 'Damp'), true);
    assert.equal(p.state, 'TRANSITIONING');
    // 위치 강성 0: 모터 토크 = -kd · 관절 속도 (토크 한계 안)
    check = true;
    await step();
    check = false;
    assert.ok(checked > 0);
    for (let i = 0; i < 300 && p.actionResult?.status === 'RUNNING'; i++) await step();
    assert.equal(p.actionResult.status, 'SUCCEEDED', p.actionResult.code);
    assert.equal(p.state, 'LYING');
    assert.ok(w.sim.d.qpos[2] < standZ - 0.12, `주저앉은 몸 z ${w.sim.d.qpos[2]} · 서기 ${standZ}`);
    assert.ok(w.upright() > 0.5, `넘어짐 ${w.upright()}`);
    assert.equal(p.request('stand_up'), true); // 실기처럼 힘 뺀 뒤 일어서기
    for (let i = 0; i < 300 && p.state !== 'STANDING'; i++) await step();
    assert.equal(p.state, 'STANDING');
    assert.ok(w.baseHeight() > 0.25, `일어선 높이 ${w.baseHeight()}`);
    for (let i = 0; i < 100; i++) await step();
    assert.equal(p.requestAction('s', 'Sit'), true);
    for (let i = 0; i < 300 && p.actionResult?.status === 'RUNNING'; i++) await step();
    assert.equal(p.state, 'SITTING');
    assert.equal(p.requestAction('d2', 'Damp'), false);
    assert.equal(p.actionResult.code, 'WRONG_POSTURE');
  } finally { w.dispose(); }
});

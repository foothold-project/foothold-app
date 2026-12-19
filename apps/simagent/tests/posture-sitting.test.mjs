// 앉아 유지 (Sit 뒤) 를 계약 PostureState.state 'SITTING' 으로 알린다. 화면은 이 값으로 «앉은 자세에서 일어서기» 만 연다.
// 낱말 고르기 (wirePosture) 는 물리 없이, Sit → SITTING · RiseSit → STANDING 은 실제 MuJoCo 월드 (FH_SIM_SRC 필요) 에서 잰다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPosture, wirePosture } from '../posture.mjs';

const skip = process.env.FH_SIM_SRC ? false : 'FH_SIM_SRC 없음';

test('wirePosture: 앉음은 SITTING · 넘어지면 UNKNOWN · 나머지는 그대로', () => {
  assert.equal(wirePosture('SITTING', 0.99), 'SITTING');
  assert.equal(wirePosture('SITTING', 0.4), 'UNKNOWN');
  for (const s of ['STANDING', 'LYING', 'TRANSITIONING']) assert.equal(wirePosture(s, 0.99), s);
  assert.equal(wirePosture('STANDING', 0.4), 'UNKNOWN');
});

test('Sit → SITTING (앉음 중 RiseSit 밖은 WRONG_POSTURE) · RiseSit → STANDING', { skip, timeout: 600000 }, async () => {
  const { loadWorld } = await import('../world.mjs');
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  const p = createPosture(w.mj, w.sim);
  const run = async (name) => {
    assert.equal(p.requestAction(name, name), true, name);
    for (let i = 0; i < 2000 && p.actionResult?.status === 'RUNNING'; i++) {
      p.command([0, 0, 0], w.upright());
      if (p.policy) await w.sim.step(); else p.tick();
    }
    assert.equal(p.actionResult.status, 'SUCCEEDED', `${name}: ${p.actionResult.code}`);
  };
  await w.run(1, [0, 0, 0]);
  await run('Sit');
  assert.equal(wirePosture(p.state, w.upright()), 'SITTING');
  for (const name of ['Sit', 'StandUp', 'StandDown', 'Hello']) {
    assert.equal(p.requestAction('x-' + name, name), false, name);
    assert.equal(p.actionResult.code, 'WRONG_POSTURE', name);
  }
  await run('RiseSit');
  assert.equal(wirePosture(p.state, w.upright()), 'STANDING');
});

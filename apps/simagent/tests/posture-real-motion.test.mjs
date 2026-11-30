// 시뮬 동작이 실기 Go2 X 순정 동작 기록과 같은 몸짓인지 실제 MuJoCo 월드에서 잰다 (FH_SIM_SRC · FH_SIM_ORT_NODE 필요).
// 실측 기준 (팀장 11/30 13:39 「앉기 · 기지개가 이상하다」):
//   관절 기록 = stock-keyframes.mjs (moves_dog_sit.hpp, 11/25 · 11/26 순정 동작 50 Hz 기록 q)
//   몸 pitch · 높이 = 같은 기록 파일의 grav · h_kin (factory-auto-20261126-062117-000 · factory-auto-20261125-195810-004):
//     앉기 끝 pitch -0.85 rad · 높이 0.231 m (11/30 12:19 실기 앉음도 pitch -0.88 · 뒤 허벅지 2.04 · 뒤 종아리 -2.81)
//     기지개 앞 숙임 pitch 최대 +0.29 · 그때 높이 0.259 m, 뒤 뻗기 pitch 최소 -0.53
//     악수 pitch 최소 -0.34
// 허용 폭은 이 시험이 정한 값이다 (실측 아님): 관절 0.15 rad, pitch 0.08 rad, 높이 0.03 m.
// 뒤 종아리만 MuJoCo 모델 한계 (go2.xml knee range -2.7227) 때문에 0.12 rad.
// 하트 · 인사는 실기에서 뒷발로 서는 몸짓 (pitch -1.34 · -1.36) 이다. 이 모델은 물리로 뒷발로 서지 못해 (K08-MOTION-1130.md 8 절)
// 몸 자세를 기록에 묶어 재생한다. 그 재생은 posture-record-replay.test.mjs 가 잰다. 여기서는 기록 행인지만 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPosture } from '../posture.mjs';
import { STOCK_KEYFRAMES, STOCK_TAU } from '../stock-keyframes.mjs';

const skip = process.env.FH_SIM_SRC ? false : 'FH_SIM_SRC 없음';
const JOINT_TOL = 0.15, PITCH_TOL = 0.08, HEIGHT_TOL = 0.03;
const pitchOf = ([w, x, y, z]) => Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));

async function play(name) {
  const { loadWorld } = await import('../world.mjs');
  const w = await loadWorld({ simSrc: process.env.FH_SIM_SRC, mapId: 'collapsed-house-v2', seed: 0 });
  const p = createPosture(w.mj, w.sim);
  const policyQ = () => { const mj = Array.from(w.sim.d.qpos.subarray(7, 19)); return w.sim.M2I.map((j) => mj[j]); };
  await w.run(1, [0, 0, 0]);
  assert.equal(p.requestAction(name, name), true, name);
  const rows = STOCK_KEYFRAMES[name], trace = [];
  let t = 0, joint = { err: 0 };
  for (let i = 0; i < 3000 && p.actionResult?.status === 'RUNNING'; i++) {
    p.command([0, 0, 0], w.upright());
    if (p.policy) await w.sim.step(); else p.tick();
    t += 0.02;
    const pitch = pitchOf(Array.from(w.sim.d.qpos.subarray(3, 7)));
    trace.push({ t, pitch, h: w.baseHeight() });
    const row = rows.find((r) => Math.abs(r[0] - (t - 0.35)) < 0.011); // 몸짓 첫 행은 섞는 0.35 s (ACTION_BLEND_S) 뒤
    if (row) policyQ().forEach((v, k) => {
      const err = Math.abs(v - row[k + 1]);
      if (err > joint.err && !(name === 'Sit' && (k === 10 || k === 11))) joint = { err, t: row[0], k, sim: v, rec: row[k + 1] };
    });
  }
  assert.equal(p.actionResult.status, 'SUCCEEDED', `${name}: ${p.actionResult.code}`);
  const end = { q: policyQ(), pitch: trace.at(-1).pitch, h: w.baseHeight() };
  w.dispose();
  return { trace, joint, end };
}

test('앉기: 관절은 기록 ±0.15 rad · 끝 pitch -0.85 ±0.08 · 높이 0.231 ±0.03 · 뒤 허벅지 2.04 ±0.08 · 뒤 종아리 -2.81 ±0.12', { skip, timeout: 600000 }, async () => {
  const { joint, end } = await play('Sit');
  assert.ok(joint.err <= JOINT_TOL, `관절 ${JSON.stringify(joint)}`);
  assert.ok(Math.abs(end.pitch - -0.85) <= PITCH_TOL, `끝 pitch ${end.pitch}`);
  assert.ok(Math.abs(end.h - 0.231) <= HEIGHT_TOL, `끝 높이 ${end.h}`);
  for (const k of [6, 7]) assert.ok(Math.abs(end.q[k] - 2.04) <= 0.08, `뒤 허벅지 ${k} ${end.q[k]}`);
  for (const k of [10, 11]) assert.ok(Math.abs(end.q[k] - -2.81) <= 0.12, `뒤 종아리 ${k} ${end.q[k]}`);
});

test('기지개: 관절은 기록 ±0.15 rad · 앞 숙임 pitch 최대 0.29 ±0.08 · 그때 높이 0.259 ±0.03 · 뒤 뻗기 pitch 최소 -0.53 ±0.08', { skip, timeout: 600000 }, async () => {
  const { trace, joint } = await play('Stretch');
  assert.ok(joint.err <= JOINT_TOL, `관절 ${JSON.stringify(joint)}`);
  const bow = trace.reduce((a, b) => (b.pitch > a.pitch ? b : a));
  const back = Math.min(...trace.map((s) => s.pitch));
  assert.ok(Math.abs(bow.pitch - 0.29) <= PITCH_TOL, `숙임 pitch ${bow.pitch}`);
  assert.ok(Math.abs(bow.h - 0.259) <= HEIGHT_TOL, `숙임 높이 ${bow.h}`);
  assert.ok(Math.abs(back - -0.53) <= PITCH_TOL, `뻗기 pitch ${back}`);
});

test('악수: 관절은 기록 ±0.15 rad · pitch 최소 -0.34 ±0.08', { skip, timeout: 600000 }, async () => {
  const { trace, joint } = await play('Hello');
  assert.ok(joint.err <= JOINT_TOL, `관절 ${JSON.stringify(joint)}`);
  const low = Math.min(...trace.map((s) => s.pitch));
  assert.ok(Math.abs(low - -0.34) <= PITCH_TOL, `pitch ${low}`);
});

// 실기 기록 (moves_dog_sit.hpp) 의 행: { q, tau } (policy 순서). 시뮬 키프레임 · 토크가 그 행에서 왔는지 물리 없이 본다.
function recorded(names) {
  const hpp = readFileSync(new URL('../../agent/runner_cpp/include/foothold/moves_dog_sit.hpp', import.meta.url), 'utf8');
  const rows = [];
  for (const name of names) {
    const body = hpp.split(`> ${name}{{`)[1].split('\n}};')[0];
    for (const m of body.matchAll(/\{([-\d.]+)f, \{\{(.*?)\}\}, \{\{(.*?)\}\}, \{\{(.*?)\}\}\}/g)) {
      const nums = (x) => x.split(',').map((v) => parseFloat(v));
      rows.push({ q: nums(m[2]), tau: nums(m[4]) });
    }
  }
  return rows;
}
const SOURCES = { Sit: ['dog_sit_down', 'dog_rise'], Stretch: ['stretch_body'], Hello: ['shake_body'], Heart: ['love_body'], Greet: ['greet_body'] };

test('키프레임 · 토크는 실기 기록 행 그대로 (앉기 · 기지개 · 악수 · 하트 · 인사)', () => {
  for (const [name, sources] of Object.entries(SOURCES)) {
    const rec = recorded(sources), rows = STOCK_KEYFRAMES[name], tau = STOCK_TAU[name];
    assert.ok(Array.isArray(tau) && tau.length === rows.length, `${name}: 토크 행 ${tau?.length} · 키프레임 행 ${rows.length}`);
    rows.forEach(([t, ...q], r) => {
      const hit = rec.find((x) => x.q.every((v, k) => Math.abs(v - q[k]) < 6e-5));
      assert.ok(hit, `${name} ${t} s: 기록에 없는 관절 행`);
      hit.tau.forEach((v, k) => assert.ok(Math.abs(v - tau[r][k]) <= 0.051, `${name} ${t} s 관절 ${k}: 토크 ${tau[r][k]} · 기록 ${v}`));
    });
  }
});

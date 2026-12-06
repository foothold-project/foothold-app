// 지도 편집 3D 물체 (objects.mjs · P1 23): 값 검사 · 장면 XML, 그리고 FH_SIM_SRC 가 있으면 실제 MuJoCo 장면에서 상자가 로봇 앞길을 막는지.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OBJECT_MAX, objectsXml, parseObjects, terrainProfile } from '../objects.mjs';
import { loadWorld } from '../world.mjs';

const simSrc = process.env.FH_SIM_SRC;
const skip = simSrc ? false : 'FH_SIM_SRC 없음';

test('값: 없음 = 빈 목록 · 크기 · 높이 · 개수 · 숫자 아닌 값은 거절', () => {
  assert.deepEqual(parseObjects(undefined), []);
  assert.deepEqual(parseObjects('[{"x":1,"y":2,"sx":1.4,"sy":0.9,"h":1.6}]'), [{ x: 1, y: 2, yaw: 0, sx: 1.4, sy: 0.9, h: 1.6, z: 0 }]);
  for (const bad of ['{}', '[{"x":1,"y":2,"sx":0,"sy":1,"h":1}]', '[{"x":1,"y":2,"sx":1,"sy":1,"h":6}]', '[{"x":"1","y":2,"sx":1,"sy":1,"h":1}]',
    JSON.stringify(Array.from({ length: OBJECT_MAX + 1 }, () => ({ x: 0, y: 0, sx: 1, sy: 1, h: 1 })))]) assert.throws(() => parseObjects(bad));
});

test('장면 XML: 바닥 위 반 높이 자리 · 반 크기 상자 · yaw 라디안 · 없으면 빈 글', () => {
  assert.equal(objectsXml([]), '');
  const xml = objectsXml([{ x: 3, y: -1, yaw: 0.5, sx: 1.4, sy: 0.9, h: 1.6, z: 0.2 }]);
  assert.match(xml, /<body name="fh_obj_0" pos="3 -1 1" euler="0 0 0.5">/);
  assert.match(xml, /type="box" size="0.7 0.45 0.8"/);
});

test('지형 추가의 계단 · 경사 = 오르막 → 위 평판 → 내리막 (팀장 12/07 01:4x): 새로 놓는 계단 4.0 m = 5 단 0.12 × 0.3 · 평판 1 m · 5 단, 경사 5 m = 비탈 2 · 평판 1 · 비탈 2', () => {
  assert.deepEqual(parseObjects('[{"x":0,"y":0,"sx":2.5,"sy":1.2,"h":0.6,"kind":"stairs"},{"x":0,"y":0,"sx":1,"sy":1,"h":1,"kind":"hole"}]').map((o) => o.kind), ['stairs', undefined]);
  assert.deepEqual(terrainProfile('stairs', 4, 0.6), { n: 5, run: 0.3, top: 1, slope: 1.5 });
  const st = objectsXml([{ x: 1, y: 2, yaw: 0, sx: 4, sy: 1.2, h: 0.6, z: 0, kind: 'stairs' }]);
  assert.equal((st.match(/_step\d/g) ?? []).length, 5); assert.equal((st.match(/_down\d/g) ?? []).length, 5);
  assert.match(st, /<body name="fh_obj_0" pos="1 2 0"/);
  assert.match(st, /name="fh_obj_0_step0" type="box" pos="-1.85 0 0.06" size="0.15 0.6 0.06"/);   // 첫 단 = -x 끝 · 단 높이 0.12 · 너비 0.3
  assert.match(st, /name="fh_obj_0_step4" type="box" pos="-0.65 0 0.3" size="0.15 0.6 0.3"/);
  assert.match(st, /name="fh_obj_0_top" type="box" pos="0 0 0.3" size="0.5 0.6 0.3"/);             // 위 평판 1 m · 높이 0.6
  assert.match(st, /name="fh_obj_0_down0" type="box" pos="1.85 0 0.06" size="0.15 0.6 0.06"/);    // +x 끝 = 다시 바닥 첫 단(낭떠러지 없음)
  const rp = objectsXml([{ x: 0, y: 0, yaw: 0, sx: 5, sy: 1.2, h: 0.3, z: 0, kind: 'ramp' }]);
  assert.match(rp, /name="fh_obj_0_ramp" type="box" pos="-1.5 0 0.1298" euler="0 -0.1489 0"/);
  assert.match(rp, /name="fh_obj_0_top" type="box" pos="0 0 0.15" size="0.5 0.6 0.15"/);
  assert.match(rp, /name="fh_obj_0_down" type="box" pos="1.5 0 0.1298" euler="0 0.1489 0"/);
});

test('이미 놓은 지형(옛 발자국 계단 2.5 m · 경사 2 m)도 자료 그대로 새 꼴: 단 너비 · 평판이 발자국 안에 맞음', () => {
  const s = terrainProfile('stairs', 2.5, 0.6), r = terrainProfile('ramp', 2, 0.3);
  assert.equal(s.n, 5); assert.ok(Math.abs(2 * s.n * s.run + s.top - 2.5) < 1e-9 && s.top > 0 && s.run <= 0.3);
  assert.ok(Math.abs(2 * r.slope + r.top - 2) < 1e-9); assert.equal(r.top, 0.4);
  const xml = objectsXml([{ x: 0, y: 0, yaw: 0, sx: 2.5, sy: 1.2, h: 0.6, z: 0, kind: 'stairs' }]);
  assert.match(xml, /_down4/); assert.match(xml, /_top/);
});

test('실제 장면: 상자가 MuJoCo 모형에 정적 몸으로 들어가 그 자리 · 크기 · 충돌 켬', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: 'collapsed-house-v2', seed: 3, objects: [{ x: 2, y: -1, yaw: 0, sx: 1.4, sy: 0.9, h: 1.6, z: 0 }] });
  try {
    const { mj, sim } = w, G = mj.mjtObj.mjOBJ_GEOM.value;
    const g = mj.mj_name2id(sim.m, G, 'fh_obj_0_box');
    assert.ok(g >= 0);
    await w.run(0.02);
    assert.deepEqual(Array.from(sim.d.geom_xpos.slice(g * 3, g * 3 + 3)).map((v) => Math.round(v * 100) / 100), [2, -1, 0.8]);
    assert.deepEqual(Array.from(sim.m.geom_size.slice(g * 3, g * 3 + 3)).map((v) => Math.round(v * 100) / 100), [0.7, 0.45, 0.8]);
    assert.ok(sim.m.geom_contype[g] > 0 && sim.m.geom_conaffinity[g] > 0);
  } finally { w.close?.(); }
});

test('실제 장면: 계단 · 경사도 MuJoCo 모형에 들어가 맨 위 단 · 판이 그 높이 (모형이 읽힘)', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: 'collapsed-house-v2', seed: 3, objects: [{ x: 2, y: -1, yaw: 0, sx: 4, sy: 1.2, h: 0.6, z: 0, kind: 'stairs' }, { x: -2, y: 1, yaw: 0, sx: 5, sy: 1.2, h: 0.3, z: 0, kind: 'ramp' }] });
  try {
    const { mj, sim } = w, G = mj.mjtObj.mjOBJ_GEOM.value;
    await w.run(0.02);
    const top = mj.mj_name2id(sim.m, G, 'fh_obj_0_step4'), ramp = mj.mj_name2id(sim.m, G, 'fh_obj_1_ramp');
    assert.ok(top >= 0 && ramp >= 0);
    assert.deepEqual(Array.from(sim.d.geom_xpos.slice(top * 3, top * 3 + 3)).map((v) => Math.round(v * 100) / 100), [1.35, -1, 0.3]);
    assert.ok(sim.m.geom_contype[ramp] > 0);
  } finally { w.close?.(); }
});

// 팀장 12/07 01:4x: START 0.5 m/s 로 계단 · 경사를 넘어 반대편 바닥까지 내려옴 · 넘어짐 0 (옆 · 돌기만 가운데 줄로 바로잡음)
const walk = process.env.FH_SIM_SRC && process.env.FH_SIM_ORT_NODE && process.env.FH_SIM_POLICY_DIR ? false : 'FH_SIM_SRC · FH_SIM_ORT_NODE · FH_SIM_POLICY_DIR 없음';
for (const [kind, sx, h] of [['stairs', 4, 0.6], ['ramp', 5, 0.3]]) {
  test(`실제 걷기: ${kind} ${sx} m · 높이 ${h} 를 넘어 반대편으로 내려옴 · 넘어짐 0`, { skip: walk }, async () => {
    const ox = 2 + sx / 2, w = await loadWorld({ simSrc, mapId: 'sim-empty', seed: 1, policyDir: process.env.FH_SIM_POLICY_DIR, ortNode: process.env.FH_SIM_ORT_NODE,
      startMap: 'off', spawnXyYaw: [0, 0, 0], spawnFloorZ: 0, objects: [{ x: ox, y: 0, yaw: 0, sx, sy: 1.2, h, z: 0, kind }] });
    try {
      const q = w.sim.d.qpos, cl = (v, m) => Math.max(-m, Math.min(m, v));
      await w.run(2);
      let fallen = 0, topZ = 0;
      for (let t = 0; t < 30 && q[0] < ox + sx / 2 + 1.5; t += 0.1) {
        const yaw = Math.atan2(2 * (q[3] * q[6] + q[4] * q[5]), 1 - 2 * (q[5] * q[5] + q[6] * q[6]));
        await w.run(0.1, [0.5, cl(-q[1], 0.25), cl(-2 * yaw, 0.6)]);
        if (w.upright() < 0.5) fallen++;
        if (Math.abs(q[0] - ox) < 0.3) topZ = Math.max(topZ, q[2]);
      }
      assert.equal(fallen, 0);
      assert.ok(q[0] > ox + sx / 2 + 1, `끝 x ${q[0]}`);
      assert.ok(topZ > h + 0.25, `위 평판 위 몸 높이 ${topZ}`);       // 옆으로 돌아가지 않고 위로 넘어감
      assert.ok(q[2] < 0.45, `내려온 뒤 몸 높이 ${q[2]}`);          // 반대편 바닥
    } finally { w.dispose(); }
  });
}

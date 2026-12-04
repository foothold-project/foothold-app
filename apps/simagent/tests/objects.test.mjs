// 지도 편집 3D 물체 (objects.mjs · P1 23): 값 검사 · 장면 XML, 그리고 FH_SIM_SRC 가 있으면 실제 MuJoCo 장면에서 상자가 로봇 앞길을 막는지.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OBJECT_MAX, objectsXml, parseObjects } from '../objects.mjs';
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

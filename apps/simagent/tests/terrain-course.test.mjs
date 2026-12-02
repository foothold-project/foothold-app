// 지형 코스 (terrain-course): apps/simmgr/tools/make_terrain_course.py 가 학습 메쉬 판으로 만든 앱 시뮬 자산.
// FH_SIM_SRC · FH_SIM_ORT_NODE · FH_SIM_POLICY_DIR 가 있으면 열어서 판 위 높이를 메쉬 삼각형에서 바로 잰 값
// (probes.json) 과 MuJoCo 아래 광선으로 대조하고, 출발 자리에 서 본 뒤 무대 계단 (tc-03) 을 넘어 걸어 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cell, decodeMap } from '../../../mobile/sim/lidar.js';
import { loadWorld } from '../world.mjs';

const SIM = new URL('../../../mobile/sim/', import.meta.url);
const read = (rel) => JSON.parse(readFileSync(new URL(rel, SIM)));
const { FH_SIM_SRC: simSrc, FH_SIM_ORT_NODE: ortNode, FH_SIM_POLICY_DIR: policyDir } = process.env;
const skip = simSrc && ortNode && policyDir ? false : 'FH_SIM_SRC · FH_SIM_ORT_NODE · FH_SIM_POLICY_DIR 없음';
const MAP = 'terrain-course';

test('지도 목록에 한 번 · 출발 칸 비어 있음 · 높이장은 단 없는 판 5 개만 · 바닥 밖 둘레는 모름', () => {
  assert.equal(read('maps.json').filter((m) => m.id === MAP).length, 1);
  const map = decodeMap(read(`assets/${MAP}/map.json`));
  assert.deepEqual([map.res, map.origin], [0.1, [-0.1, -0.1, 0]]);
  const [x, y, yaw] = map.spawn_xyyaw;
  assert.equal(cell(map, x, y), 254);
  assert.ok(Math.abs(yaw - Math.PI / 2) < 1e-6);
  assert.equal(cell(map, -0.05, 5), 205);
  // 높이장은 경사 · 거친 바닥 · B 보 · C 상자 단 판만 (계단 · 상자 격자 · 외나무 보는 상자)
  assert.deepEqual(map.physics_assets, ['tc-04.bin', 'tc-05.bin', 'tc-06.bin', 'tc-11.bin', 'tc-12.bin']);
});

test('판 위 높이가 메쉬와 같음 · 출발 자리에서 3 초 서 있음', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: MAP, seed: 1, policyDir, ortNode, startMap: 'off' });
  try {
    const { mj, sim } = w, probes = read(`assets/${MAP}/probes.json`);
    const hit = new mj.IntBuffer(1), groups = [1, 1, 1, 1, 1, 1], down = [0, 0, -1], top = 5;
    let worst = 0;
    for (const p of probes.points) {
      const dist = mj.mj_ray(sim.m, sim.d, [p.x, p.y, top], down, groups, true, -1, hit, null);
      assert.ok(dist >= 0, `광선이 땅을 못 맞힘 ${p.id} (${p.x}, ${p.y})`);
      const err = Math.abs(top - dist - p.z);
      worst = Math.max(worst, err);
      assert.ok(err <= probes.tolerance_m, `${p.id} (${p.x}, ${p.y}) 높이 ${(top - dist).toFixed(4)} vs 메쉬 ${p.z.toFixed(4)}`);
    }
    hit.delete?.();
    console.log(`높이 대조 ${probes.points.length} 점 · 최대 차 ${(worst * 1000).toFixed(2)} mm`);
    const start = [sim.d.qpos[0], sim.d.qpos[1]];
    await w.run(3.0, [0, 0, 0]);
    const drift = Math.hypot(sim.d.qpos[0] - start[0], sim.d.qpos[1] - start[1]);
    assert.ok(w.baseHeight() > 0.25 && w.baseHeight() < 0.45, `몸통 높이 ${w.baseHeight().toFixed(3)} m`);
    assert.ok(w.upright() > 0.9, `곧추섬 ${w.upright()}`);
    assert.ok(drift < 0.3, `제자리 밀림 ${drift.toFixed(3)} m`);
  } finally { w.dispose(); }
});

test('앞으로 0.5 m/s (8830 과 같은 auto): 무대 계단 (tc-03, 0.15 m 단 · 꼭대기 1.05 m) 을 올라 넘어감', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: MAP, seed: 1, policyDir, ortNode, startMap: 'auto' });
  try {
    const { sim } = w;
    await w.run(1.0, [0, 0, 0]);
    let topZ = -Infinity, leastUp = Infinity;
    for (let k = 0; k < 80; k++) {
      await w.run(0.5, [0.5, 0, 0]);
      topZ = Math.max(topZ, sim.d.qpos[2]); leastUp = Math.min(leastUp, w.upright());
    }
    const [x, y] = [sim.d.qpos[0], sim.d.qpos[1]];
    console.log(`40 초: x ${x.toFixed(2)} · y ${y.toFixed(2)} · 몸통 z 최고 ${topZ.toFixed(3)} · 곧추섬 최저 ${leastUp.toFixed(3)}`);
    assert.ok(topZ > 1.2, `계단 꼭대기를 밟지 못함 (몸통 z 최고 ${topZ.toFixed(3)})`);
    assert.ok(y > 20.5, `판을 넘지 못함 (y ${y.toFixed(2)})`);
    assert.ok(leastUp > 0.7, `넘어짐 (곧추섬 ${leastUp.toFixed(3)})`);
  } finally { w.dispose(); }
});

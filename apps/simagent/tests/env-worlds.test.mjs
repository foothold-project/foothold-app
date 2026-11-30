// 환경 세계 (sim-empty 빈 공간 · sim-obstacles 장애물) 앱 시뮬 자산: 지도 목록 · 격자 · 시작 칸 · 장애물 칸.
// FH_SIM_SRC · 정책이 있으면 열어서 서 보고, 빈 공간은 앞으로 걸어 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cell, decodeMap } from '../../../mobile/sim/lidar.js';
import { loadWorld } from '../world.mjs';

const SIM = new URL('../../../mobile/sim/', import.meta.url);
const read = (rel) => JSON.parse(readFileSync(new URL(rel, SIM)));
const { FH_SIM_SRC: simSrc, FH_SIM_ORT_NODE: ortNode, FH_SIM_POLICY_DIR: policyDir } = process.env;
const skip = simSrc && ortNode && policyDir ? false : 'FH_SIM_SRC · FH_SIM_ORT_NODE · FH_SIM_POLICY_DIR 없음';

test('두 세계는 지도 목록에 한 번씩 · 0.1 m 202 x 202 · 시작 칸 비어 있음 · 땅 밖은 모름', () => {
  for (const id of ['sim-empty', 'sim-obstacles']) {
    assert.equal(read('maps.json').filter((m) => m.id === id).length, 1);
    const map = decodeMap(read(`assets/${id}/map.json`));
    assert.deepEqual([map.res, map.w, map.h, map.origin], [0.1, 202, 202, [-10.1, -10.1, 0]]);
    const [x, y] = map.spawn_xyyaw;
    assert.equal(cell(map, x, y), 254);
    assert.equal(cell(map, 10.05, 0), 205);
  }
  assert.equal(cell(decodeMap(read('assets/sim-empty/map.json')), 3, 0), 254);
  assert.equal(cell(decodeMap(read('assets/sim-obstacles/map.json')), 3, 0), 0); // 기둥
});

for (const id of ['sim-empty', 'sim-obstacles']) {
  test(`${id} 를 열고 2 초 뒤 서 있음`, { skip }, async () => {
    const w = await loadWorld({ simSrc, mapId: id, seed: 1, policyDir, ortNode, startMap: 'off' });
    try {
      await w.run(2.0, [0, 0, 0]);
      const h = w.baseHeight();
      assert.ok(h > 0.25 && h < 0.45, `몸통 높이 ${h.toFixed(3)} m`);
      assert.ok(w.upright() > 0.9, `곧추섬 ${w.upright()}`);
      if (id === 'sim-empty') {
        const x0 = w.sim.d.qpos[0];
        await w.run(4.0, [0.5, 0, 0]);
        assert.ok(w.sim.d.qpos[0] - x0 > 1.0, `앞으로 ${(w.sim.d.qpos[0] - x0).toFixed(2)} m`);
        assert.ok(w.upright() > 0.9, `걸은 뒤 곧추섬 ${w.upright()}`);
      }
    } finally { w.dispose(); }
  });
}

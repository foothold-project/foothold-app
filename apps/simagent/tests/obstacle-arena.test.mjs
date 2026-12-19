// 장애물 경기장 (obstacle-arena): 저장소 밖 지도 폴더 FH_SIM_MAPS_DIR (apps/simmgr/tools/import_arena.py 가 만듦).
// FH_SIM_SRC · FH_SIM_ORT_NODE · FH_SIM_POLICY_DIR · FH_SIM_MAPS_DIR 가 있으면 m15500 으로 열어 출발점에 서 보고,
// 판 위 높이를 import_arena 가 메쉬 삼각형에서 바로 잰 값 (probes.json) 과 MuJoCo 아래 광선으로 대조한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWorld, mapSource } from '../world.mjs';

const { FH_SIM_SRC: simSrc, FH_SIM_ORT_NODE: ortNode, FH_SIM_POLICY_DIR: policyDir, FH_SIM_MAPS_DIR: mapsDir } = process.env;
const skip = simSrc && ortNode && policyDir && mapsDir ? false : 'FH_SIM_SRC · FH_SIM_ORT_NODE · FH_SIM_POLICY_DIR · FH_SIM_MAPS_DIR 없음';
const MAP = 'obstacle-arena';

test('지도 자리: 저장소 목록이 먼저 · 다음 FH_SIM_MAPS_DIR 목록 · 둘 다 없으면 거절', () => {
  const root = mkdtempSync(join(tmpdir(), 'fh-maps-dir-'));
  try {
    writeFileSync(join(root, 'maps.json'), JSON.stringify([{ id: 'only-outside' }, { id: 'warehouse' }]));
    mkdirSync(join(root, 'only-outside')); writeFileSync(join(root, 'only-outside', 'map.json'), '{"x":1}');
    assert.equal(mapSource('only-outside', root)('map.json').toString(), '{"x":1}');
    // 저장소 지도 이름은 밖 폴더가 가로채지 못한다
    assert.ok(mapSource('warehouse', root)('map.json').length > 1000);
    assert.throws(() => mapSource('only-outside', undefined), /목록에 없는 지도/);
    assert.throws(() => mapSource('nowhere', root), /목록에 없는 지도/);
    assert.throws(() => mapSource('../x', root), /목록에 없는 지도/);
    assert.throws(() => mapSource('only-outside', root)('../maps.json'), /지도 파일 이름/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('m15500 으로 경기장을 열고 출발점에서 5 초 서 있음 · 판 위 높이가 메쉬와 같음', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: MAP, seed: 1, policyDir, ortNode, startMap: 'off', mapsDir });
  try {
    const [sx, sy, syaw] = w.map.spawn_xyyaw;
    assert.deepEqual([sx, sy], [63.5, -83]);
    assert.ok(Math.abs(syaw - Math.PI / 2) < 1e-3, `출발 방향 ${syaw}`); // 지도 북쪽 (경기장 안쪽)
    // 판 위 높이: 아래로 쏜 광선 (Go2 몸 geom 은 빼고) 이 맞은 높이 vs 삼각형에서 잰 높이
    const { mj, sim } = w, probes = JSON.parse(readFileSync(join(mapsDir, MAP, 'probes.json')));
    const hit = new mj.IntBuffer(1), groups = [1, 1, 1, 1, 1, 1], down = [0, 0, -1];
    let worst = 0, n = 0;
    for (const p of probes.points) {
      const top = 5;
      const dist = mj.mj_ray(sim.m, sim.d, [p.x, p.y, top], down, groups, true, -1, hit, null);
      assert.ok(dist >= 0, `광선이 땅을 못 맞힘 ${p.id} (${p.x}, ${p.y})`);
      const err = Math.abs(top - dist - p.z);
      worst = Math.max(worst, err); n++;
      assert.ok(err <= probes.tolerance_m, `${p.id} (${p.x}, ${p.y}) 높이 ${(top - dist).toFixed(4)} vs 메쉬 ${p.z.toFixed(4)}`);
    }
    // 낮은 천장 (crawl): 바닥 바로 위에서 위로 쏜 광선이 천장 아랫면에 닿는다 (밑이 덩어리로 막히지 않음)
    for (const c of probes.ceilings) {
      const start = c.floor + 0.02;
      const dist = mj.mj_ray(sim.m, sim.d, [c.x, c.y, start], [0, 0, 1], groups, true, -1, hit, null);
      assert.ok(dist >= 0 && Math.abs(start + dist - c.ceiling) <= probes.tolerance_m,
        `${c.id} 천장 아랫면 ${(start + dist).toFixed(4)} vs ${c.ceiling.toFixed(4)}`);
    }
    assert.ok(probes.ceilings.length >= 1, '천장 대조점 없음');
    hit.delete?.();
    console.log(`높이 대조 ${n} 점 · 최대 차 ${(worst * 1000).toFixed(2)} mm (허용 ${probes.tolerance_m * 1000} mm)`);
    const start = [sim.d.qpos[0], sim.d.qpos[1]];
    let lowest = Infinity, leastUp = Infinity;
    for (let k = 0; k < 10; k++) {
      await w.run(0.5, [0, 0, 0]);
      lowest = Math.min(lowest, w.baseHeight()); leastUp = Math.min(leastUp, w.upright());
    }
    const drift = Math.hypot(sim.d.qpos[0] - start[0], sim.d.qpos[1] - start[1]);
    console.log(`5 초: 몸통 높이 최저 ${lowest.toFixed(3)} m · 곧추섬 최저 ${leastUp.toFixed(4)} · 밀림 ${drift.toFixed(3)} m · 몸통 z ${sim.d.qpos[2].toFixed(3)}`);
    assert.ok(Math.abs(sim.t - 5.0) < 1e-9, `시뮬 시각 ${sim.t}`);
    assert.ok(lowest > 0.25 && lowest < 0.45, `몸통 높이 ${lowest.toFixed(3)} m`);
    assert.ok(leastUp > 0.9, `곧추섬 ${leastUp}`);
    assert.ok(drift < 0.3, `제자리 밀림 ${drift.toFixed(3)} m`);
  } finally { w.dispose(); }
});

test('출발 방향: 앞으로 걸으면 세계 +y (지도 북쪽, 판 쪽) 로 간다', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: MAP, seed: 1, policyDir, ortNode, startMap: 'off', mapsDir });
  try {
    const { sim } = w;
    await w.run(0.5, [0, 0, 0]);
    const [x0, y0] = [sim.d.qpos[0], sim.d.qpos[1]];
    await w.run(3.0, [0.5, 0, 0]);
    const dx = sim.d.qpos[0] - x0, dy = sim.d.qpos[1] - y0;
    console.log(`3 초 앞으로 0.5 m/s: dx ${dx.toFixed(3)} m · dy ${dy.toFixed(3)} m · 곧추섬 ${w.upright().toFixed(3)}`);
    assert.ok(dy > 0.8 && Math.abs(dx) < 0.3, `dx ${dx.toFixed(3)} dy ${dy.toFixed(3)}`);
    assert.ok(w.upright() > 0.9);
  } finally { w.dispose(); }
});

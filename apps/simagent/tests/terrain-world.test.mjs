// 만든 지형 → 시뮬 지도 폴더 (terrain-world.mjs): mapSource 가 FH_SIM_MAPS_DIR 로 읽고, 자산이 있으면 그 위에 서서 걷는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cell, decodeMap } from '../../../mobile/sim/lidar.js';
import { writeTerrainWorld } from '../terrain-world.mjs';
import { loadWorld, mapSource } from '../world.mjs';

const ID = 'terrain-0123456789abcdef0123456789abcdef';
const SPEC = { schema: 'fh_custom_terrain/1', id: 't-test', name: '합성 지형', size: [8, 6], spawn: [-2.5, 0, 0],
  items: [{ kind: 'ramp', x: 1, y: 0, yaw: 0, length: 2, width: 1.5, h: 0.3 },
    { kind: 'stairs', x: 1, y: -2, yaw: 0, width: 1, run: 0.3, rise: 0.1, steps: 3 }] };
const SCRIPT = fileURLToPath(new URL('../terrain-world.mjs', import.meta.url));
const { FH_SIM_SRC: simSrc, FH_SIM_ORT_NODE: ortNode, FH_SIM_POLICY_DIR: policyDir } = process.env;
const skip = simSrc && ortNode && policyDir ? false : 'FH_SIM_SRC · FH_SIM_ORT_NODE · FH_SIM_POLICY_DIR 없음';

test('지도 폴더: maps.json 한 줄 · map.json 시작 칸 빈 곳 · 물체 칸 막힘 · 둘레 모름', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-terrain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeTerrainWorld(dir, ID, SPEC);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'maps.json'))), [{ id: ID, name: '합성 지형' }]);
  const file = mapSource(ID, dir);
  const map = decodeMap(JSON.parse(file('map.json')));
  assert.deepEqual([map.res, map.w, map.h, map.origin], [0.05, 160, 120, [-4, -3, 0]]);
  assert.equal(cell(map, -2.5, 0), 254);
  assert.equal(cell(map, 1, 0), 0);
  assert.equal(cell(map, -3.99, 0), 205);
  assert.match(file(`${ID}.xml`).toString(), /^<mujoco model="custom-terrain">/);
  assert.throws(() => mapSource(ID, join(dir, 'none')), /목록에 없는 지도/);
});

test('검증 실패 · 틀린 id 는 아무것도 쓰지 않고 종료 1', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-terrain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (id, input) => spawnSync(process.execPath, [SCRIPT, dir, id], { input, encoding: 'utf8' });
  const bad = run(ID, JSON.stringify({ ...SPEC, spawn: [1, 0, 0] }));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /시작 위치는 물체/);
  assert.equal(run('terrain-../x', JSON.stringify(SPEC)).status, 1);
  assert.equal(run(ID, '{').status, 1);
  assert.throws(() => readFileSync(join(dir, 'maps.json')));
  const ok = run(ID, JSON.stringify(SPEC));
  assert.equal(ok.status, 0, ok.stderr);
});

test('만든 지형에서 2 초 서고 경사로 6 초 걸어 올라도 곧추섬', { skip }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fh-terrain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeTerrainWorld(dir, ID, SPEC);
  process.env.FH_SIM_MAPS_DIR = dir;
  t.after(() => { delete process.env.FH_SIM_MAPS_DIR; });
  const w = await loadWorld({ simSrc, mapId: ID, seed: 1, policyDir, ortNode, startMap: 'off' });
  try {
    await w.run(2.0, [0, 0, 0]);
    const h = w.baseHeight();
    assert.ok(h > 0.25 && h < 0.45, `몸통 높이 ${h.toFixed(3)} m`);
    assert.ok(w.upright() > 0.9, `곧추섬 ${w.upright()}`);
    const x0 = w.sim.d.qpos[0];
    await w.run(6.0, [0.5, 0, 0]);
    const moved = w.sim.d.qpos[0] - x0;
    assert.ok(moved > 2.0, `앞으로 ${moved.toFixed(2)} m`);
    assert.ok(w.upright() > 0.85, `걸은 뒤 곧추섬 ${w.upright()}`);
    t.diagnostic(`높이 ${h.toFixed(3)} m · 6 초 ${moved.toFixed(2)} m · 곧추섬 ${w.upright().toFixed(3)} · 끝 x ${w.sim.d.qpos[0].toFixed(2)} z ${w.sim.d.qpos[2].toFixed(2)}`);
  } finally { w.dispose(); }
});

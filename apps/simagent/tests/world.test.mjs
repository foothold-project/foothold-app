// FH_SIM_SRC=<RS-6 시뮬 자산 폴더> node --test apps/simagent/tests/
// 화면 · 브라우저 · 서버 · 실기 없음. 저장소 지도 collapsed-house-v2 를 Node 에서 MuJoCo wasm 으로 연다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorld } from '../world.mjs';

const simSrc = process.env.FH_SIM_SRC;
const MAP = 'collapsed-house-v2';
const skip = simSrc ? false : 'FH_SIM_SRC 없음 (MuJoCo wasm · policy_v2.f32 · go2 자산)';

test('Node 에서 장면 컴파일', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: MAP, seed: 1 });
  try {
    assert.equal(w.sim.m.nu, 12);
    assert.ok(w.sim.m.ngeom > 100, `geom ${w.sim.m.ngeom}`);
  } finally { w.dispose(); }
});

test('1 초 뒤 몸통 높이가 서 있는 범위', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: MAP, seed: 1 });
  try {
    await w.run(1.0, [0, 0, 0]);
    const h = w.baseHeight();
    assert.ok(h > 0.25 && h < 0.45, `몸통 높이 ${h.toFixed(3)} m`);
    assert.ok(w.upright() > 0.9, `곧추섬 ${w.upright()}`);
    assert.ok(Math.abs(w.sim.t - 1.0) < 1e-9, `시뮬 시각 ${w.sim.t}`);
  } finally { w.dispose(); }
});

test('같은 씨앗은 같은 결과 · 다른 씨앗은 다른 결과', { skip }, async () => {
  const pose = async (seed) => {
    const w = await loadWorld({ simSrc, mapId: MAP, seed });
    try { await w.run(1.0, [0.5, 0, 0]); return Array.from(w.sim.d.qpos); } finally { w.dispose(); }
  };
  const a = await pose(7), b = await pose(7), c = await pose(8);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('MuJoCo wasm 입구: npm 배치와 FH_SIM_ASSETS mujoco/ 배치 둘 다 찾음', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { mujocoEntry } = await import('../world.mjs');
  const root = mkdtempSync(join(tmpdir(), 'fh-mujoco-entry-'));
  try {
    const npm = join(root, 'npm'), bundle = join(root, 'bundle'), empty = join(root, 'empty');
    mkdirSync(join(npm, 'node_modules/@mujoco/mujoco'), { recursive: true }); writeFileSync(join(npm, 'node_modules/@mujoco/mujoco/mujoco.js'), '');
    mkdirSync(join(bundle, 'mujoco'), { recursive: true }); writeFileSync(join(bundle, 'mujoco/mujoco.js'), '');
    mkdirSync(empty);
    assert.equal(mujocoEntry(npm), join(npm, 'node_modules/@mujoco/mujoco/mujoco.js'));
    assert.equal(mujocoEntry(bundle), join(bundle, 'mujoco/mujoco.js'));
    assert.throws(() => mujocoEntry(empty), /MuJoCo wasm/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('정책 고르기: 후보 1 (F m250) 파일이 있으면 그것, 없으면 m15500, 둘 다 없으면 오류', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pickStartPolicy } = await import('../world.mjs');
  const root = mkdtempSync(join(tmpdir(), 'fh-policy-pick-'));
  try {
    const touch = (name) => writeFileSync(join(root, name), '');
    assert.throws(() => pickStartPolicy(root, 'off'), /정책 파일/);
    touch('start-m15500_map_off.onnx'); touch('start-m15500_map_on.onnx');
    assert.equal(pickStartPolicy(root, 'off').model, 'start-m15500');
    touch('start-F-Gamp3s2-m250_map_off.onnx'); touch('start-F-Gamp3s2-m250_map_on.onnx');
    const off = pickStartPolicy(root, 'off'), on = pickStartPolicy(root, 'reconstruction');
    assert.equal(off.model, 'start-F-Gamp3s2-m250');
    assert.equal(off.file, 'start-F-Gamp3s2-m250_map_off.onnx');
    assert.ok(off.sha256.startsWith('d2b1c4ed775d'));
    assert.ok(on.sha256.startsWith('b1437db3f03f'));
    assert.throws(() => pickStartPolicy(root, 'gt'), /FH_SIM_START_MAP/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('FH_SIM_START_MAP=auto: off 로 시작 · 느리게 3 s 깊이 뒤 on · 깊이 1 s 넘게 끊기면 off 로 계속 걸음 · 다시 흐르고 느리면 on', { skip }, async () => {
  const policyDir = process.env.FH_SIM_POLICY_DIR;
  const w = await loadWorld({ simSrc, mapId: 'factory-site', seed: 0, policyDir, startMap: 'auto' });
  try {
    assert.equal(w.policy.startMap, 'auto');
    assert.equal(w.policy.map, 'off');
    await w.run(2.5, [0, 0, 0]);
    assert.equal(w.policy.map, 'off', '3 s 채우기 전');
    await w.run(1.5, [0, 0, 0]);
    assert.equal(w.policy.map, 'reconstruction', '느리게 3 s 넘게 깊이');
    const on = w.mapEvents.at(-1);
    assert.equal(on.map, 'reconstruction'); assert.ok(on.filled_s > 3, JSON.stringify(on));
    await w.run(2, [0.3, 0, 0]);
    assert.equal(w.policy.map, 'reconstruction', '걷는 중에도 깊이가 흐르면 on');
    w.depth.stall(true);
    await w.run(0.9, [0.3, 0, 0]);
    assert.equal(w.policy.map, 'reconstruction', '1 s 안 끊김은 on 유지');
    await w.run(0.3, [0.3, 0, 0]);
    assert.equal(w.policy.map, 'off', '1 s 넘게 끊김');
    const off = w.mapEvents.at(-1);
    assert.equal(off.map, 'off'); assert.ok(off.gap_s > 1 && off.gap_s < 1.1, JSON.stringify(off));
    const [x0, y0] = w.sim.d.qpos;
    await w.run(3, [0.3, 0, 0]);
    assert.ok(w.baseHeight() > 0.25 && w.upright() > 0.9, `몸통 ${w.baseHeight()} · ${w.upright()}`);
    const walked = Math.hypot(w.sim.d.qpos[0] - x0, w.sim.d.qpos[1] - y0); // 출발 방향은 지도마다 달라 평면 거리
    assert.ok(walked > 0.6, `map_off 로 3 s 걸은 거리 ${walked}`);
    w.depth.stall(false);
    await w.run(4, [0.3, 0, 0]);
    assert.equal(w.policy.map, 'off', '빠르면 다시 켜지지 않음');
    await w.run(0.5, [0, 0, 0]);
    assert.equal(w.policy.map, 'reconstruction', '느려지면 (채움은 이미 3 s) on');
    assert.deepEqual(w.mapEvents.map((e) => e.map), ['reconstruction', 'off', 'reconstruction']);
  } finally { w.dispose(); }
});

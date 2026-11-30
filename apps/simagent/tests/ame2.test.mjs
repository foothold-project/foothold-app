// FH_SIM_SRC=<RS-6 시뮬 자산 폴더> FH_SIM_ORT_NODE=<onnxruntime-node 입구> node --test apps/simagent/tests/ame2.test.mjs
// 시뮬 걷기 모드 ame2: 자식이 mobile/sim 의 AME-2 어댑터로 ame2-m30001 (foothold-lab PR #955) 을 돌린다.
// 화면 · 서버 · 실기 없음. 모델 파일 (FH_AME2_MODEL, 없으면 ~/foothold-policy/ame2/ame2-student.onnx) 이 없으면 걷기 시험만 건너뛴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AME2_M30001, ame2ModelPath, carryBody, loadWorld, makeAme2Command } from '../world.mjs';

const simSrc = process.env.FH_SIM_SRC, ortNode = process.env.FH_SIM_ORT_NODE;
const model = ame2ModelPath();
const MAP = 'collapsed-house-v2', FLAT = 'factory-inspection'; // 걷기 시험은 평지 (잔해 지도는 START 도 몸이 기운다)
const skip = !simSrc || !ortNode ? 'FH_SIM_SRC · FH_SIM_ORT_NODE 없음'
  : !existsSync(model) ? 'ame2-m30001 모델 파일 없음' : false;

test('모델 자리: FH_AME2_MODEL 하나, 없으면 에이전트 policy/ame2.py 와 같은 기본 자리', () => {
  assert.equal(ame2ModelPath({ FH_AME2_MODEL: '/x/m.onnx' }), '/x/m.onnx');
  assert.match(ame2ModelPath({}), /foothold-policy\/ame2\/ame2-student\.onnx$/);
  assert.equal(AME2_M30001.sha256, 'affdba3b071a1beb4d1cc02259693cb1626288d5f9dc457d756bed922242efb6');
});

test('ame2 는 파일이 없거나 ame2-m30001 이 아니면 월드를 만들지 않는다 (START 그대로)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fh-ame2-'));
  try {
    await assert.rejects(loadWorld({ simSrc: root, mapId: MAP, policy: 'ame2', ame2Model: join(root, 'absent.onnx') }), /AME-2 모델 파일 없음/);
    const other = join(root, 'other.onnx');
    writeFileSync(other, 'not the m30001 file');
    await assert.rejects(loadWorld({ simSrc: root, mapId: MAP, policy: 'ame2', ame2Model: other }), /ame2-m30001 이 아님/);
    await assert.rejects(loadWorld({ simSrc: root, mapId: MAP, policy: 'sport' }), /policy/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('몸통 속도 명령 → AME-2 가까운 목표 [x, y, sin, cos] (mobile/sim ame2Joystick 과 같은 식)', () => {
  const q = [0, 0, 0.3, 1, 0, 0, 0];
  const command = makeAme2Command();
  assert.deepEqual(command([0, 0, 0], q), [0, 0, 0, 1]);
  assert.deepEqual(command([0.5, 0, 0], q), [0.5, 0, 0, 1]);
  const [x, y, s, c] = command([1.5, 0, 0], q); // 앞 1 m 를 넘지 않음
  assert.deepEqual([x, y, s, c], [1, 0, 0, 1]);
  const turn = command([0, 0, 1], q); // 제자리 돌기: 목표 방향이 몸 yaw 에서 한 걸음만큼 앞섬
  assert.ok(turn[2] > 0 && turn[3] < 1 && turn[0] === 0, String(turn));
  assert.deepEqual(command([0, 0, 0], q), [0, 0, 0, 1]); // 손을 떼면 방향 기억도 지움
});

test('ame2-m30001 로 3 s 앞으로 걷는다 (넘어지지 않음)', { skip }, async () => {
  const w = await loadWorld({ simSrc, mapId: FLAT, seed: 1, policy: 'ame2' });
  try {
    assert.equal(w.policy.model, 'ame2-m30001');
    assert.equal(w.policy.sha256, createHash('sha256').update(readFileSync(model)).digest('hex'));
    assert.equal(w.sim.adapterId, 'ame2-demo');
    const [x0, y0] = w.sim.d.qpos;
    await w.run(3.0, [0.6, 0, 0]);
    const moved = Math.hypot(w.sim.d.qpos[0] - x0, w.sim.d.qpos[1] - y0);
    assert.ok(w.upright() > 0.9, `곧추섬 ${w.upright()}`);
    assert.ok(moved > 0.8, `3 s 에 ${moved.toFixed(2)} m`);
    const h = w.baseHeight();
    assert.ok(h > 0.2 && h < 0.45, `몸통 높이 ${h.toFixed(3)} m`);
  } finally { w.dispose(); }
});

test('START 로 서 있던 몸을 그대로 AME-2 에 넘겨 걷는다 (자식의 걷기 모드 바꾸기)', { skip }, async () => {
  const start = await loadWorld({ simSrc, mapId: FLAT, seed: 2 });
  const ame2 = await loadWorld({ simSrc, mapId: FLAT, seed: 2, policy: 'ame2' });
  try {
    await start.run(1.0, [0, 0, 0]);
    await ame2.run(0.1, [0, 0, 0]); // 넘겨받기 전 상태가 섞이지 않는지
    carryBody(ame2.mj, start.sim, ame2.sim);
    assert.deepEqual(Array.from(ame2.sim.d.qpos), Array.from(start.sim.d.qpos));
    const [x0, y0] = ame2.sim.d.qpos;
    await ame2.run(2.0, [0.6, 0, 0]);
    const moved = Math.hypot(ame2.sim.d.qpos[0] - x0, ame2.sim.d.qpos[1] - y0);
    assert.ok(ame2.upright() > 0.9, `곧추섬 ${ame2.upright()}`);
    assert.ok(moved > 0.5, `2 s 에 ${moved.toFixed(2)} m`);
  } finally { start.dispose(); ame2.dispose(); }
});

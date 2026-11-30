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

// ---- 자식 child.mjs: 실제로 쓰는 정책을 상태 줄로 알린다 (reviewer 11/30 18:43) ----
async function child(env = {}) {
  const { spawn } = await import('node:child_process');
  const { createInterface } = await import('node:readline');
  const c = spawn(process.execPath, [new URL('../child.mjs', import.meta.url).pathname, '--map', FLAT, '--seed', '4'],
    { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  const rows = [], waiters = [];
  let lastAt = null, maxGapMs = 0;
  createInterface({ input: c.stdout }).on('line', (l) => {
    const t = performance.now(); if (lastAt !== null) maxGapMs = Math.max(maxGapMs, t - lastAt); lastAt = t;
    const s = JSON.parse(l); rows.push(s);
    for (const w of waiters.splice(0)) if (!w.f(s)) waiters.push(w); else w.r(s);
  });
  c.stderr.resume();
  return {
    send: (m) => c.stdin.write(JSON.stringify(m) + '\n'), rows,
    until: (f, ms = 30000) => new Promise((r, j) => { const last = rows.at(-1); if (last && f(last)) return r(last); waiters.push({ f, r }); setTimeout(() => j(new Error(`시간 초과: ${JSON.stringify(rows.at(-1))?.slice(0, 300)}`)), ms); }),
    gap: { reset() { maxGapMs = 0; }, get ms() { return maxGapMs; } },
    close: () => new Promise((r) => { c.on('exit', r); c.stdin.end(); }),
  };
}

test('자식: gait ame2 를 읽고 넘기면 policy ame2 · policy_ack 를 알린다', { skip }, async (t) => {
  const c = await child();
  try {
    const first = await c.until(() => true);
    assert.equal(first.policy, 'start');
    assert.equal(first.policy_ack, null);
    c.gap.reset();
    c.send({ t: 'gait', policy: 'ame2', seq: 1 });
    // C7 (reviewer 19:53): 읽은 뒤 불러오는 동안은 이전 정책 그대로 (부모가 불러오기 전에 SUCCEEDED 를 내지 않게)
    const read = await c.until((s) => s.policy_ack === 1);
    assert.deepEqual([read.policy, read.policy_wait], ['start', 'loading']);
    const done = await c.until((s) => s.policy === 'ame2');
    assert.equal(done.policy_ack, 1);
    assert.equal(done.policy_failed, null);
    assert.equal(done.posture, 'STANDING');
    t.diagnostic(`처음 고를 때 상태 줄 최대 간격 ${c.gap.ms.toFixed(0)} ms (부모 STATE_STALE 1000 ms)`);
  } finally { await c.close(); }
});

test('고장 넣어 보기: 모델이 m30001 이 아니면 policy_failed ame2 · START 로 계속', { skip: simSrc && ortNode ? false : 'FH_SIM_SRC 없음' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'fh-ame2-bad-'));
  const bad = join(root, 'bad.onnx');
  writeFileSync(bad, 'not the m30001 file');
  const c = await child({ FH_AME2_MODEL: bad });
  try {
    c.send({ t: 'gait', policy: 'ame2', seq: 7 });
    const s = await c.until((r) => r.policy_ack === 7 && r.policy_failed !== null);
    assert.equal(s.policy, 'start');
    assert.equal(s.policy_failed, 'ame2');
    assert.equal(s.policy_wait, null);
    // C6: 새 gait 줄은 이전 실패를 지운다 (지금 정책 그대로인 줄도)
    c.send({ t: 'gait', policy: 'start', seq: 8 });
    const next = await c.until((r) => r.policy_ack === 8);
    assert.deepEqual([next.policy, next.policy_failed, next.policy_wait], ['start', null, null]);
  } finally { await c.close(); rmSync(root, { recursive: true, force: true }); }
});

test('엎드린 몸도 넘긴다: 넘긴 뒤 엎드린 채 (LYING) policy ame2', { skip }, async () => {
  const c = await child();
  try {
    c.send({ t: 'posture', action: 'stand_down' });
    await c.until((s) => s.posture === 'LYING');
    c.send({ t: 'gait', policy: 'ame2', seq: 1 });
    const swapped = await c.until((s) => s.policy === 'ame2' && s.policy_ack === 1);
    const from = c.rows.indexOf(swapped);
    await new Promise((r) => setTimeout(r, 1500));
    // 넘긴 몸은 곧바로 엎드림 붙잡기: 옮기는 중 (TRANSITIONING) 이 끼지 않아 stand_up 을 바로 받는다
    assert.deepEqual([...new Set(c.rows.slice(from).map((s) => s.posture))], ['LYING']);
    const lying = c.rows.at(-1);
    assert.equal(lying.fallen, false);
    assert.ok(lying.base_height < 0.2, `엎드린 몸통 높이 ${lying.base_height}`);
    c.send({ t: 'posture', action: 'stand_up' }); // 넘긴 뒤 바로 일어서고 AME-2 로 선다
    const up = await c.until((s) => s.posture === 'STANDING' && s.policy === 'ame2');
    assert.ok(up.upright > 0.9 && !up.fallen, `곧추섬 ${up.upright}`);
  } finally { await c.close(); }
});

test('C5: 두 월드가 다 있고 몸이 옮기는 중이면 policy_wait posture, 엎드린 뒤 넘김', { skip }, async () => {
  const c = await child();
  try {
    c.send({ t: 'gait', policy: 'ame2', seq: 1 });
    await c.until((s) => s.policy === 'ame2');
    c.send({ t: 'gait', policy: 'start', seq: 2 });
    await c.until((s) => s.policy === 'start' && s.policy_ack === 2);
    c.send({ t: 'posture', action: 'stand_down' });
    await c.until((s) => s.posture === 'TRANSITIONING');
    c.send({ t: 'gait', policy: 'ame2', seq: 3 });
    const waiting = await c.until((s) => s.policy_ack === 3);
    assert.deepEqual([waiting.policy, waiting.policy_wait, waiting.posture], ['start', 'posture', 'TRANSITIONING']);
    const done = await c.until((s) => s.policy === 'ame2');
    assert.equal(done.posture, 'LYING');
  } finally { await c.close(); }
});

// lockstep.mjs (S4 기록 시뮬): 벽시계 없이 n 걸음 · 상태 한 줄. FH_SIM_SRC 필요. 서버 · 실기 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const skip = process.env.FH_SIM_SRC ? false : 'FH_SIM_SRC 없음';
const here = fileURLToPath(new URL('../', import.meta.url));

function start(args) {
  const p = spawn(process.execPath, ['lockstep.mjs', ...args], { cwd: here, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const queue = [], waiters = [];
  createInterface({ input: p.stdout }).on('line', (l) => { const s = JSON.parse(l); const w = waiters.shift(); if (w) w(s); else queue.push(s); });
  const next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
  const send = (o) => p.stdin.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n');
  const exited = new Promise((r) => p.on('exit', (code) => r(code)));
  return { next, send, exited };
}

test('명령대로 걷고 시뮬 시각 · 배터리가 물리로 바뀐다 (벽시계보다 빠름)', { skip, timeout: 120000 }, async () => {
  const c = start(['--map', 'factory-site', '--seed', '3', '--spawn', '350,-260,0', '--battery-start', '50']);
  const first = await c.next();
  assert.equal(first.sim_t, 0);
  assert.equal(first.joint_q.length, 12);
  const t0 = performance.now();
  let s;
  for (let i = 0; i < 4; i++) { c.send({ t: 'step', v: [0.5, 0, 0], n: 50 }); s = await c.next(); }
  const wall = (performance.now() - t0) / 1000;
  assert.ok(Math.abs(s.sim_t - 4) < 1e-6, `sim_t ${s.sim_t}`);
  assert.ok(s.x - first.x > 0.8, `앞으로 ${s.x - first.x} m`);
  assert.ok(s.battery_soc < 50, `배터리 ${s.battery_soc}`);
  assert.equal(s.fallen, false);
  assert.ok(wall < 4, `4 시뮬 초가 벽시계 ${wall} s`);
  c.send({ t: 'end' });
  assert.equal(await c.exited, 0);
});

test('범위 밖 명령 · 걸음 수는 종료 코드 2', { skip, timeout: 60000 }, async () => {
  for (const bad of [{ t: 'step', v: [9, 0, 0], n: 1 }, { t: 'step', v: [0, 0, 0], n: 501 }, 'not json']) {
    const c = start(['--map', 'factory-site']);
    await c.next();
    c.send(bad);
    assert.equal(await c.exited, 2);
  }
});

test('예행 고장 줄 (fault): 걸음 없이 상태 한 줄, 셀 이상은 SoC 를 그 % 로, 모르는 고장은 종료 코드 2', { skip, timeout: 120000 }, async () => {
  const c = start(['--map', 'factory-site', '--seed', '3', '--spawn', '350,-260,0', '--battery-start', '80']);
  const first = await c.next();
  c.send({ t: 'fault', kind: 'cell', value: 12 });
  const s = await c.next();
  assert.equal(s.sim_t, first.sim_t);
  assert.ok(Math.abs(s.battery_soc - 12) < 1e-3, `${s.battery_soc}`);
  c.send({ t: 'fault', kind: 'cooling', value: 'warn' });
  assert.equal((await c.next()).sim_t, first.sim_t);
  c.send({ t: 'fault', kind: 'cooling', value: 'hot' });
  assert.equal(await c.exited, 2);
});

test('gait 줄: 몸을 그대로 옮겨 ame2 로 걷고 시뮬 시각은 이어진다', { skip, timeout: 180000 }, async () => {
  const c = start(['--map', 'factory-site', '--seed', '3', '--spawn', '350,-260,0', '--battery-start', '50']);
  let s = await c.next();
  for (let i = 0; i < 2; i++) { c.send({ t: 'step', v: [0, 0, 0], n: 50 }); s = await c.next(); }
  c.send({ t: 'gait', policy: 'ame2' });
  const swapped = await c.next();
  assert.equal(swapped.policy, 'ame2');
  assert.ok(Math.abs(swapped.sim_t - s.sim_t) < 1e-6 && Math.abs(swapped.x - s.x) < 1e-3, '몸 · 시각 그대로');
  for (let i = 0; i < 4; i++) { c.send({ t: 'step', v: [0.5, 0, 0], n: 50 }); s = await c.next(); }
  assert.ok(Math.abs(s.sim_t - swapped.sim_t - 4) < 1e-6, `sim_t ${s.sim_t}`);
  assert.equal(s.fallen, false);
  assert.ok(s.x - swapped.x > 0.3, `ame2 로 앞으로 ${s.x - swapped.x} m`);
  c.send({ t: 'gait', policy: 'start' });
  assert.equal((await c.next()).policy, 'start');
  c.send({ t: 'end' });
  assert.equal(await c.exited, 0);
});

// 출발 바닥은 월드 모형에 쏜 광선 (world.floorUnder): 같은 지도에서 쉼판 (7 m) 과 땅 (0 m) 출발이 각자 제 바닥에 선다.
const pipes = process.env.FH_SIM_MAPS_DIR && process.env.FH_SIM_SRC ? false : 'FH_SIM_MAPS_DIR (30 일 예행 월드) 없음';
test('--floor-ray: 출발점 아래 실제 바닥 (쉼판 7 m · 땅 0 m · 높이 아래 처음 바닥)', { skip: skip || pipes, timeout: 120000 }, async () => {
  for (const [spawn, ray, floor] of [['323.75,-62.82,0', 'top', 7], ['301.5,-62.82,0', 'top', 0],
    ['323.75,-62.82,0', '7.8', 7], ['301.5,-62.82,0', '0.8', 0]]) {
    const c = start(['--map', 'ui1-patrol-overseas-pipes', '--seed', '7', '--spawn', spawn, `--floor-ray=${ray}`]);
    const first = await c.next();
    assert.ok(Math.abs(first.spawn_floor - floor) < 1e-3, `${spawn} ${ray}: 바닥 ${first.spawn_floor}`);
    c.send({ t: 'step', v: [0, 0, 0], n: 150 });
    const s = await c.next();
    assert.ok(Math.abs(s.z - floor - 0.334) < 0.05 && !s.fallen, `${spawn} ${ray}: 3 초 뒤 z ${s.z}`);
    c.send({ t: 'end' });
    assert.equal(await c.exited, 0);
  }
});

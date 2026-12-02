// 찍은 목표 대조표: 예전 앱 함수 (mobile/sim astar.js findPath · scenario.js createScenarioRunner ·
// ame2-adapter.js ame2WorldGoal · keyboard-ramp.js slewCommand) 에 정해진 입력을 넣은 결과를 JSON 으로 낸다.
// apps/agent/tests/test_goal_route_parity.py 가 같은 입력을 Python 옮김 (mujoco_bridge/route.py) 에 넣어 비교한다.
// 실행: node goal_parity.mjs <저장소 뿌리>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const root = process.argv[2];
const load = (p) => import(pathToFileURL(`${root}/${p}`).href);
const { findPath } = await load('mobile/sim/astar.js');
const { createScenarioRunner } = await load('mobile/sim/scenario.js');
const { ame2WorldGoal } = await load('mobile/sim/ame2-adapter.js');
const { slewCommand, START_COMMAND_SLEW } = await load('mobile/sim/keyboard-ramp.js');
const { getPolicyMode } = await load('mobile/sim/policy-modes.js');
const { simSettings } = await load('mobile/sim/settings.js');
const { commandCaps } = await load('mobile/sim/manual-settings.js');

let seed = 20261201;
const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const decode = (raw) => ({ w: raw.w, h: raw.h, res: raw.res, origin: raw.origin, px: Uint8Array.from(Buffer.from(raw.px, 'base64')) });
const quat = (x, y, yaw) => Float64Array.of(x, y, .3, Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2));

const out = { paths: [], runs: [], ame2: [], slew: [] };
// 1. A*: 지도마다 무작위 출발 · 목표 (빈칸 쪽으로 치우쳐 뽑되 막힌 칸 · 띠 안도 섞임)
for (const [name, count] of [['sim-obstacles', 40], ['collapsed-house-v2', 30], ['warehouse', 20]]) {
  const map = decode(JSON.parse(readFileSync(`${root}/mobile/sim/assets/${name}/map.json`, 'utf8')));
  const free = [];
  for (let i = 0; i < map.px.length; i++) if (map.px[i] === 254) free.push(i);
  const pick = () => {
    const i = free[Math.floor(rnd() * free.length)];
    return { x: map.origin[0] + (i % map.w + rnd()) * map.res, y: map.origin[1] + (map.h - 1 - Math.floor(i / map.w) + rnd()) * map.res };
  };
  for (let k = 0; k < count; k++) {
    const from = pick(), to = pick();
    const path = await findPath(map, from, to);
    out.paths.push({ map: name, from: [from.x, from.y], to: [to.x, to.y], path: path && path.map((p) => [p.x, p.y]) });
  }
}

// 2. 따라가기: 모드마다 경유점 · 몸 자세 열 (단순 외바퀴 적분 + 흔들림) · 앞 거리. 자세 열을 그대로 Python 에 넘긴다
for (const id of ['start-demo', 'nvidia-demo', 'ame2-demo']) {
  const mode = getPolicyMode(id), caps = commandCaps(mode.command);
  const limits = simSettings({}, { vx: caps.forward, wz: caps.turnInPlace, runnerVx: mode.command.runnerVx }, id);
  for (let k = 0; k < 7; k++) {
    let x = rnd() * 4 - 2, y = rnd() * 4 - 2, yaw = rnd() * 2 * Math.PI - Math.PI;
    const points = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ x: rnd() * 8 - 4, y: rnd() * 8 - 4 }));
    if (k % 2) points.at(-1).yaw = rnd() * 2 * Math.PI - Math.PI;
    if (k === 5) { const p = points[0]; x = p.x + .1; y = p.y; }   // 이미 첫 점 안
    if (k === 6) { points.splice(0, points.length, { x: x - 3 * Math.cos(yaw), y: y - 3 * Math.sin(yaw) + 1e-3 }); }   // 바로 뒤 (BEHIND 회전 방향 고정)
    const sim = { adapterId: id, d: { qpos: quat(x, y, yaw) }, cmd: [0, 0, 0], cancelPolicyStep() {} };
    const runner = createScenarioRunner(sim, () => false, limits);
    const origin = [x, y];
    runner.start(points.map((p) => ({ ...p })), true);
    const ticks = [];
    for (let t = 0; t < 900 && runner.active; t++) {
      const front = k === 4 && t > 200 && t < 230 ? .5 : (rnd() < .003 ? .55 + rnd() * .2 : 5);
      const stuck = k === 3 && t > 100;   // 나아가지 못함 (STALL)
      sim.d.qpos = quat(x, y, yaw);
      const cmd = runner.tick(front, .02).slice();
      ticks.push({ pose: [x, y, yaw], front, cmd, status: runner.active ? null : runner.status });
      if (stuck) continue;
      if (cmd.length === 4) {   // AME-2: 목표 쪽으로 걷는다고 보고 움직인다
        const d = Math.hypot(cmd[0], cmd[1]) || 1, v = .6 * .02;
        x += (Math.cos(yaw) * cmd[0] - Math.sin(yaw) * cmd[1]) / d * v; y += (Math.sin(yaw) * cmd[0] + Math.cos(yaw) * cmd[1]) / d * v;
        yaw += Math.atan2(cmd[2], cmd[3]) * .05;
      } else { x += Math.cos(yaw) * cmd[0] * .02; y += Math.sin(yaw) * cmd[0] * .02; yaw += cmd[2] * .02 + (rnd() - .5) * (k === 6 ? .2 : .01); }
    }
    out.runs.push({ mode: id, points: points.map((p) => [p.x, p.y, Number.isFinite(p.yaw) ? p.yaw : null]), origin, ticks });
  }
}

// 3. ame2WorldGoal (2 m 자름 포함)
for (let k = 0; k < 200; k++) {
  const pose = [rnd() * 10 - 5, rnd() * 10 - 5, rnd() * 2 * Math.PI - Math.PI], point = [pose[0] + rnd() * 6 - 3, pose[1] + rnd() * 6 - 3], heading = rnd() * 8 - 4;
  out.ame2.push({ pose, point, heading, goal: ame2WorldGoal(quat(...pose), { x: point[0], y: point[1] }, heading) });
}
// 4. slewCommand (찍은 목표 시작 .03)
let c = [0, 0, 0];
for (let k = 0; k < 120; k++) {
  const target = k < 60 ? [1.2, 0, (rnd() - .5) * 1.2] : [0, 0, 0];
  const next = slewCommand(c, target, .02, START_COMMAND_SLEW);
  out.slew.push({ previous: c, target, next });
  c = next;
}
process.stdout.write(JSON.stringify(out));

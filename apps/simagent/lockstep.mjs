// 기록 시뮬 (S4 · D19): child.mjs 와 같은 MuJoCo 월드 · 정책 · 배터리 · 관절 온도 모형을 벽시계 없이 한 걸음씩 돌린다.
// 부모 (apps/server/fh_server/sim_history.py) 가 한 줄 JSON 으로 «이 명령으로 n 걸음» 을 보내면, 그만큼 물리를 돌리고
// 상태 한 줄을 돌려준다. 안전 계약 (조종권 · 잠금) 은 없다: 서버 DB 에 지난 기록을 쌓는 오프라인 도구 전용이며 로봇 · 서버와 말하지 않는다.
//   stdin  {"t":"step","v":[vx,vy,wz],"n":1..500}   n 정책 걸음 (POLICY_DT 0.02 s) 동안 같은 명령
//          {"t":"fault","kind":"cooling"|"cell","value":...}  예행 고장 (vitals.fault), 걸음 없이 상태 한 줄
//          {"t":"gait","policy":"start"|"ame2"}       걷기 정책 바꾸기 (child.mjs switchPolicy 와 같게 몸을 그대로 옮김), 상태 한 줄
//          {"t":"end"}                               끝
//   stdout {"sim_t","x","y","z","yaw","wxyz","upright","fallen","battery_soc","joint_q","joint_temp_max_c"}
// 잘못된 줄은 오류 한 줄 (stderr) 뒤 종료 코드 2. 명령 범위는 child.mjs 와 같다.
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { carryBody, loadWorld } from './world.mjs';
import { AMBIENT_C, createVitals, individualThermal, sdkOrder } from './vitals.mjs';

const LIMIT = [1.5, 1.0, 2.0], MAX_STEPS = 500;
const { values: a } = parseArgs({ options: {
  map: { type: 'string' }, seed: { type: 'string', default: '0' }, spawn: { type: 'string' },
  'battery-start': { type: 'string', default: '100' }, 'robot-id': { type: 'string' },
  'hot-joint-start': { type: 'string' }, 'tip-at': { type: 'string' },
  'floor-z': { type: 'string' }, 'resolve-floor': { type: 'boolean' }, 'floor-ray': { type: 'string' },
} });
const seed = Number(a.seed), socStart = Number(a['battery-start']);
if (!a.map || !Number.isInteger(seed) || !(socStart >= 0 && socStart <= 100)) throw new Error('--map · --seed 정수 · --battery-start 0~100');
const spawn = a.spawn ? a.spawn.split(',').map(Number) : null;
if (spawn && (spawn.length !== 3 || !spawn.every(Number.isFinite))) throw new Error('--spawn x,y,yaw');
const { ambientC, heatScale } = a['robot-id'] ? individualThermal(a['robot-id']) : { ambientC: AMBIENT_C, heatScale: 1 };

const floorZ = a['floor-z'] === undefined ? null : Number(a['floor-z']);
if (floorZ !== null && !Number.isFinite(floorZ)) throw new Error('--floor-z must be finite');
// --floor-ray top | <z>: 출발 바닥을 월드 모형에 쏜 광선으로 (world.floorUnder). top = 출발점 아래 가장 높은 바닥
const floorRay = a['floor-ray'] === undefined ? null : a['floor-ray'] === 'top' ? 'top' : Number(a['floor-ray']);
if (floorRay !== null && floorRay !== 'top' && !Number.isFinite(floorRay)) throw new Error('--floor-ray top | 높이');
const base = { simSrc: process.env.FH_SIM_SRC, mapId: a.map, seed, spawnXyYaw: spawn,
  spawnFloorZ: floorZ, resolveSpawnFloor: a['resolve-floor'], floorRay };
let world = await loadWorld(base);
let sim = world.sim, tBase = 0;
const worlds = { start: world }, physDt = sim.m.opt.timestep;
const hotStart = a['hot-joint-start'] === undefined ? null : Number(a['hot-joint-start']);
const tipAt = a['tip-at'] === undefined ? Infinity : Number(a['tip-at']);
if (!(tipAt > 0)) throw new Error('--tip-at must be positive');
// Offline rehearsal inputs: heat retained in RL hip and an external tip disturbance.
const vitals = createVitals({ socStart, ambientC, heatScale,
  jointStartC: hotStart === null ? null : [...Array(9).fill(null), hotStart, null, null] });
let tipped = false;
const wire = (s) => { const physStep = s.physStep;
  s.physStep = () => { physStep(); vitals.add(Array.from(s.d.qfrc_actuator.subarray(6, 18)), Array.from(s.d.qvel.subarray(6, 18)), physDt); }; };
wire(sim);

const r4 = (v) => +v.toFixed(4);
function state() {
  const q = sim.d.qpos, up = world.upright();
  return { sim_t: r4(tBase + sim.t), policy: world.kind, x: r4(q[0]), y: r4(q[1]), z: r4(q[2]),
    yaw: r4(Math.atan2(2 * (q[3] * q[6] + q[4] * q[5]), 1 - 2 * (q[5] * q[5] + q[6] * q[6]))),
    wxyz: [q[3], q[4], q[5], q[6]].map(r4), upright: r4(up), fallen: up < 0.5,
    battery_soc: r4(vitals.soc()), joint_q: sdkOrder(q.subarray(7, 19)).map(r4),
    joint_temp_max_c: r4(Math.max(...vitals.jointTempsC())), spawn_floor: world.spawnFloor == null ? null : r4(world.spawnFloor) };
}
const bad = (why) => { process.stderr.write(JSON.stringify({ error: 'bad_line', detail: why }) + '\n'); for (const w of Object.values(worlds)) w.dispose(); process.exit(2); };

const lines = createInterface({ input: process.stdin });
process.stdout.write(JSON.stringify(state()) + '\n');
for await (const line of lines) {
  let m;
  try { m = JSON.parse(line); } catch { bad('json'); }
  if (m?.t === 'end') break;
  if (m?.t === 'fault') {  // 예행 고장 (vitals.fault): 상태 한 줄로 답한다
    try { vitals.fault(m.kind, m.value); } catch (e) { bad(String(e.message)); }
    process.stdout.write(JSON.stringify(state()) + '\n');
    continue;
  }
  if (m?.t === 'gait') {  // 걷기 정책 바꾸기: 정책별 월드를 처음 쓸 때 불러오고, 몸 (관절 · 자세 · 속도) 을 그대로 옮긴다
    if (m.policy !== 'start' && m.policy !== 'ame2') bad('gait policy');
    if (!worlds[m.policy]) { try { worlds[m.policy] = await loadWorld({ ...base, policy: m.policy }); wire(worlds[m.policy].sim); } catch (e) { bad(String(e.message).slice(0, 80)); } }
    const next = worlds[m.policy];
    if (next !== world) { sim.cancelPolicyStep(); carryBody(next.mj, sim, next.sim); tBase += sim.t - next.sim.t; world = next; sim = next.sim; }
    process.stdout.write(JSON.stringify(state()) + '\n');
    continue;
  }
  const ok = m?.t === 'step' && Array.isArray(m.v) && m.v.length === 3
    && m.v.every((x, i) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= LIMIT[i])
    && Number.isInteger(m.n) && m.n >= 1 && m.n <= MAX_STEPS;
  if (!ok) bad(String(line).slice(0, 80));
  for (let k = 0; k < m.n; k++) {
    sim.cmd = world.command(m.v); // START: 몸통 속도 그대로 · AME-2: 정책 걸음마다 가까운 목표 (world.mjs)
    if (!tipped && sim.t >= tipAt) {
      sim.d.qvel[2] += 1.8;
      sim.d.qvel[3] += 32;
      tipped = true;
    }
    await sim.step();
  }
  process.stdout.write(JSON.stringify(state()) + '\n');
}
// stdin 이 열린 채 {"t":"end"} 만 와도 끝낸다 (readline 이 stdin 을 붙잡아 두지 않게)
lines.close();
for (const w of Object.values(worlds)) w.dispose();
process.exit(0);

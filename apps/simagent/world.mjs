// 헤드리스 월드: mobile/sim 의 같은 MuJoCo wasm · Go2 · 정책 · 월드 자산을 Node 에서 화면 없이 연다.
// 브라우저 쪽 main.js (DOM · three · Worker) 는 쓰지 않고, 이미 Node 겸용인 sim.js 핵심만 부른다.
// 자산 묶는 법은 mobile/scripts/scenario-headless.mjs 와 같다 (FH_SIM_SRC = RS-6 시뮬 자산 폴더).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSim, ISAAC_LIKE } from '../../mobile/sim/sim.js';
import { decodeMap } from '../../mobile/sim/lidar.js';
import { POLICY_MODES } from '../../mobile/sim/policy-modes.js';
import { loadOnnxPolicy, withPolicyState } from '../../mobile/sim/policy-onnx.js';
import { ame2Joystick, ame2WorldGoal } from '../../mobile/sim/ame2-adapter.js';
import { MapSwitch, MAP_SWITCH_LIMITS_S } from './map-switch.mjs';
import { peerXml } from './peers.mjs';
import { objectsXml, parseObjects } from './objects.mjs';

// 결과 서버 시뮬은 START 정책만 쓴다. policy_v2 (nvidia-demo) 는 쓰지 않는다.
// 입력 · 출력 계약은 m13000 과 같다 (contract.json 대조): start-demo-adapter.js 의 관측 조립을 그대로 쓰고 파일만 바꾼다.
export const START_M15500 = {
  off: { file: 'start-m15500_map_off.onnx', sha256: 'be6c8b103d3b39503447ee71076ec199e5ed0688c3540ccfe449a96d6e2a9a41' },
  reconstruction: { file: 'start-m15500_map_on.onnx', sha256: 'df91c2d772c7d054e33c74fca479e79550cfd228d7682402f7eef4a0865e279f' },
};
// 정본 후보 1 (팀장 11/29 05:56): EX-42 F 얼림 Gamp3s2 m250. contract.json 은 m15500 과 이름 · sha · 출처만 다르다.
export const START_F_M250 = {
  off: { file: 'start-F-Gamp3s2-m250_map_off.onnx', sha256: 'd2b1c4ed775d9be57bd3bf21ec7964ccc3cd647cac35936b3ff86a3c776c99cf' },
  reconstruction: { file: 'start-F-Gamp3s2-m250_map_on.onnx', sha256: 'b1437db3f03f4144776f2b78617ef9e48f1915f43ed3c20e49f000c1fb0a6da1' },
};
const START_POLICIES = [['start-F-Gamp3s2-m250', START_F_M250], ['start-m15500', START_M15500]]; // 앞이 먼저

/** 정책 폴더에 있는 START 정책 하나를 고른다 (후보 1 이 먼저). sha 는 loadWorld 가 파일을 읽은 뒤 맞춘다. */
export function pickStartPolicy(policyDir, startMap) {
  if (!START_M15500[startMap]) throw new Error(`FH_SIM_START_MAP 은 off · reconstruction · auto 중 하나: ${startMap}`);
  for (const [model, files] of START_POLICIES) if (existsSync(join(policyDir, files[startMap].file))) return { model, ...files[startMap] };
  throw new Error(`정책 파일 없음: ${policyDir} 에 ${START_POLICIES.map(([, f]) => f[startMap].file).join(' · ')} 중 하나`);
}
// 걷기 모드 ame2 (부모 mujoco_bridge/gait.py 가 'gait' 줄로 고름): foothold-lab PR #955 ame2-m30001 (teacher X7C,
// 같은 출력 확인 통과). 입력 prop [1,49] · mapping [1,29,13,3] 은 mobile/sim 의 AME-2 어댑터 (ame2-adapter.js) 가 조립한다.
// 실기 학생 ame2-m20000 (3 단계 실패) 은 받지 않는다. 자리 · sha 는 에이전트 policy/ame2.py 와 같은 값.
export const AME2_M30001 = { model: 'ame2-m30001', sha256: 'affdba3b071a1beb4d1cc02259693cb1626288d5f9dc457d756bed922242efb6' };
export const ame2ModelPath = (env = process.env) => env.FH_AME2_MODEL || join(homedir(), 'foothold-policy/ame2/ame2-student.onnx');
function readAme2Model(path) {
  if (!existsSync(path)) throw new Error('AME-2 모델 파일 없음');
  const model = readFileSync(path);
  const sha = createHash('sha256').update(model).digest('hex');
  if (sha !== AME2_M30001.sha256) throw new Error(`AME-2 모델 sha256 이 ame2-m30001 이 아님: ${sha.slice(0, 8)}`);
  return model;
}
/** 몸통 속도 [vx, vy, wz] → AME-2 가까운 목표 [x, y, sin, cos] (브라우저 main.js 의 ame2Joystick 과 같은 식, 축은 ±1 로 자름) */
export function makeAme2Command() {
  let heading = null;
  return (v, q) => {
    const yaw = Math.atan2(2 * (q[3] * q[6] + q[4] * q[5]), 1 - 2 * (q[5] ** 2 + q[6] ** 2));
    const out = ame2Joystick(heading, yaw, v, POLICY_MODES.ame2.timing.policyDt);
    heading = out.heading;
    return out.command;
  };
}
/** 걷기 모드 바꾸기: 같은 지도의 다른 정책 월드로 몸 (관절 · 자세 · 속도) 을 그대로 옮긴다. 정책 기억 · 이전 행동은 지운다 */
export function carryBody(mj, from, to) {
  to.cancelPolicyStep();
  to.d.qpos.set(from.d.qpos); to.d.qvel.set(from.d.qvel);
  mj.mj_forward(to.m, to.d);
  to.clearPolicyState();
  to.hold(0); // 물리 걸음 없이 몸 속도 · 중력 방향만 다시 읽는다
}
let ort; // onnxruntime-node 는 한 번만

// MuJoCo wasm 입구. 개발 묶음 (mobile 과 같은 npm 배치) 과 배포 묶음 FH_SIM_ASSETS (deploy/prepare_sim.py: mujoco/) 둘 다.
export function mujocoEntry(simSrc) {
  const candidates = [join(simSrc, 'node_modules/@mujoco/mujoco/mujoco.js'), join(simSrc, 'mujoco/mujoco.js')];
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error(`MuJoCo wasm 을 찾지 못함: ${candidates.join(' · ')}`);
  return found;
}

const SIM = new URL('../../mobile/sim/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, SIM));
const listed = (list, id) => JSON.parse(list).some((m) => m.id === id);

// 지도 파일 읽개. 저장소 mobile/sim/maps.json 지도가 먼저 (밖 폴더가 같은 이름을 가로채지 못함), 다음 FH_SIM_MAPS_DIR
// (저장소 밖: maps.json + <id>/map.json · <id>.xml · physics_assets). 큰 높이장 (장애물 경기장) 은 Git 에 넣지 않는다.
export function mapSource(mapId, mapsDir = process.env.FH_SIM_MAPS_DIR) {
  const safe = /^[a-z0-9-]+$/.test(mapId);
  let from = null;
  if (safe && listed(read('maps.json'), mapId)) from = (rel) => read(`assets/${mapId}/${rel}`);
  else if (safe && mapsDir && existsSync(join(mapsDir, 'maps.json')) && listed(readFileSync(join(mapsDir, 'maps.json')), mapId)) {
    from = (rel) => readFileSync(join(mapsDir, mapId, rel));
  }
  if (!from) throw new Error(`목록에 없는 지도: ${mapId}`);
  return (rel) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rel)) throw new Error(`지도 파일 이름: ${rel}`);
    return from(rel);
  };
}
const FEET = ['FL', 'FR', 'RL', 'RR'];
let mujoco; // wasm 모듈은 한 번만 불러 같은 프로세스에서 여러 월드가 나눠 쓴다

// mulberry32: 씨앗 하나로 출발 자리 흔들기. 같은 씨앗 = 같은 출발 = 같은 궤적 (MuJoCo · f32 정책은 결정적)
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export async function loadWorld({ simSrc, mapId, seed = 0, policyDir = process.env.FH_SIM_POLICY_DIR ?? simSrc,
  startMap = process.env.FH_SIM_START_MAP ?? 'off', ortNode = process.env.FH_SIM_ORT_NODE, spawnXyYaw = null, peerBodies = 0,
  spawnFloorZ = null, resolveSpawnFloor = false, onMapSwitch = null, policy: kind = 'start', ame2Model = ame2ModelPath(),
  mapsDir = process.env.FH_SIM_MAPS_DIR, objects = parseObjects(process.env.FH_SIM_OBJECTS) }) {
  if (!simSrc) throw new Error('simSrc (FH_SIM_SRC) 필요');
  if (kind !== 'start' && kind !== 'ame2') throw new Error(`policy 는 start · ame2 중 하나: ${kind}`);
  const ame2 = kind === 'ame2' ? readAme2Model(ame2Model) : null; // 무거운 것을 열기 전에 파일부터
  if (ame2) startMap = null;
  const auto = startMap === 'auto'; // 깊이가 흐르면 map_on · 끊기면 map_off (map-switch.mjs, 실기 --mode auto 와 같은 규칙)
  const picks = ame2 ? {} : auto ? { off: pickStartPolicy(policyDir, 'off'), reconstruction: pickStartPolicy(policyDir, 'reconstruction') }
    : { [startMap]: pickStartPolicy(policyDir, startMap) };
  const pick = ame2 ? { model: AME2_M30001.model, file: 'ame2-m30001.onnx' } : picks[auto ? 'off' : startMap];
  if (auto && picks.off.model !== picks.reconstruction.model) throw new Error('auto: map_on · map_off 가 같은 정책이 아님');
  if (!ortNode) throw new Error('FH_SIM_ORT_NODE (onnxruntime-node 입구 파일) 필요');
  const mapFile = mapSource(mapId, mapsDir);
  if (!mujoco) {
    const { default: load } = await import(pathToFileURL(mujocoEntry(simSrc)));
    mujoco = await load();
    mujoco.FS.mkdir('/go2'); mujoco.FS.mkdir('/go2/assets');
    const meshes = join(simSrc, 'assets/unitree_go2/assets');
    for (const f of readdirSync(meshes)) if (f.endsWith('.obj')) mujoco.FS.writeFile(`/go2/assets/${f}`, readFileSync(join(meshes, f)));
    mujoco.FS.writeFile('/go2/go2.xml', readFileSync(join(simSrc, 'assets/unitree_go2/go2.xml')));
  }
  const mj = mujoco;
  const map = decodeMap(JSON.parse(mapFile('map.json')));
  for (const f of map.physics_assets ?? []) { const b = mapFile(f); mj.FS.writeFile(`/go2/${f}`, b); mj.FS.writeFile(`/go2/assets/${f}`, b); }
  mj.FS.writeFile('/go2/world.xml', mapFile(`${mapId}.xml`));
  // peerBodies: 같은 세계 다른 로봇을 보이기만 하는 mocap 몸 (peers.mjs). Go2 · 월드 뒤에 붙어 기존 몸 · geom 번호는 그대로
  mj.FS.writeFile('/go2/scene.xml', `<mujoco><include file="go2.xml"/><include file="world.xml"/>${peerXml(peerBodies)}${objectsXml(objects)}</mujoco>`);   // 시뮬 물체(objects.mjs)는 맨 뒤

  ort ??= await import(pathToFileURL(resolve(ortNode)));
  const adapter = ame2 ? POLICY_MODES.ame2 : POLICY_MODES.start, runs = {}, shas = {};
  if (ame2) { runs.ame2 = await loadOnnxPolicy(ort, ame2, { ...adapter.onnx, file: pick.file }, 'cpu'); shas.ame2 = AME2_M30001.sha256; }
  for (const [mode, p] of Object.entries(picks)) {
    const model = readFileSync(join(policyDir, p.file));
    const sha = createHash('sha256').update(model).digest('hex');
    if (sha !== p.sha256) throw new Error(`정책 파일 sha256 이 ${p.model} 이 아님: ${p.file} ${sha.slice(0, 8)}`);
    runs[mode] = await loadOnnxPolicy(ort, model, { ...adapter.onnx, file: p.file }, 'cpu'); shas[mode] = sha;
  }
  const sha = shas[ame2 ? 'ame2' : auto ? 'off' : startMap];
  // auto: 한 상태 (hist · h_prop · h_terr · 걸음 수) 를 두 세션이 이어 쓴다. 전환은 정책 걸음마다 그 걸음 입력 전에.
  // 시각은 정수 ms (시뮬 깊이는 0.1 s 마다라 countMax 경계에 딱 걸림 · 부동소수 합에 흔들리지 않게)
  const ms = auto ? new MapSwitch(Object.fromEntries(Object.entries(MAP_SWITCH_LIMITS_S).map(([k, v]) => [k, k.startsWith('slow') ? v : v * 1000]))) : null;
  const tickAt = adapter.onnx.inputs.findIndex((x) => x.name === 'depth_tick');
  let sim, restart = true, newest = null, fedFrame = null, stalled = false;
  const mapEvents = [];
  const nowMs = () => Math.round(sim.t * 1000);
  const run = auto ? Object.assign((...inputs) => {
    const now = nowMs(), L = ms.limits;
    if (restart) { ms.restart(now); restart = false; fedFrame = null; }
    const slow = Math.hypot(sim.cmd[0], sim.cmd[1]) < L.slowSpeed && Math.abs(sim.cmd[2]) < L.slowTurn && Math.abs(sim.angB[2]) < L.slowTurn;
    if (ms.update(now, newest, slow)) {
      const on = ms.mode === 'reconstruction', e = { sim_t: now / 1000, map: ms.mode };
      if (on) e.filled_s = ms.filledS() / 1000; else e.gap_s = ms.gapS(now) / 1000;
      mapEvents.push(e); onMapSwitch?.(e);
    }
    if (ms.mode === 'off' && inputs[tickAt]?.[0] && newest !== null && newest !== fedFrame && now - newest <= L.countMax) { ms.fed(); fedFrame = newest; }
    return runs[ms.mode](...inputs);
  }, { async: true, cancel() { runs.off.cancel?.(); runs.reconstruction.cancel?.(); },
    dispose() { runs.off.dispose?.(); return runs.reconstruction.dispose?.(); } }) : runs[ame2 ? 'ame2' : startMap];
  const policy = withPolicyState(run, { ...adapter.onnx, file: pick.file });
  if (auto) { const reset = policy.reset; policy.reset = () => { reset(); restart = true; newest = null; }; } // 새 세션 · 시뮬 시계도 0 으로
  const r = rng(seed), [sx, sy, syaw] = spawnXyYaw ?? map.spawn_xyyaw;
  const spawn = [sx + (r() - 0.5) * 0.02, sy + (r() - 0.5) * 0.02, syaw + (r() - 0.5) * 0.04];
  sim = createSim(mj, '/go2/scene.xml', ISAAC_LIKE, policy,
    { floorZ: spawnFloorZ ?? map.floor_z, spawn, resolveSpawnFloor }, adapter.id,
    ame2 ? { ame2DelaySteps: 0 } : { startMapMode: auto ? 'reconstruction' : startMap });
  if (auto) { // 깊이 프레임 시각 = 그 프레임을 찍은 시뮬 시각. 멈춤 (시험 · 연출) 이면 마지막 프레임을 그대로 돌려주고 시각은 그대로
    const scan = sim.depthScanner; let last = null;
    sim.depthScanner = Object.assign((qpos) => {
      if (stalled && last) return last.slice();
      const f = scan(qpos);
      const keep = (frame) => { last = frame.slice(); newest = nowMs(); return frame; };
      return f?.then ? f.then(keep) : keep(f);
    }, { async: scan.async, dispose: () => scan.dispose?.() });
  }
  const feet = FEET.map((n) => mj.mj_name2id(sim.m, mj.mjtObj.mjOBJ_GEOM.value, n));
  const toAme2 = ame2 ? makeAme2Command() : null;
  /** 정책에 넣을 명령: START 는 몸통 속도 그대로, AME-2 는 가까운 목표 (지금 몸 yaw 기준이라 정책 걸음마다 다시) */
  const command = (v) => (toAme2 ? toAme2(v, sim.d.qpos) : v.slice());
  /** 찍은 목표 (부모 mujoco_bridge/goal.py 의 'goal' 줄): AME-2 만, 세계 경유점 · 방향을 정책 걸음마다 지금 몸 기준으로 (예전 앱 runner 와 같은 ame2WorldGoal) */
  const goalCommand = ame2 ? (g) => ame2WorldGoal(sim.d.qpos, g, g.yaw) : null;

  return {
    mj, sim, map, spawn, mapEvents,
    command, goalCommand, kind,
    policy: { model: pick.model, file: pick.file, sha256: sha, startMap,
      ...(auto ? { files: { off: picks.off.file, reconstruction: picks.reconstruction.file }, sha256s: shas } : {}),
      get map() { return auto ? ms.mode : startMap; } },
    /** auto 시험 · 연출: 깊이 카메라 멈춤 (true) / 다시 흐름 (false) */
    depth: { stall(on) { stalled = !!on; } },
    /** 정책 주기(50 Hz)로 sec 초 진행. cmd = [vx, vy, wz] (몸통 좌표). ONNX 라 step 은 비동기 */
    async run(sec, cmd = [0, 0, 0]) {
      for (let k = 0, n = Math.round(sec / adapter.timing.policyDt); k < n; k++) { sim.cmd = command(cmd); await sim.step(); }
    },
    /** 몸통 높이 = 몸통 z − 네 발 중심 z 평균 (지형 높이와 무관) */
    baseHeight() {
      const g = sim.d.geom_xpos;
      return sim.d.qpos[2] - feet.reduce((acc, i) => acc + g[i * 3 + 2], 0) / feet.length;
    },
    /** 넘어짐 일으키기 (child.mjs, 실기 RecoveryStand 흉내 · [가정] 구르는 힘은 풀지 않고 몸을 운동학으로 굴린다): 지금 몸에서
     *  그 자리 · 그 방향 (몸 옆 축 heading, child.mjs emit 과 같은 식) 의 곧추선 몸으로 가는 길. 관절은 jointsMj (MuJoCo 순서).
     *  몸통 z = 땅 짐작 (몸통 z − 0.1 · 가장 낮은 발 z − 0.02 중 낮은 것) + 0.2 m: 땅 속에 넣지 않고 조금 떨어져 내려앉는다.
     *  예전 (3d522a03d) 은 한 걸음에 곧추 놓아 화면 · 사건 클립에서 0.02 초에 177° → 0° 로 튀었다 (Codex 12/07 04:29 막음 2).
     *  to (spot() 값) 를 주면 그 자리 · 방향 · 땅으로 옮기며 곧추 놓는다 (고정 시뮬 마지막 안전 자리로 되돌리기) */
    rightPlan(jointsMj, to = null) {
      const q = sim.d.qpos, g = sim.d.geom_xpos, [w, x, y, z] = [q[3], q[4], q[5], q[6]];
      const ground = to ? to.ground : Math.min(q[2] - 0.1, ...feet.map((i) => g[i * 3 + 2] - 0.02));
      const h = to ? to.heading : Math.atan2(-2 * (x * y - w * z), 1 - 2 * (x * x + z * z));
      const [x1, y1] = to ? [to.x, to.y] : [q[0], q[1]];
      return { x0: q[0], y0: q[1], x1, y1, z0: q[2], q0: [w, x, y, z], j0: Array.from(q.subarray(7, 19)), z1: ground + 0.2,
        lift: 0.12 + Math.min(0.5, 0.25 * Math.hypot(x1 - q[0], y1 - q[1])),
        q1: [Math.cos(h / 2), 0, 0, Math.sin(h / 2)], j1: Array.from(jointsMj) };
    },
    /** 안전 자리 기록용 (child.mjs 고정 시뮬 되돌리기): 지금 자리 · 몸 방향 · 땅 높이 (네 발 중심 평균 − 0.02) */
    spot() {
      const q = sim.d.qpos, g = sim.d.geom_xpos, [w, x, y, z] = [q[3], q[4], q[5], q[6]];
      return { x: q[0], y: q[1], heading: Math.atan2(-2 * (x * y - w * z), 1 - 2 * (x * x + z * z)),
        ground: feet.reduce((acc, i) => acc + g[i * 3 + 2], 0) / feet.length - 0.02 };
    },
    /** rightPlan 의 길에서 f (0 → 1) 자리에 몸을 놓는다 (쿼터니언 slerp · 관절 · 자리 선형 · 가운데에서 lift 만큼 들어 땅을 뚫지 않게) · 속도 0 */
    rightPlace(plan, f) {
      const q = sim.d.qpos, s = f * f * (3 - 2 * f); // 부드럽게 출발 · 멈춤
      let [a, b] = [plan.q0, plan.q1.slice()], dot = a.reduce((acc, v, i) => acc + v * b[i], 0);
      if (dot < 0) { b = b.map((v) => -v); dot = -dot; }
      const th = Math.acos(Math.min(1, dot)), sn = Math.sin(th);
      const k0 = sn < 1e-6 ? 1 - s : Math.sin((1 - s) * th) / sn, k1 = sn < 1e-6 ? s : Math.sin(s * th) / sn;
      const r = a.map((v, i) => k0 * v + k1 * b[i]), n = Math.hypot(...r);
      q[0] = plan.x0 + (plan.x1 - plan.x0) * s; q[1] = plan.y0 + (plan.y1 - plan.y0) * s;
      q[2] = plan.z0 + (plan.z1 - plan.z0) * s + plan.lift * Math.sin(Math.PI * s);
      for (let i = 0; i < 4; i++) q[3 + i] = r[i] / n;
      for (let i = 0; i < 12; i++) q[7 + i] = plan.j0[i] + (plan.j1[i] - plan.j0[i]) * s;
      sim.d.qvel.subarray(0, 18).fill(0);
      mj.mj_forward(sim.m, sim.d);
    },
    /** 몸통 위 방향과 월드 위 방향의 내적 (1 = 곧추섬) */
    upright() { return -sim.grav[2]; },
    dispose() { sim.dispose(); },
  };
}

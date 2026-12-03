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
import { ame2Joystick } from '../../mobile/sim/ame2-adapter.js';
import { MapSwitch, MAP_SWITCH_LIMITS_S } from './map-switch.mjs';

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
export function mapSource(mapId, mapsDir = process.env.FH_SIM_MAPS_DIR) {
  if (!/^[a-z0-9-]+$/.test(mapId)) throw new Error(`목록에 없는 지도: ${mapId}`);
  let from;
  if (JSON.parse(read('maps.json')).some((m) => m.id === mapId)) from = (rel) => read(`assets/${mapId}/${rel}`);
  else if (mapsDir && existsSync(join(mapsDir, 'maps.json'))
      && JSON.parse(readFileSync(join(mapsDir, 'maps.json'))).some((m) => m.id === mapId)) {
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

/** 출발점 (x, y) 바로 아래 세계 모형의 실제 바닥면 z: 월드만 담은 모형에서 정적 접촉면에 mj_ray 를 위에서 아래로 쏜다.
 *  from = 쏘기 시작 높이 (null 이면 월드 맨 위, 위에서 처음 닿는 면 = 그 자리의 가장 높은 바닥). 못 맞으면 null.
 *  층마다 floor_z 를 따로 맞추지 않아도 쉼판 (7 m) · 땅 (0 m) 출발이 각자 제 바닥에 선다. */
export function floorUnder(mj, x, y, from = null) {
  const m = mj.MjModel.from_xml_path('/go2/world.xml'), d = new mj.MjData(m);
  const hit = new mj.IntBuffer(1), normal = new mj.DoubleBuffer(3);
  try {
    mj.mj_forward(m, d);
    let top = from;
    for (let g = 0; g < m.ngeom; g++) {
      if (!(m.geom_contype[g] || m.geom_conaffinity[g])) m.geom_group[g] = 5;   // 보기 전용 · 라이다 전용 제외
      else if (from === null) top = Math.max(top ?? 1, d.geom_xpos[3 * g + 2] + m.geom_rbound[g] + 1);
    }
    const distance = mj.mj_ray(m, d, [x, y, top], [0, 0, -1], [1, 1, 1, 1, 1, 0], true, -1, hit, normal);
    return distance >= 0 && Number.isFinite(distance) ? top - distance : null;
  } finally { hit.delete(); normal.delete(); d.delete(); m.delete(); }
}

export async function loadWorld({ simSrc, mapId, seed = 0, policyDir = process.env.FH_SIM_POLICY_DIR ?? simSrc,
  startMap = process.env.FH_SIM_START_MAP ?? 'off', ortNode = process.env.FH_SIM_ORT_NODE, spawnXyYaw = null,
  spawnFloorZ = null, resolveSpawnFloor = false, floorRay = null, onMapSwitch = null, policy: kind = 'start', ame2Model = ame2ModelPath() }) {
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
  const mapFile = mapSource(mapId);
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
  mj.FS.writeFile('/go2/scene.xml', '<mujoco><include file="go2.xml"/><include file="world.xml"/></mujoco>');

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
  // floorRay: 'top' = 출발점 아래 가장 높은 바닥, 숫자 = 그 높이 아래 처음 바닥 (넘겨받은 로봇: 끊긴 몸 높이 위에서)
  const rayFloor = floorRay === null ? null : floorUnder(mj, sx, sy, floorRay === 'top' ? null : floorRay);
  if (floorRay !== null && rayFloor === null) throw new Error(`출발점 (${sx}, ${sy}) 아래 바닥이 없음`);
  const spawn = [sx + (r() - 0.5) * 0.02, sy + (r() - 0.5) * 0.02, syaw + (r() - 0.5) * 0.04];
  sim = createSim(mj, '/go2/scene.xml', ISAAC_LIKE, policy,
    { floorZ: rayFloor ?? spawnFloorZ ?? map.floor_z, spawn, resolveSpawnFloor }, adapter.id,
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

  return {
    mj, sim, map, spawn, mapEvents, spawnFloor: rayFloor ?? spawnFloorZ ?? map.floor_z,
    command, kind,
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
    /** 몸통 위 방향과 월드 위 방향의 내적 (1 = 곧추섬) */
    upright() { return -sim.grav[2]; },
    dispose() { sim.dispose(); },
  };
}

import { appendFileSync } from 'node:fs';
// MuJoCo 물리 자식: 파이썬 에이전트 (foothold_agent.mujoco_bridge) 가 띄우고 stdin/stdout 한 줄 JSON 으로만 말한다.
// 계약은 README.md. 안전 판단 (조종권 · 잠금 · 재개 허가) 은 파이썬 쪽 정본 (link/session.py · safety/core.py) 이 하고,
// 여기서는 Gazebo /v2_live/{cmd_vel,stop,resume,state} 와 같은 뜻만 지킨다:
//   STOP 상태에서는 cmd 를 버리고 0, 잘못된 줄은 STOP, cmd 가 끊기면 0, 부모가 사라지면 끝.
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { POLICY_DT } from '../../mobile/sim/sim.js';
import { carryBody, loadWorld } from './world.mjs';
import { AMBIENT_C, HEAT_GUARD, createVitals, individualThermal, sdkOrder } from './vitals.mjs';
import { FALL_UPRIGHT, LIE_MJ, createPosture, isStockAction, reportedCmd, wirePosture } from './posture.mjs';
import { createRate } from './rate.mjs';
import { createPeers } from './peers.mjs';

const { values: a } = parseArgs({ options: {
  map: { type: 'string', default: 'collapsed-house-v2' }, seed: { type: 'string', default: '0' },
  spawn: { type: 'string' }, // 'x,y,yaw' (월드 m · rad). 없으면 지도 기본 출발 자리
  'battery-start': { type: 'string', default: '100' }, // 시작 SoC % (배터리는 vitals.mjs 가 토크 · 속도로 줄인다)
  'ambient-c': { type: 'string' }, // 관절 모터 주변 온도 °C. 주면 이 값, 없으면 개체 값 (아래)
  'robot-id': { type: 'string' }, // 개체 열 계수 열쇠. 없으면 seed
  'vitals-spread': { type: 'string', default: 'on' }, // off: 개체 차이 없이 주변 25 °C · 발열 배율 1
  'weak-joint': { type: 'string' }, // 시연용 약한 관절 (vitals.mjs WEAK): warn · caution. 없으면 없음 (simmgr 가 고른 로봇만 받는다)
  // 같은 몸 다시 띄우기 (11/29): 서버가 마지막으로 받은 관절 온도 SDK 순서 12 개 ('' = 모름) 와 그 뒤 꺼져 있던 초.
  'joint-temp-start': { type: 'string' }, 'rest-s': { type: 'string', default: '0' },
  'time-scale': { type: 'string', default: '1' }, // 데모 압축 시계: 배터리만 이 배 (vitals.mjs timeScale, 1~120)
} });
const seed = Number(a.seed), socStart = Number(a['battery-start']), spreadOn = a['vitals-spread'] === 'on', restS = Number(a['rest-s']);
if (!Number.isInteger(seed) || !(socStart >= 0 && socStart <= 100) || !['on', 'off'].includes(a['vitals-spread'])) throw new Error('--seed 정수 · --battery-start 0~100 · --vitals-spread on|off');
// 로봇마다 다른 주변 온도 · 발열 배율 (vitals.mjs SPREAD, 같은 robot id 면 재기동해도 같음). 명시한 --ambient-c 가 이긴다.
const unit = spreadOn ? individualThermal(a['robot-id'] || `seed:${seed}`) : { ambientC: AMBIENT_C, heatScale: 1 };
const ambientC = a['ambient-c'] === undefined ? unit.ambientC : Number(a['ambient-c']), heatScale = unit.heatScale;
if (!(ambientC > -40 && ambientC < 80)) throw new Error('--ambient-c (-40, 80)');
const weak = a['weak-joint'] ?? null;
if (!(weak === null || weak === 'warn' || weak === 'caution')) throw new Error('--weak-joint warn|caution');
const jointStartC = a['joint-temp-start'] === undefined ? null
  : a['joint-temp-start'].split(',').map((v) => (v.trim() === '' ? null : Number(v))); // 모양 검사는 createVitals

const SCHEMA = 'v2_live/state/1', STATE_S = 0.05, CMD_TTL_S = 0.5, Z = [0, 0, 0];
const LIMIT = [1.5, 1.0, 2.0]; // |vx| m/s · |vy| m/s · |wz| rad/s 밖이면 잘못된 줄
const spawnXyYaw = a.spawn === undefined ? null : a.spawn.split(',').map(Number);
if (spawnXyYaw && (spawnXyYaw.length !== 3 || !spawnXyYaw.every(Number.isFinite))) throw new Error('--spawn x,y,yaw');
// 같은 세계 다른 로봇 (peers.mjs): simmgr 가 세계별 폴더 · 자기 id · 몸 수를 넘길 때만. 없으면 예전과 같다
const peerBodies = process.env.FH_SIM_PEERS_DIR ? Number(process.env.FH_SIM_PEER_BODIES ?? '0') : 0;
if (!(Number.isInteger(peerBodies) && peerBodies >= 0)) throw new Error('FH_SIM_PEER_BODIES 는 0 이상 정수');
// FH_SIM_START_MAP=auto 의 지도 켬/끔은 stderr 한 줄씩 (state 줄 계약은 그대로)
const base = { simSrc: process.env.FH_SIM_SRC, mapId: a.map, seed, spawnXyYaw, peerBodies,
  onMapSwitch: (e) => process.stderr.write(JSON.stringify({ event: 'map_switch', ...e }) + '\n') };
let world = await loadWorld(base);
let sim = world.sim;
// 걷기 정책 (부모 mujoco_bridge/gait.py 의 'gait' 줄): start · ame2 (ame2-m30001). 같은 지도의 정책별 월드를 하나씩 두고,
// 바꿀 때는 서 있는 몸을 그대로 옮긴다 (world.mjs carryBody). 처음 고를 때만 불러온다 (그동안 걷기는 이전 정책 그대로).
const worlds = { start: world };
// 상태 줄 policy (지금 걷는 정책) · policy_ack (마지막으로 읽은 gait 줄 seq) · policy_failed (그 줄의 정책을 불러오지 못함)
// · policy_wait (loading: 불러오는 중 · posture: 서거나 엎드려 멈출 때까지). 부모 SimGait 는 ack 가 자기 seq 에 닿은 줄로만 끝을 정한다.
let walkingPolicy = 'start', wantPolicy = 'start', loadingPolicy = null, policyAck = null, policyFailed = null;
// 배터리 · 관절 온도: 물리 한 걸음마다 MuJoCo 가 낸 관절 힘 (qfrc_actuator, 자유관절 6 칸 뒤 12 관절) 과 속도 (qvel) 를 적분.
// 리셋 (출발 자리로) 해도 배터리 · 온도는 이어진다 (같은 몸).
const vitals = createVitals({ socStart, ambientC, heatScale, jointStartC, restS, weak, timeScale: Number(a['time-scale']) });
const physDt = sim.m.opt.timestep;
// 자세 (엎드리기 · 일어서기, posture.mjs). 서 있지 않으면 정책을 돌리지 않고 이동 명령은 0 (실기 엎드림과 같은 뜻).
// 엎드려 힘을 뺀 동안 (LYING) 은 배터리 대기 전력도 실측 엎드림 값 (vitals.mjs restingW).
let posture = null;
const addVitals = () => vitals.add(Array.from(sim.d.qfrc_actuator.subarray(6, 18)), Array.from(sim.d.qvel.subarray(6, 18)), physDt,
  posture?.state === 'LYING');
const wire = (w) => { const step = w.sim.physStep; w.sim.physStep = () => { step(); addVitals(); }; };
wire(world);
posture = createPosture(world.mj, sim, { onPhys: addVitals });
const POSTURE_ACTIONS = ['stand_down', 'stand_up', 'halt'];
let resetPending = false, episode = 0, stopRequested = true, resetting = false, cmd = Z, cmdAt = -Infinity, simBase = 0, lastApplied = Z;
let lastStateT = -Infinity;
// 찍은 목표 (AME-2, 부모 mujoco_bridge/goal.py): 부모가 정책 걸음마다 보낸다. 살아 있는 0 아닌 cmd (Core · 잠금 · TTL 을 지난 운반 값)
// 가 같이 있을 때만 정책 입력을 ame2WorldGoal 로 바꾼다. STOP · 리셋 · 지움 · CMD_TTL_S 넘게 안 옴이면 쓰지 않는다.
let goal = null, goalAt = -Infinity;
const validGoal = (m) => [m.x, m.y, m.yaw].every((v) => typeof v === 'number' && Number.isFinite(v)) && Math.abs(m.x) <= 1e4 && Math.abs(m.y) <= 1e4 && Math.abs(m.yaw) <= 2 * Math.PI;

const now = () => performance.now() / 1000;
const policyRate = createRate(); // D6: 실제로 끝난 정책 걸음 (벽시계) 만 센다
const warn = (code, detail) => process.stderr.write(JSON.stringify({ error: code, ...(detail ? { detail } : {}) }) + '\n');
const stop = () => { stopRequested = true; cmd = Z; goal = null; sim.cmd = world.command(Z); posture.cancelAction('STOPPED'); };
// 빈 배터리 · 충전 중 (S16, vitals.mjs CHARGER): 움직이지 않는다. 이동 명령 0 · 서 있으면 엎드리기 · 일어서기 받지 않음.
// 실기 Go2 X 도 켠 채 충전되지 않고 (배터리를 빼서 충전), 다 쓰면 꺼진다. 실행 거절 (BATTERY_EMPTY · BATTERY_CHARGING) 은 부모.
// 과열 보호 (vitals.mjs HEAT_GUARD, 팀장 12/06 15:52): 가장 뜨거운 관절이 sitC 에 닿으면 배터리 없음과 같은 길로 스스로 엎드려
// 힘을 빼고 (poweredDown), standC 아래로 식으면 STOP 이 아닐 때 스스로 다시 선다. 넘겨받기 · 쉬는 칸은 서버 (shift.py OVERHEAT).
let heatDown = false;
const powerless = () => vitals.charging() || vitals.empty() || heatDown;
// 충전 끝 시각 (벽시계 초): on 줄의 for_s (서버 칸 끝까지). 놓친 off 줄이 충전을 늘리지 않게 스스로 끈다.
// poweredDown: 배터리 때문에 스스로 엎드렸음. 충전이 끝나고 STOP 이 아니면 스스로 다시 선다 (다음 임무가 바로 돌게).
// STOP (stop_requested) 동안은 엎드린 채 기다린다. 사람이 자세 줄을 보내면 그 뜻이 이긴다 (poweredDown 지움).
// autoRising: 그 스스로 일어서기가 진행 중. STOP 줄이 오면 그 자리에서 붙잡는다 (halt). 사람이 보낸 자세 줄의 STOP 동작
// (자세를 받으며 부모가 잠그는 STOP 은 자세를 멈추지 않음) 은 그대로 (Codex P1, d80b7259).
// chargeAck: seq of the last charge line read (state charge_ack). The parent's charge gate waits for it (Codex P2, 8a8dbf93).
let chargeUntil = -Infinity, poweredDown = false, autoRising = false, chargeAck = null;
// 정책 월드마다 mocap 몸이 따로라 정책을 바꿀 때 새 월드로 다시 묶는다 (switchPolicy)
const makePeers = (w) => createPeers({ mj: w.mj, sim: w.sim, dir: process.env.FH_SIM_PEERS_DIR, self: process.env.FH_SIM_PEER_ID, bodies: peerBodies, warn });
let peers = makePeers(world);
const validCmd = (v) => Array.isArray(v) && v.length === 3 && v.every((x, i) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= LIMIT[i]);

// 현실 사건 모의 (서버 sim.event → 부모 mujoco_bridge node.event, fh_server/sim_events.py). 잘못된 값은 버린다 (STOP 아님).
//   BATTERY_DRAIN: 배터리를 value % 로 · OVERHEAT: 가장 뜨거운 관절을 value °C 까지 서서히 (HEAT_RAMP_CPS) · FALL: 몸통을 옆으로 FALL_ROLL_RAD 굴린 자세로
//   놓고 속도를 0 으로 (옆으로 밀려 쓰러진 순간). 속도만 더하면 (25 rad/s) 정책이 버텨 넘어지지 않았다 (12/03 잰 값 up 0.98).
//   넘어짐 판정 · 일어서기는 평소 길 (world.upright · posture) 그대로.
const FALL_ROLL_RAD = 1.75;
//   PUSH: 옆에서 사람 · 물건에 밀림 (넘어질 뻔한 회복, 팀장 12/07 00:45 「가만히 서 있는 관절 재현」). 몸통에 몸 옆 방향 속도 충격
//   PUSH_MPS 를 한 번 더한다. 자세는 놓지 않아 비틀거림 · 버팀 · 회복 (못 버티면 넘어짐) 이 정책과 물리로 일어난다.
//   12/07 01:01 격리 잰 값 (sim-empty, 0.4 m/s 걷는 중): 3.0 m/s → 2 초 안 옆 1.0 m 밀림 · 기울기 21° · 몸 높이 0.29→0.18 m · 0.8 초 회복.
const PUSH_MPS = Number(process.env.FH_SIM_PUSH_MPS) || 3.0;
//   OVERHEAT (12/07 mai · 팀장 「실제처럼」): 한 번에 value °C 로 놓지 않고 가장 뜨거운 관절이 HEAT_RAMP_CPS °C/s 로 몇십 초에 걸쳐
//   오른다 (경고 60 → 빨간 관절 → sitC 80 에서 Go2 X 와 같은 보호 엎드림). 닿거나 힘이 빠지면 (heatDown) 오름을 멈추고 식는 것은 열 모형.
const HEAT_RAMP_CPS = Number(process.env.FH_SIM_HEAT_RAMP_CPS) || 0.8;
//   OVERHEAT 값이 지금 가장 뜨거운 관절보다 낮으면 그 값까지 HEAT_COOL_CPS °C/s 로 식는다 (12/07 조정 02:00). 서버 sim_events 가 60 °C
//   대신 맡기가 시작된 로봇 (원래 실행을 넘겨줌) 에 보낸다: 임무 짐이 빠져 더 오르지 않고 식으며 충전 자리로 걸어가 길 위에 엎드리지
//   않는다. 대신 맡을 로봇이 없으면 보내지 않아 그대로 올라 80 °C 보호 엎드림. 그 아래는 열 모형 (tauS) 대로 천천히 식는다.
const HEAT_COOL_CPS = Number(process.env.FH_SIM_HEAT_COOL_CPS) || 0.1;
// 넘어짐 일으키기: 힘 빼고 엎드린 몸이 이만큼 곧추서 있지 않으면 (약 26°) 먼저 곧추 놓는다. 우리 선택 값 (SDK 값 아님)
// RIGHT_S: 곧추 놓기를 이 시뮬 초에 걸쳐 굴린다 (사건 클립 10 Hz 에 12 틀 · 틀마다 15° 안팎). 우리 선택 값
const RIGHT_UPRIGHT = 0.9, RIGHT_S = 1.2;
// 고정 시뮬 넘어짐 되돌리기 (조사 보고 ame2-why-1207 §6-1, 12/07): simmgr 가 FH_SIM_FIXED_ROBOTS 의 로봇에만
// FH_SIM_FIXED=1 을 준다 (무너진 집 K-18 · 장애물 경기장 K-10 처럼 대신 맡을 로봇이 없는 고정 시뮬). 켜져 있으면
//  - 걸으며 SAFE_UPRIGHT 위로 SAFE_HOLD_S 넘게 곧추 선 동안 SAFE_EVERY_S 마다 그 자리 (world.spot) 를 적어 두고 (SAFE_KEEP 개),
//  - 넘어져 힘을 빼고 엎드리면 그 자리에서가 아니라, 곧추섬이 깨지기 SAFE_BACK_S 전의 안전 자리로 옮기며 곧추 놓고 일어선다
//    (계단 · 학습 밖 지형 위에서 그 자리 일으키기는 곧바로 다시 넘어졌다). 임무 줄은 부모가 그대로 이어 보낸다 (episode 그대로).
//  - 걷기 밖 (반듯이 서기 · 옮기는 중) 에서 곧추섬 < FALL_UPRIGHT 가 FALL_RETURN_S 이어지면 넘어짐으로 보고 같은 길로.
//  STOP (앱 · 음성) · 리셋 · 전원 없음 동안은 하지 않는다 (엎드린 채 기다림, 넘어짐 일으키기와 같은 조건).
const FALL_RETURN = process.env.FH_SIM_FIXED === '1';
// 고정 시뮬 배터리 교체 (조정 12/07 07:56, 실기 Go2 X 는 켠 채 충전되지 않고 배터리를 빼서 바꾼다): 서버 충전 칸 (shift.FIXED_SWAP
// 5 분) 동안은 전원 없음으로 엎드려 있고, 서버가 칸 끝에 낸 off 줄 (done) 로 다 찬 배터리로 바뀐다. 근무조 시뮬은 충전 그대로.
// 앱 조종 (USER 조종권) 중에는 안전 자리 되돌리기를 하지 않고 근무조 시뮬처럼 그 자리에서 일으킨다 (Codex VERIFY-AME2-GAP 막음 1,
// 12/07 09:36). 'holder' 줄 { user } 은 에이전트 (mujoco_bridge.node.holder) 가 조종권이 바뀔 때마다 보낸다.
let userHeld = false;
const returnOK = () => FALL_RETURN && !userHeld;
// 교체가 끝났는지는 서버 예약기 한 곳이 정한다 (Codex VERIFY-AME2-C4 · C5): 모든 charge 줄이 서버의 마지막 완료 교체 칸
// (swapped, 일정 칸 UUID, scheduler.Scheduler.swaps_ended · DB 에서 줄지 않고 끝까지 간 칸만) 을 상태로 싣는다. 그 칸이 이 자식이 on 으로 받은 칸 (chargeSlot)
// 이고 아직 쓰지 않았으면 그때 다 찬 배터리 (같은 id 는 한 번). 다음 칸 on 에 실려 와도 앞 칸 완료를 먼저 쓴다.
// 그 칸의 on 을 받지 않은 새 자식 (재기동 뒤) 은 옛 완료로 100 % 를 만들지 않는다. 완료 없는 off (사람 조종 · 대신 맡기 ·
// 이른 중단) 와 자식 칸 끝 시계 (for_s 다 됨) 는 충전만 끈다. 자식은 머문 시간 · 끄는 시각을 재지 않는다.
const SWAP = FALL_RETURN;
let chargeSlot = null, swapApplied = null;
const swapDone = (id) => {
  if (SWAP && typeof id === 'string' && id === chargeSlot && id !== swapApplied) { swapApplied = id; vitals.swap(); }
};
// 고정 시뮬 미리 쉬기 (조정 12/07 09:05): 30 분 재생에서 경기장 계단 · 판 위를 이어 걸으면 관절이 80 °C 과열 보호에 닿아 엎드렸고
// 그 엎드림 중 계단 위에서 뒤집혔다. 고정 시뮬만 그 앞 REST_SIT_C 에서 같은 길 (힘 빼고 엎드려 식힘 · STOP 아니면 스스로 일어섬) 로
// 쉬고 REST_STAND_C 아래로 식으면 이어 걷는다. 열 모형 tauS 약 3000 s 로 72 → 60 °C 약 15 분 (55 °C 면 약 23 분). 실기 · 근무조
// 시뮬의 80 / 50 °C (HEAT_GUARD) 는 그대로.
const REST_SIT_C = FALL_RETURN ? 72 : HEAT_GUARD.sitC, REST_STAND_C = FALL_RETURN ? 60 : HEAT_GUARD.standC;
const SAFE_UPRIGHT = 0.9, SAFE_HOLD_S = 2, SAFE_EVERY_S = 1, SAFE_BACK_S = 3, SAFE_KEEP = 30, FALL_RETURN_S = 3;
// safeSpots: [{ t, x, y, heading, ground }] · safeFrom: 곧추 선 채 걷기 시작한 시뮬 초 · unsafeAt: 마지막으로 곧추섬이 깨진 시뮬 초
// returned: 방금 안전 자리로 옮겼음 (그 뒤 엎드림은 그 자리 일어서기로, 되풀이 옮기지 않음) · lowS: 걷기 밖 넘어짐 이어진 초
let safeSpots = [], safeFrom = null, unsafeAt = null, returned = false, lowS = 0;
const simNow = () => simBase + sim.t;
function noteSafe(walkingNow) {
  const t = simNow();
  if (!walkingNow || world.upright() < SAFE_UPRIGHT) { if (safeFrom !== null) unsafeAt = t; safeFrom = null; return; }
  safeFrom ??= t;
  if (t - safeFrom >= SAFE_HOLD_S && !(safeSpots.at(-1)?.t > t - SAFE_EVERY_S)) {
    safeSpots.push({ t, ...world.spot() });
    if (safeSpots.length > SAFE_KEEP) safeSpots.shift();
  }
}
const safeSpot = () => {
  const before = (unsafeAt ?? simNow()) - SAFE_BACK_S;
  return safeSpots.findLast((p) => p.t <= before) ?? safeSpots[0] ?? null;
};
// righting: 곧추 놓는 중 { plan (world.rightPlan), t }. STOP · 전원 없음 · 리셋이면 그 자리에서 그만두고 힘 뺀 채 떨어진다 (posture.settle)
let righting = null;
let heatRamp = null;
function simEvent(m) {
  if (m.kind === 'BATTERY_DRAIN' && Number.isFinite(m.value) && m.value >= 0 && m.value <= 100) vitals.drainTo(m.value);
  else if (m.kind === 'OVERHEAT' && Number.isFinite(m.value) && m.value >= 1 && m.value <= 150) heatRamp = Math.min(HEAT_GUARD.maxC, m.value);
  else if (m.kind === 'FALL') {
    const q = sim.d.qpos, [w, x, y, z] = [q[3], q[4], q[5], q[6]], c = Math.cos(FALL_ROLL_RAD / 2), s = Math.sin(FALL_ROLL_RAD / 2);
    q[3] = w * c - x * s; q[4] = x * c + w * s; q[5] = y * c + z * s; q[6] = z * c - y * s; // q ⊗ (몸통 x 축 굴림)
    sim.d.qvel.subarray(0, 6).fill(0);
  } else if (m.kind === 'PUSH') {
    // 몸 옆 (y) 축의 수평 방향으로 속도 충격. 방향 (왼 · 오른) 은 value 의 부호 (없으면 오른쪽 = -y)
    const q = sim.d.qpos, side = Number.isFinite(m.value) && m.value > 0 ? 1 : -1;
    const sx = 2 * (q[4] * q[5] - q[3] * q[6]), sy = 1 - 2 * (q[4] * q[4] + q[6] * q[6]), n = Math.hypot(sx, sy) || 1;
    sim.d.qvel[0] += side * PUSH_MPS * sx / n; sim.d.qvel[1] += side * PUSH_MPS * sy / n;
  } else warn('SIM_EVENT_IGNORED', JSON.stringify(m).slice(0, 120));
}

function onLine(line) {
  let m;
  try { m = JSON.parse(line); } catch { m = null; }
  const kind = m && typeof m === 'object' && !Array.isArray(m) ? m.t : undefined;
  if (kind === 'cmd' && validCmd(m.v)) {
    if (!stopRequested && !resetting && !posture.actionBusy) { cmd = m.v.slice(); cmdAt = now(); }
  } else if (kind === 'stop') {
    stop();
    // 붙잡힌 스스로 일어서기는 STOP 이 풀리면 그 자리에서 다시 한다 (poweredDown 다시 켬). 12/06 8830 무너진 집: 충전 칸 끝에
    // 일어서는 1~2 초 안에 걷기 칸 실행의 STOP 이 와서 반쯤 선 채 붙잡혔고, 다시 세우는 길이 없어 정책 미실행 · NAV_TIMEOUT 만 났다.
    if (autoRising) { autoRising = false; if (posture.halt()) poweredDown = true; }
  }
  else if (kind === 'charge' && m.on === false) {
    swapDone(m.swapped); // 서버가 기록한 완료 칸 (재연결 · 만료 뒤에도, 충전 중이 아니어도)
    vitals.setCharging(false); if (Number.isInteger(m.seq)) chargeAck = m.seq;
  }
  else if (kind === 'charge' && m.on === true && Number.isFinite(m.for_s) && m.for_s > 0) {
    swapDone(m.swapped); // 앞 칸 완료를 먼저
    if (typeof m.slot === 'string') chargeSlot = m.slot;
    chargeUntil = now() + m.for_s; vitals.setCharging(true); if (Number.isInteger(m.seq)) chargeAck = m.seq;
  }
  else if (kind === 'event') simEvent(m);
  else if (kind === 'holder' && typeof m.user === 'boolean') userHeld = m.user;
  else if (kind === 'goal' && m.clear === true) goal = null;
  else if (kind === 'goal' && validGoal(m)) { if (!stopRequested && !resetting) { goal = { x: m.x, y: m.y, yaw: m.yaw }; goalAt = now(); } }
  else if (kind === 'resume') { if (!resetting) { stopRequested = false; cmd = Z; cmdAt = -Infinity; } }
  else if (kind === 'action' && isStockAction(m.action) && typeof m.request_id === 'string'
           && m.request_id.length > 0 && m.request_id.length <= 128) {
    const refusal = stopRequested || resetting ? 'STOPPED' : powerless() ? 'BATTERY_UNAVAILABLE'
      : cmd.some((v) => v !== 0) && now() - cmdAt <= CMD_TTL_S ? 'MOVING' : null;
    if (posture.requestAction(m.request_id, m.action, refusal)) {
      cmd = Z; cmdAt = -Infinity; lastApplied = Z; autoRising = false;
    }
  } else if (kind === 'action.cancel' && typeof m.request_id === 'string') { posture.cancelAction('STOPPED', m.request_id); }
  else if (kind === 'posture' && POSTURE_ACTIONS.includes(m.action)) {
    // 지금 자세에서 할 수 없는 쪽은 아무것도 안 한다 (수락 판단은 부모). STOP 줄은 자세를 멈추지 않는다:
    // 부모는 자세를 받으며 STOP 으로 잠그고 (뒤따라 · 0.5 s 마다 다시) 보낸다. 자세를 끊는 것은 halt 줄 하나다.
    if (m.action === 'halt') { autoRising = false; if (!posture.actionBusy) posture.halt(); }
    // 받아들여진 자세만 자동 일어서기를 대신한다. 거절 (이미 일어서는 중 등) 이면 autoRising 그대로: 다음 STOP 이 멈춘다 (Codex P2, 8a8dbf93).
    else if (!resetting && !(m.action === 'stand_up' && powerless()) && posture.request(m.action)) { poweredDown = false; autoRising = false; }
  } else if (kind === 'gait' && (m.policy === 'start' || m.policy === 'ame2') && (m.seq === undefined || Number.isInteger(m.seq))) {
    wantPolicy = m.policy; policyFailed = null; if (m.seq !== undefined) policyAck = m.seq;
  }
  else if (kind === 'reset') {
    stop(); resetting = true; emit(); // reset_in_progress 를 한 번은 내보낸다
    resetPending = true; // 비동기 step 이 끝난 뒤 루프에서 되돌린다
  } else { stop(); warn('bad_line', String(line).slice(0, 80)); }
}

function emit() {
  const q = sim.d.qpos, up = world.upright(), ttlExpired = now() - cmdAt > CMD_TTL_S;
  const t = simBase + sim.t;
  // The bridge treats an unsafe gate at the previous physics stamp as a feedback fault.
  // Let a planned PD hold advance physics before reporting it. STOP and reset still report immediately.
  if (!stopRequested && !resetting && !posture.ready && t === lastStateT) return;
  lastStateT = t;
  // 물리에 넣는 명령 (posture.mjs reportedCmd): 받은 cmd · 이번 걸음이 짧은 누름을 되풀이했으면 그 값 · 아니면 0
  const applied = reportedCmd({ blocked: stopRequested || resetting || ttlExpired || powerless(), policy: posture.policy, replayed: posture.replayed, cmd, lastApplied });
  const s = {
    schema: SCHEMA, episode, sim_t: +t.toFixed(4), stop_requested: stopRequested, reset_in_progress: resetting, policy_running: posture.ready,
    // 자세: 계약 PostureState.state 와 같은 낱말 (posture.mjs wirePosture). 넘어졌으면 모름 · 앉아 유지는 SITTING.
    // 부모 SimPosture 는 SITTING · UNKNOWN 에서 엎드리기 · 일어서기를 WRONG_POSTURE 로 거절한다 (TRANSITIONING 은 붙잡힘으로 받는다).
    posture: wirePosture(posture.state, up),
    action_result: posture.actionResult,
    x: q[0], y: q[1], z: q[2], yaw: Math.atan2(2 * (q[3] * q[6] + q[4] * q[5]), 1 - 2 * (q[5] * q[5] + q[6] * q[6])),
    // 몸 방향 (지도 자세용) = 몸 옆 (y) 축의 수평 방향 (posture.mjs bodyOf 와 같은 식). yaw (ZYX) 는 roll · pitch 와 짝이라 그대로 두지만,
    // 몸이 수직을 넘으면 (하트 · 인사 뒷발 서기, pitch -1.8) π 뒤집혀 지도 자세 · 화면 몸이 반 바퀴 돌았다 (12/02 잼: 하트 동안 177°).
    heading: Math.atan2(-2 * (q[4] * q[5] - q[3] * q[6]), 1 - 2 * (q[4] * q[4] + q[6] * q[6])),
    vx: sim.linB[0], vy: sim.linB[1], wz: sim.angB[2], tilt_deg: Math.acos(Math.max(-1, Math.min(1, up))) * 180 / Math.PI,
    upright: up, base_height: world.baseHeight(), fallen: up < 0.5,
    body_still: Math.hypot(sim.linB[0], sim.linB[1]) < 0.05 && Math.abs(sim.angB[2]) < 0.05,
    cmd_applied: applied.slice(), cmd_age_s: Number.isFinite(cmdAt) ? +(now() - cmdAt).toFixed(3) : null, ttl_s: CMD_TTL_S, ttl_expired: ttlExpired,
    battery_soc: vitals.soc(), battery_minutes_left: vitals.minutesLeft(), battery_empty: vitals.empty(), battery_charging: vitals.charging(), charge_ack: chargeAck, heat_rest: FALL_RETURN && heatDown, joint_temp_c: vitals.jointTempsC().map((c) => +c.toFixed(2)),
    // 관절 각 rad, SDK 순서 (실기 LowState motor_state[i].q 와 같은 칸 · 같은 0 점). qpos 7~18 = 자유관절 7 칸 뒤 MJ_J 순서 (sim.js physStep 과 같음).
    // 1e-4 rad (0.006°) 로 줄여 보낸다: 그림에는 차이 없고 줄 길이만 준다.
    joint_q: sdkOrder(q.subarray(7, 19)).map((v) => +v.toFixed(4)),
    roll: Math.atan2(2 * (q[3] * q[4] + q[5] * q[6]), 1 - 2 * (q[4] * q[4] + q[5] * q[5])), // 몸 사원수 (w,x,y,z) 의 ZYX roll · pitch (rad), 실기 IMU rpy 와 같은 뜻
    pitch: Math.asin(Math.max(-1, Math.min(1, 2 * (q[3] * q[5] - q[6] * q[4])))),
    policy_hz: policyRate.hz(now()), // 걸음이 1 s 넘게 없으면 (엎드림 · 반듯이 서기) null
    policy: walkingPolicy, policy_ack: policyAck, policy_failed: policyFailed,
    policy_wait: wantPolicy === walkingPolicy ? null : worlds[wantPolicy] && swapBlocked() ? 'posture' : 'loading',
    source: 'mujoco', plugin_mode: 'REALTIME',
    // HiPAN 관측 재료 (에이전트 policy/hipan.py): START 관측 앞 45 칸 (마지막 정책 걸음 것) · 몸 틀 선속도. START 걸음일 때만
    ...(walkingPolicy === 'start' && sim.observation?.length >= 45
      ? { hipan: { obs45: Array.from(sim.observation.subarray(0, 45), (v) => +v.toFixed(5)), lin_b: Array.from(sim.linB, (v) => +v.toFixed(5)) } } : {}),
    ...(peers ? { peers_shown: peers.shown } : {}), // 지금 이 장면에 보이는 같은 세계 다른 로봇 수
  };
  process.stdout.write(JSON.stringify(s) + '\n');
}

createInterface({ input: process.stdin }).on('line', onLine).on('close', () => { stop(); clearInterval(loop); peers?.close(); for (const w of Object.values(worlds)) w.dispose(); process.exit(0); });
process.stdout.on('error', () => { stop(); process.exit(0); }); // 부모 쪽 파이프가 닫힘

// 벽시계를 따라 정책 주기 (50 Hz) 로 진행, 상태는 20 Hz. 밀리면 최대 0.2 s 만 따라잡는다.
// ONNX 정책 step 은 비동기라 한 번에 하나만 돈다 (busy). 명령은 매 step 직전에 다시 읽는다.
// 재기 전용 (FH_SIM_STEP_STATS 가 있을 때만): 정책 한 걸음 벽시계 시간, 1 s 마다 한 줄. 판단에는 쓰지 않는다.
const stats = process.env.FH_SIM_STEP_STATS ? (() => {
  let n = 0, over = 0, max = 0, sum = 0, at = now();
  return {
    add(ms) { n++; sum += ms; if (ms > 20) over++; if (ms > max) max = ms; },
    flush() {
      if (now() - at < 1 || !n) return;
      appendFileSync(process.env.FH_SIM_STEP_STATS, JSON.stringify({ wall_s: +now().toFixed(3), sim_t: +(simBase + sim.t).toFixed(3),
        steps: n, over_20ms: over, max_ms: +max.toFixed(2), mean_ms: +(sum / n).toFixed(2) }) + '\n');
      n = over = max = sum = 0; at = now();
    },
  };
})() : null;
// 걷기 정책 바꾸기: 가져올 월드가 없으면 뒤에서 불러오고, 있으면 서 있고 (자세 · 몸짓 · 리셋 중 아님) 몸이 그대로일 때 넘긴다.
// 불러오기 실패 (파일 없음 · sha 다름) 면 지금 정책 그대로 걷고 stderr 에 한 줄 · 상태 줄 policy_failed.
const swapBlocked = () => resetting || righting !== null || !(posture.state === 'STANDING' || posture.state === 'LYING') || posture.actionBusy;
function switchPolicy() {
  const next = worlds[wantPolicy];
  if (!next) {
    if (!loadingPolicy) {
      const kind = wantPolicy;
      loadingPolicy = loadWorld({ ...base, policy: kind }).then((w) => { wire(w); worlds[kind] = w; },
        (error) => {
          warn('policy_load_failed', `${kind}: ${String(error).slice(0, 100)}`);
          if (wantPolicy === kind) { wantPolicy = walkingPolicy; policyFailed = kind; }
        })
        .finally(() => { loadingPolicy = null; });
    }
    return;
  }
  // 서 있거나 엎드려 멈춘 몸만 (옮기는 중 · 몸짓 · 앉음 · 리셋 중이면 기다림). 엎드린 몸은 넘긴 뒤 새 자세도 엎드림으로
  const lying = posture.state === 'LYING';
  if (swapBlocked()) return;
  sim.cancelPolicyStep();
  carryBody(next.mj, sim, next.sim);
  simBase += sim.t - next.sim.t; // sim_t 는 이어진다
  world = next; sim = next.sim; walkingPolicy = wantPolicy;
  peers = makePeers(world);
  posture = createPosture(world.mj, sim, { onPhys: addVitals });
  if (lying) posture.lie(); // 옮기는 중 (TRANSITIONING) 없이 곧바로 엎드림 붙잡기: stand_up 을 바로 받는다
  sim.cmd = world.command(Z); lastApplied = Z;
  process.stderr.write(JSON.stringify({ event: 'policy', policy: walkingPolicy, model: world.policy.model }) + '\n');
}

const start = now(); let steps = 0, nextState = 0, busy = false;
emit();
const loop = setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    if (resetPending) { resetPending = false; simBase += sim.t; sim.reset(); posture.reset(); autoRising = poweredDown = returned = false; righting = null; lowS = 0; episode++; resetting = false; }
    if (wantPolicy !== walkingPolicy) switchPolicy();
    const due = Math.min(Math.floor((now() - start) / POLICY_DT), steps + 10);
    for (; steps < due; steps++) {
      if (vitals.charging() && now() >= chargeUntil) vitals.setCharging(false);
      if (heatRamp !== null) {
        const h = vitals.hottestC();
        if (heatDown || Math.abs(h - heatRamp) <= 0.01) heatRamp = null;
        else if (h < heatRamp) vitals.heatTo(Math.min(heatRamp, h + HEAT_RAMP_CPS * POLICY_DT));
        else {
          vitals.coolTo(Math.max(heatRamp, h - HEAT_COOL_CPS * POLICY_DT));
          if (vitals.hottestC() >= h) heatRamp = null;  // 주변 온도 아래로는 식지 않는다
        }
      }
      const hot = vitals.hottestC();
      if (!heatDown && hot >= REST_SIT_C) heatDown = true;
      else if (heatDown && hot < REST_STAND_C) heatDown = false;
      const off = powerless();
      if (off && !resetting) {
        const interrupted = posture.actionBusy;
        posture.cancelAction('BATTERY_UNAVAILABLE');
        if ((interrupted || posture.state === 'STANDING') && posture.request('stand_down')) poweredDown = true;
      }
      // 엎드림 · 붙잡힘 (STOP 으로 멈춘 일어서기) 둘 다 posture.request 가 받는다. 옮기는 중이면 거절이라 다음 걸음에 다시 본다.
      // 고정 시뮬: 전원 없음 (과열 · 교체) 동안 뒤집힌 몸은 그 자리 일어서기 대신 넘어짐 길 (안전 자리로 되돌려 세우기, 조정 09:05)
      if (returnOK() && !off && poweredDown && !stopRequested && !resetting && posture.state === 'LYING' && world.upright() < FALL_UPRIGHT) {
        poweredDown = false; posture.fallen(); process.stderr.write(JSON.stringify({ event: 'fall_powered' }) + '\n');
      }
      if (!off && poweredDown && !stopRequested && !resetting && posture.request('stand_up')) { poweredDown = false; autoRising = true; }
      // 넘어짐 일으키기 (posture.mjs FALL_*, 실기 lowlevel.py 의 RecoveryStand 자리): 넘어져 힘을 빼고 엎드림 (LYING) 이 되면
      // 기울어 있으면 그 자리에서 RIGHT_S 초에 걸쳐 곧추 굴려 놓고 (world.rightPlan · rightPlace) 다시 힘 뺀 채 내려앉히고,
      // 곧추 엎드렸으면 일어선다 (반듯이 서기 → 명령이 오면 정책). 일어서기는 autoRising 이라 STOP 이 오면 그 자리에서 붙잡고
      // (stop 줄 처리 · Codex 12/07 04:29 막음 1), 조종 시작 (resume) 뒤에 poweredDown 길로 마저 선다.
      // 전원 없음 (충전 · 빈 배터리 · 과열 보호) · STOP · 리셋 동안은 엎드린 채 기다린다 (힘을 뺐으니 관절은 식는다).
      if (returnOK() && !righting && !off && !stopRequested && !resetting && !posture.fell && !posture.actionBusy && !posture.policy) {
        lowS = world.upright() < FALL_UPRIGHT ? lowS + POLICY_DT : 0;
        if (lowS >= FALL_RETURN_S - 1e-9) { lowS = 0; posture.fallen(); process.stderr.write(JSON.stringify({ event: 'fall_idle' }) + '\n'); }
      } else lowS = 0;
      if (!righting && posture.fell && posture.state === 'LYING' && !off && !stopRequested && !resetting) {
        const back = returnOK() && !returned ? safeSpot() : null;
        if (back) {
          righting = { plan: world.rightPlan(LIE_MJ, back), t: 0, back };
          process.stderr.write(JSON.stringify({ event: 'fall_return', from: [+sim.d.qpos[0].toFixed(2), +sim.d.qpos[1].toFixed(2)],
            to: [+back.x.toFixed(2), +back.y.toFixed(2)], spot_age_s: +(simNow() - back.t).toFixed(1) }) + '\n');
        } else if (world.upright() < RIGHT_UPRIGHT) righting = { plan: world.rightPlan(LIE_MJ), t: 0 };
        else if (posture.standFromFall()) { returned = false; autoRising = true; process.stderr.write(JSON.stringify({ event: 'fall_stand' }) + '\n'); }
      }
      if (righting && (off || stopRequested || resetting || (righting.back && userHeld))) { righting = null; posture.settle(); }
      else if (righting) {
        righting.t += POLICY_DT;
        world.rightPlace(righting.plan, Math.min(1, righting.t / RIGHT_S));
        sim.cmd = world.command(Z); lastApplied = Z; sim.t += POLICY_DT; sim.hold(0);
        if (righting.t >= RIGHT_S - 1e-9) {
          if (righting.back) { returned = true; safeSpots = safeSpots.filter((p) => p.t <= righting.back.t); unsafeAt = null; } // 그 뒤 자리는 넘어진 길 위
          righting = null; posture.settle(); process.stderr.write(JSON.stringify({ event: 'fall_right' }) + '\n');
        }
        continue;
      }
      if (autoRising && posture.state === 'STANDING') autoRising = false;
      const live = !(off || stopRequested || resetting || now() - cmdAt > CMD_TTL_S), applied = live ? cmd : Z;
      // 서서 0 이 이어지면 반듯이 서기 · 0 이 아니면 걷기로. 넘겨받는 동안 눌린 짧은 누름은 넘겨받은 뒤 그만큼 걷는다
      const use = posture.command(applied, world.upright(), live);
      if (!posture.policy) { sim.cmd = world.command(Z); lastApplied = Z; posture.tick(); continue; } // 반듯이 서기 · 옮기는 중 · 엎드림
      sim.cmd = world.command(use); lastApplied = use; // AME-2 는 몸통 속도를 가까운 목표로 (world.mjs makeAme2Command)
      if (goal && world.goalCommand && live && use.some((v) => v !== 0) && now() - goalAt <= CMD_TTL_S) sim.cmd = world.goalCommand(goal);
      const t0 = performance.now();
      if (await sim.step() !== false) policyRate.add(now()); // 취소된 걸음 (엎드리기 · 리셋) 은 세지 않는다
      if (FALL_RETURN) noteSafe(posture.policy && posture.state === 'STANDING');
      if (stats) stats.add(performance.now() - t0);
    }
    if (stats) stats.flush();
    peers?.tick(); // 0.1 s 마다 자기 자세 쓰기 · 다른 로봇 몸 옮기기 (다음 물리 걸음에 반영)
    if (now() - start >= nextState) { nextState += STATE_S; emit(); }
  } catch (error) { warn('policy_failed', String(error).slice(0, 120)); process.exit(1); }
  finally { busy = false; }
}, 5);

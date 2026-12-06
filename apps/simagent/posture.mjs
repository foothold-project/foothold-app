// 시뮬 자세 (엎드리기 · 일어서기 · 반듯이 서기): 실기 Go2 StandDown · StandUp 과 같은 뜻을 MuJoCo 물리로 한다.
// 걸을 때만 정책 (START m15500) 이 관절 목표를 낸다. 그 밖에는 정책을 멈추고 관절 PD 목표를 SDK 자세로 옮긴다 (MOVE_PD):
//   엎드리기 → 엎드린 자세로 옮긴 뒤 관절 힘을 빼고 엎드려 둔다 (HOLD_PD)
//   일어서기 · 서서 이동 명령이 IDLE_S 동안 0 → 반듯한 서기 자세로 옮겨 붙잡는다 (팀장 11/29 03:44: 걷기 정책이 잡은 서기는
//     다리마다 관절이 달라 비뚤어 보인다. 실기 Go2 X 는 반듯이 선다). 상태는 STANDING 그대로
//   서 있는데 0 이 아닌 이동 명령 → 그 자리 관절을 붙잡고 관절이 멈추는 대로 (길어야 WALK_WAIT_S) 정책에 넘긴다 (그동안 적용 명령 0,
//     그 사이 눌린 짧은 누름은 넘긴 뒤 그만큼 걷는다)
// 엎드리는 중 · 엎드림 · 일어서는 중 · 붙잡힘은 이동 명령을 받지 않는다 (부모 쪽 Core 도 policy_running=false 를
// «정책 미실행» 으로 보고 cmd 를 0 으로 버린다. 실기 DriveSession._command_input 이 엎드림 중 입력을 0 으로 보는 것과 같은 결과).
// 수락 · 거절 (조종권 · 움직이는 중 · 지금 자세) 판단은 파이썬 쪽 (mujoco_bridge/posture.py) 이 한다.
//
// 근거:
//   [SDK] unitreerobotics/unitree_sdk2 example/go2/go2_stand_example.cpp (main 가지, 2026-11-29 확인):
//         _targetPos_1 = {0.0, 1.36, -2.65, 0.0, 1.36, -2.65, -0.2, 1.36, -2.65, 0.2, 1.36, -2.65} (엎드린 자세, SDK 순서 FR · FL · RR · RL),
//         _targetPos_2 = {0.0, 0.67, -1.3} × 4 (서기 자세), Kp = 60 · Kd = 5, dt = 0.002 · _duration_1 = _duration_2 = 500 (1.0 s 동안 목표로 옮김).
//   [정책] 걷기 시작 자세 = 정책 기본 자세 (start-demo-adapter.js defaults, sim.reset 과 같음).
import { POLICY_MODES } from '../../mobile/sim/policy-modes.js';
import { SDK_FROM_MJ } from './vitals.mjs';
import { STOCK_GRAV, STOCK_KEYFRAMES, STOCK_TAU } from './stock-keyframes.mjs';

export const LIE_SDK = [0, 1.36, -2.65, 0, 1.36, -2.65, -0.2, 1.36, -2.65, 0.2, 1.36, -2.65]; // [SDK] _targetPos_1
export const STAND_SDK = [0, 0.67, -1.3, 0, 0.67, -1.3, 0, 0.67, -1.3, 0, 0.67, -1.3];      // [SDK] _targetPos_2
export const MOVE_PD = { kp: 60, kd: 5 }; // [SDK] 옮기는 동안 · 서기 자세를 붙잡는 동안
export const MOVE_S = 1.0;                // [SDK] _duration_1 · _duration_2 × dt
// 엎드린 채 유지: 관절 강성 0 (힘 뺌) · 감쇠만 정책 kd (start-demo-adapter.js kd 0.5). 몸은 배로 바닥에 닿아 있다.
// [실측] 우리 Go2 X 도 엎드리면 모터 힘을 뺀 상태가 기록돼 있다 (vitals.mjs BATTERY.restingW, 9.0 W).
// 정책 kp 25 로 접은 목표를 붙잡으면 뒷다리 엉덩이 (±0.2 rad 목표) 가 바닥 접촉에 눌려 토크가 남아 (τ² 약 16)
// 2 분 동안 서 있을 때보다 뜨거워졌다 (11/29 시험). 힘을 빼도 다리는 접은 자세에서 0.2 rad 안에 머문다.
export const HOLD_PD = { kp: 0, kd: POLICY_MODES.start.action.kd };
// 멈춤 (halt, 부모가 STOP · 조종권 바뀜 · 끊김 · 시간 초과로 자세를 실패로 끝낼 때): 옮기던 자리의 관절 각을
// 옮길 때와 같은 PD (MOVE_PD) 로 붙잡는다. 상태는 TRANSITIONING (붙잡힘) 이고, 거기서 일어서기 · 엎드리기 둘 다 받는다
// (실기 sink._posture_start_allowed 가 관절 잠금 standing_locked 에서 둘 다 받는 것과 같은 뜻).
// 이름을 가까운 자세로 붙이지 않는다: 반쯤 접힌 몸은 서 있지도 엎드리지도 않았다.
// 반듯한 서기 → 걷기 (리뷰 0aee3633 중간: 키보드 = 조이스틱 = 실기처럼 누르면 곧 움직여야 한다): 이동 명령이 오면
// 그 자리 관절 각을 붙잡고 관절 속도 |dq| 가 WALK_DQ 아래가 되는 대로 (길어야 WALK_WAIT_S) 정책에 바로 넘긴다.
// 정책 기본 자세로 옮기지 않는다: 11/29 잼, Kp 60 으로 0.1~0.25 s 옮기면 넘겨받을 때 |dq| 0.7~1.0 rad/s 로 멈추지 못하고
// (Kp 120 · Kd 8 은 6 rad/s 로 떨림), 서기 자세에서 바로 넘기면 |dq| 0.17 · 기본 자세와 0.39 rad 차이로 넘어지지 않고 1 s 에 0.41 m 걷는다.
// 우리 제어 선택 (SDK 값 아님). 정책 기억은 넘길 때 지운다 (clearPolicyState).
export const WALK_DQ = 0.2, WALK_WAIT_S = 0.3;
// 서서 이동 명령이 이만큼 0 이면 반듯한 서기 자세로 (app-lx 11/29 03:45 제안 값, SDK 값 아님).
export const IDLE_S = 1.0;
// 반듯한 서기는 평평한 바닥에서만: 정책이 세운 몸이 이만큼 곧추서 있을 때 들어가고 (약 11°), 붙잡은 뒤 이보다 기울면
// (약 18°) 곧바로 정책에 돌려준다. 관절 각 고정 자세는 기울어진 바닥 · 잔해 위에서 균형을 잡지 못한다 (11/29 잔해 지도 시험: 32° 까지 기욺).
export const STILL_ENTER_UPRIGHT = 0.98, STILL_EXIT_UPRIGHT = 0.95;
// 붙잡는 동안 몸무게로 처지는 만큼 (Kp 60 만으로 허벅지 0.07 rad) 을 적분으로 지운다. 우리 제어 선택 (SDK 값 아님):
// 0.1 s 안팎에 처짐을 지우는 크기 · 관절마다 ±STILL_I_MAX N·m 로 막는다. 토크는 실제 물리 값 그대로 열 · 배터리에 들어간다.
export const STILL_KI = 100, STILL_I_MAX = 8;
// 넘어짐 (12/07 03:14 K-10 · K-18): 걷는 중 곧추섬 (몸 위 · 월드 위 내적) 이 FALL_UPRIGHT 아래로 FALL_HOLD_S 이어지면 정책을 멈추고
// 힘을 뺀다 (DAMP_PD, 주저앉으면 LYING). 실기 저수준 실행기 (apps/agent/foothold_agent/policy/lowlevel.py 4 단계 FALL_GRAV_Z · FALL_HOLD_S,
// 기울기 60° · 0.5 초) 와 같은 값. 없을 때는 넘어진 몸에서도 정책이 돌아 다리를 버둥이며 걷기의 약 16 배 τ² 를 냈고 (8830 03:02 ~ 03:15)
// 관절이 2 분에 10 °C 씩 올라 72 · 75 °C 가 됐다. 일으키기는 child.mjs (fell · settle · standFromFall).
export const FALL_UPRIGHT = 0.5, FALL_HOLD_S = 0.5;

/**
 * 상태 줄 cmd_applied: 받은 cmd (다음 물리 걸음을 기다리지 않는다, c92dde5a 와 같음) · 이번 걸음이 짧은 누름을 되풀이했으면 그 값.
 * 정책이 걷지 않거나 (넘기는 중 · 반듯이 서기 · 엎드림) blocked (STOP · 리셋 · 끊김) 이면 0.
 */
export function reportedCmd({ blocked, policy, replayed, cmd, lastApplied }) {
  return blocked || !policy ? [0, 0, 0] : (replayed ? lastApplied : cmd).slice();
}

const fromSdk = (sdk) => { const out = new Array(12); SDK_FROM_MJ.forEach((mj, i) => { out[mj] = sdk[i]; }); return out; };
export const LIE_MJ = fromSdk(LIE_SDK);
const STAND_MJ = fromSdk(STAND_SDK);
// 기록 동작 PD (우리 제어 선택, SDK 값 아님). 11/30: Kp 100 은 기록 토크를 더해도 기지개 숙임에서 뒤 다리가 0.09 rad 처져
// 숙임 pitch 0.20 (기록 0.29) 이었고, Kp 150 이면 0.23 · 관절 기록 대비 0.15 rad 안 (tests/posture-real-motion.test.mjs).
const ACTION_PD = { kp: 150, kd: 3 };
const ACTION_BLEND_S = 0.35;
const ACTION_RETURN_S = 0.45;
// 기록 동작은 실기 순정 동작이 그 자리에서 낸 토크 (STOCK_TAU) 의 이만큼을 PD 위에 더한다. START 실행기 (runner.cpp
// move_tau_scale 0.5 · Kp 60) 와 같은 뜻. 11/30 잰 값: PD 만이면 기지개 숙임에서 뒤 허벅지가 0.2 rad 처져 몸이 기록보다 7 cm 낮고
// 숙임 pitch 가 0.17 (기록 0.29) 이었다 (tests/posture-real-motion.test.mjs).
export const ACTION_TAU_SCALE = 0.5;
// 힘 빼기 (Damp, 팀장 11/30 13:40): 관절 위치 강성 0 · 감쇠만. [실행기] runner_cpp/src/runner.cpp Runner::damp 의 send(q, 0, 3).
// 순정 펌웨어 Damp 의 감쇠 값은 재지 않았다. 몸이 주저앉아 관절이 멈추면 (|dq| < WALK_DQ, DAMP_MIN_S 뒤 · 길어야 DAMP_MAX_S) LYING.
export const DAMP_PD = { kp: 0, kd: 3 };
const DAMP_MIN_S = 0.5, DAMP_MAX_S = 3;
const POSE_ACTION = { StandDown: 'stand_down', StandUp: 'stand_up' };
// 앉기 · 앉은 자세에서 일어서기 (실기 Go2 X 순정 기록 moves_dog_sit.hpp dog_sit_down · dog_rise, 실행기 runner.cpp 와 같은 뜻):
// Sit 은 앉는 기록 끝 자세를 붙잡고 앉아 있다 (SITTING). RiseSit 은 앉아 있을 때만 일어서는 기록을 돌고 선다.
// 앉아 있는 동안 이동 명령 · 다른 동작 · 엎드리기 · 일어서기는 받지 않는다 (runner.cpp: 앉음 중 L2+A 무시 · 동작은 정책 중에만,
// go2_direct actions.reason: 앉음 중 RiseSit 밖은 STANDING_REQUIRED). 기록 Sit 은 앉기 · 쉼 · 일어서기가 이어져 있어 가장 긴 쉼에서 자른다.
const SIT_ROWS = STOCK_KEYFRAMES.Sit;
const SIT_CUT = SIT_ROWS.reduce((best, r, i) => (i > 0 && r[0] - SIT_ROWS[i - 1][0] > SIT_ROWS[best][0] - SIT_ROWS[best - 1][0] ? i : best), 1);
const GESTURE_ROWS = {
  ...STOCK_KEYFRAMES,
  Sit: SIT_ROWS.slice(0, SIT_CUT),
  RiseSit: SIT_ROWS.slice(SIT_CUT).map(([t, ...q]) => [t - SIT_ROWS[SIT_CUT][0], ...q]),
};
const GESTURE_TAU = { ...STOCK_TAU, Sit: STOCK_TAU.Sit.slice(0, SIT_CUT), RiseSit: STOCK_TAU.Sit.slice(SIT_CUT) };
const ZERO = new Array(12).fill(0);
// 기록에 묶어 재생 (하트 · 인사, 팀장 11/30 16:10 「로봇 뷰는 실제 로봇 움직임과 같아야 한다」): 실기는 이 두 동작에서 뒷발로 선다
// (pitch -1.34 · -1.36). 이 모델은 같은 관절 기록 · 실측 토크로 물리를 돌리면 뒷발로 서지 못하고 넘어진다 (11/30 측정,
// K08-MOTION-1130.md 8 절). 그래서 동작 동안 물리를 돌리지 않고 관절 12 개와 몸 기울기 (STOCK_GRAV, 같은 기록의 IMU grav)
// 를 기록대로 놓고 mj_forward 만 한다. 방향 (yaw) 은 기록에 없어 시작 때 방향 그대로, 몸 자리는 뒷발 두 개의 가운데가
// 시작 때 자리에 머물도록 옮긴다 (뒷발로 서는 동작이라 뒷발이 바닥에 붙어 있다. 우리 선택, 기록 값 아님).
// 관절 힘 (ctrl) 은 기록 실측 토크 그대로 넣어 배터리 · 온도 적분이 실기 값을 쓴다. 기록 끝 행 (네 발로 선 자세) 에서
// 물리로 돌아와 반듯한 서기로 옮긴다. STOP 이면 그 걸음에 재생을 끊고 다른 동작과 같이 그 자리 관절을 물리로 붙잡는다.
const BOUND = new Set(Object.keys(STOCK_GRAV));
// 몸 자세 = Rz(방향) · Rx(옆 기울기) · Ry(앞뒤 기울기). 몸 좌표 중력 g = (sin p · cos r, -sin r, -cos p · cos r) 이라
// r = asin(-gy), p = atan2(gx, -gz) 로 기록에서 한 가지로 정해진다. 하트 · 인사 기록은 몸이 수직을 넘어 뒤로 기운다
// (gz 최대 +0.23, p 약 -1.80). ZYX roll · pitch 로 풀면 이 자세가 roll π 쪽으로 넘어가 몸이 뒤집혀 그려지고 사이 값이 돈다.
const tiltOf = ([gx, gy, gz]) => ({ roll: Math.asin(Math.max(-1, Math.min(1, -gy))), pitch: Math.atan2(gx, -gz) });
const mul = ([aw, ax, ay, az], [bw, bx, by, bz]) => [aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw];
const quatOf = (yaw, pitch, roll) => mul(mul([Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)], [Math.cos(roll / 2), Math.sin(roll / 2), 0, 0]),
  [Math.cos(pitch / 2), 0, Math.sin(pitch / 2), 0]);
// 지금 몸의 같은 세 각. 방향 = 몸 y 축 (Rz · Rx 만 받는다) 의 수평 방향
const bodyOf = ([w, x, y, z], grav) => ({ ...tiltOf(grav), yaw: Math.atan2(-2 * (x * y - w * z), 1 - 2 * (x * x + z * z)) });

export function isStockAction(name) {
  return typeof name === 'string' && (name === 'Damp' || Object.hasOwn(POSE_ACTION, name) || Object.hasOwn(GESTURE_ROWS, name));
}

/** 계약 PostureState.state 로 알릴 낱말. 넘어졌으면 (곧추섬 0.5 아래) 모름 (실기 feedback._posture 도 기울면 UNKNOWN).
 *  앉아 유지는 SITTING: 화면 · 서버가 이 값으로 «앉은 자세에서 일어서기» (RiseSit) 만 연다. */
export function wirePosture(state, upright) {
  return upright < 0.5 ? 'UNKNOWN' : state;
}

/**
 * sim = mobile/sim/sim.js createSim 결과 (START 정책). onPhys() 는 물리 한 걸음 뒤마다 (배터리 · 온도 적분).
 * 상태: STANDING (걷기 정책 · 반듯이 서기 · 그 사이 옮기기) · TRANSITIONING (엎드리기 · 일어서기 · 붙잡힘) · LYING (엎드려 유지)
 * · SITTING (Sit 뒤 앉아 유지. child.mjs 가 계약 PostureState 'SITTING' 으로 알린다 · wirePosture).
 */
export function createPosture(mj, sim, { onPhys = () => {} } = {}) {
  const mode = POLICY_MODES.start, { decimation, physicsDt, policyDt } = mode.timing;
  // walking: 정책이 관절을 낸다 (STANDING 안에서만) · job: { then: 'LYING'|'STILL'|'POLICY', from, goal, settle, t }
  // still: 반듯한 서기 자세를 붙잡음 · held: halt 로 붙잡은 관절 각 · quiet: 걸으며 이동 명령 0 이 이어진 시뮬 초
  // tap: 반듯한 서기에서 걷기로 옮기는 동안 눌린 이동 명령 { v: 마지막 값, s: 눌린 초 }. 넘겨받은 뒤 손이 떨어졌으면 그만큼 정책에 준다
  let state = 'STANDING', walking = true, job = null, still = false, held = null, quiet = 0, tap = null, replayed = false;
  // fallT: 걸으며 넘어진 채 흐른 시뮬 초 · fell: 넘어져 힘을 뺐고 아직 일으키지 않음 (child.mjs 가 일으킨다)
  let fallT = 0, fell = false;
  let action = null, actionResult = null;
  // sitting: 앉기 마지막 틀 { target, tau } (SITTING 동안 ACTION_PD + 기록 토크로 붙잡음) · sitWasWalking: 앉기 전 걷기 정책이 돌았음 (일어선 뒤 같은 데로)
  let sitting = null, sitWasWalking = false;
  // damping: 힘 뺀 뒤 흐른 초 (주저앉는 중). null 이면 힘 빼기 아님
  let damping = null;
  const integral = new Float64Array(12);
  let rearFeet = null; // 뒷발 geom 번호: 기록에 묶는 동작을 처음 할 때 찾는다
  const rearMid = () => {
    rearFeet ??= ['RL', 'RR'].map((n) => mj.mj_name2id(sim.m, mj.mjtObj.mjOBJ_GEOM.value, n));
    return [0, 1, 2].map((k) => (sim.d.geom_xpos[rearFeet[0] * 3 + k] + sim.d.geom_xpos[rearFeet[1] * 3 + k]) / 2);
  };
  const q = () => Array.from(sim.d.qpos.subarray(7, 19));
  const calm = () => Math.max(...Array.from(sim.d.qvel.subarray(6, 18), Math.abs)) < WALK_DQ;
  // 정책에 넘긴다: 정책 기억 · 이전 행동 · 목표를 기본 자세로 지우고 걷기
  const handOver = () => { job = null; still = false; held = null; integral.fill(0); sim.clearPolicyState(); state = 'STANDING'; walking = true; quiet = 0; };
  const pausePolicy = () => {
    if (walking) sim.cancelPolicyStep(); // 돌던 추론 결과는 버린다
    walking = false; still = false; held = null; integral.fill(0);
  };
  const start = (goal, then, settle = 0, dur = MOVE_S) => {
    pausePolicy();
    job = { then, from: q(), goal, settle, dur, t: 0 };
  };
  const report = (request_id, name, status, code) => {
    actionResult = { request_id, action: name, status, code };
  };
  const finishAction = (status, code) => {
    report(action.id, action.name, status, code);
    action = null;
  };

  function startGesture(id, name) {
    const wasWalking = name === 'RiseSit' ? sitWasWalking : walking;
    const tau = GESTURE_TAU[name], grav = STOCK_GRAV[name];
    const now = bodyOf(Array.from(sim.d.qpos.subarray(3, 7)), sim.grav);
    const frames = [{ at: 0, target: q(), tau: ZERO, body: now }, ...GESTURE_ROWS[name].map(([t, ...target], r) =>
      ({ at: t + ACTION_BLEND_S, target: sim.I2M.map((i) => target[i]), tau: tau ? sim.I2M.map((i) => tau[r][i] * ACTION_TAU_SCALE) : ZERO,
        ...(grav ? { body: tiltOf(grav[r]), measured: sim.I2M.map((i) => tau[r][i]) } : {}) }))];
    // 기록에 묶는 동작: 마지막 기록 행까지 재생 · 시작 방향 · 뒷발 가운데 자리
    const bound = BOUND.has(name) ? { until: frames.at(-1).at, yaw: now.yaw, anchor: rearMid() } : null;
    if (name !== 'Sit') frames.push({ at: frames.at(-1).at + ACTION_RETURN_S, target: STAND_MJ, tau: ZERO });
    pausePolicy();
    sitting = null;
    job = null;
    state = 'TRANSITIONING';
    action = { id, name, frames, t: 0, index: 0, wasWalking, bound };
  }

  // 기록에 묶은 한 걸음 (물리 없음): 관절 · 몸 기울기를 기록 행 사이에서 놓고, 뒷발 가운데를 시작 자리에 맞추고, 속도는 앞 걸음과의 차
  function boundStep(from, goal, frac) {
    const { m, d } = sim, qp = d.qpos, v = d.qvel, prev = Array.from(qp.subarray(0, 7)), prevQ = q();
    const lerp = (a, b) => a + (b - a) * frac;
    for (let i = 0; i < 12; i++) qp[7 + i] = lerp(from.target[i], goal.target[i]);
    const quat = quatOf(action.bound.yaw, lerp(from.body.pitch, goal.body.pitch), lerp(from.body.roll, goal.body.roll));
    for (let k = 0; k < 4; k++) qp[3 + k] = quat[k];
    mj.mj_forward(m, d);
    const mid = rearMid();
    for (let k = 0; k < 3; k++) qp[k] += action.bound.anchor[k] - mid[k];
    for (let k = 0; k < 3; k++) v[k] = (qp[k] - prev[k]) / physicsDt;
    // 몸 각속도 (몸통 좌표, 자유관절 qvel 3~5) = 2 · (앞 사원수⁻¹ · 새 사원수) 의 벡터 칸 / dt
    const [aw, ax, ay, az] = prev.slice(3, 7), [bw, bx, by, bz] = quat;
    const dw = aw * bw + ax * bx + ay * by + az * bz, s = dw < 0 ? -2 : 2;
    v[3] = s * (aw * bx - ax * bw - ay * bz + az * by) / physicsDt;
    v[4] = s * (aw * by + ax * bz - ay * bw - az * bx) / physicsDt;
    v[5] = s * (aw * bz - ax * by + ay * bx - az * bw) / physicsDt;
    for (let i = 0; i < 12; i++) {
      v[6 + i] = (qp[7 + i] - prevQ[i]) / physicsDt;
      d.ctrl[i] = from.measured && goal.measured ? lerp(from.measured[i], goal.measured[i]) : goal.measured ? goal.measured[i] * frac : 0;
    }
    mj.mj_forward(m, d);
    onPhys();
  }

  function gestureStep() {
    const { frames } = action;
    action.t += physicsDt;
    while (action.index + 2 < frames.length && action.t >= frames[action.index + 1].at) action.index++;
    const from = frames[action.index], goal = frames[action.index + 1];
    const frac = Math.min(1, (action.t - from.at) / (goal.at - from.at));
    if (action.bound && action.t <= action.bound.until + 1e-9) { boundStep(from, goal, frac); return; }
    // 기록 행 사이 속도 (rad/s) 를 감쇠의 목표로: 감쇠가 기록 속도를 거스르지 않게 (실행기 send_ff 가 기록 dq 를 함께 보내는 것과 같은 뜻)
    const span = goal.at - from.at, pd = ACTION_PD;
    physics(goal.target, from.target, frac, pd, 0, goal.tau.map((g, i) =>
      from.tau[i] + (g - from.tau[i]) * frac + pd.kd * (goal.target[i] - from.target[i]) / span));
  }

  function physics(goal, from, frac, pd, ki = 0, ff = ZERO) {
    const qp = sim.d.qpos, v = sim.d.qvel, u = sim.d.ctrl;
    for (let i = 0; i < 12; i++) {
      const target = from ? from[i] + (goal[i] - from[i]) * frac : goal[i];
      if (ki) integral[i] = Math.max(-STILL_I_MAX, Math.min(STILL_I_MAX, integral[i] + ki * (target - qp[7 + i]) * physicsDt));
      u[i] = mode.torque(pd.kp * (target - qp[7 + i]) - pd.kd * v[6 + i] + (ki ? integral[i] : 0) + ff[i], v[6 + i], sim.I2M[i]);
    }
    mj.mj_step(sim.m, sim.d);
    onPhys();
  }

  return {
    get state() { return state; },
    /** 정책이 관절을 내는 중 (걷기). false 면 부모 루프가 tick() 을 부른다 */
    get policy() { return walking; },
    /** policy_running 로 알릴 값: 서 있으면 (걷기 · 반듯이 서기 · 그 사이) 이동 명령을 받을 수 있다 */
    get ready() { return state === 'STANDING'; },
    /** 넘기는 동안 눌린 짧은 누름을 손 뗀 뒤 이어 걷는 중 (물리에 넣는 명령이 받은 cmd 와 다를 수 있음) */
    get replaying() { return walking && tap !== null; },
    /** 마지막 command() 가 짧은 누름을 되풀이한 값을 돌려줬음 (남은 누름이 이번에 바닥났어도 true) */
    get replayed() { return replayed; },
    /** 반듯한 서기 자세를 붙잡고 있음 */
    get still() { return still; },
    get actionBusy() { return action !== null; },
    get actionResult() { return actionResult; },
    requestAction(id, name, refusal = null) {
      if (action) return false; // One in-flight action per child; the parent reports BUSY to other callers.
      if (!refusal && name === 'Damp') {
        // 실기 순정 Damp 는 서 있을 때만 (go2_direct actions.reason STANDING_REQUIRED). 확인 (confirmed) 은 부모 SimActions 가 본다
        if (state === 'STANDING') { pausePolicy(); job = null; sitting = null; damping = 0; state = 'TRANSITIONING'; action = { id, name }; }
        else refusal = 'WRONG_POSTURE';
      } else if (!refusal && Object.hasOwn(POSE_ACTION, name)) {
        if (this.request(POSE_ACTION[name])) action = { id, name };
        else refusal = 'WRONG_POSTURE';
      } else if (!refusal && (name === 'RiseSit' ? state === 'SITTING' : state === 'STANDING')) {
        startGesture(id, name);
      } else if (!refusal) {
        refusal = 'WRONG_POSTURE';
      }
      if (!refusal) tap = null;
      report(id, name, refusal ? 'REJECTED' : 'RUNNING', refusal ?? 'STARTED');
      return !refusal;
    },
    cancelAction(code, id = action?.id) {
      if (!action || id !== action.id) return;
      if (action.frames) held = q(); // Freeze the trajectory at measured joint angles, just like a posture STOP.
      else this.halt();
      finishAction('FAILED', code);
    },
    /** 붙잡는 동안 쌓인 처짐 적분의 가장 큰 크기 (N·m, 시험용 읽기) */
    integralAbsMax() { return Math.max(...Array.from(integral, Math.abs)); },
    /** 'stand_down' · 'stand_up'. 지금 자세에서 할 수 없으면 false (아무것도 안 함) */
    request(action) {
      if (this.actionBusy) return false;
      if (action === 'stand_down' && (state === 'STANDING' || held)) start(LIE_MJ, 'LYING');
      else if (action === 'stand_up' && (state === 'LYING' || held)) start(STAND_MJ, 'STILL');
      else return false;
      state = 'TRANSITIONING'; fell = false; // 사람 · 전원 길의 자세가 넘어짐 일으키기를 대신한다
      return true;
    },
    /** 넘어져 힘을 뺐고 아직 일으키지 않음 (FALL_UPRIGHT · FALL_HOLD_S) */
    get fell() { return fell; },
    /** 걷기 밖 (반듯이 서기 · 옮기는 중 등) 에서 넘어진 채 이어짐을 부모가 봤을 때 (child.mjs 고정 시뮬 되돌리기): 걸으며 넘어짐과 같은 길 */
    fallen() { fallT = 0; fell = true; tap = null; this.settle(); },
    /** 넘어짐 일으키기: 몸을 곧추 굴려 놓은 (world.rightPlace) 뒤 힘을 뺀 채 다시 내려앉힘 (주저앉으면 LYING) */
    settle() { pausePolicy(); job = null; damping = 0; state = 'TRANSITIONING'; },
    /** 넘어짐 일으키기: 곧추 엎드린 몸을 일으킨다 (stand_up 과 같은 길). LYING 이 아니면 false */
    standFromFall() {
      if (state !== 'LYING' || !fell) return false;
      fell = false; start(STAND_MJ, 'STILL'); state = 'TRANSITIONING';
      return true;
    },
    /** 이미 엎드린 몸을 넘겨받음 (child.mjs 걷기 정책 바꾸기): 옮기지 않고 곧바로 엎드림 붙잡기 (LYING) */
    lie() {
      pausePolicy(); job = null; sitting = null; damping = null;
      state = 'LYING';
    },
    /** 엎드리기 · 일어서기 도중이면 그 자리에서 멈추고 붙잡는다 (true). 그 밖에는 false */
    halt() {
      if (state !== 'TRANSITIONING' || !job) return false;
      job = null; held = q();
      return true;
    },
    /**
     * 정책 한 주기마다 (부모 루프). cmd = 이번 주기에 물리에 넣을 이동 명령 (STOP · 리셋 · 끊김이면 부모가 이미 0),
     * live = STOP · 리셋 · 끊김이 아님 (false 면 넘겨받는 동안 눌린 명령도 버린다), upright = 몸 곧추섬.
     * 돌려주는 값 = 정책이 걸으면 물리에 넣을 명령 (아니면 0). 서 있을 때만 반듯한 서기 ↔ 걷기를 오간다.
     * 짧은 누름 (리뷰 0aee3633): 넘겨받는 동안 눌린 시간만큼은 넘겨받은 뒤 손이 떨어졌어도 그 명령으로 걷는다
     * (넘겨받기 시간만큼 늦을 뿐 누른 만큼 움직인다. 실기도 누른 키 길이만큼 걷는다). STOP 이면 버린다.
     */
    command(cmd, upright = 1, live = true) {
      const moving = cmd.some((v) => v !== 0);
      replayed = false;
      if (!live) tap = null;
      this.update(moving, upright);
      if (!walking) {
        if (job?.then === 'POLICY' && moving) tap = { v: cmd.slice(), s: (tap?.s ?? 0) + policyDt };
        return [0, 0, 0];
      }
      if (moving) { if (tap) tap.v = cmd.slice(); return cmd.slice(); } // 아직 누름: 지금 값 (넘기며 먹힌 시간은 tap.s 로 남김)
      if (!tap) return cmd.slice();
      const v = tap.v; tap.s -= policyDt; replayed = true;
      if (tap.s <= 1e-9) tap = null;
      return v.slice();
    },
    update(moving, upright) {
      if (walking && state === 'STANDING' && !action) {
        fallT = upright < FALL_UPRIGHT ? fallT + policyDt : 0;
        if (fallT >= FALL_HOLD_S - 1e-9) { fallT = 0; fell = true; tap = null; this.settle(); return; }
      } else fallT = 0;
      if (state !== 'STANDING') { quiet = 0; return; }
      if (moving) {
        quiet = 0;
        if (!walking && job?.then !== 'POLICY') {
          if (still && calm()) handOver(); // 반듯이 서서 관절이 멈춰 있으면 바로
          else if (still) { still = false; job = { then: 'POLICY', from: null, goal: STAND_MJ, settle: WALK_WAIT_S, dur: 0, ki: STILL_KI, t: 0 }; } // 적분 그대로 붙잡고 기다림
          else start(q(), 'POLICY', WALK_WAIT_S, 0); // 서기 자세로 옮기던 중이면 그 자리
        }
      } else if (walking) {
        quiet += policyDt;
        const settled = Math.hypot(sim.linB[0], sim.linB[1]) < 0.05 && Math.abs(sim.angB[2]) < 0.05;
        if (quiet >= IDLE_S - 1e-9 && settled && upright > STILL_ENTER_UPRIGHT) { quiet = 0; start(STAND_MJ, 'STILL'); }
      } else if (upright < STILL_EXIT_UPRIGHT && (still || job?.then === 'STILL')) {
        // 반듯이 서다 기울면 기다리지 않고 정책이 균형을 잡는다 (안전 쪽: 넘어지는 것보다 기본 자세 넘겨받기 조건을 놓는다)
        handOver();
      }
    },
    /** 정책 없이 한 정책 주기 (policyDt). policy 가 true 면 부르지 않는다 */
    tick() {
      for (let k = 0; k < decimation; k++) {
        if (action?.frames) gestureStep();
        else if (damping !== null) { damping += physicsDt; physics(ZERO, null, 1, DAMP_PD); }
        else if (job) {
          job.t += physicsDt;
          physics(job.goal, job.dur > 0 ? job.from : null, job.dur > 0 ? Math.min(1, job.t / job.dur) : 1, MOVE_PD, job.ki ?? 0);
        } else if (held) physics(held, null, 1, MOVE_PD);
        else if (still) physics(STAND_MJ, null, 1, MOVE_PD, STILL_KI);
        else if (sitting) physics(sitting.target, null, 1, ACTION_PD, 0, sitting.tau);
        else physics(LIE_MJ, null, 1, HOLD_PD);
      }
      sim.t += policyDt;
      sim.hold(0); // 물리 걸음 없이 몸 속도 · 중력 방향만 다시 읽는다
      // 기록에 묶은 동안은 넘어짐을 보지 않는다 (몸 자세가 기록 그대로이고, 뒷발로 선 기록은 몸이 수직을 넘어 곧추섬 -0.23 까지 간다)
      if (action && !(action.bound && action.t <= action.bound.until + 1e-9) && -sim.grav[2] < 0.5) this.cancelAction('FALLEN');
      if (action?.frames && action.t >= action.frames.at(-1).at - 1e-9) {
        if (action.name === 'Sit') { state = 'SITTING'; sitting = action.frames.at(-1); sitWasWalking = action.wasWalking; }
        else if (action.wasWalking) handOver();
        else { state = 'STANDING'; still = true; }
        finishAction('SUCCEEDED', 'CONFIRMED');
      }
      // 힘 빼기는 STOP 으로 결과가 FAILED 가 되어도 몸은 힘 뺀 채 끝까지 주저앉는다 (실기도 감쇠를 되돌리지 않는다)
      if (damping !== null && ((damping >= DAMP_MIN_S && calm()) || damping >= DAMP_MAX_S)) {
        damping = null; state = 'LYING';
        if (action?.name === 'Damp') finishAction('SUCCEEDED', 'CONFIRMED');
      }
      if (job && (job.t >= job.dur + job.settle - 1e-9 || (job.then === 'POLICY' && calm()))) {
        const then = job.then;
        job = null;
        if (then === 'LYING') state = 'LYING';
        else if (then === 'STILL') { state = 'STANDING'; still = true; }
        else handOver();
        if (action) finishAction('SUCCEEDED', 'CONFIRMED');
      }
    },
    /** sim.reset (출발 자리, 정책 기본 자세) 뒤 */
    reset() { fallT = 0; fell = false; damping = null; sitting = null; sitWasWalking = false; action = actionResult = null; state = 'STANDING'; walking = true; job = null; still = false; held = null; quiet = 0; tap = null; replayed = false; integral.fill(0); },
  };
}

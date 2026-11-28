// 시뮬 자세 (엎드리기 · 일어서기): 실기 Go2 StandDown · StandUp 과 같은 뜻을 MuJoCo 물리로 한다.
// 서 있을 때는 정책 (START m15500) 이 관절 목표를 낸다. 엎드리는 동안과 엎드려 있는 동안은 정책을 멈추고
// 관절 PD 목표를 접은 자세로 옮긴 뒤 (MOVE_PD) 관절 힘을 빼고 엎드려 둔다 (HOLD_PD). 이동 명령은 받지 않는다 (부모 쪽 Core 도 policy_running=false 를
// «정책 미실행» 으로 보고 cmd 를 0 으로 버린다. 실기 DriveSession._command_input 이 엎드림 중 입력을 0 으로 보는 것과 같은 결과).
// 수락 · 거절 (조종권 · 움직이는 중 · 지금 자세) 판단은 파이썬 쪽 (mujoco_bridge/posture.py) 이 한다.
//
// 근거:
//   [SDK] unitreerobotics/unitree_sdk2 example/go2/go2_stand_example.cpp (main 가지, 2026-11-29 확인):
//         _targetPos_1 = {0.0, 1.36, -2.65, 0.0, 1.36, -2.65, -0.2, 1.36, -2.65, 0.2, 1.36, -2.65} (엎드린 자세, SDK 순서 FR · FL · RR · RL),
//         Kp = 60 · Kd = 5, dt = 0.002 · _duration_1 = 500 (1.0 s 동안 목표로 옮김).
//   [정책] 일어선 자세 = 정책 기본 자세 (start-demo-adapter.js defaults, sim.reset 과 같음).
import { POLICY_MODES } from '../../mobile/sim/policy-modes.js';
import { SDK_FROM_MJ } from './vitals.mjs';

export const LIE_SDK = [0, 1.36, -2.65, 0, 1.36, -2.65, -0.2, 1.36, -2.65, 0.2, 1.36, -2.65]; // [SDK] _targetPos_1
export const MOVE_PD = { kp: 60, kd: 5 }; // [SDK] 옮기는 동안
export const MOVE_S = 1.0;                // [SDK] _duration_1 × dt
// 엎드린 채 유지: 관절 강성 0 (힘 뺌) · 감쇠만 정책 kd (start-demo-adapter.js kd 0.5). 몸은 배로 바닥에 닿아 있다.
// [실측] 우리 Go2 X 도 엎드리면 모터 힘을 뺀 상태가 기록돼 있다 (vitals.mjs BATTERY.restingW, 9.0 W).
// 정책 kp 25 로 접은 목표를 붙잡으면 뒷다리 엉덩이 (±0.2 rad 목표) 가 바닥 접촉에 눌려 토크가 남아 (τ² 약 16)
// 2 분 동안 서 있을 때보다 뜨거워졌다 (11/29 시험). 힘을 빼도 다리는 접은 자세에서 0.2 rad 안에 머문다.
export const HOLD_PD = { kp: 0, kd: POLICY_MODES.start.action.kd };
// 멈춤 (halt, 부모가 STOP · 조종권 바뀜 · 끊김 · 시간 초과로 자세를 실패로 끝낼 때): 옮기던 자리의 관절 각을
// 옮길 때와 같은 PD (MOVE_PD) 로 붙잡는다. 상태는 TRANSITIONING (붙잡힘) 이고, 거기서 일어서기 · 엎드리기 둘 다 받는다
// (실기 sink._posture_start_allowed 가 관절 잠금 standing_locked 에서 둘 다 받는 것과 같은 뜻).
// 이름을 가까운 자세로 붙이지 않는다: 반쯤 접힌 몸은 서 있지도 엎드리지도 않았다.
// 일어선 뒤 정책에 넘기기 전 기본 자세로 버티는 시간. 정책은 기본 자세 · 0 속도에서 시작하는 것을 전제로 학습됐다.
export const SETTLE_S = 0.5;

const LIE_MJ = (() => { const out = new Array(12); SDK_FROM_MJ.forEach((mj, sdk) => { out[mj] = LIE_SDK[sdk]; }); return out; })();

/**
 * sim = mobile/sim/sim.js createSim 결과 (START 정책). onPhys() 는 물리 한 걸음 뒤마다 (배터리 · 온도 적분).
 * 상태: STANDING (정책) · TRANSITIONING (옮기는 중) · LYING (엎드려 유지).
 */
export function createPosture(mj, sim, { onPhys = () => {} } = {}) {
  const mode = POLICY_MODES.start, { decimation, physicsDt, policyDt } = mode.timing;
  const standMj = Array.from({ length: 12 }, (_, i) => mode.action.defaultPose[sim.I2M[i]]);
  let state = 'STANDING', job = null, held = null; // job: { to: 'LYING'|'STANDING', from: q0[12], goal[12], t: 진행 초 } · held: 붙잡은 관절 각 (MuJoCo 순서)

  function physics(goal, from, frac, pd) {
    const q = sim.d.qpos, v = sim.d.qvel, u = sim.d.ctrl;
    for (let i = 0; i < 12; i++) {
      const target = from ? from[i] + (goal[i] - from[i]) * frac : goal[i];
      u[i] = mode.torque(pd.kp * (target - q[7 + i]) - pd.kd * v[6 + i], v[6 + i], sim.I2M[i]);
    }
    mj.mj_step(sim.m, sim.d);
    onPhys();
  }

  return {
    get state() { return state; },
    /** 정책이 돌아야 하면 true (서 있고 옮기는 중이 아님) */
    get policy() { return state === 'STANDING'; },
    /** 'stand_down' · 'stand_up'. 지금 자세에서 할 수 없으면 false (아무것도 안 함) */
    request(action) {
      const q = Array.from(sim.d.qpos.subarray(7, 19));
      if (action === 'stand_down' && (state === 'STANDING' || held)) {
        sim.cancelPolicyStep(); // 돌던 추론 결과는 버린다
        job = { to: 'LYING', from: q, goal: LIE_MJ, t: 0 };
      } else if (action === 'stand_up' && (state === 'LYING' || held)) {
        job = { to: 'STANDING', from: q, goal: standMj, t: 0 };
      } else return false;
      held = null;
      state = 'TRANSITIONING';
      return true;
    },
    /** 옮기는 중이면 그 자리에서 멈추고 붙잡는다 (true). 서 있음 · 엎드림 · 이미 붙잡힘이면 false */
    halt() {
      if (!job) return false;
      job = null;
      held = Array.from(sim.d.qpos.subarray(7, 19));
      return true;
    },
    /** 정책 없이 한 정책 주기 (policyDt). state 가 STANDING 이면 부르지 않는다 */
    tick() {
      for (let k = 0; k < decimation; k++) {
        if (job) {
          job.t += physicsDt;
          physics(job.goal, job.from, Math.min(1, job.t / MOVE_S), MOVE_PD);
        } else if (held) physics(held, null, 1, MOVE_PD);
        else physics(LIE_MJ, null, 1, HOLD_PD);
      }
      sim.t += policyDt;
      sim.hold(0); // 물리 걸음 없이 몸 속도 · 중력 방향만 다시 읽는다
      if (job && job.t >= MOVE_S + (job.to === 'STANDING' ? SETTLE_S : 0) - 1e-9) {
        if (job.to === 'STANDING') { sim.clearPolicyState(); state = 'STANDING'; } // 정책 기억 · 이전 행동 · 목표를 기본 자세로
        else state = 'LYING';
        job = null;
      }
    },
    /** sim.reset (출발 자리, 정책 기본 자세) 뒤 */
    reset() { state = 'STANDING'; job = null; held = null; },
  };
}

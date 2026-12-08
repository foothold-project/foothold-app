// 시뮬 배터리 · 관절 온도: MuJoCo 가 계산한 관절 토크 · 속도를 시뮬 시간으로 적분한 값만 낸다 (고정값 · 시간 비례 감소 없음).
// 상수는 여기 한 곳. 근거:
//   [제원] Unitree Go2 제품 제원 (Air · Pro · X 표준 배터리 8000 mAh, 236.8 Wh · 전압 28~33.6 V).
//          정리본: MAI_UNIVERSE/03_PROJECTS/doyak-final/01_research/go2-hardware.md 2-6 절.
//   [실측] 우리 Go2 X 실기 기록 71 개 파일 (Jetson factory_record · start 기록, 2026-11-22~26,
//          /home/jay/data/overnight-1122/jetson-logs, 약 236 만 줄). 칸: LowState motor_state[i].tau_est · dq · temperature,
//          power_v · power_a. 맞춘 법은 아래 각 상수 옆.

// 배터리. 전력 P = standbyW + mechToElec × Σ|τ·ω| (W), 남은 에너지 E -= P·dt, SoC = 100·E/capacityWh.
export const BATTERY = {
  capacityWh: 236.8, // [제원] 표준 배터리 8000 mAh · 236.8 Wh (X 와 같음, EDU 15000 mAh 는 우리 기체 아님)
  standbyW: 38.8,    // [실측] 서 있고 관절이 멈춘 (max|dq| < 0.1 rad/s, Στ² > 30) 59.6 만 줄의 power_v·power_a 중앙값.
  restingW: 9.0,     // [실측] 같은 기록에서 엎드려 모터 힘을 뺀 때. 시뮬 몸이 엎드려 관절 힘을 뺐을 때 (posture.mjs LYING) 만 쓴다.
  mechToElec: 1.04,  // [실측] 서기 + 걷기 77 만 줄에서 P_elec = P0 + k·Σ|τ·dq| 최소제곱: P0 40.5 W · k 1.04
};

// 충전 (S16, 11/29 · 12/05). 충전 중 SoC 는 충전기 정전류로 오른다: 100 · currentA / capacityAh %/h = 80 %/h (0→100 75 분).
//   [팀장 12/05 14:4x] 「충전 칸은 실제 배터리 충전하는 시간처럼 올라간다. 보통 1 시간 ~ 1 시간 반이면 풀로 다 된다」
//          → 60 ~ 90 분의 가운데 75 분 = 80 %/h = 8 Ah 에 6.4 A. 표준 충전기 제원 (33.6 V 3.5 A, 조달 제원
//          MAI_UNIVERSE/03_PROJECTS/doyak-final/01_research/_raw/procurement/hwp2025.txt) 대로면 43.75 %/h (2.3 시간) 라
//          팀장이 본 실제 충전 시간보다 느렸다 (11/29 ~ 12/05 값). 배터리 8000 mAh 는 위 [제원] 그대로.
//   [가정] 끝의 정전압 (CV) 구간에서 전류가 줄어드는 것은 재지 않아 넣지 않았다 (실제 완충은 이보다 조금 길다).
//   [실측 · 팀장] Go2 X 는 켠 채 충전되지 않는다 (배터리를 빼서 충전). 그래서 충전 중에는 몸 전력을 빼지 않고 (배터리가 몸 밖),
//          child.mjs 가 몸을 엎드려 두고 움직임을 받지 않는다.
// 빈 배터리: SoC 0 (남은 에너지 0) 이면 empty(). 0 % 는 제원 전압 범위 28~33.6 V 의 하한 (거기서 꺼짐) 으로 본다.
//   다른 문턱 (실기 저전압 엎드림 %) 은 재지 않았다.
export const CHARGER = { currentA: 6.4, capacityAh: 8.0 };

// 관절 모터 1 차 열 모형: dT/dt = heatKps·τ² − (T − 주변) / tauS. 정상 상태 T = 주변 + heatKps·tauS·τ².
// tauS: [실측] 같은 기록을 20 s 칸으로 나눠 관절 종류별로 ΔT/Δt = a·mean(τ²) − b·T + c 최소제곱 (2.7 만 표본) 의 1/b 그대로.
// heatKps (11/29 다시 잡음): 그 최소제곱의 a (엉덩이 1.0e-3 · 허벅지 6.2e-4 · 종아리 1.57e-4) 를 시뮬 임무에 쓰면
//   8830 데모 임무 몸 (주변 25 · 배율 1) 이 정상 상태에서 뒷 고관절 66~69 · 허벅지 46 °C 로, 실기 분포보다 높다 (11/29 04:00 관제).
//   실기 기록의 연속 걷기는 길어야 2.6 분이라 a 는 긴 걷기의 정상 상태를 재지 못했다. 그래서 a 대신 실기 온도 분포에 맞췄다:
//   명목 몸이 8830 임무를 계속 걸을 때 가장 뜨거운 관절의 정상 상태 = 실기 걷기 관절 온도 (네 다리 평균) p50 과 p90 의 가운데.
//   [실측 · 목표] 실기 걷기 p50 / p90 (runs/joint_temp_real_1129/summary.md): 엉덩이 37.8 / 45.5 · 허벅지 31.8 / 38.8 · 종아리 33.3 / 39.8 °C
//                 → 가운데 41.6 · 35.3 · 36.5, 주변 25 에서 오름 16.6 · 10.3 · 11.5.
//   [실측 · 짐] 8830 임무 몸의 가장 뜨거운 관절 τ² (옛 계수 정상 상태에서 거꾸로 (T − 25)/(a·tauS)): RL 엉덩이 14.3 · RL 허벅지 15.3 · RL 종아리 65.4 N²m².
//                 (같은 정의의 실기 걷기 τ² 평균: 엉덩이 9.8~11.0 · 허벅지 14.7~23.1 · 종아리 60~73, 36.6 만 줄)
//   → heatKps·tauS = 16.6/14.3 · 10.3/15.3 · 11.5/65.4. 엉덩이는 트롯 시험 입력 (τ² 18) 에서도 개체 끝값 (주변 28 · 배율 1.15) 이
//     2 시간 뒤 주의 50 °C 아래에 들게 1.16 → 1.10 으로 낮췄다. 옛 a 에 견주면 엉덩이 ×0.36 · 허벅지 ×0.48 · 종아리 ×0.61.
// 종아리는 감속비가 커 같은 토크에 전류 (발열) 가 작다.
export const THERMAL = {
  hip: { heatKps: 3.6e-4, tauS: 3050 },
  thigh: { heatKps: 3.0e-4, tauS: 2260 },
  calf: { heatKps: 9.5e-5, tauS: 1850 },
};
// 약한 관절 (팀장 11/29 03:14 「오래 걷지 않았는데 문제로 표현되는 로봇」): 설정으로 고른 데모 시뮬 로봇의 RL 엉덩이 하나만
// 발열이 크고 시정수가 짧다 (식힘 나쁨 · 열 용량 작음을 흉내). 온도는 여전히 그 관절의 시뮬 토크 τ² 를 적분한 값이다.
//   [실측] 실기에서 가장 뜨거웠던 관절이 RL 엉덩이 (최대 74 °C, summary.md 5 절) 라 그 자리를 쓴다.
//   [가정] 계수는 잰 값이 아니고 시연용: 8830 임무 τ² 14.3 에서 정상 상태 오름 warn 41 · caution 30 °C
//          (주변 22~28 이면 warn 63~69 = 경고 · caution 52~58 = 주의), tauS 240 s 라 걷기 시작 7~11 분에 그 문턱에 닿는다.
//          개체 발열 배율 (heatScale) 은 곱하지 않는다 (단계가 흔들리지 않게). 짐이 임무보다 크게 늘면 (돌기 많은 길 등) 더 오른다.
//   웹 문턱 (preview apps/web/src/proto/u5.tsx tempLevel): 주의 ≥ 50 · 경고 ≥ 60 · 위험 ≥ 70 °C.
export const WEAK = {
  joint: 'RL_hip',
  warn: { heatKps: 1.2e-2, tauS: 240 },
  caution: { heatKps: 8.7e-3, tauS: 240 },
};
export const TEMP_MIN_C = 1, TEMP_MAX_C = 150; // apps/contracts/models.py Go2TemperatureReading 범위

// 과열 보호 (팀장 12/06 15:52 「Go2 X 는 안전상 로봇 자체에서 80 도 정도면 주저앉아. 퍼져서. 일부러」 · 11/30 12:54 실기 Go2 X 가
//   79 °C 에서 과열 보호로 엎드림). 시뮬 몸도 가장 뜨거운 관절이 sitC 에 닿으면 스스로 엎드려 힘을 빼고 (child.mjs heatDown),
//   standC 아래로 식으면 스스로 다시 선다. 이 보호가 없어 무너진 집 · K-10 이 150 °C (표현 상한) 까지 올랐다 (12/06 15:27 관제).
//   sitC 80: [팀장 확정]. standC 50: [팀장 11/30 12:54 앱 글 「50 도 아래까지 세우지 마세요」 (u5.tsx HEAT_SAY guard)] · 실기 펌웨어가
//   다시 서게 두는 온도는 [미확인]. 공개 Unitree 자료에서 Go2 관절 보호 온도 값을 찾지 못했다 (12/06 검색).
//   maxC 85: [가정] 엎드리는 몇 초 사이 오름까지 둔 모형 상한. 보호가 힘을 빼므로 실제로는 sitC 바로 위에서 멈춘다.
export const HEAT_GUARD = { sitC: 80, standC: 50, maxC: 85 };
export const AMBIENT_C = 25; // 주변 온도 기본값 (시뮬 시작 설정)

// 개체 차이 (팀장 11/29 02:00 「약간 랜덤성」): 같은 계수 · 같은 주변 온도면 같은 걸음의 시뮬 로봇이 모두 같은 온도로 모인다.
// 로봇마다 주변 온도와 발열 배율 (heatKps 에 곱함) 을 열쇠 (robot id, 없으면 seed) 의 해시로 정한다. 같은 열쇠면 늘 같은 값.
//   주변 22~28 °C: [실측] 긴 쉼 뒤 첫 관절 온도 19~28 °C (/home/jay/data/foothold/demo-day-8820/runs/joint_temp_real_1129/summary.md).
//   발열 ×0.85~1.15: [가정] 기체 사이 차이는 재지 않았다. 실측은 한 기체 안 관절 차이 (앞 고관절 평균 34 · 뒤 41.6 °C) 뿐.
export const SPREAD = { ambientC: [22, 28], heatScale: [0.85, 1.15] };
function unit(key, salt) { // FNV-1a 32 비트 + murmur3 마무리 섞기 → [0, 1)
  let h = 0x811c9dc5;
  for (const ch of `${salt}|${key}`) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}
export function individualThermal(key) {
  if (typeof key !== 'string' || !key) throw new Error('individualThermal 열쇠 (robot id · seed)');
  const pick = ([lo, hi], salt, digits) => +(lo + (hi - lo) * unit(key, salt)).toFixed(digits);
  return { ambientC: pick(SPREAD.ambientC, 'ambient', 1), heatScale: pick(SPREAD.heatScale, 'heat', 3) };
}

// 남은 분 = 남은 에너지 ÷ 최근 평균 전력. 평균은 지수 평균, 시정수 60 s (시뮬 시각).
// 근거: 실기 걷기 전력은 걸음마다 크게 흔들린다 ([실측] 걷기 줄 p25~p75 59~160 W, 한 걸음 약 0.5 s).
// 60 s 면 100 걸음 넘게 고르게 하면서 서기 · 걷기 전환은 1 분 안에 따라간다.
export const POWER_WINDOW_S = 60;

// MuJoCo 관절 순서 (mobile/sim/sim.js MJ_J: FL · FR · RL · RR × hip · thigh · calf) → 실기 SDK motor_state 순서
// (FR · FL · RR · RL × hip · thigh · calf, 계약 Go2Temperature.joints 와 웹 go2model JOINTS 순서).
const MJ_LEGS = ['FL', 'FR', 'RL', 'RR'], SDK_LEGS = ['FR', 'FL', 'RR', 'RL'];
export const SDK_FROM_MJ = SDK_LEGS.flatMap((leg) => [0, 1, 2].map((part) => MJ_LEGS.indexOf(leg) * 3 + part));
/** MuJoCo 순서 12 값 → SDK 순서 12 값 (관절 온도 · 관절 각이 같이 쓴다) */
export const sdkOrder = (mj) => SDK_FROM_MJ.map((i) => mj[i]);
const KIND = ['hip', 'thigh', 'calf'];
const WEAK_MJ = MJ_LEGS.indexOf(WEAK.joint.split('_')[0]) * 3 + KIND.indexOf(WEAK.joint.split('_')[1]); // MuJoCo 순서 자리

// jointStartC: 같은 몸을 다시 띄울 때 서버가 마지막으로 받은 관절 온도 (SDK 순서 12 개, 모르면 null).
// restS: 그 보고 뒤 꺼져 있던 초. 꺼진 동안은 토크 0 이라 위 모형의 해 T = 주변 + (T0 − 주변)·e^(−restS/tauS) 로 식힌다.
// 주변은 ambientC 하나 (child 는 개체 값 individualThermal 을 넘긴다) 라 식히는 목표도 그 로봇의 주변 온도다.
// weak: null (기본, 약한 관절 없음) · 'warn' · 'caution' (WEAK). 실기에는 이 모듈이 쓰이지 않는다 (시뮬 child 만).
// timeScale (mai 11/30 21:05 데모 압축 시계): 배터리 에너지 (닳기 · 차기) 만 이 배로 빨리 간다. 관절 온도 · 몸 물리는 그대로.
//   1 = 실시간 (실기와 같음, 기본). 데모 로봇만 simmgr (FH_SIM_TIME_SCALES) 가 30 을 준다: 임무 100 → 30 % 약 4 분.
export function createVitals({ socStart = 100, ambientC = AMBIENT_C, heatScale = 1, jointStartC = null, restS = 0, weak = null, timeScale = 1 } = {}) {
  if (!(Number.isFinite(timeScale) && timeScale >= 1 && timeScale <= 120)) throw new Error('timeScale 1~120');
  if (!(weak === null || weak === 'warn' || weak === 'caution')) throw new Error("weak: null · 'warn' · 'caution'");
  if (!(Number.isFinite(heatScale) && heatScale > 0 && heatScale < 2)) throw new Error('heatScale (0, 2)');
  if (!(Number.isFinite(socStart) && socStart >= 0 && socStart <= 100)) throw new Error('socStart 0~100');
  if (!(Number.isFinite(ambientC) && ambientC > -40 && ambientC < 80)) throw new Error('ambientC (-40, 80)');
  if (!(Number.isFinite(restS) && restS >= 0)) throw new Error('restS >= 0');
  if (jointStartC !== null && (!Array.isArray(jointStartC) || jointStartC.length !== 12
      || !jointStartC.every((c) => c === null || (Number.isFinite(c) && c > -40 && c <= 150)))) throw new Error('jointStartC 12 개 (SDK 순서, °C 또는 null)');
  let energyWh = BATTERY.capacityWh * socStart / 100, powerW = BATTERY.standbyW, meanW = null, charging = false;
  // 관절마다 계수 (MuJoCo 순서): 종류별 THERMAL × 개체 발열 배율, 약한 관절만 WEAK 값 그대로.
  const P = Array.from({ length: 12 }, (_, i) => (weak && i === WEAK_MJ ? WEAK[weak]
    : { heatKps: THERMAL[KIND[i % 3]].heatKps * heatScale, tauS: THERMAL[KIND[i % 3]].tauS }));
  const temp = new Array(12).fill(ambientC);
  if (jointStartC !== null) {
    SDK_FROM_MJ.forEach((mj, sdk) => {
      const c = jointStartC[sdk];
      // 옛 판 (보호 없음) 이 남긴 150 °C 같은 값도 모형 상한 안에서 이어 간다
      if (c !== null) temp[mj] = ambientC + (Math.min(HEAT_GUARD.maxC, c) - ambientC) * Math.exp(-restS / P[mj].tauS);
    });
  }
  return {
    /** 물리 한 걸음: tau · omega = MuJoCo 순서 12 관절 (N·m · rad/s), dt = 시뮬 초. resting = 엎드려 관절 힘을 뺌 */
    add(tau, omega, dt, resting = false) {
      if (!(dt > 0 && dt < 1) || tau?.length !== 12 || omega?.length !== 12) throw new Error('vitals.add 입력 모양');
      let mech = 0;
      for (let i = 0; i < 12; i++) {
        const t = tau[i], w = omega[i];
        if (!Number.isFinite(t) || !Number.isFinite(w)) throw new Error('vitals.add 유한값 아님');
        mech += Math.abs(t * w);
        temp[i] = Math.min(HEAT_GUARD.maxC, temp[i] + (P[i].heatKps * t * t - (temp[i] - ambientC) / P[i].tauS) * dt);
      }
      powerW = (resting ? BATTERY.restingW : BATTERY.standbyW) + BATTERY.mechToElec * mech;
      meanW = meanW === null ? powerW : meanW + (powerW - meanW) * (dt / POWER_WINDOW_S);
      const et = dt * timeScale; // 배터리만 압축 시계
      energyWh = charging ? Math.min(BATTERY.capacityWh, energyWh + BATTERY.capacityWh * CHARGER.currentA / CHARGER.capacityAh * et / 3600)
        : Math.max(0, energyWh - powerW * et / 3600);
    },
    /** 충전기에 꽂음 · 뺌 (child.mjs 충전 줄). 충전 중에는 몸 전력을 빼지 않고 충전기 전류만큼 채운다 */
    setCharging(on) { if (typeof on !== 'boolean') throw new Error('setCharging(bool)'); charging = on; },
    charging() { return charging; },
    /** 현실 사건 모의 BATTERY_DRAIN (서버 sim.event, 셀 이상 흉내): 남은 에너지를 soc % 로 (이미 아래면 그대로) */
    /** 배터리 교체 (고정 시뮬, child.mjs FIXED): 다 찬 배터리로 바꿔 끼운다 */
    swap() { energyWh = BATTERY.capacityWh; },
    drainTo(soc) {
      if (!(Number.isFinite(soc) && soc >= 0 && soc <= 100)) throw new Error('drainTo 0~100');
      energyWh = Math.min(energyWh, BATTERY.capacityWh * soc / 100);
    },
    /** 현실 사건 모의 OVERHEAT: 지금 가장 뜨거운 관절을 c °C 로 (이미 위면 그대로). 식는 것은 열 모형 (tauS) 그대로 */
    heatTo(c) {
      if (!(Number.isFinite(c) && c >= TEMP_MIN_C && c <= TEMP_MAX_C)) throw new Error('heatTo 1~150');
      const i = temp.indexOf(Math.max(...temp));
      temp[i] = Math.max(temp[i], Math.min(HEAT_GUARD.maxC, c));
    },
    /** 현실 사건 모의 OVERHEAT 식힘 (대신 맡긴 뒤 짐이 줄어듦, child.mjs): c °C 보다 뜨거운 관절을 c °C 로 (주변 온도 아래로는 안 감) */
    coolTo(c) {
      if (!(Number.isFinite(c) && c >= TEMP_MIN_C && c <= TEMP_MAX_C)) throw new Error('coolTo 1~150');
      for (let i = 0; i < temp.length; i++) temp[i] = Math.min(temp[i], Math.max(c, ambientC));
    },
    /** 남은 에너지 0: 움직일 수 없다 (child.mjs 가 명령 0 · 엎드림) */
    empty() { return energyWh <= 0; },
    /** 남은 충전량 % (0~100) */
    soc() { return 100 * energyWh / BATTERY.capacityWh; },
    /** 남은 분 (정수, 내림). 물리 걸음 전에는 모름 (null) */
    minutesLeft() { return meanW === null ? null : Math.floor(energyWh / meanW * 60 / timeScale); }, // 압축 시계면 그 시계의 분
    /** 마지막 물리 걸음의 배터리 전력 (W) */
    powerW() { return powerW; },
    /** 관절 모터 온도 °C, SDK 순서 12 개. 계약 Go2TemperatureReading (1~150 °C 정수, 밖이면 null) 에서 관절이 사라지지 않게
     *  내보내는 값만 그 범위로 자른다 (표현 한계). 모형 안의 값 (temp) 은 자르지 않아 식히기도 모형 값에서 이어진다. */
    jointTempsC() { return sdkOrder(temp).map((c) => Math.min(TEMP_MAX_C, Math.max(TEMP_MIN_C, c))); },
    /** 가장 뜨거운 관절 °C (과열 보호 판정, child.mjs) */
    hottestC() { return Math.max(...temp); },
  };
}

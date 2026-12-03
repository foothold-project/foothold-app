// 시뮬 배터리 · 관절 온도 모형 (vitals.mjs). 물리 없이 토크 · 속도 입력만으로 잰다. FH_SIM_SRC 필요 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BATTERY, CHARGER, THERMAL, WEAK, SDK_FROM_MJ, POWER_WINDOW_S, AMBIENT_C, SPREAD, individualThermal, createVitals, sdkOrder } from '../vitals.mjs';
import { MJ_J } from '../../../mobile/sim/sim.js';

const DT = 0.005; // 시뮬 물리 주기 (start 정책 200 Hz)
const STAND_TAU = [0.1, 0.8, -4.5, -0.1, 0.8, -4.5, 0.1, 1.0, -4.5, -0.1, 1.0, -4.5]; // 서 있을 때 실기 tau_est 크기 (N·m)
const zeros = () => new Array(12).fill(0);
function run(v, seconds, tau, dq) { for (let k = 0, n = Math.round(seconds / DT); k < n; k++) v.add(tau(k), dq(k), DT); }

test('서 있기만 (관절 속도 0) 하면 SoC 는 대기 전력만큼만 준다', () => {
  const v = createVitals({ socStart: 100 });
  run(v, 600, () => STAND_TAU, zeros);
  const expected = 100 - 100 * BATTERY.standbyW * 600 / 3600 / BATTERY.capacityWh;
  assert.ok(Math.abs(v.soc() - expected) < 1e-9, `${v.soc()} vs ${expected}`);
});

test('걸으면 (토크 × 속도 일) 서 있을 때보다 더 준다', () => {
  const stand = createVitals({ socStart: 100 }), walk = createVitals({ socStart: 100 });
  run(stand, 600, () => STAND_TAU, zeros);
  // 트롯 비슷한 2 Hz 관절 흔들림: 실기 걷기 로그의 기계 일률 중앙값 (약 50 W) 과 같은 자리
  const tauW = (k) => STAND_TAU.map((t, i) => t + 6 * Math.sin(2 * Math.PI * 2 * k * DT + i));
  const dqW = (k) => STAND_TAU.map((_, i) => 3 * Math.cos(2 * Math.PI * 2 * k * DT + i));
  run(walk, 600, tauW, dqW);
  assert.ok(walk.soc() < stand.soc() - 1, `걷기 ${walk.soc()} · 서기 ${stand.soc()}`);
  assert.ok(walk.powerW() > BATTERY.standbyW);
});

test('시작 SoC 는 설정값 · 0~100 안 · 다 쓰면 0 에서 멈춤', () => {
  assert.equal(createVitals({ socStart: 72 }).soc(), 72);
  const v = createVitals({ socStart: 1 });
  run(v, 3600, () => STAND_TAU, zeros);
  assert.equal(v.soc(), 0);
  assert.throws(() => createVitals({ socStart: 101 }));
  assert.throws(() => createVitals({ socStart: -1 }));
});

test('토크 0 이면 관절 온도는 주변 온도로 수렴한다', () => {
  const v = createVitals({ ambientC: 25 });
  run(v, 1800, () => STAND_TAU.map((t) => t * 4), zeros); // 데운다
  const hot = v.jointTempsC();
  assert.ok(Math.max(...hot) > 30, `데워짐 ${Math.max(...hot)}`);
  run(v, 8 * 3600, zeros, zeros);
  for (const c of v.jointTempsC()) assert.ok(Math.abs(c - 25) < 0.05, `식음 ${c}`);
});

test('토크가 일정하면 온도는 주변 + 발열 × 시정수 × τ² 로 간다 (1 차 모형)', () => {
  const v = createVitals({ ambientC: 20 });
  const tau = new Array(12).fill(3);
  run(v, 10 * 3600, () => tau, zeros); // 시정수 (최대 약 3000 s) 의 열 배 넘게
  const t = v.jointTempsC();
  for (let i = 0; i < 12; i++) {
    const p = THERMAL[['hip', 'thigh', 'calf'][i % 3]];
    const sdk = SDK_FROM_MJ.indexOf(i);
    assert.ok(Math.abs(t[sdk] - (20 + p.heatKps * p.tauS * 9)) < 0.05, `관절 ${i}: ${t[sdk]}`);
  }
});

test('관절 온도는 SDK 순서 (FR · FL · RR · RL × 엉덩이 · 허벅지 · 종아리) 로 낸다', () => {
  const v = createVitals({ ambientC: 25 });
  const tau = zeros(); tau[0] = 10; // MuJoCo 순서 0 = FL 엉덩이
  run(v, 600, () => tau, zeros);
  const t = v.jointTempsC();
  assert.equal(t.length, 12);
  assert.ok(t[3] > 26, `SDK 3 = FL 엉덩이 ${t[3]}`);
  for (let i = 0; i < 12; i++) if (i !== 3) assert.equal(t[i], 25);
});

test('같은 입력이면 같은 출력 (결정적)', () => {
  const go = () => { const v = createVitals({ socStart: 90, ambientC: 22 });
    run(v, 120, (k) => STAND_TAU.map((t, i) => t + Math.sin(k * 0.01 + i)), (k) => STAND_TAU.map((_, i) => Math.cos(k * 0.013 + i)));
    return [v.soc(), ...v.jointTempsC()]; };
  assert.deepEqual(go(), go());
});

test('유한하지 않은 토크 · 속도 입력은 거부한다 (값을 지어내지 않음)', () => {
  const v = createVitals({});
  const bad = zeros(); bad[2] = NaN;
  assert.throws(() => v.add(bad, zeros(), DT));
  assert.throws(() => v.add(zeros(), zeros(), 0));
  assert.throws(() => v.add(zeros().slice(1), zeros(), DT));
});

test('남은 분: 물리 걸음 전에는 모름 (null) · 서 있기만 하면 남은 에너지 ÷ 대기 전력', () => {
  const v = createVitals({ socStart: 80 });
  assert.equal(v.minutesLeft(), null);
  run(v, 600, () => STAND_TAU, zeros);
  const wh = BATTERY.capacityWh * v.soc() / 100;
  assert.equal(v.minutesLeft(), Math.floor(wh / BATTERY.standbyW * 60));
  assert.ok(Number.isInteger(v.minutesLeft()));
});

test('남은 분: 걷다 서면 최근 평균 전력 창 (지수 평균 시정수) 을 따라 늘어난다', () => {
  const v = createVitals({ socStart: 100 });
  const tauW = (k) => STAND_TAU.map((t, i) => t + 6 * Math.sin(2 * Math.PI * 2 * k * DT + i));
  const dqW = (k) => STAND_TAU.map((_, i) => 3 * Math.cos(2 * Math.PI * 2 * k * DT + i));
  run(v, 300, tauW, dqW);
  const walking = v.minutesLeft();
  run(v, POWER_WINDOW_S, () => STAND_TAU, zeros);
  const oneWindow = v.minutesLeft();
  run(v, 6 * POWER_WINDOW_S, () => STAND_TAU, zeros);
  const settled = v.minutesLeft(), standOnly = Math.floor(BATTERY.capacityWh * v.soc() / 100 / BATTERY.standbyW * 60);
  assert.ok(walking < oneWindow && oneWindow < settled, `${walking} < ${oneWindow} < ${settled}`);
  assert.ok(Math.abs(settled - standOnly) <= 1, `${settled} vs ${standOnly}`);
});

test('남은 분: 다 쓰면 0', () => {
  const v = createVitals({ socStart: 1 });
  run(v, 3600, () => STAND_TAU, zeros);
  assert.equal(v.minutesLeft(), 0);
});

test('sdkOrder: MuJoCo 관절 순서 (MJ_J) 를 SDK 순서 (FR · FL · RR · RL × hip · thigh · calf) 로', () => {
  const sdk = ['FR', 'FL', 'RR', 'RL'].flatMap((l) => ['hip', 'thigh', 'calf'].map((p) => `${l}_${p}_joint`));
  assert.deepEqual(sdkOrder(MJ_J), sdk);
  // 값으로도: MuJoCo 순서 자리 i 에 i 를 넣으면 SDK 순서로 FR(1) · FL(0) · RR(3) · RL(2) 다리 묶음
  assert.deepEqual(sdkOrder(Float64Array.from({ length: 12 }, (_, i) => i)), [3, 4, 5, 0, 1, 2, 9, 10, 11, 6, 7, 8]);
});

// 11/29 재기동 이어 가기: 서버가 마지막으로 받은 관절 온도 (SDK 순서) 로 시작하고, 꺼져 있던 시간 restS 만큼
// 같은 1 차 열 모형으로 식힌다 (토크 0 이면 dT/dt = -(T - 주변) / tauS 의 해, 주변으로 지수 감쇠).
test('관절 시작 온도 · 쉰 시간: 같은 열 모형으로 주변 쪽으로 식은 값에서 시작', () => {
  const start = [52, 51, 50, 49, 48, 47, 46, 45, 44, 43, 42, 41]; // SDK 순서
  const same = createVitals({ ambientC: 25, jointStartC: start });
  assert.deepEqual(same.jointTempsC(), start); // 쉰 시간 0: 받은 값 그대로, SDK 순서 유지
  const restS = 600, v = createVitals({ ambientC: 25, jointStartC: start, restS });
  const kinds = ['hip', 'thigh', 'calf'];
  v.jointTempsC().forEach((t, i) => {
    const expected = 25 + (start[i] - 25) * Math.exp(-restS / THERMAL[kinds[i % 3]].tauS);
    assert.ok(Math.abs(t - expected) < 1e-9, `${i}: ${t} vs ${expected}`);
  });
  // 적분으로 식힌 것과 같다 (토크 0 으로 600 s): 모형이 한 벌임을 확인
  const integrated = createVitals({ ambientC: 25, jointStartC: start });
  run(integrated, restS, zeros, zeros);
  integrated.jointTempsC().forEach((t, i) => assert.ok(Math.abs(t - v.jointTempsC()[i]) < 0.01, `${i}: ${t}`));
  // 모르는 관절 (null) 은 주변 온도에서 시작 (지어내지 않음)
  assert.deepEqual(createVitals({ ambientC: 25, jointStartC: [null, ...start.slice(1)] }).jointTempsC()[0], 25);
  assert.throws(() => createVitals({ jointStartC: start.slice(1) }));
  assert.throws(() => createVitals({ jointStartC: start, restS: -1 }));
  assert.throws(() => createVitals({ jointStartC: [200, ...start.slice(1)] }));
});

// 개체 차이 (팀장 11/29 02:00): 같은 걸음이면 모든 시뮬 로봇이 같은 온도로 모이던 것을 로봇마다 다르게.
const IDS = ['3fd5a7d0-6b5e-5c2a-9719-56de1b331748', '4dbdb296-c77f-58f7-826e-f5b9bf388590', '62b8a817-d136-5cc2-9648-c38c5224de65',
  '842943c0-5580-5ef1-9ab1-860d9bbaab11', 'a538a961-6021-5b1f-a58b-7ddeb96c9f64', 'ac8eeb65-18d0-566f-81f8-8fe8c38f2503',
  'ada508fd-951c-5fd8-be39-3f86df66e9ad', 'b239246d-e119-5e47-991c-8f9d6fd75404']; // 11/29 02:00 떠 있던 시뮬 로봇 8 대

test('개체 열 계수: 같은 열쇠면 늘 같은 값 (재기동해도 같음)', () => {
  for (const key of [...IDS, 'seed:0', 'seed:7']) assert.deepEqual(individualThermal(key), individualThermal(key));
  assert.throws(() => individualThermal(''));
  assert.throws(() => individualThermal(undefined));
});

test('개체 열 계수: 서로 다른 열쇠 여럿은 범위 안이고 서로 다르다', () => {
  const keys = [...IDS, ...Array.from({ length: 24 }, (_, i) => `seed:${i}`)];
  const got = keys.map(individualThermal);
  for (const g of got) {
    assert.ok(g.ambientC >= SPREAD.ambientC[0] && g.ambientC <= SPREAD.ambientC[1], `주변 ${g.ambientC}`);
    assert.ok(g.heatScale >= SPREAD.heatScale[0] && g.heatScale <= SPREAD.heatScale[1], `발열 ${g.heatScale}`);
  }
  assert.ok(new Set(got.map((g) => `${g.ambientC}/${g.heatScale}`)).size === keys.length, '겹친 쌍 있음');
  const amb = got.map((g) => g.ambientC), heat = got.map((g) => g.heatScale);
  assert.ok(Math.max(...amb) - Math.min(...amb) > 3, `주변 폭 ${Math.min(...amb)}~${Math.max(...amb)}`); // 한쪽에 몰리지 않음
  assert.ok(Math.max(...heat) - Math.min(...heat) > 0.15, `발열 폭 ${Math.min(...heat)}~${Math.max(...heat)}`);
});

test('발열 배율은 heatKps 에 곱해진다 · 범위 밖은 거부', () => {
  const tau = new Array(12).fill(3);
  const a = createVitals({ ambientC: 20, heatScale: 1 }), b = createVitals({ ambientC: 20, heatScale: 1.1 });
  run(a, 10 * 3600, () => tau, zeros); run(b, 10 * 3600, () => tau, zeros);
  const ta = a.jointTempsC(), tb = b.jointTempsC();
  for (let i = 0; i < 12; i++) assert.ok(Math.abs((tb[i] - 20) - 1.1 * (ta[i] - 20)) < 0.05, `관절 ${i}: ${ta[i]} · ${tb[i]}`);
  assert.throws(() => createVitals({ heatScale: 0 }));
  assert.throws(() => createVitals({ heatScale: NaN }));
});

// 11/29 열 계수 다시 잡기 (vitals.mjs THERMAL 주석). 웹 문턱 주의 50 · 경고 60 · 위험 70 °C.
// 트롯 입력: 위 배터리 시험과 같은 2 Hz 흔들림, 진폭 6 N·m (엉덩이 τ² 약 18). 임무 입력: 진폭 5.35 N·m 라
// 뒷 엉덩이 τ² 0.01 + 5.35²/2 = 14.3 · 뒷 허벅지 15.3 으로 8830 데모 임무 몸에서 거꾸로 잰 짐 (RL 엉덩이 14.3 · 허벅지 15.3) 과 같다.
const trot = (amp) => [(k) => STAND_TAU.map((t, i) => t + amp * Math.sin(2 * Math.PI * 2 * k * DT + i)),
  (k) => STAND_TAU.map((_, i) => 3 * Math.cos(2 * Math.PI * 2 * k * DT + i))];
const TROT = trot(6), MISSION = trot(5.35);
const RL_HIP = 9; // SDK 순서 자리 (FR · FL · RR · RL × hip · thigh · calf)
/** marks (초) 마다 관절 12 개 (SDK 순서) 를 찍고, 최고 관절이 문턱에 처음 닿은 분을 잰다 */
function walk(opts, [tau, dq], marks) {
  const v = createVitals(opts), at = {}, first = {};
  let k = 0;
  for (const m of marks) {
    for (const n = Math.round(m / DT); k < n; k++) {
      v.add(tau(k), dq(k), DT);
      if (k % 200 === 0) { const hi = Math.max(...v.jointTempsC()); for (const th of [50, 60, 70]) if (hi >= th && !(th in first)) first[th] = k * DT / 60; }
    }
    at[m] = v.jointTempsC();
  }
  return { at, first };
}
const median = (xs) => { const s = [...xs].sort((p, q) => p - q); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };
const K03 = 'b239246d-e119-5e47-991c-8f9d6fd75404', K05 = 'ac8eeb65-18d0-566f-81f8-8fe8c38f2503'; // runs/fleet8.json

test('정상 개체: 트롯으로 2 시간 걸어도 주의 (50 °C) 아래 · 임무 걸음의 대수 중앙값은 실기 걷기 34~42 °C 안', () => {
  const extremes = [{ ambientC: SPREAD.ambientC[1], heatScale: SPREAD.heatScale[1] }, { ambientC: SPREAD.ambientC[0], heatScale: SPREAD.heatScale[0] }];
  for (const opts of [...IDS.map(individualThermal), ...extremes]) {
    const hi = Math.max(...walk(opts, TROT, [7200]).at[7200]);
    assert.ok(hi < 50, `${JSON.stringify(opts)} 2 시간 ${hi}`);
  }
  const rows = IDS.map((id) => walk(individualThermal(id), MISSION, [1800, 7200]).at);
  const m30 = median(rows.map((r) => Math.max(...r[1800]))), m120 = median(rows.map((r) => Math.max(...r[7200])));
  if (process.env.FH_VITALS_TABLE) console.log(JSON.stringify({ m30, m120 }));
  assert.ok(m30 >= 28 && m30 <= 42, `30 분 중앙값 ${m30}`);
  assert.ok(m120 >= 34 && m120 <= 42, `2 시간 중앙값 ${m120}`);
  // 옛 계수 (엉덩이 a = 1.0e-3) 였다면 같은 임무 걸음 2 시간에 뒷 엉덩이가 주의를 넘었다: 바뀐 것은 계수뿐
  assert.ok(25 + 1.0e-3 * THERMAL.hip.tauS * 14.3 * (1 - Math.exp(-7200 / THERMAL.hip.tauS)) > 50);
});

test('약한 관절: 경고 개체 (K-03) 는 임무 걸음 11 분 안에 경고 60 · 2 시간 동안 위험 70 아래 · RL 엉덩이만', () => {
  const own = individualThermal(K03), { at, first } = walk({ ...own, weak: 'warn' }, MISSION, [600, 7200]);
  assert.ok(first[60] <= 11, `경고까지 ${first[60]} 분`);
  assert.ok(Math.max(...at[7200]) < 70, `2 시간 ${Math.max(...at[7200])}`);
  const plain = walk(own, MISSION, [600, 7200]).at;
  at[7200].forEach((t, i) => { if (i !== RL_HIP) assert.equal(t, plain[7200][i], `관절 ${i} 는 그대로`); });
  assert.equal(at[7200].indexOf(Math.max(...at[7200])), RL_HIP);
});

test('약한 관절: 주의 개체 (K-05) 는 임무 걸음 10 분 안에 주의 50 · 2 시간 동안 경고 60 아래', () => {
  const { at, first } = walk({ ...individualThermal(K05), weak: 'caution' }, MISSION, [600, 7200]);
  assert.ok(first[50] <= 10, `주의까지 ${first[50]} 분`);
  assert.ok(!(60 in first) && Math.max(...at[7200]) < 60, `2 시간 ${Math.max(...at[7200])}`);
});

test('약한 관절: 개체 주변 끝값 (22 · 28 °C) 에서도 단계가 그대로 · 서 있으면 식는다', () => {
  for (const ambientC of SPREAD.ambientC) {
    const warn = Math.max(...walk({ ambientC, weak: 'warn' }, MISSION, [7200]).at[7200]);
    const caution = Math.max(...walk({ ambientC, weak: 'caution' }, MISSION, [7200]).at[7200]);
    assert.ok(warn >= 60 && warn < 70, `warn @${ambientC}: ${warn}`);
    assert.ok(caution >= 50 && caution < 60, `caution @${ambientC}: ${caution}`);
  }
  // 걸은 뒤 서 있기만 하면 (엉덩이 τ² 0.01) 그 관절은 시정수 240 s 로 주변 쪽으로 내려온다: 화면 값은 늘 토크 적분
  const v = createVitals({ ambientC: 25, weak: 'warn' });
  run(v, 1800, ...MISSION);
  const hot = v.jointTempsC()[RL_HIP];
  run(v, 1200, () => STAND_TAU, zeros);
  assert.ok(hot >= 60 && v.jointTempsC()[RL_HIP] < 30, `${hot} → ${v.jointTempsC()[RL_HIP]}`);
});

test('약한 관절: 기본은 없음 · 같은 robot id 와 설정이면 같은 결과 (결정적) · 잘못된 값 거부', () => {
  const own = individualThermal(K03);
  const a = walk({ ...own, weak: 'warn' }, MISSION, [900]).at[900], b = walk({ ...own, weak: 'warn' }, MISSION, [900]).at[900];
  assert.deepEqual(a, b);
  assert.deepEqual(walk(own, MISSION, [900]).at[900], walk({ ...own, weak: null }, MISSION, [900]).at[900]);
  assert.equal(WEAK.joint, 'RL_hip');
  for (const bad of ['', 'danger', 'WARN', 1]) assert.throws(() => createVitals({ weak: bad }));
});

test('약한 관절 재기동: 받은 온도에서 그 관절의 짧은 시정수로 식힌다', () => {
  const start = new Array(12).fill(60), restS = 600, v = createVitals({ ambientC: 25, weak: 'warn', jointStartC: start, restS });
  const t = v.jointTempsC();
  assert.ok(Math.abs(t[RL_HIP] - (25 + 35 * Math.exp(-restS / WEAK.warn.tauS))) < 1e-9, `RL 엉덩이 ${t[RL_HIP]}`);
  assert.ok(Math.abs(t[6] - (25 + 35 * Math.exp(-restS / THERMAL.hip.tauS))) < 1e-9, `RR 엉덩이 ${t[6]}`);
});

test('재기동 식히기는 그 로봇의 개체 주변 온도를 향한다 (restart-keep × 개체 차이)', () => {
  const start = new Array(12).fill(60), restS = 4 * 3600; // 시정수 (최대 약 3000 s) 의 넷 배 넘게 꺼져 있었음
  for (const id of IDS.slice(0, 3)) {
    const k = individualThermal(id), v = createVitals({ ...k, jointStartC: start, restS });
    for (const t of v.jointTempsC()) assert.ok(Math.abs(t - k.ambientC) < 0.6, `${id.slice(0, 8)}: ${t} vs 주변 ${k.ambientC}`);
    const short = createVitals({ ...k, jointStartC: start, restS: 600 }).jointTempsC()[0]; // SDK 0 = FR 엉덩이
    assert.ok(Math.abs(short - (k.ambientC + (60 - k.ambientC) * Math.exp(-600 / THERMAL.hip.tauS))) < 1e-9, `짧게 쉼 ${short}`);
  }
});

test('내보내는 관절 온도는 계약 범위 (1~150 °C) 에서 자른다 · 모형 값은 그대로 이어진다', () => {
  // Codex 11/29: warn 약한 관절에 8 N·m 5 분이면 모형 156.5 °C. 계약 Go2TemperatureReading 은 150 넘으면 null 이라 관절이 사라졌다.
  const v = createVitals({ ambientC: 25, weak: 'warn' }), tau = zeros();
  tau[6] = 8; // MuJoCo 6 = RL 엉덩이
  run(v, 300, () => tau, zeros);
  assert.equal(v.jointTempsC()[RL_HIP], 150);
  run(v, 120, zeros, zeros); // 식히기는 잘리지 않은 모형 값에서: 156.5 → 25 + 131.5·e^(−0.5) ≈ 104.8
  const cooled = v.jointTempsC()[RL_HIP];
  assert.ok(Math.abs(cooled - 104.8) < 2, `${cooled}`); // 모형을 150 에서 잘랐다면 25 + 125·e^(−0.5) ≈ 100.8
  const cold = createVitals({ ambientC: -30 });
  assert.ok(cold.jointTempsC().every((c) => c === 1), `${cold.jointTempsC()}`);
});

// reviewer 11/29 살아남은 뮤테이션 (W1 · W4 · 폭) 을 잡는 시험. 코드 동작은 그대로.
test('약한 관절에는 개체 발열 배율을 곱하지 않는다 (W1) · 다른 관절에는 곱한다', () => {
  const tau = zeros(); tau[6] = 4; tau[9] = 4; // MuJoCo 6 = RL 엉덩이 (약한 관절) · 9 = RR 엉덩이
  const hot = createVitals({ ambientC: 25, heatScale: 1.15, weak: 'warn' }), cold = createVitals({ ambientC: 25, heatScale: 0.85, weak: 'warn' });
  run(hot, 600, () => tau, zeros); run(cold, 600, () => tau, zeros);
  assert.equal(hot.jointTempsC()[RL_HIP], cold.jointTempsC()[RL_HIP]);
  assert.ok(hot.jointTempsC()[6] - cold.jointTempsC()[6] > 0.5, `RR 엉덩이 ${hot.jointTempsC()[6]} · ${cold.jointTempsC()[6]}`); // SDK 6 = RR 엉덩이
});

test('관절 종류별 맞춤: 명목 몸 임무 걸음 2 시간 엉덩이 · 허벅지 · 종아리 최고 (W4)', () => {
  const t = walk({ ambientC: 25 }, MISSION, [7200]).at[7200];
  const kind = (p) => Math.max(...[0, 3, 6, 9].map((l) => t[l + p]));
  [39.24, 34.95, 30.95].forEach((want, p) => assert.ok(Math.abs(kind(p) - want) < 1.5, `종류 ${p}: ${kind(p)} vs ${want}`));
});

test('개체 차이가 온도에 보인다: 8 대 임무 걸음 2 시간 엉덩이 최고 폭 4 °C 이상', () => {
  const hips = IDS.map((id) => { const t = walk(individualThermal(id), MISSION, [7200]).at[7200]; return Math.max(t[0], t[3], t[6], t[9]); });
  assert.ok(Math.max(...hips) - Math.min(...hips) >= 4, `${Math.min(...hips)}~${Math.max(...hips)}`);
});

test('엎드려 관절 힘을 뺀 동안 (resting) 은 실측 엎드림 대기 전력만 준다', () => {
  const lying = createVitals({ socStart: 100 }), standing = createVitals({ socStart: 100 });
  for (let k = 0, n = Math.round(600 / DT); k < n; k++) { lying.add(zeros(), zeros(), DT, true); standing.add(zeros(), zeros(), DT); }
  assert.equal(lying.powerW(), BATTERY.restingW);
  const expected = 100 - 100 * BATTERY.restingW * 600 / 3600 / BATTERY.capacityWh;
  assert.ok(Math.abs(lying.soc() - expected) < 1e-9 && lying.soc() > standing.soc(), `${lying.soc()} vs ${expected}`);
});

// S16 (11/29): 충전 · 빈 배터리. 충전 중에는 SoC 가 충전기 전류만큼 오르고 100 에서 멈춘다. 0 이면 empty().
const CHARGE_PCT_PER_H = 100 * CHARGER.currentA / CHARGER.capacityAh; // 3.5 A ÷ 8 Ah → 43.75 %/h
test('충전 중에는 SoC 가 충전기 전류 (3.5 A · 8 Ah) 만큼 오른다 · 몸 전력은 빼지 않는다', () => {
  assert.equal(CHARGE_PCT_PER_H, 43.75);
  const v = createVitals({ socStart: 10 });
  v.setCharging(true);
  assert.equal(v.charging(), true);
  const tauW = (k) => STAND_TAU.map((t, i) => t + 6 * Math.sin(2 * Math.PI * 2 * k * DT + i));
  const dqW = (k) => STAND_TAU.map((_, i) => 3 * Math.cos(2 * Math.PI * 2 * k * DT + i));
  run(v, 3600, tauW, dqW);
  assert.ok(Math.abs(v.soc() - (10 + CHARGE_PCT_PER_H)) < 1e-6, `${v.soc()}`);
});

test('충전은 100 % 에서 멈춘다 · 끄면 다시 준다', () => {
  const v = createVitals({ socStart: 90 });
  v.setCharging(true);
  run(v, 3600, () => STAND_TAU, zeros);
  assert.equal(v.soc(), 100);
  v.setCharging(false);
  assert.equal(v.charging(), false);
  run(v, 60, () => STAND_TAU, zeros);
  assert.ok(v.soc() < 100, `${v.soc()}`);
  assert.throws(() => v.setCharging(1));
});

test('빈 배터리: SoC 0 이면 empty() · 조금이라도 남거나 충전으로 오르면 아님', () => {
  assert.equal(createVitals({ socStart: 0 }).empty(), true);
  assert.equal(createVitals({ socStart: 0.5 }).empty(), false);
  const v = createVitals({ socStart: 0.001 });
  run(v, 60, () => STAND_TAU, zeros);
  assert.equal(v.soc(), 0);
  assert.equal(v.empty(), true);
  v.setCharging(true);
  run(v, 10, () => STAND_TAU, zeros);
  assert.equal(v.empty(), false);
});

// 데모 압축 시계 (mai 11/30 21:05): timeScale 배로 배터리만 빨리 닳고 빨리 찬다. 관절 온도는 그대로.
test('timeScale 30: 같은 물리 걸음에 배터리가 30 배 닳고 30 배 찬다 · 온도는 같다', () => {
  const tau = new Array(12).fill(5), w = new Array(12).fill(2);
  const one = createVitals({ socStart: 80 }), fast = createVitals({ socStart: 80, timeScale: 30 });
  for (let i = 0; i < 100; i++) { one.add(tau, w, 0.02); fast.add(tau, w, 0.02); }
  assert.ok(Math.abs((80 - fast.soc()) - 30 * (80 - one.soc())) < 1e-6, `${80 - fast.soc()} vs ${30 * (80 - one.soc())}`);
  assert.deepEqual(fast.jointTempsC(), one.jointTempsC());
  const c1 = createVitals({ socStart: 10 }), c30 = createVitals({ socStart: 10, timeScale: 30 });
  c1.setCharging(true); c30.setCharging(true);
  for (let i = 0; i < 100; i++) { c1.add(tau, w, 0.02); c30.add(tau, w, 0.02); }
  assert.ok(Math.abs((c30.soc() - 10) - 30 * (c1.soc() - 10)) < 1e-6);
  assert.throws(() => createVitals({ timeScale: 0 }));
  assert.throws(() => createVitals({ timeScale: 121 }));
});

test('예행 고장 (lockstep fault): 셀 이상은 그 % 로 떨어지고, 식힘 이상은 그 뒤 RL 엉덩이만 더 오른다', () => {
  const tau = Array(12).fill(6), w = Array(12).fill(1);
  const base = createVitals({ socStart: 80, ambientC: 25 }), hurt = createVitals({ socStart: 80, ambientC: 25 });
  hurt.fault('cell', 12);
  assert.ok(Math.abs(hurt.soc() - 12) < 1e-9);
  hurt.fault('cell', 50);  // 이미 아래면 그대로
  assert.ok(Math.abs(hurt.soc() - 12) < 1e-9);
  hurt.fault('cooling', 'warn');
  for (let i = 0; i < 6000; i++) { base.add(tau, w, 0.05); hurt.add(tau, w, 0.05); }
  const b = base.jointTempsC(), h = hurt.jointTempsC();
  assert.ok(Math.max(...h) - Math.max(...b) > 10, `${Math.max(...h)} vs ${Math.max(...b)}`);
  assert.equal(h.filter((c, i) => Math.abs(c - b[i]) > 1e-9).length, 1);  // 한 관절만
  assert.throws(() => hurt.fault('cooling', 'hot'));
  assert.throws(() => hurt.fault('cell', 120));
});

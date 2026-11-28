// 시뮬 배터리 · 관절 온도 모형 (vitals.mjs). 물리 없이 토크 · 속도 입력만으로 잰다. FH_SIM_SRC 필요 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BATTERY, THERMAL, SDK_FROM_MJ, POWER_WINDOW_S, AMBIENT_C, SPREAD, individualThermal, createVitals, sdkOrder } from '../vitals.mjs';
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

test('같은 τ² 로 30 분 걸어도 8 대가 모두 주의 (50 °C 넘음) 로 가지 않는다', () => {
  // 명목 (주변 25 °C · 배율 1) 이면 30 분 뒤 고관절 약 52.5 °C 로 8 대 모두 주의가 되는 입력 (11/29 02:00 관제 모습).
  const tau = new Array(12).fill(4.5), seconds = 1800;
  const hipMax = (v) => Math.max(...[0, 3, 6, 9].map((i) => v.jointTempsC()[i])); // SDK 순서 엉덩이
  const flat = IDS.map(() => { const v = createVitals({ ambientC: AMBIENT_C }); run(v, seconds, () => tau, zeros); return hipMax(v); });
  assert.ok(flat.every((t) => t > 50 && Math.abs(t - flat[0]) < 1e-9), `명목 ${flat}`);
  const rows = IDS.map((id) => { const k = individualThermal(id), v = createVitals(k); run(v, seconds, () => tau, zeros); return { id: id.slice(0, 8), ...k, hip: +hipMax(v).toFixed(2) }; });
  const over = rows.filter((r) => r.hip > 50).length, hips = rows.map((r) => r.hip);
  if (process.env.FH_VITALS_TABLE) console.log(JSON.stringify({ flat: +flat[0].toFixed(2), over, rows }));
  assert.ok(over < IDS.length, `50 넘은 대수 ${over}/${IDS.length}`);
  assert.ok(Math.max(...hips) - Math.min(...hips) > 4, `고관절 폭 ${Math.min(...hips)}~${Math.max(...hips)}`);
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

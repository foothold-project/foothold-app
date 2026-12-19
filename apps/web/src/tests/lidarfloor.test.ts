// 팀장 12/08 「라이다 점이 바닥에서 떠 있음」: 실기 라이다 칸 바닥(격자 · 바닥 색)을 고정 몸 0.3 m 대신 받은 관절각 · 기울기로 구한 몸 높이에서.
// 선 자세 · 자세 없음 · 시뮬은 옛 값 그대로(회귀 0), 엎드림 · 앉음은 바닥 점이 바닥 띠(BANDS 첫 줄 0.1 m 아래)에 들어와야 한다.
import { describe, expect, it } from 'vitest';
import { FLOOR_DZ, FLOOR_HI, FLOOR_LO, JOINT_STALE_MS, floorDz } from '../lidar3d';
import { bodyLift, type Pose } from '../go2model';
import { BANDS, levelOf, STEP } from '../heightcolor';

const STAND = [-0.1, 0.8, -1.5, 0.1, 0.8, -1.5, -0.1, 1, -1.5, 0.1, 1, -1.5];
/** 12/08 13:11 Go2 앱 기록(go2x-check-1310/shots/a-log.txt) 엎드림 관절각 · 자세 그대로 */
const LIE: Pose = { q: [-0.034, 1.2723, -2.7249, 0.0348, 1.272, -2.7248, -0.4031, 1.2966, -2.7241, 0.4032, 1.2966, -2.7241],
  wxyz: [0.9620240593658631, 0.01394371250773248, -0.050083154129967764, 0.26796820661250464] };
/** 앉음: 실기 관절 기록이 없어 지은 자세 · 뒷다리 접고(허벅지 1.9 · 종아리 −2.6) 앞다리 펴고 몸 앞이 0.45 rad 들림 */
const SIT: Pose = { q: [-0.1, 0.3, -1.3, 0.1, 0.3, -1.3, -0.1, 1.9, -2.6, 0.1, 1.9, -2.6],
  wxyz: [Math.cos(-0.45 / 2), 0, Math.sin(-0.45 / 2), 0] };
const stand: Pose = { q: STAND, wxyz: [1, 0, 0, 0] };

/** 같은 odom 판의 바닥 점(z 0 · 몸 원점은 바닥 위 h = pose z)이 바닥 띠(BANDS 첫 줄)에 드는지 · 바닥 아래로 꺼져 숨는 점(0 단계 아래)도 아닌지 */
const floorBand = (h: number, dz: number) => { const floor = h + dz; return levelOf(0, floor) * STEP < BANDS[0][0] && 0 >= floor - 0.1; };

describe('라이다 칸 바닥 = 몸 z − 받은 자세의 몸 높이(실기만)', () => {
  it('선 자세 · 자세 없음 · 시뮬은 옛 FLOOR_DZ 그대로(회귀 0)', () => {
    expect(bodyLift(stand)!).toBeGreaterThanOrEqual(FLOOR_HI);
    expect(floorDz(stand, true)).toBe(FLOOR_DZ);
    expect(floorDz(null, true)).toBe(FLOOR_DZ);
    expect(floorDz(LIE, false)).toBe(FLOOR_DZ);   // 시뮬 · 데모 판은 자리 z = 바닥 + 0.3 으로 옴(simsense)
    expect(floorDz({ q: STAND.map((v) => v + 0.02), wxyz: [1, 0, 0, 0] }, true)).toBe(FLOOR_DZ);   // 선 채 관절 떨림
  });
  it('엎드림(실기록 관절각): 몸 높이 0.05~0.12 m · 바닥 점이 바닥 띠에(옛 값은 0.2 m 넘게 떠 다른 색)', () => {
    const h = bodyLift(LIE)!;
    expect(h).toBeGreaterThan(0.05); expect(h).toBeLessThan(0.12);
    expect(floorDz(LIE, true)).toBeCloseTo(-h, 6);
    expect(floorBand(h, floorDz(LIE, true))).toBe(true);
    expect(floorBand(h, FLOOR_DZ)).toBe(false);   // 고치기 전: 바닥 점이 바닥 띠 밖
    expect(floorBand(0.065, floorDz(LIE, true))).toBe(true);   // 같은 기록의 몸 높이 보고 0.065 m 가 pose z 여도(셈과 2 cm 차) 바닥 띠 안
  });
  it('앉음: 엎드림과 선 자세 사이 · 바닥 점이 바닥 띠에', () => {
    const h = bodyLift(SIT)!;
    expect(h).toBeGreaterThan(bodyLift(LIE)!); expect(h).toBeLessThan(bodyLift(stand)!);
    expect(floorBand(h, floorDz(SIT, true))).toBe(true);
  });
  it('FLOOR_LO ~ FLOOR_HI 사이는 이어서(일어서는 동안 격자가 튀지 않음)', () => {
    const at = (k: number) => { const q = LIE.q.map((v, i) => v + (STAND[i] - v) * k); return [bodyLift({ q, wxyz: [1, 0, 0, 0] })!, floorDz({ q, wxyz: [1, 0, 0, 0] }, true)] as const; };
    let prev = at(0)[1];
    for (let k = 0.01; k <= 1.0001; k += 0.01) {
      const [h, dz] = at(k);
      expect(Math.abs(dz - prev)).toBeLessThan(0.03);
      if (h <= FLOOR_LO) expect(dz).toBeCloseTo(-h, 6);
      prev = dz;
    }
    expect(prev).toBe(FLOOR_DZ);
  });
  it('관절 끊김(새 표본 JOINT_STALE_MS 넘게 없음) · NaN · 빈 값이면 기본 높이(Codex 19:21 막음)', () => {
    expect(JOINT_STALE_MS).toBe(500);
    expect(floorDz(LIE, true, 0)).toBeCloseTo(-bodyLift(LIE)!, 6);
    expect(floorDz(LIE, true, JOINT_STALE_MS)).toBeCloseTo(-bodyLift(LIE)!, 6);
    expect(floorDz(LIE, true, JOINT_STALE_MS + 1)).toBe(FLOOR_DZ);   // 붙든 엎드림이라도 끊기면 기본
    expect(floorDz(LIE, true, Infinity)).toBe(FLOOR_DZ);   // 받은 적 없음
    expect(floorDz({ q: LIE.q.map((v, i) => (i === 4 ? NaN : v)), wxyz: LIE.wxyz }, true)).toBe(FLOOR_DZ);
    expect(floorDz({ q: LIE.q, wxyz: [NaN, 0, 0, 0] }, true)).toBe(FLOOR_DZ);   // 파서를 거치지 않은 IMU NaN → 격자 z 유한
    expect(floorDz({ q: [], wxyz: LIE.wxyz }, true)).toBe(FLOOR_DZ);
    expect(floorDz({ q: LIE.q, wxyz: [] }, true)).toBe(FLOOR_DZ);
  });
});

// Codex 19:54 막음: 같은 표본으로 다시 그리거나 칸을 다시 열어도 붙든 자세를 새 표본으로 세지 않게, poseLast 가 실제 표본 시각(at)과 무효 표시(−Infinity)를 넘긴다
import { vi } from 'vitest';
import { rt } from '../rt';
import { poseLast, resetPoseTracks } from '../proto/u5';
import { JOINTS } from '../go2model';
describe('poseLast 표본 시각 · 무효 표본', () => {
  it('같은 표본을 다시 읽으면 at 그대로 · NaN · 빈 배열 보고면 at −Infinity(모형 자세는 마지막 값)', () => {
    resetPoseTracks();
    let obs: { state: unknown; stateAt: number } = { state: null, stateAt: 0 };
    const get = vi.spyOn(rt, 'get').mockImplementation(((id: string) => (id === 'fx' ? obs : { state: null, stateAt: -Infinity })) as never);
    const report = (q: number[], age_s: number) => ({ connection: 'ONLINE', robot_info: { joints: { names: JOINTS, positions: q, age_s }, quaternion: { wxyz: LIE.wxyz } } });
    const t0 = rt.now();
    obs = { state: report(LIE.q, 0.05), stateAt: t0 };
    const a = poseLast('fx')!;
    expect(a.at).toBeCloseTo(t0 - 50, 6);
    obs = { state: report(LIE.q, 0.35), stateAt: t0 + 300 };   // 같은 표본이 다시 옴(나이만 늚)
    expect(poseLast('fx')!.at).toBeCloseTo(t0 - 50, 6);
    expect(floorDz(poseLast('fx'), true, rt.now() - (t0 - 50) + 600)).toBe(FLOOR_DZ);
    for (const bad of [LIE.q.map((v, i) => (i ? v : NaN)), []]) {
      obs = { state: report(bad, 0), stateAt: t0 + 400 };
      const p = poseLast('fx')!;
      expect(p.q).toEqual(LIE.q);   // 모형은 마지막 정상 자세
      expect(p.at).toBe(-Infinity);
    }
    get.mockRestore(); resetPoseTracks();
  });
});

// 12/03 팀장 04:35 「로봇 뷰와 관제 타일의 로봇이 다리를 갑자기 오므리거나 순간 튄다」:
// (1) 서버 state 가 1 초 넘게 묵으면 관절이 null 이 되어 선 자세 · 걷기 기록으로 바로 바뀌었다 → poseTrack 이 JOINT_HOLD_MS 동안 마지막 값 유지
// (2) 몸 기울기는 보간 없이 받은 값 그대로 → 관절과 같은 시계로 잇기
// (3) 갈래 전환(관절 ↔ 걷기 · 엎드림 · 선 자세)이 그 틀에 바로 → blendStep 이 POSE_BLEND_MS 에 걸쳐 옮김
import { describe, expect, it } from 'vitest';
import u5 from '../proto/u5.tsx?raw';
import u4 from '../screens/u4/robotu4.tsx?raw';
import { JOINT_HOLD_MS, poseTrack } from '../proto/u5';
import { POSE_BLEND_MS, blendStep, legGoal, type PoseBlend } from '../proto/tileview';
import { STAND } from '../screens/u4/go2view';

const A = [...STAND], B = STAND.map((v) => v + 0.3), PITCH = [Math.cos(0.2), 0, Math.sin(0.2), 0];
describe('모형 튐(12/03)', () => {
  it('관절이 빠져도 JOINT_HOLD_MS 동안 마지막 자세 · 기울기 유지(기본 자세로 되돌리지 않음)', () => {
    const f = poseTrack();
    f(A, PITCH, 0); f(B, PITCH, 100);
    expect(f(B, PITCH, 400).q![0]).toBeCloseTo(B[0]);
    const held = f(null, null, 1500);                 // 서버 묵음(1.1 s 넘음)
    expect(held.q![0]).toBeCloseTo(B[0]); expect(held.tilt![2]).toBeCloseTo(PITCH[2]);
    expect(f(null, null, 400 + JOINT_HOLD_MS - 1).q).not.toBeNull();
    expect(f(null, null, 400 + JOINT_HOLD_MS + 1)).toEqual({ q: null, tilt: null });   // 오래 끊기면 놓음
  });
  it('묵음 뒤 새 값: 붙든 자세에서 이어 옮김(한 틀에 튀지 않음)', () => {
    const f = poseTrack();
    f(A, null, 0); f(B, null, 100); f(null, null, 1200);
    const first = f(A, null, 1300).q!;                // 1.2 s 만에 온 값
    expect(first[0]).toBeCloseTo(B[0]);               // 도착 틀은 붙든 자세 그대로
    expect(f(A, null, 1300 + 400).q![0]).toBeCloseTo(A[0]);
  });
  it('기울기도 보간(받은 값으로 한 번에 뛰지 않음)', () => {
    const f = poseTrack();
    f(A, [1, 0, 0, 0], 0); f(A, [1, 0, 0, 0], 100);
    const mid = f(A, PITCH, 200).tilt!;
    expect(mid[2]).toBeCloseTo(0);                    // 도착 틀은 앞 값
    expect(f(A, PITCH, 250).tilt![2]).toBeGreaterThan(0.01);
    expect(f(A, PITCH, 600).tilt![2]).toBeCloseTo(PITCH[2]);
  });
  it('갈래 전환은 POSE_BLEND_MS 에 걸쳐 · 틀마다 다리 각 변화 상한', () => {
    const st: PoseBlend = {}, q = STAND.map((v, i) => v + (i % 3 === 2 ? 0.9 : 0.2));
    blendStep(st, 'q', legGoal('q', q, null, 0), PITCH, 0);
    const before = st.d!.slice();
    let prev = before, worst = 0;
    for (let ms = 16; ms <= POSE_BLEND_MS + 32; ms += 16) {   // 관절이 끊겨 선 자세로(옛: 한 틀에 0.9 rad)
      blendStep(st, 'rest', legGoal('rest', null, null, ms / 1000), null, ms / 1000);
      worst = Math.max(worst, ...st.d!.map((v, i) => Math.abs(v - prev[i]))); prev = st.d!;
    }
    expect(worst).toBeLessThan(0.1);
    expect(st.d!.every((v) => Math.abs(v) < 1e-9)).toBe(true);   // 끝은 선 자세
    expect(st.tilt).toBeNull();
  });
  it('관제 타일 · 로봇 탭 큰 보기는 같은 poseNow', () => {
    expect(u5).toMatch(/\.\.\.poseNow\(id\)/); expect(u4).toMatch(/\.\.\.poseNow\(id\)/);
    expect(u4).not.toMatch(/jointLerp\(\)/);
  });
});

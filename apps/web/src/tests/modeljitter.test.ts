// 12/03 팀장 04:35 「로봇 뷰와 관제 타일의 로봇이 다리를 갑자기 오므리거나 순간 튄다」:
// (1) 서버 state 가 1 초 넘게 묵으면 관절이 null 이 되어 선 자세 · 걷기 기록으로 바로 바뀌었다 → poseTrack 이 마지막 값을 계속 유지(04:58: 5 s 넘는 묵음에도 선 자세로 되돌리지 않음)
// (2) 몸 기울기는 보간 없이 받은 값 그대로 → 관절과 같은 시계로 잇기
// (3) 갈래 전환(관절 ↔ 걷기 · 엎드림 · 선 자세)이 그 틀에 바로 → blendStep 이 POSE_BLEND_MS 에 걸쳐 옮김
import { describe, expect, it } from 'vitest';
import u5 from '../proto/u5.tsx?raw';
import u4 from '../screens/u4/robotu4.tsx?raw';
import { poseTrack } from '../proto/u5';
import { POSE_BLEND_MS, blendStep, legGoal, type PoseBlend } from '../proto/tileview';
import { STAND } from '../screens/u4/go2view';

const A = [...STAND], B = STAND.map((v) => v + 0.3), PITCH = [Math.cos(0.2), 0, Math.sin(0.2), 0];
describe('모형 튐(12/03)', () => {
  it('관절이 빠져도 시간과 상관없이 마지막 자세 · 기울기 유지(기본 자세로 되돌리지 않음)', () => {
    const t = poseTrack(), f = t.now;
    f(A, PITCH, 0); f(B, PITCH, 100);
    expect(f(B, PITCH, 400).q![0]).toBeCloseTo(B[0]);
    for (const at of [1500, 5401, 30_400, 600_000]) {   // 1 s · 5 s · 30 s · 10 분 묵음
      const held = f(null, null, at);
      expect(held.q![0]).toBeCloseTo(B[0]); expect(held.tilt![2]).toBeCloseTo(PITCH[2]);
    }
    expect(t.last(null, null)).toEqual({ q: B, tilt: PITCH });   // 라이다 · 가운데 3D 가 읽는 마지막 받은 값
    expect(poseTrack().now(null, null, 0)).toEqual({ q: null, tilt: null });   // 받은 적 없으면 없음(갈래 규칙대로)
  });
  it('묵음 뒤 새 값: 붙든 자세에서 이어 옮김(한 틀에 튀지 않음)', () => {
    const f = poseTrack().now;
    f(A, null, 0); f(B, null, 100); f(null, null, 30_100);
    const first = f(A, null, 30_200).q!;              // 30 s 만에 온 값
    expect(first[0]).toBeCloseTo(B[0]);               // 도착 틀은 붙든 자세 그대로
    expect(f(A, null, 30_200 + 400).q![0]).toBeCloseTo(A[0]);
  });
  it('기울기도 보간(받은 값으로 한 번에 뛰지 않음)', () => {
    const f = poseTrack().now;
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
    // 라이다 뷰 · 미니 라이다 · 가운데 3D 도 같은 추적기의 마지막 받은 자세(04:58)
    expect(u4).toMatch(/const shown = poseLast\(r\.id\)/); expect(u4).toMatch(/<Stage r=\{r\} q=\{shown\?\.q \?\? null\} tilt=\{shown\?\.wxyz \?\? null\}/);
    expect(u4.match(/go2=\{shown\}/g)?.length).toBe(4);   // 지도 없는 실기의 지도 칸 3D 도 같은 자세(12/05) · 스캔 지도 3DGS 를 깐 지도 칸 3D 도(12/06) expect(u4).not.toMatch(/go2=\{pose\}/);
  });
});

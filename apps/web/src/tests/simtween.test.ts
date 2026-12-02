// 시뮬 · 데모 보고 사이 잇기(팀장 12/02 15:20 「툭툭 끊긴다 · 바닥이 밀린다」): 새 값이 오면 보이는 값에서 새 값까지 앞 보고 간격 동안 곧게
import { describe, expect, it } from 'vitest';
import { tween, tweenQuat } from '../screens/u4/go2view';

describe('tween', () => {
  it('첫 값은 바로 · 다음 값은 앞 보고 간격(100 ms)에 걸쳐 곧게 · 끝나면 그 값', () => {
    const t = tween();
    expect(t([0, 0], 0)).toEqual([0, 0]);
    expect(t([0, 0], 50)).toEqual([0, 0]);           // 같은 값(다시 그림): 움직임 없음
    expect(t([1, 2], 100)).toEqual([0, 0]);          // 새 값이 온 순간은 아직 앞 자리
    expect(t([1, 2], 150)![0]).toBeCloseTo(0.5, 6);  // 앞 새 값과의 간격 100 ms 의 반
    expect(t([1, 2], 200)).toEqual([1, 2]);
    expect(t([1, 2], 900)).toEqual([1, 2]);
  });
  it('가는 도중 새 값: 지금 보이는 자리에서 다시 · 각도 칸은 짧은 쪽으로 감음 · 값이 없어지면 잊음', () => {
    const t = tween(250, [0]);
    t([3.1], 0);
    t([-3.1], 100);
    const mid = t([-3.1], 150)![0];
    expect(Math.abs(mid)).toBeGreaterThan(3.1);       // π 를 넘어 짧게 돈다(반 바퀴 거꾸로 돌지 않음)
    expect(t(null, 160)).toBeNull();
    expect(t([0.5], 170)).toEqual([0.5]);
  });
  it('느린 그리기(5 · 8 · 10 fps)에서 틀마다 새 보고가 와 있어도 멈추지 않음 · 틀 수가 아니라 시계로', () => {
    for (const fps of [5, 8, 10]) {
      const t = tween();
      let prev: number[] | null = null, still = 0, pairs = 0;
      for (let n = 0; n < 40; n++) {
        const now = (1000 * n) / fps, v = [Math.floor(now / 100) * 0.1];   // 10 Hz 보고 · 값이 계속 바뀜
        const s = t(v, now)!;
        if (prev && n > 1) { pairs++; if (Math.abs(s[0] - prev[0]) < 1e-9) still++; }
        prev = s;
      }
      expect(still / pairs).toBe(0);
    }
  });
  it('사원수는 같은 반구로 맞춰 잇고 길이 1', () => {
    const q = tweenQuat();
    q([1, 0, 0, 0], 0);
    q([-1, 0, 0, 0], 100);                           // 같은 자세(부호만 반대)
    const m = q([-1, 0, 0, 0], 150)!;
    expect(Math.abs(m[0])).toBeCloseTo(1, 6);
    expect(Math.hypot(...m)).toBeCloseTo(1, 9);
  });
});

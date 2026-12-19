// FIX-LIST 17 · H11: 기록 관절 재현에서 몸 자리(base.xyz) · 방향(yaw)을 무대 오돔으로 넘겨 바닥 점이 몸과 함께 흐름
import { describe, expect, it } from 'vitest';
import { replayOdom } from '../screens/simhistory';
import { gridSeen, odomGrid } from '../screens/u4/go2view';

describe('기록 재현 오돔(FIX-LIST 17)', () => {
  it('base.xyz · wxyz → 자리 · yaw', () => {
    const half = Math.SQRT1_2;   // z 축 90° 돈 자세
    const o = replayOdom({ xyz: [1.5, -2, 0.3], wxyz: [half, 0, 0, half] });
    expect(o.x).toBe(1.5); expect(o.y).toBe(-2); expect(o.yaw).toBeCloseTo(Math.PI / 2, 6);
  });
  it('자리가 없거나 깨졌으면 방향만(지어내지 않음)', () => {
    expect(replayOdom({ xyz: null, wxyz: [1, 0, 0, 0] })).toEqual({ yaw: 0, x: null, y: null });
    expect(replayOdom({ xyz: [Number.NaN, 0, 0], wxyz: [1, 0, 0, 0] }).x).toBeNull();
  });
  it('몸이 앞으로 1 m 가면 바닥 점 판이 그만큼 뒤로 감(점 배경이 움직임)', () => {
    const a = odomGrid(replayOdom({ xyz: [0, 0, 0], wxyz: [1, 0, 0, 0] })), b = odomGrid(replayOdom({ xyz: [1, 0, 0], wxyz: [1, 0, 0, 0] }));
    const p: [number, number] = [0, 0];
    expect(gridSeen(p, { x: a.off![0], z: a.off![1], th: a.th })).not.toEqual(gridSeen(p, { x: b.off![0], z: b.off![1], th: b.th }));
  });
});

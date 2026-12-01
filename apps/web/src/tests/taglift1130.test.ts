// W67 넘은 관절 라벨 겹침 없음(팀장 11/30 12:58 · 48.png): 같은 쪽 라벨은 위로 비켜 gap 이상 띄움
import { describe, expect, it } from 'vitest';
import { tagLift } from '../screens/u4/go2view';

describe('tagLift', () => {
  it('뒤 두 고관절이 거의 같은 자리(430 · 432) → 위 라벨이 34 이상 위로 · 아래 라벨은 그대로', () => {
    const ys = [430, 432], d = tagLift(ys, 34), top = ys.map((y, i) => y - d[i]);
    expect(d[1]).toBe(0);
    expect(Math.abs(top[0] - top[1])).toBeGreaterThanOrEqual(34);
  });
  it('이미 떨어져 있으면 그대로 · 셋이 몰리면 차례로 쌓음', () => {
    expect(tagLift([100, 300], 34)).toEqual([0, 0]);
    const ys = [500, 505, 510], d = tagLift(ys, 34), top = ys.map((y, i) => y - d[i]).sort((a, b) => a - b);
    expect(top[1] - top[0]).toBeGreaterThanOrEqual(34); expect(top[2] - top[1]).toBeGreaterThanOrEqual(34);
    expect(d.every((v) => v >= 0)).toBe(true);
  });
});

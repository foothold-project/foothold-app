// W67 넘은 관절 라벨 겹침 없음(팀장 11/30 12:58 · 48.png): 같은 쪽 라벨은 위로 비켜 gap 이상 띄움
import { describe, expect, it } from 'vitest';
import { jointTagBox, tagLift } from '../screens/u4/go2view';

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

describe('관절 꼬리표 경계', () => {
  it('왼쪽과 오른쪽의 앵커는 보이는 방향으로 꼬리표를 바꾼다', () => {
    const tag = { y: 540, w: 192, h: 28 };
    expect(jointTagBox({ ...tag, x: -40, left: true }, 0, 758, 898, [])).toEqual({ ...tag, x: 8, y: 501 });
    expect(jointTagBox({ ...tag, x: 757, left: false }, 0, 758, 898, [])).toEqual({ ...tag, x: 539, y: 501 });
  });
  it('모서리에서 단추와 먼저 놓인 꼬리표를 피하면서 폭과 높이를 유지한다', () => {
    const anchor = { x: 749, y: 8, w: 192, h: 28, left: false };
    const control = { x: 500, y: 12, w: 220, h: 38 };
    const first = jointTagBox(anchor, 0, 758, 898, [control]);
    const second = jointTagBox(anchor, 0, 758, 898, [control, first]);
    expect(first).toEqual({ x: 531, y: 56, w: 192, h: 28 });
    expect(second).toEqual({ x: 531, y: 90, w: 192, h: 28 });
  });
});

// @vitest-environment node
// W98 (app-lx 11/30 17:58): 몸이 수직을 넘는 자세(뒷발로 서기 · 하트 · 인사)에서 yawOf 가 π 뒤집히지 않음
import { describe, expect, it } from 'vitest';
import { tiltOf, yawOf } from '../go2model';

type Q = [number, number, number, number];
const mul = ([a, b, c, d]: Q, [e, f, g, h]: Q): Q => [a * e - b * f - c * g - d * h, a * f + b * e + c * h - d * g, a * g - b * h + c * e + d * f, a * h + b * g - c * f + d * e];
const ax = (x: number, y: number, z: number, deg: number): Q => { const t = (deg * Math.PI) / 360; return [Math.cos(t), x * Math.sin(t), y * Math.sin(t), z * Math.sin(t)]; };
/** 방향 → 앞뒤(코 들기 +) → 옆 차례 자세 wxyz */
const pose = (yaw: number, pitch: number, roll = 0) => mul(mul(ax(0, 0, 1, yaw), ax(0, 1, 0, -pitch)), ax(1, 0, 0, roll));
const deg = (r: number) => (r * 180) / Math.PI;
const near = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('yawOf 수직 넘는 자세', () => {
  it('보통 자세는 옛 식 그대로', () => {
    for (const [y, p, r] of [[30, 0, 0], [30, 10, 5], [-120, 40, -15], [170, 60, 10], [30, 0, 80]]) expect(near(deg(yawOf(pose(y, p, r))), y)).toBeLessThan(1e-6);
  });
  it('코를 들어 90° 를 넘어도(뒷발로 서기 · 하트 · 인사) 방향이 이어짐', () => {
    for (const y of [30, -150, 170]) {
      let last = deg(yawOf(pose(y, 0)));
      for (let p = 0; p <= 130; p += 1) {   // 0 → 130° 를 1° 씩 (3 초 동작 한 번)
        const now = deg(yawOf(pose(y, p, 3)));
        expect(near(now, y), `${y} ${p}`).toBeLessThan(p < 70 ? 1e-6 : 3.5);   // 수직 가까이는 방향과 옆 3° 가 한 축(짐벌) · 옆 기울기만큼까지
        expect(near(now, last), `${y} ${p}`).toBeLessThan(1.5);
        last = now;
      }
    }
  });
  it('코를 숙여 -90° 를 넘어도 같음 · 기울기에는 방향이 남지 않음', () => {
    expect(near(deg(yawOf(pose(45, -110))), 45)).toBeLessThan(1e-6);
    const t = tiltOf(pose(45, 110, 2)), w: Q = [t.w, t.x, t.y, t.z];
    expect(near(deg(yawOf(w)), 0)).toBeLessThan(1e-6);
  });
});

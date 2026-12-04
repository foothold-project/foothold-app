// 지도 편집 점 정리(시안 u7_5 「떠 있는 점 N 지움」 · 조정 12/05 00:27): 떠 있는 작은 벽 덩어리만 지우고 벽 · 벽 끝 · 미확인 가장자리는 그대로
import { describe, expect, it } from 'vitest';
import { STRAY_MAX, cleanStrays } from '../screens/u7/strays';

const W = 0, F = 180, U = 240;
const img = (rows: number[][]) => { const h = rows.length, w = rows[0].length, a = new Uint8ClampedArray(w * h * 4);
  rows.flat().forEach((v, i) => { a[i * 4] = a[i * 4 + 1] = a[i * 4 + 2] = v; a[i * 4 + 3] = 255; }); return { a, w, h }; };
const red = (a: Uint8ClampedArray) => [...a].filter((_, i) => i % 4 === 0);

describe('점 정리', () => {
  it('빈 곳 한가운데 점 · 두 화소 덩어리는 지움 · 긴 벽은 그대로', () => {
    const { a, w, h } = img([
      [F, F, F, F, F, F, F, F],
      [F, W, F, F, F, F, F, F],
      [F, F, F, F, W, W, F, F],
      [F, F, F, F, F, F, F, F],
      [W, W, W, W, W, W, W, W],
      [F, F, F, F, F, F, F, F]]);
    expect(cleanStrays(a, w, h)).toBe(3);
    expect(red(a).slice(0, 32).every((v) => v === F)).toBe(true);
    expect(red(a).slice(32, 40)).toEqual(Array(8).fill(W));
  });
  it('미확인 · 그림 끝에 닿은 점과 STRAY_MAX 보다 큰 덩어리는 그대로', () => {
    const big = Array.from({ length: STRAY_MAX + 1 }, () => W);
    const { a, w, h } = img([
      [W, F, F, F, F, F, F, F, F, F],
      [F, F, U, W, F, F, F, F, F, F],
      [F, F, F, F, F, F, F, F, F, F],
      [F, ...big, F, F],
      [F, F, F, F, F, F, F, F, F, F]]);
    const before = red(a);
    expect(cleanStrays(a, w, h)).toBe(0);
    expect(red(a)).toEqual(before);
  });
  it('지운 화소는 둘레 빈 곳 색(그림 결 그대로)', () => {
    const { a, w, h } = img([[F, F, F], [F, W, F], [F, F, F]]);
    a[0] = 170; a[1] = 160; a[2] = 150;
    cleanStrays(a, w, h);
    expect([...a.slice(16, 20)]).toEqual([170, 160, 150, 255]);
  });
});

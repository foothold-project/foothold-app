// W5 재검 u7_3 · u7_4: 지도 정보 해상도가 「0.2857142857142857 m/칸」 처럼 반올림 없이 나옴 → 소수 둘째 자리까지(뒤 0 은 뺌 · 조정 12/04 01:33)
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import src from '../screens/maps.tsx?raw';

describe('지도 정보 해상도 반올림', () => {
  it('해상도 = +resolution.toFixed(2) · 0.2857… → 0.29 · 0.05 그대로 · 영어 m / cell', () => {
    expect(src).toContain("['해상도', `${+v.resolution.toFixed(2)} m / 칸`]");
    expect(`${+(2 / 7).toFixed(2)} m / 칸`).toBe('0.29 m / 칸'); expect(`${+(0.05).toFixed(2)} m / 칸`).toBe('0.05 m / 칸');
    expect(en('0.29 m / 칸')).toBe('0.29 m / cell');
  });
});

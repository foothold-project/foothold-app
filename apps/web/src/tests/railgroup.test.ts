import { describe, expect, it } from 'vitest';
import { RAIL_GROUPS, railBuckets, railGroup } from '../screens/u4/railgroup';
import type { Badge } from '../proto/u5';

const b = (key: Badge['key']) => ({ key } as Badge);

describe('로봇 목록 상태 묶음(D1)', () => {
  it('관제 배지 → 넷 묶음. 어디에도 안 드는 상태는 대기 묶음', () => {
    expect(['run', 'simrun', 'paused', 'driving'].map((k) => railGroup(b(k as Badge['key'])))).toEqual(['run', 'run', 'run', 'run']);
    expect(['charging', 'swap'].map((k) => railGroup(b(k as Badge['key'])))).toEqual(['charge', 'charge']);
    expect(railGroup(b('maint'))).toBe('maint');
    expect(['idle', 'pre', 'lost', 'relink', 'latched', 'fallen'].map((k) => railGroup(b(k as Badge['key'])))).toEqual(Array(6).fill('idle'));
    expect(railGroup(null)).toBe('idle');   // 상태 모름(요약 · 받는 중)도 사라지지 않음
  });
  it('묶음으로 나눠도 순서 그대로 · 수 합 = 전체', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'], g = { a: 'idle', b: 'run', c: 'run', d: 'maint', e: 'charge' } as const;
    const out = railBuckets(rows, (x) => g[x as keyof typeof g]);
    expect(out).toEqual({ run: ['b', 'c'], charge: ['e'], maint: ['d'], idle: ['a'] });
    expect(RAIL_GROUPS.reduce((n, k) => n + out[k].length, 0)).toBe(rows.length);
  });
});

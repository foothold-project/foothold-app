import { describe, expect, it } from 'vitest';
import { RAIL_GROUPS, crewCount, railBuckets, railGroup, shiftBuckets } from '../screens/u4/railgroup';
import type { Badge } from '../proto/u5';

const b = (key: Badge['key']) => ({ key } as Badge);

describe('로봇 목록 상태 묶음(D1)', () => {
  it('관제 배지 → 넷 묶음. 어디에도 안 드는 상태는 대기 묶음', () => {
    expect(['run', 'paused', 'driving'].map((k) => railGroup(b(k as Badge['key'])))).toEqual(['run', 'run', 'run']);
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

describe('목록 세 칸 shiftBuckets (팀장 12/02 15:20 · 15:42 확인)', () => {
  const g = (x: string): 'run' | 'idle' => (x.startsWith('m') ? 'run' : 'idle');
  it('조 값이 있으면 그 값 · 임무 중은 조와 상관없이 맨 위 · 실기가 조 안 맨 앞', async () => {
    const { shiftBuckets } = await import('../screens/u4/railgroup');
    const grp: Record<string, 'ON_DUTY' | 'STANDBY'> = { a: 'ON_DUTY', b: 'STANDBY', m1: 'STANDBY', real: 'ON_DUTY' };
    expect(shiftBuckets(['a', 'b', 'm1', 'real'], g, (x) => grp[x], (x) => x === 'real')).toEqual({ run: ['m1'], duty: ['real', 'a'], rest: ['b'] });
  });
  it('조 값이 아무에게도 없으면 관제 크게 장 나눔처럼 앞 8 대 = 근무조(실기를 먼저 셈)', async () => {
    const { shiftBuckets, SHIFT_PAGE } = await import('../screens/u4/railgroup');
    const rows = Array.from({ length: 10 }, (_, i) => `s${i}`).concat('real');
    const out = shiftBuckets(rows, g, () => undefined, (x) => x === 'real');
    expect(SHIFT_PAGE).toBe(8);
    expect(out.duty).toEqual(['real', 's0', 's1', 's2', 's3', 's4', 's5', 's6']);
    expect(out.rest).toEqual(['s7', 's8', 's9']);
  });
});

describe('조 머리 누름 foldTap (팀장 12/03 18:33 「대기조 클릭해서 펼쳐지고 다시 누르면 근무조 나오고」)', () => {
  it('접힌 조는 펼치고 · 펼친 조를 다시 누르면 다른 조 · 다른 조가 비면 그대로', async () => {
    const { foldTap } = await import('../screens/u4/railgroup');
    const both = () => true;
    expect(foldTap('duty', 'rest', both)).toBe('rest');
    expect(foldTap('rest', 'rest', both)).toBe('duty');
    expect(foldTap('duty', 'duty', both)).toBe('rest');
    expect(foldTap('rest', 'rest', (s) => s !== 'duty')).toBe('rest');
  });
});

describe('조 머리 대수 (팀장 12/04 00:48 · Go2 X 1 · 지형 코스 시뮬 1 · 근무조 7 · 대기조 7)', () => {
  it('8830 16 대: 타일 나눔은 8 · 8 그대로, 머리 대수는 실기 · 시험용 시뮬을 빼 7 · 7', () => {
    type R = { name: string; g: 'ON_DUTY' | 'STANDBY'; demo: boolean; real: boolean };
    const rows: R[] = [{ name: 'Go2 X', g: 'ON_DUTY', demo: false, real: true },
      ...['K-09', 'K-11', 'K-12', 'K-13', 'K-14', 'K-15', 'K-16'].map((name) => ({ name, g: 'ON_DUTY' as const, demo: true, real: false })),
      ...['K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07', 'K-08'].map((name) => ({ name, g: 'STANDBY' as const, demo: true, real: false })),
      { name: 'K-10', g: 'STANDBY', demo: false, real: false }];
    const sh = shiftBuckets(rows, () => 'idle', (x) => x.g, (x) => x.real);
    expect([sh.duty.length, sh.rest.length]).toEqual([8, 8]);
    expect(sh.duty[0].name).toBe('Go2 X');
    expect(sh.rest.map((x) => x.name)).toContain('K-10');
    expect([crewCount(sh.duty, (x) => !x.demo), crewCount(sh.rest, (x) => !x.demo)]).toEqual([7, 7]);
  });
});

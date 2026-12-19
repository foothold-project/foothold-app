import { describe, expect, it } from 'vitest';
import { fitText, unstack } from '../screens/missionsu6b4';

describe('지도 · 일정 이름표 공통 규칙(12/03)', () => {
  it('fitText: 들어가는 첫 후보 · 다 안 들어가면 빈 글', () => {
    expect(fitText(['교대 통행 06:00~06:45', '06:00~06:45'], 200)).toBe('교대 통행 06:00~06:45');
    expect(fitText(['교대 통행 06:00~06:45', '06:00~06:45'], 90)).toBe('06:00~06:45');
    expect(fitText(['교대 통행 06:00~06:45', '06:00~06:45'], 20)).toBe('');
  });
  it('unstack: 겹치는 이름표는 다음 자리로 비킴 · 안 겹치면 그대로', () => {
    const box = (x: number, y: number) => ({ x, y, w: 100, h: 20 });
    // 셋이 거의 같은 자리(주차장 앞 · 출하장 남쪽 · 출하장 옆): 첫째 그대로 · 둘째 아래 · 셋째 한 칸 위
    expect(unstack([box(0, 0), box(10, 2), box(20, 4)], [0, 40, -24, 64])).toEqual([0, 40, -24]);
    expect(unstack([box(0, 0), box(200, 0)], [0, 40])).toEqual([0, 0]);
  });
  it('unstack drop: 비킬 자리가 다 차면 NaN(그리지 않음) · 남은 이름표끼리 겹치지 않음(FIX-LIST 19)', () => {
    const box = (x: number, y: number) => ({ x, y, w: 100, h: 20 });
    const dys = unstack([box(0, 0), box(5, 0), box(10, 0), box(15, 0)], [0, 40, -24], true);
    expect(dys.slice(0, 3)).toEqual([0, 40, -24]);
    expect(Number.isNaN(dys[3])).toBe(true);
    expect(unstack([box(0, 0), box(5, 0)], [0], false)).toEqual([0, 0]);   // drop 없으면 예전처럼 마지막 자리
  });
});

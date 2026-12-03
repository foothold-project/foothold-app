// 통합 1204b 임무 탭 반려: 같은 자리 로봇 이름표는 관제 지도 보기처럼 「K-16 외 1」 한 줄 (임무 중이 앞)
import { describe, expect, it } from 'vitest';
import { tagText } from '../screens/missionsu6b4';

describe('임무 지도 로봇 이름표 묶음 글', () => {
  it('하나면 이름 그대로', () => expect(tagText({ names: ['K-08'], on: [] })).toBe('K-08'));
  it('여럿이면 이름 차례 첫 로봇 외 N', () => expect(tagText({ names: ['K-16', 'K-06', 'K-12'], on: [] })).toBe('K-06 외 2'));
  it('임무 중인 로봇이 앞', () => expect(tagText({ names: ['K-06', 'K-09', 'K-16'], on: ['K-16'] })).toBe('K-16 외 2'));
});

import { unstack } from '../screens/missionsu6b4';
describe('지점 이름표는 로봇 점 자리를 피함', () => {
  it('fixed 자리와 겹치면 다음 자리 · 다 차면 drop 이면 NaN', () => {
    const box = (x: number, y: number) => ({ x, y, w: 100, h: 20 });
    expect(unstack([box(0, 0)], [0, 40], true, [{ x: 50, y: 5, w: 10, h: 10 }])).toEqual([40]);
    expect(unstack([box(0, 0)], [0], true, [{ x: 50, y: 5, w: 10, h: 10 }]).every(Number.isNaN)).toBe(true);
  });
});

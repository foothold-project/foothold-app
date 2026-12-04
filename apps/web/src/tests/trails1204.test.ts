// 지나온 경로(LIST 24): 5 m 넘게 건너뛴 자세는 줄을 끊고, 점 하나뿐인 조각은 버린다
import { describe, expect, it } from 'vitest';
import { trailRuns } from '../screens/maps';

describe('trailRuns', () => {
  it('끊김 · 외톨이 점', () => {
    expect(trailRuns([[0, 0], [1, 0], [2, 0], [20, 0], [21, 0], [50, 0]])).toEqual([[[0, 0], [1, 0], [2, 0]], [[20, 0], [21, 0]]]);
    expect(trailRuns([])).toEqual([]);
  });
});

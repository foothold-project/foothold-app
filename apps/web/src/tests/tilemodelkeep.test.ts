// 관제 타일 판 모형 기억(PERF-8830-1447 · 12/06): 벽에 모형 판이 셋 넘게 있어도 최근 그린 모형은 버리지 않는다(옛 한도 2 개에서 서로 밀어내 배경이 비던 깜빡임)
import { describe, expect, it } from 'vitest';
import { MODEL_IDLE_MS, MODEL_KEEP, modelsToDrop } from '../proto/tileview';

const used = (pairs: [string, number][]) => new Map(pairs);
describe('modelsToDrop', () => {
  it('벽의 모형 다섯이 모두 최근에 그려졌으면 하나도 버리지 않음', () => {
    const at = 100_000, m = used([['a', at - 50], ['b', at - 40], ['c', at - 30], ['d', at - 20], ['e', at]]);
    expect(modelsToDrop(m, 'e', at)).toEqual([]);
  });
  it('오래 안 그린 것만 오래된 차례로, 남는 수가 MODEL_KEEP 이 될 때까지', () => {
    const at = 100_000, old = at - MODEL_IDLE_MS - 1;
    const m = used([['x', old - 10], ['a', at - 5], ['y', old], ['z', old - 20], ['new', at]]);
    expect(modelsToDrop(m, 'new', at)).toEqual(['z', 'x', 'y']);
    expect(MODEL_KEEP).toBe(2);
  });
  it('방금 받은 모형(keep)은 오래됐어도 버리지 않음', () => {
    const at = 100_000, old = at - MODEL_IDLE_MS - 1;
    expect(modelsToDrop(used([['k', old - 5], ['p', old], ['q', old]]), 'k', at)).toEqual(['p']);
  });
});

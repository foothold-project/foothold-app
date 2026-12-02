// 지도 보기 묶음 이름표(팀장 12/02 15:20 「관제 지도 보기에서 로봇 푯말들이 에러처럼 날뛴다」): K-08~K-17 이 한곳에 모이면
// 이름표가 틀마다 자리를 바꿨음(화면 높이 차례로 놓아 걷는 로봇끼리 앞뒤가 바뀔 때마다 누가 밀릴지 뒤집힘). 겹치는 것은 머리 하나로 묶고 차례는 들어온 차례로.
import { describe, expect, it } from 'vitest';
import { GROUP_HOLD, groupTags, placeTags } from '../proto/u5map';

const tag = (id: string, x: number, y: number, extra: { sel?: boolean; hw?: number } = {}) => ({ id, x, y, hw: extra.hw ?? 60, bh: 26, sel: extra.sel });

describe('지도 보기 묶음 이름표 (groupTags)', () => {
  it('한곳에 모인 열 대 = 묶음 하나 · 머리 = 들어온 차례 첫 로봇(K-08 외 9)', () => {
    const vis = Array.from({ length: 10 }, (_, i) => tag(`K-${String(8 + i).padStart(2, '0')}`, 700 + (i % 3) * 6, 500 + i * 2));
    const g = groupTags(vis);
    expect(g).toHaveLength(1);
    expect(g[0].head.id).toBe('K-08');
    expect(g[0].ids).toHaveLength(10);
  });
  it('떨어진 로봇은 묶지 않음 · 고른 로봇은 무리 안이어도 따로', () => {
    const g = groupTags([tag('a', 700, 500), tag('b', 705, 502, { sel: true }), tag('c', 710, 498), tag('far', 200, 300)]);
    expect(g.map((x) => [x.head.id, x.ids.length])).toEqual([['a', 2], ['b', 1], ['far', 1]]);
  });
  it('걷는 로봇이 서로 앞뒤(화면 높이)를 바꿔도 머리 · 놓는 자리가 그대로', () => {
    const a1 = groupTags([tag('K-08', 700, 500), tag('K-09', 720, 520)]), a2 = groupTags([tag('K-08', 700, 520), tag('K-09', 720, 500)]);
    expect(a1[0].head.id).toBe('K-08'); expect(a2[0].head.id).toBe('K-08');
    // 묶지 않은 둘(placeTags 만)도 차례 = 들어온 차례: 앞 로봇은 제자리, 뒤 로봇이 비킴 · 높이가 뒤집혀도 같음
    const p1 = placeTags([tag('x', 700, 500), tag('y', 720, 506)], 1470), p2 = placeTags([tag('x', 700, 506), tag('y', 720, 500)], 1470);
    expect([p1[0].lift, p1[0].dx]).toEqual([0, 0]); expect([p2[0].lift, p2[0].dx]).toEqual([0, 0]);
  });
  it('문턱 여유: 지난 틀에 같은 묶음이면 GROUP_HOLD 안으로 떨어져도 묶음 유지 · 처음이면 따로', () => {
    const gapX = 60 + 60 + 4 + GROUP_HOLD / 2;   // 칸 가장자리 사이 GROUP_HOLD/2 떨어짐
    const vis = [tag('a', 700, 500), tag('b', 700 + gapX, 500)];
    expect(groupTags(vis)).toHaveLength(2);
    expect(groupTags(vis, new Map([['a', 'a'], ['b', 'a']]))).toHaveLength(1);
  });
});

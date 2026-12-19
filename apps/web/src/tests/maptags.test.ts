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

// 대기조 점(팀장 12/02 17:28): 대기조는 이름 없는 점 · 올리면 · 고르면 · 경고 · 주의 · 끊김이면 이름표. 임무 중 · 근무조는 늘 이름표
import { mapDots } from '../proto/u5map';
import type { TileFacts } from '../proto/u5';
import type { Robot } from '../fake';

const bot = (id: string, shiftGroup: 'ON_DUTY' | 'STANDBY', over: Partial<Robot> = {}): Robot => ({ id, name: id, owner: 'u', ownerName: '김OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', shiftGroup, ...over } as Robot);
const tf = (x: Robot, over: Partial<TileFacts> = {}) => ({ x, demo: true, charging: false, job: null, level: null, sim: false, lostNow: false, lostAt: null, onRun: false, paused: null, driving: false, ...over } as unknown as TileFacts);
const FLEET = [
  tf(bot('K-01', 'ON_DUTY')), tf(bot('K-02', 'ON_DUTY')),
  tf(bot('K-06', 'STANDBY')), tf(bot('K-07', 'STANDBY')),
  tf(bot('K-08', 'STANDBY'), { onRun: true }),                       // 대기조여도 임무 중이면 임무 중(이름표)
  tf(bot('K-09', 'STANDBY', { status: 'ERROR' }), { level: 'bad' }),  // 경고
  tf(bot('K-10', 'STANDBY'), { level: 'warn' }),                      // 주의
  tf(bot('K-11', 'STANDBY', { online: false }), { lostNow: true }),   // 끊김(대기조면 점 · FIX-LIST 다듬기 7 · C63 · 팀장 12/02 17:14 「대기조까지 다 떠있을 필요 있을까?」)
];
describe('지도 보기 대기조 점 (mapDots)', () => {
  it('대기조(끊김 포함)만 점 · 근무조 · 임무 중 · 경고 · 주의는 이름표', () => {
    expect([...mapDots(FLEET, '', null)].sort()).toEqual(['K-06', 'K-07', 'K-11']);
  });
  it('마우스를 올리면 그 로봇만 이름표', () => {
    expect([...mapDots(FLEET, '', 'K-06')]).toEqual(['K-07', 'K-11']);
  });
  it('고르면(오른쪽 목록 · 지도) 그 로봇만 이름표', () => {
    expect([...mapDots(FLEET, 'K-07', null)]).toEqual(['K-06', 'K-11']);
  });
  it('점은 묶음 셈에서 빠짐: 점을 뺀 나머지만 groupTags 에 들어가 「외 N」 이 이름표 수', () => {
    const dots = mapDots(FLEET, '', null), vis = FLEET.filter((f) => !dots.has(f.x.id)).map((f) => tag(f.x.id, 700, 500));
    const g = groupTags(vis);
    expect(g).toHaveLength(1); expect(g[0].ids).toHaveLength(5); expect(g[0].ids).not.toContain('K-06');
  });
});

// 12/03 07:25 팀장 「교대하면 작은 지도도 같이」: 작은 지도 이름표 = 지도 보기 mapDots 의 나머지(한 함수). 옛 03:46 규칙(조를 안 보고 임무 중만 이름표)은 근무조 대기 로봇도 점이었음
describe('작은 지도 이름표 (miniTags = mapDots 나머지 · 팀장 12/03 07:25 · 03:46 K-10~K-15 세로 쌓임은 대기조 점으로)', () => {
  it('대기조 대기 · 끊김 로봇은 점 · 근무조 · 임무 중 · 경고 · 주의는 이름표', async () => {
    const { miniTags } = await import('../proto/u5');
    expect([...miniTags(FLEET, '', null)].sort()).toEqual(['K-01', 'K-02', 'K-08', 'K-09', 'K-10']);
  });
  it('고른 로봇 · 마우스를 올린 로봇은 대기조여도 이름표', async () => {
    const { miniTags } = await import('../proto/u5');
    expect([...miniTags(FLEET, 'K-01', 'K-06')].sort()).toEqual(['K-01', 'K-02', 'K-06', 'K-08', 'K-09', 'K-10']);
  });
  it('임무 중 시뮬도 임무 중과 같이 이름표(실기 = 데모 = 시뮬)', async () => {
    const { miniTags } = await import('../proto/u5');
    expect([...miniTags([tf(bot('S-1', 'STANDBY'), { sim: true, demo: false, onRun: true }), tf(bot('S-2', 'STANDBY'), { sim: true, demo: false })], '', null)]).toEqual(['S-1']);
  });
});

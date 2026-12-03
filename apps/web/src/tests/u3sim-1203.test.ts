// 임무 지도 「시뮬」 보기 · 직각 동선(팀장 12/03 13:43)
import { describe, expect, it } from 'vitest';
import type { Robot, User } from '../fake';
import { corner, segPts } from '../screens/missiontab';
import { simBotOf } from '../screens/missionsu6plan';

describe('동선 = 바둑판 직각 꺾은선(빗선 금지)', () => {
  it('가로 · 세로 둘 다 다르면 모서리 한 점 · 기본은 가로 먼저', () => {
    expect(corner({ x: 0, y: 0 }, { x: 10, y: 5 })).toEqual({ x: 10, y: 0 });
  });
  it('가로 먼저 모서리가 막히면(금지 구역) 세로 먼저', () => {
    expect(corner({ x: 0, y: 0 }, { x: 10, y: 5 }, (m) => m.x === 10 && m.y === 0)).toEqual({ x: 0, y: 5 });
  });
  it('이미 한 축 위(0.5 m 안)면 모서리 없음 · 곧은 선', () => {
    expect(corner({ x: 0, y: 0 }, { x: 10, y: 0.3 })).toBeUndefined();
    expect(corner({ x: 2, y: 0 }, { x: 2, y: -8 })).toBeUndefined();
  });
  it('그리는 점: 모서리가 있으면 a → c → b, 이웃 두 점은 늘 가로 또는 세로', () => {
    const pts = segPts({ a: [0, 0], c: [10, 0], b: [10, 5] }).split(' ').map((q) => q.split(',').map(Number));
    expect(pts).toEqual([[0, 0], [10, 0], [10, 5]]);
    for (let i = 1; i < pts.length; i++) expect(pts[i][0] === pts[i - 1][0] || pts[i][1] === pts[i - 1][1]).toBe(true);
  });
});

describe('시뮬 보기 로봇 = 이 지도의 시뮬 로봇 · 담당 상한 규칙(canDrive)', () => {
  const me: User = { id: 'u1', name: '나', role: 'OPERATOR' } as User;
  const bot = (id: string, o: Partial<Robot>): Robot => ({ id, name: id, owner: 'u1', sim: true, online: true, location: { floor_id: 'f1', x: 1, y: 2, yaw: 0 }, ...o } as unknown as Robot);
  it('이 층 · 내 담당 시뮬만 · 고른 임무 로봇이 그런 시뮬이면 그것', () => {
    const a = bot('a', {}), b = bot('b', {}), other = bot('c', { owner: 'u2' }), far = bot('d', { location: { floor_id: 'f2', x: 0, y: 0, yaw: 0 } } as Partial<Robot>), real = bot('e', { sim: false });
    const all = [other, far, real, a, b];
    expect(simBotOf(all, me, 'f1')?.id).toBe('a');
    expect(simBotOf(all, me, 'f1', b)?.id).toBe('b');
    expect(simBotOf(all, me, 'f1', other)?.id).toBe('a');   // 남의 시뮬(조종권 없음)은 고르지 않음
    expect(simBotOf([other, far, real], me, 'f1')).toBeNull();
  });
  it('데모(sim 표지)는 시뮬 보기 로봇이 아님 · 고른 로봇이 데모여도 내 시뮬', () => {
    const demo = bot('k2', { demo: true } as Partial<Robot>), a = bot('a', {});
    expect(simBotOf([demo, a], me, 'f1', demo)?.id).toBe('a');
    expect(simBotOf([demo], me, 'f1', demo)).toBeNull();
  });
  it('꺼진 시뮬은 조종할 수 없어 빠짐', () => {
    expect(simBotOf([bot('a', { online: false })], me, 'f1')).toBeNull();
  });
});

// 팀장 15:54 e2e: 데모 · 실기 로봇으로 임무 추가 → 일정 추가가 끝까지 가야 함
import { checkText, rehearsalSims, withSkips } from '../screens/missionsu6run';
import { stops } from '../screens/runreport';
import { pickable } from '../screens/missionsu6';
describe('모의 실행 로봇 · 일정에 고를 수 있는 로봇', () => {
  const r = (id: string, o: Partial<Robot>): Robot => ({ id, name: id, ...o } as unknown as Robot);
  it('데모(sim 이어도)는 모의 실행 로봇이 아님 · 켜진 시뮬 먼저', () => {
    const got = rehearsalSims([r('demo', { sim: true, demo: true, online: false }), r('off', { sim: true, online: false }), r('real', { sim: false, online: true }), r('on', { sim: true, online: true })]);
    expect(got.map((x) => x.id)).toEqual(['on', 'off']);
  });
  it('연결 전 로봇도 일정에 고름 · 바쁨 · 점검은 못 고름', () => {
    const a = (state: string) => ({ robot_id: 'x', state }) as never;
    expect(['FREE', 'CHARGING', 'OFFLINE'].map((s) => pickable(a(s)))).toEqual([true, true, true]);
    expect(['BUSY', 'MAINTENANCE'].map((s) => pickable(a(s)))).toEqual([false, false]);
  });
});

// 팀장 12/03 17:27 임시 예행 로봇: 서버 목록의 rehearsal 은 목록 · 관제 · 근무조(ROBOTS)에 안 넣고 시뮬 보기 배열(REHEARSAL)로만
import { REHEARSAL, toRobots } from '../fake';
describe('예행 로봇은 목록에서 떼어 시뮬 보기만 씀', () => {
  it('rehearsal true 는 REHEARSAL 로 · 나머지는 그대로', () => {
    const s = (id: string, o: object = {}) => ({ id, name: id, model: 'unitree_go2', simulation: true, connection: 'ONLINE', ...o }) as never;
    const got = toRobots([s('k8'), s('reh', { rehearsal: true, name: '예행 abcd' }), s('go2x', { simulation: false })]);
    expect(got.map((r) => r.id)).toEqual(['k8', 'go2x']);
    expect(REHEARSAL.map((r) => [r.id, r.rehearsal])).toEqual([['reh', true]]);
    toRobots([s('k8')]);
    expect(REHEARSAL).toEqual([]);   // 다음 목록에 없으면 비움(지운 몸이 남지 않게)
  });
});

describe('모의 실행 점검 글 · 할 일 안 한 지점 (팀장 12/03 18:28 반려)', () => {
  const base = { path_samples: 13, peers_checked: 0, overlap_m: 0.85, contact_m: 0.5, closest_m: null, closest_robot: null, closest_at: null,
    overlaps: 0, contacts: 0, wall_hits: 0, dup_inspect_min: 240, dup_last_ended_at: null, falls: 0 };
  it('끝난 실행 값으로 시안 글 · 값 없음 글 없음', () => {
    expect(checkText('겹침', base)).toEqual({ text: '같은 시간 다른 실행 0 건 · 겹침 없음' });
    expect(checkText('충돌', base)).toEqual({ text: '로봇 · 벽 · 배관 충돌 없음' });
    expect(checkText('중복', base)).toEqual({ text: '같은 곳 4 시간 안에 다시 가지 않음' });
    expect(checkText('물리 점검', base).text).toBe('넘어짐 0 · 미끄러짐 · 헛디딤은 재는 장치 없음');
    const hit = { ...base, peers_checked: 1, closest_m: 0.3, closest_robot: 'K-09', overlaps: 1, contacts: 1, wall_hits: 2, falls: 1, dup_last_ended_at: '2026-12-03T08:00:00Z' };
    expect(checkText('겹침', hit).bad).toBe(true);
    expect(checkText('충돌', hit).text).toContain('벽 · 배관 막힌 칸 2 번');
    expect(checkText('충돌', { ...base, wall_hits: null }).text).toContain('지도 칸을 읽지 못해');
    expect(checkText('중복', hit).bad).toBe(true);
    expect(checkText('물리 점검', hit).text).toContain('넘어짐 1 번');
  });
  it('RUN_WAYPOINT_SKIPPED 지점도 보고서 줄에 까닭과 함께', () => {
    const ev = (code: string, data: Record<string, unknown>, at = '2026-12-03T09:00:00Z') => ({ id: code + data.idx, at, code, data } as never);
    const evs = [ev('RUN_WAYPOINT_ARRIVED', { idx: 0, mission_name: 'A' }), ev('RUN_WAYPOINT_SKIPPED', { idx: 1, mission_name: 'B', reason: 'MANUAL_CONTROL' })];
    const rows = withSkips(stops(evs), evs);
    expect(rows.map((r) => [r.idx, r.arrived ? 'in' : '', r.skip ?? null])).toEqual([[0, 'in', null], [1, '', 'MANUAL_CONTROL']]);
  });
});

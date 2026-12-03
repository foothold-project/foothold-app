// 임무 지도 「시뮬」 보기 · 직각 동선(팀장 12/03 13:43)
import { describe, expect, it } from 'vitest';
import type { Robot, User } from '../fake';
import { segPts } from '../screens/missiontab';
import { simBotOf } from '../screens/missionsu6plan';

describe('동선 = 지점 사이 곧은 선분(직각 모서리 · 계단 없음 · 조정 12/03 20:57)', () => {
  it('모서리가 없으면 a → b 두 점', () => {
    expect(segPts({ a: [0, 0], b: [10, 5] })).toBe('0,0 10,5');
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
  it('꺼진 시뮬은 조종할 수 없어 빠짐', () => {
    expect(simBotOf([bot('a', { online: false })], me, 'f1')).toBeNull();
  });
});

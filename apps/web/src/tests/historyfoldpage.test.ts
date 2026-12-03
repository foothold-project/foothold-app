// 기록 목록 한 쪽 묶기(팀장 22:30 그림 242 「한 쪽에 한 줄」): 묶어도 앞 rows 줄은 채우고, 다음 쪽 시작 = 쓴 원래 사건 수
import { describe, expect, it } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { foldPage } from '../screens/historyu8';

const at = '2026-12-03T12:00:00Z';
const e = (id: string, code: string, user = 'u1'): Ev => ({ id, at, code, message: id, severity: 'INFO', category: 'ACCOUNT', user_id: user } as unknown as Ev);

describe('foldPage', () => {
  it('로그인 다섯 건 + 다른 사건 다섯 건 → 로그인 한 줄(외 4 건)과 다른 사건으로 줄을 채움', () => {
    const list = [e('l1', 'LOGIN'), e('a1', 'RUN_STARTED'), e('l2', 'LOGIN'), e('l3', 'LOGIN'), e('a2', 'RUN_STARTED'), e('l4', 'LOGIN'), e('l5', 'LOGIN'), e('a3', 'X'), e('a4', 'X'), e('a5', 'X')];
    const r = foldPage(list, 4);
    expect(r.list.map((x) => x.id)).toEqual(['l1', 'a1', 'a2', 'a3']);
    expect(r.more.get('l1')).toBe(4);
    expect(r.used).toBe(8);   // a4 부터 다음 쪽
  });
  it('묶을 것이 없으면 rows 줄 · used = rows', () => {
    const r = foldPage(Array.from({ length: 10 }, (_, i) => e(`x${i}`, 'X')), 6);
    expect(r.list).toHaveLength(6); expect(r.used).toBe(6);
  });
});

// 점검 v2(팀장 12/08 18:54 시안 B2-robot-v2): 서버 · foothold-robot 두 줄을 「연결」 한 줄로 합치는 규칙
import { describe, expect, it } from 'vitest';
import { joinLink } from '../screens/u4/robotu4';
import type { SeqLine } from '../screens/readycheck';
const L = (key: string, state: SeqLine['state'], value: string, fix?: string): SeqLine => ({ key, name: key, state, value, why: key, ...(fix ? { fix } : {}) });
describe('joinLink', () => {
  it('둘 다 통과 = 연결 한 줄 통과 · 값은 서버 응답 · 작은 글은 foothold-robot 값', () => {
    const out = joinLink([L('server', 'ok', '응답 30 ms'), L('agent', 'ok', '켜짐 · 판 1.4'), L('wifi', 'ok', 'X')]);
    expect(out.map((x) => [x.key, x.name, x.state, x.value, x.sub])).toEqual([['server', '연결', 'ok', '응답 30 ms', 'foothold-robot 켜짐 · 판 1.4'], ['wifi', 'wifi', 'ok', 'X', undefined]]);
  });
  it('로봇 쪽이 막히면 한 줄이 막힘 · 값과 할 일은 로봇 쪽 것', () => {
    const [one] = joinLink([L('server', 'ok', '응답 30 ms'), L('agent', 'blocked', '응답 없음', '전원 확인')]);
    expect([one.state, one.value, one.fix]).toEqual(['blocked', '응답 없음', '전원 확인']);
  });
});

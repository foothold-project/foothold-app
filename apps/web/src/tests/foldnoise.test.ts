import { describe, expect, it } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { foldNoise, modeTitle, shortTitle } from '../screens/historyu8';

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, 0) - min * 60_000).toISOString();
const ev = (id: string, code: string, min: number, p: Partial<Ev> = {}) => ({ id, code, at: at(min), robot_at: null, robot_id: 'k8', user_id: null, category: 'LINK', severity: 'INFO', message: '', data: {}, ...p }) as unknown as Ev;

// 조정 12/03 18:00 ④: 같은 로봇의 잦은 연결 사건 · 같은 사람의 로그인은 한 줄로, 의미 있는 사건은 그대로 보이게
describe('잦은 연결 · 로그인 사건 묶기', () => {
  it('같은 날 같은 로봇 연결 사건 · 같은 사람 로그인은 가장 최근 줄에 묶고 사이의 모드 전환은 그대로', () => {
    const { list, more } = foldNoise([
      ev('1', 'SERVER_RETRY', 0), ev('2', 'MODE_CHANGED', 1), ev('3', 'SERVER_CLOSED', 2), ev('4', 'AGENT_CONNECTED', 9),
      ev('5', 'SERVER_RETRY', 3, { robot_id: 'k9' }), ev('6', 'LOGIN', 4, { robot_id: null, user_id: 'u1' }), ev('7', 'LOGIN', 5, { robot_id: null, user_id: 'u1' }),
      ev('8', 'SERVER_RETRY', 200), ev('9', 'SERVER_RETRY', 26 * 60)]);
    expect(list.map((e) => e.id)).toEqual(['1', '2', '5', '6', '9']);   // 다른 날 끊김은 새 줄
    expect([...more]).toEqual([['1', 3], ['6', 1]]);
  });
  it('묶을 사건이 없으면 목록 그대로', () => {
    const items = [ev('1', 'ROBOT_FALL_OBSERVED', 0), ev('2', 'MODE_CHANGED', 1)];
    expect(foldNoise(items)).toEqual({ list: items, more: new Map() });
  });
});

describe('모드 전환 제목', () => {
  const mode = (to: string) => ev('m', 'MODE_CHANGED', 0, { message_params: { robot: 'Go2 X', action: to }, data: { to } } as Partial<Ev>);
  it('표시 이름과 그 소리에 맞는 조사', () => {
    expect(modeTitle(mode('classic'))).toBe('Go2 X 걷기 모드가 Classic 으로 바뀌었습니다.');
    expect(modeTitle(mode('sport'))).toBe('Go2 X 걷기 모드가 Sports 로 바뀌었습니다.');
    expect(modeTitle(mode('start'))).toBe('Go2 X 걷기 모드가 START 로 바뀌었습니다.');
    expect(modeTitle(mode('ame2'))).toBe('Go2 X 걷기 모드가 AME-2 로 바뀌었습니다.');
  });
  it('모르는 모드 · 다른 사건은 서버 문장 그대로(null)', () => {
    expect(modeTitle(mode('jump'))).toBeNull();
    expect(modeTitle(ev('x', 'SERVER_RETRY', 0))).toBeNull();
  });
});

describe('상세 머리 짧은 이름', () => {
  it('넘어짐 · 모드 전환은 짧은 이름, 모르는 코드는 서버 문장', () => {
    expect(shortTitle(ev('f', 'ROBOT_FALL_OBSERVED', 0, { message: '14:27 Go2 X 몸 기울기에서 넘어짐이 감지되었습니다.' } as Partial<Ev>))).toBe('넘어짐');
    expect(shortTitle(ev('m', 'MODE_CHANGED', 0))).toBe('모드 전환');
    expect(shortTitle(ev('x', 'SOMETHING_NEW', 0, { message: '12:00 새 사건입니다.' } as Partial<Ev>))).toContain('새 사건입니다');
  });
});

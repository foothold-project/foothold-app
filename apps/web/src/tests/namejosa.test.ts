// F13-2: 사람 이름 뒤 이/가 는 끝 글자 받침대로 · 「운영자 A가」 처럼 붙여 씀(rt chiefAsk)
import { describe, expect, it } from 'vitest';
import { iGa } from '../fake';
import { chiefAsk } from '../rt';
import { en } from '../lang';

const ask = (name: string, assignee?: string) => chiefAsk({ name, assignee, robotName: 'K-06' } as never, 'r1');
describe('[F13-2] 사람 이름 조사', () => {
  it('iGa: 받침 있음 = 이 · 없음 = 가 · 영문 · 숫자는 읽는 소리', () => {
    expect(['김도윤', '박지훈', '이서아', '최하나', '운영자 A', '운영자 L', 'Kim', '운영자 3', '운영자 2'].map(iGa)).toEqual(['이', '이', '가', '가', '가', '이', '이', '이', '가']);
  });
  it('총괄 창 글: 받침 있는 이름 「김도윤이」 · 없는 이름 「이서아가」 · 띄어 쓰지 않음', () => {
    expect(ask('김도윤', '박지훈')).toBe('김도윤이 박지훈 담당 로봇 K-06 조종권을 요청했습니다');
    expect(ask('이서아')).toBe('이서아가 K-06 조종권을 요청했습니다');
    expect(ask('운영자 A', '운영자 B')).toBe('운영자 A가 운영자 B 담당 로봇 K-06 조종권을 요청했습니다');
    expect(ask('')).toBe('다른 사람이 K-06 조종권을 요청했습니다');
  });
  it('영어: 조사를 떼고 이름만', () => {
    expect(en('김도윤이 박지훈 담당 로봇 K-06 조종권을 요청했습니다')).toBe('김도윤 requested control of K-06, owned by 박지훈');
    expect(en('이서아가 K-06 조종권을 요청했습니다')).toBe('이서아 requested control of K-06');
    expect(en('박OO 님이 K-06 조종권을 요청했습니다')).toBe('박OO requested control of K-06');
  });
});

// F13-3: 로봇 이름 뒤 을/를 · 안전 알림 글은 그대로, 조사 · 띄어쓰기만
import { eulReul } from '../fake';
import { HIDDEN_STOP } from '../rt';
import { RESTART_ASK } from '../robotact';
describe('[F13-3] 로봇 이름 을/를', () => {
  it('eulReul: 받침 있음 = 을 · 없음 = 를 · 영문 · 숫자는 읽는 소리', () => {
    expect(['K-06', 'K-02', 'K-03', 'K-09', 'Go2-7', 'GO2-friday', 'Robot L', '현장', '데모'].map(eulReul)).toEqual(['을', '를', '을', '를', '을', '를', '을', '을', '를']);
  });
  it('일으킬까요(영문 이름 뒤 한 칸 · 시안 u4_10 · W98) · 그 자리에 세움: 이름에 붙여 씀 · 영어는 이름만', () => {
    expect(RESTART_ASK('K-06')).toBe('K-06 을 일으킬까요?');
    expect(RESTART_ASK('K-02')).toBe('K-02 를 일으킬까요?');
    expect(HIDDEN_STOP('K-03')).toBe('조종 화면을 벗어나 K-03을 그 자리에 세웠습니다');
    expect(HIDDEN_STOP('K-02')).toBe('조종 화면을 벗어나 K-02를 그 자리에 세웠습니다');
    expect(en('K-02를 일으킬까요?')).toBe('Stand K-02 up?');
    expect(en('조종 화면을 벗어나 K-06을 그 자리에 세웠습니다')).toBe('You left the control screen, so K-06 was stopped where it stood');
    expect(en('K-09를 연결했습니다')).toBe('Connected K-09');
  });
});

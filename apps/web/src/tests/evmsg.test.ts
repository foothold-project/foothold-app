// S8 사건 글 영어 틀: 계약의 사건 message_code 마다 영어 틀이 있고, 자리값이 다 비어도 빈 자리 · 한글이 남지 않는다
import { describe, expect, it } from 'vitest';
import codes from '../../../contracts/schema/MessageCode.json';
import { EN_MSG, enMessage } from '../evmsg';

const EVENT_CODES = (codes as { enum: string[] }).enum.filter((c) => !c.startsWith('NOTICE_'));
describe('[A20 · S8] 사건 글 영어(message_code → 영어)', () => {
  it('계약 MessageCode 의 사건 코드 전부에 영어 틀', () => {
    expect(EVENT_CODES.length).toBeGreaterThan(150);
    expect(EVENT_CODES.filter((c) => !EN_MSG[c])).toEqual([]);
  });
  it('자리값이 모두 null 이어도 { } 자리 · 한글 0', () => {
    for (const c of EVENT_CODES) { const t = enMessage(c, {})!; expect(t, c).not.toMatch(/[{}가-힣]/); }
  });
  it('값을 넣음: 이름 · _text 숫자 · 결재 종류 · 결정 · 조사 자리 없음', () => {
    expect(enMessage('RUN_PAUSE_REQUESTED', { time: '14:02', person: '한별', robot: '나비' })).toBe('한별 paused the 나비 mission.');
    expect(enMessage('APPROVAL_DECIDED', { person: 'Kim', other: 'Lee', approval_kind: 'MAP_REVISION', kind: null, approved: false })).toBe('Kim rejected Lee\'s map revision request.');
    expect(enMessage('ROBOT_CREATED', { person: 'Kim', robot: 'Go2-7' })).toBe('Kim registered Go2-7.');
    expect(enMessage('PHOTO_STORE_FAILED', { robot: 'Go2-7', reason: null })).toBe('Failed to save a Go2-7 photo. Reason: none.');
  });
  it.each([
    [{ battery: 100, battery_text: '100.0' }, '100 %'],
    [{ battery: 29.5, battery_text: '30' }, '29 %'],
    [{ battery: 0.2 }, '1 %'],
    [{ battery: 0 }, '0 %'],
    [{ battery_text: '29.5' }, '29 %'],
    [{ battery: null, battery_text: '확인되지 않음' }, 'unknown'],
  ])('배터리 사건은 앱의 정수 표시 규칙을 쓴다 (%j)', (params, remaining) => {
    expect(enMessage('BATTERY_LOW', { robot: 'Go2-7', ...params })).toBe(`Go2-7 battery is low. Battery left: ${remaining}.`);
  });
  it('[A4 #643] 조종권 기간 끝 · 담당 바뀜(894578c7 새 코드 · 계약 MessageCode 가 받기 전에도)', () => {
    expect(enMessage('LEASE_PERIOD_END', { time: '22:01', robot: 'Go2-7' })).toBe('The requested period ended, so the Go2-7 lease went back to its owner.');
    expect(enMessage('LEASE_OWNER_CHANGED', { time: '22:01', person: 'Kim', robot: 'Go2-7' })).toBe("Go2-7 owner changed on Kim's approval.");
    expect(enMessage('LEASE_OWNER_CHANGED', {})).toBe("robot owner changed on operator's approval.");
  });
  it('코드 없음 · 모르는 코드 = null (화면은 서버 한국어 문장)', () => {
    expect(enMessage(null, null)).toBeNull(); expect(enMessage('NO_SUCH', {})).toBeNull();
  });
});

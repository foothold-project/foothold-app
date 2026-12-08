// 시연 고침 demo-1405 (12/08 15:49): 몸짓 끝맺음 세 코드의 글. 거짓 실패 · 영어 코드 이름 없음 · 확인된 성공처럼 말하지 않음
import { describe, expect, it } from 'vitest';
import { actionResultText } from '../screens/actiontrial';
import { en } from '../lang';

const r = (code: string, status: 'RUNNING' | 'FAILED' | 'SUCCEEDED', action = 'Stretch') => actionResultText({ request_id: 'a', action, status, code, sdk_code: null, mode: null, enabled: null } as Parameters<typeof actionResultText>[0]);

describe('demo-1405 몸짓 끝맺음 글', () => {
  it('세 코드는 실제와 같은 한 줄', () => {
    expect(r('MOVED_DONE', 'SUCCEEDED')).toBe('기지개 동작을 마쳤습니다');
    expect(r('MOVED_UNFINISHED', 'FAILED')).toBe('기지개: 끝까지 하지 못했습니다');
    expect(r('PREP_TIMEOUT', 'FAILED')).toBe('기지개: 준비 자세에서 시간이 초과됐습니다');
    expect(r('MOVED_UNFINISHED', 'FAILED', 'Greet')).toBe('인사: 끝까지 하지 못했습니다');
  });
  it('「성공」 · 「하지 않았습니다」 · 영어 코드 없음', () => {
    for (const t of [r('MOVED_DONE', 'SUCCEEDED'), r('MOVED_UNFINISHED', 'FAILED'), r('PREP_TIMEOUT', 'FAILED')]) {
      expect(t).not.toMatch(/성공|하지 않았습니다|MOVED|PREP|TIMEOUT/);
    }
  });
  it('다른 코드 글은 그대로', () => {
    expect(r('BODY_CONFIRMED', 'SUCCEEDED')).toBe('기지개: 성공');
    expect(r('TIMEOUT', 'FAILED')).toBe('기지개: 실패 · 로봇이 제시간에 응답하지 않았습니다');
    expect(r('PREPARING', 'RUNNING')).toBe('일어서는 중 · 이어서 기지개');
  });
  it('영어 화면', () => {
    expect(en(r('MOVED_DONE', 'SUCCEEDED'))).toBe('Stretch motion finished');
    expect(en(r('MOVED_UNFINISHED', 'FAILED'))).toBe('Stretch: did not finish');
    expect(en(r('PREP_TIMEOUT', 'FAILED'))).toBe('Stretch: timed out getting into position');
  });
  it('시뮬 CONFIRMED 글은 9f76307c1 과 같음 (한국어 · 영어, Codex 15:53 막음)', () => {
    // 9f76307c1 에서 잰 값 (12/08 15:58)
    const base: [string, string, string][] = [
      ['Sit', '앉기: 성공 · 시뮬레이터 동작을 마쳤습니다', 'Sit: Succeeded · 시뮬레이터 동작을 마쳤습니다'],
      ['Stretch', '기지개: 성공 · 시뮬레이터 동작을 마쳤습니다', 'Stretch: Succeeded · 시뮬레이터 동작을 마쳤습니다'],
      ['Greet', '인사: 성공 · 시뮬레이터 동작을 마쳤습니다', 'Hello: Succeeded · 시뮬레이터 동작을 마쳤습니다'],
    ];
    for (const [a, ko, eng] of base) {
      expect(r('CONFIRMED', 'SUCCEEDED', a)).toBe(ko);
      expect(en(ko)).toBe(eng);
    }
    expect(en('시뮬레이터 동작을 마쳤습니다')).toBeNull();
  });
});

// 실패 목록 38: K-06 이 화면마다 다르게(임무 탭 「시뮬 · 점검」 · 로봇 탭 「데모」 · 목록 줄 「시뮬 · 조종 중 · 나」).
// 로봇 종류(실제 · 시뮬 · 데모)는 한 함수(robotKind): 목록 요약 demo 또는 가용 demo 가 참이면 데모 · 아니면 sim 이면 시뮬 · 아니면 실제
import { describe, expect, it } from 'vitest';
import { KIND_NAME, robotKind } from '../fleetorder';
import { railLine } from '../screens/u4/robotu4';
import { ROBOTS } from './fixtures';

const K06 = { ...ROBOTS[1], id: 'k6', name: 'K-06', sim: true, demo: true };
describe('[38] 로봇 종류 한 규칙', () => {
  it('robotKind: 요약 demo · 가용 demo 어느 쪽이든 참이면 데모 · 시뮬 · 실제', () => {
    expect([robotKind({ sim: true, demo: true }), robotKind({ sim: true }, true), robotKind({ sim: true, demo: false }), robotKind({ sim: false }), robotKind({})]).toEqual(['demo', 'demo', 'sim', 'real', 'real']);
    expect(KIND_NAME).toEqual({ real: '실제', sim: '시뮬', demo: '데모' });
  });
  it('로봇 탭 목록 줄: 가용 demo 를 아직 못 받아도(빈 묶음) 요약 demo 면 「데모 · …」', () => {
    expect(railLine(K06, 'u-park').split(' · ')[0]).toBe('데모');
    expect(railLine({ ...K06, demo: false }, 'u-park').split(' · ')[0]).toBe('시뮬');
    expect(railLine({ ...K06, demo: false }, 'u-park', true).split(' · ')[0]).toBe('데모');
  });
  it('[38] 묶음 머리가 「점검 중」 · 「충전 중」 이면 쉬는 로봇 줄도 같은 말(W4 02:19 · 줄만 「대기」 였음) · 영어 판도', async () => {
    const idle = { ...K06, status: 'IDLE', online: true } as typeof K06;
    expect(railLine(idle, 'u-park', false, '점검 중')).toBe('데모 · 점검 중');
    expect(railLine(idle, 'u-park', false, '충전 중')).toBe('데모 · 충전 중');
    // W15 11/30: 넷째 값 = 관제 배지와 같은 낱말(stateWord)이라 받은 그대로(예전엔 점검 · 충전 밖은 「대기」 로 바꿨음)
    expect(railLine(idle, 'u-park', false, '대기')).toBe('데모 · 대기');
    expect(railLine(idle, 'u-park', false, '연결 전')).toBe('데모 · 연결 전');
    const { EN_RULES } = await import('../lang.en');
    const en = (t: string) => { for (const [re, f] of EN_RULES) { const g = re.exec(t); if (g) return f(g); } return t; };
    expect(en('데모 · 점검 중')).toBe('Demo · Inspecting');   // GATE d279366c: 관제 배지 · 지도 줄과 같은 공통 사전 낱말
  });
});

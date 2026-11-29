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
});

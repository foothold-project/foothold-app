// 12/03 검증 A2.1: 로봇 › K-02 › 임무 추가에서 로봇 줄 · 아래 「고른 것」 칸에 이름 대신 상태 글만 보였다(일정 응답에 robot_name 이 빈 경우).
// 이름은 일정 응답이 먼저, 비면 로봇 목록 이름.
import { describe, expect, it } from 'vitest';
import type { RobotAvailability } from '../../../contracts/ts';
import type { Robot } from '../fake';
import { availName } from '../screens/missionsu6';

const robots = [{ id: 'r2', name: 'K-02' }] as unknown as Robot[];
const a = (x: Partial<RobotAvailability>) => ({ robot_id: 'r2', state: 'FREE', ...x }) as RobotAvailability;

describe('availName', () => {
  it('일정 응답 이름을 먼저 쓴다', () => expect(availName(a({ robot_name: 'K-02 서버' }), robots)).toBe('K-02 서버'));
  it('이름이 비면 로봇 목록 이름', () => {
    expect(availName(a({}), robots)).toBe('K-02');
    expect(availName(a({ robot_name: '' }), robots)).toBe('K-02');
  });
  it('둘 다 없으면 빈 글(상태 글을 이름으로 쓰지 않음)', () => expect(availName(a({ robot_id: 'zz' }), robots)).toBe(''));
});

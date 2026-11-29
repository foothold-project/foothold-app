// 다시 띄울 서버 계약(lead 08:22): 가용 · 일정 state MAINTENANCE 와 Lease.driving 필수. 계약 생성물이 오기 전이든 뒤든 화면이 안전한지
import { describe, expect, it } from 'vitest';
import type { RobotAvailability, RobotSummary } from '../../../contracts/ts';
import { toRobot } from '../fake';
import { KIND, STATE, slotLabel } from '../screens/missiontab';
import { stateText } from '../screens/missionsu6';

const sum = (lease: object | null) => ({ id: 'r1', name: 'K-01', status: 'IDLE', battery: 80, online: true, simulation: false, lease } as unknown as RobotSummary);

describe('계약 준비: MAINTENANCE · driving', () => {
  it('가용 state MAINTENANCE = 「점검」 (임무 탭 칸 · 점검 창 한 줄)', () => {
    expect(STATE.MAINTENANCE).toBe('점검');
    expect(stateText({ robot_id: 'r1', state: 'MAINTENANCE' } as unknown as RobotAvailability, [])).toBe('점검');
  });
  it('일정 칸 kind MAINTENANCE = 「점검」', () => {
    expect(KIND.MAINTENANCE).toBe('점검');
    const names = (id: string) => (id === 's1' ? '1층 순찰' : '');
    expect(slotLabel({ kind: 'MAINTENANCE', scenario_id: null } as never, names)).toBe('점검');   // 임무 칸 글 「임무」 가 아님
    expect(slotLabel({ kind: 'BATTERY_SWAP', scenario_id: null } as never, names)).toBe('배터리 교체');
    expect(slotLabel({ kind: 'CONFIRMED', scenario_id: 's1' } as never, names)).toBe('1층 순찰');
    expect(slotLabel({ kind: 'CONFIRMED', scenario_id: null } as never, names)).toBe('임무');
  });
  it('모르는 state 는 글을 비우지 않고 값 그대로', () => {
    expect(stateText({ robot_id: 'r1', state: 'NEW_STATE' } as unknown as RobotAvailability, [])).toBe('NEW_STATE');
  });
  it('lease.driving 이 없으면 false · true 면 true · false 면 false', () => {
    const L = { holder_type: 'USER', user: { id: 'u', display_name: '이OO' }, since: '2026-11-29T00:00:00Z' };
    expect(toRobot(sum(L)).holder?.driving).toBe(false);
    expect(toRobot(sum({ ...L, driving: true })).holder?.driving).toBe(true);
    expect(toRobot(sum({ ...L, driving: false })).holder?.driving).toBe(false);
  });
});

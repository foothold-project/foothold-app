// 분류: 시험 · 작성: 2026-12-06 Claude (task_e1dbb388b4ea) · 근거: 팀장 12/06 06:06 임무 탭 그림 318~320 · 요지: 겹친 실패 칸 한 막대 · 붙은 로봇 먼저 · 상태: 새로
import { describe, expect, it } from 'vitest';
import { stackFailed, shown } from '../screens/missionsu6';
import type { RobotAvailability, ScheduleSlot } from '../../../contracts/ts';

const slot = (id: string, start: string, end: string, run_state: ScheduleSlot['run_state'], robot_id = 'k3', scenario_id = 's1') =>
  ({ id, robot_id, scenario_id, start: `2026-12-06T${start}:00+09:00`, end: `2026-12-06T${end}:00+09:00`, run_state, kind: 'CONFIRMED' } as ScheduleSlot);

describe('MISSIONTAB-0608', () => {
  it('같은 로봇 · 임무의 겹친 실패 칸은 한 막대로 묶고 횟수를 센다', () => {
    const many = Array.from({ length: 412 }, (_, i) => slot(`f${i}`, `04:${String(1 + Math.floor(i / 12)).padStart(2, '0')}`, `05:${String(21 + Math.floor(i / 50)).padStart(2, '0')}`, 'FAILED'));
    const out = stackFailed([...many, slot('ok', '05:35', '06:55', null), slot('other', '04:10', '05:00', 'FAILED', 'k5')]);
    expect(out).toHaveLength(3);
    const k3 = out.find((x) => x.id === 'f0')!;
    expect(k3.tries).toBe(412);
    expect(k3.end).toBe('2026-12-06T05:29:00+09:00');
    expect(out.find((x) => x.id === 'ok')!.tries).toBeUndefined();
  });
  it('떨어진 실패 칸 · 다른 상태 칸은 묶지 않는다', () => {
    expect(stackFailed([slot('a', '04:00', '04:30', 'FAILED'), slot('b', '05:00', '05:30', 'FAILED'), slot('c', '05:10', '05:20', 'DONE')])).toHaveLength(3);
  });
  it('쓸 수 있는 로봇은 붙은 로봇이 먼저 · 연결 전은 뒤', () => {
    const av = (robot_id: string, state: RobotAvailability['state']) => ({ robot_id, robot_name: robot_id, state } as RobotAvailability);
    const ids = shown([av('Go2 X', 'OFFLINE'), av('Go2-8585', 'OFFLINE'), av('K-02', 'BUSY'), av('K-03', 'FREE'), av('K-04', 'CHARGING')], []).map((a) => a.robot_id);
    expect(ids).toEqual(['K-03', 'K-04', 'K-02', 'Go2 X', 'Go2-8585']);
  });
});

// 근무조 · 대기조 교대 흉내(팀장 12/03 07:25 「근무조 · 대기조가 바뀔 때마다 작은 지도 · 관제 지도 보기 · 관제 타일 · 로봇 목록이 모두 함께」):
// 네 곳은 서버 RobotSummary.shift_group → toRobot(Robot.shiftGroup) 한 값을 shiftBuckets 한 함수로 읽는다. 목록 한 벌의 조만 바꿔 넷이 같이 옮겨 가는지 본다
import { describe, expect, it } from 'vitest';
import type { RobotSummary } from '../../../contracts/ts';
import { toRobot, type Robot } from '../fake';
import { miniTags, wallBlocks, type TileFacts } from '../proto/u5';
import { mapDots } from '../proto/u5map';
import { railGroup, shiftBuckets } from '../screens/u4/railgroup';

type G = 'ON_DUTY' | 'STANDBY';
const summary = (id: string, shift_group: G) => ({ id, name: id, model: 'unitree_go2', owner: { id: 'u', display_name: '운영자' }, connection: 'ONLINE', status: 'IDLE', simulation: false, demo: true,
  battery: { soc: 0.8, updated_at: '2026-12-03T00:00:00Z' }, location: null, current_run: null, lease: null, devices: null, shift_group } as unknown as RobotSummary);
const tf = (x: Robot) => ({ x, demo: true, charging: false, job: null, level: null, sim: false, lostNow: false, lostAt: null, onRun: false, paused: null, driving: false } as unknown as TileFacts);
/** 서버 목록 한 벌(조 값) → 네 화면이 읽는 결과 */
function views(groups: Record<string, G>) {
  const robots = Object.entries(groups).map(([id, g]) => toRobot(summary(id, g))), all = robots.map(tf);
  const wall = Object.fromEntries(wallBlocks(all).flatMap((b) => b.robots.map((f) => [f.x.id, b.shift])));   // 관제 타일 장(근무조 · 대기조)
  const side = shiftBuckets(all, () => 'idle', (f) => f.x.shiftGroup, (f) => !f.sim && !f.demo);          // 관제 지도 보기 오른쪽 목록 (MapSide 와 같은 부름)
  const dots = mapDots(all, '', null);                                                                    // 관제 지도 보기 3D · 로봇 탭 작은 지도 점
  const tags = miniTags(all, '', null);                                                                   // 관제 작은 지도 이름표
  const rail = shiftBuckets(robots, (x) => railGroup(null), (x) => x.shiftGroup);                         // 로봇 탭 왼쪽 목록 (Rail 과 같은 부름)
  const of = (id: string) => ({ wall: wall[id], side: side.duty.some((f) => f.x.id === id) ? 'duty' : 'rest', dot: dots.has(id), tag: tags.has(id), rail: rail.duty.some((x) => x.id === id) ? 'duty' : 'rest' });
  return { of };
}
const DUTY = { wall: 'duty', side: 'duty', dot: false, tag: true, rail: 'duty' }, REST = { wall: 'rest', side: 'rest', dot: true, tag: false, rail: 'rest' };

describe('교대 흉내: 조 값 하나가 바뀌면 네 화면이 같이', () => {
  it('주간 → 야간: K-02 근무조 → 대기조 · K-09 대기조 → 근무조가 타일 · 지도 보기 목록 · 지도 점 · 작은 지도 · 로봇 목록에 모두', () => {
    const day = views({ 'K-02': 'ON_DUTY', 'K-03': 'ON_DUTY', 'K-09': 'STANDBY', 'K-10': 'STANDBY' });
    expect(day.of('K-02')).toEqual(DUTY); expect(day.of('K-09')).toEqual(REST);
    const night = views({ 'K-02': 'STANDBY', 'K-03': 'STANDBY', 'K-09': 'ON_DUTY', 'K-10': 'ON_DUTY' });   // 서버 SHIFT_CHANGED 뒤 같은 목록
    expect(night.of('K-02')).toEqual(REST); expect(night.of('K-03')).toEqual(REST);
    expect(night.of('K-09')).toEqual(DUTY); expect(night.of('K-10')).toEqual(DUTY);
  });
});

// 인계 · 복귀 실행 (조정 12/04 04:30 · 운영 데모 K-03): 서버 current_run.returning = true 면 관제 타일은 «임무 중 · 할 일 13/13»
// 이 아니라 «복귀 중» 배지와 글 · 진행 막대 없음. 넘긴 지점은 서버가 이미 빼서 준다.
import { describe, expect, it } from 'vitest';
import type { Robot } from './fixtures';
import { facts, tileBadge } from '../proto/u5';
import { toRobot } from '../fake';

const base = { owner: 'u-kim', ownerName: '김OO', battery: 70, online: true, seenAt: '14:05:20', status: 'RUNNING' };
const RUNX = (returning?: boolean) => ({ id: 'r1', run_id: 'r1', scenario_name: '순찰', status: 'MOVING', step: 13, wait_reason: null,
  fail_code: null, progress: { done: returning ? 4 : 13, total: 13 }, ...(returning ? { returning } : {}) }) as unknown as Robot['run'];
const F = (r: Partial<Robot>, demo = true) => facts({ id: 'k03', name: 'K-03', ...base, sim: true, ...r } as Robot, 'u-kim', new Map(),
  { demo, label: null, charging: false, job: null });

describe('복귀 중 (인계 뒤 원 로봇)', () => {
  it('returning 이면 배지 «복귀 중» · 임무 진척 막대 없음', () => {
    const f = F({ run: RUNX(true) });
    expect(tileBadge(f)?.text).toBe('복귀 중');
    expect(f.mission).toBeNull();
    expect(f.returning).toBe(true);
  });
  it('보통 임무는 그대로 «임무 중 · 13/13»', () => {
    const f = F({ run: RUNX(false), mission: '순찰 13/13' });
    expect(tileBadge(f)?.text).toBe('임무 중');
    expect(f.mission).toEqual({ name: '순찰', done: 13, total: 13 });
    expect(f.returning).toBe(false);
  });
  it('목록 요약 → 화면 값: 복귀 실행은 임무 이름 · 진행 글을 만들지 않는다', () => {
    const summary = { id: 'k03', name: 'K-03', simulation: true, connection: 'ONLINE', status: 'RUNNING',
      current_run: { id: 'r1', status: 'MOVING', scenario_name: '순찰', progress: { done: 4, total: 13 }, returning: true } };
    expect(toRobot(summary as never).mission).toBeUndefined();
    expect(toRobot({ ...summary, current_run: { ...summary.current_run, returning: undefined } } as never).mission).toBe('순찰 4/13');
  });
});

describe('복귀 중 · 화면 state.run (조정 04:36)', () => {
  it('목록이 아직 보통 임무여도 받은 state.run.returning 이면 «복귀 중»', async () => {
    const { returningOf } = await import('../fake');
    const list = { id: 'r1', status: 'MOVING', scenario_name: '순찰', progress: { done: 13, total: 13 } } as unknown as Robot['run'];
    expect(returningOf({ run: list }, { run: { run_id: 'r1', status: 'MOVING', returning: true } })).toBe(true);
    expect(returningOf({ run: list }, { run: { run_id: 'r1', status: 'MOVING' } })).toBe(false);
    expect(returningOf({ run: list }, { run: { run_id: 'r1', status: 'COMPLETED', returning: true } })).toBe(false);
  });
});

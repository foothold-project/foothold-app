// 관제 머리 칩(lead 14:08 · 팀장 지적 7/9): 상태 칩 합 = 전체. 「대기 · 임무 전」 처럼 칩이 없던 상태는 대기 칩(로봇 탭 railgroup 넷째 묶음과 같은 「남는 것은 대기」)
import { describe, expect, it } from 'vitest';
import { GROUP, STATE_GROUPS, tileBadge, type TileFacts } from '../proto/u5';
import type { Robot } from '../fake';
import u5src from '../proto/u5.tsx?raw';

const robot = (id: string, over: Partial<Robot> = {}): Robot => ({ id, name: id, owner: 'u-lee', ownerName: '이OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', ...over } as Robot);
const tf = (x: Robot, over: Partial<TileFacts> = {}) => ({ x, demo: false, charging: false, job: null, level: null, sim: false, lostNow: false, lostAt: null, onRun: false, paused: null, driving: false, ...over } as unknown as TileFacts);
const job = (kind: 'maint' | 'swap') => ({ kind } as unknown as TileFacts['job']);

// 9 대 · 관제 K-01 ~ K-09 같은 섞임(데모 · 실기 · 시뮬 · 끊김 · 잠금 · 조종 · 임무 없음 · 실패 · 충전 · 점검)
const NINE: TileFacts[] = [
  tf(robot('K-01'), { demo: true, onRun: true }),                                      // 데모 임무 중
  tf(robot('K-02'), { demo: true, charging: true }),                                   // 충전 중
  tf(robot('K-03', { mode: 'TELEOP' } as Partial<Robot>), { demo: true }),              // 데모 · TELEOP · 임무 없음 = 대기 · 임무 전
  tf(robot('K-04', { status: 'ERROR' }), { demo: true, level: 'bad' }),                 // 데모 · 임무 실패 뒤 = 대기 · 경고
  tf(robot('K-05', { status: 'STOP_LATCHED' }), { level: 'bad' }),                      // 실기 정지 잠금
  tf(robot('K-06'), { job: job('maint') }),                                            // 점검 중
  tf(robot('K-07', { online: false }), { lostNow: true, level: 'warn' }),              // 다시 연결 중 · 주의
  tf(robot('K-08'), { driving: true }),                                                // 조종 중
  tf(robot('S-1', { sim: true }), { sim: true }),                                      // 시뮬
];
const count = (fs: TileFacts[]) => Object.fromEntries(STATE_GROUPS.map((g) => [g, fs.filter(GROUP[g]).length]));

describe('관제 상태 칩 합 = 전체', () => {
  // C53 (FIX-LIST 다듬기 3 · 조정 12/04 04:51): 경고 · 주의 로봇은 그 칩에만 든다. 상태 칩 합 + 경고 + 주의 = 전체 · 한 로봇은 칩 하나에만
  const WARN = ['경고', '주의'] as const;
  it('9 대 섞임: 상태 칩 합 6 + 경고 · 주의 3 = 9 · 한 로봇은 칩 하나에만', () => {
    const c = count(NINE);
    expect(Object.values(c).reduce((a, b) => a + b, 0) + NINE.filter(GROUP['경고']).length + NINE.filter(GROUP['주의']).length).toBe(9);
    for (const f of NINE) expect([...STATE_GROUPS, ...WARN].filter((g) => GROUP[g](f)), f.x.id).toHaveLength(1);
    expect(c).toEqual({ '임무 중': 1, '충전': 1, '점검': 1, '연결 중': 0, '대기': 2, '시뮬': 1 });
  });
  it('K-03(데모 · 임무 없음)은 대기 칩 · 배지 「대기 · 임무 전」 · K-04(실패 뒤 경고)는 경고 칩에만', () => {
    expect(tileBadge(NINE[2])?.text).toBe('대기 · 임무 전');
    expect(GROUP['대기'](NINE[2])).toBe(true); expect(GROUP['대기'](NINE[3])).toBe(false);
    expect(GROUP['경고'](NINE[3])).toBe(true);
    expect(NINE.filter(GROUP['경고']).length + NINE.filter(GROUP['주의']).length).toBe(3);
  });
  it('모든 배지 갈래 · 배지 없음(상태 모름)도 상태 칩 하나에 · 충전 · 점검 중인 시뮬은 충전 · 점검 하나', () => {
    const odd = [
      tf(robot('pre', { online: false, seenAt: undefined })), tf(robot('lost', { online: false })), tf(robot('fall'), {}),
      tf(robot('swap'), { job: job('swap') }), tf(robot('paused'), { onRun: true, paused: '일시정지' }),
      tf(robot('unk', { unknown: 'summary' } as Partial<Robot>)), tf(robot('simc', { sim: true }), { sim: true, charging: true }),
      tf(robot('simm', { sim: true }), { sim: true, job: job('maint') }), tf(robot('simrun', { sim: true }), { sim: true, onRun: true }),
    ];
    for (const f of odd) expect(STATE_GROUPS.filter((g) => GROUP[g](f)), f.x.id).toHaveLength(1);
    expect([odd[6], odd[7], odd[8]].map((f) => STATE_GROUPS.find((g) => GROUP[g](f)))).toEqual(['충전', '점검', '임무 중']);   // 실기 = 데모 = 시뮬(팀장 12/03 03:46): 임무 중 시뮬은 임무 중 칩 하나
    expect(STATE_GROUPS.find((g) => GROUP[g](tf(robot('simidle', { sim: true }), { sim: true })))).toBe('시뮬');
  });
  it('머리 줄: 대기 칩을 그리고 · 경고 · 주의 앞에 세로 선(겹쳐 셈)', () => {
    expect(u5src).toContain("{cnt('대기', IC.home, n(GROUP['대기']))}");
    const sep = u5src.indexOf('data-sep="overlap"');
    expect(sep).toBeGreaterThan(u5src.indexOf("{cnt('시뮬'")); expect(sep).toBeLessThan(u5src.indexOf("{cnt('경고'"));
  });
});

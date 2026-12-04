// 관제 1 쪽 8 칸 = Go2 X · 지형 시뮬 · 근무조 6 (충전 1 · 점검 1 · 나머지 임무), 근무조가 한 장을 넘으면 일 없는 근무조를 뒤 장으로 (팀장 12/04)
import { describe, expect, it } from 'vitest';
import { wallBlocks, type TileFacts } from '../proto/u5';
import { dutyFirst } from '../screens/u4/railgroup';
import type { Robot } from './fixtures';

const bot = (name: string, shiftGroup: 'ON_DUTY' | 'STANDBY' | undefined, over: Partial<Robot> = {}): Robot =>
  ({ id: name.toLowerCase(), name, owner: 'u-kim', ownerName: '김OO', battery: 70, online: true, seenAt: '14:00:00', status: 'IDLE', shiftGroup, sim: true, ...over } as Robot);
type Job = 'run' | 'charge' | 'maint' | 'idle';
const tf = (x: Robot, job: Job, demo = true) => ({ x, sim: !!x.sim && !demo, demo, onRun: job === 'run', charging: job === 'charge',
  job: job === 'maint' ? { kind: 'maint' } : null, level: null, lostNow: false } as unknown as TileFacts);
const names = (b: { robots: TileFacts[] }) => b.robots.map((f) => f.x.name);

describe('dutyFirst', () => {
  it('한 장 안이면 차례 그대로 · 넘으면 일하는 것 먼저(차례 유지)', () => {
    expect(dutyFirst([1, 2, 3], 8, (n) => n !== 1)).toEqual([1, 2, 3]);
    expect(dutyFirst([1, 2, 3, 4], 3, (n) => n % 2 === 0)).toEqual([2, 4, 1, 3]);
  });
});

describe('wallBlocks: 1 쪽 8 칸 구성', () => {
  const page1 = [tf(bot('Go2 X', undefined, { sim: false }), 'idle', false), tf(bot('K-10', undefined), 'run', false),
    tf(bot('K-02', 'ON_DUTY'), 'run'), tf(bot('K-03', 'ON_DUTY'), 'run'), tf(bot('K-04', 'ON_DUTY'), 'charge'),
    tf(bot('K-05', 'ON_DUTY'), 'run'), tf(bot('K-06', 'ON_DUTY'), 'maint'), tf(bot('K-07', 'ON_DUTY'), 'run')];
  const rest = [tf(bot('K-09', 'STANDBY'), 'idle'), tf(bot('K-11', 'STANDBY'), 'charge')];
  it('근무조 6 + Go2 X + 지형 시뮬 = 1 쪽 8 칸 · 충전 1 · 점검 1 · 지형 1 · 임무 4', () => {
    const b = wallBlocks([...page1, ...rest]);
    expect(b.map((x) => x.shift)).toEqual(['duty', 'rest']);
    expect(names(b[0])).toEqual(['Go2 X', 'K-10', 'K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07']);
    const fs = b[0].robots;
    expect([fs.filter((f) => f.charging).length, fs.filter((f) => f.job?.kind === 'maint').length, fs.filter((f) => f.demo && f.onRun).length]).toEqual([1, 1, 4]);
  });
  it('교대 자리 넘기기 · 대신 맡기 사이 근무조 7 대: 일 없는 근무조가 뒤 장으로, 1 쪽 구성 그대로', () => {
    const extra = tf(bot('K-08', 'ON_DUTY'), 'idle');
    const b = wallBlocks([page1[0], page1[1], extra, ...page1.slice(2), ...rest]);
    expect(b.map((x) => [x.shift, x.robots.length])).toEqual([['duty', 8], ['duty', 1], ['rest', 2]]);
    expect(names(b[0])).toEqual(['Go2 X', 'K-10', 'K-02', 'K-03', 'K-04', 'K-05', 'K-06', 'K-07']);
    expect(names(b[1])).toEqual(['K-08']);
  });
});

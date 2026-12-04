// 대신 맡은 대기조 자리(task_4b380fc57dc5 [3] · mai 12/04 10:12): 임무 중인 대기조 시뮬 로봇은 임무 없는 근무조 자리로, 내준 로봇은 대기조 장으로
import { describe, expect, it } from 'vitest';
import { coverSeats, wallBlocks, type TileFacts } from '../proto/u5';
import { seatLines } from '../proto/wallflip';
import type { Robot } from './fixtures';

type Over = Partial<Robot> & { onRun?: boolean; charging?: boolean; maint?: boolean; demo?: boolean };
const tf = (name: string, shiftGroup: 'ON_DUTY' | 'STANDBY', o: Over = {}): TileFacts => {
  const { onRun = false, charging = false, maint = false, demo = true, ...x } = o;
  return { x: { id: name.toLowerCase(), name, owner: 'u', battery: 80, online: true, seenAt: '10:00:00', status: onRun ? 'RUNNING' : 'IDLE', shiftGroup, shiftCrew: shiftGroup === 'ON_DUTY' ? 'DAY' : 'NIGHT', sim: true, ...x } as Robot,
    sim: false, demo, onRun, charging, job: maint ? { kind: 'maint' } : null, level: 'ok', flag: null, why: '', alert: false, lostAt: null, lostNow: false } as unknown as TileFacts;
};
const names = (b: { robots: TileFacts[] }) => b.robots.map((f) => f.x.name);
const shift = (l: TileFacts[]) => Object.fromEntries(l.map((f) => [f.x.name, f.x.shiftGroup]));

describe('coverSeats', () => {
  it('과열로 쉬는 K-03 대신 도는 대기조 K-13 = 근무조 장 · K-03 = 대기조 장', () => {
    const wall = [tf('K-02', 'ON_DUTY', { onRun: true }), tf('K-03', 'ON_DUTY', { maint: true }), tf('K-04', 'ON_DUTY', { onRun: true }), tf('K-13', 'STANDBY', { onRun: true }), tf('K-14', 'STANDBY')];
    const b = wallBlocks(coverSeats(wall));
    expect(names(b[0])).toEqual(['K-02', 'K-04', 'K-13']);
    expect(names(b[1])).toEqual(['K-03', 'K-14']);
  });
  it('받은 로봇은 내준 로봇 자리로(자리 고정) · 나머지 제자리', () => {
    const before = [tf('K-02', 'ON_DUTY', { onRun: true }), tf('K-03', 'ON_DUTY', { onRun: true }), tf('K-04', 'ON_DUTY', { onRun: true }), tf('K-13', 'STANDBY')];
    const nat0 = { duty: ['k-02', 'k-03', 'k-04'], rest: ['k-13'] }, sh0 = new Map(before.map((f) => [f.x.id, f.x.shiftGroup]));
    const after = coverSeats([tf('K-02', 'ON_DUTY', { onRun: true }), tf('K-03', 'ON_DUTY', { charging: true }), tf('K-04', 'ON_DUTY', { onRun: true }), tf('K-13', 'STANDBY', { onRun: true })]);
    const sh1 = new Map(after.map((f) => [f.x.id, f.x.shiftGroup]));
    const lines = seatLines({ nat: nat0, show: nat0, shift: sh0 }, { duty: ['k-02', 'k-04', 'k-13'], rest: ['k-03'] }, sh1);
    expect(lines.duty).toEqual(['k-02', 'k-13', 'k-04']);
    expect(lines.rest).toEqual(['k-03']);
  });
  it('내줄 자리는 쉬는 칸 → 충전 → 그 밖 차례 · 남는 대기조는 그대로', () => {
    const wall = [tf('K-02', 'ON_DUTY'), tf('K-05', 'ON_DUTY', { charging: true }), tf('K-06', 'ON_DUTY', { maint: true }), tf('K-13', 'STANDBY', { onRun: true }), tf('K-14', 'STANDBY', { onRun: true })];
    expect(shift(coverSeats(wall))).toEqual({ 'K-02': 'ON_DUTY', 'K-05': 'STANDBY', 'K-06': 'STANDBY', 'K-13': 'ON_DUTY', 'K-14': 'ON_DUTY' });
    const full = [tf('K-02', 'ON_DUTY', { onRun: true }), tf('K-13', 'STANDBY', { onRun: true })];
    expect(shift(coverSeats(full))).toEqual({ 'K-02': 'ON_DUTY', 'K-13': 'STANDBY' });
  });
  it('실기 · 교대 조 없는 로봇(지형 코스 K-10 · 예비 K-16) · 복귀 중은 짝짓지 않음 · 임무가 끝나면 서버 조 그대로', () => {
    const wall = [tf('Go2 X', 'ON_DUTY', { demo: false, shiftCrew: null }), tf('K-10', 'ON_DUTY', { shiftCrew: null }), tf('K-16', 'STANDBY', { onRun: true, shiftCrew: null }),
      tf('K-15', 'STANDBY', { onRun: true, run: { returning: true } as Robot['run'] })];
    expect(shift(coverSeats(wall))).toEqual({ 'Go2 X': 'ON_DUTY', 'K-10': 'ON_DUTY', 'K-16': 'STANDBY', 'K-15': 'STANDBY' });
    const done = [tf('K-03', 'ON_DUTY'), tf('K-13', 'STANDBY')];
    expect(shift(coverSeats(done))).toEqual({ 'K-03': 'ON_DUTY', 'K-13': 'STANDBY' });
  });
  it('복귀 중인 근무조 로봇은 자리를 내준다', () => {
    const wall = [tf('K-03', 'ON_DUTY', { onRun: true, run: { returning: true } as Robot['run'] }), tf('K-13', 'STANDBY', { onRun: true })];
    expect(shift(coverSeats(wall))).toEqual({ 'K-03': 'STANDBY', 'K-13': 'ON_DUTY' });
  });
});

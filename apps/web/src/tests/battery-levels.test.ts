// 배터리 두 단계 (mai 11/30 21:05): 문턱은 서버 조직 설정 (battery_low_pct · battery_critical_pct), 받기 전 기본 20 · 10 (서버 기본과 같음).
// 주의 = 주황 「배터리 낮음」, 경고 = 빨강 「배터리 매우 낮음」. 예전에는 20 % 박힌 한 단계라 0 % 도 「주의」였다.
import { afterEach, describe, expect, it } from 'vitest';
import { robotStatus, setBatteryLevels, type Robot } from '../fake';

const R = (battery: number | null): Robot => ({ id: 'r', name: 'K-03', owner: 'o', ownerName: '이OO', battery, online: true, seenAt: '', status: 'RUNNING', sim: false });

describe('배터리 단계', () => {
  afterEach(() => setBatteryLevels(null));
  it('기본 20 · 10: 25 = 보통 · 15 = 주의 · 5 와 0 = 경고', () => {
    expect(robotStatus(R(25)).tone).toBe('ok');
    expect(robotStatus(R(15))).toEqual({ tone: 'warn', text: '배터리 낮음' });
    expect(robotStatus(R(5))).toEqual({ tone: 'bad', text: '배터리 매우 낮음' });
    expect(robotStatus(R(0))).toEqual({ tone: 'bad', text: '배터리 매우 낮음' });
  });
  it('서버 값을 받으면 그 문턱 (30 · 15)', () => {
    setBatteryLevels({ battery_low_pct: 30, battery_critical_pct: 15 });
    expect(robotStatus(R(25))).toEqual({ tone: 'warn', text: '배터리 낮음' });
    expect(robotStatus(R(14))).toEqual({ tone: 'bad', text: '배터리 매우 낮음' });
  });
  it('경고 문턱이 없는 옛 서버는 경고 10 · 경고가 주의 이상이면 주의 문턱까지만', () => {
    setBatteryLevels({ battery_low_pct: 25 });
    expect(robotStatus(R(9)).text).toBe('배터리 매우 낮음');
    setBatteryLevels({ battery_low_pct: 8, battery_critical_pct: 10 });
    expect(robotStatus(R(9)).tone).toBe('ok');
  });
});

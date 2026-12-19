// W191 (GATE-98fc30db-INDEP 보류 셋 · mai 21:23):
// 1) 관제 타일 배터리 경고는 한 타일에 한 곳 (머리표가 배터리를 말하면 칸은 덧말 · 색 없음 · 잠금이 머리표면 칸에 한 번)
// 2) 넘기기 완료 알림은 다른 완료 알림과 같은 4 초 (C3 6 초 예외 거둠)
// 3) 임무 만들기 지도에는 승인 시안 u6_5 에 없는 2D/3D 전환 · 「처음 시점」 단추가 없음 (조작 안내 줄은 시안에 있어 둠)
import { describe, expect, it } from 'vitest';
import { facts } from '../proto/u5';
import { ROBOTS, type Robot } from './fixtures';
import handSrc from '../screens/u4/handover.tsx?raw';
import u6Src from '../screens/missionsu6.tsx?raw';
import map3dSrc from '../screens/missionsu6map3d.tsx?raw';

const base = ROBOTS.find((r) => r.id === 'r7')!;
const f = (p: Partial<Robot>) => facts({ ...base, ...p } as Robot, 'u-park', new Map());

describe('W191 1 · 배터리 경고 한 곳', () => {
  it('잠기지 않은 BATTERY_LOW: 머리표만 「배터리 낮음」 · 칸은 덧말 · 색 없음', () => {
    const t = f({ battery: 15, attention: ['BATTERY_LOW'] } as Partial<Robot>);
    expect(t.why).toContain('배터리');
    expect(t.bat[1]).not.toContain('배터리');
    expect(t.bat[2]).toBe('');
  });
  it('정지 잠금 + BATTERY_CRITICAL: 머리표는 잠금 · 칸에 「배터리 매우 낮음」 빨강 한 번', () => {
    const t = f({ battery: 0, status: 'STOP_LATCHED', attention: ['STOP_LATCHED', 'BATTERY_CRITICAL'] } as Partial<Robot>);
    expect(t.why).not.toContain('배터리');
    expect(t.bat[1]).toBe('배터리 매우 낮음');
    expect(t.bat[2]).toBe(' r');
  });
});

describe('W191 2 · 3 · 시간 · 시안 밖 조작', () => {
  it('넘기기 완료에 따로 정한 알림 시간 없음(섬 기본 4 초)', () => {
    expect(handSrc).not.toMatch(/HAND_DONE_MS|ms:\s*6000/);
  });
  it('지도 보기 2D/3D 전환 · 처음 시점 단추 없음', () => {
    expect(u6Src).not.toContain('data-plan-map-view');
    expect(map3dSrc).not.toContain('data-map-home');
    expect(map3dSrc).not.toContain('처음 시점');
  });
});

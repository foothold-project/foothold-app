// W52 · 데모 로봇 · 데모 현장을 실기처럼(팀장 11:21 「등록한 지도는 실제 지도 · 데모도 실제 로봇이라고 생각하고 세팅」): 분기마다 데모 = 실기 같은 결과
import { describe, expect, it } from 'vitest';
import { frontSite } from '../screens/missionsu6';
import { boardBox, boardPx, noDrive } from '../screens/u4/robotu4';
import { siteBoard } from '../screens/u1site3d';
import u1missionSrc from '../screens/u1mission.tsx?raw';
import type { MapSite, MapVersion } from '../../../contracts/ts';
import type { Robot } from '../fake';

const site = (purpose: 'REAL' | 'SIM', demo?: boolean) => ({ id: 's', name: 's', purpose, ...(demo === undefined ? {} : { demo }), buildings: [] }) as unknown as MapSite;
const V = { id: 'v', width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] } as unknown as MapVersion;

describe('W52 데모 = 실기', () => {
  it('B1 임무 목록 앞 칸: 데모 현장 = 실기 현장 · 사용자 시뮬 현장만 뒤', () => {
    expect(frontSite(site('SIM', true))).toBe(frontSite(site('REAL')));
    expect(frontSite(site('REAL'))).toBe(true);
    expect(frontSite(site('SIM', false))).toBe(false);
    expect(frontSite(site('SIM'))).toBe(false);
  });
  it('C1 로봇 탭 지도 칸: 판 크기 · 좌표는 판 하나로만 정해짐(데모 여부를 받지 않음) · toPixel × 3200 / 판 폭', () => {
    expect(boardBox(V)).toEqual({ W: 3200, H: 1991 });
    const [x, y] = boardPx(V, 100, -200);
    expect([Math.round(x * 10) / 10, Math.round(y * 10) / 10]).toEqual([355.6, 711.1]);
    expect(boardPx.length).toBe(3);   // (판, x, y) · 데모 갈래 인자 없음
  });
  it('B3 폰 임무 3D 판정: 데모 현장 승인 판 목록을 받지 않고 판 꼴 하나(실기와 같은 규칙)', () => {
    expect(u1missionSrc).not.toContain('demoBoards');
    expect(u1missionSrc).toContain('siteBoard(v);');
    const other = { ...V, width: 760, height: 440 } as MapVersion;
    expect(siteBoard(other)).toBe(false);   // 데모 현장이어도 판 꼴이 다르면 시안 3D 현장으로 그리지 않음
  });
  it('D3 로봇 탭 조종 못 하는 까닭: 데모 = 실기 문구(「내 담당 데모 로봇만」 없음) · 사용자 시뮬은 그대로', () => {
    const op = { user: { id: 'u-lee', role: 'OPERATOR' } } as never, base = { id: 'r7', name: 'Go2-7', owner: 'u-park' } as Robot;
    const demo = noDrive(op, { ...base, sim: true, demo: true }), real = noDrive(op, { ...base, sim: false });
    expect(demo).toBe(real); expect(demo).toBe('내 담당 로봇만 조종할 수 있습니다.');
    expect(noDrive(op, { ...base, sim: true }, true)).toBe(real);   // 가용 demo 로 데모 판정(목록 demo 없음)도 같음
    expect(noDrive(op, { ...base, sim: true, demo: false })).toBe('내 담당 시뮬 로봇만 조종할 수 있습니다.');
  });
});

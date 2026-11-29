// 관제 지도 보기 「동선 겹쳐 보기」(재검 u5_3_map · W17 11/30): 기존 동선 = 지금 임무 중인 로봇의 배정 시나리오 경로 · 겹치는 곳 = 두 동선이 ROUTE_NEAR_M 안 · 스위치 · 「임무 중 N 대」
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assignment, Scenario } from '../../../contracts/ts';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { fleetView } from '../proto/u5';
import { ROUTE_NEAR_M, overlapMarks, routeGroup, routeLines } from '../proto/u5map';
import { USERS, type Robot } from './fixtures';
import { FakeWS, state } from './fakeWs';
import { controlPick } from '../screens/control';
import { api } from '../api';

const wp = (x: number, y: number, floor_id = 'f1') => ({ floor_id, map_version_id: 'fac', x, y, mission_id: 'm', mission_version: 1 });
const scen = (id: string, wps: ReturnType<typeof wp>[], finish: Scenario['finish'] = { mode: 'STAY' }) => ({ id, name: id, waypoints: wps, finish } as unknown as Scenario);

describe('routeLines: 배정 시나리오 지점 → 현장 좌표 줄', () => {
  it('z = -y(sitePose 와 같은 축) · RETURN_TO_START 는 첫 지점으로 닫음 · 층이 바뀌면 줄을 나눔 · 지점 하나짜리 줄은 뺌', () => {
    expect(routeLines('k1', { wps: [wp(1, 2), wp(3, 4)] })).toEqual([{ id: 'k1', floor: 'f1', pts: [{ x: 1, z: -2 }, { x: 3, z: -4 }] }]);
    expect(routeLines('k1', { wps: [wp(0, 0), wp(10, 0), wp(10, 10)], finish: { mode: 'RETURN_TO_START' } })[0].pts).toHaveLength(4);
    expect(routeLines('k1', { wps: [wp(0, 0), wp(5, 0), wp(9, 9, 'f2')] })).toEqual([{ id: 'k1', floor: 'f1', pts: [{ x: 0, z: -0 }, { x: 5, z: -0 }] }]);
    expect(routeLines('k1', { why: '배정 없음' })).toEqual([]);
    expect(routeLines('k1', undefined)).toEqual([]);
  });
});

describe('overlapMarks: 두 로봇 동선이 ROUTE_NEAR_M 안이면 겹치는 곳', () => {
  const L = (id: string, ...p: [number, number][]) => ({ id, pts: p.map(([x, z]) => ({ x, z })) });
  it('문턱 = Nav2 robot_radius 0.782 m 두 대 몫(1.6 m)', () => { expect(ROUTE_NEAR_M).toBe(1.6); });
  it('엇갈림 = 만나는 점 하나 · 1.5 m 나란함 = 겹침 · 2 m 떨어짐 = 없음 · 같은 로봇 줄끼리는 세지 않음', () => {
    const m = overlapMarks([L('a', [0, 0], [100, 0]), L('b', [50, -50], [50, 50])]);
    expect(m).toHaveLength(1); expect(m[0].x).toBeCloseTo(50); expect(m[0].z).toBeCloseTo(0);
    expect(overlapMarks([L('a', [0, 0], [20, 0]), L('b', [0, 1.5], [20, 1.5])]).length).toBeGreaterThan(0);
    expect(overlapMarks([L('a', [0, 0], [20, 0]), L('b', [0, 2], [20, 2])])).toEqual([]);
    expect(overlapMarks([L('a', [0, 0], [100, 0]), L('a', [50, -50], [50, 50])])).toEqual([]);
  });
});

describe('routeGroup: 3D 장면 묶음', () => {
  it('동선 한 줄 = 선(0x00c389 · 건물에 가려도 보임) + 띠 · 겹치는 곳 하나 = 주황 고리 둘', () => {
    const g = routeGroup([{ id: 'a', pts: [{ x: 0, z: 0 }, { x: 10, z: 0 }] }, { id: 'b', pts: [{ x: 5, z: -5 }, { x: 5, z: 5 }] }], [{ x: 5, z: 0 }]);
    const lines = g.children.filter((o) => o.userData.route) as THREE.Line[], rings = g.children.filter((o) => o.userData.mark) as THREE.Line[];
    expect(lines.map((l) => l.userData.route)).toEqual(['a', 'b']);
    expect((lines[0].material as THREE.LineBasicMaterial).color.getHex()).toBe(0x00c389);
    expect((lines[0].material as THREE.LineBasicMaterial).depthTest).toBe(false);
    expect(rings).toHaveLength(2); expect((rings[0].material as THREE.LineBasicMaterial).color.getHex()).toBe(0xf2b705);
    expect(g.children.filter((o) => (o as THREE.Mesh).isMesh)).toHaveLength(2);   // 띠 둘
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { pcBoard.on = true; fleetView.v = 'tiles'; });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); localStorage.clear(); pcBoard.on = false; controlPick.set(''); });
const $ = (s: string) => box.querySelector<HTMLElement>(s)!;
const cur = (name: string) => ({ id: `run-${name}`, status: 'MOVING', scenario_name: name, progress: { done: 1, total: 3 } });
const ROB: Robot[] = [
  { id: 'k1', name: 'K-01', owner: 'u-lee', battery: 80, online: true, seenAt: '', status: 'RUNNING', mission: '가로 순찰 1/3', run: cur('가로 순찰') as never },
  { id: 'k2', name: 'K-02', owner: 'u-lee', battery: 80, online: true, seenAt: '', status: 'RUNNING', mission: '세로 순찰 1/3', run: cur('세로 순찰') as never },
  { id: 'k3', name: 'K-03', owner: 'u-lee', battery: 80, online: true, seenAt: '', status: 'IDLE' },
];
const asg = (robot: string, name: string) => ({ id: `a-${robot}`, robot_id: robot, scenario_id: `s-${name}`, scenario_version: 1, scenario_name: name, status: 'ACTIVE' } as unknown as Assignment);

describe('지도 보기 화면: 동선 · 스위치 · 「임무 중 N 대」', () => {
  it('임무 중 두 대의 배정 시나리오 경로를 그림(data-routes 2 · 겹치는 곳 1) · 「임무 중 2 대」 · 스위치 끄면 숨김 · 다시 켜면 보임', async () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    const A = vi.spyOn(api, 'assignments').mockImplementation(async (robot?: string | null) => (robot === 'k1' ? [asg('k1', '가로 순찰')] : robot === 'k2' ? [asg('k2', '세로 순찰')] : []));
    const P = vi.spyOn(api, 'plan').mockImplementation(async (_k, id) => (id === 's-가로 순찰' ? scen(id, [wp(0, -50), wp(200, -50)]) : scen(id as string, [wp(100, 0), wp(100, -100)])) as never);
    location.hash = '';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={ROB} />); });
    act(() => { FakeWS.last.open(); for (const r of ROB) FakeWS.last.recv(state(r.id, { status: r.status, ...(r.run ? { run: { run_id: `run-${r.id}`, status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 3 } } } : {}) })); });
    await act(async () => {});
    expect(A).not.toHaveBeenCalled();   // 타일 보기에서는 받지 않음
    act(() => { [...box.querySelectorAll<HTMLElement>('.u5 .tb .seg2 [data-v]')][1].click(); });
    await act(async () => {}); await act(async () => {});
    expect(A.mock.calls.map((c) => c[0]).sort()).toEqual(['k1', 'k2']);   // 임무 없는 K-03 은 부르지 않음
    expect(P).toHaveBeenCalledTimes(2);
    const big = $('.u5 .big');
    expect([big.dataset.routes, big.dataset.overlaps, big.dataset.lines]).toEqual(['2', '1', 'on']);
    expect($('[data-run-lines]').textContent).toBe('임무 중 2 대');
    // W21 재검 u5_3: 범례 「새 동선」 점선은 흰색 고정(#ffffff)이면 밝은 판에서 안 보임 → 테마 토큰 --u5-on(어두움 흰 · 밝음 먹색)
    const fresh = [...box.querySelectorAll<HTMLElement>('.u5 .lg')].find((x) => x.textContent!.startsWith('새 동선'))!.querySelector('line')!;
    expect(fresh.getAttribute('stroke')).toBeNull();
    expect(fresh.style.stroke).toBe('var(--u5-on)');
    const sw = $('[data-lines-switch]');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    act(() => { sw.click(); });
    expect([$('.u5 .big').dataset.lines, $('[data-lines-switch]').getAttribute('aria-checked'), $('[data-lines-switch]').classList.contains('on')]).toEqual(['off', 'false', false]);
    act(() => { $('[data-lines-switch]').click(); });
    expect($('.u5 .big').dataset.lines).toBe('on');
  });
});

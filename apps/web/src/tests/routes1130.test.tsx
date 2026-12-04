// 관제 지도 보기 「동선 겹쳐 보기」(재검 u5_3_map · W17 11/30): 기존 동선 = 지금 임무 중인 로봇의 배정 시나리오 경로 · 겹치는 곳 = 두 동선이 ROUTE_NEAR_M 안 · 스위치 · 「임무 중 N 대」
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assignment, Scenario } from '../../../contracts/ts';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { fleetView, miniTopPx, resetMiniVersions, resetSiteBoards } from '../proto/u5';
import { ROUTE_NEAR_M, overlapMarks, routeGroup, routeLines } from '../proto/u5map';
import { USERS, type Robot } from './fixtures';
import { FakeWS, state } from './fakeWs';
import { controlPick } from '../screens/control';
import { routeOf, runOf } from '../screens/u4/route';
import { api } from '../api';

const FAC = new Set(['fac']);
const wp = (x: number, y: number, floor_id = 'f1') => ({ floor_id, map_version_id: 'fac', x, y, mission_id: 'm', mission_version: 1 });
const scen = (id: string, wps: ReturnType<typeof wp>[], finish: Scenario['finish'] = { mode: 'STAY' }) => ({ id, name: id, waypoints: wps, finish } as unknown as Scenario);

describe('routeLines: 배정 시나리오 지점 → 현장 좌표 줄', () => {
  it('z = -y(sitePose 와 같은 축) · RETURN_TO_START 는 첫 지점으로 닫음 · 층이 바뀌면 줄을 나눔 · 지점 하나짜리 줄은 뺌', () => {
    expect(routeLines('k1', { wps: [wp(1, 2), wp(3, 4)] }, FAC)).toEqual([{ id: 'k1', floor: 'f1', pts: [{ x: 1, z: -2 }, { x: 3, z: -4 }] }]);
    expect(routeLines('k1', { wps: [wp(0, 0), wp(10, 0), wp(10, 10)], finish: { mode: 'RETURN_TO_START' } }, FAC)[0].pts).toHaveLength(4);
    expect(routeLines('k1', { wps: [wp(0, 0), wp(5, 0), wp(9, 9, 'f2')] }, FAC)).toEqual([{ id: 'k1', floor: 'f1', pts: [{ x: 0, z: -0 }, { x: 5, z: -0 }] }]);
    expect(routeLines('k1', { why: '배정 없음' }, FAC)).toEqual([]);
    expect(routeLines('k1', undefined, FAC)).toEqual([]);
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
    expect(g.children.filter((o) => (o as THREE.Mesh).isMesh)).toHaveLength(5);   // 줄마다 띠 둘(가운데 진한 띠 · 둘레 옅은 띠 · 1204c 대조 6) + 겹침 고리 굵은 판 하나
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
// 동선 지점 판 'fac' = 데모 현장 승인 판(지도 보기 현장 판 묶음 boards · 그 밖 판 동선은 그리지 않음 · 조정 12/04 06:48)
const DEMO_SITE = { next_cursor: null, items: [{ id: 'demo', name: '공장 터', purpose: 'SIM', demo: true, buildings: [{ id: 'b', site_id: 'demo', name: '공장', demo: true, floors: [{ id: 'f1', building_id: 'b', name: '1층', level: 1, approved_version_id: 'fac' }] }] }] };
beforeEach(() => { pcBoard.on = true; fleetView.v = 'tiles'; vi.spyOn(api, 'sites').mockResolvedValue(DEMO_SITE as never); });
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
    // W52(팀장 11:32 작은 지도 경로선): 예전 기대 「타일 보기에서는 받지 않음」 을 바꿈 · 타일 보기 작은 지도도 같은 자료라 타일 보기에서 받고, 지도 보기로 넘어가도 다시 받지 않음
    await act(async () => {});
    expect(A.mock.calls.map((c) => c[0]).sort()).toEqual(['k1', 'k2']);   // 임무 없는 K-03 은 부르지 않음
    act(() => { [...box.querySelectorAll<HTMLElement>('.u5 .tb .seg2 [data-v]')][1].click(); });
    await act(async () => {}); await act(async () => {});
    expect(A.mock.calls.map((c) => c[0]).sort()).toEqual(['k1', 'k2']);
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

// W32 11/30: 운영 서버 로봇마다 같은 이름 ACTIVE 배정이 넷(데모 씨앗 네 번) → 이름만으로는 못 고름. current_run.assignment_id 가 있으면 그 배정
describe('routeOf: current_run.assignment_id 로 배정 고름 · 없거나 못 찾으면 이름', () => {
  const four = [1, 2, 3, 4].map((i) => ({ id: `a${i}`, robot_id: 'k1', scenario_id: `s${i}`, scenario_version: i, scenario_name: '순찰', status: 'ACTIVE' } as unknown as Assignment));
  const plan = () => vi.spyOn(api, 'plan').mockImplementation(async (_k, id) => scen(id as string, [wp(Number(String(id).slice(1)), 0), wp(9, 9)]) as never);
  it('같은 이름 넷 가운데 assignment_id 와 같은 배정(그 시나리오 · 판)을 받음', async () => {
    vi.spyOn(api, 'assignments').mockResolvedValue(four); const P = plan();
    const r = await routeOf('k1', '순찰', undefined, { assignment: 'a3' });
    expect(P.mock.calls.map((c) => [c[1], c[2]])).toEqual([['s3', 3]]);
    expect('wps' in r && r.wps[0].x).toBe(3);
  });
  it('assignment_id 없음 = 이름: 하나면 그 배정 · 여럿이면 같은 까닭 · 없으면 같은 까닭', async () => {
    const A = vi.spyOn(api, 'assignments').mockResolvedValue([four[1]]); plan();
    expect('wps' in await routeOf('k1', '순찰')).toBe(true);
    A.mockResolvedValue(four);
    expect(await routeOf('k1', '순찰')).toEqual({ why: '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' });
    expect(await routeOf('k1', '순찰', undefined, null)).toEqual({ why: '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' });
    expect(await routeOf('k1', '다른 임무')).toEqual({ why: '이 임무의 배정을 찾지 못했습니다' });
  });
  it('assignment_id 가 목록에 없으면 이름으로: 여럿 = 같은 까닭 · 하나 = 그 배정', async () => {
    const A = vi.spyOn(api, 'assignments').mockResolvedValue(four); const P = plan();
    expect(await routeOf('k1', '순찰', undefined, { assignment: 'zz' })).toEqual({ why: '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' });
    A.mockResolvedValue([four[0]]);
    expect('wps' in await routeOf('k1', '순찰', undefined, { assignment: 'zz' })).toBe(true);
    expect(P.mock.lastCall?.[1]).toBe('s1');
  });
  it('runOf 가 current_run.assignment_id 를 넘김(없음 · null 이면 키 없음)', () => {
    const r = { run: { ...cur('순찰'), assignment_id: 'a2', scenario_version_id: 'v2' } } as unknown as Robot;
    expect(runOf(r, null)?.assignment).toBe('a2');
    expect(runOf({ run: cur('순찰') } as unknown as Robot, null)).not.toHaveProperty('assignment');
    expect(runOf({ run: { ...cur('순찰'), assignment_id: null, scenario_version_id: null } } as unknown as Robot, null)).not.toHaveProperty('assignment');   // 서버 null = 없음과 같음

    expect(runOf(r, null)?.version).toBe('v2');
    expect(runOf({ run: { ...cur('순찰'), assignment_id: null, scenario_version_id: null } } as unknown as Robot, null)).not.toHaveProperty('version');
  });
  // W33: 실행 판 = current_run.scenario_id + scenario_version(서버 589e19df) → GET /scenarios/{id}?version=번호. 판 id(uuid)만 있으면 이름으로
  it('실행 판(scenario_id + scenario_version)이 같은 이름 넷 · assignment_id 보다 먼저 · 그 판 번호로 받음 · 배정 목록은 부르지 않음', async () => {
    const A = vi.spyOn(api, 'assignments').mockResolvedValue(four); const P = plan();
    const r = runOf({ run: { ...cur('순찰'), assignment_id: 'a1', scenario_version_id: 'v7', scenario_id: 's4', scenario_version: 7 } } as unknown as Robot, null)!;
    expect([r.scenario, r.scenarioVersion]).toEqual(['s4', 7]);
    const got = await routeOf('k1', r.name, undefined, r);
    expect(P.mock.calls.map((c) => [c[1], c[2]])).toEqual([['s4', 7]]);
    expect('wps' in got && got.wps[0].x).toBe(4);
    expect(A).not.toHaveBeenCalled();
  });
  it('시뮬 실행(assignment_id null) + 실행 판 = 같은 이름 넷이어도 그 판 하나', async () => {
    vi.spyOn(api, 'assignments').mockResolvedValue(four); const P = plan();
    const r = runOf({ run: { ...cur('순찰'), assignment_id: null, scenario_version_id: 'v2', scenario_id: 's2', scenario_version: 2 } } as unknown as Robot, null)!;
    expect('wps' in await routeOf('k1', r.name, undefined, r)).toBe(true);
    expect(P.mock.calls.map((c) => [c[1], c[2]])).toEqual([['s2', 2]]);
  });
  it('실행 판 받기 실패(404) → assignment_id 배정 → 그것도 없으면 이름(같은 까닭)', async () => {
    vi.spyOn(api, 'assignments').mockResolvedValue(four);
    const P = vi.spyOn(api, 'plan').mockImplementation(async (_k, id, v) => { if (v === 9) throw new Error('404'); return scen(id as string, [wp(Number(String(id).slice(1)), 0), wp(9, 9)]) as never; });
    expect('wps' in await routeOf('k1', '순찰', undefined, { scenario: 's1', scenarioVersion: 9, assignment: 'a3' })).toBe(true);
    expect(P.mock.calls.map((c) => [c[1], c[2]])).toEqual([['s1', 9], ['s3', 3]]);
    expect(await routeOf('k1', '순찰', undefined, { scenario: 's1', scenarioVersion: 9 })).toEqual({ why: '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' });
    expect(await routeOf('k1', '다른 임무', undefined, { scenario: 's1', scenarioVersion: 9 })).toEqual({ why: '이 임무의 배정을 찾지 못했습니다' });
  });
  it('scenario_id 나 scenario_version 하나만 있으면 실행 판 건너뜀', async () => {
    vi.spyOn(api, 'assignments').mockResolvedValue(four); const P = plan();
    expect(await routeOf('k1', '순찰', undefined, { scenario: 's1' })).toEqual({ why: '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' });
    expect(await routeOf('k1', '순찰', undefined, { scenarioVersion: 1 })).toEqual({ why: '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' });
    expect(P).not.toHaveBeenCalled();
  });
  // 판 id(uuid)만 있을 때(서버 589e19df 이전 응답)
  it('시뮬 실행(assignment_id null + scenario_version_id 만): 이름 하나면 그 배정 · 여럿이면 같은 까닭', async () => {
    const sim = runOf({ run: { ...cur('순찰'), assignment_id: null, scenario_version_id: 'v9' } } as unknown as Robot, null)!;
    expect([sim.assignment, sim.version]).toEqual([undefined, 'v9']);
    const A = vi.spyOn(api, 'assignments').mockResolvedValue([four[2]]); const P = plan();
    expect('wps' in await routeOf('k1', sim.name, undefined, sim)).toBe(true);
    expect(P.mock.lastCall?.[1]).toBe('s3');
    A.mockResolvedValue(four);
    expect(await routeOf('k1', sim.name, undefined, sim)).toEqual({ why: '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' });
  });
  it('지도 보기: 같은 배정이어도 실행 판 id · 시나리오 판이 바뀌면 다시 받음', async () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    const A = vi.spyOn(api, 'assignments').mockResolvedValue(four); plan();
    const rs = (v: string, sv?: number): Robot[] => [{ id: 'k1', name: 'K-01', owner: 'u-lee', battery: 80, online: true, seenAt: '', status: 'RUNNING', mission: '순찰 1/3', run: { ...cur('순찰'), assignment_id: 'a2', scenario_version_id: v, ...(sv ? { scenario_id: 's4', scenario_version: sv } : {}) } as never }];
    location.hash = ''; fleetView.v = 'tiles';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={rs('v1')} />); });
    act(() => { FakeWS.last.open(); });
    await act(async () => {});
    act(() => { [...box.querySelectorAll<HTMLElement>('.u5 .tb .seg2 [data-v]')][1].click(); });
    await act(async () => {}); await act(async () => {});
    expect(A).toHaveBeenCalledTimes(1);
    act(() => { root!.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={rs('v1')} />); });
    await act(async () => {});
    expect(A).toHaveBeenCalledTimes(1);
    act(() => { root!.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={rs('v2')} />); });
    await act(async () => {}); await act(async () => {});
    expect(A).toHaveBeenCalledTimes(2);
    expect($('.u5 .big').dataset.routes).toBe('1');
    const P = vi.mocked(api.plan); P.mockClear();
    act(() => { root!.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={rs('v2', 5)} />); });   // 실행 판 번호가 생기면 그 판으로 다시
    await act(async () => {}); await act(async () => {});
    expect(P.mock.calls.map((c) => [c[1], c[2]])).toEqual([['s4', 5]]);
  });
  it('지도 보기: 같은 이름 넷 + assignment_id = 동선 그림 · 「임무 중 1 대」 · assignment_id 없으면 동선 0', async () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    vi.spyOn(api, 'assignments').mockResolvedValue(four); plan();
    const one = (aid?: string): Robot[] => [{ id: 'k1', name: 'K-01', owner: 'u-lee', battery: 80, online: true, seenAt: '', status: 'RUNNING', mission: '순찰 1/3', run: { ...cur('순찰'), ...(aid ? { assignment_id: aid } : {}) } as never }];
    for (const [aid, want] of [['a2', '1'], [undefined, '0']] as const) {
      location.hash = ''; fleetView.v = 'tiles';
      box = document.createElement('div'); document.body.append(box);
      const rs = one(aid);
      act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={rs} />); });
      act(() => { FakeWS.last.open(); FakeWS.last.recv(state('k1', { status: 'RUNNING', run: { run_id: 'run-k1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 3 } } })); });
      await act(async () => {});
      act(() => { [...box.querySelectorAll<HTMLElement>('.u5 .tb .seg2 [data-v]')][1].click(); });
      await act(async () => {}); await act(async () => {});
      expect($('.u5 .big').dataset.routes).toBe(want);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
});

// W103(팀장 11/30 20:18 「경로만 더하라」): 관제 작은 지도 바탕은 원래 3D Top 그림 그대로 · 경로선만 같은 좌표(점과 같은 시안 변환)로 얹음
describe('W103 관제 작은 지도: 3D Top 바탕 위 경로선', () => {
  it('현장 판(공장 꼴) 위 임무 중 로봇 = 바탕 3D Top(서버 판 그림 img 없음) · 경로선 점들 = miniTopPx(점과 같은 식) · 초록 #00c389', async () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    resetMiniVersions(); resetSiteBoards();
    vi.spyOn(api, 'version').mockImplementation(async (id: string) => ({ id, width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] }) as never);
    vi.spyOn(api, 'assignments').mockImplementation(async (robot?: string | null) => (robot === 'k1' ? [asg('k1', '가로 순찰')] : []));
    vi.spyOn(api, 'plan').mockImplementation(async (_k, id) => scen(id as string, [wp(0, -50), wp(200, -50), wp(200, -150)]) as never);
    location.hash = '';
    box = document.createElement('div'); document.body.append(box);
    const rs = ROB.slice(0, 1);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={rs} />); });
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('k1', { status: 'RUNNING', location: { floor_id: 'f1', map_version_id: 'fac', x: 100, y: -50, yaw: 0, confidence: 1, updated_at: '' },
      run: { run_id: 'run-k1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 3 } } })); });
    await act(async () => {}); await act(async () => {}); await act(async () => {});
    const mini = $('.u5 .mini');
    expect(mini.dataset.miniTop).toBe('true'); expect(mini.style.backgroundImage).toBe(''); expect(box.querySelector('.u5 .mini [data-mini-img]')).toBeNull();
    const line = $('.u5 .mini [data-mini-routes] polyline[data-mini-route="k1"]');
    const want = [[0, -50], [200, -50], [200, -150]].map(([x, y]) => { const q = miniTopPx(x, y, 1); return `${(200 + q.dx).toFixed(1)},${(125 + q.dy).toFixed(1)}`; }).join(' ');
    expect(line.getAttribute('points')).toBe(want);
    expect(line.getAttribute('stroke')).toBe('#00c389');
    const dot = $('.u5 .mini .dotm[data-dot="k1"]'), d = miniTopPx(100, -50, 1);   // 점도 같은 식(경로 위 자리)
    expect(dot.style.left).toBe(`calc(50% ${d.dx < 0 ? '-' : '+'} ${Math.abs(Math.round(d.dx))}px)`); expect(dot.style.top).toBe(`${Math.round(125 + d.dy)}px`);
  });
});

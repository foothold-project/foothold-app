// W68 지도 위치 맞추기(팀장 12:32 · RELOC-WEB-NOTE-1130): 로봇 탭 단추 보임 조건 · 판 위 점 · 방향 → PUT 몸(판 좌표 m · rad) · 거절 글 ·
// 성공 뒤 그려짐(로봇 탭 지도 칸 · 관제 작은 지도 · 현장 판 onBoard) · 맞춤 약함 칩 · 판 id 다름 = 안 그림 · DELETE. 서버 8830 · 실기 없이 가짜 API · WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { ApiFail, api } from '../api';
import { pcBoard } from '../pcboard';
import { fleetView, resetMiniVersions } from '../proto/u5';
import { onBoard } from '../screens/map3d';
import { ALIGN_CLEARED, ALIGN_DONE, ALIGN_FAIL, ALIGN_MOVING, ALIGN_NOT_APPROVED, ALIGN_NO_RIGHT, ALIGN_REAL_ONLY, ALIGN_STALE, ALIGN_WAIT_MS, ALIGN_NONE, aimOf, alignFail, alignGone } from '../screens/u4/align';
import { EN } from '../lang.en';
import u4css from '../screens/u4/u4.css?raw';
import { ALIGN_FIRST } from '../screens/u4/robotu4';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
const RUN = { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null };
const R7 = (p: Partial<Robot>) => ON.map((r) => (r.id === 'r7' ? { ...r, ...p } : r));
function mount(user: string, robots: Robot[] = ON, hash = '#/fleet') {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}

// 판 v1: 100 × 80 px · 0.05 m · 원점 (-1, -2) → 픽셀 (50, 40) = (1.5 m, 0 m) · (50, 20) = (1.5 m, 1.0 m)
const V = (id: string, floor: string) => ({ id, floor_id: floor, number: 1, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-30T03:00:00Z' });
const TREE = { next_cursor: null, items: [{ id: 'sd', name: '공장 터', purpose: 'SIM', demo: true, buildings: [{ id: 'bd', site_id: 'sd', name: '공장', floors: [{ id: 'f9', building_id: 'bd', name: '1층', level: 1, approved_version_id: 'v9', pending_count: 0 }] }] }, { id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [
  { id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v1', pending_count: 0 },
  { id: 'f2', building_id: 'b1', name: '2층', level: 2, approved_version_id: 'v2', pending_count: 0 }] }] }] };
const NOFLOOR = { floor_id: null, map_version_id: null, x: 0.98, y: -0.12, yaw: -2.94, confidence: null, updated_at: '2026-11-30T03:00:00Z' };
let seq = 0;   // 위치 받은 시각은 매번 새로(같은 시각이면 같은 위치로 봄)
const ON_V1 = (p: object = {}) => ({ floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: 1.571, confidence: null, updated_at: `2026-11-30T03:${String(10 + (seq++ % 50)).padStart(2, '0')}:01Z`, ...p });
const HAVE = { floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: 1.571, alignment_id: 'a1', set_by: 'u-park', set_at: '2026-11-30T03:00:00Z' };
let spies: { mockRestore(): void }[] = [], put: ReturnType<typeof vi.fn>, del: ReturnType<typeof vi.fn>;
function apis(have: object | null = null) {
  put = vi.fn().mockImplementation(async (_id: string, p: object) => ({ ...p, alignment_id: 'a2', set_by: 'u-park', set_at: '2026-11-30T03:00:01Z' }));
  del = vi.fn().mockResolvedValue(undefined);
  spies.push(vi.spyOn(api, 'sites').mockResolvedValue(TREE as never), vi.spyOn(api, 'version').mockImplementation(async (id: string) => V(id, id === 'v2' ? 'f2' : 'f1') as never),
    vi.spyOn(api, 'alignment').mockResolvedValue(have as never), vi.spyOn(api, 'setAlignment').mockImplementation(put as never), vi.spyOn(api, 'clearAlignment').mockImplementation(del as never),
    vi.spyOn(api, 'assignments').mockResolvedValue([] as never), vi.spyOn(api, 'plan').mockResolvedValue({ waypoints: [] } as never));
}
const openBtn = () => $('[data-u4-align-open]');
const why = () => text($('[data-u4-align-why]'));
/** 판 위 화면 점(svg 상자 = viewBox 그대로) 누름 → 끌기 → 뗌 */
function aim(from: [number, number], to?: [number, number]) {
  const svg = $('[data-u4-align-map]')!, vb = svg.getAttribute('viewBox')!.split(/[\s,]+/).map(Number);
  svg.getBoundingClientRect = () => ({ left: vb[0], top: vb[1], width: vb[2], height: vb[3], right: vb[0] + vb[2], bottom: vb[1] + vb[3], x: vb[0], y: vb[1], toJSON() {} }) as DOMRect;
  const ev = (type: string, [x, y]: [number, number]) => act(() => { svg.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })); });
  ev('pointerdown', from); if (to) ev('pointermove', to); ev('pointerup', to ?? from);
}
async function openPane() { click(openBtn()!); await flush(); await flush(); }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  spies.push(vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never));
});
afterEach(() => { act(() => root?.unmount()); spies.splice(0).forEach((x) => x.mockRestore()); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

describe('W68 로봇 탭 「지도 위치 맞추기」 단추', () => {
  // W100(팀장 11/30 18:59): 「지도 위치 맞추기 전」 글 + 「지도 위치 맞추기」 단추 둘 → 단추 하나 · 상태는 단추 글(위치 맞추기 · 다시 맞추기 · 맞춤 약함)
  it('실기 · 위치는 오는데 floor_id 없음 = 단추 하나 「위치 맞추기」(따로 「맞추기 전」 글 없음) · 위치 없음 = 단추 없음 · 맞춘 뒤 = 「다시 맞추기」', async () => {
    apis(); mount('u-park'); serve('r7'); await flush();
    expect(openBtn()).toBeNull();   // 위치 자체가 없음
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    expect(box.querySelectorAll("[data-u4-loc]")).toHaveLength(1); expect($('[data-u4-loc]')).toBe(openBtn());
    expect(openBtn()!.dataset.u4AlignOpen).toBe('first'); expect(text(openBtn())).toBe(ALIGN_FIRST);
    expect(box.textContent).not.toContain('지도 위치 맞추기 전');
    act(() => { push('r7', { location: ON_V1({ confidence: 0.9 }) } as never); }); await flush();
    expect(text(openBtn())).toBe('다시 맞추기'); expect(openBtn()!.dataset.u4AlignOpen).toBe('again');
  });
  it('[W100] 맞출 승인 지도가 하나도 없으면 단추 · 글 둘 다 없음', async () => {
    apis(); vi.mocked(api.sites).mockResolvedValue([] as never); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush(); await flush();
    expect(openBtn()).toBeNull(); expect($('[data-u4-loc]')).toBeNull();
  });
  it('시뮬 · 데모 로봇에는 단추 없음(서버가 REAL 만 받음)', async () => {
    for (const p of [{ sim: true }, { demo: true }] as Partial<Robot>[]) {
      apis(); mount('u-park', R7(p)); serve('r7');
      act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
      expect(openBtn()).toBeNull();
      act(() => root!.unmount()); root = null; box.remove(); spies.splice(1).forEach((x) => x.mockRestore());
    }
  });
  it('담당 · 총괄이 아니면 단추 자체가 없음(W100 · 맞추기를 쓸 수 없으면 숨김) · 총괄은 남의 로봇도 엶', async () => {
    apis(); mount('u-park', R7({ owner: 'u-lee', ownerName: '이OO' })); serve('r7');
    if ($('[data-robot-head]')?.dataset.robotHead !== 'r7') click($('[data-robot-row="r7"]')!);
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    expect(openBtn()).toBeNull(); expect($('[data-u4-align]')).toBeNull(); expect(ALIGN_NO_RIGHT).toBeTruthy();
    act(() => root!.unmount()); root = null; box.remove();
    mount('u-kim', R7({ owner: 'u-lee', ownerName: '이OO' })); serve('r7', 'r3');
    if ($('[data-robot-head]')?.dataset.robotHead !== 'r7') click($('[data-robot-row="r7"]')!);
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    expect(openBtn()!.getAttribute('aria-disabled')).toBeNull();
    await openPane();
    expect($('[data-u4-align]')).not.toBeNull();
  });
});

describe('W68 맞추기 칸: 층 · 점 · 방향 → PUT', () => {
  it('aimOf: 누른 점 · 끈 점(m) → 소수 둘째 자리 · 방향 atan2 · 짧은 끌기는 방향 그대로 · π 를 넘지 않음', () => {
    expect(aimOf([1.5, 0], [1.5, 1], 0)).toEqual({ x: 1.5, y: 0, yaw: 1.571 });
    expect(aimOf([1.5, 0], [1.55, 0.05], 0.3)).toEqual({ x: 1.5, y: 0, yaw: 0.3 });
    expect(aimOf([0, 0], [-1, 0], 0).yaw).toBe(Math.PI);   // 3.142 로 반올림하면 서버 범위(≤ π) 밖
    expect(aimOf([0, 0], [-1, -1e-9], 0).yaw).toBeGreaterThanOrEqual(-Math.PI);
  });
  it('보기 칸 안(새 페이지 아님) · 3D · 작은 칸 라이다는 그대로 · 실기 현장 승인 판 층만(데모 시뮬 현장 빼고) · 판 픽셀 → 판 좌표(m) · 끈 방향 → PUT 몸 · location 이 그 판으로 오면 닫힘 · 그려짐', async () => {
    apis(); mount('u-park', R7({ run: RUN } as Partial<Robot>)); serve('r7');
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    const hash = location.hash;
    await openPane();
    expect(location.hash).toBe(hash);
    const pane = $('[data-u4-align]')!;
    expect(pane.closest('.views')).not.toBeNull(); expect($('canvas[data-robot-3d]')).not.toBeNull();
    expect($('.views .small')!.dataset.u4SubView).toBe('lidar');
    expect($('.views .vsel')).toBeNull(); expect($('[data-u4-job]')).toBeNull();   // 판을 가리지 않게
    expect($('[data-u4-align-floor]')!.dataset.pickValue).toBe('f1');
    click($('[data-u4-align-floor] [data-pick-open]')!);
    expect([...box.querySelectorAll<HTMLElement>('[data-u4-align-floor] [data-pick]')].map((x) => x.dataset.pick)).toEqual(['f1', 'f2']);
    expect($('[data-u4-align-board]')!.dataset.u4AlignBoard).toBe('v1');
    expect(($('[data-u4-align-go]') as HTMLButtonElement).disabled).toBe(true);   // 찍기 전
    aim([500, 500]); expect(why()).toBe('지도 안을 누르세요'); expect($('[data-u4-align-mark]')).toBeNull();
    aim([50, 40], [50, 20]);   // (1.5, 0) 에서 +y 로 1 m 끎 = 90°
    expect($('[data-u4-align-mark]')!.dataset.yaw).toBe('1.571'); expect(text($('[data-u4-align-deg]'))).toBe('방향 90°');
    click($('[data-u4-align-go]')!); await flush();
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0].slice(0, 2)).toEqual(['r7', { floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: 1.571 }]);
    expect(text($('[data-u4-align-go]'))).toBe('로봇이 맞추는 중');
    act(() => { push('r7', { location: ON_V1() } as never); }); await flush(); await flush();
    expect($('[data-u4-align]')).toBeNull(); expect(text($('[data-u4-why]'))).toBe(ALIGN_DONE);
    expect(text($('[data-u4-loc]'))).toBe('다시 맞추기');
    expect($('[data-u4-map="v1"]')).not.toBeNull(); expect($('[data-u4-map="v1"] #me')).not.toBeNull();   // 지도 칸 그리기 경로 그대로(작은 칸)
  });
  it('누름 · 끌기가 한 일(같은 렌더 전)에 와도 방향이 잡힘(누른 점을 상태가 아닌 쥔 값으로)', async () => {
    apis(); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    await openPane();
    const svg = $('[data-u4-align-map]')!, vb = svg.getAttribute('viewBox')!.split(/[\s,]+/).map(Number);
    svg.getBoundingClientRect = () => ({ left: vb[0], top: vb[1], width: vb[2], height: vb[3], right: vb[0] + vb[2], bottom: vb[1] + vb[3], x: vb[0], y: vb[1], toJSON() {} }) as DOMRect;
    act(() => { for (const [type, x, y] of [['pointerdown', 50, 40], ['pointermove', 70, 40], ['pointerup', 70, 40]] as const) svg.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })); });
    expect($('[data-u4-align-mark]')!.dataset.yaw).toBe('0');
    act(() => { for (const [type, x, y] of [['pointerdown', 50, 40], ['pointermove', 30, 40], ['pointerup', 30, 40]] as const) svg.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })); });
    expect($('[data-u4-align-mark]')!.dataset.yaw).toBe(String(Math.PI));   // 판 -x 쪽 = π (서버 범위 안)
  });
  it('PUT 200 뒤 2 초 안에 location 이 그 판으로 안 바뀌면 칸 안 까닭 · 칸은 그대로', async () => {
    apis(); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    await openPane(); aim([50, 40]);
    click($('[data-u4-align-go]')!); await flush();
    tick(ALIGN_WAIT_MS - 50); expect($('[data-u4-align-why="bad"]')).toBeNull();
    tick(100);
    expect(text($('[data-u4-align-why="bad"]'))).toBe(ALIGN_FAIL); expect($('[data-u4-align]')).not.toBeNull();
  });
  it('409 MAP_VERSION_NOT_APPROVED · 409 MAP_ALIGNMENT_REAL_ONLY · 403 = 칸 안 짧은 글(서버 영어 code 는 안 보임)', async () => {
    const cases: [ApiFail, string][] = [[new ApiFail(409, 'MAP_VERSION_NOT_APPROVED', 'not approved', true), ALIGN_NOT_APPROVED],
      [new ApiFail(409, 'MAP_ALIGNMENT_REAL_ONLY', 'real only', true), ALIGN_REAL_ONLY], [new ApiFail(403, 'FORBIDDEN', '권한이 없습니다.', true), ALIGN_NO_RIGHT]];
    for (const [e, says] of cases) expect(alignFail(e)).toBe(says);
    for (const [e, says] of cases) {
      apis(); put.mockRejectedValue(e); mount('u-park'); serve('r7');
      act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
      await openPane(); aim([50, 40]);
      click($('[data-u4-align-go]')!); await flush();
      const bad = $('[data-u4-align-why="bad"]')!;
      expect(text(bad)).toBe(says); expect(bad.getAttribute('role')).toBe('alert'); expect(bad.closest('[data-u4-align]')).not.toBeNull();
      expect(text($('[data-u4-align]'))).not.toMatch(/MAP_|FORBIDDEN/);
      act(() => root!.unmount()); root = null; box.remove(); spies.splice(1).forEach((x) => x.mockRestore());
    }
  });
  it('걷는 중이면 맞추기를 막고 까닭(로봇이 멈춰 있어야 에이전트가 그 순간 위치와 짝지음)', async () => {
    apis(); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: NOFLOOR, speed: 0.6, applied: [0.6, 0, 0] } as never); }); await flush();
    await openPane(); aim([50, 40]);
    expect($('[data-u4-align-go]')!.getAttribute('aria-disabled')).toBe('true');
    click($('[data-u4-align-go]')!); await flush();
    expect(put).not.toHaveBeenCalled(); expect(text($('[data-u4-align-why="bad"]'))).toBe(ALIGN_MOVING);
  });
  it('맞춤 풀기 = DELETE · 칸 닫힘 · 다시 맞추기로 다시 엶', async () => {
    apis(HAVE); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: ON_V1({ confidence: 0.8 }) } as never); }); await flush();
    await openPane();
    expect($('[data-u4-align-old]')).not.toBeNull();   // 지금 맞춘 자리는 흐린 원
    click($('[data-u4-align-drop]')!); await flush();
    expect(del.mock.calls.map((c) => c[0])).toEqual(['r7']);
    expect($('[data-u4-align]')).toBeNull(); expect(text($('[data-u4-why]'))).toBe(ALIGN_CLEARED);
    vi.mocked(api.alignment).mockResolvedValue(null);   // 서버도 지움
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    expect(text($('[data-u4-loc]'))).toBe(ALIGN_FIRST);
    await openPane(); expect($('[data-u4-align]')).not.toBeNull(); expect($('[data-u4-align-drop]')).toBeNull();
  });
  it('닫기 · 큰 보기(더블클릭) 열림이면 칸이 닫히고 판 위 더블클릭은 큰 보기로 가지 않음', async () => {
    apis(); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    await openPane();
    act(() => { $('[data-u4-align-map]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect($('.right[data-u4-zoom]')).toBeNull(); expect($('[data-u4-align]')).not.toBeNull();
    click($('[data-u4-align-close]')!);
    expect($('[data-u4-align]')).toBeNull(); expect($('.views .vsel')).not.toBeNull();
  });
});

describe('W76 옛 서버: map-alignment 길 없음(404)', () => {
  const GONE = () => new ApiFail(404, 'NOT_FOUND', '찾을 수 없습니다.', true);   // 서버 기본 404 처리(apps/server api.py http_error)
  it('GET 404 = 칸 안 조용한 한 줄 · 판 · 맞추기 · 맞춤 풀기 없음 · 빨간 글 없음 · 다시 묻지 않음', async () => {
    apis(); vi.mocked(api.alignment).mockRejectedValue(GONE()); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    expect(openBtn()).not.toBeNull();
    await openPane();
    expect($('[data-u4-align]')).not.toBeNull();
    expect(why()).toBe(ALIGN_NONE); expect($('[data-u4-align-why]')!.getAttribute('role')).toBe('status');
    expect($('[data-u4-align-why="bad"]')).toBeNull(); expect($('[data-u4-align-map]')).toBeNull();
    expect($('[data-u4-align-go]')).toBeNull(); expect($('[data-u4-align-drop]')).toBeNull();
    const n = vi.mocked(api.alignment).mock.calls.length;
    tick(30_000); await flush();
    expect(vi.mocked(api.alignment).mock.calls.length).toBe(n);   // 되풀이 없음
    expect(put).not.toHaveBeenCalled(); expect(text($('[data-u4-why]'))).toBe('');
    click($('[data-u4-align-close]')!); expect($('[data-u4-align]')).toBeNull();
  });
  it('PUT 이 404 여도(GET 은 null) 빨간 글 대신 같은 조용한 한 줄 · 로봇을 못 찾은 404 는 서버 글 그대로', async () => {
    apis(); put.mockRejectedValue(GONE()); mount('u-park'); serve('r7');
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush();
    await openPane(); aim([50, 40]);
    click($('[data-u4-align-go]')!); await flush();
    expect(why()).toBe(ALIGN_NONE); expect($('[data-u4-align-why="bad"]')).toBeNull(); expect($('[data-u4-align-go]')).toBeNull();
    expect(alignGone(new ApiFail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.', true))).toBe(false);
    expect(alignGone(new ApiFail(404, 'INTERNAL_ERROR', '요청을 처리하지 못했습니다.', false))).toBe(true);
    expect(EN[ALIGN_NONE]).toBeTruthy();
  });
});

describe('W68 맞춘 뒤 표시: 맞춤 약함 · 판 바뀜', () => {
  it('confidence 0.5 미만 = 「맞춤 약함」 칩(경고 노랑 · 밝은 판 같은 경고색) · 0.5 이상 · null 은 없음', async () => {
    apis(); mount('u-park'); serve('r7');
    for (const [c, has] of [[0.3, true], [0.49, true], [0.5, false], [0.85, false], [null, false]] as const) {
      act(() => { push('r7', { location: ON_V1({ confidence: c }) } as never); }); await flush();
      expect(!!$('[data-u4-align-weak]')).toBe(has);
    }
    act(() => { push('r7', { location: ON_V1({ confidence: 0.2 }) } as never); }); await flush();
    const chip = $('[data-u4-align-weak]')!;
    // W118 round 2b(mai 01:16): 약함은 섬 쉬운 말 한 줄 · 단추는 할 일(「다시 맞추기」)만
    expect(text(document.querySelector('[data-u4-isle-align-weak]'))).toBe('로봇 주변이 지도와 어긋남'); expect(document.querySelectorAll('[data-u4-isle-align-weak]').length).toBe(1);
    expect(text(chip)).toBe('다시 맞추기'); expect(chip).toBe(openBtn()); expect(chip.style.color).toBe('rgb(242, 183, 5)'); expect(chip.title).toContain('지도와 맞지 않습니다');   // W100: 약함 = 맞추기 단추 하나의 글
    expect(u4css).toContain('.proto.light .u4 .stage3d [data-u4-align-weak]{color:#D9A21F!important}');   // 밝은 판 = 범례 「주의」 와 같은 값
    expect(u4css).toContain('.proto.light .u4 .stage3d [data-u4-legend] .g.dk:nth-child(2){color:#D9A21F!important}');
  });
  it('W127: 맞춤 약함 섬 줄은 담당 · 총괄이 아닌 사람에게도 · 뜻은 title 없이 섬 글 · 지도 칸 로봇 표지 흐림(confidence 0 = 다듬기 상한 포함)', async () => {
    apis(); mount('u-lee', R7({ run: RUN } as Partial<Robot>)); serve('r7', 'r3');   // 임무 중 = 지도 칸(임무 전은 지도 없음)
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    for (const [c, has] of [[0, true], [0.3, true], [0.5, false], [null, false]] as const) {
      act(() => { push('r7', { location: ON_V1({ confidence: c }) } as never); }); await flush(); await flush();
      const line = document.querySelector('[data-u4-isle-align-weak]');
      expect(!!line).toBe(has);
      if (line) { expect(text(line)).toBe('로봇 주변이 지도와 어긋남'); expect(line.querySelector('[title]')).toBeNull(); }
      expect(openBtn()).toBeNull();   // 「다시 맞추기」 단추만 담당 · 총괄(mayAlign)
      const me = box.querySelector('[data-u4-map] #me');
      expect(me).not.toBeNull(); expect(me!.hasAttribute('data-u4-weak')).toBe(has);
    }
    expect(u4css).toContain('.u4 .mapv [data-u4-weak]{opacity:.32}');
  });
  it('위치 판(map_version_id)이 그 층 지금 승인 판과 다르면 지도 칸 · 3D 지도 자세에 그리지 않고 「지도 판이 바뀌었습니다」 + 「다시 맞추기」', async () => {
    apis(); mount('u-park', R7({ run: RUN } as Partial<Robot>)); serve('r7');
    act(() => { push('r7', { location: ON_V1({ map_version_id: 'v0' }) } as never); }); await flush(); await flush();
    expect(text($('[data-u4-loc]'))).toBe('다시 맞추기'); expect(openBtn()!.title).toBe(ALIGN_STALE);   // W100: 판 바뀜 = 「다시 맞추기」 단추 하나(까닭은 마우스를 올리면)
    expect(openBtn()!.dataset.u4AlignOpen).toBe('again');
    expect($('[data-u4-map]')).toBeNull(); expect($('[data-u4-nomap]')).toBeNull();   // GATE 2e4e702c: 판 바뀜 = 그릴 지도 없음 → 4 잠금 · 「지도 없음」 글 없음
    expect($('.views .vsel [data-view="map"]')!.getAttribute('aria-disabled')).toBeNull();   // 팀장 12/05 22:00: 지도 없어도 잠그지 않음(빈 3D 공간)
    expect($('[data-u4-stageview]')).not.toBeNull();   // W100: 앞 · 뒤 한 단추는 지도 자세 없이도 늘(무대 시점만 바꿈)
    act(() => { push('r7', { location: ON_V1() } as never); }); await flush(); await flush();
    expect(text($('[data-u4-loc]'))).toBe('다시 맞추기'); expect($('[data-u4-map="v1"] #me')).not.toBeNull();
  });
  it('현장 판(map3d onBoard): 맞춘 위치는 그 판에, 판 id 가 다르거나 floor 없는 위치는 안 그림', () => {
    const list = [{ id: 'a', l: ON_V1() }, { id: 'b', l: ON_V1({ map_version_id: 'v0' }) }, { id: 'c', l: NOFLOOR }];
    expect(onBoard(list, 'v1', (x) => x.l).map((x) => x.x.id)).toEqual(['a']);
  });
  it('영어 사전: 새 글 모두 있음', () => {
    for (const k of ['지도 위치 맞추기', '다시 맞추기', '맞추기', '맞춤 풀기', '맞춤 약함', ALIGN_STALE, '다시 찍기', ALIGN_NO_RIGHT, ALIGN_FAIL, ALIGN_NOT_APPROVED, ALIGN_REAL_ONLY, ALIGN_MOVING, ALIGN_DONE, ALIGN_CLEARED, '로봇이 맞추는 중', '맞출 층', '맞출 지도'])
      expect(EN[k], k).toBeTruthy();
  });
});

describe('W68 관제 작은 지도: 맞춘 뒤 그려짐 · 판 id 다르면 안 그림(기존 at() 규칙)', () => {
  const EIGHT: Robot[] = Array.from({ length: 4 }, (_, i) => ({ id: `k${i + 1}`, name: `K-0${i + 1}`, owner: 'u-lee', ownerName: '이OO', battery: 70, online: true, seenAt: '14:02:00', status: 'IDLE', serverDrive: true }));
  const floor = { id: 'f1', building_id: 'b', name: '1층', level: 1, approved_version_id: 'fac' };
  const loc = (p: object) => ({ location: { floor_id: 'f1', map_version_id: 'fac', x: 100, y: -50, yaw: 0, confidence: 0.9, updated_at: `2026-11-30T04:${String(10 + (seq++ % 50)).padStart(2, '0')}:00Z`, ...p } } as never);
  beforeEach(() => { vi.useRealTimers(); pcBoard.on = true; fleetView.v = 'tiles'; resetMiniVersions();
    spies.push(vi.spyOn(api, 'version').mockImplementation(async (id: string) => ({ id, width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] }) as never),
      vi.spyOn(api, 'sites').mockResolvedValue({ next_cursor: null, items: [{ id: 'demo', name: '공장 터', purpose: 'SIM', demo: true, buildings: [{ id: 'b', site_id: 'demo', name: '공장', floors: [floor] }] }] } as never)); });
  afterEach(() => { pcBoard.on = false; });
  it('floor 없음 → 점 없음 · 맞춘 뒤(floor_id · 같은 판) → 점 · 다른 판 id → 점 없음', async () => {
    mount('u-kim', EIGHT, '');
    act(() => { FakeWS.last.open(); for (const r of EIGHT) FakeWS.last.recv(state(r.id, { status: 'IDLE' })); });
    const send = (id: string, p: object) => act(() => { FakeWS.last.recv(state(id, { status: 'IDLE', ...p })); });
    send('k1', loc({})); send('k2', { location: { ...NOFLOOR } });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect($('.u5 .mini .dotm[data-dot="k1"]')).not.toBeNull(); expect($('.u5 .mini .dotm[data-dot="k2"]')).toBeNull();
    send('k2', loc({ x: 130 }));   // 맞춤 성공: floor_id · 같은 판
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect($('.u5 .mini .dotm[data-dot="k2"]')).not.toBeNull();
    send('k2', loc({ x: 130, map_version_id: 'old' }));   // 옛 판 좌표(새 판 승인 뒤 붙어 있는 동안)
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect($('.u5 .mini .dotm[data-dot="k2"]')).toBeNull(); expect($('.u5 .mini .dotm[data-dot="k1"]')).not.toBeNull();
  });
});

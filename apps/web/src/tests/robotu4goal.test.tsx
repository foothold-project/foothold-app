// W119 로봇 탭 목표점(지도 칸): 우클릭 = 목표 보냄 · 표지 · 경로 · 섬 한 줄, 조종권 없음 = 찍지 않고 조종권 글, Esc = 취소, 끌기 = 아님, STOP(Space) = 지움.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { resetGoals } from '../goal';
import { PICK_NOTE } from '../goalpick';
import { forgetBoards } from '../screens/u4/robotu4';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));
const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const V = { id: 'v1', floor_id: 'f1', number: 3, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'x',
  width: 3200, height: 2000, resolution: 1 / 3.5, origin: [-25 / 3.5, -1980 / 3.5, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] },
  reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-25T09:00:00Z' };
const RUN = { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null };
const LOC = { floor_id: 'f1', map_version_id: 'v1', x: 30, y: -60, yaw: 0, confidence: 1, updated_at: '2026-11-28T00:00:00Z' };
const ROBOTS_ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, run: RUN } : r)) as Robot[];
const spies: { mockRestore(): void }[] = [];
function mount(robots = ROBOTS_ON) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={robots} />); });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  spies.push(vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never),
    vi.spyOn(api, 'version').mockResolvedValue(V as never), vi.spyOn(api, 'assignments').mockResolvedValue([] as never), vi.spyOn(api, 'plan').mockResolvedValue({ waypoints: [] } as never));
});
afterEach(() => { act(() => root?.unmount()); spies.splice(0).forEach((x) => x.mockRestore()); simTune(null); resetGoals(); root = null; box?.remove(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve() {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    if (m.t !== 'goal' && m.t !== 'goal.cancel') w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); push('r7', { location: LOC }); });
}
/** jsdom: PointerEvent 대신 pointerId · pointerType 을 단 MouseEvent */
const ptr = (el: Element, type: string, x: number, y: number, button = 2, pointerType = 'mouse') => act(() => {
  const e = new MouseEvent(type, { clientX: x, clientY: y, button, bubbles: true, cancelable: true });
  Object.defineProperty(e, 'pointerId', { value: 1 }); Object.defineProperty(e, 'pointerType', { value: pointerType });
  el.dispatchEvent(e);
});
const rightClick = (el: Element, x: number, y: number) => { ptr(el, 'pointerdown', x, y); ptr(el, 'pointerup', x, y); };
async function openMap(drive: boolean, robots?: Robot[]) {
  mount(robots); serve(); await flush();
  if (drive) {
    click($('[data-u4-drive="take"]')!); act(() => { push('r7', { latched: false }); }); tick(100);
    if ($('.right')?.hasAttribute('data-u4-zoom')) { act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }); tick(50); }
  }
  { click($('[data-view="map"]')!); const sv = $('.views .small[data-u4-sub-view="map"]'); if (sv) click(sv); }   /* 단추 = 작은 칸 · 작은 칸 누름 = 큰 칸(팀장 12/03 06:44) */; await flush();
  return $('[data-u4-goal-pick]')!;
}

describe('W119 목표점 · 지도 칸', () => {
  it('우클릭 = 목표 보냄(판 · 층 · 지도 좌표) · 받은 경로 · 표지 · 섬 한 줄 「목표점으로 가는 중 · 남은 m」 · 도착', async () => {
    const map = await openMap(true);
    expect(map).not.toBeNull();
    rightClick(map, 500, 600);
    const [g] = w.of('goal');
    expect(g).toMatchObject({ robot_id: 'r7', robot: 'r7', frame: 'map', map_version_id: 'v1', floor_id: 'f1', yaw: null });
    expect(g.x as number).toBeCloseTo(-25 / 3.5 + 500 / 3.5, 4); expect(g.y as number).toBeCloseTo(-1980 / 3.5 + (2000 - 600) / 3.5, 4);
    expect(g.lease_id).toMatch(/^L/);
    expect($('[data-u4-goal-mark]')).not.toBeNull();
    expect(text($('[data-u4-goal-line]'))).toBe('목표점 길 찾는 중');
    act(() => { w.recv({ t: 'goal.state', robot_id: 'r7', goal_id: g.goal_id, state: 'planning', path: [[30, -60], [60, -100], [g.x, g.y]] }); });
    act(() => { w.recv({ t: 'goal.state', robot_id: 'r7', goal_id: g.goal_id, state: 'moving', remaining_m: 12 }); });
    expect($('[data-u4-goal-path]')!.getAttribute('points')!.split(' ')).toHaveLength(3);
    expect($('[data-u4-goal-mark] circle')!.getAttribute('stroke')).toBe('#4c9bff');
    expect(text($('[data-u4-goal-line]'))).toBe('목표점으로 가는 중 · 남은 12.0 m');
    // W118 round 2b(mai 01:12): 목표점 줄이 「조종 중」 알약 자리를 대신함 = 섬 한 몸 · 한 줄(따로 알약 없음)
    expect(document.querySelectorAll('[data-u4-alert]:not([data-u4-alert="none"])').length).toBe(1);
    expect($('[data-u4-isle-lease]')).toBeNull();
    expect($('[data-u4-goal-line]')!.closest('[data-u4-alert]')).not.toBeNull();
    act(() => { w.recv({ t: 'goal.state', robot_id: 'r7', goal_id: g.goal_id, state: 'arrived', remaining_m: 0 }); });
    expect(text($('[data-u4-goal-line]'))).toBe('목표점 도착');
    expect($('[data-u4-goal="arrived"]')).not.toBeNull();
    tick(4100);
    expect($('[data-u4-goal-line]')).toBeNull(); expect($('[data-u4-goal-mark]')).toBeNull();
  });
  it('조종권 없음 = 보내지 않고 섬에 조종권 글(peek) · 표지 없음', async () => {
    const map = await openMap(false);
    rightClick(map, 500, 600);
    expect(w.of('goal')).toEqual([]);
    expect(text($('[data-u4-alert] [data-u4-peek]'))).toBe('조종 시작을 먼저 누르세요');
    expect($('[data-u4-goal-mark]')).toBeNull();
  });
  it('끌기(8 px 넘게)는 찍기 아님 · 왼쪽 누름도 아님', async () => {
    const map = await openMap(true);
    ptr(map, 'pointerdown', 500, 600); ptr(map, 'pointermove', 520, 600); ptr(map, 'pointerup', 520, 600);
    ptr(map, 'pointerdown', 500, 600, 0); ptr(map, 'pointerup', 500, 600, 0);
    expect(w.of('goal')).toEqual([]);
  });
  it('Esc = goal.cancel · 표지 지움 · 같은 Esc 가 다른 것을 하지 않음', async () => {
    const map = await openMap(true);
    rightClick(map, 500, 600);
    const [g] = w.of('goal');
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
    expect(w.of('goal.cancel')).toEqual([expect.objectContaining({ robot_id: 'r7', goal_id: g.goal_id })]);
    expect($('[data-u4-goal-mark]')).toBeNull();
    expect(text($('[data-u4-goal-line]'))).toBe('목표점을 지웠습니다');
  });
  it('STOP(Space) = 화면에서 목표 바로 지움 · 정지 잠금 중 우클릭 = 정지 글 · 보내지 않음', async () => {
    const map = await openMap(true);
    rightClick(map, 500, 600);
    expect($('[data-u4-goal-mark]')).not.toBeNull();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });
    await flush();
    expect(w.of('stop').length).toBeGreaterThan(0);
    expect($('[data-u4-goal-mark]')).toBeNull();
    expect(text($('[data-u4-goal-line]'))).toBe('정지(잠금)로 목표점을 취소했습니다');
    tick(4100);
    rightClick($('[data-u4-goal-pick]')!, 500, 600);
    expect(w.of('goal')).toHaveLength(1);
    // W127(mai 02:16 섬 한 줄): 잠금 줄(LATCH_LINE)이 이미 있으면 같은 글 알림은 다시 쓰지 않음 = 섬에 그 글 한 번
    expect(PICK_NOTE.stopped).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');
    expect(text($('[data-u4-alert]')).split('정지 잠금')).toHaveLength(2); expect($('[data-u4-alert] [data-u4-why]')).toBeNull();   // W181: 섬 잠금 줄은 「정지 잠금」 + 단추 「조종 시작」(LATCH_LINE 겹말 없음) · 같은 뜻 알림은 다시 쓰지 않음
  });
  it('Delete(팀장 12/05 19:46) = 마지막 표지부터 하나씩 지움(goal.cancel last) · 지금 가는 점 하나면 목록째 취소 · 조종 cmd 안 나감', async () => {
    const map = await openMap(true);
    rightClick(map, 500, 600);
    const [g] = w.of('goal');
    act(() => { w.recv({ t: 'goal.state', robot_id: 'r7', goal_id: g.goal_id, state: 'moving', remaining_m: 7, index: 0,
      marks: [{ x: g.x, y: g.y, yaw: null, state: 'current' }] }); });
    rightClick(map, 700, 500); rightClick(map, 800, 450);
    expect(w.of('goal').map((m) => m.append)).toEqual([false, true, true]);
    expect(box.querySelectorAll('[data-u4-goal-mark]').length).toBe(3);
    const n = w.of('cmd').length, del = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true })); });
    del();
    expect(w.of('goal.cancel')).toEqual([expect.objectContaining({ goal_id: g.goal_id, last: true })]);
    expect(box.querySelectorAll('[data-u4-goal-mark]').length).toBe(2);
    del();
    expect(box.querySelectorAll('[data-u4-goal-mark]').length).toBe(1);
    del();
    expect(w.of('goal.cancel')).toHaveLength(3); expect(w.of('goal.cancel')[2].last).toBeUndefined();
    expect($('[data-u4-goal-mark]')).toBeNull();
    expect(w.of('cmd').slice(n).some((m) => (m.axes as number[]).some((v) => v !== 0))).toBe(false);
  });
  it('판 1.2: 세 점(지남 흐림 · 지금 · 기다림) · 섬 한 줄이 조종 알약을 대신 · 도착은 잠금 아님(키로 바로 조종 · 회색 · 조종권 글 없음)', async () => {
    const map = await openMap(true);
    rightClick(map, 500, 600);
    const [g] = w.of('goal');
    act(() => { w.recv({ t: 'goal.state', robot_id: 'r7', goal_id: g.goal_id, state: 'moving', remaining_m: 7, index: 1, path: [[30, -60], [60, -100], [g.x, g.y]],
      marks: [{ x: 40, y: -70, yaw: null, state: 'passed' }, { x: 60, y: -100, yaw: null, state: 'current' }, { x: g.x, y: g.y, yaw: null, state: 'pending' }] }); });
    expect([...box.querySelectorAll('[data-u4-goal-mark]')].map((e) => e.getAttribute('data-u4-goal-mark'))).toEqual(['passed', 'current', 'pending']);
    expect($('[data-u4-goal-mark="passed"]')!.getAttribute('opacity')).toBe('0.4');
    expect(text($('[data-u4-goal-line]'))).toBe('목표점 2/3 · 남은 7.0 m');
    expect($('[data-u4-isle-lease]')).toBeNull();   // 「내가 조종 중」 알약 대신 목표 한 줄
    // 가는 중에 또 찍기 = append:true
    rightClick(map, 700, 500);
    expect(w.of('goal')[1]).toMatchObject({ append: true });
    act(() => { w.recv({ t: 'goal.state', robot_id: 'r7', goal_id: g.goal_id, state: 'arrived', remaining_m: 0, index: 3,
      marks: [{ x: 40, y: -70, state: 'passed' }, { x: 60, y: -100, state: 'passed' }, { x: g.x, y: g.y, state: 'passed' }, { x: 80, y: -90, state: 'passed' }] }); });
    expect(text($('[data-u4-goal-line]'))).toBe('목표점 도착');
    expect($('[data-u4-goal-mark="arrived"]')).not.toBeNull();
    expect($('[data-u4-alert]')!.getAttribute('data-u4-alert-tone')).not.toBe('stop');
    expect($('[data-u4-peek]')).toBeNull(); expect($('[data-u4-why]')).toBeNull();
    const n = w.of('cmd').length;
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', bubbles: true })); }); tick(200);
    const sentAxes = w.of('cmd').slice(n).map((m) => (m.axes as number[])[0]);
    expect(sentAxes.some((x) => x > 0)).toBe(true);   // 도착 뒤 키 = 바로 앞으로(잠금 · 조종권 다시 받기 없음)
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp', code: 'ArrowUp', bubbles: true })); });
    expect($('[data-u4-peek]')).toBeNull();
  });
  it('작은 창(무대가 줄어 지도 3200 → 2148.33 px): 우클릭 화면 px 을 그려진 배율로 되돌려 같은 지도 좌표(Codex 재검증 02:34 · 1289 px 창)', async () => {
    const map = await openMap(true), inner = map.querySelector<HTMLElement>('.mapin')!, z = 2148.333 / 3200;
    // 무대 transform scale: 놓인 폭 3200 · 그려진 폭 2148.33 · 왼쪽 위가 (−545, −37)
    Object.defineProperty(inner, 'offsetWidth', { configurable: true, value: 3200 });
    inner.getBoundingClientRect = () => ({ left: -545.14, top: -37.4, width: 3200 * z, height: 2000 * z, right: 0, bottom: 0, x: -545.14, y: -37.4, toJSON() {} });
    map.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} });
    rightClick(map, 500, 600);
    const [g] = w.of('goal'), px = (500 + 545.14) / z, py = (600 + 37.4) / z;
    expect(g.x as number).toBeCloseTo(-25 / 3.5 + px / 3.5, 3); expect(g.y as number).toBeCloseTo(-1980 / 3.5 + (2000 - py) / 3.5, 3);
  });
});

describe('시뮬 물체(23)는 시뮬 로봇에만(Codex 재검증 02:34)', () => {
  // 물체 상자: (x 136, y −370) 둘레 20 × 20 m = 화면 (500, 600) 우클릭 자리(판 px 500 → x = −25/3.5 + 500/3.5 ≈ 135.7)
  const OBJ = { id: 'o1', name: '새 펌프', x: 135.7, y: -1980 / 3.5 + 1400 / 3.5, yaw: 0, sx: 20, sy: 20, h: 1.6 };
  beforeEach(() => {
    // jsdom 은 그림을 읽지 않음 → 판 그림 못 읽음(null) = 물체 칸만 막힌 칸(시뮬) · 막힌 칸 없음(실기)
    vi.stubGlobal('Image', class { onerror: (() => void) | null = null; onload: (() => void) | null = null; set src(_: string) { queueMicrotask(() => this.onerror?.()); } });
    forgetBoards(); spies.push(vi.spyOn(api, 'version').mockResolvedValue({ ...V, features: { ...V.features, objects: [OBJ] } } as never)); });
  afterEach(() => { forgetBoards(); vi.unstubAllGlobals(); });
  it('실기: 조종 지도에 그리지 않고 우클릭도 막지 않음 · 목표 보냄', async () => {
    const map = await openMap(true);
    expect(box.querySelectorAll('[data-u4-object]')).toHaveLength(0);
    rightClick(map, 500, 600); await flush();
    expect(w.of('goal')).toHaveLength(1);
  });
  it('시뮬: 같은 판에서 점선 상자를 그리고 상자 안 우클릭은 막음(보내지 않음)', async () => {
    const map = await openMap(true, ROBOTS_ON.map((r) => (r.id === 'r7' ? { ...r, sim: true } : r)) as Robot[]);
    expect(box.querySelectorAll('[data-u4-object]')).toHaveLength(1);
    rightClick(map, 500, 600); await flush();
    expect(w.of('goal')).toEqual([]);
  });
});

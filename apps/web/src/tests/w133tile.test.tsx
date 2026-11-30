// W133(mai 03:14) (3): 관제 타일 · 값 없는 칩은 빼거나 빈 칸(빈 상태 글 금지). 틀은 control.test.tsx 와 같음
// 시험 셋(누름 → 보여야 할 것):
//  1 위치 없는 로봇 타일 → 위치 줄 자리는 그대로(높이 맞춤) · 글 「위치 없음」 없음 · 아이콘 숨김
//  2 관절 온도 없는 로봇 · 정면 보기(뒤집기 누름) → 「최고 관절 온도」 빈 칩 없음
//  3 관절 온도 있는 로봇 · 정면 보기 → 「최고 관절 온도 N °C」 칩 그대로
//  4 8 칸 · 상태 배지는 그대로(모든 타일 같은 함수)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { fleetView, resetMiniVersions } from '../proto/u5';
import { USERS, type Robot } from './fixtures';
import { FakeWS, state } from './fakeWs';
import { api } from '../api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const win = (w: number, h: number) => { Object.defineProperty(window, 'innerWidth', { value: w, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: h, configurable: true }); };
const WIN0 = [innerWidth, innerHeight] as const;
const BOARD = (id: string) => ({ id, width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] as [number, number, number] });
let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { pcBoard.on = true; fleetView.v = 'tiles'; win(1920, 1080); resetMiniVersions(); vi.spyOn(api, 'version').mockImplementation(async (id: string) => BOARD(id) as never); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); localStorage.clear(); pcBoard.on = false; win(...WIN0); });
function mount(robots: Robot[]) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={robots} />); });
}
const R = (i: number, p: Partial<Robot> = {}): Robot => ({ id: `g${i}`, name: `K-0${i}`, owner: 'u-park', ownerName: '박OO', battery: 70, online: true, seenAt: '14:05:20', status: 'IDLE', serverDrive: true, ...p });
const TEMP = (t: number) => ({ robot_info: { source: 'GO2_DDS', attitude: { roll: 0, pitch: 0 }, error_code: 0, fallen: false, fallen_source: 'imu_tilt_estimate',
  temperature: { joints: Array(12).fill(t), battery: [], imu: null, body: [], age_s: 0.1 } } });
const RUN = { run: { run_id: 'run1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } };
const feed = (robots: Robot[], extra: Record<string, object> = {}) => act(() => {
  FakeWS.last.open();
  for (const r of robots) FakeWS.last.recv(state(r.id, { status: r.status, latched: false, battery: { soc: 70, updated_at: '' }, ...extra[r.id] }));
});
const $ = (s: string) => box.querySelector<HTMLElement>(s)!;
const tile = (id: string) => $(`.tile[data-robot="${id}"]`);

describe('W133 (3) 관제 타일 · 값 없는 칩', () => {
  it('위치 없음 → 줄 자리는 남고 글 없음 · 아이콘 숨김', () => {
    const rs = [R(1, { status: 'RUNNING', mission: '순찰' }), R(2)]; mount(rs); feed(rs, { g1: RUN });
    const place = tile('g1').querySelector('[data-tile-place]')!;
    expect(place.textContent).toBe('');
    expect(place.parentElement!.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(box.textContent).not.toContain('위치 없음');
  });
  it('관절 온도 없음 · 정면 보기 → 빈 「최고 관절 온도」 칩 없음 · 값 있으면 칩 그대로', () => {
    const rs = [R(1, { status: 'RUNNING', mission: '순찰' }), R(2, { status: 'RUNNING', mission: '순찰' })]; mount(rs); feed(rs, { g1: RUN, g2: { ...RUN, ...TEMP(41) } });
    act(() => { $('.u5 .flipb').click(); });
    expect(tile('g1').querySelector('.cv')!.getAttribute('data-face')).toBe('front');
    expect(tile('g1').querySelector('.cv .ov')).toBeNull();
    expect(tile('g2').querySelector('.cv .ov')!.textContent).toBe('최고 관절 온도 41 °C');
  });
});

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { api } from '../api';
import { PHONE_Q } from '../stage';
import { FakeWS, lease, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLDivElement;
let ws: FakeWS;
const robot = { ...ROBOTS.find((r) => r.id === 'r7')!, serverDrive: true };
const user = USERS.find((u) => u.id === 'u-park')!;
const hud = () => box.querySelector('[data-u1d]')!;

function mount() {
  location.hash = '#/drive/r7';
  act(() => root.render(<App user={user} robots={[robot]} />));
  ws = FakeWS.last;
  act(() => {
    ws.open();
    ws.recv(state(robot.id, { latched: false, field_gate: 'OPEN' }));
  });
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === PHONE_Q || media === '(pointer: coarse)',
    addEventListener() {}, removeEventListener() {},
  }));
  localStorage.removeItem('fh.theme');
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('C1 폰 지도와 카메라 유리', () => {
  it('가로 터치 폰 기본은 밝고 조종 카메라의 조작부는 어둡다', () => {
    mount();
    expect(hud().classList.contains('light')).toBe(true);
    act(() => ws.recv(lease(robot.id, user, 'L1')));
    expect(hud().classList.contains('light')).toBe(false);
    expect(hud().hasAttribute('data-u1-camera')).toBe(true);
    expect(hud().querySelector('.vig')).toBeTruthy();
    expect(box.querySelector('.fh.phone')?.classList.contains('light')).toBe(true);
  });

  it('조종 중 지도로 바꾸면 폰 테마를 다시 쓴다', () => {
    mount();
    act(() => ws.recv(lease(robot.id, user, 'L1')));
    expect(hud().classList.contains('light')).toBe(false);
    act(() => box.querySelector<HTMLButtonElement>('[data-u1-tomap="map"]')!.click());
    expect(hud().hasAttribute('data-map-big')).toBe(true);
    expect(hud().classList.contains('light')).toBe(true);
  });

  it('사용자가 어둠을 골랐으면 지도와 카메라 모두 어둡다', () => {
    localStorage.setItem('fh.theme', 'dark');
    mount();
    expect(hud().classList.contains('light')).toBe(false);
    act(() => ws.recv(lease(robot.id, user, 'L1')));
    expect(hud().classList.contains('light')).toBe(false);
  });

  it('조종 중 서버가 끊겨도 카메라 유리가 밝아지지 않는다', () => {
    mount();
    act(() => ws.recv(lease(robot.id, user, 'L1')));
    act(() => ws.drop(1006));
    expect(hud().querySelector('[data-u1-down]')).toBeTruthy();
    expect(hud().hasAttribute('data-map-big')).toBe(false);
    expect(hud().classList.contains('light')).toBe(false);
  });

  it('로봇 칩을 펼치면 아래의 지도 시점 고르개가 비키고, 닫으면 돌아온다', () => {
    mount();
    const chip = box.querySelector<HTMLButtonElement>('.u1-chip')!;
    expect(box.querySelector('.u1-vcol')).toBeTruthy();
    act(() => chip.click());
    expect(box.querySelector('#u1-pane')?.hasAttribute('hidden')).toBe(false);
    expect(box.querySelector('.u1-vcol')).toBeNull();
    act(() => chip.click());
    expect(box.querySelector('.u1-vcol')).toBeTruthy();
  });

  it('길 막힘은 실제 실패한 임무의 경로와 카드가 남고 일시정지나 재개는 없다', async () => {
    const at = new Date().toISOString();
    vi.spyOn(api, 'schedule').mockResolvedValue({ slots: [
      { robot_id: robot.id, run_id: 'blocked', scenario_id: 'inspection', scenario_version: 1, kind: 'CONFIRMED', start: at, end: at },
    ] } as Awaited<ReturnType<typeof api.schedule>>);
    vi.spyOn(api, 'plan').mockResolvedValue({ name: '공정 순찰 A', waypoints: [], map_version_ids: [] } as unknown as Awaited<ReturnType<typeof api.plan>>);
    mount();
    const run = { run_id: 'blocked', status: 'FAILED' as const, step: 1, progress: { done: 1, total: 4 }, remaining_m: 48, fail_code: 'NAV_GOAL_REJECTED', wait_reason: null };
    await act(async () => ws.recv(state(robot.id, {
      latched: false, field_gate: 'OPEN', run,
    })));
    expect(hud().querySelector('.u1-mission b')?.textContent).toBe('공정 순찰 A');
    expect(hud().querySelector('.u1-mission')?.textContent).not.toMatch(/48 m|예상 끝/);
    expect(hud().querySelector('[data-u1-pause], [data-u1-resume-take]')).toBeNull();
  });
});

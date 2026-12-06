import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { App } from '../App';
import { ISLAND_PEEK_MS, PEEK_TAKE, KEY_SHOW_MS } from '../screens/u4/robotu4';
import { keptMission } from '../screens/keep';
import { FakeWS, lease, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';

vi.mock('../cameraWebrtc', () => ({
  WebRtcCamera: ({ onLive }: { onLive: (value: boolean) => void }) => {
    // Render just the live branch, without the JPEG fallback and its label.
    useEffect(() => { onLive(true); return () => onLive(false); }, [onLive]);
    return <video data-test-front-camera />;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARK = { id: 'u-park', name: '박OO' };
const OTHER = { id: 'u-kim', name: '김OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let box: HTMLDivElement, root: Root, ws: FakeWS;
const $ = (selector: string) => box.querySelector<HTMLElement>(selector);
const click = (selector: string) => act(() => $(selector)!.click());
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const zoom = () => act(() => $('.views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
const key = (code: string) => act(() => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true })));
const dragStick = () => act(() => {
  const stick = $('[data-u4-stick="L"]')!;
  for (const type of ['pointerdown', 'pointerup']) {
    const event = new MouseEvent(type, { bubbles: true, clientX: 0, clientY: -30 });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    stick.dispatchEvent(event);
  }
});

function open(held = false, serverDrive = true) {
  location.hash = '#/fleet';
  const robots = ROBOTS.map((r) => r.id === 'r7' ? { ...r, serverDrive } : r);
  act(() => root.render(<App user={USERS.find((u) => u.id === PARK.id)} robots={robots} />));
  ws = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  ws.auto = (m) => {
    ws.recv({ t: 'reply', id: m.id, ok: true });
    if (m.t === 'lease.take' || m.t === 'lease.recall') {
      ws.recv(lease('r7', PARK, 'mine'));
      ws.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' });
    }
  };
  act(() => {
    ws.open();
    ws.recv(state('r7', { latched: false }));
    if (held) ws.recv({ ...lease('r7', OTHER), lease_actions: 'recall' });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(api, 'settings').mockResolvedValue(ORG as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  keptMission.setupRobot = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('R5 · R6: the large-view island stays mounted as keyboard and action prompts appear and clear', async () => {
  open(true);
  zoom();
  await wait(KEY_SHOW_MS + 10);
  const island = $('[data-u4-keys]');
  for (const press of [() => key('ArrowLeft'), dragStick, () => click('[data-u4-act="Hello"]')]) {
    press();
    expect($('[data-u4-keys]')).toBe(island);
    expect($('[data-u4-peek]')?.textContent).toBe(PEEK_TAKE);
    expect($('[data-u4-keys]')?.getAttribute('title')).toBeNull();
    await wait(ISLAND_PEEK_MS + 10);
    expect($('[data-u4-keys]')).toBe(island);
    expect($('[data-u4-peek]')).toBeNull();
  }
  expect(ws.of('action')).toHaveLength(0);
  expect(ws.of('cmd')).toHaveLength(0);
});

it('R8 · R12 · R27: successful recall opens Back and keeps the front camera available', async () => {
  open(true);
  await wait(0);
  expect($('[data-u4-stageview="front"]')?.textContent).toBe('전면 보기');
  click('[data-u4-lease="recall"]');
  expect(ws.of('lease.recall')).toHaveLength(1);
  expect($('[data-u4-zoom] [data-u4-rear-back]')?.textContent).toBe('뒤 보기');
  expect($('[data-u4-zname] b')?.textContent).toBe('Go2-7');
  expect($('[data-u4-sub-view="rgb"]')).toBeTruthy();
  expect($('[data-u4-play]')).toBeNull();
  click('[data-u4-rear-back]');
  expect($('[data-u4-rear-back]')?.textContent).toBe('전면 보기');
  click('[data-view="rgb"]');
  expect($('[data-u4-big="rgb"]')).toBeTruthy();
  expect($('[data-u4-sub-view="lidar"]')).toBeTruthy();
});

it('R15: the large-view key guide hides at three seconds and stays visible in the robot tab', async () => {
  open();
  await wait(0);
  zoom();
  await wait(KEY_SHOW_MS - 1);
  expect($('[data-u4-keys] .khint')).toBeTruthy();
  await wait(1);
  expect($('[data-u4-keys] .khint')).toBeNull();
  key('Escape');
  await wait(KEY_SHOW_MS + 1);
  expect($('[data-u4-keys] .khint')).toBeTruthy();
});

it('R21 · R22: a connected view-only robot shows remote control once, inside the island', async () => {
  open(false, false);
  await wait(0);
  act(() => ws.recv(state('r7', { latched: true, remote_held: true, stop_applied: true })));
  expect($('[data-u4-alert] [data-u4-whyb="drive"]')?.textContent).toBe('리모컨으로 조종 중입니다.');
  expect(box.querySelectorAll('[data-u4-whyb="drive"]')).toHaveLength(1);
  expect($('[data-bar-chip="remote"]')).toBeNull();
  act(() => ws.recv(state('r7', { connection: 'OFFLINE' })));
  expect($('[data-u4-whyb="drive"]')).toBeNull();
});

it('R3 · R17 · R31: the live front camera and its label move to the inset without remounting', async () => {
  open();
  await wait(0);
  expect($('[data-view="map"]')?.getAttribute('aria-disabled')).toBeNull();   // 지도 없는 실기도 지도 칸을 잠그지 않음(빈 3D · 팀장 12/05)
  expect($('[data-u4-sub-view="lidar"]')).toBeTruthy();
  const video = $('[data-u4-big="rgb"] [data-test-front-camera]');
  expect(video).toBeTruthy();
  expect($('[data-u4-big="rgb"] [data-u4-camtag]')?.textContent).toBe('앞 카메라');
  for (const view of ['depth', 'lidar']) {
    click(`[data-view="${view}"]`);   // 단추 = 작은 칸 고르기 · 작은 칸 누름 = 큰 칸과 맞바꿈(팀장 12/03 06:44)
    click(`.views .small[data-u4-sub-view="${view}"]`);
    expect($(`[data-u4-big="${view}"]`)).toBeTruthy();
    expect($('[data-u4-sub-view="rgb"] [data-test-front-camera]')).toBe(video);
    expect($('[data-u4-sub-view="rgb"] [data-u4-camtag]')?.textContent).toBe('앞 카메라');
  }
});

// 12/02 A2 검증(Codex 부분 통과): 고른 시간에 바쁜 로봇도 고른 채로 두고, 그 로봇이 비는 가장 가까운 시간으로 옮긴다(안 됨을 보이지 않음)
it('R19: a busy robot stays selected and the window moves to its nearest free time', async () => {
  vi.setSystemTime(new Date(2026, 11, 1, 12, 5));   // 처음 칸 12:30 ~ 13:00 · r7 은 12:00 ~ 13:30 일정
  const t = (h: number, m: number) => new Date(2026, 11, 1, h, m).toISOString();
  vi.spyOn(api, 'schedule').mockResolvedValue({ slots: [{ id: 'busy', robot_id: 'r7', start: t(12, 0), end: t(13, 30) }] } as never);
  const asked: string[] = [];
  vi.spyOn(api, 'availability').mockImplementation(async (start: string) => {
    asked.push(start);
    const busy = Date.parse(start) < Date.parse(t(13, 30));
    return { items: [{ robot_id: 'r7', robot_name: 'Go2-7', state: busy ? 'BUSY' : 'FREE', busy_until: busy ? t(13, 30) : null }] } as never;
  });
  open();
  click('[data-u4-go-mission]');
  await wait(100);
  // X14: 첫 화면 일정 칸에서 같은 규칙(그 로봇 고른 채 · 비는 가장 가까운 시간으로 옮김)
  expect($('[data-robot="r7"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(asked[asked.length - 1]).toBe(t(13, 30));
  const times = [...box.querySelectorAll<HTMLInputElement>('input')].map((e) => e.value);
  expect(times).toContain('13:30');
  expect(times).toContain('14:00');
});
it('R19: an offline robot from the robot tab stays selected (no time can free it)', async () => {
  vi.setSystemTime(new Date(2026, 11, 1, 12, 5));
  vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 'r7', robot_name: 'Go2-7', state: 'OFFLINE' }] } as never);
  open();
  click('[data-u4-go-mission]');
  await wait(100);
  expect($('[data-robot="r7"]')?.getAttribute('aria-pressed')).toBe('true');
});
it('R19: the idle robot opens the mission registration screen', async () => {
  // 23:30 뒤에는 오늘 남은 칸이 없어 일정을 묻지 않는다(missiontab firstTimes) · 낮 시각에 고정해 언제 돌려도 같게
  vi.setSystemTime(new Date(2026, 11, 1, 12, 5));
  vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 'r7', robot_name: 'Go2-7', state: 'FREE' }] } as never);
  open();
  click('[data-u4-go-mission]');
  await wait(100);
  // X14(팀장 12/06 18:47): 「임무 추가」 = 새 임무 준비가 아니라 첫 화면에서 그 로봇이 돌 수 있는 지도의 임무 + 일정 칸에 그 로봇
  expect($('[data-u6="main"]')).toBeTruthy();
  expect($('[data-robot="r7"]')?.getAttribute('aria-pressed')).toBe('true');
});

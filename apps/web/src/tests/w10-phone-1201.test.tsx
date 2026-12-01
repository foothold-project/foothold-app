import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RunSnapshot, ScheduleSlot } from '../../../contracts/ts';
import { App } from '../App';
import { api } from '../api';
import { clearLocalBell } from '../proto/toasts';
import { rt } from '../rt';
import { PhoneLogin } from '../screens/phonelogin';
import loginCss from '../screens/u13.app.css?raw';
import { PHONE_Q } from '../stage';
import { FakeWS, lease, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const user = USERS.find((u) => u.id === 'u-park')!;
const robots = ['r7', 'r3'].map((id) => ROBOTS.find((robot) => robot.id === id)!).map((r) => ({
  ...r, owner: user.id, serverDrive: true, status: 'IDLE' as const, mission: undefined,
}));
let box: HTMLDivElement;
let root: Root;
let originalHash: string;
let originalStandalone: PropertyDescriptor | undefined;
const select = (selector: string) => box.querySelector<HTMLElement>(selector);
const click = (element: HTMLElement) => act(() => element.click());
const go = (hash: string) => act(() => {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
});

beforeEach(() => {
  originalHash = location.hash;
  originalStandalone = Object.getOwnPropertyDescriptor(navigator, 'standalone');
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === PHONE_Q || media === '(pointer: coarse)',
    addEventListener() {}, removeEventListener() {},
  }));
  vi.spyOn(api, 'settings').mockResolvedValue({ sim_max_vx: 1.5 } as Awaited<ReturnType<typeof api.settings>>);
  vi.spyOn(api, 'notifications').mockResolvedValue({ items: [], unread_count: 0, next_cursor: null });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(() => {
  act(() => root.unmount());
  clearLocalBell();
  box.remove();
  location.hash = originalHash;
  if (originalStandalone) Object.defineProperty(navigator, 'standalone', originalStandalone);
  else Reflect.deleteProperty(navigator, 'standalone');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openPhone(hash = '#/drive/r7') {
  location.hash = hash;
  await act(async () => root.render(<App user={user} robots={robots} />));
  const ws = FakeWS.all.filter((w) => w.url.endsWith('/api/v1/ws')).pop()!;
  ws.auto = (message) => ws.recv({ t: 'reply', id: message.id, ok: true });
  await act(async () => {
    ws.open();
    for (const robot of robots) ws.recv(state(robot.id, { latched: false }));
  });
  return ws;
}

it('첫 화면에서 오늘 순번·지금 임무·예상 끝을 함께 보고, 다음 일로 넘긴 뒤 새 임무가 시작하면 지금 임무로 돌아온다', async () => {
  const at = (hours: number, minutes: number) => {
    const date = new Date();
    date.setHours(hours, minutes, 0, 0);
    return date.toISOString();
  };
  const slot = (id: string, start: string, end: string, run_id: string | null, robot_id = 'r7') =>
    ({ id, robot_id, kind: 'CONFIRMED', start, end, run_id, scenario_id: id, scenario_version: 1 } as ScheduleSlot);
  const today = [
    slot('next', at(23, 58), at(23, 59), null),
    slot('before', at(8, 0), at(9, 0), 'run-1'),
    slot('now', at(13, 0), at(14, 27), 'run-2'),
    slot('other', at(7, 0), at(8, 0), 'other', 'r3'),
    { ...slot('draft', at(15, 0), at(15, 30), null), kind: 'DRAFT' as const },
    { ...slot('maintenance', at(7, 0), at(7, 30), null), kind: 'MAINTENANCE' as const, scenario_id: null },
    { ...slot('charge', at(16, 0), at(16, 30), null), kind: 'BATTERY_SWAP' as const, scenario_id: null },
  ];
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at(13, 15)));
  vi.spyOn(api, 'schedule').mockImplementation(async () => ({ slots: today.slice() } as Awaited<ReturnType<typeof api.schedule>>));
  vi.spyOn(api, 'plan').mockImplementation(async (_kind, id) =>
    ({ name: ({ now: '공정 순찰 A', next: '밸브 점검 B' } as Record<string, string>)[id] ?? '이전 순찰', waypoints: [], map_version_ids: [] }) as unknown as Awaited<ReturnType<typeof api.plan>>);
  const ws = await openPhone('#/drive');
  const run = (id: string): RunSnapshot => ({
    run_id: id, status: 'MOVING', step: 1, progress: { done: 1, total: 4 }, wait_reason: null, fail_code: null,
  });
  await act(async () => ws.recv(state('r7', { latched: false, run: run('run-2') })));
  expect(select('.u1-mission .mn')?.textContent).toBe('오늘 2 / 3');
  expect(select('.u1-mission b')?.textContent).toBe('공정 순찰 A');
  expect(select('.u1-mission .me')?.textContent).toBe('예상 끝 14:27');
  expect(select('.u1-mission [aria-label="지금 임무"]')?.getAttribute('aria-pressed')).toBe('true');
  click(select('.u1-mission [aria-label="다음 일"]')!);
  expect(select('.u1-mission b')?.textContent).toBe('밸브 점검 B');

  today[2] = { ...today[2], run_id: 'run-3' };
  await act(async () => ws.recv(state('r7', { latched: false, run: run('run-3') })));
  expect(select('.u1-mission b')?.textContent).toBe('공정 순찰 A');
  expect(select('.u1-mission .me')?.textContent).toBe('예상 끝 14:27');
});

it('다른 로봇으로 이동하면 이전 조종 화면을 떠난 알림은 종에 남고 새 로봇의 띠에는 나오지 않는다', async () => {
  const ws = await openPhone();
  act(() => ws.recv(lease('r7', user, 'L1')));
  go('#/drive/r3');
  expect(rt.left().map((entry) => entry.robot)).toContain('r7');
  expect(select('[data-hidden-stop="r7"]')).toBeNull();
  click(select('[data-bell] summary')!);
  expect(select('[data-bell-local]')?.textContent).toContain('Go2-7 세움 · 화면 벗어남');
  go('#/drive/r7');
  expect(select('[data-hidden-stop="r7"]')).toBeTruthy();
});

it('iOS 홈 화면 앱 신호로 설치 안내를 숨기며 가로 폰 화면의 정지 단추를 유지한다', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1');
  Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
  await openPhone();
  expect(select('[data-layout="phone"]')).toBeTruthy();
  expect(select('[data-rotate-hint]')).toBeNull();
  expect(select('[data-full-tip]')).toBeNull();
  expect(select('[data-stop]')).toBeTruthy();
});

it('Android 앱 신호로 설치 안내를 숨기며 가로 폰 화면을 연다', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36 FootholdApp/1.1.0');
  await openPhone();
  expect(select('[data-layout="phone"][data-drive]')).toBeTruthy();
  expect(select('[data-rotate-hint]')).toBeNull();
  expect(select('[data-full-tip]')).toBeNull();
  expect(select('[data-stop]')).toBeTruthy();
});

it('홈 화면 설치는 Android PNG 세 종과 iOS용 아이콘을 제공하고 가로 모드를 요청한다', () => {
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
  expect(manifest).toMatchObject({ scope: './', start_url: './', orientation: 'landscape', display: 'standalone' });
  expect(manifest.display_override).toEqual(['fullscreen', 'standalone']);
  expect(manifest.icons).toEqual([
    { src: './pwa/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: './pwa/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: './pwa/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ]);
  expect(readFileSync('index.html', 'utf8')).toContain('<link rel="apple-touch-icon" sizes="180x180" href="./pwa/icon-180.png">');
  for (const [name, size] of [['icon-192', 192], ['icon-512', 512], ['icon-maskable-512', 512], ['icon-180', 180]] as const) {
    const png = readFileSync(`public/pwa/${name}.png`);
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
  }
});

it.each([[false, 'dark', 'phone_plant_dark_land'], [true, 'light', 'phone_terrain_light_land']] as const)(
  '폰 로그인 테마 %s에서 점토 배경과 로고를 표시하고 비밀번호 창을 열고 닫는다',
  (light, tone, art) => {
    const submit = vi.fn((event) => event.preventDefault());
    act(() => root.render(<PhoneLogin light={light} bad={null} tick={0} busy={false} submit={submit} />));
    expect(document.activeElement).not.toBe(select('#u13-user'));
    expect(select('[data-u13="login"] .bg')?.style.getPropertyValue('--u13-art')).toContain(`${art}.webp`);
    expect(select(`form.g [data-brand-lit][data-tone="${tone}"] img`)).toBeTruthy();
    click(select('#go-pw')!);
    expect(select('[data-u13="password"][role="dialog"]')).toBeTruthy();
    click(select('#go-cancel')!);
    expect(select('[data-u13="password"]')).toBeNull();
    expect(document.activeElement).toBe(select('#go-pw'));
    click(select('#go-login')!);
    expect(submit).toHaveBeenCalledTimes(1);
    act(() => root.render(<PhoneLogin light={light} bad="password" tick={1} busy={false} submit={submit} />));
    expect(document.activeElement).toBe(select('#u13-pass'));
  },
);

it('가로 폰 로그인 유리 카드가 오른쪽 안전 영역을 피한다', () => {
  expect(loginCss).toContain('right: max(28px, calc(env(safe-area-inset-right, 0px) + 12px))');
  expect(loginCss).toContain('-webkit-backdrop-filter: blur(48px)');
});

it('폰 메뉴에서 설정을 열고 조작 값을 보면 권한과 속도 범위 안내가 각각 한 번만 보인다', async () => {
  await openPhone();
  click(select('.fh-more summary[aria-label="설정 · 더 보기"]')!);
  const settings = [...box.querySelectorAll<HTMLButtonElement>('.fh-more button')].find((button) => button.textContent === '설정')!;
  await act(async () => settings.click());
  click(select('#st-t-ctl')!);
  const panel = select('#st-p-ctl')!;
  expect(panel.hidden).toBe(false);
  const copy = [select('[data-st-edit-note]')?.textContent, ...[...panel.children]
    .filter((element) => !(element as HTMLElement).hidden)
    .map((element) => element.textContent)].join(' ');
  expect(copy.match(/이 설정은 총괄 운영 관리자만 바꿀 수 있습니다\./g)).toHaveLength(1);
  expect(copy.match(/조종 모드와 연결 방식에 따라 속도가 더 낮을 수 있습니다\./g)).toHaveLength(1);
  expect(copy).not.toMatch(/총괄만 고침|시뮬 모드·연결 상한 안에서만/);
});

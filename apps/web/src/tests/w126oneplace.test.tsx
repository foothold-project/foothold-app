// W126 (mai 01:48 · 작업 목록 R35): 알림은 모든 탭에서 한 자리 = 위 가운데 섬.
// 로봇 탭 = 로봇 화면 섬(robotu4) · 다른 탭 = 머리줄 아래 가운데 작은 섬(같은 .isle · .irow). 옛 빨간 상자(.ap-toast) 없음 · 같은 글 두 곳 없음 · 지난 알림은 종.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { HIDDEN_STOP, rt } from '../rt';
import { SERVER_OFF } from '../proto/u11';
import { clearLocalBell, useLocalBell } from '../proto/toasts';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {}, hidden = false;
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 }); } }) as never);
  hidden = false;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
  clearLocalBell();
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); });

function mount(hash: string) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ON} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); push('r7'); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const go = (hash: string) => act(() => { location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); });
const hide = () => act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
const show = () => act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** 머리줄 아래 작은 섬(다른 탭) */
const appIsle = () => box.querySelector<HTMLElement>('[data-band] > .isle[data-app-isle]');
/** 로봇 화면 섬(로봇 탭) */
const robotIsle = () => box.querySelector<HTMLElement>('[data-u4-alert]:not([data-app-isle])');
const OLD = '.ap-toast, [data-toast], .ap-held, [data-stop-result], .ap-toast-x';
const times = (hay: string, needle: string) => hay.split(needle).length - 1;
/** 보이는 알림 줄마다 화면 전체 글에서 한 번만(같은 글 두 곳 없음) */
const once = () => {
  const all = box.textContent ?? '';
  for (const t of [...box.querySelectorAll('.isle .irow .itx')].map((x) => (x.textContent ?? '').replace(/닫기$/, '').trim()).filter((x) => x.length > 4)) expect(times(all, t)).toBe(1);
};
const bell = () => { let b: ReturnType<typeof useLocalBell> = []; const P = () => { b = useLocalBell(); return null; }; const r = createRoot(document.createElement('div')); act(() => r.render(<P />)); act(() => r.unmount()); return b; };
const barStop = () => box.querySelector<HTMLButtonElement>('.bar button.allstop[data-stop]')!;

describe('W126 알림 한 자리(R35)', () => {
  it('관제 탭: 화면을 떠나 세움 = 머리줄 아래 작은 섬 한 줄 「Go2-7 세움 · 화면 벗어남」 · 닫기 · 옛 상자 없음', () => {
    mount('#/fleet');
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'TELEOP' }); });
    hide(); go('#/control'); show();
    expect(robotIsle()).toBeNull();
    const isle = appIsle()!;
    expect(isle).not.toBeNull();
    expect(isle.closest('.u4')).not.toBeNull();   // 로봇 탭 섬 꼴(u4.css .u4 .isle) 그대로
    const line = isle.querySelector<HTMLElement>('.irow [data-hidden-stop="r7"]')!;
    expect(line.textContent!.replace(/닫기$/, '').trim()).toBe(`▲ ${HIDDEN_STOP('Go2-7')}`);
    expect(line.querySelector('button.ibtn')!.textContent).toBe('닫기');
    expect(box.querySelector(OLD)).toBeNull();
    once();
    act(() => { line.querySelector<HTMLButtonElement>('button.ibtn')!.click(); });
    expect(box.querySelector('[data-hidden-stop]')).toBeNull();
  });

  it('관제 탭: 서버 끊김 = 섬 한 줄 「서버 연결 끊김 · 다시 연결 중」 · 다시 연결 · 핫스팟 안내 단추 · 풀릴 때까지 남음', () => {
    mount('#/control');
    act(() => { w.drop(1006); }); tick(100);
    const isle = appIsle()!;
    const line = isle.querySelector<HTMLElement>('.irow [data-link-band]')!;
    expect(line.closest('.irow')!.getAttribute('data-tone')).toBe('warn');
    expect(line.textContent).toContain(SERVER_OFF);
    expect(line.textContent).not.toContain('로봇 상태를 알 수 없습니다');   // 설명 문장 없음
    expect(times(box.textContent ?? '', SERVER_OFF)).toBe(1);
    const hot = line.querySelector<HTMLButtonElement>('[data-hot]')!;
    expect(hot.className).toBe('ibtn');
    act(() => { hot.click(); });
    expect(line.querySelector('[data-hotspot-guide]')).not.toBeNull();
    tick(20_000);
    expect(appIsle()!.querySelector('[data-link-band]')).not.toBeNull();   // data-persist = 풀릴 때까지
    const n = FakeWS.all.length;
    act(() => { appIsle()!.querySelector<HTMLButtonElement>('[data-link-band] [data-reconnect]')!.click(); });
    expect(FakeWS.all.length).toBeGreaterThan(n);
    expect(box.querySelector(OLD)).toBeNull();
    once();
  });

  it('로봇 탭: 서버 끊김은 로봇 화면 섬 한 줄만(머리줄 섬 · 빨간 띠 없음) · 다시 연결 · 핫스팟 단추는 그 줄에', () => {
    mount('#/fleet');
    expect(robotIsle()).not.toBeNull();
    act(() => { w.drop(1006); }); tick(100);
    expect(box.querySelector('[data-link-band]')).toBeNull();
    expect(appIsle()).toBeNull();
    const row = robotIsle()!.querySelector<HTMLElement>('[data-drive-line="link"]')!;
    expect(row).not.toBeNull();
    expect(row.querySelector('[data-reconnect]')).not.toBeNull(); expect(row.querySelector('[data-hot]')).not.toBeNull();
    expect([...box.querySelectorAll('.isle .irow')].filter((x) => (x.textContent ?? '').includes('서버 연결 끊김'))).toHaveLength(1);   // 알림 자리에 한 줄(목록 칸 상태 글은 알림 아님)
    const n = FakeWS.all.length;
    act(() => { row.querySelector<HTMLButtonElement>('[data-reconnect]')!.click(); });
    expect(FakeWS.all.length).toBeGreaterThan(n);
    expect(box.querySelector(OLD)).toBeNull();
  });

  it('관제 탭 STOP 결과 = 작은 섬 정지 줄 · 로봇 탭으로 가면 로봇 화면 섬으로(두 곳 아님)', () => {
    mount('#/control');
    act(() => { barStop().click(); }); if (!w.of('stop').length) act(() => { barStop().click(); }); tick(50);
    expect(w.of('stop').map((m) => m.robot)).toContain('r7');
    expect(appIsle()!.querySelector('.irow[data-tone="stop"] [data-isle-stops] [data-stop-band]')).not.toBeNull();
    expect(box.querySelector(OLD)).toBeNull();
    once();
    go('#/fleet'); tick(50);
    expect(appIsle()).toBeNull();
    expect(robotIsle()).not.toBeNull();
    expect(box.querySelectorAll('[data-band] [data-stop-band]')).toHaveLength(0);
    once();
  });

  it('지난 알림은 종: 로봇 탭에서 화면을 떠나 세움 = 섬 한 줄 + 종에 남김', () => {
    mount('#/fleet');
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'TELEOP' }); });
    hide(); show();
    expect(bell().map((x) => x.title)).toEqual([HIDDEN_STOP('Go2-7')]);
    expect(rt.left()).toEqual([]);
    expect(appIsle()).toBeNull();
    expect(box.querySelector(OLD)).toBeNull();
  });
});

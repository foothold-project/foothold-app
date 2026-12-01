// 검토 stage 3 (2): 시연 사건 띠(App) · 「새 사건」 은 브라우저 시계가 아니라 서버 쪽 값으로 가름.
// 첫 답에 이미 있던 사건 = 옛 사건(띠에 안 뜸 · 로봇 꼬리표는 그대로) · 그 뒤에 온 사건만 띠 · 브라우저 시계가 서버보다 10 분 앞서도 뜸 · 닫기 · 줄 수 한도
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { api } from '../api';
import { App } from '../App';
import { DEMO_BAND_MAX, DemoIncidents, RobotDemoIncident } from '../demoIncidents';
import { USERS, type Robot } from './fixtures';
import { FakeWS, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
const SERVER_NOW = Date.parse('2026-11-29T13:00:00Z');
const ev = (id: string, minAgo: number, robot = 'd1'): Ev => ({ id, at: new Date(SERVER_NOW - minAgo * 60_000).toISOString(), robot_at: null, category: 'SAFETY', code: 'DEMO_TEMP_WARNING',
  severity: 'WARN', message: `12:5${id.length} 시연 사건 ${id}`, robot_id: robot, user_id: null, run_id: null, data: {} });
const D: Robot = { id: 'd1', name: 'D-1', owner: 'u-kim', ownerName: '김OO', battery: 70, online: true, seenAt: '14:02:00', status: 'IDLE', serverDrive: true, sim: true, demo: true };
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

async function mount(polls: (Ev[] | null)[]) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.setSystemTime(SERVER_NOW + 10 * 60_000);   // 브라우저 시계가 서버보다 10 분 앞섬
  let n = 0;
  vi.spyOn(api, 'events').mockImplementation(async () => { const p = polls[Math.min(n++, polls.length - 1)]; if (!p) throw new Error('lost'); return { items: p, next_cursor: null } as never; });
  const p0 = performance.now();
  vi.spyOn(api, 'serverNow').mockImplementation(() => SERVER_NOW + (performance.now() - p0));   // 서버 시계(응답 Date) = 브라우저와 10 분 어긋남
  window.matchMedia = ((q: string) => ({ matches: q.includes('max-width') || q.includes('coarse'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/control';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={[D]} />); });
  const w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  act(() => { w.open(); w.recv(state('d1', { latched: false })); });
  await flush();
}
const toasts = () => [...box.querySelectorAll<HTMLElement>('[data-demo-toast]')].map((x) => x.dataset.demoToast);
const next = async () => { await act(async () => { vi.advanceTimersByTime(2000); }); await flush(); };

describe('[검토 stage 3 · 2] 시연 사건 띠', () => {
  it('첫 답에 있던 사건은 띠에 안 뜸 · 그 뒤 새 사건은 브라우저 시계가 앞서도 뜸', async () => {
    const old = ev('a', 3), fresh = ev('bb', 0);
    await mount([[old], [fresh, old]]);
    expect(toasts()).toEqual([]);
    await next();
    expect(toasts()).toEqual(['bb']);
  });
  it('[재검토 C] 첫 폴링이 실패하고 늦게 성공 → 그 사이(화면을 연 뒤)에 난 사건은 띠에 뜸 · 연 전 사건은 안 뜸', async () => {
    const before = ev('pre', 2), gap = ev('gap', -4 / 60);   // 연 때보다 2 분 전 · 연 뒤 4 초
    await mount([null, null, null, [gap, before]]);
    expect(toasts()).toEqual([]);
    await next(); await next(); await next();   // 6 초 뒤 첫 성공
    expect(toasts()).toEqual(['gap']);
  });
  it('[재검토 C] api.serverNow = 마지막 응답 Date 헤더 + 그 뒤 흐른 단조 시간(브라우저 시계와 무관)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] }); vi.setSystemTime(SERVER_NOW + 10 * 60_000);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json', Date: new Date(SERVER_NOW).toUTCString() } }));
    try {
      await api.events(new URLSearchParams());
      vi.advanceTimersByTime(3000);
      expect(api.serverNow()).toBe(SERVER_NOW + 3000);
    } finally { vi.unstubAllGlobals(); }
  });
  it('닫기 = 그 사건만 띠에서 빠짐 · 다음 답에도 다시 안 뜸', async () => {
    await mount([[], [ev('x1', 1), ev('x2', 0)]]);
    await next();
    expect(toasts().sort()).toEqual(['x1', 'x2']);
    const close = [...box.querySelectorAll<HTMLElement>('[data-demo-toast="x1"] button')].find((b) => b.textContent === '닫기')!;
    act(() => { close.click(); });
    expect(toasts()).toEqual(['x2']);
    await next();
    expect(toasts()).toEqual(['x2']);
  });
  it(`띠 줄은 ${'DEMO_BAND_MAX'} 까지`, async () => {
    const many = Array.from({ length: DEMO_BAND_MAX + 5 }, (_, i) => ev(`m${i}`, 0));
    await mount([[], many]);
    await next();
    expect(toasts()).toHaveLength(DEMO_BAND_MAX);
  });
  it('로봇 꼬리표 = 그 로봇의 사건만(첫 답의 옛 사건도) · 기록 링크', () => {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<DemoIncidents.Provider value={[ev('t1', 2, 'd2'), ev('t2', 1, 'd1')]}><RobotDemoIncident robotId="d1" /><RobotDemoIncident robotId="d3" /></DemoIncidents.Provider>); });
    const a = [...box.querySelectorAll<HTMLAnchorElement>('[data-demo-event]')];
    expect(a.map((x) => x.dataset.demoEvent)).toEqual(['t2']);
    expect(a[0].getAttribute('href')).toBe('#/history?event_id=t2');
  });
});


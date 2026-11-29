// Codex P2-7(11-29): 앱 틀 조각을 끝내 못 받으면(자동 새로 고침 한 번 뒤 · 저장소 못 씀) 빈 화면이 아니라 첫 묶음 안의 안내 + 다시 시도
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root as R } from 'react-dom/client';

let root: R | undefined, box: HTMLDivElement | undefined;
afterEach(() => { if (root) act(() => root!.unmount()); box?.remove(); root = box = undefined; vi.restoreAllMocks(); vi.doUnmock('../App'); vi.resetModules(); });
const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); };

it('앱 틀 조각 실패 → 로그인 무대 위 안내 · 다시 시도 단추(누르면 새로 고침)', async () => {
  vi.resetModules();
  vi.doMock('../App', () => { throw new Error('Failed to fetch dynamically imported module'); });
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue([] as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn();
  AppGuard.reload = reload;
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box!); root.render(<Root />); });
  await flush();
  const alert = box.querySelector('.fh.lg [role="alert"]');
  expect(alert?.textContent).toContain('화면을 불러오지 못했습니다');
  const btn = box.querySelector<HTMLButtonElement>('.fh.lg button[data-retry]')!;
  expect(btn.textContent).toBe('다시 시도');
  act(() => { btn.click(); });
  expect(reload).toHaveBeenCalledTimes(1);
  err.mockRestore();
});

it('조종 중(reloadHeld)에 앱 오류 → 단추 대신 멈추라는 안내 · 새로 고침은 조종이 끝난 뒤 한 번', async () => {
  vi.resetModules();
  vi.doMock('../App', () => { throw new Error('render fail'); });
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  const { holdReload, DEFER_MS } = await import('../chunkreload');
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue([] as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn();
  AppGuard.reload = reload;
  let driving = true;
  const off = holdReload(() => driving);
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box!); root.render(<Root />); });
    await flush();
    expect(box.querySelector('.fh.lg [role="alert"]')?.textContent).toContain('화면을 불러오지 못했습니다');
    expect(box.querySelector('button[data-retry]')).toBeNull();
    expect(box.querySelector('[data-retry-held]')?.textContent).toBe('조종 중 · 리모컨이나 현장에서 로봇을 멈추세요 · 조종이 끝나면 다시 엽니다');
    act(() => { vi.advanceTimersByTime(DEFER_MS * 5); });
    expect(reload).not.toHaveBeenCalled();
    driving = false;
    act(() => { vi.advanceTimersByTime(DEFER_MS); });
    expect(reload).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); off(); err.mockRestore(); }
});

it('조종 중 앱 전체가 깨지면(폰 직결) 안내 화면에 STOP(그 정지 길 그대로) · 나가기(반납 확인 뒤 새로 고침) · 못 나가면 그대로', async () => {
  vi.resetModules();
  vi.doMock('../App', () => { throw new Error('render fail'); });
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  const { holdReload } = await import('../chunkreload');
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue([] as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn(), stop = vi.fn();
  let ok = false;
  const leave = vi.fn(async () => ok);
  AppGuard.reload = reload;
  const off = holdReload(() => true, { stop, leave });
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box!); root.render(<Root />); });
    await flush();
    const stopBtn = box.querySelector<HTMLButtonElement>('button[data-held-stop]')!;
    expect(stopBtn.textContent).toBe('STOP');
    act(() => { stopBtn.click(); });
    expect(stop).toHaveBeenCalledTimes(1);
    const out = box.querySelector<HTMLButtonElement>('button[data-held-leave]')!;
    expect(out.textContent).toBe('나가기');
    await act(async () => { out.click(); }); await flush();
    expect(leave).toHaveBeenCalledTimes(1); expect(reload).not.toHaveBeenCalled();
    expect(box.textContent).toContain('조종권 반납을 확인하지 못했습니다');
    ok = true;
    await act(async () => { out.click(); }); await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  } finally { off(); err.mockRestore(); }
});

it('[Codex gate-dialog P1] 서버 조종 중(rt 조종권) 앱 전체가 깨지면 안내 화면에 STOP · Space → rt.stop(소켓이 죽으면 HTTP 길) · 나가기는 반납 확인 뒤', async () => {
  vi.resetModules();
  vi.doMock('../App', () => { throw new Error('render fail'); });
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  const { rt } = await import('../rt');
  const FakeWS = globalThis.WebSocket as unknown as typeof import('./fakeWs').FakeWS;   // setup.ts 가 넣은 그 클래스(모듈을 다시 불러도 같은 것)
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue([] as never);
  const httpStop = vi.spyOn(api, 'stop').mockResolvedValue({ delivered: true } as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn();
  AppGuard.reload = reload;
  // 서버 조종 화면이 r7 을 열고 조종권을 쥔 상태(App 이 하던 연결 · 조종 화면의 watch)
  rt.connect(['r7']);
  const w = FakeWS.last; act(() => { w.open(); });
  const unwatch = rt.watch('r7');
  act(() => { w.recv({ t: 'lease', robot: 'r7', holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'L1', since: null }); });
  expect(rt.get('r7').lease).toBe('L1');
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box!); root.render(<Root />); });
    await flush();
    const stopBtn = box.querySelector<HTMLButtonElement>('button[data-held-stop]');
    expect(stopBtn?.textContent).toBe('STOP');
    // 소켓이 살아 있으면 WS 정지
    act(() => { stopBtn!.click(); });
    expect(w.sent.filter((m) => m.t === 'stop' && m.robot === 'r7')).toHaveLength(1);
    // 소켓이 죽으면 같은 단추 · Space 가 HTTP 정지로
    act(() => { w.drop(1006); });
    act(() => { stopBtn!.click(); });
    await flush();
    expect(httpStop).toHaveBeenCalledWith('r7', expect.anything());
    const n = httpStop.mock.calls.length;
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true })); });
    await flush();
    expect(httpStop.mock.calls.length).toBe(n + 1);
    expect(box.querySelector('[data-held-stop-state]')?.textContent ?? '').not.toContain('정지됨');
  } finally { unwatch(); rt.disconnect(); err.mockRestore(); }
});

it('[Codex gate-dialog P1] 안내 화면의 나가기 = 그 로봇 조종권 반납을 서버가 확인한 뒤 새로 고침', async () => {
  vi.resetModules();
  vi.doMock('../App', () => { throw new Error('render fail'); });
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  const { rt } = await import('../rt');
  const FakeWS = globalThis.WebSocket as unknown as typeof import('./fakeWs').FakeWS;
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue([] as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn();
  AppGuard.reload = reload;
  rt.connect(['r7']);
  const w = FakeWS.last; act(() => { w.open(); });
  const unwatch = rt.watch('r7');
  act(() => { w.recv({ t: 'lease', robot: 'r7', holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'L1', since: null }); });
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box!); root.render(<Root />); });
    await flush();
    await act(async () => { box!.querySelector<HTMLButtonElement>('button[data-held-leave]')!.click(); }); await flush();
    expect(w.sent.filter((m) => m.t === 'lease.release' && m.robot === 'r7')).toHaveLength(1);
    expect(reload).toHaveBeenCalledTimes(1);
  } finally { unwatch(); rt.disconnect(); err.mockRestore(); }
});

it('[Codex gate-dialog P1] 앱이 깨진 채(appDown.on) App 이 내려가도 실시간 연결을 닫지 않음 · 보통 내림은 닫음', async () => {
  vi.resetModules();
  const { App } = await import('../App');
  const { appDown } = await import('../chunkreload');
  const { ROBOTS, USERS } = await import('./fixtures');
  const FakeWS = globalThis.WebSocket as unknown as typeof import('./fakeWs').FakeWS;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  const sock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  for (const down of [true, false]) {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box!); root.render(<App user={USERS[2]} robots={ROBOTS} />); });
    const w = sock(); act(() => { w.open(); });
    appDown.on = down;
    act(() => root!.unmount()); root = undefined; box.remove();
    expect(w.readyState).toBe(down ? 1 : 3);
    appDown.on = false;
    if (down) { const { rt } = await import('../rt'); rt.disconnect(); }
  }
});

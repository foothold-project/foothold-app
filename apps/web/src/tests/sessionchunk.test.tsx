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

// reviewer 13:41 (30cdd896 뮤 C · I · J · G · H · 술어 순서): 서버 조종 중 앱이 깨진 뒤의 STOP · 나가기
async function crashHolding(opts: { first?: boolean; timers?: boolean } = {}) {
  vi.resetModules();
  vi.doMock('../App', () => { throw new Error('render fail'); });
  // first: rt 보다 먼저 다른 잡음(true)을 걸어 reloadHeld(.some) 가 rt 술어를 부르지 않게(import 순서에 기대지 않는지)
  const ch = await import('../chunkreload');
  const offFirst = opts.first ? ch.holdReload(() => true) : () => {};
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  const { rt, RELEASE_MS } = await import('../rt');
  const FakeWS = globalThis.WebSocket as unknown as typeof import('./fakeWs').FakeWS;
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue([] as never);
  const httpStop = vi.spyOn(api, 'stop').mockResolvedValue({ delivered: true } as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn();
  AppGuard.reload = reload;
  if (opts.timers) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  rt.connect(['r7']);
  const w = FakeWS.last; act(() => { w.open(); });
  const unwatch = rt.watch('r7');
  act(() => { w.recv({ t: 'lease', robot: 'r7', holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'L1', since: null }); });
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box!); root.render(<Root />); });
  await flush();
  const done = () => { offFirst(); unwatch(); rt.disconnect(); err.mockRestore(); vi.useRealTimers(); };
  return { rt, w, reload, httpStop, unwatch, done, RELEASE_MS, ch, FakeWS,
    stopBtn: () => box!.querySelector<HTMLButtonElement>('button[data-held-stop]'),
    leaveBtn: () => box!.querySelector<HTMLButtonElement>('button[data-held-leave]')! };
}
const stopsTo = (w: { sent: { t: string; robot?: string }[] }, id: string) => w.sent.filter((m) => m.t === 'stop' && m.robot === id).length;

it('[reviewer 13:41 C] 나가기: 서버가 반납에 답하기 전에는 새로 고침 0 번 · 답(ok) 뒤 1 번', async () => {
  const t = await crashHolding({ timers: true });
  try {
    t.w.auto = null;   // 서버가 아직 답하지 않음
    await act(async () => { t.leaveBtn().click(); });
    const rel = t.w.sent.filter((m) => m.t === 'lease.release' && m.robot === 'r7');
    expect(rel).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(t.RELEASE_MS - 500); });
    expect(t.reload).not.toHaveBeenCalled();
    act(() => { t.w.recv({ t: 'reply', id: rel[0].id, ok: true }); });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

// 소켓이 죽으면 그 연결의 조종권은 서버 · 화면 모두 끝남(rt closed · 연결에 묶인 lease) → 돌려줄 것이 없어 나가기가 바로 새로 고침. 확인 못 하는 경우 = 소켓은 살았는데 서버가 답하지 않음
it('[reviewer 13:41 I] 나가기: 서버가 반납에 끝내 답하지 않으면 RELEASE_MS+500 이 지나도 새로 고침 0 번 · 「반납을 확인하지 못했습니다」', async () => {
  const t = await crashHolding({ timers: true });
  try {
    t.w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });   // 맥박은 답해 소켓은 살아 있음 · 반납에만 답 없음
    await act(async () => { t.leaveBtn().click(); });
    await act(async () => { vi.advanceTimersByTime(t.RELEASE_MS + 1500); });
    expect(t.w.readyState).toBe(1);
    expect(t.reload).not.toHaveBeenCalled();
    expect(box!.textContent).toContain('조종권 반납을 확인하지 못했습니다');
  } finally { t.done(); }
});

it('[reviewer 13:41 J] 깨진 뒤 조종 화면이 내려가며 반납하고(unwatch · 조종권 지움) 나서도 STOP 은 그 로봇(r7)에', async () => {
  const t = await crashHolding();
  try {
    act(() => { t.unwatch(); });   // 조종 화면 정리 = leave(r7): 조종권 지움 · active 비움
    expect(t.rt.get('r7').lease).toBeNull();
    // 미룬 새로 고침의 되풀이 확인(reloadSafely · DEFER_MS 마다)이 술어 · 길을 다시 부름 — 그래도 대상은 깨진 순간의 r7
    t.ch.reloadHeld(); t.ch.heldActions();
    act(() => { t.stopBtn()!.click(); });
    expect(stopsTo(t.w, 'r7')).toBe(1);
  } finally { t.done(); }
});

it('[reviewer 13:41 순서] rt 보다 먼저 걸린 잡음이 있어도(reloadHeld 가 rt 술어를 안 부름) 깨진 순간 r7 을 적어 STOP 이 감', async () => {
  const t = await crashHolding({ first: true });
  try {
    expect(t.stopBtn()).not.toBeNull();
    act(() => { t.stopBtn()!.click(); });
    expect(stopsTo(t.w, 'r7')).toBe(1);
  } finally { t.done(); }
});

it('[reviewer 13:41 H] 소켓 길로 접수된 STOP 글도 「정지됨」 아님 · 접수와 현장 확인', async () => {
  const t = await crashHolding();
  try {
    act(() => { t.stopBtn()!.click(); });
    await flush();
    const said = box!.querySelector('[data-held-stop-state]')?.textContent ?? '';
    expect(said).toContain('정지 요청 접수');
    expect(said).not.toContain('정지됨');
  } finally { t.done(); }
});

it('[reviewer 13:41 G] 안내 화면(AppGuard)이 내려가면 남겨 둔 실시간 연결을 닫음', async () => {
  const t = await crashHolding();
  try {
    expect(t.w.readyState).toBe(1);
    act(() => root!.unmount()); root = undefined;
    expect(t.w.readyState).toBe(3);
    expect(t.ch.appDown.on).toBe(false);
  } finally { t.done(); }
});

it('[app-lx 13:47] 소켓이 이미 끊긴 채 나가기: 「조종권은 15 초 안에 풀립니다」 를 보이고 LEAVE_NOTE_MS 전에는 새로 고침 0 · 뒤 1', async () => {
  const t = await crashHolding({ timers: true });
  const { LEAVE_NOTE_MS, LEASE_EXPIRES_TEXT } = await import('../rt');
  try {
    act(() => { t.w.drop(1006); });
    await act(async () => { t.leaveBtn().click(); });
    expect(box!.querySelector('[data-held-note]')?.textContent).toBe(LEASE_EXPIRES_TEXT);
    expect(LEASE_EXPIRES_TEXT).toContain('조종권은 15 초 안에 풀립니다');
    expect(t.w.sent.filter((m) => m.t === 'lease.release')).toHaveLength(0);   // 끊긴 소켓에 보내지 않음
    await act(async () => { vi.advanceTimersByTime(LEAVE_NOTE_MS - 50); });
    expect(t.reload).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[lead 13:50] 영어판 안내 화면에 한글 0 (처음 · STOP 보냄 · 끊긴 소켓 나가기) · 나가기 줄은 멈춤 확인으로 읽히지 않음', async () => {
  const t = await crashHolding({ timers: true });
  const L = await import('../lang');
  const { LEASE_EXPIRES_TEXT } = await import('../rt');
  const hangul = () => { L.applyLang(box!, 'en'); return (box!.textContent ?? '').match(/[가-힣][^a-zA-Z]*/g) ?? []; };
  try {
    L.setLang('en');
    expect(hangul()).toEqual([]);
    act(() => { t.stopBtn()!.click(); }); await flush();
    expect(box!.querySelector('[data-held-stop-state]')).not.toBeNull();
    expect(hangul()).toEqual([]);
    act(() => { t.w.drop(1006); });
    await act(async () => { t.leaveBtn().click(); });
    expect(box!.querySelector('[data-held-note]')).not.toBeNull();
    expect(hangul()).toEqual([]);
    for (const ko of [LEASE_EXPIRES_TEXT]) {   // STOP 줄은 로봇 탭 stopLine 글(사전에 이미 있음 · 위 화면 한글 0 으로 봄)
      const e = L.en(ko);
      expect(e, ko).toBeTruthy();
      expect(e!, ko).not.toMatch(/[가-힣]/);
      expect(e!, ko).not.toMatch(/\bstopped\b|\bhalted\b/i);
    }
  } finally { L.setLang('ko'); t.done(); }
});

it('[reviewer K] 나가기: 반납 확인에 실패한 뒤 다시 누르면 반납을 한 번 더 보내고, 그 답(ok) 뒤에 새로 고침', async () => {
  const t = await crashHolding({ timers: true });
  try {
    t.w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });   // 맥박 등은 답, 반납에만 답 없음
    const rel = () => t.w.sent.filter((m) => m.t === 'lease.release' && m.robot === 'r7');
    await act(async () => { t.leaveBtn().click(); });
    await act(async () => { vi.advanceTimersByTime(t.RELEASE_MS + 1500); });
    expect(box!.textContent).toContain('조종권 반납을 확인하지 못했습니다');
    expect(rel()).toHaveLength(1);
    expect(t.w.readyState).toBe(1);   // 소켓은 살아 있음(반납에만 답이 없음)
    await act(async () => { t.leaveBtn().click(); });
    expect(rel()).toHaveLength(2);
    expect(t.reload).not.toHaveBeenCalled();
    act(() => { t.w.recv({ t: 'reply', id: rel()[1].id, ok: true }); });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[reviewer N6] 안내 화면이 내려가면(end) 나가기 줄을 비움: 다음 안내 화면에 옛 「15 초 안에 풀립니다」 가 없음', async () => {
  const t = await crashHolding({ timers: true });
  const { Root } = await import('../session');
  try {
    act(() => { t.w.drop(1006); });
    await act(async () => { t.leaveBtn().click(); });
    expect(box!.querySelector('[data-held-note]')).not.toBeNull();
    act(() => root!.unmount()); root = undefined; box!.remove();   // 안내 화면 내림 = end
    // 다음 조종 · 다음 깨짐(같은 탭 · 같은 모듈)
    t.rt.connect(['r7']);
    const w2 = t.FakeWS.last; act(() => { w2.open(); });
    const unwatch2 = t.rt.watch('r7');
    act(() => { w2.recv({ t: 'lease', robot: 'r7', holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'L2', since: null }); });
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box!); root.render(<Root />); });
    await flush();
    expect(box.querySelector('button[data-held-stop]')).not.toBeNull();
    expect(box.querySelector('[data-held-note]')).toBeNull();
    unwatch2();
  } finally { t.done(); }
});

// Codex 7cf00b95 (P1 · P2 셋): 조종 화면이 붙은 뒤에 깨짐(실제 길 · rt.watch 정리가 hidden 을 보내고 조종권을 지움)
const crash = { on: false, subs: new Set<() => void>() };
async function crashMountedDrive(opt: { lease?: boolean; releaseOnUnmount?: boolean; ids?: string[]; summaries?: object[] } = {}) {
  const { lease = true, releaseOnUnmount = false, ids = ['r7'], summaries = [] } = opt;
  vi.resetModules();
  crash.on = false;
  vi.doMock('../App', async () => {
    const React = await import('react');
    const { rt } = await import('../rt');
    function Drive() {
      const on = React.useSyncExternalStore((f) => { crash.subs.add(f); return () => { crash.subs.delete(f); }; }, () => crash.on);
      React.useEffect(() => { const offs = ids.map((id) => rt.watch(id)); return () => { if (releaseOnUnmount) ids.forEach((id) => rt.release(id)); offs.forEach((f) => f()); }; }, []);   // releaseOnUnmount = 내리며 반납을 보내는 화면
      if (on) throw new Error('drive screen render fail');
      return <p data-drive>조종 화면</p>;
    }
    return { App: Drive, PhoneLogin: () => null };
  });
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  const { rt, RELEASE_MS, LEAVE_NOTE_MS, LEASE_EXPIRES_TEXT } = await import('../rt');
  const ch = await import('../chunkreload');
  const FakeWS = globalThis.WebSocket as unknown as typeof import('./fakeWs').FakeWS;
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue(summaries as never);
  const httpStop = vi.spyOn(api, 'stop').mockResolvedValue({ delivered: true } as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn();
  AppGuard.reload = reload;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  rt.connect(ids);
  const w = FakeWS.last; act(() => { w.open(); });
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box!); root.render(<Root />); });
  await flush();
  expect(box.querySelector('[data-drive]')).not.toBeNull();   // 조종 화면이 붙음(rt.watch)
  if (lease) ids.forEach((id, i) => act(() => { w.recv({ t: 'lease', robot: id, holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: i ? `L${i + 1}` : 'L1', since: null }); }));
  expect(rt.get('r7').lease).toBe(lease ? 'L1' : null);
  const boom = () => { act(() => { crash.on = true; crash.subs.forEach((f) => f()); }); };
  const done = () => { rt.disconnect(); err.mockRestore(); vi.useRealTimers(); crash.on = false; };
  return { rt, w, reload, httpStop, ch, FakeWS, RELEASE_MS, LEAVE_NOTE_MS, LEASE_EXPIRES_TEXT, boom, done,
    stopBtn: () => box!.querySelector<HTMLButtonElement>('button[data-held-stop]'), leaveBtn: () => box!.querySelector<HTMLButtonElement>('button[data-held-leave]')! };
}

it('[Codex P1] 조종 화면이 붙은 뒤 깨지면 정리(hidden · 조종권 지움)가 돌아도 DEFER 가 지나도록 새로 고침 0 · STOP 은 r7 로', async () => {
  const t = await crashMountedDrive();
  try {
    t.boom();
    expect(t.w.sent.some((m) => m.t === 'hidden' && m.robot === 'r7')).toBe(true);   // 실제 정리 길을 거침
    expect(t.rt.get('r7').lease).toBeNull();
    await act(async () => { vi.advanceTimersByTime(t.ch.DEFER_MS * 5); });
    expect(t.reload).not.toHaveBeenCalled();
    act(() => { t.stopBtn()!.click(); });
    expect(t.w.sent.filter((m) => m.t === 'stop' && m.robot === 'r7')).toHaveLength(1);
  } finally { t.done(); }
});

it('[Codex P2 반납] 정리가 hidden 만 보내고 조종권을 지웠어도 나가기는 잡아 둔 조종권으로 반납을 보내고 답 뒤에만 새로 고침', async () => {
  const t = await crashMountedDrive();
  try {
    t.w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    t.boom();
    await act(async () => { t.leaveBtn().click(); });
    const rel = t.w.sent.filter((m) => m.t === 'lease.release' && m.robot === 'r7');
    expect(rel).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(t.RELEASE_MS - 500); });
    expect(t.reload).not.toHaveBeenCalled();
    act(() => { t.w.recv({ t: 'reply', id: rel[0].id, ok: true }); });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex P2 다시 이음] 깨진 화면 중 소켓이 끊겼다 다시 이어져도 조종권을 쥔 연결이 아니면 15 초 줄 · LEAVE_NOTE_MS 뒤 새로 고침', async () => {
  const t = await crashMountedDrive();
  try {
    t.boom();
    act(() => { t.w.drop(1006); });
    for (let i = 0; i < 40 && t.FakeWS.last === t.w; i++) await act(async () => { vi.advanceTimersByTime(500); });
    const w2 = t.FakeWS.last; expect(w2).not.toBe(t.w);
    act(() => { w2.open(); });
    await act(async () => { t.leaveBtn().click(); });
    expect(box!.querySelector('[data-held-note]')?.textContent).toBe(t.LEASE_EXPIRES_TEXT);
    await act(async () => { vi.advanceTimersByTime(t.LEAVE_NOTE_MS - 50); });
    expect(t.reload).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex P2 STOP 글] 서버가 받았으나 로봇에 못 넣음(delivered:false)은 「접수」 와 다른 글 · 새 잠금 보고로 「로봇 정지 확인」 으로 바뀜 (로봇 탭 stopLine 과 같은 글)', async () => {
  const t = await crashMountedDrive();
  const { stopLine } = await import('../rt');
  try {
    t.boom();
    t.w.auto = (m) => (m.t === 'stop' ? { ok: true, delivered: false } as never : { ok: true });
    act(() => { t.stopBtn()!.click(); }); await flush();
    const said = () => box!.querySelector('[data-held-stop-line="r7"] [data-stop-text]')?.textContent ?? '';   // 로봇마다 줄(Codex r2 P1)
    expect(said()).not.toContain('접수');
    expect(said()).toBe(stopLine(t.rt.get('r7'))!.text);
    // 다음 STOP 은 받음 · 로봇이 새 세대 잠금 · 출력 0 · 속도 0 · stop_applied 를 알림
    t.w.auto = () => ({ ok: true });
    act(() => { t.stopBtn()!.click(); }); await flush();
    expect(said()).toContain('정지 요청 접수');
    const g = (t.rt.get('r7').stop?.g0 ?? 0) + 1;
    act(() => { t.w.recv({ t: 'state', robot: 'r7', connection: 'ONLINE', latched: true, stop_gen: g, stop_applied: true, applied: [0, 0, 0], speed: 0 }); });
    await flush();
    expect(said()).toBe('로봇 정지 확인 · 잠금·출력 0·수평 속도 0');
  } finally { t.done(); }
});

it('[reviewer Xi] 조종 화면만 열고 조종권이 없던 로봇이 깨지고 소켓이 죽으면 15 초 줄 없이 바로 새로 고침', async () => {
  const t = await crashMountedDrive({ lease: false });
  try {
    t.boom();
    act(() => { t.w.drop(1006); });
    await act(async () => { t.leaveBtn().click(); });
    await flush();
    expect(box!.querySelector('[data-held-note]')).toBeNull();
    expect(t.reload).toHaveBeenCalledTimes(1);   // LEAVE_NOTE_MS 를 기다리지 않음
  } finally { t.done(); }
});

it('[reviewer Xe] 화면 정리가 이미 반납을 보내 확인(released 증가)을 받았으면 나가기는 release 를 다시 보내지 않고 바로 새로 고침', async () => {
  const t = await crashMountedDrive({ releaseOnUnmount: true });
  try {
    t.boom();
    const rel = () => t.w.sent.filter((m) => m.t === 'lease.release' && m.robot === 'r7');
    expect(rel()).toHaveLength(1);   // 정리가 보낸 반납(가짜 서버가 바로 ok)
    expect(t.rt.get('r7').releasing).toBeNull();
    await act(async () => { t.leaveBtn().click(); });
    await flush();
    expect(rel()).toHaveLength(1);
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

// Codex 2 차(ccfe6372 · P1 하나 · P2 셋): 안내 화면 STOP 결과 · 반납 불확실 · 회수 · 보낸 것만 쓰는 글
const OTHER = 'abcdef0123456789';
const SUMS = [{ id: 'r7', name: '정찰 7호', connection: 'ONLINE', status: 'IDLE' }, { id: OTHER, name: '', connection: 'ONLINE', status: 'IDLE' }];
const heldLine = (id: string) => box!.querySelector(`[data-held-stop-line="${id}"]`);

it('[Codex r2 P1] 두 로봇이 깨진 채 STOP: 결과 줄마다 그 로봇 이름 · 하나만 확인되면 그 로봇에만 확인 · 이름 없으면 id 앞 8 자', async () => {
  const t = await crashMountedDrive({ ids: ['r7', OTHER], summaries: SUMS });
  try {
    t.boom();
    act(() => { t.stopBtn()!.click(); }); await flush();
    expect(t.w.sent.filter((m) => m.t === 'stop').map((m) => m.robot).sort()).toEqual(['r7', OTHER].sort());
    const g = (t.rt.get('r7').stop?.g0 ?? 0) + 1;
    act(() => { t.w.recv({ t: 'state', robot: 'r7', connection: 'ONLINE', latched: true, stop_gen: g, stop_applied: true, applied: [0, 0, 0], speed: 0 }); });
    await flush();
    expect(heldLine('r7')?.querySelector('[data-robot-name]')?.textContent).toBe('정찰 7호');
    expect(heldLine('r7')?.querySelector('[data-stop-text]')?.textContent).toBe('로봇 정지 확인 · 잠금·출력 0·수평 속도 0');
    expect(heldLine(OTHER)?.querySelector('[data-robot-name]')?.textContent).toBe('abcdef01');
    expect(heldLine(OTHER)?.querySelector('[data-stop-text]')?.textContent).toContain('정지 요청 접수');
    expect(heldLine(OTHER)?.textContent).not.toContain('정지 확인 ·');
  } finally { t.done(); }
});

it('[Codex r2 P2 보낸 것만] 안내 화면 STOP 이 답을 기다리는 동안 「입력 0 보냄」 을 쓰지 않음 · 요청만', async () => {
  const t = await crashMountedDrive();
  const { HELD_STOP_SENDING } = await import('../rt');
  try {
    t.boom();
    t.w.auto = (m) => (m.t === 'stop' ? undefined : { ok: true });   // STOP 에 아직 답 없음
    act(() => { t.stopBtn()!.click(); }); await flush();
    expect(t.rt.get('r7').stop?.phase).toBe('sending');
    const said = heldLine('r7')?.querySelector('[data-stop-text]')?.textContent ?? '';
    expect(said).toBe(HELD_STOP_SENDING);
    expect(said).not.toContain('입력 0');
    expect(box!.querySelector('[data-held-stop-state]')?.textContent ?? '').not.toContain('입력 0');
  } finally { t.done(); }
});

it('[Codex r2 P2 끊김 먼저] 소켓이 끊긴 뒤 앱이 깨지면(조종권은 화면에서 지워짐) 나가기는 15 초 줄 · LEAVE_NOTE_MS 전 새로 고침 0', async () => {
  const t = await crashMountedDrive();
  try {
    act(() => { t.w.drop(1006); });
    expect(t.rt.get('r7').lease).toBeNull();
    t.boom();
    await act(async () => { t.leaveBtn().click(); });
    expect(box!.querySelector('[data-held-note]')?.textContent).toBe(t.LEASE_EXPIRES_TEXT);
    await act(async () => { vi.advanceTimersByTime(t.LEAVE_NOTE_MS - 50); });
    expect(t.reload).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex r2 P2 끊김 먼저 · 만료] 끊긴 지 LEASE_HOLD_MS 가 지난 뒤 깨지면 서버가 이미 풀었으니 15 초 줄 없이 바로 새로 고침', async () => {
  const t = await crashMountedDrive();
  const { LEASE_HOLD_MS } = await import('../rt');
  try {
    act(() => { t.w.drop(1006); });
    await act(async () => { vi.advanceTimersByTime(LEASE_HOLD_MS + 100); });
    t.boom();
    await act(async () => { t.leaveBtn().click(); }); await flush();
    expect(box!.querySelector('[data-held-note]')).toBeNull();
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex r2 P2 옛 반납] 반납 확인 전에 소켓이 바뀌고 깨지면 새 소켓으로 반납을 다시 보내지 않음(LEASE_MISMATCH 는 옛 연결을 말하지 않음) · 15 초 줄', async () => {
  const t = await crashMountedDrive();
  const { fail } = await import('./fakeWs');
  try {
    t.w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    act(() => { t.rt.release('r7'); });
    expect(t.rt.get('r7').releasing).not.toBeNull();
    act(() => { t.w.drop(1006); });
    for (let i = 0; i < 40 && t.FakeWS.last === t.w; i++) await act(async () => { vi.advanceTimersByTime(500); });
    const w2 = t.FakeWS.last; expect(w2).not.toBe(t.w);
    w2.auto = (m) => (m.t === 'lease.release' ? fail('LEASE_MISMATCH') as never : { ok: true });
    act(() => { w2.open(); });
    t.boom();
    await act(async () => { t.leaveBtn().click(); });
    expect(w2.sent.filter((m) => m.t === 'lease.release')).toHaveLength(0);
    expect(box!.querySelector('[data-held-note]')?.textContent).toBe(t.LEASE_EXPIRES_TEXT);
    await act(async () => { vi.advanceTimersByTime(t.LEAVE_NOTE_MS - 50); });
    expect(t.reload).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex r2 P2 회수] 안내 화면 중 구독 회수(subscription.revoked)는 잡아 둔 조종권을 풂: 나가기가 반납을 보내지 않고 바로 새로 고침', async () => {
  const t = await crashMountedDrive();
  try {
    t.w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });   // 권한 없는 반납은 답이 와도 거절 · 여기선 답 없음
    t.boom();
    act(() => { t.w.recv({ t: 'subscription.revoked', robot: 'r7', reason: 'ACCESS_REVOKED' }); });
    await act(async () => { t.leaveBtn().click(); }); await flush();
    expect(t.w.sent.filter((m) => m.t === 'lease.release')).toHaveLength(0);
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex r2 P2 새 조종권] 끊긴 뒤 새 소켓에서 새 조종권을 받고 깨지면 옛 연결 줄 없이 그 조종권을 반납하고 답 뒤 새로 고침', async () => {
  const t = await crashMountedDrive();
  try {
    act(() => { t.w.drop(1006); });
    for (let i = 0; i < 40 && t.FakeWS.last === t.w; i++) await act(async () => { vi.advanceTimersByTime(500); });
    const w2 = t.FakeWS.last; expect(w2).not.toBe(t.w);
    act(() => { w2.open(); });
    act(() => { w2.recv({ t: 'lease', robot: 'r7', holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'L9', since: null }); });
    t.boom();
    await act(async () => { t.leaveBtn().click(); }); await flush();
    expect(w2.sent.filter((m) => m.t === 'lease.release' && m.robot === 'r7')).toHaveLength(1);
    expect(box!.querySelector('[data-held-note]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[reviewer 낮음 · 로그아웃] A 가 쥔 채 끊긴 뒤 로그아웃 · 다른 계정 B 로 다시 들어옴 → 옛 끊김 기록(lost)이 남지 않아 나가기는 B 의 조종권을 반납하고 15 초 줄 없이 바로 새로 고침', async () => {
  const t = await crashMountedDrive();
  try {
    act(() => { t.w.drop(1006); });   // A 연결 끊김 = r7 끊김 기록(15 초 창)
    act(() => { t.rt.disconnect(); });   // 로그아웃
    act(() => { t.rt.connect(['r7', 'r3']); });   // 다른 계정 B 로 다시 들어옴(창 안)
    const w3 = t.FakeWS.last; expect(w3).not.toBe(t.w);
    w3.auto = () => ({ ok: true });
    act(() => { w3.open(); });
    const off = t.rt.watch('r7'), off3 = t.rt.watch('r3');   // B 는 r3 조종 화면 · r7 은 보기만(서버는 아직 A 의 조종권을 쥠 · B 에게는 lease_id 없음)
    act(() => { w3.recv({ t: 'lease', robot: 'r7', holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: null, since: null }); });
    act(() => { w3.recv({ t: 'lease', robot: 'r3', holder: { holder_type: 'USER', user: { id: 'u2', display_name: '나' } }, lease_id: 'L5', since: null }); });   // B 가 쥔 조종권
    t.boom();
    await act(async () => { t.leaveBtn().click(); }); await flush();
    expect(w3.sent.filter((m) => m.t === 'lease.release').map((m) => m.robot)).toEqual(['r3']);
    expect(box!.querySelector('[data-held-note]')).toBeNull();   // A 의 15 초 줄이 B 에게 남지 않음
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);
    off(); off3();
  } finally { t.done(); }
});

// Codex 68efd6ee (P2 둘 · P3): 끊김 기록이 다른 로봇의 반납을 막지 않음 · 끊긴 때는 처음 한 번 · 빈 조종권 보고면 지움
it('[Codex 68efd6ee P2 다른 로봇] A 는 옛 연결에서 끊김 · B 는 새 소켓에서 새 조종권 → 나가기는 15 초 줄과 함께 B 를 반납하고 답 뒤 새로 고침', async () => {
  const t = await crashMountedDrive({ ids: ['r7', OTHER], summaries: SUMS });
  try {
    act(() => { t.w.drop(1006); });
    for (let i = 0; i < 40 && t.FakeWS.last === t.w; i++) await act(async () => { vi.advanceTimersByTime(500); });
    const w2 = t.FakeWS.last; expect(w2).not.toBe(t.w);
    w2.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    act(() => { w2.open(); });
    act(() => { w2.recv({ t: 'lease', robot: OTHER, holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'L9', since: null }); });
    t.boom();
    await act(async () => { t.leaveBtn().click(); });
    const rel = w2.sent.filter((m) => m.t === 'lease.release');
    expect(rel.map((m) => m.robot)).toEqual([OTHER]);   // 새 소켓의 B 만 · 옛 연결 A 는 보내지 않음
    expect(box!.querySelector('[data-held-note]')?.textContent).toBe(t.LEASE_EXPIRES_TEXT);
    await act(async () => { vi.advanceTimersByTime(t.LEAVE_NOTE_MS + 200); });
    expect(t.reload).not.toHaveBeenCalled();   // B 반납 답 전
    act(() => { w2.recv({ t: 'reply', id: rel[0].id, ok: true }); });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex 68efd6ee P2 처음 끊김] 반납 확인 전 끊긴 뒤 다시 잇기가 계속 실패해도 끊긴 때는 처음 한 번 · LEASE_HOLD_MS 뒤에는 15 초 줄 없음', async () => {
  const t = await crashMountedDrive();
  const { LEASE_HOLD_MS } = await import('../rt');
  try {
    t.w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    act(() => { t.rt.release('r7'); });
    act(() => { t.w.drop(1006); });
    const t0 = performance.now();
    let drops = 0;
    while (performance.now() - t0 < LEASE_HOLD_MS + 1100) {
      await act(async () => { vi.advanceTimersByTime(250); });
      const x = t.FakeWS.last;
      if (x !== t.w && x.readyState === 0) { act(() => { x.drop(1006); }); drops++; }   // 다시 잇기 실패(열리기 전 닫힘)
    }
    expect(drops).toBeGreaterThanOrEqual(3);
    expect(t.rt.get('r7').releasing).not.toBeNull();
    t.boom();
    await act(async () => { t.leaveBtn().click(); });
    expect(box!.querySelector('[data-held-note]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);   // 창이 끝난 옛 반납을 기다리지 않고 실제로 새로 고침(Codex f65cbb7c P2)
    expect(t.rt.get('r7').releasing).toBeNull();
  } finally { t.done(); }
});

it('[Codex f65cbb7c P2] 쥔 채 깨진 뒤 끊기고 다시 잇기가 LEASE_HOLD_MS 넘게 실패 → 나가기는 옛 조종권 반납을 보내지 않고 줄을 보인 뒤 새로 고침', async () => {
  const t = await crashMountedDrive();
  const { LEASE_HOLD_MS } = await import('../rt');
  try {
    expect(t.rt.get('r7').lease).not.toBeNull();
    t.boom();   // 쥔 채 깨짐(잡아 둔 조종권)
    act(() => { t.w.drop(1006); });
    const t0 = performance.now();
    while (performance.now() - t0 < LEASE_HOLD_MS + 1100) {
      await act(async () => { vi.advanceTimersByTime(250); });
      const x = t.FakeWS.last;
      if (x !== t.w && x.readyState === 0) act(() => { x.drop(1006); });
    }
    await act(async () => { t.leaveBtn().click(); });
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.FakeWS.all.flatMap((x: { sent: { t: string }[] }) => x.sent).filter((m) => m.t === 'lease.release')).toEqual([]);   // 닫힌 소켓에 옛 반납을 보내지 않음
    await act(async () => { vi.advanceTimersByTime(t.LEAVE_NOTE_MS + 300); });   // 15 초 줄을 보인 뒤
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[reviewer O2] 끊긴 조종권 창(LEASE_HOLD_MS)이 끝난 뒤 새 연결에서 새 조종권을 받고 깨짐 → 나가기는 그 새 조종권 반납을 보냄', async () => {
  const t = await crashMountedDrive();
  const { LEASE_HOLD_MS } = await import('../rt');
  try {
    act(() => { t.w.drop(1006); });
    const t0 = performance.now();
    while (performance.now() - t0 < LEASE_HOLD_MS + 1100) {   // 다시 잇기가 창보다 오래 실패
      await act(async () => { vi.advanceTimersByTime(250); });
      const x = t.FakeWS.last;
      if (x !== t.w && x.readyState === 0) act(() => { x.drop(1006); });
    }
    for (let i = 0; i < 60 && t.FakeWS.last.readyState !== 0; i++) await act(async () => { vi.advanceTimersByTime(500); });   // 다음 다시 잇기는 열림
    const w2 = t.FakeWS.last; expect(w2).not.toBe(t.w); expect(w2.readyState).toBe(0);
    w2.auto = () => ({ ok: true });
    act(() => { w2.open(); });
    act(() => { w2.recv({ t: 'lease', robot: 'r7', holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'Lnew', since: null }); });   // 새 조종권
    expect(t.rt.get('r7').lease).toBe('Lnew');
    t.boom();
    await act(async () => { t.leaveBtn().click(); });
    expect(w2.sent.filter((m) => m.t === 'lease.release').map((m) => m.robot)).toEqual(['r7']);
  } finally { t.done(); }
});

it('[Codex f65cbb7c P3] A 는 15 초 줄 · B 반납 답이 없어 나가기가 멈춤 → A 조종권자 없음 · B 답 뒤 다시 누르면 옛 줄 없이 새로 고침', async () => {
  const t = await crashMountedDrive({ ids: ['r7', OTHER], summaries: SUMS });
  try {
    act(() => { t.w.drop(1006); });
    for (let i = 0; i < 40 && t.FakeWS.last === t.w; i++) await act(async () => { vi.advanceTimersByTime(500); });
    const w2 = t.FakeWS.last; expect(w2).not.toBe(t.w);
    w2.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    act(() => { w2.open(); });
    act(() => { w2.recv({ t: 'lease', robot: OTHER, holder: { holder_type: 'USER', user: { id: 'u1', display_name: '가' } }, lease_id: 'L9', since: null }); });
    t.boom();
    await act(async () => { t.leaveBtn().click(); });
    expect(box!.querySelector('[data-held-note]')?.textContent).toBe(t.LEASE_EXPIRES_TEXT);
    for (let i = 0; i < 20; i++) await act(async () => { vi.advanceTimersByTime(500); });
    expect(t.reload).not.toHaveBeenCalled();   // B 답 없음 = 나가기 멈춤
    act(() => { w2.recv({ t: 'lease', robot: 'r7', holder: null, lease_id: null, since: null }); });   // A 창 끝
    const rel = w2.sent.filter((m) => m.t === 'lease.release');
    act(() => { rel.forEach((m) => w2.recv({ t: 'reply', id: m.id, ok: true })); });
    await act(async () => { t.leaveBtn().click(); }); await flush();
    expect(box!.querySelector('[data-held-note]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

it('[Codex 68efd6ee P3 빈 조종권] 끊긴 뒤 새 소켓이 조종권자 없음(holder null)을 알리면 끊김 기록을 지움 · 나가기는 바로 새로 고침', async () => {
  const t = await crashMountedDrive();
  try {
    act(() => { t.w.drop(1006); });
    for (let i = 0; i < 40 && t.FakeWS.last === t.w; i++) await act(async () => { vi.advanceTimersByTime(500); });
    const w2 = t.FakeWS.last; act(() => { w2.open(); });
    act(() => { w2.recv({ t: 'lease', robot: 'r7', holder: null, lease_id: null, since: null }); });
    t.boom();
    await act(async () => { t.leaveBtn().click(); }); await flush();
    expect(box!.querySelector('[data-held-note]')).toBeNull();
    expect(t.reload).toHaveBeenCalledTimes(1);
  } finally { t.done(); }
});

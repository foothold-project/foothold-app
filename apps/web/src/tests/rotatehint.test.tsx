// W45 폰 세로 덮개(screens/rotatehint): 폰 세로에만 「가로로 돌려 주세요」 · 가로 · PC 에는 없음 · 영어판 한글 0 · 조종 중 세로에도 기존 정지 단추는 덮개 밖(머리줄)에 그대로 · 누르면 정지(mai 10:23)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { setLang, syncLang } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {}, stop: (() => void) | null = null;
const PARK = { id: 'u-park', name: '박OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let sm: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  sm = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); sm.mockRestore(); simTune(null); root = null; box?.remove(); stop?.(); stop = null; act(() => setLang('ko')); vi.useRealTimers(); });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function mount(user: string, robots: Robot[], hash: string, phone: boolean, portrait: boolean, lang: 'ko' | 'en' = 'ko') {
  window.matchMedia = ((q: string) => ({ matches: (phone && /max-width|pointer: coarse|hover: none/.test(q)) || (portrait && q === '(orientation: portrait)'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  stop = syncLang(box); act(() => setLang(lang));
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const robots = () => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
async function drive() {
  serve('r7'); tick(500);
  const b = [...box.querySelectorAll<HTMLElement>('button')].find((x) => /^조종 시작$|^조종$|^Start driving$|^Drive$/.test(x.textContent!.trim()));
  expect(b).toBeTruthy(); act(() => b!.click());
  act(() => push('r7', { latched: false })); tick(500);
}

describe('W45 폰 세로 덮개', () => {
  it('폰 세로: 덮개 한 줄 · 아이콘은 SVG · 폰 틀 바로 아래', () => {
    mount('u-park', robots(), '#/drive', true, true); serve('r7'); tick(300);
    const h = $('[data-rotate-hint]');
    expect(h).toBeTruthy();
    expect(h!.textContent).toBe('가로로 돌려 주세요');
    expect(h!.querySelector('svg')).toBeTruthy();
    expect(h!.parentElement!.matches('.fh.phone[data-layout="phone"]')).toBe(true);
  });
  it('폰 가로: 덮개 없음', () => {
    mount('u-park', robots(), '#/drive', true, false); serve('r7'); tick(300);
    expect($('.fh.phone')).toBeTruthy();
    expect($('[data-rotate-hint]')).toBeNull();
  });
  it('PC 경로(세로로 긴 창이어도): 덮개 없음', () => {
    mount('u-park', robots(), '#/control', false, true); serve('r7'); tick(300);
    expect($('[data-layout="pc"]')).toBeTruthy();
    expect($('[data-rotate-hint]')).toBeNull();
  });
  it('영어판: Turn your phone sideways · 덮개 안 한글 0', async () => {
    mount('u-park', robots(), '#/drive', true, true, 'en'); serve('r7'); tick(300);
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    const h = $('[data-rotate-hint]')!;
    expect(h.textContent).toBe('Turn your phone sideways');
    expect(/[가-힣]/.test(h.textContent! + (h.getAttribute('aria-label') ?? ''))).toBe(false);
  });
  it('조종 중 세로: 덮개 있음 · 기존 정지 단추는 덮개 밖 머리줄에 · 누르면 정지 요청 · 정지 잠금 뒤에도 그대로', async () => {
    mount('u-park', robots(), '#/drive/r7', true, true); await drive();
    expect($('[data-rotate-hint]')).toBeTruthy();
    const s = $('.fh-head[data-u1] .fh-stop')!;
    expect(s).toBeTruthy();
    expect(s.closest('[data-rotate-hint]')).toBeNull();
    expect(s.closest('.fh-head')!.parentElement).toBe($('[data-rotate-hint]')!.parentElement);   // 같은 층의 형제 = rotatehint.css 가 머리줄을 덮개 위로
    const n = w.sent.filter((m) => m.t === 'stop').length;
    act(() => { s.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); });
    expect(w.sent.filter((m) => m.t === 'stop').length).toBe(n + 1);
    tick(300);
    expect($('.fh-head[data-u1] .fh-stop')).toBeTruthy();
    expect($('[data-rotate-hint]')).toBeTruthy();
  });
});

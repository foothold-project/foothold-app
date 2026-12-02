// W178 깊이 칸 = Depth Anything V2 결 그림 + 거리 숫자는 D435i (팀장 승인 시안 16 · proposal-1130 index.html:394-411).
// 화면마다(PC 로봇 탭 · 폰 조종) depth_v2 판이 오면 V2 그림 + 그 자리 거리 숫자, 없으면 지금 규칙 그대로 흐린 그림(FeedNone) · 글 없음.
// 서버 V2 꺼짐 = depth_v2 보기 창 4404 닫힘(app-lx 50338827): 조용히 예전 깊이 칸 · 다시 열기 없음 · 「코드 4404」 글 없음.
// 0 m 로 보이는 점(반올림 0)은 가짜 숫자라 그리지 않는다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { DEPTH_V2_CH, DEPTH_V2_META, NO_SIGNAL, RETRY_MS } from '../drivemedia';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARK = { id: 'u-park', name: '박OO' };
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settings: { mockRestore(): void };
beforeEach(() => { PHONE_HOME.on = true; settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never); });
afterEach(() => { vi.useRealTimers(); act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true; localStorage.clear(); });

function mount(hash: string, robots: Robot[], phone: boolean) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')!} robots={robots} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });

const base = { version: 'media/1', robot: 'r7', epoch: 1, episode_id: null, mime: 'image/jpeg', t: 'media.video' };
const v2 = (seq: number, pts: unknown = [{ u: 0.5, v: 0.5, m: 1.8 }]) => ({ ...base, channel: DEPTH_V2_CH, seq, jpeg: 'V2', [DEPTH_V2_META.points]: pts });
const old = (seq: number) => ({ ...base, channel: 'depth', seq, source: 'go2_depth', jpeg: 'OLD', depth_min_m: 0.2, depth_max_m: 5 });
const socks = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/robots/r7/drive-media/${ch}`));
const live = (ch: string) => socks(ch).filter((x) => x.readyState !== 3).pop();
const ptText = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[data-sd-depth-pt]')].map((p) => p.textContent);
const noCodeWords = (el: HTMLElement) => { for (const t of ['4404', '서버가 영상 연결을 닫았습니다', NO_SIGNAL.depth, '깊이 카메라 영상이 아직 오지 않습니다']) expect(el.textContent ?? '', t).not.toContain(t); };

const REAL = () => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
function pcDepth() {
  mount('#/fleet', REAL(), false);
  push('r7');
  click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-7')!);
  click($('[data-view="depth"]')!);
  return () => $('[data-u4-big="depth"]')!;
}

describe('W178 PC 로봇 탭 깊이 칸', () => {
  it('depth_v2 판이 오면 V2 그림 + 그 자리 「1.8 m」 · 범례 · 옛 「앞 N m」 없음', () => {
    const big = pcDepth();
    const n = live(DEPTH_V2_CH)!;
    expect(n).toBeTruthy();
    act(() => { n.open(); n.recv(v2(1)); });
    expect(big().querySelector('[data-depth-mode="v2"]')).not.toBeNull();
    expect(big().querySelector('img[data-sd-depth]')!.getAttribute('src')).toBe('data:image/jpeg;base64,V2');
    expect(ptText(big())).toEqual(['1.8 m']);
    expect(big().querySelector('[data-sd-depth-legend]')).toBeNull();
    expect(big().querySelector('[data-sd-depth-near]')).toBeNull();
    expect(big().querySelector('[data-feed-none]')).toBeNull();
  });

  it('거리 점이 없는 판 · 0 m 로 보일 점은 숫자 없음(가짜 「0 m」 금지)', () => {
    const big = pcDepth();
    const n = live(DEPTH_V2_CH)!;
    act(() => { n.open(); n.recv(v2(1, [])); });
    expect(big().querySelector('[data-depth-mode="v2"]')).not.toBeNull();
    expect(ptText(big())).toEqual([]);
    act(() => { n.recv(v2(2, [{ u: 0.5, v: 0.5, m: 0.02 }, { u: 0.2, v: 0.4, m: 0.06 }])); });
    expect(ptText(big())).toEqual(['0.1 m']);
    expect(big().textContent).not.toContain('0 m');
  });

  it('서버 V2 꺼짐(4404): 조용히 예전 깊이 · depth_v2 다시 열지 않음 · 글 · 호버 글 없음', () => {
    const big = pcDepth();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const n = live(DEPTH_V2_CH)!, before = socks(DEPTH_V2_CH).length;
    act(() => { n.drop(4404); });
    act(() => { vi.advanceTimersByTime(RETRY_MS * 5); });
    expect(socks(DEPTH_V2_CH).length).toBe(before);   // 다시 열기 폭주 없음
    // 예전 깊이도 아직 없음 = 흐린 그림(FeedNone) · 글 없음 · title 없음
    const none = big().querySelector<HTMLElement>('[data-feed-none="depth"]')!;
    expect(none).not.toBeNull();
    expect(none.textContent).toBe('');
    expect(big().querySelector('[title]')).toBeNull();
    noCodeWords(big());
    // 예전 깊이 판이 오면 예전 깊이 칸(V2 아님 · 점 없음)
    const o = live('depth')!;
    act(() => { o.open(); o.recv(old(1)); });
    expect(big().querySelector('img[data-sd-depth]')!.getAttribute('src')).toBe('data:image/jpeg;base64,OLD');
    expect(big().querySelector('[data-depth-mode="v2"]')).toBeNull();
    expect(ptText(big())).toEqual([]);
    noCodeWords(big());
  });

  it('현장 3D 가 없는 시뮬 로봇은 depth_v2 를 열지 않는다(실기 길 useDepthFeed 는 실기만 · 시뮬 V2 는 simsense 가 현장 3D 렌더가 있을 때만)', () => {
    mount('#/fleet', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, online: true } : r)), false);
    push('r7');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    click($('[data-view="depth"]')!);
    expect(socks(DEPTH_V2_CH).length).toBe(0);
  });
});

describe('W178 폰 조종 깊이 보기', () => {
  async function phoneDepth() {
    PHONE_HOME.on = false;
    mount('#/drive/r7', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true);
    push('r7', { latched: false }); await flush();
    click([...box.querySelectorAll('button')].find((b) => b.textContent === '조종')!); await flush();
    click($('details.fh-more > summary')!);
    click($('[data-menu-depth]')!); await flush();
  }
  it('depth_v2 판이 오면 V2 그림 + 「1.8 m」', async () => {
    await phoneDepth();
    const n = live(DEPTH_V2_CH)!;
    expect(n).toBeTruthy();
    act(() => { n.open(); n.recv(v2(1)); });
    const wrap = $('[data-depth-mode="v2"]')!;
    expect(wrap).not.toBeNull();
    expect(ptText(wrap)).toEqual(['1.8 m']);
  });
  it('4404 면 예전 깊이 칸 · 다시 열지 않음 · 글 없음', async () => {
    await phoneDepth();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const before = socks(DEPTH_V2_CH).length;
    act(() => { live(DEPTH_V2_CH)!.drop(4404); });
    act(() => { vi.advanceTimersByTime(RETRY_MS * 5); });
    expect(socks(DEPTH_V2_CH).length).toBe(before);
    expect($('[data-feed-none="depth"]')).not.toBeNull();
    noCodeWords(box);
  });
});

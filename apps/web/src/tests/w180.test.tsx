// W180 (팀장 승인 반영 · APPROVALS-1128-1201 13 줄 · APPROVED-SIAN-1201 2 · 3 · 15 줄):
// 1) 알림은 폰 알림처럼 화면 위 밖에서 내려와 덮고, 사라질 때 위로 올라감(PC 작은 섬 · 로봇 탭 섬 · 폰 가로 띠). 움직임 줄이기면 움직임 없이 나타남 · 사라짐
// 2) 조종 끝내기 창 = 제목 아래 「가스 점검 · 2 / 4 밸브 B-12 에서 멈춤」 꼴 임무 진행 줄 + 칸 나뉜 막대(시안 s5_end_choose). 값은 서버 임무 상태, 없으면 줄 · 막대 없음
// 3) 로봇 탭 라이다 3D 는 「뒤 2 m」(RearBack) 따로 없음(시점은 앞 / 뒤 한 단추). 다른 화면(LidarMap 기본)은 그대로
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import css from '../proto/frame.pv.css?raw';
import framecss from '../frame.css?raw';
import u4css from '../screens/u4/u4.css?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';
import islesrc from '../screens/u4/island.tsx?raw';
import { TOAST_LEAVE_MS, TOAST_MS, Toasts, isleDrop, isleLift } from '../proto/toasts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { setBatteryLevels } from '../fake';
import { simTune } from '../phone';
import { resetHandover } from '../screens/u4/handover';
import { endProgress } from '../screens/u4/robotu4';
import { LidarMap } from '../lidarmap';
import type { DriveFeed } from '../drivemedia';

vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    setPixelRatio() {} dispose() {} setSize() {} forceContextLoss() {} render() {}
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, reduce = false;
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const media = () => { window.matchMedia = ((q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia; };
const rule = (src: string, sel: string) => src.split('\n').find((l) => l.startsWith(sel + '{')) ?? '';

/** jsdom 엔 Element.animate 가 없다: 부른 것을 적고 finish 를 손으로 부름 */
type Anim = { el: Element; k: Keyframe[]; o: KeyframeAnimationOptions; onfinish: (() => void) | null; oncancel: (() => void) | null };
let anims: Anim[] = [];
const fakeAnimate = () => {
  anims = [];
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: Element, k: Keyframe[], o: KeyframeAnimationOptions) { const a: Anim = { el: this, k, o, onfinish: null, oncancel: null }; anims.push(a); return a; };
};
const noAnimate = () => { delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate; };
const ty = (k: Keyframe) => Number(/translateY\((-?[\d.]+)px\)/.exec(String(k.transform))?.[1] ?? NaN);

beforeEach(() => { reduce = false; media(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); box = document.createElement('div'); document.body.append(box); });
afterEach(() => { act(() => root?.unmount()); root = null; box.remove(); document.body.innerHTML = ''; noAnimate(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('1) 알림은 위에서 내려와 덮고 · 위로 사라짐', () => {
  const draw = (items: ReactNode[], pc = true) => act(() => { if (!root) root = createRoot(box); root.render(<Toasts pc={pc}>{items}</Toasts>); });
  const note = (i: number) => <span key={`n${i}`} data-tone="info">안내 {i}</span>;
  const held = <span key="h" data-tone="warn" data-persist>▲ Go2-1 연결 끊김.</span>;
  const isle = () => $('[data-band] > .isle');

  it('PC 작은 섬 CSS: 들어올 때 = 자기 높이 넘게 위(화면 밖)에서 내려옴 · 나갈 때 = 섬째 위로 올라감 · 움직임 줄이기면 둘 다 없음', () => {
    expect(rule(css, '.proto>.fh.ap-top>.fh-band>.isle')).toContain('animation:ap-isle-in');
    expect(css).toMatch(/@keyframes ap-isle-in\{from\{[^}]*transform:translateY\(calc\(-100% - \d+px\)\)/);
    expect(rule(css, '.proto>.fh.ap-top>.fh-band>.isle[data-leave]')).toContain('animation:ap-isle-up');
    expect(css).toMatch(/@keyframes ap-isle-up\{to\{[^}]*transform:translateY\(calc\(-100% - \d+px\)\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\n {2}\.proto>\.fh\.ap-top>\.fh-band>\.isle\[data-leave\]\{\n {4}animation:none;/);
  });

  it('PC: 알림 한 장이면 섬째 위로(data-leave 가 섬에) · 남는 경고가 있으면 그 줄만', () => {
    draw([note(1)]);
    expect(isle()!.hasAttribute('data-leave')).toBe(false);
    tick(TOAST_MS);
    expect(isle()!.hasAttribute('data-leave')).toBe(true);
    tick(TOAST_LEAVE_MS);
    expect(isle()).toBeNull();
    draw([held, note(2)]);
    tick(TOAST_MS);
    expect(isle()!.hasAttribute('data-leave')).toBe(false);
    expect($('[data-band] .irow[data-leave]')!.textContent).toContain('안내 2');
  });

  it('PC 움직임 줄이기: 올라가는 움직임 없이 바로 사라짐', () => {
    reduce = true; media();
    draw([note(1)]);
    tick(TOAST_MS);
    expect(isle()).toBeNull();
  });

  it('폰 가로 띠 CSS: 비어 있지 않으면 위 밖에서 내려옴(translate · 자리 잡는 transform 과 겹치지 않음) · 움직임 줄이기면 없음', () => {
    expect(rule(framecss, '.fh.phone .fh-band:not(:empty)')).toContain('animation:fh-band-drop');
    expect(framecss).toMatch(/@keyframes fh-band-drop\{from\{[^}]*translate:0 calc\(-100% - \d+px\)/);
    expect(framecss).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\.fh\.phone \.fh-band:not\(:empty\)\{animation:none\}\}/);
  });

  it('폰 가로 띠: 알림이 빠지면 마지막 그림이 위로 올라가 사라짐(읽지 않음 · 누르지 않음) · 움직임 줄이기면 그림 없음', () => {
    fakeAnimate();
    draw([note(1)], false);
    draw([], false);
    const g = box.querySelector<HTMLElement>('[data-band-ghost]')!;
    expect(g).not.toBeNull();
    expect(g.textContent).toBe('안내 1');
    expect(g.getAttribute('aria-hidden')).toBe('true'); expect(g.hasAttribute('inert')).toBe(true);
    expect(g.hasAttribute('role')).toBe(false); expect(g.hasAttribute('data-band')).toBe(false);
    const a = anims.find((x) => x.el === g)!;
    expect(ty(a.k[a.k.length - 1])).toBeLessThan(0);
    act(() => a.onfinish!());
    expect(box.querySelector('[data-band-ghost]')).toBeNull();
    reduce = true; media();
    draw([note(2)], false); draw([], false);
    expect(box.querySelector('[data-band-ghost]')).toBeNull();
  });

  it('섬 움직임 부품: 내려옴 = 칸 위 밖(자기 위치 + 높이)에서 제자리로 · 올라감 = 그림을 같은 자리에 두고 위로 뺀 뒤 지움', () => {
    fakeAnimate();
    const host = document.createElement('div'), el = document.createElement('div'); host.append(el); box.append(host);
    Object.defineProperty(el, 'offsetTop', { configurable: true, get: () => 182 });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => 60 });
    isleDrop(el);
    const d = anims[0];
    expect(d.el).toBe(el);
    expect(ty(d.k[0])).toBeLessThanOrEqual(-(182 + 60));
    expect(d.k[d.k.length - 1].transform).toBe('none');
    const g = el.cloneNode(true) as HTMLElement; g.setAttribute('role', 'status'); g.id = 'x';
    Object.defineProperty(g, 'offsetTop', { configurable: true, get: () => 182 });
    Object.defineProperty(g, 'offsetHeight', { configurable: true, get: () => 60 });
    isleLift(g, host, el.nextSibling);
    expect(host.lastElementChild).toBe(g);
    expect(g.getAttribute('aria-hidden')).toBe('true'); expect(g.hasAttribute('role')).toBe(false); expect(g.id).toBe('');
    const u = anims[1];
    expect(ty(u.k[u.k.length - 1])).toBeLessThanOrEqual(-(182 + 60));
    act(() => u.onfinish!());
    expect(g.isConnected).toBe(false);
    reduce = true; media(); anims = [];
    isleDrop(el); isleLift(el.cloneNode(true) as HTMLElement, host, null);
    expect(anims).toHaveLength(0);
    expect(host.children).toHaveLength(1);
  });

  it('로봇 탭 섬: 나타남 = 위에서 내려옴(옛 제자리 부풀기 scale(.7) 없음) · 사라짐 = 마지막 그림이 위로', () => {
    expect(islesrc).toContain('isleDrop(el)');   // 섬 꼴 바뀜은 island.tsx 한 곳(팀장 12/03 04:35 섬 한 틀) · 로봇 탭 섬은 drop: true 로 부름
    expect(islesrc).toMatch(/isleLift\(/); expect(u4src).toContain('useIslandMorph(isleEl, isleKey, { on: true, drop: true, keep: `isle:${r.id}` })');
    expect(u4src).not.toContain("transform: 'scale(.7)'");
  });
});

describe('2) 조종 끝내기 창 임무 진행 줄 · 막대(시안 s5_end_choose)', () => {
  const PARK = { id: 'u-park', name: '박OO' };
  const LIST_RUN = { id: 'run1', status: 'PAUSED', scenario_name: '가스 점검', scenario_id: 's1', scenario_version: 1, progress: { done: 1, total: 4 } } as unknown as Robot['run'];
  const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
  const WPS = ['밸브 B-11', '밸브 B-12', '가스 센서 C-3', '출구'].map((name, i) => ({ name, x: i, y: 0, map_version_id: 'v1' }));
  let w: FakeWS, st: Record<string, ScreenState> = {};
  const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
  const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { stop_applied: true, field_gate: 'OPEN' } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
  const run = (step: number, done: number, total: number) => ({ run: { run_id: 'run1', status: 'PAUSED', step, wait_reason: null, fail_code: null, progress: { done, total } } } as unknown as Partial<ScreenState>);
  async function ready(r: Partial<ScreenState>, list: Robot['run'] = LIST_RUN) {
    vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    vi.spyOn(api, 'plan').mockImplementation(() => Promise.resolve({ waypoints: WPS }) as never);
    location.hash = '#/fleet';
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ROBOTS.map((x) => (x.id === 'r7' ? { ...x, serverDrive: true, run: list } : x))} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      const id = m.robot as string;
      if (m.t === 'lease.take') { w.recv(lease(id, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: id, request_id: null, result: 'ACCEPTED' }); }
      if (m.t === 'unlock') push(id, { latched: false });
      if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(id, null));
    };
    act(() => { w.open(); push('r7'); });
    click($('[data-u4-drive]')!); tick(100);
    act(() => { push('r7', { latched: false }); }); tick(300);
    act(() => { push('r7', { ...r, latched: false }); }); tick(300);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    click($('[data-u4-drive="mine"]')!);
  }
  afterEach(() => { resetHandover(); setBatteryLevels(null); simTune(null); });

  it('제목 아래 「가스 점검 · 2 / 4 밸브 B-12 에서 멈춤」 · 막대 4 칸 중 2 칸 채움(지금 지점까지)', async () => {
    await ready(run(1, 1, 4));
    const ask = $('[data-u4-end-ask]')!;
    expect(ask.querySelector('[data-u4-end-line]')!.textContent).toBe('가스 점검 · 2 / 4 밸브 B-12 에서 멈춤');
    const segs = [...ask.querySelectorAll<HTMLElement>('[data-u4-end-bar] > i')];
    expect(segs).toHaveLength(4);
    expect(segs.map((s) => s.hasAttribute('data-on'))).toEqual([true, true, false, false]);
    expect(ask.querySelector('[data-u4-end-bar]')!.getAttribute('aria-hidden')).toBe('true');
    // 차례: 제목 줄 → 진행 줄 → 막대 → 고름 단추
    const kids = [...ask.children].map((x) => x.matches('[data-u4-end-line]') ? 'line' : x.matches('[data-u4-end-bar]') ? 'bar' : x.classList.contains('endopts') ? 'opts' : x.classList.contains('row') ? 'head' : 'x');
    expect(kids.slice(0, 4)).toEqual(['head', 'line', 'bar', 'opts']);
  });

  it('서버 진행 값이 없으면(총 0) 줄 · 막대 없음 · 빈 상태 글 없음', async () => {
    await ready(run(0, 0, 0), { ...LIST_RUN!, progress: { done: 0, total: 0 } } as Robot['run']);
    const ask = $('[data-u4-end-ask]')!;
    expect(ask).not.toBeNull();
    expect(ask.querySelector('[data-u4-end-line]')).toBeNull();
    expect(ask.querySelector('[data-u4-end-bar]')).toBeNull();
  });

  it('endProgress: 이름 모름 · 경로 모름이면 그 조각만 뺌 · 멈춤이 아니면 「에서 멈춤」 없음 · 값 없으면 null', () => {
    const snap = (status: string, step: number, done: number, total: number) => ({ status, step, progress: { done, total } }) as never;
    expect(endProgress(snap('PAUSED', 11, 11, 30), '가스 점검', null)).toEqual({ line: '가스 점검 · 12 / 30 에서 멈춤', n: 12, total: 30 });
    expect(endProgress(snap('PAUSED', 1, 1, 4), '임무 이름 받는 중', { wps: WPS } as never)!.line).toBe('2 / 4 밸브 B-12 에서 멈춤');
    expect(endProgress(snap('MOVING', 1, 1, 4), '가스 점검', { wps: WPS } as never)!.line).toBe('가스 점검 · 2 / 4 밸브 B-12');
    expect(endProgress(snap('PAUSED', 9, 9, 4), '가스 점검', null)!.n).toBe(4);
    expect(endProgress(snap('PAUSED', 0, 0, 0), '가스 점검', null)).toBeNull();
    expect(endProgress(null, '가스 점검', null)).toBeNull();
  });

  it('CSS: 진행 줄 = 창 설명 꼴 · 막대 칸 = 채움 초록 · 빈 칸 옅음(밝음 · 어둠 같은 창 유리)', () => {
    expect(rule(u4css, '.u4 .modal .endline')).toMatch(/font-size:13px/);
    expect(rule(u4css, '.u4 .modal .endbar')).toMatch(/display:flex/);
    expect(rule(u4css, '.u4 .modal .endbar>i[data-on]')).toMatch(/background:#00c389/);
  });
});

describe('3) 로봇 탭 라이다 3D 「뒤 2 m」 따로 없음', () => {
  const feed = (x: number, ver: number): DriveFeed => ({ state: 'live', why: '', at: 0, seq: ver, img: '', xyz: new Float32Array(9), n: 3, frame: 'odom', truncated: false, ver, range: null, pose: { x, y: 2, z: 0, yaw: 0 } } as DriveFeed);
  const show = (rear?: boolean) => {
    act(() => { root = createRoot(box); root.render(<LidarMap feed={feed(1, 1)} empty="" bare {...(rear === undefined ? {} : { rear })} />); });
    tick(5);
    act(() => { $('canvas')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true })); });
  };
  beforeEach(() => {
    vi.stubGlobal('WebGL2RenderingContext', class {});
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  it('rear={false}(로봇 탭): 시점을 옮겨도 「뒤 2 m」 단추 없음', () => {
    show(false);
    expect($('[data-lidar3d]')!.dataset.l3Moved).toBe('true');
    expect($('[data-u4-home3d]')).toBeNull();
    expect(box.textContent).not.toContain('뒤 2 m');
  });

  it('다른 화면(기본): 그대로 「뒤 2 m」', () => {
    show();
    expect($('[data-u4-home3d]')).not.toBeNull();
  });

  it('로봇 탭 Lidar 는 rear={false} 로 넘김', () => {
    expect(u4src).toMatch(/<LidarMap [^>]*rear=\{false\}/);
  });
});

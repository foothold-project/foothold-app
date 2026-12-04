// W186 · PC 화면 결함(격리 시뮬 흐름 FLOW-SIM-e7af954b)
// 1) 이미 정지 잠금인 로봇은 다른 로봇을 골라 화면을 떠나도 「세움 · 화면 벗어남」 을 다시 알리지 않음(섬 · 지도 머리줄)
// 2) 큰 조종 화면: 알림이 들어오면 키 안내 줄은 숨김(섬 한 줄 · 두 줄 꼴만)
// 3) 동작 결과: 「서버 접수」 줄은 결과가 올 때까지 남고, 결과가 없으면 시간 넘김 글 한 줄
// 4) 엎드림 뒤: 단추 둘 다 남고 글 · 그림은 단추 뜻대로(robotact 공용 규칙)
// 5) 일어서기 · 엎드리기 같은 키 없음(키 표 ACTS)
// 8) 배터리 주의 · 경고(서버 attention BATTERY_LOW/CRITICAL)가 정지 잠금에 가려지지 않고 배터리 칸에 보임
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { rt } from '../rt';
import { POSE_LOST, POSE_WAIT_MS } from '../serverdrive';
import { ACTS } from '../robotact';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function mount(hash: string, robots: Robot[] = ON) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={robots} />); });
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
function driveZoom() {
  click($('[data-u4-drive="take"]')!);
  act(() => { push('r7', { latched: false }); });
  tick(100);
}
const space = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

describe('W186 1 · 이미 정지 잠금인 로봇은 화면 떠남 세움을 다시 알리지 않음', () => {
  it('Space 잠금 → Esc → 다른 로봇: 섬 · 지도 머리줄에 「세움 · 화면 벗어남」 없음', async () => {
    mount('#/fleet'); serve('r7', 'r3');
    driveZoom();
    space(); tick(200); act(() => { push('r7'); }); tick(50);
    expect(rt.get('r7').state?.latched).toBe(true);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }); tick(50);
    click($('[data-robot-row="r3"]')!);
    await act(async () => { await Promise.resolve(); });
    tick(200);
    expect(rt.left().map((x) => x.robot)).not.toContain('r7');
    expect($('[data-hidden-stop]')).toBeNull();
    expect([...box.querySelectorAll('.isle')].map(text).join(' ')).not.toContain('세움 · 화면 벗어남');
    act(() => { location.hash = '#/map'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(200);
    expect($('[data-hidden-stop]')).toBeNull();
    expect([...box.querySelectorAll('.isle, [data-stop-band]')].map(text).join(' ')).not.toContain('세움 · 화면 벗어남');
  });
  it('잠기지 않은 채 조종하다 다른 로봇을 고르면 세움 줄은 그대로(안전 알림은 남김)', async () => {
    mount('#/fleet'); serve('r7', 'r3');
    driveZoom();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }); tick(50);
    click($('[data-robot-row="r3"]')!);
    await act(async () => { await Promise.resolve(); });
    tick(200);
    expect(text($('[data-hidden-stop="r7"]')) || [...box.querySelectorAll('.isle')].map(text).join(' ')).toContain('Go2-7 세움 · 화면 벗어남');
  });
});

describe('W186 2 · 큰 조종 화면 섬에 키 안내가 붙지 않음', () => {
  it('키 안내가 펼친 동안 알림이 오면 섬에는 알림 줄만(키 줄 .kin 없음)', () => {
    mount('#/fleet'); serve('r7');
    driveZoom();
    expect($('.right')!.hasAttribute('data-u4-zoom')).toBe(true);
    click($('[data-u4-act="Sit"]')!);
    const isle = $('.right[data-u4-zoom] [data-u4-keys][data-u4-island="alert"]')!;
    expect(isle).not.toBeNull();
    expect(isle.querySelector('.kin')).toBeNull();
    expect(text(isle)).toContain('서버 접수');
  });
});

describe('W186 3 · 동작 결과 한 줄', () => {
  it('서버 접수 줄은 2.8 초 뒤에도 남고 · 결과가 오면 결과 글 · 안 오면 시간 넘김 글', () => {
    mount('#/fleet'); serve('r7');
    driveZoom();
    click($('[data-u4-act="Sit"]')!);
    tick(2800);
    expect(text($('[data-u4-alert]'))).toContain('로봇의 결과를 기다리고 있습니다');
    tick(POSE_WAIT_MS - 2800 + 100);
    expect(text($('[data-u4-alert]'))).toContain(POSE_LOST);
    expect(text($('[data-u4-alert]'))).toContain('앉기');
  });
  it('결과(SUCCEEDED)가 오면 성공 한 줄', () => {
    mount('#/fleet'); serve('r7');
    driveZoom();
    click($('[data-u4-act="Hello"]')!);
    const id = w.of('action')[0].id as string;
    act(() => { push('r7', { action_result: { request_id: id, action: 'Hello', status: 'SUCCEEDED', code: 'SDK_ACCEPTED', sdk_code: null } } as unknown as Partial<ScreenState>); });
    expect(text($('[data-u4-alert]'))).toContain('악수');
    expect(text($('[data-u4-alert]'))).not.toContain('로봇의 결과를 기다리고 있습니다');
  });
});

describe('W186 4 · 5 · 자세 단추 공용 규칙 · 키 표', () => {
  it('PC 엎드림: 「엎드리기」 · 「일어서기」 둘 다 남고 글 · 그림은 단추 뜻대로 · 엎드리기는 회색(e7af954b W181 에서 이미 · 확인용)', () => {
    mount('#/fleet'); serve('r7');
    driveZoom();
    act(() => { push('r7', { posture: { state: 'LYING' } } as Partial<ScreenState>); });
    const up = $('[data-u4-act="StandUp"]')!, down = $('[data-u4-act="StandDown"]')!;
    expect(text(up)).toContain('일어서기'); expect(text(down)).toContain('엎드리기');
    const ic = (n: string) => { const d = document.createElement('div'); act(() => { createRoot(d).render(<svg>{ACTS.find(([a]) => a === n)![3]}</svg>); }); return d.querySelector('svg')!.innerHTML; };
    expect(up.querySelector('svg')!.innerHTML).toBe(ic('StandUp'));
    expect(down.querySelector('svg')!.innerHTML).toBe(ic('StandDown'));
    expect(down.getAttribute('aria-disabled')).toBe('true');
  });
  it('키 표: 일어서기 · 엎드리기 둘 다 L2+A(팀장 12/02 15:20 「일어서기 단추는 L2+A 인데 안 적혀 있다」)', () => {
    const key = (n: string) => ACTS.find(([a]) => a === n)![2];
    expect(key('StandDown')).toBe('L2+A');
    expect(key('StandUp')).toBe('L2+A');
  });
});

describe('W186 8 · 배터리 경고', () => {
  it('정지 잠금 + BATTERY_CRITICAL: 배터리 칸에 「배터리 매우 낮음」(정지 잠금에 가려지지 않음)', () => {
    const robots = ON.map((r) => (r.id === 'r7' ? { ...r, battery: 0, status: 'STOP_LATCHED' as const, attention: ['STOP_LATCHED', 'BATTERY_CRITICAL'] } : r));
    mount('#/fleet', robots); serve('r7');
    act(() => { push('r7', { latched: true, battery: { soc: 0 } } as unknown as Partial<ScreenState>); });
    act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });   // 머리줄 배터리 칸 없음(다듬기 10 · R13) → 같은 값은 큰 보기 카드 칸
    const cell = $('[data-zc="battery"]')!;
    expect(text(cell)).toContain('배터리 매우 낮음');
    expect(cell.getAttribute('data-tone')).toBe('bad');
  });
  it('BATTERY_LOW: 「배터리 낮음」 · 주의 색', () => {
    const robots = ON.map((r) => (r.id === 'r7' ? { ...r, battery: 15, attention: ['BATTERY_LOW'] } : r));
    mount('#/fleet', robots); serve('r7');
    act(() => { push('r7', { battery: { soc: 15 } } as unknown as Partial<ScreenState>); });
    act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });   // 머리줄 배터리 칸 없음(다듬기 10 · R13) → 같은 값은 큰 보기 카드 칸
    const cell = $('[data-zc="battery"]')!;
    expect(text(cell)).toContain('배터리 낮음');
    expect(cell.getAttribute('data-tone')).toBe('warn');
  });
});

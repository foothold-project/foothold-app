// W81 (조정 11/30): 시뮬 · 데모 Damp 를 실기처럼 · 하트 · 인사 「앉은 자세」 한 줄은 시뮬 · 데모만 (PC 로봇 탭 robotu4). 틀은 robotu4.test 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
/** 정지 확인 근거(stop_applied true)를 갖춘 상태가 기본(05 API 「사람 STOP 확인은 true 일 때만」 · 「다시 시작」 은 확인 뒤에만 · 조정 14:49) */
const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
import { simTune } from '../phone';
import { api } from '../api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
/** W48(팀장 11:02 「기준을 '임무전' 인 상태는 지도 탭을 뺀다로 하자. 임무 중은 지도를 쓰잖아」): 지도 보기는 임무 중에만 있다. 지도 보기 · 2 키 · 키 줄 「2 지도」 를 보는 옛 시험은 임무 중 r7 로 */
const RUN_ON = ON.map((r) => (r.id === 'r7' ? { ...r, run: { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } } : r));
function mount(user: string, robots: Robot[] = ON) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true })); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
function serve(...ids: string[]) {
  w = rtSock(); st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const lastAxes = () => { const a = w.of('cmd'); return (a[a.length - 1]?.axes as number[] | undefined)?.join(); };
/** 조종 시작 → 잠금 풀린 서 있는 로봇 */
function drive() {
  click($('[data-u4-drive="take"]')!);
  act(() => { push('r7', { latched: false }); });
  tick(100);
  // 11/30 00:53: 조종권을 받으면 큰 보기(뒤 2 m)가 열림 · 이 묶음의 옛 시험은 평소 화면에서 보므로 닫고 시작(열림 자체는 u4unlockresume 「조종 큰 보기」)
  if ($('.right')?.hasAttribute('data-u4-zoom')) { act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }); tick(50); }
}

const KINDS = [['실기', {}], ['시뮬', { sim: true }], ['데모', { sim: true, demo: true }]] as [string, Partial<Robot>][];
const as = (p: Partial<Robot>) => ON.map((r) => (r.id === 'r7' ? { ...r, ...p } : r));
const damps = () => w.of('action').filter((m) => m.action === 'Damp');

describe('W81 Damp · 시뮬 · 데모 = 실기', () => {
  for (const [name, p] of KINDS) {
    it(`${name}: 정지 뒤 Damping 단추 · 한 번 = 안내 · 3 초 안 두 번째 = 같은 요청 하나`, () => {
      mount('u-park', as(p)); serve('r7'); drive();
      expect($('[data-u4-damp]')).toBeNull();   // 정지 전에는 없음(실기와 같음)
      click($('.views .vstop')!);
      expect($('[data-u4-damp]')).not.toBeNull();
      tick(4000);
      click($('[data-u4-damp]')!);
      expect(damps()).toHaveLength(0);
      expect(text($('[data-u4-why]'))).toBe('한 번 더 누르면 엎드려 힘을 뺍니다');
      tick(500);
      click($('[data-u4-damp]')!);
      expect(damps().map(({ robot, action, params, confirmed }) => ({ robot, action, params, confirmed }))).toEqual([{ robot: 'r7', action: 'Damp', params: {}, confirmed: true }]);
    });
  }
  it('데모: Damp 뒤 서버가 엎드림(LYING)을 알리면 몸은 기존 엎드림 꼴 · Damping 단추 사라짐 · 정지 줄 「다리 힘을 뺐습니다」', () => {
    mount('u-park', as({ sim: true, demo: true })); serve('r7'); drive();
    click($('.views .vstop')!); tick(4000);
    click($('[data-u4-damp]')!); tick(300); click($('[data-u4-damp]')!);
    expect(damps()).toHaveLength(1);
    expect($('[data-u4-legs]')!.getAttribute('data-u4-legs')).toBe('stand');
    act(() => { push('r7', { posture: { state: 'LYING' } } as unknown as Partial<ScreenState>); });
    expect($('[data-u4-legs]')!.getAttribute('data-u4-legs')).toBe('down');
    expect($('[data-u4-damp]')).toBeNull();
    expect(text($('[data-u4-stopped]'))).toContain('엎드린 뒤 다리 힘을 뺐습니다');
  });
});

describe('W81 하트 · 인사 「앉은 자세」 한 줄', () => {
  for (const [name, p] of KINDS) {
    const shown = name !== '실기';
    it(`${name}: 하트 접수 뒤 한 줄 ${shown ? '몇 초 보임' : '없음'}`, () => {
      mount('u-park', as(p)); serve('r7'); drive();
      click($('[data-u4-act="Heart"]')!);
      expect(w.of('action').map((m) => m.action)).toEqual(['Heart']);
      expect(text($('[data-u4-sim-pose]')) || null).toBe(shown ? '시뮬에서는 앉은 자세로 보여 줍니다' : null);
      tick(4100);
      expect($('[data-u4-sim-pose]')).toBeNull();
    });
  }
  it('다른 동작(앉기)은 시뮬이어도 없음', () => {
    mount('u-park', as({ sim: true })); serve('r7'); drive();
    click($('[data-u4-act="Sit"]')!);
    expect(w.of('action').map((m) => m.action)).toEqual(['Sit']);
    expect($('[data-u4-sim-pose]')).toBeNull();
  });
});

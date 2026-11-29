// 조정 14:48 B(팀장 14:33:57 모두 정지에서 K-01 빠짐): 끝낸 시뮬 슬롯(idleSim) · 총괄에게 남의 시뮬(임무 없음)을 빼는 두 조건 어디서든
// 조종권 holder 가 있거나 speed > 0.05 인 로봇은 빼지 않는다. 그 밖의 22:04 규칙(쥔 사람 · 움직임 없는 끝낸 슬롯은 뺌)은 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS;
const R = (id: string, p: Partial<Robot>): Robot => ({ id, name: id.toUpperCase(), owner: '', ownerName: '', battery: 70, online: true, seenAt: '14:02:00', status: 'IDLE', serverDrive: true, ...p });
/** k1 = K-01 꼴(시뮬 · 담당 없음 · 임무 없음 · 조종권 holder 있음) · k2 = 남의 시뮬 · 임무 없음 · holder 있음 · k3 = 끝낸 슬롯 · speed 만 0.3
 *  k4 = 끝낸 슬롯 · 멈춤 · holder 없음(그대로 뺌) · k6 = 남의 시뮬 · 멈춤 · holder 없음(그대로 뺌) · k5 = 실기 */
const ROBOTS: Robot[] = [R('k1', { sim: true }), R('k2', { sim: true, owner: 'u-lee', ownerName: '이OO', demo: false }), R('k3', { sim: true }),
  R('k4', { sim: true }), R('k5', { owner: 'u-lee', ownerName: '이OO' }), R('k6', { sim: true, owner: 'u-lee', ownerName: '이OO', demo: false })];
beforeEach(() => { pcBoard.on = true; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); pcBoard.on = false; vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });
function mount(p: Record<string, Partial<ScreenState>> = {}, held: string[] = ['k1', 'k2']) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/control';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={ROBOTS} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); ROBOTS.forEach((r) => w.recv(state(r.id, { latched: false, ...p[r.id] }))); held.forEach((id) => w.recv(lease(id, { id: 'u-hold', name: '임무 대기' }))); });
}
const bar = () => box.querySelector<HTMLElement>('[aria-label="비상 정지"]')!;
const stopAll = () => { act(() => { bar().click(); }); act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); }); };
const sent = () => w.of('stop').map((m) => m.robot as string).sort();

describe('모두 정지 후보: 조종권 holder · 움직임이 있으면 끝낸 시뮬 · 남의 시뮬도 뺄 수 없음', () => {
  it('K-01 꼴(시뮬 · 담당 없음 · 임무 없음 · holder 있음)과 남의 시뮬(임무 없음 · holder 있음)이 모두 정지에 듦', () => {
    mount();
    stopAll();
    expect(sent()).toContain('k1'); expect(sent()).toContain('k2');
  });
  it('holder 없이 speed > 0.05 만 있는 끝낸 슬롯도 듦 · 멈춘 끝낸 슬롯 · 멈춘 남의 시뮬은 그대로 뺌', () => {
    mount({ k3: { speed: 0.3 } });
    stopAll();
    expect(sent()).toEqual(['k1', 'k2', 'k3', 'k5']);
  });
  it('speed 0.05 는 움직임 아님(문턱 넘음만) · holder 없으면 빠짐', () => {
    mount({ k3: { speed: 0.05 } }, []);
    stopAll();
    expect(sent()).toEqual(['k5']);
  });
  it('실시간 lease 가 오기 전 목록 요약에만 holder 가 있는 끝낸 슬롯도 듦(reviewer 낮음 1)', () => {
    const listed = ROBOTS.map((r) => (r.id === 'k4' ? { ...r, holder: { type: 'USER' as const, id: 'u-hold', name: '임무 대기' } } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={listed} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); listed.forEach((r) => w.recv(state(r.id, { latched: false }))); });   // lease 프레임 없음
    stopAll();
    expect(sent()).toEqual(['k4', 'k5']);
  });
  // Codex dc43e90a P2: 실시간 lease 를 받은 뒤에는 실시간 값이 이김(null = 놓음 포함) · 목록의 옛 holder 로 남지 않음
  it('목록에 holder 가 있었어도 실시간 lease 가 holder null 로 오면 빠짐', () => {
    const listed = ROBOTS.map((r) => (r.id === 'k4' ? { ...r, holder: { type: 'USER' as const, id: 'u-hold', name: '임무 대기' } } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={listed} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); listed.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k4', null)); });
    stopAll();
    expect(sent()).toEqual(['k5']);
  });
  // Codex dc43e90a P1-2: 고르기를 연 뒤 speed 가 0.05 → 0.06 으로 문턱을 넘으면(0.1 반올림은 같음) 다시 그려 모두 정지에 듦
  it('고르기를 연 뒤 speed 0.05 → 0.06(다른 값 같음) · 모두 정지에 듦', () => {
    mount({ k3: { speed: 0.05 } }, []);
    act(() => { bar().click(); });
    act(() => { w.recv(state('k3', { latched: false, speed: 0.06 })); });
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k3', 'k5']);
  });
  // Codex dc43e90a P1-1: 쥔(또는 움직이는) 끝낸 슬롯이 App 의 고른 로봇(로봇 탭 STOP 대상)이 되면 로봇 탭도 그 로봇을 보임(보이는 로봇 = STOP 대상)
  it('로봇 탭: 쥔 끝낸 슬롯만 남아도 그 로봇을 보이고 STOP 은 그 로봇으로', async () => {
    pcBoard.on = false;   // 옛 PC 관제판이 아닌 로봇 탭(시안 u4)
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/fleet';
    const only = ROBOTS.filter((r) => r.id === 'k1' || r.id === 'k4');
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={only} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); only.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k1', { id: 'u-hold', name: '임무 대기' })); });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });   // 로봇 탭 조각(later) 불러오기
    const head = box.querySelector('[data-robot-head]');
    expect(head?.getAttribute('data-robot-head')).toBe('k1');
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k1']);
  });
});

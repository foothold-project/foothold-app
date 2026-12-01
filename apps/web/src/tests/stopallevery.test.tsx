// 조정 14:48 B(팀장 14:33:57 모두 정지에서 K-01 빠짐): 끝낸 시뮬 슬롯(idleSim) · 총괄에게 남의 시뮬(임무 없음)을 빼는 두 조건 어디서든
// 조종권 holder 가 있거나 speed > 0.05 인 로봇은 빼지 않는다. 그 밖의 22:04 규칙(쥔 사람 · 움직임 없는 끝낸 슬롯은 뺌)은 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { pcBoard } from '../pcboard';
import { controlPick } from '../screens/control';
import { App } from '../App';
import { holderOf, rt } from '../rt';
import { USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { sim } from '../phone';
import { short } from '../simdrive';
import { toRobot } from '../fake';
import { en, setLang, syncLang } from '../lang';
import frameCss from '../proto/frame.pv.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS;
const R = (id: string, p: Partial<Robot>): Robot => ({ id, name: id.toUpperCase(), owner: '', ownerName: '', battery: 70, online: true, seenAt: '14:02:00', status: 'IDLE', serverDrive: true, ...p });
/** k1 = K-01 꼴(시뮬 · 담당 없음 · 임무 없음 · 조종권 holder 있음) · k2 = 남의 시뮬 · 임무 없음 · holder 있음 · k3 = 끝낸 슬롯 · speed 만 0.3
 *  k4 = 끝낸 슬롯 · 멈춤 · holder 없음(그대로 뺌) · k6 = 남의 시뮬 · 멈춤 · holder 없음(그대로 뺌) · k5 = 실기 */
const ROBOTS: Robot[] = [R('k1', { sim: true }), R('k2', { sim: true, owner: 'u-lee', ownerName: '이OO', demo: false }), R('k3', { sim: true }),
  R('k4', { sim: true }), R('k5', { owner: 'u-lee', ownerName: '이OO' }), R('k6', { sim: true, owner: 'u-lee', ownerName: '이OO', demo: false })];
beforeEach(() => { pcBoard.on = true; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); });
afterEach(() => { controlPick.set(''); act(() => root?.unmount()); root = null; box?.remove(); pcBoard.on = false; vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });
function mount(p: Record<string, Partial<ScreenState>> = {}, held: string[] = ['k1', 'k2']) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/control';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={ROBOTS} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); ROBOTS.forEach((r) => w.recv(state(r.id, { latched: false, ...p[r.id] }))); held.forEach((id) => w.recv(lease(id, { id: 'u-hold', name: '임무 대기' }))); });
}
const bar = () => box.querySelector<HTMLElement>('.bar button.allstop[data-stop]')!;
const face = () => bar().querySelector('.allstop-t')?.textContent;
const stopAll = () => { act(() => { bar().click(); }); act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); }); };
const sent = () => w.of('stop').map((m) => m.robot as string).sort();

// 결정 76(조정 16:53): 총괄의 「모두 정지」 = 전부 · 남의 시뮬(k2 · k6)은 holder · 움직임과 상관없이 늘 듦(22:04 규칙은 「모두」 에서 걷음). 끝낸 빈 슬롯(k3 · k4) 규칙은 그대로
describe('모두 정지 후보: 조종권 holder · 움직임이 있으면 끝낸 시뮬 · 남의 시뮬도 뺄 수 없음', () => {
  it('K-01 꼴(시뮬 · 담당 없음 · 임무 없음 · holder 있음)과 남의 시뮬(임무 없음 · holder 있음)이 모두 정지에 듦', () => {
    mount();
    stopAll();
    expect(sent()).toContain('k1'); expect(sent()).toContain('k2');
  });
  it('holder 없이 speed > 0.05 만 있는 끝낸 슬롯도 듦 · 멈춘 끝낸 슬롯은 그대로 뺌 · 멈춘 남의 시뮬(k6)은 결정 76 으로 듦', () => {
    mount({ k3: { speed: 0.3 } });
    stopAll();
    expect(sent()).toEqual(['k1', 'k2', 'k3', 'k5', 'k6']);
  });
  // reviewer dc43e90a 낮음(각속도): 계약에 잰 각속도가 없어(ScreenState.speed 는 수평 속도) 제자리 돌기는 보낸 출력 applied[2](wz)로 봄 · 문턱은 같은 0.05 · 부호 무관
  it('제자리 도는 끝낸 슬롯(speed 0 · applied wz 0.6 또는 -0.6)도 듦 · wz 0.05 는 빠짐', () => {
    mount({ k3: { speed: 0, applied: [0, 0, -0.6] }, k4: { speed: 0, applied: [0, 0, 0.05] } }, []);
    stopAll();
    expect(sent()).toEqual(['k2', 'k3', 'k5', 'k6']);
  });
  it('제자리 돌기(wz 0.6) 끝낸 슬롯도 듦', () => {
    mount({ k4: { speed: 0, applied: [0, 0, 0.6] } }, []);
    stopAll();
    expect(sent()).toEqual(['k2', 'k4', 'k5', 'k6']);
  });
  it('speed 0.05 는 움직임 아님(문턱 넘음만) · holder 없으면 빠짐', () => {
    mount({ k3: { speed: 0.05 } }, []);
    stopAll();
    expect(sent()).toEqual(['k2', 'k5', 'k6']);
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
    expect(sent()).toEqual(['k2', 'k4', 'k5', 'k6']);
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
    expect(sent()).toEqual(['k2', 'k5', 'k6']);
  });
  // Codex dc43e90a P1-2: 고르기를 연 뒤 speed 가 0.05 → 0.06 으로 문턱을 넘으면(0.1 반올림은 같음) 다시 그려 모두 정지에 듦
  it('고르기를 연 뒤 speed 0.05 → 0.06(다른 값 같음) · 모두 정지에 듦', () => {
    mount({ k3: { speed: 0.05 } }, []);
    act(() => { bar().click(); });
    act(() => { w.recv(state('k3', { latched: false, speed: 0.06 })); });
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k2', 'k3', 'k5', 'k6']);
  });
  // Codex ae6b4573 P1(App 고르기 창): 창을 연 뒤 타일을 고르거나 그 타일이 정지 가능해져도 두 번째 누름은 창의 대상(모두 정지).
  // 조정 17:18 뒤 총괄에게 보이는 타일은 모두 한 대로도 멈춤 → 「창을 연 뒤 고른 타일」 로 같은 불변을 봄
  it('창을 연 뒤 정지 가능한 타일을 골라도 두 번째 누름 = 모두 정지', () => {
    mount({}, ['k1', 'k2']);
    act(() => { bar().click(); });
    expect(w.of('stop').length).toBe(0); expect(box.querySelector('.fh-pick')).not.toBeNull();
    act(() => { controlPick.set('k6'); });
    expect(bar().textContent).toBe('모두 정지');   // 글 = 누르면 할 일(Codex 44df44ae P1)
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k1', 'k2', 'k5', 'k6']);
  });
  it('창을 연 뒤 끝낸 슬롯이 움직임(speed)으로 후보가 돼도 두 번째 누름 = 모두 정지(그 슬롯 포함)', () => {
    mount({}, ['k1', 'k2']);
    act(() => { bar().click(); });
    expect(box.querySelector('.fh-pick')).not.toBeNull();
    act(() => { w.recv(state('k4', { latched: false, speed: 0.4 })); });
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k1', 'k2', 'k4', 'k5', 'k6']);
  });
  it('창이 닫혀 있고 고른 타일이 정지 가능 → 글에 그 이름 · 한 번 누름이 그 한 대', () => {
    mount({}, ['k1', 'k2']);
    act(() => { controlPick.set('k1'); });
    expect(bar().textContent).toBe('K1 정지');
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k1']);
  });
  // Codex 62a9b905 P2: 창이 열린 동안 정지 가능해진 로봇을 창에서 고르면 글 = 그 로봇 · 누름도 그 한 대
  it('창에서 고른 로봇 = 글의 이름 = 실제로 멈추는 로봇', () => {
    mount({}, ['k1', 'k2']);
    act(() => { bar().click(); });
    act(() => { w.recv(lease('k4', { id: 'u-hold', name: '임무 대기' })); });
    const sel = box.querySelector<HTMLSelectElement>('.fh-pick select')!;
    act(() => { sel.value = 'k4'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(bar().textContent).toBe('K4 정지');
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k4']);
  });
  // reviewer 62a9b905 낮음(M9): 빌린 로봇(lent)의 조종권이 끝나 구독에서 빠지면 실시간 lease 기록도 지움 → 목록 holder
  it('빌린 로봇의 조종권이 끝나 구독에서 빠지면 lease 프레임 전에는 목록 holder', () => {
    const listed = ROBOTS.map((r) => (r.id === 'k4' ? { ...r, holder: { type: 'USER' as const, id: 'u-hold', name: '임무 대기' } } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={listed} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    act(() => { w.open(); listed.forEach((r) => w.recv(state(r.id, { latched: false }))); });
    act(() => { rt.follow(['k1', 'k2', 'k3', 'k5', 'k6']); });
    act(() => { w.recv(lease('k4', { id: 'u-kim', name: '김OO' }, 'Lk4')); });   // 허가로 쥠 = 빌림(구독에 더해짐)
    act(() => { w.recv(lease('k4', null)); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)?.id).toBe('u-hold');
  });
  // Codex 44df44ae P3: 구독에서 빠진 로봇(watch 끝 · 목록에서 빠짐)의 실시간 lease 기록도 지움
  it('구독에서 빠진 로봇은 다시 구독돼도 lease 프레임 전에는 목록 holder', () => {
    const listed = ROBOTS.map((r) => (r.id === 'k4' ? { ...r, holder: { type: 'USER' as const, id: 'u-hold', name: '임무 대기' } } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={listed} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    act(() => { w.open(); listed.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k4', null)); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)).toBeNull();
    act(() => { rt.follow(['k1', 'k2', 'k3', 'k5', 'k6']); });   // 목록 갱신으로 k4 가 구독에서 빠짐
    expect(holderOf(listed.find((r) => r.id === 'k4')!)?.id).toBe('u-hold');
  });
  // reviewer ae6b4573 낮음: 끊기면(closed) 실시간 lease 기록을 비움 → 다시 붙은 뒤 lease 프레임 전에는 목록 요약 holder 로 판정
  it('끊긴 뒤 다시 붙으면 lease 프레임 전에는 목록 holder 가 다시 쓰임', () => {
    const listed = ROBOTS.map((r) => (r.id === 'k4' ? { ...r, holder: { type: 'USER' as const, id: 'u-hold', name: '임무 대기' } } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={listed} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    act(() => { w.open(); listed.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k4', null)); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)).toBeNull();
    act(() => { w.close(); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)?.id).toBe('u-hold');
  });
  // Codex ae6b4573 P2: 로그아웃(rt.disconnect)이면 실시간 lease 기록을 비움 → 다시 로그인한 뒤 lease 프레임 전에는 목록 holder
  it('로그아웃 뒤에는 옛 실시간 lease 기록이 남지 않음', () => {
    const listed = ROBOTS.map((r) => (r.id === 'k4' ? { ...r, holder: { type: 'USER' as const, id: 'u-hold', name: '임무 대기' } } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={listed} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    act(() => { w.open(); listed.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k4', null)); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)).toBeNull();
    act(() => { rt.disconnect(); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)?.id).toBe('u-hold');
  });
  // reviewer ae6b4573 낮음: subscription.revoked 면 그 로봇의 실시간 lease 기록을 지움 → 목록 holder 로 돌아감
  it('구독 거둠(revoked) 뒤에는 그 로봇의 목록 holder 가 다시 쓰임', () => {
    const listed = ROBOTS.map((r) => (r.id === 'k4' ? { ...r, holder: { type: 'USER' as const, id: 'u-hold', name: '임무 대기' } } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={listed} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    act(() => { w.open(); listed.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k4', null)); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)).toBeNull();
    act(() => { w.recv({ t: 'subscription.revoked', robot: 'k4', reason: 'ROBOT_REMOVED' }); });
    expect(holderOf(listed.find((r) => r.id === 'k4')!)?.id).toBe('u-hold');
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
    expect(bar().textContent).toBe('K1 정지');   // 로봇 탭: 글 = 멈출 한 대(「모두 정지」 아님 · reviewer 16:05)
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['k1']);
  });

  // 조정 16:16 낮음 1 · 2: 머리 STOP 이 내 시뮬로 가면 글 = 그 시뮬 슬롯 이름(「모두 정지」 아님 · 누르면 그 한 슬롯만 멈춤)
  const SX = { robot_id: 'sx', generation: 1, owner_id: 'u-kim', world_id: 'w', simulation: true, state: 'RUNNING', agent_address: '' };
  const pcAt = async (hash: string, list: Robot[]) => {
    pcBoard.on = false;
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = hash;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={list} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); list.forEach((r) => w.recv(state(r.id, { latched: false }))); });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  };
  it('[낮음 1] 대상 없는 탭에서 내 시뮬이 떠 있으면 글 = 「<시뮬 이름> 정지」 · 누르면 그 슬롯만 · 영어도 같은 대상', async () => {
    vi.spyOn(sim, 'live').mockReturnValue(SX as never);
    const simStop = vi.spyOn(sim, 'stop').mockImplementation(() => {});
    await pcAt('#/history', [R('k5', { owner: 'u-lee', ownerName: '이OO' }), R('sx', { sim: true, owner: 'u-kim', name: '시뮬 로봇 2' })]);
    expect(bar().textContent).toBe('시뮬 로봇 2 정지');
    expect(bar().getAttribute('aria-label')).toBe('비상 정지 · 시뮬 로봇 2 정지');   // 접근 이름도 같은 대상(Codex 194bce1f P2)
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(simStop).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
  });
  it('[낮음 1] 목록에 아직 없는(띄우는 중) 내 시뮬도 「모두 정지」 가 아니라 시뮬 이름', async () => {
    vi.spyOn(sim, 'live').mockReturnValue(SX as never);
    vi.spyOn(sim, 'stop').mockImplementation(() => {});
    await pcAt('#/history', [R('k5', { owner: 'u-lee', ownerName: '이OO' })]);
    expect(bar().textContent).not.toBe('모두 정지');
    expect(face()).toBe(`${short('sx')} 정지`);   // 목록 밖 이름 = short(id) · 번호 붙음(Codex 848a8c70 P3)
    expect(short('sx')).toMatch(/^시뮬 로봇 \d+$/);
  });
  // reviewer N3(로봇 탭 = 못 멈추는 로봇 · 내 시뮬 떠 있음)은 조정 17:18 뒤 총괄 로봇 탭에 못 멈추는 로봇이 없어(끝낸 빈 슬롯은 탭에 안 나옴) 뺌

  // Codex 62a9b905..194bce1f P2 · P3: 긴 이름 · 접근 이름 · 영어
  const LONG = '현'.repeat(120) + ' 로봇 끝';
  it('[Codex P2 폭] 긴 이름(128 자)도 단추는 폭 상한 240 px · 이름은 말줄임 칸 · title 에 다 씀', () => {
    const list = ROBOTS.map((r) => (r.id === 'k1' ? { ...r, name: LONG } : r));
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={list} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    act(() => { w.open(); list.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k1', { id: 'u-hold', name: '임무 대기' })); });
    act(() => { controlPick.set('k1'); });
    expect(face()).toBe(`${LONG} 정지`);
    expect(bar().title).toBe(`${LONG} 정지`);
    expect(bar().querySelector('.allstop-t .allstop-n')?.textContent).toBe(LONG);   // 말줄임은 이름 칸만 · 「정지」 는 칸 밖(Codex 31e82e66 P2)
    const rule = (sel: string) => { const i = frameCss.lastIndexOf(`${sel}{`); expect(i, sel).toBeGreaterThanOrEqual(0); return frameCss.slice(i, frameCss.indexOf('}', i)); };
    expect(rule('.proto .bar button.allstop')).toMatch(/max-width:340px/);   // 팀장 20:03: 짧은 이름이 잘리지 않게 넓힘
    expect(rule('.proto .bar button.allstop .allstop-n')).not.toMatch(/max-width:calc\(100%/);   // % 상한 = 줄어드는 부모 기준이라 「G… 정지」 로 잘림
    expect(rule('.proto .bar button.allstop>.allstop-t')).toMatch(/display:flex/); expect(rule('.proto .bar button.allstop .allstop-n')).toMatch(/flex:0 1 auto;min-width:0/);
    expect(rule('.proto .bar button.allstop>.allstop-t')).toMatch(/white-space:nowrap/);
    expect(rule('.proto .bar button.allstop>.allstop-t')).not.toMatch(/text-overflow/);
    expect(rule('.proto .bar button.allstop .allstop-n')).toMatch(/overflow:hidden;text-overflow:ellipsis/);
  });
  // Codex 00a68908 P2(App.tsx:558): 대상 없음 · 고르기 닫힘 = 누름이 고르기만 엶 → 접근 이름도 그 동작. 고른 한 대면 그 대상
  it('[Codex P2 접근 이름] aria-label = 누름이 하는 일(고르기 닫힘 = 고르기 · 고른 한 대 = 그 대상)', () => {
    mount({}, ['k1', 'k2']);
    expect(bar().getAttribute('aria-label')).toBe('비상 정지 · 모두 정지');   // 보이는 글 그대로(Codex 88f4c870 P2)
    expect(bar().getAttribute('title')).toBe('누르면 정지할 로봇 고르기');
    act(() => { controlPick.set('k1'); });
    expect(face()).toBe('K1 정지');
    expect(bar().getAttribute('aria-label')).toBe('비상 정지 · K1 정지');
  });
  it('[Codex P3 영어] 한글 이름은 그대로 두고 동작만 옮김: 「Stop 현장1」 · 접근 이름 · 시뮬 기본 이름은 옮김', async () => {
    setLang('en');
    try {
      const list = ROBOTS.map((r) => (r.id === 'k1' ? { ...r, name: '현장1' } : r));
      window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
      location.hash = '#/control';
      box = document.createElement('div'); document.body.append(box);
      act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={list} />); });
      w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
      act(() => { w.open(); list.forEach((r) => w.recv(state(r.id, { latched: false }))); w.recv(lease('k1', { id: 'u-hold', name: '임무 대기' })); });
      expect(face()).toBe('Stop all');
      act(() => { controlPick.set('k1'); });
      expect(face()).toBe('Stop 현장1');
      expect(bar().querySelector('.allstop-n')?.textContent).toBe('현장1');   // 영어 어순도 이름 칸만 말줄임
      expect(bar().getAttribute('aria-label')).toBe('Emergency stop · Stop 현장1');
      expect(bar().title).toBe('Stop 현장1');
      act(() => root!.unmount()); root = null; box.remove();
      vi.spyOn(sim, 'live').mockReturnValue(SX as never);
      await pcAt('#/history', [R('sx', { sim: true, owner: 'u-kim', name: '시뮬 로봇 2', autoName: true })]);
      expect(face()).toBe('Stop Sim robot 2');   // 앱이 붙인 이름만 옮김(autoName)
    } finally { setLang('ko'); }
  });

  // Codex 848a8c70 P2: 이름이 「모두」 인 시뮬도 이름은 그대로 · 동작만 옮김(「Stop all」 로 읽히지 않음)
  it('[Codex 848a8c70 P2] 「모두」 라는 시뮬로 가는 STOP: 영어 「Stop 모두」 · 접근 이름도 · 「Stop all」 아님', async () => {
    setLang('en');
    try {
      vi.spyOn(sim, 'live').mockReturnValue(SX as never);
      await pcAt('#/history', [R('sx', { sim: true, owner: 'u-kim', name: '모두' })]);
      expect(face()).toBe('Stop 모두');
      expect(bar().getAttribute('aria-label')).toBe('Emergency stop · Stop 모두');
      expect(bar().textContent).not.toContain('Stop all');
    } finally { setLang('ko'); }
  });

  // reviewer 16:31 실화면 1: 총괄에게 데모는 「내 시뮬」 이 아님 · 고르기 맨 위 글 = 실제로 멈출 것(대수 · 이름)
  const G = R('gx', { owner: 'u-lee', ownerName: '이OO', serverDriveBlocked: ['SWITCH_OFF'] });   // 서버 경유 조종이 꺼진 실기 · bundle5e 7b5a89eb 부터 STOP 은 넘김 = 모두 정지에 듦
  const pickAt = (list: Robot[]) => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/control';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={list} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); list.forEach((r) => w.recv(state(r.id, { latched: false }))); });
    act(() => { bar().click(); });
    return box.querySelector<HTMLSelectElement>('.fh-pick select')!.options[0].textContent;
  };
  const D = (id: string) => R(id, { sim: true, demo: true, owner: 'u-lee', ownerName: '이OO' }), S = (id: string) => R(id, { sim: true, demo: false, owner: 'u-kim', ownerName: '김OO' });
  // 결정 76: 이름에 범위를 지어 붙이지 않음 · 늘 「모두 정지 (N 대)」 · 든 종류는 고르기 창 한 줄(data-stop-kinds)에 실제 수대로
  const kindsLine = () => box.querySelector('[data-stop-kinds]')?.textContent;
  it('[결정 76 · bundle5e] 데모 + SWITCH_OFF 실기: 「모두 정지 (3 대)」 · 종류 줄 「데모 2 · 실기 1」 · 누르면 셋(실기도 STOP 한 번)', () => {
    expect(pickAt([D('d1'), D('d2'), G])).toBe('모두 정지 (3 대)');
    expect(kindsLine()).toBe('데모 2 · 실기 1');
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['d1', 'd2', 'gx']);
  });
  it('[결정 76] 내 시뮬만: 「모두 정지 (2 대)」 · 종류 줄 「시뮬 2」(「내 시뮬 모두」 글 없음)', () => {
    expect(pickAt([S('s1'), S('s2')])).toBe('모두 정지 (2 대)');
    expect(kindsLine()).toBe('시뮬 2');
    expect(box.textContent).not.toContain('내 시뮬 모두');
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['s1', 's2']);
  });
  it('[결정 76] 데모 + 내 시뮬 섞임: 「모두 정지 (2 대)」 · 종류 줄 「시뮬 1 · 데모 1」', () => {
    expect(pickAt([D('d1'), S('s1')])).toBe('모두 정지 (2 대)');
    expect(kindsLine()).toBe('시뮬 1 · 데모 1');
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['d1', 's1']);
  });
  it('[결정 76 · 조정 17:18] 총괄: 남의 시뮬(임무 없음)도 「모두」 에 듦 · 그 타일을 고르면 한 대 STOP 도 그 로봇(「정지할 수 없어」 줄 없음)', () => {
    const X = R('x9', { sim: true, demo: false, owner: 'u-lee', ownerName: '이OO' });
    expect(pickAt([D('d1'), D('d2'), X])).toBe('모두 정지 (3 대)');
    act(() => { [...box.querySelectorAll<HTMLButtonElement>('.fh-pick button')].find((b) => b.textContent === '닫기')!.click(); });
    act(() => { controlPick.set('x9'); });
    expect(box.querySelector('[data-cant-stop]')).toBeNull();
    expect(bar().textContent).toBe('X9 정지');
    act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); });
    expect(sent()).toEqual(['x9']);
  });


  // Codex 31e82e66 P3: 사람이 「시뮬 로봇 2」 라고 붙인 이름은 옮기지 않음 · 앱이 붙인 이름(autoName · 목록 밖 short)만
  it('[Codex 31e82e66 P3] 사람이 붙인 「시뮬 로봇 2」 = 「Stop 시뮬 로봇 2」 · 목록 밖 시뮬(short) = 「Stop Sim robot N」 · 서버 기본 이름 → autoName', async () => {
    expect(toRobot({ id: 'abcdef0123', name: '시뮬 abcdef01', simulation: true } as never).autoName).toBe(true);
    expect(toRobot({ id: 'abcdef0123', name: '시뮬 로봇 2', simulation: true } as never).autoName).toBeFalsy();
    setLang('en');
    try {
      vi.spyOn(sim, 'live').mockReturnValue(SX as never);
      await pcAt('#/history', [R('sx', { sim: true, owner: 'u-kim', name: '시뮬 로봇 2' })]);
      expect(face()).toBe('Stop 시뮬 로봇 2');
      act(() => root!.unmount()); root = null; box.remove();
      await pcAt('#/history', [R('k5', { owner: 'u-lee', ownerName: '이OO' })]);
      expect(face()).toMatch(/^Stop Sim robot \d+$/);
    } finally { setLang('ko'); }
  });
});

// 변이 3 단계(94651f2e S5): 고르기 창 「모두 정지 (N 대)」 는 한 글로 그려야 영어 규칙이 닿음(조각 글이면 「모두 정지 (」 가 남음)
describe('[변이 94651f2e] 정지 고르기 창 영어', () => {
  it('모두 정지 이름 = Stop all (N robots) · 한글 0', async () => {
    mount();
    const off = syncLang(box); act(() => setLang('en'));
    try {
      act(() => { bar().click(); });
      await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
      const o = box.querySelector<HTMLOptionElement>('option[data-a23="stop-all"]')!;
      expect(o.textContent).toMatch(/^Stop all \(\d+ robots?\)$/);
      expect(o.textContent).not.toMatch(/[가-힣]/);
    } finally { act(() => setLang('ko')); off(); }
  });
});


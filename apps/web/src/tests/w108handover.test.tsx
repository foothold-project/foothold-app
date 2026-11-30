// W108 임무 넘기기(팀장 21:32 · 서버 계약 app-lx 21:37 · 서버 구현 전이라 모의로만): 조종 끝내기 창 셋째 고름 → 받을 로봇 고르기 → 200 이면 lease.release + 섬 알림.
// 거절은 창이 열린 채 까닭 한 줄(release 없음) · 길 없음(옛 서버)은 단추 끔 · 실시간 RUN_HANDOVER 도 같은 섬 알림 · 보내는 동안(최대 약 20 초) 잠금
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api, ApiFail } from '../api';
import { setBatteryLevels } from '../fake';
import { END_HOME, END_RESUME } from '../screens/u4/robotu4';
import { HAND_GO, HAND_MAP, HAND_OFF, handSay, handoverGone, handoverRows, resetHandover } from '../screens/u4/handover';
import { PEEK_MS, islandPeek, peekIsland } from '../screens/u4/island';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const R = (p: Partial<Robot>): Robot => ({ id: 'x', name: 'X', owner: 'u-park', battery: 80, online: true, seenAt: '', status: 'IDLE', ...p });
const LOC = (x: number, y: number, map = 'v1', floor = 'f1') => ({ floor_id: floor, map_version_id: map, x, y, yaw: 0, confidence: 1, updated_at: '' });

describe('받을 로봇 줄(handoverRows)', () => {
  afterEach(() => setBatteryLevels(null));
  const from = R({ id: 'a', name: 'K-03', status: 'TELEOP', location: LOC(0, 0) });
  it('조직 설정 run_min_battery_pct 초과만 · 설정 값 40 이면 35 % 로봇은 못 고름', () => {
    const list = [from, R({ id: 'b', name: 'K-05', battery: 35 }), R({ id: 'c', name: 'K-07', battery: 45 })];
    expect(handoverRows(from, list, () => null).map((x) => x.id)).toEqual(['c', 'b']);   // 받기 전 기본 30
    setBatteryLevels({ battery_low_pct: 20, run_min_battery_pct: 40 });
    expect(handoverRows(from, list, () => null).map((x) => x.id)).toEqual(['c']);
    setBatteryLevels({ battery_low_pct: 20, run_min_battery_pct: 45 });
    expect(handoverRows(from, list, () => null)).toEqual([]);   // 같은 값은 넉넉하지 않음(초과만)
  });
  it('대기 · 연결 · 임무 없음만 · 가까운 차례 · 위치 없음은 거리 모름 · 다른 지도는 맨 뒤에 고를 수 없게', () => {
    const list = [from,
      R({ id: 'far', name: 'K-02', location: LOC(30, 40) }), R({ id: 'near', name: 'K-05', location: LOC(3, 4) }),
      R({ id: 'none', name: 'K-08', battery: 95 }), R({ id: 'map2', name: 'K-09', location: LOC(1, 1, 'v2') }),
      R({ id: 'busy', status: 'RUNNING' }), R({ id: 'off', online: false }), R({ id: 'run', run: { status: 'RUNNING' } as unknown as Robot['run'] }), R({ id: 'q', unknown: 'wait' })];
    const rows = handoverRows(from, list, () => null);
    expect(rows.map((x) => [x.id, x.dist, x.other ?? false])).toEqual([['near', 5, false], ['far', 50, false], ['none', null, false], ['map2', null, true]]);
  });
  it('실시간 상태가 목록보다 앞섬(배터리 · 상태 · 연결)', () => {
    const list = [from, R({ id: 'b', battery: 90 })];
    expect(handoverRows(from, list, (id) => (id === 'b' ? { battery: { soc: 20 } } as unknown as ScreenState : null))).toEqual([]);
    expect(handoverRows(from, list, (id) => (id === 'b' ? { status: 'TELEOP' } as unknown as ScreenState : null))).toEqual([]);
    expect(handoverRows(from, list, (id) => (id === 'b' ? { connection: 'OFFLINE' } as unknown as ScreenState : null))).toEqual([]);
  });
});

describe('서버 답 읽기', () => {
  afterEach(() => resetHandover());
  it('길 없음(옛 서버 404 일반 글 · 405 · 501)만 끔 · 계약 404 NOT_FOUND · 409 는 거절', () => {
    expect(handoverGone(new ApiFail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.', true))).toBe(false);
    expect(handoverGone(new ApiFail(409, 'HANDOVER_TARGET_BUSY', 'x', true))).toBe(false);
    expect(handoverGone(new ApiFail(404, 'NOT_FOUND', '찾을 수 없습니다.', true))).toBe(true);
    expect(handoverGone(new ApiFail(405, 'VALIDATION', 'x', true))).toBe(true);
    expect(handoverGone(new ApiFail(501, 'INTERNAL_ERROR', 'x', false))).toBe(true);
  });
  it('거절 코드 사람 말', () => {
    expect(handSay('HANDOVER_TARGET_BATTERY', { battery_pct: 25.4 }, 'K-03', 'K-05')).toBe('K-05 배터리 25 % 라 넘길 수 없습니다');
    expect(handSay('HANDOVER_TARGET_BUSY', { reason: 'REAL_ROBOT_DISABLED' }, 'K-03', 'K-05')).toBe('K-05 실기 예약 실행이 꺼져 있어 넘길 수 없습니다');
    expect(handSay('HANDOVER_TARGET_BUSY', {}, 'K-03', 'K-05')).toBe('K-05 는 다른 일을 하고 있어 넘길 수 없습니다');
    expect(handSay('HANDOVER_TARGET_MAP', {}, 'K-03', 'K-05')).toBe('K-05 는 다른 지도에 있어 넘길 수 없습니다');
    expect(handSay('HANDOVER_SELF', {}, 'K-03', 'K-03')).toBe('같은 로봇에는 넘길 수 없습니다');
    expect(handSay('HANDOVER_START_FAILED', { code: 'RUN_MOVING' }, 'K-03', 'K-05')).not.toMatch(/HANDOVER/);
  });
});

describe('섬 잠깐 펼쳐 보이기(peekIsland)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('부르면 글이 보이고 PEEK_MS 뒤 사라짐 · 펼친 동안 다시 부르면 새 글', () => {
    const box = document.createElement('div'); document.body.append(box);
    const root = createRoot(box);
    act(() => { root.render(<div className="u4"><IslandHost /></div>); });
    act(() => { peekIsland('하나'); });
    expect(box.querySelector('[data-island-peek]')!.textContent).toBe('하나');
    act(() => { vi.advanceTimersByTime(PEEK_MS - 100); peekIsland('둘'); });
    act(() => { vi.advanceTimersByTime(PEEK_MS - 100); });
    expect(box.querySelector('[data-island-peek]')!.textContent).toBe('둘');
    act(() => { vi.advanceTimersByTime(200); });
    expect(box.querySelector('[data-island-peek]')).toBeNull(); expect(islandPeek()).toBeNull();
    act(() => root.unmount()); box.remove();
  });
});
import { IslandPeek } from '../screens/u4/island';
function IslandHost() { return <IslandPeek />; }

// ---- 로봇 탭 흐름(u4bigstate 와 같은 틀) ----
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const LIST_RUN = { id: 'run1', status: 'PAUSED', scenario_name: '순찰 A', progress: { done: 1, total: 4 } } as unknown as Robot['run'];
const R8: Robot = { id: 'r8', name: 'Go2-8', owner: 'u-park', ownerName: '박OO', battery: 86, online: true, seenAt: '14:05:20', status: 'IDLE' };
const LIST = () => [...ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, run: LIST_RUN } : r)), R8];
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void }, hand: { mockRestore(): void; mock: { calls: unknown[][] } } | null = null;
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { stop_applied: true, field_gate: 'OPEN' } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
type Sent = { t: string; robot?: string };
const sentOf = (n0: number) => w.sent.slice(n0).map((x) => (typeof x === 'string' ? JSON.parse(x) : x) as Sent);
const PAUSED = { run: { run_id: 'run1', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as unknown as Partial<ScreenState>;
function ready() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={LIST()} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); push('r7'); push('r8', { battery: { soc: 86 } } as unknown as Partial<ScreenState>); });
  click($('[data-u4-drive]')!); tick(100);
  act(() => { push('r7', { latched: false }); }); tick(300);
  act(() => { push('r7', { ...PAUSED, latched: false }); }); tick(300);
}
/** 넘기기 답을 손으로 줌 */
function serverHand() {
  let ok!: (v: unknown) => void, no!: (e: unknown) => void;
  hand = vi.spyOn(api, 'handover').mockImplementation(() => new Promise((a, b) => { ok = a; no = b; }));
  return { ok: (v: unknown) => act(async () => { ok(v); await Promise.resolve(); }), no: (e: unknown) => act(async () => { no(e); await Promise.resolve(); await Promise.resolve(); }) };
}
const openPick = () => { click($('[data-u4-drive="mine"]')!); click($('[data-u4-end="handover"]')!); };

describe('로봇 탭 임무 넘기기', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
  });
  afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); hand?.mockRestore(); hand = null; resetHandover(); setBatteryLevels(null); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

  it('조종 끝내기 창 = 이어 하기 · 충전 자리로 · 임무 넘기기 · 넘기기 → 받을 로봇 줄(대기 · 배터리 넉넉)', () => {
    ready();
    click($('[data-u4-drive="mine"]')!);
    expect($$('[data-u4-end-ask] .endopts button').map((b) => b.textContent)).toEqual([END_RESUME, END_HOME, HAND_GO]);
    click($('[data-u4-end="handover"]')!);
    expect($('[data-u4-end-ask]')).toBeNull(); expect($('[data-u4-hand]')).not.toBeNull();
    expect($$('[data-hand-row]').map((x) => x.dataset.handRow)).toEqual(['r8']);   // r3 임무 중 · r1 끊김 · r7 자기
    expect($('[data-hand-go]')!.textContent).toBe('Go2-8 에게 넘기기');
    expect($('.hfoot')!.textContent).toBe('넘기면 Go2-7 은 충전 자리로 갑니다');
    click($('[data-hand-back]')!); expect($('[data-u4-end-ask]')).not.toBeNull();
  });
  it('200 = lease.release 바로 · 섬에 「Go2-8 이 순찰 A를 이어 받았습니다」 · 보내는 동안(20 초) 잠금 · 두 번 눌러도 한 번', async () => {
    ready();
    const s = serverHand();
    openPick();
    const n0 = w.sent.length;
    click($('[data-hand-go]')!); click($('[data-hand-go]')!);
    expect(hand).toHaveBeenCalledTimes(1);
    expect(hand!.mock.calls[0][0]).toBe('r7');
    expect(hand!.mock.calls[0][1]).toEqual({ to_robot_id: 'r8', lease_id: expect.any(String) });
    tick(20_000);
    expect($('[data-hand-go]')!.hasAttribute('disabled')).toBe(true); expect($('[data-hand-back]')!.hasAttribute('disabled')).toBe(true);
    expect($('[data-hand-go]')!.textContent).toBe('넘기는 중');
    act(() => { (box.querySelector('.veil') as HTMLElement).click(); }); expect($('[data-u4-hand]')).not.toBeNull();   // 기다리는 동안 바깥 눌러도 닫히지 않음
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
    await s.ok({ from_robot_id: 'r7', to_robot_id: 'r8', from_run_id: 'run1', to_run_id: 'run9', scenario_id: 's1', scenario_name: '순찰 A', start_idx: 1, waypoints: [] });
    expect(sentOf(n0).filter((m) => m.t === 'lease.release').map((m) => m.robot)).toEqual(['r7']);
    expect($('[data-u4-hand]')).toBeNull(); expect($('.right[data-u4-zoom]')).toBeNull();
    expect($('[data-island-peek]')!.textContent).toBe('Go2-8 이 순찰 A를 이어 받았습니다');
    act(() => { w.recv({ t: 'event', code: 'RUN_HANDOVER', robot: 'r7', data: { from_robot_id: 'r7', to_robot_id: 'r8', from_run_id: 'run1', to_run_id: 'run9', scenario_name: '순찰 A' } }); });
    tick(PEEK_MS - 50); expect($('[data-island-peek]')).not.toBeNull();   // 같은 넘김의 실시간 사건은 다시 펼치지 않음(처음 시각 그대로 끝남)
    tick(100); expect($('[data-island-peek]')).toBeNull();
  });
  it('거절 = 창 열린 채 까닭 한 줄 · release 없음(조종권 그대로)', async () => {
    ready();
    const s = serverHand();
    openPick();
    const n0 = w.sent.length;
    click($('[data-hand-go]')!);
    await s.no(new ApiFail(409, 'HANDOVER_TARGET_BATTERY', 'x', true, { battery_pct: 25 }));
    expect($('[data-u4-hand]')).not.toBeNull();
    expect($('[data-hand-why]')!.textContent).toBe('Go2-8 배터리 25 % 라 넘길 수 없습니다');
    expect($('[data-hand-go]')!.hasAttribute('disabled')).toBe(false);
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
    click($('[data-hand-go]')!);
    await s.no(new ApiFail(409, 'HANDOVER_NOT_CONTROLLER', 'x', true));
    expect($('[data-hand-why]')!.textContent).toBe('Go2-7 조종권을 쥔 사람만 넘길 수 있습니다');
    expect(hand).toHaveBeenCalledTimes(2);
  });
  it('옛 서버(길 없음 404) = 고르는 창으로 돌아가 「임무 넘기기」 꺼짐 · 까닭 한 줄', async () => {
    ready();
    const s = serverHand();
    openPick(); click($('[data-hand-go]')!);
    await s.no(new ApiFail(404, 'NOT_FOUND', '찾을 수 없습니다.', true));
    expect($('[data-u4-hand]')).toBeNull();
    expect($('[data-u4-end="handover"]')!.hasAttribute('disabled')).toBe(true);
    expect($('[data-hand-off]')!.textContent).toBe(HAND_OFF);
  });
  it('실시간 RUN_HANDOVER(다른 화면에서 넘김) = 받은 로봇 화면에도 섬 알림 · RUN_HANDOVER_FAILED = 거절 문구', () => {
    ready();
    act(() => { w.recv({ t: 'event', code: 'RUN_HANDOVER', data: { from_robot_id: 'r8', to_robot_id: 'r7', to_run_id: 'run5', scenario_name: '가스 점검' } }); });
    expect($('[data-island-peek]')!.textContent).toBe('Go2-7 이 가스 점검을 이어 받았습니다');
    tick(PEEK_MS + 10);
    act(() => { w.recv({ t: 'event', code: 'RUN_HANDOVER', data: { from_robot_id: 'r3', to_robot_id: 'r1', to_run_id: 'run6', scenario_name: '가스 점검' } }); });
    expect($('[data-island-peek]')).toBeNull();   // 이 화면 로봇과 상관없는 넘김
    hand = vi.spyOn(api, 'handover').mockImplementation(() => new Promise(() => {}));
    openPick();
    act(() => { w.recv({ t: 'event', code: 'RUN_HANDOVER_FAILED', robot: 'r7', data: { to_robot_id: 'r8', code: 'HANDOVER_TARGET_MAP' } }); });
    expect($('[data-hand-why]')!.textContent).toBe('Go2-8 은 다른 지도에 있어 넘길 수 없습니다');
  });
  it('다른 지도 로봇은 「다른 지도」 · 못 고름', () => {
    ready();
    act(() => { push('r7', { ...PAUSED, latched: false, location: LOC(0, 0) } as Partial<ScreenState>); push('r8', { status: 'IDLE', battery: { soc: 80 }, location: LOC(1, 1, 'v2') } as unknown as Partial<ScreenState>); });
    openPick();
    const row = $('[data-hand-row="r8"]')!;
    expect(row.querySelector('.hdist')!.textContent).toBe(HAND_MAP); expect(row.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-hand-go]')!.hasAttribute('disabled')).toBe(true);
  });
});

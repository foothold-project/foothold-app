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
import { HAND_GO, HAND_MAP, HAND_OFF, HAND_START, HAND_UNKNOWN, HAND_WAIT_POLL_MS, HAND_WAIT_SUB, handSay, handWait, handoverGone, handoverRows, resetHandover } from '../screens/u4/handover';
import { ISLAND_DONE_MS as PEEK_MS, clearLocalBell, pushIsland, useLocalBell } from '../proto/toasts';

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
    expect(handSay('HANDOVER_TARGET_BUSY', { reason: 'LEASE_HELD' }, 'K-03', 'K-05')).toBe('다른 사람이 K-05를 조종하고 있어 넘길 수 없습니다');
    expect(handSay('HANDOVER_TARGET_BUSY', { reason: 'STOP_LATCHED' }, 'K-03', 'K-05')).toBe('K-05 는 정지 잠금 상태라 넘길 수 없습니다');
    expect(handSay('HANDOVER_NO_MISSION', { reason: 'HANDOVER_PENDING' }, 'K-03', 'K-05')).toBe('이미 넘기는 중입니다');
    expect(handSay('HANDOVER_TARGET_BATTERY', { battery_pct: null }, 'K-03', 'K-05')).toBe('K-05 배터리가 모자라 넘길 수 없습니다');
    expect(handSay('SERVER_BUSY', undefined, 'K-03', 'K-05')).toBe('서버가 바쁩니다. 잠시 뒤 다시 누르세요');
    expect(handSay('HANDOVER_START_FAILED', { code: 'RUN_MOVING' }, 'K-03', 'K-05')).not.toMatch(/HANDOVER/);
  });
});

describe('섬 알림 한 곳(pushIsland · W111)', () => {
  it('넘기기 완료(done) = 종에 남김 · 넘긴 · 받은 로봇 둘에 한 장 · 경고는 bell 을 줄 때만', () => {
    clearLocalBell();
    const box = document.createElement('div'); document.body.append(box);
    const root = createRoot(box);
    function Host() { const l = useLocalBell(); return <ul>{l.map((x) => <li key={x.id} data-robot={x.robot}>{x.title}</li>)}</ul>; }
    act(() => { root.render(<Host />); });
    act(() => { pushIsland(['r7', 'r8'], { tone: 'done', title: '하나' }); });
    act(() => { pushIsland('r7', { tone: 'caution', title: '지나감' }); });
    expect([...box.querySelectorAll('li')].map((x) => `${x.getAttribute('data-robot')} ${x.textContent}`)).toEqual(['r7 하나']);
    act(() => { pushIsland('r7', { tone: 'warn', title: '둘', bell: true }); });
    expect(box.querySelectorAll('li')).toHaveLength(2);
    act(() => root.unmount()); box.remove(); clearLocalBell();
  });
});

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
  it('장부 C14: 임무 카드 이전 · 다음 줄 끝 넘기기 단추 = 같은 받을 로봇 창 · 뒤로 = 창 닫힘(끝내기 창으로 가지 않음) · 조종권 쥔 채', () => {
    ready();
    const b = $('[data-u4-job] [data-u4-flow] [data-u4-goto="handover"]')!;
    expect(b).not.toBeNull();
    expect([...b.parentElement!.querySelectorAll('[data-u4-goto]')].map((x) => (x as HTMLElement).dataset.u4Goto)).toEqual(['prev', 'next', 'handover']);   // 이전 · 다음 줄 끝
    expect(b.className).toBe('jfb');   // 이전 · 다음과 같은 둥근 단추
    click(b);
    expect($('[data-u4-hand]')).not.toBeNull(); expect($('[data-u4-end-ask]')).toBeNull();
    expect($$('[data-hand-row]').map((x) => x.dataset.handRow)).toEqual(['r8']);
    click($('[data-hand-back]')!);
    expect($('[data-u4-hand]')).toBeNull(); expect($('[data-u4-end-ask]')).toBeNull();
    expect($('[data-u4-drive="mine"]')).not.toBeNull();   // 조종권은 그대로
  });
  it('장부 C14 Codex 막음 1: 카드에서 연 창을 바깥 누름으로 닫은 뒤 끝내기 창 길의 「뒤로」 = 끝내기 창으로 돌아감', () => {
    ready();
    click($('[data-u4-job] [data-u4-flow] [data-u4-goto="handover"]')!);
    expect($('[data-u4-hand]')).not.toBeNull();
    click($('.veil')!);   // 창 바깥
    expect($('[data-u4-hand]')).toBeNull(); expect($('[data-u4-end-ask]')).toBeNull();
    openPick();   // 조종 끝내기 → 임무 넘기기
    expect($('[data-u4-hand]')).not.toBeNull();
    click($('[data-hand-back]')!);
    expect($('[data-u4-hand]')).toBeNull(); expect($('[data-u4-end-ask]')).not.toBeNull();
  });
  const MH = { handover_id: 'h1', from_robot_id: 'r7', to_robot_id: 'r8', from_run_id: 'run1', to_run_id: 'run9', scenario_id: 's1', scenario_version: 1, scenario_name: '순찰 A', start_idx: 1, points: [] };
  const ev = (code: string, data: object) => act(() => { w.recv({ t: 'event', code, robot: 'r7', data }); });
  it('202 = 아직 놓지 않음 · 「넘기는 중」 잠금 · 두 번 눌러도 한 번 · 사건 RUN_HANDOVER 에서 lease.release + 섬 「Go2-8 이 순찰 A를 이어 받았습니다」', async () => {
    ready();
    const s = serverHand();
    openPick();
    const n0 = w.sent.length;
    click($('[data-hand-go]')!); click($('[data-hand-go]')!);
    expect(hand).toHaveBeenCalledTimes(1);
    expect(hand!.mock.calls[0][0]).toBe('r7');
    expect(hand!.mock.calls[0][1]).toEqual({ to_robot_id: 'r8', lease_id: expect.any(String) });
    await s.ok(MH);
    tick(5_000);
    expect($('[data-hand-go]')!.hasAttribute('disabled')).toBe(true); expect($('[data-hand-back]')!.hasAttribute('disabled')).toBe(true);
    expect($('[data-hand-go]')!.textContent).toBe('넘기는 중');
    act(() => { (box.querySelector('.veil') as HTMLElement).click(); }); expect($('[data-u4-hand]')).not.toBeNull();   // 기다리는 동안 바깥 눌러도 닫히지 않음
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);   // 202 는 받음일 뿐
    ev('RUN_HANDOVER', { ...MH, return_code: null });
    expect(sentOf(n0).filter((m) => m.t === 'lease.release').map((m) => m.robot)).toEqual(['r7']);
    expect($('[data-u4-hand]')).toBeNull(); expect($('.right[data-u4-zoom]')).toBeNull();
    expect($('[data-u4-alert] [data-u4-isle-note]')!.textContent).toBe('Go2-8 이 순찰 A를 이어 받았습니다Go2-7 은 충전 자리로');   // W176: 설명 줄 = 넘긴 로봇이 충전 자리로(승인 그림 s7)
    ev('RUN_HANDOVER', { ...MH, return_code: null });
    tick(PEEK_MS - 50); expect($('[data-u4-alert] [data-u4-isle-note]')).not.toBeNull();   // 같은 넘김(handover_id)은 다시 펼치지 않음
    tick(100); expect($('[data-u4-alert] [data-u4-isle-note]')).toBeNull();
    expect(document.querySelector('[data-bell-local]')!.textContent).toContain('Go2-8 이 순찰 A를 이어 받았습니다');   // 4 초 뒤 접혀도 종에 남음(W111)
    expect(sentOf(n0).filter((m) => m.t === 'lease.release')).toHaveLength(1);
  });
  it('사건이 10 초 안에 안 오면 상태 묻기: PENDING = 다시 · DONE = release · return_code 있으면 충전 자리로 못 보냄 한 줄', async () => {
    ready();
    const s = serverHand();
    const answers: unknown[] = [{ ...MH, state: 'PENDING' }, { ...MH, state: 'DONE', return_code: 'LEASE_MISMATCH' }];
    const st = vi.spyOn(api, 'handoverState').mockImplementation(() => Promise.resolve(answers.shift()));
    openPick(); const n0 = w.sent.length;
    click($('[data-hand-go]')!); await s.ok(MH);
    tick(9_900); expect(st).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(200); await Promise.resolve(); await Promise.resolve(); });
    expect(st).toHaveBeenCalledTimes(1); expect(st.mock.calls[0].slice(0, 2)).toEqual(['r7', 'h1']);
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
    await act(async () => { vi.advanceTimersByTime(3_100); await Promise.resolve(); await Promise.resolve(); });
    expect(st).toHaveBeenCalledTimes(2);
    expect(sentOf(n0).filter((m) => m.t === 'lease.release')).toHaveLength(1);
    expect($('[data-u4-alert] [data-u4-isle-note]')!.textContent).toBe('Go2-8 이 순찰 A를 이어 받았습니다Go2-7을 충전 자리로 보내지 못했습니다');   // 제목 + 설명 줄(충전 자리로 못 보냄)
    expect($('[data-u4-alert]')!.getAttribute('data-u4-alert-tone')).toBe('done');
    st.mockRestore();
  });
  it('덤 둘째 · 실기 받는 로봇(wait_start) = 창 안 「시작을 기다립니다」 · 넘기기 자리에 「시작」 · 누르면 POST start(조종권) · 사건에서 release', async () => {
    ready();
    const s = serverHand();
    const go = vi.spyOn(api, 'handoverStart').mockImplementation(() => Promise.resolve({ ...MH, state: 'PENDING' }));
    openPick(); const n0 = w.sent.length;
    click($('[data-hand-go]')!); await s.ok({ ...MH, wait_start: true });
    expect($('[data-hand-wait]')!.textContent).toBe(handWait('Go2-8'));
    expect($('.hsub')!.textContent).toBe(HAND_WAIT_SUB);
    expect($$('[data-u4-hand] .endopts.hbtns button').map((b) => b.className)).toEqual(['fld', 'btnp']);   // 넘기기 단추와 같은 꼴 · 같은 자리
    expect($('[data-hand-start]')!.textContent).toBe(HAND_START);
    expect($('[data-u4-alert] [data-u4-isle-note]')!.textContent).toContain(handWait('Go2-8'));
    act(() => { (box.querySelector('.veil') as HTMLElement).click(); }); expect($('[data-u4-hand]')).not.toBeNull();   // 기다리는 동안 창 안 닫힘
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
    await act(async () => { click($('[data-hand-start]')!); click($('[data-hand-start]')!); await Promise.resolve(); await Promise.resolve(); });
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0].slice(0, 3)).toEqual(['r7', 'h1', { lease_id: expect.any(String) }]);
    expect($('[data-hand-wait]')).toBeNull(); expect($('[data-hand-go]')!.textContent).toBe('넘기는 중');
    ev('RUN_HANDOVER', { ...MH, return_code: null });
    expect(sentOf(n0).filter((m) => m.t === 'lease.release').map((m) => m.robot)).toEqual(['r7']);
    expect($('[data-u4-hand]')).toBeNull();
    go.mockRestore();
  });
  it('덤 둘째 · 시작을 안 누르면 상태 묻기 FAILED START_TIMEOUT = 까닭 · 쥔 채', async () => {
    ready();
    const s = serverHand();
    const answers: unknown[] = [{ ...MH, state: 'WAITING_START', wait_start: true }, { ...MH, state: 'FAILED', reason: 'START_TIMEOUT' }];
    const st = vi.spyOn(api, 'handoverState').mockImplementation(() => Promise.resolve(answers.shift()));
    openPick(); const n0 = w.sent.length;
    click($('[data-hand-go]')!); await s.ok({ ...MH, wait_start: true });
    await act(async () => { vi.advanceTimersByTime(HAND_WAIT_POLL_MS + 10); await Promise.resolve(); await Promise.resolve(); });
    expect(st).toHaveBeenCalledTimes(1); expect($('[data-hand-start]')).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(HAND_WAIT_POLL_MS + 10); await Promise.resolve(); await Promise.resolve(); });
    expect(st).toHaveBeenCalledTimes(2);
    expect($('[data-hand-why]')!.textContent).toBe(handSay('START_TIMEOUT', undefined, 'Go2-7', 'Go2-8'));
    expect($('[data-hand-start]')).toBeNull();
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
    st.mockRestore();
  });
  it('상태 묻기 404 HANDOVER_UNKNOWN = 결과 모름 경고 · 쥔 채 · FAILED = 까닭 · 쥔 채', async () => {
    ready();
    let s = serverHand();
    const st = vi.spyOn(api, 'handoverState').mockImplementation(() => Promise.reject(new ApiFail(404, 'HANDOVER_UNKNOWN', 'x', true)));
    openPick(); const n0 = w.sent.length;
    click($('[data-hand-go]')!); await s.ok(MH);
    await act(async () => { vi.advanceTimersByTime(10_100); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect($('[data-hand-why]')!.textContent).toBe(HAND_UNKNOWN); expect($('[data-u4-alert] [data-u4-isle-note]')!.textContent).toBe(HAND_UNKNOWN);
    expect($('[data-hand-go]')!.hasAttribute('disabled')).toBe(false);
    hand!.mockRestore(); s = serverHand();
    st.mockImplementation(() => Promise.resolve({ ...MH, handover_id: 'h2', state: 'FAILED', reason: 'HANDOVER_TARGET_OFFLINE' }));
    click($('[data-hand-go]')!); await s.ok({ ...MH, handover_id: 'h2' });
    await act(async () => { vi.advanceTimersByTime(10_100); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect($('[data-hand-why]')!.textContent).toBe('Go2-8 연결이 끊겨 넘길 수 없습니다');
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
    st.mockRestore();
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
  it('B 화면 RUN_HANDOVER_RECEIVED = 섬 알림 · 상관없는 넘김은 없음 · RUN_HANDOVER_FAILED = 까닭(쥔 채)', async () => {
    ready();
    act(() => { w.recv({ t: 'event', code: 'RUN_HANDOVER_RECEIVED', data: { handover_id: 'h5', from_robot_id: 'r8', to_robot_id: 'r7', to_run_id: 'run5', scenario_name: '가스 점검' } }); });
    expect($('[data-u4-alert] [data-u4-isle-note]')!.textContent).toBe('Go2-7 이 가스 점검을 이어 받았습니다Go2-8 은 충전 자리로');   // W176: 넘긴 로봇(Go2-8)이 충전 자리로
    tick(PEEK_MS + 10);
    act(() => { w.recv({ t: 'event', code: 'RUN_HANDOVER_RECEIVED', data: { handover_id: 'h6', from_robot_id: 'r3', to_robot_id: 'r1', scenario_name: '가스 점검' } }); });
    expect($('[data-u4-alert] [data-u4-isle-note]')).toBeNull();   // 이 화면 로봇과 상관없는 넘김
    const s = serverHand();
    openPick(); const n0 = w.sent.length;
    click($('[data-hand-go]')!); await s.ok(MH);
    ev('RUN_HANDOVER_FAILED', { ...MH, reason: 'HANDOVER_TARGET_MAP' });
    expect($('[data-hand-why]')!.textContent).toBe('Go2-8 은 다른 지도에 있어 넘길 수 없습니다');
    expect($('[data-u4-alert] [data-u4-isle-note]')!.textContent).toBe('Go2-8 은 다른 지도에 있어 넘길 수 없습니다');
    expect($('[data-hand-go]')!.hasAttribute('disabled')).toBe(false);
    expect(sentOf(n0).some((m) => m.t === 'lease.release')).toBe(false);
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

// 팀장 12/04 00:24: 넘기는 중 고른 줄 그대로 · 넘긴 로봇 카드 「충전 자리로 가는 중」 (시안 s6_hand_pick · s6_hand_done)
describe('넘기는 중 고른 줄 · 넘긴 로봇 카드 글', () => {
  it('보내는 동안 목록이 바뀌어도(받은 로봇이 대기에서 빠짐) 누른 때의 줄과 고른 로봇이 그대로', async () => {
    const { HandoverPick } = await import('../screens/u4/handover');
    const box = document.createElement('div'); document.body.appendChild(box); const root = createRoot(box);
    const from = R({ id: 'a', name: 'K-33' }), k31 = { id: 'b', name: 'K-31', battery: 94, dist: 2 }, k32 = { id: 'c', name: 'K-32', battery: 94, dist: 12 };
    const go = vi.fn();
    const draw = (rows: typeof k31[], busy: boolean) => act(() => { root.render(<HandoverPick from={from} rows={rows} busy={busy} why="" back={() => {}} go={go} />); });
    draw([k31, k32], false);
    act(() => { (box.querySelector('[data-hand-go]') as HTMLElement).click(); });
    expect(go).toHaveBeenCalledWith(k31);
    draw([k32], true);   // K-31 이 받아서 대기 줄에서 빠짐
    expect([...box.querySelectorAll('[data-hand-row]')].map((x) => x.getAttribute('data-hand-row'))).toEqual(['b', 'c']);
    expect(box.querySelector('.hrow.on')!.getAttribute('data-hand-row')).toBe('b');
    draw([k32], false);   // 끝나면 지금 목록
    expect([...box.querySelectorAll('[data-hand-row]')].map((x) => x.getAttribute('data-hand-row'))).toEqual(['c']);
    act(() => root.unmount()); box.remove();
  });
  it('넘긴 로봇 카드 줄 = 시안 「가스 점검은 K-05 가 12 / 30 부터」 · 그 run 동안만', async () => {
    const { handLine, handedOf, showHandover, HAND_HOME_GO } = await import('../screens/u4/handover');
    resetHandover();
    expect(HAND_HOME_GO).toBe('충전 자리로 가는 중');
    expect(handLine('가스 점검', 'K-05', 12, 30)).toBe('가스 점검은 K-05 가 12 / 30 부터');
    showHandover({ handover_id: 'h1', from_robot_id: 'a', to_robot_id: 'b', from_run_id: 'run1', scenario_name: '가스 점검', start_idx: 11 }, (id) => (id === 'b' ? 'K-05' : 'K-03'));
    expect(handedOf('a', 'run1')).toMatchObject({ to: 'K-05', mission: '가스 점검', at: 11 });
    expect(handedOf('a', 'run2')).toBeNull();
    resetHandover();
  });
});

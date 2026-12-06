// W111 (팀장 21:52 승인안 s7_alert_*): 로봇 탭 알림 한 자리 = 로봇 뷰 위 가운데 알림 섬.
// 정지 · 경고 = 풀릴 때까지 펼친 채 · 주의 = ISLAND_CAUTION_MS 펼친 뒤 알약 · 조종권 = 알약 · 넘기기 완료(pushIsland done) = 4 초 펼친 뒤 접힘 + 종 · 정보 = 로봇 뷰 아래 한 줄
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { WALK_MIN_SPEED } from '../proto/u5';
import { ISLAND_CAUTION_MS, ISLAND_DONE_MS, clearLocalBell, pushIsland } from '../proto/toasts';
import { ISLE_GROW_AT } from '../screens/u4/island';
import { LEASE_HELD, LEASE_MINE } from '../screens/u4/robotu4';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
  clearLocalBell();
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); clearLocalBell(); });
function mount(user: string, robots: Robot[]) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const pick = (name: string) => click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === name)!);
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
const isle = () => $('[data-u4-alert]')!;
const form = () => isle().getAttribute('data-u4-alert'), tone = () => isle().getAttribute('data-u4-alert-tone');
const open = (user = 'u-park') => { mount(user, ON); serve('r7', 'r3', 'r1'); pick('Go2-7'); expect($('.right[data-u4-zoom]')).toBeNull(); };

describe('W111 알림 섬 한 자리(로봇 탭)', () => {
  it('자리: 3D 칸 안 · 옛 자리(조이스틱 칸 위 글 · 3D 칸 왼쪽 위 상자 · 말풍선 · 머리 줄 조종자 · 정지 잠금 칩 · ztoast) 없음', () => {
    open();
    expect(isle().closest('.stage3d')).not.toBeNull();
    expect($('.deck .why')).toBeNull(); expect($('[data-u4-leftcol] [data-a23="stop-line"]')).toBeNull(); expect($('.stage3d .bub')).toBeNull();
    expect($('[data-cell="holder"]')).toBeNull(); expect($('.lockcell')).toBeNull(); expect($('[data-u4-toast]')).toBeNull();
    expect(box.querySelectorAll('[data-u4-alert]')).toHaveLength(1);   // 섬은 하나(W108 .ipeek 없앰)
    expect($('[data-island-peek]')).toBeNull();
  });
  it('정지: 펼친 채 · 시간이 지나도 사라지지 않음 · 풀리면 접힘', () => {
    open();
    act(() => { push('r7', { status: 'STOP_LATCHED', latched: true, stop_gen: 2, stop_applied: true, applied: [0, 0, 0], speed: 0, latch_reason: 'USER_STOP' } as never); });
    expect(form()).toBe('full'); expect(tone()).toBe('stop');
    expect($('[data-u4-alert] [data-u4-isle-hold]')!.textContent).toContain('정지 잠금');
    tick(30_000);
    expect(form()).toBe('full'); expect(tone()).toBe('stop');
    act(() => { push('r7', { status: 'IDLE', latched: false } as never); });
    expect($('[data-u4-alert] [data-u4-isle-hold]')).toBeNull();
  });
  it('주의: 알약으로 내려와 ISLE_GROW_AT 뒤 펼침 → ISLAND_CAUTION_MS 뒤 알약(남음) · 팀장 12/03 12:07 「작게 시작해 커졌다가 돌아옴」', () => {
    open('u-lee');
    act(() => { push('r7', { latched: false }); w.recv({ ...lease('r7', PARK, null), lease_actions: 'request' }); });
    expect(tone()).toBe('caution');   // 처음 꼴: 이미 펼친 섬이면 그대로 · 아니면 알약(useIslandExpand)
    tick(ISLE_GROW_AT + 50);
    expect(form()).toBe('full');
    expect($('[data-u4-alert] [data-u4-drive-why]')!.textContent).toContain('조종하려면 조종권 요청을 누르세요');
    tick(ISLAND_CAUTION_MS);
    expect(form()).toBe('pill'); expect(tone()).toBe('caution');
    expect($('[data-u4-alert] [data-u4-drive-why]')).not.toBeNull();   // 알약으로 남음(사라지지 않음)
  });
  it('조종권: 내 조종 = 알약 「내가 조종 중」(머리 줄 칩 대신)', () => {
    open();
    act(() => { w.recv({ ...lease('r7', PARK, 'LP'), lease_actions: 'none' }); push('r7', { latched: false }); });
    if ($('.right[data-u4-zoom]')) click($('[data-u4-zback]')!);
    tick(ISLAND_CAUTION_MS + 50);
    expect($('[data-u4-isle-lease]')!.textContent).toBe(LEASE_HELD);   // 조종권만 · 입력 없음(서버 lease.driving 아님) = 「내 조종권」(Codex UI3 2)
    expect(LEASE_MINE).toBe('내가 조종 중');   // lease.driving 참일 때 글(목록 「조종 중」 과 같은 기준)
    expect(form()).toBe('pill');
  });
  it('정보: 로봇 뷰 아래 한 줄(foot) · 리모컨은 섬 알약', () => {
    open();
    act(() => { push('r7', { devices: [{ key: 'go2-drive-input', kind: 'OTHER', label: '리모컨 조종 중', state: 'OK' }] as never, speed: WALK_MIN_SPEED + 0.2 } as never); });
    expect($('.stage3d .foot [data-u4-whyb="mode"]')!.textContent).toContain('걷는 중 · 멈춘 뒤 바꾸기');
    expect($('[data-u4-alert] [data-u4-whyb="drive"]')!.textContent).toBe('리모컨으로 조종 중입니다.');
  });
  it('손 리모컨 조종 중 줄(에이전트 go2-remote-control · 12/03): 정지 잠금 중 · 까닭 줄이 「비상정지」 여도 섬에 리모컨 조종', () => {
    open();
    act(() => { push('r7', { latched: true, devices: [{ key: 'go2-drive-input', kind: 'OTHER', label: '비상정지가 걸려 있습니다', state: 'OK' },
      { key: 'go2-remote-control', kind: 'OTHER', label: '리모컨으로 조종 중', state: 'OK' }] as never } as never); });
    expect($('[data-u4-alert] [data-u4-whyb="drive"]')!.textContent).toBe('리모컨으로 조종 중입니다.');
    act(() => { push('r7', { latched: true, devices: [{ key: 'go2-drive-input', kind: 'OTHER', label: '비상정지가 걸려 있습니다', state: 'OK' }] as never } as never); });
    expect($('[data-u4-alert] [data-u4-whyb="drive"]')).toBeNull();   // 놓고 거두면(줄 빠짐) 알약도 빠짐
  });
  it('넘기기 완료(pushIsland done): 펼침 → 4 초 뒤 접힘 · 종에 남음 · 다른 로봇 알림은 안 펼침', () => {
    open(); act(() => { push('r7', { latched: false }); });
    act(() => { pushIsland('r3', { tone: 'done', title: '다른 로봇 알림' }); });
    expect($('[data-u4-isle-note]')).toBeNull();
    act(() => { pushIsland('r7', { tone: 'done', title: 'K-05 가 가스 점검을 이어 받았습니다', sub: 'K-03 은 충전 자리로 가는 중' }); });
    expect(form()).toBe('full'); expect(tone()).toBe('done');
    expect($('[data-u4-isle-note]')!.textContent).toBe('K-05 가 가스 점검을 이어 받았습니다K-03 은 충전 자리로 가는 중');
    tick(ISLAND_DONE_MS - 100); expect($('[data-u4-isle-note]')).not.toBeNull();
    tick(200); expect($('[data-u4-isle-note]')).toBeNull();
    const bell = document.querySelector('[data-bell-local]')!;
    expect(bell.textContent).toContain('K-05 가 가스 점검을 이어 받았습니다'); expect(bell.textContent).toContain('다른 로봇 알림');
  });
});

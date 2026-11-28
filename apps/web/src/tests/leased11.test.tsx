// D11 조종권 단추(REQ-lead-1129-0524 · W2-lease-contract-1129): 단추는 서버 lease_actions 로만 켬, 웹에서 규칙을 계산하지 않음.
// 가짜 응답 시험(서버 77a4adbe 묶음 재기동 전). 받는 쪽: lease.requested(route OWNER|ADMIN) = 허가 · 거절 창 · 30 s 세기
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, fail, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import u4css from '../screens/u4/u4.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' }, LEE = { id: 'u-lee', name: '이OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
function mount(user: string, robots: Robot[] = ON) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
/** 서버 lease 프레임 + 받는 사람별 lease_actions(계약 메모) */
const leaseA = (r: string, holder: Parameters<typeof lease>[1], id: string | null, actions?: string, cause?: string) =>
  ({ ...lease(r, holder, id), ...(actions ? { lease_actions: actions } : {}), ...(cause ? { cause } : {}) });
let reply: (m: Record<string, unknown>) => unknown = () => ({ ok: true });
function serve(...ids: string[]) {
  w = rtSock(); st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ...(reply(m) as object) }); };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const btn = () => $('[data-u4-lease]');
const sent = (t: string) => w.of(t);

describe('D11 조종권 단추 = 서버 lease_actions 그대로', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  it('request · cancel · recall · return 글과 보낼 메시지 · none 이면 단추 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'request')); });
    expect(btn()!.getAttribute('data-u4-lease')).toBe('request');
    expect(btn()!.textContent).toBe('조종권 요청');
    click(btn()!);
    expect(sent('lease.request').map((m) => m.robot)).toEqual(['r7']);

    act(() => { w.recv(leaseA('r7', LEE, null, 'cancel')); });
    expect(btn()!.textContent).toBe('요청 취소');
    click(btn()!);
    expect(sent('lease.cancel').map((m) => m.robot)).toEqual(['r7']);

    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    expect(btn()!.textContent).toBe('조종권 회수');
    click(btn()!);
    expect(sent('lease.recall').map((m) => m.robot)).toEqual(['r7']);

    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'return')); });
    expect(btn()!.textContent).toBe('돌려주기');
    click(btn()!);
    expect(sent('lease.return').map((m) => m.robot)).toEqual(['r7']);

    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'none')); });
    expect(btn()).toBeNull();
  });
  it('lease_actions 를 모르는 값 · 없는 옛 서버면 단추 없음(웹이 규칙을 따로 만들지 않음)', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null)); });
    expect(btn()).toBeNull();
    act(() => { w.recv(leaseA('r7', LEE, null, 'steal')); });
    expect(btn()).toBeNull();
  });
  it('정지 잠금(조종 칸 흐림) 중에도 돌려주기 단추는 누를 수 있음(css 예외)', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'return')); });
    push('r7', { latched: true });
    expect($('.ctl.dim')).not.toBeNull();
    expect(btn()!.closest('.ctl')).not.toBeNull();
    expect(btn()!.getAttribute('aria-disabled')).toBeNull();
    expect(u4css).toContain('.u4 .ctl.dim .btn.lease{opacity:1;pointer-events:auto;filter:none}');
    click(btn()!);
    expect(sent('lease.return').map((m) => m.robot)).toEqual(['r7']);
  });
  it('새 오류 code 는 한국어 안내 · 담당자가 되찾으면(owner_takeover) 알림', () => {
    reply = (m) => (m.t === 'lease.recall' ? fail('LEASE_NOT_RECALLED') : m.t === 'lease.request' ? fail('LEASE_NO_APPROVER') : { ok: true });
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'request')); });
    click(btn()!);
    expect(box.textContent).toContain('허가할 담당자 · 총괄이 접속해 있지 않아 요청을 보낼 수 없습니다.');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    click(btn()!);
    expect(box.textContent).toContain('회수하지 못했습니다');
    act(() => { w.recv(leaseA('r7', PARK, 'L5', 'none')); });
    act(() => { w.recv(leaseA('r7', LEE, null, 'request', 'owner_takeover')); });
    expect(box.textContent).toContain('담당자가 조종권을 되찾았습니다.');
  });
});

describe('D11 받는 쪽: lease.requested route OWNER | ADMIN = 허가 · 거절 창 (조종권이 없어도) · 30 s 세기', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  it('총괄이 조종 중이 아니어도 ADMIN 경로 요청이면 창이 뜨고 허가 = lease.respond accept', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    const exp = new Date(Date.now() + 30_000).toISOString();
    act(() => { w.recv({ t: 'lease.requested', robot: 'r7', request_id: 'q1', route: 'ADMIN', requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' }, expires_at: exp }); });
    const ask = $('[data-takeover-ask]');
    expect(ask).not.toBeNull();
    expect(ask!.textContent).toContain('30 초');
    tick(1000);
    expect($('[data-takeover-ask]')!.textContent).toContain('29 초');
    act(() => { ($('[data-give]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(sent('lease.respond').map((m) => [m.request_id, m.accept])).toEqual([['q1', true]]);
  });
  it('route 없는 옛 요청은 지금처럼 조종 중일 때만', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null)); });
    act(() => { w.recv({ t: 'lease.requested', robot: 'r7', request_id: 'q2', requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + 10_000).toISOString() }); });
    expect($('[data-takeover-ask]')).toBeNull();
  });
});

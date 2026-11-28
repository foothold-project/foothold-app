// D11 Codex 검토 일곱(fb09d372 · lead 07:15): 서버(local/lease-owner-1129) 실제 프레임 차례로 시험. 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { FAIL_TEXT, USE_RECALL, rt } from '../rt';
import { leaseGate } from '../screens/missionrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' }, LEE = { id: 'u-lee', name: '이OO' }, KIM = { id: 'u-kim', name: '김OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });
function mount(user: string, robots: Robot[], phone = false, hash = '#/fleet') {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const leaseA = (r: string, holder: Parameters<typeof lease>[1], id: string | null, actions?: string, cause?: string) =>
  ({ ...lease(r, holder, id), ...(actions ? { lease_actions: actions } : {}), ...(cause ? { cause } : {}) });
let reply: (m: Record<string, unknown>) => unknown = () => ({ ok: true });
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ...(reply(m) as object) }); };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const pick = (name: string) => click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === name)!);
const btn = () => $('[data-u4-lease]');
const ON = (extra: Partial<Robot> = {}) => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, ...extra } : r));
beforeEach(() => { reply = () => ({ ok: true }); });

describe('[P1] 담당 아닌 운영자도 요청 길이 보임: 목록 RobotSummary.lease_actions 가 첫 값', () => {
  it('구독 안 한 남의 로봇(lease 프레임 없음)도 목록 값 request 로 단추 · 누르면 lease.request', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    expect(btn()?.getAttribute('data-u4-lease')).toBe('request');
    click(btn()!);
    expect(w.of('lease.request').map((m) => m.robot)).toEqual(['r7']);
  });
  it('lease 프레임이 오면 그 값이 목록 값보다 앞섬', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, null, 'none')); });
    expect(btn()).toBeNull();
  });
});

describe('[P2] 요청 시작 · 끝에 단추가 다시 그려짐(서버 차례: reply · 그 연결에만 lease 프레임)', () => {
  it('서버가 lease 프레임을 보냄: request → cancel → (DECLINED 결과 · lease 프레임) → request', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    reply = (m) => { if (m.t === 'lease.request') queueMicrotask(() => w.recv(leaseA('r7', PARK, null, 'cancel'))); return { ok: true }; };
    click(btn()!);
    act(() => {});
    expect(btn()?.getAttribute('data-u4-lease')).toBe('cancel');
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'DECLINED' }); w.recv(leaseA('r7', PARK, null, 'request')); });
    expect(btn()?.getAttribute('data-u4-lease')).toBe('request');
  });
  it('lease 프레임이 없어도(옛 서버 · 끊긴 프레임): 요청 접수 = cancel, 결과(TIMEOUT) = request', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    expect(btn()?.getAttribute('data-u4-lease')).toBe('cancel');
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'TIMEOUT' }); });
    expect(btn()?.getAttribute('data-u4-lease')).toBe('request');
  });
});

describe('[P2] 담당자가 되찾음 알림: 원인 없는 lease-null 방송 뒤 원인 붙은 프레임', () => {
  it('구독 중인 옛 조종권자(PARK 이 남의 로봇 r3 을 쥠)에게 두 프레임 차례 → 알림', () => {
    mount('u-park', ON());
    serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'none')); });
    expect(rt.get('r7').lease).toBe('L9');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); w.recv(leaseA('r7', null, null, 'none', 'owner_takeover')); });
    expect(rt.get('r7').notice).toBe('담당자가 조종권을 되찾았습니다. 보는 중입니다.');
  });
});

describe('[P2] 회수는 정지 확인 성공 · 실패까지 따라감', () => {
  it('회수 접수 = 진행 중(단추 회수 중 · 눌림 없음) · STOP_CONFIRM_FAILED 결과 = 실패 글', () => {
    mount('u-kim', ON());
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    click(btn()!);
    expect(w.of('lease.recall').length).toBe(1);
    expect(btn()?.textContent).toBe('회수 중…');
    expect(btn()?.getAttribute('aria-disabled')).toBe('true');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    expect(rt.get('r7').notice).toBe(FAIL_TEXT);
    expect(rt.get('r7').busy).toBeNull();
  });
  it('회수 성공 = 내 lease 로 끝', () => {
    mount('u-kim', ON());
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    click(btn()!);
    act(() => { w.recv(leaseA('r7', null, null, 'none')); w.recv(leaseA('r7', KIM, 'LK', 'return')); });
    expect(rt.get('r7').lease).toBe('LK');
    expect(rt.get('r7').busy).toBeNull();
    expect(btn()?.textContent).toBe('돌려주기');
  });
});

describe('[P1] 담당자가 조종 시작하면 lease.take(남이 쥐어도 · 요청 아님)', () => {
  it('PC 로봇 탭: 남(LEE)이 쥔 내 로봇 r7 → lease.take', () => {
    mount('u-park', ON());
    serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'none')); });
    click($('[data-u4-drive]')!);
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
    expect(w.of('lease.request')).toEqual([]);
  });
  it('폰 조종: 남이 쥔 내 로봇 → lease.take', () => {
    mount('u-park', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/drive/r7');
    serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'none')); });
    click($('.u1-go')!);
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
    expect(w.of('lease.request')).toEqual([]);
  });
  it('담당 아닌 사람은 그대로 요청(남이 쥠)', () => {
    mount('u-lee', ON());
    serve('r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, null, 'request')); });
    rt.take('r7');   // 화면 단추가 아니어도: take 가 LEASE_HELD 를 받으면 비담당자는 요청으로
    expect(w.of('lease.take').length).toBe(1);
  });
});

describe('[P2] 폰 허가 요청 창은 조종 화면 밖에서도', () => {
  it('담당자가 로봇 연결 목록(#/drive)에 있어도 OWNER 경로 요청 창', () => {
    mount('u-park', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/drive');
    serve('r7');
    act(() => { w.recv({ t: 'lease.requested', robot: 'r7', request_id: 'qp', route: 'OWNER', requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + 30_000).toISOString() }); });
    expect($('[data-takeover]')).not.toBeNull();
    act(() => { $('[data-ask="give"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(w.of('lease.respond')).toMatchObject([{ robot: 'r7', request_id: 'qp', accept: true }]);
  });
});

describe('[P2] 폰 돌려주기 전 누르던 입력 지움(neutral)', () => {
  it('누른 채 돌려주기 → 다음 틱에도 0 이 아닌 cmd 없음', () => {
    mount('u-kim', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/drive/r7');
    serve('r7');
    act(() => { w.recv(leaseA('r7', KIM, 'LK', 'return')); push('r7', { latched: false }); });
    tick(100);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' })); });
    tick(200);
    const before = w.of('cmd').length;
    click($('[data-u1-lease]')!);
    tick(300);
    const after = w.of('cmd').slice(before).map((m) => m.axes as number[]);
    expect(w.of('lease.return').length).toBe(1);
    expect(after.every((a) => a.every((x) => x === 0))).toBe(true);
  });
});

describe('총괄은 요청하지 않음(lead 07:28): 남이 쥐면 조종 시작은 막고 「조종권 회수」 한 줄 · 단추는 lease_actions 대로', () => {
  it('PC 로봇 탭: lease_actions recall · 조종 시작을 눌러도 lease.request · lease.take 없음', () => {
    mount('u-kim', ON());
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-u4-drive-why]')?.textContent).toBe(USE_RECALL);
    click($('[data-u4-drive]')!);
    expect(w.of('lease.request')).toEqual([]);
    expect(w.of('lease.take')).toEqual([]);
    expect(btn()?.getAttribute('data-u4-lease')).toBe('recall');
  });
  it('rt.take 가 LEASE_HELD 를 받아도 총괄 · 담당자는 요청으로 바꾸지 않음', () => {
    mount('u-kim', ON());
    serve('r7', 'r3', 'r1');
    reply = (m) => (m.t === 'lease.take' ? { ok: false, error: { code: 'LEASE_HELD', message: '', detail: {} } } : { ok: true });
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    act(() => rt.take('r7', false));
    expect(w.of('lease.request')).toEqual([]);
  });
});

describe('D11 A(lead 07:31 · 07:32): 담당 아닌 운영자 요청 → 허가 → 실제 조종 → 끝나면 0 · 떼기', () => {
  it('요청 진행 중 조각을 붙이고, 내 lease_id 프레임이 오면 쥐고(돌려주지 않음) 구독, 끝나면 떼고 구독도 뺌', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    expect($('.right[data-u4-can]')).toBeNull();                       // 보기만
    click(btn()!);
    expect($('.right[data-u4-can]')).not.toBeNull();                   // 요청 진행 중 = 조각을 붙임(허가 뒤 lease 를 놓치지 않게)
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee', 'none')); w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
    expect(rt.get('r7').lease).toBe('L-lee');
    expect(w.of('hidden')).toEqual([]);
    expect(w.of('sub').pop()!.robots).toContain('r7');
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).toBe('mine');
    act(() => { push('r7', { latched: false }); });
    tick(200);
    const before = w.of('cmd').length;
    act(() => { w.recv(leaseA('r7', KIM, null, 'request')); });            // 회수 · 돌려줌 · 시간 끝 = 내 lease 없음
    tick(300);
    expect(w.of('cmd').length).toBe(before);                           // 끝난 뒤 cmd 없음
    expect($('.right[data-u4-can]')).toBeNull();                       // 조각을 뗌
    expect(w.of('sub').pop()!.robots).not.toContain('r7');
  });
});

describe('임무 화면 조종권 단추(lead 07:28): 담당자 take · 담당 아닌 운영자 request · 총괄 lease_actions', () => {
  const R = { id: 'r9', name: 'S-9', owner: 'u-park', battery: 80, online: true, seenAt: '', status: 'IDLE', sim: true } as Robot;
  const PK = USERS.find((u) => u.id === 'u-park')!, LE = USERS.find((u) => u.id === 'u-lee')!, KM = USERS.find((u) => u.id === 'u-kim')!;
  const L = (p: Partial<ReturnType<typeof rt.get>>) => ({ ...rt.get('none'), ...p });
  const USER = { type: 'USER' as const, id: 'u-lee', name: '이OO' };
  it('담당자: 남이 쥐어도 되찾기(take)', () => {
    expect(leaseGate(L({ holder: USER }), R, PK)).toMatchObject({ op: 'take', label: '조종권 되찾기' });
    expect(leaseGate(L({ holder: null }), R, PK)).toMatchObject({ op: 'take', label: '조종권 잡기' });
  });
  it('담당 아닌 운영자: 비었든 쥐었든 요청', () => {
    expect(leaseGate(L({ holder: { ...USER, id: 'u-park', name: '박OO' } }), R, LE)).toMatchObject({ op: 'request', label: '조종권 요청' });
    expect(leaseGate(L({ holder: null }), R, LE)).toMatchObject({ op: 'request' });
    expect(leaseGate(L({ holder: null, outgoing: { until: 1 } }), R, LE)).toMatchObject({ op: 'request', busy: true });
  });
  it('총괄: lease_actions 대로(recall · return) · 남이 쥐었는데 recall 이 아니면 단추 없음 · 비었으면 잡기', () => {
    expect(leaseGate(L({ holder: USER, actions: 'recall' }), R, KM)).toMatchObject({ op: 'recall', label: '조종권 회수' });
    expect(leaseGate(L({ holder: USER, actions: 'recall', busy: 'take' }), R, KM)).toMatchObject({ op: 'recall', busy: true });
    expect(leaseGate(L({ holder: USER, actions: 'none' }), R, KM)).toBeNull();
    expect(leaseGate(L({ holder: null }), R, KM)).toMatchObject({ op: 'take' });
  });
});

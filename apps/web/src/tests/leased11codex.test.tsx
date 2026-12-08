// D11 Codex 검토 일곱(fb09d372 · lead 07:15): 서버(local/lease-owner-1129) 실제 프레임 차례로 시험. 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenLeaseResult, ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
/** 정지 확인 근거(stop_applied true)를 갖춘 상태가 기본(05 API 「사람 STOP 확인은 true 일 때만」 · 「다시 시작」 은 확인 뒤에만 · 조정 14:49) */
const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
import { simTune } from '../phone';
import { api } from '../api';
import { CHIEF_DECLINED, DECLINE_TEXT, FAIL_TEXT, USE_RECALL, rt } from '../rt';
import { en } from '../lang';
import { leaseGate } from '../screens/missionrun';
import { LENT_BLOCKED } from '../screens/u4/robotu4';
import { DRIVE_BLOCKED } from '../screens/fleet';
import u4css from '../screens/u4/u4.css?raw';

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
// A4(조정 21:13): 「조종권 요청」 은 기간 창을 먼저 연다 → 이 파일의 요청 흐름 시험은 기간 1 시간을 고른 것으로 이어 감(기간 창 자체는 a4duration.test)
const click = (el: Element) => { act(() => { (el as HTMLElement).click(); }); const d = document.querySelector<HTMLElement>('[data-duration-pick="H1"]'); if (d) act(() => { d.click(); }); };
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
/** 회수로 쥔 조종권을 돌려주는 단추 = 「조종 끝내기」(팀장 12/02 15:20 · 따로 돌려주기 단추 없음) */
const endBtn = () => $('[data-u4-drive="mine"]');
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
    expect(btn()).toBeNull(); expect(endBtn()?.textContent).toContain('조종 끝내기');
  });
});

describe('[P1] 담당자가 조종 시작하면 lease.take(남이 쥐어도 · 요청 아님)', () => {
  it('PC 로봇 탭: 남(LEE)이 쥔 내 로봇 r7 → 조종 단추는 흐림 · 보냄 0 (D11 lead 16:21 결정 나 · 서버는 담당자에게 되찾기를 주지 않음)', () => {
    mount('u-park', ON());
    serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'none')); });
    click($('[data-u4-drive]')!);
    expect(w.of('lease.take')).toEqual([]);
    expect(w.of('lease.request')).toEqual([]);
  });
  it('폰 조종: 남이 쥔 내 로봇 → 「조종」 흐림 · 보냄 0 (D11 폰도 같은 규칙 · lead 16:34)', () => {
    mount('u-park', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/drive/r7');
    serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'none')); });
    click($('.u1-go')!);
    expect(w.of('lease.take')).toEqual([]);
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

describe('A9 담당 바뀐 뒤 옛 담당', () => {
  it('목록이 아직 옛 담당(나)이어도 조종 시작 → 서버 LEASE_REQUEST_REQUIRED → 까닭 한 줄 + [조종권 요청] 단추 · 누르면 lease.request', () => {
    mount('u-park', ON());
    reply = (m) => (m.t === 'lease.take' ? { ok: false, error: { code: 'LEASE_REQUEST_REQUIRED', message: 'request required' } } : { ok: true });
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    expect(btn()).toBeNull();
    click($('[data-u4-drive]')!);
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
    expect(btn()?.getAttribute('data-u4-lease')).toBe('request');
    expect(box.textContent).toContain('조종권 요청을 누르세요');
    click(btn()!);
    expect(w.of('lease.request').map((m) => m.robot)).toEqual(['r7']);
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
    expect($('[data-u4-drive-why]')?.textContent).toBe('조종하려면 조종권 회수를 누르세요');   // D11 한 규칙(lead 16:00): 까닭 = 다음 할 일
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
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' })); });   // 누른 채로 조종권이 끝남
    tick(200);
    expect(w.of('cmd').some((m) => (m.axes as number[]).some((x) => x !== 0))).toBe(true);   // 실제로 움직이는 cmd 가 나가고 있었다
    const before = w.of('cmd').length;
    act(() => { w.recv(leaseA('r7', KIM, null, 'request')); });            // 회수 · 돌려줌 · 시간 끝 = 내 lease 없음
    tick(300);
    expect(w.of('cmd').length).toBe(before);                           // 끝난 뒤 cmd 없음(누른 키가 남아 있어도)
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

describe('D11 A 허가로 쥔 사람 · 실기 기체 관문 닫힘(server_drive_allowed false): 패널은 열고 까닭은 패널 안(lead 07:52)', () => {
  const grant = (extra: Partial<Robot>) => {
    mount('u-lee', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false, leaseActions: 'request', ...extra } : r)));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee', 'none')); w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
  };
  it('서버가 까닭 목록을 주면 그 글', () => {
    grant({ serverDriveBlocked: ['SWITCH_OFF'] });
    expect($('.right[data-u4-can]')).not.toBeNull();
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).toBe('mine');
    expect($('[data-u4-drive-why]')?.textContent).toContain('서버에서 실기 조종이 꺼져 있습니다(관리자만 켤 수 있음)');
  });
  it('까닭 목록이 없으면(담당 아닌 사람에게 서버가 주지 않음) 한 줄 일반 글', () => {
    grant({ serverDriveBlocked: null });
    expect($('.right[data-u4-can]')).not.toBeNull();
    expect($('[data-u4-drive-why]')?.textContent).toContain(LENT_BLOCKED);
  });
  it('관문이 열려 있으면 까닭 없음', () => {
    grant({ serverDrive: true });
    expect($('[data-u4-drive-why]')?.textContent ?? '').not.toContain(LENT_BLOCKED);
  });
});

describe('[P1 b316d98a] 빌린 로봇 조종 중 소켓 끊김: 새 소켓은 영구 권한 로봇만 구독(4403 방지) · 연결의 lease_actions 비움', () => {
  it('빌림 → 끊김 → 다시 연결: sub 에 빌린 로봇 없음 · 단추는 목록 값(request)', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee', 'none')); w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
    expect(w.of('sub').pop()!.robots).toContain('r7');
    act(() => { w.drop(1006); });
    expect(rt.get('r7').actions).toBeNull();
    tick(1500);
    serve('r3', 'r1');
    const subs = w.of('sub');
    expect(subs.length).toBeGreaterThan(0);
    for (const s of subs) expect(s.robots).not.toContain('r7');
    expect(btn()?.getAttribute('data-u4-lease')).toBe('request');
  });
});

describe('[P2 b316d98a] 회수 뒤 돌려줌: 빌린 사람이 그 로봇 화면에 남아 있으면 돌려받은 조종권을 지킴', () => {
  it('허가 → 총괄 회수(내 lease 없음 · 조각 뗌) → 돌려줌(내 lease_id) = hidden 없음 · 다시 조종 조각', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee', 'none')); w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
    act(() => { w.recv(leaseA('r7', KIM, null, 'request')); });
    expect($('.right[data-u4-can]')).toBeNull();
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee2', 'none')); });
    expect(w.of('hidden')).toEqual([]);
    expect(rt.get('r7').lease).toBe('L-lee2');
    expect($('.right[data-u4-can]')).not.toBeNull();
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).toBe('mine');
  });
  it('다른 로봇으로 옮기면 그때는 돌려줌(화면을 떠남)', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee', 'none')); w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
    const other = [...box.querySelectorAll('.rail .rcard')].map((x) => x.getAttribute('data-r')).find((n) => n && n !== 'Go2-7')!;
    pick(other);
    expect(w.of('hidden').map((m) => m.robot)).toContain('r7');
  });
});

describe('[P2 e7c6d551 1] 빌리던 로봇을 담당으로 받으면 빌림 표시를 지움 · 끊김 뒤에도 구독', () => {
  it('빌림 r7 → 목록에 r7(배정) → drop 1006 → 다시 연결: sub 에 r7', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee', 'none')); w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
    act(() => { rt.follow(['r3', 'r1', 'r7'], Date.now()); });
    act(() => { w.drop(1006); });
    tick(1500);
    serve('r3', 'r1');
    expect(w.of('sub').pop()!.robots).toContain('r7');
  });
});

describe('[실서버 W2 cand-real] 총괄이 로봇 탭에서 남의 로봇을 회수하면 쥔 조종권을 바로 놓지 않음(hidden 없음)', () => {
  // 실서버 09:01: 회수 성공 lease(총괄 lease_id · return) 를 받자마자 로봇 탭이 그 로봇을 watch 하지 않아 hidden → 서버 RELEASE
  for (const [name, extra] of [['남의 시뮬 로봇', { sim: true, serverDrive: false }], ['서버 조종 허용 안 된 남의 실기', { serverDrive: false }]] as const) {
    it(`${name}: 회수 → 내 lease · 돌려주기 단추 · hidden 없음 · 다른 로봇으로 옮기면 그때 hidden`, () => {
      mount('u-kim', ON(extra));
      serve('r7', 'r3', 'r1');
      pick('Go2-7');
      act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
      click(btn()!);
      expect(w.of('lease.recall').length).toBe(1);
      act(() => { w.recv(leaseA('r7', null, null, 'none')); w.recv(leaseA('r7', KIM, 'LK', 'return')); });
      expect(w.of('hidden')).toEqual([]);
      expect(rt.get('r7').lease).toBe('LK');
      expect(btn()).toBeNull(); expect(endBtn()?.textContent).toContain('조종 끝내기');
      const other = [...box.querySelectorAll('.rail .rcard')].map((x) => x.getAttribute('data-r')).find((n) => n && n !== 'Go2-7')!;
      pick(other);
      expect(w.of('hidden').map((m) => m.robot)).toContain('r7');
    });
  }
});

describe('[Codex P2 400be3ff] 총괄이 회수로 쥔 남의 실기 · 서버 조종 허용 꺼짐 · ONLINE: 조종은 막고 까닭 · 돌려주기는 됨', () => {
  it('막대 · 키 입력이 0 · 까닭(server_drive_blocked) 한 줄 · 동작 단추 막힘 · 돌려주기 누를 수 있음', () => {
    mount('u-kim', ON({ serverDrive: false, serverDriveBlocked: ['SWITCH_OFF'] }));
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    click(btn()!);
    act(() => { w.recv(leaseA('r7', null, null, 'none')); w.recv(leaseA('r7', KIM, 'LK', 'return')); push('r7', { latched: false }); });
    tick(200);
    expect($('[data-u4-deck]')!.hasAttribute('data-ready')).toBe(false);
    expect($('[data-u4-keys]')).not.toBeNull();   // D10: 까닭이 있어도 단축키 칸은 남음
    expect($('[data-u4-drive-why]')!.textContent).toContain(DRIVE_BLOCKED.SWITCH_OFF);
    expect($('[data-u4-act="Hello"]')!.getAttribute('aria-disabled')).toBe('true');
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' })); });
    tick(300);
    expect(w.of('cmd').every((m) => (m.axes as number[]).every((x) => x === 0))).toBe(true);
    expect(btn()).toBeNull(); expect(endBtn()?.textContent).toContain('조종 끝내기');
    expect(endBtn()?.getAttribute('aria-disabled')).toBeNull();
    click(endBtn()!);
    expect(w.of('lease.return').length).toBe(1);
  });
  it('[Codex P2 0b3264b4] 정지 잠김이어도 「다시 시작」 · Damping · 걷기 모드는 같은 까닭으로 막힘 · 창 없음 · 보낸 것 없음 · 정지 · 돌려주기는 그대로', () => {
    mount('u-kim', ON({ serverDrive: false, serverDriveBlocked: ['SWITCH_OFF'] }));
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    click(btn()!);
    act(() => { w.recv(leaseA('r7', null, null, 'none')); w.recv(leaseA('r7', KIM, 'LK', 'return')); push('r7', { latched: true }); });
    tick(200);
    const sent = () => w.sent.filter((m) => !['cmd', 'hb', 'ping', 'watch', 'hidden'].includes(m.t as string)).length;
    const n0 = sent();
    const why = () => $('[data-u4-why]')!.textContent;
    for (const sel of ['[data-u4-drive-unlock]', '[data-u4-damp]']) {
      expect($(sel)!.getAttribute('aria-disabled')).toBe('true');
      expect($(sel)!.getAttribute('title')).toContain(DRIVE_BLOCKED.SWITCH_OFF);
      click($(sel)!); click($(sel)!);
      expect(why()).toContain(DRIVE_BLOCKED.SWITCH_OFF);
    }
    expect($('[data-u4-restart-ask]')).toBeNull();
    click($('[data-cell="mode"]')!);
    expect($('[data-u4-mode]')).toBeNull();
    expect(why()).toContain(DRIVE_BLOCKED.SWITCH_OFF);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', key: '@', shiftKey: true })); });
    expect($('[data-u4-mode]')).toBeNull();
    expect(sent()).toBe(n0);
    expect(btn()).toBeNull(); expect(endBtn()?.textContent).toContain('조종 끝내기');
    expect(endBtn()?.getAttribute('aria-disabled')).toBeNull();
  });
});

describe('[D2 lead 09:17] 총괄 회수 뒤 조종 조각(Driven): 첫 입력 0 · 보통 조종권자와 같은 조직 상한 · 돌려주면 닫히고 입력 멈춤', () => {
  const SIM = { sim: true, serverDrive: false } as const;
  const drive = () => {
    act(() => { push('r7', { latched: false }); });
    tick(200);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' })); });
    tick(200);
    const moving = w.of('cmd').map((m) => m.axes as number[]).filter((a) => a.some((x) => x !== 0));
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp', key: 'ArrowUp' })); });
    tick(100);
    return moving[moving.length - 1];
  };
  // 기준 값 = 허가로 쥔 운영자 이가 같은 로봇에 ↑ (시험마다 새로 잼 · -t 하나만 돌려도 됨 · Codex P3 0b3264b4)
  const borrowed = () => {
    mount('u-lee', ON({ ...SIM, leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    act(() => { w.recv(leaseA('r7', LEE, 'L-lee', 'none')); w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
    const v = drive();
    act(() => root?.unmount()); root = null; box.remove();
    return v;
  };
  it('보통 조종권자(허가로 쥔 운영자 이)가 남의 시뮬 로봇 ↑ = 기준 값', () => {
    expect(borrowed()?.some((x) => x !== 0)).toBe(true);
  });
  it('총괄 회수(남의 시뮬) → 조종 조각 · 첫 cmd 0 · ↑ 는 같은 값 · 돌려주기 → 조각 닫힘 · cmd 멈춤', () => {
    const ref = borrowed();
    expect(ref?.some((x) => x !== 0)).toBe(true);
    mount('u-kim', ON(SIM));
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    click(btn()!);
    const n0 = w.of('cmd').length;
    act(() => { w.recv(leaseA('r7', null, null, 'none')); w.recv(leaseA('r7', KIM, 'LK', 'return')); });
    expect($('.right[data-u4-can]')).not.toBeNull();
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).toBe('mine');
    tick(100);
    const first = w.of('cmd').slice(n0)[0]?.axes as number[] | undefined;
    expect(first?.every((x) => x === 0)).toBe(true);
    expect(drive()).toEqual(ref);
    expect(btn()).toBeNull(); expect(endBtn()?.textContent).toContain('조종 끝내기');
    click(endBtn()!);
    expect(w.of('lease.return').length).toBe(1);
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    expect($('.right[data-u4-can]')).toBeNull();
    const n1 = w.of('cmd').length;
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' })); });
    tick(300);
    expect(w.of('cmd').length).toBe(n1);
  });
});

describe('[Q1 lead 09:14] 운영자는 남의 로봇도 목록에 · 보기 + lease_actions 단추만 · 담당 전용 단추 없음', () => {
  it('비담당 운영자: 남의 로봇 r7 에 요청 단추(request) · 로봇 설정에 연결 끊기 · 삭제 · 담당자 바꾸기 없음', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    expect(btn()?.getAttribute('data-u4-lease')).toBe('request');
    click($('[data-seg="로봇 설정"]')!);
    expect($('[data-u4-settings]')).not.toBeNull();
    expect($('[data-u4-cut]')!.getAttribute('aria-disabled')).toBe('true');   // 시안 v2 2 차: 숨기지 않고 회색 잠금
    expect($('[data-u4-delete]')!.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-u4-owner]')!.textContent).not.toContain('담당자 바꾸기');
  });
  it('담당 로봇에는 그대로 있음', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-3');
    click($('[data-seg="로봇 설정"]')!);
    expect($('[data-u4-cut]')).not.toBeNull();
    expect($('[data-u4-delete]')).not.toBeNull();
  });
});

describe('[Q2 lead 09:14 · Codex a93b9c18] 로봇 탭 STOP 뒤: 정지 상태 줄 → 잠금 안내 → 실시간 정보 · 말풍선과 안 겹침 · 안내 한 곳', () => {
  const stopNow = (applied: boolean | null) => {
    mount('u-park', ON());
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, 'LP', 'none')); push('r7', { latched: false, stop_gen: 1, connection: 'ONLINE' }); });
    act(() => { $('[data-sd-stop="u4"]')!.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }), { pointerId: 1 })); });
    expect(w.of('stop').length).toBe(1);
    act(() => { push('r7', { status: 'STOP_LATCHED', latched: true, stop_gen: 2, applied: [0, 0, 0], speed: 0, stop_applied: applied, latch_reason: 'USER_STOP', metrics: { imu_hz: 500 } } as never); });   // W95 GUARD 7: 값 있는 줄이 있어야 표가 보임
    return { line: $('[data-sd-stop-phase]'), latch: $('[data-u4-stopped]')!, col: $('[data-u4-leftcol]')!, metrics: $('[data-u4-metrics]')! };
  };
  it('잠김 · stop_applied true → 정지 확인 줄은 같은 자리 잠금 줄 하나로 바뀜(W128 · 두 줄 동시 없음) · 실시간 정보는 왼쪽 위 줄 칸', () => {
    const { line, latch, col, metrics } = stopNow(true);
    expect(line).toBeNull();   // 「로봇 정지 확인 · …」 줄 없음 · 잠금 줄이 같은 자리
    expect(latch.textContent).toBe('정지 잠금 중입니다.');   // W181: 섬에 「조종 시작」 단추가 옆에 있으면 「정지 잠금」 만(옛 W127 LATCH_LINE 은 단추 말을 되풀이)
    const hold = $('[data-u4-alert] [data-u4-isle-hold] .itx')!;   // W111: 잠금 안내는 알림 섬(위 가운데) 한 칸 · 실시간 정보는 왼쪽 위 줄 칸 그대로
    expect(latch.parentElement).toBe(hold); expect(hold.children).toHaveLength(1);
    expect(metrics.parentElement).toBe(col); expect($('[data-u4-alert]')!.getAttribute('data-u4-alert')).toBe('full');
    for (const el of [latch]) { expect(el.style.position).toBe('static'); expect(el.style.whiteSpace).toBe('normal'); }
    expect(metrics.style.position).toBe('static');
  });
  it('[W100 팀장 18:59 줄 맞춤] 왼쪽 줄 칸(.leftcol)과 오른쪽 줄 칸(.stager · 말풍선)은 같은 위 · 같은 안쪽 24 · 고정 폭(겹침 없음) · 긴 잠금 경고는 칸 안에서 줄바꿈', () => {
    const { col } = stopNow(true);
    const right = $('[data-u4-stager]')!;
    expect(col.classList.contains('leftcol')).toBe(true);
    expect(col.style.top).toBe(right.style.top);
    expect($('[data-u4-notes]')!.closest('[data-u4-alert]')).not.toBeNull();   // W111: 옛 말풍선 글은 알림 섬 안
    const css = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.u4 \.leftcol\{position:absolute;left:24px;width:320px;/);
    expect(css).toMatch(/\.u4 \.stager\{position:absolute;right:24px;width:320px;/);
  });
  it('STOP 뒤 입력 0 설명 글(섬이 자기를 가리키는 「위 가운데 알림에서 …」) 없음 · 「STOP 옆」 도 없음(W128 · Codex P2)', () => {
    stopNow(true);
    expect($('[data-u4-notes] [data-sd-why]')).toBeNull();
    expect(document.body.textContent).not.toContain('위 가운데 알림');
    expect(document.body.textContent).not.toContain('STOP 옆');
  });
  it('W44 조종권을 놓아도(조종 끝내기 · 실서버 K-06) STOP 입력 0 안내는 남지 않음', () => {
    stopNow(true);
    act(() => { w.recv(leaseA('r7', null, null, 'request')); });
    expect(document.body.textContent).not.toContain('잠금을 푼 뒤 다시 누르세요');
  });
  it('잠김인데 stop_applied 가 true 가 아님(false · 없음) → 둘째 줄은 「정지 잠금」 · 「정지됨」 없음(Codex P2)', () => {
    for (const v of [false, null]) {
      const { line } = stopNow(v);
      expect(line!.textContent).not.toContain('로봇 정지 확인 ·');
      expect($('[data-u4-stopped]')).toBeNull();   // 묶음: 정지 잠금 줄 · 「다시 시작」 은 stop_applied true 확인 뒤에만(조정 14:49 stopConfirmed) · 그 전에는 위 정지 줄 한 줄
      expect($('[data-u4-leftcol]')!.textContent).not.toContain('정지됨');
      act(() => root?.unmount()); root = null; box?.remove();
    }
  });
});

describe('[lead 13:19 · S10 cbf1a7ec] 거절 글은 lease.result.route(계약)로 · 없으면 한 글', () => {
  const decline = (route?: 'OWNER' | 'ADMIN' | null) => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    const m: ScreenLeaseResult = { t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'DECLINED', error: null, ...(route !== undefined ? { route } : {}) };
    act(() => { w.recv(m); });
    return rt.get('r7').notice;
  };
  it('route OWNER → 담당자가 거절했습니다', () => { expect(decline('OWNER')).toBe(DECLINE_TEXT.OWNER); expect(DECLINE_TEXT.OWNER).toBe('담당자가 거절했습니다.'); });
  // A4 (1bf94ded) 뒤 route ADMIN 결과는 총괄 결재 글 CHIEF_DECLINED 한 곳에서 (DECLINE_TEXT.ADMIN 은 그대로 둠)
  it('route ADMIN → 총괄 반려 글 (A4 CHIEF_DECLINED)', () => { expect(decline('ADMIN')).toBe(CHIEF_DECLINED); expect(DECLINE_TEXT.ADMIN).toBe('총괄이 거절했습니다.'); });
  it('route null · 없음(옛 서버) → 역할을 꾸미지 않은 한 글 · 조종권자 없음', () => {
    for (const r of [null, undefined]) {
      const t = decline(r);
      expect(t).toBe(DECLINE_TEXT.none);
      expect(t).not.toMatch(/조종권자|담당자|총괄|님이/);
      act(() => root?.unmount()); root = null; box?.remove();
    }
  });
  it('[reviewer 13:27 낮음] 계약 밖 route 값(\'X\')은 거름 → 한 글', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r1');
    pick('Go2-7');
    click(btn()!);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'DECLINED', error: null, route: 'X' } as any); });
    expect(rt.get('r7').notice).toBe(DECLINE_TEXT.none);
  });
  it('영어 사전: 거절 글 셋 · 로봇 탭 STOP 안내 · 「정지 잠금 · …」 번역됨', () => {
    for (const k of [DECLINE_TEXT.OWNER, DECLINE_TEXT.ADMIN, DECLINE_TEXT.none, '정지 잠금 · 한 번 더 누르면 엎드려 힘을 뺍니다', '정지 잠금 · 엎드린 뒤 다리 힘을 뺐습니다']) expect(en(k)).toBeTruthy();
  });
});

describe('[app-lx ②] 회수 순간 날아가던 cmd 의 NOT_ROBOT_OWNER 답은 화면에 빨간 글로 나오지 않음(코드: 콜백 없는 답은 버림)', () => {
  it('보통 조종권자가 쥔 채 남의 cmd 답 거절이 와도 「담당자가 아닙니다」 · 경고 글 없음', () => {
    mount('u-park', ON());
    serve('r7', 'r3', 'r1');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, 'LP', 'none')); push('r7', { latched: false, stop_gen: 1, connection: 'ONLINE' }); });
    tick(200);
    const id = w.of('cmd').slice(-1)[0]?.id;
    expect(id).toBeTruthy();
    act(() => { w.recv(lease('r7', null)); w.recv({ t: 'reply', id, ok: false, error: { code: 'NOT_ROBOT_OWNER', message: '로봇 접근 권한이 없습니다.', detail: { status: 403 } } } as never); });
    expect(document.body.textContent).not.toContain('담당자가 아닙니다');
    expect(document.body.textContent).not.toContain('로봇 접근 권한이 없습니다');
  });
});

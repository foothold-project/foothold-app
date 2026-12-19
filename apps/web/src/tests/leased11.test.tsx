// D11 조종권 단추(REQ-lead-1129-0524 · W2-lease-contract-1129): 단추는 서버 lease_actions 로만 켬, 웹에서 규칙을 계산하지 않음.
// 가짜 응답 시험(서버 77a4adbe 묶음 재기동 전). 받는 쪽: lease.requested(route OWNER|ADMIN) = 허가 · 거절 창 · 30 s 세기
import { EN } from '../lang.en';
import { HIDDEN_BACK, rt } from '../rt';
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
// A4(조정 21:13): 「조종권 요청」 은 기간 창을 먼저 연다 → 이 파일의 요청 흐름 시험은 기간 1 시간을 고른 것으로 이어 감(기간 창 자체는 a4duration.test)
const click = (el: Element) => { act(() => { (el as HTMLElement).click(); }); const d = document.querySelector<HTMLElement>('[data-duration-pick="H1"]'); if (d) act(() => { d.click(); }); };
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
    expect(btn()).toBeNull();   // 돌려주기 단추 없음 · 「조종 끝내기」 가 돌려줌(팀장 12/02 15:20 같은 역할 단추 둘 금지)
    const end = $('[data-u4-drive="mine"]')!;
    expect(end.textContent).toContain('조종 끝내기');
    click(end);
    expect(sent('lease.return').map((m) => m.robot)).toEqual(['r7']);
    expect(sent('lease.release')).toEqual([]);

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
  // Codex UI4 (18:34): final9 처럼 USER_STOP 잠금 중 아래 「조종 끝내기」 = lease.release 한 개 · 잠금 유지(unlock · 확인 창 없음). 풀기는 섬 「조종 시작」 하나
  for (const [k, who, user] of [['일반 조종권(내 담당)', PARK, 'u-park'], ['빌린 조종권 · 서버 조종 허용 켜짐', LEE, 'u-lee']] as const) {
    it(`[Codex UI4] ${k}: 잠금 중 「조종 끝내기」 = lease.release 1 · 잠금 유지 · 풀기는 섬 「조종 시작」`, () => {
      mount(user); serve('r7');
      act(() => { ([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7') as HTMLElement | undefined)?.click(); });
      act(() => { w.recv(leaseA('r7', who, 'L5', 'none')); });
      push('r7', { status: 'STOP_LATCHED', latched: true, latch_reason: 'USER_STOP', stop_applied: true, speed: 0 } as Partial<ScreenState>);
      expect($('[data-u4-isle-go]')!.textContent).toBe('조종 시작');
      const end = $('[data-u4-drive="mine"]')!;
      expect(end.textContent).toContain('조종 끝내기');
      expect(end.getAttribute('aria-disabled')).toBeNull();
      click(end); tick(50);
      expect(sent('lease.release').map((m) => m.robot)).toEqual(['r7']);
      expect(sent('unlock')).toEqual([]);
      expect($('[data-u4-restart-ask]')).toBeNull();
      expect(st.r7.latched).toBe(true);
    });
  }
  it('정지 잠금(조종 칸 흐림) 중에도 회수로 쥔 조종권은 「조종 끝내기」 로 돌려줌', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'return')); });
    push('r7', { latched: true });
    expect($('.ctl.dim')).not.toBeNull();
    expect(btn()).toBeNull();
    const end = $('[data-u4-drive="mine"]')!;
    expect(end.getAttribute('aria-disabled')).toBeNull();
    click(end);
    expect(sent('lease.return').map((m) => m.robot)).toEqual(['r7']);
  });
  it('새 오류 code 는 한국어 안내 · 담당자가 되찾으면(owner_takeover) 알림', () => {
    reply = (m) => (m.t === 'lease.recall' ? fail('LEASE_NOT_RECALLED') : m.t === 'lease.request' ? fail('LEASE_NO_APPROVER') : { ok: true });
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'request')); });
    click(btn()!);
    expect(box.textContent).toContain('허가할 현장 책임자나 총괄이 접속해 있지 않습니다.');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    click(btn()!);
    expect(box.textContent).toContain('회수하지 못했습니다');
    act(() => { w.recv(leaseA('r7', PARK, 'L5', 'none')); });
    act(() => { w.recv(leaseA('r7', LEE, null, 'request', 'owner_takeover')); });
    expect(box.textContent).toContain('담당자가 조종권을 되찾았습니다.');
  });
  it('[app-lx 18:25] 탭을 숨겨 돌려놓은 뒤(cause screen_hidden) 돌아오면 「화면을 떠나 있어서 멈추고 조종권을 돌려놓았습니다」', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L5', 'none')); });
    expect(box.textContent).not.toContain(HIDDEN_BACK);
    act(() => { w.recv(leaseA('r7', null, null, 'none', 'screen_hidden')); });
    expect(box.textContent).toContain(HIDDEN_BACK);
  });
});

describe('D11 받는 쪽: lease.requested route OWNER | ADMIN = 허가 · 거절 창 (조종권이 없어도) · 30 s 세기', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  it('총괄이 조종 중이 아니어도 ADMIN 경로 요청이면 창이 뜨고 허가 = lease.respond accept', () => {
    mount('u-kim'); serve('r7');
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

describe('D11 검토 뒤따름(REVIEW-web-lease-d11 · 중간 1 · 낮음 4)', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  const askAdmin = (secs: number, id = 'q1') => ({ t: 'lease.requested', robot: 'r7', request_id: id, route: 'ADMIN', requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + secs * 1000).toISOString() });
  it('중간: 브라우저 시계가 늦어 남은 시간이 30 s 를 넘으면 30 s 로 자름(10 s 로 떨어지지 않음)', () => {
    mount('u-kim'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    act(() => { w.recv(askAdmin(45)); });
    tick(25_000);
    expect($('[data-takeover-ask]')).not.toBeNull();
    tick(6_000);
    expect($('[data-takeover-ask]')).toBeNull();
  });
  it('① 잠금 흐림 예외는 회수 · 돌려주기 · 요청 취소만(요청은 흐림 그대로)', () => {
    expect(u4css).toContain('.u4 .ctl.dim .btn.lease:not([data-u4-lease="request"]){opacity:1;pointer-events:auto;filter:none}');
    expect(u4css).not.toContain('.u4 .ctl.dim .btn.lease{');
  });
  it('② 내 요청 기록이 없어도(새로고침 뒤) 서버가 cancel 을 주면 취소를 보냄', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'cancel')); });
    click(btn()!);
    expect(sent('lease.cancel').map((m) => m.robot)).toEqual(['r7']);
    expect(sent('lease.request')).toEqual([]);
  });
  it('③ 조종권을 쥐지 않은 승인자가 허가하면 「허가했습니다」', () => {
    mount('u-kim'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    act(() => { w.recv(askAdmin(30)); });
    act(() => { ($('[data-give]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' }); });
    expect(rt.get('r7').notice).toBe('허가했습니다.');   // A4: 총괄 화면(로봇 탭이 다른 로봇을 보여도 r7 의 글)
    expect(rt.get('r7').notice).not.toContain('조종권을 넘겼습니다');
  });
  it('④ 새 lease 를 받아도 담당자 · 총괄 경로 허가 창은 남음', () => {
    mount('u-kim'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    act(() => { w.recv(askAdmin(30, 'q7')); });
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });   // A4: 총괄 경로는 총괄 화면만 · 운영자가 쥔 새 lease 프레임
    expect($('[data-takeover-ask]')).not.toBeNull();
  });
});

describe('허가 창 시계(lead 06:57): (0, 30 s] 면 그 값, 0 이하 · 30 s 초과면 받은 순간부터 30 s · 닫는 판단은 서버 결과', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  const askAt = (secs: number) => ({ t: 'lease.requested', robot: 'r7', request_id: 'qc', route: 'OWNER', requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + secs * 1000).toISOString() });
  const open = () => !!$('[data-takeover-ask]');
  it('빠른 시계(이미 지난 마감)여도 30 s 동안 창', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    act(() => { w.recv(askAt(-5)); });
    expect(open()).toBe(true);
    tick(25_000); expect(open()).toBe(true);
    tick(6_000); expect(open()).toBe(false);
  });
  it('정상 20 s 는 20 s · 서버 결과가 오면 바로 닫힘', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    act(() => { w.recv(askAt(20)); });
    tick(19_000); expect(open()).toBe(true);
    tick(2_000); expect(open()).toBe(false);
    act(() => { w.recv(askAt(20)); });
    expect(open()).toBe(true);
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'qc', result: 'TIMEOUT' }); });
    expect(open()).toBe(false);
  });
});

describe('[A4] 조종권 요청은 총괄 화면에만(app-lx 19:13)', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  const askA4 = (p: Record<string, unknown> = {}) => ({ t: 'lease.requested', robot: 'r7', request_id: 'qa4', route: 'ADMIN', requester: { id: 'u-lee', display_name: '운영자 A', role: 'OPERATOR' },
    assignee: { id: 'u-park', display_name: '운영자 B' }, robot_name: 'K-08', expires_at: new Date(Date.now() + 30_000).toISOString(), ...p });
  const tap = (s: string) => act(() => { ($(s) as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
  it('총괄 창 = 「운영자 A가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다」 · 수락 = lease.respond accept true', () => {
    mount('u-kim'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L1', 'recall')); });
    act(() => { w.recv(askA4()); });
    const ask = $('[data-takeover-ask]')!;
    expect(ask.querySelector('[data-ask-title]')!.textContent).toBe('운영자 A가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다');
    expect($('[data-give]')!.textContent).toBe('수락'); expect($('[data-keep]')!.textContent).toBe('거절');
    expect(ask.textContent).toContain('30 초 안에 답하지 않으면 요청이 끝납니다');
    tap('[data-give]');
    expect(sent('lease.respond')).toMatchObject([{ robot: 'r7', request_id: 'qa4', accept: true }]);
    expect(sent('lease.take')).toEqual([]);
  });
  it('거절 = lease.respond accept false · 담당자 없으면 「운영자 A가 K-08 조종권을 요청했습니다」', () => {
    mount('u-kim'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    act(() => { w.recv(askA4({ assignee: null })); });
    expect($('[data-ask-title]')!.textContent).toBe('운영자 A가 K-08 조종권을 요청했습니다');
    tap('[data-keep]');
    expect(sent('lease.respond')).toMatchObject([{ robot: 'r7', request_id: 'qa4', accept: false }]);
  });
  it('운영자 화면에는 총괄 창이 뜨지 않음(조종 중이어도) · 담당자 경로(OWNER)는 그대로', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L1', 'return')); });
    act(() => { w.recv(askA4()); });
    expect($('[data-takeover-ask]')).toBeNull();
    expect(box.textContent).not.toContain('담당 로봇 K-08 조종권을 요청했습니다');
    act(() => { w.recv(askA4({ route: 'OWNER', request_id: 'qo' })); });
    expect($('[data-takeover-ask]')).not.toBeNull();
    expect($('[data-give]')!.textContent).toBe('넘기기');
  });
  it('요청자: 대기 글 = 총괄에게 · DECLINED(route ADMIN) = 「총괄님이 조종권 요청을 반려했습니다.」 · TIMEOUT = 30 초 한 줄', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'request')); });
    click(btn()!);
    expect(box.textContent).toContain('조종권 요청 · 답 기다림');   // W118 round 2b: 섬 한 줄
    expect(box.textContent).not.toContain('이OO 님에게 조종권을 요청했습니다');
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'DECLINED', route: 'ADMIN' }); });
    expect(box.textContent).toContain('총괄님이 조종권 요청을 반려했습니다.');
    expect(box.textContent).not.toContain('이OO님이 거절했습니다');
    tick(31_000);
    act(() => { w.recv(leaseA('r7', LEE, null, 'request')); });
    click(btn()!);
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q2', result: 'TIMEOUT', route: 'ADMIN' }); });
    expect(box.textContent).toContain('총괄이 30 초 안에 답하지 않아 요청이 끝났습니다. 다시 요청하세요.');
  });
});

describe('[A4] 영어 키', () => {
  it('총괄 창 · 대기 · 반려 · 시간 초과 · 접속 없음 · 결재 줄이 영어로', async () => {
    const { en } = await import('../lang');
    expect(en('운영자 A가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다')).toBe('운영자 A requested control of K-08, owned by 운영자 B');
    expect(en('운영자 A가 K-08 조종권을 요청했습니다')).toBe('운영자 A requested control of K-08');
    expect(en('조종권을 요청했습니다')).toBe('Requested control');
    expect(en('조종권을 요청했습니다.')).toBe('Requested control.');
    expect(en('조종권을 요청했습니다. (7초)')).toBe('Requested control. (7 s)');
    expect(en('총괄님이 조종권 요청을 반려했습니다.')).toBe('The admin rejected the control request.');
    expect(en('총괄님이 운영자 A님의 조종권 요청을 반려했습니다')).toBe("The admin rejected 운영자 A's control request.");
    expect(en('총괄이 30 초 안에 답하지 않아 요청이 끝났습니다. 다시 요청하세요.')).toMatch(/^The admin did not answer within 30 s/);
    expect(en('허가할 현장 책임자나 총괄이 접속해 있지 않습니다. 잠시 뒤 다시 누르세요.')).toMatch(/^No site supervisor or director is online/);
    expect(en('수락')).toBe('Accept'); expect(en('거절')).toBe('Decline'); expect(en('조종권 요청')).toBe('Request control');
    expect(en('K-08 · 운영자 B 담당')).toBe('K-08 · owned by 운영자 B');
  });
});

describe('[A4 뒤따름 · 조정 19:31] 숨김 반납(hidden)이 총괄 요청 창을 닫지 않음', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  const KIM = { id: 'u-kim', name: '김OO' };
  const askK08 = () => ({ t: 'lease.requested', robot: 'r7', request_id: 'qk', route: 'ADMIN', requester: { id: 'u-lee', display_name: '운영자 A', role: 'OPERATOR' },
    assignee: { id: 'u-park', display_name: '운영자 B' }, robot_name: 'K-08', expires_at: new Date(Date.now() + 30_000).toISOString() });
  it('K-08 총괄 요청 창이 열린 채 K-03 을 hidden 반납해도 K-08 창은 남음', () => {
    mount('u-kim'); serve('r7', 'r1');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    act(() => { w.recv(askK08()); });
    expect($('[data-ask-title]')!.textContent).toBe('운영자 A가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다');
    act(() => { w.recv(leaseA('r1', KIM, 'L1', 'return')); });   // K-03 자리 = r1(로봇 탭은 r3 을 보는 중) · 보고 있지 않은 로봇의 조종권 = 바로 hidden 반납
    expect(sent('hidden').map((m) => m.robot)).toContain('r1');
    expect($('[data-ask-title]')!.textContent).toBe('운영자 A가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다');
    expect(rt.get('r7').incoming?.id).toBe('qk');
  });
  it('같은 로봇(K-08)을 hidden 반납해도 총괄 경로 요청은 남고, 경로 없는 옛 요청만 지움', () => {
    mount('u-kim'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    act(() => { w.recv(askK08()); });
    act(() => { w.recv(leaseA('r7', KIM, 'L7', 'return')); });
    expect(sent('hidden').map((m) => m.robot)).toContain('r7');
    expect(rt.get('r7').incoming?.id).toBe('qk');
    expect($('[data-takeover-ask]')).not.toBeNull();
  });
  it('반납하면 쥔 사람에게 온 경로 없는 옛 요청 창은 닫힘(조종권과 함께 끝남)', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'return')); });
    act(() => { w.recv({ t: 'lease.requested', robot: 'r7', request_id: 'qold', requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + 10_000).toISOString() }); });
    expect(rt.get('r7').incoming?.id).toBe('qold');
    act(() => { rt.release('r7'); });
    expect(rt.get('r7').incoming).toBeNull();
  });
});

describe('[F2 · reviewer 20:20 · app-lx 20:21] 반납(lease.release) 뒤 경로 허가 창은 남고, 서버 CANCELED 가 닫음', () => {
  beforeEach(() => { reply = () => ({ ok: true }); });
  const KIM = { id: 'u-kim', name: '김OO' };
  const ask = (route: 'OWNER' | 'ADMIN') => ({ t: 'lease.requested', robot: 'r7', request_id: `q-${route}`, route, requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' },
    assignee: { id: 'u-park', display_name: '박OO' }, robot_name: 'Go2-7', expires_at: new Date(Date.now() + 30_000).toISOString() });
  for (const [route, user, holder] of [['OWNER', 'u-park', PARK], ['ADMIN', 'u-kim', KIM]] as const) it(`${route} 경로: ① rt.release 뒤에도 창 남음 ② lease.result CANCELED 가 닫음 · 「계속 조종합니다」 없음`, () => {
    mount(user); serve('r7');
    act(() => { w.recv(leaseA('r7', holder, 'L9', 'return')); });
    act(() => { w.recv(ask(route)); });
    expect(rt.get('r7').incoming?.id).toBe(`q-${route}`);
    act(() => { rt.release('r7'); });
    expect([...sent('lease.release'), ...sent('hidden')].map((m) => m.robot)).toContain('r7');   // 총괄은 보지 않는 로봇이면 먼저 hidden 반납
    expect(rt.get('r7').lease).toBeNull();
    expect(rt.get('r7').incoming?.id).toBe(`q-${route}`);   // ① 반납이 창을 닫지 않음
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: `q-${route}`, result: 'CANCELED' }); });
    expect(rt.get('r7').incoming).toBeNull();   // ② 서버가 반납과 함께 보낸 CANCELED 로 닫힘(leases.py:374 → cancel_request)
    expect(rt.get('r7').notice ?? '').not.toContain('계속 조종합니다');
  });
  it('쥔 채로 받은 CANCELED · TIMEOUT 은 「계속 조종합니다」 그대로', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'return')); });
    act(() => { w.recv(ask('OWNER')); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q-OWNER', result: 'TIMEOUT' }); });
    expect(rt.get('r7').notice).toBe('응답하지 않아 요청이 끝났습니다. 계속 조종합니다.');
  });
  it('반납 뒤 TIMEOUT: 「응답하지 않아 요청이 끝났습니다.」 만', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L9', 'return')); });
    act(() => { w.recv(ask('OWNER')); });
    act(() => { rt.release('r7'); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q-OWNER', result: 'TIMEOUT' }); });
    expect(rt.get('r7').notice).toBe('응답하지 않아 요청이 끝났습니다.');
    expect(EN['응답하지 않아 요청이 끝났습니다.']).toBe('No answer, so the request ended.');
  });
});

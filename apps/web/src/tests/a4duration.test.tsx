// A4 조종권 요청 기간(조정 21:13 · 서버 24fe8c22): 요청 기간 고르기 · 총괄 알림 기간 · 기간 끝 글 · PERMANENT 수락 = 담당 바꾸기 PATCH. 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, phoneList, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';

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
  if (phone && hash === '#/drive') phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 옛 #/drive 목록은 메뉴 「로봇 연결」 로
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
  w.auto = (m) => { const x = reply(m); if (x !== null) w.recv({ t: 'reply', id: m.id, ...(x as object) }); };   // null = 답 안 함(아직 안 옴)
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const pick = (name: string) => click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === name)!);
const btn = () => $('[data-u4-lease]');
const ON = (extra: Partial<Robot> = {}) => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, ...extra } : r));
beforeEach(() => { reply = () => ({ ok: true }); });


// D11 한 규칙(lead 16:00): 조종권 일(요청 · 요청 취소 · 회수 · 돌려주기)은 서버 lease_actions 를 따르는 조종권 단추 하나에만.
import { ANSWER_FAIL, ANSWER_LOST, ANSWER_MS, DURATION_NAME, PERIOD_END, SCHED_SOON, SCHED_TAKEN, rt } from '../rt';
import { EN } from '../lang.en';

const ask = (duration: string | null, route = 'ADMIN') => ({ t: 'lease.requested', robot: 'r7', request_id: 'q1', route, requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' },
  assignee: { id: 'u-park', display_name: '박OO' }, robot_name: 'Go2-7', duration, expires_at: new Date(Date.now() + 30_000).toISOString() });

describe('A4 요청 기간', () => {
  it.each([false, true])('현장 책임자에게 온 SITE 요청은 수락 창을 연다 (폰 %s)', (phone) => {
    mount('u-lee', ON(), phone, phone ? '#/drive' : '#/history');
    serve('r3', 'r1');
    act(() => { w.recv(ask('H1', 'SITE')); });
    const dialog = $(phone ? '[data-takeover]' : '[data-takeover-ask]');
    expect(dialog?.textContent ?? '').toContain('수락');
    expect(dialog!.textContent).toContain('Go2-7');
    expect(dialog!.textContent).toContain(DURATION_NAME.H1);
    const accept = [...dialog!.querySelectorAll('button')].find((button) => button.textContent?.includes('수락'))!;
    act(() => { accept.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(w.of('lease.respond').map((m) => [m.robot, m.accept])).toEqual([['r7', true]]);
  });

  it('폰 연결에서 남의 로봇 선택 → 기간 요청 → 허가를 받으면 그 로봇 조종 화면', () => {
    mount('u-lee', ON({ leaseActions: 'request' }), true, '#/drive'); serve('r3', 'r1');
    const foreign = $('[data-borrow-pick="r7"]');
    expect(foreign?.textContent ?? '').toContain('Go2-7');
    click(foreign!);
    expect(location.hash).toBe('#/drive/r7');
    expect($('[data-u1d]')).toBeNull();
    expect(w.of('sub').flatMap((m) => m.robots as string[])).not.toContain('r7');
    click($('[data-borrow-lease="request"]')!);
    expect(w.of('lease.request')).toHaveLength(0);
    click($('[data-duration-pick="H1"]')!);
    expect(w.of('lease.request').map((m) => [m.robot, m.duration])).toEqual([['r7', 'H1']]);
    expect($('[data-borrow-lease="cancel"]')).not.toBeNull();
    expect($('[data-u1d]')).toBeNull();
    act(() => { w.recv(leaseA('r7', LEE, 'L1', 'none')); push('r7'); });
    expect(location.hash).toBe('#/drive/r7');
    expect($('[data-u1d]')?.textContent).toContain('Go2-7');
    expect(w.of('hidden')).toHaveLength(0);
    expect(w.of('lease.take')).toHaveLength(0);
    expect(rt.get('r7').lease).toBe('L1');
  });

  it('폰에서 요청 뒤 연결 목록으로 돌아가면 늦게 받은 조종권은 반납', () => {
    mount('u-lee', ON({ leaseActions: 'request' }), true, '#/drive'); serve('r3', 'r1');
    const foreign = $('[data-borrow-pick="r7"]');
    expect(foreign).not.toBeNull();
    click(foreign!);
    click($('[data-borrow-lease="request"]')!);
    click($('[data-duration-pick="H1"]')!);
    click($('[data-borrow-back]')!);
    act(() => { w.recv(leaseA('r7', LEE, 'L1', 'none')); });
    expect(location.hash).toBe('#/drive');
    expect($('[data-u1d]')).toBeNull();
    expect(w.of('hidden').map((m) => m.robot)).toEqual(['r7']);
    expect(rt.get('r7').lease).toBeNull();
  });

  it('로봇 탭 「조종권 요청」 → 기간 창 · 고르면 lease.request duration · 취소면 보냄 0', () => {
    mount('u-lee', ON({ leaseActions: 'request' })); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, null, 'request')); });
    click(btn()!);
    const dialog = $('[data-duration]')!;
    expect(dialog.closest('.fh')).not.toBeNull();   // PC 무대 밖의 토큰 없이 그리면 흰 판에 흰 글씨가 된다.
    expect(dialog.querySelectorAll('[data-duration-pick]')).toHaveLength(4);
    expect(w.of('lease.request')).toHaveLength(0);
    click($('[data-duration-cancel]')!);
    expect($('[data-duration]')).toBeNull();
    expect(w.of('lease.request')).toHaveLength(0);
    click(btn()!);
    click($('[data-duration-pick="H1"]')!);
    expect(w.of('lease.request').map((m) => [m.robot, m.duration])).toEqual([['r7', 'H1']]);
    expect($('[data-duration]')).toBeNull();
  });
  it('자동 경로(rt.take LEASE_HELD → 요청)는 기간 창 없이 duration 없음', () => {
    mount('u-lee', ON()); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, null)); });
    reply = (m) => (m.t === 'lease.take' ? { ok: false, error: { code: 'LEASE_HELD', message: '', detail: {} } } : { ok: true });
    act(() => { rt.take('r7', true); });
    expect($('[data-duration]')).toBeNull();
    expect(w.of('lease.request').map((m) => m.duration ?? null)).toEqual([null]);
  });
  it('총괄 알림에 기간이 보임 · 기간 없으면 기간 줄 없음', () => {
    mount('u-kim', ON()); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    act(() => { w.recv(ask('TODAY')); });
    expect(box.textContent).toContain(DURATION_NAME.TODAY);
    expect(rt.get('r7').incoming?.duration).toBe('TODAY');
  });
  it('기간 끝(cause lease_period_end · holder null): 쥐었던 화면에 「담당자에게 돌아갔습니다」 글', () => {
    mount('u-lee', ON()); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, 'L1')); });
    act(() => { w.recv(leaseA('r7', null, null, 'none', 'lease_period_end')); });
    expect(rt.get('r7').lease).toBeNull();
    expect(rt.get('r7').notice).toBe(PERIOD_END);
  });
  it('예약 칸(시뮬 · 데모): 60 초 전 cause scheduled_run_soon 안내 · 시각에 scheduled_run 으로 거둠', () => {
    mount('u-lee', ON()); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, 'L1')); });
    act(() => { w.recv(leaseA('r7', LEE, 'L1', 'none', 'scheduled_run_soon')); });
    expect(rt.get('r7').notice).toBe(SCHED_SOON);
    act(() => { w.recv(leaseA('r7', null, null, 'none', 'scheduled_run')); });
    expect(rt.get('r7').lease).toBeNull();
    expect(rt.get('r7').notice).toBe(SCHED_TAKEN);
  });
  it('PERMANENT 수락: 담당 바꾸기는 서버 몫(894578c7 · 한 트랜잭션) · 화면은 PATCH 를 보내지 않음 · 안내 글 없음', async () => {
    const save = vi.spyOn(api, 'saveRobot').mockResolvedValue({} as never);
    try {
      mount('u-kim', ON()); serve('r7');
      act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
      act(() => { w.recv(ask('H1')); });
      act(() => { rt.respond('r7', true); });
      expect(save).not.toHaveBeenCalled();
      act(() => { w.recv({ ...ask('PERMANENT'), request_id: 'q2' }); });
      act(() => { rt.respond('r7', true); });
      await act(async () => {});
      expect(w.of('lease.respond').map((m) => m.accept)).toEqual([true, true]);
      expect(save).not.toHaveBeenCalled();
      expect(rt.get('r7').notice ?? '').not.toContain('담당자는 바뀌지 않았습니다');
    } finally { save.mockRestore(); }
  });
  it('[변이 D3] 폰 조종 화면 「조종권 요청」(data-u1-lease) → 기간 창 · 고르기 전 보냄 0 · 고르면 duration', () => {
    mount('u-park', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/drive/r7'); serve('r7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'request')); });
    click($('[data-u1-lease]')!);
    expect($('[data-duration]')).not.toBeNull();
    expect(w.of('lease.request')).toHaveLength(0);
    click($('[data-duration-pick="TODAY"]')!);
    expect(w.of('lease.request').map((m) => m.duration)).toEqual(['TODAY']);
  });
  it('[변이 D10] PERMANENT 거절: PATCH 없음', async () => {
    const save = vi.spyOn(api, 'saveRobot').mockResolvedValue({} as never);
    try {
      mount('u-kim', ON()); serve('r7');
      act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
      act(() => { w.recv(ask('PERMANENT')); });
      act(() => { rt.respond('r7', false); });
      await act(async () => {});
      expect(w.of('lease.respond').map((m) => m.accept)).toEqual([false]);
      expect(save).not.toHaveBeenCalled();
    } finally { save.mockRestore(); }
  });
  // 조정 21:52 · app-lx 21:58 #15: 서버는 쥔 ADMIN 연결 하나에 route ADMIN 으로 보냄 → 4 s 뒤 ADMIN 이 반납해 요청이 취소됨. PC 창은 data-takeover-ask(proto u11)
  for (const route of ['ADMIN', 'OWNER', null] as const) {
    it(`[#15] 총괄이 쥔 남의 로봇(담당 박) · PC 로봇 탭: 기간(H1) 든 lease.requested route ${route} → 수락 창 · 글 끝 「 · 1 시간」`, () => {
      mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
      act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
      act(() => { w.recv({ ...ask('H1', route ?? 'ADMIN'), ...(route ? {} : { route: undefined }) }); });
      expect(rt.get('r7').incoming?.duration).toBe('H1');
      expect($('[data-takeover-ask]')).not.toBeNull();
      expect($('[data-ask-title]')!.textContent).toMatch(new RegExp(` · ${DURATION_NAME.H1}$`));   // 총괄 · 쥔 사람 창 같은 꼴(조정 22:07)
    });
  }
  it('[#15] 받은 뒤 쥔 총괄이 반납 → 서버 lease.result CANCELED(같은 request_id) → 창 닫힘 · 응답 보냄 0', () => {
    mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv(ask('H1')); });
    expect($('[data-takeover-ask]')).not.toBeNull();
    act(() => { w.recv(leaseA('r7', null, null, 'take')); });   // 반납 프레임이 먼저
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'CANCELED' }); });
    expect(rt.get('r7').incoming).toBeNull();
    expect($('[data-takeover-ask]')).toBeNull();
    expect(w.of('lease.respond')).toHaveLength(0);
  });
  it('[조정 22:07] route ADMIN 창: CANCELED 없이 반납 프레임만 오면 마감(until) 지나 창이 닫힘 · 응답 0', () => {
    mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv({ ...ask('H1'), expires_at: new Date(Date.now() + 5_000).toISOString() }); });
    expect($('[data-takeover-ask]')).not.toBeNull();
    act(() => { w.recv(leaseA('r7', null, null, 'take')); });   // 반납 · CANCELED 없음
    tick(4_000);
    expect($('[data-takeover-ask]')).not.toBeNull();   // 마감 전에는 그대로
    tick(1_500);
    expect($('[data-takeover-ask]')).toBeNull();
    expect(w.of('lease.respond')).toHaveLength(0);
  });
  // 조정 22:21 · 22:12:22 실기: 쥔 총괄이 수락했는데 서버 lease_log 에 ACCEPT 없음. 서버가 멈춘 사이 lease.respond 답이 ok:false(POLICY_STALE 등)면 창만 사라지고 말이 없으면 안 됨
  const tap = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
  const failWith = (code: string) => { reply = (m) => (m.t === 'lease.respond' ? { ok: false, error: { code, message: '서버 문장', detail: {} } } : { ok: true }); };
  const band = () => $('[data-answer-fail="r7"]');
  for (const code of ['POLICY_STALE', 'SERVER_BUSY', 'NETWORK'] as const) {
    it(`[조정 22:21] 쥔 총괄 · PC 로봇 탭 수락 → lease.respond 답 ok:false ${code} → 창은 닫히고 띠(role alert)에 「수락이 반영되지 않았습니다」 · 닫기까지 남음`, () => {
      failWith(code);
      mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
      act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
      act(() => { w.recv(ask('H1')); });
      tap($('[data-takeover-ask] [data-give]')!);
      expect(w.of('lease.respond').map((m) => m.accept)).toEqual([true]);
      expect($('[data-takeover-ask]')).toBeNull();
      expect(band()!.getAttribute('role')).toBe('alert');
      expect(band()!.textContent).toContain(ANSWER_FAIL.accept);
      expect(band()!.getAttribute('data-answer-code')).toBe(code);
      expect(band()!.closest('[data-u4-alert]')).not.toBeNull();   // W118: 로봇 탭 = 위 가운데 알림 섬 줄(머리줄 상자 아님)
      expect($('[data-band] [data-answer-fail]')).toBeNull();
      tick(20_000);
      expect(band()).not.toBeNull();   // 몇 초 뒤 사라지는 띠 아님(data-persist)
      click([...band()!.querySelectorAll('button')].find((x) => x.textContent === '닫기')!);
      expect(band()).toBeNull();
    });
  }
  it('[조정 22:21] 조종 화면 밖(PC 기록 탭)에서 수락 · 거절 실패도 띠에 · 성공 답이면 띠 없음 · 새 요청이 오면 앞 띠 지움', () => {
    mount('u-kim', ON(), false, '#/history'); serve('r7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv(ask('H1')); });
    tap($('[data-takeover-ask] [data-give]')!);
    expect(band()).toBeNull();   // ok:true
    failWith('POLICY_STALE');
    act(() => { w.recv({ ...ask('H1'), request_id: 'q2' }); });
    tap($('[data-takeover-ask] [data-keep]')!);
    expect(w.of('lease.respond').map((m) => m.accept)).toEqual([true, false]);
    expect(band()!.textContent).toContain(ANSWER_FAIL.reject);
    act(() => { w.recv({ ...ask('H1'), request_id: 'q3' }); });
    expect(band()).toBeNull();
  });
  // 조정 22:33: 답이 아예 없으면(서버 멈춤) 요청 창 남은 시간 · 10 초 중 짧은 쪽 뒤 넘기는 중을 풀고 같은 띠(TIMEOUT) · 늦은 성공 답은 띠를 지움
  const noAnswer = () => { reply = (m) => (m.t === 'lease.respond' ? null : { ok: true }); };
  it(`[조정 22:33] 수락 답 없음 · 창 30 초 → ${ANSWER_MS} ms 까지는 넘기는 중 · 그 뒤 띠 TIMEOUT · busy 풀림 · 늦은 성공 답이 오면 띠 지움`, () => {
    noAnswer();
    mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv(ask('H1')); });
    tap($('[data-takeover-ask] [data-give]')!);
    expect(rt.get('r7').busy).toBe('give');
    tick(ANSWER_MS - 100);
    expect(band()).toBeNull();
    expect(rt.get('r7').busy).toBe('give');
    tick(200);
    expect(rt.get('r7').busy).toBeNull();
    expect(band()!.getAttribute('data-answer-code')).toBe('TIMEOUT');
    expect(band()!.textContent).toContain(ANSWER_LOST.accept);   // 반영 모름 = 「안 됐다」 고 하지 않음(조정 22:39)
    expect(band()!.textContent).not.toContain('반영되지 않았습니다');
    const id = w.of('lease.respond')[0].id;
    act(() => { w.recv({ t: 'reply', id, ok: true }); });
    expect(band()).toBeNull();
  });
  it('[조정 22:33] 창 남은 시간이 10 초보다 짧으면(5 초) 그 뒤 TIMEOUT · 늦은 실패 답이면 띠는 남고 코드가 서버 것으로', () => {
    noAnswer();
    mount('u-kim', ON(), false, '#/history'); serve('r7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv({ ...ask('H1'), expires_at: new Date(Date.now() + 5_000).toISOString() }); });
    tap($('[data-takeover-ask] [data-keep]')!);
    tick(4_900);
    expect(band()).toBeNull();
    tick(200);
    expect(band()!.getAttribute('data-answer-code')).toBe('TIMEOUT');
    expect(band()!.textContent).toContain(ANSWER_LOST.reject);
    act(() => { w.recv({ t: 'reply', id: w.of('lease.respond')[0].id, ok: false, error: { code: 'POLICY_STALE', message: 'x', detail: {} } }); });
    expect(band()!.getAttribute('data-answer-code')).toBe('POLICY_STALE');
    expect(band()!.textContent).toContain(ANSWER_FAIL.reject);   // 늦게라도 거절 답이 오면 「반영되지 않았습니다」
  });
  it('[조정 22:33] 제때 온 성공 답 + 쥔 사람이 바뀐 lease 프레임 뒤에는 시간이 지나도 띠 없음', () => {
    mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv(ask('H1')); });
    tap($('[data-takeover-ask] [data-give]')!);
    tick(1_500);
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });   // 정지 확인 뒤 요청자에게
    tick(ANSWER_MS + 1_000);
    expect(band()).toBeNull();
  });
  // 조정 22:43 F12: 수락 답 ok:true 인데 쥔 사람이 그대로(lease 프레임 없음) → 말없이 두지 않음
  it(`[조정 22:43] 수락 ok:true 뒤 ${ANSWER_MS} ms 안에 쥔 사람이 바뀌지 않으면 띠 NO_GRANT(「확인하세요」 글) · 넘기는 중 풀림`, () => {
    mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv(ask('H1')); });
    tap($('[data-takeover-ask] [data-give]')!);
    tick(ANSWER_MS - 100);
    expect(band()).toBeNull();
    tick(200);
    expect(band()!.getAttribute('data-answer-code')).toBe('NO_GRANT');
    expect(band()!.textContent).toContain(ANSWER_LOST.accept);
    expect(rt.get('r7').busy).toBeNull();
  });
  it('[조정 22:43] 거절 ok:true 는 쥔 사람이 그대로가 맞음 → 띠 없음', () => {
    mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv(ask('H1')); });
    tap($('[data-takeover-ask] [data-keep]')!);
    tick(ANSWER_MS + 1_000);
    expect(band()).toBeNull();
  });
  // 조정 22:44 #30: 서버 앞 검사(realtime.py 2003-2051)는 WS 답만 ok:false 로 보냄 — 후보 코드마다 띠가 뜨고 코드가 남는다
  for (const code of ['ROBOT_OFFLINE', 'ROBOT_AUTH_PENDING', 'REMOTE_HELD', 'LEASE_NOT_APPROVER', 'LEASE_REQUEST_STALE'] as const) {
    it(`[조정 22:44 #30] 수락 답 ok:false ${code} → 띠 「반영되지 않았습니다」 · data-answer-code=${code}`, () => {
      failWith(code);
      mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
      act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
      act(() => { w.recv(ask('H1')); });
      tap($('[data-takeover-ask] [data-give]')!);
      expect(band()!.getAttribute('data-answer-code')).toBe(code);
      expect(band()!.textContent).toContain(ANSWER_FAIL.accept);
    });
  }
  it('[조정 22:21] 쥔 총괄 · 폰 수락 → ok:false POLICY_STALE → 띠에 실패 글', () => {
    failWith('POLICY_STALE');
    mount('u-kim', ON(), true, '#/fleet'); serve('r7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); });
    act(() => { w.recv(ask('H1')); });
    tap([...box.querySelectorAll('button')].find((b) => b.textContent?.includes('수락'))!);
    expect(w.of('lease.respond').map((m) => m.accept)).toEqual([true]);
    expect(band()!.textContent).toContain(ANSWER_FAIL.accept);
  });
  it('[조정 22:07] 폰 쥔 사람 창 글도 끝에 기간', () => {
    mount('u-park', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/fleet'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L1', 'return')); });
    act(() => { w.recv(ask('TODAY', 'OWNER')); });
    expect(box.textContent).toContain(`조종권을 요청했습니다 · ${DURATION_NAME.TODAY}`);
  });
  it('[조정 22:07] 마감 지난 요청(r7)이 남아 있어도 다른 로봇(r3)의 살아 있는 요청 창은 뜸', () => {
    mount('u-kim', ON()); serve('r3', 'r7'); pick('Go2-7');
    act(() => { w.recv(leaseA('r7', KIM, 'L1', 'return')); w.recv(leaseA('r3', KIM, 'L3', 'return')); });
    act(() => { w.recv({ ...ask('H1'), expires_at: new Date(Date.now() + 2_000).toISOString() }); });
    tick(2_500);
    expect($('[data-takeover-ask]')).toBeNull();
    act(() => { w.recv({ ...ask('TODAY'), robot: 'r3', request_id: 'q3', robot_name: 'Go2-3' }); });
    expect($('[data-takeover-ask]')?.textContent).toContain('Go2-3');
  });
  it('[조정 22:07] 폰 조종 화면(drive.tsx) 쥔 사람 창 글도 끝에 기간', () => {
    mount('u-park', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/drive/r7'); serve('r7');
    act(() => { w.recv(leaseA('r7', PARK, 'L1', 'return')); });
    act(() => { w.recv(ask('TODAY', 'OWNER')); });
    expect(box.textContent).toContain(`조종권을 요청했습니다 · ${DURATION_NAME.TODAY}`);
  });
  it('영어 키', () => {
    for (const t of [PERIOD_END, ...Object.values(ANSWER_FAIL), ...Object.values(ANSWER_LOST), ...Object.values(DURATION_NAME), '얼마 동안 조종할까요?']) expect(EN[t], t).toBeTruthy();
  });
});

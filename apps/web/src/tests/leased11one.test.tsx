// D11 조종 단추 · 조종권 단추 한 규칙(lead 16:00) · 서버 프레임 차례는 leased11codex 와 같은 가짜 WS
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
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
  w.auto = (m) => { const x = reply(m); if (x !== null) w.recv({ t: 'reply', id: m.id, ...(x as object) }); };   // null = 답 안 함(아직 안 옴)
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const pick = (name: string) => click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === name)!);
const btn = () => $('[data-u4-lease]');
const ON = (extra: Partial<Robot> = {}) => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, ...extra } : r));
beforeEach(() => { reply = () => ({ ok: true }); });


// D11 한 규칙(lead 16:00): 조종권 일(요청 · 요청 취소 · 회수 · 돌려주기)은 서버 lease_actions 를 따르는 조종권 단추 하나에만.
// 조종 단추는 조종만 — 남이 쥐었으면 누가 보든 「조종 시작」 흐림 + 까닭에 다음 할 일 · rt.request 를 부르지 않음
const drive = () => $('[data-u4-drive]')!;
const why = () => $('[data-u4-drive-why]')?.textContent ?? '';
const ctlText = () => `${$('.ctl')!.textContent ?? ''}${$('[data-u4-alert]')?.textContent ?? ''}`;   // W111: 까닭 글은 알림 섬(로봇 탭 = 3D 칸 위 가운데)
const count = (t: string) => ctlText().split(t).length - 1;
const leases = () => box.querySelectorAll('[data-u4-lease]').length;

describe('D11 조종 단추 · 조종권 단추 한 규칙', () => {
  it('운영자 · 남이 쥔 로봇(action request): 조종 단추 「조종 시작」 흐림 · 까닭 「조종하려면 조종권 요청을 누르세요」 · 조종권 요청은 조종권 단추 하나', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, null, 'request')); });
    expect(drive().textContent).toContain('조종 시작');
    expect(drive().getAttribute('aria-disabled')).toBe('true');
    expect(why()).toContain('조종하려면 조종권 요청을 누르세요');
    expect(leases()).toBe(1);
    expect(btn()!.getAttribute('data-u4-lease')).toBe('request');
    expect(count('조종권 요청')).toBe(2);   // 조종권 단추 글 + 까닭 글의 «조종하려면 조종권 요청»
    expect(drive().textContent).not.toContain('조종권 요청');
  });
  it('운영자가 조종 단추를 눌러도 lease.request 가 나가지 않음 · 조종권 단추로는 나감', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, null, 'request')); });
    click(drive());
    expect(w.of('lease.request')).toHaveLength(0);
    expect(w.of('lease.take')).toHaveLength(0);
    click(btn()!);
    expect(w.of('lease.request').map((m) => m.robot)).toEqual(['r7']);
    click(drive());   // 요청을 보낸 뒤(빌린 조종 조각이 붙음)에도 조종 단추는 요청을 다시 보내지 않음
    expect(w.of('lease.request')).toHaveLength(1);
    expect(drive().textContent).not.toContain('요청');
    expect(drive().getAttribute('aria-disabled')).toBe('true');   // 빌린 조종 조각이 붙어도 남이 쥐는 동안은 흐림
  });
  it('총괄 · 남이 쥔 로봇(action recall): 조종 단추 「조종 시작」 흐림 · 까닭 「조종하려면 조종권 회수를 누르세요」 · 단추는 회수 하나 · 「조종권 요청」 글 없음', () => {
    mount('u-kim', ON({ leaseActions: 'recall' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    expect(drive().textContent).toContain('조종 시작');
    expect(drive().getAttribute('aria-disabled')).toBe('true');
    expect(why()).toContain('조종하려면 조종권 회수를 누르세요');
    expect(leases()).toBe(1);
    expect(btn()!.getAttribute('data-u4-lease')).toBe('recall');
    expect(count('조종권 요청')).toBe(0);
    click(drive());
    expect(w.of('lease.request')).toHaveLength(0);
    expect(w.of('lease.take')).toHaveLength(0);
  });
  it('담당 본인 · 아무도 안 쥠(action none): 조종권 단추 없음 · 조종 단추 「조종 시작」 누를 수 있음', () => {
    mount('u-park', ON({ leaseActions: 'none' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    expect(leases()).toBe(0);
    expect(drive().textContent).toContain('조종 시작');
    expect(drive().getAttribute('aria-disabled')).toBeNull();
    expect(why()).toBe('');
  });
  // reviewer 16:22 구멍 · lead 결정 나: 담당자가 빌려준 뒤 서버 action 이 none · return · cancel · 없음이어도 조종 단추는 흐림 · 누르면 까닭만 · 보냄 0
  for (const a of ['none', 'return', 'cancel', undefined]) it(`담당 본인 · 남(이OO)이 쥠 · action ${a ?? '없음'}: 조종 단추 흐림 · 「되찾기는 총괄에게」 까닭 · 눌러도 request · take · recall 0`, () => {
    mount('u-park', ON(a ? { leaseActions: a } : {}));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, a)); });
    expect(drive().textContent).toContain('조종 시작');
    expect(drive().getAttribute('aria-disabled')).toBe('true');
    expect(why()).toBe(a === 'cancel' ? '조종권 요청의 답을 기다리는 중입니다.' : '다른 사람이 조종 중입니다 · 되찾기는 총괄에게 요청하세요');   // cancel = 걸린 요청이 있음(P3: 같은 상태에서 까닭)   // 담당자는 서버가 none 만 줌(되찾기 단추 없음 · app-lx 16:21)
    click(drive());
    for (const t of ['lease.request', 'lease.take', 'lease.recall']) expect(w.of(t)).toHaveLength(0);
  });
  it('운영자 · 남이 쥠 · action return 처럼 request · recall · cancel 아닌 값: 조종 단추 흐림 · 일반 까닭 · 보냄 0', () => {
    mount('u-lee', ON({ leaseActions: 'none' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, null, 'none')); });
    expect(drive().getAttribute('aria-disabled')).toBe('true');
    expect(why()).toBe('다른 사람이 조종 중입니다');   // action none = 조종권 단추 없음 → 단추를 가리키지 않음(Codex P3 16:41)
    expect(leases()).toBe(0);
    click(drive());
    for (const t of ['lease.request', 'lease.take', 'lease.recall']) expect(w.of(t)).toHaveLength(0);
  });
  it('운영자 · 아무도 안 쥠 · 서버 action cancel · 내 요청 기록 없음(새로 고침 등): 조종 단추 흐림 · 「답을 기다리는 중」 · 보냄 0 (Codex P2 16:25)', () => {
    mount('u-lee', ON({ leaseActions: 'cancel' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', null, null, 'cancel')); });
    expect(btn()!.getAttribute('data-u4-lease')).toBe('cancel');
    expect(drive().getAttribute('aria-disabled')).toBe('true');
    expect(why()).toContain('조종권 요청의 답을 기다리는 중입니다.');
    click(drive());
    for (const t of ['lease.request', 'lease.take', 'lease.recall']) expect(w.of(t)).toHaveLength(0);
  });
  it('총괄 · 회수를 누른 뒤(답 전): 까닭이 「회수하는 중」 · 「회수를 누르세요」 아님 · 조종 단추로 보냄 0 (Codex P3 16:25)', () => {
    mount('u-kim', ON({ leaseActions: 'recall' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    reply = (m) => (m.t === 'lease.recall' ? null : { ok: true });   // 회수 답이 아직 안 옴
    click(btn()!);
    expect(w.of('lease.recall')).toHaveLength(1);
    expect(why()).toContain('조종권을 회수하는 중입니다.');
    expect(why()).not.toContain('회수를 누르세요');
    click(drive());
    expect(w.of('lease.recall')).toHaveLength(1);
    for (const t of ['lease.request', 'lease.take']) expect(w.of(t)).toHaveLength(0);
  });
  it('목록 holder 는 남인데 실시간 lease 프레임이 holder null(놓음): 낡은 목록 값으로 막지 않음 · 「조종 시작」 누를 수 있음 (Codex P2 16:41)', () => {
    mount('u-park', ON({ holder: { id: 'u-lee', name: '이OO', type: 'USER' } as Robot['holder'], leaseActions: 'none' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    expect(drive().getAttribute('aria-disabled')).toBeNull();
    expect(why()).toBe('');
  });
  // W52(팀장 11:21 「데모도 실제 로봇」): 예전 기대 「내 담당 데모 로봇만 …」 대신 실기와 같은 까닭 글 · 같은 막음
  it('데모 로봇(남의 담당): 까닭이 실기와 같은 「내 담당 로봇만 조종할 수 있습니다.」(시뮬 · 데모라 하지 않음 · W52)', async () => {
    const av = vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 'r7', state: 'IDLE', demo: true, location_label: null, busy_label: null, busy_slot_id: null }] } as never);
    try {
      mount('u-lee', ON({ sim: true, serverDrive: false }));
      serve('r3', 'r7');
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      pick('Go2-7');
      expect(why()).toBe('내 담당 로봇만 조종할 수 있습니다.');
      act(() => root?.unmount());
      mount('u-lee', ON({ serverDrive: true }));   // 같은 자리 실기(남의 담당)
      serve('r3', 'r7');
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      pick('Go2-7');
      expect(why()).toBe('내 담당 로봇만 조종할 수 있습니다.');
    } finally { av.mockRestore(); }
  });
});

// D11 폰 u1(lead 16:34): PC 와 같은 막음 · 같은 까닭 규칙. 조종권 일은 u1-lease 단추에만
describe('D11 폰 u1: 조종 단추 막음 · 까닭은 PC 와 같은 규칙', () => {
  const go = () => $('.u1-go') as HTMLButtonElement;
  const pwhy = () => $('[data-why]')?.textContent ?? '';
  const sent0 = () => { for (const t of ['lease.request', 'lease.take', 'lease.recall']) expect(w.of(t)).toHaveLength(0); };
  // 폰은 담당 아닌 운영자에게 남의 로봇 조종 화면을 열지 않는다(「담당 로봇이 아닙니다」) — 운영자 경우는 PC 시험만, 폰은 담당자 · 총괄
  const phone = (user: string, a?: string) => { mount(user, ROBOTS.map((r) => ({ ...r, serverDrive: true, ...(a ? { leaseActions: a } : {}) })), true, '#/drive/r7'); serve('r7'); };
  for (const a of ['none', 'return', 'cancel', undefined]) it(`담당 본인 · 남(이OO)이 쥠 · action ${a ?? '없음'}: 「조종」 흐림 · 보냄 0`, () => {
    phone('u-park', a);
    act(() => { w.recv(leaseA('r7', LEE, null, a)); });
    expect(go().disabled).toBe(true);
    expect(pwhy()).toBe(a === 'cancel' ? '조종권 요청의 답을 기다리는 중입니다.' : '다른 사람이 조종 중입니다 · 되찾기는 총괄에게 요청하세요');
    click(go()); sent0();
  });
  it('목록 holder 는 남인데 실시간 holder null: 「조종」 누를 수 있음 · lease.take (Codex P2 16:41)', () => {
    mount('u-park', ROBOTS.map((r) => ({ ...r, serverDrive: true, ...(r.id === 'r7' ? { holder: { id: 'u-lee', name: '이OO', type: 'USER' } as Robot['holder'], leaseActions: 'none' } : {}) })), true, '#/drive/r7'); serve('r7');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    expect(go().disabled).toBe(false);
    click(go());
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
  });
  it('총괄 · 아무도 안 쥠 · 서버 action cancel(걸린 요청 · 내 기록 없음): 「조종」 흐림 · 「답을 기다리는 중」 · 보냄 0', () => {
    phone('u-kim', 'cancel');
    act(() => { w.recv(leaseA('r7', null, null, 'cancel')); });
    expect(go().disabled).toBe(true);
    expect(pwhy()).toBe('조종권 요청의 답을 기다리는 중입니다.');
    click(go()); sent0();
  });
  it('총괄 · 회수를 누른 뒤(답 전): 까닭 「회수하는 중」 · 「조종」 으로 보냄 0', () => {
    phone('u-kim', 'recall');
    act(() => { w.recv(leaseA('r7', LEE, null, 'recall')); });
    expect(pwhy()).toBe('조종하려면 조종권 회수를 누르세요');
    reply = (m) => (m.t === 'lease.recall' ? null : { ok: true });
    click($('[data-u1-lease]')!);
    expect(w.of('lease.recall')).toHaveLength(1);
    expect(pwhy()).toBe('조종권을 회수하는 중입니다.');
    expect(go().disabled).toBe(true);
    click(go());
    expect(w.of('lease.recall')).toHaveLength(1);
    for (const t of ['lease.request', 'lease.take']) expect(w.of(t)).toHaveLength(0);
  });
  it('담당 본인 · 아무도 안 쥠(action none): 「조종」 누를 수 있음 · lease.take', () => {
    phone('u-park', 'none');
    act(() => { w.recv(leaseA('r7', null, null, 'none')); });
    expect(go().disabled).toBe(false);
    click(go());
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
  });
});

// 실패 50(W1 s34_10_zoom_take): 카메라 두 번 눌러 연 큰 보기에서 조종권 단추를 누르면 보기 조각(Viewed) → 조종 조각(Driven)으로 바뀌며 큰 보기가 닫혔다.
// 고른 칸(view)처럼 큰 보기도 Robot1 이 쥔다 → 조각이 바뀌어도 그대로
describe('[50] 큰 보기 · 조종 조각이 붙어도 머묾', () => {
  it('운영자 · 남이 쥔 로봇: 큰 보기 → 조종권 요청(조종 조각 붙음) → 큰 보기 그대로', () => {
    mount('u-lee', ON({ leaseActions: 'request' }));
    serve('r3', 'r7');
    pick('Go2-7');
    act(() => { w.recv(leaseA('r7', PARK, null, 'request')); });
    act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect($('[data-u4-zoom]')).not.toBeNull();
    click(btn()!);
    expect(w.of('lease.request').map((m) => m.robot)).toEqual(['r7']);
    expect($('[data-u4-zoom]')).not.toBeNull();
  });
});

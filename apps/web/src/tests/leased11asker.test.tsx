// D11 요청자 화면(lead 07:28 · 07:30 · 07:31 A): 담당 아닌 운영자가 PC 로봇 탭 조종권 단추로 요청 → 허가 → 조종.
// drive.test.tsx 의 폰 요청자 시험 일곱을 옮김(폰 목록은 ADR-003 으로 담당 로봇만 · 담당자는 이제 요청하지 않고 take). 단언은 옛 시험 그대로, 폰 「조종」 단추 자리는 PC 조종권 단추
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, fail, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { COOLDOWN_S, FREE_TEXT, REQUEST_S } from '../rt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' }, LEE = { id: 'u-lee', name: '이OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers();
  delete (document as { visibilityState?: string }).visibilityState;
});
const R7ASK = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, leaseActions: 'request' } : r));
function mount(_phone: boolean, user: string, hash: string, robots: Robot[]) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const $ = <T extends HTMLElement = HTMLElement>(s: string) => box.querySelector<T>(s)!;
const text = () => box.textContent!;
// A4(조정 21:13): 「조종권 요청」 은 기간 창을 먼저 연다 → 이 파일의 요청 흐름 시험은 기간 1 시간을 고른 것으로 이어 감(기간 창 자체는 a4duration.test)
const click = (el: Element) => { act(() => { (el as HTMLElement).click(); }); const d = document.querySelector<HTMLElement>('[data-duration-pick="H1"]'); if (d) act(() => { d.click(); }); };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const recv = (m: object) => act(() => { w.recv(m); });
const cmds = () => w.of('cmd');
const hide = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};
function serve(me: { id: string; name: string }, ...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
    void me;
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const pickR = (name: string) => act(() => { ([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === name) as HTMLElement).click(); });
/** PC 조종권 단추(서버 lease_actions · 내 요청 중이면 「요청 취소」) */
const lb = (t: string) => [...box.querySelectorAll<HTMLElement>('[data-u4-lease]')].find((b) => b.textContent === t);
const off = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';
const stopOn = () => { const s = $<HTMLButtonElement>('[data-stop]'); expect(s.disabled).toBe(false); expect(s.hidden).toBe(false); };
void REQUEST_S; void COOLDOWN_S;

describe('D11 요청자 = 담당 아닌 운영자 · PC 로봇 탭(drive.test 에서 옮긴 일곱)', () => {
  it(`요청자(PC 로봇 탭 · 담당 아닌 운영자): 남은 ${REQUEST_S}초 → 자동 거절 → ${COOLDOWN_S}초 재요청 제한 → 다시 가능, 서버 제한 오류는 문구로`, () => {
    mount(false, 'u-lee', '#/fleet', R7ASK);
    serve(LEE, 'r3', 'r1');
    pickR('Go2-7');
    recv(lease('r7', PARK));
    click(lb('조종권 요청')!);
    expect(w.of('lease.request')).toMatchObject([{ robot: 'r7' }]);   // 남이 조종 중이면 요청
    expect(w.of('lease.take')).toHaveLength(0);
    expect(text()).toContain('조종권을 요청했습니다답을 기다리는 중 · 10 초');   // 위 한 줄(시안 u11_2) 하나만 · 키 줄에 같은 글을 되풀이하지 않음(W102)
    expect(text()).not.toContain('조종권을 요청했습니다. (10초)');
    expect(lb('조종권 요청')).toBeUndefined();                          // 다시 요청할 단추 없음(요청 취소만)
    tick(3000);
    expect(text()).toContain('답을 기다리는 중 · 7 초');
    tick(7000);
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'TIMEOUT' });
    expect(text()).toContain('응답이 없어 요청이 끝났습니다.');
    expect(text()).toContain('30초 뒤 다시 요청할 수 있습니다.');
    tick(29_000);
    expect(off(lb('조종권 요청')!)).toBe(true);
    tick(1000);
    expect(off(lb('조종권 요청')!)).toBe(false);
    w.auto = (m) => (m.t === 'lease.request' ? fail('LEASE_REQUEST_COOLDOWN', 'cooldown') : { ok: true });
    click(lb('조종권 요청')!);
    expect(text()).toContain('요청이 거절·시간 초과·취소로 끝난 뒤 30초 안에는 다시 요청할 수 없습니다. 잠시 뒤 다시 누르세요.');
    expect(text()).not.toContain('cooldown');
  });
  it('[B3] 요청자(PC 로봇 탭 · 담당 아닌 운영자) 화면이 숨겨진 뒤 넘겨받은 조종권은 바로 반납', () => {
    mount(false, 'u-lee', '#/fleet', R7ASK);
    serve(LEE, 'r3', 'r1');
    pickR('Go2-7');
    recv(lease('r7', PARK));
    click(lb('조종권 요청')!);
    hide();
    recv(lease('r7', null));
    recv(lease('r7', LEE, 'L-late'));
    expect(w.of('hidden')).toMatchObject([{ robot: 'r7' }]);
    tick(200);
    expect(cmds()).toHaveLength(0);
  });
  it('떠난 화면(PC 로봇 탭 → 다른 탭 · 담당 아닌 운영자)에 늦게 온 조종권도 바로 반납', () => {
    mount(false, 'u-lee', '#/fleet', R7ASK);
    serve(LEE, 'r3', 'r1');
    pickR('Go2-7');
    recv(lease('r7', PARK));
    click(lb('조종권 요청')!);
    act(() => { location.hash = '#/history'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(location.hash).toBe('#/history');
    recv(lease('r7', LEE, 'L-late'));
    expect(w.of('hidden')).toMatchObject([{ robot: 'r7' }]);
    tick(200);
    expect(cmds()).toHaveLength(0);
  });
  it('요청자(PC 로봇 탭 · 담당 아닌 운영자): 서버 답 전에도 [요청 취소] → lease.cancel, CANCELED 로 대기 표시가 닫힘. 화면이 30 s 를 따로 세지 않고 서버 제한 응답을 안내', () => {
    mount(false, 'u-lee', '#/fleet', R7ASK);
    serve(LEE, 'r3', 'r1');
    pickR('Go2-7');
    recv(lease('r7', PARK));
    w.auto = (m) => (m.t === 'lease.request' ? undefined : { ok: true });   // 요청의 답이 아직 안 옴
    click(lb('조종권 요청')!);
    expect(text()).toContain('조종권을 요청했습니다답을 기다리는 중');
    click(lb('요청 취소')!);
    expect(w.of('lease.cancel')).toMatchObject([{ robot: 'r7' }]);
    expect(text()).toContain('조종권을 요청했습니다요청을 취소하는 중입니다');
    expect(off(lb('요청 취소')!)).toBe(true);
    stopOn();
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'CANCELED' });
    expect(lb('요청 취소')).toBeUndefined();
    expect(text()).toContain('요청을 취소했습니다.');
    expect(text()).not.toContain('초 뒤 다시 요청할 수 있습니다');
    expect(off(lb('조종권 요청')!)).toBe(false);
    w.auto = (m) => (m.t === 'lease.request' ? fail('LEASE_REQUEST_COOLDOWN', '30초 뒤 다시 요청하세요.') : { ok: true });
    click(lb('조종권 요청')!);
    expect(text()).toContain('요청이 거절·시간 초과·취소로 끝난 뒤 30초 안에는 다시 요청할 수 없습니다.');
    expect(lb('요청 취소')).toBeUndefined();
    stopOn();
  });
  it('취소가 늦음(LEASE_REQUEST_STALE · PC 로봇 탭 · 담당 아닌 운영자) → 쉬운 문구, 서버 문장·코드는 그대로 안 보임', () => {
    mount(false, 'u-lee', '#/fleet', R7ASK);
    serve(LEE, 'r3', 'r1');
    pickR('Go2-7');
    recv(lease('r7', PARK));
    w.auto = (m) => (m.t === 'lease.cancel' ? fail('LEASE_REQUEST_STALE', '현재 연결의 요청이 끝났습니다.') : { ok: true });
    click(lb('조종권 요청')!);
    click(lb('요청 취소')!);
    expect(text()).toContain('요청이 이미 끝났습니다(넘겨받는 중이거나 거절·시간 초과). 지금 조종권 상태를 확인하세요.');
    expect(text()).not.toContain('LEASE_REQUEST_STALE');
    expect(off(lb('요청 취소')!)).toBe(false);
    stopOn();
  });
  it('요청자(PC 로봇 탭 · 담당 아닌 운영자): 수락 뒤 정지 확인 중(lease null)에도 [요청 취소] → CANCELED 로 닫히고 «조종권이 비었습니다»', () => {
    mount(false, 'u-lee', '#/fleet', R7ASK);
    serve(LEE, 'r3', 'r1');
    pickR('Go2-7');
    recv(lease('r7', PARK));
    click(lb('조종권 요청')!);
    recv(lease('r7', null));                               // 조종권자가 넘기기 → 정지 확인 중
    expect(text()).toContain('로봇 정지를 확인한 뒤 조종권을 받습니다.');
    expect(off(lb('요청 취소')!)).toBe(false);
    click(lb('요청 취소')!);
    expect(w.of('lease.cancel')).toMatchObject([{ robot: 'r7' }]);
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'CANCELED' });
    expect(lb('요청 취소')).toBeUndefined();
    expect(text()).toContain(`요청을 취소했습니다. ${FREE_TEXT}`);
    expect(text()).not.toContain('정지를 확인한 뒤');
    stopOn();
  });
  it('취소가 확정보다 늦음(PC 로봇 탭 · 담당 아닌 운영자): 내 lease 를 받은 뒤 STALE → «이미 받았습니다·조종 끝내기» 안내, 취소 단추 없음', () => {
    mount(false, 'u-lee', '#/fleet', R7ASK);
    serve(LEE, 'r3', 'r1');
    pickR('Go2-7');
    recv(lease('r7', PARK));
    click(lb('조종권 요청')!);
    recv(lease('r7', null));
    w.auto = (m) => (m.t === 'lease.cancel' ? undefined : { ok: true });
    click(lb('요청 취소')!);
    recv(lease('r7', LEE, 'L-lee'));
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' });
    recv({ t: 'reply', id: w.of('lease.cancel')[0].id, ok: false, error: { code: 'LEASE_REQUEST_STALE', message: '현재 연결의 요청이 끝났습니다.', detail: { status: 409 } } });
    expect(text()).toContain('취소하기 전에 조종권을 받았습니다. 조종하지 않으려면 [조종 끝내기]를 누르세요.');
    expect(lb('요청 취소')).toBeUndefined();
    expect($('[data-u4-drive="mine"]')).not.toBeNull();     // PC 의 「조종 끝내기」 = 내 조종 단추(누르면 반납)
    stopOn();
  });
});

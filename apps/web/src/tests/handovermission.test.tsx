// 넘겨받기 뒤따름(조정 20:41 · app-lx 20:42): 임무 화면 조종권 단추(leaseGate · gateGo) · 창 한 곳(App) · PC 로봇 탭 빌린 운영자(lease_actions take)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assignment, Scenario } from '../../../contracts/ts';
import { App } from '../App';
import { api } from '../api';
import { simTune } from '../phone';
import { HANDOVER_ASK, rt } from '../rt';
import { RunCtl } from '../screens/missionrun';
import type { Robot, User } from '../fake';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); settingsMock.mockRestore(); simTune(null); rt.disconnect(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const held = (who: string, kind?: string) => ({ ok: false, error: { code: 'LEASE_HELD', message: '', detail: { holder: { user: { id: who }, ...(kind ? { client_kind: kind } : {}) } } } });
const withKind = (f: ReturnType<typeof lease>, kind: string, actions?: string) => ({ ...f, holder: f.holder && { ...f.holder, client_kind: kind }, ...(actions ? { lease_actions: actions } : {}) });
const wins = () => box.querySelectorAll('[data-handover]').length;

// 임무 화면(RunCtl) 단독: 창은 App 한 곳이 그린다 → 여기서는 단추 · 보냄 · rt 상태만
const R1: Robot = { id: 'r1', name: 'K-01', owner: 'u-lee', ownerName: '이OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true };
const SC = { id: 'sc1', name: '1층 순찰', version: 3, latest_version: 3, floor_ids: ['f1'], map_version_ids: ['mv1'], waypoints: [] } as unknown as Scenario;
const AS = { id: 'as1', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' } as unknown as Assignment;
function runctl(user: User, holder: { id: string; name: string }) {
  FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS);
  rt.connect(['r1']);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<RunCtl robot={R1} scen={SC} assign={AS} user={user} />); });
  const w = FakeWS.last;
  w.auto = (m) => (m.t === 'lease.take' && !m.handover ? held(user.id, 'app') : { ok: true });
  act(() => { w.open(); w.recv(state('r1', { latched: false })); w.recv(withKind(lease('r1', holder), 'app', 'take')); });
  return w;
}
const u = (id: string) => USERS.find((x) => x.id === id)!;
const leaseBtn = () => $('[data-run-lease]') as HTMLButtonElement | null;

describe('임무 화면 · 같은 사람 다른 기기', () => {
  for (const [who, what] of [['u-lee', '담당자'], ['u-kim', '총괄'], ['u-park', '빌린 운영자(담당 아님)']] as const) it(`${what}: 「조종권 가져오기」 = take(me) → 409 → 넘겨받기 상태(창은 App) · 요청 0 · 「다른 기기에서 조종 중입니다」`, () => {
    const me = u(who), w = runctl(me, { id: me.id, name: me.name });
    expect($('[data-run-gate]')!.textContent).toContain('다른 기기에서 조종 중입니다');
    expect($('[data-run-gate]')!.textContent).not.toContain(`${me.name} 님이 조종 중입니다`);
    expect(leaseBtn()!.dataset.runLease).toBe('take');
    expect(leaseBtn()!.textContent).toBe('조종권 가져오기');
    click(leaseBtn()!);
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r1']);
    expect(w.of('lease.request')).toHaveLength(0);
    expect(rt.get('r1').handover).toEqual({ kind: 'app' });
    expect(wins()).toBe(0);   // RunCtl 은 창을 그리지 않음(App 한 곳)
  });
  it('다른 사람이 쥠: 담당 아닌 운영자는 지금처럼 「조종권 요청」 · 글은 「OO 님이 조종 중입니다」', () => {
    const w = runctl(u('u-park'), { id: 'u-lee', name: '이OO' });
    expect($('[data-run-gate]')!.textContent).toContain('이OO 님이 조종 중입니다');
    expect(leaseBtn()!.dataset.runLease).toBe('request');
    click(leaseBtn()!);
    expect(w.of('lease.request')).toHaveLength(1);
    expect(rt.get('r1').handover ?? null).toBeNull();
  });
});

// App: 창은 한 곳 · 폰 조종 화면 · PC 로봇 탭 모두
function app(user: string, robots: Robot[], phone: boolean, hash: string) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((x) => x.id === user)} robots={robots} />); });
}
function serve(reply: (m: Record<string, unknown>) => unknown, ...ids: string[]) {
  const w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ...(reply(m) as object) }); };
  act(() => { w.open(); ids.forEach((id) => w.recv(state(id))); });
  return w;
}
const ON = ROBOTS.map((r) => ({ ...r, serverDrive: true }));

describe('창은 App 한 곳', () => {
  it('폰 조종 화면(담당자): 「조종」 → 409 → 창 정확히 하나 · 가져오기 = handover take · 취소 없이 닫힘', () => {
    app('u-park', ON, true, '#/drive/r7');
    const w = serve((m) => (m.t === 'lease.take' && !m.handover ? held('u-park', 'web') : { ok: true }), 'r7');
    act(() => { w.recv(withKind(lease('r7', { id: 'u-park', name: '박OO' }), 'web', 'take')); });
    click($('.u1-go')!);
    expect(wins()).toBe(1);
    expect($('[data-handover]')!.textContent).toContain(HANDOVER_ASK.web);
    click($('[data-handover-btn="take"]')!);
    expect(w.of('lease.take').filter((m) => m.handover).map((m) => m.robot)).toEqual(['r7']);
    expect(wins()).toBe(0);
  });
  it('폰 조종 화면 안에 임무 칸(RunCtl)이 함께 그려져도 창은 하나 · 취소 = 보냄 0', () => {
    app('u-park', ON, true, '#/drive/r7');
    const w = serve((m) => (m.t === 'lease.take' && !m.handover ? held('u-park', 'app') : { ok: true }), 'r7');
    act(() => { w.recv(withKind(lease('r7', { id: 'u-park', name: '박OO' }), 'app', 'take')); });
    const extra = document.createElement('div'); box.append(extra);   // 조종 화면 시트 안 임무 칸과 같은 자리(같은 App · 같은 rt)
    const r2 = createRoot(extra);
    act(() => { r2.render(<RunCtl robot={{ ...ON.find((r) => r.id === 'r7')!, sim: true }} scen={SC} assign={{ ...AS, robot_id: 'r7' } as Assignment} user={u('u-park')} />); });
    click(extra.querySelector('[data-run-lease]')!);
    expect(wins()).toBe(1);
    click($('[data-handover-btn="cancel"]')!);
    expect(wins()).toBe(0);
    expect(w.of('lease.take').filter((m) => m.handover)).toHaveLength(0);
    act(() => r2.unmount());
  });
  it('PC 로봇 탭 · 빌린 운영자(담당 아님): 서버 lease_actions take 면 조종 단추가 열림 → 창 하나 → 가져오기', () => {
    app('u-lee', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r)), false, '#/fleet');
    const w = serve((m) => (m.t === 'lease.take' && !m.handover ? held('u-lee', 'app') : { ok: true }), 'r3', 'r7');
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    act(() => { w.recv(withKind(lease('r7', { id: 'u-lee', name: '이OO' }), 'app', 'take')); });
    const drive = $('[data-u4-drive]')!;
    expect(drive.getAttribute('aria-disabled')).toBeNull();
    click(drive);
    expect(w.of('lease.request')).toHaveLength(0);
    expect(wins()).toBe(1);
    click($('[data-handover-btn="take"]')!);
    expect(w.of('lease.take').filter((m) => m.handover).map((m) => m.robot)).toEqual(['r7']);
  });
  it('PC 로봇 탭 · 담당 아닌 운영자 · 서버가 take 를 주지 않으면(request) 지금처럼 막힘(웹이 따로 판단하지 않음)', () => {
    app('u-lee', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r)), false, '#/fleet');
    const w = serve(() => ({ ok: true }), 'r3', 'r7');
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    act(() => { w.recv(withKind(lease('r7', { id: 'u-park', name: '박OO' }), 'app', 'request')); });
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBe('true');
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'request' }); });   // 아무도 안 쥠 · 서버 request: 빌린 조종 아님 = 담당 막음 그대로
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-u4-drive-why]')?.textContent ?? '').toContain('조종할 수 있습니다');
  });
});

describe('[reviewer 21:02] 넘겨받기 막을 시험', () => {
  const pickR7 = () => click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
  it('O6 폰 · 총괄 · 내 PC 가 쥠: 「조종」 = lease.take → 409 → 가져오기 창 · 요청 0', () => {
    app('u-kim', ON, true, '#/drive/r7');
    const w = serve((m) => (m.t === 'lease.take' && !m.handover ? held('u-kim', 'web') : { ok: true }), 'r7');
    act(() => { w.recv(withKind(lease('r7', { id: 'u-kim', name: '김OO' }), 'web', 'take')); });
    click($('.u1-go')!);
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
    expect(w.of('lease.request')).toHaveLength(0);
    expect(wins()).toBe(1);
    expect($('[data-handover]')!.textContent).toContain(HANDOVER_ASK.web);
  });
  it('O10 PC 로봇 탭 · 총괄은 lent 에서 뺌: 서버가 막은 로봇(serverDrive 아님)에 take 가 와도 빌린 조종 화면이 아님', () => {
    app('u-kim', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false } : r)), false, '#/fleet');
    const w = serve(() => ({ ok: true }), 'r3', 'r7');
    pickR7();
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); });
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBe('true');   // 빌린 조종이면 열림(서버 막음을 웹이 건너뜀)
    expect($('[data-u4-drive-why]')!.textContent).toContain('웹 조종 꺼짐');   // W133(mai 04:17)
  });
  it('O8 취소 = 아무것도 보내지 않음(rt.release 도 없음)', () => {
    app('u-park', ON, true, '#/drive/r7');
    const w = serve((m) => (m.t === 'lease.take' && !m.handover ? held('u-park', 'app') : { ok: true }), 'r7');
    act(() => { w.recv(withKind(lease('r7', { id: 'u-park', name: '박OO' }), 'app', 'take')); });
    click($('.u1-go')!);
    const n0 = w.sent.length, rel = vi.spyOn(rt, 'release'), tk = vi.spyOn(rt, 'take');
    click($('[data-handover-btn="cancel"]')!);
    expect(rel).not.toHaveBeenCalled(); expect(tk).not.toHaveBeenCalled();   // 보냄이 없는 호출(조종권 없는 release)도 부르지 않음
    rel.mockRestore(); tk.mockRestore();
    expect(w.sent.slice(n0).filter((m) => m.t !== 'ping').map((m) => m.t)).toEqual([]);
    expect(wins()).toBe(0);
  });
  it('O3 창이 뜬 채 다른 길로 조종권이 오면(내 lease 프레임) 창이 닫힘', () => {
    app('u-park', ON, true, '#/drive/r7');
    const w = serve((m) => (m.t === 'lease.take' && !m.handover ? held('u-park', 'app') : { ok: true }), 'r7');
    act(() => { w.recv(withKind(lease('r7', { id: 'u-park', name: '박OO' }), 'app', 'take')); });
    click($('.u1-go')!);
    expect(wins()).toBe(1);
    act(() => { w.recv(withKind(lease('r7', { id: 'u-park', name: '박OO' }, 'L5'), 'web')); });
    expect(wins()).toBe(0);
  });
  it('O5 가져오기(handover take)도 409 면 창이 다시 뜨지 않음(되풀이 없음) · 실패 글', () => {
    app('u-park', ON, true, '#/drive/r7');
    const w = serve((m) => (m.t === 'lease.take' ? held('u-park', 'app') : { ok: true }), 'r7');
    act(() => { w.recv(withKind(lease('r7', { id: 'u-park', name: '박OO' }), 'app', 'take')); });
    click($('.u1-go')!);
    click($('[data-handover-btn="take"]')!);
    expect(wins()).toBe(0);
    expect(w.of('lease.take')).toHaveLength(2);
    expect(rt.get('r7').notice).toBeTruthy();
  });
  it('점검 창(missionsu6pre) 글도 내 다른 기기면 「다른 기기에서 조종 중입니다.」', async () => {
    const { useRunGate } = await import('../screens/missionsu6pre');
    let why = '';
    function G() { why = useRunGate(R1, SC, u('u-lee')).why ?? ''; return null; }
    FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS);
    rt.connect(['r1']);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<G />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false })); w.recv(withKind(lease('r1', { id: 'u-lee', name: '이OO' }), 'app', 'take')); });
    expect(why).toContain('다른 기기에서 조종 중입니다.');
    expect(why).not.toContain('이OO 님이 조종 중입니다');
  });
});


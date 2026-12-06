// 결정 76 · 78 · 단추 글(조정 16:53 · 16:54):
// 76 「모두 정지」 = 권한 범위(총괄 전부 · 운영자 = 내 담당 + 내가 쥔 로봇) · 글 「모두 정지 (N 대)」 · 종류 한 줄 · 한 대 STOP 은 그대로
// 78 「모두 정지」 뒤 같은 자리 「모두 재개 (N 대)」 · 확인 창 없음 · 그 누름이 멈춘 시뮬 · 데모만 · 실기는 현장 폰 줄 · 남이 쥠 = 조종권 필요 줄
//    (받기) → unlock → 풀림 → 0 입력 → resume → 반납 · 한 대 실패는 그 로봇만 멈추고 반납
// 로봇 탭 「잠금 풀기」 · 「임무 재개」 = 「재개」 하나 · 시뮬 · 데모 창 없음 · 실기 창 · 임무 없으면 풀기만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { pcBoard } from '../pcboard';
import { controlPick } from '../screens/control';
import { App } from '../App';
import { USERS, type Robot } from './fixtures';
import { FakeWS, fail, lease, state, type Msg } from './fakeWs';
import { api } from '../api';
import { rt } from '../rt';
import { setLang, syncLang } from '../lang';
import { HELD, NEWER, NO_RUN_HOLD, RUN_WAIT_MS, TAB_NOTE, ZERO_HOLD_MS, canTake } from '../fleetunlock';
import { NOTHING_HELD, returnOp } from '../screens/u4/robotu4';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {}, order: Msg[] = [];   // order = 보낸 차례(답이 바로 와도 · FakeWS.sent 는 안쪽 보냄이 먼저 쌓임)
const LEE = { id: 'u-lee', name: '이OO' }, PARK = { id: 'u-park', name: '박OO' };
const R = (id: string, p: Partial<Robot>): Robot => ({ id, name: id.toUpperCase(), owner: 'u-lee', ownerName: '이OO', battery: 70, online: true, seenAt: '14:02:00', status: 'IDLE', serverDrive: true, ...p });
/** 이OO 담당: s1 시뮬 · d1 데모(쥔 사람 없음 → 받아서 · 관제 탭은 lease 를 쥐지 않음) · k1 실기(stop_applied true = 같은 규칙으로 듦 · lead 17:13) · s2 시뮬(박OO 이 쥠 → 조종권 필요 줄) */
const FOUR: Robot[] = [R('s1', { sim: true, demo: false }), R('d1', { sim: true, demo: true }), R('k1', {}), R('s2', { sim: true, demo: false })];
const PAUSED = (id: string) => ({ run: { run_id: `run-${id}`, status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as unknown as Partial<ScreenState>);
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  pcBoard.on = true; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
});
afterEach(() => { controlPick.set(''); act(() => root?.unmount()); root = null; box?.remove(); pcBoard.on = false; settingsMock.mockRestore(); vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
/** 50 ms 씩(그 사이 화면이 다시 그려짐 · 실제 브라우저처럼 effect 가 돈 뒤 다음 시간) */
const walk = (ms: number) => { for (let t = 0; t < ms; t += 50) tick(50); };
/** 기본 = 풀린 채 · 정지 확인 근거가 갖춰지는 꼴(stop_applied true · 관문 열림 · 출력 0 · 속도 0) */
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { latched: false, stop_applied: true, field_gate: 'OPEN' } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
type Opt = { takeNo?: string[]; unlockNo?: string[]; resumeNo?: string[]; stuck?: string[]; idle?: string[]; noGen?: string[]; agentNo?: string[] };   // noGen = STOP 에 새 세대 잠김 보고 없음(이미 잠김) · agentNo = 전달 뒤 에이전트 거절   // idle = resume 접수 뒤에도 임무가 PAUSED 그대로   // stuck = unlock 접수 뒤 잠김 그대로
function serve(opt: Opt) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {}; order = [];
  w.auto = (m) => {
    order.push(m);
    const r = m.robot as string;
    if (m.t === 'lease.take' && opt.takeNo?.includes(r)) return void w.recv({ t: 'reply', id: m.id, ...fail('LEASE_HELD') });
    if (m.t === 'unlock' && opt.unlockNo?.includes(r)) return void w.recv({ t: 'reply', id: m.id, ...fail('NOT_STOPPED', '아직 움직임') });
    if (m.t === 'run.control' && opt.resumeNo?.includes(r)) return void w.recv({ t: 'reply', id: m.id, ...fail('RESUME_REJECTED') });
    w.recv({ t: 'reply', id: m.id, ok: true });
    if (m.t === 'lease.take') w.recv(lease(r, LEE, `T-${r}`));
    if (m.t === 'lease.release') w.recv(lease(r, null));
    if (m.t === 'stop' && st[r] && !opt.noGen?.includes(r)) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'unlock' && !opt.stuck?.includes(r)) push(r, { latched: false });
    const run = st[r]?.run;
    if (m.t === 'run.control' && run && opt.agentNo?.includes(r)) return void push(r, { run_result: { request_id: m.id, op: m.op, run_id: m.run_id, status: 'REJECTED', code: 'AGENT_BUSY' } } as Partial<ScreenState>);
    if (m.t === 'run.control' && run && !opt.idle?.includes(r)) push(r, { run: { ...run, status: 'MOVING' } } as Partial<ScreenState>);   // 이어 가기는 사람 USER lease 로(05-API §6.5 · RUN lease 다시 안 잡음)
  };
}
function mount(user = 'u-lee', robots = FOUR, opt: Opt = {}, held: Record<string, { id: string; name: string }> = { s2: PARK }) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/control';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
  serve(opt);
  act(() => { w.open(); robots.forEach((r) => push(r.id)); Object.entries(held).forEach(([id, h]) => w.recv(lease(id, h))); });
}
const bar = () => $('.bar button.allstop[data-stop]');
const resAll = () => $('.bar [data-resume-all]');
const stopAll = () => { click(bar()!); click(bar()!); tick(50); };
const of = (id: string) => order.filter((m) => m.robot === id).map((m) => m.t as string);
const res = (id: string) => $(`[data-resume-res="${id}"]`)?.textContent ?? null;
const steps = (id: string) => of(id).filter((t, i, a) => t !== 'cmd' || a[i - 1] !== 'cmd');   // 0 입력 되풀이는 한 번으로

describe('결정 76 · 「모두 정지」 범위 = 권한 범위 · 글 「모두 정지 (N 대)」', () => {
  // Codex 00a68908 P2(App.tsx:558): 대상 없음 · 고르기 닫힘에서 누름 = 고르기만 엶 → 접근 이름 · title 도 그 동작. 고르기가 「모두」 면 모두 정지
  it('고르기 닫힘: 접근 이름 = 보이는 글 「비상 정지 · 모두 정지」 · title 「누르면 정지할 로봇 고르기」 · 누르면 보냄 0 · 고르기 「모두」 면 「비상 정지 · 모두 정지」', () => {
    mount('u-kim', [R('k1', {}), R('d1', { sim: true, demo: true })], {}, {});
    expect(bar()!.getAttribute('aria-label')).toBe('비상 정지 · 모두 정지');   // 보이는 글을 접근 이름에 그대로(Codex 88f4c870 P2) · 고르기는 title
    expect(bar()!.getAttribute('title')).toBe('누르면 정지할 로봇 고르기');
    click(bar()!);
    expect(w.of('stop')).toHaveLength(0);
    expect(bar()!.getAttribute('aria-label')).toBe('비상 정지 · 모두 정지');
  });
  it('총괄: 남의 시뮬(임무 없음 · 쥔 사람 없음 · K-08 꼴)도 듦 · 종류 줄은 실제 수', () => {
    const K8 = R('k8', { sim: true, demo: false, owner: 'u-park', ownerName: '박OO' });
    mount('u-kim', [K8, R('d1', { sim: true, demo: true }), R('k1', {})], {}, {});
    click(bar()!);
    expect($('.fh-pick select')!.querySelector('option')!.textContent).toBe('모두 정지 (3 대)');
    expect($('[data-stop-kinds]')?.textContent).toBe('시뮬 1 · 데모 1 · 실기 1');
    click(bar()!); tick(50);
    expect(w.of('stop').map((m) => m.robot).sort()).toEqual(['d1', 'k1', 'k8']);
  });
  // 조정 17:20: 운영자 「모두」 = 옛 한 대 범위 ∪ 권한 범위(줄이지 않음). 구독 밖 요약 로봇(남의 담당 · 상태 프레임 없음)은 예전처럼 수에 없음
  it('운영자: 내 담당 + 구독 중인 로봇 · 구독 밖 남의 로봇(요약)은 예전처럼 수에 없음', () => {
    const P1 = R('p1', { owner: 'u-park', ownerName: '박OO' });
    mount('u-lee', [R('k1', {}), R('s1', { sim: true, demo: false }), P1], {}, { p1: PARK });
    click(bar()!);
    expect($('.fh-pick select')!.querySelector('option')!.textContent).toBe('모두 정지 (2 대)');
    expect($('[data-stop-kinds]')?.textContent).toBe('시뮬 1 · 실기 1');
    click(bar()!); tick(50);
    expect(w.of('stop').map((m) => m.robot).sort()).toEqual(['k1', 's1']);
  });
  it('[Codex c856e6f4 P2] 총괄 · 「모두」 후보가 남의 시뮬(K-08 꼴) 하나뿐이어도 STOP · Space 가 열리고 모두 정지가 감', () => {
    const K8 = R('k8', { sim: true, demo: false, owner: 'u-park', ownerName: '박OO' });
    mount('u-kim', [K8], {}, {});
    expect(bar()).not.toBeNull();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true })); });
    expect($('.fh-pick select')!.querySelector('option')!.textContent).toBe('모두 정지 (1 대)');
    click(bar()!); tick(50);
    expect(w.of('stop').map((m) => m.robot)).toEqual(['k8']);
  });
  it('운영자: 「모두」 에서 빠진 남의 로봇도 한 대 STOP(고르기 줄)은 그대로', () => {
    const P1 = R('p1', { owner: 'u-park', ownerName: '박OO' });
    mount('u-lee', [R('k1', {}), P1], {}, { p1: PARK });
    click(bar()!);
    const opts = [...$('.fh-pick select')!.querySelectorAll('option')].map((o) => o.value);
    expect(opts).toContain('p1');
    act(() => { const s = box.querySelector<HTMLSelectElement>('.fh-pick select')!; s.value = 'p1'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    click(bar()!); tick(50);
    expect(w.of('stop').map((m) => m.robot)).toEqual(['p1']);
  });
});

describe('결정 78 · 「모두 재개」', () => {
  it('모두 정지 전에는 없음 · 정지 확인 뒤 같은 자리 「모두 재개 (3 대)」(정지 확인된 실기도 듦 · 남이 쥔 시뮬은 수에 없음)', () => {
    mount();
    expect(resAll()).toBeNull();
    stopAll();
    expect(resAll()?.textContent).toBe('모두 재개 (3 대)');
    expect(bar()).not.toBeNull();   // 조정 17:20: 머리 STOP 은 늘 그 자리 · 모두 재개는 따로(같은 자리 두 번째 누름이 재개가 되지 않음)
    expect(resAll()).not.toBe(bar()); expect(resAll()!.className).not.toContain('allstop');
    expect(resAll()!.nextElementSibling).toBe(bar());   // 재개는 STOP 왼쪽(Codex 2bf41b7d P1)
  });
  it('시뮬 · 데모는 창 없이 바로 · 실기(stop_applied true)는 「실기 1 대를 일으키고 재개합니다」 창 확인 뒤 같은 차례 · 남이 쥔 시뮬 = 조종권 필요 줄', () => {
    mount();
    stopAll();
    const k0 = of('k1').length, s0 = of('s2').length;
    click(resAll()!); tick(50);
    expect(res('s1')).toBe('■ S1 · 잠금 풀림');   // 시뮬은 창 없이 이미 감
    expect($('[data-real-ask]')?.textContent).toMatch(/^실기 1 대를 일으키고 재개합니다/);
    expect(of('k1').length).toBe(k0);   // 창 확인 전 실기에는 보냄 0
    click($('[data-real-ask-go]')!); tick(50);
    expect($('[data-real-ask]')).toBeNull();
    expect(steps('k1').slice(k0)).toEqual(['lease.take', 'unlock', 'lease.release']);
    expect(res('k1')).toBe('■ K1 · 잠금 풀림');
    expect(res('s2')).toBe('▲ S2 · 조종권 필요 · 로봇 탭에서 재개');
    expect(of('s2').length).toBe(s0);
    expect(bar()).not.toBeNull();
  });
  it('[mai 19:34] 확인된 실기 · 확인 안 된 실기 · 시뮬이 섞임: 모두 정지는 셋 다 보냄 · 모두 재개는 시뮬 바로 · 확인 안 된 실기는 이름 줄로 건너뜀 · 「일으킬까요?」 창 한 번 뒤 확인된 실기만', () => {
    const MIX = [R('s1', { sim: true, demo: false }), R('k1', {}), R('k2', {})];
    mount('u-lee', MIX, {}, {});
    stopAll();
    expect(of('k1').filter((t) => t === 'stop')).toHaveLength(1); expect(of('k2').filter((t) => t === 'stop')).toHaveLength(1); expect(of('s1').filter((t) => t === 'stop')).toHaveLength(1);
    act(() => { push('k2', { stop_applied: null } as Partial<ScreenState>); });   // k2 = 서버가 STOP 적용을 확인하지 못함
    expect(resAll()?.textContent).toBe('모두 재개 (2 대)');
    const k1 = of('k1').length, k2 = of('k2').length;
    click(resAll()!); tick(50);
    expect(res('s1')).toBe('■ S1 · 잠금 풀림');   // 시뮬은 창 없이
    expect(res('k2')).toBe('▲ K2 · 조종 시작으로 잠금 풀기');   // 건너뛴 실기 이름
    expect(box.querySelectorAll('[data-real-ask]')).toHaveLength(1);
    expect($('[data-real-ask]')!.textContent).toMatch(/^실기 1 대를 일으키고 재개합니다/);
    expect(of('k1').length).toBe(k1);
    click($('[data-real-ask-go]')!); tick(50);
    expect(steps('k1').slice(k1)).toEqual(['lease.take', 'unlock', 'lease.release']);
    expect(of('k2').length).toBe(k2);   // 확인 안 된 실기에는 보냄 0
    expect($('[data-real-ask]')).toBeNull();
  });
  it('[mai 19:34] 창이 열린 사이 실기의 정지 확인이 사라지면(stop_applied null) 「일으키고 재개」 를 눌러도 그 실기는 보냄 0 · 이름 줄', () => {
    mount('u-lee', [R('s1', { sim: true, demo: false }), R('k1', {})], {}, {});
    stopAll();
    click(resAll()!); tick(50);
    expect($('[data-real-ask]')).not.toBeNull();
    act(() => { push('k1', { stop_applied: null } as Partial<ScreenState>); });
    const k1 = of('k1').length;
    click($('[data-real-ask-go]')!); tick(500);
    expect(of('k1').length).toBe(k1);
    expect(res('k1')).toBe('▲ K1 · 조종 시작으로 잠금 풀기');
  });
  it('[mai 19:34] 영어판: 「일으킬까요?」 창 · 건너뛴 실기 줄도 영어', async () => {
    const MIX = [R('s1', { sim: true, demo: false }), R('k1', {}), R('k2', {})];
    mount('u-lee', MIX, {}, {});
    stopAll();
    act(() => { push('k2', { stop_applied: false } as Partial<ScreenState>); });
    const off = syncLang(box);
    try {
      await act(async () => { setLang('en'); });
      click(resAll()!); tick(50);
      await act(async () => { setLang('ko'); }); await act(async () => { setLang('en'); });
      const ask = $('[data-real-ask]')!;
      expect(ask.textContent).not.toMatch(/[가-힣]/);
      expect(ask.getAttribute('aria-label')).not.toMatch(/[가-힣]/);
      expect(res('k2')!.replace('K2', '')).not.toMatch(/[가-힣]/);
    } finally { await act(async () => { setLang('ko'); }); off(); }
  });
  it('실기 창에서 「닫기」 = 실기에는 보냄 0 · 시뮬은 그대로 재개됨', () => {
    mount();
    stopAll();
    const k0 = of('k1').length;
    click(resAll()!); tick(50);
    click($('[data-real-ask-cancel]')!); tick(500);
    expect(of('k1').length).toBe(k0);
    expect(res('s1')).toBe('■ S1 · 잠금 풀림');
  });
  it('실기가 없으면 창 없음', () => {
    mount('u-lee', FOUR.filter((r) => r.id !== 'k1'));
    stopAll();
    click(resAll()!); tick(50);
    expect($('[data-real-ask]')).toBeNull();
    expect(res('s1')).toBe('■ S1 · 잠금 풀림');
  });
  it('[조정 17:14] STOP 확인 안 된 실기(stop_applied false · null)만 빠짐 · 현장 폰 줄 · 수에 없음 · 보냄 0', () => {
    for (const v of [false, null]) {
      mount();
      stopAll();
      act(() => { push('k1', { stop_applied: v } as Partial<ScreenState>); });
      expect(resAll()?.textContent).toBe('모두 재개 (2 대)');
      const k0 = of('k1').length;
      click(resAll()!); tick(500);
      expect(res('k1')).toBe('▲ K1 · 조종 시작으로 잠금 풀기');
      expect(of('k1').length).toBe(k0);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('[조정 17:50] 멈춘 임무 있음: take → unlock → 0 → resume → 다시 돎 · USER lease 를 쥔 채(반납 없음) · 0 입력(heartbeat) 계속 · 「돌려주기」', () => {
    mount();
    stopAll();
    act(() => { push('s1', PAUSED('s1')); push('d1', PAUSED('d1')); });
    const s0 = of('s1').length, d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(steps('s1').slice(s0)).toEqual(['lease.take', 'unlock', 'cmd', 'run.control', 'cmd']);
    expect(steps('d1').slice(d0)).toEqual(['lease.take', 'unlock', 'cmd', 'run.control', 'cmd']);
    expect(res('s1')).toBe(`■ S1 · ${HELD}`); expect(res('d1')).toBe(`■ D1 · ${HELD}`);
    expect(rt.get('s1').lease).not.toBeNull(); expect(rt.get('d1').lease).not.toBeNull();
    const c0 = of('d1').filter((t) => t === 'cmd').length;
    tick(20_000);   // lease 마감(15 s)보다 오래 · 0 입력이 이어져야 조종권이 남음
    expect(of('d1').filter((t) => t === 'cmd').length).toBeGreaterThan(c0 + 100);
    expect(of('d1')).not.toContain('lease.release'); expect(of('d1')).not.toContain('hidden');
    expect($('[data-held-give-all]')!.textContent).toBe('돌려주기 (2 대)');   // 두 대 = 한 단추
    act(() => { rt.release('s1'); }); tick(50);   // 한 대는 다른 길로
    expect($('[data-held-give-all]')).toBeNull();
    click($('[data-held-give="d1"]')!);   // 남은 한 대 = 「D1 돌려주기」 · 사람이 돌려줌
    expect(of('d1')).toContain('lease.release');
    const c1 = of('d1').filter((t) => t === 'cmd').length;
    tick(1000);
    expect(of('d1').filter((t) => t === 'cmd').length).toBe(c1);   // 돌려준 뒤 0 입력 멈춤
    expect($('[data-held-give="d1"]')).toBeNull();
  });
  it('멈춘 임무 없음: 풀기만(resume 없음) · 받은 조종권은 반납', () => {
    mount();
    stopAll();
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(steps('d1').slice(d0)).toEqual(['lease.take', 'unlock', 'lease.release']);
    expect(res('d1')).toBe('■ D1 · 잠금 풀림');
  });
  it('조종권 받기 거절: 그 로봇은 unlock 0 · 줄 · 다른 로봇은 그대로', () => {
    mount('u-lee', FOUR, { takeNo: ['d1'] });
    stopAll();
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(of('d1').slice(d0)).toEqual(['lease.take']);
    expect(res('d1')).toMatch(/^▲ D1 · 조종권 받기 거절 · /);
    expect(res('s1')).toBe('■ S1 · 잠금 풀림');
  });
  it('잠금 풀기 거절: resume 0 · 받은 조종권 반납 · 줄', () => {
    mount('u-lee', FOUR, { unlockNo: ['d1'] });
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(steps('d1').slice(d0)).toEqual(['lease.take', 'unlock', 'lease.release']);
    expect(res('d1')).toBe('▲ D1 · 잠금 풀기 거절 · 아직 움직임');
  });
  it('재개 거절: 받은 조종권 반납 · 거절 줄 · 다른 로봇은 재개', () => {
    mount('u-lee', FOUR, { resumeNo: ['d1'] });
    stopAll();
    act(() => { push('s1', PAUSED('s1')); push('d1', PAUSED('d1')); });
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(steps('d1').slice(d0).filter((t) => t !== 'cmd')).toEqual(['lease.take', 'unlock', 'run.control', 'lease.release']);
    expect(res('d1')).toMatch(/^▲ D1 · 잠금 풀림 · 재개 거절 · /);
    expect(res('s1')).toBe(`■ S1 · ${HELD}`);
  });
  it('재개 차례 중 STOP: 그 로봇은 resume 0 · 받은 조종권 반납 · 「STOP 으로 멈춤」', () => {
    mount('u-lee', FOUR, { stuck: ['d1'] });
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    click(resAll()!); tick(50);
    const d0 = of('d1').length;
    act(() => { rt.stop('d1'); }); tick(50);   // 이 화면의 한 대 STOP(고르기 창 · 로봇 탭과 같은 rt.stop)
    act(() => { push('d1', { latched: false }); }); tick(500);
    expect(of('d1').slice(d0)).not.toContain('run.control');
    expect(of('d1').slice(d0)).toContain('lease.release');
    expect(res('d1')).toBe('▲ D1 · STOP 으로 멈춤');
  });
  it('[app-lx 17:08] 풀린 뒤 0 입력을 0.3 s 이상 보낸 다음에야 resume', () => {
    mount();
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    click(resAll()!); tick(ZERO_HOLD_MS - 100);
    expect(of('d1')).not.toContain('run.control');
    expect(of('d1').filter((t) => t === 'cmd').length).toBeGreaterThanOrEqual(2);
    tick(200);
    expect(of('d1')).toContain('run.control');
  });
  // app-lx 17:19 · models.py RunStatus: 다시 돎 = MOVING · AT_WAYPOINT · PERFORMING(wait_reason 없음) · 조종권은 쥔 채(17:50)
  const afterResume = (p: Partial<ScreenState>['run'] & object) => {
    mount('u-lee', FOUR, { idle: ['d1'] });
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    click(resAll()!); tick(500);
    expect(of('d1')).toContain('run.control');
    expect(of('d1')).not.toContain('lease.release');   // 답만으로는 반납 없음
    act(() => { push('d1', { run: { ...st.d1.run!, ...p } } as Partial<ScreenState>); });
  };
  it('[조정 17:50 · 낮음 2] 재개 접수 뒤 10 s 안에 다시 돎이 안 보임 → 확인만 멈춤 · 조종권 · 0 입력 그대로 · 「돌려주기」 줄', () => {
    afterResume({ status: 'PREPARING' } as never);
    tick(RUN_WAIT_MS - 1000);
    expect(res('d1')).not.toBe(`▲ D1 · ${NO_RUN_HOLD}`);
    tick(1000);
    expect(res('d1')).toBe(`▲ D1 · ${NO_RUN_HOLD}`);
    const c0 = of('d1').filter((t) => t === 'cmd').length;
    tick(20_000);
    expect(of('d1').filter((t) => t === 'cmd').length).toBeGreaterThan(c0 + 100);
    expect(of('d1')).not.toContain('lease.release'); expect(of('d1')).not.toContain('hidden');
    expect(rt.get('d1').lease).not.toBeNull();
    act(() => { w.recv(lease('d1', null)); });   // 서버 회수 · 다른 곳에서 돌려줌
    act(() => { w.recv(lease('d1', LEE, 'T-again')); });   // 지켜보기가 풀렸으면 관제 탭은 새로 온 lease 를 쥐지 않음(leave)
    expect(of('d1').filter((t) => t === 'hidden' || t === 'lease.release').length).toBeGreaterThan(0);
  });
  // app-lx 18:04: 조종권은 cmd 로만 이어짐(마지막 cmd 뒤 15 s · seq 는 늘어야 · 0 은 늘 받음). 같은 lease 를 두 곳이 보내면 seq 어긋남 → 보내는 곳은 rt 하나
  const cmds = (id: string) => order.filter((m) => m.robot === id && m.t === 'cmd') as unknown as { seq: number; axes: number[] }[];
  const heldD1 = () => { mount(); stopAll(); act(() => { push('d1', PAUSED('d1')); }); click(resAll()!); tick(500); expect(res('d1')).toBe(`■ D1 · ${HELD}`); };
  it('[app-lx 18:04] 재개 뒤 쥔 채: 15 s 창마다 cmd 가 나감 · seq 는 늘기만(같은 값 · 거꾸로 없음) · 0 [0,0,0]', () => {
    heldD1();
    const c0 = cmds('d1').length;
    for (let k = 0; k < 4; k++) { const a = cmds('d1').length; tick(15_000); expect(cmds('d1').length).toBeGreaterThan(a); }
    const all = order.filter((m) => m.t === 'cmd').map((m) => (m as unknown as { seq: number }).seq);
    expect(all.every((v, i) => i === 0 || v > all[i - 1])).toBe(true);   // 이 화면이 보낸 cmd 전부(모든 로봇) seq 하나 줄
    expect(cmds('d1').slice(c0).every((m) => m.axes.length === 3 && m.axes.every((v) => v === 0))).toBe(true);
  });
  it('[reviewer 88f4c870 중간 · app-lx 18:04] 조종 화면 입력 고리(50 ms)가 보내는 동안은 그 고리만 · 입력 값 그대로 · 사이에 0 없음 · 멈추면 rt 가 0 을 이어 감', () => {
    heldD1();
    const un = rt.watch('d1'), c0 = cmds('d1').length;
    for (let t = 0; t < 1000; t += 50) { act(() => { rt.cmd('d1', [0.4, 0]); }); tick(50); }   // 조종 화면 입력 고리
    expect(cmds('d1').slice(c0).every((m) => m.axes[0] === 0.4)).toBe(true);   // rt keep 0 이 끼지 않음 = 보내는 곳 하나
    const k = cmds('d1').length - c0;
    expect(k).toBeGreaterThanOrEqual(15); expect(k).toBeLessThanOrEqual(16);   // 워커 없는 길도 펌프 한도(움직임 60 ms 넘게 · 1 초 16 개 · 조정 21:27)
    tick(2000);   // 고리가 멈춤(화면은 열린 채 · 등록 안 한 곳 뒤 안전망 1 s)
    expect(cmds('d1').slice(c0 + k).length).toBeGreaterThan(5);
    const tail = cmds('d1').slice(c0 + k), z = tail.findIndex((m) => m.axes.every((v) => v === 0));
    expect(z).toBeGreaterThanOrEqual(0); expect(z).toBeLessThanOrEqual(1);   // 한도로 미뤄 둔 마지막 입력 한 번까지만 · 그 뒤 0(워커 펌프와 같음 · 조정 21:27)
    expect(tail.slice(z).every((m) => m.axes.every((v) => v === 0))).toBe(true);
    un();
  });
  it('[reviewer c2b00e99] 안전망: 등록 안 한 곳이 400 ms 늦게 보내도 그 사이 0 없음(1 s)', () => {
    heldD1();
    const un = rt.watch('d1'), c0 = cmds('d1').length;
    for (let i = 0; i < 4; i++) { act(() => { rt.cmd('d1', [0.4, 0]); }); tick(400); }
    expect(cmds('d1').slice(c0).every((m) => m.axes[0] === 0.4)).toBe(true);
    un();
  });
  it.each([60, 200, 400, 1500])('[reviewer c2b00e99] 등록한 조종 고리가 %i ms 늦어도 앞으로 누르는 사이에 0 이 끼지 않음 · 등록을 풀면 1 s 안에 0 다시', (late) => {
    heldD1();
    const un = rt.watch('d1'), off = rt.driving('d1'), c0 = cmds('d1').length;
    for (let i = 0; i < 10; i++) { act(() => { rt.cmd('d1', [0.4, 0]); }); tick(50 + (i % 3 === 1 ? late : 0)); }   // 긴 작업(3D · 지도 · 영상)으로 고리가 가끔 늦음
    act(() => { rt.cmd('d1', [0.4, 0]); });
    const sent = cmds('d1').slice(c0);
    expect(sent.length).toBeGreaterThanOrEqual(8); expect(sent.length).toBeLessThanOrEqual(11);   // 워커 없는 길도 펌프 한도(움직임 60 ms 넘게 · 1 초 16 개 · 조정 21:27)
    expect(sent.every((m) => m.axes[0] === 0.4)).toBe(true);
    off();
    const c1 = cmds('d1').length;
    tick(1100);
    expect(cmds('d1').length).toBeGreaterThan(c1);
    const tail = cmds('d1').slice(c1), z = tail.findIndex((m) => m.axes.every((v) => v === 0));
    expect(z).toBeGreaterThanOrEqual(0); expect(z).toBeLessThanOrEqual(1);   // 한도로 미뤄 둔 마지막 입력 한 번까지만 · 그 뒤 0(워커 펌프와 같음 · 조정 21:27)
    expect(tail.slice(z).every((m) => m.axes.every((v) => v === 0))).toBe(true);
    un();
  });
  it('[reviewer c2b00e99] 두 대 이상 쥐면 「돌려주기 (N 대)」 한 단추 · 누르면 그 lease 들만 돌려줌 · 한 대면 「D1 돌려주기」', () => {
    mount();
    stopAll();
    act(() => { push('d1', PAUSED('d1')); push('s1', PAUSED('s1')); });
    click(resAll()!); tick(500);
    expect($('[data-held-give]')).toBeNull();
    expect($('[data-held-give-all]')!.textContent).toBe('돌려주기 (2 대)');
    click($('[data-held-give-all]')!);
    expect(of('d1')).toContain('lease.release'); expect(of('s1')).toContain('lease.release');
    expect($('[data-held-give-all]')).toBeNull();
  });
  it('[reviewer 17d2c3d2] 보기만 하는 화면(watch 만 · cmd 없음)이 열려도 0 은 이어 감 · 20 s 동안 15 s 창마다', () => {
    heldD1();
    const un = rt.watch('d1'), c0 = cmds('d1').length;
    tick(20_000);
    expect(cmds('d1').length - c0).toBeGreaterThan(100);
    un();
  });
  it('[reviewer 17d2c3d2] 임무 실행 칸(RunCtl watch)을 열어도 0 은 이어 감', async () => {
    const { RunCtl } = await import('../screens/missionrun');   // 모듈 순서는 App 먼저(정적 import 로 앞에 두면 순환 import 로 App 이 빔)
    heldD1();
    const c0 = cmds('d1').length;
    const b2 = document.createElement('div'); document.body.append(b2);
    let r2: Root | null = null;
    act(() => { r2 = createRoot(b2); r2.render(<RunCtl robot={R('d1', { sim: true, demo: true })} assign={null} watch user={USERS.find((u) => u.id === 'u-lee')} />); });   // 임무 실행 칸(watch = 조종 화면 노릇 · cmd 없음)
    tick(20_000);
    expect(cmds('d1').length - c0).toBeGreaterThan(100);
    expect(rt.get('d1').lease).not.toBeNull();
    act(() => r2?.unmount()); b2.remove();
  });
  it('[app-lx 18:04] 풀린 뒤 0.3 s 0 확인 중 다른 화면이 움직임을 보내면 resume 은 그 뒤 0 이 0.3 s 이어진 다음에', () => {
    mount(); stopAll(); act(() => { push('d1', PAUSED('d1')); });
    click(resAll()!); tick(150);
    expect(of('d1')).not.toContain('run.control');
    const un = rt.watch('d1');
    act(() => { rt.cmd('d1', [0.4, 0]); });
    for (let t = 0; t < 250; t += 50) { tick(50); act(() => { rt.cmd('d1', [0.4, 0]); }); }
    expect(of('d1')).not.toContain('run.control');   // 움직임 중에는 resume 없음
    for (let t = 0; t < 200; t += 50) { tick(50); act(() => { rt.cmd('d1', [0, 0]); }); }
    expect(of('d1')).not.toContain('run.control');   // 0 이 아직 0.3 s 안 됨
    for (let t = 0; t < 400; t += 50) { tick(50); act(() => { rt.cmd('d1', [0, 0]); }); }
    expect(of('d1')).toContain('run.control');
    un();
  });
  it('[reviewer 88f4c870 N7] 조종권이 사라지면(돌려주기 · 회수) 0 도 끝', () => {
    heldD1();
    act(() => { w.recv(lease('d1', null)); });
    const c0 = cmds('d1').length;
    tick(2000);
    expect(cmds('d1').length).toBe(c0);
  });
  it('[reviewer 88f4c870] 새 모두 정지로 결과 줄을 비워도 아직 쥔 로봇의 「돌려주기」 는 남음', () => {
    heldD1();
    act(() => { push('s1', { latched: false }); });
    stopAll();
    expect($('[data-held-give="d1"]')).not.toBeNull();
    click($('[data-held-give="d1"]')!);
    expect(of('d1')).toContain('lease.release');
    expect($('[data-held-give="d1"]')).toBeNull();
  });
  it('[Codex c856e6f4 P2] 전달 뒤 에이전트 거절(run_result REJECTED) = 시간 넘김이 아니라 거절과 까닭 · 반납', () => {
    mount('u-lee', FOUR, { agentNo: ['d1'] });
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    click(resAll()!); tick(500);
    expect(res('d1')).toMatch(/^▲ D1 · 잠금 풀림 · 재개 거절 · /);
    expect(of('d1')).toContain('lease.release');
  });
  it('[Codex c856e6f4 P1] 이 모두 정지가 건 잠금이 아니면(STOP 뒤 새 세대 잠김 없음 = 이미 잠겨 있던 것) 빠짐 · 까닭 줄 · 보냄 0', () => {
    mount('u-lee', FOUR, { noGen: ['d1'] });
    act(() => { push('d1', { latched: true }); });   // 모두 정지 전부터 잠김(남의 STOP 등)
    stopAll();
    expect(resAll()?.textContent).toBe('모두 재개 (2 대)');
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(res('d1')).toBe('▲ D1 · 이 모두 정지가 건 잠금이 아님 · 모두 재개에서 빠짐');
    expect(of('d1').length).toBe(d0);
  });
  it('[Codex 2bf41b7d P1] 이 STOP 이 건 세대보다 새 세대로 잠김(다른 화면 STOP · 에이전트가 올림) → 모두 재개에서 빠짐 · 보냄 0', () => {
    mount();
    stopAll();
    expect(rt.get('d1').stop?.gen).toBe(st.d1.stop_gen);
    act(() => { push('d1', { latched: true, stop_gen: st.d1.stop_gen! + 1 }); });   // 그 뒤 다른 STOP
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(res('d1')).toBe(`▲ D1 · ${NEWER}`);
    expect(of('d1').length).toBe(d0);
  });
  it('[Codex 2bf41b7d P1] 조종권을 받는 사이 새 세대로 잠김 → unlock 0 · 받은 조종권 반납 · 줄', () => {
    mount();
    stopAll();
    const a0 = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take' && m.robot === 'd1') push('d1', { latched: true, stop_gen: st.d1.stop_gen! + 2 }); a0(m); };   // 넘김 STOP(+1) 말고 다른 STOP 이 하나 더
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(of('d1').slice(d0)).not.toContain('unlock');
    expect(of('d1').slice(d0).some((t) => t === 'lease.release' || t === 'hidden')).toBe(true);   // 받은 조종권은 돌려줌(답 전이면 늦게 온 lease 를 hidden 으로)
    expect(rt.get('d1').lease).toBeNull();
    expect(res('d1')).toBe(`▲ D1 · ${NEWER}`);
  });
  it('[Codex 88f4c870 P1] 받을 때 에이전트가 올린 잠금(stop_applied false · 한 세대)은 넘김 STOP 이 아님 → unlock 0 · 반납', () => {
    mount();
    stopAll();
    const a0 = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take' && m.robot === 'd1') push('d1', { latched: true, stop_applied: false, stop_gen: st.d1.stop_gen! + 1 }); a0(m); };
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(of('d1').slice(d0)).not.toContain('unlock');
    expect(res('d1')).toBe(`▲ D1 · ${NEWER}`);
  });
  it('[Codex 88f4c870 P1] 쥔 사람 없는 로봇을 받을 때 서버 넘김 STOP(05-API §10.5 · 한 세대 · 적용 확인) → 그 세대로 풀고 재개', () => {
    mount();
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    const a0 = w.auto!, g0 = st.d1.stop_gen!;
    w.auto = (m) => { if (m.t === 'lease.take' && m.robot === 'd1') push('d1', { latched: true, stop_applied: true, stop_gen: st.d1.stop_gen! + 1 }); a0(m); };
    const d0 = order.length;
    click(resAll()!); tick(ZERO_HOLD_MS + 500);
    const un = order.slice(d0).find((m) => m.robot === 'd1' && m.t === 'unlock');
    expect(un).toBeTruthy(); expect(un!.stop_gen).toBe(g0 + 1);
    expect(of('d1')).toContain('run.control');
    expect(res('d1')).toBe(`■ D1 · ${HELD}`);
  });
  it('[Codex 88f4c870 P2] 재개한 임무가 끝나면(COMPLETED) 모두 재개가 받은 조종권을 돌려줌 · 「돌려주기」 사라짐', () => {
    heldD1();
    expect($('[data-held-give="d1"]')).not.toBeNull();
    act(() => { push('d1', { run: { ...st.d1.run!, status: 'COMPLETED' } } as Partial<ScreenState>); }); tick(100);
    expect(of('d1')).toContain('lease.release');
    expect(rt.get('d1').lease).toBeNull();
    expect($('[data-held-give="d1"]')).toBeNull();
    const c = of('d1').filter((t) => t === 'cmd').length; tick(1000);
    expect(of('d1').filter((t) => t === 'cmd').length).toBe(c);
  });
  it('[조정 18:47] 영어: 「모두 재개 (N 대)」 = Resume all (N) · 「돌려주기 (N 대)」 = Give back (N)', async () => {
    mount();
    stopAll();
    act(() => { push('d1', PAUSED('d1')); push('s1', PAUSED('s1')); });
    const n = resAll()!.textContent!.match(/\((\d+) 대\)/)![1];
    const off = syncLang(box);
    await act(async () => { setLang('en'); });
    try {
      expect(resAll()!.textContent).toBe(`Resume all (${n})`);
      await act(async () => { setLang('ko'); });
      click(resAll()!); tick(500);
      await act(async () => { setLang('en'); });
      expect($('[data-held-give-all]')!.textContent).toBe('Give back (2)');
    } finally { await act(async () => { setLang('ko'); }); off(); }
  });
  it('[reviewer M6] 로그아웃(disconnect) 은 남은 조종 고리 등록도 비움 → 다음 세션 모두 재개 뒤 0 이 나감', () => {
    mount();
    rt.driving('d1');   // 풀지 않은 등록(화면이 내려가지 못한 채 로그아웃)
    act(() => root?.unmount()); root = null; box.remove();   // App 이 내려가며 rt.disconnect
    heldD1();
    const c0 = cmds('d1').length;
    tick(2000);
    expect(cmds('d1').length - c0).toBeGreaterThan(10);
  });
  it('[reviewer F5] 사람이 원래 쥔 조종권으로 모두 재개 → 임무가 끝나도 돌려주지 않음', () => {
    mount();
    const un = rt.watch('d1');   // 조종 화면을 열고 사람이 직접 받음(모두 재개가 받은 것 아님)
    const a0 = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take' && m.robot === 'd1') { order.push(m); w.recv({ t: 'reply', id: m.id, ok: true }); return void w.recv(lease('d1', LEE, 'T-own')); } a0(m); };
    act(() => { rt.take('d1', false); }); tick(50);
    expect(rt.get('d1').lease).toBe('T-own');
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    const d0 = of('d1').length;
    click(resAll()!); tick(500);
    expect(of('d1').slice(d0)).not.toContain('lease.take');
    expect(of('d1').slice(d0)).toContain('run.control');   // 쥔 조종권으로 재개함
    act(() => { push('d1', { run: { ...st.d1.run!, status: 'COMPLETED' } } as Partial<ScreenState>); }); tick(100);
    expect(of('d1').slice(d0)).not.toContain('lease.release');
    expect(rt.get('d1').lease).toBe('T-own');
    un();
  });
  it('[reviewer F5] 모두 재개가 받은 lease 가 바뀐 뒤(다시 받음) 임무가 끝나면 새 lease 는 그대로', () => {
    heldD1();
    const a0 = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take' && m.robot === 'd1') { order.push(m); w.recv({ t: 'reply', id: m.id, ok: true }); return void w.recv(lease('d1', LEE, 'T-new')); } a0(m); };
    const un = rt.watch('d1');
    act(() => { w.recv(lease('d1', LEE, 'T-new')); }); tick(50);   // 비는 틀 없이 새 lease 로 바뀜(같은 계정 다른 받기)
    expect(rt.get('d1').lease).toBe('T-new');
    const d0 = of('d1').length;
    act(() => { push('d1', { run: { ...st.d1.run!, status: 'COMPLETED' } } as Partial<ScreenState>); }); tick(100);
    expect(of('d1').slice(d0)).not.toContain('lease.release');
    expect(rt.get('d1').lease).toBe('T-new');
    un();
  });
  it('[Codex 88f4c870 P2] 「돌려주기」 는 결과 알림과 따로 · 알림이 사라져도 남음 · 그 lease 가 끝나면 사라지고 새로 받은 조종권에는 안 붙음', () => {
    heldD1();
    tick(60_000);   // 알림이 저절로 사라질 만큼
    expect($('[data-held-give="d1"]')).not.toBeNull();
    expect($('[data-held-give="d1"]')!.textContent).toBe('D1 돌려주기');
    const a0 = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take' && m.robot === 'd1') { order.push(m); w.recv({ t: 'reply', id: m.id, ok: true }); return void w.recv(lease('d1', LEE, 'T-new')); } a0(m); };
    const un = rt.watch('d1');   // 조종 화면을 열고
    act(() => { rt.release('d1'); rt.take('d1', false); }); tick(50);   // 다른 길(로봇 탭)로 돌려주고 곧바로 다시 받음 = 새 lease(그 사이 화면이 안 그려져도)
    expect(rt.get('d1').lease).toBe('T-new');
    expect($('[data-held-give="d1"]')).toBeNull();
    un();
  });
  it('[app-lx 18:13] 모두 재개 옆 · 실기 확인 줄에 「이 화면이 열려 있는 동안만 이어 갑니다 · 탭을 떠나면 멈춤」', () => {
    mount();
    stopAll();
    expect($('[data-resume-tab-note]')!.textContent).toBe(TAB_NOTE);
  });
  it('[Codex 2bf41b7d P1] 풀기를 보낸 뒤 풀림 전에 새 세대로 잠김 → 그 자리에서 끝 · resume 0 · 반납 · 줄', () => {
    mount('u-lee', FOUR, { stuck: ['d1'] });
    stopAll();
    act(() => { push('d1', PAUSED('d1')); });
    click(resAll()!); tick(50);
    expect(of('d1')).toContain('unlock');
    act(() => { push('d1', { latched: true, stop_gen: st.d1.stop_gen! + 1 }); }); tick(50);
    expect(res('d1')).toBe(`▲ D1 · ${NEWER}`);
    tick(6000);
    expect(of('d1')).not.toContain('run.control');
    expect(rt.get('d1').lease).toBeNull();
  });
  it('[Codex 2bf41b7d P1] 「모두 재개」 가 나와도 STOP 은 오른쪽 끝 같은 자리(.rt 마지막) · 재개는 STOP 왼쪽', () => {
    mount();
    const rtRow = () => bar()!.parentElement!;
    expect(rtRow().lastElementChild).toBe(bar());
    stopAll();
    expect(resAll()).not.toBeNull();
    expect(rtRow().lastElementChild).toBe(bar());
    expect(resAll()!.nextElementSibling).toBe(bar());
  });
  it('[Codex 2bf41b7d P2] 실기 확인 창이 열린 채 STOP · Space → 재개 취소(실기 보냄 0) · 바로 STOP 고르기', () => {
    mount();
    stopAll();
    click(resAll()!); tick(10);
    expect($('[data-real-ask]')).not.toBeNull();
    const k0 = of('k1').length;
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true })); });
    expect($('[data-real-ask]')).toBeNull();
    expect($('.fh-pick select')).not.toBeNull();
    tick(500);
    expect(of('k1').slice(k0)).not.toContain('unlock');
  });
  it('[17:19 ②] PREPARING · WAIT_CONFIRM = 아직 · 반납 없음 · 5 s 지나도 쥔 채', () => {
    afterResume({ status: 'PREPARING' } as never);
    act(() => { push('d1', { run: { ...st.d1.run!, status: 'WAIT_CONFIRM' } } as Partial<ScreenState>); }); tick(6000);
    expect(of('d1')).not.toContain('lease.release');
    expect(res('d1')).toBe('▲ D1 · 재개 접수 · 임무 실행 확인 기다리는 중 · 조종권은 쥔 채');
    act(() => { push('d1', { run: { ...st.d1.run!, status: 'AT_WAYPOINT', wait_reason: null } } as Partial<ScreenState>); });
    expect(res('d1')).toBe(`■ D1 · ${HELD}`);
    expect(of('d1')).not.toContain('lease.release');
  });
  it('[17:19 ③] PAUSED 그대로(STOPPED_BY_USER) → 반납 없음 · 까닭 줄', () => {
    afterResume({ status: 'PAUSED', wait_reason: 'STOPPED_BY_USER' } as never);
    expect(of('d1')).not.toContain('lease.release');
    expect(res('d1')).toBe('▲ D1 · 재개 접수 · 멈춤 그대로 · STOPPED_BY_USER · 조종권은 쥔 채');
  });
  it('[17:19 ④] COMPLETED · FAILED · CANCELED → 반납 · 끝 줄', () => {
    afterResume({ status: 'FAILED' } as never);
    expect(of('d1')).toContain('lease.release');
    expect(res('d1')).toBe('▲ D1 · 재개 접수 · 임무 끝남(FAILED)');
  });
  it('정지 확인 전 로봇은 수에 없음 · 새 STOP(한 대)을 보내면 모두 재개는 사라짐', () => {
    mount();
    stopAll();
    act(() => { push('s1', { speed: 0.3 }); });
    expect(resAll()?.textContent).toBe('모두 재개 (2 대)');
    act(() => { controlPick.set('d1'); });
    expect(resAll()).toBeNull();   // 고른 타일이 있으면 그 로봇 STOP
  });
});

// W95(팀장 11/30 17:24 2 · GUARD 208d5a68 2): 「정지 풀기」 단추를 없애고 「조종 시작」 이 잠금도 풂. 풀기만(op none) · 멈춘 임무는 「임무 이어 가기」 로 따로.
//  실기 = 확인 창 하나(옛 「다시 시작」 창 · stop_gen 묶음) · 시뮬 · 데모 = 창 없이. 잠긴 채 멈춘 임무의 「복귀」 는 옛 한 번 누름(풀기 → 0 입력 0.3 s → return) 그대로
describe('로봇 탭 「조종 시작」 = 잠금 풀기(W95)', () => {
  function u4(r: Robot, paused = false, take = false) {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/fleet'; pcBoard.on = false;   // 로봇 탭 틀은 u4unlockresume 과 같게
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={[r]} />); });
    serve({});
    act(() => { w.open(); push(r.id, { latched: true, ...(paused ? PAUSED(r.id) : {}) }); });
    if (!take) return;
    // 내 조종권 · 다시 잠김(정지 확인) 꼴: 먼저 받고(실기는 저절로 뜬 창을 닫음) 새 세대로 잠금
    click($('[data-u4-drive]')!); tick(100);
    if ($('[data-u4-restart-cancel]')) click($('[data-u4-restart-cancel]')!);
    act(() => { push(r.id, { latched: true, stop_gen: (st[r.id].stop_gen ?? 0) + 1 }); }); tick(50);
  }
  const btn = () => $('[data-u4-drive-unlock]');
  it('시뮬 · 남의 조종권 없음: 단추 글 「조종 시작」 · 한 번 누름 = 받기 → 정지 확인 → unlock(창 없음)', () => {
    u4(R('s1', { sim: true, demo: false }));
    expect(btn()?.textContent).toBe('조종 시작');
    click(btn()!); tick(100);
    expect($('[data-u4-restart-ask]')).toBeNull();
    const a = of('s1'); expect(a.indexOf('lease.take')).toBeGreaterThanOrEqual(0); expect(a.indexOf('unlock')).toBeGreaterThan(a.indexOf('lease.take'));
    expect(btn()).toBeNull(); expect($('[data-u4-drive]')!.textContent).toBe('조종 끝내기');   // W133: 쥐면 같은 자리 「조종 놓기」
  });
  it('시뮬 · 내 조종권 · 잠김: 누르면 창 없이 unlock 한 번', () => {
    u4(R('s1', { sim: true, demo: false }), false, true);
    expect(btn()?.textContent).toBe('조종 시작');   // 팀장 12/06 15:35 326: 내 조종 · 잠김 섬 단추 = 「잠금 풀기」(아래 「조종 끝내기」 와 한 상태)
    const n0 = of('s1').filter((x) => x === 'unlock').length;
    click(btn()!); tick(10);
    expect($('[data-u4-restart-ask]')).toBeNull();
    expect(of('s1').filter((x) => x === 'unlock').length).toBe(n0 + 1);
  });
  it('[reviewer 17:46 낮음 1] 시뮬 · 데모: 누른 때 정지 확인이 아니면(그 사이 풀림) 보냄 0 · 「멈춰 있지 않아 재개할 것이 없습니다」', () => {
    for (const r of [R('s1', { sim: true, demo: false }), R('d1', { sim: true, demo: true })]) {
      u4(r, false, true);
      const n0 = of(r.id).length, g = rt.get.bind(rt);
      const spy = vi.spyOn(rt, 'get').mockImplementation((id: string) => { const l = g(id); return id === r.id && l.state ? { ...l, state: { ...l.state, latched: false } } : l; });
      click(btn()!); spy.mockRestore(); act(() => {});
      expect(of(r.id).length).toBe(n0);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('실기: 받은 뒤 정지 확인이면 확인 창 「풀고 조종 시작」 · 창에서 누른 뒤에야 unlock · 취소면 0', () => {
    u4(R('k1', {}));
    expect(btn()?.textContent).toBe('조종 시작');
    click(btn()!); tick(100);
    expect(of('k1')).toContain('lease.take');
    expect($('[data-u4-restart-ask]')).not.toBeNull(); expect(of('k1')).not.toContain('unlock');
    expect($('[data-u4-restart-go]')!.textContent).toBe('풀고 조종 시작');
    click($('[data-u4-restart-cancel]')!); tick(10); expect(of('k1')).not.toContain('unlock');
    click(btn()!); tick(10);
    expect($('[data-u4-restart-ask]')).not.toBeNull();
    click($('[data-u4-restart-go]')!); tick(10);
    expect(of('k1').filter((x) => x === 'unlock')).toHaveLength(1);
  });
  it('멈춘 임무가 있어도 「조종 시작」 은 풀기만(resume 없음) · 풀린 뒤 「임무 이어 가기」 가 임무 단추 맨 위', () => {
    u4(R('s1', { sim: true, demo: false }), true, true);
    click(btn()!); walk(800);
    expect(of('s1')).toContain('unlock'); expect(of('s1')).not.toContain('run.control');
    expect($('[data-u4-flow] [data-u4-resume]')!.getAttribute('aria-label')).toBe('임무 이어 가기');   // W100: 이어 하기 = 임무 카드 흐름 줄 재생
  });
  it('[F7-1] 잠긴 채 멈춘 임무에 「복귀」 (정지 칸 위)', () => {
    expect(returnOp.on).toBe(true);
    u4(R('s1', { sim: true, demo: false }), true, true);
    expect($('[data-u4-return]')?.textContent).toBe('복귀');
    expect($('[data-u4-restart] [data-u4-return]')).not.toBeNull();
  });
  it('「복귀」: 누르면 unlock → 0 입력 0.3 s → run.control op return(한 번 누름 차례 그대로)', () => {
    u4(R('s1', { sim: true, demo: false }), true, true);
    click($('[data-u4-return]')!); walk(150);
    expect(of('s1')).not.toContain('run.control');
    walk(650);
    const q = order.filter((m) => m.t === 'run.control');
    expect(q.map((m) => m.op)).toEqual(['return']);
    expect(q[0].run_id).toBe('run-s1'); expect(q[0].lease_id).toBeTruthy(); expect(q[0].screen_id).toBeTruthy();
    const a = of('s1'), u = a.lastIndexOf('unlock'); expect(a.indexOf('cmd', u)).toBeGreaterThan(u); expect(a.indexOf('run.control')).toBeGreaterThan(a.indexOf('cmd', u));
  });
  it('「복귀」 실기는 확인 창 「일으킬까요?」 뒤 · 창에서 일어서기 → op return', () => {
    u4(R('k1', {}), true, true);
    click($('[data-u4-return]')!); tick(10);
    expect($('[data-u4-restart-ask] .ttl')!.textContent).toBe('K1 을 일으킬까요?');
    click($('[data-u4-restart-go]')!); walk(800);
    expect(order.filter((m) => m.t === 'run.control').map((m) => m.op)).toEqual(['return']);
  });
  it('풀린 뒤 멈춘 임무의 단추 글은 「임무 이어 가기」', () => {
    u4(R('s1', { sim: true, demo: false }), false, true);
    act(() => { push('s1', { latched: false, ...PAUSED('s1') }); });
    tick(300);
    expect($('[data-u4-resume]')?.getAttribute('aria-label')).toBe('임무 이어 가기');   // W100: 재생 그림 단추 · 글은 aria-label
  });
  it('[mai 18:18 (1) · W133] 잠김 중 내 조종권: 같은 자리 조종 단추가 「조종 놓기」(따로 뜬 단추 없음) · 누르면 lease.release 한 번(unlock 없음) · 풀기는 섬 「조종 시작」', () => {
    u4(R('s1', { sim: true, demo: false }));
    expect($('[data-u4-drive]')!.textContent).toBe('조종 시작');   // 쥐지 않음: 놓을 것 없음
    act(() => root?.unmount()); root = null; box.remove();
    u4(R('s1', { sim: true, demo: false }), false, true);
    expect($('[data-u4-letgo]')).toBeNull();
    const g = $('[data-u4-drive="mine"]')!;
    expect(g.textContent).toBe('조종 끝내기');   // 잠금 중 반납 길(final9 · Codex UI4) · 풀기는 섬 「조종 시작」 하나
    expect(btn()).toBe($('[data-u4-isle-go]'));
    expect($('[data-u4-isle-go]')!.textContent).toBe('조종 시작');
    const u0 = of('s1').filter((x) => x === 'unlock').length;
    click(g); tick(50);
    expect(of('s1').filter((x) => x === 'lease.release').length).toBe(1);
    expect(of('s1').filter((x) => x === 'unlock').length).toBe(u0);
    expect($('[data-u4-drive]')!.textContent).toBe('조종 시작');
  });
  it('[mai 18:18 (4)] 임무를 이어 간 뒤 큰 보기에서 「조종 끝내기」 = 조종 전 보통 보기(큰 보기 닫힘)', () => {
    u4(R('s1', { sim: true, demo: false }), false, true);
    act(() => { push('s1', { latched: false, ...PAUSED('s1') }); });
    tick(300);
    click($('[data-u4-resume]')!); tick(300);
    act(() => { push('s1', { run: { ...(PAUSED('s1').run as object), status: 'MOVING' } } as Partial<ScreenState>); }); tick(50);
    if (!$('.right[data-u4-zoom]')) act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); }); tick(50);   // 받으면 이미 큰 보기(조종 큰 보기)
    expect($('[data-u4-zoom]')).not.toBeNull();
    const end = $('[data-u4-drive="mine"]')!; expect(end.textContent).toBe('조종 끝내기');   // W133
    click(end); tick(50);
    expect($('[data-u4-end-ask]')).not.toBeNull(); expect(of('s1')).not.toContain('lease.release');   // W100: 임무가 있으면 고르기 창
    click($('[data-u4-end="resume"]')!); tick(50);
    expect(of('s1')).toContain('lease.release');
    expect($('[data-u4-zoom]')).toBeNull();
    expect($('[data-u4-drive]')!.textContent).toBe('조종 시작');
  });
});

// A23 실기 시험표(조정 17:18 · /home/jay/data/foothold-app-final/a23/WEB-SELECTORS.md): stop · stop-all · resume-all · resume · return · stop-line
describe('A23 data-a23 이름', () => {
  it('관제: stop(머리 STOP) · stop-all(고르기 맨 위) · resume-all(모두 정지 뒤)', () => {
    mount();
    expect($('[data-a23="stop"]')).toBe(bar());
    click(bar()!);
    expect($('[data-a23="stop-all"]')?.textContent).toMatch(/^모두 정지 \(/);
    click(bar()!); tick(50);
    expect($('[data-a23="resume-all"]')).toBe(resAll());
  });
  it('로봇 탭: resume(재개) · return(복귀 · 켰을 때) · stop-line(STOP 결과 줄)', () => {
    returnOp.on = true;
    try {
      window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
      location.hash = '#/fleet'; pcBoard.on = false;
      const r = R('s1', { sim: true, demo: false });
      box = document.createElement('div'); document.body.append(box);
      act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={[r]} />); });
      serve({});
      act(() => { w.open(); push('s1', PAUSED('s1')); });
      click($('[data-u4-drive]')!); tick(100);
      click($('[data-a23="stop"]')!); tick(100);
      expect($('[data-a23="stop-line"]')).not.toBeNull();
      expect($('[data-a23="resume"]')).toBe($('[data-u4-drive-unlock]'));   // W95: 잠김의 풀기 = 「조종 시작」 단추(옛 「정지 풀기」 자리 이름 그대로)
      expect($('[data-a23="return"]')).toBe($('[data-u4-return]'));
    } finally { returnOp.on = true; }
  });
});

// 조정 17:18: 받을 수 있는가 = 한 함수(canTake). 서버 lease_actions 'take'(s20 · 결정 81)가 오면 그 값
describe('canTake', () => {
  it("lease 프레임 lease_actions 'take' = 받을 수 있음(남의 담당이라 옛 판정으로는 못 받는 로봇도) · 'request' = 못 받음", () => {
    const P1 = R('p1', { owner: 'u-park', ownerName: '박OO', sim: true, demo: false });
    mount('u-lee', [P1], {}, {});
    const u = USERS.find((x) => x.id === 'u-lee')!;
    expect(canTake(u, P1)).toBe(false);   // 운영자 · 남의 담당 = driveBlock
    act(() => { w.recv({ ...lease('p1', null), lease_actions: 'take' }); });
    expect(canTake(u, P1)).toBe(true);
    act(() => { w.recv({ ...lease('p1', null), lease_actions: 'request' }); });
    expect(canTake(u, P1)).toBe(false);
  });
  it("새 서버(lease_actions 를 한 번이라도 보냄)면 'take' 만 받음 · 'none' 이면 내 담당 · 쥔 사람 없음이어도 못 받음 · 옛 서버(값 없음)는 옛 판정 (D11b 6fed83ec serverTakes · 조정 19:31)", () => {
    const K1 = R('k1', {});
    mount('u-lee', [K1], {}, {});
    const u = USERS.find((x) => x.id === 'u-lee')!;
    expect(canTake(u, K1)).toBe(true);   // 옛 서버: 내 담당 · 쥔 사람 없음
    act(() => { w.recv({ ...lease('k1', null), lease_actions: 'none' }); });
    expect(canTake(u, K1)).toBe(false);
    act(() => { w.recv({ ...lease('k1', null), lease_actions: 'take' }); });
    expect(canTake(u, K1)).toBe(true);
  });
});

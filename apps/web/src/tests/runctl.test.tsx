// 임무 실행 단추(W1 · 팀장 05:09 «시작 · 일시정지 · 이어 가기 모든 기기», 05 §6.5 서버 실시간 길 run.start · run.control, #537).
// 판정(관문 · 배정 · 멈춤 확인)은 서버 몫. 여기는 화면이 무엇을 보내는지(sent), 조종권이 없으면 보내지 않는지, 결과 전에 성공이라 하지 않는지, 거절 코드를 보이는지를 본다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assignment, RunSnapshot, Scenario, SimRobot } from '../../../contracts/ts';
import { api } from '../api';
import { sim } from '../phone';
import { FAIL_TEXT, GRANT_TEXT, rt, runSay } from '../rt';
import { useRunGate } from '../screens/missionsu6pre';
import { HeldRun, short } from '../simdrive';
import { RunCtl } from '../screens/missionrun';
import type { Robot } from '../fake';
import { FakeWS, fail, lease, state, type Msg } from './fakeWs';
// 시뮬 직결 기계 시험(시뮬 = 실기 뒤 화면은 직결하지 않음 · 같은 기계를 실기 직결 sim.real 이 씀): 시험 전용 스위치로 옛 직결 길을 연다(phone.ts directLink)
beforeAll(() => sim.directLink(true)); afterAll(() => sim.directLink(false));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const R: Robot = { id: 'r1', name: 'K-01', owner: 'u-lee', ownerName: '이OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true };   // N1: 실행 단추는 시뮬에만
const SC = { id: 'sc1', name: '1층 순찰', version: 3, latest_version: 3, floor_ids: ['f1'], map_version_ids: ['mv1'], waypoints: [] } as unknown as Scenario;
const AS = { id: 'as1', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' } as unknown as Assignment;
const LEASE = 'L-1';
const run = (status: RunSnapshot['status'], run_id = 'run-x'): RunSnapshot => ({ run_id, status, step: 1, progress: { done: 0, total: 3 } as RunSnapshot['progress'], wait_reason: null, fail_code: null });

let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); sim.clear(); rt.disconnect(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** 화면 하나 + 연결 열기. own = 내 조종권(lease) 받음, latched = 잠김 */
function mount(p: { own?: boolean; latched?: boolean; assign?: Assignment | null; r?: RunSnapshot | null; holder?: { id: string; name: string } | null; robot?: Robot } = {}) {
  rt.connect(['r1']);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<RunCtl robot={p.robot ?? R} scen={SC} assign={p.assign === undefined ? AS : p.assign} watch />); });
  const w = FakeWS.last;
  act(() => { w.open(); w.recv(state('r1', { latched: p.latched ?? false, run: p.r ?? null })); });
  if (p.own) act(() => { w.recv(lease('r1', { id: 'u-lee', name: '이OO' }, LEASE)); });
  else if (p.holder) act(() => { w.recv(lease('r1', p.holder!)); });
  return w;
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btns = () => [...box.querySelectorAll<HTMLButtonElement>('button')].map((b) => b.textContent);
const btn = (t: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === t);
const click = (t: string) => { const b = btn(t); expect(b, t).toBeTruthy(); act(() => b!.click()); };
const said = () => $('[data-run-say]')?.textContent ?? '';
const last = <T,>(l: T[]) => l[l.length - 1];
const runMsgs = (w: FakeWS) => w.sent.filter((m) => m.t === 'run.start' || m.t === 'run.control');

describe('경로 복구', () => {
  it.each([
    ['다시 시도', 'retry', 409, 'RUN_STATE_CONFLICT', '현재 로봇의 경로 실패 지점이 바뀌었거나 이미 이어서 시작했습니다.'],
    ['건너뛰기', 'skip', 403, 'LEASE_MISMATCH', '조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.'],
  ] as const)('%s 요청에 실패 지점과 조종권을 보내고 거절 까닭을 표시한다', async (label, action, status, code, message) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({
      error: { code, message: 'fake server fallback', detail: {} },
    }), { status }));
    vi.stubGlobal('fetch', fetch);
    const w = mount({ own: true });
    click('실행');
    const start = w.of('run.start')[0];
    expect(btn('건너뛰기')).toBeUndefined();
    act(() => w.recv(state('r1', { latched: false, run: { ...run('FAILED', start.run_id as string), fail_code: 'NAV_ROUTE_FAILED' },
      run_result: { request_id: start.id, op: 'start', run_id: start.run_id as string, status: 'SUCCEEDED', code: 'OK' } })));
    expect(btn('다시 시도')).toBeTruthy();
    expect(btn('건너뛰기')).toBeTruthy();
    await act(async () => click(label));
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0];
    expect(url).toBe(`/api/v1/runs/${start.run_id}/route-recovery`);
    expect(request.method).toBe('POST');
    expect(JSON.parse(String(request.body))).toEqual({
      action, expected_step: 1, lease_id: LEASE, screen_id: start.screen_id,
    });
    expect(box.querySelector('[role="alert"]')?.textContent).toBe(message);
  });
});

// reviewer WG1: 경로 복구 단추가 잠금 · 안전 · 조종권 · 실패 코드 · 마지막 지점 · 로봇 거절 · 202 응답을 보는지(R5 · R6 · R7 · R9 · R10 · R12)
describe('경로 복구 · 막는 조건', () => {
  const RF = 'run-f';
  const failed = (p: Partial<RunSnapshot> = {}): RunSnapshot => ({ ...run('FAILED', RF), fail_code: 'NAV_ROUTE_FAILED', ...p });
  const spyFetch = (body: unknown = null, status = 202) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };
  const alert = () => box.querySelector('[role="alert"]')?.textContent ?? '';
  const status = () => box.querySelector('[data-route-recovery] [role="status"]')?.textContent ?? '';

  it.each([
    ['실행 ID', { run_id: 'run-new' }],
    ['실패 지점', { step: 2 }],
  ] as const)('R4 화면에 표시한 뒤 %s 변경이 있으면 이전 경로 복구 요청을 보내지 않는다', async (_name, changed) => {
    const fetch = spyFetch();
    const renderedRun = failed();
    const w = mount({ own: true, r: renderedRun });
    expect(btn('다시 시도')).toHaveProperty('disabled', false);

    act(() => w.recv(state('r1', { latched: false, run: { ...renderedRun, ...changed } })));
    // 갱신 전 화면이 잡아 둔 실행 ID와 지점으로 클릭 시점의 호출을 재현한다.
    await expect(rt.recoverRoute('r1', renderedRun.run_id, renderedRun.step, 'retry'))
      .rejects.toMatchObject({ status: 409, code: 'RUN_STATE_CONFLICT' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('R5 경로 실패(NAV_ROUTE_FAILED)가 아닌 실패에는 복구 단추가 없다', () => {
    mount({ own: true, r: failed({ fail_code: 'SAFETY_STOP' }) });
    expect(btn('다시 시도')).toBeUndefined();
    expect(btn('건너뛰기')).toBeUndefined();
    expect($('[data-route-recovery]')).toBeNull();
  });

  it.each([
    ['R6 정지 잠금 중', { latched: true }],
    ['R6 안전 상태(중립 필요)', { safety_reason: 'NEED_NEUTRAL' as const }],
  ])('%s 에는 다시 시도 · 건너뛰기를 막고 요청을 보내지 않는다', (_name, extra) => {
    const fetch = spyFetch();
    const w = mount({ own: true, r: failed() });
    expect(btn('다시 시도')!.disabled).toBe(false);
    act(() => w.recv(state('r1', { latched: false, run: failed(), ...extra })));
    expect(btn('다시 시도')!.disabled).toBe(true);
    expect(btn('건너뛰기')!.disabled).toBe(true);
    click('다시 시도');
    expect(fetch).not.toHaveBeenCalled();
    expect(status()).toBe('정지 잠금과 안전 상태를 확인하세요.');
  });

  it('R7 조종권이 없으면 막고 조종권부터 안내한다', () => {
    const fetch = spyFetch();
    mount({ r: failed() });
    expect(btn('다시 시도')!.disabled).toBe(true);
    expect(btn('건너뛰기')!.disabled).toBe(true);
    click('다시 시도');
    expect(fetch).not.toHaveBeenCalled();
    expect(status()).toBe('조종권을 잡은 뒤 복구할 수 있습니다.');
  });

  it('R9 마지막 지점에서 실패하면 건너뛰기만 막는다', () => {
    mount({ own: true, r: failed({ step: 2, progress: { done: 2, total: 3 } as RunSnapshot['progress'] }) });
    expect(btn('다시 시도')!.disabled).toBe(false);
    expect(btn('건너뛰기')!.disabled).toBe(true);
    expect(btn('건너뛰기')!.title).toBe('이어서 시작할 임무 지점이 없습니다.');
  });

  it('R12 · R10 서버가 넘겼다(202)고 해도 로봇이 거절하면 거절 문구를 보이고 다시 누를 수 있다', async () => {
    spyFetch({ request_id: 'rq-1', source_run_id: RF, run_id: 'run-g', action: 'retry', start_step: 1, status: 'DELIVERED' });
    const w = mount({ own: true, r: failed() });
    await act(async () => click('다시 시도'));
    expect(alert()).toBe('');
    expect(status()).toBe('로봇에 경로 복구 요청을 보냈습니다.');
    expect(btn('다시 시도')!.disabled).toBe(true);
    act(() => w.recv(state('r1', { latched: false, run: failed(),
      run_result: { request_id: 'rq-1', op: 'start', run_id: 'run-g', status: 'REJECTED', code: 'RUN_STATE_CONFLICT' } })));
    expect(alert()).toBe('현재 로봇의 경로 실패 지점이 바뀌었거나 이미 이어서 시작했습니다.');
    expect(btn('다시 시도')!.disabled).toBe(false);
  });

  it.each([
    ['다른 실행의 답', { source_run_id: 'run-other' }],
    ['다른 동작의 답', { action: 'skip' }],
    ['DELIVERED 아님', { status: 'QUEUED' }],
    ['새 실행 번호 없음', { run_id: '' }],
  ])('R12 202 응답이 %s 이면 보냈다고 하지 않는다', async (_name, wrong) => {
    spyFetch({ request_id: 'rq-1', source_run_id: RF, run_id: 'run-g', action: 'retry', start_step: 1, status: 'DELIVERED', ...wrong });
    mount({ own: true, r: failed() });
    await act(async () => click('다시 시도'));
    expect(alert()).toBe('경로 복구 요청의 답을 확인하지 못했습니다. 현재 실행을 확인하세요.');
    expect(status()).toBe('');
  });
});

describe('임무 실행 단추', () => {
  it('조종권이 없으면 실행 단추를 회색으로 두지 않고 조종권 잡기로 잇는다 · 실행 명령은 보내지 않는다', () => {
    const w = mount();
    expect(btns()).toContain('조종권 잡기');
    expect(btn('실행')).toBeUndefined();
    click('조종권 잡기');
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r1']);
    expect(runMsgs(w)).toEqual([]);
  });
  it('다른 사람이 조종 중이면 까닭 한 줄 + 조종권 요청', () => {
    const w = mount({ holder: { id: 'u-park', name: '박OO' } });
    expect($('[data-run-gate]')!.textContent).toContain('박OO 님이 조종 중입니다');
    click('조종권 요청');
    expect(w.of('lease.request')).toHaveLength(1);
    expect(runMsgs(w)).toEqual([]);
  });
  it('조종권은 있는데 잠겨 있으면 다시 시작이 먼저 · 확인 창(u4_10) 「일어서기」 뒤에만 unlock 한 번 · 취소면 0', () => {
    const w = mount({ own: true, latched: true });
    expect(btn('실행')).toBeUndefined();
    click('다시 시작');
    expect(w.of('unlock')).toHaveLength(0);
    expect(box.querySelector('[data-restart-ask]')?.textContent).toContain('K-01 을 일으킬까요?');
    click('취소');
    expect(box.querySelector('[data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toHaveLength(0);
    click('다시 시작');
    act(() => (box.querySelector('[data-restart-go]') as HTMLElement).click());
    expect(w.of('unlock')).toHaveLength(1);
    expect(runMsgs(w)).toEqual([]);
  });
  it('[H1] 창을 연 채 다른 곳에서 풀림 → 새 STOP(stop_gen 2): 창이 다시 뜨지 않고 unlock 0', () => {
    const w = mount({ own: true, latched: true });
    click('다시 시작');
    act(() => { w.recv(state('r1', { latched: false })); });
    expect(box.querySelector('[data-restart-ask]')).toBeNull();
    act(() => { w.recv(state('r1', { latched: true, stop_gen: 2 })); });
    expect(box.querySelector('[data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toHaveLength(0);
  });
  it('대기 → 실행: run.start 본문(배정 · 판 · 층 · 지도 판 · lease · 화면 id) · 결과 전엔 보내는 중, 성공 문구는 state.run 이 실제로 바뀐 뒤에만', () => {
    const w = mount({ own: true });
    expect(btns().filter((t) => ['실행', '일시정지', '이어 가기'].includes(t!))).toEqual(['실행']);
    click('실행');
    const m = w.of('run.start')[0];
    expect(m).toMatchObject({ robot: 'r1', lease_id: LEASE, assignment_id: 'as1', scenario_id: 'sc1', scenario_version: 3, floor_id: 'f1', map_version_id: 'mv1' });
    expect(m.run_id).toMatch(/^[0-9a-f-]{36}$/); expect(m.screen_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(said()).toContain('보내는 중');
    expect(btn('실행')!.disabled).toBe(true);   // 두 번 보내지 않음
    // 로봇 결과 SUCCEEDED 가 와도 state.run 이 그 실행이 아니면 아직 성공이라 하지 않는다
    act(() => { w.recv(state('r1', { latched: false, run_result: { request_id: m.id, op: 'start', run_id: m.run_id as string, status: 'SUCCEEDED', code: 'OK' } })); });
    expect(said()).not.toContain('시작했습니다');
    act(() => { w.recv(state('r1', { latched: false, run: run('MOVING', m.run_id as string), run_result: { request_id: m.id, op: 'start', run_id: m.run_id as string, status: 'SUCCEEDED', code: 'OK' } })); });
    expect(said()).toContain('임무를 시작했습니다');
  });
  it('실행 중 → 주 단추는 일시정지 하나 · run.control pause(run_id · lease · 화면 id)', () => {
    const w = mount({ own: true, r: run('MOVING') });
    expect(btns().filter((t) => ['실행', '일시정지', '이어 가기'].includes(t!))).toEqual(['일시정지']);
    click('일시정지');
    expect(w.of('run.control')[0]).toMatchObject({ robot: 'r1', op: 'pause', run_id: 'run-x', lease_id: LEASE });
    expect(w.of('run.control')[0].screen_id).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('R3: 일시정지에 run_result SUCCEEDED 가 와도 state.run 이 PAUSED 가 아니면 보내는 중… 그대로 · 성공 문구 없음', () => {
    const w = mount({ own: true, r: run('MOVING') });
    click('일시정지');
    const m = w.of('run.control')[0];
    act(() => { w.recv(state('r1', { latched: false, run: run('MOVING'), run_result: { request_id: m.id, op: 'pause', run_id: 'run-x', status: 'SUCCEEDED', code: 'OK' } })); });
    expect(said()).toBe('보내는 중…');
    expect(said()).not.toContain('일시정지했습니다');
    act(() => { w.recv(state('r1', { latched: false, run: run('PAUSED'), run_result: { request_id: m.id, op: 'pause', run_id: 'run-x', status: 'SUCCEEDED', code: 'OK' } })); });
    expect(said()).toBe('임무를 일시정지했습니다.');
  });
  it('실기 실행기와 현장 승인을 확인하기 전에는 실행 명령 0', () => {
    const w = mount({ own: true, r: run('MOVING'), robot: { ...R, sim: false } });
    expect(box.querySelector('[data-run-main]')).toBeNull();
    expect(btns()).toEqual([]);
    expect($('[data-run-gate]')!.textContent).toBe('실기 실행기 연결과 현장 승인을 확인하세요.');
    expect(runMsgs(w)).toEqual([]);
  });
  it('일시정지 → 이어 가기 · run.control resume', () => {
    const w = mount({ own: true, r: run('PAUSED') });
    expect(btns().filter((t) => ['실행', '일시정지', '이어 가기'].includes(t!))).toEqual(['이어 가기']);
    click('이어 가기');
    expect(w.of('run.control')[0]).toMatchObject({ op: 'resume', run_id: 'run-x', lease_id: LEASE });
  });
  it('취소는 확인 한 번: 첫 누름은 묻기만, 취소 확정에서 abort', () => {
    const w = mount({ own: true, r: run('PAUSED') });
    click('취소');
    expect(runMsgs(w)).toEqual([]);
    expect($('[data-run-confirm]')!.textContent).toContain('임무를 취소할까요');
    click('아니오');
    expect($('[data-run-confirm]')).toBeNull();
    click('취소'); click('취소 확정');
    expect(w.of('run.control').map((m) => m.op)).toEqual(['abort']);
  });
  it('서버 답 거절(RUN_MOVING)은 서버 문구 틀 그대로 한 줄', () => {
    const w = mount({ own: true });
    w.auto = (m: Msg) => (m.t === 'run.start' ? fail('RUN_MOVING') : { ok: true });
    click('실행');
    expect(said()).toBe('K-01 정지가 확인되지 않아 임무 시작 · 이어 가기 요청을 거절했습니다.');
    expect(btn('실행')!.disabled).toBe(false);
  });
  it('서버 답 거절 RUN_STOPPED(#537 e45b6b5c: 배정 확인 중 STOP)도 서버 문구 틀 그대로', () => {
    const w = mount({ own: true });
    w.auto = (m: Msg) => (m.t === 'run.start' ? fail('RUN_STOPPED') : { ok: true });
    click('실행');
    expect(said()).toBe('K-01 배정 확인 중 정지가 눌려 임무 시작 요청을 거절했습니다.');
  });
  it('로봇 결과 REJECTED(state.run_result) 도 코드 문구 · 모르는 코드는 코드 그대로 + 한 줄', () => {
    const w = mount({ own: true });
    click('실행');
    const m = w.of('run.start')[0];
    act(() => { w.recv(state('r1', { latched: false, run_result: { request_id: m.id, op: 'start', run_id: m.run_id as string, status: 'REJECTED', code: 'RUN_ASSIGNMENT_INVALID' } })); });
    expect(said()).toBe('K-01 승인된 배정이 아니어서 임무 시작 요청을 거절했습니다.');
    click('실행');
    const m2 = w.of('run.start')[1];
    act(() => { w.recv(state('r1', { latched: false, run_result: { request_id: m2.id, op: 'start', run_id: m2.run_id as string, status: 'REJECTED', code: 'NAV_UNAVAILABLE' } })); });
    expect(said()).toContain('(NAV_UNAVAILABLE)');
  });
  it('다른 요청의 run_result 는 내 결과로 보지 않는다', () => {
    const w = mount({ own: true });
    click('실행');
    act(() => { w.recv(state('r1', { latched: false, run_result: { request_id: 'someone-else', op: 'start', run_id: 'z', status: 'REJECTED', code: 'RUN_MOVING' } })); });
    expect(said()).toContain('보내는 중');
  });
  it('폰 실기 배정 점검의 위치 실패를 표시하고 실행을 막는다', async () => {
    const items = ['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES'].map((key) => ({
      key, name: key === 'LOCALIZATION' ? '위치 확신도' : key, ok: key !== 'LOCALIZATION',
      message: key === 'LOCALIZATION' ? '위치를 다시 맞추세요.' : '통과',
    }));
    const precheck = vi.fn(async () => new Response(JSON.stringify({ ok: false, simulation: false, items }),
      { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', precheck);
    const w = mount({ own: true, robot: { ...R, sim: false } });
    await act(async () => w.recv(state('r1', { latched: false, real_run_ready: true })));
    expect(precheck).toHaveBeenCalledWith('/api/v1/runs/precheck', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ assignment_id: AS.id }),
    }));
    expect($('[data-run-check="LOCALIZATION"]')?.textContent).toContain('위치를 다시 맞추세요.');
    expect(btn('실행')?.disabled).toBe(true);
    expect(btn('처음부터 실행')?.disabled).toBe(true);
    click('실행');
    click('처음부터 실행');
    expect(runMsgs(w)).toEqual([]);
  });

  it('rt.run 자체도 조종권(lease) 없으면 보내지 않는다(화면 관문을 지나쳐도)', () => {
    const w = mount();
    let sent = true;
    act(() => { sent = rt.run('r1', 'pause', { run_id: 'run-x' }); });
    expect(sent).toBe(false);
    expect(runMsgs(w)).toEqual([]);
    expect(rt.get('r1').runReq).toBeNull();
  });
  it('이 로봇에 이 임무의 ACTIVE 배정이 없으면 까닭 한 줄 · 실행 단추 없음', () => {
    const w = mount({ own: true, assign: null });
    expect(btn('실행')).toBeUndefined();
    expect($('[data-run-gate]')!.textContent).toContain('이 로봇에 이 임무의 배정이 없습니다. PC 임무 탭에서 로봇에 배정하세요.');
    expect(runMsgs(w)).toEqual([]);
  });
  it('조종권을 잃으면(다른 사람에게 넘어감) 보내지 않고 조종권 요청으로', () => {
    const w = mount({ own: true, r: run('MOVING') });
    act(() => { w.recv(lease('r1', { id: 'u-park', name: '박OO' })); });
    expect(btn('일시정지')).toBeUndefined();
    expect(btns()).toContain('조종권 요청');
    expect(runMsgs(w)).toEqual([]);
  });
});

describe('시뮬 탭과 lease 충돌 (#537: 서버 길이 데모 Hub 조종자)', () => {
  it('재현: 서버 lease 의 중계가 Hub 를 잡고 있으면 시뮬 탭 조종 시작은 LEASE_HELD · 지금은 다른 사람이 조종 중입니다. 한 줄뿐(넘겨받기 길 없음)', async () => {
    vi.spyOn(api, 'phonePass').mockResolvedValue({ token: 'fake', exp: 9999999999, kid: 'fake' });
    await sim.attach({ robot_id: 'r7', generation: 1, agent_address: 'ws://127.0.0.1:9481/phone/ws', remaining_s: null } as SimRobot);
    const a = FakeWS.last;
    a.auto = null;   // 답은 아래에서 따로(실제처럼 보낸 뒤에)
    act(() => { a.open(); a.recv({ t: 'hello', robot: 'r7', camera_token: null }); a.recv({ t: 'state', robot: 'r7', latched: true, stop_gen: 1, applied: [0, 0, 0], lease_id: null }); });
    act(() => { sim.take(); });
    expect(a.of('lease.take')).toHaveLength(1);
    act(() => { a.recv({ t: 'reply', id: a.of('lease.take')[0].id, ...fail('LEASE_HELD') }); });   // Hub: 주인 = 서버 중계(hub.py lease.take → LEASE_HELD)
    expect(sim.get().link!.lease).toBeNull();
    expect(sim.get().link!.notice).toBe('다른 사람이 조종 중입니다.');
    expect('request' in sim).toBe(false);   // 시뮬 탭에는 넘겨받기(lease.request) 길이 없다 — 동작을 바꿀지는 결정 대기
  });
});

describe('시뮬 탭 LEASE_HELD 조종자 표시 (#537 a8cac9f2 holder_type · holder_name)', () => {
  const held = async (extra: Record<string, unknown>) => {
    vi.spyOn(api, 'phonePass').mockResolvedValue({ token: 'fake', exp: 9999999999, kid: 'fake' });
    await sim.attach({ robot_id: 'r7', generation: 1, agent_address: 'ws://127.0.0.1:9481/phone/ws', remaining_s: null } as SimRobot);
    const a = FakeWS.last;
    a.auto = null;
    act(() => { a.open(); a.recv({ t: 'hello', robot: 'r7', camera_token: null }); a.recv({ t: 'state', robot: 'r7', latched: true, stop_gen: 1, applied: [0, 0, 0], lease_id: null, holder_type: null, holder_name: null }); });
    act(() => { sim.take(); });
    act(() => { a.recv({ t: 'reply', id: a.of('lease.take')[0].id, ...fail('LEASE_HELD'), ...extra }); });
    expect(sim.get().link!.lease).toBeNull();
    return sim.get().link!.notice;
  };
  it('USER + 이름: OO 님이 다른 화면에서 조종 중입니다 · 거기서 조종을 놓으면 잡을 수 있습니다. (어느 화면인지는 모름 · 07:09)', async () => {
    expect(await held({ holder_type: 'USER', holder_name: '박OO' })).toBe('박OO 님이 다른 화면에서 조종 중입니다 · 거기서 조종을 놓으면 잡을 수 있습니다.');
  });
  it('USER + 이름 모름(null · 빈 글): 이름 없이 한 줄', async () => {
    expect(await held({ holder_type: 'USER', holder_name: null })).toBe('다른 사람이 다른 화면에서 조종 중입니다 · 거기서 조종을 놓으면 잡을 수 있습니다.');
    sim.clear();
    expect(await held({ holder_type: 'USER', holder_name: '  ' })).toBe('다른 사람이 다른 화면에서 조종 중입니다 · 거기서 조종을 놓으면 잡을 수 있습니다.');
  });
  it('RUN: 예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다. (이름이 와도 쓰지 않음)', async () => {
    expect(await held({ holder_type: 'RUN', holder_name: null })).toBe('예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.');
    sim.clear();
    expect(await held({ holder_type: 'RUN', holder_name: '박OO' })).toBe('예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.');
  });
  it('holder_type null · 칸 없음(옛 에이전트): 기존 한 줄 다른 사람이 조종 중입니다.', async () => {
    expect(await held({ holder_type: null, holder_name: '박OO' })).toBe('다른 사람이 조종 중입니다.');
    sim.clear();
    expect(await held({})).toBe('다른 사람이 조종 중입니다.');
  });
  it('PhoneHello.display_name: sim.as(이름) 뒤 hello 에 1~64 자로 싣고, 비었으면 칸을 넣지 않는다', async () => {
    vi.spyOn(api, 'phonePass').mockResolvedValue({ token: 'fake', exp: 9999999999, kid: 'fake' });
    const hello = async (name: string) => {
      sim.clear(); sim.as(name);
      await sim.attach({ robot_id: 'r7', generation: 1, agent_address: 'ws://127.0.0.1:9481/phone/ws', remaining_s: null } as SimRobot);
      const a = FakeWS.last; a.auto = null;
      act(() => { a.open(); });
      return a.of('hello')[0];
    };
    expect((await hello('이OO')).display_name).toBe('이OO');
    expect((await hello(' 이OO ')).display_name).toBe('이OO');
    expect((await hello('가'.repeat(70))).display_name).toBe('가'.repeat(64));
    expect('display_name' in (await hello('   '))).toBe(false);
  });
});

describe('시뮬 탭 RUN 이 쥐면 조종 시작 회색의 까닭 한 줄 (08:14 · 일시정지 못 함은 실행 칸 한 곳에만)', () => {
  const SIM_ID = 'r7';
  const WHY = '예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.';
  /** 서버 실시간(rt) 먼저 + 시뮬 직결. st = state.holder_type, take = LEASE_HELD 답의 holder_type(undefined 면 조종 시작을 누르지 않음) */
  const held = async (st: 'USER' | 'RUN' | null, p: { take?: 'USER' | 'RUN' | null } = {}) => {
    rt.connect([SIM_ID]);
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state(SIM_ID, { latched: false, run: run('MOVING') })); });
    vi.spyOn(api, 'phonePass').mockResolvedValue({ token: 'fake', exp: 9999999999, kid: 'fake' });
    await sim.attach({ robot_id: SIM_ID, generation: 1, agent_address: 'ws://127.0.0.1:9481/phone/ws', remaining_s: null } as SimRobot);
    const a = FakeWS.last; a.auto = null;
    act(() => { a.open(); a.recv({ t: 'hello', robot: SIM_ID, camera_token: null }); a.recv({ t: 'state', robot: SIM_ID, latched: true, stop_gen: 1, applied: [0, 0, 0], lease_id: null, holder_type: st, holder_name: null }); });
    if (p.take !== undefined) {
      act(() => { sim.take(); });
      act(() => { a.recv({ t: 'reply', id: a.of('lease.take')[0].id, ...fail('LEASE_HELD'), holder_type: p.take, holder_name: p.take === 'USER' ? '박OO' : null }); });
    }
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<HeldRun />); });
    return { w, a };
  };
  const reset = () => { act(() => root?.unmount()); root = null; sim.clear(); rt.disconnect(); };
  it('state.holder_type RUN 이면 까닭 한 줄만(단추 없음 · run.control 0) · USER · null 이면 없음', async () => {
    const { w } = await held('RUN');
    expect(btns()).toEqual([]);
    expect(said()).toBe(WHY);
    expect(w.sent.filter((m) => m.t === 'run.control')).toEqual([]);
    reset();
    await held('USER');
    expect(said()).toBe('');
    reset();
    await held(null);
    expect(said()).toBe('');
  });
  it('LEASE_HELD + RUN 답이 이미 같은 말을 띄웠으면 여기는 비움 (한 사실 한 곳)', async () => {
    await held('RUN', { take: 'RUN' });
    expect(sim.get().link!.notice).toBe(WHY);
    expect(said()).toBe('');
  });
  it('이 화면이 건 실행이면(runMine) 없음 · 실행 칸의 일시정지를 쓴다', async () => {
    const { a } = await held('RUN');
    expect(said()).toBe(WHY);
    act(() => { a.recv({ t: 'state', robot: SIM_ID, latched: false, stop_gen: 1, applied: [0, 0, 0], lease_id: null, holder_type: 'USER', holder_name: null }); });
    act(() => { sim.take(); });
    act(() => { a.recv({ t: 'reply', id: last(a.of('lease.take')).id, ok: true, lease_id: 'PL-1' }); });
    act(() => { sim.runStart(SC, { floor_id: 'f1', map_version_id: 'mv1' } as never); });
    const st = last(a.of('run.start'));
    act(() => { a.recv({ t: 'reply', id: st.id, ok: true, detail: { run_id: st.run_id, resume_token: 'tok' } }); });
    act(() => { a.recv({ t: 'state', robot: SIM_ID, latched: false, stop_gen: 1, applied: [0, 0, 0], lease_id: null, holder_type: 'RUN', holder_name: null, run: { ...run('MOVING'), run_id: st.run_id } }); });
    expect(said()).toBe('');
  });
});

describe('[P2 b316d98a] 회수의 정지 확인 실패 글이 임무 단추 자리에도 보임', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  const recallFail = (w: FakeWS) => {
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    click('조종권 회수');
    expect(w.sent.filter((m) => m.t === 'lease.recall').length).toBe(1);
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
  };
  it('RunCtl: 조종권 줄에 실패 글', () => {
    rt.connect(['r1']);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<RunCtl robot={R} scen={SC} assign={AS} watch user={ADMIN} />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); });
    recallFail(w);
    expect($('[data-run-ctl]')!.textContent).toContain(FAIL_TEXT);
  });
  it('useRunGate(점검 창 · 리허설): why 에 실패 글', () => {
    rt.connect(['r1']);
    let why = '';
    const Probe = () => { const g = useRunGate(R, SC, ADMIN); why = g.why; return <button type="button" onClick={() => g.act?.run()}>{g.act?.label}</button>; };
    vi.spyOn(api, 'assignments').mockResolvedValue([AS] as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); });
    recallFail(w);
    expect(why).toContain(FAIL_TEXT);
  });
});

describe('[P2 e7c6d551 2 · 3] 조종권 안내: 받음 안내는 조종권과 함께 끝남 · 실패는 남음 · 최신 조종권 실패가 앞 실행 거절보다 앞', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  it('잡기 → 받음 안내 → 소켓 끊김: 잠금 해제 안내가 「조종권이 있어야」 옆에 남지 않음', () => {
    const w = mount();
    click('조종권 잡기');
    act(() => { w.recv(lease('r1', { id: 'u-lee', name: '이OO' }, LEASE)); });
    expect(rt.get('r1').notice).toBe(GRANT_TEXT);
    act(() => { w.drop(1006); });
    expect(rt.get('r1').notice).toBeUndefined();
    expect($('[data-run-ctl]')!.textContent).not.toContain(GRANT_TEXT);
  });
  it('회수 정지 확인 실패 글은 끊김 뒤에도 남음(할 일이 있는 실패)', () => {
    rt.connect(['r1']);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<RunCtl robot={R} scen={SC} assign={AS} watch user={ADMIN} />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); });
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    click('조종권 회수');
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    act(() => { w.drop(1006); });
    expect(rt.get('r1').notice).toBe(FAIL_TEXT);
  });
  it('useRunGate: 앞 실행이 거절된 뒤 회수 정지 확인 실패 → say 는 회수 실패 글', () => {
    rt.connect(['r1']);
    let say = '';
    const Probe = () => { const g = useRunGate(R, SC, ADMIN); say = g.say; return <button type="button" onClick={() => g.act?.run()}>{g.act?.label}</button>; };
    vi.spyOn(api, 'assignments').mockResolvedValue([AS] as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    w.auto = (m: Msg) => (m.t === 'run.start' ? fail('RUN_MOVING') : { ok: true });
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); w.recv(lease('r1', { id: 'u-kim', name: '김OO' }, 'LK')); });
    act(() => { rt.run('r1', 'start', { run_id: 'x1', scenario_id: 'sc1' } as never); });
    expect(rt.get('r1').runReq?.phase).toBe('rejected');
    expect(say).not.toBe('');
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    click('조종권 회수');
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    expect(say).toBe(FAIL_TEXT);
  });
});

describe('[P2 e7c6d551 2] 받음 안내는 lease 프레임으로 조종권이 끝나도 지워짐(소켓 끊김 없이)', () => {
  for (const [name, holder] of [['다른 사람', { id: 'u-park', name: '박OO' }], ['비었음', null]] as const) {
    it(`잡기 → 받음 안내 → 조종권자 ${name}: 안내 없음`, () => {
      const w = mount();
      click('조종권 잡기');
      act(() => { w.recv(lease('r1', { id: 'u-lee', name: '이OO' }, LEASE)); });
      expect(rt.get('r1').notice).toBe(GRANT_TEXT);
      act(() => { w.recv(lease('r1', holder)); });
      expect(rt.get('r1').lease).toBeNull();
      // 12/06 20:05 (ONEPRESS): 다른 사람이 받아 가면 받음 안내 대신 「박OO 님이 조종권을 가져갔습니다」, 비면 안내 없음
      expect(rt.get('r1').notice).toBe(holder ? `${holder.name} 님이 조종권을 가져갔습니다` : undefined);
      expect($('[data-run-ctl]')!.textContent).not.toContain(GRANT_TEXT);
    });
  }
});

describe('[P2 98d1936b] 가장 새 실패가 앞: 회수 정지 확인 실패 뒤 배정 실패면 say 는 배정 실패와 그 할 일', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  it('회수 실패 → 배정 없음 → 배정 실패: say = 배정 실패 글', async () => {
    rt.connect(['r1']);
    let say = '', label = '', run: (() => void) | undefined;
    const Probe = () => { const g = useRunGate(R, SC, ADMIN); say = g.say; label = g.act?.label ?? ''; run = g.act?.run; return null; };
    let done: (l: Assignment[]) => void = () => {};
    vi.spyOn(api, 'assignments').mockImplementation(() => new Promise((ok) => { done = ok; }) as never);
    vi.spyOn(api, 'assign').mockImplementation(() => Promise.reject({ said: true, code: 'MAP_STALE', message: '지도 판이 바뀌었습니다. 임무를 다시 저장한 뒤 배정하세요.' }) as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); });
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    act(() => { rt.recall('r1'); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    expect(say).toBe(FAIL_TEXT);
    await act(async () => { done([]); });
    expect(label).toBe('이 로봇에 배정');
    await act(async () => { run!(); });
    expect(say).toBe('배정하지 못했습니다. 지도 판이 바뀌었습니다. 임무를 다시 저장한 뒤 배정하세요. (MAP_STALE)');
  });
});

describe('[P2 51141c0c] 실패 셋에 차례를 두고 가장 새 것: 배정 실패 뒤 새 조종권 실패면 조종권 실패', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  it('배정 실패 → 회수 정지 확인 실패: say = 회수 실패 글', async () => {
    rt.connect(['r1']);
    let say = '', run: (() => void) | undefined;
    const Probe = () => { const g = useRunGate(R, SC, ADMIN); say = g.say; run = g.act?.run; return null; };
    vi.spyOn(api, 'assignments').mockResolvedValue([] as never);
    vi.spyOn(api, 'assign').mockImplementation(() => Promise.reject({ said: true, code: 'MAP_STALE', message: '지도 판이 바뀌었습니다.' }) as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); });
    await act(async () => { run!(); });
    expect(say).toBe('배정하지 못했습니다. 지도 판이 바뀌었습니다. (MAP_STALE)');
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    act(() => { rt.recall('r1'); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    expect(say).toBe(FAIL_TEXT);
  });
});

describe('[51141c0c 뒤따름] 같은 실패가 다시 오면 다시 가장 새 것: 배정 실패 A → 조종권 실패 B → 같은 배정 실패 A', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  it('say = A', async () => {
    rt.connect(['r1']);
    let say = '', run: (() => void) | undefined;
    const Probe = () => { const g = useRunGate(R, SC, ADMIN); say = g.say; run = g.act?.run; return null; };
    vi.spyOn(api, 'assignments').mockResolvedValue([] as never);
    vi.spyOn(api, 'assign').mockImplementation(() => Promise.reject({ said: true, code: 'MAP_STALE', message: '지도 판이 바뀌었습니다.' }) as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); });
    const A = '배정하지 못했습니다. 지도 판이 바뀌었습니다. (MAP_STALE)';
    await act(async () => { run!(); });
    expect(say).toBe(A);
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    act(() => { rt.recall('r1'); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    expect(say).toBe(FAIL_TEXT);
    await act(async () => { run!(); });
    expect(say).toBe(A);
  });
});

describe('[P2 8318bde6] 실패 차례는 rt 가 담을 때 매김: 점검 창을 닫았다 열어도 가장 새 실패', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  it('실행 거절 → 회수 정지 확인 실패 → 내렸다 다시 붙임(소켓 그대로): say = 회수 실패', async () => {
    rt.connect(['r1']);
    let say = '';
    const Probe = () => { say = useRunGate(R, SC, ADMIN).say; return null; };
    vi.spyOn(api, 'assignments').mockResolvedValue([AS] as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    w.auto = (m: Msg) => (m.t === 'run.start' ? fail('RUN_MOVING') : { ok: true });
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); w.recv(lease('r1', { id: 'u-kim', name: '김OO' }, 'LK')); });
    act(() => { rt.run('r1', 'start', { run_id: 'x1', scenario_id: 'sc1' } as never); });
    expect(rt.get('r1').runReq?.phase).toBe('rejected');
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    act(() => { rt.recall('r1'); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    expect(say).toBe(FAIL_TEXT);
    act(() => root!.unmount());
    root = createRoot(box);
    await act(async () => { root!.render(<Probe />); });
    expect(say).toBe(FAIL_TEXT);
  });
});

describe('[P2 31401128] 조종권 실패는 글과 차례를 한 값으로: 정지 확인 실패 → 배정 거절 → 허가 응답 거절 = 허가 거절 글', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  it('say = 허가 응답 거절 글', async () => {
    rt.connect(['r1']);
    let say = '', run: (() => void) | undefined;
    const Probe = () => { const g = useRunGate(R, SC, ADMIN); say = g.say; run = g.act?.run; return null; };
    vi.spyOn(api, 'assignments').mockResolvedValue([] as never);
    vi.spyOn(api, 'assign').mockImplementation(() => Promise.reject({ said: true, code: 'MAP_STALE', message: '지도 판이 바뀌었습니다.' }) as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); });
    act(() => { w.recv({ ...lease('r1', { id: 'u-lee', name: '이OO' }), lease_actions: 'recall' }); });
    act(() => { rt.recall('r1'); });
    act(() => { w.recv({ t: 'lease.result', robot: 'r1', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' }); });
    expect(say).toBe(FAIL_TEXT);
    await act(async () => { run!(); });
    expect(say).toBe('배정하지 못했습니다. 지도 판이 바뀌었습니다. (MAP_STALE)');
    w.auto = (m: Msg) => (m.t === 'lease.respond' ? fail('LEASE_REQUEST_EXPIRED', '요청이 이미 끝났습니다.') : { ok: true });
    act(() => { w.recv({ t: 'lease.requested', robot: 'r1', request_id: 'qa', route: 'ADMIN', requester: { id: 'u-park', display_name: '박OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + 30000).toISOString() } as never); });
    expect(rt.get('r1').incoming).not.toBeNull();
    act(() => { rt.respond('r1', false); });
    const n = rt.get('r1').notice!;
    expect(n).toBeTruthy();
    expect(n).not.toBe(FAIL_TEXT);
    expect(say).toBe(n);
  });
});

describe('[P2 702e285e] 허가 응답 거절 글은 다음 응답이 나가면 지움', () => {
  const ADMIN = { id: 'u-kim', name: '김OO', role: 'ORG_ADMIN' as const };
  it('응답 거절 → 다음 요청 거절(응답 성공) → 실행 접수: say 비어 「시작」 안내 자리', async () => {
    rt.connect(['r1']);
    let say = '';
    const Probe = () => { say = useRunGate(R, SC, ADMIN).say; return null; };
    vi.spyOn(api, 'assignments').mockResolvedValue([AS] as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); w.recv(lease('r1', { id: 'u-kim', name: '김OO' }, 'LK')); });
    const ask = (id: string) => act(() => { w.recv({ t: 'lease.requested', robot: 'r1', request_id: id, route: 'ADMIN', requester: { id: 'u-park', display_name: '박OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + 30000).toISOString() } as never); });
    w.auto = (m: Msg) => (m.t === 'lease.respond' ? fail('LEASE_REQUEST_EXPIRED', '요청이 이미 끝났습니다.') : { ok: true });
    ask('qa'); act(() => { rt.respond('r1', false); });
    expect(say).toBe('요청이 이미 끝났습니다.');
    w.auto = () => ({ ok: true });
    ask('qb'); act(() => { rt.respond('r1', false); });
    expect(say).toBe('');
    act(() => { rt.run('r1', 'start', { run_id: 'x2', scenario_id: 'sc1' } as never); });
    expect(rt.get('r1').runReq?.phase).toBe('sent');
    expect(say).toBe('');
  });
});

describe('[reviewer X2] 새 요청을 보내면 앞 조종권 실패를 점검 창에 남기지 않음(fail.text === notice 일 때만 실패)', () => {
  it('요청 거절 → 다시 요청: say 빈 칸', async () => {
    rt.connect(['r1']);
    let say = '';
    const OP = { id: 'u-park', name: '박OO', role: 'OPERATOR' as const };
    const Probe = () => { say = useRunGate(R, SC, OP).say; return null; };
    vi.spyOn(api, 'assignments').mockResolvedValue([AS] as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Probe />); });
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); w.recv(lease('r1', { id: 'u-lee', name: '이OO' })); });
    w.auto = (m: Msg) => (m.t === 'lease.request' ? fail('LEASE_REQUEST_PENDING', '이미 요청이 있습니다.') : { ok: true });
    act(() => { rt.request('r1'); });
    expect(rt.get('r1').fail?.text).toBeTruthy();
    expect(say).toBe(rt.get('r1').fail!.text);
    w.auto = () => ({ ok: true });
    act(() => { rt.request('r1'); });
    expect(say).toBe('');
  });
});

describe('[Codex P2 · A3] 탭을 숨겨 임무(RUN)로 조종권을 넘긴 뒤 돌아옴: 일시정지 단추 (서버 4f9580fa schedule_pause)', () => {
  let hidden = false;
  beforeEach(() => { hidden = false; vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible')); });
  const hide = () => act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
  const show = () => act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
  const RUNH = { id: null as unknown as string, name: '', type: 'RUN' as const };
  /** 내 조종권 · 도는 임무 → 숨김(hidden) → 서버가 lease 를 RUN 으로 넘김 → 다시 보임 */
  const away = (robot = R) => {
    const w = mount({ own: true, r: run('MOVING'), robot });
    hide();
    expect(w.of('hidden').map((m) => m.robot)).toEqual(['r1']);
    act(() => { w.recv(lease('r1', RUNH)); });
    show();
    return w;
  };
  it('돌아오면 「일시정지」 가 보이고 누르면 run.control pause (lease_id 없이 · 그 run_id) · 「취소」 는 없음', () => {
    const w = away();
    const b = box.querySelector<HTMLButtonElement>('[data-run-main="pause"]');
    expect(b).not.toBeNull(); expect(b!.textContent).toBe('일시정지'); expect(b!.disabled).toBe(false);
    expect(btn('취소')).toBeUndefined();   // 취소(abort)는 조종권이 있어야(서버 send_run LEASE_MISMATCH)
    act(() => b!.click());
    const m = runMsgs(w);
    expect(m.map((x) => [x.t, x.op, x.run_id, x.robot])).toEqual([['run.control', 'pause', 'run-x', 'r1']]);
    expect('lease_id' in m[0]).toBe(false);
    expect(said()).toBe('보내는 중…');
    // 서버: RUN lease 를 run_paused 로 거둠 · 임무는 PAUSED
    act(() => { w.recv({ t: 'reply', id: m[0].id, ok: true }); w.recv({ ...lease('r1', null), cause: 'run_paused' }); w.recv(state('r1', { latched: true, run: run('PAUSED') })); });
    expect($('[data-run-status]')!.textContent).toContain('일시정지');
    expect(rt.get('r1').lease).toBeNull(); expect(rt.get('r1').holder).toBeNull();
    expect(said()).toBe('임무를 일시정지했습니다.');
    expect(box.querySelector('[data-run-main="pause"]')).toBeNull();
    expect(btns()).toContain('조종권 잡기');   // 이어 가려면 조종권부터
  });
  it('[reviewer Q1] 실기(sim false)는 holder RUN · 도는 임무여도 일시정지 없음 · 보내지 않음(실기 관문 줄 · 실행기 · 현장 승인 전)', () => {
    const w = mount({ r: run('MOVING'), holder: RUNH, robot: { ...R, sim: false } });
    expect(box.querySelector('[data-run-main]')).toBeNull();
    expect(btn('일시정지')).toBeUndefined();
    expect($('[data-run-gate]')!.textContent).toContain('실기 실행기 연결과 현장 승인을 확인하세요.')   // 5c84aec71 실기 실행 관문(옛 「실행 못함」 대체);
    expect(runMsgs(w)).toEqual([]);
  });
  it('남(USER)이 쥐고 있으면 일시정지 없음 · 까닭 줄만 (보내지 않음)', () => {
    const w = mount({ r: run('MOVING'), holder: { id: 'u-park', name: '박OO' } });
    expect(box.querySelector('[data-run-main]')).toBeNull();
    expect($('[data-run-gate]')!.textContent).toContain('박OO 님이 조종 중입니다');
    expect(rt.pauseRun('r1', 'run-x')).toBe(false);   // rt 도 RUN holder 가 아니면 보내지 않음
    expect(runMsgs(w)).toEqual([]);
  });
  it('RUN 이 쥐어도 임무가 이미 PAUSED 거나 끝났거나, 담당 · 총괄이 아니면 일시정지 없음', () => {
    for (const st of ['PAUSED', 'COMPLETED'] as const) {
      const w = mount({ r: run(st), holder: RUNH });
      expect(box.querySelector('[data-run-main]')).toBeNull(); expect(runMsgs(w)).toEqual([]);   // PAUSED 의 「이어 가기」 도 조종권부터
      act(() => root?.unmount()); root = null; box.remove(); rt.disconnect();
    }
    const other = { ...R, owner: 'u-park' };
    act(() => { rt.connect(['r1']); box = document.createElement('div'); document.body.append(box); root = createRoot(box);
      root.render(<RunCtl robot={other} scen={SC} assign={AS} watch user={{ id: 'u-lee', name: '이OO', role: 'OPERATOR' } as never} />); });
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('r1', { latched: false, run: run('MOVING') })); FakeWS.last.recv(lease('r1', RUNH)); });
    expect(box.querySelector('[data-run-main="pause"]')).toBeNull();
  });
});

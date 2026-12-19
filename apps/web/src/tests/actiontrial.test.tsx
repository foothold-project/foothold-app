import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Live } from '../rt';
import { ACT_LATCHED, ActionTrial, ACTION_NAMES, DANGEROUS, actionResultText, SIM_ACTIONS, useActionSay } from '../screens/actiontrial';
import type { ActionResult } from '../../../contracts/ts';
import { en } from '../lang';
import { ROBOTS } from './fixtures';
import { state } from './fakeWs';

const mock = vi.hoisted(() => ({ live: {} as Live, link: 'open', action: vi.fn(), now: 1000 }));
vi.mock('../rt', () => ({ useLive: () => mock.live, rt: { now: () => mock.now, link: () => ({ at: mock.link }), action: mock.action } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, box: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers(); mock.link = 'open'; mock.now = 1000; mock.action.mockReset();
  mock.live = { lease: 'lease', stateAt: 1000, state: state('r7', { posture: { state: 'STANDING', mode: 1 } }) } as Live;
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); box.remove(); vi.useRealTimers(); });
const render = (allowed = true, sim = false) => act(() => root.render(<ActionTrial robot={{ ...ROBOTS[1], sim }} allowed={allowed} />));
const grey = (b: HTMLButtonElement) => b.disabled || b.getAttribute('aria-disabled') === 'true';
const button = (api: string) => box.querySelector<HTMLButtonElement>(`[data-go2-action="${api}"]`)!;
const click = (el: HTMLElement) => act(() => el.click());

it('offers every closed-list API, excludes Move/ReleaseMode/lowcmd and shows the same controls on simulation (조정 11/30)', () => {
  render();
  expect(box.querySelectorAll('[data-go2-action]').length).toBe(Object.keys(ACTION_NAMES).length);
  expect(box.querySelector('details')?.open).toBe(false);
  for (const name of ['Move', 'ReleaseMode', 'lowcmd']) expect(button(name)).toBeNull();
  expect(button('SelectMode').disabled).toBe(true);
  render(true, true); expect(box.querySelectorAll('[data-go2-action]').length).toBe(Object.keys(ACTION_NAMES).length);   // 시뮬 · 데모도 실기와 같은 단추(옛: 숨김)
});

it.each(['not_allowed', 'no_lease', 'offline', 'stale'])('locks buttons with a reason: %s', (why) => {
  if (why === 'no_lease') mock.live.lease = null;
  if (why === 'offline') mock.link = 'lost';
  if (why === 'stale') mock.now = 2100;
  render(why !== 'not_allowed');
  expect(button('Sit').disabled).toBe(true);
  expect(box.querySelector('.fh-why')?.textContent).not.toBe('');
  click(button('Sit')); expect(mock.action).not.toHaveBeenCalled();
});

it('danger requires an inline second click and sends exactly one confirmed request', () => {
  render(); click(button('FrontFlip'));
  expect(mock.action).not.toHaveBeenCalled();
  const confirm = [...box.querySelectorAll('button')].find((b) => b.textContent === '위험을 확인했고 실행')!;
  click(confirm);
  expect(mock.action).toHaveBeenCalledTimes(1);
  expect(mock.action.mock.calls[0].slice(0, 4)).toEqual(['r7', 'FrontFlip', {}, true]);
  expect(button('Sit').disabled).toBe(true);
  act(() => { mock.now += 5100; vi.advanceTimersByTime(5100); });
  expect(mock.action).toHaveBeenCalledTimes(1);
  expect(box.textContent).toContain('자동 재전송하지 않습니다');
});

it('dangerous buttons need stationary evidence only · posture is not checked (W116 · lead 12/01 00:09)', () => {
  for (const p of ['LYING', 'SITTING', 'UNKNOWN', 'STANDING'] as const) {
    mock.live.state = state('r7', { posture: { state: p, mode: 5 } }); render();
    for (const name of DANGEROUS) expect(button(name).disabled, `${p} ${name}`).toBe(false);
  }
  expect(button('RecoveryStand').disabled).toBe(false);
  mock.live.state = state('r7', { posture: { state: 'STANDING', mode: 1 }, speed: .1 }); render();
  for (const name of DANGEROUS) expect(button(name).disabled).toBe(true);
});

it('empty or missing applied is not zero output evidence: dangerous buttons and the inline confirm stay closed', () => {
  const stand = (applied: number[] | null) => state('r7', { posture: { state: 'STANDING', mode: 1 }, applied });
  mock.live.state = stand([0, 0, 0]); render();
  for (const name of DANGEROUS) expect(button(name).disabled).toBe(false);   // 비지 않은 0 = 열림
  click(button('FrontFlip'));
  const confirm = () => [...box.querySelectorAll('button')].find((b) => b.textContent === '위험을 확인했고 실행')!;
  expect(confirm().disabled).toBe(false);
  for (const applied of [[], null, [0, .3, 0]]) {   // 현장 승인이 닫힌 에이전트는 applied [] (출력 없음) · 출력이 남은 경우도 닫힘
    mock.live.state = stand(applied); render();
    for (const name of DANGEROUS) expect(button(name).disabled).toBe(true);
    expect(confirm().disabled).toBe(true);
    click(confirm()); expect(mock.action).not.toHaveBeenCalled();
  }
});

it('cancels inline confirmation across a STOP generation or lease change', () => {
  render(); click(button('Damp'));
  expect(box.querySelector('[aria-label="위험 동작 확인"]')).not.toBeNull();
  mock.live.state = { ...mock.live.state!, stop_gen: 2 }; render();
  expect(box.querySelector('[aria-label="위험 동작 확인"]')).toBeNull();
  expect(mock.action).not.toHaveBeenCalled();
});

it('shows the result of this request without the internal code and preserves read-only data', () => {
  mock.action.mockImplementation((_id, _action, _params, _confirmed, done) => done(null, 'request'));
  render(); click(button('Sit'));
  mock.live.state = { ...mock.live.state!, action_result: { request_id: 'other', action: 'Sit', status: 'SUCCEEDED', code: 'SDK_ACCEPTED', sdk_code: 0, mode: null, enabled: null } }; render();
  expect(box.querySelector('[data-action-result]')?.textContent).toContain('기다리고');
  mock.live.state = { ...mock.live.state!, action_result: { ...mock.live.state!.action_result!, request_id: 'request', status: 'FAILED', code: 'SDK_REJECTED', sdk_code: 73 } }; render();
  expect(box.querySelector('[data-action-result]')?.textContent).toContain('로봇이 요청을 거부했습니다');
  expect(box.querySelector('[data-action-result]')?.textContent).not.toContain('SDK 73');
  expect(box.querySelector('[data-action-result]')?.textContent).toContain('실패');
  expect(actionResultText({ request_id: 'a', action: 'CheckMode', status: 'SUCCEEDED', code: 'SDK_ACCEPTED', sdk_code: 0, mode: 'normal', enabled: null })).toContain('현재 모드: normal');
});

it('submits Euler defaults and no confirmation for an ordinary one-shot action', () => {
  render(); click(button('Euler'));
  expect(mock.action.mock.calls[0].slice(0, 4)).toEqual(['r7', 'Euler', { roll: 0, pitch: 0, yaw: 0 }, false]);
});

it('W116 저수준 (START) · 순정 (FACTORY) 어느 제어에서도 동작은 회색 없이 보냄 · 거절은 서버 답 글(lead 12/01 00:09)', () => {
  expect([ACTION_NAMES.Hello, ACTION_NAMES.Greet]).toEqual(['악수', '인사']);
  for (const control of ['LOWLEVEL', 'FACTORY'] as const) {
    mock.action.mockReset(); act(() => { mock.now += 6000; vi.advanceTimersByTime(6000); }); mock.live.stateAt = mock.now;
    mock.live.state = state('r7', { posture: { state: control === 'LOWLEVEL' ? 'UNKNOWN' : 'SITTING', mode: null }, control }); render();
    expect(box.querySelector('[data-lowlevel]')).toBeNull(); expect(box.querySelector('[data-factory-off]')).toBeNull();
    for (const name of Object.keys(ACTION_NAMES) as (keyof typeof ACTION_NAMES)[]) expect(grey(button(name)), `${control} ${name}`).toBe(name === 'SelectMode');   // 모드 전환(SelectMode) 은 읽기 전용 그대로
    click(button(control === 'LOWLEVEL' ? 'Scrape' : 'Greet'));
    expect(mock.action.mock.calls.map((c) => c[1])).toEqual([control === 'LOWLEVEL' ? 'Scrape' : 'Greet']);
    expect(box.querySelector('[data-off-why]')).toBeNull();
  }
  expect(actionResultText({ request_id: 'a', action: 'Scrape', status: 'REJECTED', code: 'LOWLEVEL_UNSUPPORTED', sdk_code: null, mode: null, enabled: null })).toContain('저수준 제어 중에는');   // 서버 답 글은 그대로
  expect(actionResultText({ request_id: 'a', action: 'Sit', status: 'REJECTED', code: 'RUNNER_NOT_CONNECTED', sdk_code: null, mode: null, enabled: null })).toContain('연결되지 않았습니다');
});

// W81 (조정 11/30): 시뮬 · 데모도 실기와 같은 Damp 단추 · 같은 확인 단계 · 같은 요청. 하트 · 인사 「앉은 자세」 한 줄은 시뮬 · 데모만
it.each([['실기', {}], ['시뮬', { sim: true }], ['데모', { sim: true, demo: true }]] as const)('W81 %s: Damp 는 확인 뒤 한 번 confirmed 요청 · 같은 꼴', (_k, p) => {
  act(() => root.render(<ActionTrial robot={{ ...ROBOTS[1], ...p }} allowed />));
  click(button('Damp'));
  expect(mock.action).not.toHaveBeenCalled();
  click([...box.querySelectorAll('button')].find((b) => b.textContent === '위험을 확인했고 실행')!);
  expect(mock.action.mock.calls.map((c) => c.slice(0, 4))).toEqual([['r7', 'Damp', {}, true]]);
});
it.each([['실기', {}], ['시뮬', { sim: true }], ['데모', { sim: true, demo: true }]] as const)('W81 %s: 하트 접수 뒤 「앉은 자세」 한 줄 없음(app-lx 22:10 실기 기록 재생)', (_k, p) => {
  mock.action.mockImplementation((_id, _a, _p, _c, done: (why: string | null, id?: string) => void) => done(null, 'q1'));
  act(() => root.render(<ActionTrial robot={{ ...ROBOTS[1], ...p }} allowed />));
  click(button('Heart'));
  expect(box.querySelector('[data-sim-pose]')).toBeNull(); expect(box.textContent).not.toContain('앉은 자세로 보여');
});
it('W81 시뮬 · 허용 없음 = 실기 글 대신 시뮬 글', () => {
  act(() => root.render(<ActionTrial robot={{ ...ROBOTS[1], sim: true }} allowed={false} />));
  expect(box.textContent).toContain('이 시뮬 로봇을 조종할 권한이 없습니다.');
  expect(box.textContent).not.toContain('실기 조종을 허용하지');
});
it('W81 시뮬 · 데모: 서버 허용 아홉 밖은 회색 · 누르면 까닭만 · 실기는 그대로', () => {
  expect([...SIM_ACTIONS].sort()).toEqual(['Damp', 'Greet', 'Heart', 'Hello', 'RiseSit', 'Sit', 'StandDown', 'StandUp', 'Stretch']);
  for (const p of [{ sim: true, demo: false }, { sim: true, demo: true }]) {
    mock.action.mockReset();
    act(() => root.render(<ActionTrial key={String(p.demo)} robot={{ ...ROBOTS[1], ...p }} allowed />));   // 로봇마다 새 칸(앞 접수 기다림 없음)
    for (const name of ['FrontFlip', 'Dance1', 'Scrape']) expect(button(name).getAttribute('aria-disabled')).toBe('true');
    click(button('Dance1'));
    expect(mock.action).not.toHaveBeenCalled();
    expect(box.querySelector('[data-off-why]')?.textContent).toBe('춤 1: 시뮬에서는 아직 못 하는 동작입니다');
    click(button('FrontFlip'));   // 위험 동작도 확인 창 없이 까닭만
    expect([...box.querySelectorAll('button')].some((b) => b.textContent === '위험을 확인했고 실행')).toBe(false);
    for (const name of ['Sit', 'Heart', 'Damp']) expect(button(name).getAttribute('aria-disabled')).toBeNull();
    click(button('Sit')); expect(mock.action.mock.calls.map((c) => c[1])).toEqual(['Sit']);
  }
  act(() => root.render(<ActionTrial key="real" robot={ROBOTS[1]} allowed />));
  for (const name of ['FrontFlip', 'Dance1', 'Scrape']) expect(button(name).getAttribute('aria-disabled')).toBeNull();
});

// W116 app-lx 01:12: 결과 새 code 넷 · 같은 요청에 같은 글은 한 번
it('W116 PREPARING · ALREADY_LYING · LATCHED · RUNNER_IGNORED_STOPPED 글 · 영어 · 겹침 없음', () => {
  const r = (code: string, status: ActionResult['status'] = 'REJECTED', action: ActionResult['action'] = 'Hello', request_id = 'q1'): ActionResult => ({ request_id, action, status, code, sdk_code: null, mode: null, enabled: null });
  expect(actionResultText(r('PREPARING', 'RUNNING'))).toBe('일어서는 중 · 이어서 악수');
  expect(actionResultText(r('ALREADY_LYING', 'SUCCEEDED', 'StandDown'))).toBe('이미 엎드려 있습니다');
  expect(actionResultText(r('LATCHED'))).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');
  expect(actionResultText(r('RUNNER_IGNORED_STOPPED'))).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');
  expect(en('일어서는 중 · 이어서 악수')).toBe('Standing up · then Shake');
  expect(en('이미 엎드려 있습니다')).toBe('Already lying down');
  expect(en('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.')).toBe('Stop lock is on. Press Start driving to take control.');
  const said: string[] = [], done = vi.fn();
  const H = ({ res, pending }: { res: ActionResult | null; pending: string | null }) => { useActionSay(res, pending, done, (m) => said.push(m)); return null; };
  const go = (res: ActionResult | null, pending: string | null = 'q1') => act(() => root.render(<H res={res} pending={pending} />));
  go(r('PREPARING', 'RUNNING')); go(r('RUNNER_IGNORED_STOPPED', 'RUNNING')); go(r('LATCHED', 'FAILED'));
  expect(said).toEqual(['일어서는 중 · 이어서 악수', '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.']);   // 잠금 글은 한 번
  expect(done).toHaveBeenCalledTimes(1);
  go(r('OTHER', 'SUCCEEDED', 'Hello', 'zz')); expect(said).toHaveLength(2);   // 남의 요청 결과는 말하지 않음
  go(r('SDK_ACCEPTED', 'RUNNING', 'Hello', 'q2'), 'q2'); expect(said).toHaveLength(2);   // 진행 글 없는 RUNNING 은 조용
});

it('W123 새 섬 글 영어(정지 잠금 하나 · 목표점 판 1.3 · 로봇 끊김 · Point-LIO 재시작)', () => {
  expect(ACT_LATCHED).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');
  expect(Object.fromEntries(['정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.', '길 없음', '다른 지도', '위치 모름', '조종권 바뀜', '목표 값 이상 · 멈춤', '로봇 연결 끊김 · 다시 연결 중', '실시간 보기 멈춤 · 원본 녹화는 계속'].map((k) => [k, en(k)]))).toEqual({
    '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.': 'Stop lock is on. Press Start driving to take control.', '길 없음': 'No path', '다른 지도': 'Other map', '위치 모름': 'Position unknown', '조종권 바뀜': 'Control changed',
    '목표 값 이상 · 멈춤': 'Bad goal output · stopped', '로봇 연결 끊김 · 다시 연결 중': 'Robot disconnected · reconnecting', '실시간 보기 멈춤 · 원본 녹화는 계속': 'Live view paused · raw recording continues',
  });
});

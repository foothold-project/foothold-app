// 시안 u15_2 «실제 로봇 시작 전 점검» 창(missionsu6pre Preflight · useRunGate). 모의 실행(u6_6)도 같은 관문을 쓴다.
// 로봇이 다른 실행을 돌리는 중이면 그 실행을 «내 실행»으로 보지 않는다: 실행 단추는 막고 «시작함»이라 하지 않는다. 이 창이 보낸 run_id 가 state.run 에 올 때만 시작했다고 적는다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assignment, RunSnapshot, Scenario } from '../../../contracts/ts';
import { api } from '../api';
import { rt } from '../rt';
import type { Robot, User } from '../fake';
import { Preflight } from '../screens/missionsu6pre';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const R: Robot = { id: 'r1', name: 'K-01', owner: 'u-lee', ownerName: '이OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true };
const ME = { id: 'u-lee', name: '이OO', role: 'OPERATOR' } as unknown as User;
const SC = { id: 'sc1', name: '1층 순찰', version: 3, latest_version: 3, floor_ids: ['f1'], map_version_ids: ['mv1'], waypoints: [{ floor_id: 'f1', map_version_id: 'mv1', x: 0, y: 0, mission_id: 'm1', mission_version: 1, name: null }] } as unknown as Scenario;
const AS = { id: 'as1', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' } as unknown as Assignment;
const run = (status: RunSnapshot['status'], run_id: string): RunSnapshot => ({ run_id, status, step: 1, progress: { done: 0, total: 3 } as RunSnapshot['progress'], wait_reason: null, fail_code: null });

let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS); vi.spyOn(api, 'assignments').mockResolvedValue([AS]); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); rt.disconnect(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount(r: RunSnapshot | null, sim = true, fail?: string, keys = ['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES', 'ROUTE_ZONES'], showMap?: () => void) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    ok: !fail, simulation: false, items: keys.map((key) => ({
      key, name: key, ok: key !== fail, measured: null, threshold: null, message: '점검 결과 ' + key,
    })),
  }), { headers: { 'Content-Type': 'application/json' } })));
  rt.connect(['r1']);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Preflight robot={{ ...R, sim }} scen={SC} sub="15:00 ~ 15:30" user={ME} close={() => {}} showMap={showMap} />); });
  const w = FakeWS.last;
  act(() => { w.open(); w.recv(state('r1', { latched: false, run: r })); w.recv(lease('r1', { id: 'u-lee', name: '이OO' }, 'L-1')); });
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  return w;
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);

describe('u15_2 점검 창 · 내 실행만', () => {
  it('로봇이 다른 실행 중이면 실행 막음 · 까닭 한 줄 · «시작함» 아님 · run 명령 0', async () => {
    const w = await mount(run('MOVING', 'run-other'));
    const go = $('[data-preflight-go]') as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect(go.textContent).toBe('실행');
    expect($('[data-preflight-why]')!.textContent).toContain('이미 임무를 실행 중');
    expect(w.sent.filter((m) => m.t.startsWith('run.'))).toEqual([]);
  });
  it('«실행» = run.start(새 run_id) · 그 run_id 가 state.run 에 와야 «시작함» · 다른 run_id 면 아님', async () => {
    const w = await mount(null);
    expect($('[data-ck="lease"]')!.dataset.ok).toBe('true');
    act(() => { ($('[data-preflight-go]') as HTMLButtonElement).click(); });
    const m = w.of('run.start')[0];
    expect(m).toMatchObject({ robot: 'r1', lease_id: 'L-1', assignment_id: 'as1', scenario_id: 'sc1', scenario_version: 3 });
    expect($('[data-preflight-go]')!.textContent).not.toBe('시작함');
    act(() => { w.recv(state('r1', { latched: false, run: run('MOVING', 'run-other') })); });
    expect($('[data-preflight-go]')!.textContent).not.toBe('시작함');
    act(() => { w.recv(state('r1', { latched: false, run: run('MOVING', m.run_id as string) })); });
    expect($('[data-preflight-go]')!.textContent).toBe('시작함');
    expect($('[data-preflight-why]')!.textContent).toContain('K-01 임무를 시작했습니다');
  });
  it('경로 구역 항목이 없는 이전 서버 답(넷)도 받아 실행할 수 있다 · 모르는 항목이 끼면 결과를 버린다', async () => {
    const w = await mount(null, false, undefined, ['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES']);
    await act(async () => w.recv(state('r1', { latched: false, real_run_ready: true })));
    expect(($('[data-preflight-go]') as HTMLButtonElement).disabled).toBe(false);
    expect($('[data-ck="ROUTE_ZONES"]')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove(); rt.disconnect();
    const v = await mount(null, false, undefined, ['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES', 'SOMETHING']);
    await act(async () => v.recv(state('r1', { latched: false, real_run_ready: true })));
    expect(($('[data-preflight-go]') as HTMLButtonElement).disabled).toBe(true);
    expect($('[data-ck="BATTERY"]')).toBeNull();
  });
  it('경로 구역 실패 행에만 «지도에서 보기» · 누르면 showMap', async () => {
    const shown = vi.fn();
    const w = await mount(null, false, 'ROUTE_ZONES', undefined, shown);
    await act(async () => w.recv(state('r1', { latched: false, real_run_ready: true })));
    const link = $('[data-ck="ROUTE_ZONES"] [data-preflight-map]') as HTMLButtonElement;
    expect(link.textContent).toContain('지도에서 보기');
    expect(box.querySelectorAll('[data-preflight-map]')).toHaveLength(1);
    act(() => link.click());
    expect(shown).toHaveBeenCalledTimes(1);
  });
  it.each(['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES', 'ROUTE_ZONES'])('SF-12 %s 실패가 표시되고 실행을 막는다', async (key) => {
    const w = await mount(null, false, key);
    await act(async () => w.recv(state('r1', { latched: false, real_run_ready: true })));
    const go = $('[data-preflight-go]') as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect($('[data-ck="' + key + '"]')?.textContent).toContain('점검 결과 ' + key);
    act(() => go.click());
    expect(w.of('run.start')).toHaveLength(0);
  });

  it('실기 처음부터 실행은 같은 점검을 거치고 선택만 서버로 보낸다', async () => {
    const w = await mount(null, false);
    const fromBeginning = () => [...box.querySelectorAll('button')].find((button) => button.textContent === '처음부터 실행');
    expect(fromBeginning()).toBeUndefined();
    await act(async () => w.recv(state('r1', { latched: false, real_run_ready: true })));
    expect(fromBeginning()?.disabled).toBe(false);
    act(() => fromBeginning()?.click());
    expect(w.of('run.start')).toHaveLength(1);
    expect(w.of('run.start')[0]).toMatchObject({ assignment_id: 'as1', start_from_beginning: true });
    expect(w.of('run.start')[0]).not.toHaveProperty('start_from');
  });

  it('실기 준비를 광고한 뒤 실행 · 전달 응답과 로봇 수락을 따로 표시', async () => {
    const w = await mount(null, false);
    const go = $('[data-preflight-go]') as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await act(async () => w.recv(state('r1', { latched: false, real_run_ready: true })));
    expect(go.disabled).toBe(false);
    act(() => go.click());
    const m = w.of('run.start')[0];
    act(() => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      w.recv(state('r1', { latched: false, real_run_ready: true, run: run('PREPARING', m.run_id as string) }));
    });
    expect($('[data-preflight-why]')!.textContent).toContain('로봇의 실행 응답을 기다리는 중');
    expect(go.textContent).not.toBe('시작함');
    act(() => w.recv(state('r1', { latched: false, real_run_ready: true, run: run('MOVING', m.run_id as string),
      run_result: { request_id: m.id as string, run_id: m.run_id as string, op: 'start', status: 'SUCCEEDED', code: 'OK' } })));
    expect(go.textContent).toBe('시작함');
  });
});

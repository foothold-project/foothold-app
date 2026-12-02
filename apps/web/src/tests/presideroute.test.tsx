// 경로 구역(12/03 · fix/run-zones-1203 서버): 일정 칸 시작 전 점검(PreSide)에 서버 실행 전 점검의 ROUTE_ZONES 한 줄.
// 실패면 한 줄 글과 「지도에서 보기」, 통과면 글만, 서버가 그 항목을 주지 않으면(시뮬 · 이전 서버) 줄 없음.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Assignment, Scenario, ScheduleSlot } from '../../../contracts/ts';
import { api, type RunPrecheck } from '../api';
import type { Robot, User } from '../fake';
import { rt } from '../rt';
import { PreSide } from '../screens/missionsu6b4';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const R: Robot = { id: 'r1', name: 'Go2 X', owner: 'u-lee', ownerName: '이OO', battery: 80, online: true, seenAt: '14:05:20', status: 'IDLE', sim: false };
const ME = { id: 'u-lee', name: '이OO', role: 'OPERATOR' } as unknown as User;
const SC = { id: 'sc1', name: '1층 순찰', version: 3, latest_version: 3, floor_ids: ['f1'], map_version_ids: ['mv1'], waypoints: [{ floor_id: 'f1', map_version_id: 'mv1', x: 0, y: 0, mission_id: 'm1', mission_version: 1, name: null }] } as unknown as Scenario;
const AS = { id: 'as1', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' } as unknown as Assignment;
const SLOT = { id: 'sl1', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, start: '2026-12-02T05:00:00Z', end: '2026-12-02T05:30:00Z', kind: 'MISSION', gait: 'start' } as unknown as ScheduleSlot;
const BASE = ['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES'].map((key) => ({ key, name: key, ok: true, message: '' }));
const res = (route?: { ok: boolean; message: string }): RunPrecheck => ({ ok: !!route?.ok, simulation: false, items: [...BASE, ...(route ? [{ key: 'ROUTE_ZONES', name: '경로 구역', ...route }] : [])] });

let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS); vi.spyOn(api, 'assignments').mockResolvedValue([AS]); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); rt.disconnect(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount(answer: RunPrecheck, showMap?: () => void) {
  const pre = vi.spyOn(api, 'precheck').mockResolvedValue(answer);
  rt.connect(['r1']);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<PreSide robot={R} scen={SC} slot={SLOT} user={ME} close={() => {}} showMap={showMap} />); });
  const w = FakeWS.last;
  act(() => { w.open(); w.recv(state('r1', { latched: false, run: null })); w.recv(lease('r1', { id: 'u-lee', name: '이OO' }, 'L-1')); });
  await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
  return pre;
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);

describe('시작 전 점검 · 경로 구역 줄', () => {
  it('금지 구역을 지나면 실패 한 줄 · 「지도에서 보기」 누르면 showMap', async () => {
    const show = vi.fn();
    const pre = await mount(res({ ok: false, message: '금지 구역 2 를 지나갑니다 · 지점 1 → 지점 2' }), show);
    expect(pre).toHaveBeenCalledWith('as1', undefined);
    const row = $('[data-ck="route"]')!;
    expect(row.dataset.ok).toBe('false');
    expect(row.querySelector('em')!.textContent).toBe('금지 구역 2 를 지나갑니다 · 지점 1 → 지점 2');
    act(() => { $('[data-preflight-map]')!.click(); });
    expect(show).toHaveBeenCalledTimes(1);
  });
  it('통과면 글만 (지도에서 보기 없음)', async () => {
    await mount(res({ ok: true, message: '경로에 접근 금지 · 감속 구역이 없습니다.' }), () => {});
    expect($('[data-ck="route"]')!.dataset.ok).toBe('true');
    expect($('[data-preflight-map]')).toBeNull();
  });
  it('서버가 경로 구역 항목을 주지 않으면 (시뮬 · 이전 서버) 줄 없음', async () => {
    await mount(res());
    expect($('[data-ck="route"]')).toBeNull();
    expect($('[data-ck="state"]')).toBeTruthy();
  });
});

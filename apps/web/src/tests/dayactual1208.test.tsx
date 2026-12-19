// 팀장 12/08 02:41 「만든다」: 기록 탭 하루 예행 보고서의 「실제」 · 「예행 | 실제」. 같은 날 · 같은 층 실제 실행(GET /runs/day-report)을
// 예행과 같은 양식(네 칸 · 임무별 표)으로, 완료 · 실패 · 취소와 까닭 상위를 임무별로, 두 보고서를 임무별로 나란히(횟수 · 시간 차이)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunDayItem, RunDayReport } from '../../../contracts/ts';
import { api } from '../api';
import { RehearsalPanel } from '../screens/missionreport';
import { actualRows, actualTotals, bothRows, failTop, opsWindow, type MissionReport } from '../screens/rehearsereport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const mount = async (el: JSX.Element) => { box = document.createElement('div'); document.body.append(box); await act(async () => { root = createRoot(box); root.render(el); }); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

const run = (i: number, o: Partial<RunDayItem>): RunDayItem => ({ id: `run${i}`, robot_id: 'r2', robot_name: 'K-02', scenario_id: 'sa', scenario_name: 'F-A 교대 순찰', status: 'COMPLETED', simulation: true,
  started_at: '2026-12-06T23:00:00Z', ended_at: '2026-12-06T23:40:00Z', end_battery_pct: 70, walk_m: 900, fail_code: null, path_samples: 100, ...o });
const day = (runs: RunDayItem[], measured = true): RunDayReport => ({ floor_id: 'f1', from_at: '2026-12-06T22:00:00Z', to_at: '2026-12-07T22:00:00Z', runs, trail_runs: measured ? runs.length : 0,
  near_m: 2, dock_m: 6, dock_s: 60, overlap: measured ? { count: 3, items: [{ at: '2026-12-06T23:10:00Z', robots: ['K-02', 'K-03'], text: 'K-02 · K-03 마주침 · 간격 1.2 m', x: 0, y: 0 }] } : null,
  dock: measured ? { count: 0, items: [] } : null });
const RUNS = [
  run(1, {}), run(2, { robot_name: 'K-03', ended_at: '2026-12-06T23:50:00Z', end_battery_pct: 31 }),
  run(3, { status: 'FAILED', fail_code: 'NAV_TIMEOUT', ended_at: '2026-12-06T23:30:00Z', walk_m: 200 }),
  run(4, { status: 'CANCELED', fail_code: 'PAUSE_TIMEOUT' }), run(5, { status: 'FAILED', fail_code: 'NAV_TIMEOUT' }),
  run(6, { status: 'MOVING', ended_at: null, end_battery_pct: null }),
  run(7, { scenario_id: 'sb', scenario_name: 'F-B 탱크 마당 1', started_at: '2026-12-07T01:00:00Z', ended_at: '2026-12-07T01:20:00Z' }),
];
const plan: MissionReport = { format: 'fh.mission-report/1', kind: 'REHEARSAL', id: 'reh1', made_at: '2026-12-06T22:30:00Z', scope: { day: '2026-12-07', floor_id: 'f1', slot_ids: [], run_ids: [] },
  basis: { speed: 60, source: 'WEB_KINEMATIC', note: '' },
  checks: [{ key: 'OVERLAP', count: 10, items: [] }, { key: 'DOCK_CROWD', count: 2, items: [] }, { key: 'LOW_BATTERY', count: 0, items: [] }],
  runs: [...Array(8)].map((_, i) => ({ slot_id: `s${i}`, run_id: null, scenario_id: i < 5 ? 'sa' : 'sc', robot_id: 'r2', start: '2026-12-06T23:00:00Z', end: '2026-12-06T23:35:00Z', minutes: 35, end_battery_pct: 52, walk_m: 800, points: [], tasks: [] })) };

describe('하루 실제 계산', () => {
  it('운영일 07:00 ~ 다음 날 07:00', () => {
    const [a, b] = opsWindow('2026-12-07');
    // 브라우저 시간대가 아니라 Asia/Seoul 07:00 (Codex 검증 1: UTC 단말에서 9 시간 밀림)
    expect(a).toBe('2026-12-06T22:00:00.000Z');
    expect(Date.parse(b) - Date.parse(a)).toBe(864e5);
  });
  it('임무마다 완료 · 실패 · 취소 · 끝 모름 · 한 번 평균 · 가장 낮은 끝 배터리 · 까닭 많은 순', () => {
    const rows = actualRows(day(RUNS)), a = rows[0];
    expect(rows.map((r) => r.scenario_id)).toEqual(['sa', 'sb']);
    expect([a.count, a.done, a.failed, a.canceled, a.open]).toEqual([6, 2, 2, 1, 1]);
    expect(a.minutes).toBe(45);   // 완료한 둘: 40 · 50 (실패 · 취소로 일찍 끝난 것은 빼고 예행 한 번과 맞댐)
    expect(a.walk_m).toBe(900);   // 길이 = 완료한 실행 평균
    expect(a.low_battery).toBe(31);
    expect(a.robots.sort()).toEqual(['K-02', 'K-03']);
    expect(a.why).toEqual([['NAV_TIMEOUT', 2], ['PAUSE_TIMEOUT', 1]]);
    expect(failTop(RUNS)[0]).toEqual(['NAV_TIMEOUT', 2]);
    const t = actualTotals(day(RUNS));
    expect(t.runs).toBe(7);
    expect(t.low).toBe(31);
    expect(t.lowN).toBe(1);
  });
  it('예행 | 실제 는 같은 임무끼리 · 한쪽에만 있는 임무도 한 줄', () => {
    const rows = bothRows(plan, actualRows(day(RUNS)));
    expect(rows.map((r) => [r.scenario_id, r.plan?.count ?? null, r.real?.count ?? null])).toEqual([['sa', 5, 6], ['sc', 3, null], ['sb', null, 1]]);
  });
});

describe('기록 탭 하루 예행 보고서 탭', () => {
  const draw = () => <RehearsalPanel rep={plan} busy={false} scens={{ sa: 'F-A 교대 순찰', sb: 'F-B 탱크 마당 1', sc: 'F-C 서편 순찰' }} robotOf={() => 'K-02'} toMissions={() => {}} />;
  it('실제 · 예행 | 실제 탭이 열리고 처음 고를 때 한 번만 서버에 묻는다', async () => {
    const got = vi.spyOn(api, 'runDay').mockResolvedValue(day(RUNS));
    await mount(draw());
    expect(got).not.toHaveBeenCalled();
    const btn = (m: string) => box.querySelector<HTMLButtonElement>(`[data-rep-mode="${m}"]`)!;
    expect(btn('real').disabled).toBe(false);
    await act(async () => { btn('real').click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(got).toHaveBeenCalledTimes(1);
    expect(got.mock.calls[0][0]).toBe('f1');
    expect(box.querySelector('.mrep-ttl')!.textContent).toBe('실제 보고서 · 12월 7일 하루');
    expect(box.querySelector('[data-rep-kp="runs"]')!.textContent).toContain('7 번');
    expect(box.querySelector('[data-rep-kp="overlap"]')!.textContent).toContain('3 곳');
    const sa = box.querySelector('[data-rep-actual="sa"]')!;
    expect(sa.querySelector('[data-rep-ends]')!.textContent).toBe('2 · 2 · 1 · 끝 모름 1');
    expect(sa.textContent).toContain('목표까지 가는 시간 초과 2 · 일시 정지 시간 초과 1');
    await act(async () => { btn('both').click(); });
    expect(got).toHaveBeenCalledTimes(1);
    const both = box.querySelector('[data-rep-both="sa"]')!;
    expect(both.querySelector('[data-rep-dcount]')!.textContent).toBe('+1 번');
    expect(both.querySelector('[data-rep-dmin]')!.textContent).toBe('+10 분');
    expect(box.querySelector('[data-rep-both="sc"]')!.textContent).toContain('실제 출동 없음');
    expect(box.querySelector('[data-rep-kp="runs"]')!.textContent).toContain('8 → 7 번');
    await act(async () => { btn('plan').click(); });
    await act(async () => { btn('real').click(); });
    expect(got).toHaveBeenCalledTimes(1);
  });
  it('자취가 없으면 겹침 · 입구 몰림 칸은 「실제에서 재지 않음」', async () => {
    vi.spyOn(api, 'runDay').mockResolvedValue(day(RUNS, false));
    await mount(draw());
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-rep-mode="real"]')!.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(box.querySelector('[data-rep-kp="overlap"]')!.textContent).toContain('실제에서 재지 않음');
    expect(box.querySelector('[data-rep-kp="dock"]')!.textContent).toContain('실제에서 재지 않음');
  });
  it('층이 없는 예행은 실제 탭을 잠그고 까닭을 단다', async () => {
    const got = vi.spyOn(api, 'runDay');
    await mount(<RehearsalPanel rep={{ ...plan, scope: { ...plan.scope, floor_id: null } }} busy={false} scens={{}} robotOf={() => 'K-02'} toMissions={() => {}} />);
    const b = box.querySelector<HTMLButtonElement>('[data-rep-mode="real"]')!;
    expect(b.disabled).toBe(true);
    expect(b.title).toContain('층이 적혀 있지 않아');
    expect(got).not.toHaveBeenCalled();
  });
});

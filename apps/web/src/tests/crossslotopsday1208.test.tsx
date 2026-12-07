// Codex 검증 5 (12/08 05:37): 서울 06:59 ~ 07:14 확정 칸이 12/07 예행과 12/08 예행 양쪽에 들어가고, 실제는 시작한 12/07 에만 잡혀
// 12/08 「예행 | 실제」 에 「−1 번 · 실제 출동 없음」 이 떴다. 예행 쪽 하루 비교 집계도 실제(서버 GET /runs/day-report 의 started_at ∈ [from, to))와
// 같은 규칙 = 그 운영일 안에 시작한 출동만 센다. UTC · 서울 · 뉴욕 단말에서 기록 탭 「예행 | 실제」 를 끝까지 눌러 본다
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { RunDayItem } from '../../../contracts/ts';
import { api } from '../api';
import { RehearsalPanel } from '../screens/missionreport';
import { actualRows, bothRows, opsRuns, type MissionReport, type ReportRun } from '../screens/rehearsereport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const TZ0 = process.env.TZ;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
afterAll(() => { process.env.TZ = TZ0; });

const prun = (slot: string, scen: string, start: string, end: string): ReportRun => ({ slot_id: slot, run_id: null, scenario_id: scen, robot_id: 'r1', start, end, minutes: (Date.parse(end) - Date.parse(start)) / 60000,
  end_battery_pct: 60, walk_m: 300, points: [], tasks: [] });
const plan = (day: string, runs: ReportRun[]): MissionReport => ({ format: 'fh.mission-report/1', kind: 'REHEARSAL', id: `reh-${day}`, made_at: '2026-12-07T21:30:00Z',
  scope: { day, floor_id: 'f1', slot_ids: runs.map((x) => x.slot_id!), run_ids: [] }, basis: { speed: 60, source: 'WEB_KINEMATIC', note: '' },
  checks: [{ key: 'OVERLAP', count: 0, items: [] }, { key: 'DOCK_CROWD', count: 0, items: [] }], runs });
// 경계를 걸친 칸: 12/07 21:59 ~ 22:14 UTC = 서울 12/08 06:59 ~ 07:14 · 정각 칸: 서울 12/08 07:00 · 다음 날 06:59 칸: 서울 12/09 06:59
const CROSS = prun('cross', 'sx', '2026-12-07T21:59:00Z', '2026-12-07T22:14:00Z');
const AT7 = prun('at7', 'sy', '2026-12-07T22:00:00Z', '2026-12-07T22:15:00Z');
const LAST = prun('last', 'sz', '2026-12-08T21:59:00Z', '2026-12-08T22:14:00Z');
const P07 = plan('2026-12-07', [CROSS]), P08 = plan('2026-12-08', [CROSS, AT7, LAST]);   // 12/08 예행의 일정에도 경계 칸이 다시 들어감(모의 지도에는 진행 중으로 보임)
const real = (p: ReportRun, id: string): RunDayItem => ({ id, robot_id: 'r1', robot_name: 'K-01', scenario_id: p.scenario_id, scenario_name: p.scenario_id, status: 'COMPLETED', simulation: true,
  started_at: p.start, ended_at: p.end, end_battery_pct: 58, walk_m: 300, fail_code: null, path_samples: 10 });
const RUNS = [real(CROSS, 'run-cross'), real(AT7, 'run-at7'), real(LAST, 'run-last')];
/** 서버와 같은 [from, to) 시작 기준으로 고름 */
const server = () => vi.spyOn(api, 'runDay').mockImplementation(async (floor, from, to) => ({ floor_id: floor, from_at: from, to_at: to,
  runs: RUNS.filter((x) => Date.parse(x.started_at) >= Date.parse(from) && Date.parse(x.started_at) < Date.parse(to)), trail_runs: 0, near_m: 2, dock_m: 6, dock_s: 60, overlap: null, dock: null }) as never);
const open = async (rep: MissionReport) => {
  box = document.createElement('div'); document.body.append(box);
  await act(async () => { root = createRoot(box); root.render(<RehearsalPanel rep={rep} busy={false} scens={{ sx: 'K 경계 순찰', sy: 'K 정각 순찰', sz: 'K 끝 순찰' }} robotOf={() => 'K-01'} toMissions={() => {}} />); });
  await act(async () => { box.querySelector<HTMLButtonElement>('[data-rep-mode="both"]')!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const row = (s: string) => box.querySelector(`[data-rep-both="${s}"]`);

describe.each(['UTC', 'Asia/Seoul', 'America/New_York'])('%s 단말', (tz) => {
  it('경계를 걸친 칸은 시작한 운영일 하나에만 예행 출동으로 셈 (실제와 같은 시작 기준)', () => {
    process.env.TZ = tz;
    expect(opsRuns(P07).map((x) => x.slot_id)).toEqual(['cross']);
    expect(opsRuns(P08).map((x) => x.slot_id)).toEqual(['at7', 'last']);   // 07:00 정각 포함 · 다음 날 06:59 포함 · 전날 06:59 시작 빠짐
    const rows = bothRows(P08, actualRows({ runs: RUNS.slice(1) }));
    expect(rows.map((r) => [r.scenario_id, r.plan?.count ?? null, r.real?.count ?? null])).toEqual([['sy', 1, 1], ['sz', 1, 1]]);
  });
  it('12/07 예행 | 실제: 경계 칸 예행 1 · 실제 1 · 같음', async () => {
    process.env.TZ = tz;
    const got = server();
    await open(P07);
    expect(got.mock.calls[0].slice(1, 3)).toEqual(['2026-12-06T22:00:00.000Z', '2026-12-07T22:00:00.000Z']);
    expect(row('sx')!.querySelector('[data-rep-dcount]')!.textContent).toBe('같음');
    expect(box.querySelector('[data-rep-kp="runs"]')!.textContent).toContain('1 → 1 번');
  });
  it('12/08 예행 | 실제: 경계 칸은 −1 번 · 실제 출동 없음 으로 나오지 않음', async () => {
    process.env.TZ = tz;
    const got = server();
    await open(P08);
    expect(got.mock.calls[0].slice(1, 3)).toEqual(['2026-12-07T22:00:00.000Z', '2026-12-08T22:00:00.000Z']);
    expect(row('sx')).toBeNull();
    expect(box.textContent).not.toContain('−1 번');
    expect(box.textContent).not.toContain('실제 출동 없음');
    expect(row('sy')!.querySelector('[data-rep-dcount]')!.textContent).toBe('같음');
    expect(row('sz')!.querySelector('[data-rep-dcount]')!.textContent).toBe('같음');
    expect(box.querySelector('[data-rep-kp="runs"]')!.textContent).toContain('2 → 2 번');
    // 「예행」 보기는 모의 실행 그대로(07:00 뒤 진행 중인 칸도 남음)
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-rep-mode="plan"]')!.click(); });
    expect(box.querySelector('[data-report-panel="rehearsal"]')).not.toBeNull();
  });
});

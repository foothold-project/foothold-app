// 팀장 12/05 19:46 · 기록 탭 보고서: 가장 최근 하나만 보이던 것을 목록 → 하나 고름으로.
// 임무 보고서 목록 = 실제 실행(RUN_STARTED)마다 한 줄 · 쪽 넘김 · 고르면 (run_id, robot_id) 로 상세. 예행 보고서 목록 = 저장된 하루 모의 실행마다 한 줄 · 고르면 그 하루
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { api } from '../api';
import { RehearsalList, RunList, REPORT_ROWS } from '../screens/historyu8';
import type { HistoryCtx, Names } from '../screens/history';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); localStorage.clear(); });
const mount = async (el: JSX.Element) => { box = document.createElement('div'); document.body.append(box); await act(async () => { root = createRoot(box); root.render(el); }); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const c = { robots: [{ id: 'r2', name: 'K-02' }], go: vi.fn(), cancel: undefined } as unknown as HistoryCtx;
const n = { robot: (e: Ev) => (e.robot_id === 'r2' ? 'K-02' : '') } as unknown as Names;
const ev = (i: number) => ({ id: `e${i}`, at: '2026-12-05T08:27:00Z', code: 'RUN_STARTED', category: 'RUN', severity: 'INFO', message: 'm', run_id: `run${i}`, robot_id: 'r2' }) as unknown as Ev;

describe('임무 보고서 목록', () => {
  it('실행마다 한 줄 · 임무 이름은 실행 기록에서 · 전체 수로 쪽 · 고르면 실행과 로봇을 넘김', async () => {
    const events = vi.spyOn(api, 'events').mockResolvedValue({ items: [ev(1), ev(2)], next_cursor: null, total: REPORT_ROWS * 2 + 1 } as never);
    vi.spyOn(api, 'runHistory').mockImplementation(async (id: string) => ({ id, scenario_name: 'F-A 교대 순찰', status: 'COMPLETED', started_at: '2026-12-05T08:27:00Z', ended_at: '2026-12-05T09:07:00Z' }) as never);
    const open = vi.fn();
    await mount(<RunList c={c} n={n} pg={0} setPg={() => {}} open={open} />);
    expect(String(events.mock.calls[0][0])).toContain('code=RUN_STARTED');
    const rows = box.querySelectorAll<HTMLElement>('[data-run-item]');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('F-A 교대 순찰');
    expect(rows[0].textContent).toContain('K-02');
    expect(box.querySelector('[data-page]')!.textContent).toBe('1 / 3');
    act(() => rows[1].click());
    expect(open).toHaveBeenCalledWith('run2', 'r2');
  });
});

describe('예행 보고서 목록', () => {
  it('저장된 하루 모의 실행이 여럿이면 모두 한 줄씩 · 고르면 그 하루의 임무별 예행', async () => {
    const rep = (id: string, day: string, made: string) => ({ format: 'fh.mission-report/1', kind: 'REHEARSAL', id, made_at: made, scope: { day, floor_id: null, slot_ids: [], run_ids: [] },
      basis: { speed: 60, source: 'WEB_KINEMATIC', note: '' }, checks: [],
      runs: [{ slot_id: 's', run_id: null, scenario_id: 'sa', robot_id: 'r2', start: `${day}T01:00:00Z`, end: `${day}T01:40:00Z`, minutes: 40, end_battery_pct: 70, walk_m: 900, points: [], tasks: [] }] });
    vi.spyOn(api, 'missionReports').mockResolvedValue({ items: [{ body: rep('a', '2026-12-03', '2026-12-03T12:00:00Z') }, { body: rep('b', '2026-12-05', '2026-12-05T10:58:00Z') }] } as never);
    vi.spyOn(api, 'allPlans').mockResolvedValue([{ id: 'sa', name: 'F-A 교대 순찰' }] as never);
    let sel: string | null = null;
    const draw = () => <RehearsalList c={c} sel={sel} open={(id) => { sel = id; }} pg={0} setPg={() => {}} robotOf={() => 'K-02'} />;
    await mount(draw());
    const rows = box.querySelectorAll<HTMLElement>('[data-reh-item]');
    expect([...rows].map((r) => r.dataset.rehItem)).toEqual(['b', 'a']);   // 최근 것 먼저
    expect(rows[0].textContent).toContain('F-A');
    act(() => rows[0].click());
    expect(sel).toBe('b');
    await act(async () => { root!.render(draw()); });
    expect(box.querySelector('.mrep-ttl')!.textContent).toBe('예행 보고서 · 12월 5일 하루');
  });
});

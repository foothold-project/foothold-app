// r1 예행 보고서 창(임무 탭 하루 모의 실행 끝): 네 수치 · 임무 표 · 「기록 탭에서 보기」 = 기록 탭으로 가며 이 예행 id 를 넘김(기록 탭이 한 번 읽고 지움)
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { REPORT_FORMAT, type MissionReport } from '../screens/rehearsereport';
import { RehearsalWin, openInHistory, takeOpen } from '../screens/missionreport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); location.hash = ''; });
const R: MissionReport = { format: REPORT_FORMAT, kind: 'REHEARSAL', id: 'reh-1', made_at: '2026-12-02T06:31:00Z', scope: { day: '2026-12-02', floor_id: 'f1', slot_ids: ['s1', 'draft'], run_ids: [] },
  basis: { speed: 60, source: 'WEB_KINEMATIC', note: '' },
  runs: [{ slot_id: 's1', run_id: null, scenario_id: 'A', robot_id: 'K2', start: '2026-12-02T06:50:00', end: '2026-12-02T07:23:00', minutes: 33, end_battery_pct: 80, walk_m: 1181, points: [], tasks: [] },
    { slot_id: 'draft', run_id: null, scenario_id: 'B', robot_id: 'K3', start: '2026-12-02T08:00:00', end: '2026-12-02T08:24:00', minutes: 24, end_battery_pct: 30, walk_m: 782, points: [], tasks: [] }],
  checks: [{ key: 'OVERLAP', count: 0, items: [] }, { key: 'DOCK_CROWD', count: 1, items: [{ t: '2026-12-02T06:50:00Z', robots: ['K2', 'K3'], text: 'K-02 · K-03 1 분 안 같은 입구' }] },
    { key: 'LOW_BATTERY', count: 1, items: [] }, { key: 'LATE', count: null, items: [] }, { key: 'PHYSICS', count: null, items: [] }] };

describe('r1 예행 보고서 창', () => {
  it('제목 · 부제 · 네 수치 · 임무 줄 · 기록 탭에서 보기', () => {
    box = document.body.appendChild(document.createElement('div'));
    let closed = 0, went = '';
    act(() => { root = createRoot(box); root.render(<RehearsalWin report={R} mapName="1층 마당과 배관" draft={1} saved="local" scen={(id) => (id === 'A' ? 'F-A 교대 순찰 · 공정 C · D' : 'F-F 가스 측정 · 서편 탱크 마당 2')}
      robot={(id) => ({ K2: 'K-02', K3: 'K-03' } as Record<string, string>)[id]} close={() => closed++} toHistory={() => { went = R.id; }} />); });
    const w = box.querySelector('[role="dialog"]')!;
    expect(w.querySelector('h2')!.textContent).toBe('예행 보고서 · 1층 마당과 배관 · 12월 2일 하루');
    expect(w.textContent).toContain('로봇 2 대 · 출동 2 번 (넣으려는 임무 1 건 포함) · 06:50 ~ 08:24');
    expect(box.querySelector('[data-rep-kp="runs"]')!.textContent).toBe('출동 · 걸린 시간 합2 번0.9 시간');
    // 빈 칸에 「없음」 글 금지(팀장 규칙): 겹침 0 이면 「0 곳」 숫자만
    expect(box.querySelector('[data-rep-kp="overlap"] b')!.textContent).toBe('0 곳');
    expect(box.querySelector('[data-rep-kp="overlap"] small')).toBeNull();
    expect(box.querySelector('[data-rep-kp="dock"]')!.textContent).toContain('K-02 · K-03 1 분 안 같은 입구');
    expect(box.querySelector('[data-rep-kp="battery"]')!.textContent).toContain('30 %');
    expect([...w.querySelectorAll('tbody tr')].map((tr) => tr.children[0].textContent)).toEqual(['F-A교대 순찰', 'F-F가스 측정']);
    expect(box.querySelector('[data-report-where]')!.textContent).toContain('이 브라우저에만');
    act(() => { (box.querySelector('[data-report-history]') as HTMLButtonElement).click(); });
    expect(went).toBe('reh-1');
    act(() => { (box.querySelector('[data-report-close]') as HTMLButtonElement).click(); });
    expect(closed).toBe(1);
  });
  it('openInHistory: 기록 탭으로 가며 id 를 넘기고, takeOpen 은 한 번만 돌려줌', () => {
    openInHistory('reh-9');
    expect(location.hash).toBe('#/history');
    expect(takeOpen()).toBe('reh-9');
    expect(takeOpen()).toBeNull();
  });
});

// Codex 재검증 02:34 56: 영어 화면 예행 보고서 창(임무 탭 하루 모의 실행 끝) · 「12Mon 4일 하루」 처럼 글 조각이 나뉘어 반만 바뀌던 것 · 한글이 남지 않음(임무 이름 · 지도 이름 = translate="no" 빼고)
import { afterEach, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { REPORT_FORMAT, type MissionReport } from '../screens/rehearsereport';
import { RehearsalWin } from '../screens/missionreport';
import { setLang, syncLang } from '../lang';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const R: MissionReport = { format: REPORT_FORMAT, kind: 'REHEARSAL', id: 'reh-1', made_at: '2026-12-02T06:31:00Z', scope: { day: '2026-12-04', floor_id: 'f1', slot_ids: ['s1', 'draft'], run_ids: [] },
  basis: { speed: 60, source: 'WEB_KINEMATIC', note: '' },
  runs: [{ slot_id: 's1', run_id: null, scenario_id: 'A', robot_id: 'K2', start: '2026-12-02T06:50:00', end: '2026-12-03T05:23:00', minutes: 33, end_battery_pct: 80, walk_m: 1181, points: [], tasks: [] },
    { slot_id: 'draft', run_id: null, scenario_id: 'B', robot_id: 'K3', start: '2026-12-02T08:00:00', end: null as never, minutes: null as never, end_battery_pct: null as never, walk_m: null as never, points: [], tasks: [] }],
  checks: [{ key: 'OVERLAP', count: 2, items: [{ t: '2026-12-02T06:50:00Z', robots: ['K2', 'K3'], text: 'K-03 · K-12 엇갈림 · 간격 1.6 m' }] }, { key: 'DOCK_CROWD', count: 1, items: [{ t: '2026-12-02T06:50:00Z', robots: ['K2', 'K3'], text: 'K-02 · K-03 1 분 안 같은 입구' }] },
    { key: 'LOW_BATTERY', count: 1, items: [] }, { key: 'LATE', count: null, items: [] }, { key: 'PHYSICS', count: null, items: [] }] };
afterEach(() => { act(() => root?.unmount()); setLang('ko'); });
it('예행 보고서 창 영어: 제목 날짜 · 부제 · 네 수치 · 표 머리 · 아래 두 칸에 앱 한글 없음', async () => {
  const box = document.body.appendChild(document.createElement('div')); const stop = syncLang(box);
  act(() => { root = createRoot(box); root.render(<RehearsalWin report={R} mapName="1층 마당과 배관" draft={1} saved="local" scen={(id) => (id === 'A' ? 'F-A 교대 순찰 · 공정 C · D' : 'F-F 가스 측정')} robot={(id) => id} close={() => {}} toHistory={() => {}} />); });
  act(() => setLang('en')); await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
  const out: string[] = [], w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (/[가-힣]/.test(n.nodeValue!) && !n.parentElement!.closest('[translate="no"]')) out.push(JSON.stringify(n.nodeValue));
  box.querySelectorAll('[aria-label],[title]').forEach((e) => { for (const a of ['aria-label', 'title']) { const v = e.getAttribute(a); if (v && /[가-힣]/.test(v)) out.push('@' + v); } });
  expect(out).toEqual([]);
  const dlg = box.querySelector('[role="dialog"]')!;
  expect(dlg.querySelector('h2')!.textContent).toBe('Rehearsal report · 1층 마당과 배관 · 12/4 day');
  expect(dlg.textContent).toContain("Today's day simulation · 2 robots · 2 runs (incl. 1 to add) · 06:50 ~ next day 05:23 · same format as the real mission report");
  expect(dlg.textContent).toContain('K-02 · K-03 same entrance within 1 min');
  act(() => setLang('ko')); await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
  expect(dlg.querySelector('h2')!.textContent).toBe('예행 보고서 · 1층 마당과 배관 · 12월 4일 하루');
  stop();
});

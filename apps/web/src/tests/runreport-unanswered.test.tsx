import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RunReport } from '../screens/runreport';
import { RunReportU15 } from '../screens/missionreport';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([RunReport, RunReportU15])('shows unanswered confirmation, completed step and real failure separately', async (View) => {
  const at = '2026-12-03T00:00:00Z';
  const response = {
    items: [
      { code: 'RUN_WAYPOINT_ARRIVED', at, severity: 'INFO', data: { idx: 0, mission_name: '순찰' } },
      { code: 'RUN_WAYPOINT_RECORDED', at, severity: 'INFO', data: { idx: 0, results: { mode: 'EXECUTED', steps: [
        { step_idx: 0, action: 'OPERATOR_CONFIRM', status: 'FAILED', failure_code: 'CONFIRM_UNANSWERED',
          failure_reason: '운영자 확인 없음 (2분 안에 응답 없음)' },
        { step_idx: 1, action: 'WAIT', status: 'SUCCEEDED' },
        { step_idx: 2, action: 'PHOTO', status: 'FAILED', failure_code: 'CAPTURE_TIMEOUT', failure_reason: '사진 시간 초과' },
      ] } } },
      { code: 'RUN_CONFIRMATION_UNANSWERED', severity: 'WARN', at, data: {}, message: '운영자 확인 없음' },
    ],
    next_cursor: null,
  };
  vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url.includes('/events') ? response : /schedule|mission-reports/.test(url) ? { slots: [], items: [], next_cursor: null } : {
    id: 'run', scenario_name: '순찰', floor_name: '시험 층', status: 'FAILED', started_at: at, ended_at: at,
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => {
      root.render(<View id="run" close={() => {}} />);
      for (let i = 0; i < 30; i++) await Promise.resolve();
    });
    const cell = box.querySelector('tbody tr td:last-child')?.textContent ?? '';
    console.info('rendered waypoint result:', cell);
    expect(cell).toContain('운영자 확인 없음');
    expect(cell).toContain('사진 시간 초과');
    expect(cell).not.toContain('2 개 실패');
  } finally {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

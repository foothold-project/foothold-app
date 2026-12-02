// 기록 탭 쌓인 보고서 고르기(proto u15_3 · 팀장 12/02 16:38 「예행 보고서로 데이터를 쌓고 실제와 같은 양식으로 비교」). 답을 아는 입력으로:
//  1 기간(from · to)을 서버에 보내고 종류마다 읽음 · 기간 밖(기간을 모르는 옛 서버) 은 화면이 다시 거름 · 이 브라우저 것과 id 로 합침 · 가리키는 때가 늦은 것부터
//  2 서버를 못 읽으면 이 브라우저 것만
//  3 실제 보고서: 날은 이 브라우저 날(UTC 날짜 아님) · 실행 기록의 임무 이름을 함께 남김
//  4 고르기 칸 글: 예행 = 날 · 출동 수 · 저장 시각, 실제 = 날 시각 · 로봇 · 임무 · 분 · 늦음 · 못 마친 지점
import { beforeEach, describe, expect, it } from 'vitest';
import { REPORT_FORMAT, actualReport, keepReport, periodReports, type MissionReport, type ReportRun } from '../screens/rehearsereport';
import type { RunHistory } from '../../../contracts/ts';
import { reportLabel } from '../screens/missionreport';

const run = (p: Partial<ReportRun>): ReportRun => ({ slot_id: null, run_id: null, scenario_id: 'A', robot_id: 'K1', start: '2026-12-02T05:00:00.000Z', end: null, minutes: null,
  end_battery_pct: null, walk_m: null, points: [], tasks: [], ...p });
const rep = (id: string, day: string, kind: MissionReport['kind'], runs: ReportRun[], checks: MissionReport['checks'] = []): MissionReport =>
  ({ format: REPORT_FORMAT, kind, id, made_at: `${day}T00:10:00.000Z`, scope: { day, floor_id: null, slot_ids: [], run_ids: kind === 'ACTUAL' ? ['00000000-0000-4000-8000-000000000001'] : [] },
    basis: { speed: kind === 'ACTUAL' ? 1 : 60, source: kind === 'ACTUAL' ? 'ROBOT_RUN' : 'WEB_KINEMATIC', note: '' }, runs, checks });

beforeEach(() => localStorage.clear());

describe('기간 안 쌓인 보고서', () => {
  it('from · to 를 종류마다 보내고 기간 밖은 거르며 이 브라우저 것과 합쳐 늦은 것부터', async () => {
    const asked: string[] = [];
    const server: Record<string, MissionReport[]> = {
      REHEARSAL: [rep('r-1201', '2026-12-01', 'REHEARSAL', [run({ start: '2026-11-30T22:00:00Z' })]), rep('r-1103', '2026-11-03', 'REHEARSAL', [])],
      ACTUAL: [rep('a-1202', '2026-12-02', 'ACTUAL', [run({ start: '2026-12-02T05:00:00Z' })])],
    };
    keepReport(rep('local-1202', '2026-12-02', 'REHEARSAL', [run({ start: '2026-12-01T23:00:00Z' })]));
    keepReport(rep('a-1202', '2026-12-02', 'ACTUAL', [run({ start: '2026-12-02T05:00:00Z' })]));   // 서버에도 있는 것은 한 번만
    const got = await periodReports('2026-11-04', '2026-12-03', async (q) => { asked.push(q.toString()); return { items: server[q.get('kind')!].map((body) => ({ body })) }; });
    expect(asked.sort()).toEqual(['limit=100&kind=ACTUAL&from=2026-11-04&to=2026-12-03', 'limit=100&kind=REHEARSAL&from=2026-11-04&to=2026-12-03']);
    expect(got.map((r) => r.id)).toEqual(['a-1202', 'local-1202', 'r-1201']);
  });
  it('서버를 못 읽으면 이 브라우저 것만', async () => {
    keepReport(rep('local', '2026-12-02', 'REHEARSAL', []));
    const got = await periodReports('', '', async () => { throw new Error('down'); });
    expect(got.map((r) => r.id)).toEqual(['local']);
  });
});

describe('고르기 칸 글', () => {
  const names = (id: string) => ({ A: '공정 순찰 A', K1: 'K-01' } as Record<string, string>)[id] ?? id;
  it('예행 = 날 · 출동 수 · 저장 시각', () => {
    const r = rep('r', '2026-12-02', 'REHEARSAL', [run({ start: '2026-12-02T00:00:00' }), run({ start: '2026-12-02T01:00:00' })]);
    r.made_at = '2026-12-02T07:40:00';
    expect(reportLabel(r, names, names)).toBe('12월 2일 하루 예행 · 출동 2 번 · 07:40 저장');
  });
  it('실제 = 날 시각 · 로봇 · 임무 · 분 · 늦음 · 못 마친 지점', () => {
    const r = rep('a', '2026-11-27', 'ACTUAL', [run({ start: '2026-11-27T14:00:00', minutes: 31.4,
      points: [{ idx: 0, name: '펌프실 앞', arrive_s: 240, result: 'OK' }, { idx: 1, name: '통로 B', arrive_s: null, result: 'NOT_REACHED' }] })],
    [{ key: 'LATE', count: 1, items: [] }]);
    expect(reportLabel(r, names, names)).toBe('11월 27일 14:00 실제 · K-01 · 공정 순찰 A · 31 분 · 늦음 · 못 마친 지점 1');
  });
});

describe('실제 보고서 날 · 임무 이름', () => {
  it('날은 이 브라우저 날 · 이름은 실행 기록에서 · 고르기 칸 글이 그 이름을 씀', () => {
    const h = { id: '00000000-0000-4000-8000-000000000009', started_at: '2026-12-01T15:36:00Z', ended_at: '2026-12-01T16:01:00Z', floor_id: null, scenario_name: '게이지 읽기' } as unknown as RunHistory;
    const r = actualReport(h, { id: 'act-1', slot_id: null, scenario_id: 'ver-1', robot_id: 'K1', end_battery_pct: null, walk_m: null, stops: [] });
    expect(r.scope.day).toBe(new Date(Date.parse(h.started_at)).toLocaleDateString('sv'));
    expect(r.runs[0].scenario_name).toBe('게이지 읽기');
    expect(reportLabel(r, () => '임무', (id) => (id === 'K1' ? 'K-01' : id))).toContain('K-01 · 게이지 읽기 · 25 분');
  });
});

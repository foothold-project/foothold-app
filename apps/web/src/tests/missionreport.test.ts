// 예행 · 실제 임무 보고서 화면 계산(승인 시안 r1 · r2 · r3). 답을 아는 입력으로:
//  1 r1 표: 임무마다 횟수 · 한 번 평균 분 · 가장 낮은 끝 배터리 · 로봇 · 처음 ~ 끝
//  2 맞댈 예행 출동: 같은 일정 칸 먼저 · 없으면 같은 로봇 30 분 안 · 최근 보고서 먼저
//  3 지점 줄: 차이 · 30 초 안은 같음 · 이 지점에서 늘어남 / 앞 지점 지연이 이어짐 · 실패 까닭이 먼저
//  4 저장: 서버가 없으면(404) 이 브라우저에만 · 같은 id 409 는 서버에 있음 · 읽기는 서버 먼저, 이 브라우저 것과 id 로 합침
import { beforeEach, describe, expect, it } from 'vitest';
import { REPORT_FORMAT, dayRows, findReports, firstLate, planFor, sideRows, storeReport, type MissionReport, type ReportRun } from '../screens/rehearsereport';
import { compareNumbers, diffText, measured, minSec } from '../screens/missionreport';

const run = (p: Partial<ReportRun>): ReportRun => ({ slot_id: null, run_id: null, scenario_id: 'A', robot_id: 'K1', start: '2026-12-02T06:50:00.000Z', end: null, minutes: null, end_battery_pct: null, walk_m: null, points: [], tasks: [], ...p });
const rep = (id: string, runs: ReportRun[], made_at = '2026-12-02T06:00:00.000Z', kind: MissionReport['kind'] = 'REHEARSAL'): MissionReport =>
  ({ format: REPORT_FORMAT, kind, id, made_at, scope: { day: '2026-12-02', floor_id: 'f1', slot_ids: runs.map((r) => r.slot_id ?? ''), run_ids: [] }, basis: { speed: 60, source: 'WEB_KINEMATIC', note: '' }, runs, checks: [] });
const pts = (l: [string | null, number | null, ('OK' | 'FAIL' | 'NOT_REACHED' | null)?][]) => l.map(([name, s, result], idx) => ({ idx, name, arrive_s: s, result: result ?? null }));

describe('r1 예행 보고서 표', () => {
  it('임무마다 한 줄 · 평균 분 · 가장 낮은 끝 배터리 · 로봇 · 처음 ~ 끝', () => {
    const r = rep('r', [
      run({ scenario_id: 'A', robot_id: 'K1', start: '2026-12-02T06:50:00Z', end: '2026-12-02T07:23:00Z', minutes: 33, end_battery_pct: 80, walk_m: 1181 }),
      run({ scenario_id: 'A', robot_id: 'K2', start: '2026-12-02T08:00:00Z', end: '2026-12-02T08:36:00Z', minutes: 36, end_battery_pct: 70, walk_m: 1181 }),
      run({ scenario_id: 'B', robot_id: 'K1', start: '2026-12-02T09:00:00Z', end: null, minutes: null }),
    ]);
    const [a, b] = dayRows(r);
    expect(a).toMatchObject({ scenario_id: 'A', count: 2, minutes: 35, low_battery: 70, walk_m: 1181, robots: ['K1', 'K2'], first: '2026-12-02T06:50:00Z', last: '2026-12-02T08:36:00Z' });
    expect(b).toMatchObject({ scenario_id: 'B', count: 1, minutes: null, low_battery: null, last: null });
  });
});

describe('r2 · r3 맞댈 예행 출동', () => {
  const old = rep('old', [run({ slot_id: 's1', minutes: 30 })], '2026-12-02T05:00:00Z');
  const neu = rep('new', [run({ slot_id: 's1', minutes: 33 }), run({ slot_id: 's2', robot_id: 'K2', scenario_id: 'B', start: '2026-12-02T10:00:00Z' })], '2026-12-02T06:00:00Z');
  it('같은 일정 칸이면 가장 최근 예행', () => {
    expect(planFor([old, neu], { slot_id: 's1', robot_id: 'K1', start: '2026-12-02T06:50:00Z' })?.run.minutes).toBe(33);
  });
  it('칸이 없으면 같은 로봇이 30 분 안에 시작한 출동 · 넘으면 없음 · 실제 보고서는 맞대지 않음', () => {
    expect(planFor([old, neu], { slot_id: null, robot_id: 'K2', start: '2026-12-02T10:20:00Z' })?.run.slot_id).toBe('s2');
    expect(planFor([old, neu], { slot_id: null, robot_id: 'K2', start: '2026-12-02T10:31:00Z' })).toBeNull();
    expect(planFor([rep('a', [run({ slot_id: 's1' })], undefined, 'ACTUAL')], { slot_id: 's1', robot_id: 'K1', start: '2026-12-02T06:50:00Z' })).toBeNull();
  });
});

describe('r2 · r3 지점 줄', () => {
  // 시안 r2 값: 3 번 지점 +2.3 분(사진 다시 찍음), 4 번 +3.3 분, 5 번 +3.8 분, 6 번 +4.0 분
  const plan = run({ points: pts([['충전소 1', 0], ['공정 D 동쪽', 565], ['공정 C · D 배관 교차', 996], ['압축기동 서문', 1345], ['제어실 앞', 2048], ['충전소 1', 2513]]) });
  const real = run({ points: pts([['사진', 0, 'OK'], ['사진', 565, 'OK'], ['사진', 1136, 'FAIL'], ['확인', 1545, 'OK'], ['사진', 2278, 'OK'], [null, 2753, 'OK']]) });
  const rows = sideRows(plan, real, { 2: '사진이 흐려 다시 찍음' });
  it('차이 · 같음 · 까닭(실패 글 먼저 · 이 지점에서 늘어남 · 앞 지점 지연이 이어짐) · 이름은 예행 지점 이름', () => {
    expect(rows.map((r) => r.diff_s)).toEqual([0, 0, 140, 200, 230, 240]);
    expect(rows.map((r) => diffText(r.diff_s!))).toEqual(['같음', '같음', '+2.3 분', '+3.3 분', '+3.8 분', '+4.0 분']);
    expect(rows.map((r) => r.why)).toEqual(['', '', '사진이 흐려 다시 찍음', '이 지점에서 1 분 더 걸림', '앞 지점 지연이 이어짐', '앞 지점 지연이 이어짐']);
    expect(rows[2].name).toBe('공정 C · D 배관 교차');
    expect(firstLate(rows)).toBe(3);
    expect(minSec(996)).toBe('16 분 36 초');
  });
  it('예행이 없으면 실제 지점만 · 실제가 없으면 예행의 이름 있는 지점만', () => {
    expect(sideRows(null, real).map((r) => [r.plan_s, r.real_s != null])).toEqual(real.points.map(() => [null, true]));
    const only = sideRows(run({ points: pts([['가', 0], [null, 30], ['나', 60]]) }), null);
    expect(only.map((r) => r.name)).toEqual(['가', '나']);
    expect(firstLate(only)).toBeNull();
  });
});

describe('보고서 저장 · 읽기', () => {
  beforeEach(() => localStorage.clear());
  const r = rep('reh-f1-2026-12-02-1', [run({})]);
  it('서버에 칸이 없으면(404) 이 브라우저에만 · 있으면 서버 · 같은 id 409 도 서버에 있음', async () => {
    const sent: unknown[] = [];
    expect(await storeReport(r, async () => { throw Object.assign(new Error('없음'), { code: 'NOT_FOUND' }); })).toBe('local');
    expect(await storeReport(r, async (w) => { sent.push(w); })).toBe('server');
    expect(sent[0]).toMatchObject({ id: r.id, kind: 'REHEARSAL', day: '2026-12-02', floor_id: null, run_id: null });   // f1 은 uuid 가 아니라 null
    expect(await storeReport(r, async () => { throw Object.assign(new Error('있음'), { code: 'MISSION_REPORT_EXISTS' }); })).toBe('server');
  });
  it('읽기: 서버 것이 먼저 · 이 브라우저 것과 id 로 합침 · 서버를 못 읽으면 이 브라우저 것만 · 형식이 다른 서버 본문은 버림', async () => {
    await storeReport(r, async () => { throw new Error('끊김'); });
    const other = rep('reh-f1-2026-12-02-2', [run({ minutes: 9 })]);
    const got = await findReports('2026-12-02', async () => ({ items: [{ body: { ...r, runs: [run({ minutes: 1 })] } }, { body: other }, { body: { format: 'x' } }] }));
    expect(got.map((x) => [x.id, x.runs[0].minutes])).toEqual([[r.id, 1], [other.id, 9]]);
    expect((await findReports('2026-12-02', async () => { throw new Error('404'); })).map((x) => x.id)).toEqual([r.id]);
    expect(await findReports('2026-12-03', async () => { throw new Error('404'); })).toEqual([]);
  });
});

describe('실제 보고서 끝 배터리 · 걸은 거리(LIST 31)', () => {
  it('서버 점검 값을 그대로 · 점검 없는 실행은 null(0 을 짓지 않음)', () => {
    expect(measured({ checks: { walk_m: 412.3, end_battery_pct: 61.5 } as never })).toEqual({ end_battery_pct: 61.5, walk_m: 412.3 });
    expect(measured({ checks: { walk_m: null, end_battery_pct: null } as never })).toEqual({ end_battery_pct: null, walk_m: null });
    expect(measured({} as never)).toEqual({ end_battery_pct: null, walk_m: null });
  });
});

describe('실제 보고서 네 수치 · 짝 예행 없음(Codex 검증 31)', () => {
  const run = (p: Partial<ReportRun>) => ({ slot_id: null, run_id: 'r', scenario_id: 's', robot_id: 'k', start: '2026-12-04T10:00:00Z', end: '2026-12-04T10:20:00Z', minutes: 20, end_battery_pct: 78, walk_m: 412.4, points: [], tasks: [], ...p }) as ReportRun;
  const c = (a: ReportRun) => ({ a, plan: null, rows: [], events: [] }) as never;
  it('끝 배터리 실제 78 % 는 「기록 없음」 이 아니라 78 % · 걸은 거리 412 m 가 걸린 시간 아래 줄', () => {
    const n = compareNumbers(c(run({})), false);
    expect(n.bat.v).toBe('78 %');
    expect(n.took.s).toBe('걸은 거리 412 m');
  });
  it('값이 없는 옛 실행은 그대로 「기록 없음」 · 거리 줄 없음', () => {
    const n = compareNumbers(c(run({ end_battery_pct: null, walk_m: null })), false);
    expect(n.bat.v).toBe('기록 없음');
    expect(n.took.s).toBe('모의 실행을 돌리면 예행과 비교');
  });
});

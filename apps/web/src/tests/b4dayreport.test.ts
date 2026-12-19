// B4 하루 모의 실행 계산(dayrehearse) · 예행 / 실제 보고서 형식(rehearsereport). 답을 아는 입력으로:
//  1 두 로봇이 같은 길을 마주 걸으면 겹침 1 번(마주침) · 같은 두 로봇은 5 분 안에 다시 세지 않음
//  2 같은 출발 자리에서 1 분 안 두 로봇 출발 → 충전소 입구 몰림 1
//  3 끝 배터리 = 100 - 모드 분당 소모 × 칸 분 · 35 % 아래 수
//  4 로봇별 맡은 양(회 · 시간)
//  5 예행 → 실제 비교: 걸린 시간 · 끝 배터리 · 늦은 지점 · 까닭 · 다음 모의 실행에 반영할 것
//  6 저장 형식 읽기 검사 · 형식이 다르면 null
import { describe, expect, it } from 'vitest';
import type { RunHistory, Scenario, ScheduleSlot } from '../../../contracts/ts';
import { fleetAt, idleSpans, legOf, opsDay, posAt, rehearseDay, robotsAt } from '../screens/dayrehearse';
import { leftText } from '../screens/missionsu6b4';
import { GAIT_TABLE } from '../screens/missiontab';
import { actualReport, compare, parseReport, rehearsalReport } from '../screens/rehearsereport';
import { groupSame, nameIn, placeOf, spotOf, tailOf, withSpot } from '../screens/missionsu6b4';
import type { MapVersion } from '../../../contracts/ts';

const wp = (x: number, y: number, name: string | null = null) => ({ floor_id: 'f1', map_version_id: 'v1', x, y, mission_id: 'm', mission_version: 1, name });
const scen = (id: string, pts: [number, number, string?][]): Scenario => ({ id, name: id, waypoints: pts.map(([x, y, n]) => wp(x, y, n ?? null)), finish: { mode: 'STAY' }, notes: '', number: 1, latest_version: 1, version: 1,
  floor_ids: ['f1'], map_version_ids: ['v1'], required_devices: [], est_distance_m: 0, created_by: 'u', created_at: '2026-12-02T00:00:00Z', version_created_by: 'u', version_created_at: '2026-12-02T00:00:00Z', archived_at: null });
const T = (hm: string) => `2026-12-02T${hm}:00.000Z`;
const slot = (id: string, robot: string, sc: string, a: string, b: string, gait: ScheduleSlot['gait'] = 'start'): ScheduleSlot => ({ id, robot_id: robot, scenario_id: sc, scenario_version: 1, gait, gait_chosen: !!gait, start: T(a), end: T(b), kind: 'CONFIRMED',
  assignment_id: null, memo: '', created_by: 'u', created_at: T('00:00'), run_state: null, run_id: null, run_code: null, confirmed_by: null });

describe('하루 모의 실행', () => {
  // 0 → 470 m 를 START 0.47 m/s = 1000 초. 칸 1000 초면 머무름 0
  const east = scen('E', [[0, 0], [470, 0]]), west = scen('W', [[470, 0], [0, 0]]);
  const S = new Map([['E', east], ['W', west]]);

  it('재생 길: 칸 길이 = 걷는 시간이면 머무름 0 · 반 시간에 반 자리', () => {
    const l = legOf(slot('a', 'K1', 'E', '10:00', '10:16'), east);
    if ('why' in l) throw new Error(l.why);
    const half = posAt(l, Date.parse(T('10:00')) + 500_000)!;
    expect(half.moving).toBe(true);
    expect(half.at.x).toBeGreaterThan(200); expect(half.at.x).toBeLessThan(260);
    expect(posAt(l, Date.parse(T('09:59')))).toBeNull();
  });

  it('마주 걷는 두 로봇 → 겹침 1 번(마주침) · 같은 두 로봇 5 분 안 다시 안 셈', () => {
    const r = rehearseDay([slot('a', 'K1', 'E', '10:00', '10:16'), slot('b', 'K2', 'W', '10:00', '10:16')], (id) => S.get(id));
    expect(r.conflicts.length).toBe(1);
    expect(r.conflicts[0].kind).toBe('HEAD_ON');
    expect(Math.abs(r.conflicts[0].at.x - 235)).toBeLessThan(10);
  });

  it('같은 출발 자리 1 분 안 두 로봇 → 충전소 입구 몰림 1 · 2 분 떨어지면 0', () => {
    const near = rehearseDay([slot('a', 'K1', 'E', '10:00', '10:20'), slot('b', 'K2', 'E', '10:00', '10:20')], (id) => S.get(id));
    expect(near.dock.length).toBeGreaterThanOrEqual(1);
    const far = rehearseDay([slot('a', 'K1', 'E', '10:00', '10:20'), slot('b', 'K2', 'E', '10:02', '10:22')], (id) => S.get(id));
    expect(far.dock.length).toBe(0);
    // 여덟 대가 같은 자리에서 같이 나가고 같이 들어옴 = 나감 한 번 · 들어옴 한 번(짝마다 세면 56 · LIST 30 격리 650 회 하루 25058 번)
    const eight = rehearseDay(Array.from({ length: 8 }, (_, i) => slot(`s${i}`, `K${i}`, 'E', '10:00', '10:20')), (id) => S.get(id));
    expect(eight.dock.length).toBe(2);
    expect(new Set(eight.dock.map((d) => d.t)).size).toBe(2);
  });

  it('같은 로봇 A 0 초 · 50 초, B 100 초 = A 50 초와 B 의 50 초 차이를 몰림 1 로 셈(A 혼자 표본이 B 짝을 먹지 않음 · Codex 검증 30)', () => {
    // 0 → 11.75 m → 0 = 23.5 m · START 0.47 m/s = 50 초 왕복. 출발 · 들어옴이 같은 자리
    const loop = scen('L', [[0, 0], [11.75, 0], [0, 0]]), L = new Map([['L', loop]]);
    const at = (s: number) => new Date(Date.parse(T('10:00')) + s * 1000).toISOString();
    const sl = (id: string, robot: string, a: number) => ({ ...slot(id, robot, 'L', '10:00', '10:01'), start: at(a), end: at(a + 50) });
    const r = rehearseDay([sl('a', 'KA', 0), sl('b', 'KB', 100)], (id) => L.get(id));
    expect(r.dock.length).toBe(1);
    expect([r.dock[0].a, r.dock[0].b]).toEqual(['KA', 'KB']);
    expect(r.dock[0].t).toBe(Date.parse(at(100)));
  });

  it('끝 배터리 · 35 % 아래 수 · 로봇별 맡은 양', () => {
    const r = rehearseDay([slot('a', 'K1', 'E', '10:00', '10:30'), slot('b', 'K1', 'E', '12:00', '13:50', 'ame2'), slot('c', 'K2', 'W', '11:00', '11:20'),
      { ...slot('d', 'K2', 'W', '14:00', '14:30'), kind: 'BATTERY_SWAP' }], (id) => S.get(id));
    expect(r.runs.find((x) => x.slot === 'a')!.endBattery).toBeCloseTo(100 - GAIT_TABLE.start.battery_pct_per_min * 30, 1);
    expect(r.runs.find((x) => x.slot === 'b')!.endBattery).toBeLessThan(35);
    expect(r.lowBattery).toBe(1);
    expect(r.loads.find((x) => x.robot === 'K1')).toMatchObject({ runs: 2, hours: 2.3 });
    expect(r.runs.some((x) => x.slot === 'd')).toBe(false);   // 배터리 교체 칸은 셈 밖
    expect(robotsAt(r, Date.parse(T('10:10'))).map((x) => x.robot)).toEqual(['K1']);
  });

  it('12/04 지도 읽기: 그 시각 모든 로봇 상태(임무 중 · 대기 · 끝남) · 모두 쉬는 빈 시간', () => {
    const r = rehearseDay([slot('a', 'K1', 'E', '10:00', '10:30'), slot('b', 'K1', 'E', '12:00', '12:30'), slot('c', 'K2', 'W', '10:00', '10:20'), slot('d', 'K3', 'E', '13:00', '13:20')], (id) => S.get(id));
    const at = (hm: string) => Object.fromEntries(fleetAt(r, Date.parse(T(hm))).map((f) => [f.robot, f.state]));
    expect(at('10:10')).toEqual({ K1: 'on', K2: 'on', K3: 'wait' });
    expect(at('11:00')).toEqual({ K1: 'wait', K2: 'done', K3: 'wait' });   // K1 은 12:00 칸을 기다림 · K2 는 오늘 칸 끝
    expect(at('14:00')).toEqual({ K1: 'done', K2: 'done', K3: 'done' });
    const k1 = fleetAt(r, Date.parse(T('11:00'))).find((f) => f.robot === 'K1')!;
    expect(k1.at.x).toBe(470);   // 지난 칸 끝 자리에서 기다림
    expect(fleetAt(r, Date.parse(T('09:00'))).find((f) => f.robot === 'K3')!.at.x).toBe(0);   // 첫 칸 전 = 출발 자리
    const day = [Date.parse(T('07:00')), Date.parse(T('07:00')) + 24 * 3600_000] as const;
    expect(idleSpans(r, day[0], day[1]).map(([a, b]) => [new Date(a).toISOString().slice(11, 16), new Date(b).toISOString().slice(11, 16)]))
      .toEqual([['07:00', '10:00'], ['10:30', '12:00'], ['12:30', '13:00'], ['13:20', '07:00']]);
  });

  it('운영일 = 07:00 → 다음 07:00 (07 시 앞이면 어제 07:00 부터) · 남은 시간 글', () => {
    const at = (y: number, mo: number, d: number, h: number, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - 9 * 3600_000;   // 서울 시각(운영일은 단말 시간대와 무관 · Codex 검증 2)
    expect(opsDay(at(2026, 12, 4, 23, 32))).toEqual([at(2026, 12, 4, 7), at(2026, 12, 5, 7)]);
    expect(opsDay(at(2026, 12, 5, 3, 0))).toEqual([at(2026, 12, 4, 7), at(2026, 12, 5, 7)]);
    expect(opsDay(at(2026, 12, 5, 7, 0))).toEqual([at(2026, 12, 5, 7), at(2026, 12, 6, 7)]);
    expect(leftText(125_000)).toBe('2 분 5 초'); expect(leftText(120_000)).toBe('2 분'); expect(leftText(400)).toBe('1 초');
  });

  it('임무 없는 칸은 까닭과 함께 뺌', () => {
    const r = rehearseDay([slot('a', 'K1', 'NONE', '10:00', '10:30')], (id) => S.get(id));
    expect(r.skipped).toEqual([{ slot: 'a', why: '임무를 찾지 못함' }]);
  });
});

describe('예행 보고서 · 실제 보고서 같은 양식', () => {
  const sc = scen('P', [[0, 0], [47, 0, '가스 측정'], [94, 0, '사진']]);
  const day = rehearseDay([slot('s1', 'K1', 'P', '10:00', '10:10')], () => sc);
  const plan = rehearsalReport(day, { id: 'r1', day: '2026-12-02', floor: 'f1', speed: 30, names: (x) => x, now: Date.parse(T('09:00')) });

  it('예행 보고서: 칸 · 걸린 분 · 지점 도착 초 · 점검 줄(재지 않은 것은 null)', () => {
    expect(plan.kind).toBe('REHEARSAL');
    expect(plan.runs[0]).toMatchObject({ slot_id: 's1', minutes: 10, walk_m: 94 });
    // 0 → 47 m = 100 초 · 그 뒤 머무름 (600 - 200) / 2 = 200 초 · 47 → 94 m 100 초 → 400 초
    expect(plan.runs[0].points.map((p) => p.arrive_s)).toEqual([0, 100, 400]);
    expect(plan.runs[0].points.map((p) => p.name)).toEqual([null, '가스 측정', '사진']);   // 지점 이름이 보고서에 남음(실제 보고서와 지점 맞대기)
    expect(plan.checks.find((c) => c.key === 'PHYSICS')!.count).toBeNull();
    expect(parseReport(JSON.parse(JSON.stringify(plan)))).not.toBeNull();
  });

  it('실제가 늦고 배터리가 더 떨어지면 까닭 · 다음 모의 실행에 반영할 것', () => {
    const h: RunHistory = { id: 'run1', scenario_version_id: null, floor_id: 'f1', map_version_id: 'v1', scenario_name: 'P', floor_name: '1층', scenario_name_snapshot: null, floor_name_snapshot: null, status: 'COMPLETED', started_at: T('10:00'), ended_at: T('10:14') };
    const real = actualReport(h, { id: 'a1', slot_id: 's1', scenario_id: 'P', robot_id: 'K1', end_battery_pct: 80, walk_m: 94, planned_end: T('10:10'),
      stops: [{ idx: 0, name: null, arrived: T('10:00'), failed: false }, { idx: 1, name: '가스 측정', arrived: '2026-12-02T10:04:00.000Z', failed: false }, { idx: 2, name: '사진', arrived: null, failed: false }] });
    expect(real.kind).toBe('ACTUAL');
    expect(real.checks.find((c) => c.key === 'LATE')!.count).toBe(1);
    const [d] = compare(plan, real);
    expect(d.minutes).toEqual([10, 14]);
    expect(d.points).toEqual([2, 3]);
    expect(d.late_points).toEqual([{ idx: 1, plan_s: 100, real_s: 240 }]);
    expect(d.reasons.join(' ')).toContain('지점 3 에서 할 일을 마치지 못함');
    expect(d.next.join(' ')).toContain('14 분으로 잡기');
    expect(d.next.join(' ')).toContain('지점 2 앞 구간');
  });

  it('형식이 다르거나 칸이 빠지면 읽지 않음', () => {
    expect(parseReport({ ...plan, format: 'x' })).toBeNull();
    expect(parseReport({ ...plan, checks: [{ key: 'NOPE', count: 1, items: [] }] })).toBeNull();
    expect(parseReport(null)).toBeNull();
  });
});

describe('할 일 지점(목록 · 지도 번호 칩 · 따라가기 차례)', () => {
  it('이름 있고 할 일 단계가 있는 지점만 · 하나도 없으면 모든 지점', async () => {
    const { stopsOf } = await import('../screens/missionsu6');
    const job = (id: string, n: number) => ({ id, name: id, steps: Array.from({ length: n }, () => ({ action: 'PHOTO', params: {} })) }) as never;
    const jobs = { p: job('p', 1), x: job('x', 0) };
    const ws = [{ name: '충전소', mission_id: 'x' }, { name: null, mission_id: 'p' }, { name: '공정 D', mission_id: 'p' }, { name: '교차', mission_id: 'p' }];
    expect(stopsOf(ws, jobs).map((w) => w.name)).toEqual(['공정 D', '교차']);
    expect(stopsOf([{ name: null, mission_id: 'p' }, { name: null, mission_id: 'p' }], jobs)).toHaveLength(2);
  });

  it('7 임무 이름 구별(B4 12/02): 같은 제목(가스 측정 셋)은 자리를 붙임 · 일정 막대용 짧은 이름 = 표지 + 첫 낱말 · 겹치지 않으면 그대로', () => {
    const all = ['F-A 교대 순찰 · 공정 C · D', 'F-E 가스 측정 · 공정 F 가스 설비 둘레', 'F-F 가스 측정 · 서편 탱크 마당 2 · 구형 저장 · 폐수', 'F-H 가스 측정 · 공정 E · 변전소 둘레'];
    expect(all.map((n) => nameIn(n, all).title)).toEqual(['교대 순찰', '가스 측정 · 공정 F', '가스 측정 · 서편 탱크 마당 2', '가스 측정 · 공정 E']);
    expect(all.map((n) => nameIn(n, all).short)).toEqual(['교대 순찰', 'F-E 가스', 'F-F 가스', 'F-H 가스']);
    expect(nameIn(all[1], [all[1]]).title).toBe('가스 측정');   // 혼자면 자리 없이
    expect(placeOf('사무동 · 소방서 출입')).toBe('사무동');
  });
  it('이름에 자리가 없는 임무(운영 「가스 점검」): 할 일 지점이 든 구역 · 노드 이름을 화면 이름에만 붙임 · 못 찾으면 그대로(검증 3857a1f8)', () => {
    const sq = (x: number, y: number): [number, number][] => [[x, y], [x + 10, y], [x + 10, y + 10], [x, y + 10]];
    const v = { features: { zones: [{ id: 'z1', type: 'AREA', name: '공정 F 가스 설비 둘레', polygon: sq(0, 0) }, { id: 'z2', type: 'AREA', name: '서편 탱크 마당 2', polygon: sq(100, 0) },
      { id: 'z3', type: 'NO_GO', name: '금지 구역 1', polygon: sq(200, 0) }], waypoints: [{ id: 'n1', name: '제어실 앞', x: 300, y: 0, yaw: 0 }], connectors: [], edits: [] } } as unknown as MapVersion;
    const a = [{ x: 1, y: 1 }, { x: 101, y: 1 }, { x: 105, y: 5 }], b = [{ x: 2, y: 2 }], c = [{ x: 205, y: 5, waypoint_ref: 'n1' }], d = [{ x: 500, y: 500 }];
    expect(spotOf(a, v)).toBe('서편 탱크 마당 2');   // 지점을 가장 많이 품은 구역
    expect(spotOf(b, v)).toBe('공정 F 가스 설비 둘레');
    expect(spotOf(c, v)).toBe('제어실 앞');   // 금지 구역은 자리 이름으로 안 씀 · 노드 이름
    expect(spotOf(d, v)).toBe('');
    expect(spotOf(b, null)).toBe('');
    const names = [withSpot('가스 점검', spotOf(a, v)), withSpot('가스 점검', spotOf(b, v)), withSpot('가스 점검', spotOf(d, v)), withSpot('가스 점검 · 14:10', spotOf(b, v))];
    // 시각 꼬리가 붙은 이름도 자리를 붙이고 꼬리는 따로(줄 안 작은 글 · b96284f3 손질)
    expect(names[3]).toBe('가스 점검 · 공정 F 가스 설비 둘레 · 14:10');
    expect(names.map((n) => nameIn(n, names).title)).toEqual(['가스 점검 · 서편 탱크 마당 2', '가스 점검 · 공정 F', '가스 점검', '가스 점검 · 공정 F']);
    expect(nameIn(names[3], names).tail).toBe('14:10');
    expect(withSpot('가스 점검 · 14:10 · 제안', '탱크 마당 1 동쪽')).toBe('가스 점검 · 탱크 마당 1 동쪽 · 14:10 · 제안');
  });
  it('시각 · 제안 꼬리 떼기 · 같은 화면 이름 묶기(운영 8830 판 넷 · 자료는 그대로)', () => {
    expect(tailOf('가스 점검 · 14:10 · 제안')).toEqual({ base: '가스 점검', tail: '14:10 · 제안' });
    expect(tailOf('게이지 읽기 · 12:48')).toEqual({ base: '게이지 읽기', tail: '12:48' });
    expect(tailOf('충전 기다림 칸 1 · 제안')).toEqual({ base: '충전 기다림 칸 1', tail: '제안' });
    expect(tailOf('F-A 교대 순찰 · 공정 C · D')).toEqual({ base: 'F-A 교대 순찰 · 공정 C · D', tail: '' });
    const l = [{ id: 'a', n: '야간 순찰' }, { id: 'b', n: '가스 점검' }, { id: 'c', n: '야간 순찰' }, { id: 'd', n: '야간 순찰' }];
    const g = groupSame(l, (y) => y.n);
    expect(g.map((x) => [x.rep.id, x.ids])).toEqual([['a', ['a', 'c', 'd']], ['b', ['b']]]);
    expect(groupSame(l, (y) => y.n, (id) => (id === 'd' ? 1 : 0))[0].rep.id).toBe('d');   // 오늘 일정 · 고른 판이 얼굴
    expect(l).toHaveLength(4);
  });
});


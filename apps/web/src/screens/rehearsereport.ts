/** 예행 보고서 · 임무 보고서 저장 형식(팀장 12/02 취지: 모의 실행이 「예행 보고서」 를 쌓고, 실제 임무를 마치면 같은 양식의 보고서를 만들어 둘을 비교 →
 *  다음 임무 설정을 안내하고 사고를 미리 막는다. proto u15_3 「모의 실행 보고서와 같은 양식 · 예상 → 실제」).
 *  화면은 팀장 시안 논의 뒤에 붙인다(조정 16:46). 여기는 형식 · 만들기 · 비교 · 읽기 검사만.
 *  저장 자리: 서버 저장소가 생기기 전까지 이 브라우저(localStorage)에 판 번호와 함께 쌓는다. 서버 저장은 별도 가지 몫. */
import type { RunDayItem, RunDayReport, RunHistory } from '../../../contracts/ts';
import type { DayResult } from './dayrehearse';

export const REPORT_FORMAT = 'fh.mission-report/1';
export type ReportKind = 'REHEARSAL' | 'ACTUAL';
/** 한 출동(일정 칸 하나 = 로봇 한 번)의 값. 예행은 계산값, 실제는 실행 기록값 */
export type ReportRun = {
  slot_id: string | null; run_id: string | null; scenario_id: string; robot_id: string;
  /** ISO 시각 */ start: string; end: string | null;
  minutes: number | null; end_battery_pct: number | null; walk_m: number | null;
  /** 지점별: 도착(출발 뒤 초) · 결과 */ points: { idx: number; name: string | null; arrive_s: number | null; result: 'OK' | 'FAIL' | 'NOT_REACHED' | 'SKIPPED' | null }[];
  /** 지점 할 일별 걸린 초(모르면 null) */ tasks: { idx: number; action: string; seconds: number | null; ok: boolean | null }[];
};
/** 점검 줄: 겹침 · 충전소 입구 · 끝 배터리 · 늦음 · 물리. count null = 이 보고서에서 재지 않음(「없음」 과 다름) */
export type CheckKey = 'OVERLAP' | 'DOCK_CROWD' | 'LOW_BATTERY' | 'LATE' | 'PHYSICS';
export type ReportCheck = { key: CheckKey; count: number | null; items: { t: string; robots: string[]; text: string; x?: number; y?: number; floor_id?: string }[] };
export type MissionReport = {
  format: typeof REPORT_FORMAT; kind: ReportKind; id: string; made_at: string;
  /** 무엇을 돌렸나: 하루 전체(day) 또는 한 칸 · 한 실행 */ scope: { day: string; floor_id: string | null; slot_ids: string[]; run_ids: string[] };
  /** 계산 바탕: 배속 · 출처(웹 운동학 재생 · 시뮬 실행 · 실기 실행) */ basis: { speed: number; source: 'WEB_KINEMATIC' | 'SIM_RUN' | 'ROBOT_RUN'; note: string };
  runs: ReportRun[]; checks: ReportCheck[];
};

/** 끝 배터리 주의선(%) · 설계 2·3 차 C-1 과 같은 값(dayrehearse 가 다시 내보냄: 보고서 화면이 무거운 임무 탭 계산을 끌어오지 않게 여기 둠) */
export const LOW_BAT = 35;
const iso = (ms: number) => new Date(ms).toISOString();
const ALL: CheckKey[] = ['OVERLAP', 'DOCK_CROWD', 'LOW_BATTERY', 'LATE', 'PHYSICS'];
const KIND_TEXT = { FOLLOW: '따라붙음', HEAD_ON: '마주침', CROSS: '엇갈림' } as const;

/** 하루 모의 실행 결과 → 예행 보고서 */
export function rehearsalReport(r: DayResult, o: { id: string; day: string; floor: string | null; speed: number; names: (robot: string) => string; now?: number }): MissionReport {
  const n = o.names;
  return {
    format: REPORT_FORMAT, kind: 'REHEARSAL', id: o.id, made_at: iso(o.now ?? Date.now()),
    scope: { day: o.day, floor_id: o.floor, slot_ids: r.runs.map((x) => x.slot), run_ids: [] },
    basis: { speed: o.speed, source: 'WEB_KINEMATIC', note: '오늘 일정 · 임무 지점 · 걷기 모드 속도(시뮬에서 잰 값)로 재생 · 물리 점검 없음' },
    runs: r.runs.map((x) => { const l = r.legs.find((y) => y.slot === x.slot)!;
      // 지점 i 도착 = 앞 지점들에 머문 초 합 + 그 지점까지 걸은 초
      let waited = 0; const points = l.pts.map((_, i) => { const at = waited + l.cum[i] / l.speed; waited += l.wait[i]; return { idx: i, name: l.names[i] ?? null, arrive_s: Math.round(at), result: null }; });
      return { slot_id: x.slot, run_id: null, scenario_id: x.scenario, robot_id: x.robot, start: iso(x.start), end: iso(x.end), minutes: x.minutes, end_battery_pct: x.endBattery, walk_m: x.walk_m, points, tasks: [] }; }),
    checks: [
      { key: 'OVERLAP', count: r.conflicts.length, items: r.conflicts.map((c) => ({ t: iso(c.t), robots: [c.a, c.b], text: `${n(c.a)} · ${n(c.b)} ${KIND_TEXT[c.kind]} · 간격 ${c.gap_m} m`, x: c.at.x, y: c.at.y, floor_id: c.floor })) },
      { key: 'DOCK_CROWD', count: r.dock.length, items: r.dock.map((c) => ({ t: iso(c.t), robots: [c.a, c.b], text: `${n(c.a)} · ${n(c.b)} 1 분 안 같은 입구`, x: c.at.x, y: c.at.y, floor_id: c.floor })) },
      { key: 'LOW_BATTERY', count: r.lowBattery, items: r.runs.filter((x) => x.endBattery < LOW_BAT).map((x) => ({ t: iso(x.end), robots: [x.robot], text: `${n(x.robot)} 끝 배터리 ${x.endBattery} %` })) },
      { key: 'LATE', count: null, items: [] },
      { key: 'PHYSICS', count: null, items: [] },
    ],
  };
}

/** 끝난 실행 기록 하나 → 실제 임무 보고서(같은 양식). 지점 도착은 실행 사건에서(arrive_s = 도착 시각 - 시작) */
export function actualReport(h: RunHistory, o: { id: string; slot_id: string | null; scenario_id: string; robot_id: string; end_battery_pct: number | null; walk_m: number | null;
  stops: { idx: number; name: string | null; arrived: string | null; failed: boolean; /** RUN_WAYPOINT_SKIPPED 까닭(건너뛴 지점) */ skip?: string | null }[]; planned_end?: string | null; now?: number }): MissionReport {
  const t0 = Date.parse(h.started_at), t1 = h.ended_at ? Date.parse(h.ended_at) : null;
  const late = o.planned_end && t1 != null && t1 > Date.parse(o.planned_end) ? [{ t: h.ended_at!, robots: [o.robot_id], text: `예정 끝보다 ${Math.round((t1 - Date.parse(o.planned_end)) / 60000)} 분 늦음` }] : [];
  return {
    format: REPORT_FORMAT, kind: 'ACTUAL', id: o.id, made_at: iso(o.now ?? Date.now()),
    scope: { day: h.started_at.slice(0, 10), floor_id: h.floor_id, slot_ids: o.slot_id ? [o.slot_id] : [], run_ids: [h.id] },
    basis: { speed: 1, source: 'ROBOT_RUN', note: '실행 기록 · 지점 사건' },
    runs: [{ slot_id: o.slot_id, run_id: h.id, scenario_id: o.scenario_id, robot_id: o.robot_id, start: h.started_at, end: h.ended_at, minutes: t1 != null ? Math.round((t1 - t0) / 6000) / 10 : null,
      end_battery_pct: o.end_battery_pct, walk_m: o.walk_m,
      points: o.stops.map((s) => ({ idx: s.idx, name: s.name, arrive_s: s.arrived ? Math.round((Date.parse(s.arrived) - t0) / 1000) : null, result: s.failed ? 'FAIL' : s.arrived ? 'OK' : s.skip != null ? 'SKIPPED' : 'NOT_REACHED' })), tasks: [] }],
    checks: [{ key: 'OVERLAP', count: null, items: [] }, { key: 'DOCK_CROWD', count: null, items: [] }, { key: 'LOW_BATTERY', count: o.end_battery_pct == null ? null : o.end_battery_pct < 35 ? 1 : 0, items: [] },
      { key: 'LATE', count: o.planned_end && t1 != null ? late.length : null, items: late }, { key: 'PHYSICS', count: null, items: [] }],
  };
}

/** 예상 → 실제 한 줄(시안 u15_3 칸): 걸린 분 · 끝 배터리 · 점검 지점 · 지점별 차이 · 까닭 · 다음 모의 실행에 반영할 것 */
export type RunDiff = { slot_id: string | null; scenario_id: string; robot_id: string;
  minutes: [number | null, number | null]; battery: [number | null, number | null]; points: [number, number];
  late_points: { idx: number; plan_s: number; real_s: number }[]; reasons: string[]; next: string[] };
/** 지점 도착이 예상보다 이 비율 · 초 넘게 늦으면 까닭 줄 */
const SLOW = 1.15, SLOW_S = 60;
export function compare(plan: MissionReport, real: MissionReport): RunDiff[] {
  return real.runs.map((a) => {
    const p = plan.runs.find((x) => (a.slot_id && x.slot_id === a.slot_id) || (x.scenario_id === a.scenario_id && x.robot_id === a.robot_id));
    const late = p ? a.points.flatMap((q) => { const e = p.points.find((y) => y.idx === q.idx);
      return e?.arrive_s != null && q.arrive_s != null && q.arrive_s > e.arrive_s * SLOW && q.arrive_s - e.arrive_s > SLOW_S ? [{ idx: q.idx, plan_s: e.arrive_s, real_s: q.arrive_s }] : []; }) : [];
    const reasons: string[] = [], next: string[] = [];
    if (!p) reasons.push('같은 칸의 예행 보고서가 없음');
    const miss = a.points.filter((q) => q.result === 'FAIL' || q.result === 'NOT_REACHED'), skip = a.points.filter((q) => q.result === 'SKIPPED');
    if (miss.length) reasons.push(`지점 ${miss.map((q) => q.idx + 1).join(' · ')} 에서 할 일을 마치지 못함`);
    if (skip.length) reasons.push(`지점 ${skip.map((q) => q.idx + 1).join(' · ')} 건너뜀`);
    if (late.length) reasons.push(`지점 ${late.map((q) => q.idx + 1).join(' · ')} 도착이 예상보다 늦음`);
    if (p?.minutes != null && a.minutes != null && a.minutes > p.minutes * SLOW) next.push(`이 임무 · 걷기 모드의 걸린 시간을 ${a.minutes} 분으로 잡기 (예상 ${p.minutes} 분)`);
    if (p?.end_battery_pct != null && a.end_battery_pct != null && a.end_battery_pct < p.end_battery_pct - 5) next.push(`끝 배터리를 ${Math.round(a.end_battery_pct)} % 로 잡고 다음 출동 간격 다시 보기`);
    if (late.length) next.push(`지점 ${late[0].idx + 1} 앞 구간에 ${Math.round((late[0].real_s - late[0].plan_s) / 60)} 분 여유 두기`);
    if (real.checks.find((c) => c.key === 'LATE')?.count) next.push('마감 넘김 · 다음 칸과 사이를 넓히기');
    return { slot_id: a.slot_id, scenario_id: a.scenario_id, robot_id: a.robot_id, minutes: [p?.minutes ?? null, a.minutes], battery: [p?.end_battery_pct ?? null, a.end_battery_pct],
      points: [a.points.filter((q) => q.result === 'OK').length, a.points.length], late_points: late, reasons, next };
  });
}

/** 저장된 것 읽기 검사: 형식 · 종류 · 칸이 맞지 않으면 null(잘못 읽은 값으로 비교하지 않음) */
export function parseReport(v: unknown): MissionReport | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Partial<MissionReport>;
  if (r.format !== REPORT_FORMAT || (r.kind !== 'REHEARSAL' && r.kind !== 'ACTUAL') || typeof r.id !== 'string' || typeof r.made_at !== 'string') return null;
  if (!r.scope || typeof r.scope.day !== 'string' || !Array.isArray(r.scope.slot_ids) || !Array.isArray(r.scope.run_ids)) return null;
  if (!r.basis || typeof r.basis.speed !== 'number' || !Array.isArray(r.runs) || !Array.isArray(r.checks)) return null;
  if (!r.runs.every((x) => x && typeof x.scenario_id === 'string' && typeof x.robot_id === 'string' && typeof x.start === 'string' && Array.isArray(x.points))) return null;
  if (!r.checks.every((c) => c && ALL.includes(c.key) && (c.count === null || typeof c.count === 'number') && Array.isArray(c.items))) return null;
  return r as MissionReport;
}

/** 이 브라우저에 쌓기(서버 저장 전 임시). 최근 50 개 */
const KEY = 'fh.mission-reports.v1', KEEP = 50;
export function keptReports(): MissionReport[] {
  try { const l = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(l) ? l.map(parseReport).filter((x): x is MissionReport => !!x) : []; } catch { return []; }
}
export function keepReport(r: MissionReport) {
  const l = [r, ...keptReports().filter((x) => x.id !== r.id)].slice(0, KEEP);
  // 하루 예행 한 장이 0.8 MB 까지 감 = 저장 공간이 차면 오래된 것부터 덜어 새 것을 둠(Codex 검증 30)
  for (let k = l.length; k >= 1; k = Math.floor(k / 2)) {
    try { localStorage.setItem(KEY, JSON.stringify(l.slice(0, k))); return true; } catch { /* 덜어서 다시 */ }
  }
  return false;
}

/* ── 보고서 화면(팀장 12/02 19:16 승인 시안 r1 · r2 · r3) 이 쓰는 계산 ── */

/** r1 예행 보고서 표: 임무마다 한 줄(횟수 · 한 번 평균 분 · 길이 · 가장 낮은 끝 배터리 · 로봇 · 처음 ~ 끝) */
export type DayRow = { scenario_id: string; count: number; minutes: number | null; walk_m: number | null; low_battery: number | null; robots: string[]; first: string; last: string | null };
export function dayRows(r: MissionReport): DayRow[] {
  const by = new Map<string, ReportRun[]>();
  for (const x of r.runs) by.set(x.scenario_id, [...(by.get(x.scenario_id) ?? []), x]);
  return [...by.entries()].map(([id, l]) => {
    const mins = l.map((x) => x.minutes).filter((x): x is number => x != null), bats = l.map((x) => x.end_battery_pct).filter((x): x is number => x != null);
    const ends = l.map((x) => x.end).filter((x): x is string => !!x).sort();
    return { scenario_id: id, count: l.length, minutes: mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : null, walk_m: l.find((x) => x.walk_m != null)?.walk_m ?? null,
      low_battery: bats.length ? Math.min(...bats) : null, robots: [...new Set(l.map((x) => x.robot_id))], first: l.map((x) => x.start).sort()[0], last: ends[ends.length - 1] ?? null };
  });
}

/** 실제 실행 하나에 맞댈 예행 출동: 같은 일정 칸이 먼저, 없으면 같은 로봇이 30 분 안에 시작한 출동. 가장 최근 예행 보고서부터 */
export function planFor(reports: MissionReport[], a: { slot_id: string | null; robot_id: string | null; start: string; scenario_id?: string | null }): { report: MissionReport; run: ReportRun } | null {
  const plans = reports.filter((r) => r.kind === 'REHEARSAL').sort((x, y) => y.made_at.localeCompare(x.made_at));
  for (const r of plans) { const run = a.slot_id ? r.runs.find((x) => x.slot_id === a.slot_id) : undefined; if (run) return { report: r, run }; }
  const t = Date.parse(a.start);
  for (const r of plans) {
    const run = r.runs.find((x) => x.robot_id === a.robot_id && (!a.scenario_id || x.scenario_id === a.scenario_id) && Math.abs(Date.parse(x.start) - t) <= 30 * 60_000);
    if (run) return { report: r, run };
  }
  return null;
}

/** r2 · r3 지점 줄: 예행 도착 · 실제 도착 · 차이(초) · 까닭. 까닭은 실제 기록에서(실패 단계 · 이 지점에서 더 늘어남 · 앞 지점 지연이 이어짐) */
export type SideRow = { idx: number; name: string | null; plan_s: number | null; real_s: number | null; diff_s: number | null; why: string; /** 실제에서 건너뛴 지점(도착 기록 없음과 다름) */ skip: boolean };
/** 차이를 「같음」 으로 볼 초 · 앞 지점보다 이만큼 더 늘면 그 지점 까닭 */
export const SAME_S = 30;
export function sideRows(plan: ReportRun | null, real: ReportRun | null, fails: Record<number, string> = {}): SideRow[] {
  const idx = [...new Set([...(plan?.points ?? []), ...(real?.points ?? [])].filter((p) => p.name || real?.points.some((q) => q.idx === p.idx)).map((p) => p.idx))].sort((a, b) => a - b);
  let prev = 0;
  return idx.map((i) => {
    const p = plan?.points.find((x) => x.idx === i), q = real?.points.find((x) => x.idx === i);
    const plan_s = p?.arrive_s ?? null, real_s = q?.arrive_s ?? null, diff_s = plan_s != null && real_s != null ? real_s - plan_s : null;
    let why = fails[i] ?? (q?.result === 'FAIL' ? '할 일을 마치지 못함' : q?.result === 'SKIPPED' ? '건너뜀' : q && q.result === 'NOT_REACHED' ? '도착 기록 없음' : '');
    if (!why && diff_s != null && diff_s > SAME_S) why = diff_s - prev > SAME_S ? `이 지점에서 ${Math.round((diff_s - prev) / 6) / 10} 분 더 걸림` : '앞 지점 지연이 이어짐';
    if (diff_s != null) prev = diff_s;
    return { idx: i, name: p?.name ?? q?.name ?? null, plan_s, real_s, diff_s, why, skip: q?.result === 'SKIPPED' };
  });
}
/** 처음 늦어진 지점이 표에서 몇 번째 줄인가(1 부터) · 없으면 null */
export const firstLate = (rows: SideRow[]) => { const i = rows.findIndex((x) => x.diff_s != null && x.diff_s > SAME_S); return i >= 0 ? i + 1 : null; };
/** 처음 빨라진 지점(예행보다 SAME_S 넘게 일찍 닿음) · 없으면 null. 빠른 것도 「1 분 안」 으로 묻지 않음(K-14 12/07 07:06 · 73 → 35 분) */
export const firstEarly = (rows: SideRow[]) => { const i = rows.findIndex((x) => x.diff_s != null && x.diff_s < -SAME_S); return i >= 0 ? i + 1 : null; };

/** 저장: 이 브라우저에 먼저 두고 서버(POST /mission-reports)에도 올림. 서버에 칸이 없거나(404) 못 닿으면 이 브라우저에만 */
/** 서버 저장 한도(apps/contracts/models.py MISSION_REPORT_MAX_BYTES 와 같은 값 · 빈칸 없는 JSON 의 UTF-8 바이트) */
export const REPORT_MAX_BYTES = 2 * 1024 * 1024;
/** 저장된 곳. big = 서버 한도를 넘어 이 브라우저에만(까닭을 따로 보임 · Codex 검증 30) */
export type SavedAt = 'server' | 'local' | 'big' | 'none';
export async function storeReport(r: MissionReport, post: (w: { id: string; kind: ReportKind; day: string; floor_id: string | null; run_id: string | null; body: Record<string, unknown> }) => Promise<unknown>): Promise<SavedAt> {
  const local = keepReport(r);
  if (new TextEncoder().encode(JSON.stringify(r)).length > REPORT_MAX_BYTES) return local ? 'big' : 'none';
  try {
    await post({ id: r.id, kind: r.kind, day: r.scope.day, floor_id: uuidOr(r.scope.floor_id), run_id: uuidOr(r.scope.run_ids[0] ?? null), body: r as unknown as Record<string, unknown> });
    return 'server';
  } catch (e) {
    if ((e as { code?: string }).code === 'MISSION_REPORT_EXISTS') return 'server';
    return local ? 'local' : 'none';
  }
}
const uuidOr = (x: string | null) => (x && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x) ? x : null);
/** 읽기: 서버 것과 이 브라우저 것을 id 로 합침(서버가 먼저). 서버를 못 읽으면 이 브라우저 것만 */
export async function findReports(day: string | null, get: (q: URLSearchParams) => Promise<{ items: { body: unknown }[] }>): Promise<MissionReport[]> {
  const local = keptReports().filter((r) => !day || r.scope.day === day);
  let remote: MissionReport[] = [];
  try { const q = new URLSearchParams({ limit: '100' }); if (day) q.set('day', day); remote = (await get(q)).items.map((x) => parseReport(x.body)).filter((x): x is MissionReport => !!x); } catch { /* 옛 서버 · 끊김: 이 브라우저 것만 */ }
  const seen = new Set(remote.map((r) => r.id));
  return [...remote, ...local.filter((r) => !seen.has(r.id))];
}
/** 현지 날짜 yyyy-mm-dd(UTC 날짜는 06:00 KST 가 전날로 감) */
export const localDay = (ms: number) => new Date(ms).toLocaleDateString('sv');

/* ── 하루 실제 보고서(팀장 12/08 02:41 「만든다」): 예행 보고서와 같은 양식으로 그날 그 층 실제 실행(서버 GET /runs/day-report) ── */

/** 운영일 [07:00, 다음 날 07:00) 의 ISO 두 끝. 경계는 서버 일정과 같은 Asia/Seoul(+09:00, 서머타임 없음) 로 못박음:
 *  브라우저 시간대를 따르면 UTC 단말에서 9 시간 밀려 같은 예행의 실제가 179 → 77 건이 됨(Codex 검증 1). 예행 보고서 scope.day 가 운영일 시작 날 */
/** 운영일 기준 시간대(서버 일정 · GET /runs/day-report 와 같음 · 한국 표준시 +09:00 일광 절약 없음) */
export const OPS_TZ = 'Asia/Seoul';
/** 그 시각의 서울 날짜 yyyy-mm-dd (운영일 시작 ms → 예행 scope.day · 일정 요청 날 · 단말 시간대와 무관) */
export const opsDate = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
export function opsWindow(day: string): [string, string] {
  const a = Date.parse(`${day}T07:00:00+09:00`);
  return [new Date(a).toISOString(), new Date(a + 864e5).toISOString()];
}
/** 예행 출동 중 그 운영일 [07:00, 다음 07:00) 안에 시작한 것만(하루 비교 집계용). 실제 쪽(서버 GET /runs/day-report)이 실행 시작으로 운영일을 가르는 것과 같은 규칙:
 *  06:59 에 시작해 07:14 에 끝나는 칸은 전날 운영일 하나에만 셈. 모의 지도 · 예행 보고서에는 07:00 뒤 진행 중인 칸이 그대로 남음(Codex 검증 5) */
export function opsRuns(r: MissionReport): ReportRun[] {
  const [a, b] = opsWindow(r.scope.day).map(Date.parse);
  return r.runs.filter((x) => { const t = Date.parse(x.start); return t >= a && t < b; });
}
/** 실행 상태 → 완료 · 실패 · 취소 · 끝 모름(진행 중으로 남은 것) */
export const runEnd = (x: Pick<RunDayItem, 'status'>) =>
  x.status === 'COMPLETED' ? 'done' : x.status === 'FAILED' ? 'failed' : x.status === 'CANCELED' || x.status === 'ABORTED' ? 'canceled' : 'open';
const mins = (x: RunDayItem) => (x.ended_at ? (Date.parse(x.ended_at) - Date.parse(x.started_at)) / 60000 : null);
const avg = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
/** 실패 · 취소 까닭 많은 순 [코드(없으면 ''), 번] */
export function failTop(l: RunDayItem[]): [string, number][] {
  const n = new Map<string, number>();
  for (const x of l) { const e = runEnd(x); if (e === 'failed' || e === 'canceled') n.set(x.fail_code ?? '', (n.get(x.fail_code ?? '') ?? 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
/** 실제 표 한 줄: 예행 DayRow 와 같은 칸(횟수 · 한 번 · 길이 · 끝 배터리 · 로봇 · 처음 ~ 끝) + 완료 · 실패 · 취소 · 까닭.
 *  한 번 · 길이 = 완료한 실행의 평균 분 · 걸은 거리(예행 칸과 맞댐 · 완료가 없으면 끝난 것 모두) · 끝 배터리 = 가장 낮음 */
export type ActualRow = { scenario_id: string; name: string; count: number; done: number; failed: number; canceled: number; open: number;
  minutes: number | null; walk_m: number | null; low_battery: number | null; robots: string[]; first: string; last: string | null; why: [string, number][] };
export function actualRows(d: Pick<RunDayReport, 'runs'>): ActualRow[] {
  const by = new Map<string, RunDayItem[]>();
  for (const x of d.runs) { const k = x.scenario_id ?? `name:${x.scenario_name}`; by.set(k, [...(by.get(k) ?? []), x]); }
  return [...by.entries()].map(([id, l]) => {
    const c = { done: 0, failed: 0, canceled: 0, open: 0 }; for (const x of l) c[runEnd(x)]++;
    const done = l.filter((x) => runEnd(x) === 'done'), m = avg((done.length ? done : l).map(mins).filter((x): x is number => x != null));
    const walks = l.filter((x) => runEnd(x) === 'done' && x.walk_m != null), w = avg((walks.length ? walks : l.filter((x) => x.walk_m != null)).map((x) => x.walk_m!));
    const bats = l.map((x) => x.end_battery_pct).filter((x): x is number => x != null), ends = l.map((x) => x.ended_at).filter((x): x is string => !!x).sort();
    return { scenario_id: id, name: l[0].scenario_name, count: l.length, ...c, minutes: m != null ? Math.round(m) : null, walk_m: w, low_battery: bats.length ? Math.min(...bats) : null,
      robots: [...new Set(l.map((x) => x.robot_name))], first: l.map((x) => x.started_at).sort()[0], last: ends[ends.length - 1] ?? null, why: failTop(l) };
  }).sort((a, b) => b.count - a.count || a.first.localeCompare(b.first));
}
/** 위 네 칸 값: 출동 · 걸린 시간 합(끝난 것) · 끝 배터리 가장 낮음 · 주의선 아래 수 */
export function actualTotals(d: Pick<RunDayReport, 'runs'>) {
  const hours = d.runs.reduce((a, x) => a + (mins(x) ?? 0), 0) / 60, bats = d.runs.map((x) => x.end_battery_pct).filter((x): x is number => x != null);
  return { runs: d.runs.length, hours, low: bats.length ? Math.min(...bats) : null, lowN: bats.filter((x) => x < LOW_BAT).length, measuredBat: bats.length };
}
/** 예행 | 실제 한 줄: 같은 임무(시나리오 id)끼리. 예행에만 · 실제에만 있는 임무도 한 줄 */
export type BothRow = { scenario_id: string; plan: DayRow | null; real: ActualRow | null };
export function bothRows(plan: MissionReport, real: ActualRow[]): BothRow[] {
  const p = dayRows({ ...plan, runs: opsRuns(plan) }), seen = new Set<string>();
  const rows: BothRow[] = p.map((x) => { seen.add(x.scenario_id); return { scenario_id: x.scenario_id, plan: x, real: real.find((y) => y.scenario_id === x.scenario_id) ?? null }; });
  for (const y of real) if (!seen.has(y.scenario_id)) rows.push({ scenario_id: y.scenario_id, plan: null, real: y });
  return rows.sort((a, b) => Math.max(b.plan?.count ?? 0, b.real?.count ?? 0) - Math.max(a.plan?.count ?? 0, a.real?.count ?? 0));
}

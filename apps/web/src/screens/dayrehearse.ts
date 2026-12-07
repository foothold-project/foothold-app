/** 하루 모의 실행(시안 B4 s6 · proto u15_1 「같은 시간대 로봇과 함께 배속 모의 실행」).
 *  서버에 배속 시뮬이 없어 웹이 오늘 일정(GET /schedule) · 임무 경로(지점) · 걷기 모드 속도(GAIT_TABLE · 시뮬에서 잰 값)로 운동학 재생을 한다.
 *  손으로 맞춘 값 없음: 로봇 자리 · 겹침 · 충전소 입구 몰림 · 끝 배터리 · 로봇별 맡은 양은 모두 위 서버 값에서 셈. 물리(MuJoCo) 점검은 이 계산 밖이다.
 *  재생 규칙: 칸 시작에 첫 지점에서 출발 → 걷기 속도로 지점을 잇고, 칸 길이에서 걷는 시간을 뺀 나머지를 할 일 지점에 고르게 나눠 머문다(칸 끝 = 마지막 지점 도착). */
import type { Scenario, ScheduleSlot } from '../../../contracts/ts';
import { GAIT_TABLE, type Gait } from './missiontab';

export type XY = { x: number; y: number };
/** 한 칸(로봇 한 번 출동)의 재생 길: 지점 · 누적 거리 · 머무는 초 */
export type Leg = { slot: string; robot: string; scenario: string; floor: string; gait: Gait; t0: number; t1: number; pts: XY[]; /** 지점 이름(할 일 자리 · 없으면 null) */ names: (string | null)[]; cum: number[]; wait: number[]; speed: number; batPerMin: number };
export type Conflict = { t: number; a: string; b: string; kind: 'FOLLOW' | 'HEAD_ON' | 'CROSS'; at: XY; floor: string; gap_m: number };
export type DockCrowd = { t: number; a: string; b: string; at: XY; floor: string };
export type RobotLoad = { robot: string; runs: number; hours: number; minEndBattery: number | null };
export type DayRun = { slot: string; robot: string; scenario: string; start: number; end: number; minutes: number; endBattery: number; walk_m: number };
export type DayResult = { from: number; to: number; legs: Leg[]; runs: DayRun[]; conflicts: Conflict[]; dock: DockCrowd[]; loads: RobotLoad[]; lowBattery: number; skipped: { slot: string; why: string }[] };

/** 겹침으로 보는 두 로봇 사이 거리(m) · 같은 두 로봇은 이 초 안에 다시 세지 않음 · 표본 간격(초) */
export const NEAR_M = 2.0, SAME_PAIR_S = 300, STEP_S = 6;
/** 충전소 입구 몰림: 서로 다른 로봇이 같은 출발 자리(이 거리 안)에서 이 초 안에 나가거나 들어옴 */
export const DOCK_M = 6, DOCK_S = 60;
/** 끝 배터리 주의선(%) · 설계 2·3 차 C-1 과 같은 값(정본 rehearsereport) */
export { LOW_BAT } from './rehearsereport';
import { LOW_BAT } from './rehearsereport';
const GAITS = Object.keys(GAIT_TABLE) as Gait[];

const d2 = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);

/** 일정 칸 하나를 재생 길로. 못 그리면 까닭 */
export function legOf(s: ScheduleSlot, x: Scenario | undefined): Leg | { why: string } {
  if (!x) return { why: '임무를 찾지 못함' };
  const ws = x.waypoints, floor = ws[0]?.floor_id;
  if (!ws.length || !floor) return { why: '지점 없음' };
  const gait = (s.gait && GAITS.includes(s.gait as Gait) ? s.gait : 'start') as Gait, g = GAIT_TABLE[gait];
  const pts = ws.filter((w) => w.floor_id === floor).map((w) => ({ x: w.x, y: w.y }));
  const names = ws.filter((w) => w.floor_id === floor).map((w) => w.name ?? null);
  if (x.finish?.mode === 'RETURN_TO_START') { pts.push({ ...pts[0] }); names.push(names[0]); }
  const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + d2(pts[i - 1], pts[i]));
  const t0 = Date.parse(s.start), t1 = Date.parse(s.end), len = (t1 - t0) / 1000;
  if (!(len > 0)) return { why: '칸 길이 0' };
  const walk = cum[cum.length - 1] / g.speed_mps, spare = Math.max(0, len - walk);
  // 머무는 자리 = 이름이 있는(할 일이 붙은) 지점 · 없으면 모든 지점
  const named = ws.filter((w) => w.floor_id === floor).map((w) => !!w.name);
  const k = named.filter(Boolean).length || pts.length;
  const wait = pts.map((_, i) => (named.some(Boolean) ? (named[i] ? spare / k : 0) : spare / k));
  return { slot: s.id, robot: s.robot_id, scenario: x.id, floor, gait, t0, t1, pts, names, cum, wait, speed: g.speed_mps, batPerMin: g.battery_pct_per_min };
}

/** 그 시각(ms)의 자리와 걷는 쪽(단위 벡터 · 머무는 중이면 0). 칸 밖이면 null */
export function posAt(l: Leg, t: number): { at: XY; dir: XY; moving: boolean } | null {
  if (t < l.t0 || t > l.t1) return null;
  let s = (t - l.t0) / 1000;
  for (let i = 0; i < l.pts.length; i++) {
    if (s <= l.wait[i]) return { at: l.pts[i], dir: { x: 0, y: 0 }, moving: false };
    s -= l.wait[i];
    if (i === l.pts.length - 1) return { at: l.pts[i], dir: { x: 0, y: 0 }, moving: false };
    const seg = l.cum[i + 1] - l.cum[i], need = seg / l.speed;
    if (s <= need) { const f = need ? s / need : 1, a = l.pts[i], b = l.pts[i + 1];
      return { at: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, dir: seg ? { x: (b.x - a.x) / seg, y: (b.y - a.y) / seg } : { x: 0, y: 0 }, moving: true }; }
    s -= need;
  }
  return { at: l.pts[l.pts.length - 1], dir: { x: 0, y: 0 }, moving: false };
}

/** 하루 재생. slots = 오늘 일정(임무 칸만 셈 · 배터리 교체 · 점검 칸 뺌), scen = 임무 id → 임무 */
export function rehearseDay(slots: ScheduleSlot[], scen: (id: string) => Scenario | undefined): DayResult {
  const legs: Leg[] = [], skipped: DayResult['skipped'] = [];
  for (const s of slots) {
    if (!s.scenario_id || s.kind === 'BATTERY_SWAP' || (s.kind as string) === 'MAINTENANCE') continue;
    const l = legOf(s, scen(s.scenario_id));
    if ('why' in l) skipped.push({ slot: s.id, why: l.why }); else legs.push(l);
  }
  legs.sort((a, b) => a.t0 - b.t0);
  const from = legs.length ? Math.min(...legs.map((l) => l.t0)) : 0, to = legs.length ? Math.max(...legs.map((l) => l.t1)) : 0;
  // 겹침: STEP_S 마다 같은 층에서 움직이는 두 로봇이 NEAR_M 안 · 같은 두 로봇은 SAME_PAIR_S 안에 한 번
  const conflicts: Conflict[] = [], last = new Map<string, number>();
  for (let t = from; t <= to; t += STEP_S * 1000) {
    const on = legs.flatMap((l) => { const p = posAt(l, t); return p ? [{ l, p }] : []; });
    for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
      const A = on[i], B = on[j];
      if (A.l.robot === B.l.robot || A.l.floor !== B.l.floor || !(A.p.moving || B.p.moving)) continue;
      const gap = d2(A.p.at, B.p.at); if (gap > NEAR_M) continue;
      const key = [A.l.robot, B.l.robot].sort().join('|'), seen = last.get(key);
      if (seen != null && t - seen < SAME_PAIR_S * 1000) continue;
      last.set(key, t);
      const dot = A.p.dir.x * B.p.dir.x + A.p.dir.y * B.p.dir.y;
      conflicts.push({ t, a: A.l.robot, b: B.l.robot, kind: dot > 0.7 ? 'FOLLOW' : dot < -0.7 ? 'HEAD_ON' : 'CROSS', at: { x: (A.p.at.x + B.p.at.x) / 2, y: (A.p.at.y + B.p.at.y) / 2 }, floor: A.l.floor, gap_m: Math.round(gap * 10) / 10 });
    }
  }
  // 충전소 입구: 출발(첫 지점 · t0) · 들어옴(마지막 지점 · t1)이 서로 다른 로봇끼리 DOCK_M · DOCK_S 안
  const ends = legs.flatMap((l) => [{ l, t: l.t0, at: l.pts[0] }, { l, t: l.t1, at: l.pts[l.pts.length - 1] }]).sort((a, b) => a.t - b.t);
  // 한 자리 · 1 분 안에 모인 로봇 무리 = 한 번(두 로봇 짝마다 세면 16 대 · 650 회 하루에 2 만 번을 넘어 보고서가 저장되지 않았다 · LIST 30)
  const dock: DockCrowd[] = [], used = new Set<number>();
  for (let i = 0; i < ends.length; i++) {
    if (used.has(i)) continue;
    const A = ends[i]; let B: typeof A | null = null; const near: number[] = [];
    for (let j = i + 1; j < ends.length && ends[j].t - A.t <= DOCK_S * 1000; j++) {
      const C = ends[j];
      if (C.l.floor !== A.l.floor || d2(A.at, C.at) > DOCK_M) continue;
      near.push(j);
      if (!B && C.l.robot !== A.l.robot) B = C;
    }
    // 다른 로봇이 없으면 표본을 먹지 않음: A 0 초 · A 50 초 · B 100 초 = A 50 초부터 다시 보아 A/B 한 번(Codex 검증 30)
    if (B) { near.forEach((j) => used.add(j)); dock.push({ t: B.t, a: A.l.robot, b: B.l.robot, at: A.at, floor: A.l.floor }); }
  }
  // 배터리: 출동마다 가득(충전소에서 나감 · 설계 규칙) · 끝 = 100 - 모드 분당 소모 × 칸 분
  const runs: DayRun[] = legs.map((l) => { const min = (l.t1 - l.t0) / 60000;
    return { slot: l.slot, robot: l.robot, scenario: l.scenario, start: l.t0, end: l.t1, minutes: Math.round(min * 10) / 10, endBattery: Math.round((100 - l.batPerMin * min) * 10) / 10, walk_m: Math.round(l.cum[l.cum.length - 1]) }; });
  const by = new Map<string, DayRun[]>(); for (const r of runs) by.set(r.robot, [...(by.get(r.robot) ?? []), r]);
  const loads: RobotLoad[] = [...by].map(([robot, rs]) => ({ robot, runs: rs.length, hours: Math.round(rs.reduce((s, r) => s + r.minutes, 0) / 6) / 10, minEndBattery: rs.length ? Math.min(...rs.map((r) => r.endBattery)) : null }));
  return { from, to, legs, runs, conflicts, dock, loads, lowBattery: runs.filter((r) => r.endBattery < LOW_BAT).length, skipped };
}

/** 그 시각에 칸 안에 있는 로봇들의 자리(지도 위 점) */
export function robotsAt(r: DayResult, t: number) {
  return r.legs.flatMap((l) => { const p = posAt(l, t); return p ? [{ robot: l.robot, floor: l.floor, at: p.at, moving: p.moving, slot: l.slot }] : []; });
}

/** 승인 운영일 시작 시(07:00 → 다음 07:00 · 일정 정본 07–19 · 19–07) */
export const OPS_HOUR = 7;
const OPS_OFF = 9 * 3600_000;   // 운영일 기준 Asia/Seoul(+09:00 · 일광 절약 없음) · 정본 rehearsereport OPS_TZ
/** 그 시각이 든 운영일 [시작, 끝) ms · 서울 07 시 앞이면 어제 07:00 부터. 단말 시간대(UTC 등)와 무관(Codex 검증 2: UTC 단말 예행이 현지 07 시로 저장돼 실제 조회와 9 시간 어긋남) */
export function opsDay(now = Date.now()): [number, number] {
  const k = new Date(now + OPS_OFF), h = k.getUTCHours() < OPS_HOUR ? -1 : 0;
  const a = Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate() + h, OPS_HOUR) - OPS_OFF;
  return [a, a + 864e5];
}
/** 하루 모의 실행이 돌 운영일: 이어 온 재생이면 그 재생의 운영일, 오른쪽 입력이 있으면 그 시작이 든 서울 운영일, 없으면 지금.
 *  서버 실제 집계는 그 기간에 시작한 실행만 세므로 입력 시작 기준(Codex 검증 3: UTC 단말 22:30 입력 = 서울 다음 날 07:30 이 전날 예행에 저장됨) */
export function rehearseOpsDay(draftStart?: string | null, backT0?: number | null, now = Date.now()): [number, number] {
  if (backT0 != null) return opsDay(backT0);
  const d = draftStart ? Date.parse(draftStart) : NaN;
  return opsDay(Number.isFinite(d) ? d : now);
}
export { OPS_TZ, opsDate } from './rehearsereport';

export type FleetState = 'on' | 'wait' | 'done';
/** 그 시각 모든 로봇(하루에 칸이 있는 로봇)의 자리와 상태: on = 칸 안(이동 · 작업) · wait = 다음 칸을 기다림(지난 칸 끝 자리, 처음이면 첫 칸 출발 자리) · done = 오늘 칸을 다 끝냄(마지막 칸 끝 자리) */
export function fleetAt(r: DayResult, t: number) {
  const by = new Map<string, Leg[]>(); for (const l of r.legs) by.set(l.robot, [...(by.get(l.robot) ?? []), l]);
  return [...by].map(([robot, ls]) => {
    const cur = ls.find((l) => t >= l.t0 && t < l.t1);   // 칸 끝 시각 = 끝난 것(마지막 칸 끝에서 「임무 중」 으로 남지 않게)
    if (cur) { const p = posAt(cur, t)!; return { robot, floor: cur.floor, at: p.at, moving: p.moving, state: 'on' as FleetState, slot: cur.slot }; }
    const prev = ls.filter((l) => l.t1 <= t).pop(), next = ls.find((l) => l.t0 > t), l = prev ?? next!;
    return { robot, floor: l.floor, at: prev ? prev.pts[prev.pts.length - 1] : next!.pts[0], moving: false, state: (next ? 'wait' : 'done') as FleetState, slot: l.slot };
  });
}

/** 모든 로봇이 쉬는 시간(어느 칸도 돌지 않음) [시작, 끝] · min 분보다 짧은 틈은 뺌 */
export function idleSpans(r: DayResult, from: number, to: number, minMin = 30): [number, number][] {
  const iv = r.runs.map((x) => [Math.max(from, x.start), Math.min(to, x.end)] as [number, number]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = []; let at = from;
  for (const [a, b] of iv) { if (a > at) out.push([at, a]); at = Math.max(at, b); }
  if (to > at) out.push([at, to]);
  return out.filter(([a, b]) => b - a >= minMin * 60_000);
}

// 로봇 탭 지도 칸 · 임무 칸의 임무 경로. 서버 값만 쓴다:
// 진행 = 실시간 state.run(없으면 목록 current_run), 임무 이름 = 목록 current_run.scenario_name,
// 경로 = 목록 current_run.assignment_id 와 id 가 같은 배정이 있으면 그 배정, 없으면(배포 전 서버 · 못 찾음) 이 로봇의 ACTIVE 배정 가운데
// 그 이름과 같은 것이 꼭 하나일 때 그 배정. 그 배정 판(효력 판)의 시나리오 지점들. 이름이 겹치거나 없으면 경로를 그리지 않고 까닭을 남긴다.
// (W32 11/30: 운영 서버에 같은 이름 ACTIVE 배정이 넷이라 이름만으로는 늘 못 골랐음)
// 고르는 차례(W33): current_run.scenario_id + scenario_version 이 다 있으면 그 판(실행 시작 판 · 시뮬 배정 null 도) → 못 받으면 assignment_id 배정(효력 판) → 이름 하나
import { useEffect, useState } from 'react';
import type { Progress, RunSnapshot, Scenario, ScenarioWaypoint } from '../../../../contracts/ts';
import { api } from '../../api';
import type { Robot } from '../../fake';

const DONE = ['COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'];
/** 실행이 어느 배정 · 시나리오 판인지(current_run 의 id 들 · 없거나 null 이면 키 없음) */
export type RunIds = { assignment?: string | null; version?: string | null; scenario?: string | null; scenarioVersion?: number | null };
export type Run = { name: string; status: RunSnapshot['status'] | 'ABORTED'; progress: Progress } & RunIds;

/** 지금 도는 임무(끝난 것 · 없음 = null). 진행은 실시간 값이 먼저 */
export function runOf(r: Robot, live: RunSnapshot | null | undefined): Run | null {
  const cur = r.run;
  if (!cur || DONE.includes(cur.status)) return null;
  if (live && DONE.includes(live.status)) return null;
  return { name: cur.scenario_name, status: live?.status ?? cur.status, progress: live?.progress ?? cur.progress, ...(cur.assignment_id ? { assignment: cur.assignment_id } : {}), ...(cur.scenario_version_id ? { version: cur.scenario_version_id } : {}),
    ...(cur.scenario_id ? { scenario: cur.scenario_id } : {}), ...(cur.scenario_version != null ? { scenarioVersion: cur.scenario_version } : {}) };
}

/** 임무 전 = 목록 current_run 도 실시간 run 도 끝나지 않은 것이 없음(끝남 = COMPLETED · FAILED · CANCELED · ABORTED).
 *  그때는 로봇 탭 · 폰 가로 조종의 「지도」 보기 단추 · 작은 지도 칸을 뺀다. 모든 로봇(실기 · 시뮬 · 데모) 같은 규칙
 *  (팀장 11:02 「기준을 '임무전' 인 상태는 지도 탭을 뺀다로 하자. 임무 중은 지도를 쓰잖아」 · W48) */
export const beforeRun = (r: Robot, live: RunSnapshot | null | undefined): boolean => !runOf(r, live) && !(live && !DONE.includes(live.status));

export type Route = { wps: ScenarioWaypoint[]; finish?: Scenario['finish'] } | { why: string };
/** 이 로봇 · 임무의 경로. ids = runOf 의 id 들(실행 판 → 배정 id → 이름 차례). 로봇 탭 useRoute 와 관제 지도 보기 동선이 같이 쓴다 */
export async function routeOf(robot: string, name: string, cancel?: AbortSignal, ids?: RunIds | null): Promise<Route> {
  if (ids?.scenario && ids.scenarioVersion != null) {
    try {
      const s = await api.plan('scenarios', ids.scenario, ids.scenarioVersion, cancel) as Scenario;
      return { wps: s.waypoints, finish: s.finish };
    } catch { /* 404 등 · 아래 배정 · 이름으로 */ }
  }
  const aid = ids?.assignment;
  try {
    const l = await api.assignments(robot, cancel);
    const byId = aid ? l.find((a) => a.id === aid && a.scenario_id) : undefined;
    const hit = byId ? [byId] : l.filter((a) => a.status === 'ACTIVE' && a.scenario_id && a.scenario_name === name);
    if (hit.length !== 1) return { why: hit.length ? '같은 이름의 배정이 여럿이라 경로를 고를 수 없습니다' : '이 임무의 배정을 찾지 못했습니다' };
    const a = hit[0], v = a.effective_scenario_version ?? a.scenario_version;
    const s = await api.plan('scenarios', a.scenario_id!, v ?? null, cancel) as Scenario;
    return { wps: s.waypoints, finish: s.finish };
  } catch { return { why: '경로를 받지 못했습니다' }; }
}
/** 경로 지점(받는 중 = null). ids 가운데 하나라도 바뀌면 다시 받음 */
export function useRoute(robot: string, name: string | null, cancel?: AbortSignal, ids?: RunIds | null): Route | null {
  const { assignment: aid, version: vid, scenario: sid, scenarioVersion: sv } = ids ?? {};
  const [x, setX] = useState<Route | null>(null);
  useEffect(() => {
    setX(null);
    if (!name) return;
    let live = true;
    routeOf(robot, name, cancel, { assignment: aid, version: vid, scenario: sid, scenarioVersion: sv }).then((r) => { if (live) setX(r); });
    return () => { live = false; };
  }, [robot, name, aid, vid, sid, sv]);
  return x;
}

/** 다음 지점 번호(0부터) = 끝낸 수. 지점 수와 진행 총수가 다르면 어느 지점인지 모름(null) */
export const nextIdx = (p: Progress, n: number) => (p.total === n && p.done < n ? p.done : null);

/** 남은 직선 거리(m): 지금 자리 → 다음 지점 → … 끝, 이 판 위 지점만. 다른 판 지점이 남았으면 more */
export function remaining(at: { x: number; y: number }, wps: ScenarioWaypoint[], from: number, vid: string) {
  let m = 0, p = at, more = false;
  for (const w of wps.slice(from)) {
    if (w.map_version_id !== vid) { more = true; continue; }
    m += Math.hypot(w.x - p.x, w.y - p.y); p = w;
  }
  return { m, more };
}

/** 받침 (으)로 */
export const ro = (s: string) => {
  const c = s.charCodeAt(s.length - 1) - 0xac00;
  return c < 0 || c > 11171 ? '로' : c % 28 === 0 || c % 28 === 8 ? '로' : '으로';
};

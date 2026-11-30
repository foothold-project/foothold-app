// 목표점 보내기 · 취소 · 상태 한 곳(W119). 약속 = app-lx /home/jay/data/foothold/GOAL-API-1201.md 판 1.1(00:42).
// 이름 · 모양이 바뀌면 이 파일만 고친다. 찍기 규칙은 goalpick.ts, 그림은 robotu4(지도 칸 · 큰 보기 3D)와 proto/tileview.
//  화면 → 서버: {t:'goal', robot_id, robot, lease_id, goal_id, frame, map_version_id, floor_id, x, y, yaw} · {t:'goal.cancel', robot_id, robot, goal_id}
//  서버 → 화면: {t:'goal.state', robot_id, goal_id, state, reason, path, remaining_m, policy} · 거절 = t:'reply' ok:false error.code(id 없으면 goal_id 로 짝)
// STOP · 리모컨 먼저 · 정지 잠금 · 조종권 규칙이 늘 이긴다: 화면은 STOP(새 STOP 차례) · 잠금 · 조종권 잃음을 보면 서버 답을 기다리지 않고 목표를 지운다.
import { useSyncExternalStore } from 'react';
import { rt } from './rt';
import type { IslandTone } from './proto/toasts';

export type GoalState = 'sent' | 'planning' | 'moving' | 'arrived' | 'cancelled' | 'failed';
export type GoalFrame = 'map' | 'odom';
/** 화면이 보낼 목표: 지도 좌표(m) · yaw rad 또는 null(경로 끝 방향 · 옛 pathYaw) */
export type GoalAsk = { frame: GoalFrame; map_version_id: string | null; floor_id: string | null; x: number; y: number; z?: number; yaw: number | null };
export type Goal = GoalAsk & {
  id: string; robot: string; state: GoalState; reason: string | null; why: string | null;
  path: [number, number][] | null; remaining: number | null; policy: string | null;
  /** 상태가 바뀐 때(ms) · 보낼 때의 STOP 차례 · 조종권 */ at: number; stopN: number | null; lease: string;
};
/** 끝난 목표의 섬 글이 머무는 시간(옛 안내 4 초) · 길 찾는 중 겹쳐 누름 막기 상한(답이 없으면 이 뒤 새로 찍을 수 있음) */
export const GOAL_END_MS = 4000, GOAL_BUSY_MS = 10000;

/** 섬 한 줄(옛 main.js GOAL_END 글을 목표점 낱말로) */
export const GOAL_TEXT = {
  planning: '목표점 길 찾는 중',
  posture: '목표점 가기 전 먼저 일어섭니다',
  moving: '목표점으로 가는 중',
  arrived: '목표점 도착',
  ended: '목표점 이동을 멈췄습니다',
} as const;
export const GOAL_REASON: Record<string, string> = {
  HAND: '손 조종으로 목표점을 취소했습니다',
  STOP: '정지(잠금)로 목표점을 취소했습니다',
  REMOTE: '리모컨이 잡아 목표점을 취소했습니다',
  REMOTE_HELD: '리모컨이 잡아 목표점을 취소했습니다',
  LEASE_LOST: '조종권을 잃어 목표점을 취소했습니다',
  REPLACED: '새 목표점으로 바꿨습니다',
  CANCELLED: '목표점을 지웠습니다',
  BLOCKED: '막혀서 멈췄습니다',
  STALL: '나아가지 못해 멈췄습니다',
  ZONE: '접근 금지 구역 앞에서 멈췄습니다',
  NO_PATH: '갈 수 있는 길이 없습니다',
  NO_POSE: '로봇 위치를 몰라 목표점으로 갈 수 없습니다',
  MAP_MISMATCH: '로봇 지도 판이 달라 목표점으로 갈 수 없습니다',
  LATCHED: '정지 잠금 중입니다 · 잠금을 푼 뒤 다시 찍으세요',
};
/** 남은 거리 한 줄(옛 「찍은 곳으로 가는 중 · … m」 은 소수 한 자리) */
export const movingText = (m: number | null) => (m == null || !Number.isFinite(m) ? GOAL_TEXT.moving : `${GOAL_TEXT.moving} · 남은 ${m.toFixed(1)} m`);

const goals = new Map<string, Goal>(), subs = new Set<() => void>();
let ver = 0;
const emit = () => { ver++; for (const f of subs) f(); };
const put = (g: Goal) => { goals.set(g.robot, g); emit(); };
export const goalOf = (robot: string) => goals.get(robot) ?? null;
const live = (g: Goal | null): g is Goal => !!g && (g.state === 'sent' || g.state === 'planning' || g.state === 'moving');
/** 지도 · 3D 에 그릴 목표(가는 중 · 길 찾는 중만). 끝난 것은 섬 글만 */
export const activeGoal = (robot: string) => { const g = goalOf(robot); return live(g) ? g : null; };
/** 앞 목표 길을 찾는 중(옛 busy): 겹쳐 누름 거절 */
export const goalBusy = (robot: string, now = performance.now()) => { const g = goalOf(robot); return !!g && (g.state === 'sent' || g.state === 'planning') && now - g.at < GOAL_BUSY_MS; };
const uuid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `g-${Date.now()}-${Math.random().toString(16).slice(2)}`);

/** 목표 하나 보내기(새 목표는 앞 목표를 바꿈 · 서버 REPLACED). 조종권이 없으면 보내지 않고 null. 돌려준 값 = goal_id */
export function sendGoal(robot: string, ask: GoalAsk): string | null {
  const l = rt.get(robot);
  if (!l.lease) return null;
  if (ask.frame === 'map' && (!ask.map_version_id || !ask.floor_id)) return null;   // map 이면 판 · 층 필수(판 1)
  const id = uuid();
  put({ ...ask, id, robot, state: 'sent', reason: null, why: null, path: null, remaining: null, policy: null, at: performance.now(), stopN: l.stop?.n ?? null, lease: l.lease });
  rt.goalSend({ t: 'goal', robot_id: robot, robot, lease_id: l.lease, goal_id: id, frame: ask.frame,
    map_version_id: ask.frame === 'map' ? ask.map_version_id : null, floor_id: ask.frame === 'map' ? ask.floor_id : null, x: ask.x, y: ask.y, yaw: ask.yaw }, (why, code) => {
    if (why == null) return;
    refuse(robot, id, code ?? null, why);
  });
  return id;
}
const refuse = (robot: string, id: string, code: string | null, why: string) => {
  const g = goalOf(robot); if (!g || g.id !== id || !live(g)) return;
  put({ ...g, state: 'failed', reason: code, why: (code && GOAL_REASON[code]) || why, at: performance.now() });
};
/** 화면이 지움(Esc · 지우기): 서버에 goal.cancel · 화면은 바로 지움 */
export function cancelGoal(robot: string) {
  const g = activeGoal(robot); if (!g) return false;
  rt.goalSend({ t: 'goal.cancel', robot_id: robot, robot, goal_id: g.id }, () => {});
  put({ ...g, state: 'cancelled', reason: 'CANCELLED', why: null, at: performance.now() });
  return true;
}
/** 화면에서만 지움(STOP · 잠금 · 조종권 잃음 · 리모컨: 서버 · 로봇은 그 규칙으로 이미 멈춤) */
export function dropGoal(robot: string, reason: string) {
  const g = activeGoal(robot); if (!g) return false;
  put({ ...g, state: 'cancelled', reason, why: null, at: performance.now() });
  return true;
}

/** 받은 프레임(goal.state · goal_id 로 짝지은 거절 reply) */
export function onGoalFrame(m: unknown) {
  if (!m || typeof m !== 'object') return;
  const f = m as Record<string, unknown>, id = f.goal_id;
  if (typeof id !== 'string') return;
  const robot = typeof f.robot_id === 'string' ? f.robot_id : typeof f.robot === 'string' ? f.robot : [...goals.values()].find((g) => g.id === id)?.robot;
  if (!robot) return;
  const g = goalOf(robot); if (!g || g.id !== id) return;   // 앞 목표(REPLACED 등)의 늦은 프레임은 버림
  if (f.t === 'reply') {
    const e = f.error as { code?: unknown; message?: unknown } | undefined;
    if (f.ok === false) refuse(robot, id, typeof e?.code === 'string' ? e.code : null, typeof e?.message === 'string' ? e.message : GOAL_TEXT.ended);
    return;
  }
  if (!live(g)) return;   // 화면이 이미 지움(STOP · Esc): 늦은 moving 이 다시 살리지 않음
  const st = f.state;
  if (st !== 'planning' && st !== 'moving' && st !== 'arrived' && st !== 'cancelled' && st !== 'failed') return;
  const path = Array.isArray(f.path) && f.path.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) ? (f.path as [number, number][]).map((p) => [p[0], p[1]] as [number, number]) : null;
  const rem = typeof f.remaining_m === 'number' && Number.isFinite(f.remaining_m) ? f.remaining_m : null;
  put({ ...g, state: st, reason: typeof f.reason === 'string' ? f.reason : null, path: path ?? g.path, remaining: rem ?? (st === 'moving' ? g.remaining : null),
    policy: typeof f.policy === 'string' ? f.policy : g.policy, at: g.state === st ? g.at : performance.now() });
}
rt.onGoal(onGoalFrame);

/** 화면 규칙이 이김: 새 STOP · 정지 잠금 · 리모컨 · 조종권 잃음이면 서버 답 전에 지움 */
export function guardGoals() {
  for (const g of goals.values()) {
    if (!live(g)) continue;
    const l = rt.get(g.robot), s = l.state;
    if ((l.stop?.n ?? null) !== g.stopN || s?.latched === true) dropGoal(g.robot, 'STOP');
    else if (s?.remote_held === true) dropGoal(g.robot, 'REMOTE');
    else if (l.lease !== g.lease) dropGoal(g.robot, 'LEASE_LOST');
  }
}
rt.subscribe(guardGoals);

/** 섬 한 줄 · 단계. 끝난 목표는 GOAL_END_MS 동안만 */
export function goalLine(g: Goal | null, now = performance.now()): { text: string; tone: IslandTone } | null {
  if (!g) return null;
  switch (g.state) {
    case 'sent': return { text: GOAL_TEXT.planning, tone: 'lease' };
    case 'planning': return { text: g.reason === 'POSTURE' ? GOAL_TEXT.posture : GOAL_TEXT.planning, tone: 'lease' };
    case 'moving': return { text: movingText(g.remaining), tone: 'lease' };
  }
  if (now - g.at >= GOAL_END_MS) return null;
  if (g.state === 'arrived') return { text: GOAL_TEXT.arrived, tone: 'done' };
  return { text: g.why ?? (g.reason && GOAL_REASON[g.reason]) ?? GOAL_TEXT.ended, tone: g.reason === 'REPLACED' || g.reason === 'CANCELLED' ? 'lease' : 'caution' };
}

/** 이 로봇 목표(바뀌면 다시 그림) */
export function useGoal(robot: string) {
  useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => ver);
  return goalOf(robot);
}
/** 시험용: 모두 비움 */
export const resetGoals = () => { goals.clear(); emit(); };

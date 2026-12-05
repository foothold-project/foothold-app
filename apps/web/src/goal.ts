// 목표점 보내기 · 취소 · 상태 한 곳(W119). 약속 = app-lx /home/jay/data/foothold/GOAL-API-1201.md 판 1.2(01:10 · 여러 점 · 도착은 잠금 아님).
// 이름 · 모양이 바뀌면 이 파일만 고친다. 찍기 규칙은 goalpick.ts, 그림은 robotu4(지도 칸 · 큰 보기 3D)와 proto/tileview.
//  화면 → 서버: {t:'goal', robot_id, robot, lease_id, goal_id, frame, map_version_id, floor_id, x, y, yaw, append} · {t:'goal.cancel', robot_id, robot, goal_id}
//  서버 → 화면: {t:'goal.state', robot_id, goal_id, state, reason, path, remaining_m, policy, marks, index} · 거절 = t:'reply' ok:false error.code(id 없으면 goal_id 로 짝)
//  이어 찍기(옛 main.js addMark: 가는 중에 또 찍으면 마지막 목적지 뒤에 줄 세움 · 옛 selftest appendedGoal) = 가는 중(moving)에 찍으면 append:true.
//  목록 goal_id 는 처음 것 하나 · 이어 붙인 요청의 goal_id 는 거절 짝 맞춤에만 씀(판 1.2).
// STOP · 리모컨 먼저 · 정지 잠금 · 조종권 규칙이 늘 이긴다: 화면은 STOP(새 STOP 차례) · 잠금 · 조종권 잃음을 보면 서버 답을 기다리지 않고 목표를 지운다.
import { useSyncExternalStore } from 'react';
import { rt } from './rt';
import type { IslandTone } from './proto/toasts';
import { LATCH_LINE } from './stopcopy';

export type GoalState = 'sent' | 'planning' | 'moving' | 'arrived' | 'cancelled' | 'failed';
export type GoalFrame = 'map' | 'odom';
/** 찍은 점 하나(판 1.2 marks) · req = 이 점을 붙인 요청 goal_id(이어 붙임 거절 때 그 점만 뺌) */
export type GoalMark = { x: number; y: number; z?: number; yaw: number | null; state: 'passed' | 'current' | 'pending'; req?: string };
/** 화면이 보낼 목표: 지도 좌표(m) · yaw rad 또는 null(경로 끝 방향 · 옛 pathYaw) */
export type GoalAsk = { frame: GoalFrame; map_version_id: string | null; floor_id: string | null; x: number; y: number; z?: number; yaw: number | null };
export type Goal = GoalAsk & {
  id: string; robot: string; state: GoalState; reason: string | null; why: string | null;
  path: [number, number][] | null; remaining: number | null; policy: string | null;
  /** 판 1.5: 에이전트가 고른 목표 길 항법(hipan · grid)과 까닭(nav_why). 옛 서버 · 에이전트는 없음 */ nav?: string | null; navWhy?: string | null;
  /** 점 목록 · 지금 가는 점 · 이어 붙인 요청 id · 이어 붙임 거절 글(섬 한 줄 GOAL_END_MS 동안) */ marks: GoalMark[]; index: number; reqs: string[]; note: { text: string; at: number } | null;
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
  REMOTE: '리모컨이 가져감 · 목표 멈춤',
  REMOTE_HELD: '리모컨이 가져감 · 목표 멈춤',
  LEASE_LOST: '조종권을 잃어 목표점을 취소했습니다',
  REPLACED: '새 목표점으로 바꿨습니다',
  CANCELLED: '목표점을 지웠습니다',
  BLOCKED: '막혀서 멈췄습니다',
  STALL: '나아가지 못해 멈췄습니다',
  ZONE: '접근 금지 구역 앞에서 멈췄습니다',
  // 판 1.3(app-lx 01:27): 섬 한 줄 짧은 말(가는 중 moving + reason 도 같은 글 · 목록은 그대로)
  NO_PATH: '길 없음',
  NO_POSE: '위치 모름',
  MAP_MISMATCH: '다른 지도',
  NO_MAP: '이 층 점유판 없음',   // 판은 맞고 에이전트가 이 층 점유판을 못 읽음(Codex 재검증 05:02 · 예전엔 MAP_MISMATCH)
  LATCHED: LATCH_LINE,   // 자세 · 동작 LATCHED 와 같은 글 하나(mai 01:39)
  BAD_GOAL_OUTPUT: '목표 값 이상 · 멈춤',
  LINK_LOST: '연결 끊김 · 목표 멈춤',   // 가는 중 연결 끊김(mai 01:59): 잠금 없음 · 조종권 그대로 · 다시 붙어도 저절로 가지 않음 · 새로 찍어야 함   // 정책 목표 출력이 범위 밖 · NaN(app-lx 01:41): 선 채 · 잠금 없음 · 조종권 그대로 · 막대 입력 바로 됨
};
/** 판 1.5(HiPAN 묶음 12/05): START 목표가 HiPAN 대신 격자 길로 가는 까닭 한 줄. AME-2 · 직접 조종은 원래 격자라 말하지 않음 */
export function navLine(nav: string | null | undefined, why: string | null | undefined): string | null {
  if (nav !== 'grid' || !why || !why.startsWith('hipan_') || why.startsWith('hipan_gait_')) return null;
  const cause = why === 'hipan_not_installed' ? 'HiPAN 모델 없음'
    : why === 'hipan_sha_mismatch' ? 'HiPAN 모델 판 다름'
    : why.startsWith('hipan_load_') ? 'HiPAN 모델 못 읽음'
    : why === 'hipan_no_map' ? 'HiPAN 지도 없음'
    : why === 'hipan_stall' ? 'HiPAN 진척 없음'
    : 'HiPAN 관측 없음';   // hipan_obs · hipan_obs_missing · hipan_obs_unwired_real
  return `격자 길 (${cause})`;
}
/** 이어 붙인 요청이 failed 로 끝남(판 1.3 · 그 요청 goal_id): 가는 목록은 그대로 · 글만 이 표가 먼저 */
export const GOAL_APPEND_REASON: Record<string, string> = { LEASE_LOST: '조종권 바뀜' };
/** 남은 거리 한 줄(옛 「찍은 곳으로 가는 중 · … m」 은 소수 한 자리) · 점이 둘 이상이면 「목표점 2/3 · 남은 X.X m」(조정 01:12 · 짧게) */
export const movingText = (m: number | null, at = 0, of = 1) => {
  const head = of > 1 ? `목표점 ${Math.min(at, of - 1) + 1}/${of}` : GOAL_TEXT.moving;
  return m == null || !Number.isFinite(m) ? head : `${head} · 남은 ${m.toFixed(1)} m`;
};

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

/** 이어 붙일 목록: 가는 중(moving)이고 같은 틀 · 판 · 층(옛 going() = 가는 중 · 점 있음) */
const appendTo = (robot: string, ask: GoalAsk) => {
  const g = goalOf(robot);
  return g && g.state === 'moving' && g.frame === ask.frame && g.map_version_id === ask.map_version_id && g.floor_id === ask.floor_id ? g : null;
};
/** 목표 하나 보내기. 가는 중이면 목록 끝에 이어 붙임(append:true · 가는 점은 끊지 않음), 아니면 새 목록(append:false · 앞 목록 REPLACED).
 *  조종권이 없으면 보내지 않고 null. 돌려준 값 = 이 요청 goal_id */
/** 목표 높이 z 를 보내는 몸에 실을지(판 1.4 · app-lx 03:14). 새 서버가 8830 에 올라가기 전엔 false: 지금 계약(extra forbid)은 모르는 칸이면 목표째 거절 */
export const GOAL_SEND_Z = false;
export function sendGoal(robot: string, ask: GoalAsk): string | null {
  const l = rt.get(robot);
  if (!l.lease) return null;
  if (ask.frame === 'map' && (!ask.map_version_id || !ask.floor_id)) return null;   // map 이면 판 · 층 필수(판 1)
  const id = uuid(), list = appendTo(robot, ask), mark: GoalMark = { x: ask.x, y: ask.y, z: ask.z, yaw: ask.yaw, state: list ? 'pending' : 'current', req: id };
  if (list) put({ ...list, marks: [...list.marks, mark], reqs: [...list.reqs, id] });
  else put({ ...ask, id, robot, state: 'sent', reason: null, why: null, path: null, remaining: null, policy: null, at: performance.now(), stopN: l.stop?.n ?? null, lease: l.lease,
    marks: [mark], index: 0, reqs: [], note: null });
  rt.goalSend({ t: 'goal', robot_id: robot, robot, lease_id: l.lease, goal_id: id, frame: ask.frame,
    map_version_id: ask.frame === 'map' ? ask.map_version_id : null, floor_id: ask.frame === 'map' ? ask.floor_id : null, x: ask.x, y: ask.y, ...(GOAL_SEND_Z && Number.isFinite(ask.z) ? { z: ask.z } : {}), yaw: ask.yaw, append: !!list }, (why, code) => {
    if (why == null) return;
    if (list) unappend(robot, id, code ?? null, why); else refuse(robot, id, code ?? null, why);
  });
  return id;
}
/** 이어 붙임 거절: 그 점만 빼고 가던 목록은 그대로 · 섬 한 줄에 까닭 */
const unappend = (robot: string, req: string, code: string | null, why: string) => {
  const g = goalOf(robot); if (!g || !g.reqs.includes(req)) return;
  put({ ...g, marks: g.marks.filter((m) => m.req !== req), reqs: g.reqs.filter((x) => x !== req), note: { text: (code && (GOAL_APPEND_REASON[code] ?? GOAL_REASON[code])) || why, at: performance.now() } });
};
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
/** Delete(팀장 12/05 19:46): 쌓인 목표 가운데 가장 늦게 찍은 점만 뺌(또 누르면 그 앞 점). 남은 점이 지금 가는 점 하나면 목록째 취소.
 *  서버 → 에이전트 goal.cancel last:true 가 같은 점을 빼고(아직 길 찾는 이어 붙인 점이 먼저) 새 marks 를 돌려준다 */
export function popGoal(robot: string) {
  const g = activeGoal(robot); if (!g) return false;
  if (g.marks.length - 1 <= g.index) return cancelGoal(robot);
  const last = g.marks[g.marks.length - 1];
  rt.goalSend({ t: 'goal.cancel', robot_id: robot, robot, goal_id: g.id, last: true }, () => {});
  put({ ...g, marks: g.marks.slice(0, -1), reqs: last.req ? g.reqs.filter((x) => x !== last.req) : g.reqs });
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
  const robot = typeof f.robot_id === 'string' ? f.robot_id : typeof f.robot === 'string' ? f.robot : [...goals.values()].find((g) => g.id === id || g.reqs.includes(id))?.robot;
  if (!robot) return;
  const g = goalOf(robot); if (!g) return;
  if (f.t === 'reply') {
    const e = f.error as { code?: unknown; message?: unknown } | undefined, code = typeof e?.code === 'string' ? e.code : null, msg = typeof e?.message === 'string' ? e.message : GOAL_TEXT.ended;
    if (f.ok === false && g.id === id) refuse(robot, id, code, msg);
    else if (f.ok === false && g.reqs.includes(id)) unappend(robot, id, code, msg);
    return;
  }
  // 판 1.3: 이어 붙인 요청이 그 요청 goal_id 로 failed(LEASE_LOST 등) = 그 점만 빼고 가던 목록은 그대로 · 섬 한 줄
  if (g.id !== id && g.reqs.includes(id) && f.state === 'failed') { unappend(robot, id, typeof f.reason === 'string' ? f.reason : null, GOAL_TEXT.ended); return; }
  if (g.id !== id) return;   // 앞 목록(REPLACED 등)의 늦은 프레임 · 이어 붙인 요청 id 로 온 상태는 버림(목록 goal_id 하나)
  if (!live(g)) return;   // 화면이 이미 지움(STOP · Esc): 늦은 moving 이 다시 살리지 않음
  const st = f.state;
  if (st !== 'planning' && st !== 'moving' && st !== 'arrived' && st !== 'cancelled' && st !== 'failed') return;
  const path = Array.isArray(f.path) && f.path.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) ? (f.path as [number, number][]).map((p) => [p[0], p[1]] as [number, number]) : null;
  const rem = typeof f.remaining_m === 'number' && Number.isFinite(f.remaining_m) ? f.remaining_m : null;
  const marks = Array.isArray(f.marks) ? marksOf(f.marks, g) : g.marks, index = typeof f.index === 'number' && Number.isInteger(f.index) ? f.index : Math.max(0, marks.findIndex((m) => m.state === 'current'));
  const reason = typeof f.reason === 'string' ? f.reason : null;
  // 판 1.3: 가는 중(moving)에 reason(NO_PATH · MAP_MISMATCH · NO_POSE · LATCHED …) = 이어 붙인 점을 받지 않음 → 섬 한 줄(GOAL_END_MS) · 목록 · marks 는 서버 것 그대로
  //  서버 marks 에 없는 화면 쪽 기다리는 점(이어 붙인 점) 가운데 가장 앞 것이 받지 않은 점 → 그 점만 뺌(남겨 두면 가지 않을 점이 그려진 채 남음)
  const note = st === 'moving' && reason ? { text: GOAL_REASON[reason] ?? GOAL_TEXT.ended, at: performance.now() } : g.note;
  const got = Array.isArray(f.marks) ? parseMarks(f.marks).length : marks.length;
  const drop = st === 'moving' && reason && Array.isArray(f.marks) ? marks.slice(got).find((m) => m.req)?.req : undefined;
  put({ ...g, state: st, reason, path: path ?? g.path, remaining: rem ?? (st === 'moving' ? g.remaining : null),
    policy: typeof f.policy === 'string' ? f.policy : g.policy, at: g.state === st ? g.at : performance.now(), index, note,
    nav: typeof f.nav === 'string' ? f.nav : g.nav ?? null, navWhy: typeof f.nav === 'string' ? (typeof f.nav_why === 'string' ? f.nav_why : null) : g.navWhy ?? null,
    marks: drop ? marks.filter((m, i) => i < got || m.req !== drop) : marks, reqs: drop ? g.reqs.filter((x) => x !== drop) : g.reqs });
}
/** 받은 marks(판 1.2): 틀린 줄은 버리고, 아직 서버가 모르는 이어 붙인 점(화면에 먼저 둔 pending)은 끝에 남김 */
const parseMarks = (raw: unknown[]) => raw.flatMap((m): GoalMark[] => {
  const o = m as Record<string, unknown>;
  if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.y) || (o.state !== 'passed' && o.state !== 'current' && o.state !== 'pending')) return [];
  const z = typeof o.z === 'number' && Number.isFinite(o.z) && Math.abs(o.z) <= 10000 ? o.z : undefined;   // 판 1.4 선택 칸 z(m · ±10000)
  return [{ x: o.x as number, y: o.y as number, ...(z !== undefined ? { z } : {}), yaw: Number.isFinite(o.yaw) ? (o.yaw as number) : null, state: o.state }];
});
function marksOf(raw: unknown[], g: Goal): GoalMark[] {
  const got = parseMarks(raw);
  const extra = g.marks.slice(got.length).filter((m) => m.state === 'pending' && m.req);
  // 표지 높이: 서버가 돌려준 z 가 먼저, 없으면(시뮬 · 옛 서버) 화면이 고른 z(W130)
  return [...got.map((m, i) => ({ ...m, z: m.z ?? g.marks[i]?.z, req: g.marks[i]?.req })), ...extra];
}
rt.onGoal(onGoalFrame);

/** 화면 규칙이 이김: 새 STOP · 정지 잠금 · 리모컨 · 조종권 잃음이면 서버 답 전에 지움 */
export function guardGoals() {
  for (const g of goals.values()) {
    if (!live(g)) continue;
    const l = rt.get(g.robot), s = l.state;
    if (rt.link().at !== 'open') dropGoal(g.robot, 'LINK_LOST');   // 내 소켓이 끊김: failed LINK_LOST 프레임이 못 올 수 있어 화면에서 먼저 지움(목록 · 점 · 길 · 고리)
    else if ((l.stop?.n ?? null) !== g.stopN || s?.latched === true) dropGoal(g.robot, 'STOP');
    else if (s?.remote_held === true) dropGoal(g.robot, 'REMOTE');
    else if (l.lease !== g.lease) dropGoal(g.robot, 'LEASE_LOST');
  }
}
rt.subscribe(guardGoals);

/** 그릴 점들: 도착이면 마지막 점 = arrived(가운데 체크 · 빛기둥) · 나머지 지남 */
export const drawMarks = (g: Goal): (Omit<GoalMark, 'state'> & { state: GoalMark['state'] | 'arrived' })[] =>
  g.state === 'arrived' ? g.marks.map((m, i) => ({ ...m, state: i === g.marks.length - 1 ? 'arrived' : 'passed' })) : g.marks;
/** 섬 한 줄 · 단계. 끝난 목표는 GOAL_END_MS 동안만 */
export function goalLine(g: Goal | null, now = performance.now()): { text: string; tone: IslandTone } | null {
  if (!g) return null;
  switch (g.state) {
    case 'sent': return { text: GOAL_TEXT.planning, tone: 'lease' };
    case 'planning': return { text: g.reason === 'POSTURE' ? GOAL_TEXT.posture : GOAL_TEXT.planning, tone: 'lease' };
    case 'moving': {
      if (g.note && now - g.note.at < GOAL_END_MS) return { text: g.note.text, tone: 'caution' };
      const nav = navLine(g.nav, g.navWhy);   // HiPAN 모델 없음 등으로 격자 길: 가는 줄 뒤에 까닭을 붙인다
      return { text: nav ? `${movingText(g.remaining, g.index, g.marks.length)} · ${nav}` : movingText(g.remaining, g.index, g.marks.length), tone: 'lease' };
    }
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

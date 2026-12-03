// 목표점 찍기 규칙 한 곳(W119 · 팀장 12/01 00:37 「예전 앱 우클릭 → 목표점 이동을 그대로 옮겨」). 화면 그림 · 보내기와 떨어진 순수 계산만.
// 옛 정본: mobile/sim/main.js goTo(찍은 점 거르기 순서 · 안내 글) · 누름 판정(8 px · 0.5 s) · mobile/sim/walk-surface.js pick(광선 위 첫 바닥 고르기).
// 옛 앱은 왼쪽 짧은 누름이었고 새 앱은 PC 우클릭 · 폰 길게 누름(팀장 지시). 끌기 문턱(8 px)과 시간(0.5 s)은 옛 값 그대로.
// 좌표: 지도 좌표(m · x 오른쪽 · y 위 · z 높이 위). three(y 위)에서 오는 값은 부르는 쪽이 바꿔 넘긴다.

import { LATCH_LINE } from './stopcopy';

/** 옛 main.js: 「8 px · 0.5 s 안 짧은 누름만 목표」 */
export const TAP_PX = 8, TAP_MS = 500;
/** 폰 길게 누름(옛 앱에 없던 손짓): 옛 짧은 누름 끝(0.5 s)부터 길게 누름. 같은 8 px 안에 머물러야 함 */
export const LONG_MS = TAP_MS;
/** 옛 walk-surface.js: 45° 보다 가파른 면 거절 · 바닥 높이 맞춤 허용 차 · 따라가기 시점의 카메라 앞 30 cm 벽은 보지 않음 */
export const MIN_UP = Math.SQRT1_2, SUPPORT_TOL = 0.05, NEAR_FOLLOW = 0.3;

/** 옛 안내 글(main.js say). 옛 글의 긴 줄표는 「 · 」 로(산출물 규칙) */
export const PICK_NOTE = {
  floor: '걸을 수 있는 바닥을 찍으세요',
  steep: '벽·천장·가파른 면으로는 갈 수 없습니다',
  outside: '지도 밖은 갈 수 없습니다',
  blocked: '장애물·모르는 칸이라 갈 수 없습니다',
  level: '지금 층의 걸을 수 있는 바닥을 찍으세요',
  busy: '길 찾는 중입니다 · 잠시 뒤 찍으세요',
  stopped: LATCH_LINE,   // 정지 잠금 한 줄 하나(mai 01:39 · W123)
  remote: '리모컨이 조종 중이라 목표점을 보낼 수 없습니다',
  nomap: '지도 위치가 없어 목표점을 고를 수 없습니다',
} as const;

/** 광선이 맞힌 면 하나. up = 면 바깥 법선의 위 성분(뒤집지 않음 · 아랫면은 음수). key = 같은 물체(옛 geom) */
export type Hit = { x: number; y: number; z: number; up: number; distance: number; key: unknown };

/** 옛 walkSurface.pick 그대로: 광선 위 면을 가까운 순서로 보며
 *  - 카메라 앞 near 안의 벽(따라가기 카메라가 벽 뒤 · 안에 있을 때)은 그 물체째 건너뜀
 *  - 벽 · 가파른 면이면 그것을 돌려줌(벽 너머를 보지 않음 · 뒤에서 「가파른 면」 안내)
 *  - 그 자리 바닥 높이(floorAt)와 맞는 윗면이면 그것
 *  - 머리 위 물체(아랫면 · 바닥보다 높은 윗면)는 그 물체째 건너뜀(지붕 · 위층이 아래층 누름을 가로채지 않게)
 *  hits 는 가까운 순서(정렬은 여기서 다시 함) */
export function pickSurface(hits: readonly Hit[], floorAt: (x: number, y: number) => number, near = 0): Hit | null {
  const skip = new Set<unknown>();
  for (const p of [...hits].sort((a, b) => a.distance - b.distance)) {
    if (skip.has(p.key)) continue;
    if (p.distance < near && Math.abs(p.up) < MIN_UP) { skip.add(p.key); continue; }
    if (Math.abs(p.up) < MIN_UP) return p;
    const floor = floorAt(p.x, p.y);
    if (p.up >= MIN_UP && Number.isFinite(floor) && Math.abs(p.z - floor) <= SUPPORT_TOL) return p;
    if (p.up < 0 || (Number.isFinite(floor) && p.z > floor + SUPPORT_TOL)) skip.add(p.key);
    else return p;
  }
  return null;
}

/** 지도 판(지도 그림 칸 · ROS origin). free(칸) = 254(빈 칸)인가 · 못 읽었으면 null(칸 검사 없이 서버 NO_PATH 가 답함) */
export type Grid = { w: number; h: number; res: number; origin: readonly [number, number, number]; free: ((col: number, row: number) => boolean) | null };
/** 지도 좌표 → 그림 칸(행 0 = 위 · mapbase toPixel 과 같은 식) */
export function cellOf(g: Grid, x: number, y: number): [number, number] {
  const [ox, oy, yaw] = g.origin, dx = x - ox, dy = y - oy, c = Math.cos(yaw), s = Math.sin(yaw);
  return [Math.floor((c * dx + s * dy) / g.res), Math.floor(g.h - (-s * dx + c * dy) / g.res)];
}
/** 그림 칸(소수 px) → 지도 좌표(cellOf · toPixel 의 역) */
export function worldOf(g: Pick<Grid, 'h' | 'res' | 'origin'>, px: number, py: number): [number, number] {
  const [ox, oy, yaw] = g.origin, c = Math.cos(yaw), s = Math.sin(yaw), u = px * g.res, w = (g.h - py) * g.res;
  return [ox + c * u - s * w, oy + s * u + c * w];
}

export type PickIn = {
  /** 누른 자리가 그 보기 칸 안인가(옛: 칸 밖이면 아무것도 안 함) */ inView: boolean;
  /** 내 조종권 */ mine: boolean;
  /** 정지 잠금 */ latched: boolean;
  /** 리모컨이 쥠(리모컨 먼저) */ remote: boolean;
  /** 앞 목표의 길을 찾는 중(옛 busy · picking: 겹쳐 누름 거절) */ busy: boolean;
  /** 지도 판 · 층 · 위치가 있음 */ grid: Grid | null;
  /** 3D 보기: 광선 위 면 · 그 자리 바닥 높이 · 위에서 보기인가 · 그린 면 중 처음 맞은 것(가림 검사) · 층 천장.
   *  지도 보기(위에서 본 판 그림)는 없음 → 누른 지도 좌표 at 만 */
  ray?: { hits: readonly Hit[]; floorAt: (x: number, y: number) => number; top: boolean; front: { distance: number; up: number } | null; dirZ: number; ceiling?: number } | null;
  at?: { x: number; y: number } | null;
  /** at 이 없을 때 섬에 띄울 까닭(라이다 3D · lidarGoalWhy). 없으면 그냥 무시(옛 그대로) */
  atWhy?: string;
};
export type PickOut = { kind: 'ignore' } | { kind: 'lease' } | { kind: 'why'; why: string } | { kind: 'goal'; x: number; y: number; z: number };

export type PickRay = NonNullable<PickIn['ray']>;
/** 표면 집기 한 곳(W130 · 로봇 탭 목표점 · 임무 탭 3D 우클릭이 같이 씀): 광선 위 면 고르기(pickSurface) → 가림 → 가파름 순서는 옛 goTo 그대로.
 *  level = 고른 면이 그 자리 걸을 바닥 높이(5 cm 안 · 층 천장 아래)인가. 지도 칸 검사(지도 밖 · 장애물)는 부르는 쪽이 이 뒤에 */
export function surfaceGoal(r: PickRay): { hit: Hit; level: boolean } | { why: string } {
  const ceiling = r.ceiling ?? Infinity;
  const hit = pickSurface(r.hits.filter((h) => h.z < ceiling || !r.top), r.floorAt, r.top ? 0 : NEAR_FOLLOW);
  if (!hit) return { why: PICK_NOTE.floor };
  // 따라가기 시점: 그린 면 중 처음 맞은 것보다 고른 바닥이 (높이 차로 재어) 5 cm 넘게 뒤 = 가려진 바닥(지붕 · 물건 너머) → 거절
  if (!r.top && r.front && (hit.distance - r.front.distance) * Math.abs(r.dirZ) > SUPPORT_TOL) return { why: PICK_NOTE.floor };
  if (hit.up < MIN_UP) return { why: PICK_NOTE.steep };
  const support = r.floorAt(hit.x, hit.y);
  return { hit, level: !(hit.z >= ceiling || !Number.isFinite(support) || Math.abs(hit.z - support) > SUPPORT_TOL) };
}

/** 옛 goTo 거르기 순서 그대로(칸 밖 → 정지 → 길 찾는 중 → 광선 · 가림 → 가파름 → 지도 밖 → 장애물 칸 → 지금 층 바닥). 새 앱 몫: 조종권 · 리모컨 먼저 */
export function judgePick(o: PickIn): PickOut {
  if (!o.inView) return { kind: 'ignore' };
  if (!o.mine) return { kind: 'lease' };
  if (o.latched) return { kind: 'why', why: PICK_NOTE.stopped };
  if (o.remote) return { kind: 'why', why: PICK_NOTE.remote };
  if (o.busy) return { kind: 'why', why: PICK_NOTE.busy };
  const g = o.grid;
  if (!g) return { kind: 'why', why: PICK_NOTE.nomap };
  let x: number, y: number, z = NaN;
  if (o.ray) {
    const s = surfaceGoal(o.ray);
    if ('why' in s) return { kind: 'why', why: s.why };
    ({ x, y, z } = s.hit);
    if (!inGrid(g, x, y)) return { kind: 'why', why: PICK_NOTE.outside };
    if (g.free && !g.free(...cellOf(g, x, y))) return { kind: 'why', why: PICK_NOTE.blocked };
    if (!s.level) return { kind: 'why', why: PICK_NOTE.level };
  } else {
    if (!o.at) return o.atWhy ? { kind: 'why', why: o.atWhy } : { kind: 'ignore' };   // 라이다 3D 우클릭이 말 없이 사라지지 않게(팀장 12/03 21:19 241)
    ({ x, y } = o.at);
    if (!inGrid(g, x, y)) return { kind: 'why', why: PICK_NOTE.outside };
    if (g.free && !g.free(...cellOf(g, x, y))) return { kind: 'why', why: PICK_NOTE.blocked };
  }
  return { kind: 'goal', x, y, z };
}
/** 라이다 3D 우클릭 자리(로봇 기준 앞 · 왼쪽 m · lidar3d floorPick) → 지도 좌표: 서버 위치(loc)에 얹음. 위치 · 방향이 없으면 null(judgePick 이 조종권 먼저 보고 무시) */
export const lidarGoalAt = (loc: { x?: number | null; y?: number | null; yaw?: number | null } | null | undefined, p: { fwd: number; left: number } | null) => {
  if (!p || loc?.x == null || loc.y == null || loc.yaw == null) return null;
  const c = Math.cos(loc.yaw), s = Math.sin(loc.yaw);
  return { x: loc.x + c * p.fwd - s * p.left, y: loc.y + s * p.fwd + c * p.left };
};
/** 라이다 3D 우클릭이 지도 좌표가 되지 못한 까닭: 바닥 밖(하늘 · 지평선 위) = 바닥을 찍으라 · 서버 위치 · 방향 없음 = 지도 위치 없음. 되면 undefined */
export const lidarGoalWhy = (loc: { x?: number | null; y?: number | null; yaw?: number | null } | null | undefined, p: { fwd: number; left: number } | null) =>
  !p ? PICK_NOTE.floor : loc?.x == null || loc.y == null || loc.yaw == null ? PICK_NOTE.nomap : undefined;
const inGrid = (g: Grid, x: number, y: number) => { const [c, r] = cellOf(g, x, y); return c >= 0 && r >= 0 && c < g.w && r < g.h; };

/** 누름 판정(옛 tap: 한 손가락 · 8 px · 0.5 s). PC 마우스 = 오른쪽 단추를 뗄 때(8 px 안 · 0.5 s 안), 폰 · 펜 = 0.5 s 동안 8 px 안에 머물면 그때 바로.
 *  두 손가락 · 끌기 · 취소는 목표 없음. 돌려준 값: down/move/up/cancel 이 'pick' 이면 찍기, 길게 누름은 timer 를 부르는 쪽이 LONG_MS 뒤 fire() */
export type Press = { id: number; x: number; y: number; t: number; touch: boolean };
export function createPress() {
  let p: Press | null = null, n = 0;
  return {
    /** button: 0 왼쪽 · 2 오른쪽 · touch: 손가락 · 펜. 돌려준 참 = 길게 누름 시계를 걸어라 */
    down(e: { pointerId: number; clientX: number; clientY: number; timeStamp: number; button: number; pointerType: string }) {
      n++;
      const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
      p = n === 1 && (touch ? e.button === 0 : e.button === 2) ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, touch } : null;
      return !!p?.touch;
    },
    move(e: { pointerId: number; clientX: number; clientY: number }) {
      if (p?.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > TAP_PX) p = null;
    },
    /** 뗌: 마우스 우클릭이 문턱 안이면 그 자리 */
    up(e: { pointerId: number; clientX: number; clientY: number; timeStamp: number }): Press | null {
      n = Math.max(0, n - 1);
      const q = p; if (q?.id !== e.pointerId) return null;
      p = null;
      return !q.touch && Math.hypot(e.clientX - q.x, e.clientY - q.y) <= TAP_PX && e.timeStamp - q.t < TAP_MS ? q : null;
    },
    cancel() { n = Math.max(0, n - 1); p = null; },
    /** 길게 누름 시계가 다 됨: 그 사이 끌기 · 뗌 · 두 손가락이 없었으면 그 자리 */
    fire(id: number): Press | null { const q = p; if (!q?.touch || q.id !== id) return null; p = null; return q; },
    reset() { p = null; n = 0; },
  };
}

// 관제 지도 보기(시안 u5_3): 시안 shared/site3d.js mountSite 를 옮김. 현장 · 빛 · 땅 · 격자 · 카메라 · 표지 배치 값 그대로.
// 로봇은 서버 위치가 온 것만 그 자리 · 방향에 둔다. 동선 = 지금 임무 중인 로봇의 배정 시나리오 지점(로봇 탭 경로와 같은 routeOf) · 겹치는 곳은 그 동선끼리 잼.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as THREE from 'three';
import type { Location, MapSimObject } from '../../../contracts/ts';
import { accentOf, dropSimBoxes, simBoxes, tintSimBoxes } from '../clay3d';
import { sceneOrbit } from '../orbit3';
import { STATUS_NAME } from '../fake';
import { rt } from '../rt';
import { TEX_LOOK, K, OX, OY, SITE_PX_H, SITE_PX_W, applyRest, applyWalk, lightNow, loadGo2, loadSite, loadWalk, ringLine, sitePose, toWorld, toneSite, type Body, type Walk } from './site';
import { follow, robotLight, type Held } from './tileview';
import { GROUP, IC, ic, isFake, stateWord, tileBadge, tilePose, type TileFacts } from './u5';
import { railGroup, shiftBuckets } from '../screens/u4/railgroup';
import { controlPick } from '../screens/control';
import { routeOf, runOf, type Route, type Run } from '../screens/u4/route';

const ST_COL = { walk: 0x00c389, link: 0xf2b705, rest: 0x4c9bff, bad: 0xff4d4f, idle: 0xa9b8c6 } as const;
/** 지도 보기 로봇 모형 배율(시안 data-site scale 20 → 12 · 팀장 02:03 «모형이 큼» · 점 · 줄기와 어울리게). 고리 · 빛 웅덩이도 이 배율 */
export const MAP_GO2_S = 12;
const S = MAP_GO2_S, STEM = 16;
/** 이름표를 겹침 피하려 위로 밀 수 있는 최대(px). 넘으면 겹침을 받아들임 */
export const LIFT_MAX = 44;
// 시뮬 로봇은 시안 K-08 처럼 파란 꼴(상자 아이콘 · 점선 이름표 · 파란 고리). 단 경고는 시뮬 색보다 먼저(GATE d279366c: 경고 시뮬 K-01 이 파란 이름표로 남아 3D 빨간 이름표 1 · 머리 줄 경고 2)
// 경고 표시 = 머리 줄 「경고」 수와 같은 함수(GROUP · W15 C)
const tone = (f: TileFacts): keyof typeof ST_COL => (GROUP['경고'](f) ? 'bad' : f.sim ? 'rest' : f.lostNow ? 'link' : f.walk ? 'walk' : 'idle');
// 층(floor_id) 없는 위치(실기 Point-LIO 켠 자리 원점 · 승인 지도와 안 맞춤)는 현장 지도에 그리지 않음 (app-lx 12:20 · 6912d5bd)
const onFloor = (l: Parameters<typeof sitePose>[0]) => (l && l.floor_id != null ? l : null);
// 지도 보기 = 현장(공장) 판. 그 판(boards = 관제 타일 · 작은 지도와 같은 현장 판 묶음) 위 위치만 그 자리에 두고, 다른 판(공동구 등) · 판 없는 위치는 그리지 않음
// (작은 지도 · 타일 tilePose 와 같은 규칙 · 12/04 격리 18995: 공동구 A 로봇이 공장 (10.8, 13.0) 에 그려짐)
export const mapPose = (f: TileFacts, boards: Set<string>) => tilePose(onFloor((f.x.unknown === 'summary' ? null : rt.get(f.x.id).state?.location) ?? (f.x.unknown === 'summary' ? null : f.x.location)), boards);

/** 지도 보기 이름표 자리(화면 px): 고른 로봇 먼저 · 그다음 아래(가까운) 것부터 놓고, 앞서 놓은 칸과 닿으면 위로 민다(LIFT_MAX 까지).
 *  그래도 닿으면 그 높이에서 옆으로 비킨다(dx · 화면 안) — 이름표끼리 가리지 않음(SCREEN-SPEC R06 · 실서버 live-0953 K-02 를 K-06 이 가림) */
export function placeTags<T extends { x: number; y: number; hw: number; bh: number; sel?: boolean }>(vis: T[], w: number, gap = 4): (T & { lift: number; dx: number })[] {
  // 놓는 차례 = 고른 로봇 먼저, 그다음 들어온 차례(관제 배열 우선순위). 화면 높이(y) 차례는 걷는 로봇끼리 앞뒤가 바뀔 때마다 누가 밀릴지가 뒤집혀 이름표가 틀마다 자리를 바꿨음(팀장 12/02 15:20 «에러처럼 날뜀»)
  const order = vis.map((L, i) => ({ L, i })).sort((a, b) => Number(!!b.L.sel) - Number(!!a.L.sel) || a.i - b.i).map((o) => o.L);
  const placed: { l: number; r: number; t: number; b: number }[] = [], out: (T & { lift: number; dx: number })[] = [];
  const hitAt = (L: T, lift: number, dx: number) => { const top = L.y - STEM - lift - L.bh, bot = L.y - STEM - lift, cx = L.x + dx;
    return placed.find((p) => cx - L.hw < p.r + gap && cx + L.hw > p.l - gap && top < p.b + gap && bot > p.t - gap); };
  for (const L of order) {
    let lift = 0, dx = 0, hit = hitAt(L, 0, 0);
    for (let k = 0; hit && k < 8; k++) {
      const next = L.y - STEM - (hit.t - gap);
      if (next > LIFT_MAX) { lift = LIFT_MAX; break; }   // 멀리 당겨 무리가 좁으면 긴 줄이 달림(03:42) → 줄 길이 상한
      lift = next; hit = hitAt(L, lift, 0);
    }
    hit = hitAt(L, lift, 0);
    if (hit) {   // 위로 다 밀어도 닿음 → 옆으로(오른쪽 · 왼쪽 중 덜 가는 쪽 · 화면 안)
      const fits = (d: number) => L.x + d - L.hw >= 10 && L.x + d + L.hw <= w - 10;
      const tries: number[] = [];
      for (const s of [1, -1]) { let d = 0; for (let k = 0; k < 8; k++) { const h2 = hitAt(L, lift, d); if (!h2) break; d = s > 0 ? h2.r + gap + L.hw - L.x : h2.l - gap - L.hw - L.x; }
        if (!hitAt(L, lift, d) && fits(d)) tries.push(d); }
      if (tries.length) dx = tries.sort((a, b) => Math.abs(a) - Math.abs(b))[0];
    }
    placed.push({ l: L.x + dx - L.hw, r: L.x + dx + L.hw, t: L.y - STEM - lift - L.bh, b: L.y - STEM - lift });
    out.push({ ...L, lift, dx });
  }
  return out;
}

/** 묶음 이름표가 풀리는 여유(px): 지난 틀에 같은 묶음이던 둘은 이만큼 더 떨어져야 따로 섬(문턱에서 묶였다 풀렸다 깜빡이지 않게) */
export const GROUP_HOLD = 24;
export type TagGroup<T> = { head: T; ids: string[] };
/** 겹치는 이름표 묶기(팀장 12/02 15:20 · K-08~K-17 이 한곳에 모여 이름표가 틀마다 자리를 바꿈): 줄기 위 제자리(lift 0) 이름표 칸이 서로 닿는 로봇끼리 한 묶음.
 *  묶음 이름표 = 들어온 차례(관제 배열 우선순위 · 경고가 앞)가 가장 앞인 로봇 하나로 「K-08 외 9」. 고른 로봇은 묶지 않고 따로 섬.
 *  was = 지난 틀의 로봇 → 묶음 머리. 같은 묶음이던 둘은 GROUP_HOLD 만큼 더 떨어져야 풀림. 돌려주는 차례 = 머리의 들어온 차례 */
export function groupTags<T extends { id: string; x: number; y: number; hw: number; bh: number; sel?: boolean }>(vis: T[], was: ReadonlyMap<string, string> = new Map(), gap = 4): TagGroup<T>[] {
  const up = vis.map((_, i) => i), find = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
    const a = vis[i], b = vis[j]; if (a.sel || b.sel) continue;
    const hold = was.has(a.id) && was.get(a.id) === was.get(b.id) ? GROUP_HOLD : 0, m = gap + hold;
    if (Math.abs(a.x - b.x) >= a.hw + b.hw + m || Math.abs(a.y - b.y) >= (a.bh + b.bh) / 2 + m) continue;
    const ri = find(i), rj = find(j); if (ri !== rj) up[Math.max(ri, rj)] = Math.min(ri, rj);   // 뿌리 = 차례가 앞인 쪽(머리)
  }
  const out = new Map<number, TagGroup<T>>();
  vis.forEach((L, i) => { const r = find(i); const g = out.get(r); if (g) g.ids.push(L.id); else out.set(r, { head: vis[r], ids: [L.id] }); });
  return [...out.values()];
}

/** 대기조 점(팀장 12/02 17:14 「대기조까지 다 떠있을 필요 있을까?」): 대기조 로봇은 지도에서 이름 없는 작은 점. 고른 로봇 · 마우스를 올린 로봇 · 경고 · 주의는 이름표.
 *  대기조의 연결 끊김 · 연결 전은 점(FIX-LIST 다듬기 7 · C63: 끊긴 대기조 K-02~07 이름이 떠 근무 로봇이 묻히던 것 · 근무가 메인).
 *  대기조 = 오른쪽 목록과 같은 나눔(shiftBuckets · 임무 중이면 조와 상관없이 임무 중). 점은 묶음 「K-06 외 N」 셈에 들지 않음 */
export function mapDots(all: readonly TileFacts[], sel: string, hov: string | null): Set<string> {
  const rest = shiftBuckets(all, (f) => railGroup(tileBadge(f)), (f) => f.x.shiftGroup, (f) => !f.sim && !f.demo).rest;
  return new Set(rest.filter((f) => f.x.id !== sel && f.x.id !== hov && !f.level).map((f) => f.x.id));
}

/** 겹치는 곳 문턱(m): 두 동선이 이 거리 안으로 다가오면 겹침. 앱 · 서버에 동선끼리 거리 문턱이 따로 없어(SIM_ROUTE_CONFLICT 는 거리 값만 실어 옴),
 *  Nav2 로봇 반경 robot_radius 0.782 m(apps/agent/tools/nav2/nav2_params.yaml) 두 대 몫 = 1.564 → 1.6 m. 이 안이면 두 로봇 몸 둘레가 닿을 수 있다 */
export const ROUTE_NEAR_M = 1.6;
/** 겹치는 곳 표지 고리 반지름(시안 site3d.js marks: 9 · 12) · 표지끼리 이 거리 안이면 하나로 */
const MARK_R = 9, MARK_R2 = 12;
/** 동선 한 줄(현장 좌표 x · z). 같은 로봇이라도 층이 바뀌면 줄을 나눔 */
export type RouteLine = { id: string; floor?: string; pts: { x: number; z: number }[] };   // floor = 층 id(다른 층끼리는 겹침을 재지 않음 · GATE 9c337195)
/** 배정 시나리오 경로 → 현장 좌표 줄들. 끝내기 RETURN_TO_START = 첫 지점으로 · GO_TO = 목표 지점으로 한 칸 더. 지점이 둘 못 되는 줄은 뺌.
 *  boards = 지도 보기 현장 판 묶음(mapPose 와 같은 것). 그 밖 판 지점(다른 현장 임무)은 그리지 않고 거기서 줄을 끊음(작은 지도 routePx 와 같은 규칙 · 조정 12/04 06:48) */
export function routeLines(id: string, r: Route | undefined, boards: Set<string>): RouteLine[] {
  if (!r || !('wps' in r)) return [];
  const wps: { floor_id: string; map_version_id: string; x: number; y: number }[] = [...r.wps];
  if (r.finish?.mode === 'RETURN_TO_START' && wps.length) wps.push(wps[0]); else if (r.finish?.mode === 'GO_TO' && r.finish.target) wps.push(r.finish.target);
  const out: RouteLine[] = []; let cur: RouteLine | null = null, fl = '';
  for (const w of wps) {
    if (!boards.has(w.map_version_id)) { cur = null; continue; }
    if (!Number.isFinite(w.x) || !Number.isFinite(w.y)) continue;
    if (!cur || w.floor_id !== fl) { cur = { id, floor: w.floor_id, pts: [] }; out.push(cur); fl = w.floor_id; }
    cur.pts.push({ x: w.x, z: -w.y });   // sitePose 와 같은 축(z = -y)
  }
  return out.filter((l) => l.pts.length >= 2);
}
type P2 = { x: number; z: number };
const near = (p: P2, a: P2, b: P2): P2 => { const dx = b.x - a.x, dz = b.z - a.z, l = dx * dx + dz * dz, t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l)) : 0; return { x: a.x + dx * t, z: a.z + dz * t }; };
/** 두 선분의 가장 가까운 두 점(만나면 그 점 둘) */
function closest(a: P2, b: P2, c: P2, d: P2): [P2, P2] {
  const r = { x: b.x - a.x, z: b.z - a.z }, s = { x: d.x - c.x, z: d.z - c.z }, den = r.x * s.z - r.z * s.x;
  if (den) { const t = ((c.x - a.x) * s.z - (c.z - a.z) * s.x) / den, u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / den; if (t >= 0 && t <= 1 && u >= 0 && u <= 1) { const p = { x: a.x + r.x * t, z: a.z + r.z * t }; return [p, p]; } }
  const c4: [P2, P2][] = [[a, near(a, c, d)], [b, near(b, c, d)], [near(c, a, b), c], [near(d, a, b), d]];
  return c4.reduce((m, q) => (Math.hypot(q[0].x - q[1].x, q[0].z - q[1].z) < Math.hypot(m[0].x - m[1].x, m[0].z - m[1].z) ? q : m));
}
/** 겹치는 곳: 서로 다른 로봇의 동선 선분이 ROUTE_NEAR_M 안으로 다가온 자리(가까운 두 점 가운데). 표지끼리 MARK_R 안이면 하나만 */
export function overlapMarks(lines: RouteLine[], m = ROUTE_NEAR_M): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const A = lines[i], B = lines[j]; if (A.id === B.id || (A.floor ?? '') !== (B.floor ?? '')) continue;   // 같은 로봇 · 다른 층은 겹침 아님
    for (let a = 0; a < A.pts.length - 1; a++) for (let b = 0; b < B.pts.length - 1; b++) {
      const [p, q] = closest(A.pts[a], A.pts[a + 1], B.pts[b], B.pts[b + 1]);
      if (Math.hypot(p.x - q.x, p.z - q.z) > m) continue;
      const at = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
      if (!out.some((o) => Math.hypot(o.x - at.x, o.z - at.z) < MARK_R)) out.push(at);
    }
  }
  return out;
}
/** 지금 임무 중인 로봇(가짜 로봇 빼고)의 동선. 로봇 · 임무 이름 · 배정 id · 실행 판 id · 시나리오 id · 판 번호마다 한 번 받아 둠(바뀌면 새로). 받는 중이면 그 로봇은 아직 없음 */
export function useRunRoutes(all: TileFacts[], cancel?: AbortSignal) {
  const want = all.flatMap((f) => { const r = isFake(f.x.id) ? null : runOf(f.x, rt.get(f.x.id).state?.run); return r?.name ? [{ id: f.x.id, r }] : []; });
  const k4 = ({ id, r }: { id: string; r: Run }) => [id, r.name, r.assignment ?? '', r.version ?? '', r.scenario ?? '', r.scenarioVersion ?? ''].join('\u0000'), key = want.map(k4).join('\u0001');
  const got = useRef(new Map<string, Route>()), alive = useRef(true), [, bump] = useState(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    for (const w of want) { const k = k4(w); if (got.current.has(k)) continue;
      got.current.set(k, { why: '받는 중' }); routeOf(w.id, w.r.name, cancel, w.r).then((r) => { got.current.set(k, r); if (alive.current) bump((x) => x + 1); }); }
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  return new Map(want.map((w) => [w.id, got.current.get(k4(w))] as const));
}
/** 바닥에 눕힌 얇은 띠(시안 site3d.js ribbon) */
function ribbon(pts: THREE.Vector3[], wd: number, col: number, op: number) {
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1, nx = (-dz / l) * wd / 2, nz = (dx / l) * wd / 2, k = pos.length / 3;
    pos.push(a.x + nx, a.y - 0.1, a.z + nz, a.x - nx, a.y - 0.1, a.z - nz, b.x + nx, b.y - 0.1, b.z + nz, b.x - nx, b.y - 0.1, b.z - nz);
    idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false }));
}
/** 동선 · 겹치는 곳 묶음(시안 site3d.js routes · marks 값: 바닥 위 0.4 · 기존 = 0x00c389 선 + 2.4 띠 · 겹침 = 0xf2b705 고리 9 · 12). 건물에 가려도 보이게 depthTest 끔 */
export function routeGroup(lines: RouteLine[], marks: P2[]) {
  const g = new THREE.Group(), lift = 0.4; g.name = 'routes';
  for (const l of lines) {
    const pts = l.pts.map((p) => new THREE.Vector3(p.x, lift, p.z));
    const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: ST_COL.walk, transparent: true, opacity: 0.85, depthTest: false }));
    ln.renderOrder = 5; ln.userData.route = l.id; g.add(ln, ribbon(pts, 2.4, ST_COL.walk, 0.14));
  }
  for (const m of marks) { const p = new THREE.Vector3(m.x, lift, m.z), a = ringLine(p, MARK_R, 0xf2b705, 0.95), b = ringLine(p, MARK_R2, 0xf2b705, 0.3); a.userData.mark = b.userData.mark = true; g.add(a, b); }
  return g;
}

type R = { id: string; g: THREE.Group; body: Body; ring: THREE.Line; col: number; sim: boolean; top: number; t: number; at?: Held | null };

/** 지도 보기 첫 시점(팀장 00:22 · 시안 밖): 원근 · 정북을 보고(옆 틂 0) · 아래로 SITE_EL. 로봇 무리 둘레 상자 가운데가 화면 가로 가운데 · 세로 SITE_Y,
 *  화면 폭 = 무리 폭 × SITE_SPAN(SITE_MIN_W ~ 현장 폭 × SITE_MAX_K: 무리가 넓게 퍼져도 공장이 화면 가로를 채우고 위 하늘이 좁게). 로봇이 없거나 한 대면 현장 가운데 · 화면 폭 = 현장 폭.
 *  작은 지도 더블클릭 + 고른 로봇 = 첫 시점에서 그 로봇 가운데 가까운 시점(NEAR_D)으로 FLY_S 초 ease-in-out. 움직임 줄이기면 바로 끝 시점 */
export const SITE_FOV = 32, SITE_EL = 42, SITE_Y = 0.57, SITE_SPAN = 2.5, SITE_MIN_W = 160, SITE_MAX_K = 0.65, NEAR_D = 210, FLY_S = 1.0;   // NEAR_D 150 → 210(팀장 02:03 «너무 많이 들어감 · 조금만 덜»)
export type SiteShot = { tgt: THREE.Vector3; el: number; az: number; d: number };
const SITE_C = () => toWorld(SITE_PX_W / 2, SITE_PX_H / 2), SITE_W = SITE_PX_W / K;
/** 보이는 가로 폭 viewW 와 화면 세로 자리 SITE_Y 를 맞춘 시점: 바라볼 점(tgt)을 가운데 c 에서 북쪽(-z)으로 옮겨 c 가 SITE_Y 에 오게 */
function shotAt(c: THREE.Vector3, viewW: number, aspect: number): SiteShot {
  const half = Math.tan((SITE_FOV * Math.PI) / 360), el = (SITE_EL * Math.PI) / 180, dip = el + Math.atan((SITE_Y - 0.5) * 2 * half);
  const k = Math.cos(el) - Math.sin(el) / Math.tan(dip);   // 북쪽으로 옮길 거리 ÷ d
  const d = viewW / (2 * half * aspect) / (1 - k * Math.cos(el));   // c 깊이에서 보이는 가로 폭 = viewW
  return { tgt: new THREE.Vector3(c.x, 0, c.z - k * d), el, az: 0, d };
}
export function siteShot(pts: { x: number; z: number }[], aspect: number): SiteShot {
  if (pts.length < 2) return shotAt(SITE_C(), SITE_W * SITE_MAX_K, aspect);
  const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  return shotAt(new THREE.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2), Math.min(SITE_W * SITE_MAX_K, Math.max(SITE_MIN_W, (x1 - x0) * SITE_SPAN)), aspect);
}
/** 고른 로봇 가까운 시점: 로봇이 화면 가운데 */
export const nearShot = (p: { x: number; z: number }): SiteShot => ({ tgt: new THREE.Vector3(p.x, 0, p.z), el: (SITE_EL * Math.PI) / 180, az: 0, d: NEAR_D });
/** 두 시점 사이(t 0~1, ease-in-out) */
export const shotMix = (a: SiteShot, b: SiteShot, t: number): SiteShot => { const e = ease(Math.min(1, Math.max(0, t)));
  return { tgt: a.tgt.clone().lerp(b.tgt, e), el: a.el + (b.el - a.el) * e, az: a.az + (b.az - a.az) * e, d: a.d + (b.d - a.d) * e }; };
/** 움직임 시간: 움직임 줄이기면 0(바로 끝) */
export const flyTime = () => (calm() ? 0 : FLY_S);
/** 「전체 보기」 시점(팀장 03:19 · 03:42 «꽉»): 정북 · 아래로 첫 시점과 같은 각(SITE_EL · 팀장 좋은 예도 이 각).
 *  가까운 변(앞 모서리 둘)이 칸 폭을 FULL_OVER(1.3 · 팀장 좋은 예처럼 양옆이 잘림) 만큼 넘치게 하는 가장 가까운 거리 · 먼 변(높이 FULL_H)은 FULL_TOP 아래 · 앞 변은 FULL_BOT 위. 거리 · 바라볼 점은 반 가르기 */
export const FULL_TOP = 0.93, FULL_OVER = 1.3, FULL_BOT = -0.97, FULL_H = 25, FULL_EL = SITE_EL, FULL_UP = -0.12;
/** box = 실제 받은 현장 모형의 바닥 둘레(x · z). 없으면 지도 판 크기(SITE_PX). 04:13 사진: 모형이 판보다 작아 판 모서리로 맞추면 공장이 칸 폭만큼만 보였음 */
export function fullShot(aspect: number, elDeg = FULL_EL, over = FULL_OVER, box?: { x0: number; z0: number; W: number; H: number; h?: number }): SiteShot {
  const { W, H, x0, z0 } = box ?? { W: SITE_PX_W / K, H: SITE_PX_H / K, x0: -OX / K, z0: -OY / K }, el = (elDeg * Math.PI) / 180;
  // h = 모형 높이(지도 판 3D). 없으면 현장 기준 25 m · 거리 50 m 부터: 그대로 쓰면 11 m 미로 판이 칸 아래에 작게 놓였다(팀장 12/05)
  const tall = box?.h ?? FULL_H;
  const cam = new THREE.PerspectiveCamera(SITE_FOV, aspect, 1, 1e5), v = new THREE.Vector3(), tgt = new THREE.Vector3();
  const far = [new THREE.Vector3(x0, tall, z0), new THREE.Vector3(x0 + W, tall, z0)], near = [new THREE.Vector3(x0, 0, z0 + H), new THREE.Vector3(x0 + W, 0, z0 + H)];
  const put = (d: number, tz: number) => { tgt.set(x0 + W / 2, 0, tz); cam.position.set(tgt.x, Math.sin(el) * d, tz + Math.cos(el) * d); cam.lookAt(tgt); cam.updateMatrixWorld(); };
  const y = (p: THREE.Vector3) => v.copy(p).project(cam).y, x = (p: THREE.Vector3) => v.copy(p).project(cam).x;
  // 거리 d 에서 부지 위아래(먼 변 위 · 앞 변)의 가운데가 화면 가운데보다 FULL_UP 위에 오는(-0.12 = 조금 아래 · 04:17 팀장 좋은 예 사진 재기: 먼 변 화면 높이 +0.55 · 앞 변 -0.8) 바라볼 점(앞뒤) 자리
  const aimAt = (d: number) => { let lo = z0 - H, hi = z0 + 2 * H; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; put(d, m); if ((y(far[0]) + y(near[0])) / 2 > FULL_UP) hi = m; else lo = m; } return (lo + hi) / 2; };
  const ok = (d: number) => { put(d, aimAt(d)); return Math.abs(x(near[0])) <= over && Math.abs(x(near[1])) <= over && y(near[0]) >= FULL_BOT && y(far[0]) <= FULL_TOP; };
  let lo = box?.h != null ? 1 : 50, hi = 20000; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
  const tz = aimAt(hi); return { tgt: new THREE.Vector3(x0 + W / 2, 0, tz), el, az: 0, d: hi };
}
/** 안개는 지도 밖 땅만: 시작 = 바라볼 점까지 거리 + 부지 반 대각선(지도 어디도 안개 앞) · 끝 = 시작 + FOG_LEN. 지도 밝기는 거리와 상관없음 */
/** 받은 현장 모형의 바닥 둘레(없거나 비면 undefined → 판 크기) */
export const siteBox = (o: THREE.Object3D | null) => {
  if (!o) return undefined;
  // 납작한 바닥판(높이 0.5 m 아래)은 빼고 서 있는 것(건물 · 탱크 · 배관)만: 바닥판이 판 크기 그대로라 둘레가 판과 같아지던 것(04:17 사진)
  o.updateMatrixWorld(true); const b = new THREE.Box3(), mb = new THREE.Box3();
  o.traverse((m) => { if (!(m as THREE.Mesh).isMesh) return; mb.setFromObject(m); if (!mb.isEmpty() && mb.max.y - mb.min.y > 0.5) b.union(mb); });
  return b.isEmpty() ? undefined : { x0: b.min.x, z0: b.min.z, W: b.max.x - b.min.x, H: b.max.z - b.min.z };
};
/** 지도 보기 첫 시점 = 「전체 보기」 단추 시점(팀장 11/30 03:25): 받은 현장 모형 둘레(없으면 판 크기)를 fullShot 으로 */
export const entryShot = (aspect: number, site: THREE.Object3D | null) => fullShot(aspect, FULL_EL, FULL_OVER, siteBox(site));
export const SITE_R = Math.hypot(SITE_PX_W / K, SITE_PX_H / K) / 2, FOG_LEN = 1200;
export const fogFor = (d: number) => ({ near: d + SITE_R, far: d + SITE_R + FOG_LEN });
/** 지금 카메라 자리를 시점 값으로(바라볼 점 · 높이각 · 방위 · 거리) */
export function shotOf(pos: THREE.Vector3, tgt: THREE.Vector3): SiteShot {
  const o = pos.clone().sub(tgt), d = o.length();
  return { tgt: tgt.clone(), el: Math.asin(Math.min(1, Math.max(-1, o.y / (d || 1)))), az: Math.atan2(o.x, o.z), d };
}
/** 한 시점에서 다른 시점으로 날기(작은 지도 날기와 같은 FLY_S · ease). 방위는 짧은 쪽으로. stop() = 사용자가 끌거나 휠 → 그 자리에서 멈춤(손을 넘김).
 *  dur 0(움직임 줄이기) = 첫 step 에 끝 시점 */
export function flight(a: SiteShot, b: SiteShot, dur = flyTime()) {
  let az = b.az - a.az; az = Math.atan2(Math.sin(az), Math.cos(az));
  const to = { ...b, az: a.az + az }; let t = dur <= 0 ? 1 : 0, live = true;
  return {
    get done() { return !live || t >= 1; },
    step(dt: number): SiteShot | null { if (!live) return null; t = dur <= 0 ? 1 : Math.min(1, t + dt / dur); const s = shotMix(a, to, t); if (t >= 1) live = false; return s; },
    stop() { live = false; },
  };
}
/** 3D 판 위 누른 자리(x, y · 판 안 px)의 로봇: 이름표 자리(로봇 머리 위로 투영한 점 · 이름표 transform)에서 몸통이 아래로 있는 칸.
 *  보이는 이름표만 · 가장 가까운 것 하나. 이름표 transform 을 쓰므로 3D 를 다시 투영하지 않는다(팀장 13:58 · 지도 위 로봇 누름) */
export function robotAt(marks: HTMLElement | null, x: number, y: number): string | null {
  let best: string | null = null, d0 = Infinity;
  for (const el of marks ? [...marks.querySelectorAll<HTMLElement>('[data-r3]')] : []) {
    if (el.style.display === 'none') continue;
    const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(el.style.transform); if (!m) continue;
    const dx = x - Number(m[1]), dy = y - Number(m[2]);
    if (Math.abs(dx) > HIT_W || dy < -8 || dy > HIT_H) continue;
    const d = dx * dx + (dy - HIT_H / 2) ** 2; if (d < d0) { d0 = d; best = el.dataset.r3 ?? null; }
  }
  return best;
}
const HIT_W = 36, HIT_H = 80;
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
/** 3D 지도 카메라 조작 한 곳(관제 지도 보기 · 임무 탭 지도): 왼쪽 끌기 = 돌리기 · 휠 = 확대 · 오른쪽 끌기 = 옮기기 · 감쇠 0.08 · 바닥 아래로 내려가지 않음(1.38).
 *  거리 한계(min · max)만 지도 단위에 맞춰 받는다. 카메라 up 은 만들기 전에 정해 둔다(임무 지도는 z 위) */
export function siteOrbit(cam: THREE.PerspectiveCamera, el: HTMLElement, min: number, max: number) { return sceneOrbit(cam, el, min, max); }   // 앱 3D 조작 한 곳(orbit3 sceneOrbit · 팀장 12/03 21:19)
/** 3D 지도 안내 칩(관제 지도 보기 · 임무 탭 지도 같은 꼴 · 같은 글). at = 자리(기본 왼쪽 아래 · 임무 지도는 그 칸의 다른 칩을 비켜 옮김) */
export const SiteHint = ({ at = { left: '14px', bottom: '14px' } }: { at?: CSSProperties }) => <span className="g dk ov" style={at} data-site-hint>{ic(14, IC.box)}실시간 3D · 끌어서 돌리기 · 휠 확대</span>;
/** 3D 지도 「전체 보기」 칩(누르면 지금 자리에서 첫 시점으로 날아감). at = 자리(기본 오른쪽 위) */
export const SiteHome = ({ go, at = { right: '14px', top: '14px' } }: { go: () => void; at?: CSSProperties }) => <span className="g dk ov" style={{ ...at, cursor: 'pointer' }} role="button" tabIndex={0} data-home onClick={go}
  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } }}>{ic(14, IC.undo)}전체 보기</span>;
/** from = 작은 지도 칸 자리(화면 px). 있으면 그 자리에서 큰 지도 자리로 자람(320 ms). focus = 작은 지도 더블클릭 때 고른 로봇: 첫 시점에서 그 로봇으로 다가감. 움직임 줄이기면 바로 */
export function SiteView({ all, sel, open, from, focus, home, homeTick = 0, lines = [], show = true, boards, objects = [] }: {
  /** 현장 판의 시뮬 물체(23 · 지도 탭과 같은 점선 상자 · 같은 자리) */ objects?: readonly MapSimObject[]; all: TileFacts[]; sel: string; open: (id: string) => void; from?: DOMRect | null; focus?: string; home?: () => void; homeTick?: number;
  /** 현장 판 id 묶음(관제 타일 · 작은 지도와 같은 것). 이 판 위 로봇만 그림 */ boards: Set<string>;
  /** 기존 동선(지금 임무 중인 로봇의 경로) · show = 「동선 겹쳐 보기」 스위치 */ lines?: RouteLine[]; show?: boolean }) {
  const box = useRef<HTMLDivElement>(null), fromTop = useRef(!!from && !calm());
  useLayoutEffect(() => {
    const el = box.current; if (!el || !from || !fromTop.current || typeof el.animate !== 'function') return;
    const me = el.getBoundingClientRect(); if (!me.width || !el.offsetWidth) return;
    const k = me.width / el.offsetWidth;   // 무대 배율(화면 px ÷ 무대 px)
    el.animate([{ transformOrigin: '0 0', transform: `translate(${(from.left - me.left) / k}px,${(from.top - me.top) / k}px) scale(${from.width / me.width},${from.height / me.height})`, borderRadius: '14px' },
      { transformOrigin: '0 0', transform: 'none', borderRadius: '22px' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const cv = useRef<HTMLCanvasElement>(null), marks = useRef<HTMLDivElement>(null), now = useRef(all);
  // 고른 로봇(controlPick): 3D 고리 강조 · 고르면 지금 카메라에서 그 로봇으로 날아감(컷 없음 · 팀장 13:58)
  const picked = useRef(sel), hov = useRef<string | null>(null), flyTo = useRef<((id: string) => void) | null>(null), zoomTo = useRef<((id: string) => void) | null>(null);
  picked.current = sel;
  useEffect(() => { if (sel) flyTo.current?.(sel); }, [sel]);
  const goHome = useRef<(() => void) | null>(null);
  useEffect(() => { if (homeTick) goHome.current?.(); }, [homeTick]);
  now.current = all;
  const boardsNow = useRef(boards); boardsNow.current = boards;
  // 동선 · 겹치는 곳: 줄이 바뀔 때만 다시 만듦(lineKey) · 스위치는 묶음 visible 만
  const lineKey = lines.map((l) => `${l.id}:${l.pts.map((p) => `${p.x},${p.z}`).join(' ')}`).join('|');
  const lineNow = useRef(lines), showNow = useRef(show), putLines = useRef<((l: RouteLine[], m: P2[]) => void) | null>(null);
  lineNow.current = lines; showNow.current = show;
  const marksAt = useMemo(() => overlapMarks(lines), [lineKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const marksNow = useRef(marksAt); marksNow.current = marksAt;
  const objKey = JSON.stringify(objects), objNow = useRef(objects), putObjs = useRef<((o: readonly MapSimObject[]) => void) | null>(null);
  objNow.current = objects;
  useEffect(() => {
    const canvas = cv.current!; let r: THREE.WebGLRenderer;
    try { r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true }); } catch { return; }
    let w = canvas.clientWidth || 1472, h = canvas.clientHeight || 900;
    r.setPixelRatio(Math.min(2, devicePixelRatio || 1)); r.setSize(w, h, false);
    r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
    const BG = 0x07090b; r.setClearColor(BG, 1);
    const scene = new THREE.Scene(), over = new THREE.Scene(); scene.fog = new THREE.Fog(BG, 700, 1700);
    const cam = new THREE.PerspectiveCamera(SITE_FOV, w / h, 5, 5000);
    const aim = (s: SiteShot) => { const t = s.tgt; cam.position.set(t.x + Math.sin(s.az) * Math.cos(s.el) * s.d, Math.sin(s.el) * s.d, t.z + Math.cos(s.az) * Math.cos(s.el) * s.d); cam.lookAt(t); };
    // 첫 시점 = 로봇 무리(위치가 온 로봇) 둘레 상자 · 작은 지도 더블클릭 + 고른 로봇이면 그 로봇으로 다가감(FLY_S · 움직임 줄이기면 바로 끝)
    const pts = () => now.current.flatMap((f) => { const p = mapPose(f, boardsNow.current); return p ? [{ id: f.x.id, x: p.x, z: p.z }] : []; });
    // 첫 시점 = 「전체 보기」 시점(팀장 11/30 03:25 · 지도 보기에 처음 들어가면 전체 보기 틀이 먼저). 현장 모형이 오면 그 둘레로 다시 잼(첫 그림 전이면 바로 · 뒤면 날아감)
    const first = () => entryShot(w / h, site);
    let site: THREE.Group | null = null, drawn = false;
    let a0 = first(), touched = false;
    const near = () => { const p = focus ? pts().find((q) => q.id === focus) : undefined; return p ? nearShot(p) : null; };
    let end = near() ?? a0, fly = end === a0 ? 1 : 0, look = focus && fly >= 1 ? 3 : 0;   // 고른 로봇 위치가 아직 없으면 3 초까지 기다렸다 다가감
    const dur = flyTime(); if (dur === 0) fly = 1;
    let pause = fromTop.current && fly < 1 ? 0.32 : 0;   // 칸이 자라는 동안(320 ms)은 첫 시점에 머묾
    aim(fly < 1 ? a0 : end);
    const hemis: THREE.HemisphereLight[] = [], rims: THREE.DirectionalLight[] = [], suns: THREE.DirectionalLight[] = [];
    for (const sc of [scene, over]) {
      const hemi = new THREE.HemisphereLight(0xaab8c8, 0x07090b, 1.1); hemis.push(hemi); sc.add(hemi);
      const sun = new THREE.DirectionalLight(0xffffff, 2.0); suns.push(sun); sun.position.set(-300, 500, 400); sc.add(sun);
      const rim = new THREE.DirectionalLight(0x6fd6b8, 0.35); rims.push(rim); rim.position.set(300, 200, -500); sc.add(rim);
    }
    const W = SITE_PX_W / K, H = SITE_PX_H / K;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ color: 0x0b0e12, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(W / 2 - OX / K, -0.05, H / 2 - OY / K); scene.add(ground);
    const gl: number[] = [];
    for (let x = 0; x <= 900; x += 50) gl.push(x, 0.02, 0, x, 0.02, 560);
    for (let z = 0; z <= 560; z += 50) gl.push(0, 0.02, z, 900, 0.02, z);
    const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(gl, 3));
    const gridM = new THREE.LineBasicMaterial({ color: 0x2a3440, transparent: true, opacity: 0.35 });
    scene.add(new THREE.LineSegments(gg, gridM));
    let routes: THREE.Group | null = null;
    putLines.current = (ls, ms) => {
      if (routes) { scene.remove(routes); routes.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose(); }); }
      routes = routeGroup(ls, ms); routes.visible = showNow.current; scene.add(routes);
    };
    let sims: THREE.Group | null = null;
    putObjs.current = (list) => { if (sims) dropSimBoxes(sims); sims = list.length ? simBoxes(list, 0, accentOf(canvas), 'y') : null; if (sims) scene.add(sims); canvas.dataset.simObjects = String(list.length); };
    putObjs.current(objNow.current);
    const robots = new Map<string, R>(), tagHead = new Map<string, string>(); let proto: Body | null = null, walk: Walk | null = null, live = true;
    let light: boolean | null = null;
    loadSite().then((s) => {
      if (!live || !s) return; site = s; scene.add(s); light = null;
      if (touched || trip || (drawn && fly < 1)) return;   // 손댔거나 날아가는 중이면 그대로(중간에 시점을 바꾸면 튐)
      const was = a0; a0 = first(); if (end === was) end = a0;
      if (fly >= 1 && end === a0) { if (!drawn || dur === 0) { aim(a0); ctl.target.copy(a0.tgt); ctl.update(); } else { trip = flight(shotOf(cam.position, ctl.target), a0); ctl.enabled = false; } }
    });
    // 밝은 판: 바탕 · 땅 · 격자 · 빛 · 현장 재질을 밝음 1 흰 점토 결로(시안 shared/map_large_factory_top.jpg). 판이 바뀌면 그때 다시 칠함
    // 지도 위 로봇(over 장면) 빛: 밝은 판은 관제 타일 · 로봇 탭과 같은 로봇 라이팅(robotLight), 어둠 판은 현장과 같은 옛 값 그대로
    const robotLit = (l: boolean) => { if (!l) return; const k = robotLight(true); hemis[1].color.setHex(k.sky); hemis[1].groundColor.setHex(k.ground); hemis[1].intensity = k.hemi; suns[1].intensity = k.key; rims[1].intensity = 0.05; };
    const shade = (l: boolean) => {
      if (site?.userData.tex) {   // 질감판: 자산 시험 화면(view.html LOOK) 의 바탕 · 하늘 빛 · 해 · 노출. 재질은 색 곱만(toneSite)
        const k = TEX_LOOK[l ? 'light' : 'dark'];
        r.setClearColor(k.bg, 1); (scene.fog as THREE.Fog).color.setHex(k.bg); r.toneMappingExposure = k.exp;
        (ground.material as THREE.MeshStandardMaterial).color.setHex(k.bg); gridM.color.setHex(l ? 0xc3cac5 : 0x2a3440);
        for (const h of hemis) { h.color.setHex(k.hemi[0]); h.groundColor.setHex(k.hemi[1]); h.intensity = k.hemi[2]; }
        for (const m of suns) m.intensity = k.sun;
        for (const m of rims) m.intensity = l ? 0.05 : 0.35;
        toneSite(site, l); robotLit(l); return;
      }
      const bg = l ? 0xf6f7f6 : BG; r.setClearColor(bg, 1); (scene.fog as THREE.Fog).color.setHex(bg);
      (ground.material as THREE.MeshStandardMaterial).color.setHex(l ? 0xeef0ee : 0x0b0e12); gridM.color.setHex(l ? 0xc3cac5 : 0x2a3440);
      for (const m of rims) m.intensity = l ? 0.05 : 0.35;
      for (const h of hemis) { h.color.setHex(l ? 0xffffff : 0xaab8c8); h.groundColor.setHex(l ? 0xc8cfcb : 0x07090b); }
      if (site) toneSite(site, l);
    };
    loadWalk().then((x) => { walk = x; });
    loadGo2(S).then((b) => { proto = b; });
    const make = (f: TileFacts): R | null => {
      if (!proto) return null;
      const g = new THREE.Group(), root = proto.root.clone(true), joints: Body['joints'] = {}, sim = f.sim;
      root.traverse((o) => {
        if (/^(FL|FR|RL|RR)_(hip|thigh|calf)$/.test(o.name)) joints[o.name] = { o, r0: o.rotation.clone() };
        const m = o as THREE.Mesh; if (!m.isMesh) return;
        if (sim) m.material = new THREE.MeshBasicMaterial({ color: 0x4c9bff, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false });
        else { const mt = (m.material as THREE.MeshStandardMaterial).clone(); mt.color.lerp(new THREE.Color(0xb4bec9), 0.55); mt.emissive?.setHex(0x161c22); m.material = mt; }
      });
      g.add(root);
      const col = ST_COL[tone(f)], ring = ringLine(new THREE.Vector3(0, 0.3, 0), 0.62 * S * 0.75, col, 0.9); g.add(ring);
      const pool = new THREE.Mesh(new THREE.CircleGeometry(0.62 * S * 1.1, 48), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false,
        uniforms: { col: { value: new THREE.Color(col) } },
        vertexShader: 'varying vec2 u; void main(){ u=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} ',
        fragmentShader: `varying vec2 u; uniform vec3 col; void main(){ float d=clamp(length(u)/${(0.62 * S * 1.1).toFixed(2)},0.0,1.0); gl_FragColor=vec4(col,0.30*(1.0-d)*(1.0-d)); }` }));
      pool.renderOrder = -1; pool.rotation.x = -Math.PI / 2; pool.position.y = 0.25; g.add(pool);
      over.add(g);
      return { id: f.x.id, g, body: { root, joints, top: proto.top }, ring, col, sim, top: proto.top, t: Math.random() * 2 };
    };
    const ctl = siteOrbit(cam, canvas, 60, 1500);
    ctl.target.copy(fly < 1 ? a0.tgt : end.tgt); ctl.enabled = fly >= 1; if (fly >= 1) ctl.update();
    ctl.addEventListener('start', () => { touched = true; });
    let trip: ReturnType<typeof flight> | null = null;
    // 날아가는 중 사용자가 끌거나 휠을 굴리면 그 자리에서 멈추고 손을 넘김
    const grab = () => { if (!trip || trip.done) return; trip.stop(); trip = null; touched = true; ctl.enabled = true; ctl.update(); };
    canvas.addEventListener('pointerdown', grab, true); canvas.addEventListener('wheel', grab, { capture: true, passive: true });
    flyTo.current = (id) => { const p = pts().find((q) => q.id === id); if (!p) return; fly = 1; look = 0; touched = true; trip = flight(shotOf(cam.position, ctl.target), nearShot(p)); ctl.enabled = false; };
    // 묶음 이름표 누름 = 그 묶음으로 반쯤 다가감(가까이 가면 이름표가 갈라짐). 다가갈 수 있는 끝(minDistance)이면 그대로
    zoomTo.current = (id) => { const p = pts().find((q) => q.id === id); if (!p) return; const d = Math.max(ctl.minDistance, cam.position.distanceTo(ctl.target) * 0.5);
      fly = 1; look = 0; touched = true; trip = flight(shotOf(cam.position, ctl.target), { ...nearShot(p), d }); ctl.enabled = false; };
    goHome.current = () => { fly = 1; look = 0; touched = true; trip = flight(shotOf(cam.position, ctl.target), entryShot(w / h, site)); ctl.enabled = false; };
    const v = new THREE.Vector3(), clock = new THREE.Clock(); let raf = 0;
    r.autoClear = false;
    const frame = () => {
      const raw = clock.getDelta(), dt = Math.min(0.05, raw);   // 카메라 움직임(raw)은 벽시계대로 · 걸음 · 따라가기(dt)는 한 판 0.05 s 까지
      const l = lightNow(); if (l !== light) { light = l; shade(l); if (sims) tintSimBoxes(sims, accentOf(canvas)); }
      if (routes) routes.visible = showNow.current;
      const cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (cw && ch && (cw !== w || ch !== h)) { w = cw; h = ch; r.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
      // 마우스를 올린 대기조 로봇 = 고른 로봇처럼 묶지 않고 따로 섬(묶음에 들어가면 이름이 안 보임). 근무조 묶음 머리는 그대로(누르면 다가감)
      const dots = mapDots(now.current, picked.current, null), up = hov.current && dots.has(hov.current) ? hov.current : null; if (up) dots.delete(up);
      const seen = new Set<string>(), vis: { id: string; el: HTMLElement; x: number; y: number; hw: number; bh: number; sel: boolean }[] = [];
      for (const f of now.current) {
        const p = mapPose(f, boardsNow.current), el = marks.current?.querySelector<HTMLElement>(`[data-r3="${CSS.escape(f.x.id)}"]`);
        if (!p) { if (el) el.style.display = 'none'; continue; }   // 위치가 없으면 그리지 않음
        let R = robots.get(f.x.id);
        if (R && R.sim !== f.sim) { over.remove(R.g); robots.delete(f.x.id); R = undefined; }
        if (!R) { const m = make(f); if (!m) continue; R = m; robots.set(f.x.id, R); }
        seen.add(f.x.id); R.t += dt;
        R.at = follow(R.at ?? null, p, dt); R.g.position.set(R.at.x, 0, R.at.z); R.g.rotation.y = R.at.rot;   // 서버 자리 · 방향을 시안 곡선(dt × 6)으로 따라감
        const c = ST_COL[tone(f)]; if (c !== R.col) { (R.ring.material as THREE.LineBasicMaterial).color.setHex(c); R.col = c; }
        R.ring.scale.setScalar(f.x.id === picked.current ? 1.3 : 1);   // 고른 로봇 = 고리 크게(이름표 · 오른쪽 줄과 같은 로봇)
        if (f.walk && walk) applyWalk(R.body, walk, R.t); else applyRest(R.body);
        if (!el) continue;
        v.copy(R.g.position); v.y += R.top + 2; v.project(cam);
        const on = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
        el.style.display = on ? '' : 'none'; if (!on) continue;
        if (dots.has(f.x.id)) {   // 대기조 점: 이름표 칸 · 묶음 · 겹침 피하기에서 빠지고 로봇 머리 위 제자리
          if (el.dataset.dot == null) { el.dataset.dot = ''; delete el.dataset.grp; const t = el.querySelector<HTMLElement>('[data-more]'); if (t) t.textContent = ''; const st = el.querySelector<HTMLElement>('i'); if (st) st.style.height = ''; }
          el.style.transform = `translate(${(((v.x + 1) / 2) * w).toFixed(1)}px,${(((1 - v.y) / 2) * h).toFixed(1)}px) translate(-50%,-100%)`; continue;
        }
        if (el.dataset.dot != null) { delete el.dataset.dot; delete el.dataset.fw; }
        // bh = 이름표 칸(.lb) 높이만. 예전 el 높이 − STEM 은 지난 틀에 늘린 줄기(STEM + lift)까지 넣어 칸을 키워 LIFT_MAX 에 걸리고 겹친 채 남음(실서버 live-0953 K-02 를 K-06 이 가림)
        // 묶음 머리는 글이 짧아지므로(「외 n」) 묶기 재는 폭은 혼자일 때 잰 폭(data-fw). 짧아진 폭으로 재면 묶음이 풀렸다 다시 묶이며 깜빡임
        if (!el.dataset.grp || !el.dataset.fw) el.dataset.fw = String(el.offsetWidth || 120);
        const hw = Number(el.dataset.fw) / 2, bh = el.querySelector<HTMLElement>('.lb')?.offsetHeight || 26;
        vis.push({ id: f.x.id, el, x: Math.min(w - hw - 10, Math.max(hw + 10, ((v.x + 1) / 2) * w)), y: ((1 - v.y) / 2) * h, hw, bh, sel: f.x.id === picked.current || f.x.id === up });
      }
      for (const [id, R] of robots) if (!seen.has(id)) { over.remove(R.g); robots.delete(id); }
      const groups = groupTags(vis, tagHead); tagHead.clear();
      const heads = groups.map((g) => {
        for (const id of g.ids) tagHead.set(id, g.head.id);
        const more = g.ids.length - 1, el = g.head.el, tail = el.querySelector<HTMLElement>('[data-more]');
        if (more) { if (el.dataset.grp !== String(more)) { el.dataset.grp = String(more); if (tail) tail.textContent = `외 ${more}`; } }
        else if (el.dataset.grp) { delete el.dataset.grp; if (tail) tail.textContent = ''; }
        for (const L of vis) if (L !== g.head && g.ids.includes(L.id)) L.el.style.display = 'none';   // 묶인 나머지는 머리 이름표 하나로
        // 묶음 머리 칸 폭 = 지금 보이는 짧은 글 폭(겹침 피하기는 실제 그려진 칸으로)
        return more ? { ...g.head, hw: (el.offsetWidth || 2 * g.head.hw) / 2 } : g.head;
      });
      for (const L of placeTags(heads, w)) {
        const st = L.el.querySelector('i'), lb = L.el.querySelector<HTMLElement>('.lb');
        if (st) (st as HTMLElement).style.height = `${STEM + L.lift}px`;
        if (lb) lb.style.transform = L.dx ? `translateX(${L.dx.toFixed(1)}px)` : '';   // 옆으로 비킨 이름표 · 줄기는 로봇 위 그대로
        L.el.style.transform = `translate(${L.x.toFixed(1)}px,${L.y.toFixed(1)}px) translate(-50%,-100%)`;
      }
      if (look > 0 && !touched) {
        look -= raw; const n = near();
        if (n) { look = 0; a0 = first(); end = n; if (dur === 0) { aim(end); ctl.target.copy(end.tgt); ctl.update(); } else { fly = 0; ctl.enabled = false; } }
      }
      if (trip) {
        const sh = trip.step(raw); if (sh) { aim(sh); ctl.target.copy(sh.tgt); }
        if (trip.done) { trip = null; ctl.enabled = true; ctl.update(); }
      } else if (fly < 1) {
        if (pause > 0) pause -= raw; else fly = Math.min(1, fly + raw / dur);
        const s = shotMix(a0, end, fly); aim(s);
        if (fly >= 1) { ctl.target.copy(end.tgt); ctl.enabled = true; ctl.update(); }
      } else ctl.update();
      { const fg = scene.fog as THREE.Fog, ff = fogFor(cam.position.distanceTo(ctl.target)); fg.near = ff.near; fg.far = ff.far; }
      r.clear(); r.render(scene, cam); r.clearDepth(); r.render(over, cam); drawn = true;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { live = false; putLines.current = null; putObjs.current = null; if (sims) dropSimBoxes(sims); goHome.current = null; flyTo.current = null; zoomTo.current = null; canvas.removeEventListener('pointerdown', grab, true); canvas.removeEventListener('wheel', grab, true); cancelAnimationFrame(raf); ctl.dispose(); r.dispose(); };
  }, []);
  useEffect(() => { putLines.current?.(lineNow.current, marksNow.current); }, [lineKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { putObjs.current?.(objNow.current); }, [objKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const icon = (f: TileFacts): ReactNode => (GROUP['경고'](f) ? ic(13, IC.warn, '#ff4d4f') : f.sim ? ic(13, IC.box, '#4c9bff') : f.lostNow ? ic(13, IC.wifi, '#f2b705') : f.charging ? ic(13, IC.bolt, 'var(--u5-ok)') : null);   // 시안 K-04 충전 = 번개
  // 이름표 덧말 = 관제 타일 배지와 같은 상태 낱말(stateWord · W15 11/30 K-04 «사람 조종» · K-06 «대기» 가 타일과 달랐음) · 임무 이름은 그 뒤
  // 낱말 · 임무 이름은 글 마디를 나눔(영어판은 마디마다 사전으로 바꿈 · 한 마디로 붙으면 번역이 빠짐 · GATE d279366c C14)
  const sub = (f: TileFacts): ReactNode => { const w = stateWord(f) ?? (f.x.status ? STATUS_NAME[f.x.status] : ''), m = f.mission?.name;
    return w && m ? <><span>{w}</span> · <span>{m}</span></> : w || m || ''; };
  // 지도 위 로봇: 한 번 = 고름 · 두 번 = 로봇 탭. 끌어 돌린 뒤 떼는 click 은 고르지 않음(5 px 넘게 움직임)
  const down = useRef<{ x: number; y: number } | null>(null);
  // 두 번 누름의 로봇 = 첫 누름이 고른 로봇. 첫 누름이 카메라를 그 로봇으로 날리거나(움직임 줄이기면 바로) 옮기므로, 두 번째 자리를 다시 재면 다른 로봇이 걸림(Chrome 14:2x)
  const first = useRef<string | null>(null);
  const hit = (e: { clientX: number; clientY: number }) => {
    const d = down.current; if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return null;
    const m = marks.current; if (!m) return null;
    const b = m.getBoundingClientRect(), k = m.offsetWidth ? b.width / m.offsetWidth : 1;   // 무대 배율(좁은 화면은 무대를 줄여 그림 · 이름표 transform 은 무대 px)
    return robotAt(m, (e.clientX - b.left) / (k || 1), (e.clientY - b.top) / (k || 1));
  };
  // 이름표 누름: 혼자인 이름표 = 로봇 탭 · 묶음 이름표(data-grp) = 그 묶음으로 다가감
  const tagPress = (el: HTMLElement, id: string) => { if (el.dataset.grp) zoomTo.current?.(id); else open(id); };
  // 마우스를 올린 로봇(대기조 점 → 이름표): 이름표 위면 그 로봇, 아니면 로봇 머리 둘레(robotAt · 점이 이름표로 바뀌어도 같은 자리라 오락가락 없음)
  const hover = (e: { clientX: number; clientY: number; target: EventTarget }) => {
    const on = (e.target as HTMLElement).closest?.<HTMLElement>('[data-r3]'), m = marks.current;
    if (on) { hov.current = on.dataset.r3 ?? null; return; }
    if (!m) return; const b = m.getBoundingClientRect(), k = m.offsetWidth ? b.width / m.offsetWidth : 1;
    hov.current = robotAt(m, (e.clientX - b.left) / (k || 1), (e.clientY - b.top) / (k || 1));
  };
  return <div className="big st3" ref={box} onPointerMove={hover} onPointerLeave={() => { hov.current = null; }} data-from-mini={from ? '' : undefined} data-focus={focus || undefined}
    data-routes={new Set(lines.map((l) => l.id)).size} data-overlaps={marksAt.length} data-lines={show ? 'on' : 'off'}>
    <canvas id="site" ref={cv} aria-label="현장 3D" onPointerDown={(e) => { down.current = { x: e.clientX, y: e.clientY }; }}
      onClick={(e) => { if (e.detail >= 2) return; const id = hit(e); first.current = id; if (id) controlPick.set(id); }} onDoubleClick={(e) => { const id = first.current ?? hit(e); first.current = null; if (id) open(id); }}></canvas>
    <div className="mks" ref={marks}>{all.map((f) => { const k = tone(f); return <div key={f.x.id} className={`mk3 ${k === 'bad' ? 'r' : k === 'link' ? 'o' : k === 'rest' ? 'sim' : ''}${f.x.id === sel ? ' sel' : ''}`} data-n={f.x.name} data-r3={f.x.id} style={{ display: 'none' }}
      role="button" tabIndex={0} aria-pressed={f.x.id === sel} title="로봇 탭에서 열기" onClick={(e) => tagPress(e.currentTarget, f.x.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tagPress(e.currentTarget, f.x.id); } }}><span className="lb">{icon(f)}<span translate="no">{f.x.name}</span><small>{sub(f)}</small><b data-more></b></span><i></i></div>; })}</div>
    <SiteHint />
    {home && <SiteHome go={home} />}
  </div>;
}

/** 임무 탭 지도 칸 3D(시안 u6 점토 현장): 판에 3D 모형(model_sha256)이 있으면 점토 결(clay3d.ts · 지도 탭 미리 보기와 같은 값)로 그리고,
 *  경로 · 지점 번호 · 로봇 · 둥근 메뉴는 그 위 SVG 겹(칸 px)에 얹는다. 좌표 = 지도 world(m, x 동 · y 북 · z 위).
 *  지점 · 로봇은 카메라로 투영한 화면 좌표(toScreen), 누름은 바닥면(z = 바닥 높이)과의 광선 교차로 지도 좌표(fromScreen).
 *  모형이 없거나(404) 3D 를 못 그리면 부르는 쪽이 2D 로 돌아간다(까닭 줄 없음 · 2D 가 그대로 보이므로).
 *  마우스 조작 = 관제 지도 보기와 같은 것(proto/u5map siteOrbit · 팀장 12/02 15:20): 왼쪽 끌기 돌리기 · 휠 확대 · 오른쪽 끌기 옮기기 · 감쇠 없음(orbit3 sceneOrbit) · 「전체 보기」 칩 · 안내 칩.
 *  W130(팀장 02:5x) 키는 그대로: 칸에 초점이 있을 때 WASD 앞뒤 · 옆, ← → 돌기(바라볼 점과 카메라가 함께 움직여 돌리기 중심이 따라감).
 *  우클릭 자리 = 그 픽셀 아래 표면(goalpick surfaceGoal · 로봇 탭 목표점과 같은 규칙: 계단 윗면 높이 · 지붕 거절 · 위에서 본 실내 허용) */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { flushSync } from 'react-dom';
import type { MapVersion } from '../../../contracts/ts';
import { ApiFail } from '../api';
import { useTheme } from '../theme';
import { CLAY_CAM, accentOf, clayCam, clayBox, clayCoat, clayFocus, claySpan, simBoxes, tintSimBoxes } from '../clay3d';
import { colorModel, decodeMapModel, disposeMapScene, floorZ, modelBytes, modelOf, readFactoryModel, worldGroup } from './map3d';
import { mapLook } from '../maplook';
import { pixelM, type Route } from './missiontab';
import { MIN_UP, surfaceGoal, PICK_NOTE, type Hit } from '../goalpick';
import { floorMeshes } from '../proto/tileview';
import { SiteHint, SiteHome, flight, shotMix, siteOrbit, type SiteShot } from '../proto/u5map';
import { loadGo2, loadWalk, type Body, type Walk } from '../proto/site';
import { lightRobot, poseBody, robotLight } from '../proto/tileview';
import { robotLights } from './u4/go2view';
import { rt, useLive } from '../rt';
import { MOVE_MIN, REPORT_STALE_MS, go2Pose } from '../go2model';
import { screenRuns } from '../screenline';

type P2 = [number, number];

/** 지도 좌표(x, y) · 바닥 높이 z → 칸 안 화면 px(왼쪽 위 0). 카메라 뒤면 null */
export function toScreen(cam: THREE.Camera, [x, y]: P2, z: number, w: number, h: number): P2 | null {
  cam.updateMatrixWorld();
  const v = new THREE.Vector3(x, y, z);
  if (v.clone().applyMatrix4(cam.matrixWorldInverse).z >= 0) return null;   // 카메라는 -z 를 본다: 0 이상 = 뒤
  const p = v.project(cam);
  return [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h];
}

/** 칸 안 화면 px → 바닥면(z) 위 지도 좌표. 바닥을 못 만나면(하늘 쪽) null */
export function fromScreen(cam: THREE.Camera, [px, py]: P2, z: number, w: number, h: number): P2 | null {
  cam.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((px / w) * 2 - 1, 1 - (py / h) * 2), cam);
  const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3());
  return hit ? [hit.x, hit.y] : null;
}

/** 시안 시점 카메라(값은 clay3d.ts CLAY_CAM · clayCam 에서만 읽음): 판 가운데(c · 바닥 z)를 보는 원근 카메라 */
export function clayCamera(c: { x: number; y: number }, span: number, z: number, aspect: number) {
  const cam = new THREE.PerspectiveCamera(CLAY_CAM.fov, aspect, 0.1, span * 6 + 100); cam.up.set(0, 0, 1);
  const p = clayCam(c, span); cam.position.set(p.x, p.y, z + p.z); cam.lookAt(c.x, c.y, z); cam.updateMatrixWorld();
  return cam;
}

/** 우클릭 자리 표면: 고른 면(지도 좌표 · z 위 · 법선 위 성분) 또는 거절 글 */
export type Surf = { x: number; y: number; z: number; up: number } | { why: string };
/** 다 그린 3D 칸의 투영: 칸 크기(w, h) · 지도 → 화면(그 자리 표면 높이) · 화면 → 바닥면 지도 · 화면 → 표면(모형을 못 맞히면 null) */
export type Proj = { w: number; h: number; to: (p: { x: number; y: number }) => P2; from: (s: P2) => P2 | null; pick?: (s: P2) => Surf | null;
  /** 지도 좌표 꺾은선 → 화면 토막들(카메라 뒤 · 칸 밖은 클립 공간에서 자름 · screenline). 선은 모두 이것으로 그린다(점마다 to 로 잇지 않음) */ line: (pts: { x: number; y: number }[]) => P2[][] };

/** client px → 칸 px(viewBox). W130 어긋남 까닭: App 무대가 transform scale(s) 로 줄어 있어 client px 는 줄어든 값인데 칸 크기(clientWidth)는 줄기 전 값 →
 *  둘을 섞으면 칸 왼쪽 위에서 멀수록 (1 − s) 만큼 빗나감. 화면에 그려진 크기(getBoundingClientRect)로 나눠 칸 px 로 되돌린다. 크기를 모르면(0) 1:1 */
export function viewPx(cx: number, cy: number, r: { left: number; top: number; width: number; height: number }, w: number, h: number): P2 {
  const kx = r.width ? w / r.width : 1, ky = r.height ? h / r.height : 1;
  return [(cx - r.left) * kx, (cy - r.top) * ky];
}

/** 그린 대로 보이는 면만(숨긴 천장 · 반투명 금지 구역 · 단면으로 잘린 윗부분은 누름도 지나감) */
/** 비켜 서기용: 숨김 · 투명이 아닌 면은 잘린(지붕 너머 보기) 면도 막는 것으로 셈. 카메라가 건물 안 · 벽 뒤로 들어가지 않게 */
const solid = (h: THREE.Intersection) => {
  for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (!o.visible) return false;
  const m = (h.object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined, mt = Array.isArray(m) ? m[0] : m;
  return !!mt && !mt.transparent;
};
const seen = (h: THREE.Intersection) => {
  for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (!o.visible) return false;
  const m = (h.object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined, mt = Array.isArray(m) ? m[0] : m;
  if (!mt || mt.transparent) return false;
  return !(mt.clippingPlanes ?? []).some((p) => p.distanceToPoint(h.point) < 0);
};
const down = new THREE.Raycaster(), cast = new THREE.Raycaster();
/** 그 자리(지도 x · y) 걸을 바닥 높이: 현장 바닥 메시(proto/tileview floorMeshes · fk_ground · road · pave · stair …)를 위에서 아래로. 바닥 이름이 없는 모형(스캔)은
 *  보이는 면 중 처음 맞은 위를 향한 면. 없으면 NaN */
export function floorAtOf(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const list = floorMeshes(root), top = new THREE.Box3().setFromObject(root).max.z + 10, memo = new Map<string, number>();
  return (x: number, y: number) => {
    const k = `${x.toFixed(3)},${y.toFixed(3)}`, got = memo.get(k);
    if (got !== undefined) return got;
    down.set(new THREE.Vector3(x, y, top), new THREE.Vector3(0, 0, -1)); down.far = Infinity;
    const hits = (list.length ? down.intersectObjects(list, false) : down.intersectObject(root, true)).filter((h) => seen(h) && h.face && h.face.normal.clone().transformDirection(h.object.matrixWorld).z >= MIN_UP);
    const z = hits[0] ? hits[0].point.z : NaN;
    if (memo.size > 512) memo.clear();
    memo.set(k, z); return z;
  };
}

/** 칸 px(s) 아래 표면(goalpick surfaceGoal 한 곳). top = 위에서 내려다본 시점(지붕 너머 실내 허용 · 옛 topIndoor). 모형을 못 맞히면 null */
export function surfaceAt(cam: THREE.Camera, [px, py]: P2, w: number, h: number, root: THREE.Object3D, floorAt: (x: number, y: number) => number, top = false): Surf | null {
  cam.updateMatrixWorld(); root.updateMatrixWorld(true);
  cast.setFromCamera(new THREE.Vector2((px / w) * 2 - 1, 1 - (py / h) * 2), cam); cast.far = Infinity;
  const hits: Hit[] = cast.intersectObject(root, true).filter((x) => x.face && seen(x))
    .map((x) => ({ x: x.point.x, y: x.point.y, z: x.point.z, up: x.face!.normal.clone().transformDirection(x.object.matrixWorld).z, distance: x.distance, key: x.object as unknown }));
  if (!hits.length) return null;
  const s = surfaceGoal({ hits, floorAt, top, front: { distance: hits[0].distance, up: hits[0].up }, dirZ: cast.ray.direction.z });
  if ('why' in s) return s;
  if (!s.level) return { why: PICK_NOTE.level };
  return { x: s.hit.x, y: s.hit.y, z: s.hit.z, up: s.hit.up };
}

/** 키 이동(W130): 앞뒤 · 옆 = 바닥 위에서 보는 쪽으로 · 돌기 = 바라볼 점 둘레. 빠르기는 판 크기에 맞춤 · Shift 세 배 */
export const WALK = { turn: 1.4, run: 3 };
export type Move = 'f' | 'b' | 'l' | 'r' | 'tl' | 'tr';
// 로봇 시야(EYE_KEYS) · 우리 키보드 조종과 같은 표: A D = 돌기 · ← → = 옆(팀장 12/02 04:11)
const KEYS: Record<string, Move> = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'tl', KeyD: 'tr', ArrowLeft: 'l', ArrowRight: 'r' };
/** 키(code) → 움직임. Space(늘 STOP) · 다른 키는 null */
export const walkKey = (code: string): Move | null => KEYS[code] ?? null;
const typed = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
/** 쥔 키만큼 카메라와 바라볼 점을 함께 옮김(z 위 지도 좌표). 앞 = 카메라가 보는 쪽을 바닥에 눕힌 쪽 · 돌기 = 바라볼 점 둘레 z 축 */
export function walkStep(cam: THREE.Camera, tgt: THREE.Vector3, held: ReadonlySet<Move>, dt: number, speed: number) {
  const f = (held.has('f') ? 1 : 0) - (held.has('b') ? 1 : 0), s = (held.has('r') ? 1 : 0) - (held.has('l') ? 1 : 0), t = (held.has('tl') ? 1 : 0) - (held.has('tr') ? 1 : 0);
  if (t) { const o = cam.position.clone().sub(tgt).applyAxisAngle(new THREE.Vector3(0, 0, 1), t * WALK.turn * dt); cam.position.copy(tgt).add(o); }
  if (!f && !s) return;
  const fw = tgt.clone().sub(cam.position).setZ(0); if (fw.lengthSq() < 1e-9) fw.set(Math.cos(0), Math.sin(0), 0); fw.normalize();
  const mv = fw.clone().multiplyScalar(f).add(new THREE.Vector3(fw.y, -fw.x, 0).multiplyScalar(s)).multiplyScalar(speed * dt);
  cam.position.add(mv); tgt.add(mv);
}
/** 시점 값(proto/u5map SiteShot · 날기 flight 를 같이 씀) ↔ z 위 카메라: 방위 az = x 쪽 sin · y 쪽 cos, 높이각 el = 바닥에서 */
export const shotOfZ = (pos: THREE.Vector3, tgt: THREE.Vector3): SiteShot => {
  const o = pos.clone().sub(tgt), d = o.length() || 1;
  return { tgt: tgt.clone(), el: Math.asin(Math.min(1, Math.max(-1, o.z / d))), az: Math.atan2(o.x, o.y), d };
};
export const posOfZ = (s: SiteShot) => new THREE.Vector3(s.tgt.x + Math.sin(s.az) * Math.cos(s.el) * s.d, s.tgt.y + Math.cos(s.az) * Math.cos(s.el) * s.d, s.tgt.z + Math.sin(s.el) * s.d);

/** 3D 칸 위 겹에서 쓰는 경로(px = 화면 투영 · runs = 잘린 화면 토막 · r = 화면 px 반지름 · 구간 다시 계산). 2D 면 받은 그대로 */
export function route3(route: Route, p: Proj): Route {
  const px = (w: { x: number; y: number }) => p.to(w);
  let n = -1;   // 2D 구간과 같은 차례(이어진 지점 쌍만) · 금지 구역 겹침(hit)은 2D 판정 그대로
  // 2D 와 같은 곧은 선분(지점 사이 하나 · 카메라 뒤 · 칸 밖은 클립 공간에서 끊음 · screenline)
  // 돌아가는 길(s.path · 그림 픽셀)은 지도 좌표로 되돌려 같은 꺾은선으로 투영
  const segs = route.on.slice(1).flatMap((b, k) => { const a = route.on[k]; if (b.i !== a.i + 1) return []; const s = route.segs[++n];
    const way = s?.path && route.v ? s.path.map((q) => pixelM(route.v!, q)) : [a.w, b.w];
    return p.line(way).map((run) => ({ a: run[0], b: run[run.length - 1], c: undefined as P2 | undefined, path: s?.path ? run : undefined, hit: !!s?.hit })); });
  return { ...route, px, runs: p.line, segs, r: 11 };
}

/** 지금 그리는 칸의 경로(3D 겹이면 투영된 것). 로봇 이름표 · 시뮬 점이 이 값으로 자리를 잡는다 */
export const RouteView = createContext<Route | null>(null);
export const useRouteView = (route: Route) => useContext(RouteView) ?? route;

/** 이 판을 3D 로 그릴지(모형 sha 있음) */
export const has3D = (v?: MapVersion | null) => !!modelOf(v);

/** 3D 칸: 모형을 받아 시안 시점에서 시작해(칸 크기가 바뀌면 다시) 투영을 ready 로 넘긴다. 못 그리면 off.
 *  W130: 이 칸(tabIndex 0)에 초점이 있을 때만 WASD · 방향키를 받는다(글 입력칸 · Space 는 건드리지 않음). 왼쪽 끌기 = 둘러보기(끈 뒤 click 은 먹음) · 휠 = 앞뒤.
 *  children(경로 · 지점 겹)은 이 칸 안에 놓여 키 · 끌기가 겹 위에서도 닿는다. data-cam = 지금 카메라(x,y,z,yaw,pitch · 시험 · 사진 확인용) */
/** 임무 탭 첫 화면 카메라(B4 · 팀장 12/02 16:38): top = 위에서 본 컬러 지도(폭 맞춤 · 끌면 위아래로 옮김) · tilt = 고른 임무 경로로 기울어 다가감.
 *  follow = 경로 지점 차례(그 지점으로 날아감 · 끌면 멈추고 손을 넘김). 값이 없으면 옛 시안 시점(만들기 지도) */
export type Cam3 = { view: 'top' | 'tilt' | 'rear' | 'eye'; pts?: { x: number; y: number }[]; follow?: number | null; stop?: () => void;
  /** 따라가기 지점마다 다가오는 방향(rad · x 축에서 왼쪽 · 앞 경로 점 → 그 지점). 없으면 앞 지점에서 */ heads?: number[];
  /** 시뮬 보기(팀장 12/03 13:43): 키는 시뮬 로봇 조종(serverdrive)이 받고 카메라는 키를 받지 않음 · 로봇 시야도 로봇 실시간 자리를 따라감(끌기 = 둘러보기만) */ drive?: boolean;
  /** 따라 볼 로봇(id · 목록의 지도 좌표 · yaw = x 축에서 왼쪽으로 rad). 있으면 Go2 모형이 실시간 자리(없으면 목록 자리)에 섬 */ bot?: (Bot & { id: string; floor: string }) | null };
export type Bot = { x: number; y: number; yaw: number; q?: number[] | null; tilt?: number[] | null; walk?: boolean };
/** 실시간 state 로 고친 로봇 자세(같은 층 자리만 · 관절은 새 값일 때만 · 걷기 = 서버 speed). 실시간이 없으면 목록 자리 그대로 */
export function liveBot(base: Bot & { floor: string }, s: ReturnType<typeof useLive>['state'], fresh: boolean): Bot {
  const l = s?.location, here = !!l && l.floor_id === base.floor && l.x != null && l.y != null && Number.isFinite(l.x) && Number.isFinite(l.y);
  const pose = go2Pose(s, fresh);
  return { x: here ? l!.x! : base.x, y: here ? l!.y! : base.y, yaw: here && l!.yaw != null ? l!.yaw : base.yaw, q: pose?.q ?? null, tilt: pose?.wxyz ?? null, walk: fresh && (s?.speed ?? 0) > MOVE_MIN };
}
/** 실시간을 이 작은 칸에서만 받아(지도 칸 전체를 다시 그리지 않음) 자세가 바뀔 때 3D 로 넘김 */
function BotLive({ base, to }: { base: Bot & { id: string; floor: string }; to: (b: Bot) => void }) {
  const l = useLive(base.id), b = liveBot(base, l.state, rt.now() - l.stateAt <= REPORT_STALE_MS);
  const key = `${b.x.toFixed(3)},${b.y.toFixed(3)},${b.yaw.toFixed(3)},${b.walk ? 1 : 0},${(b.q ?? []).map((v) => v.toFixed(3)).join(' ')}`;
  useEffect(() => { to(b); }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
/** 임무 지도 v3j(팀장 12/02 04:39 승인) 카메라 값: 뒤 2m = 로봇 뒤 2 m · 바닥 위 1.26 m 에서 앞 0.85 m · 0.35 m 를 봄.
 *  로봇 시야 = 몸 앞 0.34 m · 몸 높이 0.94 배(0.39 m 이상) · 수평에서 조금 숙임 · 렌즈 50°. 키 = 방향키 ↑↓ · W S 앞뒤 · ← → 옆 · A D 돌기(우리 키보드 조종과 같음) */
export const BOT_CAM = { back: 2, up: 1.26, ahead: 0.85, aim: 0.35, eyeFwd: 0.34, eyeK: 0.94, eyeMin: 0.39, pitch: -0.02, fov: 50, walk: 3.2, turn: 1.85, drag: 0.003, pitchMax: 1.35 };
const EYE_KEYS: Record<string, Move> = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', ArrowLeft: 'l', ArrowRight: 'r', KeyA: 'tl', KeyD: 'tr' };
/** 로봇 시야 키(code) → 움직임. 그 밖 null */
export const eyeKey = (code: string): Move | null => EYE_KEYS[code] ?? null;
/** 뒤 2m 시점(카메라 자리 · 바라볼 점). z = 로봇 발밑 바닥 */
export function rearShot(b: Pick<Bot, 'x' | 'y' | 'yaw'>, z: number): SiteShot {
  const fx = Math.cos(b.yaw), fy = Math.sin(b.yaw);
  return shotOfZ(new THREE.Vector3(b.x - fx * BOT_CAM.back, b.y - fy * BOT_CAM.back, z + BOT_CAM.up), new THREE.Vector3(b.x + fx * BOT_CAM.ahead, b.y + fy * BOT_CAM.ahead, z + BOT_CAM.aim));
}
/** 로봇 시야 한 걸음: 쥔 키만큼 눈 자리(x, y)와 방향(yaw)을 바꿈 */
export function eyeStep(e: { x: number; y: number; yaw: number }, held: ReadonlySet<Move>, dt: number, speed: number) {
  const f = (held.has('f') ? 1 : 0) - (held.has('b') ? 1 : 0), s = (held.has('r') ? 1 : 0) - (held.has('l') ? 1 : 0), t = (held.has('tl') ? 1 : 0) - (held.has('tr') ? 1 : 0);
  e.yaw += t * BOT_CAM.turn * dt;
  if (f || s) { const k = speed * dt / Math.hypot(f, s), c = Math.cos(e.yaw), n = Math.sin(e.yaw); e.x += (c * f + n * s) * k; e.y += (n * f - c * s) * k; }
}
/** 3D 따라가기 지점 시점(팀장 12/03 22:30 · 시안 mission_map_sian_v3* 처럼 3D 공간 안에서): 다가오는 방향 뒤 back m · 바닥 위 up m 에서 그 지점(aim m 높이)을 봄 */
/** 반려 23:13: 땅 높이(2.2 m)는 벽 · 탱크를 정면으로 봐서, 지점과 다음 동선이 함께 보이게 다가오는 쪽 뒤 back m · 위 up m(약 40° 내려봄 · 칸 가로 약 50 m: 지점과 둘레 · 다음 동선이 한 장에) ·
 *  바라볼 점은 지점에서 다음 지점 쪽으로 lead(길이의 35 %, 최대 m) 옮긴 자리 */
export const STOP_CAM = { minUp: 40, el: Math.PI / 4, span: 1.2, aim: 1, lift: 0.45, flyMin: 1.6, flyMax: 3.4, flyPerM: 1 / 120 };
/** 조정 23:33 단순 규칙: 바라볼 점 = 지점과 다음 지점 가운데 · 45° 내려봄 · 높이 40 m 이상 · 거리는 두 지점이 화면 안에 함께(두 지점 사이 × 1.2 가 칸 세로에 들어오게 · 렌즈 40°) */
export function stopTarget(p: { x: number; y: number }, next: { x: number; y: number } | undefined, z: number) {
  return new THREE.Vector3(next ? (p.x + next.x) / 2 : p.x, next ? (p.y + next.y) / 2 : p.y, z + STOP_CAM.aim);
}
export function stopShot(p: { x: number; y: number }, yaw: number, z: number, next?: { x: number; y: number }, upK = 1): SiteShot {
  const tgt = stopTarget(p, next, z), len = next ? Math.hypot(next.x - p.x, next.y - p.y) : 0;
  const d = Math.max(STOP_CAM.minUp / Math.sin(STOP_CAM.el), (len * STOP_CAM.span) / (2 * Math.tan((20 * Math.PI) / 180))) * upK;
  const h = d * Math.cos(STOP_CAM.el), fx = Math.cos(yaw), fy = Math.sin(yaw);
  return shotOfZ(new THREE.Vector3(tgt.x - fx * h, tgt.y - fy * h, tgt.z + d * Math.sin(STOP_CAM.el)), tgt);
}
/** 비켜 서기 차례: 다가오는 방향에서 좌우로 돌림(rad) × 높이 배(1 → 1.6) · 모두 막히면 가장 높은 자리에서 막는 면 앞으로 당김 */
export const STOP_TRY = { yaw: [0, 0.5, -0.5, 1, -1, 1.6, -1.6, Math.PI], up: [1, 1.5, 2.2], side: 5 };
/** 지점 → 지점 비행: 같은 감속 곡선(shotMix)에 위로 넘는 호를 더함(가운데에서 거리 + 이동 길이 × lift · 각도는 35° 까지). 땅 높이로 건물을 뚫고 지나가지 않고,
 *  처음 · 끝 빠르기 0 이라 도착 · 출발에서 튀지 않음. 길이에 따라 1.6 ~ 3.4 초 */
export function arcFlight(a: SiteShot, b: SiteShot) {
  const len = a.tgt.distanceTo(b.tgt), dur = calmMotion() ? 0 : Math.min(STOP_CAM.flyMax, Math.max(STOP_CAM.flyMin, len * STOP_CAM.flyPerM + STOP_CAM.flyMin));
  let az = b.az - a.az; az = Math.atan2(Math.sin(az), Math.cos(az));
  const to = { ...b, az: a.az + az }; let t = dur <= 0 ? 1 : 0, live = true;
  const top = (35 * Math.PI) / 180;
  return {
    get done() { return !live || t >= 1; },
    step(dt: number): SiteShot | null {
      if (!live) return null; t = dur <= 0 ? 1 : Math.min(1, t + dt / dur);
      const s = shotMix(a, to, t), k = Math.sin(Math.PI * arcEase(t));
      s.d += k * len * STOP_CAM.lift; s.el += k * Math.max(0, top - s.el);
      if (t >= 1) live = false; return s;
    },
    stop() { live = false; },
  };
}
const arcEase = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const calmMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** 위에서 본 시점: 판 전체 폭이 칸 폭에 맞게 · 북쪽이 위(카메라는 남쪽에서 거의 수직) */
export function topShot(c: { x: number; y: number }, width: number, z: number, aspect: number, fov = CLAY_CAM.fov): SiteShot {
  const half = Math.tan((fov * Math.PI) / 360), d = width / 2 / (half * Math.max(0.2, aspect));
  return { tgt: new THREE.Vector3(c.x, c.y, z), el: (89 * Math.PI) / 180, az: Math.PI, d };
}
/** 위에서 본 시점을 고른 임무 경로에 맞춤(둘레 여백 1.4 배 · 40 m 아래로 다가가지 않음 · 남북 길이도 칸 높이에 들어오게). 팀장 12/03 20:32: 임무를 고르면 판 전체 말고 그 경로 중심 */
export function topFit(pts: { x: number; y: number }[], z: number, aspect: number, min = 40, fov = CLAY_CAM.fov): SiteShot {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const a = Math.max(0.2, aspect), w = Math.max(min, (x1 - x0) * 1.4, (y1 - y0) * 1.4 * a);
  return topShot({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, w, z, aspect, fov);
}
/** 2D 옮기기 한계: 바라볼 점(x, y)을 판 둘레 상자 안으로. 판 끝 = 칸 가운데까지 끌어 볼 수 있음 · 그 너머(빈 바깥)로는 안 감 */
export function panClamp(t: THREE.Vector3, box: THREE.Box3) {
  return new THREE.Vector3(Math.min(box.max.x, Math.max(box.min.x, t.x)), Math.min(box.max.y, Math.max(box.min.y, t.y)), t.z);
}
/** 기운 시점: 점들 둘레가 칸에 들어오게(여백 1.35 배) · 남쪽에서 40° */
export function tiltShot(pts: { x: number; y: number }[], z: number, aspect: number, min = 40, fov = CLAY_CAM.fov): SiteShot | null {
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const half = Math.tan((fov * Math.PI) / 360), w = Math.max(min, x1 - x0), h = Math.max(min, y1 - y0), el = (40 * Math.PI) / 180;
  // 남북 길이 h 는 기운 화면에서 h · sin(el) 만큼 세로로 보임(전엔 sin 으로 나눠 2 배 넘게 멀었음)
  const d = Math.max(w / (2 * half * Math.max(0.2, aspect)), (h * Math.sin(el)) / (2 * half)) * 1.35;
  return { tgt: new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, z), el, az: Math.PI, d };
}

export function MissionMap3D({ v, ready, off, children, label, factory = false, menu = false, tags = false, cam3, nogo = true }: { factory?: boolean;
  /** 모형에 구워진 접근 금지 면(이름 nogo*) 보이기 · 임무 지도 구역 칩(B4.4). 기본 = 보임 */ nogo?: boolean; v: MapVersion; ready: (p: Proj | null) => void; off: (why: string) => void; children?: ReactNode; label?: string;
  /** 우클릭 = 할 일 창(만들기): 오른쪽 끌기 옮기기를 끔 */ menu?: boolean;
  /** 칸 오른쪽 위에 층 칩(.u6-tags)이 있음: 「전체 보기」 를 그 밑으로 */ tags?: boolean; cam3?: Cam3 }) {
  const home = useRef<(() => void) | null>(null), [can, setCan] = useState(false), menuNow = useRef(menu);
  menuNow.current = menu;
  const camNow = useRef(cam3); camNow.current = cam3;
  const steer = useRef<((c: Cam3, jump: boolean) => void) | null>(null);
  // 임무 탭 지도는 테마와 상관없이 밝은 판(팀장 12/06 05:59 「임무든 지도 편집 쪽이든 어두운 지도 톤 다시 밝은 걸로」 · 지도 탭 큰 칸 persp 그림과 같은 톤)
  const host = useRef<HTMLDivElement>(null), look = useRef<((light: boolean) => void) | null>(null), [, theme] = useTheme(), light = true, lightNow = useRef(light);
  useEffect(() => { look.current?.(light); }, [theme]);   // 테마가 바뀌어도 판은 밝게(구역 칠 · 강조색만 다시)
  const nogoNow = useRef(nogo); nogoNow.current = nogo;
  const fence = useRef<((on: boolean) => void) | null>(null);
  useEffect(() => { fence.current?.(nogo); }, [nogo]);
  const botTo = useRef<((b: Bot | null) => void) | null>(null);
  useEffect(() => {
    setCan(false);
    let live = true, gl: THREE.WebGLRenderer | null = null, ro: ResizeObserver | null = null, unbind = () => {}, dropBot = () => {};
    const stop = new AbortController(), scene = new THREE.Scene();
    let pickModel: THREE.Group | null = null;
    ready(null);
    (async () => {
      let buf: ArrayBuffer;
      try { buf = await modelBytes(v.id, modelOf(v)!, stop.signal); } catch (e) {
        if (!live || (e instanceof ApiFail && e.code === 'CANCELED')) return;
        return off(e instanceof ApiFail ? e.message : '3D 모형을 받지 못했습니다.');
      }
      try {
        const approved = await decodeMapModel(buf);
        if (!live) { disposeMapScene(approved); return; }
        // 컬러 모형(관제 지도 보기와 같은 질감 glb): 큰 공장 1 층 = factory_kr.glb · 다른 층(2 층 · 지붕 · 다른 현장)은 /map-renders/index.json 그 판 줄의 "glb"(렌더 작업이 넣음). 없으면 점토
        const painted = factory ? await readFactoryModel(stop.signal).catch(() => null) : await colorModel(v.id, stop.signal);
        if (!live) { disposeMapScene(approved); if (painted) disposeMapScene(painted); return; }
        const root = painted ?? approved;
        const z = floorZ(approved, v), model = worldGroup();
        model.add(root); scene.add(model);
        // 접근 금지 면(재질 · 면 이름 nogo* · fk_nogo*, 재질을 갈기 전에 셈) + 아래 mapLook 이 판 features.zones 로 까는 빗금 면 · 테두리: 구역 칩으로 함께 숨김(B4.4)
        const fences: THREE.Object3D[] = [];
        root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && [(m.material as THREE.Material | undefined)?.name, m.name].some((n) => n?.replace(/^fk_/, '').startsWith('nogo'))) fences.push(m); });
        // 질감판은 표시용이다. 지점 높이와 누른 표면은 등록 판에서 잰다.
        if (painted) { pickModel = worldGroup(); pickModel.add(approved); clayCoat(approved); }
        const surface = pickModel ?? model;
        try { gl = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch { return off('이 브라우저에서 3D 를 그릴 수 없습니다.'); }
        const el = host.current!;
        gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); gl.outputColorSpace = THREE.SRGBColorSpace;
        el.prepend(gl.domElement);
        const before = new Set(scene.children);
        const appearance = mapLook(gl, scene, root, model, z, v);
        for (const o of scene.children) if (!before.has(o) && ((o as THREE.Mesh).isMesh || (o as THREE.LineLoop).isLine)) fences.push(o);
        const sims = simBoxes(v.features.objects, z, accentOf(el)); scene.add(sims); el.dataset.simObjects = String(sims.children.length);   // 시뮬 물체(23) = 지도 탭과 같은 점선 상자 · 바닥(z) 위
        const { c, size } = clayFocus(approved, clayBox(surface));
        const span = claySpan(size), cam = clayCamera(c, span, z, 1);
        cam.far = Math.max(cam.far, span * 8 + 200); cam.near = 0.05;
        const floorAt = floorAtOf(surface), named = floorMeshes(surface).length > 0;
        const at = (q: { x: number; y: number }) => { const hz = named ? floorAt(q.x, q.y) : NaN; return Number.isFinite(hz) ? hz : z; };
        // 마우스 = 관제 지도 보기 조작(siteOrbit · 같은 감쇠 · 같은 단추). 거리 한계만 첫 시점 거리에 맞춤(가까이 0.08 배 · 멀리 3 배)
        const tgt = new THREE.Vector3(c.x, c.y, z), d0 = cam.position.distanceTo(tgt), first = shotOfZ(cam.position, tgt);
        const dMin = Math.max(0.5, d0 * 0.08), ctl = siteOrbit(cam, el, dMin, d0 * 3);
        ctl.target.copy(tgt); ctl.update();
        // 우클릭이 할 일 창인 칸(만들기)은 오른쪽 끌기 옮기기를 끔(Shift + 왼쪽 끌기로 옮김 · OrbitControls 기본)
        if (menuNow.current) ctl.mouseButtons.RIGHT = null;
        // 키: 빠르기 = 판 크기에 맞춤(작은 집 2 m/s · 큰 공장 60 m/s 까지) · Shift 세 배
        const held = new Set<Move>(), speed = Math.min(60, Math.max(2, span * 0.12)), dir = new THREE.Vector3();
        let fast = false, trip: ReturnType<typeof flight> | null = null;
        // 로봇 뒤 2m · 로봇 시야(v3j): 이 둘에서는 지도 돌리기(siteOrbit)를 끄고 카메라가 로봇을 따라감 · 로봇 시야는 키 · 끌기로 둘러봄
        let mode: Cam3['view'] = 'top';
        const free = () => mode === 'rear' || mode === 'eye';
        // Go2 모형(관제 · 지도 탭과 같은 loadGo2 · 정면 +z · y 위) → 지도 z 위로 눕히고 yaw 로 돌림. 보이는 자리는 받은 자세로 부드럽게 따라감(매치무브: 카메라도 이 자리에서 잼)
        const botG = new THREE.Group(), botIn = new THREE.Group(); botIn.rotation.x = Math.PI / 2; botG.add(botIn); botG.visible = false;
        // 로봇은 따로 된 장면 · 로봇 탭과 같은 빛(robotLights: 하늘 빛 · 열쇠 · 초록 · 파랑 테두리, 몸에 붙어 함께 돎 · lightRobot 판 값)으로 지도 뒤에 한 번 더 그림.
        // 깊이는 지우지 않아 벽 뒤에 가리면 가려짐 · 공장 지도는 이 빛을 받지 않음
        const botScene = new THREE.Scene(); botScene.add(botG);
        const botLit = robotLights(botScene, botIn); botLit.hemi.position.set(0, 0, 1);   // 하늘 = 지도 z 위
        // 로봇 탭 3D(robotu4 mount pin: true)의 위 핀 조명 값 그대로 · 몸에 붙음
        const pin = new THREE.SpotLight(0xf4f7ff, 6.0, 0, 0.24, 0.65, 0); pin.position.set(0.25, 2.3, 1.0); pin.target.position.set(0, 0.2, 0); botIn.add(pin, pin.target);
        let body: Body | null = null, walkRec: Walk | null = null, want: Bot | null = camNow.current?.bot ?? null, shown: Bot | null = null, botT = 0;
        const eye = { x: 0, y: 0, yaw: 0, pitch: BOT_CAM.pitch, h: BOT_CAM.eyeMin }, peek = { yaw: 0 }, orbit = { yaw: 0 };   // orbit = 시뮬 보기 뒤 2m 에서 끌어 로봇 둘레로 돌린 만큼   // peek = 시뮬 보기 로봇 시야에서 끌어 돌린 만큼(몸 방향 기준)
        const driving = () => !!camNow.current?.drive;
        // 벽 당김(관제 타일 camPull 과 같은 규칙): 로봇 머리 → 뒤 2m 자리 사이에 보이는 면이 있으면 그 면 15 cm 앞(로봇에서 0.6 m 아래로는 안 당김). 같은 자리면 지난 값
        // 걷는 로봇 발밑 높이: 매 틀 새 자리라 floorAt 기억이 안 맞고 바닥 메시 전체에 광선(img10 · 11). 5 cm 넘게 움직였을 때만 다시 잼
        let botZ = { x: NaN, y: NaN, z: 0 };
        const atBot = (q: { x: number; y: number }) => { if (!(Math.hypot(q.x - botZ.x, q.y - botZ.y) < 0.05)) botZ = { x: q.x, y: q.y, z: at(q) }; return botZ.z; };
        const pullRay = new THREE.Raycaster(); let pullKey = '', pullShot: SiteShot | null = null, pullK = 1, pullAt = -1e9;
        // 팀장 12/06 img10 · 11 「시뮬 화면이 매끄럽지 않음」: 걷는 동안 매 틀 공장 모형 전체에 광선을 쏴 틀마다 수십 ms(GPU 실측 6 초 중 0.74 초).
        //  카메라 자리는 매 틀 새로 잡고, 벽 당김 비율(pullK)만 0.2 초마다 다시 잼(그 사이 0.2 m 남짓 움직임 · 벽 앞 0.15 m 여유 안)
        const rearAt = (b: Bot, yaw: number): SiteShot => {
          const zb = atBot(b), sh = rearShot({ ...b, yaw }, zb), key = `${b.x.toFixed(2)},${b.y.toFixed(2)},${yaw.toFixed(3)}`;
          if (key === pullKey && pullShot) return pullShot;
          const head0 = new THREE.Vector3(b.x, b.y, zb + BOT_CAM.aim), pos = posOfZ(sh), to = pos.clone().sub(head0), len = to.length(), t = performance.now();
          if (t - pullAt > 200) {   // 모형은 움직이지 않고 그릴 때 행렬이 이미 갱신됨: 여기서 updateMatrixWorld(true) 로 수천 개를 다시 돌지 않음
            pullRay.set(head0, to.clone().normalize()); pullRay.far = len;
            const hit = pullRay.intersectObject(model, true).find((x) => seen(x));
            pullK = hit ? Math.max(0.6, hit.distance - 0.15) / len : 1; pullAt = t;
          }
          pullKey = key; pullShot = pullK < 1 ? shotOfZ(head0.clone().add(to.multiplyScalar(pullK)), sh.tgt) : sh;
          return pullShot;
        };
        /** 지점 → 카메라 사이에 보이는 면이 있으면 그 면 30 cm 앞으로(지점에서 1.5 m 아래로는 안 당김) */
        const pullTo = (sh: SiteShot, head0: THREE.Vector3): SiteShot => {
          const pos = posOfZ(sh), to = pos.clone().sub(head0), len = to.length(); if (len < 1e-6) return sh;
          pullRay.set(head0, to.clone().normalize()); pullRay.far = len; model.updateMatrixWorld(true);
          const hit = pullRay.intersectObject(model, true).find((x) => seen(x));
          return hit ? shotOfZ(head0.clone().add(to.multiplyScalar(Math.max(6, hit.distance - 0.3) / len)), sh.tgt) : sh;
        };
        /** 바라볼 점 → 카메라 사이 폭 2 × side m 통로(가운데 · 좌 · 우 세 줄)에 보이는 면이 없음. 좁은 골목에서 옆 벽이 화면을 채우지 않게(반려 23:13 3 · 4 번) */
        const clear = (sh: SiteShot, head0: THREE.Vector3) => {
          const pos = posOfZ(sh), to = pos.clone().sub(head0), len = to.length(); if (len < 1e-6) return true;
          const dir = to.clone().normalize(), side = new THREE.Vector3(-dir.y, dir.x, 0).normalize().multiplyScalar(STOP_TRY.side);
          model.updateMatrixWorld(true); pullRay.near = 1; pullRay.far = len;
          let ok = true;
          for (const k of [0, 1, -1]) { pullRay.set(head0.clone().addScaledVector(side, k), dir); if (pullRay.intersectObject(model, true).some(solid)) { ok = false; break; } }
          pullRay.near = 0; return ok;
        };
        dropBot = () => { botScene.remove(botG); botG.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose()); }); };   // 형상은 불러온 원본과 같이 씀
        // 모형 · 걷기 기록은 로봇 시점을 처음 쓸 때 받음(지도만 볼 때는 받지 않음)
        let asked = false;
        const needBody = () => { if (asked) return; asked = true;
          void loadGo2().then((b) => { if (!live || !b) return; body = b; botIn.add(b.root); kick(); });
          void loadWalk().then((w) => { walkRec = w; }); };
        const turnTo = (a: number, b: number, k: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
        /** 이번 틀의 로봇 자리 · 자세 · 보임. 아직 따라가는 중이면 참 */
        const placeBot = (dt: number) => {
          if (!want) { shown = null; botG.visible = false; return false; }
          needBody();
          let going = false;
          if (!shown || Math.hypot(want.x - shown.x, want.y - shown.y) > 5) shown = { ...want };   // 처음 · 다른 로봇으로 바뀜 = 그 자리에 바로
          else { const k = 1 - Math.exp(-dt * 8), dx = want.x - shown.x, dy = want.y - shown.y, dw = Math.atan2(Math.sin(want.yaw - shown.yaw), Math.cos(want.yaw - shown.yaw));
            going = Math.hypot(dx, dy) > 0.004 || Math.abs(dw) > 0.002;
            shown = { ...want, x: going ? shown.x + dx * k : want.x, y: going ? shown.y + dy * k : want.y, yaw: going ? turnTo(shown.yaw, want.yaw, k) : want.yaw }; }
          if (body) {
            // 자세 · 발 맞춤(poseBody · feetUp)은 y 위 원점 기준 세계 상자로 잼 → 원점 · 눕히기 전에 잰 뒤 지도 자리로
            botG.position.set(0, 0, 0); botIn.rotation.set(0, 0, 0); botG.updateMatrixWorld(true);
            poseBody(body, { q: shown.q ?? null, walk: !!shown.walk, down: false, breathe: false, tilt: shown.tilt ?? null, floor: 0 }, walkRec, botT);
            botG.position.set(shown.x, shown.y, atBot(shown)); botIn.rotation.set(Math.PI / 2, shown.yaw + Math.PI / 2, 0); botG.updateMatrixWorld(true);
          }
          // 로봇 시야에서는 몸을 숨김(눈이 몸 안) · 날아 들어가는 동안은 1 m 까지 보임
          botG.visible = !!body && (mode !== 'eye' || (!!trip && cam.position.distanceTo(botG.position) > 1));
          return going || (!!shown.walk && !shown.q);
        };
        const eyeAt = () => new THREE.Vector3(eye.x, eye.y, at(eye) + eye.h);
        const eyeDir = () => new THREE.Vector3(Math.cos(eye.pitch) * Math.cos(eye.yaw), Math.cos(eye.pitch) * Math.sin(eye.yaw), Math.sin(eye.pitch));
        let inFrame = false;   // 틀 돌기(rAF) 안에서 그리는 중
        const draw = () => {
          const w = el.clientWidth, h = el.clientHeight; if (!gl || !w || !h || !live) return;
          gl.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); gl.render(scene, cam);
          if (botG.visible) {
            const k = lightRobot(lightNow.current, botLit.hemi, botLit.key, botLit.rims), ac = gl.autoClear, ex = gl.toneMappingExposure;
            gl.autoClear = false; gl.toneMappingExposure = k.exp; gl.render(botScene, cam); gl.autoClear = ac; gl.toneMappingExposure = ex;
          }
          cam.getWorldDirection(dir);
          const yaw = Math.atan2(dir.y, dir.x), pitch = Math.asin(Math.max(-1, Math.min(1, dir.z)));
          el.dataset.cam = [cam.position.x, cam.position.y, cam.position.z, yaw, pitch].map((n) => n.toFixed(4)).join(',');
          el.dataset.view = mode; el.dataset.bot = botG.visible ? 'shown' : 'hidden';
          // 위에서 내려다봄(60° 넘게 숙임) = 지붕 너머 실내 허용(옛 topIndoor) · 그 밖은 가림 검사
          const top = pitch < -Math.PI / 3;
          const p: Proj = { w, h, to: (q) => toScreen(cam, [q.x, q.y], at(q), w, h) ?? [-9999, -9999], from: (s) => fromScreen(cam, s, z, w, h),
            line: (ps) => screenRuns(cam, ps.map((q) => new THREE.Vector3(q.x, q.y, at(q))), w, h),
            pick: (s) => surfaceAt(cam, s, w, h, surface, floorAt, top) };
          // 팀장 12/06 img1 「3D 경로 선이 카메라보다 늦게 따라옴」: 선 겹(SVG)은 React 상태라 캔버스보다 한 박자 뒤에 그려졌음(부하가 크면 여러 틀).
          //  틀 돌기(rAF) 안에서는 같은 틀에 겹을 바로 그려 캔버스와 같이 움직이게 한다. 그 밖(처음 그림 · 효과 안)은 옛길
          if (inFrame) flushSync(() => ready(p)); else ready(p);
        };
        // 틀 돌기: 끄는 중 · 감쇠로 미끄러지는 중 · 날아가는 중 · 쥔 키가 있을 때만(가만히 있으면 그리지 않음)
        let raf = 0, last = 0;
        const frame = (t: number) => { inFrame = true; try { frameIn(t); } finally { inFrame = false; } };
        const frameIn = (t: number) => {
          raf = 0; const dt = Math.min(0.1, last ? (t - last) / 1000 : 1 / 60); last = t;
          let moving = false;
          botT += dt;
          if (placeBot(dt)) moving = true;
          if (trip) {
            const sh = trip.step(dt); if (sh) { cam.position.copy(posOfZ(sh)); ctl.target.copy(sh.tgt); cam.lookAt(sh.tgt); }
            if (trip.done) { trip = null; ctl.enabled = !free(); if (!free()) ctl.update(); }
            moving = true;
          } else if (mode === 'rear' && shown) {
            const sh = rearAt(shown, shown.yaw + (driving() ? orbit.yaw : 0)); cam.position.copy(posOfZ(sh)); ctl.target.copy(sh.tgt); cam.lookAt(sh.tgt);
          } else if (mode === 'eye' && driving() && shown) {
            // 시뮬 보기: 눈 = 로봇 몸 앞(실시간 자리 · 방향) + 끌어 돌린 만큼
            eye.x = shown.x + Math.cos(shown.yaw) * BOT_CAM.eyeFwd; eye.y = shown.y + Math.sin(shown.yaw) * BOT_CAM.eyeFwd; eye.yaw = shown.yaw + peek.yaw;
            const p = eyeAt(); cam.position.copy(p); ctl.target.copy(p.clone().add(eyeDir())); cam.lookAt(ctl.target);
          } else if (mode === 'eye') {
            if (held.size) { eyeStep(eye, held, dt, BOT_CAM.walk * (fast ? WALK.run : 1)); moving = true; }
            const p = eyeAt(); cam.position.copy(p); ctl.target.copy(p.clone().add(eyeDir())); cam.lookAt(ctl.target);
          } else {
            if (held.size) { walkStep(cam, ctl.target, held, dt, speed * (fast ? WALK.run : 1)); moving = true; }
            if (ctl.update()) moving = true;
          }
          // 렌즈: 지도 시점 = 시안 점토 값 · 로봇 시점 = v3j 50° (컷 없이 옮겨 감)
          const fov = free() ? BOT_CAM.fov : CLAY_CAM.fov;
          if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * (1 - Math.exp(-dt * 5)); moving = true; } else cam.fov = fov;
          draw();
          if (moving) kick(); else last = 0;
        };
        const kick = () => { if (!raf && live) raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(frame) : (setTimeout(() => frame(performance.now()), 16) as unknown as number); };
        ctl.addEventListener('change', kick); ctl.addEventListener('start', kick);
        const keyOf = (code: string) => (mode === 'rear' || driving() ? null : mode === 'eye' ? eyeKey(code) : walkKey(code));   // 뒤 2m 은 로봇을 따라만 감(키 없음)
        const kd = (e: KeyboardEvent) => {
          const m = keyOf(e.code);
          if (!m || typed(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;   // Space · 글 입력칸 · 단축키는 그대로 지나감
          e.preventDefault(); fast = e.shiftKey; if (trip && !free()) { trip.stop(); trip = null; ctl.enabled = true; } held.add(m); kick();
        };
        const ku = (e: KeyboardEvent) => { const m = keyOf(e.code); if (m && held.delete(m)) kick(); fast = e.shiftKey; };
        const blur = () => { held.clear(); };
        // 날아가는 중 끌거나 휠을 굴리면 그 자리에서 멈추고 손을 넘김(관제 지도 보기와 같음)
        const grab = () => { if (free() || !trip || trip.done) return; trip.stop(); trip = null; ctl.enabled = true; ctl.update(); };
        // 끈 뒤 떼는 click 은 먹음(지점 · 창 없음). 끌지 않은 click 은 겹(지점 · 우클릭)으로 지나가도록 OrbitControls 가 잡은 포인터를 놓음
        let drag: { id: number; x: number; y: number; lx: number; ly: number; moved: boolean } | null = null, eat = false;
        const pd = (e: PointerEvent) => {
          try { if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId); } catch { /* 없음 */ }
          if (e.button !== 0) return;
          drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false }; eat = false;
          if (document.activeElement !== el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
        };
        const pm = (e: PointerEvent) => {
          if (!drag || drag.id !== e.pointerId) return;
          if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) drag.moved = true;
          // 로봇 시야: 끌어서 돌려 보기(v3j · 옆 = 돌기 · 위아래 = 숙이기 · ±1.35 rad)
          if (mode === 'rear' && !trip && driving()) { orbit.yaw -= (e.clientX - drag.lx) * BOT_CAM.drag * 1.5; kick(); }   // 시뮬 보기 뒤 2m: 왼쪽 끌기 = 로봇 둘레로 시점 돌리기(로봇 탭 3D 와 같음 · 놓으면 그 자리)
          else if (mode === 'eye' && !trip && driving()) { peek.yaw -= (e.clientX - drag.lx) * BOT_CAM.drag; eye.pitch = Math.min(BOT_CAM.pitchMax, Math.max(-BOT_CAM.pitchMax, eye.pitch - (e.clientY - drag.ly) * BOT_CAM.drag)); kick(); }
          else if (mode === 'eye' && !trip) { eye.yaw -= (e.clientX - drag.lx) * BOT_CAM.drag; eye.pitch = Math.min(BOT_CAM.pitchMax, Math.max(-BOT_CAM.pitchMax, eye.pitch - (e.clientY - drag.ly) * BOT_CAM.drag)); kick(); }
          drag.lx = e.clientX; drag.ly = e.clientY;
        };
        const pu = (e: PointerEvent) => { if (drag?.id === e.pointerId) { eat = drag.moved; drag = null; } };
        const ck = (e: MouseEvent) => { if (eat) { eat = false; e.stopPropagation(); e.preventDefault(); } };
        el.addEventListener('keydown', kd); el.addEventListener('keyup', ku); el.addEventListener('focusout', blur);
        el.addEventListener('pointerdown', grab, true); el.addEventListener('wheel', grab, { capture: true, passive: true });
        el.addEventListener('pointerdown', pd); document.addEventListener('pointermove', pm); document.addEventListener('pointerup', pu); el.addEventListener('pointercancel', pu);
        el.addEventListener('click', ck, true);
        // B4 시점: top = 판 전체 폭(모형 둘레 상자 · fsMax 로 자르지 않음) · 왼쪽 끌기 = 옮기기(위아래만) · tilt = 돌리기 조작으로 돌아옴
        const full = clayBox(surface), fullC = full.getCenter(new THREE.Vector3()), fullW = full.getSize(new THREE.Vector3()).x;
        let topMode = false;
        const setTop = (on: boolean) => { topMode = on; ctl.enableRotate = !on; ctl.screenSpacePanning = on; ctl.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; };
        const aspect = () => (el.clientWidth && el.clientHeight ? el.clientWidth / el.clientHeight : 1.8);
        const fly = (to: SiteShot, jump: boolean, arc = false) => {
          if (jump) { trip = null; cam.position.copy(posOfZ(to)); ctl.target.copy(to.tgt); cam.lookAt(to.tgt); ctl.enabled = !free(); if (!free()) ctl.update(); draw(); kick(); return; }
          trip = (arc ? arcFlight : flight)(shotOfZ(cam.position, ctl.target), to); ctl.enabled = false; kick();
        };
        const shotFor = (c3: Cam3): SiteShot | null => {
          if (c3.view === 'top') return c3.pts?.length ? topFit(c3.pts, z, aspect()) : topShot(fullC, fullW, z, aspect());
          const b = c3.bot ? want ?? c3.bot : null;
          if (b && c3.view === 'rear') return rearAt(b, b.yaw);   // v3j: 늘 몸 뒤 2 m 에서 로봇 앞을 봄(경로 전체는 「경로」 시점 · mai 05:13)
          if (b && c3.view === 'eye') {
            eye.x = b.x + Math.cos(b.yaw) * BOT_CAM.eyeFwd; eye.y = b.y + Math.sin(b.yaw) * BOT_CAM.eyeFwd; eye.yaw = b.yaw; eye.pitch = BOT_CAM.pitch; peek.yaw = 0; orbit.yaw = 0;
            eye.h = Math.max(BOT_CAM.eyeMin, (body?.top ?? 0.4) * BOT_CAM.eyeK);
            const p = eyeAt(); return shotOfZ(p, p.clone().add(eyeDir()));
          }
          const pts = c3.pts ?? [], i = c3.follow;
          // 따라가기(팀장 12/03 22:30): 3D 공간 안 · 그 지점으로 다가오는 방향 뒤에서 그 지점을 봄(벽이 가리면 벽 앞으로 당김)
          if (i != null && pts[i]) { const q = pts[i], a = pts[i - 1], b = pts[i + 1];
            const yaw = c3.heads?.[i] ?? (a ? Math.atan2(q.y - a.y, q.x - a.x) : b ? Math.atan2(b.y - q.y, b.x - q.x) : 0);
            const zq = at(q), tgt = stopTarget(q, b, zq);
            // 지점(바라볼 점) → 카메라 사이를 막는 면이 없는 첫 자리(다가오는 쪽 → 좌우로 돌림 → 높임). 다 막히면 가장 높은 자리에서 당김
            for (const k of STOP_TRY.up) for (const dy of STOP_TRY.yaw) { const sh = stopShot(q, yaw + dy, zq, b, k); if (clear(sh, tgt)) return sh; }
            return stopShot(q, yaw, zq, b, 2.2); }
          return tiltShot(pts, z, aspect()) ?? topShot(fullC, fullW, z, aspect());
        };
        steer.current = (c3, jump) => {
          mode = (c3.view === 'rear' || c3.view === 'eye') && !c3.bot ? 'tilt' : c3.view; held.clear();
          // 따라가기 지점 시점은 땅 가까이(수 m): 첫 시점 거리로 정한 가까이 한계(d0 × 0.08)를 그동안만 풀어 비행 끝 ctl.update 가 카메라를 밀어내지 않게(튀는 현상)
          const near = c3.view === 'tilt' && c3.follow != null; ctl.minDistance = near ? 0.5 : dMin;
          const to = shotFor(c3); setTop(c3.view === 'top'); if (free()) ctl.enabled = false; if (to) fly(to, jump, near);
        };
        botTo.current = (b) => { if (!b && !want) return; want = b; kick(); };
        if (camNow.current) steer.current(camNow.current, !(camNow.current.view === 'tilt' && camNow.current.follow != null));   // 2D 컬러 탑뷰에서 3D 로 오면 첫 시점에서 첫 지점으로 날아감(컷 전환 없음)
        // 위에서 본 시점에서 끌면 옮김(가로 · 세로). 바라볼 점은 판 둘레 안: 지도 끝이 칸 가운데까지 오고 그 너머로는 안 감(팀장 12/03 20:32 「완전 열지는 말고 끝도 가운데에서 보게」)
        ctl.addEventListener('change', () => { if (!topMode || trip) return; const d = panClamp(ctl.target, full).sub(ctl.target); if (d.lengthSq() > 1e-12) { ctl.target.add(d); cam.position.add(d); } });
        ctl.addEventListener('start', () => { if (camNow.current?.follow != null) camNow.current.stop?.(); });
        // 「전체 보기」: 2D 는 판 전체(임무를 골라 경로에 맞춘 뒤에도) · 3D 는 지금 시점의 처음 자리
        home.current = () => { const c3 = camNow.current; if (c3?.view === 'top') { fly(topShot(fullC, fullW, z, aspect()), false); return; } if (c3) { steer.current?.(c3, false); return; } trip = flight(shotOfZ(cam.position, ctl.target), first); ctl.enabled = false; kick(); };
        setCan(true);
        unbind = () => {
          if (raf) { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf); clearTimeout(raf); }
          home.current = null; steer.current = null; botTo.current = null; ctl.dispose();
          el.removeEventListener('keydown', kd); el.removeEventListener('keyup', ku); el.removeEventListener('focusout', blur);
          el.removeEventListener('pointerdown', grab, true); el.removeEventListener('wheel', grab, true);
          el.removeEventListener('pointerdown', pd); document.removeEventListener('pointermove', pm); document.removeEventListener('pointerup', pu); el.removeEventListener('pointercancel', pu);
          el.removeEventListener('click', ck, true);
        };
        look.current = (l) => { appearance.apply(l); tintSimBoxes(sims, accentOf(el)); draw(); };
        fence.current = (on) => { for (const f of fences) f.visible = on; el.dataset.nogoFaces = String(on ? fences.length : 0); draw(); };
        el.dataset.nogoFaces = String(fences.length);
        if (!nogoNow.current) fence.current(false);
        appearance.apply(lightNow.current);
        ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(draw); ro?.observe(el);
        draw();
      } catch { if (live) off('3D 모형을 읽지 못했습니다.'); }
    })();
    return () => {
      live = false; stop.abort(); ro?.disconnect(); look.current = null; fence.current = null; unbind(); dropBot();
      disposeMapScene(scene); if (pickModel) disposeMapScene(pickModel);
      if (gl) { gl.dispose(); gl.forceContextLoss(); gl.domElement.remove(); }
    };
  }, [v.id, modelOf(v), factory]);   // eslint-disable-line react-hooks/exhaustive-deps
  const camKey = cam3 ? `${cam3.drive ? 'drive|' : ''}${cam3.view}|${cam3.follow ?? ''}|${cam3.bot ? 'bot' : ''}|${(cam3.pts ?? []).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(';')}` : '';
  useEffect(() => { if (can && cam3) steer.current?.(cam3, false); }, [camKey, can]);   // eslint-disable-line react-hooks/exhaustive-deps
  const b = cam3?.bot;
  useEffect(() => { if (can && !b) botTo.current?.(null); }, [b?.id, can]);   // eslint-disable-line react-hooks/exhaustive-deps
  const freeView = !!b && (cam3?.view === 'rear' || cam3?.view === 'eye');
  // 안내 칩 · 「전체 보기」 칩 = 관제 지도 보기와 같은 것(조작 칸 밖 형제라 끌기와 섞이지 않음). 임무 칸 왼쪽 위 칩 줄 · 왼쪽 위 할 일 순서 · 왼쪽 아래 요약을 비켜
  // 안내는 오른쪽 아래, 전체 보기는 오른쪽 위(missionsu6.css 칸 안쪽 16 px). 층 칩이 있으면 그 밑(칩 높이 34 px + 틈 8 px)
  return <><div ref={host} style={{ position: 'absolute', inset: 0 }} data-map3d-mission tabIndex={0} aria-label={label ? `${label} · 3D` : '3D 지도'}>{children}</div>
    {can && b && <BotLive key={b.id} base={b} to={(x) => botTo.current?.(x)} />}
    {can && !freeView && <><SiteHint at={{ right: '16px', bottom: '16px' }} /><SiteHome at={{ right: '16px', top: tags ? '58px' : '16px' }} go={() => home.current?.()} /></>}</>;
}

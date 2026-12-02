/** 임무 탭 지도 칸 3D(시안 u6 점토 현장): 판에 3D 모형(model_sha256)이 있으면 점토 결(clay3d.ts · 지도 탭 미리 보기와 같은 값)로 그리고,
 *  경로 · 지점 번호 · 로봇 · 둥근 메뉴는 그 위 SVG 겹(칸 px)에 얹는다. 좌표 = 지도 world(m, x 동 · y 북 · z 위).
 *  지점 · 로봇은 카메라로 투영한 화면 좌표(toScreen), 누름은 바닥면(z = 바닥 높이)과의 광선 교차로 지도 좌표(fromScreen).
 *  모형이 없거나(404) 3D 를 못 그리면 부르는 쪽이 2D 로 돌아간다(까닭 줄 없음 · 2D 가 그대로 보이므로).
 *  마우스 조작 = 관제 지도 보기와 같은 것(proto/u5map siteOrbit · 팀장 12/02 15:20): 왼쪽 끌기 돌리기 · 휠 확대 · 오른쪽 끌기 옮기기 · 감쇠 · 「전체 보기」 칩 · 안내 칩.
 *  W130(팀장 02:5x) 키는 그대로: 칸에 초점이 있을 때 WASD 앞뒤 · 옆, ← → 돌기(바라볼 점과 카메라가 함께 움직여 돌리기 중심이 따라감).
 *  우클릭 자리 = 그 픽셀 아래 표면(goalpick surfaceGoal · 로봇 탭 목표점과 같은 규칙: 계단 윗면 높이 · 지붕 거절 · 위에서 본 실내 허용) */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import type { MapVersion } from '../../../contracts/ts';
import { ApiFail } from '../api';
import { useTheme } from '../theme';
import { CLAY_CAM, clayCam, clayBox, clayCoat, clayFocus, claySpan } from '../clay3d';
import { decodeMapModel, disposeMapScene, floorZ, modelBytes, modelOf, readFactoryModel, worldGroup } from './map3d';
import { mapLook } from '../maplook';
import type { Route } from './missiontab';
import { MIN_UP, surfaceGoal, PICK_NOTE, type Hit } from '../goalpick';
import { floorMeshes } from '../proto/tileview';
import { SiteHint, SiteHome, flight, siteOrbit, type SiteShot } from '../proto/u5map';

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
export type Proj = { w: number; h: number; to: (p: { x: number; y: number }) => P2; from: (s: P2) => P2 | null; pick?: (s: P2) => Surf | null };

/** client px → 칸 px(viewBox). W130 어긋남 까닭: App 무대가 transform scale(s) 로 줄어 있어 client px 는 줄어든 값인데 칸 크기(clientWidth)는 줄기 전 값 →
 *  둘을 섞으면 칸 왼쪽 위에서 멀수록 (1 − s) 만큼 빗나감. 화면에 그려진 크기(getBoundingClientRect)로 나눠 칸 px 로 되돌린다. 크기를 모르면(0) 1:1 */
export function viewPx(cx: number, cy: number, r: { left: number; top: number; width: number; height: number }, w: number, h: number): P2 {
  const kx = r.width ? w / r.width : 1, ky = r.height ? h / r.height : 1;
  return [(cx - r.left) * kx, (cy - r.top) * ky];
}

/** 그린 대로 보이는 면만(숨긴 천장 · 반투명 금지 구역 · 단면으로 잘린 윗부분은 누름도 지나감) */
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
const KEYS: Record<string, Move> = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', KeyD: 'r', ArrowLeft: 'tl', ArrowRight: 'tr' };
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

/** 3D 칸 위 겹에서 쓰는 경로(px = 화면 투영 · r = 화면 px 반지름 · 구간 다시 계산). 2D 면 받은 그대로 */
export function route3(route: Route, p: Proj): Route {
  const px = (w: { x: number; y: number }) => p.to(w);
  let n = -1;   // 2D 구간과 같은 차례(이어진 지점 쌍만) · 금지 구역 겹침(hit)은 2D 판정 그대로
  const segs = route.on.slice(1).flatMap((b, k) => { const a = route.on[k]; return b.i === a.i + 1 ? [{ a: px(a.w), b: px(b.w), hit: !!route.segs[++n]?.hit }] : []; });
  return { ...route, px, segs, r: 11 };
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
export type Cam3 = { view: 'top' | 'tilt'; pts?: { x: number; y: number }[]; follow?: number | null; stop?: () => void };
/** 위에서 본 시점: 판 전체 폭이 칸 폭에 맞게 · 북쪽이 위(카메라는 남쪽에서 거의 수직) */
export function topShot(c: { x: number; y: number }, width: number, z: number, aspect: number, fov = CLAY_CAM.fov): SiteShot {
  const half = Math.tan((fov * Math.PI) / 360), d = width / 2 / (half * Math.max(0.2, aspect));
  return { tgt: new THREE.Vector3(c.x, c.y, z), el: (89 * Math.PI) / 180, az: Math.PI, d };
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
  const host = useRef<HTMLDivElement>(null), look = useRef<((light: boolean) => void) | null>(null), [, light] = useTheme(), lightNow = useRef(light);
  lightNow.current = light;
  useEffect(() => { look.current?.(light); }, [light]);   // 판이 바뀌면 빛만 다시 입히고 다시 그림
  const nogoNow = useRef(nogo); nogoNow.current = nogo;
  const fence = useRef<((on: boolean) => void) | null>(null);
  useEffect(() => { fence.current?.(nogo); }, [nogo]);
  useEffect(() => {
    setCan(false);
    let live = true, gl: THREE.WebGLRenderer | null = null, ro: ResizeObserver | null = null, unbind = () => {};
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
        const painted = factory ? await readFactoryModel(stop.signal).catch(() => null) : null;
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
        const { c, size } = clayFocus(approved, clayBox(surface));
        const span = claySpan(size), cam = clayCamera(c, span, z, 1);
        cam.far = Math.max(cam.far, span * 8 + 200); cam.near = 0.05;
        const floorAt = floorAtOf(surface), named = floorMeshes(surface).length > 0;
        const at = (q: { x: number; y: number }) => { const hz = named ? floorAt(q.x, q.y) : NaN; return Number.isFinite(hz) ? hz : z; };
        // 마우스 = 관제 지도 보기 조작(siteOrbit · 같은 감쇠 · 같은 단추). 거리 한계만 첫 시점 거리에 맞춤(가까이 0.08 배 · 멀리 3 배)
        const tgt = new THREE.Vector3(c.x, c.y, z), d0 = cam.position.distanceTo(tgt), first = shotOfZ(cam.position, tgt);
        const ctl = siteOrbit(cam, el, Math.max(0.5, d0 * 0.08), d0 * 3);
        ctl.target.copy(tgt); ctl.update();
        // 우클릭이 할 일 창인 칸(만들기)은 오른쪽 끌기 옮기기를 끔(Shift + 왼쪽 끌기로 옮김 · OrbitControls 기본)
        if (menuNow.current) ctl.mouseButtons.RIGHT = null;
        // 키: 빠르기 = 판 크기에 맞춤(작은 집 2 m/s · 큰 공장 60 m/s 까지) · Shift 세 배
        const held = new Set<Move>(), speed = Math.min(60, Math.max(2, span * 0.12)), dir = new THREE.Vector3();
        let fast = false, trip: ReturnType<typeof flight> | null = null;
        const draw = () => {
          const w = el.clientWidth, h = el.clientHeight; if (!gl || !w || !h || !live) return;
          gl.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); gl.render(scene, cam);
          cam.getWorldDirection(dir);
          const yaw = Math.atan2(dir.y, dir.x), pitch = Math.asin(Math.max(-1, Math.min(1, dir.z)));
          el.dataset.cam = [cam.position.x, cam.position.y, cam.position.z, yaw, pitch].map((n) => n.toFixed(4)).join(',');
          // 위에서 내려다봄(60° 넘게 숙임) = 지붕 너머 실내 허용(옛 topIndoor) · 그 밖은 가림 검사
          const top = pitch < -Math.PI / 3;
          ready({ w, h, to: (q) => toScreen(cam, [q.x, q.y], at(q), w, h) ?? [-9999, -9999], from: (s) => fromScreen(cam, s, z, w, h),
            pick: (s) => surfaceAt(cam, s, w, h, surface, floorAt, top) });
        };
        // 틀 돌기: 끄는 중 · 감쇠로 미끄러지는 중 · 날아가는 중 · 쥔 키가 있을 때만(가만히 있으면 그리지 않음)
        let raf = 0, last = 0;
        const frame = (t: number) => {
          raf = 0; const dt = Math.min(0.1, last ? (t - last) / 1000 : 1 / 60); last = t;
          let moving = false;
          if (trip) {
            const sh = trip.step(dt); if (sh) { cam.position.copy(posOfZ(sh)); ctl.target.copy(sh.tgt); cam.lookAt(sh.tgt); }
            if (trip.done) { trip = null; ctl.enabled = true; ctl.update(); }
            moving = true;
          } else {
            if (held.size) { walkStep(cam, ctl.target, held, dt, speed * (fast ? WALK.run : 1)); moving = true; }
            if (ctl.update()) moving = true;
          }
          draw();
          if (moving) kick(); else last = 0;
        };
        const kick = () => { if (!raf && live) raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(frame) : (setTimeout(() => frame(performance.now()), 16) as unknown as number); };
        ctl.addEventListener('change', kick); ctl.addEventListener('start', kick);
        const kd = (e: KeyboardEvent) => {
          const m = walkKey(e.code);
          if (!m || typed(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;   // Space · 글 입력칸 · 단축키는 그대로 지나감
          e.preventDefault(); fast = e.shiftKey; if (trip) { trip.stop(); trip = null; ctl.enabled = true; } held.add(m); kick();
        };
        const ku = (e: KeyboardEvent) => { const m = walkKey(e.code); if (m && held.delete(m)) kick(); fast = e.shiftKey; };
        const blur = () => { held.clear(); };
        // 날아가는 중 끌거나 휠을 굴리면 그 자리에서 멈추고 손을 넘김(관제 지도 보기와 같음)
        const grab = () => { if (!trip || trip.done) return; trip.stop(); trip = null; ctl.enabled = true; ctl.update(); };
        // 끈 뒤 떼는 click 은 먹음(지점 · 창 없음). 끌지 않은 click 은 겹(지점 · 우클릭)으로 지나가도록 OrbitControls 가 잡은 포인터를 놓음
        let drag: { id: number; x: number; y: number; moved: boolean } | null = null, eat = false;
        const pd = (e: PointerEvent) => {
          try { if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId); } catch { /* 없음 */ }
          if (e.button !== 0) return;
          drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }; eat = false;
          if (document.activeElement !== el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
        };
        const pm = (e: PointerEvent) => { if (drag && drag.id === e.pointerId && !drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) drag.moved = true; };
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
        const fly = (to: SiteShot, jump: boolean) => {
          if (jump) { trip = null; cam.position.copy(posOfZ(to)); ctl.target.copy(to.tgt); cam.lookAt(to.tgt); ctl.enabled = true; ctl.update(); draw(); return; }
          trip = flight(shotOfZ(cam.position, ctl.target), to); ctl.enabled = false; kick();
        };
        const shotFor = (c3: Cam3): SiteShot | null => {
          if (c3.view === 'top') return topShot(fullC, fullW, z, aspect());
          const pts = c3.pts ?? [], i = c3.follow;
          // 따라가기(시안 s3): 지금 지점과 앞뒤 지점이 함께 보이는 넓이(160 m 이상)로 옮겨 감 · 지점 하나로 바짝 다가가지 않음
          if (i != null && pts[i]) return tiltShot(pts.slice(Math.max(0, i - 1), i + 2), at(pts[i]), aspect(), 160);
          return tiltShot(pts, z, aspect()) ?? topShot(fullC, fullW, z, aspect());
        };
        steer.current = (c3, jump) => { const to = shotFor(c3); setTop(c3.view === 'top'); if (to) fly(to, jump); };
        if (camNow.current) steer.current(camNow.current, true);
        // 위에서 본 시점에서 끌면 위아래로만(가로는 판 가운데에 붙임)
        ctl.addEventListener('change', () => { if (!topMode || trip) return; const dx = fullC.x - ctl.target.x; if (Math.abs(dx) > 1e-6) { ctl.target.x += dx; cam.position.x += dx; } });
        ctl.addEventListener('start', () => { if (camNow.current?.follow != null) camNow.current.stop?.(); });
        home.current = () => { const c3 = camNow.current; if (c3) { steer.current?.(c3, false); return; } trip = flight(shotOfZ(cam.position, ctl.target), first); ctl.enabled = false; kick(); };
        setCan(true);
        unbind = () => {
          if (raf) { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf); clearTimeout(raf); }
          home.current = null; steer.current = null; ctl.dispose();
          el.removeEventListener('keydown', kd); el.removeEventListener('keyup', ku); el.removeEventListener('focusout', blur);
          el.removeEventListener('pointerdown', grab, true); el.removeEventListener('wheel', grab, true);
          el.removeEventListener('pointerdown', pd); document.removeEventListener('pointermove', pm); document.removeEventListener('pointerup', pu); el.removeEventListener('pointercancel', pu);
          el.removeEventListener('click', ck, true);
        };
        look.current = (l) => { appearance.apply(l); draw(); };
        fence.current = (on) => { for (const f of fences) f.visible = on; el.dataset.nogoFaces = String(on ? fences.length : 0); draw(); };
        el.dataset.nogoFaces = String(fences.length);
        if (!nogoNow.current) fence.current(false);
        appearance.apply(lightNow.current);
        ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(draw); ro?.observe(el);
        draw();
      } catch { if (live) off('3D 모형을 읽지 못했습니다.'); }
    })();
    return () => {
      live = false; stop.abort(); ro?.disconnect(); look.current = null; fence.current = null; unbind();
      disposeMapScene(scene); if (pickModel) disposeMapScene(pickModel);
      if (gl) { gl.dispose(); gl.forceContextLoss(); gl.domElement.remove(); }
    };
  }, [v.id, modelOf(v), factory]);   // eslint-disable-line react-hooks/exhaustive-deps
  const camKey = cam3 ? `${cam3.view}|${cam3.follow ?? ''}|${(cam3.pts ?? []).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(';')}` : '';
  useEffect(() => { if (can && cam3) steer.current?.(cam3, false); }, [camKey, can]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 안내 칩 · 「전체 보기」 칩 = 관제 지도 보기와 같은 것(조작 칸 밖 형제라 끌기와 섞이지 않음). 임무 칸 왼쪽 위 칩 줄 · 왼쪽 위 할 일 순서 · 왼쪽 아래 요약을 비켜
  // 안내는 오른쪽 아래, 전체 보기는 오른쪽 위(missionsu6.css 칸 안쪽 16 px). 층 칩이 있으면 그 밑(칩 높이 34 px + 틈 8 px)
  return <><div ref={host} style={{ position: 'absolute', inset: 0 }} data-map3d-mission tabIndex={0} aria-label={label ? `${label} · 3D` : '3D 지도'}>{children}</div>
    {can && <><SiteHint at={{ right: '16px', bottom: '16px' }} /><SiteHome at={{ right: '16px', top: tags ? '58px' : '16px' }} go={() => home.current?.()} /></>}</>;
}

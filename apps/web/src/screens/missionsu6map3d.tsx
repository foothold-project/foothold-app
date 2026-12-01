/** 임무 탭 지도 칸 3D(시안 u6 점토 현장): 판에 3D 모형(model_sha256)이 있으면 점토 결(clay3d.ts · 지도 탭 미리 보기와 같은 값)로 그리고,
 *  경로 · 지점 번호 · 로봇 · 둥근 메뉴는 그 위 SVG 겹(칸 px)에 얹는다. 좌표 = 지도 world(m, x 동 · y 북 · z 위).
 *  지점 · 로봇은 카메라로 투영한 화면 좌표(toScreen), 누름은 바닥면(z = 바닥 높이)과의 광선 교차로 지도 좌표(fromScreen).
 *  모형이 없거나(404) 3D 를 못 그리면 부르는 쪽이 2D 로 돌아간다(까닭 줄 없음 · 2D 가 그대로 보이므로).
 *  W130(팀장 02:5x): 3D 공간 안을 걷는다. 칸에 초점이 있을 때 WASD · 방향키 · 왼쪽 끌기로 둘러보기 · 휠 앞뒤(카메라는 목표 자세를 부드럽게 따라감 · 컷 없음).
 *  우클릭 자리 = 그 픽셀 아래 표면(goalpick surfaceGoal · 로봇 탭 목표점과 같은 규칙: 계단 윗면 높이 · 지붕 거절 · 위에서 본 실내 허용) */
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import * as THREE from 'three';
import type { MapVersion } from '../../../contracts/ts';
import { ApiFail } from '../api';
import { useTheme } from '../theme';
import { CLAY_CAM, clayCam, clayCoat, clayBox, clayFocus, clayLight, clayShade, claySpan, withDraco } from '../clay3d';
import { floorZ, modelBytes, modelOf, worldGroup } from './map3d';
import type { Route } from './missiontab';
import { MIN_UP, surfaceGoal, PICK_NOTE, type Hit } from '../goalpick';
import { floorMeshes } from '../proto/tileview';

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

/** 걷기 카메라(W130): 자리 p(지도 좌표 z 위) · 방향 yaw(x 축에서 반시계) · 숙임 pitch(위 +). 키 → 목표 자세, 그리는 자세는 목표를 ease(1/s)로 따라감(컷 없음) */
export type Walk = { p: THREE.Vector3; yaw: number; pitch: number };
export const WALK = { turn: 1.4, look: 0.004, ease: 9, pitch: [-1.5, 1.2] as const, eye: 0.6, run: 3 };
export type Move = 'f' | 'b' | 'l' | 'r' | 'tl' | 'tr';
const KEYS: Record<string, Move> = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', KeyD: 'r', ArrowLeft: 'tl', ArrowRight: 'tr' };
/** 키(code) → 움직임. Space(늘 STOP) · 다른 키는 null */
export const walkKey = (code: string): Move | null => KEYS[code] ?? null;
const typed = (t: EventTarget | null) => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
export const walkOf = (cam: THREE.Camera): Walk => {
  const d = new THREE.Vector3(); cam.getWorldDirection(d);
  return { p: cam.position.clone(), yaw: Math.atan2(d.y, d.x), pitch: Math.asin(Math.max(-1, Math.min(1, d.z))) };
};
const dirOf = (w: Pick<Walk, 'yaw' | 'pitch'>) => new THREE.Vector3(Math.cos(w.pitch) * Math.cos(w.yaw), Math.cos(w.pitch) * Math.sin(w.yaw), Math.sin(w.pitch));
/** 쥔 키만큼 목표 자세를 옮김: 앞뒤 = 보는 쪽(숙이면 내려감) · 옆 = 수평 · 돌기 = yaw. 바닥(floor + eye) 아래로 가지 않음 */
export function walkStep(g: Walk, held: ReadonlySet<Move>, dt: number, speed: number, floor: number) {
  const f = (held.has('f') ? 1 : 0) - (held.has('b') ? 1 : 0), s = (held.has('r') ? 1 : 0) - (held.has('l') ? 1 : 0), t = (held.has('tl') ? 1 : 0) - (held.has('tr') ? 1 : 0);
  g.yaw += t * WALK.turn * dt;
  if (f) g.p.addScaledVector(dirOf(g), f * speed * dt);
  if (s) g.p.add(new THREE.Vector3(Math.sin(g.yaw), -Math.cos(g.yaw), 0).multiplyScalar(s * speed * dt));
  g.p.z = Math.max(g.p.z, floor + WALK.eye);
}
/** 그리는 자세 → 목표 자세 한 틀(지수 따라감). 다 왔으면 참 */
export function walkEase(c: Walk, g: Walk, dt: number) {
  const k = 1 - Math.exp(-WALK.ease * dt);
  c.p.lerp(g.p, k); c.yaw += (g.yaw - c.yaw) * k; c.pitch += (g.pitch - c.pitch) * k;
  const done = c.p.distanceTo(g.p) < 1e-3 && Math.abs(g.yaw - c.yaw) < 1e-4 && Math.abs(g.pitch - c.pitch) < 1e-4;
  if (done) { c.p.copy(g.p); c.yaw = g.yaw; c.pitch = g.pitch; }
  return done;
}
const walkApply = (cam: THREE.PerspectiveCamera, w: Walk) => { cam.position.copy(w.p); cam.lookAt(w.p.clone().add(dirOf(w))); cam.updateMatrixWorld(); };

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

/** 점토 3D 칸: 모형을 받아 시안 시점에서 시작해(칸 크기가 바뀌면 다시) 투영을 ready 로 넘긴다. 못 그리면 off.
 *  W130: 이 칸(tabIndex 0)에 초점이 있을 때만 WASD · 방향키를 받는다(글 입력칸 · Space 는 건드리지 않음). 왼쪽 끌기 = 둘러보기(끈 뒤 click 은 먹음) · 휠 = 앞뒤.
 *  children(경로 · 지점 겹)은 이 칸 안에 놓여 키 · 끌기가 겹 위에서도 닿는다. data-cam = 지금 카메라(x,y,z,yaw,pitch · 시험 · 사진 확인용) */
export function MissionMap3D({ v, ready, off, children, label, resetView }: { v: MapVersion; ready: (p: Proj | null) => void; off: (why: string) => void; children?: ReactNode; label?: string; resetView?: boolean }) {
  const host = useRef<HTMLDivElement>(null), look = useRef<((light: boolean) => void) | null>(null), [, light] = useTheme(), lightNow = useRef(light);
  const reset = useRef<(() => void) | null>(null);
  lightNow.current = light;
  useEffect(() => { look.current?.(light); }, [light]);   // 판이 바뀌면 빛만 다시 입히고 다시 그림
  useEffect(() => {
    let live = true, gl: THREE.WebGLRenderer | null = null, ro: ResizeObserver | null = null, unbind = () => {};
    const stop = new AbortController(), scene = new THREE.Scene();
    ready(null);
    (async () => {
      let buf: ArrayBuffer;
      try { buf = await modelBytes(v.id, modelOf(v)!, stop.signal); } catch (e) {
        if (!live || (e instanceof ApiFail && e.code === 'CANCELED')) return;
        return off(e instanceof ApiFail ? e.message : '3D 모형을 받지 못했습니다.');
      }
      try {
        const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
        const g = await withDraco(new GLTFLoader()).parseAsync(buf, '');
        if (!live) return;
        try { gl = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch { return off('이 브라우저에서 3D 를 그릴 수 없습니다.'); }
        const el = host.current!;
        gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); gl.outputColorSpace = THREE.SRGBColorSpace;
        if (gl.shadowMap) { gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.PCFSoftShadowMap; }
        el.prepend(gl.domElement);
        const z = floorZ(g.scene, v), model = worldGroup(); model.add(g.scene); scene.add(model);
        clayCoat(g.scene);
        const { c, size } = clayFocus(g.scene, clayBox(model));
        const hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight(); scene.add(hemi, sun, sun.target);
        if ('localClippingEnabled' in gl) gl.localClippingEnabled = true;
        clayShade(scene, sun, size, z, v, c);
        const span = claySpan(size), cam = clayCamera(c, span, z, 1);
        cam.far = Math.max(cam.far, span * 8 + 200); cam.near = 0.05;
        const floorAt = floorAtOf(model), named = floorMeshes(model).length > 0;
        const at = (q: { x: number; y: number }) => { const hz = named ? floorAt(q.x, q.y) : NaN; return Number.isFinite(hz) ? hz : z; };
        // 걷기: 지금(cur) · 목표(goal) 자세. 빠르기 = 판 크기에 맞춤(작은 집 2 m/s · 큰 공장 60 m/s 까지) · Shift 세 배
        const cur = walkOf(cam), goal = walkOf(cam), home = walkOf(cam);
        const held = new Set<Move>(), speed = Math.min(60, Math.max(2, span * 0.12));
        let fast = false;
        const draw = () => {
          const w = el.clientWidth, h = el.clientHeight; if (!gl || !w || !h || !live) return;
          gl.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); gl.render(scene, cam);
          el.dataset.cam = [cur.p.x, cur.p.y, cur.p.z, cur.yaw, cur.pitch].map((n) => n.toFixed(4)).join(',');
          // 위에서 내려다봄(60° 넘게 숙임) = 지붕 너머 실내 허용(옛 topIndoor) · 그 밖은 가림 검사
          const top = cur.pitch < -Math.PI / 3;
          ready({ w, h, to: (q) => toScreen(cam, [q.x, q.y], at(q), w, h) ?? [-9999, -9999], from: (s) => fromScreen(cam, s, z, w, h),
            pick: (s) => surfaceAt(cam, s, w, h, model, floorAt, top) });
        };
        // 틀 돌기: 쥔 키 · 따라가는 중일 때만(가만히 있으면 그리지 않음)
        let raf = 0, last = 0;
        const frame = (t: number) => {
          raf = 0; const dt = Math.min(0.1, last ? (t - last) / 1000 : 1 / 60); last = t;
          walkStep(goal, held, dt, speed * (fast ? WALK.run : 1), z);
          goal.pitch = Math.max(WALK.pitch[0], Math.min(WALK.pitch[1], goal.pitch));
          const done = walkEase(cur, goal, dt); walkApply(cam, cur); draw();
          if (!done || held.size) kick(); else last = 0;
        };
        const kick = () => { if (!raf && live) raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(frame) : (setTimeout(() => frame(performance.now()), 16) as unknown as number); };
        reset.current = () => {
          held.clear();
          goal.p.copy(home.p);
          goal.yaw = cur.yaw + Math.atan2(Math.sin(home.yaw - cur.yaw), Math.cos(home.yaw - cur.yaw));
          goal.pitch = home.pitch;
          if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            walkEase(cur, goal, Infinity);
            walkApply(cam, cur);
            draw();
          } else kick();
          el.focus({ preventScroll: true });
        };
        const kd = (e: KeyboardEvent) => {
          const m = walkKey(e.code);
          if (!m || typed(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;   // Space · 글 입력칸 · 단축키는 그대로 지나감
          e.preventDefault(); fast = e.shiftKey; held.add(m); kick();
        };
        const ku = (e: KeyboardEvent) => { const m = walkKey(e.code); if (m && held.delete(m)) kick(); fast = e.shiftKey; };
        const blur = () => { held.clear(); };
        let drag: { id: number; x: number; y: number; moved: boolean } | null = null, eat = false;
        const pd = (e: PointerEvent) => {
          if (e.button !== 0 || (e.target instanceof Element && e.target.closest('button'))) return;
          drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }; eat = false;
          if (document.activeElement !== el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
        };
        const pm = (e: PointerEvent) => {
          if (!drag || drag.id !== e.pointerId) return;
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          if (!drag.moved && Math.hypot(dx, dy) <= 4) return;
          if (!drag.moved) { drag.moved = true; try { el.setPointerCapture?.(e.pointerId); } catch { /* 없음 */ } }
          drag.x = e.clientX; drag.y = e.clientY;
          goal.yaw -= dx * WALK.look; goal.pitch -= dy * WALK.look; kick();
        };
        const pu = (e: PointerEvent) => { if (drag?.id === e.pointerId) { eat = drag.moved; drag = null; } };
        const ck = (e: MouseEvent) => { if (eat) { eat = false; e.stopPropagation(); e.preventDefault(); } };
        const wh = (e: WheelEvent) => { e.preventDefault(); goal.p.addScaledVector(dirOf(goal), -Math.sign(e.deltaY) * speed * 0.35); goal.p.z = Math.max(goal.p.z, z + WALK.eye); kick(); };
        el.addEventListener('keydown', kd); el.addEventListener('keyup', ku); el.addEventListener('focusout', blur);
        el.addEventListener('pointerdown', pd); el.addEventListener('pointermove', pm); el.addEventListener('pointerup', pu); el.addEventListener('pointercancel', pu);
        el.addEventListener('click', ck, true); el.addEventListener('wheel', wh, { passive: false });
        unbind = () => {
          if (raf) { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf); clearTimeout(raf); }
          el.removeEventListener('keydown', kd); el.removeEventListener('keyup', ku); el.removeEventListener('focusout', blur);
          el.removeEventListener('pointerdown', pd); el.removeEventListener('pointermove', pm); el.removeEventListener('pointerup', pu); el.removeEventListener('pointercancel', pu);
          el.removeEventListener('click', ck, true); el.removeEventListener('wheel', wh);
        };
        const g0 = gl;
        look.current = (l) => { clayLight(g0, hemi, sun, g.scene, l); draw(); };
        clayLight(g0, hemi, sun, g.scene, lightNow.current);
        ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(draw); ro?.observe(el);
        draw();
      } catch { if (live) off('3D 모형을 읽지 못했습니다.'); }
    })();
    return () => {
      live = false; stop.abort(); ro?.disconnect(); look.current = null; reset.current = null; unbind();
      scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); const mt = m.material as (THREE.Material & { map?: THREE.Texture }) | undefined; mt?.map?.dispose(); mt?.dispose?.(); });
      if (gl) { gl.dispose(); gl.forceContextLoss(); gl.domElement.remove(); }
    };
  }, [v.id, modelOf(v)]);   // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} data-map3d-mission tabIndex={0} aria-label={label ? `${label} · 3D` : '3D 지도'}>
    {children}
    {resetView && children && <button type="button" className="g dk u6-map-home" data-map-home onClick={() => reset.current?.()}>처음 시점</button>}
  </div>;
}

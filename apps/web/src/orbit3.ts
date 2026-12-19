// 3D 시점 끌어 돌리기 · 확대 한 곳(W71 go2view 에서 옮김 · W73 lead 13:40 · 13:44 · 13:47 · mai 14:09): 로봇 탭 가운데 3D(go2view) 와 라이다 3D(lidar3d) 가 같은 셈 · 같은 손을 쓴다.
// 기본 = 로봇 뒤 2 m. 마우스 끌기 · 한 손가락 = 둘레 돌림, 휠 · 두 손가락 벌리기 = 확대. 사람이 옮긴 몫(Orbit3)은 기본 시점 위에 얹는 차라 자세가 몇십 번 바뀌어도 그대로(따라가면서 그 차를 이어 감).
// 「뒤 2 m」(REAR_LABEL) = ORBIT0 로 틀마다 다가감(컷 없음). 키는 받지 않음(Space = 정지 그대로).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/** az = 둘레 돌림(rad) · el = 더 올려 봄(rad) · zoom = 거리 배수 */
export type Orbit3 = { az: number; el: number; zoom: number };
export const ORBIT0: Orbit3 = { az: 0, el: 0, zoom: 1 };
/** 올려 보는 각(극각 rad · 기본 뒤 2 m 는 약 1.47) · 거리 배수 · 끈 px 당 rad */
export const clamp = (x: number, [a, b]: readonly [number, number]) => Math.min(Math.max(x, a), b);
export const ORBIT_PHI = [0.12, 1.52] as const, ORBIT_ZOOM = [0.4, 2.5] as const, ORBIT_DRAG = 0.008;
/** 카메라 자리(base)를 보는 곳 둘레로 u 만큼 돌리고 당김(y 위 좌표). phi = 극각 범위(바로 위에서 보는 시점은 더 작은 아래 끝을 줌) */
export function orbitCam(base: { cam: THREE.Vector3; look: THREE.Vector3 }, u: Orbit3, phi: readonly [number, number] = ORBIT_PHI) {
  const sp = new THREE.Spherical().setFromVector3(base.cam.clone().sub(base.look));
  sp.theta += u.az; sp.phi = clamp(sp.phi - u.el, phi); sp.radius *= clamp(u.zoom, ORBIT_ZOOM);
  return { cam: base.look.clone().add(new THREE.Vector3().setFromSpherical(sp)), look: base.look.clone() };
}
/** 처음 보기로 날아가는 한 틀(약 1 s · 짧은 쪽으로 돎). 가까우면 딱 ORBIT0 */
export function orbitBack(u: Orbit3, dt: number): Orbit3 {
  const k = Math.exp(-dt * 5), n = { az: Math.atan2(Math.sin(u.az), Math.cos(u.az)) * k, el: u.el * k, zoom: 1 + (u.zoom - 1) * k };
  return Math.abs(n.az) + Math.abs(n.el) + Math.abs(n.zoom - 1) < 1e-3 ? ORBIT0 : n;
}
/** 손 받기: 손 하나(마우스 끌기) = 돌림 · 둘 = 벌려 확대 · 휠 = 확대. get = 지금 몫 · turn = 바꿀 몫(받은 쪽이 moved · 그리기). 돌려주는 것 = 손 비우기 · 떼기 */
/** pan = 옮기기 받기(있을 때만): 오른쪽 끌기 · Shift 끌기 = 옮기기(OrbitControls 와 같은 손, 팀장 12/08 19:25 스캔 화면 뷰어). 오른쪽 클릭 목표가 있는 칸은 넘기지 않는다 */
export function dragOrbit(el: HTMLElement, get: () => Orbit3, turn: (u: Partial<Orbit3>) => void, pan?: (dx: number, dy: number) => void) {
  const fingers = new Map<number, { x: number; y: number }>();
  let panning = false;
  const spread = () => { const [a, b] = [...fingers.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };
  const pDown = (e: PointerEvent) => { if (!fingers.size) panning = !!pan && (e.button === 2 || e.shiftKey); fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); try { el.setPointerCapture(e.pointerId); } catch { /* 시험 · 옛 브라우저 */ } };
  const pMove = (e: PointerEvent) => {
    const p = fingers.get(e.pointerId); if (!p) return;
    if (panning && pan && fingers.size === 1) { const dx = e.clientX - p.x, dy = e.clientY - p.y; fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (dx || dy) pan(dx, dy); return; }
    const u = get();
    if (fingers.size === 1) { const dx = e.clientX - p.x, dy = e.clientY - p.y; fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (dx || dy) turn({ az: u.az - dx * ORBIT_DRAG, el: clamp(u.el + dy * ORBIT_DRAG, [-1.5, 1.5]) }); return; }
    const d0 = spread(); fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); const d1 = spread();
    if (d0 > 0 && d1 > 0 && d0 !== d1) turn({ zoom: clamp(u.zoom * (d0 / d1), ORBIT_ZOOM) });
  };
  const pUp = (e: PointerEvent) => { fingers.delete(e.pointerId); if (!fingers.size) panning = false; };
  const menu = (e: Event) => { if (pan) e.preventDefault(); };   // 오른쪽 끌기 = 옮기기: 브라우저 메뉴를 띄우지 않음
  const wheel = (e: WheelEvent) => { e.preventDefault(); turn({ zoom: clamp(get().zoom * Math.exp(wheelPx(e) * WHEEL_K), ORBIT_ZOOM) }); };
  const ups = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
  el.style.touchAction = 'none';
  el.addEventListener('pointerdown', pDown); el.addEventListener('pointermove', pMove);
  for (const k of ups) el.addEventListener(k, pUp);
  el.addEventListener('wheel', wheel, { passive: false });
  el.addEventListener('contextmenu', menu);
  return {
    clear: () => { fingers.clear(); panning = false; },
    dispose: () => {
      fingers.clear();
      el.removeEventListener('pointerdown', pDown); el.removeEventListener('pointermove', pMove); el.removeEventListener('wheel', wheel); el.removeEventListener('contextmenu', menu);
      for (const k of ups) el.removeEventListener(k, pUp);
    },
  };
}

/** 앱 3D 조작 한 곳(팀장 12/03 21:19 「앱 3D 전체 조작법 통일」): 로봇 둘레 3D(dragOrbit · 조종 큰 칸 · 라이다 큰 칸 · 작은 칸 · 기록 관절 재현)와
 *  현장 3D(sceneOrbit · 지도 · 임무 · 관제 지도)가 같은 손 = 왼쪽 끌기 돌리기(끈 px 당 ORBIT_DRAG rad) · 휠 확대(한 칸 deltaY 100 = exp(0.1) 배).
 *  오른쪽 클릭 목표 이동은 조종 화면(goalview bindGoalPress)에서만. 현장 3D 의 오른쪽 끌기 = 옮기기(로봇 둘레 3D 에는 옮길 것이 없음) */
export const WHEEL_K = 0.001;
/** 휠 한 번을 px 로(OrbitControls _customWheelEvent 와 같은 셈): 줄 단위(deltaMode 1) ×16 · 쪽 단위(2) ×100 · 터치패드 벌리기(ctrlKey) ×10.
 *  dragOrbit 과 sceneOrbit(OrbitControls)이 마우스 · 줄 단위 휠 어느 쪽이든 같은 배율이 되게(Codex 12/03 22:08 반려: 줄 단위 1.003 대 1.049) */
export function wheelPx(e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>) {
  return e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1) * (e.ctrlKey ? 10 : 1);
}
/** OrbitControls 휠: 한 번에 0.95^(zoomSpeed · |deltaY| · 0.01) → dragOrbit 의 exp(deltaY · WHEEL_K) 와 같게 */
export const SCENE_ZOOM_SPEED = (WHEEL_K / 0.01) / -Math.log(0.95);
/** OrbitControls 끌기: 2π · dx · rotateSpeed / 칸 높이 → 끈 px 당 ORBIT_DRAG rad 가 되게(칸 높이마다) */
export const sceneRotateSpeed = (h: number) => (ORBIT_DRAG * Math.max(1, h)) / (2 * Math.PI);
/** 현장 3D 조작(OrbitControls). min · max = 거리 한계(지도 단위) · 바닥 아래로 내려가지 않음(1.38). 칸마다 다른 것(극각 · 옮기기 끔)은 받은 뒤 바꾼다 */
export function sceneOrbit(cam: THREE.PerspectiveCamera, el: HTMLElement, min: number, max: number) {
  const ctl = new OrbitControls(cam, el);
  ctl.enableDamping = false; ctl.screenSpacePanning = false;   // 감쇠 없음: 끈 만큼 그 자리에서 돎(로봇 둘레 3D 와 같은 반응 · Codex 12/03 22:08 반려 임무 · 관제 0.064 rad)
  ctl.minDistance = min; ctl.maxDistance = max; ctl.maxPolarAngle = 1.38;
  ctl.zoomSpeed = SCENE_ZOOM_SPEED; ctl.rotateSpeed = sceneRotateSpeed(el.clientHeight);
  const fit = () => { ctl.rotateSpeed = sceneRotateSpeed(el.clientHeight); };
  el.addEventListener('pointerdown', fit, true);
  const dispose = ctl.dispose.bind(ctl);
  ctl.dispose = () => { el.removeEventListener('pointerdown', fit, true); dispose(); };
  return ctl;
}

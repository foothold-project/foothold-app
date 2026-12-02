// 시뮬 시점(로봇 탭 앞 카메라 칸 · 「카메라」 보기): 실제 카메라 영상이 아니다. 서버 지도판의 3D 현장 안, 서버가 준 그 로봇 위치(x · y · yaw)에
// Go2 앞 카메라 높이로 놓은 카메라에서 본 그림. 칸 아래에 늘 「시뮬 시점」 표지를 붙인다(robotu4.tsx).
// 큰 공장 좌표는 관제 · 지도 탭과 같은 공장 질감판(proto/site.ts loadSite)으로 그린다.
// 다른 현장은 서버에 첨부된 3D 모형을 지도 좌표로 그린다.
// WebGL 맥락은 렌더러 하나(브라우저 한도 약 16): 화면 밖 캔버스 하나에 칸마다 차례로 그려 각 칸의 2D 캔버스로 옮긴다.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { MapVersion } from '../../../../contracts/ts';
import { floorZ, modelBytes, modelOf, worldGroup } from '../map3d';
import { K, OX, OY, SITE_PX_H, SITE_PX_W, TEX_LOOK, lightNow, loadSite, toneSite } from '../../proto/site';

/** Go2 앞 카메라 높이(m, 바닥 위). 제조사 제원 서 있는 몸 크기 70 × 31 × 40 cm(높이 0.40 m), 앞 카메라는 머리 앞면 위쪽이라 몸 위끝보다 조금 아래 */
export const CAM_H = 0.36;
/** 세로 화각(도) · 아래로 숙임(라디안). 앞 카메라 실제 값을 받는 계약이 없어 보기용으로 정한 값(넓은 앞 카메라 느낌) */
export const CAM_FOV = 62, CAM_PITCH = 0.08;
const FW = SITE_PX_W, FH = SITE_PX_H;   // 부지 상수는 proto/site.ts 한 곳
/** 서버 판 m(x 동 · y 북) → 시안 공장 그림 px. 시안 design 변환 그대로(px = 25 + 3.5 x, py = 20 − 3.5 y) · 데모 현장 판에만 쓴다 */
export const factoryPx = (x: number, y: number) => [OX + K * x, OY - K * y] as const;
export const FACTORY_W = FW, FACTORY_H = FH;

/** 이 판이 시안 공장 터와 같은 좌표계인가. 시안 site3d.js: x = (px − 25) / 3.5, 남쪽 = (py − 20) / 3.5 m.
 *  서버 판(toPixel: 원점 왼쪽 아래 · y 북)으로 같으려면 3200 × 2000 px · 해상도 1/3.5 m · 원점 (−25/3.5, (20 − 2000)/3.5) · 회전 0 */
export function factoryFrame(v: Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>) {
  const [ox, oy, yaw] = v.origin;
  return v.width === FW && v.height === FH && Math.abs(v.resolution - 1 / K) < 1e-4
    && Math.abs(ox + OX / K) < 0.05 && Math.abs(oy - (OY - FH) / K) < 0.05 && Math.abs(yaw) < 1e-3;
}

const FACTORY_COLLISION_PNG = '7b1fba00a0feca74888da6235553b331bef6f95024d5e6cdde2ff93b3a90f79f';
// 기존 시뮬 위치가 가리키는 충돌 격자도 같은 미터 좌표를 쓴다.
const factoryTexture = (v: MapVersion) => factoryFrame(v)
  || (v.image_sha256 === FACTORY_COLLISION_PNG && v.width === 1800 && v.height === 1120
      && v.resolution === 0.5 && v.origin[0] === 0 && v.origin[1] === -560 && v.origin[2] === 0);

/** 지도 world(m, x 동 · y 북 · z 위)의 카메라 자리와 바라보는 점 */
export function camPose(l: { x: number; y: number; yaw: number }, floor: number) {
  const z = floor + CAM_H, c = Math.cos(l.yaw), s = Math.sin(l.yaw);
  return { at: [l.x, l.y, z] as const, look: [l.x + c * 10, l.y + s * 10, z - Math.tan(CAM_PITCH) * 10] as const };
}

type Site = { scene: THREE.Scene; z: number; look?: (light: boolean) => number };
/** 받은 현장(판 · 모형 sha 마다 하나, 최근 2개) */
const SITES = new Map<string, Promise<Site>>();
export const siteKey = (v: MapVersion) => factoryTexture(v) ? 'factory' : modelOf(v) ? `m:${v.id}:${modelOf(v)}` : null;

function wrap(root: THREE.Object3D, z: number): Site {
  const scene = new THREE.Scene(), g = worldGroup();
  g.add(root); scene.add(g);
  scene.background = new THREE.Color(0x0e1116);
  scene.fog = new THREE.Fog(0x0e1116, 8, 70);
  const hemi = new THREE.HemisphereLight(0xdfe8f0, 0x14181d, 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(30, -20, 60); scene.add(sun);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ color: 0x161b21, roughness: 0.95 }));
  floor.position.z = z - 0.01; scene.add(floor);   // 시안 glb 는 땅판을 뺐다(site3d.js) · 모형 판도 바닥 밖은 비어 보이지 않게
  if (!root.userData.tex) return { scene, z };
  // 관제처럼 공장 안에서는 거리 안개를 걷고, 지상에서 그늘지는 표면에는 중성 반사광을 보탠다.
  scene.fog = new THREE.Fog(0x0e1116, Math.hypot(FW, FH) / K, 2400);
  const fill = new THREE.AmbientLight(0xffffff, 1.15); scene.add(fill);
  const rim = new THREE.DirectionalLight(0x6fd6b8); rim.position.set(300, 500, 200); scene.add(rim);
  sun.position.set(-300, -400, 500);
  return { scene, z, look: (light) => {
    const k = TEX_LOOK[light ? 'light' : 'dark'];
    (scene.background as THREE.Color).setHex(k.bg); scene.fog!.color.setHex(k.bg);
    floor.material.color.setHex(k.bg);
    hemi.position.set(0, 0, 1);
    hemi.color.setHex(k.hemi[0]); hemi.groundColor.setHex(k.hemi[1]); hemi.intensity = k.hemi[2];
    sun.intensity = k.sun; rim.intensity = light ? 0.05 : 0.35;
    fill.intensity = light ? 0.65 : 1.15;
    toneSite(root, light);
    return k.exp * (light ? 1.15 : 1.85);
  } };
}
async function load(v: MapVersion, cancel?: AbortSignal): Promise<Site> {
  const sha = modelOf(v);
  if (sha && !factoryTexture(v)) {
    const buf = await modelBytes(v.id, sha, cancel), g = await new GLTFLoader().parseAsync(buf, '');
    const s = wrap(g.scene, 0); s.z = floorZ(g.scene, v); return s;
  }
  const g = await loadSite();
  if (!g) throw new Error('공장 모형을 받지 못함');
  return wrap(g, 0);
}
export function site(v: MapVersion, cancel?: AbortSignal) {
  const k = siteKey(v);
  if (!k) return null;
  let p = SITES.get(k);
  if (!p) {
    p = load(v, cancel); SITES.set(k, p);
    p.catch(() => { if (SITES.get(k) === p) SITES.delete(k); });   // 실패는 기억하지 않음(다음에 다시)
    while (SITES.size > 2) SITES.delete(SITES.keys().next().value!);
  }
  return p;
}

/** 그리기 비용 자동 낮춤(조정 20:44 · W1 실측 swiftshader): MSAA 가 한 장 약 100 ms 라 주 스레드가 막힘(50 ms 타이머 p95 217~364 ms).
 *  최근 QUAL_FRAMES 장의 render + drawImage 중앙이 SLOW_MS 를 넘으면 1 단계(antialias 끔 = 렌더러 다시 · 한 장 약 35 ms),
 *  그 뒤 새로 잰 중앙이 SLOWER_MS 를 넘으면 2 단계(해상도 0.5 · 칸 크기는 그대로). 카메라는 15 Hz 그대로 · 빠른 GPU 는 지금 그대로 */
export const QUAL_FRAMES = 10, SLOW_MS = 25, SLOWER_MS = 40;
export class Quality {
  level = 0;
  private ms: number[] = [];
  get aa() { return this.level === 0; }
  get scale() { return this.level >= 2 ? 0.5 : 1; }
  /** 한 장 그린 ms. 단계가 바뀌면 true */
  add(ms: number) {
    if (this.level >= 2) return false;
    this.ms.push(ms); if (this.ms.length > QUAL_FRAMES) this.ms.shift();
    if (this.ms.length < QUAL_FRAMES) return false;
    const m = [...this.ms].sort((a, b) => a - b)[QUAL_FRAMES >> 1];
    if (m <= (this.level === 0 ? SLOW_MS : SLOWER_MS)) return false;
    this.level++; this.ms = []; return true;
  }
}
const Q = new Quality();

/** 렌더러 하나 + 칸 목록. 칸 = 2D 캔버스 · 현장 · 지금 자리. 자리가 바뀐 칸만 다시 그린다(초당 최대 15번) */
type View = { cv: HTMLCanvasElement; s: Site | null; pose: { x: number; y: number; yaw: number } | null; drawn: string };
const VIEWS = new Set<View>();
let gl: THREE.WebGLRenderer | null | undefined, cam: THREE.PerspectiveCamera | null = null, raf = 0, last = 0;
function renderer() {
  if (gl !== undefined) return gl;
  try { gl = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: Q.aa, preserveDrawingBuffer: true }); gl.outputColorSpace = THREE.SRGBColorSpace; }
  catch { gl = null; }
  cam = new THREE.PerspectiveCamera(CAM_FOV, 16 / 9, 0.05, 400); cam.up.set(0, 0, 1);
  return gl;
}
function tick(t: number) {
  raf = VIEWS.size ? requestAnimationFrame(tick) : 0;
  if (t - last < 66) return;
  last = t;
  const r = renderer();
  if (!r || !cam) return;
  for (const v of VIEWS) {
    if (!v.s || !v.pose) continue;
    const light = lightNow();
    const w = v.cv.clientWidth, h = v.cv.clientHeight, key = `${w}x${h}:${v.pose.x.toFixed(3)},${v.pose.y.toFixed(3)},${v.pose.yaw.toFixed(3)}:${light}`;
    if (!w || !h || key === v.drawn) continue;
    const dpr = Math.min(2, devicePixelRatio || 1) * Q.scale, t0 = performance.now();
    r.setPixelRatio(dpr); r.setSize(w, h, false);
    const p = camPose(v.pose, v.s.z);
    cam.aspect = w / h; cam.updateProjectionMatrix();
    cam.position.set(...p.at); cam.lookAt(...p.look);
    r.toneMapping = v.s.look ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    r.toneMappingExposure = v.s.look?.(light) ?? 1;
    r.render(v.s.scene, cam);
    if (v.cv.width !== Math.round(w * dpr)) { v.cv.width = Math.round(w * dpr); v.cv.height = Math.round(h * dpr); }
    v.cv.getContext('2d')?.drawImage(r.domElement, 0, 0, v.cv.width, v.cv.height);
    v.drawn = key;
    if (Q.add(performance.now() - t0) && !Q.aa && Q.level === 1) { r.forceContextLoss(); r.dispose(); gl = undefined; return; }   // 1 단계: 다음 틱에 antialias 없는 렌더러
  }
}
/** 칸 하나를 붙인다. 돌려받은 set 으로 자리 · 현장을 바꾸고 drop 으로 뗀다. WebGL 이 없으면 null */
export function attach(cv: HTMLCanvasElement) {
  if (typeof WebGLRenderingContext === 'undefined' || !renderer()) return null;
  const v: View = { cv, s: null, pose: null, drawn: '' };
  VIEWS.add(v);
  if (!raf) raf = requestAnimationFrame(tick);
  return {
    set: (s: Site | null, pose: View['pose']) => { if (s !== v.s) v.drawn = ''; v.s = s; v.pose = pose; },
    drop: () => { VIEWS.delete(v); if (!VIEWS.size && raf) { cancelAnimationFrame(raf); raf = 0; } },
  };
}

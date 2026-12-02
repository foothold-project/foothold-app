// 시뮬 시점(로봇 탭 앞 카메라 칸 · 「카메라」 보기): 실제 카메라 영상이 아니다. 서버 지도판의 3D 현장 안, 서버가 준 그 로봇 위치(x · y · yaw)에
// Go2 앞 카메라 높이로 놓은 카메라에서 본 그림. 칸 아래에 늘 「시뮬 시점」 표지를 붙인다(robotu4.tsx).
// 현장: 그 판이 시안 공장 터와 같은 좌표계(factoryFrame)면 공장 질감판(proto/site.ts loadSite · 관제 · 지도 탭과 같은 로더 · 색 곱)이 먼저.
// 아니면(또는 질감판을 못 받으면) 판의 3D 모형(MapVersion.model_sha256 · GET …/model, map3d.tsx 와 같은 좌표 변환 · Draco 압축도 읽음).
// 둘 다 없으면 그리지 않는다(부르는 쪽이 「카메라 신호 없음」 + 까닭). 시뮬 사진(simcam-renderer.ts)도 같은 순서(서버 view-model).
// WebGL 맥락은 렌더러 하나(브라우저 한도 약 16): 화면 밖 캔버스 하나에 칸마다 차례로 그려 각 칸의 2D 캔버스로 옮긴다.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { MapVersion } from '../../../../contracts/ts';
import { withDraco } from '../../clay3d';
import { modelBytes, modelOf } from '../map3d';
import { camPose, camera, floorZ, wrap, type Site } from './simcam-scene';
import { K, OX, OY, SITE_PX_H, SITE_PX_W, loadSite, toneSite } from '../../proto/site';

export { CAM_FOV, CAM_H, CAM_PITCH, camPose } from './simcam-scene';   // 카메라 규칙 한 곳(시뮬 사진 렌더와 같이 씀)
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

/** 받은 현장(판 · 모형 sha 마다 하나, 최근 2개) */
const SITES = new Map<string, Promise<Site>>();
export const siteKey = (v: MapVersion) => (factoryFrame(v) ? `factory:${modelOf(v) ?? ''}` : modelOf(v) ? `m:${v.id}:${modelOf(v)}` : null);

async function load(v: MapVersion, cancel?: AbortSignal): Promise<Site> {
  const sha = modelOf(v);
  if (factoryFrame(v)) {
    const g = await loadSite();   // 부를 때마다 새 복제 · 어두운 시점 칸이라 어둠 판 색 곱
    if (g) { toneSite(g, false); return wrap(g, 0); }
    if (!sha) throw new Error('공장 모형을 받지 못함');
  }
  if (!sha) throw new Error('판 3D 모형 없음');
  const buf = await modelBytes(v.id, sha, cancel), g = await withDraco(new GLTFLoader()).parseAsync(buf, '');
  const s = wrap(g.scene, 0); s.z = floorZ(g.scene, v); return s;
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

/** 렌더러 하나 + 칸 목록. 칸 = 2D 캔버스 · 현장 · 지금 자리. 자리가 바뀐 칸만 다시 그린다(초당 최대 15번) */
type View = { cv: HTMLCanvasElement; s: Site | null; pose: { x: number; y: number; yaw: number } | null; drawn: string };
const VIEWS = new Set<View>();
let gl: THREE.WebGLRenderer | null | undefined, cam: THREE.PerspectiveCamera | null = null, raf = 0, last = 0;
function renderer() {
  if (gl !== undefined) return gl;
  try { gl = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: true, preserveDrawingBuffer: true }); gl.outputColorSpace = THREE.SRGBColorSpace; }
  catch { gl = null; }
  cam = camera(16 / 9);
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
    const w = v.cv.clientWidth, h = v.cv.clientHeight, key = `${w}x${h}:${v.pose.x.toFixed(3)},${v.pose.y.toFixed(3)},${v.pose.yaw.toFixed(3)}`;
    if (!w || !h || key === v.drawn) continue;
    const dpr = Math.min(2, devicePixelRatio || 1);
    r.setPixelRatio(dpr); r.setSize(w, h, false);
    const p = camPose(v.pose, v.s.z);
    cam.aspect = w / h; cam.updateProjectionMatrix();
    cam.position.set(...p.at); cam.lookAt(...p.look);
    r.render(v.s.scene, cam);
    if (v.cv.width !== Math.round(w * dpr)) { v.cv.width = Math.round(w * dpr); v.cv.height = Math.round(h * dpr); }
    v.cv.getContext('2d')?.drawImage(r.domElement, 0, 0, v.cv.width, v.cv.height);
    v.drawn = key;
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

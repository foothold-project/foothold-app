// 시뮬 시점(로봇 탭 앞 카메라 칸 · 「카메라」 보기): 실제 카메라 영상이 아니다. 서버 지도판의 3D 현장 안, 서버가 준 그 로봇 위치(x · y · yaw)에
// Go2 앞 카메라 높이로 놓은 카메라에서 본 그림. 칸 아래에 늘 「시뮬 시점」 표지를 붙인다(robotu4.tsx).
// 큰 공장 좌표는 관제 · 지도 탭과 같은 공장 질감판(proto/site.ts loadSite)으로 그린다.
// 다른 현장은 서버에 첨부된 3D 모형을 지도 좌표로 그린다.
// 질감판을 못 받으면 판 모형으로 (Draco 압축도 읽음). 시뮬 사진(simcam-renderer.ts)도 같은 순서.
// WebGL 맥락은 렌더러 하나(브라우저 한도 약 16): 화면 밖 캔버스 하나에 칸마다 차례로 그려 각 칸의 2D 캔버스로 옮긴다.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { MapVersion } from '../../../../contracts/ts';
import { accentOf, simBoxes, tintSimBoxes, withDraco } from '../../clay3d';
import { camPose, camera } from './simcam-scene';
import { floorZ, modelBytes, modelOf, worldGroup } from '../map3d';
import { K, OX, OY, SITE_PX_H, SITE_PX_W, TEX_LOOK, dressModel, lightNow, loadSite, toneSite } from '../../proto/site';
import type { TileModel } from '../../proto/tileview';

export { CAM_FOV, CAM_H, CAM_PITCH, camPose } from './simcam-scene';   // 카메라 규칙 한 곳(시뮬 사진 렌더 simcam-renderer.ts 와 같이 씀)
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

/** floor = 바닥 밖을 채우는 4 km 한 장(그림용 · 거리 재기에서는 숨기고 z 평면으로 셈) */
type Site = { scene: THREE.Scene; z: number; floor?: THREE.Object3D; look?: (light: boolean) => number;
  /** 그 판 시뮬 물체(23 · 물리로 막히는 상자 = 지도 탭과 같은 점선 상자) · 칠한 판(밝음 · 어둠) */ sims?: THREE.Group; simLit?: boolean };
/** 받은 현장(판 · 모형 sha 마다 하나, 최근 2개) */
const SITES = new Map<string, Promise<Site>>();
const objKey = (v: MapVersion) => (v.features?.objects?.length ? `|o:${JSON.stringify(v.features.objects)}` : '');   // 물체가 다르면 다른 현장(같은 질감판에 그 판 물체만)
export const siteKey = (v: MapVersion) => (factoryTexture(v) ? `factory${objKey(v)}` : modelOf(v) ? `m:${v.id}:${modelOf(v)}${objKey(v)}` : null);   // 공장 좌표계 판끼리는 질감판 하나를 함께 씀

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
  if (!root.userData.tex) return { scene, z, floor };
  // 관제처럼 공장 안에서는 거리 안개를 걷고, 지상에서 그늘지는 표면에는 중성 반사광을 보탠다.
  scene.fog = new THREE.Fog(0x0e1116, Math.hypot(FW, FH) / K, 2400);
  const fill = new THREE.AmbientLight(0xffffff, 1.15); scene.add(fill);
  const rim = new THREE.DirectionalLight(0x6fd6b8); rim.position.set(300, 500, 200); scene.add(rim);
  sun.position.set(-300, -400, 500);
  return { scene, z, floor, look: (light) => {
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
/** 시뮬 물체를 현장 장면(지도 world · z 위)에 얹는다. 깊이 그림(probe)에도 잡힌다 = 시뮬 물리와 같은 막힘 */
function withSims(s: Site, v: MapVersion): Site {
  if (!v.features?.objects?.length) return s;
  s.sims = simBoxes(v.features?.objects, s.z, accentOf()); s.scene.add(s.sims);
  return s;
}
async function load(v: MapVersion, cancel?: AbortSignal): Promise<Site> {
  return withSims(await loadBare(v, cancel), v);
}
async function loadBare(v: MapVersion, cancel?: AbortSignal): Promise<Site> {
  const sha = modelOf(v);
  if (factoryTexture(v)) {
    const g = await loadSite();   // 공장 좌표계 판은 모형이 있어도 질감판이 먼저(관제 · 지도 탭과 같은 색 현장)
    if (g) return wrap(g, 0);
    if (!sha) throw new Error('공장 모형을 받지 못함');   // 질감판을 못 받으면 판 모형으로
  }
  if (!sha) throw new Error('판 3D 모형 없음');
  const buf = await modelBytes(v.id, sha, cancel), g = await withDraco(new GLTFLoader()).parseAsync(buf, '');
  const s = wrap(g.scene, 0); s.z = floorZ(g.scene, v); return s;
}
/** 뒤 2 m 3D(proto/tileview) 에 깔 판 모형(공장 질감판 판이 아닐 때 · 지형 코스 등 · 팀장 12/04 03:13).
 *  glTF 그대로 둔다: glTF (x, y 위, z) = 현장 좌표(sitePose: x = 지도 x · z = −지도 y) · 바닥(model_floor_z)을 y 0 에. 모형이 없으면 null */
export function tileModel(v: MapVersion): TileModel | null {
  const sha = modelOf(v);
  if (!sha || factoryTexture(v)) return null;
  return { key: `m:${v.id}:${sha}`, get: async () => {
    const g = await withDraco(new GLTFLoader()).parseAsync(await modelBytes(v.id, sha), '');
    const root = new THREE.Group(); root.add(dressModel(g.scene));
    root.position.y = -floorZ(g.scene, v); root.userData.fhFloor = true;   // 발밑 재기 · 목표점 찍기는 모든 면(tileview floorOf)
    return root;
  } };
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

/** 빈 장: 아래 가운데 화소(늘 바닥판 · 카메라가 숙여 봄)가 하늘색 그대로이거나 투명. 12/03 실측: swiftshader 가 같은 렌더러 · 문맥에서
 *  40 장 중 1~3 장을 하늘색만 든 장으로 냈고, 그 장이 마지막이면 멈춘 · 연결 끊긴 로봇의 칸이 계속 비었다. 빈 장은 칸에 옮기지 않고 다음 틱에 다시 */
export const blankFrame = (px: ArrayLike<number>, sky: number) =>
  px[3] === 0 || [(sky >> 16) & 255, (sky >> 8) & 255, sky & 255].every((c, i) => Math.abs(px[i] - c) <= 1);
let dot: CanvasRenderingContext2D | null | undefined;
/** 렌더러 하나 + 칸 목록. 칸 = 2D 캔버스 · 현장 · 지금 자리. 자리가 바뀐 칸만 다시 그린다(초당 최대 15번) */
/** frame = 그 칸 그림이 지금 자리를 보이는 틱마다(센서 흐름 「받는 값」 · mai 15:09) */
/** size = 화면에 붙지 않은 칸의 고정 크기(센서 흐름 주기만 재는 숨은 칸 · 12/03 시뮬 앞 카메라 「실기에서만」 대신 실제 주기) */
type View = { cv: HTMLCanvasElement; s: Site | null; pose: { x: number; y: number; yaw: number } | null; drawn: string; frame?: () => void; size?: { w: number; h: number };
  /** 틀마다 읽는 외삽 자리(로봇 탭 posetrack · 12/03) · 없거나 null 이면 pose */ predict?: () => { x: number; y: number; yaw: number } | null };
const VIEWS = new Set<View>();
let gl: THREE.WebGLRenderer | null | undefined, cam: THREE.PerspectiveCamera | null = null, raf = 0, last = 0;
function renderer() {
  if (gl !== undefined) return gl;
  try { gl = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: Q.aa, preserveDrawingBuffer: true }); gl.outputColorSpace = THREE.SRGBColorSpace; }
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
    const pose = v.predict?.() ?? v.pose;
    const light = lightNow();
    const w = v.size?.w ?? v.cv.clientWidth, h = v.size?.h ?? v.cv.clientHeight, key = `${w}x${h}:${pose.x.toFixed(3)},${pose.y.toFixed(3)},${pose.yaw.toFixed(3)}:${light}`;
    if (w && h) v.frame?.();
    if (!w || !h || key === v.drawn) continue;
    const dpr = Math.min(2, devicePixelRatio || 1) * Q.scale, t0 = performance.now();
    r.setPixelRatio(dpr); r.setSize(w, h, false);
    const p = camPose(pose, v.s.z);
    cam.aspect = w / h; cam.updateProjectionMatrix();
    cam.position.set(...p.at); cam.lookAt(...p.look);
    r.toneMapping = v.s.look ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    r.toneMappingExposure = v.s.look?.(light) ?? 1;
    if (v.s.sims && v.s.simLit !== light) { v.s.simLit = light; tintSimBoxes(v.s.sims, accentOf()); }
    r.render(v.s.scene, cam);
    const sky = v.s.scene.background, gc = r.domElement;
    dot ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (dot && sky instanceof THREE.Color) {
      dot.clearRect(0, 0, 1, 1); dot.drawImage(gc, gc.width >> 1, Math.floor(gc.height * 0.95), 1, 1, 0, 0, 1, 1);
      if (blankFrame(dot.getImageData(0, 0, 1, 1).data, sky.getHex())) continue;   // 앞 장을 그대로 두고 drawn 도 그대로 = 다음 틱에 다시
    }
    if (v.cv.width !== Math.round(w * dpr)) { v.cv.width = Math.round(w * dpr); v.cv.height = Math.round(h * dpr); }
    v.cv.getContext('2d')?.drawImage(r.domElement, 0, 0, v.cv.width, v.cv.height);
    v.drawn = key;
    if (Q.add(performance.now() - t0) && !Q.aa && Q.level === 1) { r.forceContextLoss(); r.dispose(); gl = undefined; return; }   // 1 단계: 다음 틱에 antialias 없는 렌더러
  }
}
/** 앞 카메라 RGB 한 장(시뮬 깊이 V2 · 12/03): 카메라 칸과 같은 현장 · 빛 · 노출 · 자리 규칙으로 w × h 를 그려 out 캔버스에. 서버 V2 일꾼이 이 그림을 실기 앞 카메라처럼 깊이 그림으로 바꾼다.
 *  렌더러 크기만 바꾸고(카메라 칸은 다음 틱에 제 크기로 다시 잡음) 칸 그림은 건드리지 않는다. WebGL 이 없으면 false */
const shotCam = camera(16 / 9);
export function shot(s: Site, at: { x: number; y: number; yaw: number }, w: number, h: number, out: HTMLCanvasElement) {
  const r = renderer();
  if (!r) return false;
  const p = camPose(at, s.z), light = lightNow();
  shotCam.aspect = w / h; shotCam.updateProjectionMatrix();
  shotCam.position.set(...p.at); shotCam.lookAt(...p.look);
  r.setPixelRatio(1); r.setSize(w, h, false);
  r.toneMapping = s.look ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  r.toneMappingExposure = s.look?.(light) ?? 1;
  r.render(s.scene, shotCam);
  if (out.width !== w || out.height !== h) { out.width = w; out.height = h; }
  out.getContext('2d')?.drawImage(r.domElement, 0, 0, w, h);
  for (const v of VIEWS) v.drawn = '';   // 렌더러 크기가 바뀌었으니 칸들은 다음 틱에 다시
  return true;
}
/** 거리 재기(A3 · 시뮬 깊이 · 가상 라이다 · simsense.ts): 같은 렌더러로 현장을 작은 칸에 그리되 화소마다 카메라에서 그 면까지 거리(m)를 24 비트로 싣고 읽는다.
 *  PROBE_MAX m 넘게 비거나(하늘) 아무것도 없으면 NaN. 줄 0 = 위. 렌더러 · 현장 상태(배경 · 안개 · 재질)는 원래대로 돌려놓는다 */
export const PROBE_MAX = 60;
//  거리는 깊이 버퍼(gl_FragCoord.z)에서 푼 축 거리를 싣고 CPU 에서 화소 방향 반지름 거리로 바꾼다. 바닥판(4 km 한 장)은 비스듬히 그리면 값이 깨져(실측 5293 swiftshader)
//  재는 동안 숨기고 바닥 높이 s.z 평면과의 거리를 셈으로 넣는다(더 가까운 물체가 있으면 그것)
const PROBE_NEAR = 0.05;
const ENC = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { maxd: { value: PROBE_MAX }, n: { value: PROBE_NEAR } },
  vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform float maxd; uniform float n; void main() { float c = gl_FragCoord.z * 2.0 - 1.0; float z = 2.0 * n * maxd / (maxd + n - c * (maxd - n)); float v = clamp(z / maxd, 0.0, 0.999); vec3 e = fract(v * vec3(1.0, 255.0, 65025.0)); e.xy -= e.yz / 255.0; gl_FragColor = vec4(e, 1.0); }' });
const WHITE = new THREE.Color(1, 1, 1), ray = new THREE.Vector3();
let probeRt: THREE.WebGLRenderTarget | null = null, probeBuf = new Uint8Array(0);
/** cam = 자리 · 방향을 맞춰 둔 카메라(화각 · 비율도) · w × h 화소 */
export function probe(s: Site, cam: THREE.PerspectiveCamera, w: number, h: number): Float32Array | null {
  const r = renderer();
  if (!r) return null;
  if (!probeRt || probeRt.width !== w || probeRt.height !== h) { probeRt?.dispose(); probeRt = new THREE.WebGLRenderTarget(w, h); probeBuf = new Uint8Array(w * h * 4); }
  const sc = s.scene, bg = sc.background, fog = sc.fog, ov = sc.overrideMaterial, tm = r.toneMapping, fv = s.floor?.visible;
  sc.background = WHITE; sc.fog = null; sc.overrideMaterial = ENC; r.toneMapping = THREE.NoToneMapping; if (s.floor) s.floor.visible = false;
  cam.near = PROBE_NEAR; cam.far = PROBE_MAX; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  try { r.setRenderTarget(probeRt); r.render(sc, cam); r.readRenderTargetPixels(probeRt, 0, 0, w, h, probeBuf); }
  finally { r.setRenderTarget(null); sc.background = bg; sc.fog = fog; sc.overrideMaterial = ov; r.toneMapping = tm; if (s.floor) s.floor.visible = fv!; }
  const d = new Float32Array(w * h), ty = Math.tan((cam.fov * Math.PI) / 360), tx = ty * cam.aspect;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = ((h - 1 - y) * w + x) * 4, v = probeBuf[i] / 255 + probeBuf[i + 1] / 65025 + probeBuf[i + 2] / 16581375;
    const u = (((x + 0.5) / w) * 2 - 1) * tx, t = (1 - ((y + 0.5) / h) * 2) * ty, l = Math.hypot(1, u, t);   // 축 거리 → 그 화소 방향 반지름 거리
    const hit = v >= 0.995 ? NaN : v * PROBE_MAX * l;
    ray.set(u / l, t / l, -1 / l).applyQuaternion(cam.quaternion);
    const g = ray.z < -1e-6 ? (cam.position.z - s.z) / -ray.z : NaN;   // 바닥 평면
    d[y * w + x] = g > 0 && g <= PROBE_MAX && !(hit <= g) ? g : hit;
  }
  return d;
}
export type { Site };
/** 칸 하나를 붙인다. 돌려받은 set 으로 자리 · 현장을 바꾸고 drop 으로 뗀다. WebGL 이 없으면 null */
export function attach(cv: HTMLCanvasElement, frame?: () => void, size?: View['size']) {
  if (typeof WebGLRenderingContext === 'undefined' || !renderer()) return null;
  const v: View = { cv, s: null, pose: null, drawn: '', frame, size };
  VIEWS.add(v);
  if (!raf) raf = requestAnimationFrame(tick);
  return {
    set: (s: Site | null, pose: View['pose']) => { if (s !== v.s) v.drawn = ''; v.s = s; v.pose = pose; },
    setPose: (pose: View['pose']) => { v.pose = pose; },
    setPredict: (fn: View['predict']) => { v.predict = fn; },
    drop: () => { VIEWS.delete(v); if (!VIEWS.size && raf) { cancelAnimationFrame(raf); raf = 0; } },
  };
}

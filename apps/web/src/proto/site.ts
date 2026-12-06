// 시안 3D 자산(저장소 밖 /proto-assets/)과 좌표: 시안 shared/site3d.js · go2view.js 의 값 그대로.
// 현장 = assets/maps_large/3d/factory_site.glb (factory_kr · 3200×2000 px · 3.5 px/m · 원점 (25,20)), 로봇 = shared/go2_isaac.glb, 걷기 = shared/go2_walk.json.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
// Draco 디코더 = three 패키지 안 파일을 앱 자산으로(외부 CDN 없음). 미리 묶기(optimizeDeps)에서 상대 경로가 깨지지 않게 주소를 직접 준다
import dracoJs from 'three/examples/jsm/libs/draco/draco_wasm_wrapper.js?url';
import dracoWasm from 'three/examples/jsm/libs/draco/draco_decoder.wasm?url';
import type { Location } from '../../../contracts/ts';

export const ASSET = '/proto-assets';
/** 공장 질감판(maps_v2 factory_kr · Draco + WebP). 같은 좌표(v1 배치). 색을 살린 v2 가 같은 이름으로 오면 이 폴더만 바뀐다 */
export const SITE_DIR = `${ASSET}/assets/maps_v2/factory_kr`;
export const SITE_TEX_GLB = `${SITE_DIR}/factory_kr.glb`;
/** 위에서 본 그림(3200 × 2000 · factory_kr.png 와 같은 화소 좌표): 작은 지도 · 지도 보기 위 그림 */
export const SITE_TOP = { light: `${SITE_DIR}/top_light.png`, dark: `${SITE_DIR}/top_dark.png` };
/** 질감 재질 색 곱(밝음 · 어둠, 자산 README · view.html LOOK 값) */
export const TEX_TONE = { light: 0xffffff, dark: 0xa9b2bd };
/** 질감판 화면 빛(자산 view.html LOOK 그대로): 바탕 · 하늘 빛(위 · 아래 · 세기) · 해 · 노출. #F6F7F6 만 DESIGN.md 값 */
export const TEX_LOOK = {
  light: { bg: 0xf6f7f6, hemi: [0xffffff, 0xdfe3e1, 1.6] as const, sun: 2.2, exp: 0.9 },
  dark: { bg: 0x0b0f14, hemi: [0xa8b8cc, 0x161c24, 1.4] as const, sun: 1.3, exp: 0.72 },
};
export const SITE_GLB = `${ASSET}/assets/maps_large/3d/factory_site.glb`, GO2_GLB = `${ASSET}/shared/go2_isaac.glb`, WALK_JSON = `${ASSET}/shared/go2_walk.json`;
/** 공장 부지 위 그림 크기(px) · 배율(px/m) · 그림 원점(px). 부지 그림을 바꿀 때(rev 2 = 3500 px 등) 여기 한 곳만 고친다.
 *  쓰는 곳: simcam(데모 판 판정 · 그림 좌표) · mapframe(지도 위 그림) · u7 site3d(현장 크기 · 작은 지도 칸) · u5map(바닥 판) */
export const SITE_PX_W = 3200, SITE_PX_H = 2000;
/** 지도 px → 현장 m (site3d.js K · OX · OY) */
export const K = 3.5, OX = 25, OY = 20;
export const toWorld = (px: number, py: number, y = 0) => new THREE.Vector3((px - OX) / K, y, (py - OY) / K);

/** 서버 위치(m · x 오른쪽 · y 위 · yaw 반시계, 지도 원점) → 현장 좌표. 서버 지도 원점과 시안 현장 원점이 같다고 본다(미확인 · 한 곳에서만 바꾼다).
 *  three 는 y 가 위, 로봇 모형은 +z 를 본다: x = x, z = -y, 몸 돌림 = yaw + π/2 */
export function sitePose(l: Location | null | undefined): { x: number; z: number; rot: number } | null {
  if (!l || l.x == null || l.y == null || !Number.isFinite(l.x) || !Number.isFinite(l.y)) return null;
  return { x: l.x, z: -l.y, rot: (l.yaw ?? 0) + Math.PI / 2 };
}
/** 현장 좌표 → 지도 px (작은 지도 점 자리) */
export const toMapPx = (x: number, z: number): [number, number] => [x * K + OX, z * K + OY];

export const LEGS = ['FL', 'FR', 'RL', 'RR'] as const;
export type Walk = { dt: number; frames: number[][] };
const MAT: Record<string, [number, number]> = {
  road: [0x161b21, 0.95], pave: [0x12161b, 0.95], dikefloor: [0x101419, 0.95], wall: [0x1d242c, 0.8],
  steel: [0x2b343e, 0.6], pipe: [0x2a323b, 0.55], equip: [0x222a33, 0.7], building: [0x1f262e, 0.8],
  water: [0x0c161d, 0.3], tank: [0x252d36, 0.6], tankroof: [0x2a333d, 0.6],
};
const EDGE: Record<string, number> = { building: 0.55, tank: 0.35, tankroof: 0.35, wall: 0.25, equip: 0.22 };
/** 밝은 판(DESIGN.md 밝음 1): 시안 흰 점토 정사영(shared/map_large_factory_top.jpg) 결 · 바탕 #F6F7F6 · 선 #DCE0DE · 흐린 글 #5E6662 */
const MAT_L: Record<string, [number, number]> = {
  road: [0xe3e7e4, 0.95], pave: [0xeef0ee, 0.95], dikefloor: [0xe8ebe9, 0.95], wall: [0xf2f4f2, 0.85],
  steel: [0xd2d8d4, 0.6], pipe: [0xcbd2ce, 0.55], equip: [0xe4e8e5, 0.7], building: [0xfbfcfb, 0.85],
  water: [0xd5e2e2, 0.3], tank: [0xf0f2f0, 0.6], tankroof: [0xf8f9f8, 0.6],
};
const EDGE_D = 0x6f8296, EDGE_L = 0x9aa39e;
/** 지금 화면이 밝은 판인지(theme.tsx syncTheme 가 .fh.light 를 <html data-theme> 로 옮긴 값) */
export const lightNow = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
/** 현장 모형 재질을 판에 맞춘다. 바뀔 때만 다시 칠함 */
export function toneSite(site: THREE.Object3D, light: boolean) {
  if (site.userData.light === light) return;
  site.userData.light = light;
  site.traverse((o) => {
    const kind = o.userData.kind as string | undefined;
    if (o.userData.tex && (o as THREE.Mesh).isMesh) { ((o as THREE.Mesh).material as THREE.MeshStandardMaterial).color.setHex(light ? TEX_TONE.light : TEX_TONE.dark); return; }
    if (kind) { const [col, rough] = (light ? MAT_L : MAT)[kind] || (light ? [0xeef0ee, 0.8] : [0x1f262e, 0.8]); const mt = (o as THREE.Mesh).material as THREE.MeshStandardMaterial; mt.color.setHex(col); mt.roughness = rough; }
    if (o.userData.edge) ((o as THREE.LineSegments).material as THREE.LineBasicMaterial).color.setHex(light ? EDGE_L : EDGE_D);
  });
}

const loader = new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath({ js: dracoJs, wasm: dracoWasm }));
const once = new Map<string, Promise<THREE.Group | null>>();
/** 받은 모형은 한 번만 받아 같이 쓴다. 못 받으면 기억에서 지워 다음 부름(다시 그림 · 다시 불러오기)이 새로 받는다 */
const glb = (url: string) => {
  const existing = once.get(url);
  if (existing) return existing;
  const requested = new Promise<THREE.Group | null>((resolve) =>
    loader.load(url, (g) => resolve(g.scene), undefined, () => resolve(null)),
  ).catch(() => null).then((scene) => {
    if (!scene) once.delete(url);
    return scene;
  });
  once.set(url, requested);
  return requested;
};
let walkP: Promise<Walk | null> | null = null;
export const loadWalk = () => (walkP ??= fetch(WALK_JSON).then((r) => (r.ok ? r.json() : null)).catch(() => null));
/** 로봇 보기마다 별도 자세를 쓰므로 호출한 쪽에서 장면을 복제한다. */
export const loadGo2Scene = () => glb(GO2_GLB);

/** 질감판 재질: 질감은 그대로 두고 색만 곱해 판을 맞춘다(재질을 새로 끼우면 질감이 사라짐). 금지 구역은 v1 과 같은 빨강 반투명 */
export function dressTex<T extends THREE.Object3D>(site: T): T {
  site.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const name = (m.material as THREE.Material)?.name || m.name;
    if (name.startsWith('nogo')) {
      m.material = new THREE.MeshBasicMaterial({ color: 0xff4d4f, transparent: true, opacity: name === 'nogo_floor' ? 0.07 : 0.16, side: THREE.DoubleSide, depthWrite: false });
      return;
    }
    const mt = (m.material as THREE.MeshStandardMaterial).clone(); m.material = mt; mt.color.setHex(TEX_TONE.dark);
    if (mt.map) mt.map.anisotropy = 8;
    m.userData.tex = true; m.userData.kind = name;
  });
  site.userData.light = false; site.userData.tex = true;
  return site;
}

/** 현장 모형이 처음 준비된 때(받기 · Draco 풀기 · 재질 맞춤 끝) = performance 표시 fh-site-ready. 첫 그림 시간 재기용 */
const markReady = <T,>(g: T) => { if (typeof performance !== 'undefined' && !performance.getEntriesByName('fh-site-ready').length) performance.mark('fh-site-ready'); return g; };
/** 현장 모형: 질감판(SITE_TEX_GLB)을 먼저, 없으면 시안 dress(어두운 회청 재질 · 가는 테두리 선). 둘 다 못 받으면 null */
export function loadSite(): Promise<THREE.Group | null> {
  return glb(SITE_TEX_GLB).then((tex) => (tex ? markReady(dressTex(tex.clone(true))) : glb(SITE_GLB).then((src) => {
    if (!src) return null;
    const site = src.clone(true);
    site.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const name = ((m.material as THREE.Material)?.name || m.name).replace(/^fk_/, '');
      if (name.startsWith('nogo')) {
        m.material = new THREE.MeshBasicMaterial({ color: 0xff4d4f, transparent: true, opacity: name === 'nogo_floor' ? 0.07 : 0.16, side: THREE.DoubleSide, depthWrite: false });
        return;
      }
      const [col, rough] = MAT[name] || [0x1f262e, 0.8];
      m.material = new THREE.MeshStandardMaterial({ color: col, roughness: rough, metalness: 0.15 }); m.userData.kind = name;
      if (EDGE[name]) { const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 32), new THREE.LineBasicMaterial({ color: EDGE_D, transparent: true, opacity: EDGE[name] })); e.userData.edge = true; m.add(e); }
    });
    site.userData.light = false;
    return site;
  })));
}

/** 판 모형(지형 코스 등 · 공장 질감판이 아닌 판) 재질을 공장 현장과 같은 판 색으로(팀장 22:27 「지도 안쪽 우리 톤」 · 12/04 흰 회색 바닥 지적).
 *  바닥 · 길 · 턱은 공장 길 · 포장 · 벽 색, 나머지(계단 · 경사 · 상자 · 들보 …)는 설비 색 + 가는 테두리 선(계단 단이 읽히게). 판에 맞춤은 toneSite */
const MODEL_KIND: Record<string, string> = { tc_floor: 'road', tc_lane: 'pave', tc_spawn: 'dikefloor', tc_curb: 'wall' };
/** 테두리 선을 그리는 판 모형 면의 삼각형 수 상한. 장애물 경기장 높이장 판처럼 촘촘한 면은 EdgesGeometry 가 화면 스레드를
 *  18 s 붙잡아 다른 탭(임무 첫 로딩 10~23 s)까지 막았다(TABFIX-1132 · 12/06 프로파일). 그런 면은 선 없이 판 색만 */
export const EDGE_MAX_TRIS = 20_000;
const triangles = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.attributes.position?.count ?? 0) / 3;
export function dressModel<T extends THREE.Object3D>(root: T): T {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || o.userData.edge) return;
    const kind = MODEL_KIND[(m.material as THREE.Material)?.name] ?? 'equip';
    m.material = new THREE.MeshStandardMaterial({ color: MAT[kind][0], roughness: MAT[kind][1], metalness: 0.15, side: (m.material as THREE.Material).side });
    m.userData.kind = kind;
    if (kind === 'equip' && triangles(m.geometry) <= EDGE_MAX_TRIS) { const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 32), new THREE.LineBasicMaterial({ color: EDGE_D, transparent: true, opacity: 0.35 })); e.userData.edge = true; e.raycast = () => {}; m.add(e); }
  });
  root.userData.light = false;
  return root;
}

export type Body = { root: THREE.Object3D; joints: Record<string, { o: THREE.Object3D; r0: THREE.Euler }>; top: number };
/** Go2 모형 하나(시안 go2view: 길이 0.62 m 로 맞춰 바닥에 세움 · 정면 +z). scale = 현장 표시 배율(site3d S) */
export function loadGo2(scale = 1): Promise<Body | null> {
  return loadGo2Scene().then((src) => {
    if (!src) return null;
    const root = src.clone(true);
    let box = new THREE.Box3().setFromObject(root); const sz = box.getSize(new THREE.Vector3());
    root.scale.multiplyScalar((0.62 / Math.max(sz.x, sz.z)) * scale);
    box = new THREE.Box3().setFromObject(root); const c = box.getCenter(new THREE.Vector3());
    root.position.x -= c.x; root.position.z -= c.z; root.position.y -= box.min.y;
    const joints: Body['joints'] = {};
    root.traverse((o) => {
      if (/^(FL|FR|RL|RR)_(hip|thigh|calf)$/.test(o.name)) joints[o.name] = { o, r0: o.rotation.clone() };
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        if (m.geometry && !m.geometry.attributes.normal) m.geometry.computeVertexNormals();
        m.material = (m.material as THREE.MeshStandardMaterial).clone(); m.userData.c0 = (m.material as THREE.MeshStandardMaterial).color.clone();
      }
    });
    return { root, joints, top: box.max.y - box.min.y };
  });
}

/** 걷기 기록 t 초 자리의 관절(시안 go2view WALK 그대로) */
export function applyWalk(b: Body, w: Walk, t: number) {
  const n = w.frames.length, f = (t / w.dt) % n, i0 = Math.floor(f), i1 = (i0 + 1) % n, a = f - i0;
  LEGS.forEach((L, li) => { for (const [ji, part, ax] of [[0, 'hip', 'z'], [1, 'thigh', 'x'], [2, 'calf', 'x']] as const) {
    const j = b.joints[`${L}_${part}`]; if (!j) continue; j.o.rotation.copy(j.r0); j.o.rotation[ax] += w.frames[i0][ji * 4 + li] * (1 - a) + w.frames[i1][ji * 4 + li] * a; } });
}
/** 서 있는 기본 자세로 */
export function applyRest(b: Body) { for (const j of Object.values(b.joints)) j.o.rotation.copy(j.r0); }
/** 엎드림(시안 pose 'down': thigh +0.8 · calf -1.6) */
export function applyDown(b: Body) {
  applyRest(b);
  for (const L of LEGS) { const th = b.joints[`${L}_thigh`], ca = b.joints[`${L}_calf`]; if (th) th.o.rotation.x += 0.8; if (ca) ca.o.rotation.x += -1.6; }
}

export function ringLine(p: THREE.Vector3, rad: number, col: number, op: number) {
  const pts = Array.from({ length: 97 }, (_, i) => new THREE.Vector3(p.x + Math.cos((i / 96) * Math.PI * 2) * rad, p.y, p.z + Math.sin((i / 96) * Math.PI * 2) * rad));
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: op }));
}

// 지도 탭 실내 3D (W3 · MAP3D 11-28): 층 지도판에 3D 모형(MapVersion.model_sha256)이 있으면 «3D» 로 그 층 GLB 를 돌려 본다.
// 좌표 = 지도 world 좌표(m, x 동 · y 북 · z 위). GLB 는 glTF 규약(+Y 위)이라 (x, y, z)gltf → (x, −z, y) 로 한 번 바꾼다.
// 로봇 자리(실시간 위치, 2D 와 같은 값 · 같은 색 규칙)와 점검 지점(지도 요소 waypoints)을 같은 좌표로 얹는다. 3D 파일엔 조명이 없어 환경광 + 위 방향광.
import { clayBox, dropSimBoxes, simBoxes, withDraco } from '../clay3d';
import { mapLook } from '../maplook';
import { lightNow, SITE_TEX_GLB } from '../proto/site';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { sceneOrbit } from '../orbit3';
import { FULL_EL, SITE_FOV, SiteHome, fullShot } from '../proto/u5map';
import type { Location, MapSimObject, MapVersion } from '../../../contracts/ts';
import { ApiFail, api, authMark, onAuthEnd } from '../api';
import { rt, useRt } from '../rt';
import { robotStatus, type Robot, type Tone } from '../fake';
import { useTheme } from '../theme';
import { fieldScan, perspFov, renderOf, renderRoot, renderUrl, type PerspCam } from './u7/renders';
import './voxel3d.css';

/** 판의 3D 모형 sha(계약 MapVersion.model_sha256). null = 모형 없음 · 거절됨 → 2D 만.
 *  서버 모형이 없는 판(시뮬 월드 판: 경기장 · 공동구 · 해외 · 큰 공장 2 층 · 지붕)은 렌더 목록 그 판 줄의 glb(같은 세계 m 의 현장 모형) = `render:<파일>` */
export const BORROWED = 'render:';
export const modelOf = (v?: MapVersion | null) => { const glb = renderOf(v)?.glb; return v?.model_sha256 || (glb ? BORROWED + glb : null); };   // 편집 저장 판 = 부모 판 줄의 glb(renderOf)

type P3 = [number, number, number];
/** glTF(+Y 위) → 지도 world(z 위) */
export const gltfToWorld = ([x, y, z]: P3): P3 => [x, -z + 0, y];
/** 지도 world → glTF */
export const worldToGltf = ([x, y, z]: P3): P3 => [x, z, -y + 0];

/** 모형 무리 · 바닥 높이: 시뮬 사진 렌더도 같이 쓰므로 React 없는 u4/simcam-scene.ts 한 곳 */
import { floorZ, worldGroup } from './u4/simcam-scene';
export { floorZ, worldGroup };

/** 받은 모형 바이트: 같은 로그인 세션(authMark) · 판 · sha 마다 한 번, 최근 KEEP 개만. 세션이 바뀌면(로그아웃 · 만료 · 다른 계정) 다 버리고 서버에 다시 묻는다.
 *  받기 성공만 기억한다(실패 · 거둠은 다음에 다시 받음) */
const KEEP = 3, models = new Map<string, ArrayBuffer>(), going = new Map<string, Promise<ArrayBuffer>>();
export const resetModels = () => { models.clear(); going.clear(); };
onAuthEnd(resetModels);
export async function modelBytes(id: string, sha: string, cancel?: AbortSignal) {
  const mark = authMark() ?? '', k = `${mark}\n${id}\n${sha}`;
  for (const x of [...models.keys()]) if (!x.startsWith(`${mark}\n`)) models.delete(x);
  const hit = models.get(k);
  if (hit) { models.delete(k); models.set(k, hit); return hit; }   // 최근 쓴 것을 뒤로
  // 받는 중인 같은 모형(미리 보기 · 층 썸네일이 함께 열림)은 한 번만 받는다. 먼저 부른 쪽이 거두면(Abort) 기다리던 쪽이 다시 받음
  const run = going.get(k);
  if (run) { try { return await run; } catch (e) { if (cancel?.aborted || (e as Error)?.name !== 'AbortError') throw e; return modelBytes(id, sha, cancel); } }
  const p = sha.startsWith(BORROWED)   // 렌더 목록 모형(정적 파일 · 로그인 없음)
    ? fetch(renderUrl(sha.slice(BORROWED.length)), { signal: cancel }).then((r) => { if (!r.ok) throw new ApiFail(r.status, 'MODEL', '3D 모형을 받지 못했습니다'); return r.arrayBuffer(); })
    : api.model(id, cancel);
  going.set(k, p);
  let buf: ArrayBuffer;
  try { buf = await p; } finally { if (going.get(k) === p) going.delete(k); }
  if ((authMark() ?? '') !== mark) return buf;   // 받는 사이 세션이 바뀜. 기억하지 않음
  models.set(k, buf);
  while (models.size > KEEP) models.delete(models.keys().next().value!);
  return buf;
}

export async function decodeMapModel(buf: ArrayBuffer) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  return (await withDraco(new GLTFLoader()).parseAsync(buf, '')).scene;
}

/** 데모 공장 1층의 표시 모형은 관제와 같은 질감판. 받을 수 없으면 등록 판을 쓴다. */
export async function readFactoryModel(signal: AbortSignal) {
  try {
    const response = await fetch(SITE_TEX_GLB, { signal });
    return response.ok ? await decodeMapModel(await response.arrayBuffer()) : null;
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

/** 렌더 목록(/map-renders/index.json)의 그 판 "glb" 컬러 모형(2 층 · 지붕처럼 서버 판은 점토인 층 · 팀장 12/04 18:2x). 없음 · 못 받음 = null(점토 그대로) */
export async function colorModel(v: Pick<MapVersion, 'id' | 'copied_from_id' | 'base_version_id'>, signal: AbortSignal): Promise<THREE.Group | null> {
  const root = await renderRoot(v), f = root ? renderOf({ ...v, id: root })?.glb : undefined;   // 편집 저장 · 되돌리기 판 = 렌더가 있는 앞 판의 glb(Codex 12/07 00:48 L2 v6)
  if (typeof f !== 'string' || !f) return null;
  try { const r = await fetch(renderUrl(f), { signal }); return r.ok ? await decodeMapModel(await r.arrayBuffer()) : null; }
  catch (e) { if (signal.aborted) throw e; return null; }
}

/** 각 화면에서 직접 읽은 3D 자산을 거둔다. */
export function disposeMapScene(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    for (const mt of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) {
      Object.values(mt).forEach((t) => { if (t?.isTexture) t.dispose(); }); mt.dispose();
    }
  });
}

/** 로봇 표식 자리(world): 바닥 위 (x, y), 방향 선 끝 = yaw 쪽 1 m(2D 지도의 방향 선과 같은 뜻). yaw 없으면 선 없음 */
export function robotMark(l: { x: number; y: number; yaw?: number | null }, floorZ: number): { at: P3; tip: P3 | null } {
  return { at: [l.x, l.y, floorZ], tip: l.yaw == null ? null : [l.x + Math.cos(l.yaw), l.y + Math.sin(l.yaw), floorZ] };
}

/** 3D 카메라 먼 평면: 적어도 500 m, 바라볼 점까지 거리 + 모형 둘레 대각선(가장 먼 모서리까지)보다 길게 */
export const farFor = (dist: number, diag: number) => Math.max(500, (dist + diag) * 1.2);

/** 이 판 위에 좌표가 있는 로봇만(다른 판 · 좌표 없음은 빠짐) */
export function onBoard<R>(robots: R[], vid: string, where: (x: R) => Partial<Pick<Location, 'map_version_id' | 'x' | 'y' | 'yaw'>> | null | undefined) {
  return robots.flatMap((x) => { const l = where(x); return l && l.map_version_id === vid && l.x != null && l.y != null ? [{ x, l: { x: l.x, y: l.y, yaw: l.yaw } }] : []; });
}

/** 2D 지도의 로봇 점과 같은 색 규칙(연결 끊김 = 흐림, 그 밖 = 상태 색) */
const TONE_VAR: Record<Tone, string> = { ok: '--accent', warn: '--warn', bad: '--bad', off: '--muted' };
export const whereOf = (x: Robot) => (x.unknown === 'summary' ? null : rt.get(x.id).state?.location ?? x.location ?? null);

type Rig = { pane?: boolean; draw: () => void; marks: THREE.Group; z: number; view: (top: boolean) => void; home: () => void; dispose: () => void; look?: (light: boolean) => void; form?: (mesh: boolean) => void };

/** 서버 다듬기 판의 glb = 점(slam_points) + 메시(slam_mesh) 두 덩이(slam_worker glb_points · 12/05). 메시가 있으면 처음은 메시, 칩으로 점과 바꿈 */
export function slamForms(root: THREE.Object3D) {
  const points = root.getObjectByName('slam_points') ?? null, mesh = root.getObjectByName('slam_mesh') ?? null;
  return points && mesh ? { points, mesh } : null;
}

/** 지도 탭 3D 첫 시점 = 관제 지도 보기 「전체 보기」 와 같은 시점(팀장 12/03 22:30 256): 정북 위 · 높이각 FULL_EL · 칸 꽉(fullShot 셈 그대로).
 *  box = 모형 둘레(world z 위 · x 동 · y 북) · floor = 바닥 높이. fullShot 은 y 위 · z 남 좌표라 (x, y) → (x, −y) 로 넘기고 돌려받는다 */
export function northShot(box: THREE.Box3, floor: number, aspect: number) {
  const s = fullShot(aspect, FULL_EL, undefined, { x0: box.min.x, z0: -box.max.y, W: box.max.x - box.min.x, H: box.max.y - box.min.y, h: Math.max(box.max.z - floor, 1) });
  const target = new THREE.Vector3(s.tgt.x, -s.tgt.z, floor);
  return { target, position: target.clone().add(new THREE.Vector3(0, -Math.cos(s.el) * s.d, Math.sin(s.el) * s.d)) };
}

/** 지도 탭 큰 칸(미리 보기) 첫 시점: 팀장이 고른 지도 열기 3D 보기 그림(12/04 05:06 z01)과 같은 결.
 *  높이각 FULL_EL · 화각 SITE_FOV 는 northShot 과 같고, 방위는 z01 처럼 남서에서 북동을 봄(PV_AZ · 가까운 왼쪽 아래 모서리가 크게).
 *  판 여덟 모서리를 화면 좌표로 재서 좌우 ±PV_X 안 · 위 ≤ PV_TOP · 아래 ≥ PV_BOT(아래 제목 줄 위)에 드는 가장 가까운 거리(mai 12/05 16:50 · 16:55) */
export const PV_AZ = 16;
const MAZE_PV = { az: 270, near: 0.95, fwd: 0.9 };   // 미로 세 층: 팀장 12/08 05:53 공개 앱 그림 img5 구도(로컬 재현 촬영으로 맞춘 값 · owner-0553/app-persp)
/** 판마다 정한 미리 보기 방위(팀장이 그림으로 고른 것만 · 나머지는 PV_AZ 그대로) */
export const PV_AZ_OF: Record<string, { az: number; near: number; fwd: number; el?: number }> = {
  '30c833db-a918-4936-a9a0-39f059fbfeae': { az: 40, near: 0.74, fwd: 2.5 },   // 조선대 6 층: 오른쪽 위로 뻗는 긴 복도를 비스듬히 내려다봄 · 칸을 거의 꽉 채움(팀장 12/07 00:51 그림 362)
  // 테스트 미로 세 층(같은 L2 틀 · 같은 판): 판 동쪽(+x)에서 서쪽을 봄 · 횡단보도가 오른쪽(팀장 12/08 05:53 공개 앱 그림 img4 · img5 「지도 퍼스펙 이렇게」)
  '4434ba65-2a07-4ec9-b5ca-33fe06755c08': MAZE_PV,   // Go2 X-L2 v5 (미로 · L2 기준 틀)
  '2987c054-7286-41ec-a863-35bf2558d9f8': MAZE_PV,   // Go2 EDU 조선대-L1 v3 (L2 틀 맞춤)
  '1c897c19-ff23-47ba-8ae1-96cb8d391329': MAZE_PV,   // Go2 EDU 조선대-HESAI v2 (L2 틀 맞춤)
};
const MAZE_IDS = new Set(['4434ba65-2a07-4ec9-b5ca-33fe06755c08', '2987c054-7286-41ec-a863-35bf2558d9f8', '1c897c19-ff23-47ba-8ae1-96cb8d391329']);
/** 판의 미리 보기 방위 줄: 그 판 자신. 편집 · 되돌리기로 이어진 앞 판(copied_from_id · base_version_id)의 줄은 미로 세 층일 때만 이어 씀.
 *  다른 지도(조선대 6 층 포함)의 편집 판은 지금처럼 기본(PV_AZ) · 팀장 말 없이 구도를 바꾸지 않음(Codex 06:27 막음) */
export const pvKey = (v: { id: string; copied_from_id?: string | null; base_version_id?: string | null }) =>
  PV_AZ_OF[v.id] ? v.id : [v.copied_from_id, v.base_version_id].find((k): k is string => !!k && MAZE_IDS.has(k)) ?? v.id;
/** previewShot + 판별 방위 · 가까이(near = 거리 배율) · fwd = 보는 방향(땅 위)으로 카메라 · 바라보는 점을 함께 옮김(m · 그림이 아래로) */
export function pvShot(id: string, box: THREE.Box3, floor: number, aspect: number) {
  const o = PV_AZ_OF[id], s = previewShot(box, floor, aspect, o?.az, o?.el);
  if (o) {
    s.position.sub(s.target).multiplyScalar(o.near).add(s.target);
    const f = new THREE.Vector3(s.target.x - s.position.x, s.target.y - s.position.y, 0).normalize().multiplyScalar(o.fwd);
    s.position.add(f); s.target.add(f);
  }
  return s;
}
const PV_TOP = 0.84, PV_X = 0.97, PV_BOT = -0.56;
export function previewShot(box: THREE.Box3, floor: number, aspect: number, azDeg = PV_AZ, elDeg = FULL_EL) {
  const el = (elDeg * Math.PI) / 180, az = (azDeg * Math.PI) / 180, cam = new THREE.PerspectiveCamera(SITE_FOV, aspect, 0.1, 1e6), p = new THREE.Vector3();
  cam.up.set(0, 0, 1);
  const c = box.getCenter(new THREE.Vector3()), fx = Math.sin(az), fy = Math.cos(az), pts: THREE.Vector3[] = [];   // (fx, fy) = 보는 방향(땅 위)
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) pts.push(new THREE.Vector3(x, y, z));
  const target = new THREE.Vector3();
  const put = (d: number, t: number) => { target.set(c.x + fx * t, c.y + fy * t, floor); cam.position.set(target.x - fx * Math.cos(el) * d, target.y - fy * Math.cos(el) * d, floor + Math.sin(el) * d); cam.lookAt(target); cam.updateMatrixWorld(); };
  const span = (d: number, t: number) => { put(d, t); let top = -Infinity, bot = Infinity, xs = 0; for (const q of pts) { p.copy(q).project(cam); top = Math.max(top, p.y); bot = Math.min(bot, p.y); xs = Math.max(xs, Math.abs(p.x)); } return { top, bot, xs }; };
  const R = Math.hypot(box.max.x - box.min.x, box.max.y - box.min.y), mid = (PV_TOP + PV_BOT) / 2;
  const aim = (d: number) => { let lo = -2 * R, hi = 2 * R; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; const s = span(d, m); if ((s.top + s.bot) / 2 > mid) lo = m; else hi = m; } return (lo + hi) / 2; };
  const ok = (d: number) => { const s = span(d, aim(d)); return s.xs <= PV_X && s.top <= PV_TOP && s.bot >= PV_BOT; };
  let lo = 1, hi = 1e5; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
  put(hi, aim(hi));
  return { target: target.clone(), position: cam.position.clone() };
}

/** 지도 열기 3D 보기 첫 시점도 지도 탭 오른쪽 칸(미리 보기 pvShot)과 같게 둘 판: 실측 판 + 렌더 목록 컬러 glb(테스트 현장 미로 층 · 오른쪽 칸 = 그 glb 의 Map3D 미리 보기).
 *  정북 시점(northShot)에서는 비스듬한 미로 판들이 톱니처럼 끊겨 보여 오른쪽 칸과 다른 지형으로 보였다(팀장 12/07 04:26 「각 층 3D 지형이 오른쪽 퍼스펙 뷰와 같아야」).
 *  persp 카메라 판(shot) · 위에서 보기(top) · 미리 보기(still) 자신은 그대로 */
export const paneView = (v: MapVersion, o: { still?: boolean; shot?: PerspCam; top?: boolean }) => !o.still && !o.shot && !o.top && fieldScan(v) && !!renderOf(v)?.glb;

/** persp 그림 바탕 회색(렌더 하늘 · 모서리 픽셀 #BCBEC0) */
export const PERSP_BG = new THREE.Color('#BCBEC0');

/** missing(까닭) = 404: 모형 없음 · 판 없음. 부르는 쪽이 2D 로 돌아가 그 까닭을 한 줄로.
 *  still = 미리 보기(시안 u7_1): 시점 단추 · 범례 없음(기본 = 있음) */
export function Map3D({ v, robots, missing, still, factory = false, top = false, bright = false, objects, shot, grab }: { v: MapVersion; robots: Robot[]; missing: (why: string) => void; still?: boolean; factory?: boolean;
  /** 첫 시점 = persp 그림을 찍은 카메라 그대로(지도 탭 큰 칸 · 팀장 12/06 05:15 「구도 니맘대로 바꾸지 말 것」) · grab = 끌기 · 휠로 3D 손이 처음 닿을 때 */ shot?: PerspCam; grab?: () => void;
  /** 시뮬 물체(23 · 기본 = 판 features.objects). 지도 편집 3D 칸은 저장 전 고친 값을 넘긴다 */ objects?: MapSimObject[] | null; /** 처음 시점 = 위에서 내려다봄(새 임무 지도 카드 · 팀장 12/02 「3D Top 뷰」) */ top?: boolean;
  /** 테마와 상관없이 밝은 판 빛(새 임무 지도 카드 · 팀장 「컬러풀하던 탑뷰」 · 승인 u6_5 밝은 톤) */ bright?: boolean }) {
  const host = useRef<HTMLDivElement>(null), rig = useRef<Rig | null>(null);
  const [at, setAt] = useState<'wait' | 'ok' | 'bad' | 'nogl'>('wait'), [n, setN] = useState(0), [why, setWhy] = useState('');
  const [forms, setForms] = useState(false), [meshOn, setMeshOn] = useState(true);
  const [, light] = useTheme();
  useRt();
  const sha = modelOf(v)!;
  const css = () => getComputedStyle(host.current ?? document.documentElement);
  const color = (k: string, fb: string) => new THREE.Color(css().getPropertyValue(k).trim() || fb);

  useEffect(() => {
    let live = true, rig0: Rig | null = null;
    const stop = new AbortController();
    setAt('wait'); setWhy(''); setForms(false); setMeshOn(true);
    (async () => {
      let root: THREE.Group;
      try {
        // 컬러 모형: 큰 공장 1 층 = 관제 질감판 · 다른 층은 렌더 목록의 glb(임무 탭 3D 와 같은 것). 없으면 등록 판(점토)
        root = (factory ? await readFactoryModel(stop.signal) : await colorModel(v, stop.signal))
          ?? await decodeMapModel(await modelBytes(v.id, sha, stop.signal));
      } catch (e) {
        if (!live) return;
        const f = e instanceof ApiFail ? e : null;
        if (f?.code === 'CANCELED') return;
        if (f?.status === 404) return missing(f.message);
        setWhy(f?.message ?? ''); setAt('bad'); return;   // 401 은 call 이 로그인 정리까지
      }
      const pane = paneView(v, { still, shot, top });   // 오른쪽 칸과 같은 첫 시점 · 같은 판 빛(렌더 목록은 colorModel 이 받은 뒤라 여기서 잼)
      // 읽기 → 그리기. 어디서 예외가 나도 만든 것을 거두고 실패 문구(«불러오는 중» 에 멈추지 않음)
      let renderer: THREE.WebGLRenderer | null = null, canvas: HTMLCanvasElement | null = null;
      const drop = () => { if (renderer) { renderer.dispose(); renderer.forceContextLoss(); } canvas?.remove(); };
      try {
        if (!live) { disposeMapScene(root); return; }
        try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { disposeMapScene(root); setAt('nogl'); return; }
        const el = host.current!; canvas = renderer.domElement;
        const gl = renderer;
        gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
        gl.outputColorSpace = THREE.SRGBColorSpace;
        el.prepend(canvas);
        const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(SITE_FOV, 1, 0.1, 500);
        cam.up.set(0, 0, 1);
        const z = floorZ(root, v);   // 무리에 넣기 전(glTF 좌표의 y = world z)
        const model = worldGroup(); model.add(root); scene.add(model);
        const look = mapLook(gl, scene, root, model, z, v);   // 보기 칸도 미리 보기와 같은 컬러 결(팀장 12/03 22:30 「컬러 3D」 · 회색 점토 빛 뺌)
        const box = clayBox(model), c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
        const marks = new THREE.Group(); scene.add(marks);
        const orbit = sceneOrbit(cam, canvas, 2, Math.max(size.x, size.y, size.z) * 3);   // 앱 3D 조작 한 곳(orbit3 · 같은 끌기 · 휠 · 팀장 12/03 21:19)
        orbit.enableDamping = false; orbit.maxPolarAngle = Math.PI / 2 - 0.05;   // 그리기는 움직일 때만(change) · 바닥 아래로 못 감
        orbit.listenToKeyEvents(el);   // 칸에 초점이 있으면 화살표로 옮기기
        // 지도 열기 3D 보기(bright · still 아님) 점토 판 바탕도 밝게(팀장 12/06 05:29 「이 뷰로 냅둬 톤만 바꿔」)
        const draw = () => { if (shot) scene.background = PERSP_BG; else if (!look.textured) scene.background = !look.field && (bright || still && !top) ? PERSP_BG : color('--bg', '#0B0E11'); gl.render(scene, cam); };   // 실측 점토 판(look.field) = 어두운 바탕(팀장 12/07 01:12) · persp 칸 = 그림 바탕 회색 그대로 · 미리 보기(still · top 아님)도 밝은 바탕(실측 · 점토 판 · 팀장 12/06 05:59)
        const aim = () => { if (shot) { cam.fov = perspFov(shot, cam.aspect); cam.updateProjectionMatrix(); } };
        const view = (top: boolean) => {
          const d = Math.max(size.x, size.y, 6);
          if (shot && !top) {   // persp 그림 카메라 그대로(자리 · 바라보는 점 · 화각) → 그림과 판 모서리가 겹침
            cam.position.set(...shot.pos); orbit.target.set(...shot.at); aim();
            const far = farFor(cam.position.distanceTo(orbit.target), Math.hypot(size.x, size.y)); cam.far = far; cam.near = Math.max(0.1, far / 20000); cam.updateProjectionMatrix();
            orbit.update(); draw(); return;
          }
          // 미리 보기(still)도 지도 열기 3D 보기와 같은 첫 시점(팀장 12/04 05:06 정한 각도 · 12/05 16:30 「처음에 두고 3D 로 볼 수 있게」)
          const north = !top ? (still || pane ? pvShot(pvKey(v), box, z, cam.aspect) : northShot(box, z, cam.aspect)) : null;
          if (top) cam.position.set(c.x, c.y - 0.01, z + d * 1.1);
          else cam.position.copy(north!.position);
          if (north) orbit.target.copy(north.target);
          else orbit.target.set(c.x, c.y, z);
          // 먼 평면: 큰 판(52 만 m² · 160 만 m²)은 카메라가 500 m 보다 멀어 모형 먼 쪽이 가로로 잘렸음 → 카메라 거리 + 모형 대각선까지
          const far = farFor(cam.position.distanceTo(orbit.target), Math.hypot(size.x, size.y)); cam.far = far; cam.near = Math.max(0.1, far / 20000); cam.updateProjectionMatrix();
          orbit.update(); draw();
        };
        /** 「전체 보기」: 지금 자리에서 첫 시점으로 날아감(관제 지도 보기와 같은 약 1 s · 움직임 줄이기면 바로 · 컷 금지) */
        let fly = 0;
        const home = () => {
          cancelAnimationFrame(fly);
          const goal = shot ? { position: new THREE.Vector3(...shot.pos), target: new THREE.Vector3(...shot.at) } : (still || pane ? pvShot(pvKey(v), box, z, cam.aspect) : northShot(box, z, cam.aspect)), p0 = cam.position.clone(), t0 = orbit.target.clone(), t1 = performance.now();
          const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
          const step = () => {
            const k = calm ? 1 : Math.min(1, (performance.now() - t1) / 1000), e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
            cam.position.lerpVectors(p0, goal.position, e); orbit.target.lerpVectors(t0, goal.target, e); orbit.update();
            if (k < 1) fly = requestAnimationFrame(step);
          };
          step();
        };
        orbit.addEventListener('start', () => { cancelAnimationFrame(fly); grab?.(); });   // 끌거나 휠 = 그 자리에서 멈추고 손을 넘김
        orbit.addEventListener('change', () => { const f = farFor(cam.position.distanceTo(orbit.target), Math.hypot(size.x, size.y)); if (Math.abs(f - cam.far) > 1) { cam.far = f; cam.near = Math.max(0.1, f / 20000); cam.updateProjectionMatrix(); } draw(); });
        let first = !top;   // 첫 크기를 안 뒤 그 가로세로비로 첫 시점을 다시 잼(칸 꽉)
        const fit = () => {
          const w = el.clientWidth, h = el.clientHeight; if (!w || !h) return;
          gl.setSize(w, h);
          cam.aspect = w / h; cam.updateProjectionMatrix(); aim();
          if (first) { first = false; view(false); }
          draw();
        };
        const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
        ro?.observe(el);
        const both = slamForms(root);
        const form = both ? (mesh: boolean) => { both.mesh.visible = mesh; both.points.visible = !mesh; draw(); } : undefined;
        form?.(true);
        rig0 = { pane, draw, marks, z, view, home, look: look.apply, form, dispose: () => {
          cancelAnimationFrame(fly); ro?.disconnect(); orbit.stopListenToKeyEvents(); orbit.dispose();
          disposeMapScene(scene);
          drop();
        } };
        rig.current = rig0;
        look.apply(bright || (still && !top) || pane || lightNow()); view(top);   // 미리 보기 = 테마와 상관없이 밝은 판(persp 그림과 같은 톤 · 팀장 12/06 05:15 「왜 어두운 버전」)
        fit(); setForms(!!both); setAt('ok');
      } catch {
        if (rig0) rig0.dispose(); else drop();
        rig.current = null;
        if (live) { setWhy(''); setAt('bad'); }
      }
    })();
    return () => { live = false; stop.abort(); rig.current?.dispose(); rig.current = null; };
  }, [v.id, sha, n, still, factory, top]);   // eslint-disable-line react-hooks/exhaustive-deps

  // 얹기: 점검 지점(작은 기둥) · 로봇(둥근 표식, 2D 점과 같은 색). 위치가 바뀌거나 테마가 바뀌면 다시
  const here = onBoard(robots, v.id, whereOf);
  const key = here.map(({ x, l }) => `${x.id}:${l.x.toFixed(2)},${l.y.toFixed(2)},${l.yaw?.toFixed(2)}:${x.online ? robotStatus(x).tone : 'off'}`).join('|');
  const objs = objects !== undefined ? objects ?? [] : v.features.objects ?? [], objKey = JSON.stringify(objs);
  useEffect(() => {
    const r = rig.current; if (!r || at !== 'ok') return;
    r.look?.(bright || (still && !top) || r.pane || lightNow());   // 미리 보기 판 빛(밝음 · 어둠)
    r.marks.children.slice().forEach((o) => { if (o.name === 'sim-objects') return dropSimBoxes(o); r.marks.remove(o); const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material)?.dispose(); });
    if (objs.length) r.marks.add(simBoxes(objs, r.z, color('--accent', '#38C6D9')));   // 시뮬 물체 = 2D 와 같은 점선 상자(23)
    const wp = color('--warn', '#E0A23A');
    for (const w of still ? [] : v.features.waypoints) {   // 미리 보기(시안 u7_1)는 점검 지점 기둥 없음
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.2, 16), new THREE.MeshBasicMaterial({ color: wp }));
      m.rotation.x = Math.PI / 2; m.position.set(w.x, w.y, r.z + 0.6); m.userData.waypoint = w.name; r.marks.add(m);
    }
    for (const { x, l } of here) {
      const tone: Tone = x.online ? robotStatus(x).tone : 'off', m = robotMark(l, r.z), tc = color(TONE_VAR[tone], '#3BB7A0');
      if (m.tip) {   // 방향 선(2D 지도의 짧은 선과 같은 뜻)
        const a = new THREE.Vector3(...m.at), b = new THREE.Vector3(...m.tip), len = a.distanceTo(b);
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, len, 10), new THREE.MeshBasicMaterial({ color: tc, depthTest: false }));
        arm.position.copy(a.clone().add(b).multiplyScalar(0.5)).setZ(r.z + 0.55); arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
        arm.renderOrder = 2; r.marks.add(arm);
      }
      // 로봇은 선반·배관에 가려도 보이게(깊이 시험 끔 · 나중에 그림)
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.55, 24, 16), new THREE.MeshBasicMaterial({ color: tc, depthTest: false }));
      dot.position.set(l.x, l.y, r.z + 0.55); dot.renderOrder = 2; dot.userData.robot = x.id; r.marks.add(dot);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.88, 40), new THREE.MeshBasicMaterial({ color: color('--text', '#E6EBEF'), side: THREE.DoubleSide, depthTest: false }));
      ring.position.set(l.x, l.y, r.z + 0.02); ring.renderOrder = 1; r.marks.add(ring);
    }
    r.draw();
  }, [at, key, light, v.id, objKey]);   // eslint-disable-line react-hooks/exhaustive-deps

  return <div className="vx" data-map3d data-sim-objects={objs.length || undefined} data-floor-z={at === 'ok' && rig.current ? rig.current.z : undefined}>
    <div ref={host} className="vx-3d" tabIndex={0} role="application" aria-label="3D 실내 · 끌어 돌리기, 오른쪽 끌기 이동, 휠 확대, 칸을 누른 뒤 화살표로 옮기기">
      {at === 'ok' && !still && <SiteHome go={() => rig.current?.home()} at={{ right: '20px', top: '20px' }} />}{/* 관제 지도 보기와 같은 칩 · 같은 자리(「위에서 보기 · 비스듬히」 뺌 · 팀장 12/03 22:30) */}
      {at === 'ok' && forms && <span className="g dk ov" style={{ ...(still ? { left: '20px', top: '66px' } : { right: '20px', top: '60px' }), cursor: 'pointer' }} role="button" tabIndex={0} aria-pressed={meshOn} data-map3d-form={meshOn ? 'mesh' : 'points'}
        onClick={() => { rig.current?.form?.(!meshOn); setMeshOn(!meshOn); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); rig.current?.form?.(!meshOn); setMeshOn(!meshOn); } }}>{meshOn ? '점으로 보기' : '메시로 보기'}</span>}{/* 다듬기 판만(점 + 메시) · 전체 보기 칩과 같은 꼴. 3D 보기 = 전체 보기 칩 아래, 미리 보기 = 왼쪽 위 「3D 보기」 이름표(20px · 높이 38px) 바로 아래(겹치면 이름표가 칩을 덮어 누를 수 없었다 · 12/05 22:03 1920 사진 · 9c7cd968e) */}
    </div>
    <div className="vx-over">
      {at === 'wait' && <p className="lv-note" role="status" data-map3d-wait>3D 모형을 불러오는 중…</p>}
      {at === 'nogl' && <p className="lv-note" role="alert" data-map3d-nogl>이 브라우저에서는 3D 화면을 볼 수 없습니다. 2D 로 보세요.</p>}
      {at === 'bad' && <div className="fh-row" data-map3d-bad><p className="fh-msg" role="alert">3D 모형을 불러오지 못했습니다. {why || '파일을 읽지 못했습니다.'} 다시 불러오세요.</p>
        <button type="button" className="btn" onClick={() => setN(n + 1)}>다시 불러오기</button></div>}
    </div>
    {at === 'ok' && !still && <div className="vx-legend" style={{ left: '50%', right: 'auto', transform: 'translateX(-50%)' }} aria-label="3D 범례" data-map3d-legend><b>3D</b><span>로봇 = 둥근 표식(2D 와 같은 색)</span><span>점검 지점 = 기둥</span><span aria-hidden="true">· 끌어서 돌리기 · 휠로 확대</span></div>}
  </div>;
}

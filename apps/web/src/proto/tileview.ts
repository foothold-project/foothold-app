// 관제 타일 3D: 그리개(WebGL 문맥) 하나로 모든 타일 칸을 차례로 그려 칸마다 2D 캔버스에 옮긴다(타일이 22 대여도 문맥 1 개).
// 칸 하나 = 그 로봇 한 대: 서버 위치가 있으면 시안 3D 현장을 그 로봇 자리 · 방향에 두고 뒤 2.0 m(또는 정면) 시점, 없으면 시안 타일 그대로 바닥 점 위의 로봇만.
// 빛 · 바닥 점 · 핀 조명 · 그림자 · 시점 값은 시안 go2view.js 그대로. 걷기는 임무 · 조종 중일 때 시안 걷기 기록(go2_walk.json)을 튼다.
import * as THREE from 'three';
import { STAGE_ANG, STAND, camAngStep, ground, toStage } from '../screens/u4/go2view';
import { tiltOf } from '../go2model';
import { ORBIT0, orbitCam, type Orbit3 } from '../orbit3';
import { PAD_LINE_PX, calmMotion, padFlow, padGroup, padRes } from './padanim';
import { TEX_LOOK, LEGS, lightNow, loadGo2, loadSite, loadWalk, toneSite, type Body, type Walk } from './site';
import { accentOf, dropSimBoxes, simBoxes, tintSimBoxes } from '../clay3d';
import type { MapSimObject } from '../../../contracts/ts';

export type TileLook = {
  /** 현장 모형 없이 점 바닥만(현장 · 판 모형이 없는 판 · 시뮬 창고 등). pose 가 있으면 점 바닥이 로봇 지도 자리에 붙어 우클릭 목표를 발 높이 평면으로 고른다(팀장 12/05 20:56) */ bare?: boolean;
  /** 현장 좌표(site.ts sitePose) · 없으면 현장 없이 */ pose: { x: number; z: number; rot: number } | null;
  /** 틀마다 읽는 외삽 자리(현장 좌표 · 로봇 탭 posetrack · 12/03). 있으면 pose 대신 따라감(pose 가 null 이면 쓰지 않음) */ predict?: () => { x: number; z: number; rot: number } | null;
  /** 정면(뒤집기 · 시뮬) */ front: boolean; /** 정면 거리(m) · 없으면 FRONT_DIST(관제 타일). 로봇 탭 조종 큰 보기는 REAR_DIST(W100 · 로봇 전체가 동작 단추 줄 위) */ frontDist?: number; /** 시뮬 = 파란 테두리 빛 */ cyber: boolean; walk: boolean; down: boolean;
  /** 부위 색(시안 hot: {FL_calf: 'hot'}) */ hot: Record<string, string>;
  /** 조종 전체 뷰에서만 밝은 주변 빛을 몸에 반사한다. */ driveLight?: boolean;
  /** 서버 관절 12 개(go2model JOINTS 순서 · 새 값일 때만). 있으면 걷기 기록 대신 이것 */ q?: number[] | null;
  /** 몸 자세(robot_info.quaternion wxyz · go2model go2Pose). 관절(q)과 함께일 때만 몸을 앞뒤 · 옆으로 기울임(방향 yaw 는 뺌 · 로봇 탭 go2view setTilt 와 같은 규칙) */ tilt?: number[] | null;
  /** 발밑 바닥 윗면 높이(m · 현장 위면 siteFloorY · 없으면 0) */ floor?: number;
  /** 시뮬 영상 칸이 있으면 이것을 먼저 그린다 */ video?: HTMLVideoElement | HTMLCanvasElement | null;
  /** 멈춘 로봇 바닥 표시(시안 u5_1 pad()): 충전 = 초록 고리 두 겹 · 점검 = 회색 네모 두 겹. 점 바닥(임무 밖)일 때만 */ pad?: TilePad;
  /** 숨 쉬듯 몸통이 아주 작게 오르내림: 임무 전 시뮬 로봇만(실기 · 데모는 실제 자세만) */ breathe?: boolean;
  /** 사람이 끌어 옮긴 몫(orbit3 · 로봇 탭 조종 큰 보기 · 팀장 11/30 17:24 10 · W95): 기본 시점(뒤 2 m 따라가기) 위에 얹어 로봇 둘레로 돎 · 따라가면서도 그대로 */ orbit?: Orbit3;
  /** 사람이 돌린 시점을 땅에 붙잡음(mai 18:18 (3) · W98): 참이면 로봇이 돌아도 시점 각도는 그대로(로봇 자리만 따라감) · 거짓이 되는 판에 그동안 쌓인 몫을 bake 로 돌려줌(컷 없이 「뒤 2 m」 로 날아옴) */ hold?: boolean; bake?: (dAz: number) => void;
  /** 날아오기 시작 시각(performance.now): 로봇 앞 카메라 자리에서 이 칸 시점(뒤 2.0 m)까지 FLY_MS 동안 날아온다(컷 금지 · 로봇 탭 조종 큰 보기 · 팀장 11/30 00:53) */ fly?: number;
  /** 조종 전체 화면 Front / Back 전환 시각. 관제 타일은 지정하지 않는다. */ sideAt?: number;
  /** 찍은 목표점 · 받은 경로(지도 좌표 m · W119 목표점 이동). 동작은 옛 앱 · 꼴은 지금 앱 색(초록 #00c389 고리 · 파란 테) */ goal?: TileGoal | null;
  /** 공장 현장 판이 아닌 판의 3D 모형(지형 코스 등 · 팀장 12/04 03:13 「지형 시뮬 로봇은 전체 화면에서도 지형 코스 지도 위」). 있으면 공장 현장 대신 이것을 깐다 */ model?: TileModel | null;
};
/** 판 3D 모형: key 마다 한 번 받음(최근 MODEL_KEEP 개). get = 현장 좌표(sitePose: x 동 · y 위 · z = −지도 y)로 놓인 무리 · 바닥 윗면 y 0 */
export type TileModel = { key: string; get: () => Promise<THREE.Object3D> };
/** 판 모형 기억(PERF-8830-1447 · 12/06): 최근 MODEL_IDLE_MS 안에 그린 모형은 버리지 않는다. 관제 벽에 모형 판(2 층 · 지붕 · 공동구 · 해외 · 무너진 집)이
 *  셋 넘게 올라오면 옛 한도 2 개에서 칸마다 서로 밀어내 배경이 비고(깜빡임) 모형을 다시 받고 다시 풀었다. 그보다 오래 안 그린 것만 MODEL_KEEP 개 넘을 때 버림 */
export const MODEL_KEEP = 2, MODEL_IDLE_MS = 10_000;
/** 받은 판 모형 무리를 떼고 지오메트리 · 재질을 푼다 */
function freeModel(x: THREE.Object3D | null | undefined) {
  if (!x) return;
  if (x.parent) x.parent.remove(x);
  x.traverse((n) => { const me = n as THREE.Mesh; me.geometry?.dispose(); ([] as THREE.Material[]).concat(me.material ?? []).forEach((mt) => mt.dispose()); });
}
/** 버릴 모형 key: 오래 안 그린 것부터, 방금 받은 것(keep) · 최근 그린 것은 빼고, 남는 수가 max 이하가 될 때까지 */
export function modelsToDrop(used: ReadonlyMap<string, number>, keep: string, at: number, max = MODEL_KEEP, idle = MODEL_IDLE_MS): string[] {
  const out: string[] = [];
  for (const [k, u] of [...used].sort((a, b) => a[1] - b[1])) {
    if (used.size - out.length <= max) break;
    if (k !== keep && at - u >= idle) out.push(k);
  }
  return out;
}
/** 판 모형 발밑 재기 시작 높이(m): 공장 현장은 5 m 위에서 바닥 이름 메시만 재지만, 판 모형은 메시 이름이 없어 모든 면을 재므로 지붕보다 아래에서 시작 */
const MODEL_FLOOR_FROM = 2;
/** 목표점 그림(지도 좌표: x 오른쪽 · y 위 · z 높이) */
export type TileMark = { x: number; y: number; z?: number; state: 'passed' | 'current' | 'pending' | 'arrived' };
/** 목표점 그림(지도 좌표: x 오른쪽 · y 위 · z 높이): 찍은 점 목록(판 1.2 marks) · 받은 경로 */
export type TileGoal = { marks: readonly TileMark[]; path?: readonly (readonly [number, number])[] | null };
/** 목표점 색(앱 초록 · 파란 테 · 팀장 00:45 「우리 색」) · 고리 안 · 밖 반지름(m) · 화면 최소 지름(css px · mai 01:13) · 기다리는 점 크기 몫 ·
 *  경로 = 바닥 위에 뜬 둥근 점(화면 지름 css px · 간격 · 뜬 높이 m · 가까워도 커지지 않는 가는 점선) · 빛기둥 높이(고리 반지름 몫) */
export const GOAL_COLOR = 0x00c389, GOAL_RIM = 0x4c9bff, GOAL_RING = [0.18, 0.3] as const, GOAL_MIN_PX = 28, GOAL_PENDING = 0.62,
  GOAL_DOT = { px: 7, gap: 0.18, lift: 0.06 }, GOAL_PILLAR = 3;
/** 고리 크기 몫: 카메라에서 d m 떨어진 고리가 화면에서 GOAL_MIN_PX 보다 작아지지 않게(세로 시야 fov 도 · 칸 높이 css px) */
export const goalScale = (d: number, fovDeg: number, hPx: number) => {
  if (!(hPx > 0) || !(d > 0)) return 1;
  const pxPerM = hPx / (2 * d * Math.tan((fovDeg * Math.PI) / 360));
  return Math.max(1, GOAL_MIN_PX / 2 / pxPerM / GOAL_RING[1]);
};
/** 경로를 로봇 몸 가운데 아래에서 시작하게 자름: 로봇(x · z)에서 가장 가까운 선분 위 점 + 그 뒤 점들(지난 몫은 버림) */
export function pathFrom(pts: readonly { x: number; y: number; z: number }[], at: { x: number; z: number; y: number }) {
  if (pts.length < 2) return pts.slice();
  let best = 0, bd = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dz = b.z - a.z, L = dx * dx + dz * dz;
    const t = L ? Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.z - a.z) * dz) / L)) : 0;
    const d = Math.hypot(a.x + dx * t - at.x, a.z + dz * t - at.z);
    if (d < bd) { bd = d; best = i; }
  }
  return [at, ...pts.slice(best + 1)];
}
/** 찍기 광선 결과(지도 좌표). goalpick.judgePick 의 ray 칸 그대로 */
export type TileRay = { hits: { x: number; y: number; z: number; up: number; distance: number; key: unknown }[]; floorAt: (x: number, y: number) => number;
  front: { distance: number; up: number } | null; dirZ: number; top: false };
/** 날아오기 시간(ms)과 시작 자리: Go2 앞 카메라(머리 앞 · 높이 0.36 m)에서 앞을 봄. 로봇은 +z 를 본다(정면 시점 = +z 1.25 m) */
export const FLY_MS = 900;
const FLY_AT = new THREE.Vector3(0, 0.36, 0.3), FLY_LOOK = new THREE.Vector3(0, 0.3, 10);
/** 날아오기 한 판: k(0~1)에서 카메라 자리 · 보는 점. 가운데에서 0.5 m 위로 둥글게 넘어(몸을 뚫지 않게) 끝 자리 · 끝 보는 점에 닿는다 */
export function flyCam(k: number, to: THREE.Vector3, look: THREE.Vector3) {
  const e = k <= 0 ? 0 : k >= 1 ? 1 : k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  const at = FLY_AT.clone().lerp(to, e); at.y += 0.5 * Math.sin(Math.PI * e);
  return { at, look: FLY_LOOK.clone().lerp(look, e) };
}
export type TilePad = 'charge' | 'check' | null;
type Pose = { x: number; z: number; rot: number };
export type Held = Pose & { travel: number };
type View = { c: HTMLCanvasElement; look: () => TileLook; at: Held | null; ray?: { x: number; z: number; rot: number; yaw: number; k: number; up: number; floor: number }; /** 붙잡기 시작 때 로봇 방향 */ rot0?: number | null;
  sideAngle?: number; sideFrame?: number;
  /** 발밑 현장 바닥 높이(groundAt: 현장이 바뀌거나 0.2 m 넘게 움직였을 때만 다시 잼) */ ground?: GroundAt;
  /** 마지막으로 그린 시점(찍기 광선용): 카메라 · 투영 역 · 현장 행렬 · 현장을 그렸나 */ snap?: { cam: THREE.Matrix4; projInv: THREE.Matrix4; world: THREE.Matrix4; site: boolean; obj?: THREE.Object3D | null };
  /** 그리던 다리 · 기울기(갈래 전환 보간 · 칸마다) */ pose?: PoseBlend;
  /** 경로 · 점 높이를 다시 잰 열쇠(경로 · 점 · 현장이 바뀔 때만 바닥 광선) */ pathKey?: unknown; goalPts?: { x: number; y: number; z: number }[]; goalYs?: number[] };
/** 붙잡은 시점의 돌림 몫(mai 18:18 (3)): 현장은 -rot 로 돌므로 카메라 둘레 각에 -(rot - rot0) 를 더하면 땅에서 본 시점 각도가 그대로 */
export const heldAz = (rot: number, rot0: number) => -(rot - rot0);
/** 서버 위치 · yaw 를 부드럽게 따라감(시안 site3d.js 돌기 곡선: 한 프레임에 남은 차 × dt × 6 · 방향은 짧은 쪽). 5 m 넘게 뛰면(다시 잡힘) 바로 옮김.
 *  travel = 실제로 간 거리 누적(바닥 점이 이만큼 흐름 · 서 있으면 멈춤) */
export function follow(cur: Held | null, to: Pose, dt: number): Held {
  if (!cur || Math.hypot(to.x - cur.x, to.z - cur.z) > 5) return { ...to, travel: cur?.travel ?? 0 };
  const k = Math.min(1, dt * 6), x = cur.x + (to.x - cur.x) * k, z = cur.z + (to.z - cur.z) * k;
  const d = Math.atan2(Math.sin(to.rot - cur.rot), Math.cos(to.rot - cur.rot));
  return { x, z, rot: cur.rot + d * k, travel: cur.travel + Math.hypot(x - cur.x, z - cur.z) };
}
/** 관절 열 색(관제 타일 · 로봇 탭 3D 같은 값): 주의 = 노랑, 경고 · 위험 = 빨강 */
export const HOT: Record<string, number> = { warn: 0xf2b705, hot: 0xff4d4f, ok: 0x00c389 };
/** 온도 단계(proto/u5 tempLevel) → HOT 이름. 주의만 노랑, 경고 · 위험은 빨강(관제 타일 · 로봇 탭이 이 하나를 씀) */
export const heatName = (lv: 'warn' | 'bad' | 'crit') => (lv === 'warn' ? 'warn' : 'hot');
const SIM = 0x4c9bff;
/** 시뮬(cyber) 로봇 재질. 시뮬 칸도 실기 · 데모와 같은 현장 · 따라가기 카메라(팀장 20:49) · 파란 결은 로봇 · 테두리 · 이름표로만.
 *  밝은 판: 흰 땅 위에서 더하기 섞기는 보이지 않아 보통 섞기 · 예행 색 #2F6FE0(u5.css 밝음 1 «예행», .chip.sim · .tile.sim 과 같은 값) */
/** 현장 위 시뮬 로봇: 밝기 = k0 + k1 · 테두리 몫, 진하기 = a0 + a1 · 테두리 몫(보통 섞기). 점 바닥(어두운 바탕)은 로봇 탭과 같은 더하기 값 그대로 */
/** 로봇 라이팅을 판마다 따로(팀장 03:28 «어둠에 맞춘 라이팅이 밝은 판에 안 어울림»): 관제 타일(점 바닥) · 로봇 탭 · 지도 보기 로봇이 같이 씀.
 *  어둠 = 옛 값 그대로. 밝음 = 하늘 빛을 낮춰 몸이 회색으로 뜨지 않게 · 주광을 올려 면을 세우고 · 테두리 빛은 흰 빛 조금 (둥근 그림자 원은 팀장 01:37 금지라 두지 않음 · 땅에 붙는 느낌은 LIGHT_FLOOR).
 *  값 견주기: 주소 ?rl=hemi,key,rim,exp (밝음만 덮어씀) */
export const ROBOT_LIGHT_DARK = { sky: 0xdfe8f0, ground: 0x0c0f14, hemi: 0.9, key: 2.2, rim: 1, exp: 1.05 };
export const ROBOT_LIGHT_LIGHT_BASE = { sky: 0xffffff, ground: 0xc8cfcb, hemi: 1.1, key: 2.8, rim: 0.45, exp: 1.0 };
export const robotLightOf = (q: string): typeof ROBOT_LIGHT_LIGHT_BASE => {
  const v = (new URLSearchParams(q).get('rl') ?? '').split(',').map(Number);
  return v.length === 4 && v.every((x) => Number.isFinite(x) && x >= 0 && x <= 8) ? { ...ROBOT_LIGHT_LIGHT_BASE, hemi: v[0], key: v[1], rim: v[2], exp: v[3] } : ROBOT_LIGHT_LIGHT_BASE;
};
const ROBOT_LIGHT_LIGHT = (() => { try { return robotLightOf(location.search || location.hash.split('?')[1] || ''); } catch { return ROBOT_LIGHT_LIGHT_BASE; } })();
export const robotLight = (light: boolean): typeof ROBOT_LIGHT_DARK => (light ? ROBOT_LIGHT_LIGHT : ROBOT_LIGHT_DARK);
/** 판 빛을 입힘: rims = [빛, 어둠 세기, 어둠 색] · 밝음이면 흰 빛 × rim 몫 */
export function lightRobot(light: boolean, hemi: THREE.HemisphereLight, key: THREE.DirectionalLight, rims: [THREE.DirectionalLight, number, number][]) {
  const k = robotLight(light);
  hemi.color.setHex(k.sky); hemi.groundColor.setHex(k.ground); hemi.intensity = k.hemi; key.intensity = k.key;
  for (const [l, base, c] of rims) { l.color.setHex(light ? 0xffffff : c); l.intensity = base * k.rim; }
  return k;
}

let driveRoomLight: THREE.DataTexture | undefined;
/** 조종 전체 뷰 밝음의 하늘 빛과 바닥에서 돌아오는 반사광. */
export function driveEnvironment(light: boolean, driveLight = false) {
  if (!light || !driveLight) return null;
  if (driveRoomLight) return driveRoomLight;
  const width = 64, height = 32, pixels = new Uint8Array(width * height * 4);
  const floor = [165, 176, 169] as const, sky = [243, 246, 244] as const;
  for (let y = 0; y < height; y++) {
    const up = (1 - Math.cos(Math.PI * (y + 0.5) / height)) / 2;
    const rgb = floor.map((c, i) => Math.round(THREE.MathUtils.lerp(c, sky[i], up)));
    for (let x = 0; x < width; x++) pixels.set([...rgb, 255], (y * width + x) * 4);
  }
  driveRoomLight = new THREE.DataTexture(pixels, width, height);
  driveRoomLight.mapping = THREE.EquirectangularReflectionMapping;
  driveRoomLight.colorSpace = THREE.SRGBColorSpace;
  driveRoomLight.needsUpdate = true;
  return driveRoomLight;
}
/** 충전 · 점검 로봇 몸 회색(팀장 03:14 «회색 로봇 · A 처럼 라이팅 뺀 꼴» · 04:16 후보 둘). 주소 ?padBody= 로 고름:
 *  mat(기본) = 테두리 빛을 끄고 몸 재질 색을 짙은 회색 #5E6662(밝음 1 점검 색 토큰)로 · 노랑 · 빨강 부품 표시는 그대로.
 *  #8D9590 은 판 빛을 받아 회백(화소 168,174,172)으로 하얗게 떠 되돌림(팀장 11/29 13:58 «점검중이 하얗게 밝아졌네» · mai 16:52 회색)
 *  hemi = 테두리 빛을 끄고 하늘 빛만 2.8 배(재질 색 그대로) · lit = 옛 꼴(테두리 빛 그대로) */
export const PAD_GREY = { hemi: 2.8, col: 0x5e6662 } as const;   // 점검 몸(16:52 결정은 점검만)
/** 회색 · 쉐이딩은 점검만(팀장 11/30 00:47 «점검중은 쉐이딩만 있는 버전 · 충전중은 우리 라이팅 버전»). 충전은 모형 원래 색 · 테두리 빛 그대로 */
export const greyPad = (pad: 'charge' | 'check' | 'maint' | null | undefined) => pad === 'check' || pad === 'maint';
export type PadBody = 'mat' | 'hemi' | 'lit';
export const padBodyOf = (q: string): PadBody => { const v = new URLSearchParams(q).get('padBody'); return v === 'hemi' || v === 'lit' ? v : 'mat'; };
export const PAD_BODY: PadBody = (() => { try { return padBodyOf(location.search || location.hash.split('?')[1] || ''); } catch { return 'mat' as const; } })();
/** 점검 중인 실기 · 데모 로봇이면 lightRobot 뒤에 불러 테두리 빛을 끔(hemi 면 하늘 빛도 올림) · 충전은 끄지 않음(greyPad) */
export function greyPadBody(on: boolean, hemi: THREE.HemisphereLight, rims: [THREE.DirectionalLight, number, number][], body: PadBody = PAD_BODY) {
  if (!on || body === 'lit') return;
  for (const [l] of rims) l.intensity = 0;
  if (body === 'hemi') hemi.intensity *= PAD_GREY.hemi;
}
/** 몸 재질 바탕색: mat 이고 점검이면 PAD_GREY, 아니면(충전 포함) 모형 원래 색 */
export const padBodyCol = (pad: 'charge' | 'check' | 'maint' | null | undefined, c0: THREE.Color, body: PadBody = PAD_BODY) =>
  (greyPad(pad) && body === 'mat' ? new THREE.Color(PAD_GREY.col) : c0);

/** 밝은 판 점 바닥 아래 회색 바닥(팀장 03:31 «로봇이 떠 보이지 않게»): 발밑이 짙은 회색(#5E6662 · 밝음 1 점검 색) · 점과 같은 꼴(1 - smoothstep(0.35, 1.9, 거리))로 흐려짐.
 *  어둠 판은 끔(op 0). 관제 타일 · 로봇 탭이 같이 씀 */
/** 견주기: 주소 ?floor=0.24 처럼 진하기만 덮어씀(0 ~ 1) */
export const floorOpOf = (q: string, base = 0.32) => { const v = Number(new URLSearchParams(q).get('floor')); return new URLSearchParams(q).has('floor') && Number.isFinite(v) && v >= 0 && v <= 1 ? v : base; };
export const LIGHT_FLOOR = { col: 0x5e6662, op: (() => { try { return floorOpOf(location.search || location.hash.split('?')[1] || ''); } catch { return 0.32; } })() } as const;
export function lightFloor() {
  const m = new THREE.Mesh(new THREE.CircleGeometry(1.95, 64), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { op: { value: 0 }, col: { value: new THREE.Color(LIGHT_FLOOR.col) } },
    vertexShader: 'varying vec2 u; void main(){ u=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} ',
    fragmentShader: 'uniform float op; uniform vec3 col; varying vec2 u; void main(){ float a=1.0-smoothstep(0.35,1.9,length(u)); gl_FragColor=vec4(col,op*a);} ' }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.0003; m.renderOrder = -2; m.name = 'light-floor'; return m;
}
export const SITE_SIM_BASE = { k: [0.45, 0.95], a: [0.4, 0.5], s: 0.5 };   // 03:23 실측 후보 c3(비침 · 줄무늬 · 어둠 밝기 차이 64)
/** 값 견주기: 주소 ?siteSim=k0,k1,a0,a1,s (또는 #… ?siteSim=…). 숫자 다섯이 아니면 SITE_SIM_BASE */
export const siteSimOf = (q: string): typeof SITE_SIM_BASE => {
  const v = (new URLSearchParams(q).get('siteSim') ?? '').split(',').map(Number);
  return v.length === 5 && v.every((x) => Number.isFinite(x) && x >= 0 && x <= 3) ? { k: [v[0], v[1]], a: [v[2], v[3]], s: v[4] } : SITE_SIM_BASE;
};
export const SITE_SIM = (() => { try { return siteSimOf(location.search || location.hash.split('?')[1] || ''); } catch { return SITE_SIM_BASE; } })();
/** 시뮬 3D 파란 몸: 어둠 = 더하기 섞기 SIM · 밝음 = 보통 섞기 #4C9BFF(03:53 밝은 판 비글자 파랑 --u5-sim-vivid · 글은 #2F6FE0 그대로) */
export const simLook = (light: boolean) => (light ? { blend: THREE.NormalBlending, col: 0x4c9bff } : { blend: THREE.AdditiveBlending, col: SIM });
/** 따라가기 카메라 가림(K-08 이 건물 옆이라 뒤 2.0 m(REAR_DIST · 0db6092c) 카메라가 벽 안에 들어감): 로봇 머리 → 카메라로 광선 한 번, 현장 물체에 맞으면
 *  맞은 자리 0.15 m 앞으로 당긴다(머리에서 최소 0.6 m). 투명한 것(금지 구역 빨강)은 막지 않음. 돌려주는 값 = 머리 → 카메라 선 위 비율(1 = 그대로) */
const HEAD = new THREE.Vector3(0, 0.3, 0), ray = new THREE.Raycaster();
/** 타일 카메라 거리: 임무 중 뒤 따라가기 2.0 m(팀장 01:47 · 높이 0.55 · 보는 높이 SITE_AIM 0.35 · fov 30) · 정면 1.25 m(시안 go2view) */
export const REAR_DIST = 2.0, FRONT_DIST = 1.25;
/** 뒤 시점 칸 글(팀장 01:51 «뒤 2 m» · 거리 REAR_DIST 와 맞춤). 글은 이 상수 하나 · 영어는 lang.en.ts */
export const REAR_LABEL = '뒤 2 m';
/** 바라보는 높이(m): 점 바닥 · 정면 = 몸통(0.17 · 시안 go2view). 현장 위 뒤 2.0 m = SITE_AIM(00:53 사진: 0.17 이면 아래로 21° 라 화면이 로봇 앞 5 m 안 바닥만 · 흰 판처럼 보임 →
 *  지평선이 화면 위쪽에 들어오게 올려 앞쪽 배관 · 건물이 보이게) */
export const BODY_AIM = 0.17, SITE_AIM = 0.35;
export const aimY = (l: Pick<TileLook, 'pose' | 'front'>) => (l.pose && !l.front ? SITE_AIM : BODY_AIM);
/** 그릴 층: 현장(임무 중 · 자리 있음 · glb 받음)이면 현장만, 아니면 점 바닥만(현장 바닥 위로 점이 비치지 않게 · 팀장 21:45).
 *  시뮬(cyber)도 임무 중이면 그 로봇이 선 판의 시뮬레이션 공간(현장)을 뒤 2.0 m 로 · 로봇만 파란 결(팀장 01:04). 점 바닥은 임무 없을 때만 */
export const layers = (pose: boolean, site: boolean) => { const w = pose && site; return { world: w, dots: !w }; };
export const PULL_MIN = 0.6, PULL_UP = [0.6, 1.2, 2.0] as const;
/** k = 머리 → 카메라 선 위 비율 · up = 카메라를 올린 높이(m). 바로 뒤 0.6 m 안에 벽 · 상자가 있으면(당겨도 벽 너머) 카메라를 PULL_UP 만큼 올려 넘겨 봄(지형 코스 12/04 04:53 · 상자 곁에서 벽 안) */
export function camPull(world: THREE.Object3D, cam: THREE.Vector3, floor = 0) {
  const head = HEAD.clone(); head.y += floor;
  const hitOf = (c: THREE.Vector3) => { const to = c.clone().sub(head), len = to.length(); ray.set(head, to.normalize()); ray.far = len;
    return { len, hit: ray.intersectObject(world, true).find((h) => !((h.object as THREE.Mesh).material as THREE.Material | undefined)?.transparent) }; };
  world.updateMatrixWorld(true);
  const { len, hit } = hitOf(cam);
  if (!hit) return { k: 1, up: 0 };
  if (hit.distance - 0.15 >= PULL_MIN) return { k: (hit.distance - 0.15) / len, up: 0 };
  for (const up of PULL_UP) if (!hitOf(cam.clone().setY(cam.y + up)).hit) return { k: 1, up };
  return { k: PULL_MIN / len, up: 0 };
}
/** 발 끝(종아리 넷)의 가장 낮은 점을 y=0 에 놓는 높이. 몸 전체(7.5 만 꼭짓점) 대신 종아리(1.4 만)만 재어 칸마다 매 판 재도 가볍게 */
export function feetUp(b: Body) {
  b.root.position.y = 0; b.root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  for (const L of ['FR', 'FL', 'RR', 'RL']) { const c = b.joints[`${L}_calf`]; if (c) box.expandByObject(c.o, true); }
  return box.isEmpty() ? 0 : -box.min.y;
}
/** 현장 바닥(땅 · 길 · 포장 · 둑 바닥 · 계단 · 경사로) 이름. 금지 바닥 표시(fk_nogo_floor · 투명) · 건물 · 설비는 발 디딤이 아님.
 *  계단 · 경사로(W130 · 옛 sim-elevated-goal: 계단 위도 목표점)는 윗면이 그 자리 바닥 */
const FLOOR_NAME = /^fk_(ground|road|pave|dikefloor|stair|ramp)/;
/** 판 모형(TileModel · userData.fhFloor)은 메시 이름에 바닥 표시가 없어 모든 면을 바닥으로 본다(지형 코스 계단 · 상자 윗면을 딛음) */
const floorOf = (o: THREE.Object3D | null) => { for (let n = o; n; n = n.parent) if (FLOOR_NAME.test(n.name) || n.userData.fhFloor) return true; return false; };
const down = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
/** 로봇 자리(무대 원점) 바로 아래 현장 바닥 윗면 높이(m). 공장 터 glb 의 길 윗면 0.10 · 포장 0.06 · 둑 바닥 0.07 (팀장 12/01 00:09 「발이 바닥 아래」:
 *  로봇 최저점을 y = 0 에 두면 판 안에 묻힘). 바닥이 없으면 0 */
const floors = new WeakMap<THREE.Object3D, THREE.Object3D[]>();   // 현장마다 바닥 메시만 한 번 모음(건물 · 설비 삼각형은 재지 않음)
/** 현장 바닥 메시(같은 모음 · floors). 임무 탭 3D(missionsu6map3d floorAtOf)도 같은 모음 */
export function floorMeshes(site: THREE.Object3D) {
  let list = floors.get(site);
  if (!list?.length) { list = []; site.traverse((o) => { if ((o as THREE.Mesh).isMesh && floorOf(o)) list!.push(o); }); if (list.length) floors.set(site, list); }
  return list;
}
/** 현장이 그대로(돌림 · 옮김 없음) 놓인 장면에서 지도 좌표(x · y)의 바닥 높이(폰 현장 3D · u1site3d). 없으면 NaN */
export function siteFloorAt(site: THREE.Object3D, x: number, y: number) {
  const list = floorMeshes(site); if (!list.length) return NaN;
  site.updateMatrixWorld(true);
  down.ray.origin.set(x, 200, -y); down.ray.direction.set(0, -1, 0); down.far = 400;
  const hit = down.intersectObjects(list, false).find((h) => !((h.object as THREE.Mesh).material as THREE.Material | undefined)?.transparent);
  return hit ? hit.point.y : NaN;
}
export function siteFloorY(world: THREE.Object3D) { return siteFloor(world) ?? 0; }
/** 같은 잼 · 바닥 메시가 아직 없으면(현장 glb 가 늦게 옴) null = 재지 못함(잰 값으로 붙잡지 않음) */
export function siteFloor(world: THREE.Object3D, from = 5): number | null {
  let list = floors.get(world);
  if (!list?.length) { list = []; world.traverse((o) => { if ((o as THREE.Mesh).isMesh && floorOf(o)) list!.push(o); }); if (list.length) floors.set(world, list); }
  if (!list.length) return null;
  world.updateMatrixWorld(true);
  down.ray.origin.set(0, from, 0); down.far = from + 5;
  const hit = down.intersectObjects(list, false).find((h) => !((h.object as THREE.Mesh).material as THREE.Material | undefined)?.transparent);
  return hit ? hit.point.y : 0;
}
export type GroundAt = { x: number; z: number; y: number; site: THREE.Object3D };
/** 발밑 바닥 높이를 다시 잴지: 처음 · 현장 모형이 바뀜(늦게 옴) · 0.2 m 넘게 움직임이면 measure(), 재지 못하면(null) 붙잡지 않음(다음 판에 다시) */
export function groundAt(prev: GroundAt | undefined, p: { x: number; z: number }, site: THREE.Object3D, measure: () => number | null): GroundAt | undefined {
  if (prev && prev.site === site && Math.hypot(p.x - prev.x, p.z - prev.z) <= 0.2) return prev;
  const y = measure();
  return y == null ? undefined : { x: p.x, z: p.z, y, site };
}
/** 몸 기울기(wxyz)를 모형 뿌리에: 엉덩이 넷 가운데를 기울이기 전 자리(x · z)에 두고 앞뒤 · 옆만 돌림(방향은 바닥 · 현장이 맡음). 높이는 뒤에 바닥 맞춤 */
function tiltRoot(b: Body, wxyz: readonly number[]) {
  const hips = ['FR', 'FL', 'RR', 'RL'].map((L) => b.joints[`${L}_hip`]?.o).filter((o): o is THREE.Object3D => !!o);
  const mid = () => { b.root.updateMatrixWorld(true); return hips.reduce((a, o) => a.add(o.getWorldPosition(new THREE.Vector3())), new THREE.Vector3()).multiplyScalar(1 / Math.max(1, hips.length)); };
  const c0 = mid();
  b.root.quaternion.copy(toStage(tiltOf(wxyz)));
  const c1 = mid();
  b.root.position.x += c0.x - c1.x; b.root.position.z += c0.z - c1.z;
}
/** 칸 하나의 몸 자세 + 바닥 맞춤(팀장 20:51 «발이 바닥에 묻힌다»: 전에는 높이를 흔들림 값으로 덮어써 모형 높이가 사라졌다).
 *  서버 관절 > 걷기 기록(실제로 움직일 때만) > 엎드림 > 선 자세. 흔들림은 위로만(발이 바닥 아래로 가지 않게).
 *  서버 관절이면 받은 몸 기울기(tilt)로 몸을 기울인 뒤 최저점을 바닥에(앉기 pitch -0.85 · 인사 -1.36: 수평으로 그리면 접은 뒷발이 뜨고 인사가 눕혀 보임 · 12/01 00:09).
 *  floor = 발밑 바닥 윗면(현장 위) · 최저점이 그 높이에 */
export function poseBody(b: Body, look: Pick<TileLook, 'q' | 'walk' | 'down' | 'breathe' | 'tilt' | 'floor'>, walk: Walk | null, t: number, keep?: Map<string, number>, st?: PoseBlend) {
  const at = (k: string, f: () => number) => { let y = keep?.get(k); if (y === undefined) { y = f(); keep?.set(k, y); } b.root.position.y = y; };
  const base = (b.root.userData.tileBase ??= { x: b.root.position.x, z: b.root.position.z }) as { x: number; z: number };
  b.root.quaternion.identity(); b.root.position.x = base.x; b.root.position.z = base.z;   // 지난 판 기울기를 풂(기울기 없는 갈래 · keep 높이는 수평 기준)
  const q = look.q && look.q.length === 12 ? look.q : null;
  const mode: PoseMode = q ? 'q' : look.walk && walk ? 'walk' : look.down ? 'down' : 'rest';
  const goal = legGoal(mode, q, walk, t);
  const tiltGoal = mode === 'q' && look.tilt && look.tilt.length === 4 && look.tilt.every(Number.isFinite) ? look.tilt : null;
  // 갈래 전환(관절 ↔ 걷기 기록 ↔ 엎드림 ↔ 선 자세)은 그리던 자세에서 POSE_BLEND_MS 에 걸쳐 옮김(12/03 팀장 04:35 「다리 갑자기 오므림」). st 가 없으면(시험 · 한 장 그림) 바로
  const k = st ? blendStep(st, mode, goal, tiltGoal, t) : 1;
  const legs = st?.d ?? goal, tilt = st ? st.tilt : tiltGoal;
  for (const j of Object.values(b.joints)) j.o.rotation.copy(j.r0);
  LEG_JOINTS.forEach((n, i) => { const j = b.joints[n]; if (j) j.o.rotation[n.endsWith('hip') ? 'z' : 'x'] += legs[i]; });
  const tilted = !!tilt && (Math.abs(tilt[0]) < 1 - 1e-9 || mode === 'q');
  if (tilted) tiltRoot(b, tilt!);
  if (mode === 'q' || k < 1 || tilted) {
    ground(b.root);   // 서버 자세는 엎드림 · 넘어짐일 수 있어 몸 전체 기준(로봇 탭 go2view 와 같음) · 전환 중에도 그 판 자세로 바닥 맞춤
    if (look.breathe && mode !== 'walk' && mode !== 'down') b.root.position.y += BREATH * (1 + Math.sin(t * 2)) / 2;   // 임무 전 시뮬 숨: 관절이 오는 시뮬도(GAP 64)
  } else if (mode === 'walk') b.root.position.y = feetUp(b) + 0.003 * (1 + Math.sin(t * 14));
  else if (mode === 'down') at('down', () => { ground(b.root); return b.root.position.y; });
  else { at('rest', () => feetUp(b)); if (look.breathe) b.root.position.y += BREATH * (1 + Math.sin(t * 2)) / 2; }
  if (look.floor) b.root.position.y += look.floor;
  b.root.updateMatrixWorld(true);
}
/** 다리 그리는 갈래: 서버 관절 > 걷기 기록(실제로 움직일 때만) > 엎드림 > 선 자세 */
export type PoseMode = 'q' | 'walk' | 'down' | 'rest';
/** 칸(보기)마다 그리던 다리 · 기울기(전환 보간). 몸 모형은 칸끼리 같이 쓰므로 칸마다 따로 둠 */
export type PoseBlend = { mode?: PoseMode; d?: number[]; from?: number[]; at?: number; tilt?: number[] | null; tiltFrom?: number[] | null };
/** 갈래 전환 보간 시간(ms) */
export const POSE_BLEND_MS = 400;
/** 관절 12 개 순서(서버 q · STAND 와 같음) */
const LEG_JOINTS = ['FR', 'FL', 'RR', 'RL'].flatMap((l) => ['hip', 'thigh', 'calf'].map((p) => `${l}_${p}`));
/** 갈래의 다리 각(기본 회전 r0 에 더할 값 · LEG_JOINTS 순서) */
export function legGoal(mode: PoseMode, q: readonly number[] | null, walk: Walk | null, t: number): number[] {
  if (mode === 'q') return q!.map((v, i) => v - STAND[i]);
  if (mode === 'down') return LEG_JOINTS.map((n) => (n.endsWith('thigh') ? 0.8 : n.endsWith('calf') ? -1.6 : 0));
  if (mode === 'walk' && walk) {
    const n = walk.frames.length, f = (t / walk.dt) % n, i0 = Math.floor(f), i1 = (i0 + 1) % n, a = f - i0;
    return LEG_JOINTS.map((nm) => { const li = (LEGS as readonly string[]).indexOf(nm.slice(0, 2)), ji = nm.endsWith('hip') ? 0 : nm.endsWith('thigh') ? 1 : 2, c = ji * 4 + li; return walk.frames[i0][c] * (1 - a) + walk.frames[i1][c] * a; });
  }
  return LEG_JOINTS.map(() => 0);
}
const ease = (k: number) => k * k * (3 - 2 * k);
const LEVEL = [1, 0, 0, 0];
function nlerp(a: readonly number[], b: readonly number[], k: number) {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1, m = a.map((v, i) => v + (s * b[i] - v) * k), n = Math.hypot(...m) || 1;
  return m.map((v) => v / n);
}
/** 전환 보간 한 걸음: st.d(그릴 다리) · st.tilt(그릴 기울기)를 채우고 진행 k(1 = 끝) */
export function blendStep(st: PoseBlend, mode: PoseMode, goal: number[], tilt: readonly number[] | null, t: number) {
  const ms = t * 1000;
  if (st.mode !== undefined && st.mode !== mode && st.d) { st.from = st.d.slice(); st.tiltFrom = st.tilt ?? null; st.at = ms; }
  st.mode = mode;
  const k = st.from && st.at != null ? ease(Math.min(1, Math.max(0, (ms - st.at) / POSE_BLEND_MS))) : 1;
  if (k >= 1) { st.from = undefined; st.tiltFrom = undefined; st.d = goal; st.tilt = tilt ? [...tilt] : null; return 1; }
  st.d = goal.map((g, i) => st.from![i] + (g - st.from![i]) * k);
  st.tilt = st.tiltFrom || tilt ? nlerp(st.tiltFrom ?? LEVEL, tilt ?? LEVEL, k) : null;
  return k;
}

/** 숨 높이(m · 위로만): 시안 go2view.js 쉬는 자세 흔들림(0.003 · sin 2t)과 같은 폭. 임무 전 시뮬만(look.breathe) */
export const BREATH = 0.003;
/** 바닥 표시 꼴 · 오르는 층은 padanim 한 곳(로봇 탭 무대와 같은 함수) */
export { PAD, padGroup } from './padanim';

let one: Tiles | null = null;
export const tiles = () => (one ??= new Tiles());

class Tiles {
  views = new Set<View>();
  r: THREE.WebGLRenderer | null = null;
  scene = new THREE.Scene(); cam = new THREE.PerspectiveCamera(30, 1, 0.05, 1200);
  world = new THREE.Group(); body: Body | null = null; walk: Walk | null = null; cyber: THREE.ShaderMaterial | null = null;
  /** 바닥 표시 [어두운 판, 밝은 판](밝은 판 = 밝음 1 색 · padanim PAD_LIGHT) */ pads: Record<'charge' | 'check', THREE.Group>[] | null = null;
  grid!: THREE.Points; gm!: THREE.ShaderMaterial; site: THREE.Group | null = null;
  private siteRequested = false;
  /** 공장 현장 판의 시뮬 물체(23 · 관제 지도 보기와 같은 점선 상자). 현장 무리 안에 두어 현장과 함께 움직임 · 비치는 면이라 바닥 재기 · 가림 당김에 안 걸림 */
  private sims: THREE.Group | null = null; private simKey = ''; private simLit: boolean | null = null;
  setObjects(list: readonly MapSimObject[]) {
    const k = JSON.stringify(list); if (k === this.simKey) return; this.simKey = k;
    if (this.sims) dropSimBoxes(this.sims);
    this.sims = list.length ? simBoxes(list, 0, accentOf(), 'y') : null; this.simLit = null;
  }
  /** 판 모형(TileModel.key → 받은 무리 · null = 받는 중) */ private models = new Map<string, THREE.Object3D | null>();
  /** 판 모형 key → 마지막으로 그 모형을 그린 시각(performance.now) */ private modelUsed = new Map<string, number>();
  /** 판 모형 key → 지금 받는 요청 표(늦게 끝난 옛 요청을 가림) */ private modelLoads = new Map<string, object>();
  /** 칸이 쓸 현장: 모형이 있으면 그 판 모형, 없으면 공장 현장(처음 부를 때 받음) */
  private siteFor(m: TileModel | null | undefined): THREE.Object3D | null {
    if (!m) {
      if (!this.siteRequested) { this.siteRequested = true; void loadSite().then((g) => { if (g) this.site = g; }); }
      return this.site;
    }
    this.modelUsed.set(m.key, performance.now());
    if (!this.models.has(m.key)) {
      this.models.set(m.key, null);
      const load = {}; this.modelLoads.set(m.key, load);
      // 받는 사이 그 key 가 정리(modelsToDrop)로 빠졌거나 다시 요청됐으면 늦게 온 무리는 넣지 않고 바로 푼다(VERIFY-PERF-8830-CODEX 막음: 추적 밖 모형이 쌓임)
      const mine = () => this.modelLoads.get(m.key) === load && this.models.get(m.key) === null;
      m.get().then((o) => {
        if (!mine()) { freeModel(o); return; }
        this.modelLoads.delete(m.key);
        this.models.set(m.key, o);
        for (const k of modelsToDrop(this.modelUsed, m.key, performance.now())) {
          const x = this.models.get(k);
          this.models.delete(k); this.modelUsed.delete(k); this.modelLoads.delete(k); freeModel(x);
        }
      }, () => { if (mine()) { this.models.delete(m.key); this.modelUsed.delete(m.key); this.modelLoads.delete(m.key); } });   // 실패는 기억하지 않음(다음 틀에 다시)
    }
    return this.models.get(m.key) ?? null;
  }
  /** 현장 무리(world)에 그 칸의 현장 하나만 */
  private mount(s: THREE.Object3D | null) { if (s && s.parent !== this.world) { this.world.clear(); this.world.add(s); } }
  goalG = new THREE.Group(); goalRings: THREE.Group[] = []; goalDots: THREE.Points | null = null;
  /** 고리 · 테 · 경로: 바닥 바로 위(로봇 몸 · 벽이 가리면 가려짐 · 바닥과 겹쳐 깜빡이지 않게 polygonOffset) · 경로는 조금 비침 */
  goalMat = new THREE.MeshBasicMaterial({ color: GOAL_COLOR, depthWrite: false, transparent: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  goalRimMat = new THREE.MeshBasicMaterial({ color: GOAL_RIM, depthWrite: false, transparent: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  goalDimMat = new THREE.MeshBasicMaterial({ color: GOAL_COLOR, depthWrite: false, transparent: true, opacity: 0.35, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  goalDimRimMat = new THREE.MeshBasicMaterial({ color: GOAL_RIM, depthWrite: false, transparent: true, opacity: 0.35, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  goalDotMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { col: { value: new THREE.Color(GOAL_COLOR) }, size: { value: GOAL_DOT.px } },
    vertexShader: 'uniform float size; void main(){ gl_PointSize=size; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} ',
    fragmentShader: 'uniform vec3 col; void main(){ float d=length(gl_PointCoord-0.5); if(d>0.5) discard; gl_FragColor=vec4(col,0.95*smoothstep(0.5,0.38,d)); }' });
  /** 빛기둥: 아래 진하고 위로 사라짐(먼 데서 찾기 · mai 01:13) */
  goalPillarMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { col: { value: new THREE.Color(GOAL_COLOR) } },
    vertexShader: 'varying float h; void main(){ h=uv.y; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} ',
    fragmentShader: 'uniform vec3 col; varying float h; void main(){ gl_FragColor=vec4(col,0.75*(1.0-h)*(1.0-h)); }' });
  t = 0.35; last = 0; raf = 0; failed = false; fit = ''; hemi!: THREE.HemisphereLight; key!: THREE.DirectionalLight; floor!: THREE.Mesh; rims: [THREE.DirectionalLight, number, number][] = [];

  add(c: HTMLCanvasElement, look: () => TileLook) {
    const v: View = { c, look, at: null }; this.views.add(v); this.start();
    return () => { this.views.delete(v); if (!this.views.size) { cancelAnimationFrame(this.raf); this.raf = 0; } };
  }
  private start() {
    if (this.raf || this.failed) return;
    if (!this.r) {
      try { this.r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); }
      catch { this.failed = true; return; }   // WebGL 없음: 칸은 시안 바탕만
      this.r.outputColorSpace = THREE.SRGBColorSpace; this.r.toneMapping = THREE.ACESFilmicToneMapping; this.r.toneMappingExposure = 1.05;
      this.build();
    }
    this.last = performance.now();
    const f = (now: number) => { this.frame(now); this.raf = requestAnimationFrame(f); };
    this.raf = requestAnimationFrame(f);
  }
  private build() {
    const s = this.scene;
    this.hemi = new THREE.HemisphereLight(0xdfe8f0, 0x0c0f14, 0.9); s.add(this.hemi);
    const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1.2, 2, 1.6); s.add(key); this.key = key;
    this.floor = lightFloor(); s.add(this.floor);
    const rim = new THREE.DirectionalLight(0x00c389, 1.6); rim.position.set(-1.5, 1.2, -1.8); s.add(rim); this.rims.push([rim, 1.6, 0x00c389]);
    const rim2 = new THREE.DirectionalLight(0x4c9bff, 0.8); rim2.position.set(1.6, 0.6, -1.4); s.add(rim2); this.rims.push([rim2, 0.8, 0x4c9bff]);
    // 바닥 점(시안 glow · floor 0.5)
    const N = 44, step = 0.09, pts = new Float32Array(N * N * 3), half = (N * step / 2).toFixed(3), all = (N * step).toFixed(3);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { const k = (i * N + j) * 3; pts[k] = (i - N / 2) * step; pts[k + 2] = (j - N / 2) * step; }
    const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    const vs = (size: string) => `uniform float off; varying float a; void main(){ vec3 p=position; p.z=mod(p.z+off+${half},${all})-${half}; a=1.0-smoothstep(0.35,1.9,length(p.xz)); gl_PointSize=${size}; gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);} `;
    this.gm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { off: { value: 0 }, col: { value: new THREE.Color(0x00c389).lerp(new THREE.Color(0xffffff), 0.4) } },
      vertexShader: vs('2.6'), fragmentShader: 'uniform vec3 col; varying float a; void main(){ vec2 c=gl_PointCoord-0.5; if(length(c)>0.5) discard; gl_FragColor=vec4(col,a*1.0*0.50);} ' });
    this.grid = new THREE.Points(gg, this.gm); s.add(this.grid);
    this.pads = [false, true].map((l) => ({ charge: padGroup('charge', l, undefined, PAD_LINE_PX.tile), check: padGroup('check', l, undefined, PAD_LINE_PX.tile) })); for (const p of this.pads) s.add(p.charge, p.check);
    const hm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { off: this.gm.uniforms.off, col: { value: this.gm.uniforms.col.value.clone() } },
      vertexShader: vs('10.0'), fragmentShader: 'uniform vec3 col; varying float a; void main(){ float d=length(gl_PointCoord-0.5)*2.0; if(d>1.0) discard; gl_FragColor=vec4(col,a*0.5*0.50*(1.0-d)*(1.0-d));} ' });
    this.grid.add(new THREE.Points(gg, hm));
    // 핀 조명 + 빛 웅덩이(시안 pin)
    const pin = new THREE.SpotLight(0xf4f7ff, 6.0, 0, 0.24, 0.65, 0); pin.position.set(0.25, 2.3, 1.0); pin.target.position.set(0, 0.2, 0); s.add(pin, pin.target);
    const pool = new THREE.Mesh(new THREE.CircleGeometry(0.6, 64), new THREE.ShaderMaterial({ transparent: true, depthWrite: false,
      vertexShader: 'varying vec2 u; void main(){ u=position.xy/0.6; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} ',
      fragmentShader: 'varying vec2 u; void main(){ float d=clamp(length(u),0.0,1.0); float a=(1.0-d)*(1.0-d); gl_FragColor=vec4(0.85,0.9,1.0,0.13*a);} ' }));
    pool.rotation.x = -Math.PI / 2; pool.position.y = 0.0005; pool.renderOrder = -1; s.add(pool);
    s.add(this.world);
    this.cyber = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { col: { value: new THREE.Color(SIM) }, t: { value: 0 }, site: { value: 0 } },
      vertexShader: 'varying vec3 n; varying vec3 v; varying float y; void main(){ vec4 w=modelMatrix*vec4(position,1.0); y=w.y; n=normalize(normalMatrix*normal); vec4 mv=viewMatrix*w; v=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }',
      // site = 1(현장 위): 밝은 현장 바닥에 더하기 섞기는 하얗게 묻혀(시뮬 파랑 실측 어둠 바탕 밝기 110 · 차이 7) 보통 섞기 + 진하기 바닥값을 올림. 색은 같은 SIM 토큰
      fragmentShader: `uniform vec3 col; uniform float t; uniform float site; varying vec3 n; varying vec3 v; varying float y; void main(){ float f=pow(1.0-abs(dot(normalize(n),normalize(v))),2.2); float sl=0.5+0.5*step(0.5,fract(y*140.0-t*0.6));
        gl_FragColor=vec4(col*mix(0.18+1.25*f, ${SITE_SIM.k[0].toFixed(3)}+${SITE_SIM.k[1].toFixed(3)}*f, site)*mix(sl, ${SITE_SIM.s.toFixed(3)}+${(1 - SITE_SIM.s).toFixed(3)}*sl, site), mix(0.14+0.7*f, ${SITE_SIM.a[0].toFixed(3)}+${SITE_SIM.a[1].toFixed(3)}*f, site)); }` });
    loadGo2().then((b) => { if (b) { this.body = b; s.add(b.root); } });
    loadWalk().then((w) => { this.walk = w; });
    // 목표점: 점마다 바닥에 눕힌 초록 고리 + 파란 바깥 테 + 지금 점은 빛기둥 · 경로 = 바닥 위에 뜬 둥근 점. 현장과 같은 행렬을 틀마다 받음(점 바닥 칸에서도 보이게 현장 밖에 둠)
    const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(600 * 3), 3)); dg.setDrawRange(0, 0);
    this.goalDots = new THREE.Points(dg, this.goalDotMat); this.goalDots.name = 'goal-path'; this.goalDots.frustumCulled = false; this.goalDots.renderOrder = 899;
    this.goalG.add(this.goalDots); this.goalG.matrixAutoUpdate = false; this.goalG.visible = false; s.add(this.goalG);
  }
  private ringAt(i: number) {
    while (this.goalRings.length <= i) {
      const ring = new THREE.Group(); ring.name = 'goal-ring';
      const g0 = new THREE.Mesh(new THREE.RingGeometry(GOAL_RING[0], GOAL_RING[1], 40), this.goalMat), g1 = new THREE.Mesh(new THREE.RingGeometry(GOAL_RING[1], GOAL_RING[1] + 0.035, 40), this.goalRimMat);
      for (const m of [g0, g1]) { m.rotation.x = -Math.PI / 2; m.renderOrder = 900; ring.add(m); }
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, GOAL_PILLAR * GOAL_RING[1], 12, 1, true), this.goalPillarMat);
      pillar.position.y = (GOAL_PILLAR * GOAL_RING[1]) / 2; pillar.renderOrder = 901; pillar.name = 'goal-pillar'; ring.add(pillar);
      this.goalRings.push(ring); this.goalG.add(ring);
    }
    return this.goalRings[i];
  }
  /** 이 칸의 목표점 그림(현장 행렬 · 점마다 고리 · 지금 점 빛기둥 · 로봇 몸 아래에서 시작하는 둥근 점 경로) */
  private drawGoal(v: View, look: TileLook) {
    const g = look.goal, at = v.at, ok = !!g && !!at && g.marks.length > 0;
    this.goalG.visible = ok; if (!ok) return;
    this.world.updateMatrixWorld(true); this.goalG.matrix.copy(this.world.matrix); this.goalG.matrixWorldNeedsUpdate = true;
    const site = this.world.visible ? this.world.children[0] ?? null : null;   // 이 칸에 올린 현장(mount)
    const key = `${site ? site.uuid : 0}|${JSON.stringify(g!.path ?? null)}|${g!.marks.map((m) => `${m.x},${m.y},${m.z ?? ''}`).join(';')}`;
    if (v.pathKey !== key) {
      v.pathKey = key;
      const hy = (x: number, y: number) => { const h = this.floorAtLocal(x, y, site); return Number.isFinite(h) ? h : 0; };
      v.goalPts = (g!.path ?? []).map(([x, y]) => ({ x, z: -y, y: hy(x, y) }));
      v.goalYs = g!.marks.map((m) => (Number.isFinite(m.z) ? m.z! : hy(m.x, m.y)));
    }
    this.cam.updateMatrixWorld();
    const hPx = v.c.clientHeight || v.c.height, wp = new THREE.Vector3();
    g!.marks.forEach((m, i) => {
      const r = this.ringAt(i), y = v.goalYs![i] ?? 0, dim = m.state === 'passed';
      r.visible = true; r.position.set(m.x, y + 0.03, -m.y);
      wp.copy(r.position).applyMatrix4(this.world.matrix);
      const k = goalScale(wp.distanceTo(this.cam.position), this.cam.fov, hPx) * (m.state === 'pending' ? GOAL_PENDING : 1);
      r.scale.setScalar(k);
      (r.children[0] as THREE.Mesh).material = dim ? this.goalDimMat : this.goalMat; (r.children[1] as THREE.Mesh).material = dim ? this.goalDimRimMat : this.goalRimMat;
      r.children[2].visible = m.state === 'current';   // 빛기둥 = 지금 가는 점만(도착하면 로봇이 그 자리 · 몸을 꿰지 않게)
    });
    for (let i = g!.marks.length; i < this.goalRings.length; i++) this.goalRings[i].visible = false;
    // 경로: 로봇 몸 가운데 아래(발밑 바닥)에서 시작 · 지난 몫은 그리지 않음 · 바닥 위로 GOAL_DOT.lift 뜬 둥근 점
    const pos = this.goalDots!.geometry.getAttribute('position') as THREE.BufferAttribute, cap = pos.count;
    const pts = pathFrom(v.goalPts ?? [], { x: at!.x, z: at!.z, y: v.ground?.y ?? v.goalPts?.[0]?.y ?? 0 });
    let n = 0;
    for (let i = 0; i < pts.length - 1 && n < cap; i++) {
      const a = pts[i], b = pts[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z);
      for (let d = 0; d < L && n < cap; d += GOAL_DOT.gap) { const t = d / L; pos.setXYZ(n++, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + GOAL_DOT.lift, a.z + (b.z - a.z) * t); }
    }
    pos.needsUpdate = true; this.goalDots!.geometry.setDrawRange(0, n);
    this.goalDotMat.uniforms.size.value = GOAL_DOT.px * (v.c.height && v.c.clientHeight ? v.c.height / v.c.clientHeight : 1);   // 칸 그림 px / css px
  }
  /** 현장 좌표(지도 x · y)의 바닥 높이: 현장 바닥 메시만 위에서 아래로(없으면 NaN). 현장을 그리지 않는 칸(점 바닥)은 0 */
  private floorAtLocal(x: number, y: number, site: THREE.Object3D | null | undefined): number {
    if (!site || !this.world.visible) return 0;
    const list = floorMeshes(site); if (!list.length) return NaN;
    this.world.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(this.world.matrixWorld).invert();
    const o = new THREE.Vector3(x, 60, -y).applyMatrix4(this.world.matrixWorld);
    down.ray.origin.copy(o); down.ray.direction.set(0, -1, 0); down.far = 200;
    const hit = down.intersectObjects(list, false).find((h) => !((h.object as THREE.Mesh).material as THREE.Material | undefined)?.transparent);
    return hit ? hit.point.clone().applyMatrix4(inv).y : NaN;
  }
  /** 우클릭 · 길게 누름 자리(칸 안 0~1)의 광선: 그 칸이 마지막으로 그린 시점 그대로. 현장(glb)을 그린 칸이면 현장 면, 점 바닥 칸이면 바닥 평면(y = 0).
   *  돌려준 값은 지도 좌표(x · y · z 위) · up = 바깥 법선의 위 성분(뒤집지 않음) · key = 맞은 메시. 칸을 그린 적 없거나 위치가 없으면 null */
  pick(c: HTMLCanvasElement, nx: number, ny: number): TileRay | null {
    const v = [...this.views].find((x) => x.c === c), sn = v?.snap;
    if (!v || !sn || !v.at) return null;
    const camPos = new THREE.Vector3().setFromMatrixPosition(sn.cam);
    const dir = new THREE.Vector3(nx * 2 - 1, 1 - ny * 2, 0.5).applyMatrix4(sn.projInv).applyMatrix4(sn.cam).sub(camPos).normalize();
    // 현장 행렬을 그 칸의 것으로(다음 틀이 다시 덮음)
    this.mount(sn.obj ?? null);
    this.world.matrix.copy(sn.world); this.world.matrix.decompose(this.world.position, this.world.quaternion, this.world.scale); this.world.visible = sn.site; this.world.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(sn.world).invert(), rot = new THREE.Matrix3().setFromMatrix4(inv);
    const local = (p: THREE.Vector3) => { const q = p.clone().applyMatrix4(inv); return { x: q.x, y: -q.z, z: q.y }; };
    const dirZ = dir.clone().applyMatrix3(rot).normalize().y;
    const site = sn.obj ?? null;
    if (!sn.site || !site) {   // 점 바닥: 평면 y = 0 하나
      if (dir.y >= 0) return { hits: [], floorAt: () => 0, front: null, dirZ, top: false };
      const k = -camPos.y / dir.y, at = camPos.clone().addScaledVector(dir, k);
      return { hits: [{ ...local(at), up: 1, distance: k, key: 'plane' }], floorAt: () => 0, front: null, dirZ, top: false };
    }
    ray.set(camPos, dir); ray.far = 400;
    const all = ray.intersectObject(site, true).filter((h) => !((h.object as THREE.Mesh).material as THREE.Material | undefined)?.transparent && h.face);
    const hits = all.map((h) => { const n = h.face!.normal.clone().transformDirection(h.object.matrixWorld); return { ...local(h.point), up: n.y, distance: h.distance, key: h.object as unknown }; });
    return { hits, floorAt: (x, y) => this.floorAtLocal(x, y, site), front: hits[0] ? { distance: hits[0].distance, up: hits[0].up } : null, dirZ, top: false };
  }
  private paint(b: Body, look: TileLook, environment: THREE.Texture | null) {
    b.root.traverse((o) => {
      const m = o as THREE.Mesh; if (!m.isMesh) return;
      if (look.cyber) { m.material = this.cyber!; return; }
      const original = (m.userData.own ??= m.material === this.cyber
        ? new THREE.MeshStandardMaterial({ color: m.userData.c0 })
        : m.material) as THREE.MeshStandardMaterial;
      if (environment && !m.userData.driveLit) {
        // 같은 렌더러가 바로 다음에 관제 타일을 그려도 원래 조명으로 돌아간다.
        const lit = original.clone();
        lit.envMap = environment;
        lit.envMapIntensity = 1.8;
        m.userData.driveLit = lit;
      }
      const mat = (m.material = environment ? m.userData.driveLit as THREE.MeshStandardMaterial : original);
      mat.color.copy(padBodyCol(look.pad, m.userData.c0)); mat.emissive?.setHex(0x000000);
    });
    if (look.cyber) return;
    for (const [name, lvl] of Object.entries(look.hot)) {
      const n = b.root.getObjectByName(name); if (!n) continue;
      n.traverse((o) => { const m = o as THREE.Mesh; if (!m.isMesh) return;
        if (m.parent === n || o === n || !/_(hip|thigh|calf)$/.test(m.parent?.name || '')) { const mat = m.material as THREE.MeshStandardMaterial; mat.color.setHex(HOT[lvl] ?? 0xffffff); if (mat.emissive) { mat.emissive.setHex(HOT[lvl] ?? 0); mat.emissiveIntensity = 0.25; } } });
    }
  }
  private drawn = 0; private keep = new Map<string, number>();
  private frame(now: number) {
    if (now - this.drawn < 50) return;   // 칸이 많아도 초당 20 번까지
    this.drawn = now;
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now; this.t += dt;
    const r = this.r!, b = this.body;
    if (this.cyber) { const k = simLook(lightNow()); this.cyber.uniforms.t.value = this.t; this.cyber.blending = k.blend; this.cyber.uniforms.col.value.setHex(k.col); }
    // 밝은 판: 현장 재질 · 땅 쪽 빛을 밝음 1 흰 점토 결로(타일 바탕은 u5.css .proto.light .cv)
    const light = lightNow();
    // 현장 위(임무 중) 빛: 현장 점토가 검게 죽지 않게 하늘 빛을 올린 옛 값. 점 바닥 칸은 판마다 나눈 로봇 라이팅(lightRobot) · 칸마다 아래에서 고름
    const siteLight = () => { this.hemi.color.setHex(0xdfe8f0); this.hemi.groundColor.setHex(light ? 0xc8cfcb : 0x0c0f14); this.hemi.intensity = light ? 2.4 : 0.9; this.key.intensity = 2.2;
      for (const [l, k, c] of this.rims) { l.color.setHex(light ? 0xffffff : c); l.intensity = light ? k * 0.7 : k; } };
    // 밝은 판: 민트 · 파랑 테두리 빛은 흰 빛으로 바꿔(벽이 물들지 않게) 카메라 쪽 면을 밝히고, 하늘 빛을 올려 흰 점토가 검게 죽지 않게
    if (this.site) toneSite(this.site, light);
    if (this.sims && this.site && this.sims.parent !== this.site) this.site.add(this.sims);
    if (this.sims && this.simLit !== light) { this.simLit = light; tintSimBoxes(this.sims, accentOf()); }
    const big = this.fitAll(r);
    for (const v of this.views) {
      const w = v.c.clientWidth, h = v.c.clientHeight;
      if (!w || !h) continue;
      const look = v.look(), dpr = Math.min(2, devicePixelRatio || 1);
      if (v.c.width !== Math.round(w * dpr)) { v.c.width = Math.round(w * dpr); v.c.height = Math.round(h * dpr); }
      const ctx = v.c.getContext('2d'); if (!ctx) continue;
      if (look.video && (('videoWidth' in look.video && look.video.videoWidth) || ('width' in look.video && !('videoWidth' in look.video) && look.video.width))) {
        ctx.drawImage(look.video, 0, 0, v.c.width, v.c.height); continue;   // 시뮬 영상이 오면 그것을 먼저
      }
      // 렌더러는 가장 큰 칸 크기로 한 번만 잡고(fitAll) 칸마다 그 왼쪽 아래 w × h 영역에만 그린다
      r.setViewport(0, 0, w, h); r.setScissor(0, 0, w, h); r.setScissorTest(true);
      // 시점: 시안 go2view (뒤 = yaw π · REAR_DIST 2.0 m(0db6092c) · 높이 0.55, 정면 = yaw 0 · 1.25 m). 현장은 로봇 자리 · 방향의 반대로 옮겨 로봇이 늘 가운데
      const dist = look.front ? look.frontDist ?? FRONT_DIST : REAR_DIST;
      let yaw = look.front ? 0 : Math.PI, ty = aimY(look), turning = false;
      const calm = look.sideAt != null && calmMotion();
      if (look.sideAt != null) {
        const want = STAGE_ANG[look.front ? 'front' : 'follow'];
        const since = Math.max(v.sideFrame ?? now, look.sideAt);
        const angle = camAngStep(v.sideAngle ?? want, want, Math.max(0, now - since) / 1000);
        turning = Math.abs(angle - want) > 1e-3;
        v.sideAngle = turning ? angle : want;
        if (calm && look.sideAt >= (v.sideFrame ?? now)) v.rot0 = null;
        v.sideFrame = now;
        yaw = v.sideAngle - Math.PI;   // 로봇 보기와 같은 방향으로 돈다(+z = Front).
        if (look.pose) ty = THREE.MathUtils.lerp(SITE_AIM, BODY_AIM, v.sideAngle / Math.PI);
      }
      this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
      // 현장 = 그 로봇 지도 안 실제 자리 · 방향(서버 위치 · yaw 를 보간). 로봇은 늘 가운데 · 시점은 뒤쪽 위 그대로라 걷고 돌면 현장이 지나가고 돈다
      const to = look.pose ? look.predict?.() ?? look.pose : null;
      v.at = to ? follow(v.at, to, dt) : null;
      const p = v.at;
      const st = p && !look.bare ? this.siteFor(look.model) : null;
      this.mount(st);
      if (st && st !== this.site) toneSite(st, light);   // 판 모형(지형 코스)도 공장 현장과 같은 판 색(dressModel)
      const ly = layers(!!p, !!st); this.world.visible = ly.world; this.grid.visible = ly.dots;
      if (this.pads) this.pads.forEach((p, i) => { p.charge.visible = ly.dots && look.pad === 'charge' && i === +light; p.check.visible = ly.dots && look.pad === 'check' && i === +light; });
      if (this.pads && look.pad) { padFlow(this.pads[+light][look.pad], this.t); padRes(this.pads[+light][look.pad], w, h); }   // 흐름(팀장 11/30 03:25 · 박 계단 대신 이어서 오름) · 굵은 줄: 칸 크기(css px)
      if (p) { this.world.rotation.set(0, -p.rot, 0); this.world.position.set(0, 0, 0); this.world.updateMatrix();
        const off = new THREE.Vector3(-p.x, 0, -p.z).applyAxisAngle(new THREE.Vector3(0, 1, 0), -p.rot); this.world.position.copy(off);
        // 발밑 바닥 윗면(길 0.10 · 계단 · 상자 위): 몸뿐 아니라 시점(카메라 · 보는 점 · 가림 광선 머리)도 함께 올림. 안 올리면 상자 · 계단 위 로봇의 뒤 카메라가 0.55 m 그대로라 계단 몸통 안(지형 코스 12/04)
        v.ground = st ? groundAt(v.ground, p, st, () => { this.world.updateMatrixWorld(true); return siteFloor(st, look.model ? MODEL_FLOOR_FROM : 5); }) : undefined;
      } else v.ground = undefined;
      const lift = v.ground?.y ?? 0; ty += lift;
      this.cam.position.set(Math.sin(yaw) * dist, 0.55 + lift, Math.cos(yaw) * dist); this.cam.lookAt(0, ty, 0);
      if (p) {
        // 가림 광선은 자리나 시점이 충분히 움직였을 때와 전환이 끝났을 때 다시 쏜다.
        const q = v.ray;
        if (st && (!q || Math.abs(yaw - q.yaw) > (turning ? 0.2 : 0) || Math.hypot(p.x - q.x, p.z - q.z) > 0.2 || Math.abs(Math.atan2(Math.sin(p.rot - q.rot), Math.cos(p.rot - q.rot))) > 0.2 || Math.abs(lift - q.floor) > 0.05))
          v.ray = { x: p.x, z: p.z, rot: p.rot, yaw, floor: lift, ...camPull(this.world, this.cam.position, lift) };
        const k = v.ray?.k ?? 1, up = v.ray?.up ?? 0, head = HEAD.clone(); head.y += lift;
        if (up) this.cam.position.y += up;
        if (k < 1) this.cam.position.sub(head).multiplyScalar(k).add(head);
        if (k < 1 || up) this.cam.lookAt(0, ty, 0);
      } else v.ray = undefined;
      let orb = look.orbit;
      if (look.hold && p) { if (v.rot0 == null) v.rot0 = p.rot; orb = { ...(orb ?? ORBIT0), az: (orb ?? ORBIT0).az + heldAz(p.rot, v.rot0) }; }
      else if (v.rot0 != null) { const d = p ? heldAz(p.rot, v.rot0) : 0; v.rot0 = null; if (d) { look.bake?.(d); orb = { ...(orb ?? ORBIT0), az: (orb ?? ORBIT0).az + d }; } }
      if (orb && orb !== ORBIT0) { const o = orbitCam({ cam: this.cam.position.clone(), look: new THREE.Vector3(0, ty, 0) }, orb); this.cam.position.copy(o.cam); this.cam.lookAt(o.look); }
      if (!calm && look.fly != null && now - look.fly < FLY_MS) { const f = flyCam((now - look.fly) / FLY_MS, this.cam.position.clone(), new THREE.Vector3(0, ty, 0)); this.cam.position.copy(f.at); this.cam.lookAt(f.look); }
      this.gm.uniforms.col.value.setHex(look.cyber && !look.driveLight ? SIM : 0x00c389).lerp(new THREE.Color(0xffffff), 0.4);   /* 로봇 탭(driveLight)은 바닥 한 꼴(팀장 12/03 04:55 · 관제 타일 시뮬 칸은 그대로) */
      this.gm.uniforms.off.value = p ? -p.travel : look.walk ? -this.t * 0.45 : 0;   // 자리가 있으면 실제로 간 거리만큼, 없으면 시안 걷기 흐름
      if (b) {
        this.paint(b, look, driveEnvironment(light, look.driveLight));
        // 현장 위면 발밑 바닥 윗면(길 0.10 · 포장 0.06)에 세움 · 점 바닥이면 0
        poseBody(b, { ...look, floor: v.ground?.y ?? 0 }, this.walk, this.t, this.keep, v.pose ??= {});   // 엎드림은 로봇 탭과 같은 바닥 맞춤(go2view ground · 꼭짓점 기준 최저점 y = 0)
      }
      if (this.cyber) { this.cyber.uniforms.site.value = ly.world ? 1 : 0; this.cyber.blending = ly.world ? THREE.NormalBlending : simLook(light).blend; }
      let rl = robotLight(light); if (ly.world) siteLight(); else rl = lightRobot(light, this.hemi, this.key, this.rims);
      if (!ly.world) greyPadBody(greyPad(look.pad) && !look.cyber, this.hemi, this.rims);   // 점검 몸만 회색(테두리 빛 뺌) · 충전은 보통 라이팅
      (this.floor.material as THREE.ShaderMaterial).uniforms.op.value = light && ly.dots ? LIGHT_FLOOR.op : 0;
      r.toneMappingExposure = ly.world ? TEX_LOOK[light ? 'light' : 'dark'].exp + 0.15 : rl.exp;   // 현장 위: 지도 보기 질감판 노출(어둠 0.72 · 밝음 0.9)보다 조금 밝게(로봇이 묻히지 않게) · 점 바닥은 그대로
      this.drawGoal(v, look);
      r.setClearColor(0x000000, 0); r.clear();
      r.render(this.scene, this.cam);
      this.cam.updateMatrixWorld(); this.world.updateMatrixWorld();
      v.snap ??= { cam: new THREE.Matrix4(), projInv: new THREE.Matrix4(), world: new THREE.Matrix4(), site: false, obj: null };
      v.snap.cam.copy(this.cam.matrixWorld); v.snap.projInv.copy(this.cam.projectionMatrixInverse); v.snap.world.copy(this.world.matrixWorld); v.snap.site = ly.world; v.snap.obj = st;
      const pr = r.getPixelRatio();
      // 옮겨 그리기 전에 GL 명령을 밀어 냄: 안 하면 2D 칸이 덜 그려진 버퍼를 가져가 로봇 조각이 판마다 빠짐(격리 12/04 04:17 실측 · 세 판 주기 0 / 4 천 / 2 만 2 천 픽셀 → flush 뒤 매 판 2 만 2 천)
      r.getContext().flush();
      ctx.clearRect(0, 0, v.c.width, v.c.height); ctx.drawImage(r.domElement, 0, (big.h - h) * pr, w * pr, h * pr, 0, 0, v.c.width, v.c.height);
    }
  }
  /** 칸마다 크기가 달라(큰 칸 · 작은 칸) 칸마다 setSize 하면 프레임마다 캔버스 버퍼를 새로 만들어 주 스레드를 붙잡았다
   *  (운영 5195 관제 프로파일: 40 초 중 setSize 가 대부분 · 기록 탭으로 넘어가는 것도 54 초 늦음 · 12/03 17:44).
   *  가장 큰 칸 크기가 바뀔 때만 한 번 맞춘다 */
  private fitAll(r: THREE.WebGLRenderer) {
    let w = 0, h = 0;
    for (const v of this.views) { w = Math.max(w, v.c.clientWidth); h = Math.max(h, v.c.clientHeight); }
    const dpr = Math.min(2, devicePixelRatio || 1), fit = `${w}x${h}@${dpr}`;
    if (w && h && this.fit !== fit) { r.setPixelRatio(dpr); r.setSize(w, h, false); this.fit = fit; }
    return { w, h };
  }
}

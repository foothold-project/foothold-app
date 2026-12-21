// 조종 화면 라이다 칸 3D(11-19 RB-LIDAR-3D · 11-20 RB-UNITREE-LOOK-WEB = Unitree 앱 조종 화면처럼): drivemedia 가 준 xyz 를 그대로(frame map·odom = 그 기준 자리) three 로 그린다. lidar_link(raw 센서 좌표)만 lidarmount.ts 로 몸(base_link) 좌표로 한 번 바꿔 그린다(11-26 RB-LIDAR-RAW-MOUNT).
// look = 'points'(라이다 — 작은 점 그대로, 11-20 RB-UNITREE-LOOK-FIX 로 되돌림) · 'boxes'(«상자» 보기 — 점 하나 = 5 cm 상자(CELL_M), InstancedMesh, 면 무늬로 가장자리 선).
// 색 = 둘 다 바닥부터 높이(heightcolor.ts 한 표 — 바닥 회남색, 0.1~1.2 m 촘촘히, 11-25 RB-LIDAR-COLOR). look 이 바뀌어도 WebGL 은 그대로(묶음만 바꿈).
// 반투명 회색 Go2(go2model.tsx 메시, 못 받으면 상자 그림)를 로봇 자리에 — go2 = 받은 관절각·기울기(go2Pose, 2 Hz 판마다 따라 움직임), 없으면 선 자세(말 없음 · 팀장 12/03 18:52 「자세가 없으면 모형을 그냥 서 있게 두고 말은 하지 않음」). 기본 시점 = 로봇 뒤 2 m 위에서 따라가기(로봇이 돌면 같이 돎). 끌기 · 한 손가락 = 둘레 돌림, 휠 · 두 손가락 = 확대(orbit3.ts · 로봇 탭 가운데 3D 와 같은 셈 · W73). 손댄 몫은 기본 시점 위의 차라 자세가 바뀌어도 그대로 따라감 · 「뒤 2 m」(RearBack) 로 컷 없이 되돌림.
// 실기(real)면 몸 자리 · 방향 · 기울기 · 관절을 steady.ts 로 한 번 거른다(W71 떨림 거르기 · 몸과 점 기울기 · 카메라가 같은 값).
// 궤적 선은 그리지 않는다(Unitree 앱과 같음 — 위에서 본 그림에만). 받은 판이 바뀔 때만 버퍼를 다시 채우고, 그리기는 바뀐 때만(끌기·판·크기). 탭이 숨었거나 칸이 화면 밖·크기 0 이면 멈추고, 돌아오면 최신 판으로 한 번. 그림만 — 명령 0.
// 닫을 때 WebGL 문맥을 바로 놓는다(forceContextLoss) — 3D↔위에서를 여러 번 바꿔도 문맥이 쌓여 다른 3D 그림이 꺼지지 않게.
// 11-20 RB-UNITREE-LOOK-FIX(RV-460 1·2): 상자는 BLOCK 개씩 나눈 InstancedMesh 묶음 — 채우기·GPU 올리기를 한 프레임 SLICE_MS·BLOCK_UP 묶음까지만 하고 다음 프레임으로 넘긴다
// (처음 열기·보기 전환·판 갱신·크기 바뀜 모두 같은 길). 바뀐 묶음만 다시 올린다. 셰이더는 compileAsync 로 기다린다. 상한은 칸 크기가 바뀔 때마다 다시 정한다.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import * as THREE from 'three';
import { ORBIT0, ORBIT_PHI, dragOrbit, orbitBack, orbitCam, type Orbit3 } from './orbit3';
import { RearBack } from './rearback';
import { bindGoalPress } from './screens/u4/goalview';
import { rollPitch, steadyPose, tiltWxyz } from './steady';
import { CELL_M, type DriveFeed, type Pose } from './drivemedia';
import { bodyLift, go2Body, loadGo2, tiltOf, type Pose as Go2Pose } from './go2model';
import { HEX, LEGEND_BG, N, TOP_M, levelOf } from './heightcolor';
import { inBase } from './lidarmount';
import { meshEpoch, parseLiveMesh } from './livesplat';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
/** 실시간 메시 선틀 굵기(화면 px) · 선틀이 뜬 동안 라이다 점 불투명도 (Codex 12/06 재검수 막음 1: 폰 844×390 에서 벽 윤곽이 점에 묻힘) */
const WIRE_PX = 2.4, WIRE_DOT_OPACITY = 0.35;

/** 그릴 상자 상한(작은 칸 · 폰 크기 칸 · 큰 칸) — 넘으면 고르게 솎는다. 칸의 짧은 변이 SMALL_PX 미만이면 작은 칸(폰 직결 작은 창 포함), PHONE_PX 미만이면 폰 크기(runs/qa-rb-unitree-look-web 측정표) */
export const CAP_SMALL = 20_000, CAP_PHONE = 60_000, CAP_BIG = 200_000, SMALL_PX = 180, PHONE_PX = 500;
export const capFor = (small: boolean, w: number, h: number) => (small || Math.min(w, h) < SMALL_PX ? CAP_SMALL : Math.min(w, h) < PHONE_PX ? CAP_PHONE : CAP_BIG);
/** 나눠 그리기: 묶음 하나 = BLOCK 상자(행렬 1 MB). 한 프레임에 채우기 SLICE_MS ms · GPU 로 올리는 묶음 BLOCK_UP 개까지(runs/qa-rb-unitree-look-fix 측정표)
 *  ponytail: 고정 예산 — 느린 기기에서 한 묶음이 SLICE_MS 를 넘으면 BLOCK 을 줄인다 */
export const BLOCK = 16_384, SLICE_MS = 8, BLOCK_UP = 2;
const TRAIL_MS = 2500, TRAIL_SCANS = 5, TRAIL_POINTS = 800;
/** 바닥 = 로봇 z + FLOOR_DZ(m). 로봇 z = frame odom 판의 pose z(agent: rt/utlidar/robot_odom, 없으면 sport position — 몸통 자리, 선 Go2 ≈ 바닥 위 0.3 m),
 *  frame lidar_link(pose 없음)면 점을 몸 좌표로 바꾼 뒤라 몸(base_link) 원점 0. agent 지도 만들기의 floor_z(첫 pose z − 0.3, SLAM-MAPPING.md)와 같은 값. 엎드리면 몸통이 내려가 바닥 색이 위로 밀린다.
 *  ponytail: 상수 하나 — 실기에서 바닥 색이 바닥 띠(heightcolor BANDS 첫 줄)에 안 들어오면 이 값을 고친다 */
export const FLOOR_DZ = -0.3;
/** 바닥 = 로봇 z − 지금 몸 높이(go2model bodyLift · 받은 관절각 · 기울기). 엎드림(약 0.07~0.11 m) · 앉음에서 격자가 점 바닥에 붙게(팀장 12/08 「라이다가 떠 있음」).
 *  그린 격자에만 쓴다: 점 거르기 · 색 · 우클릭 목표 · 지도는 FLOOR_DZ 그대로(Codex 19:12 막음 · 점 수 · 목표 좌표 fbd487034 와 같게).
 *  실기(real)만: 시뮬 · 데모 판은 자리 z 를 바닥 + 0.3 으로 만들어 보냄(simsense useSimLidar) → 옛 값. 선 자세(몸 FLOOR_HI m 이상)와 자세 없음도 옛 FLOOR_DZ 그대로(선 그림 회귀 0) · FLOOR_LO ~ FLOOR_HI 사이는 이어서 바뀜(일어서는 동안 격자가 튀지 않게) */
export const FLOOR_LO = 0.22, FLOOR_HI = 0.28;
/** 자세가 바뀔 때 격자가 새 바닥으로 옮겨 가는 시간(s · 한 번에 뛰지 않게) */
export const SINK_S = 0.3;
/** 새 관절 표본(관절 배열이 바뀜)이 이만큼(ms) 넘게 없으면 격자만 기본 높이(FLOOR_DZ)로 SINK_S 동안 돌아간다. 모형 자세는 poseLast 규칙대로 마지막 값 그대로(Codex 19:21 막음) */
export const JOINT_STALE_MS = 500;
/** 격자 바닥(로봇 z 기준 m). 마지막 새 관절 표본 뒤 age(ms)가 JOINT_STALE_MS 를 넘으면 기본값 */
export function floorDz(go2: Go2Pose, real: boolean, age = 0): number {
  const h = real && age <= JOINT_STALE_MS ? bodyLift(go2) : null;
  if (h == null || h >= FLOOR_HI) return FLOOR_DZ;
  if (h <= FLOOR_LO) return -Math.max(h, 0);
  return -(FLOOR_LO + (h - FLOOR_LO) / (FLOOR_HI - FLOOR_LO) * (-FLOOR_DZ - FLOOR_LO));
}
/** 그린 바닥(격자)보다 이만큼(m) 더 아래 점은 라이다 칸에 그리지 않는다(팀장 12/03 23:10 「바닥 아래로 산란」). 실기 Go2 X 판(lidar_link)에서 바닥 면 아래로
 *  흩어진 점 = 바닥 · 반사면 다중 반사 잡음과 몸 기울기 몫(lidar-floor-2311 기록). 그리기에서만 빼고 받은 판 · 지도 · 스캔 자료는 그대로 */
export const BELOW_FLOOR_M = 0.1;
/** 높이 단계별 색(three 선형 RGB) — 점·상자 같은 표(heightcolor.ts) */
export const LUT = (() => { const t = new Float32Array(N * 3), c = new THREE.Color(); HEX.forEach((h, i) => c.set(h).toArray(t, i * 3)); return t; })();
/** 그 단계 색(sRGB 0..255) — 위에서 본 그림(2D 화소)용 */
export const rgbOf = (k: number) => [1, 3, 5].map((i) => parseInt(HEX[k].slice(i, i + 2), 16));
/** 모서리 점(feed.edge 양수, 11-25 RB-LIDAR-EDGEWEB) — 높이 색은 그대로 두고:
 *  점·위에서 본 그림 = 큰 점(EDGE_PX, 보통 1.5)을 테두리 색(ringOf — 칸 글자색: 다크 밝음·라이트 어두움)으로 먼저 깔고 가운데에 보통 점 = 테두리 두른 점,
 *  상자 = EDGE_SCALE 배 상자를 높이 색에서 흰색 쪽으로 EDGE_LIFT 만큼 밝게(상자는 면 무늬 선이 있어 밝은 바탕에서도 보임).
 *  ponytail: 고정 값 — 실기 화면에서 모서리가 너무 굵거나 묻히면 이 셋을 고친다 */
export const EDGE_LIFT = 0.5, EDGE_PX = 4.5, EDGE_SCALE = 1.6;
export const EDGE_LUT = LUT.map((v) => v + (1 - v) * EDGE_LIFT);
/** 테두리 색 = 그 칸의 글자색(테마 따라 바뀜, 못 읽으면 흰색) */
export const ringOf = (el: Element) => new THREE.Color().setStyle(getComputedStyle(el).color || '#ffffff');
/** 5 cm 칸 가운데(버퍼 f32 와 같은 값) */
const cellOf = (u: number) => Math.fround((Math.floor(u / CELL_M) + 0.5) * CELL_M);

/** 버퍼 채우기: n 개 중 cap 이하로 고르게 솎아 솎은 순번 [from, to) 만 버퍼 앞에서부터 채운다. [채운 수, 앞 내용과 달라졌나]
 *  box = 상자(5 cm 칸 가운데 자리 — 상자 하나당 16칸 행렬의 이동 자리 12·13·14), 아니면 점(받은 자리 그대로 x·y·z) */
/** zs = 높이 색 눈금 배율(1 = 색표 그대로 0 ~ TOP_M m · wide 는 쌓은 점 높이 범위를 색표 하나에 펼침 · heightSpan) · fd = 바닥 띠 밝기(wide WIDE_FLOOR · 색 값은 그대로 어둡게만) */
export function fillRange(mat: Float32Array, col: Float32Array, xyz: Float32Array, n: number, cap: number, floor: number, from: number, to: number, box = true, zs = 1, fd = 1): [number, boolean] {
  const step = Math.max(1, Math.ceil(n / cap)), end = Math.min(to, cap, Math.ceil(n / step)), w = box ? 16 : 3, at = box ? 12 : 0;
  const snap = (u: number) => (box ? cellOf(u) : u);   // 버퍼(f32)와 같은 값으로 비교
  let m = 0, diff = false;
  for (let j = from; j < end; j++) {
    const i = j * step, z = xyz[i * 3 + 2];
    if (z < floor - BELOW_FLOOR_M) continue;   // 바닥 아래 잡음은 그리지 않음
    const k = levelOf(floor + (z - floor) * zs, floor) * 3, o = m * w + at;
    const x = snap(xyz[i * 3]), y = snap(xyz[i * 3 + 1]), h = snap(z);
    if (mat[o] !== x || mat[o + 1] !== y || mat[o + 2] !== h || col[m * 3] !== Math.fround(LUT[k] * (k ? 1 : fd)) || col[m * 3 + 1] !== Math.fround(LUT[k + 1] * (k ? 1 : fd)) || col[m * 3 + 2] !== Math.fround(LUT[k + 2] * (k ? 1 : fd))) diff = true;
    mat[o] = x; mat[o + 1] = y; mat[o + 2] = h;
    const d = k ? 1 : fd;
    col[m * 3] = LUT[k] * d; col[m * 3 + 1] = LUT[k + 1] * d; col[m * 3 + 2] = LUT[k + 2] * d;
    m++;
  }
  return [m, diff];
}
/** 모서리 층 채우기: edge[i] 가 양수인 점만 앞에서부터(BLOCK 까지 — 라이다 한 판은 4000 점 이하), 자리는 fillRange 와 같고
 *  색은 ring(선형 RGB — 점의 테두리 색) 또는 없으면 EDGE_LUT(상자 — 밝힌 높이 색). 채운 수 */
export function fillEdges(mat: Float32Array, col: Float32Array, xyz: Float32Array, n: number, edge: Uint8Array, floor: number, box: boolean, ring?: ArrayLike<number>) {
  const w = box ? 16 : 3, at = box ? 12 : 0;
  let m = 0;
  for (let i = 0; i < Math.min(n, edge.length) && m < BLOCK; i++) {
    if (!edge[i] || xyz[i * 3 + 2] < floor - BELOW_FLOOR_M) continue;
    const o = m * w + at, k = levelOf(xyz[i * 3 + 2], floor) * 3;
    for (let a = 0; a < 3; a++) { mat[o + a] = box ? cellOf(xyz[i * 3 + a]) : xyz[i * 3 + a]; col[m * 3 + a] = ring ? ring[a] : EDGE_LUT[k + a]; }
    m++;
  }
  return m;
}
/** 한 버퍼에 다 채우기(채운 수) */
export const fillBoxes = (mat: Float32Array, col: Float32Array, xyz: Float32Array, n: number, cap: number, floor: number) => fillRange(mat, col, xyz, n, cap, floor, 0, cap)[0];

/** 면 무늬: 흰 바탕 + 가장자리 어두운 선 — 상자 색을 곱해 상자마다 테두리가 보인다(screens/voxel3d.tsx 도 씀) */
export function edgeTexture(line = 'rgba(0,0,0,0.55)') {
  const c = document.createElement('canvas'); c.width = c.height = 16;
  const g = c.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 16, 16);
  g.strokeStyle = line; g.lineWidth = 2; g.strokeRect(1, 1, 14, 14);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.LinearFilter;
  return t;
}

/** 로봇 자리: pose 가 있으면 그것, lidar_link(몸 좌표로 바꾼 한 장 — inBase)면 몸 원점, 그 밖(pose 없는 map)은 모름 */
export const robotOf = (f: DriveFeed): Pose | null => f.pose ?? (f.frame === 'lidar_link' ? { x: 0, y: 0, z: 0, yaw: 0 } : null);
/** 배경 3DGS 를 보일 판: 오돔 자세가 있거나, 실기이고 라이다 판을 아직 하나도 못 받음(Go2 를 오돔 원점에 둔 그대로 · Codex final5b 폰 지도).
 *  몸 좌표 판(lidar_link) · 자세 없는 지도 판은 맞출 수 없어 숨김 */
/** 배경 3DGS 틀의 자리(장면 = 오돔 틀): 위치 m · z 축 둘레 yaw rad */
export type SplatAt = { x: number; y: number; z: number; yaw: number };
export const splatShown = (f: DriveFeed, real: boolean) => !!f.pose || (real && !f.frame);
/** 3인칭 시점: 로봇 뒤 BACK m(「뒤 2 m」 · W73) · 위 UP m 에서 로봇 앞 AHEAD m 를 본다 */
export const BACK = 2, UP = 1.6, AHEAD = 1.5;   // 큰 칸 · 작은 칸 · 마운트 · 맞바꿈 · 앞 / 뒤 단추 모두 이 상수 하나(팀장 12/03 19:26)
/** 넓게(wide · A3 로봇 탭 큰 라이다 칸): 점은 조금 크게 · 바닥 띠 어둡게. 기본 시점은 작은 칸과 같은 뒤 2 m(팀장 12/03 14:34 5 · 옛 뒤 12 m 위 18 m) */
const WIDE_DOT = 2.2, WIDE_FLOOR = 0.3;
/** wide 높이 색 눈금: 바닥 위 점 높이 95 % 를 색표 끝(TOP_M)에 맞춤(공장 배관 · 탱크 10 m 넘어도 층마다 색이 갈림 · 실내는 그대로) */
export function heightSpan(xyz: Float32Array, n: number, floor: number) {
  const h: number[] = [], step = Math.max(1, Math.floor(n / 4000));
  for (let i = 0; i < n; i += step) { const z = xyz[i * 3 + 2] - floor; if (z > 0.1) h.push(z); }
  if (h.length < 20) return 1;
  h.sort((a, b) => a - b);
  return TOP_M / Math.max(TOP_M, h[Math.floor(h.length * 0.95)]);
}
/** like(작은 칸과 같은 그림 · 팀장 12/03 17:55 「큰 칸이 작은 칸과 똑같이」 · mai 18:27 반려): 작은 칸 크기 [w, h] 를 주면 큰 칸은
 *  가로 화각을 작은 칸과 같게(세로 화각을 칸 비율만큼 넓힘) · 점 크기를 칸 너비 비율만큼 키운다 → 점 덩어리 · 로봇 모형이 칸에서 차지하는 몫과 점의 빽빽함이 작은 칸 그대로 */
export const FOV = 55, DOT = 1.5;
/** 바닥 격자(z = 0 면 · 1 m 칸 · 가로 · 세로 ±half m). GridHelper 는 한 줄이 판 끝에서 끝까지라 카메라 뒤를 지나는 줄(로봇 뒤 2 m 시점의 앞뒤 줄)이
 *  ANGLE(GL · EGL) 에서 통째로 빠져 가로줄만 남았다(지도 다듬기 32 · P51 격자 그림). 칸마다 짧은 선으로 그려 뒤로 지나는 몫만 빠지게 */
export function cellGrid(half: number, color: number) {
  const v: number[] = [];
  for (let k = -half; k <= half; k++) for (let a = -half; a < half; a++) v.push(a, k, 0, a + 1, k, 0, k, a, 0, k, a + 1, 0);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color }));
}
export function likeView(like: readonly [number, number], w: number, h: number) {
  const half = Math.atan(Math.tan((FOV / 2) * Math.PI / 180) * (like[0] / like[1]));   // 작은 칸의 가로 반화각
  return { fov: (2 * Math.atan(Math.tan(half) / (w / h)) * 180) / Math.PI, k: w / like[0] };
}
/** 우클릭 목표점(팀장 12/03 18:56 「라이다 칸도 다른 3D 칸과 같은 조작」): 칸 안 비율 자리(nx · ny 0~1)의 광선이 바닥(floorZ · 그린 격자 높이)에
 *  닿는 곳을 로봇 기준 앞(fwd) · 왼쪽(left) m 로. 라이다 판 틀(odom · map · lidar_link)과 상관없이 로봇 자리에서 잰 몫이라 부르는 쪽이 지도 위치에 얹는다. 바닥에 닿지 않으면 null */
export function floorPick(cam: THREE.PerspectiveCamera, nx: number, ny: number, floorZ: number, r: Pose) {
  cam.updateMatrixWorld();
  const o = cam.position.clone(), d = new THREE.Vector3(nx * 2 - 1, 1 - ny * 2, 0.5).unproject(cam).sub(o).normalize();
  if (d.z > -1e-6) return null;
  const t = (floorZ - o.z) / d.z, dx = o.x + d.x * t - r.x, dy = o.y + d.y * t - r.y, c = Math.cos(r.yaw), s = Math.sin(r.yaw);
  return t > 0 ? { fwd: c * dx + s * dy, left: -s * dx + c * dy } : null;
}
/** «위» 높이 · «3D» 비스듬히 보는 거리(m) */
const TOP_H = 12, ISO = 5;

/** 색 범례(작게) — «바닥 · 1 m · 2 m+», 점·상자 같은 막대. edge = 이 판에 모서리 정보가 있으면 «모서리» 한 줄(범례 바탕은 다크·라이트 모두 어두운 반투명 — quad.css) */
export const HeightLegend = ({ style, look = 'points', edge = false }: { style?: CSSProperties; look?: Look; edge?: boolean }) => <div className="qd-legend" aria-label="높이 색 범례" data-height-legend={look} style={style}>
  <div style={{ height: 8, borderRadius: 2, background: LEGEND_BG }} />
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><span>바닥</span><span>1 m</span><span>{TOP_M} m+</span></div>
  {edge && <div data-edge-legend style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
    <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: HEX[20], boxShadow: '0 0 0 2px currentColor' }} /><span>모서리 · 테두리·크게</span></div>}
</div>;

/** chase = 로봇 뒤에서 앞을(따라감), top = 로봇 바로 위에서 내려다봄(따라감), free = 그 자리에 머묾. 셋 다 손댄 몫(Orbit3)을 위에 얹는다 */
type Mode = 'chase' | 'free' | 'top';
/** 바로 위 시점(극각 약 0.001)도 끌어 돌릴 수 있게 극각 아래 끝을 낮춤 */
const TOP_PHI = [1e-3, ORBIT_PHI[1]] as const;
/** z 위(라이다) ↔ y 위(orbit3 · three Spherical) */
const toY = (p: THREE.Vector3) => new THREE.Vector3(p.x, p.z, -p.y), fromY = (p: THREE.Vector3) => new THREE.Vector3(p.x, -p.z, p.y);
/** 시점 단추 셋(U1-08): 이름 · 눌림으로 보일 모드 */
const VIEWS: [string, Mode[]][] = [['따라', ['chase']], ['위', ['top']], ['3D', ['free']]];
export type Look = 'points' | 'boxes';
/** three 가 만들 때(init)·무늬 첫 올리기(이방성)에 부르는 확장 — 문맥 다음 작업에서 미리 불러 둔다(RV-466 2 성능 기록) */
const EXTS = ['EXT_color_buffer_float', 'WEBGL_clip_cull_distance', 'OES_texture_float_linear', 'EXT_color_buffer_half_float', 'WEBGL_multisampled_render_to_texture', 'WEBGL_render_shared_exponent', 'EXT_texture_filter_anisotropic'];
/** 상자 묶음 하나 분량의 단위 행렬(한 번만 만들고 묶음마다 복사) */
let unitM: Float32Array | null = null;
const unit = () => { if (!unitM) { unitM = new Float32Array(BLOCK * 16); for (let i = 0; i < unitM.length; i += 16) unitM[i] = unitM[i + 5] = unitM[i + 10] = unitM[i + 15] = 1; } return unitM; };
/** 몸 좌표 판(lidar_link → inBase · 시뮬 body)은 점이 몸과 함께 기울어 있다: 모형을 받은 기울기로 세우면(lean) 점도 같은 기울기로 돌려 바닥 · 벽이 바로 서게(W61).
 *  방향(yaw)은 몸 좌표라 이미 점에 들어 있음(로봇이 돌면 둘레가 돎) · odom · map 판(pose 있음)은 점이 이미 세계 기준이라 돌리지 않음. 자세가 없으면 그대로 */
export function cloudTilt(f: Pick<DriveFeed, 'frame' | 'pose' | 'body'>, go2: Go2Pose): THREE.Quaternion {
  return go2 && !f.pose && (f.frame === 'lidar_link' || f.body) ? tiltOf(go2.wxyz) : new THREE.Quaternion();
}
/** 받은 자세가 값까지 같은가(go2Pose 는 그릴 때마다 새 객체) */
const samePose = (a: Go2Pose, b: Go2Pose) => a === b || (!!a && !!b && a.q.every((x, i) => x === b.q[i]) && a.wxyz.every((x, i) => x === b.wxyz[i]));
/** 묶음 하나(상자 InstancedMesh 또는 점 Points): pos·col = 채울 버퍼, k = 그리는 수, set = 수 바꾸고 GPU 로 다시 올림 표시 */
type Blk = { o: THREE.Object3D; pos: Float32Array; col: Float32Array; k: number; set: (k: number) => void; free: () => void };
/** ratio = 그리는 픽셀 비율 상한(기본 2 — 그대로). 실기 직결 조종은 1: 큰 화면 교환 때 다시 그리는 비용이 조종 명령 주기를 막지 않게(RV-455 1).
 *  legend = 칸 안 색 범례(작은 칸이 아니면 기본으로). views = 시점 단추 셋(따라 · 위 · 3D, U1-08). 「보기」 줄이 따로 있는 LidarMap · 저장 지도는 끄고 옛 «로봇 뒤에서 보기» 하나 */
/** compact = 로봇 탭 작은 칸: 점을 가리는 «센서 잔상» 단추 · «자세 정보 없음» · 높이 범례를 빼고 점만(조정 23:39). 끌기 · 상한 등 나머지는 small 과 따로 */
export function Lidar3D({ feed, small, onFail, ratio = 2, compact = false, like, legend = !small && !compact, look = 'points', go2 = null, views = true, real = false, rear = true, wide = false, goal, front = false, splat = null, splatAt = null, wire = null }: { feed: DriveFeed; small: boolean; onFail: () => void; ratio?: number; compact?: boolean; legend?: boolean; look?: Look; go2?: Go2Pose; views?: boolean; /** 실기 = 자세 떨림 거르기(steady · W71) */ real?: boolean; /** 「뒤 2 m」(RearBack) 되돌림 단추. 로봇 탭은 false(시점 = 앞 / 뒤 한 단추 · APPROVED-SIAN 15 · W180) */ rear?: boolean; /** 넓게 보기(WIDE_* · A3) */ wide?: boolean; /** 작은 칸 크기 — 이 칸을 그 칸과 같은 그림으로(likeView) */ like?: readonly [number, number]; /** 우클릭(PC) · 길게 누름(폰) 목표점: 로봇 기준 앞 · 왼쪽 m(floorPick · 바닥 밖 null). 로봇 탭 큰 3D 칸과 같은 goalview bindGoalPress */ goal?: (p: { fwd: number; left: number } | null) => void; /** 앞 보기(로봇 앞 2 m 에서 로봇을 봄) · 바뀌면 컷 없이 날아가며 손댄 몫(끌기 · 휠)을 풂. 로봇 탭 가운데 3D(RearCam)의 앞 / 뒤 한 단추와 같은 규칙 */ front?: boolean; /** 배경 3DGS(32 B 가우시안 · 로봇 오돔 틀). 지도 없는 실기의 지도 칸(livesplat.ts) · 판에 자세(frame odom)가 있을 때만 보임 */ splat?: ArrayBuffer | null; /** 배경 3DGS 틀이 장면(오돔 틀) 안에 놓인 자리. 스캔 지도 판 3DGS(지도 틀)를 지금 위치(지도) · 오돔 자세로 맞춰 깐다(팀장 12/06 17:04). 없으면 오돔 틀 그대로 */ splatAt?: SplatAt | null; /** 실시간 TSDF 메시 선틀('FHM1' · 같은 오돔 틀 · livesplat.ts useLiveMesh). 3DGS 위 반투명 선 · 3DGS 가 없어도 선틀 + Go2 */ wire?: ArrayBuffer | null }) {
  const host = useRef<HTMLDivElement>(null), cur = useRef(feed), joints = useRef(go2), [mode, setMode] = useState<Mode>('chase'), again = useRef(() => {}), aim = useRef((_: 'top' | 'free') => {}), [narrow, setNarrow] = useState(false), first = useRef(look), relook = useRef((_: Look) => {}), stance = useRef(() => {}), home = useRef(() => {}), [moved, setMoved] = useState(false), realR = useRef(real);
  realR.current = real;
  const goalR = useRef(goal), frontR = useRef(front), flip = useRef((_: boolean) => {}), splatR = useRef(splat), resplat = useRef((_: ArrayBuffer | null) => {}), wireR = useRef(wire), rewire = useRef((_: ArrayBuffer | null) => {}), restream = useRef(() => {});
  splatR.current = splat; wireR.current = wire;
  const splatAtR = useRef(splatAt), reframe = useRef(() => {}); splatAtR.current = splatAt;
  goalR.current = goal;
  const [sensorTrail, setSensorTrail] = useState<string | null>(null);
  const sensorTrailRef = useRef(sensorTrail);
  sensorTrailRef.current = sensorTrail;
  const rawStream = !small && look === 'points' && feed.frame === 'lidar_link' && feed.state === 'live' ? feed.lidarStream : undefined;
  cur.current = inBase(feed); joints.current = go2;
  const seenQ = useRef<number[] | null>(null), seenAt = useRef(-Infinity);   // 마지막 새 관절 표본(배열이 바뀐 때 · poseLast 가 붙든 값은 같은 배열)   // raw 판만 몸 좌표로(판마다 1회)
  useEffect(() => {
    // 처음 열기를 더 잘게(RV-466 2 — 성능 기록: 누른 작업 하나에 React 반영 + WebGL 문맥 + three 초기화 + Go2 입히기가 몰려 STOP 이 늦음).
    // ⓪ 누른 작업 = 칸만 ① 문맥(getContext) ② three 가 부를 확장(첫 getExtension 은 GPU 와 동기 왕복) ③ 렌더러·장면(setup) — 사이사이에 STOP·조종 입력이 끼어든다. WebGL2 자체가 없으면 곧바로 위에서 본 그림
    if (typeof WebGL2RenderingContext === 'undefined') { onFail(); return; }
    let t = window.setTimeout(() => {
      const c = document.createElement('canvas'), gl = c.getContext('webgl2', { alpha: true, depth: true, stencil: false, antialias: !small, premultipliedAlpha: true, preserveDrawingBuffer: false });   // three 기본 속성 그대로
      t = window.setTimeout(() => { EXTS.forEach((x) => gl?.getExtension(x)); t = window.setTimeout(() => { stop = setup(c, gl) ?? stop; }, 0); }, 0);
    }, 0), stop = () => {};
    return () => { clearTimeout(t); stop(); };
  }, [small]);   // eslint-disable-line react-hooks/exhaustive-deps
  /** 3D 칸 만들기(들여쓰기는 옛 useEffect 그대로) — 돌려주는 것 = 닫기. 문맥을 못 만들었으면(gl null) three 가 한 번 더 시도하고 실패하면 onFail */
  function setup(c: HTMLCanvasElement, gl: WebGL2RenderingContext | null) {
    const el = host.current!;
    let g: THREE.WebGLRenderer;
    try { g = new THREE.WebGLRenderer({ canvas: c, context: gl ?? undefined, antialias: !small }); } catch { onFail(); return; }
    g.debug.checkShaderErrors = false;   // 첫 그리기의 셰이더 로그 읽기(동기 GPU 왕복)를 뺀다 — 우리 셰이더는 three 기본 재질뿐
    g.setPixelRatio(Math.min(window.devicePixelRatio || 1, ratio));
    const canvas = g.domElement;
    canvas.style.cssText = `display:block;width:100%;height:100%;touch-action:${small ? 'auto' : 'none'}`;
    canvas.setAttribute('role', 'img');
    const label = (k: Look) => canvas.setAttribute('aria-label', `라이다 3D · 높이별 색 ${k === 'boxes' ? '상자' : '점'}${small ? '' : ' · 끌어서 돌리기, 휠·두 손가락 확대'}`);
    let kind = first.current;
    label(kind);
    el.prepend(canvas);
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(FOV, 1, 0.05, 400);
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const trail = new THREE.Group();
    const layers: { o: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>; at: number }[] = [];
    let lastScan: DriveFeed | null = null;
    const cloud = new THREE.Group(); cloud.add(trail); scene.add(cloud);   // 점 묶음 틀 · 몸 좌표 판이면 몸 기울기만큼 돌림(cloudTilt)
    const updateTrail = (c: DriveFeed, useTrail: boolean) => {
      const now = performance.now();
      const worldFrame = c.frame === 'odom' && c.pose;
      const rawEnabled = c.frame === 'lidar_link' && sensorTrailRef.current === c.lidarStream;
      const eligible = useTrail && !small && (worldFrame || rawEnabled) &&
        c.lidarStream && c.state === 'live' && c.n > 0;
      const sameStream = eligible && lastScan && lastScan.lidarStream === c.lidarStream &&
        lastScan.frame === c.frame && c.seq >= lastScan.seq;
      const opacity = (at: number) => {
        const remaining = 1 - (now - at) / TRAIL_MS;
        return remaining <= 0 ? 0 : (worldFrame ? .45 : .25) * (reducedMotion?.matches ? 1 : remaining);
      };
      let changed = false;
      for (const layer of layers) {
        if (!layer.o.visible) continue;
        const alpha = sameStream ? opacity(layer.at) : 0;
        changed ||= alpha !== layer.o.material.opacity;
        layer.o.visible = alpha > 0;
        layer.o.material.opacity = alpha;
        if (!layer.o.visible) layer.o.geometry.setDrawRange(0, 0);
      }
      if (eligible) {
        if (sameStream && lastScan && c.seq > lastScan.seq && now - lastScan.at < TRAIL_MS) {
          let layer = layers.find(({ o }) => !o.visible);
          if (!layer && layers.length < TRAIL_SCANS) {
            const geo = new THREE.BufferGeometry();
            for (const name of ['position', 'color']) {
              geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 3), 3).setUsage(THREE.DynamicDrawUsage));
            }
            const o = new THREE.Points(geo, new THREE.PointsMaterial({
              size: 1.5, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false,
            }));
            o.frustumCulled = false;
            trail.add(o);
            layer = { o, at: 0 };
            layers.push(layer);
          }
          layer ??= layers.reduce((oldest, next) => next.at < oldest.at ? next : oldest);
          const { geometry, material } = layer.o;
          const pos = geometry.getAttribute('position'), col = geometry.getAttribute('color');
          const [count] = fillRange(pos.array as Float32Array, col.array as Float32Array,
            lastScan.xyz, lastScan.n, TRAIL_POINTS, (lastScan.pose?.z ?? 0) + FLOOR_DZ, 0, TRAIL_POINTS, false);
          pos.needsUpdate = col.needsUpdate = true;
          geometry.setDrawRange(0, count);
          layer.at = lastScan.at;
          material.opacity = opacity(layer.at);
          layer.o.visible = true;
          changed = true;
        }
        lastScan = c;
      } else {
        lastScan = null;
      }
      el.dataset.l3TrailPoints = String(layers.reduce((n, { o }) => n + o.geometry.drawRange.count, 0));
      el.dataset.l3TrailOpacity = layers.filter(({ o }) => o.visible).map(({ o }) => o.material.opacity).join(',');
      return changed;
    };
    cam.up.set(0, 0, 1);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a8a, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 0.9); sun.position.set(-2, -3, 8); scene.add(sun);
    // BLOCK 개씩 묶음. 상자 행렬은 InstancedMesh 가 단위 행렬로 깔아 두고, 판마다 이동 자리만 채운다
    const mat = new THREE.MeshLambertMaterial({ map: edgeTexture('rgba(0,0,0,0.35)') }), cube = new THREE.BoxGeometry(CELL_M, CELL_M, CELL_M);
    const dot = new THREE.PointsMaterial({ size: wide ? WIDE_DOT : DOT, sizeAttenuation: false, vertexColors: true });   // 저장 지도 점(voxel3d DOT_PX)과 같은 작은 점
    // 모서리 층(RB-LIDAR-EDGEWEB): 같은 재질 종류로 큰 점·큰 상자 한 묶음 — 큰 점(테두리 색)을 먼저 그려 가운데는 보통 점(높이 색)이 덮는다 = 테두리 두른 점
    const bigDot = new THREE.PointsMaterial({ size: EDGE_PX, sizeAttenuation: false, vertexColors: true }), bigCube = new THREE.BoxGeometry(CELL_M * EDGE_SCALE, CELL_M * EDGE_SCALE, CELL_M * EDGE_SCALE);
    const boxes = new THREE.Group(), blocks: Blk[] = [];
    const make = (big = false): Blk => {
      let b: Blk;
      if (kind === 'boxes') {
        // 생성자는 칸마다 setMatrixAt(단위 행렬)을 돌아 한 묶음에 수십 ms — 0 칸으로 만들고 단위 행렬 틀을 복사해 끼운다(RV-460 1)
        const m = new THREE.InstancedMesh(big ? bigCube : cube, mat, 0), mc = new THREE.InstancedBufferAttribute(new Float32Array(BLOCK * 3), 3).setUsage(THREE.DynamicDrawUsage);
        m.instanceMatrix = new THREE.InstancedBufferAttribute(unit().slice(), 16).setUsage(THREE.DynamicDrawUsage); m.instanceColor = mc;
        b = { o: m, pos: m.instanceMatrix.array as Float32Array, col: mc.array as Float32Array, k: 0, set(k) { b.k = m.count = k; m.instanceMatrix.needsUpdate = true; mc.needsUpdate = true; }, free: () => m.dispose() };
      } else {
        const geo = new THREE.BufferGeometry(), pa = new THREE.BufferAttribute(new Float32Array(BLOCK * 3), 3).setUsage(THREE.DynamicDrawUsage), ca = new THREE.BufferAttribute(new Float32Array(BLOCK * 3), 3).setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('position', pa); geo.setAttribute('color', ca); geo.setDrawRange(0, 0);
        b = { o: new THREE.Points(geo, big ? bigDot : dot), pos: pa.array as Float32Array, col: ca.array as Float32Array, k: 0, set(k) { b.k = k; geo.setDrawRange(0, k); pa.needsUpdate = true; ca.needsUpdate = true; }, free: () => geo.dispose() };
      }
      b.o.frustumCulled = false;   // 판마다 범위가 바뀐다
      // 경계구를 고정 — 없으면 three 가 첫 그리기(정렬)에서 칸·점마다 돌아 경계구를 계산해 주 스레드를 막는다(RV-460 1)
      const all = new THREE.Sphere(new THREE.Vector3(), Infinity);
      if (b.o instanceof THREE.InstancedMesh) b.o.boundingSphere = all; else (b.o as THREE.Points).geometry.boundingSphere = all;
      return b;
    };
    const block = () => { const b = make(); blocks.push(b); boxes.add(b.o); return b; };
    /** 모서리 층: 판·모양이 바뀔 때 한 번에 채운다(한 판 ≤ 4000 점). 모서리가 있을 때만 장면에 넣는다 */
    let rim: Blk | null = null;
    const edges = () => {
      const c = cur.current, e = c.edge, r = robotOf(c);
      if (e && !rim) { rim = make(true); rim.o.renderOrder = -1; }
      if (!rim) return;
      rim.set(e ? fillEdges(rim.pos, rim.col, c.xyz, c.n, e, (r?.z ?? 0) + FLOOR_DZ, kind === 'boxes', kind === 'boxes' ? undefined : ringOf(el).toArray()) : 0);
      if (rim.k) cloud.add(rim.o); else cloud.remove(rim.o);
      el.dataset.l3Edges = String(rim.k);
    };
    const unrim = () => { if (rim) { cloud.remove(rim.o); rim.free(); rim = null; } delete el.dataset.l3Edges; };
    const grid = cellGrid(20, 0x8a94a6);   // 1 m 칸 · 40 m
    for (const m of [grid.material].flat()) { m.transparent = true; m.opacity = 0.18; m.depthWrite = false; }
    // 로봇: 반투명 회색(나중에 받은 메시로 바꿔 끼움 — 바꿔 끼울 때 옛 모양을 해제)
    const skin = new THREE.MeshLambertMaterial({ color: 0xb4bac4, transparent: true, opacity: 0.7, depthWrite: false });
    const bot = new THREE.Group();
    let lean = (_: Go2Pose) => {};
    const dress = (m: Parameters<typeof go2Body>[0]) => {
      bot.children.slice().forEach((c) => { bot.remove(c); c.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); });
      const b = go2Body(m, skin); bot.add(b.body); lean = b.pose; lean(v.go2);
    };
    let live = true;
    loadGo2().then((m) => { if (m) setTimeout(() => { if (live) { dress(m); draw(); } }, 0); });   // 받아 둔 메시면 then 이 지금 작업 끝에 돌아 붙는다 — 따로 한 작업으로
    cloud.add(boxes); scene.add(grid, bot);
    // 배경 3DGS(지도 없는 실기 지도 칸 · 팀장 12/05 22:40): Spark 는 처음 받을 때만 불러옴(번들 나눔 · mapsplat 과 같은 판). 세계 = 로봇 오돔 틀이라 장면에 그대로(점 · 로봇과 같은 틀)
    const gs = { spark: null as null | THREE.Object3D & { dispose(): void }, mesh: null as null | THREE.Object3D & { dispose(): void }, n: 0, gen: 0 };
    // Spark 렌더러는 메시를 빼도 다음 정렬(카메라 이동) 전까지 옛 가우시안을 그린다(X5 격리 12/06 23:53 「실사 표면」 끈 뒤에도 남음) → 렌더러도 장면에서 뺌
    const unsplat = () => { if (gs.mesh) { scene.remove(gs.mesh); gs.mesh.dispose(); gs.mesh = null; gs.n = 0; } if (gs.spark) scene.remove(gs.spark); delete el.dataset.l3Splat; };
    const splatOn = () => splatShown(cur.current, realR.current);
    const frameSplat = () => { const a = splatAtR.current; if (gs.mesh) { gs.mesh.position.set(a?.x ?? 0, a?.y ?? 0, a?.z ?? 0); gs.mesh.rotation.set(0, 0, a?.yaw ?? 0); } };
    reframe.current = () => { if (gs.mesh) { frameSplat(); draw(); } };
    resplat.current = (bytes) => {
      const gen = ++gs.gen;
      if (!bytes) { unsplat(); draw(); return; }
      import('@sparkjsdev/spark').then(async ({ SparkRenderer, SplatMesh }) => {
        if (!live || gen !== gs.gen) return;
        const m = new SplatMesh({ fileBytes: bytes, fileName: 'live.splat' });
        await m.initialized;
        if (!live || gen !== gs.gen) { m.dispose(); return; }
        if (!gs.spark) { gs.spark = new SparkRenderer({ renderer: g, onDirty: () => { if (live) draw(); }, enableLod: false }); gs.spark.renderOrder = -10; scene.add(gs.spark); }   // 배경: 반투명 Go2 · 점보다 먼저(뒤에 그리면 깊이를 안 쓰는 Go2 를 덮음)
        unsplat(); scene.add(gs.spark); gs.mesh = m; gs.n = m.numSplats; m.visible = splatOn(); frameSplat(); scene.add(m);
        el.dataset.l3Splat = m.visible ? String(gs.n) : '0'; draw();
      }).catch(() => { if (gen === gs.gen) unsplat(); });   // 못 열면 격자 빈 3D 그대로(글 없음)
    };
    // 실시간 메시 선틀(팀장 12/06 02:47): 3DGS 위에 브랜드 색 반투명 선 · 3DGS 다음 · 반투명 Go2 앞에 그림(Go2 가 선을 덮음). 깊이는 쓰지 않음(뒤 선이 앞 선을 끊지 않게).
    // 벽 · 물체 선은 또렷이, 바닥 선(서버가 끝에 따로 셈)은 옅게 — 바닥은 3DGS · 격자가 이미 보여 줌(fig/pc_splat_mesh_655 바닥 선이 3DGS 바닥을 덮음)
    const brand = new THREE.Color().setStyle(getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#3ec7b4');
    // Codex 12/06 재검수: 1 px 반투명 선이 라이다 점 사이에 묻혀 폰 844×390 에서 윤곽이 안 읽힘 → 화면 픽셀 굵기 선(LineSegments2) · 진한 브랜드 색 · 점 다음에 그림(renderOrder 5) · 선틀이 뜨면 라이다 점을 옅게(WIRE_DOT_OPACITY)
    const wireMat = [new LineMaterial({ color: brand.clone().multiplyScalar(0.8), linewidth: WIRE_PX, transparent: true, opacity: 0.95, depthWrite: false }), new LineMaterial({ color: brand, linewidth: 1, transparent: true, opacity: 0.3, depthWrite: false })];
    const wireO = wireMat.map((mt) => { const o = new LineSegments2(new LineSegmentsGeometry(), mt); o.visible = false; o.renderOrder = 5; o.frustumCulled = false; scene.add(o); return o; });
    // 선틀의 라이다 epoch: 서버가 알려 준 메시 epoch, 모르면 받은 때의 점 epoch. 점 epoch(lidarStream 로봇/epoch)가 다르면 그 자리에서 숨김 —
    // 새 좌표계 위에 앞 선틀이 남지 않게, 작업자 새 메시를 기다리지 않음 (Codex 12/06 셋째 재검수: 127 ms 전환 뒤 앞 선 5,315 개가 4 s 넘게 남음)
    const streamEpoch = () => { const s = cur.current.lidarStream ?? cur.current.accStream, i = s ? s.lastIndexOf('/') : -1; return i < 0 ? null : s!.slice(i + 1); };
    let wireN = 0, wireDim = false, wireEp: string | null = null;
    restream.current = () => { if (wireN && wireEp !== streamEpoch()) draw(); };   // 점 epoch 가 바뀐 판이 오면 판 갱신(2 Hz)을 기다리지 않고 바로 선틀을 내림
    rewire.current = (bytes) => {
      const m = bytes ? parseLiveMesh(bytes) : null, k = m ? m.lines.length - m.floor * 2 : 0;
      const me = bytes ? meshEpoch.get(bytes) : undefined; wireEp = me != null ? String(me) : streamEpoch();
      wireO.forEach((o, i) => {
        const geo = new LineSegmentsGeometry(), idx = m ? (i ? m.lines.subarray(k) : m.lines.subarray(0, k)) : null;
        if (m && idx && idx.length) { const a = new Float32Array(idx.length * 3); idx.forEach((v, j) => { a[j * 3] = m.xyz[v * 3]; a[j * 3 + 1] = m.xyz[v * 3 + 1]; a[j * 3 + 2] = m.xyz[v * 3 + 2]; }); geo.setPositions(a); }
        o.geometry.dispose(); o.geometry = geo;
      });
      wireN = m ? m.lines.length / 2 : 0; draw();
    };
    const level = () => { cloud.quaternion.copy(cloudTilt(cur.current, v.go2)); el.dataset.l3Tilt = cloud.quaternion.angleTo(new THREE.Quaternion()).toFixed(2); };
    const at = new THREE.Vector3();   // 보는 곳
    const v = { go2: joints.current, raw: joints.current, r: robotOf(cur.current), ver: -1, w: 0, h: 0, mode: 'chase' as Mode, dirty: true, user: ORBIT0 as Orbit3, front: frontR.current, back: false, raf: 0, t: 0, fixed: null as null | { cam: THREE.Vector3; look: THREE.Vector3 }, pan: new THREE.Vector3() };
    // 실기 자세 거르기(W71 steady): 자리 · 방향(판 pose) · 기울기 · 관절(go2)을 한 번에 · 판(2 Hz)과 관절(약 10 Hz)이 올 때마다 한 걸음. 실기가 아니면 받은 그대로
    const sp = steadyPose(); let spT = 0;
    // 실기 로봇 자리(팀장 · Codex final5 막음 1): 첫 자세 · 라이다 판이 없어도 Go2 를 숨기지 않는다. 받은 자세 → 마지막으로 알던 자세 → 원점(시점은 그 뒤 2 m 그대로)
    let known: Pose | null = null;
    const robotAt = () => { const r = robotOf(cur.current); if (r) known = r; return r ?? (realR.current ? known ?? { x: 0, y: 0, z: 0, yaw: 0 } : null); };
    const calm = () => {
      const r0 = robotAt(), g0 = joints.current; v.raw = g0;
      if (!realR.current) { v.r = r0; v.go2 = g0; return; }
      const now = performance.now(), dt = spT ? (now - spT) / 1000 : 0; spT = now;
      const s = sp.step(r0 || g0 ? { ...(r0 ? { x: r0.x, y: r0.y, yaw: r0.yaw } : {}), ...(g0 ? rollPitch(g0.wxyz) : {}), q: g0?.q ?? null } : null, dt);
      v.r = r0 && s?.x != null && s.y != null && s.yaw != null ? { ...r0, x: s.x, y: s.y, yaw: s.yaw } : r0;
      v.go2 = g0 && s?.roll != null && s.pitch != null ? { q: s.q ?? g0.q, wxyz: tiltWxyz(s.roll, s.pitch) } : g0;
    };
    const go = (m: Mode) => { v.mode = m; setMode(m); };
    let onScreen = true, ready = false;   // 셰이더가 준비되기 전엔 그리지 않음(첫 그리기의 동기 컴파일이 주 스레드를 막지 않게)
    const off = () => document.hidden || !onScreen || !el.clientWidth || !el.clientHeight;
    const draw = () => {
      if (off() || !ready) { v.dirty = true; return; }   // 안 보이면 미룸
      // 점이 없는 빈 판(로봇 고르기 전 · 위치 받기 전) = 격자를 진하게(지도 다듬기 32 · P51 「라이다 3D 격자 있는 빈 화면」 대비). 점이 오면 원래 흐린 격자
      const gridOp = cur.current.n ? 0.18 : 0.45;
      for (const m of [grid.material].flat()) if (m.opacity !== gridOp) m.opacity = gridOp;
      el.dataset.l3Grid = String(gridOp);
      if (gs.mesh) { const on = splatOn(); if (gs.mesh.visible !== on) { gs.mesh.visible = on; el.dataset.l3Splat = on ? String(gs.n) : '0'; } }   // 오돔 자세 없는 판(몸 좌표)에는 배경을 맞출 수 없음
      { const se = streamEpoch(), same = wireEp == null || se == null || wireEp === se;
        el.dataset.l3WireEpoch = same ? 'same' : 'other'; el.dataset.l3WireEp = `${wireEp ?? '-'}/${se ?? '-'}`;   // 선틀 epoch / 점 epoch (- = 모름)
        const on = splatOn() && wireN > 0 && same; wireO.forEach((o) => { o.visible = on; }); if (wireN) el.dataset.l3Wire = on ? String(wireN) : '0'; else delete el.dataset.l3Wire;   // 선틀도 3DGS 와 같은 오돔 틀 · 같은 조건
        wireMat.forEach((mt) => mt.resolution.set(el.clientWidth, el.clientHeight));
        if (wireDim !== on) { wireDim = on; for (const d of [dot, bigDot]) { d.transparent = on; d.opacity = on ? WIRE_DOT_OPACITY : 1; d.needsUpdate = true; } el.dataset.l3WireDim = on ? String(WIRE_DOT_OPACITY) : '1'; } }
      v.dirty = false; g.render(scene, cam);
      const r1 = (n: number) => Math.round(n * 10) / 10;   // 지금 시점(보는 곳 · 보는 곳에서 카메라까지). 시험 · 사진 확인용
      el.dataset.l3At = [at.x, at.y, at.z].map(r1).join(); el.dataset.l3Cam = [cam.position.x - at.x, cam.position.y - at.y, cam.position.z - at.z].map(r1).join();
    };
    // 나눠 채우기: p.b = 다음에 채울 묶음, p.again = 도는 중에 판·상한이 바뀜(끝나면 처음부터 한 번 더 — 바뀐 묶음만 올라간다)
    const p = { cap: 0, b: -1, again: false, raf: 0 };
    const pump = () => {
      p.raf = 0;
      if (p.b < 0 || off() || !ready) return;   // 안 보이면 멈춤 — tick 이 다시 부른다
      const c = cur.current, r = robotOf(c), floor = (r?.z ?? 0) + FLOOR_DZ, t0 = performance.now(), need = Math.ceil(Math.min(c.n, p.cap) / BLOCK), zs = wide ? heightSpan(c.xyz, c.n, floor) : 1;
      let up = 0;
      while (p.b < need && up < BLOCK_UP && performance.now() - t0 < SLICE_MS) {
        const b = blocks[p.b] ?? block(), [k, diff] = fillRange(b.pos, b.col, c.xyz, c.n, p.cap, floor, p.b * BLOCK, (p.b + 1) * BLOCK, kind === 'boxes', zs, wide ? WIDE_FLOOR : 1);
        if (diff || k !== b.k) { b.set(k); up++; }
        p.b++;
      }
      if (p.b >= need) {
        for (const b of blocks.splice(Math.max(1, need))) { boxes.remove(b.o); b.free(); }   // 상한·점이 줄면 남는 묶음을 놓는다
        if (!need && blocks[0].k) blocks[0].set(0);
        p.b = p.again ? 0 : -1; p.again = false;
      }
      el.dataset.l3Drawn = String(blocks.reduce((a, b) => a + b.k, 0));
      if (up || p.b < 0) draw();
      if (p.b >= 0) p.raf = requestAnimationFrame(pump);
    };
    const refill = () => { if (p.b >= 0) p.again = true; else p.b = 0; if (!p.raf) pump(); };
    const fit = () => {
      v.w = el.clientWidth; v.h = el.clientHeight; if (!v.w || !v.h) return;
      g.setSize(v.w, v.h, false); cam.aspect = v.w / v.h;
      if (like) { const lv = likeView(like, v.w, v.h); cam.fov = lv.fov; dot.size = DOT * lv.k; bigDot.size = EDGE_PX * lv.k; el.dataset.l3Fov = lv.fov.toFixed(1); el.dataset.l3Dot = dot.size.toFixed(2); }
      cam.updateProjectionMatrix();
      setNarrow(v.w < 260);   // 폰 작은 창(최대 220 px)에는 시점 단추를 두지 않는다
      const cap = capFor(small, v.w, v.h);   // 칸이 작은 칸↔폰↔PC 크기로 바뀌면 그 크기의 상한으로 다시
      if (cap !== p.cap) { p.cap = cap; if (v.ver >= 0) refill(); }
    };
    /** 기본 시점(손대기 전): chase = 로봇 뒤 2 m 위 · top = 로봇 바로 위(앞쪽이 화면 위) · free = 누른 때 자리(따라가지 않음). 로봇 자세가 없으면 원점 기준 */
    const baseOf = () => {
      if (v.mode === 'free' && v.fixed) return v.fixed;
      const r = v.r ?? { x: 0, y: 0, z: 0, yaw: 0 }, c = Math.cos(r.yaw), s = Math.sin(r.yaw);
      if (v.mode === 'top') return { look: new THREE.Vector3(r.x, r.y, r.z), cam: new THREE.Vector3(r.x - c * 0.01, r.y - s * 0.01, r.z + TOP_H) };
      if (v.mode === 'free') return v.fixed = { look: new THREE.Vector3(r.x, r.y, r.z), cam: new THREE.Vector3(r.x - (c - s) * ISO * 0.7, r.y - (s + c) * ISO * 0.7, r.z + ISO) };
      const k = v.front ? -1 : 1;   // 앞 보기 = 같은 거리 · 높이를 로봇 앞쪽으로 뒤집음
      return { look: new THREE.Vector3(r.x + k * c * AHEAD, r.y + k * s * AHEAD, r.z), cam: new THREE.Vector3(r.x - k * c * BACK, r.y - k * s * BACK, r.z + UP) };   // 큰 칸 · 작은 칸 같은 뒤 2 m(팀장 14:34 5)
    };
    /** 카메라 = 기본 시점 + 손댄 몫(orbit3 orbitCam · 자세가 바뀌어도 몫은 그대로) */
    const place = () => {
      const b = baseOf(), o = v.user === ORBIT0 ? b : orbitCam({ cam: toY(b.cam), look: toY(b.look) }, v.user, v.mode === 'top' ? TOP_PHI : ORBIT_PHI);
      const c1 = (v.user === ORBIT0 ? o.cam.clone() : fromY(o.cam)).add(v.pan), a1 = (v.user === ORBIT0 ? o.look.clone() : fromY(o.look)).add(v.pan), same = c1.equals(cam.position) && a1.equals(at);
      cam.position.copy(c1); at.copy(a1); cam.lookAt(at);
      return !same;   // 바뀌었는가(바뀐 때만 그림)
    };
    const glide = (t: number) => {   // 「뒤 2 m」: 틀마다 ORBIT0 로(컷 없음 · 약 1 s)
      v.raf = 0; if (!v.back) return;
      const dt = v.t ? Math.min((t - v.t) / 1000, 0.05) : 1 / 60; v.t = t;
      v.user = orbitBack(v.user, dt); v.pan.multiplyScalar(Math.exp(-dt * 5)); if (v.pan.lengthSq() < 1e-6) v.pan.set(0, 0, 0);   // 옮긴 몫도 같은 빠르기로 풂
      v.back = v.user !== ORBIT0 || v.pan.lengthSq() > 0;
      place(); draw();
      if (v.back) v.raf = requestAnimationFrame(glide);
    };
    const turn = (u: Partial<Orbit3>) => { v.back = false; v.user = { ...v.user, ...u }; setMoved(true); place(); draw(); };
    // 옮기기(오른쪽 · Shift 끌기): 오른쪽 클릭 목표가 없는 칸만(스캔 화면 3D 칸 · 팀장 12/08 19:25). 바닥과 나란히 화면 끈 만큼 · 거리에 비례
    const shift = (dx: number, dy: number) => {
      const d = cam.position.distanceTo(at) * 2 * Math.tan((cam.fov * Math.PI) / 360) / Math.max(1, v.h), f = new THREE.Vector3().subVectors(at, cam.position);
      f.z = 0; if (f.lengthSq() < 1e-9) f.set(0, 1, 0); f.normalize();
      const rt = new THREE.Vector3(f.y, -f.x, 0);
      v.pan.addScaledVector(rt, -dx * d).addScaledVector(f, dy * d); v.back = false; setMoved(true); place(); draw();
    };
    const hand = small ? null : dragOrbit(canvas, () => v.user, turn, goalR.current ? undefined : shift);
    const unpick = small || !goalR.current ? null : bindGoalPress(canvas, (x, y, w, h) => goalR.current?.(w && h ? floorPick(cam, x / w, y / h, pickZ, v.r ?? { x: 0, y: 0, z: 0, yaw: 0 }) : null));   // 끌기 · 휠 = dragOrbit, 우클릭 = 목표(로봇 탭 큰 3D 칸 RearCam 과 같은 두 줄)
    // 앞 / 뒤 바꾸기: 기본 시점이 로봇 둘레로 반 바퀴 돎 → 지금 그림에서 시작해(손댄 몫 + 반 바퀴) 새 기본 시점으로 날아감(컷 없음 · 끌기 · 휠 몫도 풂)
    flip.current = (f) => {
      if (v.front === f) return;
      v.front = f; el.dataset.l3Front = String(f); v.user = { ...v.user, az: v.user.az + Math.PI }; hand?.clear(); setMoved(false);
      v.back = true; v.t = 0; if (!v.raf) v.raf = requestAnimationFrame(glide);
    };
    el.dataset.l3Front = String(v.front);
    home.current = () => {
      hand?.clear(); setMoved(false);
      if (v.user === ORBIT0 && !v.pan.lengthSq()) return;
      v.back = true; v.t = 0; if (!v.raf) v.raf = requestAnimationFrame(glide);
    };
    // 격자만 자세 몸 높이로 내림(floorDz − FLOOR_DZ). 점 거르기 · 색 · 우클릭 목표(pickZ) · 지도는 FLOOR_DZ 그대로. 자세가 바뀌면 SINK_S 동안 부드럽게
    let pickZ = 0;
    const lift = { at: NaN, from: 0, to: 0, t0: 0, raf: 0, st: 0 };
    const sinkStep = (t: number) => {
      lift.raf = 0;
      const k = Math.min(1, (t - lift.t0) / (SINK_S * 1000)), e = k * k * (3 - 2 * k);
      lift.at = lift.from + (lift.to - lift.from) * e; grid.position.z = pickZ + lift.at;
      if (k < 1 && !off()) lift.raf = requestAnimationFrame(sinkStep); else { lift.at = lift.to; grid.position.z = pickZ + lift.at; }
      if (p.b >= 0) v.dirty = true; else draw();
    };
    const sink = () => {
      const age = performance.now() - seenAt.current;
      clearTimeout(lift.st); lift.st = 0;
      if (age <= JOINT_STALE_MS) lift.st = window.setTimeout(sink, JOINT_STALE_MS - age + 1);   // 다음 표본이 안 오면 그때 기본 높이로
      const to = floorDz(joints.current, realR.current, age) - FLOOR_DZ;
      if (Number.isNaN(lift.at) || off()) { if (lift.raf) cancelAnimationFrame(lift.raf); lift.raf = 0; lift.at = lift.to = to; grid.position.z = pickZ + to; return; }   // 처음 · 안 보일 때는 바로
      if (to === lift.to) return;
      lift.from = lift.at; lift.to = to; lift.t0 = performance.now();
      if (!lift.raf) lift.raf = requestAnimationFrame(sinkStep);
    };
    /** 로봇 모형을 카메라가 따라가는 그 자리(v.r)로. 카메라(place)를 새 자세로 옮길 때마다 함께 부른다: 판(500 ms)에서만 옮기면 카메라가 먼저 가서 로봇이 화면 아래로 튀었다(12/21) */
    const seat = () => { const q = v.r; if (q) { bot.position.set(q.x, q.y, q.z); bot.rotation.z = q.yaw; el.dataset.l3Bot = [q.x, q.y].map((n) => Math.round(n * 10) / 10).join(); } };
    const load = () => {
      const c = cur.current, r = robotAt(), z0 = r?.z ?? 0;
      v.ver = c.ver;
      updateTrail(c, kind === 'points');
      edges(); refill();
      bot.visible = !!r; if (!r) el.dataset.l3Bot = 'none';
      calm(); lean(v.go2); level();
      const q = v.r; seat();
      if (place()) { if (p.b < 0) draw(); else v.dirty = true; }   // 따라감(chase · top) · 손댄 몫은 그대로
      pickZ = z0 + FLOOR_DZ;
      grid.position.set(Math.round(q?.x ?? 0), Math.round(q?.y ?? 0), pickZ + lift.at);
      sink();
    };
    /** 시점 고르기(따라 · 위 · 3D): 그 기본 시점으로 · 손댄 몫이 있으면 컷 없이 풂 */
    const pick = (m: Mode) => { go(m); v.fixed = null; place(); draw(); home.current(); };
    again.current = () => pick('chase');
    aim.current = (m) => pick(m);   // «위» = 로봇 바로 위(앞쪽이 화면 위), «3D» = 로봇 왼쪽 뒤 위에서 비스듬히(그 자리에 머묾)
    const tick = () => {
      const size = el.clientWidth !== v.w || el.clientHeight !== v.h;
      if (size) fit();
      if (document.hidden || !onScreen || !el.clientWidth || !el.clientHeight) { v.dirty = true; return; }   // 안 보이면 버퍼도 그대로
      if (!samePose(joints.current, v.raw)) { calm(); lean(v.go2); level(); seat(); place(); sink(); v.dirty = true; }   // 안 보이던 동안 온 자세
      if (cur.current.ver !== v.ver) return load();
      if (updateTrail(cur.current, kind === 'points')) v.dirty = true;
      if (p.b >= 0 && !p.raf) return pump();
      if (size || v.dirty) draw();
    };
    const t = setInterval(tick, 500);   // 판 갱신 2 Hz
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { fit(); draw(); });
    ro?.observe(el);
    const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; tick(); });
    io?.observe(el);
    const vis = () => tick();
    document.addEventListener('visibilitychange', vis);
    const prepare = () => {   // 셰이더 준비를 기다림(주 스레드 안 막음) — 처음과 look 바꿀 때
      if (!g.compileAsync) { ready = true; return; }
      ready = false;
      const done = () => { if (live) { ready = true; draw(); setTimeout(tick, 0); } };   // 첫 그리기(프로그램 첫 사용·무늬 올리기)와 첫 채우기·올리기를 다른 작업으로
      g.compileAsync(scene, cam).then(done, done);
    };
    stance.current = () => {   // 새 관절·기울기 표본(약 10 Hz)마다 다리만 옮겨 한 번 그림 — 점·상자 버퍼는 그대로(나눠 채우는 중이면 그 프레임이 그림)
      if (samePose(joints.current, v.raw)) return sink();   // 같은 자세(빈 배열 포함)라도 격자 높이는 다시 판정
      calm(); lean(v.go2); level(); seat(); place(); sink();
      if (p.b >= 0) v.dirty = true; else draw();
    };
    relook.current = (k) => {   // 점↔상자: 묶음만 새 모양으로 바꿔 처음부터 나눠 채운다(WebGL 그대로)
      if (k === kind) return;
      kind = k; label(k);
      if (kind === 'boxes') updateTrail(cur.current, false);
      for (const b of blocks.splice(0)) { boxes.remove(b.o); b.free(); }
      unrim(); block(); edges(); prepare(); refill();
    };
    // 처음 열기도 나눠서(RV-460 1): ① 위 WebGL 만들기 ② Go2·첫 묶음·크기 맞추기 ③ 셰이더 준비·첫 시점·첫 판 — 사이사이에 STOP·조종 입력이 끼어든다
    const steps = [() => { if (!bot.children.length) dress(null); if (!blocks.length) block(); fit(); }, () => { prepare(); place(); load(); }, () => { if (splatR.current) resplat.current(splatR.current); if (wireR.current) rewire.current(wireR.current); }];
    let si = 0, st = 0;
    const next = () => { st = 0; if (!live) return; steps[si++](); if (si < steps.length) st = window.setTimeout(next, 0); };
    st = window.setTimeout(next, 0);
    return () => {
      live = false; clearTimeout(st); if (p.raf) cancelAnimationFrame(p.raf); clearInterval(t); ro?.disconnect(); io?.disconnect(); document.removeEventListener('visibilitychange', vis); hand?.dispose(); unpick?.(); if (v.raf) cancelAnimationFrame(v.raf); if (lift.raf) cancelAnimationFrame(lift.raf); clearTimeout(lift.st);
      for (const { o } of layers) { o.geometry.dispose(); o.material.dispose(); }
      cube.dispose(); bigCube.dispose(); blocks.forEach((b) => b.free()); unrim(); mat.map?.dispose(); mat.dispose(); dot.dispose(); bigDot.dispose(); skin.dispose(); bot.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      gs.gen++; unsplat(); if (gs.spark) { scene.remove(gs.spark); gs.spark.dispose(); }
      wireO.forEach((o) => o.geometry.dispose()); wireMat.forEach((x) => x.dispose());
      grid.geometry.dispose(); grid.material.dispose(); g.dispose(); g.forceContextLoss(); canvas.remove();
    };
  }
  useEffect(() => { first.current = look; relook.current(look); }, [look]);
  useEffect(() => {
    if (go2 && go2.at !== undefined) seenAt.current = go2.at;   // 실제 표본 시각(poseLast · go2Pose stateAt): 같은 표본으로 다시 그리거나 칸을 다시 열어도 새 표본이 아님 · 무효 표본은 −Infinity
    else if (go2?.q && go2.q !== seenQ.current) { seenQ.current = go2.q; seenAt.current = performance.now(); }   // 시각을 모르는 자세(직접 넣은 값)는 배열이 바뀐 때
    stance.current();
  }, [go2]);
  useEffect(() => { frontR.current = front; flip.current(front); }, [front]);
  useEffect(() => { resplat.current(splat); }, [splat]);
  useEffect(() => { reframe.current(); }, [splatAt?.x, splatAt?.y, splatAt?.z, splatAt?.yaw]);
  useEffect(() => { rewire.current(wire); }, [wire]);
  useEffect(() => { restream.current(); }, [feed.lidarStream, feed.accStream]);
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} data-lidar3d={feed.n} data-l3-view={mode} data-l3-look={look} data-l3-moved={moved || undefined}>
    {rawStream && !compact && <div style={{ position: 'absolute', top: 8, right: 8, textAlign: 'right' }}>
      <button type="button" className="btn" data-l3-sensor-trail aria-pressed={sensorTrail === rawStream}
        title="로봇이 움직이면 같은 물체가 겹쳐 보일 수 있습니다"
        onClick={() => setSensorTrail(sensorTrail === rawStream ? null : rawStream)}>센서 잔상</button>
      {sensorTrail === rawStream && <div>움직이면 점이 겹칠 수 있습니다</div>}
    </div>}
    {legend && <HeightLegend look={look} edge={!!feed.edge} />}
    {views && !small && !narrow && <div className="fh-row" role="group" aria-label="시점" data-l3-views style={{ position: 'absolute', left: 8, bottom: 8 }}>
      {VIEWS.map(([name, on]) => <button key={name} type="button" className="btn" aria-pressed={on.includes(mode)}
        onClick={() => (name === '따라' ? again.current() : aim.current(name === '위' ? 'top' : 'free'))}>{name}</button>)}</div>}
    {rear && moved && mode === 'chase' && !small && !compact && <RearBack onBack={() => home.current()} />}
  </div>;
}

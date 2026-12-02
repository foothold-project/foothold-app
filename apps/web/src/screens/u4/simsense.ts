// 시뮬 · 데모 로봇의 깊이 · 라이다 칸(A3 · 팀장 12/02 14:30 「시뮬 · 실기 · 데모 모두」): 시뮬 몸은 깊이 카메라가 없고 서버 라이다는 평면 고리 몇 점뿐이라,
// 시뮬 시점(simcam)과 같은 현장 3D · 같은 렌더러 · 같은 서버 자리(x · y · yaw)에서 거리를 재어 그린다(probe).
// 깊이 = 앞 카메라 자리에서 잰 거리 → 실기 V2 그림과 같은 결(Spectral_r · 가까움 빨강 · 멂 보라, 판마다 역거리 범위 맞춤) + 가운데 거리 숫자.
//   실기 깊이 칸(DriveView · DepthV2Pic)에 그대로 넣을 수 있게 DriveFeed(v2) 꼴로 돌려준다(그림 · 숫자 자리 · 흐림 규칙이 실기와 같음).
// 라이다 = 몸 위 LIDAR_H m 에서 네 방향(90°씩)으로 잰 거리 → 지도 좌표 점 → lidaracc 고리에 쌓은 frame odom 판(높이 색 · 누적 = Point-LIO 결).
// 현장 3D 가 없는 지도판이면 null(부르는 쪽이 예전 칸 그대로). 그림만 · 명령 0.
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { MapVersion } from '../../../../contracts/ts';
import type { DriveFeed } from '../../drivemedia';
import { Accum } from '../../lidaracc';
import { noteRx } from '../../drivemedia';
import { CAM_FOV, camPose, probe, site, siteKey, type Site } from './simcam';

type At = { x: number; y: number; yaw: number };
const live = (p: Partial<DriveFeed>): DriveFeed => ({ state: 'live', why: '', at: performance.now(), seq: 0, img: '', xyz: new Float32Array(0), n: 0, frame: '', truncated: false, ver: 0, range: null, pose: null, ...p });

/** matplotlib Spectral 11 칸(Depth Anything V2 그림 색표). Spectral_r 로 쓴다: t = 1(가까움) → 첫 칸 진한 빨강 */
export const SPECTRAL = ['#9e0142', '#d53e4f', '#f46d43', '#fdae61', '#fee08b', '#ffffbf', '#e6f598', '#abdda4', '#66c2a5', '#3288bd', '#5e4fa2'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
/** t(0 멂 .. 1 가까움) → [r, g, b] */
export function spectralR(t: number) {
  const u = (1 - Math.max(0, Math.min(1, t))) * (SPECTRAL.length - 1), i = Math.min(SPECTRAL.length - 2, Math.floor(u)), f = u - i, a = SPECTRAL[i], b = SPECTRAL[i + 1];
  return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * f));
}
/** 거리(m · NaN = 빔) → RGBA 화소. V2 처럼 판마다 역거리 2 ~ 98 % 를 0 ~ 1 로(빈 곳 = 가장 멂). 가운데 거리(m · 가운데 5 × 5 중앙값, 없으면 0) */
export function depthRgba(d: Float32Array, w: number, h: number) {
  const inv: number[] = [];
  for (const m of d) if (m > 0) inv.push(1 / m);
  inv.sort((a, b) => a - b);
  const lo = inv.length ? inv[Math.floor(inv.length * 0.02)] : 0, hi = inv.length ? inv[Math.min(inv.length - 1, Math.floor(inv.length * 0.98))] : 1, span = hi - lo || 1;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = spectralR(d[i] > 0 ? (1 / d[i] - lo) / span : 0);
    px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = 255;
  }
  const mid: number[] = [];
  for (let y = (h >> 1) - 2; y <= (h >> 1) + 2; y++) for (let x = (w >> 1) - 2; x <= (w >> 1) + 2; x++) { const m = d[y * w + x]; if (m > 0) mid.push(m); }
  mid.sort((a, b) => a - b);
  return { px, mid: mid.length ? mid[mid.length >> 1] : 0 };
}

/** 시뮬 깊이 그림 크기(16:9 · 실기 V2 판 크기 결) · 다시 재는 간격(ms) */
export const DEPTH_W = 256, DEPTH_H = 144, DEPTH_MS = 250;
/** 라이다: 몸 위 높이(m · L1 이 머리 위) · 한 방향 칸 수 · 잴 거리(m) · 다시 재는 간격(ms, 2 Hz = 실기 판 주기) */
export const LIDAR_H = 0.4, LIDAR_PX = 160, LIDAR_RANGE = 40, LIDAR_MS = 500;

/** 현장 받기 + 자리 따라 일정 간격으로 fn · 현장 3D 가 없으면 아무것도 안 함. 자리는 ref 로(그릴 때마다 effect 를 다시 걸지 않음) */
function useSiteTick(v: MapVersion | null | undefined, at: At | null, on: boolean, ms: number, fn: (s: Site, q: At) => void) {
  const pos = useRef(at), run = useRef(fn); pos.current = at; run.current = fn;
  const key = v ? siteKey(v) : null, vv = useRef(v); vv.current = v;
  useEffect(() => {
    if (!on || !key || !vv.current) return;
    let alive = true, s: Site | null = null;
    site(vv.current)?.then((x) => { if (alive) { s = x; tick(); } }, () => {});
    const tick = () => { const q = pos.current; if (alive && s && q && !document.hidden) run.current(s, q); };
    const t = setInterval(tick, ms);
    return () => { alive = false; clearInterval(t); };
  }, [on, key, ms]);
  return !!key;
}
const moved = (a: At | null, b: At) => !a || Math.hypot(a.x - b.x, a.y - b.y) > 0.02 || Math.abs(a.yaw - b.yaw) > 0.01;

/** 시뮬 · 데모 깊이 칸(DriveFeed v2 꼴). 현장 3D 가 없거나 아직 못 쟀으면 null */
export function useSimDepth(v: MapVersion | null | undefined, at: At | null, on: boolean, robot = ''): DriveFeed | null {
  const n = useRef(0);
  const [f, setF] = useState<DriveFeed | null>(null), last = useRef<At | null>(null), cam = useRef<THREE.PerspectiveCamera | null>(null), cv = useRef<HTMLCanvasElement | null>(null);
  const has = useSiteTick(v, at, on, DEPTH_MS, (s, q) => {
    if (robot && last.current) noteRx(robot, 'depth', `sim:${++n.current}`);   // 센서 흐름 「받는 값」: 시뮬이 그리는 깊이 주기(mai 15:09)
    if (!moved(last.current, q)) { setF((o) => (o && performance.now() - o.at > 1000 ? { ...o, at: performance.now() } : o)); return; }   // 그대로면 «받는 중» 만 이어 줌(점 · 흐림 규칙)
    const c = cam.current ??= new THREE.PerspectiveCamera(CAM_FOV, DEPTH_W / DEPTH_H), p = camPose(q, s.z);
    c.up.set(0, 0, 1); c.position.set(...p.at); c.lookAt(...p.look);
    const d = probe(s, c, DEPTH_W, DEPTH_H);
    if (!d) return;
    last.current = q;
    const { px, mid } = depthRgba(d, DEPTH_W, DEPTH_H), el = cv.current ??= document.createElement('canvas');
    el.width = DEPTH_W; el.height = DEPTH_H;
    const g = el.getContext('2d');
    if (!g) return;
    g.putImageData(new ImageData(px, DEPTH_W, DEPTH_H), 0, 0);
    setF((o) => live({ img: el.toDataURL('image/jpeg', 0.85), v2: true, pts: mid > 0 ? [{ u: 0.5, v: 0.5, m: mid }] : [], seq: (o?.seq ?? 0) + 1, ver: (o?.ver ?? 0) + 1 }));
  });
  useEffect(() => { if (!on || !has) { setF(null); last.current = null; } }, [on, has]);
  return on && has ? f : null;
}

/** 빔 배치 = Livox Mid-360 결(mai 15:09): 수평 360° · 수직 MID_LO ~ MID_HI°. 판마다 방위 · 고도를 조금씩 흔들어(비반복 스캔처럼) 몇 초 쌓이면 구조물 윤곽이 촘촘해진다.
 *  네 방향 칸(수평 90° · 수직 SIDE_VFOV°)을 SIDE_PITCH° 위로 들어 찍고, 빔 방향을 그 칸 화소로 옮겨 거리를 읽는다 */
export const MID_LO = -7, MID_HI = 52, AZ_STEP = 0.7, EL_STEP = 1.6, SIDE_PITCH = 22.5, SIDE_VFOV = 76;
/** 바닥 점(바닥 + FLOOR_BAND m 아래)은 FLOOR_KEEP 만 남겨 옅게 · 구조물이 먼저 보이게 */
export const FLOOR_BAND = 0.08, FLOOR_KEEP = 0.1, STILL_SCANS = 12;
const R = Math.PI / 180;
/** 한 번 재기: 자리 q 에서 네 방향 → 지도 좌표 점(LIDAR_RANGE 안) · rnd = 흔들기 · 바닥 솎기 난수(시험은 고정) */
export function lidarScan(s: Site, q: At, cam: THREE.PerspectiveCamera, rnd = Math.random): { xyz: Float32Array; n: number } | null {
  const o = new THREE.Vector3(q.x, q.y, s.z + LIDAR_H), d4: Float32Array[] = [], qs: THREE.Quaternion[] = [];
  const ty = Math.tan((SIDE_VFOV / 2) * R), tx = 1;   // 수평 90° = tan 45°
  cam.fov = SIDE_VFOV; cam.aspect = tx / ty; cam.up.set(0, 0, 1);
  for (let k = 0; k < 4; k++) {
    const a = q.yaw + (k * Math.PI) / 2, p = SIDE_PITCH * R;
    cam.position.copy(o); cam.lookAt(o.x + Math.cos(a) * Math.cos(p), o.y + Math.sin(a) * Math.cos(p), o.z + Math.sin(p));
    const d = probe(s, cam, LIDAR_PX, LIDAR_PX);
    if (!d) return null;
    d4.push(d); qs.push(cam.quaternion.clone().invert());
  }
  const out: number[] = [], dir = new THREE.Vector3(), c = new THREE.Vector3(), ja = rnd() * AZ_STEP, je = rnd() * EL_STEP;
  for (let az = ja; az < 360; az += AZ_STEP) for (let el = MID_LO + je; el <= MID_HI; el += EL_STEP) {
    const A = q.yaw + az * R, E = el * R;
    dir.set(Math.cos(A) * Math.cos(E), Math.sin(A) * Math.cos(E), Math.sin(E));
    const k = Math.floor((((az + 45) % 360) + 360) % 360 / 90);   // 어느 방향 칸
    c.copy(dir).applyQuaternion(qs[k]);
    if (c.z >= 0) continue;
    const u = c.x / -c.z / tx, v = c.y / -c.z / ty;
    if (Math.abs(u) > 1 || Math.abs(v) > 1) continue;
    const m = d4[k][Math.min(LIDAR_PX - 1, Math.floor(((1 - v) / 2) * LIDAR_PX)) * LIDAR_PX + Math.min(LIDAR_PX - 1, Math.floor(((u + 1) / 2) * LIDAR_PX))];
    if (!(m > 0.15 && m <= LIDAR_RANGE)) continue;
    const z = o.z + dir.z * m;
    if (z < s.z + FLOOR_BAND && rnd() > FLOOR_KEEP) continue;
    out.push(o.x + dir.x * m, o.y + dir.y * m, z);
  }
  return { xyz: Float32Array.from(out), n: out.length / 3 };
}

/** 시뮬 · 데모 라이다 칸: 잰 점을 쌓은 frame odom 판(자리 z = 바닥 + 0.3 · lidar3d FLOOR_DZ 와 짝). 현장 3D 가 없으면 null */
export function useSimLidar(v: MapVersion | null | undefined, at: At | null, on: boolean, robot: string): DriveFeed | null {
  const [f, setF] = useState<DriveFeed | null>(null), last = useRef<At | null>(null), cam = useRef<THREE.PerspectiveCamera | null>(null), acc = useRef<Accum | null>(null), still = useRef(0);
  const has = useSiteTick(v, at, on, LIDAR_MS, (s, q) => {
    // 서 있어도 STILL_SCANS 판(약 몇 초)까지는 흔든 빔으로 더 쏴 쌓는다(Mid-360 비반복 결) · 그 뒤엔 움직일 때만
    if (moved(last.current, q)) still.current = 0; else if (++still.current > STILL_SCANS) { setF((o) => (o && performance.now() - o.at > 1000 ? { ...o, at: performance.now() } : o)); return; }
    const r = lidarScan(s, q, cam.current ??= new THREE.PerspectiveCamera());
    if (!r) return;
    last.current = q;
    const a = acc.current ??= new Accum();
    a.add(r.xyz, r.n);
    setF(live({ xyz: a.xyz, n: a.n, ver: a.ver, frame: 'odom', pose: { x: q.x, y: q.y, z: s.z + 0.3, yaw: q.yaw } }));
  });
  useEffect(() => { acc.current?.clear(); last.current = null; setF(null); }, [robot, v?.id]);   // 로봇 · 지도판이 바뀌면 새로 쌓음
  return on && has ? f : null;
}

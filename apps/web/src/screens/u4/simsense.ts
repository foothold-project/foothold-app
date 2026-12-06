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
import { DEPTH_V2_CH, RETRY_MS, closedText, driveMediaUrl, noteRx } from '../../drivemedia';
import { CAM_FOV, camPose, probe, shot, site, siteKey, type Site } from './simcam';

export type At = { x: number; y: number; yaw: number };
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
/** 서버 V2(12/03 · 팀장 「실기 = 데모 = 시뮬」): 앞 카메라 렌더 크기(서버 상한 640 × 360) · JPEG 상한(서버 65536) · 한 메시지 조각(서버 --ws-max-size 4096 · 압축 확장이 붙여도 넘지 않게 3072, 격리 실측 4096 조각이 4107 로 1009 닫힘) ·
 *  움직이지 않아도 서버 그림이 아직 없으면 이 간격으로 다시 보냄 */
export const SHOT_W = 640, SHOT_H = 360, SHOT_MAX = 65536, SHOT_PIECE = 3072, RESEND_MS = 1000;
/** 보낼 틀: [u32 총 길이 big-endian][JPEG] 을 SHOT_PIECE 바이트 조각으로(server drive_media.sim_input) */
export function shotPieces(jpeg: Uint8Array, piece = SHOT_PIECE): Uint8Array[] {
  const all = new Uint8Array(4 + jpeg.length);
  new DataView(all.buffer).setUint32(0, jpeg.length);
  all.set(jpeg, 4);
  const out: Uint8Array[] = [];
  for (let i = 0; i < all.length; i += piece) out.push(all.subarray(i, i + piece));
  return out;
}
const jpegOf = (cv: HTMLCanvasElement, q: number) => new Promise<Uint8Array | null>((ok) => cv.toBlob((b) => (b ? b.arrayBuffer().then((a) => ok(new Uint8Array(a)), () => ok(null)) : ok(null)), 'image/jpeg', q));

type V2Pic = { img: string; at: number };
/** 시뮬 · 데모 깊이 칸의 서버 V2 연결: 열린 칸만 depth_v2 시청 소켓을 열고, 앞 카메라 렌더를 올리고, 돌아온 V2 그림을 받는다.
 *  서버 V2 꺼짐(4404) · 거절이면 off(다시 열지 않음 · 화면에서 잰 그림 그대로). 끊김(1006 · 1013 등)은 RETRY_MS 뒤 다시 */
function useSimV2(robot: string, on: boolean) {
  const [pic, setPic] = useState<V2Pic | null>(null), ws = useRef<WebSocket | null>(null), off = useRef(false), busy = useRef(false);
  useEffect(() => {
    if (!on || !robot || off.current || typeof WebSocket === 'undefined') return;
    let alive = true, retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      if (!alive) return;
      const w = ws.current = new WebSocket(driveMediaUrl(robot, DEPTH_V2_CH));
      w.binaryType = 'arraybuffer';
      w.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let m: Record<string, unknown>;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'media.video' && m.channel === DEPTH_V2_CH && m.robot === robot && typeof m.jpeg === 'string' && m.jpeg) {
          noteRx(robot, DEPTH_V2_CH, `${m.epoch}:${m.seq}`);
          setPic({ img: `data:image/jpeg;base64,${m.jpeg}`, at: performance.now() });
        }
      };
      w.onclose = (e) => {
        if (ws.current === w) ws.current = null;
        if (!alive) return;
        if (e.code === 4404 || closedText(e.code)) { off.current = true; setPic(null); return; }
        retry = setTimeout(open, RETRY_MS);
      };
    };
    open();
    return () => { alive = false; clearTimeout(retry); const w = ws.current; ws.current = null; if (w) { w.onclose = w.onmessage = null; w.close(1000); } setPic(null); };
  }, [robot, on]);
  /** 앞 카메라 렌더 한 장을 보냄(앞 것을 아직 싸는 중이면 건너뜀). 열린 소켓이 없으면 false */
  const send = (cv: HTMLCanvasElement) => {
    const w = ws.current;
    if (!w || w.readyState !== 1 || busy.current) return false;
    busy.current = true;
    void (async () => {
      try {
        let j = await jpegOf(cv, 0.8);
        if (j && j.length > SHOT_MAX) j = await jpegOf(cv, 0.5);
        if (j && j.length <= SHOT_MAX && ws.current === w && w.readyState === 1) for (const p of shotPieces(j)) w.send(p);
      } finally { busy.current = false; }
    })();
    return true;
  };
  return { pic, send };
}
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

/** 시뮬 · 데모 깊이 칸(DriveFeed v2 꼴). 그림 = 서버 V2(앞 카메라 렌더 → 실기와 같은 Depth Anything V2 · Spectral_r)를 한 번 받으면 늘 그 마지막 판,
 *  받기 전이거나 서버 V2 가 꺼졌으면(4404) 화면에서 잰 거리 색. 숫자 = 늘 화면에서 잰 3D 거리(가운데). 현장 3D 가 없거나 아직 못 쟀으면 null */
export function useSimDepth(v: MapVersion | null | undefined, at: At | null, on: boolean, robot = ''): DriveFeed | null {
  const n = useRef(0), v2 = useSimV2(robot, on && !!v && !!siteKey(v)), sent = useRef(0), pic = useRef<V2Pic | null>(null);
  pic.current = v2.pic;
  const [f, setF] = useState<DriveFeed | null>(null), last = useRef<At | null>(null), cam = useRef<THREE.PerspectiveCamera | null>(null), cv = useRef<HTMLCanvasElement | null>(null), sh = useRef<HTMLCanvasElement | null>(null);
  const has = useSiteTick(v, at, on, DEPTH_MS, (s, q) => {
    if (robot && last.current) noteRx(robot, 'depth', `sim:${++n.current}`);   // 센서 흐름 「받는 값」: 시뮬이 그리는 깊이 주기(mai 15:09)
    const go = moved(last.current, q), now = performance.now();
    // 서버 V2 로 앞 카메라 렌더를 보냄: 움직였을 때, 또는 서버 그림이 아직 없을 때 RESEND_MS 마다(서버는 초당 5 장까지 받음)
    if (go || (!pic.current && now - sent.current > RESEND_MS)) {
      const c = sh.current ??= document.createElement('canvas');
      if (shot(s, q, SHOT_W, SHOT_H, c) && v2.send(c)) sent.current = now;
    }
    if (!go) { setF((o) => (o && now - o.at > 1000 ? { ...o, at: now } : o)); return; }   // 그대로면 «받는 중» 만 이어 줌(점 · 흐림 규칙)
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
  if (!(on && has) || !f) return null;
  // 서버 V2 판을 한 번 받으면 늦어도 화면에서 잰 그림으로 돌아가지 않고 마지막 V2 판 그대로(팀장 12/03 04:42 「이전껀 에러 같으니 버려」 · 실기와 같음).
  // 화면에서 잰 그림은 V2 판이 오기 전 · 서버 V2 꺼짐(4404) · 거절일 때만. 숫자는 늘 화면 3D 거리
  const p = v2.pic;
  return p ? { ...f, img: p.img, at: Math.max(f.at, p.at) } : f;   // 서버 그림 640 × 360 · 화면에서 잰 그림 256 × 144
}

/** 빔 배치 = Livox Mid-360 결(mai 15:09): 수평 360° · 수직 MID_LO ~ MID_HI°. 판마다 방위 · 고도를 조금씩 흔들어(비반복 스캔처럼) 몇 초 쌓이면 구조물 윤곽이 촘촘해진다.
 *  네 방향 칸(수평 90° · 수직 SIDE_VFOV°)을 SIDE_PITCH° 위로 들어 찍고, 빔 방향을 그 칸 화소로 옮겨 거리를 읽는다 */
export const MID_LO = -7, MID_HI = 52, AZ_STEP = 0.7, EL_STEP = 1.6, SIDE_PITCH = 22.5, SIDE_VFOV = 76;
/** 바닥 점(바닥 + FLOOR_BAND m 아래)은 FLOOR_KEEP 만 남겨 옅게 · 구조물이 먼저 보이게 */
export const FLOOR_BAND = 0.08, FLOOR_KEEP = 0.1;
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

/** 라이다 한 틱의 상태(훅 밖에서 시험하려고 따로 둠) */
export type LidarTick = { last: At | null; acc: Accum | null; n: number };
/** 한 틱: 늘 새로 재어 쌓음 → 쌓은 판. 못 잼 = null.
 *  장부 R30(팀장 「시뮬에도 라이다가 보이게」): 옛 판은 서 있은 지 12 판 뒤 재기를 멈춰 센서 흐름 라이다가 「–」 로 떨어졌다(격리 K-07 대기 실측).
 *  실기 Mid-360 은 서 있어도 2 Hz 로 판을 보내므로 시뮬도 서 있든 걷든 같은 주기로 잰다(흔든 빔이라 판마다 다른 점 · 누적 칸은 Accum 상한).
 *  센서 흐름 「받는 값」 은 실제로 만든 새 판만 셈(drivemedia 「그린 새 판」 · Codex 재검증 21) */
export function lidarStep(st: LidarTick, s: Site, q: At, scan: (s: Site, q: At) => { xyz: Float32Array; n: number } | null, note?: (k: string) => void) {
  const r = scan(s, q);
  if (!r) return null;
  st.last = q;
  const a = st.acc ??= new Accum();
  a.add(r.xyz, r.n);
  note?.(`sim:${++st.n}`);
  return a;
}
/** 시뮬 · 데모 라이다 칸: 잰 점을 쌓은 frame odom 판(자리 z = 바닥 + 0.3 · lidar3d FLOOR_DZ 와 짝). 현장 3D 가 없으면 null */
/** serverLive = 서버 시뮬 라이다(lidar_link 2 Hz)가 이미 들어와 센서 흐름 「받는 값」 을 세는 중: 그때는 화면에서 잰 판을 세지 않음(한 칸에 두 흐름을 더해 3.9 Hz 로 보이지 않게 · 장부 R30 격리 K-06) */
export function useSimLidar(v: MapVersion | null | undefined, at: At | null, on: boolean, robot: string, serverLive = false): DriveFeed | null {
  const srv = useRef(serverLive); srv.current = serverLive;
  const [f, setF] = useState<DriveFeed | null>(null), cam = useRef<THREE.PerspectiveCamera | null>(null), st = useRef<LidarTick>({ last: null, acc: null, n: 0 });
  const has = useSiteTick(v, at, on, LIDAR_MS, (s, q) => {
    const a = lidarStep(st.current, s, q, (s2, q2) => lidarScan(s2, q2, cam.current ??= new THREE.PerspectiveCamera()), robot ? (k) => { if (!srv.current) noteRx(robot, 'lidar', k); } : undefined);
    if (!a) return;   // 못 잼 = 판 그대로
    setF(live({ xyz: a.xyz, n: a.n, ver: a.ver, frame: 'odom', pose: { x: q.x, y: q.y, z: s.z + 0.3, yaw: q.yaw } }));
  });
  useEffect(() => { st.current.acc?.clear(); st.current.last = null; setF(null); }, [robot, v?.id]);   // 로봇 · 지도판이 바뀌면 새로 쌓음
  return on && has ? f : null;
}

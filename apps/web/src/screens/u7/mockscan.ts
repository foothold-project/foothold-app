// 모의 스캔(팀장 12/03 01:51 「진행할 것」): 스캔 로봇 고르기에서 시뮬 로봇(파랑 배지)을 고르면 서버 스캔 작업 없이 이 화면이 쌓는다.
// 서버는 시뮬 로봇 스캔을 422 MAPPING_REAL_ONLY 로 거절하므로 slam/start 를 부르지 않는다. 자리 = 서버가 준 그 시뮬 로봇 위치(x · y · yaw, 조종은 스캔 화면 같은 길).
// 점 = 로봇 탭 시뮬 라이다(A3 simsense.ts lidarScan · Mid-360 빔)를 같은 현장 3D 에서 재어 lidaracc 고리에 끝까지 쌓음(움직이지 않으면 재지 않음).
// 덮인 면적 = 지도판 벽 범위 안 빈 칸(254) 중 빔이 지나간 칸 비율(COV m 칸). 실기 스캔 전 예행(어느 길로 걸으면 빈 곳이 없는지)으로 쓴다.
// 끝나면 쌓은 점을 이 PC 의 「지도 후보」 로 남긴다(IndexedDB · .ply 로 받기). 승인 지도 판 · 서버 DB 는 건드리지 않는다. 명령 0.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { MapVersion } from '../../../../contracts/ts';
import { api } from '../../api';
import { Accum } from '../../lidaracc';
import { rt } from '../../rt';
import { cellOf } from '../../goalpick';
import { RES, TILE, addTrail, type Patch, type SlamPic } from '../slammap';
import type { DriveFeed, Pose } from '../../drivemedia';
import type { Fit } from '../../lidarmap';
import { LIDAR_MS, lidarScan } from '../u4/simsense';
import { site, siteKey, type Site } from '../u4/simcam';

/** 덮인 면적 칸(m): 2D 조각 칸(RES 5 cm)의 8 배 = 조각(TILE 64 칸) 하나에 8 × 8 칸 */
export const COV = RES * 8;
const PER = TILE / (COV / RES);   // 조각 한 변의 덮인 칸 수
/** 빔 한 줄을 덮인 칸으로 칠할 때 쓰는 점 간격(한 판 점 수천 개 중 몇 개마다 하나) · 벽 칸으로 칠할 높이(바닥 위 m) */
export const RAY_EVERY = 3, WALL_LO = 0.25, WALL_HI = 2.2;
/** 쌓는 점 칸 상한: 로봇 탭 고리(ACC_CAP 15 만)는 넘치면 오래된 칸을 지우므로, 모의 스캔은 한 층을 끝까지 담게 크게. 그릴 때는 lidar3d 가 CAP_BIG 으로 솎음 */
export const MOCK_CAP = 800_000;
/** 처음부터 층 전체 조각(모름 = 빗금)을 놓는 조각 수 상한(넘으면 닿은 조각만 · 큰 부지 판) */
export const WHOLE_TILES = 2000;
/** 칸 값: 0 모름 · 1 본 바닥 · 2 벽 · 물건(slammap Patch 와 같은 뜻) */
const SEEN = 1, WALL = 2;

/** 덮인 칸 격자. 왼쪽 아래 (x0, y0) m · w × h 칸 · floor = 셈에 넣을 바닥 칸(지도판 빈 칸 · 벽 범위 안) */
export class CovGrid {
  readonly code: Uint8Array;
  private floorN = 0;
  private seenN = 0;
  private dirty = new Set<number>();
  private tiles = new Map<number, Patch>();
  private seq = 0;
  constructor(readonly x0: number, readonly y0: number, readonly w: number, readonly h: number, readonly floor: Uint8Array | null) {
    this.code = new Uint8Array(w * h);
    if (floor) for (let i = 0; i < floor.length; i++) this.floorN += floor[i];
    const tw = Math.ceil(w / PER), th = Math.ceil(h / PER);   // 층 전체를 처음부터 그려 화면 맞춤이 걷는 동안 튀지 않게
    if (tw * th <= WHOLE_TILES) for (let j = 0; j < th; j++) for (let i = 0; i < tw; i++) this.dirty.add(i + j * 1e5);
  }
  /** 바닥 칸 수(0 = 지도판을 못 읽음 → 덮인 면적 모름) */
  get floorCells() { return this.floorN; }
  /** 덮인 면적 0 ~ 1 · 모르면 null */
  get coverage() { return this.floorN ? this.seenN / this.floorN : null; }
  private at(x: number, y: number) { const i = Math.floor((x - this.x0) / COV), j = Math.floor((y - this.y0) / COV); return i < 0 || j < 0 || i >= this.w || j >= this.h ? -1 : j * this.w + i; }
  private set(k: number, v: number) {
    const c = this.code[k];
    if (c >= v) return;
    if (c === 0 && this.floor?.[k]) this.seenN++;
    this.code[k] = v;
    this.dirty.add(Math.floor((k % this.w) / PER) + Math.floor(Math.floor(k / this.w) / PER) * 1e5);
  }
  /** (ox, oy) 에서 (x, y) 로 간 빔: 지나간 칸 = 본 바닥, 끝 칸 = wall 이면 벽(바닥 높이 점이면 본 바닥) */
  ray(ox: number, oy: number, x: number, y: number, wall: boolean) {
    const n = Math.ceil(Math.hypot(x - ox, y - oy) / (COV * 0.7));
    for (let s = 0; s < n; s++) { const k = this.at(ox + ((x - ox) * s) / n, oy + ((y - oy) * s) / n); if (k >= 0) this.set(k, SEEN); }
    const k = this.at(x, y);
    if (k >= 0) this.set(k, wall ? WALL : SEEN);
  }
  /** 바뀐 조각만 다시 만든 2D 조각들(SlamGrid 가 key · seq 로 그림을 다시 칠함) */
  patches(): Patch[] {
    for (const t of this.dirty) {
      const ti = t % 1e5, tj = Math.floor(t / 1e5), cells = new Uint8Array(TILE * TILE), f = COV / RES;
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
        const i = ti * PER + Math.floor(x / f), j = tj * PER + Math.floor(y / f);
        cells[y * TILE + x] = i < this.w && j < this.h ? this.code[j * this.w + i] : 0;
      }
      this.tiles.set(t, { key: `mock/${t}`, seq: ++this.seq, x0: this.x0 + ti * PER * COV, y0: this.y0 + tj * PER * COV, w: TILE, h: TILE, cells });
    }
    this.dirty.clear();
    return [...this.tiles.values()];
  }
}

/** 지도판 그림 → 칸마다 밝기(r · g · b 평균 · 투명 = 0). 빈 칸 = FREE_PX 이상(ROS map_server 기본 free_thresh 0.196 → (255 - v) / 255 < 0.196 ⇔ v ≥ 206 ·
 *  모름 205 는 빠짐) · 벽 = WALL_PX 아래. 254 만 빈 칸으로 보면 회색으로 칠한 지도판(큰 공장 1층 · 빈 바닥 210 ~ 243)은 바닥이 거의 없어 덮인 면적이 0 % 로 남았다(mai 14:16). 못 읽으면 null */
export const FREE_PX = 206, WALL_PX = 102;
export function mapPixels(url: string, w: number, h: number) {
  return new Promise<Uint8Array | null>((done) => {
    const img = new Image();
    img.onerror = () => done(null);
    img.onload = () => {
      try {
        if (img.naturalWidth !== w || img.naturalHeight !== h || w * h > 16e6) return done(null);
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        const g = cv.getContext('2d', { willReadFrequently: true })!; g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h);
        for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3] > 127 ? Math.round((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3) : 0;
        done(out);
      } catch { done(null); }
    };
    img.src = url;
  });
}
/** 덮인 칸 격자: 지도판 벽 범위(+ 여백 MARGIN m) 만큼. 셈에 넣는 바닥 = 그 범위 안 빈 칸(바깥 마당 · 모름 칸은 뺌). px 를 못 읽으면 판 전체 · 셈 없음 */
export const MARGIN = 3;
export function covFromMap(v: Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>, px: Uint8Array | null): CovGrid {
  const { width: W, height: H, resolution: r, origin } = v, g = { w: W, h: H, res: r, origin, free: null }, [ox, oy, yaw] = origin;
  let c0 = 0, r0 = 0, c1 = W - 1, r1 = H - 1;
  if (px) {
    c0 = W; r0 = H; c1 = -1; r1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[y * W + x] < WALL_PX) { if (x < c0) c0 = x; if (x > c1) c1 = x; if (y < r0) r0 = y; if (y > r1) r1 = y; }
    if (c1 < 0) { px = null; c0 = 0; r0 = 0; c1 = W - 1; r1 = H - 1; }
  }
  // 벽 범위 네 귀(그림 칸) → 지도 좌표 상자(mapbase toPixel 의 역 · 판이 돌아 있어도)
  const c = Math.cos(yaw), s = Math.sin(yaw), xs: number[] = [], ys: number[] = [];
  for (const [col, row] of [[c0, r0], [c1 + 1, r0], [c0, r1 + 1], [c1 + 1, r1 + 1]]) { const u = col * r, w = (H - row) * r; xs.push(ox + c * u - s * w); ys.push(oy + s * u + c * w); }
  const x0 = Math.min(...xs) - MARGIN, y0 = Math.min(...ys) - MARGIN;
  const w = Math.min(4000, Math.ceil((Math.max(...xs) + MARGIN - x0) / COV)), h = Math.min(4000, Math.ceil((Math.max(...ys) + MARGIN - y0) / COV));
  if (!px) return new CovGrid(x0, y0, w, h, null);
  const floor = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const [col, row] = cellOf(g, x0 + (i + 0.5) * COV, y0 + (j + 0.5) * COV);
    if (col >= c0 && col <= c1 && row >= r0 && row <= r1 && px[row * W + col] >= FREE_PX) floor[j * w + i] = 1;
  }
  return new CovGrid(x0, y0, w, h, floor);
}

/** 위에서 본 점구름 칸을 맞출 층 범위: 격자(벽 범위 + 둘레 MARGIN)에서 MARGIN 을 덜어 벽 범위만(여백 3 m 씩이 칸을 작게 만들었음 · 모의 스캔 3 차) */
export function fitOf(c: Pick<CovGrid, 'x0' | 'y0' | 'w' | 'h'>): Fit {
  return { x0: c.x0 + MARGIN, y0: c.y0 + MARGIN, x1: c.x0 + c.w * COV - MARGIN, y1: c.y0 + c.h * COV - MARGIN };   // covFromMap 격자는 늘 벽 범위 + 둘레 MARGIN
}

/** 점구름 → ASCII PLY(x y z · 지도 좌표 m). 지도 후보 받기 */
export function plyText(xyz: ArrayLike<number>, n: number) {
  const rows: string[] = [];
  for (let i = 0; i < n; i++) rows.push(`${xyz[i * 3].toFixed(3)} ${xyz[i * 3 + 1].toFixed(3)} ${xyz[i * 3 + 2].toFixed(3)}`);
  return `ply\nformat ascii 1.0\ncomment foothold mock scan\nelement vertex ${n}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${rows.join('\n')}\n`;
}

/** 지도 후보(이 PC IndexedDB fh-mockscan · candidates) */
export type Candidate = { id: string; floor: string; robot: string; map_version_id: string; at: string; n: number; xyz: Float32Array; coverage: number | null; distance_m: number; elapsed_s: number };
const DB = 'fh-mockscan', STORE = 'candidates';
function db() {
  return new Promise<IDBDatabase>((ok, no) => {
    if (typeof indexedDB === 'undefined') return no(new Error('no indexedDB'));
    const q = indexedDB.open(DB, 1);
    q.onupgradeneeded = () => { q.result.createObjectStore(STORE, { keyPath: 'id' }); };
    q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error);
  });
}
export async function keepCandidate(c: Candidate) {
  const d = await db();
  await new Promise<void>((ok, no) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(c); t.oncomplete = () => ok(); t.onerror = () => no(t.error); });
  d.close();
}

/** 모의 스캔 머리 배터리 = 시뮬 로봇 실시간 상태의 soc(서버가 simmgr 값을 그대로 넘김). 값이 없거나 BAT_FRESH_S 초 넘게 묵은 값이면 null = 회색 「배터리 -」(0 % 를 지어 보이지 않음 · mai 14:16) */
export const BAT_FRESH_S = 120;
export function simBattery(b: { soc: number | null; updated_at?: string | null } | null | undefined, now = Date.now()): number | null {
  if (b?.soc == null || !Number.isFinite(b.soc)) return null;
  const at = b.updated_at ? Date.parse(b.updated_at) : NaN;
  return Number.isFinite(at) && now - at <= BAT_FRESH_S * 1000 ? b.soc : null;
}

export type MockPhase = 'idle' | 'run' | 'paused' | 'done';
/** 막는 까닭(시작 단추 회색 + 안내 한 줄): 위치 없음 · 다른 층 · 현장 3D 없음 · 받는 중 */
export type MockWhy = '' | 'noloc' | 'elsewhere' | 'nosite' | 'loading';
export const MOCK_WHY: Record<Exclude<MockWhy, ''>, string> = {
  noloc: '시뮬 로봇 위치를 받으면 시작할 수 있습니다.',
  elsewhere: '이 시뮬 로봇은 다른 층에 있습니다. 이 층의 시뮬 로봇을 고르세요.',
  nosite: '이 층 지도에는 현장 3D 가 없어 시뮬 라이다를 잴 수 없습니다. 지도 파일을 올리거나 실기로 스캔하세요.',
  loading: '현장 3D 를 받는 중입니다.',
};
export type MockStat = { t: number; dist: number; pts: number; cov: number | null; kept: '' | 'ok' | 'fail' };

/** 모의 스캔 한 판. on = 시뮬 로봇을 고름. floor = 지도 만들 층 · list = 그 층 판 목록(위치 판이 없으면 GET 으로 읽음) */
export function useMockScan(robot: string, floor: string, list: MapVersion[] | null, on: boolean) {
  const loc = rt.get(robot).state?.location ?? null;
  const vid = on && loc?.floor_id === floor ? loc.map_version_id ?? null : null;
  const [v, setV] = useState<MapVersion | null>(null), [s, setS] = useState<Site | null | undefined>();
  const [phase, setPhase] = useState<MockPhase>('idle'), [tick, setTick] = useState(0);
  const st = useRef({ acc: new Accum(MOCK_CAP), cov: null as CovGrid | null, px: null as Uint8Array | null, trail: [] as readonly Pose[], last: null as Pose | null, t: 0, dist: 0, kept: '' as MockStat['kept'], patches: [] as Patch[] });
  const cam = useRef<THREE.PerspectiveCamera | null>(null);
  useEffect(() => {   // 위치 판 → 판 · 현장 3D · 벽 그림
    setV(null); setS(undefined);
    if (!vid) return undefined;
    let live = true;
    const ac = new AbortController();
    (async () => {
      const x = list?.find((y) => y.id === vid) ?? await api.version(vid, ac.signal).catch(() => null);
      if (!live || !x) return;
      setV(x);
      const p = siteKey(x) ? site(x, ac.signal) : null;
      if (!p) { setS(null); return; }
      const [got, px] = await Promise.all([p.catch(() => null), mapPixels(api.imageUrl(x.id), x.width, x.height)]);
      if (!live) return;
      st.current.px = px; st.current.cov = covFromMap(x, px); st.current.patches = st.current.cov.patches();
      setS(got); setTick((k) => k + 1);   // 층 전체 조각(빗금)을 시작 전에도 그림
    })();
    return () => { live = false; ac.abort(); };
  }, [vid]);   // eslint-disable-line react-hooks/exhaustive-deps
  const why: MockWhy = !on ? '' : !loc || loc.x == null ? 'noloc' : loc.floor_id !== floor ? 'elsewhere' : s === null || (v && !siteKey(v)) ? 'nosite' : !s ? 'loading' : '';
  // 잴 때: 시뮬 라이다 판(LIDAR_MS) 하나 → 점 고리 · 덮인 칸 · 걸은 길. 서 있으면 처음 한 판만(같은 자리 되풀이 없음)
  useEffect(() => {
    if (phase !== 'run' || !s) return undefined;
    let prev = performance.now();
    const go = () => {
      const now = performance.now(), x = st.current, l = rt.get(robot).state?.location;
      x.t += (now - prev) / 1000; prev = now;
      if (!l || l.x == null || l.y == null || l.yaw == null || l.floor_id !== floor || document.hidden) return setTick((k) => k + 1);
      const q = { x: l.x, y: l.y, yaw: l.yaw }, moved = !x.last || Math.hypot(q.x - x.last.x, q.y - x.last.y) > 0.02 || Math.abs(q.yaw - x.last.yaw) > 0.01;
      if (x.last) x.dist += Math.hypot(q.x - x.last.x, q.y - x.last.y);
      const pose = { x: q.x, y: q.y, z: s.z + 0.3, yaw: q.yaw };
      if (moved) {
        const r = lidarScan(s, q, cam.current ??= new THREE.PerspectiveCamera());
        if (r) {
          x.acc.add(r.xyz, r.n);
          if (x.cov) for (let i = 0; i < r.n; i += RAY_EVERY) {
            const z = r.xyz[i * 3 + 2] - s.z;
            if (z <= WALL_HI) x.cov.ray(q.x, q.y, r.xyz[i * 3], r.xyz[i * 3 + 1], z >= WALL_LO);
          }
          if (x.cov) x.patches = x.cov.patches();
        }
      }
      x.last = pose; x.trail = addTrail(x.trail, pose);
      setTick((k) => k + 1);
    };
    go();
    const t = setInterval(go, LIDAR_MS);
    return () => clearInterval(t);
  }, [phase, s, robot, floor]);
  const reset = useCallback(() => {
    const x = st.current; x.acc.clear(); x.trail = []; x.last = null; x.t = 0; x.dist = 0; x.kept = ''; x.patches = [];
    if (v) { x.cov = covFromMap(v, x.px); x.patches = x.cov.patches(); }
    setPhase('idle'); setTick((k) => k + 1);
  }, [v]);
  useEffect(() => { if (!on) reset(); }, [robot, on]);   // eslint-disable-line react-hooks/exhaustive-deps
  const finish = useCallback(() => {
    const x = st.current; setPhase('done');
    const n = x.acc.n, c: Candidate = { id: `${floor}:${Date.now()}`, floor, robot, map_version_id: v?.id ?? '', at: new Date().toISOString(), n, xyz: x.acc.xyz.slice(0, n * 3), coverage: x.cov?.coverage ?? null, distance_m: x.dist, elapsed_s: x.t };
    keepCandidate(c).then(() => { x.kept = 'ok'; setTick((k) => k + 1); }, () => { x.kept = 'fail'; setTick((k) => k + 1); });
  }, [floor, robot, v]);
  const download = useCallback(() => {
    const x = st.current, a = document.createElement('a'), url = URL.createObjectURL(new Blob([plyText(x.acc.xyz, x.acc.n)], { type: 'application/octet-stream' }));
    a.href = url; a.download = `mock-scan-${floor.slice(0, 8)}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.ply`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [floor]);
  const x = st.current;
  const pic = useMemo<SlamPic>(() => ({ xyz: x.acc.xyz, n: x.acc.n, ver: x.acc.ver, patches: x.patches, tver: tick, pose: x.last, gap: false, frame: 'map' }), [tick]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 오른쪽 점구름 칸 = 로봇 탭 라이다 보기와 같은 그리개(LidarMap · 점 · 높이 색)에 넣을 판(지도 좌표 · 자리 z = 바닥 + 0.3 = simsense 와 같은 짝)
  const cloud = useMemo<DriveFeed>(() => ({ state: 'live', why: '', at: Infinity /* 쌓은 점 = 받는 판이 아니라 묵어도 흐리지 않음(LidarMap feedTone) */, seq: x.acc.ver, img: '', xyz: x.acc.xyz, n: x.acc.n, frame: 'map', truncated: false, ver: x.acc.ver, range: null, pose: x.last }), [tick]);   // eslint-disable-line react-hooks/exhaustive-deps
  /** 위에서 본 점구름을 맞출 범위 = 층 범위(지도판 벽 범위 · 덮인 칸 격자에서 MARGIN 을 뺀 것). 쌓인 점이 아니라 층이라 걷는 동안 흔들리지 않음 */
  const c = x.cov, fit = useMemo<Fit | undefined>(() => (c ? fitOf(c) : undefined), [c]);
  const stat: MockStat = { t: x.t, dist: x.dist, pts: x.acc.n, cov: x.cov?.coverage ?? null, kept: x.kept };
  return { phase, why, stat, pic, cloud, fit, v, trail: x.trail, start: () => { if (!why) setPhase('run'); }, pause: () => setPhase('paused'), resume: () => setPhase('run'), finish, reset, download };
}

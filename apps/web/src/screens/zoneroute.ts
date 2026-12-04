// 구역 지키기 1차(RB-ZONE-WEB 11-12) — 시나리오 편집 지도의 접근 금지 칸과 돌아가는 길.
// 금지 칸은 서버가 준 구역 칸(GET /map-versions/{id}/zone-grid — 구역이 닿은 칸만, 줄 0 = 위)이고, 막힌 칸은 서버 점유 규칙과 같은 칸(loadOcc: 짝 시뮬 점유판, 없으면 그림 .196)이다.
// 길 찾기는 브라우저 시뮬(mobile/sim/astar.js)과 같은 방식: 막힌 칸을 몸체 여유만큼 부풀린 격자 위 8방향 A*(모서리 자르기 금지), 보이는 구간끼리 줄임.
// 좌표는 모두 지도 그림 픽셀(= 칸, maps.toPixel) — 부른 쪽이 지도 좌표(m)와 바꾼다. 화면은 routeSoon(쉬어 가며, 칸 수 상한)으로 렌더 밖에서 계산한다.
import type { MapVersion } from '../../../contracts/ts';
import { api } from '../api';
import { pixelTo, type Place } from './mapbase';

type P = [number, number];
/** 몸체 여유(m)·띠 안에서 나오는 거리(m) — mobile/sim/walk-surface.js CLEARANCE·astar.js SNAP 과 같은 값 */
export const CLEARANCE = 0.45, SNAP = 0.6;
/** no = 접근 금지 칸, wall = 지도 그림의 막힌 칸(못 읽었으면 null — 금지 칸만으로 찾는다), band = 둘을 몸체 여유만큼 부풀린 칸(처음 쓸 때 한 번) */
export type Cells = { w: number; h: number; res: number; no: Uint8Array; wall: Uint8Array | null; band?: Uint8Array };

/** 접근 금지 칸 전부(쪽 넘김 끝까지). 판 크기와 다르면 실패로 본다 */
export async function loadNoGo(v: { id: string; width: number; height: number }, cancel?: AbortSignal) {
  const no = new Uint8Array(v.width * v.height);
  for (let c: number | null = 0; c != null;) {
    const r = await api.zoneGrid(v.id, c, cancel);
    if (!r || !Array.isArray(r.cells) || r.width !== v.width || r.height !== v.height) throw new Error('zone-grid');
    for (const x of r.cells) if (x.no_go && x.index >= 0 && x.index < no.length) no[x.index] = 1;
    c = typeof r.next_cursor === 'number' && r.next_cursor > c ? r.next_cursor : null;
  }
  return no;
}

/** 서버 점유 규칙(map_files.cell_free · ROS free_thresh .196): (255 − 값)/255 ≤ .196 = 빈 칸 → 8-bit 값 206 이상.
 *  컬러 그림(현장 등록 판)은 밝기(PIL 「L」 · ITU-R 601-2)로 같은 문턱. 회색 그림은 밝기 = 값 그대로 */
export const FREE_MIN = 206;
export const luma = (r: number, g: number, b: number) => (r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16;
/** 그림 RGBA 바이트 → 막힌 칸(서버 규칙으로 빈 칸 아님 = 1) */
export function wallsOf(d: ArrayLike<number>, n: number) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = luma(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) >= FREE_MIN ? 0 : 1;
  return out;
}

/** 지도 그림의 막힌 칸(서버 규칙 · wallsOf). 그림을 못 읽으면 null */
export function loadWalls(url: string, w: number, h: number) {
  return new Promise<Uint8Array | null>((done) => {
    const img = new Image();
    img.onerror = () => done(null);
    img.onload = () => {
      try {
        if (img.naturalWidth !== w || img.naturalHeight !== h) return done(null);
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const g = cv.getContext('2d')!;
        g.drawImage(img, 0, 0);
        done(wallsOf(g.getImageData(0, 0, w, h).data, w * h));
      } catch { done(null); }
    };
    img.src = url;
  });
}

/** 현장 승인 그림 sha256 → 짝 시뮬 월드(서버 ui1_factory.FIELD 와 같은 값 · 그 표가 바뀌면 함께 고친다).
 *  서버는 이 짝(registered_yards)의 시뮬 판을 충돌 격자로 쓴다 — 컬러 위에서 본 그림의 밝기는 점유가 아님 */
export const FIELD_WORLD: Record<string, string> = {
  '03d855d8ac26d610de1357bb0b7b44b3a4dec501e5654912e3a755a06ecaa727': 'factory_site',
  '84736a23805274cf81ce774186c5fccb17445084cdc3bda07e89dbf675ec076c': 'site_factory_f2',
  '942451a704643ef87f410cbdc45edef230a2d1d5b90e5be8f6a21db510949692': 'site_factory_roof',
  'e1d66e96eb2c42a54e9d076ce68b96a30bd30f3d63b2d809ea595b9508e28096': 'site_tunnel_a',
  'd13214c777b1eeabac7bd555ac07f46755a4c8be7e67d9cd17d553e6cda27e57': 'site_tunnel_b',
  'f03a772d85c4c44770e36f6e51ceadf62f897af3b197cbdb9767a2ccd6c1064c': 'site_overseas_ground',
  '5eabb4ba5be8c4b5ac69d208705a6defef71fcddbabad6e3165131aa4d942186': 'site_overseas_pipes',
};
type Geo = Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>;
const sameFrame = (a: Geo, b: Geo) => a.width === b.width && a.height === b.height && a.resolution === b.resolution && a.origin.every((x, i) => x === b.origin[i]);
/** 이 현장 판의 짝 시뮬 월드: 판 그림 또는 같은 틀로 고친 원본(base_version_id · 점 정리 · 구역 편집)의 그림이 표에 있으면 그 월드(서버 lineage 와 같음) */
export async function pairWorld(v: MapVersion, cancel?: AbortSignal): Promise<string | null> {
  if (v.provenance === 'SIMULATION') return null;
  let cur: MapVersion | null = v;
  for (let n = 0; cur && n < 64; n++) {
    const w = FIELD_WORLD[cur.image_sha256];
    if (w) return w;
    if (!cur.base_version_id) return null;
    const prev: MapVersion | null = await api.version(cur.base_version_id, cancel).catch(() => null);
    cur = prev && prev.floor_id === v.floor_id && prev.provenance !== 'SIMULATION' && sameFrame(prev, v) ? prev : null;
  }
  return null;
}
/** 짝 시뮬 판의 막힌 칸을 현장 판 칸으로: 현장 칸 가운데 → 지도 m → 시뮬 칸(pixelTo · 같은 월드 m). 시뮬 판 밖 = 막힘.
 *  칸 고르기는 서버(map_files.cell_free · sim_maps)와 같게 아래에서 센 줄 = floor(m / 칸) · 그림 줄 = 높이 − 1 − 그 값.
 *  칸 경계에 딱 놓인 가운데(공장 1/3.5 m ↔ 0.5 m)는 소수 7 자리로 반올림해 떨림 없이(voxel_files 와 같은 방법) */
const fl7 = (v: number) => Math.floor(Math.round(v * 1e7) / 1e7);
export function pairWalls(field: Geo, sim: Geo, simWall: Uint8Array): Uint8Array {
  const [a, b, c, d, e, f] = pixelTo(field, sim), W = field.width, out = new Uint8Array(W * field.height);
  for (let r = 0; r < field.height; r++) for (let q = 0; q < W; q++) {
    const x = q + 0.5, y = r + 0.5, sc = fl7(a * x + c * y + e), sr = sim.height - 1 - fl7(sim.height - (b * x + d * y + f));
    out[r * W + q] = sc < 0 || sr < 0 || sc >= sim.width || sr >= sim.height ? 1 : simWall[sr * sim.width + sc];
  }
  return out;
}
/** 짝 시뮬 점유판의 떨어진 작은 막힌 덩어리(4 이웃 · 상자 한 변 maxM m 이하) = 시뮬 월드의 고정물(주도로 배관 기둥 등).
 *  현장 그림에는 줄 · 길로만 보여 「막혀서 멈췄습니다」의 까닭을 지도에서 못 찾는다(Codex 재검증 05:02 23). 상자마다 네 모서리(지도 m) */
export function fixedBlobs(sim: Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>, simWall: Uint8Array, maxM = 3): P[][] {
  const W = sim.width, H = sim.height, res = sim.resolution, [ox, oy] = sim.origin, seen = new Uint8Array(W * H), out: P[][] = [], st: number[] = [];
  const most = Math.floor(maxM / res + 1e-9);
  for (let i = 0; i < W * H; i++) {
    if (!simWall[i] || seen[i]) continue;
    let c0 = W, c1 = -1, r0 = H, r1 = -1, big = false;
    seen[i] = 1; st.push(i);
    while (st.length) {
      const j = st.pop()!, c = j % W, r = (j - c) / W;
      if (c < c0) c0 = c; if (c > c1) c1 = c; if (r < r0) r0 = r; if (r > r1) r1 = r;
      if (c1 - c0 >= most || r1 - r0 >= most) big = true;   // 끝까지 칠해 같은 덩어리를 다시 세지 않는다
      for (const k of [c > 0 ? j - 1 : -1, c < W - 1 ? j + 1 : -1, j - W, j + W]) if (k >= 0 && k < W * H && simWall[k] && !seen[k]) { seen[k] = 1; st.push(k); }
    }
    if (big) continue;
    const x0 = ox + c0 * res, x1 = ox + (c1 + 1) * res, y1 = oy + (H - r0) * res, y0 = oy + (H - 1 - r1) * res;
    out.push([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  }
  return out;
}
/** 목표점 · 우회선 막힌 칸(서버 판정과 같게): 짝 시뮬 점유판(승인 시뮬 판)이 있으면 그것을 이 판 칸으로, 없으면 이 판 그림을 서버 규칙(.196)으로.
 *  짝 판을 못 받으면 이 판 그림 규칙으로. 그림도 못 읽으면 null(금지 칸만으로). fixed = 짝 판의 고정물 상자(지도 m · 짝이 없으면 []).
 *  실기는 places 를 비워 부른다(시뮬 점유판을 쓰지 않음 · 이 판 그림 서버 규칙 · Codex 재검증 05:02 23) */
export async function loadOccParts(v: MapVersion, places: Place[], cancel?: AbortSignal): Promise<{ wall: Uint8Array | null; fixed: P[][] }> {
  const world = places.length ? await pairWorld(v, cancel) : null;
  const p = world ? places.filter((x) => x.building.sim_world_id === world && x.floor.provenance === 'SIMULATION' && x.floor.approved_version_id && !x.floor.archived_at && !x.building.archived_at)
    .sort((x, y) => x.floor.level - y.floor.level)[0] : undefined;
  const sim = p ? await api.version(p.floor.approved_version_id!, cancel).catch(() => null) : null;
  const sw = sim ? await loadWalls(api.imageUrl(sim.id), sim.width, sim.height) : null;
  return sim && sw ? { wall: pairWalls(v, sim, sw), fixed: fixedBlobs(sim, sw) } : { wall: await loadWalls(api.imageUrl(v.id), v.width, v.height), fixed: [] };
}
export const loadOcc = async (v: MapVersion, places: Place[], cancel?: AbortSignal) => (await loadOccParts(v, places, cancel)).wall;

/** 시뮬 물체(23 · 시뮬 물리로 막힘)를 막힌 칸에 더한다: 상자 안에 칸 가운데가 든 칸 = 1. 그림을 못 읽었으면(null) 물체 칸만.
 *  corners = 상자마다 네 모서리(지도 그림 px · 부른 쪽이 toPixel 로 바꿈). 물체가 없으면 받은 것 그대로 */
export function withObjects(wall: Uint8Array | null, w: number, h: number, corners: P[][]): Uint8Array | null {
  if (!corners.length) return wall;
  const out = wall ? wall.slice() : new Uint8Array(w * h);
  for (const q of corners) {
    const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    for (let r = Math.max(0, Math.floor(Math.min(...ys))); r <= Math.min(h - 1, Math.floor(Math.max(...ys))); r++)
      for (let c = Math.max(0, Math.floor(Math.min(...xs))); c <= Math.min(w - 1, Math.floor(Math.max(...xs))); c++)
        if (inPolygon(q, c + 0.5, r + 0.5)) out[r * w + c] = 1;
  }
  return out;
}

const cell = (w: number, h: number, [x, y]: P) => { const c = Math.floor(x), r = Math.floor(y); return c < 0 || r < 0 || c >= w || r >= h ? -1 : r * w + c; };
/** 그 자리가 접근 금지 칸인가 */
export const noGoAt = (g: Pick<Cells, 'w' | 'h' | 'no'>, p: P) => { const i = cell(g.w, g.h, p); return i >= 0 && !!g.no[i]; };
/** 선분 a–b 가 지나는 칸을 빠짐없이 훑어(격자 순회) test(칸) 이 참인 칸이 있나. 지도 밖 칸은 out 값.
 *  모서리 한 점을 지나면 그 모서리에 닿은 옆 두 칸도 본다(대각선 사이로 빠져나가지 않게 — 길 찾기의 모서리 자르기 금지와 같음).
 *  서버 규칙이 «닿으면 구역»이라 칸 경계 위도 보수적으로 본다: 경계를 따라가는 선(가로·세로)은 양쪽 칸을, 경계 위의 끝점은 맞닿은 칸을 모두 검사 */
function walk(w: number, h: number, a: P, b: P, test: (i: number) => boolean, out: boolean) {
  const one = (c: number, r: number) => (c < 0 || r < 0 || c >= w || r >= h ? out : test(r * w + c));
  const whole = (v: number) => Number.isInteger(v);
  /** 점 p 에 닿은 칸(경계 위면 2칸, 모서리면 4칸) */
  const touch = ([x, y]: P) => { const c = Math.floor(x), r = Math.floor(y), l = whole(x), u = whole(y); return one(c, r) || (l && one(c - 1, r)) || (u && one(c, r - 1)) || (l && u && one(c - 1, r - 1)); };
  if (touch(a) || touch(b)) return true;
  const px = a[0] === b[0] && whole(a[0]), py = a[1] === b[1] && whole(a[1]);   // 세로·가로 경계를 따라가는 선
  const at = (c: number, r: number) => one(c, r) || (px && one(c - 1, r)) || (py && one(c, r - 1));
  let c = Math.floor(a[0]), r = Math.floor(a[1]);
  const ec = Math.floor(b[0]), er = Math.floor(b[1]), dx = b[0] - a[0], dy = b[1] - a[1], sc = dx > 0 ? 1 : -1, sr = dy > 0 ? 1 : -1;
  // tx·ty = 다음 세로·가로 칸 경계에 닿는 때(선분 0~1), ix·iy = 한 칸 가는 데 걸리는 때
  const ix = dx ? Math.abs(1 / dx) : Infinity, iy = dy ? Math.abs(1 / dy) : Infinity;
  let tx = dx ? (dx > 0 ? c + 1 - a[0] : a[0] - c) * ix : Infinity, ty = dy ? (dy > 0 ? r + 1 - a[1] : a[1] - r) * iy : Infinity;
  if (at(c, r)) return true;
  for (let n = Math.abs(ec - c) + Math.abs(er - r); n > 0;) {
    if (Math.abs(tx - ty) < 1e-12) { if (at(c + sc, r) || at(c, r + sr)) return true; c += sc; r += sr; tx += ix; ty += iy; n -= 2; }
    else if (tx < ty) { c += sc; tx += ix; n--; } else { r += sr; ty += iy; n--; }
    if (at(c, r)) return true;
  }
  return false;
}
/** 곧은 길 a–b 가 접근 금지 칸을 지나나 */
export const crosses = (g: Pick<Cells, 'w' | 'h' | 'no'>, a: P, b: P) => walk(g.w, g.h, a, b, (i) => !!g.no[i], false);

/** 한 번에 화면(메인 스레드)을 잡는 시간 상한(ms) — 띠 계산이 이만큼 돌면 쉰다 */
export const SLICE = 8;
/** 막힌 칸(금지 + 벽)에서 몸체 여유 안의 칸 — 빈 칸과 맞닿은 막힌 칸만 퍼뜨린다(astar.js inflate 와 같음).
 *  큰 지도(4096² 칸)는 1초를 넘기므로 SLICE 마다 쉰다(yield). 쉬는 사이 다른 계산이 먼저 끝냈으면 그 값을 쓴다 */
function* band(g: Cells): Generator<void, Uint8Array> {
  if (g.band) return g.band;
  const { w, h } = g, hard = (i: number) => g.no[i] || g.wall?.[i], k = Math.ceil(CLEARANCE / g.res), disk: P[] = [], out = new Uint8Array(w * h);
  for (let dr = -k; dr <= k; dr++) for (let dc = -k; dc <= k; dc++) if (Math.hypot(dr, dc) * g.res <= CLEARANCE + 1e-9) disk.push([dr, dc]);
  for (let r = 0, t0 = performance.now(); r < h; r++) {
    if (performance.now() - t0 > SLICE) { yield; if (g.band) return g.band; t0 = performance.now(); }
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      if (!hard(i)) continue;
      out[i] = 1;
      if ((c > 0 && !hard(i - 1)) || (c < w - 1 && !hard(i + 1)) || (r > 0 && !hard(i - w)) || (r < h - 1 && !hard(i + w)))
        for (const [dr, dc] of disk) { const rr = r + dr, cc = c + dc; if (rr >= 0 && cc >= 0 && rr < h && cc < w) out[rr * w + cc] = 1; }
    }
  }
  return (g.band = out);
}

const DIRS: [number, number, number][] = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
/** 한 구간에서 펼쳐 보는 칸 수 상한 — 넘으면 «길 없음»이 아니라 «계산하지 못함»('limit'). STEP = 쉬어 가는 간격(칸) */
export const LIMIT = 300_000, STEP = 4000;
/** 길(그림 픽셀 꺾인 선, 양 끝 포함) | null = 갈 수 있는 길이 없음 | 'limit' = 상한까지 찾았지만 끝내지 못함 */
export type Route = P[] | null | 'limit';
/** 탐색 본체 — 띠 계산은 SLICE 마다, 탐색은 STEP 칸마다 한 번 쉰다(yield). 끝점이 부풀린 띠 안(구역·벽 바로 옆)이면 SNAP 안에서는 띠를 무시한다 — 금지 칸·벽 칸 자체는 언제나 못 지난다.
 *  ponytail: 부를 때마다 칸 수만큼 배열을 새로 잡는다(2000×2000 칸 ≈ 36 MB). 더 큰 지도에서 메모리가 문제면 astar.js 처럼 배열을 다시 쓴다.
 *  배열은 0 으로 둔 채 쓴다(큰 지도에서 Infinity·-1 로 채우는 것만으로 수십 ms) — cost 0 = 아직 안 감(시작 칸은 맨 먼저 done), from 은 칸 번호 + 1 */
function* search(g: Cells, a: P, b: P, limit: number): Generator<void, Route> {
  const { w, h } = g, s = cell(w, h, a), t = cell(w, h, b), bd = yield* band(g), near = SNAP / g.res;
  const by = (i: number, p: P) => Math.hypot((i % w) + 0.5 - p[0], Math.floor(i / w) + 0.5 - p[1]) <= near;
  const open = (i: number) => !g.no[i] && !g.wall?.[i] && (!bd[i] || by(i, a) || by(i, b));
  if (s < 0 || t < 0 || !open(s) || !open(t)) return null;
  const cost = new Float32Array(w * h), from = new Int32Array(w * h), done = new Uint8Array(w * h), tc = t % w, tr = Math.floor(t / w);
  const est = (i: number) => { const dx = Math.abs((i % w) - tc), dy = Math.abs(Math.floor(i / w) - tr); return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy); };
  // 작은 값 먼저 꺼내는 더미(같은 칸이 여러 번 들어갈 수 있음 — 꺼낼 때 done 으로 거른다)
  const heap: number[] = [], key: number[] = [];
  const push = (i: number, f: number) => { let k = heap.length; heap.push(i); key.push(f);
    while (k > 0) { const p = (k - 1) >> 1; if (key[p] <= f) break; heap[k] = heap[p]; key[k] = key[p]; k = p; } heap[k] = i; key[k] = f; };
  const pop = () => { const top = heap[0], i = heap.pop()!, f = key.pop()!, n = heap.length; let k = 0;
    if (n) { for (;;) { let c = 2 * k + 1; if (c >= n) break; if (c + 1 < n && key[c + 1] < key[c]) c++; if (key[c] >= f) break; heap[k] = heap[c]; key[k] = key[c]; k = c; } heap[k] = i; key[k] = f; }
    return top; };
  push(s, est(s));
  let seen = 0, hit = s === t;
  while (heap.length) {
    const i = pop();
    if (done[i]) continue;
    if (i === t) { hit = true; break; }
    if (++seen > limit) return 'limit';
    if (seen % STEP === 0) yield;
    done[i] = 1;
    const c = i % w, r = Math.floor(i / w);
    for (const [dc, dr, d] of DIRS) {
      const cc = c + dc, rr = r + dr, j = rr * w + cc;
      if (cc < 0 || rr < 0 || cc >= w || rr >= h || done[j] || !open(j)) continue;
      if (dc && dr && (!open(r * w + cc) || !open(rr * w + c))) continue;   // 모서리 자르기 금지
      const n = cost[i] + d;
      if (n < (cost[j] || Infinity)) { cost[j] = n; from[j] = i + 1; push(j, n + est(j)); }
    }
  }
  if (!hit) return null;
  const pts: P[] = [b];
  for (let i = from[t] - 1; i >= 0 && i !== s; i = from[i] - 1) pts.push([(i % w) + 0.5, Math.floor(i / w) + 0.5]);
  pts.push(a); pts.reverse();
  // 보이는 구간끼리 줄인다(앞에서부터 — 안 보이는 첫 점의 바로 앞 점을 꺾는 점으로)
  const out: P[] = [a], shut = (i: number) => !open(i);
  for (let at = 0, k = 2; k < pts.length; k++) if (walk(w, h, pts[at], pts[k], shut, true)) { out.push(pts[k - 1]); at = k - 1; }
  out.push(b);
  return out;
}
/** a → b 돌아가는 길을 한 번에 계산(시험·작은 지도용) */
export function route(g: Cells, a: P, b: P, limit = LIMIT): Route {
  for (const it = search(g, a, b, limit); ;) { const x = it.next(); if (x.done) return x.value; }
}
/** 같은 계산을 STEP 칸마다 화면에 차례를 넘기며 한다 — 긴 탐색 중에도 누름(STOP·편집)이 먹는다. 취소되면 'limit' */
export async function routeSoon(g: Cells, a: P, b: P, cancel?: AbortSignal, limit = LIMIT): Promise<Route> {
  for (const it = search(g, a, b, limit); ;) {
    const x = it.next();
    if (x.done) return x.value;
    await new Promise((r) => setTimeout(r, 0));
    if (cancel?.aborted) return 'limit';
  }
}

/** 구역 칸을 못 받았을 때만 쓰는 점-안 검사(지도 좌표, 변 위 포함은 아님) */
export function inPolygon(pg: [number, number][], x: number, y: number) {
  let hit = false;
  for (let i = 0, j = pg.length - 1; i < pg.length; j = i++) {
    const [xi, yi] = pg[i], [xj, yj] = pg[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

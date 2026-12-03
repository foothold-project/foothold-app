// 임무 동선을 도로 · 통로로(팀장 12/03 22:30 그림 248 「길은 건물 위를 지나지 않고 도로 · 통로를 따라 · 직선 · 꺾은선」).
// 도로 칸 = 지도 그림에서 블록 밖 바닥 색(회색 216 안팎 · 통로 · 둘레 길)과 큰 길 자리 배관 띠 무늬가 절반 넘는 칸. 블록 안 얇은 선은 칸 평균에서 빠진다.
// 길 = 도로 칸 위 4 방향 탐색(꺾을 때 값을 더해 꺾는 수를 줄임) → 꺾는 점만. 지점이 블록 안이면 가장 가까운 도로까지 가로 · 세로 한 줄로 나간다.
// 도로 칸을 못 찾는 판(다른 그림 꼴 · 못 읽음)은 null → 부른 쪽이 예전 직각 모서리 한 점(elbow)을 쓴다.
import type { MapVersion } from '../../../contracts/ts';
import { api } from '../api';
import { toPixel } from './mapbase';

type V = Pick<MapVersion, 'id' | 'origin' | 'resolution' | 'height' | 'width'>;
export type Roads = { w: number; h: number; k: number; road: Uint8Array };
const cache0 = new Map<string, Roads | null | 'loading'>(), subs = new Set<() => void>();
// 읽기가 끝나면(성공 · 실패 모두) 기다리던 쪽에 알림 · 그림이 오기 전에 찍은 지점은 그때 동선을 계산(Codex 23:14 감사 38 줄)
const cache = { has: (id: string) => cache0.has(id), get: (id: string) => cache0.get(id), set: (id: string, r: Roads | null | 'loading') => { cache0.set(id, r); if (r !== 'loading') subs.forEach((f) => f()); } };
export const onRoads = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const roadsLoading = (id: string) => cache0.get(id) === 'loading';

/** 그림 → 도로 칸(칸 한 변 k 픽셀). 도로 칸이 너무 적거나 많으면(그림 꼴이 다름) null */
export function roadsFrom(px: Uint8ClampedArray, W: number, H: number): Roads | null {
  const k = Math.max(1, Math.ceil(Math.max(W, H) / 800)), w = Math.ceil(W / k), h = Math.ceil(H / k), cnt = new Uint16Array(w * h), all = new Uint16Array(w * h);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, r = px[i], g = px[i + 1], b = px[i + 2], c = Math.floor(y / k) * w + Math.floor(x / k);
    all[c]++;
    // 바닥 회색(블록 밖 길) 또는 길 위 배관 띠 무늬(푸른 기 도는 회색 95~185 · 컬러 탑뷰에서 큰 길 자리)
    if ((r >= 212 && r <= 220 && g >= 215 && g <= 223 && b >= 214 && b <= 222) || (r >= 95 && r <= 185 && Math.abs(g - r - 7) <= 6 && Math.abs(b - r - 11) <= 8)) cnt[c]++;
  }
  const road = new Uint8Array(w * h);
  let n = 0;
  for (let c = 0; c < road.length; c++) if (all[c] && cnt[c] * 2 > all[c]) { road[c] = 1; n++; }
  const f = n / road.length;
  return f > 0.03 && f < 0.6 ? { w, h, k, road: close(road, w, h, 4) } : null;
}

/** 닫기(부풀린 뒤 깎기 · 반지름 r 칸): 길을 가로지르는 배관 띠 · 무늬로 끊긴 틈(2r 칸 아래)을 잇는다 */
function close(m: Uint8Array, w: number, h: number, r: number) {
  const pass = (src: Uint8Array, grow: boolean, dx: number, dy: number) => { const out = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = grow ? 0 : 1;
      for (let s = -r; s <= r; s++) { const xx = x + dx * s, yy = y + dy * s; const q = xx < 0 || yy < 0 || xx >= w || yy >= h ? (grow ? 0 : 1) : src[yy * w + xx]; if (grow ? q : !q) { v = grow ? 1 : 0; break; } }
      out[y * w + x] = v; }
    return out; };
  return pass(pass(pass(pass(m, true, 1, 0), true, 0, 1), false, 1, 0), false, 0, 1);
}

/** 판 그림을 한 번 읽어 도로 칸을 둠(다 읽기 전에는 roadsOf 가 undefined) */
export function ensureRoads(v: V) {
  if (cache.has(v.id) || typeof document === 'undefined') return;
  cache.set(v.id, 'loading');
  const img = new Image();
  img.onerror = () => cache.set(v.id, null);
  img.onload = () => {
    try {
      const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      const g = cv.getContext('2d'); if (!g) return void cache.set(v.id, null);
      g.drawImage(img, 0, 0);
      cache.set(v.id, img.naturalWidth === v.width && img.naturalHeight === v.height ? roadsFrom(g.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height) : null);
    } catch { cache.set(v.id, null); }
  };
  img.src = api.imageUrl(v.id);
}
export const roadsOf = (id: string) => { const r = cache.get(id); return r && r !== 'loading' ? r : null; };
/** 시험용: 판 id 에 도로 칸을 바로 둠 */
export const setRoads = (id: string, r: Roads | null | 'loading') => { cache.set(id, r); };

const toWorld = (v: V, px: number, py: number): [number, number] => {
  const [ox, oy, yaw] = v.origin, c = Math.cos(yaw), s = Math.sin(yaw), u = px * v.resolution, w = (v.height - py) * v.resolution;
  return [ox + c * u - s * w, oy + s * u + c * w];
};
const D4 = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

/** 칸 c 에서 가로 · 세로 네 방향으로 곧게 가 처음 닿는 도로 칸(가장 가까운 것) */
function exit(R: Roads, c: number, max = 120): number {
  if (R.road[c]) return c;
  const x0 = c % R.w, y0 = Math.floor(c / R.w);
  let best = -1, bd = Infinity;
  for (const [dx, dy] of D4) for (let s = 1; s <= max && s < bd; s++) {
    const x = x0 + dx * s, y = y0 + dy * s; if (x < 0 || y < 0 || x >= R.w || y >= R.h) break;
    if (R.road[y * R.w + x]) { best = y * R.w + x; bd = s; break; }
  }
  return best;
}

/** 도로 칸 a → b 4 방향 탐색(한 걸음 1 · 꺾음 TURN). 꺾는 칸 목록(a · b 포함) | null */
export function roadCells(R: Roads, a: number, b: number, TURN = 12): number[] | null {
  const N = R.w * R.h, cost = new Float32Array(N * 4).fill(Infinity), from = new Int32Array(N * 4).fill(-1), done = new Uint8Array(N * 4);
  const heap: number[] = [], key: number[] = [];
  const push = (s: number, f: number) => { let k = heap.length; heap.push(s); key.push(f); while (k > 0) { const p = (k - 1) >> 1; if (key[p] <= f) break; heap[k] = heap[p]; key[k] = key[p]; k = p; } heap[k] = s; key[k] = f; };
  const pop = () => { const top = heap[0], s = heap.pop()!, f = key.pop()!, n = heap.length; let k = 0;
    if (n) { for (;;) { let c = 2 * k + 1; if (c >= n) break; if (c + 1 < n && key[c + 1] < key[c]) c++; if (key[c] >= f) break; heap[k] = heap[c]; key[k] = key[c]; k = c; } heap[k] = s; key[k] = f; } return top; };
  const bx = b % R.w, by = Math.floor(b / R.w), h = (c: number) => Math.abs((c % R.w) - bx) + Math.abs(Math.floor(c / R.w) - by);
  for (let d = 0; d < 4; d++) { cost[a * 4 + d] = 0; push(a * 4 + d, h(a)); }
  let end = -1;
  while (heap.length) {
    const s = pop(); if (done[s]) continue; done[s] = 1;
    const c = s >> 2, d = s & 3; if (c === b) { end = s; break; }
    const x = c % R.w, y = Math.floor(c / R.w);
    for (let nd = 0; nd < 4; nd++) {
      const nx = x + D4[nd][0], ny = y + D4[nd][1]; if (nx < 0 || ny < 0 || nx >= R.w || ny >= R.h) continue;
      const nc = ny * R.w + nx; if (!R.road[nc]) continue;
      const ns = nc * 4 + nd, g = cost[s] + 1 + (nd === d ? 0 : TURN);
      if (g < cost[ns]) { cost[ns] = g; from[ns] = s; push(ns, g + h(nc)); }
    }
  }
  if (end < 0) return null;
  // 거꾸로 따라가며 방향이 바뀐 칸(꺾는 점) · 처음 칸만 모음
  const path: number[] = [];
  for (let s = end, d = end & 3; s >= 0; s = from[s]) { const nd = s & 3; if (nd !== d) { path.push(s >> 2); d = nd; } if (from[s] < 0) path.push(s >> 2); }
  path.reverse(); path.push(b);
  return path.filter((c, i) => i === 0 || c !== path[i - 1]);
}

/** 지도 좌표 a → b 를 도로로 잇는 사이 점(m · a · b 제외). 도로 칸이 없거나 못 이으면 null */
export function roadVia(v: V, a: { x: number; y: number }, b: { x: number; y: number }): [number, number][] | null {
  const R = roadsOf(v.id); if (!R) return null;
  const cellOf = (p: { x: number; y: number }) => { const [px, py] = toPixel(v, p.x, p.y), cx = Math.floor(px / R.k), cy = Math.floor(py / R.k);
    return cx < 0 || cy < 0 || cx >= R.w || cy >= R.h ? -1 : cy * R.w + cx; };
  const ca = cellOf(a), cb = cellOf(b); if (ca < 0 || cb < 0) return null;
  const ea = exit(R, ca), eb = exit(R, cb); if (ea < 0 || eb < 0) return null;
  const mid = roadCells(R, ea, eb); if (!mid) return null;
  const at = (c: number) => toWorld(v, ((c % R.w) + 0.5) * R.k, (Math.floor(c / R.w) + 0.5) * R.k);
  // 블록 안 지점 → 도로까지는 지점의 가로 · 세로 줄 그대로(칸 가운데로 옮기며 생기는 비스듬한 조각을 없앰)
  const pa = at(ea), pb = at(eb), ax = Math.abs(pa[0] - a.x) < Math.abs(pa[1] - a.y), bx = Math.abs(pb[0] - b.x) < Math.abs(pb[1] - b.y);
  const pts = mid.map(at);
  if (pts.length) { pts[0] = ax ? [a.x, pts[0][1]] : [pts[0][0], a.y]; const l = pts.length - 1; pts[l] = bx ? [b.x, pts[l][1]] : [pts[l][0], b.y]; }
  // 꺾는 점끼리도 가로 · 세로가 되게 이웃 값 맞춤
  for (let i = 1; i < pts.length; i++) { const p = pts[i - 1], q = pts[i]; if (Math.abs(p[0] - q[0]) < Math.abs(p[1] - q[1])) q[0] = p[0]; else q[1] = p[1]; }
  const out = pts.filter((p, i) => Math.hypot(p[0] - (i ? pts[i - 1][0] : a.x), p[1] - (i ? pts[i - 1][1] : a.y)) > 0.5 && Math.hypot(p[0] - b.x, p[1] - b.y) > 0.5);
  return orth([a.x, a.y], out.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]), [b.x, b.y]);
}

/** a → 사이 점들 → b 가 어떤 경우에도 가로 · 세로 조각만이 되게: 비스듬한 조각마다 모서리 한 점(먼저 가로)을 끼움 · 같은 자리 점은 뺌. 사이 점만 돌려줌 */
export function orth(a: [number, number], mid: [number, number][], b: [number, number]): [number, number][] {
  const out: [number, number][] = [];
  let p = a;
  for (const q of [...mid, b]) {
    if (Math.abs(p[0] - q[0]) > 0.01 && Math.abs(p[1] - q[1]) > 0.01) { const c: [number, number] = [q[0], p[1]]; out.push(c); p = c; }
    if (q !== b && (Math.abs(p[0] - q[0]) > 0.01 || Math.abs(p[1] - q[1]) > 0.01)) { out.push(q); p = q; }
  }
  return out;
}

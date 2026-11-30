// 깊이 그림 색 한 벌(W69 · 팀장 11/30 12:59 · 사진 49 「계단진 네모 · 원색 무지개 · 거의 전체 빨강」).
// 서버(agent depth/convert.py)는 거리를 OpenCV TURBO 역방향(가까움 = 255 · 짙은 빨강, 멂 = 0 · 짙은 보라)으로 칠하고 거리 모름은 검정으로 JPEG(64 KB 안 · 품질이 낮으면 8 × 8 네모)에 담아 보낸다.
// 웹은 그 색을 TURBO 표로 거리 비율로 되돌린 뒤(32 × 32 × 32 칸 미리 계산 · 표에서 먼 색 = JPEG 번짐 = 모름),
// 거리 아는 칸만 두 번 5 × 5 평균(JPEG 네모 · 계단을 지움)하고, 한 계열 색(가까움 밝은 주황 → 멂 어두운 남색)으로 다시 칠한다.
// 거리 모름은 투명(뒤 검은 판 · 겹쳐 보기면 카메라가 비침). 범례 띠도 같은 색 목록(DEPTH_GRADIENT). 옛 판(W58): RdYlBu 8 색 · 3 × 3 평균 · 모름 = 옅은 회색

/** 가까움 → 멂 */
export const DEPTH_STOPS = ['#ffc778', '#f7a259', '#e57f4f', '#c4644f', '#94505a', '#653f5e', '#3d3157', '#1e2447', '#0f1733'] as const;
export const DEPTH_GRADIENT = `linear-gradient(90deg,${DEPTH_STOPS.join(',')})`;
/** 거리 모름 칸(RGBA) · 투명 */
export const UNKNOWN_RGBA = [0, 0, 0, 0] as const;

const rgbOf = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** t = 0(가까움) ~ 1(멂) 을 256 칸 RGB 로 */
export const LUT: Uint8ClampedArray = (() => {
  const s = DEPTH_STOPS.map(rgbOf), out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = (i / 255) * (s.length - 1), k = Math.min(s.length - 2, Math.floor(p)), f = p - k;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(s[k][c] + (s[k + 1][c] - s[k][c]) * f);
  }
  return out;
})();

/** OpenCV COLORMAP_TURBO 근사(Google 다항식 · 표와 몇 단위 차이) · 색 → 거리 되돌리기용 */
export function turbo(x: number): [number, number, number] {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return [c(0.13572138 + x * (4.6153926 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))))),
    c(0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))))),
    c(0.1066733 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973)))))];
}
/** 아주 어두운 칸(TURBO 가장 어두운 끝도 가장 밝은 채널이 59) = 서버가 검정으로 칠한 거리 모름 */
const DARK = 28;
/** TURBO 표에서 이만큼(RGB 거리 제곱) 넘게 먼 색 = 모름 칸과 섞인 JPEG 번짐(어두운 빨강이 「아주 가까움」 으로 읽히지 않게) */
const FAR2 = 52 * 52;
let cube: Int16Array | null = null;
/** 5 비트 RGB 칸마다 가장 가까운 TURBO 번호(0 ~ 255) · 거리 모름 -1. 처음 쓸 때 한 번 */
function cubeOf() {
  if (cube) return cube;
  const tb = Array.from({ length: 256 }, (_, i) => turbo(i / 255)), out = new Int16Array(32 * 32 * 32);
  for (let r = 0; r < 32; r++) for (let g = 0; g < 32; g++) for (let b = 0; b < 32; b++) {
    const R = r * 8 + 4, G = g * 8 + 4, B = b * 8 + 4;
    let best = -1, bd = Infinity;
    if (Math.max(R, G, B) >= DARK) for (let i = 0; i < 256; i++) { const q = tb[i], d = (q[0] - R) ** 2 + (q[1] - G) ** 2 + (q[2] - B) ** 2; if (d < bd) { bd = d; best = i; } }
    out[(r << 10) | (g << 5) | b] = bd > FAR2 ? -1 : best;
  }
  return (cube = out);
}
/** 받은 TURBO 색 한 칸 → t(0 가까움 ~ 1 멂) · 거리 모름이면 NaN */
export function depthT(r: number, g: number, b: number) {
  if (Math.max(r, g, b) < DARK) return NaN;
  const i = cubeOf()[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
  return i < 0 ? NaN : 1 - i / 255;
}

type Img = { data: Uint8ClampedArray; width: number; height: number };
/** 거리 비율 한 판(t = 메우고 고르게 한 것 · raw = 되돌린 그대로 · a = 보이기 0 ~ 1(모름 테두리를 부드럽게) · 모름 = NaN) */
export type DepthField = { t: Float32Array; raw: Float32Array; a: Float32Array; w: number; h: number };

/** 모름 칸을 빼고 가로 · 세로 반지름 r 평균(모름 칸은 그대로 모름) */
function blur(src: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(w * h), cnt = new Uint8Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0; for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { const v = src[y * w + k]; if (v === v) { s += v; n++; } }
    tmp[y * w + x] = n ? s / n : NaN; cnt[y * w + x] = n;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (src[y * w + x] !== src[y * w + x]) { out[y * w + x] = NaN; continue; }
    let s = 0, n = 0; for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { const i = k * w + x, v = tmp[i]; if (v === v) { s += v * cnt[i]; n += cnt[i]; } }
    out[y * w + x] = n ? s / n : NaN;
  }
  return out;
}
/** 0/1 판 가로 · 세로 반지름 r 상자 평균(모름 테두리 깃털) */
function boxMask(src: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { s += src[y * w + k]; n++; } tmp[y * w + x] = s / n; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { s += tmp[k * w + x]; n++; } out[y * w + x] = s / n; }
  return out;
}
/** 작은 구멍 문턱: 이어진 모름 칸 수가 그림 넓이의 이 비율(최소 24 칸) 이하면 작은 구멍 = 이웃 값으로 메움. 큰 빈 곳(가장자리 · 먼 바깥)은 모름 그대로 */
export const HOLE_FRAC = 0.006;
/** 모름 옆 이 거리 비율 이상(먼 끝 5 % · 0.2 ~ 5 m 면 4.76 m 넘음) · HALO_NEAR 이하(가까운 끝 그 자체 · 0.22 m 아래)는 번짐으로 봄 */
const HALO_T = 0.95, HALO_NEAR = 0.005;
/** 모름 칸 메우기 반복 수(한 번에 한 칸씩 안으로) · 테두리 깃털 반지름 */
const FILL_PASS = 10;
/** 모름 테두리 깃털 반지름(받은 그림 px · 두 번 상자 평균): 폭 56 px 마다 1(160 → 3 · 320 → 6) · 화면에서 대략 12 ~ 24 px 에 걸쳐 녹음 */
export const featherOf = (w: number) => Math.max(2, Math.round(w / 56));

/** 받은 깊이 그림(TURBO) → 메우고 고르게 한 거리 비율 판.
 *  ① 작은 모름 구멍(HOLE_FRAC)은 바깥에서 안으로 이웃 평균을 반복해 메움 ② 큰 빈 곳 테두리도 몇 칸 이웃 값으로 넓혀 색을 둠(깃털 자리)
 *  ③ 거리 아는 칸만 5 × 5 두 번 평균 ④ 보이기(a) = 아는 칸 판을 부드럽게 한 값 → 모름 테두리가 계단 · 색 띠 없이 투명으로 녹음 */
export function depthField(img: Img): DepthField {
  const { data: d, width: w, height: h } = img, n = w * h, raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = depthT(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  // 모름(검정) 바로 옆 양 끝 칸 = JPEG 번짐(TURBO 두 끝 남색 · 검붉은색 ≈ 검정) → 모름. 두면 메우기가 5 m 를 모름 쪽으로 퍼뜨려 가까운 물체 테두리에 가짜 0.5 m 윤곽 · 굳은 끝(실기 표본 frame-01 왼쪽)
  const halo: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!(raw[i] >= HALO_T || raw[i] <= HALO_NEAR)) continue;
    const x = i % w, y = (i / w) | 0;
    if ((x > 0 && raw[i - 1] !== raw[i - 1]) || (x < w - 1 && raw[i + 1] !== raw[i + 1]) || (y > 0 && raw[i - w] !== raw[i - w]) || (y < h - 1 && raw[i + w] !== raw[i + w])) halo.push(i);
  }
  for (const i of halo) raw[i] = NaN;
  // 이어진 모름 덩어리 크기 → 작은 구멍 표시
  const known = new Float32Array(n), seen = new Uint8Array(n), stack = new Int32Array(n), small = Math.max(24, Math.round(n * HOLE_FRAC));
  for (let i = 0; i < n; i++) if (raw[i] === raw[i]) known[i] = 1;
  for (let i0 = 0; i0 < n; i0++) {
    if (known[i0] || seen[i0]) continue;
    let top = 0, len = 0, edge = false; stack[top++] = i0; seen[i0] = 1; const part: number[] = [];
    while (top) {
      const i = stack[--top], x = i % w, y = (i / w) | 0; part.push(i); len++;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && !known[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
    }
    if (len <= small && !edge) for (const i of part) known[i] = 1;   // 작은 안쪽 구멍 = 메울 칸(보이기 1)
  }
  // 바깥에서 안으로 이웃 평균 메우기(작은 구멍은 다 차고 큰 빈 곳은 테두리 몇 칸만)
  let cur = raw;
  for (let p = 0; p < FILL_PASS; p++) {
    const next = cur.slice(); let changed = false;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (cur[i] === cur[i]) continue;
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const v = cur[yy * w + xx]; if (v === v) { s += v; c++; } }
      if (c) { next[i] = s / c; changed = true; }
    }
    cur = next; if (!changed) break;
  }
  return { t: blur(blur(cur, w, h, 2), w, h, 2), raw, a: boxMask(boxMask(known, w, h, featherOf(w)), w, h, featherOf(w)), w, h };
}

/** 겹쳐 보기 세 구간(조정 14:55 · mai 14:58 「0.3 m 앞 침대 틀이 보여야」):
 *  ① OVER_SOLID_M(0.5 m) 안 = 진한 주황 OVER_SOLID(0.6 × 255) ② 0.5 ~ OVER_NEAR_M(1.3 m) = 옅게 OVER_SOFT(0.15 × 255) 에서 0 으로 ③ 그 밖 · 모름 = 투명도 0.
 *  0.5 m 덩어리 둘레에 밝은 윤곽: 화면 크기로 키운 판(upField)에서 0.5 m 까지 화면 px 거리(값 차 ÷ 기울기)로 좁은 띠 → 칸 모양 계단 없음 */
export const OVER_SOLID_M = 0.5, OVER_NEAR_M = 1.3, OVER_SOLID = 153, OVER_SOFT = 38, OVER_LINE_A = 230;
/** 윤곽 반폭(그리는 판 px) · 진함 넘어가는 폭(px) */
const LINE_HALF = 0.9, SOLID_EDGE = 0.8;
const SOLID_RGB = [255, 122, 36] as const, SOFT_RGB = [255, 168, 88] as const, LINE_RGB = [255, 236, 214] as const;
const sstep = (e0: number, e1: number, x: number) => { const k = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return k * k * (3 - 2 * k); };
/** 보이기 a → 투명도 비율(모름 테두리 깃털: 0.1 아래 0 · 0.9 위 1 · smoothstep) */
const vis = (a: number) => sstep(0.1, 0.9, a);

/** 거리 판을 k 배로 부드럽게 키움(쌍선형 · 모름 칸은 빼고 남은 무게로 나눔 · 보이기 a 도 같이). 칸 가운데 맞춤: 큰 판 X 는 받은 판 (X + 0.5) / k - 0.5 */
export function upField(f: DepthField, k: number): DepthField {
  const { t, a, w, h } = f, W = w * k, H = h * k, T = new Float32Array(W * H), A = new Float32Array(W * H);
  const xs = new Int32Array(W), xf = new Float32Array(W);
  for (let X = 0; X < W; X++) { const sx = Math.min(w - 1, Math.max(0, (X + 0.5) / k - 0.5)), x0 = Math.min(w - 2, Math.floor(sx)); xs[X] = Math.max(0, x0); xf[X] = w > 1 ? sx - xs[X] : 0; }
  for (let Y = 0; Y < H; Y++) {
    const sy = Math.min(h - 1, Math.max(0, (Y + 0.5) / k - 0.5)), y0 = Math.max(0, Math.min(h - 2, Math.floor(sy))), fy = h > 1 ? sy - y0 : 0, y1 = Math.min(h - 1, y0 + 1);
    for (let X = 0; X < W; X++) {
      const x0 = xs[X], x1 = Math.min(w - 1, x0 + 1), fx = xf[X], o = Y * W + X;
      const i00 = y0 * w + x0, i10 = y0 * w + x1, i01 = y1 * w + x0, i11 = y1 * w + x1;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      A[o] = a[i00] * w00 + a[i10] * w10 + a[i01] * w01 + a[i11] * w11;
      let s = 0, n = 0;
      if (t[i00] === t[i00]) { s += t[i00] * w00; n += w00; } if (t[i10] === t[i10]) { s += t[i10] * w10; n += w10; }
      if (t[i01] === t[i01]) { s += t[i01] * w01; n += w01; } if (t[i11] === t[i11]) { s += t[i11] * w11; n += w11; }
      T[o] = n > 1e-6 ? s / n : NaN;
    }
  }
  return { t: T, raw: T, a: A, w: W, h: H };
}

/** 이웃 차(가운데 차 · 한쪽이 모름이면 한쪽 차) · 칸당 거리 비율 */
const dif = (t: Float32Array, i: number, l: number, r: number) => { const a = t[l] === t[l] ? t[l] : t[i], b = t[r] === t[r] ? t[r] : t[i]; return l === r ? 0 : (b - a) / ((l === i || r === i) ? 1 : 2); };

/** 색 자리: 거리를 로그로 펴서(가까운 0.2 ~ 1 m 에 색 폭을 더 줌 · 엎드린 로봇이 보는 바닥도 한 색으로 뭉치지 않게) 0 ~ 1. ratio = 멂 / 가까움(5 / 0.2 = 25) */
export const shade = (t: number, ratio: number) => (ratio > 1 ? Math.log(1 + Math.min(1, Math.max(0, t)) * (ratio - 1)) / Math.log(ratio) : Math.min(1, Math.max(0, t)));
/** 거리 비율 판 → RGBA(그 자리에 씀). range = 받은 [가까움, 멂] m.
 *  깊이만: 색 · 투명도 = 보이기(a). 겹쳐 보기(over): 위 OVER_* 규칙 · 테두리는 보이기(a)로 투명 쪽으로만 녹음(색은 그대로) */
export function paint(f: DepthField, out: Uint8ClampedArray, over = false, [lo, hi]: [number, number] = [0, 1]) {
  const { t, a, w, h } = f, ratio = lo > 0 ? hi / lo : 1, mOf = (v: number) => lo + Math.min(1, Math.max(0, v)) * (hi - lo);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4, v = t[i], al = vis(a[i]);
    if (v !== v || al <= 0) { out[o] = UNKNOWN_RGBA[0]; out[o + 1] = UNKNOWN_RGBA[1]; out[o + 2] = UNKNOWN_RGBA[2]; out[o + 3] = UNKNOWN_RGBA[3]; continue; }
    if (!over) {
      const k = Math.round(shade(v, ratio) * 255) * 3;
      out[o] = LUT[k]; out[o + 1] = LUT[k + 1]; out[o + 2] = LUT[k + 2]; out[o + 3] = Math.round(255 * al); continue;
    }
    const m = mOf(v);
    if (m >= OVER_NEAR_M) { out[o] = SOFT_RGB[0]; out[o + 1] = SOFT_RGB[1]; out[o + 2] = SOFT_RGB[2]; out[o + 3] = 0; continue; }
    // 0.5 m 까지 그리는 판 px 거리(부호: 안 = +) = 값 차 ÷ 이웃 기울기
    const x = i % w, y = (i / w) | 0, gx = dif(t, i, x > 0 ? i - 1 : i, x < w - 1 ? i + 1 : i), gy = dif(t, i, y > 0 ? i - w : i, y < h - 1 ? i + w : i);
    const g = Math.hypot(gx, gy) * (hi - lo), sd = g > 1e-5 ? (OVER_SOLID_M - m) / g : (m < OVER_SOLID_M ? 9 : -9);
    const solid = sstep(-SOLID_EDGE, SOLID_EDGE, sd), soft = OVER_SOFT * sstep(0, 1, (OVER_NEAR_M - m) / (OVER_NEAR_M - OVER_SOLID_M));
    const fill = soft + (OVER_SOLID - soft) * solid;
    const line = (1 - sstep(LINE_HALF * 0.4, LINE_HALF * 1.6, Math.abs(sd))) * sstep(0.85, 0.97, a[i]);
    const aF = fill * (1 - line), aL = OVER_LINE_A * line, A = aF + aL;
    for (let c = 0; c < 3; c++) { const base = SOFT_RGB[c] + (SOLID_RGB[c] - SOFT_RGB[c]) * solid; out[o + c] = A > 0 ? Math.round((base * aF + LINE_RGB[c] * aL) / A) : base; }
    out[o + 3] = Math.round(Math.min(255, A) * al);
  }
  return out;
}

/** 받은 깊이 그림(ImageData · TURBO)을 그 자리에서 새 색으로 바꾼다(깊이만 보기) */
export function recolor(img: Img, range: [number, number] = [0, 1]) { paint(depthField(img), img.data, false, range); return img; }

/** 가장 가까운 곳 셈 칸(px) · 칸 안 거리 아는 칸 비율이 이것 이상일 때만(흩어진 잡음 · 번짐 한 점은 안 셈) */
export const NEAR_CELL = 8, NEAR_FILL = 0.75;
/** 가장 가까운 장애물: 되돌린 그대로(raw · 고르게 하면 앞 물체가 뒤와 섞여 멀게 읽힘)의 8 × 8 칸 평균 거리 중 가장 작은 칸(반 칸씩 밀며) · m 와 그 칸 가운데 자리(그림 폭 · 높이 비율 0 ~ 1). 셀 칸이 없으면 null.
 *  그림 크기(160 × 120 · 320 × 240 …)는 받은 그대로 · 바닥도 장애물과 같이 셈(자세 · 바닥 구분 없음) */
export function nearest(f: DepthField, [lo, hi]: [number, number]) {
  const { raw: t, w, h } = f, c = NEAR_CELL;
  let best = Infinity, bx = 0, by = 0;
  for (let y0 = 0; y0 + c <= h; y0 += c / 2) for (let x0 = 0; x0 + c <= w; x0 += c / 2) {
    let s = 0, n = 0;
    for (let y = y0; y < y0 + c; y++) for (let x = x0; x < x0 + c; x++) { const v = t[y * w + x]; if (v === v) { s += v; n++; } }
    if (n < c * c * NEAR_FILL) continue;
    if (s / n < best) { best = s / n; bx = x0; by = y0; }
  }
  if (best === Infinity) return null;
  // 고리 자리 = 그 칸 안에서 칠하는 판(f.t · 같은 해상도 · 같은 칸 가운데 좌표)이 가장 가까운 칸 → 진한 색 덩어리 위(조정 14:55)
  let px = bx + c / 2 - 0.5, py = by + c / 2 - 0.5, pm = Infinity;
  for (let y = by; y < by + c; y++) for (let x = bx; x < bx + c; x++) { const v = f.t[y * w + x]; if (v === v && f.raw[y * w + x] === f.raw[y * w + x] && v < pm) { pm = v; px = x; py = y; } }
  return { m: lo + best * (hi - lo), x: (px + 0.5) / w, y: (py + 0.5) / h };
}

/** 범례 숫자: 소수 한 자리까지, 끝 .0 은 뺌(0.2 · 5) */
export const depthM = (v: number) => String(Number(v.toFixed(1)));

// 깊이 그림 색 한 벌(W58 · 팀장 11/30 12:01 「구리게 보여주지 말고 사용자 친화적으로」).
// 서버(agent depth/convert.py)는 거리를 OpenCV TURBO 역방향(가까움 = 255 · 짙은 빨강, 멂 = 0 · 짙은 보라)으로 칠하고 거리 모름은 검정으로 JPEG 에 담아 보낸다.
// 웹은 그 색을 TURBO 표로 거리 비율로 되돌린 뒤(32 × 32 × 32 칸 미리 계산), 3 × 3 이웃 평균으로 JPEG 얼룩 · 계단을 고르게 하고,
// 한 벌의 부드러운 색(ColorBrewer RdYlBu · 가까움 따뜻 → 멂 차가움)으로 다시 칠한다. 범례 띠도 같은 색 목록(DEPTH_GRADIENT)을 쓴다.
// 거리 모름은 옅은 회색 반투명(판 색이 비침). 판 0.5 ~ 5 Hz · 최대 640 × 360 이라 한 판 몇 ms.

/** 가까움 → 멂 */
export const DEPTH_STOPS = ['#d73027', '#f46d43', '#fdae61', '#fee090', '#e0f3f8', '#abd9e9', '#74add1', '#4575b4'] as const;
export const DEPTH_GRADIENT = `linear-gradient(90deg,${DEPTH_STOPS.join(',')})`;
/** 거리 모름 칸(RGBA) */
export const UNKNOWN_RGBA = [128, 128, 128, 46] as const;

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
let cube: Int16Array | null = null;
/** 5 비트 RGB 칸마다 가장 가까운 TURBO 번호(0 ~ 255) · 거리 모름 -1. 처음 쓸 때 한 번 */
function cubeOf() {
  if (cube) return cube;
  const tb = Array.from({ length: 256 }, (_, i) => turbo(i / 255)), out = new Int16Array(32 * 32 * 32);
  for (let r = 0; r < 32; r++) for (let g = 0; g < 32; g++) for (let b = 0; b < 32; b++) {
    const R = r * 8 + 4, G = g * 8 + 4, B = b * 8 + 4;
    let best = -1, bd = Infinity;
    if (Math.max(R, G, B) >= DARK) for (let i = 0; i < 256; i++) { const q = tb[i], d = (q[0] - R) ** 2 + (q[1] - G) ** 2 + (q[2] - B) ** 2; if (d < bd) { bd = d; best = i; } }
    out[(r << 10) | (g << 5) | b] = best;
  }
  return (cube = out);
}
/** 받은 TURBO 색 한 칸 → t(0 가까움 ~ 1 멂) · 거리 모름이면 NaN */
export function depthT(r: number, g: number, b: number) {
  if (Math.max(r, g, b) < DARK) return NaN;
  const i = cubeOf()[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
  return i < 0 ? NaN : 1 - i / 255;
}

/** 받은 깊이 그림(ImageData · TURBO)을 그 자리에서 새 색으로 바꾼다 */
export function recolor(img: { data: Uint8ClampedArray; width: number; height: number }) {
  const { data: d, width: w, height: h } = img, t = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) t[i] = depthT(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4;
    if (Number.isNaN(t[i])) { d[o] = UNKNOWN_RGBA[0]; d[o + 1] = UNKNOWN_RGBA[1]; d[o + 2] = UNKNOWN_RGBA[2]; d[o + 3] = UNKNOWN_RGBA[3]; continue; }
    let s = 0, n = 0;   // 3 × 3 이웃 중 거리 아는 칸만 평균(모름 칸이 가장자리를 끌어내리지 않게)
    for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; const v = t[yy * w + xx]; if (!Number.isNaN(v)) { s += v; n++; } } }
    const k = Math.round((s / n) * 255) * 3;
    d[o] = LUT[k]; d[o + 1] = LUT[k + 1]; d[o + 2] = LUT[k + 2]; d[o + 3] = 255;
  }
  return img;
}
/** 범례 숫자: 소수 한 자리까지, 끝 .0 은 뺌(0.2 · 5) */
export const depthM = (v: number) => String(Number(v.toFixed(1)));

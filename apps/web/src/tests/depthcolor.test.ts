// W69 · 팀장 12:59: 깊이 색 한 계열(가까움 밝은 주황 → 멂 어두운 남색 · 모름 투명) · 고르게 · 겹쳐 보기 경계선 · 가장 가까운 곳 셈 · 범례 숫자
// 옛 판(W58): RdYlBu(가까움 따뜻 → 멂 차가움 파랑) · 모름 옅은 회색 반투명 · 3 × 3 평균
import { describe, expect, it } from 'vitest';
import { DEPTH_GRADIENT, DEPTH_STOPS, HOLE_FRAC, LUT, OVER_LINE_A, OVER_NEAR_M, OVER_SOFT, OVER_SOLID, OVER_SOLID_M, featherOf, upField, UNKNOWN_RGBA, depthField, depthM, depthT, nearest, paint, recolor, shade, turbo } from '../depthcolor';

const lum = (i: number) => 0.2126 * LUT[i * 3] + 0.7152 * LUT[i * 3 + 1] + 0.0722 * LUT[i * 3 + 2];
/** 서버(convert.py)처럼 거리(m) 판을 TURBO 역방향 RGBA 로 · 0 = 모름(검정) */
function turboImg(w: number, h: number, dist: (x: number, y: number) => number, lo = 0.2, hi = 5) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = dist(x, y), o = (y * w + x) * 4; data[o + 3] = 255;
    if (!(d > 0)) continue;
    const c = turbo(Math.round((255 * (hi - Math.min(hi, Math.max(lo, d)))) / (hi - lo)) / 255); data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2];
  }
  return { data, width: w, height: h };
}

describe('깊이 색(W69)', () => {
  it('색 목록: 가까움(0) 밝은 주황 · 멂(255) 어두운 남색 · 밝기는 멀수록 줄곧 어두워짐 · 이웃 칸 차이 작음 · 모름은 투명 · 범례 띠도 같은 목록', () => {
    expect(LUT[0]).toBeGreaterThan(230); expect(LUT[1]).toBeGreaterThan(160); expect(LUT[2]).toBeLessThan(140);   // 밝은 주황
    expect(LUT[255 * 3 + 2]).toBeGreaterThan(LUT[255 * 3]); expect(lum(255)).toBeLessThan(40);   // 어두운 남색
    for (let i = 1; i < 256; i++) {
      expect(lum(i)).toBeLessThanOrEqual(lum(i - 1) + 0.5);
      for (let c = 0; c < 3; c++) expect(Math.abs(LUT[i * 3 + c] - LUT[(i - 1) * 3 + c])).toBeLessThanOrEqual(6);
    }
    expect([...UNKNOWN_RGBA]).toEqual([0, 0, 0, 0]);
    for (const s of DEPTH_STOPS) expect(DEPTH_GRADIENT).toContain(s);
  });

  it('서버 TURBO 색을 거리 비율로 되돌림: 255(가까움) → 0 · 0(멂) → 1 · 검정 · 표에서 먼 어두운 번짐 = 모름', () => {
    for (const i of [0, 40, 128, 200, 255]) expect(depthT(...turbo(i / 255))).toBeCloseTo(1 - i / 255, 1);
    expect(Number.isNaN(depthT(0, 0, 0))).toBe(true); expect(Number.isNaN(depthT(12, 8, 20))).toBe(true);
    expect(depthT(60, 10, 10) < 0.5).toBe(false);   // 모름 칸 옆 JPEG 번짐(어두운 빨강) — 「아주 가까움」 으로 읽지 않음
  });

  it('색 자리 로그: 0.2 ~ 5 m 에서 1 m 가 가운데 · 양끝 0 · 1', () => {
    expect(shade(0, 25)).toBe(0); expect(shade(1, 25)).toBeCloseTo(1, 6);
    expect(shade((1 - 0.2) / 4.8, 25)).toBeCloseTo(0.5, 3);
    expect(shade(0.3, 1)).toBeCloseTo(0.3, 6);
  });

  it('다시 칠하기: 가까운 쪽 주황 · 먼 쪽 남색 · JPEG 8 칸 계단이 고르게 펴짐 · 작은 구멍은 메우고 큰 빈 곳은 투명 · 그 테두리는 계단 없이 서서히', () => {
    // 큰 빈 곳(오른쪽 위 16 × 14 · 가장자리에 닿음) · 작은 안쪽 구멍(3 × 3 · 9 칸) · 한 점 구멍
    const img = turboImg(48, 32, (x, y) => (x >= 32 && y < 14 ? 0 : (x >= 9 && x <= 11 && y >= 19 && y <= 21) || (x === 4 && y === 26) ? 0 : x < 24 ? 0.5 + Math.floor(y / 8) * 0.1 : 4.5));
    recolor(img, [0.2, 5]);
    const px = (x: number, y: number) => [...img.data.slice((y * 48 + x) * 4, (y * 48 + x) * 4 + 4)];
    const n = px(4, 16), f = px(28, 24);
    expect(n[0]).toBeGreaterThan(n[2] + 60); expect(f[2]).toBeGreaterThan(f[0]); expect(n[3]).toBe(255);
    expect(px(44, 3)).toEqual([0, 0, 0, 0]);   // 큰 빈 곳 안 = 투명(뒤 검은 판)
    expect(px(10, 20)[3]).toBe(255); expect(px(4, 26)[3]).toBe(255);   // 작은 구멍 · 한 점은 이웃 값으로 메움(검은 핀 · 얼룩 없음)
    // 큰 빈 곳 테두리(아래 변 y = 14 → 위로 들어가며): 투명도가 한 칸에 255 → 0 으로 끊기지 않고 여러 칸에 걸쳐 줄어듦
    const col = [16, 15, 14, 13, 12, 11, 10].map((y) => px(40, y)[3]);
    expect(col.filter((v) => v > 0 && v < 255).length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < col.length; i++) expect(col[i]).toBeLessThanOrEqual(col[i - 1]);
    expect(Math.max(24, Math.round(48 * 32 * HOLE_FRAC))).toBeGreaterThanOrEqual(9);
    // 8 칸 띠(0.5 · 0.6 m) 경계: 바로 옆 줄끼리 색 차이가 띠 사이 전체 차이보다 작음(계단 대신 기울기)
    const a = px(4, 7), b = px(4, 8), whole = Math.abs(px(4, 3)[1] - px(4, 12)[1]);
    expect(Math.abs(a[1] - b[1])).toBeLessThan(whole);
  });

  it('겹쳐 보기: 1.3 m 넘으면 · 모름은 투명도 0 = 카메라 그대로 · 가까울수록 진하게(mai 13:46 · 조정 14:55)', () => {
    const f = depthField(turboImg(60, 20, (x) => (x < 10 ? 0.4 : x < 20 ? 1.0 : x < 30 ? 1.6 : x < 45 ? 4 : 0)));
    const out = new Uint8ClampedArray(60 * 20 * 4); paint(f, out, true, [0.2, 5]);
    const al = (x: number, y = 10) => out[(y * 60 + x) * 4 + 3];
    expect(OVER_NEAR_M).toBe(1.3);
    expect(al(4)).toBeGreaterThan(al(14)); expect(al(14)).toBeGreaterThan(0); expect(al(4)).toBeLessThanOrEqual(OVER_SOLID + 1);
    expect(al(25)).toBe(0); expect(al(38)).toBe(0); expect(al(55)).toBe(0);   // 1.6 m · 4 m · 모름
    let farMax = 0; for (let y = 0; y < 20; y++) for (let x = 24; x < 60; x++) farMax = Math.max(farMax, al(x, y));
    expect(farMax).toBe(0);
  });

  it('겹쳐 보기 세 구간(조정 14:55): 0.5 m 안 진한 주황 0.6 안팎 · 0.5 ~ 1.3 m 옅게 0.15 에서 0 으로 · 1.3 m 밖 0 · 색은 주황 계열만(분홍 띠 없음)', () => {
    expect(OVER_SOLID_M).toBe(0.5); expect(OVER_SOLID / 255).toBeCloseTo(0.6, 1); expect(OVER_SOFT / 255).toBeCloseTo(0.15, 1);
    const ms = [0.25, 0.35, 0.7, 0.9, 1.1, 1.25, 1.4];
    const f = depthField(turboImg(140, 20, (x) => ms[Math.min(6, x / 20 | 0)]));
    const out = new Uint8ClampedArray(140 * 20 * 4); paint(f, out, true, [0.2, 5]);
    const px = (x: number, y = 10) => [...out.slice((y * 140 + x) * 4, (y * 140 + x) * 4 + 4)];
    const al = ms.map((_, i) => px(i * 20 + 10)[3]);
    expect(Math.abs(al[0] - OVER_SOLID)).toBeLessThanOrEqual(2); expect(Math.abs(al[1] - OVER_SOLID)).toBeLessThanOrEqual(2);
    expect(al[2]).toBeLessThanOrEqual(OVER_SOFT); expect(al[2]).toBeGreaterThan(OVER_SOFT * 0.5);
    for (let i = 3; i < 6; i++) expect(al[i]).toBeLessThan(al[i - 1]);
    expect(al[6]).toBe(0);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 140; x++) { const p = px(x, y); if (p[3] > 0) { expect(p[0]).toBe(255); expect(p[1]).toBeGreaterThanOrEqual(p[2]); expect(p[3]).toBeLessThanOrEqual(OVER_LINE_A); } }   // 빨강 255 · 초록 ≥ 파랑 = 주황 ~ 밝은 살구(분홍 · 보라 아님)
  });

  it('0.5 m 덩어리 윤곽(조정 14:55): 키운 판에서 둘레만 밝게 · 줄마다 윤곽 자리가 칸 크기(k) 계단 없이 1 ~ 2 px 씩 매끈하게 옮겨감', () => {
    // 2 m 바닥 위 0.3 m 원(반지름 9 칸) · 받은 40 × 30 → 6 배
    const g = depthField(turboImg(40, 30, (x, y) => (Math.hypot(x - 20, y - 15) < 9 ? 0.3 : 2))), k = 6, u = upField(g, k);
    expect([u.w, u.h]).toEqual([240, 180]);
    const out = new Uint8ClampedArray(u.w * u.h * 4); paint(u, out, true, [0.2, 5]);
    const al = (x: number, y: number) => out[(y * u.w + x) * 4 + 3];
    expect(al(120, 90)).toBeGreaterThan(OVER_SOLID - 3);   // 덩어리 안 = 진함(윤곽 아님)
    const edge: number[] = [];   // 줄마다 왼쪽 윤곽(가장 밝은 칸) x
    for (let y = 60; y <= 120; y++) { let bx = -1, bv = 0; for (let x = 0; x < 120; x++) if (al(x, y) > bv) { bv = al(x, y); bx = x; } expect(bv, `y${y}`).toBeGreaterThan(OVER_SOLID + 20); edge.push(bx); }
    for (let i = 1; i < edge.length; i++) expect(Math.abs(edge[i] - edge[i - 1]), `y${60 + i}`).toBeLessThanOrEqual(3);
  });

  it('모름 옆 「가장 멂」 번짐 한 줄은 모름으로(실기 표본 frame-01): 0.3 m 물체 테두리에 가짜 0.5 m 윤곽 · 굳은 끝 없이 투명 쪽으로만 녹음', () => {
    // 왼쪽 큰 모름 · 그 옆 한 줄 5 m(JPEG 번짐) · 오른쪽 0.26 m
    const g = depthField(turboImg(60, 30, (x) => (x < 20 ? 0 : x === 20 ? 5 : 0.26))), k = 6, u = upField(g, k);
    const out = new Uint8ClampedArray(u.w * u.h * 4); paint(u, out, true, [0.2, 5]);
    const row = Array.from({ length: u.w }, (_, x) => out[((u.h / 2) * u.w + x) * 4 + 3]);
    expect(Math.max(...row)).toBeLessThanOrEqual(OVER_SOLID + 1);   // 밝은 윤곽 없음
    for (let x = 1; x < u.w; x++) expect(row[x], `x${x}`).toBeGreaterThanOrEqual(row[x - 1] - 1);   // 왼쪽 → 오른쪽 투명도가 줄었다 늘지 않음
  });

  it('모름 옆 가까운 끝(0.2 m 그대로 · 검붉은 번짐) 한 줄도 모름으로: 「앞 x m」 는 번짐 0.2 m 가 아니라 물체', () => {
    const img = turboImg(64, 48, (x) => (x < 20 ? 0 : x < 40 ? 0.3 : 2));
    for (let y = 0; y < 48; y++) img.data.set([96, 16, 8], (y * 64 + 20) * 4);   // 실기 JPEG 번짐 색(되돌리면 0 = 0.2 m)
    const g = depthField(img);
    expect(Number.isNaN(g.raw[24 * 64 + 20])).toBe(true); expect(g.raw[24 * 64 + 21]).toBeGreaterThan(0.01);
    expect(nearest(g, [0.2, 5])!.m).toBeGreaterThan(0.28);   // 번짐 0.2 m 가 아니라 물체(0.3 m · 표 양자화로 0.35)
  });

  it('「앞 x m」 고리 자리 = 진한 색 덩어리 위(조정 14:55): 같은 해상도 · 같은 칸 가운데 좌표로 키운 판에서도 그 자리가 0.5 m 안 진한 칸', () => {
    // 0.55 m 바닥 앞 가는 기둥(0.3 m · 폭 3 칸 x 17 ~ 19): 가장 가까운 셈 칸(x 16 ~ 23)의 가운데(x 20)는 기둥 밖 → 고리는 그 칸 안 칠하는 판이 가장 가까운 칸
    const g = depthField(turboImg(64, 48, (x, y) => (x >= 17 && x <= 19 && y >= 4 && y <= 44 ? 0.3 : 0.55)));
    const n = nearest(g, [0.2, 5])!;
    expect(n.m).toBeLessThan(0.5); expect(Math.floor(n.x * 64)).toBeGreaterThanOrEqual(17); expect(Math.floor(n.x * 64)).toBeLessThanOrEqual(19);
    for (const k of [1, 4]) {
      const u = k === 1 ? g : upField(g, k), out = new Uint8ClampedArray(u.w * u.h * 4); paint(u, out, true, [0.2, 5]);
      const X = Math.floor(n.x * u.w), Y = Math.floor(n.y * u.h);
      expect(out[(Y * u.w + X) * 4 + 3], `k${k}`).toBeGreaterThan(OVER_SOLID * 0.9);
    }
  });

  it('모름 테두리 깃털 폭: 받은 160 · 320 폭 모두 화면(깊이 칸 약 612 px)에서 12 ~ 24 px 에 걸쳐 녹음(10 ~ 90 %) · 투명도 줄어드는 쪽으로만', () => {
    for (const W of [160, 320]) {
      const H = W * 3 / 4, f = depthField(turboImg(W, H, (x) => (x < W / 2 ? 0 : 0.4)));
      const out = new Uint8ClampedArray(W * H * 4); paint(f, out, false, [0.2, 5]);
      const row = Array.from({ length: W }, (_, x) => out[((H / 2) * W + x) * 4 + 3]);
      const mid = row.filter((v) => v > 25 && v < 230).length, scr = mid * 612 / W;
      expect(featherOf(W)).toBe(W === 160 ? 3 : 6);
      expect(scr, `${W}`).toBeGreaterThanOrEqual(12); expect(scr, `${W}`).toBeLessThanOrEqual(24);
      for (let x = 1; x < W; x++) expect(row[x]).toBeGreaterThanOrEqual(row[x - 1]);
    }
  });

  it('가장 가까운 곳: 4 m 벽 앞 0.6 m 상자 → 「0.6 m」 · 상자 자리 · 홀로 튄 0.2 m 한 점은 안 셈 · 모두 모름이면 없음', () => {
    const img = turboImg(64, 48, (x, y) => (x === 5 && y === 5 ? 0.2 : x >= 34 && x < 46 && y >= 14 && y < 26 ? 0.6 : 4));
    const n = nearest(depthField(img), [0.2, 5])!;
    expect(n.m).toBeGreaterThan(0.5); expect(n.m).toBeLessThan(0.75);
    expect(n.x).toBeGreaterThan(34 / 64); expect(n.x).toBeLessThan(46 / 64);
    expect(n.y).toBeGreaterThan(14 / 48); expect(n.y).toBeLessThan(26 / 48);
    expect(depthM(n.m)).toMatch(/^0\.[67]$/);
    expect(nearest(depthField(turboImg(32, 32, () => 0)), [0.2, 5])).toBeNull();
  });

  it('범례 숫자: 소수 한 자리 · 끝 .0 뺌', () => {
    expect(depthM(0.2)).toBe('0.2'); expect(depthM(5)).toBe('5'); expect(depthM(4.96)).toBe('5'); expect(depthM(0.25)).toBe('0.3');
  });
});

describe('영상 칸 점(팀장 11/30 13:02 · 그림 위 멈춤 글 없음)', () => {
  it('받는 중 = 초록 「받는 중」 · 연결은 있고 늦음 = 노랑 「N초 전 그림」 · 끊김 = 회색 · 그림 없으면 빈 칸 글(한국어만)', async () => {
    const { feedTip, feedTone, NO_SIGNAL, DEPTH_PAUSED } = await import('../drivemedia');
    const { reasonText, REASON_OTHER } = await import('../media');
    const base = { at: 1000, seq: 1, xyz: new Float32Array(0), n: 0, frame: '' as const, truncated: false, ver: 0, range: null, pose: null };
    const live = { ...base, state: 'live' as const, why: '', img: 'data:x' };
    expect(feedTone(live, 1500)).toBe('live'); expect(feedTip(live, 'rgb', 1500)).toBe('받는 중');
    expect(feedTone(live, 4200)).toBe('late'); expect(feedTip(live, 'depth', 4200)).toBe('3초 전 그림');
    const nf = reasonText('No fresh source sample within 1 second');
    expect(nf).toBe('1초 넘게 새 자료가 없습니다');   // 옛 기대: «1초 넘게 새 자료가 없습니다 (No fresh source sample within 1 second)»
    expect(feedTone({ ...base, state: 'none', why: nf, img: 'data:x' }, 2000)).toBe('off');
    expect(feedTip({ ...base, state: 'none', why: nf, img: 'data:x' }, 'depth', 2000)).toBe('1초 전 그림');
    expect(feedTip({ ...base, state: 'none', why: nf, img: '' }, 'depth', 2000)).toBe(`${NO_SIGNAL.depth} · ${DEPTH_PAUSED}`);
    expect(feedTone({ ...base, state: 'wait', why: '', img: '' }, 2000)).toBe('off');
    expect(reasonText('Some new agent failure')).toBe(REASON_OTHER);   // 모르는 영어 원문은 내보내지 않음(옛 기대: 원문 그대로)
    expect(reasonText('')).toBe('');
  });
  it('영어: 앞 거리 · 점 한 줄 · 보기 고르기 · 범례 숫자는 그대로', async () => {
    const { en } = await import('../lang');
    expect(en('앞 0.4 m')).toBe('Ahead 0.4 m'); expect(en('3초 전 그림')).toBe('Frame from 3 s ago'); expect(en('받는 중')).toBe('Receiving');
    expect(en('겹쳐 보기')).toBe('Overlay'); expect(en('깊이만')).toBe('Depth only');
    expect(en('로봇에서 영상을 받지 못하고 있습니다')).not.toMatch(/[가-힣]/);
  });
});

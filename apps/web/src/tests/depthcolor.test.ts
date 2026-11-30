// W69 · 팀장 12:59: 깊이 색 한 계열(가까움 밝은 주황 → 멂 어두운 남색 · 모름 투명) · 고르게 · 겹쳐 보기 경계선 · 가장 가까운 곳 셈 · 범례 숫자
// 옛 판(W58): RdYlBu(가까움 따뜻 → 멂 차가움 파랑) · 모름 옅은 회색 반투명 · 3 × 3 평균
import { describe, expect, it } from 'vitest';
import { DEPTH_GRADIENT, DEPTH_STOPS, LUT, OVER_EDGE, OVER_FILL, UNKNOWN_RGBA, depthField, depthM, depthT, nearest, paint, recolor, shade, turbo } from '../depthcolor';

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

  it('다시 칠하기: 가까운 쪽 주황 · 먼 쪽 남색 · 모름 투명 · JPEG 8 칸 계단이 고르게 펴짐', () => {
    const img = turboImg(48, 32, (x, y) => (x > 40 && y < 6 ? 0 : x === 10 && y === 20 ? 0 : x < 24 ? 0.5 + Math.floor(y / 8) * 0.1 : 4.5));
    recolor(img, 25);
    const px = (x: number, y: number) => [...img.data.slice((y * 48 + x) * 4, (y * 48 + x) * 4 + 4)];
    const n = px(4, 16), f = px(32, 16);
    expect(n[0]).toBeGreaterThan(n[2] + 60); expect(f[2]).toBeGreaterThan(f[0]); expect(n[3]).toBe(255);
    expect(px(44, 2)).toEqual([0, 0, 0, 0]);
    expect(px(10, 20)[3]).toBe(255);   // 바닥 위 홀로 빈 한 점은 둘레로 메움(검은 핀 구멍 없음) · 큰 빈 곳은 그대로 투명
    // 8 칸 띠(0.5 · 0.6 m) 경계: 바로 옆 줄끼리 색 차이가 띠 사이 전체 차이보다 작음(계단 대신 기울기)
    const a = px(4, 7), b = px(4, 8), whole = Math.abs(px(4, 3)[1] - px(4, 12)[1]);
    expect(Math.abs(a[1] - b[1])).toBeLessThan(whole);
  });

  it('겹쳐 보기: 면은 옅게(투명도 OVER_FILL) · 깊이가 크게 바뀌는 경계는 진하게(OVER_EDGE) · 모름은 투명', () => {
    const f = depthField(turboImg(40, 20, (x) => (x < 20 ? 0.6 : x < 36 ? 4 : 0)));
    const out = new Uint8ClampedArray(40 * 20 * 4); paint(f, out, true, 25);
    const al = (x: number, y = 10) => out[(y * 40 + x) * 4 + 3];
    expect(al(5)).toBe(OVER_FILL); expect(al(30)).toBe(OVER_FILL);
    expect([18, 19, 20, 21].some((x) => al(x) === OVER_EDGE)).toBe(true);
    expect(al(38)).toBe(0);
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

import { describe, expect, it } from 'vitest';
import { stageFit } from '../App';

// PC 무대 1920 × 1080 을 창에 맞춤: 비율 그대로, 남는 쪽은 가운데 정렬(바탕색), 스크롤 없음
describe('stageFit', () => {
  it('1920 × 1080 은 그대로', () => expect(stageFit(1920, 1080)).toEqual({ s: 1, x: 0, y: 0, h: 1080 }));
  it('1600 × 900 은 같은 비율로 줄임', () => expect(stageFit(1600, 900)).toEqual({ s: 1600 / 1920, x: 0, y: 0, h: 1080 }));
  it('주소창 · 북마크 줄로 높이가 줄면(1920 × 960) 높이에 맞추고 좌우는 바탕', () => {
    const f = stageFit(1920, 960);
    expect(f.s).toBeCloseTo(960 / 1080);
    expect(f.y).toBe(0);
    expect(f.x * 2 + 1920 * f.s).toBeCloseTo(1920);
  });
  it('큰 창(2560 × 1440)은 늘림', () => expect(stageFit(2560, 1440).s).toBeCloseTo(4 / 3));
  // 조정 00:15: 16:9 보다 세로로 긴 창(16:10 · 4:3)은 가로에 맞추고 무대 높이를 늘려 위아래 띠를 없앰. 16:9 는 한 픽셀도 그대로
  it('16:9 (1920 × 1080 · 1280 × 720 · 2560 × 1440) 는 무대 높이 1080 · 위 0 그대로', () => {
    for (const [w, h] of [[1920, 1080], [1280, 720], [2560, 1440], [1366, 768]]) { const f = stageFit(w, h); expect(f.h).toBe(1080); expect(f.y).toBeGreaterThanOrEqual(0); expect(f.y).toBeLessThan(0.5); }
  });
  it('16:10 · 4:3 은 가로에 맞추고 무대를 세로로 늘림(창 안 · 스크롤 0)', () => {
    for (const [w, h, sh] of [[1440, 1000, 1333], [1280, 800, 1200], [1024, 768, 1440], [1920, 1200, 1200]]) {
      const f = stageFit(w, h);
      expect(f.s).toBeCloseTo(w / 1920); expect(f.x).toBe(0); expect(f.h).toBe(sh);
      expect(f.y).toBeGreaterThanOrEqual(0); expect(f.y + f.h * f.s).toBeLessThanOrEqual(h + 1e-9);   // 창 안
      expect(h - f.h * f.s).toBeLessThan(1);   // 위아래 띠 없음
    }
  });
  it('4:3 보다 세로로 길면 무대는 1440 까지 · 남는 만큼만 위아래 가운데', () => {
    const f = stageFit(1000, 1000);
    expect(f.h).toBe(1440); expect(f.y).toBeCloseTo((1000 - 1440 * 1000 / 1920) / 2);
  });
  it('가로로 긴 창(1920 × 960 · 21:9)은 지금처럼 높이에 맞추고 무대 1080', () => { expect(stageFit(1920, 960).h).toBe(1080); expect(stageFit(2560, 1080).h).toBe(1080); });
});


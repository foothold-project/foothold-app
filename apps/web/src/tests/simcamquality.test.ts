// 시뮬 시점 그리기 비용 자동 낮춤(조정 20:44 · W1 실측): 소프트웨어 렌더링(swiftshader)에서 한 장 약 100 ms(MSAA) → 주 스레드 50 ms 타이머 p95 217~364 ms.
// antialias 끔 = 한 장 35 ms · p95 89~99 · 15 Hz 그대로. 느리면 1 단계 antialias 끔, 그래도 느리면 2 단계 해상도 0.5. GPU(빠름)는 그대로
import { describe, expect, it } from 'vitest';
import { QUAL_FRAMES, Quality, SLOWER_MS, SLOW_MS } from '../screens/u4/simcam';
import src from '../screens/u4/simcam.ts?raw';

const feed = (q: Quality, ms: number, n = QUAL_FRAMES) => { let changed = 0; for (let i = 0; i < n; i++) if (q.add(ms)) changed++; return changed; };

describe('시뮬 시점 그리기 비용 자동 낮춤', () => {
  it('빠른 장(GPU)만 오면 그대로: antialias 켬 · 해상도 1', () => {
    const q = new Quality();
    expect(feed(q, 8, 50)).toBe(0);
    expect([q.level, q.aa, q.scale]).toEqual([0, true, 1]);
  });
  it('느린 장 10 장(중앙 > 25 ms) → 1 단계: antialias 끔 · 한 번만 바뀜 · 9 장으로는 안 바뀜', () => {
    const q = new Quality();
    expect(feed(q, 100, QUAL_FRAMES - 1)).toBe(0);
    expect(q.add(100)).toBe(true);
    expect([q.level, q.aa, q.scale]).toEqual([1, false, 1]);
  });
  it('1 단계 뒤 새로 10 장을 다시 잼: 40 ms 아래면 머묾 · 넘으면 2 단계 해상도 0.5 · 더 내려가지 않음', () => {
    const q = new Quality(); feed(q, 100);
    expect(feed(q, SLOWER_MS - 5, 30)).toBe(0); expect(q.level).toBe(1);
    expect(feed(q, 60)).toBe(1);
    expect([q.level, q.aa, q.scale]).toEqual([2, false, 0.5]);
    expect(feed(q, 200, 50)).toBe(0); expect(q.level).toBe(2);
  });
  it('중앙값: 가끔 튀는 장(GC 등)은 낮추지 않음', () => {
    const q = new Quality();
    for (let i = 0; i < 40; i++) q.add(i % 5 === 0 ? 300 : SLOW_MS - 10);
    expect(q.level).toBe(0);
  });
  it('그리는 곳이 재고 낮춘다: render · drawImage 시간을 Quality 에 넣고, 1 단계면 렌더러를 antialias 없이 다시 만들고, 해상도는 scale 을 곱함', () => {
    expect(src).toMatch(/antialias: Q\.aa/);
    expect(src).toMatch(/Q\.add\(performance\.now\(\) - t0\)/);
    expect(src).toMatch(/\* Q\.scale/);
    expect(src).toMatch(/r\.forceContextLoss\(\); r\.dispose\(\); gl = undefined/);
  });
});

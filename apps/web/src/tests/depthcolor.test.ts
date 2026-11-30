// W58 · 팀장 12:01: 깊이 색 한 벌(가까움 따뜻 → 멂 차가움 · 부드럽게) · 서버 TURBO 색을 되돌려 다시 칠함 · 범례 숫자
import { describe, expect, it } from 'vitest';
import { DEPTH_GRADIENT, DEPTH_STOPS, LUT, UNKNOWN_RGBA, depthM, depthT, recolor, turbo } from '../depthcolor';

const warm = (i: number) => LUT[i * 3] - LUT[i * 3 + 2];   // 빨강 - 파랑

describe('깊이 색', () => {
  it('색 목록: 가까움(0) 따뜻 · 멂(255) 차가움 · 이웃 칸 차이가 작음(계단 없음) · 범례 띠도 같은 목록', () => {
    expect(warm(0)).toBeGreaterThan(100); expect(warm(255)).toBeLessThan(-80);
    for (let i = 1; i < 256; i++) for (let c = 0; c < 3; c++) expect(Math.abs(LUT[i * 3 + c] - LUT[(i - 1) * 3 + c])).toBeLessThanOrEqual(6);
    for (const s of DEPTH_STOPS) expect(DEPTH_GRADIENT).toContain(s);
  });

  it('서버 TURBO 색을 거리 비율로 되돌림: 255(가까움) → 0 · 0(멂) → 1 · 검정 = 모름', () => {
    for (const i of [0, 40, 128, 200, 255]) expect(depthT(...turbo(i / 255))).toBeCloseTo(1 - i / 255, 1);
    expect(Number.isNaN(depthT(0, 0, 0))).toBe(true); expect(Number.isNaN(depthT(12, 8, 20))).toBe(true);
  });

  it('다시 칠하기: 가까운 칸은 따뜻하게 · 먼 칸은 차갑게 · 모름은 옅은 반투명 · 모름 이웃이 평균을 끌지 않음', () => {
    const near = turbo(1), far = turbo(0), data = new Uint8ClampedArray([...near, 255, ...near, 255, 0, 0, 0, 255, ...far, 255, ...far, 255, ...far, 255]);
    const img = recolor({ data, width: 3, height: 2 });
    expect(img.data[0] - img.data[2]).toBeGreaterThan(0);   // 가까움 · 이웃에 멂이 섞여도 따뜻한 쪽
    expect([...img.data.slice(8, 12)]).toEqual([...UNKNOWN_RGBA]);
    expect(img.data[5 * 4] - img.data[5 * 4 + 2]).toBeLessThan(0);   // 멂
    expect(img.data[5 * 4 + 3]).toBe(255);
  });

  it('범례 숫자: 소수 한 자리 · 끝 .0 뺌', () => {
    expect(depthM(0.2)).toBe('0.2'); expect(depthM(5)).toBe('5'); expect(depthM(4.96)).toBe('5'); expect(depthM(0.25)).toBe('0.3');
  });
});

describe('깊이 멈춤 글(W58)', () => {
  it('남긴 그림이 있으면 «깊이 영상이 잠시 멈췄습니다 · N초 전 그림» · 그림 없이 새 자료 없음이면 개발자 글 없이 멈춤 · 다른 까닭은 그대로', async () => {
    const { depthFeedHeld, depthFeedText, NO_SIGNAL } = await import('../drivemedia');
    const { reasonText } = await import('../media');
    const base = { at: 1000, seq: 1, xyz: new Float32Array(0), n: 0, frame: '' as const, truncated: false, ver: 0, range: null, pose: null };
    expect(depthFeedHeld({ ...base, state: 'live', why: '', img: 'data:x' }, 1500)).toBe('');
    expect(depthFeedHeld({ ...base, state: 'live', why: '', img: 'data:x' }, 4200)).toBe('깊이 영상이 잠시 멈췄습니다 · 3초 전 그림');
    const nf = reasonText('No fresh source sample within 1 second');
    expect(depthFeedHeld({ ...base, state: 'none', why: nf, img: 'data:x' }, 2000)).toBe('깊이 영상이 잠시 멈췄습니다 · 1초 전 그림');
    expect(depthFeedText({ ...base, state: 'none', why: nf, img: '' }, 2000)).toBe(`${NO_SIGNAL.depth} · 깊이 영상이 잠시 멈췄습니다`);
    expect(depthFeedText({ ...base, state: 'none', why: '서버가 이 영상 채널을 받지 않습니다', img: '' }, 2000)).toBe(`${NO_SIGNAL.depth} · 서버가 이 영상 채널을 받지 않습니다`);
  });
  it('영어: 범례 · 멈춤 글', async () => {
    const { en } = await import('../lang');
    expect(en('가까움 0.2 m')).toBe('Near 0.2 m'); expect(en('멂 5 m')).toBe('Far 5 m');
    expect(en('깊이 영상이 잠시 멈췄습니다 · 3초 전 그림')).toBe('Depth video paused · frame from 3 s ago');
    expect(en('뎁스 카메라 신호 없음 · 깊이 영상이 잠시 멈췄습니다')).toBe('No depth signal · Depth video paused');
  });
});

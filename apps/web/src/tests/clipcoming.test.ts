import { describe, expect, it } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { CLIP_WAIT_MS, clipComing } from '../screens/historyu8';

const AT = '2026-12-03T07:00:00Z', t0 = Date.parse(AT);
const ev = (data: Record<string, unknown>): Ev => ({ id: '1', at: AT, category: 'SAFETY', code: 'ROBOT_FALL_OBSERVED', severity: 'ERROR', data } as unknown as Ev);

describe('클립을 기다리는 방금 사건 (조정 12/03 16:20 · 줄 다시 읽기)', () => {
  it('클립을 원했고 영상이 아직 없으면 2 분 동안만 기다림', () => {
    expect(clipComing(ev({ clip: true }), t0 + 9_000)).toBe(true);
    expect(clipComing(ev({ clip: true }), t0 + CLIP_WAIT_MS + 1)).toBe(false);
  });
  it('영상이 생겼거나 클립을 원하지 않으면 기다리지 않음', () => {
    const video = { id: 'v', start_at: '2026-12-03T06:59:50Z', end_at: '2026-12-03T07:00:05Z' };
    expect(clipComing(ev({ clip: true, retained_video: video }), t0 + 9_000)).toBe(false);
    expect(clipComing(ev({ clip: false }), t0 + 9_000)).toBe(false);
  });
});

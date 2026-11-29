import { describe, expect, it } from 'vitest';
import { driveMediaTiming } from '../drivemedia';

describe('drive-media timing', () => {
  const now = Date.parse('2026-11-29T14:31:00.100Z');
  const header = {
    captured_at: '2026-11-29T14:31:00.000Z',
    relay_sent_at: '2026-11-29T14:31:00.080Z',
    relay_queue_ms: 3.5,
  };

  it('separates local relay-queue time from wall-clock transport estimates', () => {
    expect(driveMediaTiming(header, now)).toEqual({ captureMs: 100, deliveryMs: 20, queueMs: 3.5 });
  });

  it('omits unavailable or skewed wall-clock times and keeps the relay sample', () => {
    expect(driveMediaTiming(header, now - 150)).toEqual({ captureMs: null, deliveryMs: null, queueMs: 3.5 });
    expect(driveMediaTiming({}, now)).toBeNull();
    expect(driveMediaTiming({ ...header, relay_queue_ms: Infinity }, now)).toBeNull();
  });
});

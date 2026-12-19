import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { driveMediaTiming, useDriveFeed } from '../drivemedia';
import { FakeWS } from './fakeWs';

vi.mock('../rt', () => ({ useLive: () => ({ state: { connection: 'ONLINE' } }) }));

describe('drive-media timing', () => {
  const now = Date.parse('2026-11-29T14:31:00.100Z');
  const header = {
    captured_at: '2026-11-29T14:31:00.000Z',
    relay_sent_at: '2026-11-29T14:31:00.080Z',
    relay_queue_ms: 3.5,
  };

  it('estimates capture-to-relay ingress separately from queue and delivery', () => {
    expect(driveMediaTiming(header, now)).toEqual({ captureMs: 76.5, deliveryMs: 20, queueMs: 3.5 });
  });

  it.each([false, true])('adds the timing query and event only when opted in (%s)', (enabled) => {
    const original = location.href;
    const url = new URL(original);
    url.searchParams.delete('mediaTiming');
    if (enabled) url.searchParams.set('mediaTiming', '1');
    history.replaceState(null, '', url);
    const timing = vi.fn();
    window.addEventListener('foothold:media-timing', timing);
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const originalActEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    const root = createRoot(container);
    function Probe() {
      return createElement('img', { src: useDriveFeed('r7', 'rgb').img });
    }
    const video = { t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1,
      episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA' };
    try {
      act(() => root.render(createElement(Probe)));
      const rgb = FakeWS.all.filter((w) => w.url.includes('/drive-media/')).slice(-1)[0];   // FakeWS.last 는 drive-media 소켓을 뺀다
      expect(new URL(rgb.url).search).toBe(enabled ? '?timing=1' : '');
      act(() => { rgb.open(); rgb.recv(video); });
      expect(container.firstElementChild?.getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
      expect(timing).not.toHaveBeenCalled();
      const sent = Date.now() - 20;
      act(() => rgb.recv({ ...video, seq: 2, jpeg: 'CCCC', relay_queue_ms: 5,
        relay_sent_at: new Date(sent).toISOString(), captured_at: new Date(sent - 25).toISOString() }));
      expect(container.firstElementChild?.getAttribute('src')).toBe('data:image/jpeg;base64,CCCC');
      expect(timing).toHaveBeenCalledTimes(enabled ? 1 : 0);
      if (enabled) expect(timing.mock.calls[0][0].detail).toMatchObject({
        robot: 'r7', channel: 'rgb', captureMs: 20, queueMs: 5,
      });
    } finally {
      act(() => root.unmount());
      env.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
      window.removeEventListener('foothold:media-timing', timing);
      history.replaceState(null, '', original);
    }
  });

  it('keeps capture delay stable when the browser clock is ahead or behind', () => {
    expect(driveMediaTiming(header, now + 3_600_000)?.captureMs).toBe(76.5);
    expect(driveMediaTiming(header, now - 150)).toEqual({ captureMs: 76.5, deliveryMs: null, queueMs: 3.5 });
  });

  it('omits missing or invalid relay metadata and rejects negative capture estimates', () => {
    expect(driveMediaTiming({}, now)).toBeNull();
    expect(driveMediaTiming({ ...header, relay_queue_ms: Infinity }, now)).toBeNull();
    expect(driveMediaTiming({ ...header, relay_queue_ms: 100 }, now)?.captureMs).toBeNull();
    expect(driveMediaTiming({ ...header, relay_sent_at: undefined }, now)?.captureMs).toBeNull();
  });
});

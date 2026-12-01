// mai 01:43 1: 키 안내가 3 초 뒤에도 그대로. 조종권이 잠깐(3 초보다 짧게) 꺼졌다 켜지면 다시 켜지 않음(KEY_REARM_MS) · 오래 꺼졌다 켜지면 다시 3 초.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEY_SHOW_MS, useKeyShow } from '../screens/u4/robotu4';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }); });
afterEach(() => { vi.useRealTimers(); });
function harness(mine: boolean) {
  const r = { on: false };
  const H = ({ m }: { m: boolean }) => { r.on = useKeyShow(m, false)[0]; return null; };
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<H m={mine} />));
  return { r, set: (m: boolean) => act(() => root.render(<H m={m} />)), tick: (ms: number) => act(() => { vi.advanceTimersByTime(ms); }), root };
}

describe('키 안내 다시 켜짐(mai 01:43 1)', () => {
  it('받기 → 3 초 뒤 숨음 → 조종권이 0.5 초 꺼졌다 켜져도 숨긴 채', () => {
    const h = harness(false);
    h.set(true); expect(h.r.on).toBe(true);
    h.tick(KEY_SHOW_MS + 100); expect(h.r.on).toBe(false);
    h.set(false); h.tick(500); h.set(true);
    expect(h.r.on).toBe(false);
    act(() => h.root.unmount());
  });
  it('오래(3 초 넘게) 꺼졌다 다시 받으면 다시 3 초 보임', () => {
    const h = harness(false);
    h.set(true); h.tick(KEY_SHOW_MS + 100);
    h.set(false); h.tick(KEY_SHOW_MS + 100); h.set(true);
    expect(h.r.on).toBe(true);
    h.tick(KEY_SHOW_MS + 100); expect(h.r.on).toBe(false);
    act(() => h.root.unmount());
  });
});

// 배포 중 조각 못 받음 → 한 번만 새로 고침(sessionStorage 표시로 고리 막기)
import { describe, expect, it, vi } from 'vitest';
import { RELOAD_KEY, RETRY_MS, onChunkFail } from '../chunkreload';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
const ev = () => new Event('vite:preloadError', { cancelable: true });
describe('조각 못 받음', () => {
  it('처음은 새로 고침 · 오류 삼킴 · 시각 표시', () => {
    const s = mem(), r = vi.fn(), e = ev();
    expect(onChunkFail(e, s, r, 1000)).toBe(true);
    expect(r).toHaveBeenCalledTimes(1); expect(e.defaultPrevented).toBe(true); expect(s.getItem(RELOAD_KEY)).toBe('1000');
  });
  it('새로 고친 뒤 곧 또 실패하면 다시 고치지 않음(고리 없음) · 오류는 그대로', () => {
    const s = mem(), r = vi.fn();
    onChunkFail(ev(), s, r, 1000);
    const e = ev();
    expect(onChunkFail(e, s, r, 1000 + RETRY_MS - 1)).toBe(false);
    expect(r).toHaveBeenCalledTimes(1); expect(e.defaultPrevented).toBe(false);
  });
  it('오래 지나 다음 배포에서 또 나면 한 번 더', () => {
    const s = mem(), r = vi.fn();
    onChunkFail(ev(), s, r, 1000);
    expect(onChunkFail(ev(), s, r, 1000 + RETRY_MS + 1)).toBe(true);
    expect(r).toHaveBeenCalledTimes(2);
  });
  it('저장소를 못 쓰면 새로 고치지 않음', () => {
    const r = vi.fn();
    expect(onChunkFail(ev(), null, r)).toBe(false);
    expect(onChunkFail(ev(), { getItem: () => null, setItem: () => { throw new Error('quota'); } }, r)).toBe(false);
    expect(r).not.toHaveBeenCalled();
  });
});

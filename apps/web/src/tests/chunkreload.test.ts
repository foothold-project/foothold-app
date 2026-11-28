// 배포 중 조각 못 받음 → 한 번만 새로 고침(sessionStorage 표시로 고리 막기)
import { describe, expect, it, vi } from 'vitest';
import { DEFER_MS, RELOAD_KEY, RETRY_MS, holdReload, onChunkFail, reloadHeld } from '../chunkreload';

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

// Codex P1-1(11-29): 조종 중에 다른 탭 미리 받기가 실패해도 페이지를 다시 열지 않는다(조종 끊김 · STOP 잠시 사라짐 막기)
describe('조각 못 받음 · 조종 중 · 미리 받기', () => {
  const g = (quiet: boolean, held: { v: boolean }) => ({ quiet: () => quiet, held: () => held.v });
  it('미리 받기만 도는 중이면 새로 고치지 않고 표시도 남기지 않음(조용히)', () => {
    const s = mem(), r = vi.fn(), e = ev();
    expect(onChunkFail(e, s, r, 1000, g(true, { v: false }))).toBe(false);
    expect(r).not.toHaveBeenCalled(); expect(e.defaultPrevented).toBe(false); expect(s.getItem(RELOAD_KEY)).toBeNull();
  });
  it('조종 중이면 새로 고침을 미루고, 조종이 끝나면 한 번 새로 고침', () => {
    vi.useFakeTimers();
    try {
      const s = mem(), r = vi.fn(), e = ev(), held = { v: true };
      expect(onChunkFail(e, s, r, 1000, g(false, held))).toBe(false);
      expect(e.defaultPrevented).toBe(false);   // 오류는 그대로(화면 Guard 안내) · 페이지는 그대로
      vi.advanceTimersByTime(DEFER_MS * 5); expect(r).not.toHaveBeenCalled();
      onChunkFail(ev(), s, r, 2000, g(false, held));   // 조종 중 또 실패해도 미룬 것은 하나
      held.v = false; vi.advanceTimersByTime(DEFER_MS);
      expect(r).toHaveBeenCalledTimes(1); expect(s.getItem(RELOAD_KEY)).not.toBeNull();
      vi.advanceTimersByTime(DEFER_MS * 5); expect(r).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('조종 화면 · 조종권이 있으면 held 가 true (rt · 폰 시뮬이 넣는 holdReload)', () => {
    let on = true;
    const off = holdReload(() => on);
    expect(reloadHeld()).toBe(true);
    on = false; expect(reloadHeld()).toBe(false);
    on = true; off(); expect(reloadHeld()).toBe(false);
  });
});
describe('조종 화면이 열리면 새로 고침을 미룸(rt · 폰 시뮬)', () => {
  it('rt.watch 동안 reloadHeld · 닫으면 풀림 · 폰 시뮬은 조종 단계가 아니면 잡지 않음', async () => {
    const { rt } = await import('../rt');
    await import('../phone');
    expect(reloadHeld()).toBe(false);
    const off = rt.watch('r-chunk');
    expect(reloadHeld()).toBe(true);
    off();
    expect(reloadHeld()).toBe(false);
  });
});

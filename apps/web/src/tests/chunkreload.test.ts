// 배포 중 조각 못 받음 → 한 번만 새로 고침(sessionStorage 표시로 고리 막기). 실패는 받기마다 나눈다(Codex P1-1 · 재검토 11-29)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFER_MS, RELOAD_KEY, RETRY_MS, askReload, cssFail, heldActions, holdReload, onChunkFail, ownChunkFail, reloadHeld, reloadSafely } from '../chunkreload';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
const ev = (payload: unknown = new TypeError('Failed to fetch dynamically imported module: /assets/x.js')) =>
  Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload });
const free = { held: () => false };
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => { vi.useRealTimers(); });

describe('조각 못 받음 · 새로 고침', () => {
  it('맡는 쪽이 없는 실패(three 로더 등) = 다음 틀에서 한 번 새로 고침 · 오류는 삼키지 않음 · 시각 표시', () => {
    const s = mem(), r = vi.fn(), e = ev();
    expect(onChunkFail(e, s, r, free)).toBe(false);
    expect(e.defaultPrevented).toBe(false); expect(r).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(r).toHaveBeenCalledTimes(1); expect(s.getItem(RELOAD_KEY)).toBe('1000000');
  });
  it('새로 고친 뒤 RETRY_MS 안에 또 실패하면 다시 고치지 않음(고리 없음) · 오래 지나면 한 번 더', () => {
    const s = mem(), r = vi.fn();
    expect(askReload(s, r, free)).toBe(true);
    vi.setSystemTime(1_000_000 + RETRY_MS - 1); expect(askReload(s, r, free)).toBe(false);
    vi.setSystemTime(1_000_000 + RETRY_MS + 1); expect(askReload(s, r, free)).toBe(true);
    expect(r).toHaveBeenCalledTimes(2);
  });
  it('저장소를 못 쓰면 새로 고치지 않음', () => {
    const r = vi.fn();
    expect(askReload(null, r, free)).toBe(false);
    expect(askReload({ getItem: () => null, setItem: () => { throw new Error('quota'); } }, r, free)).toBe(false);
    expect(r).not.toHaveBeenCalled();
  });
});

describe('받기마다 나누기 · 조종 중 미룸', () => {
  it('미리 받기가 자기 실패를 맡으면 새로 고치지 않음(다른 받기가 화면을 기다리는 중이어도)', () => {
    const s = mem(), r = vi.fn(), err = new TypeError('Failed to fetch dynamically imported module: /assets/b.js');
    onChunkFail(ev(err), s, r, free);
    expect(ownChunkFail(err, false, s, r, free)).toBe(false);
    vi.advanceTimersByTime(10);
    expect(r).not.toHaveBeenCalled(); expect(s.getItem(RELOAD_KEY)).toBeNull();
  });
  it('화면이 기다리던 받기의 실패 = 새로 고침(true · 부른 쪽은 기다림) · 같은 실패로 두 번 고치지 않음', () => {
    const s = mem(), r = vi.fn(), err = new TypeError('x');
    onChunkFail(ev(err), s, r, free);
    expect(ownChunkFail(err, true, s, r, free)).toBe(true);
    vi.advanceTimersByTime(10);
    expect(r).toHaveBeenCalledTimes(1);
  });
  it('알림을 거치지 않은 오류(서버 · 코드 오류)는 조각 실패가 아님', () => {
    const r = vi.fn();
    expect(ownChunkFail(new Error('render'), true, mem(), r, free)).toBe(false);
    expect(r).not.toHaveBeenCalled();
  });
  it('조종 중이면 미루고(오류는 그대로), 조종이 끝나면 한 번 새로 고침 · 미룬 것은 하나', () => {
    const s = mem(), r = vi.fn(), held = { v: true }, g = { held: () => held.v }, a = new TypeError('a'), b = new TypeError('b');
    onChunkFail(ev(a), s, r, g); expect(ownChunkFail(a, true, s, r, g)).toBe(false);
    onChunkFail(ev(b), s, r, g); vi.advanceTimersByTime(DEFER_MS * 5);
    expect(r).not.toHaveBeenCalled();
    held.v = false; vi.advanceTimersByTime(DEFER_MS);
    expect(r).toHaveBeenCalledTimes(1); expect(s.getItem(RELOAD_KEY)).not.toBeNull();
    vi.advanceTimersByTime(DEFER_MS * 5); expect(r).toHaveBeenCalledTimes(1);
  });
  it('조종 중 줄 세운 사람의 다시 시도는 뒤에 온 자동 요청(고리 막기 · 저장소 없음으로 못 고침)에 덮이지 않음', () => {
    const r = vi.fn(), held = { v: true }, g = { held: () => held.v }, a = new TypeError('a');
    expect(reloadSafely(r, g)).toBe('later');
    onChunkFail(ev(a), null, vi.fn(), g); vi.advanceTimersByTime(10);   // 저장소 없는 자동 요청 = 아무것도 못 함
    held.v = false; vi.advanceTimersByTime(DEFER_MS);
    expect(r).toHaveBeenCalledTimes(1);
  });
  it('heldActions: 지금 잡고 있는 것의 정지 · 나가기만', () => {
    let on = true;
    const act = { stop: vi.fn(), leave: vi.fn(async () => true) };
    const off = holdReload(() => on, act), off2 = holdReload(() => true);
    expect(heldActions()).toEqual([act]);
    on = false; expect(heldActions()).toEqual([]);
    off(); off2();
  });
  it('cssFail: vite 맵시 실패 글만', () => {
    expect(cssFail(new Error('Unable to preload CSS for /assets/maps.css'))).toBe(true);
    expect(cssFail(new TypeError('Failed to fetch dynamically imported module: /assets/maps.js'))).toBe(false);
    expect(cssFail('Unable to preload CSS')).toBe(false);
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

// 조정 20:25 · 하루 모의 실행을 둔 채 다른 탭: 위쪽 가운데 알림(스캔 알림 틀)에 진행 · 끝나면 「예행 보고서 보기」
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RehearseIsle, dayPct, dayRun, RISLE_OPEN, type DayRun } from '../rehearseisle';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); dayRun.set(null); vi.useRealTimers(); });
const run = (o: Partial<DayRun> = {}): DayRun => ({ floor: 'f1', map: '1층 · 마당과 배관', t0: 0, end: 600_000, t: 0, w0: 1_000, speed: 60, running: true, reportId: 'reh-1', ...o });

describe('하루 모의 실행 시계', () => {
  it('벽시계로 이어 감 · 끝에서 멈춤 · 멈춘 것은 그 자리', () => {
    expect(dayRun.now(run(), 1_000 + 5_000)).toBe(300_000);
    expect(dayPct(run(), 1_000 + 5_000)).toBe(50);
    expect(dayRun.now(run(), 1_000 + 60_000)).toBe(600_000);
    expect(dayRun.now(run({ running: false, t: 120_000 }), 99_999)).toBe(120_000);
  });
});

describe('위쪽 가운데 알림', () => {
  const mount = (away: boolean, open = vi.fn()) => { box = document.createElement('div'); document.body.append(box); act(() => { root = createRoot(box); root.render(<RehearseIsle away={away} open={open} />); }); return open; };
  it('임무 탭에서는 없음 · 다른 탭에서는 진행 % · 끝나면 예행 보고서 보기 → 그 보고서', () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000 + 5_000);
    dayRun.set(run());
    mount(false);
    expect(box.querySelector('[data-day-isle]')).toBeNull();
    act(() => root!.unmount()); box.remove();
    const open = mount(true);
    expect(box.querySelector('[data-day-isle]')!.getAttribute('data-day-isle')).toBe('on');
    expect(box.textContent).toContain('50 %');
    act(() => { vi.setSystemTime(1_000 + 20_000); vi.advanceTimersByTime(1000); });
    expect(box.querySelector('[data-day-isle]')!.getAttribute('data-day-isle')).toBe('done');
    const go = box.querySelector<HTMLButtonElement>('[data-day-isle-go]')!;
    expect(go.textContent).toBe(RISLE_OPEN);
    act(() => go.click());
    expect(open).toHaveBeenCalledWith('reh-1');
    expect(dayRun.get()).toBeNull();
  });
  it('시작 전 · 멈춘 것은 알리지 않음', () => {
    dayRun.set(run({ running: false, t: 100 }));
    mount(true);
    expect(box.querySelector('[data-day-isle]')).toBeNull();
  });
});

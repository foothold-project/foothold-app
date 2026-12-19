// 알림 소리 (REMAINING 6): 설정 alert_sound 가 켜져 있으면 종이 새로 받은 경고 · 위험 (WARN · ERROR) 알림에 한 번 울린다.
// 끈 때 · 정보 (INFO) 사건 · 처음 화면을 연 때 이미 있던 알림 · 같은 알림 다시 받기에는 울리지 않는다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { resetSound, soundFor } from '../alertsound';
import { BELL_MS, Bell } from '../screens/history';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const note = (id: string, event_id: string | null = `e-${id}`) => ({ id, event_id, kind: 'BATTERY_LOW', title: '배터리 부족', body: 'K-03 배터리', link: '#/history', read_at: null, created_at: '2026-12-05T07:00:00Z' });
const sev: Record<string, string> = {};
let sound = true;
beforeEach(() => {
  resetSound();
  sound = true;
  vi.spyOn(api, 'settings').mockImplementation(async () => ({ alert_sound: sound }) as never);
  vi.spyOn(api, 'event').mockImplementation(async (id: string) => ({ id, severity: sev[id] ?? 'INFO' }) as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('soundFor', () => {
  it('켜짐 + 주의 (WARN) 사건이면 울리고, 같은 알림은 다시 울리지 않는다', async () => {
    sev['e-a'] = 'WARN';
    const play = vi.fn();
    expect(await soundFor([note('a')], undefined, play)).toBe(true);
    expect(await soundFor([note('a')], undefined, play)).toBe(false);
    expect(play).toHaveBeenCalledTimes(1);
  });
  it('위험 (ERROR) 도 울린다 · 정보 (INFO) 만이면 울리지 않는다', async () => {
    sev['e-b'] = 'ERROR'; sev['e-c'] = 'INFO';
    const play = vi.fn();
    expect(await soundFor([note('c')], undefined, play)).toBe(false);
    expect(await soundFor([note('b')], undefined, play)).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
  });
  it('스위치가 꺼져 있으면 사건을 묻지도 않고 울리지 않는다', async () => {
    sound = false; sev['e-d'] = 'ERROR';
    const play = vi.fn();
    expect(await soundFor([note('d')], undefined, play)).toBe(false);
    expect(api.event).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });
  it('사건 없는 알림 (결재 등) 은 설정도 묻지 않는다', async () => {
    expect(await soundFor([note('x', null)], undefined, vi.fn())).toBe(false);
    expect(api.settings).not.toHaveBeenCalled();
  });
});

describe('종에 물림', () => {
  let root: Root | null = null, box: HTMLDivElement, osc = 0;
  beforeEach(() => {
    osc = 0;
    class FakeCtx {
      currentTime = 0; destination = {};
      resume() { return Promise.resolve(); }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (x: unknown) => x }; }
      createOscillator() { osc++; return { frequency: { value: 0 }, connect: (x: unknown) => x, start() {}, stop() {} }; }
    }
    vi.stubGlobal('AudioContext', FakeCtx);
  });
  afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });

  it('처음 받은 목록은 조용하고, 다음 받기의 새 주의 알림에 울린다', async () => {
    vi.useFakeTimers();
    sev['e-old'] = 'WARN'; sev['e-new'] = 'WARN';
    let items = [note('old')];
    vi.spyOn(api, 'notifications').mockImplementation(async () => ({ items, unread_count: items.length, next_cursor: null }) as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Bell />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(osc).toBe(0);
    items = [note('new'), note('old')];
    await act(async () => { await vi.advanceTimersByTimeAsync(BELL_MS + 10); });
    expect(osc).toBe(2);   // 두 음 한 번
    await act(async () => { await vi.advanceTimersByTimeAsync(BELL_MS + 10); });
    expect(osc).toBe(2);
  });
});

// 로봇 마이크 깨움 듣기 켜고 끄기 (팀장 12/07 13:07): 음성 명령 창 머리 줄 스위치. 기본 꺼짐 · 실기 연결일 때만 바꿈 · 시뮬은 회색
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { RobotWakeSwitch } from '../screens/voice-guide';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root, state = { enabled: false, available: true };
const sets: boolean[] = [];
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  state = { enabled: false, available: true }; sets.length = 0;
  vi.spyOn(api, 'robotWake').mockImplementation(async () => ({ ...state }));
  vi.spyOn(api, 'setRobotWake').mockImplementation(async (_r: string, enabled: boolean) => { sets.push(enabled); state = { ...state, enabled }; return { ...state }; });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const sw = () => host.querySelector<HTMLButtonElement>('[data-robot-wake]')!;

describe('RobotWakeSwitch', () => {
  it('실기: 지금 값 (꺼짐) 을 보이고 누르면 켬 → 서버에 보낸다', async () => {
    act(() => root.render(<RobotWakeSwitch robot="r1" sim={false} />));
    await flush();
    expect(sw().dataset.robotWake).toBe('off');
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(sw().disabled).toBe(false);
    await act(async () => { sw().click(); });
    await flush();
    expect(sets).toEqual([true]);
    expect(sw().dataset.robotWake).toBe('on');
    expect(sw().textContent).toContain('켬');
  });
  it('연결 안 됨: 회색 (누를 수 없음)', async () => {
    state = { enabled: false, available: false };
    act(() => root.render(<RobotWakeSwitch robot="r1" sim={false} />));
    await flush();
    expect(sw().disabled).toBe(true);
  });
  it('시뮬 로봇: 회색 · 서버에 묻지도 않음', async () => {
    act(() => root.render(<RobotWakeSwitch robot="r1" sim />));
    await flush();
    expect(sw().disabled).toBe(true);
    expect(api.robotWake).not.toHaveBeenCalled();
  });
});

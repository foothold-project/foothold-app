// 로봇 마이크 깨움 듣기 켜고 끄기 (팀장 12/07 13:07 · 13:51): 조종 화면 말하기 위에 늘 보이는 스위치. 기본 꺼짐 · 실기 연결일 때만 바꿈 ·
// 시뮬 · 연결 끊김은 숨기지 않고 밝은 회색 (누르면 까닭 한 줄)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import u4css from '../screens/u4/u4.css?raw';
import { RobotWakeSwitch, WAKE_OFFLINE, WAKE_SIM } from '../screens/voice-guide';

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
const sw = () => host.querySelector<HTMLElement>('[data-robot-wake]')!;
const off = () => sw().getAttribute('aria-disabled') === 'true';

describe('RobotWakeSwitch', () => {
  it('실기: 지금 값 (꺼짐) 을 보이고 누르면 켬 → 서버에 보낸다', async () => {
    act(() => root.render(<RobotWakeSwitch robot="r1" sim={false} />));
    await flush();
    expect(sw().dataset.robotWake).toBe('off');
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(off()).toBe(false);
    await act(async () => { sw().click(); });
    await flush();
    expect(sets).toEqual([true]);
    expect(sw().dataset.robotWake).toBe('on');
    expect(sw().getAttribute('aria-checked')).toBe('true');
    expect(sw().querySelector('.sw.on')).not.toBeNull();
  });
  it('조종 화면 · 음성 명령 창 두 스위치가 같은 상태 하나 (창에서 켜고 닫으면 바깥도 곧바로 켬 · Codex 68b9 막음 2)', async () => {
    let resolveRead: ((v: { enabled: boolean; available: boolean }) => void) | null = null;
    const outer = <div id="outer"><RobotWakeSwitch robot="r2" sim={false} /></div>;
    act(() => root.render(outer));
    await flush();
    const at = (id: string) => host.querySelector<HTMLElement>(`#${id} [data-robot-wake]`)!;
    expect(at('outer').dataset.robotWake).toBe('off');
    // 창을 열 때 시작된 조회가 켠 뒤에 옛 값 (꺼짐) 으로 돌아와도 덮지 않는다
    vi.mocked(api.robotWake).mockImplementationOnce(() => new Promise((r) => { resolveRead = r; }));
    act(() => root.render(<>{outer}<div id="modal"><RobotWakeSwitch robot="r2" sim={false} /></div></>));
    expect(at('modal').dataset.robotWake).toBe('off');
    await act(async () => { at('modal').click(); });
    await flush();
    expect(sets).toEqual([true]);
    expect(at('modal').dataset.robotWake).toBe('on');
    expect(at('outer').dataset.robotWake).toBe('on');
    await act(async () => { resolveRead?.({ enabled: false, available: true }); });
    act(() => root.render(outer));
    expect(at('outer').dataset.robotWake).toBe('on');
  });
  it('연결 안 됨: 보이되 회색 · 누르면 까닭만 (서버에 보내지 않음)', async () => {
    state = { enabled: false, available: false };
    const why: string[] = [];
    act(() => root.render(<RobotWakeSwitch robot="r1" sim={false} why={(t) => why.push(t)} />));
    await flush();
    expect(off()).toBe(true);
    await act(async () => { sw().click(); });
    expect(why).toEqual([WAKE_OFFLINE]);
    expect(sets).toEqual([]);
  });
  it('시뮬 로봇: 보이되 회색 · 서버에 묻지도 않음', async () => {
    const why: string[] = [];
    act(() => root.render(<RobotWakeSwitch robot="r1" sim why={(t) => why.push(t)} />));
    await flush();
    expect(off()).toBe(true);
    await act(async () => { sw().click(); });
    expect(why).toEqual([WAKE_SIM]);
    expect(api.robotWake).not.toHaveBeenCalled();
  });
  it('누를 수 없음은 두 판 같은 밝은 회색 (2D · 3D 비활성 규칙 #DCE0DE · #5E6662, 흐림으로 가리지 않음)', () => {
    const css = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = Object.fromEntries([...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]));
    const gray = rules['.u4 .btn.micsw[aria-disabled="true"]'];
    expect(gray).toContain('background:#DCE0DE!important');
    expect(gray).toContain('color:#5E6662!important');
    expect(gray).toContain('opacity:1!important');
    expect(Object.keys(rules).some((k) => k.includes('.proto.light') && k.includes('micsw[aria-disabled'))).toBe(false);   // 판마다 갈리지 않음
  });
});

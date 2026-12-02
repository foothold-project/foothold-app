// V15 (조정 04:20): 폰 임무 없는 첫 화면 왼쪽 아래 = 다음 일 카드(「다음 n / m」 · 시작 시각 · PC 관제와 같은 말 「할 일 0 / 지점 수」),
// 오늘 남은 일이 없으면 「임무 추가」 단추 하나. 일정을 받기 전에는 아무것도 그리지 않음. 가로 칩 꺾쇠 틈 규칙(「K...」 줄임 고침)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { HomeCard, endedLine } from '../screens/u1mission';
import { setLang } from '../lang';
import u1AppCss from '../screens/u1.app.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const iso = (minFromNow: number) => new Date(Date.now() + minFromNow * 60000).toISOString();
async function show(slots: object[], add = () => {}) {
  vi.spyOn(api, 'schedule').mockResolvedValue({ slots } as never);
  vi.spyOn(api, 'plan').mockImplementation(((kind: string) => Promise.resolve(kind === 'scenarios'
    ? { name: '가스 측정', waypoints: [{ x: 0, y: 0, map_version_id: 'v1' }, { x: 1, y: 0, map_version_id: 'v1' }, { x: 2, y: 0, map_version_id: 'v1' }], map_version_ids: ['v1'] } : null)) as never);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<HomeCard robot="r7" add={add} />); });
  await flush();
}
const slot = (start: number, end: number, extra: object = {}) => ({ robot_id: 'r7', kind: 'CONFIRMED', start: iso(start), end: iso(end), scenario_id: 's1', scenario_version: 1, run_id: null, ...extra });

describe('V15 폰 첫 화면 다음 일 카드', () => {
  it('오늘 다음 일 = 「다음 2 / 2」 · 시작 시각 · 「할 일 0 / 3」 · 약 n 분', async () => {
    await show([slot(-120, -90, { run_id: 'done1' }), slot(30, 55), { ...slot(40, 60), robot_id: 'other' }]);
    const card = box.querySelector('[data-u1-home-card="next"]')!;
    expect(card.textContent).toContain('다음 2 / 2');
    expect(card.textContent).toContain('가스 측정');
    expect(card.textContent).toMatch(/\d\d:\d\d 시작/);
    expect(card.textContent).toContain('할 일 0 / 3');
    expect(card.textContent).toContain('약 25 분');
    expect(box.querySelector('[data-u1-add-mission]')).toBeNull();
  });
  it('오늘 남은 일이 없으면 「임무 추가」 하나 · 누르면 add', async () => {
    const add = vi.fn();
    await show([slot(-120, -90, { run_id: 'done1' })], add);
    expect(box.querySelector('[data-u1-home-card="next"]')).toBeNull();
    const b = box.querySelector<HTMLButtonElement>('[data-u1-add-mission]')!;
    expect(b.textContent).toBe('임무 추가');
    act(() => b.click());
    expect(add).toHaveBeenCalledTimes(1);
  });
  it('다음 칸은 있는데 시나리오를 받는 중이면 그리지 않음(「임무 추가」 가 비치지 않게 · 부하 05:00 그림)', async () => {
    vi.spyOn(api, 'schedule').mockResolvedValue({ slots: [slot(30, 55)] } as never);
    vi.spyOn(api, 'plan').mockReturnValue(new Promise(() => {}) as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<HomeCard robot="r7" add={() => {}} />); });
    await flush();
    expect(box.innerHTML).toBe('');
  });
  it('일정을 받기 전에는 그리지 않음(「임무 추가」 가 잠깐 비치지 않게)', () => {
    vi.spyOn(api, 'schedule').mockReturnValue(new Promise(() => {}) as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<HomeCard robot="r7" add={() => {}} />); });
    expect(box.innerHTML).toBe('');
  });
  it('가로 임무 칩(꺾쇠)은 펼친 칩과 같은 틈 4 · 끝 8 (915 에서 「K...」 줄던 것)', () => {
    expect(u1AppCss).toContain('.u1d .u1-chip:has(>[data-u1-chip-fold]){gap:4px!important;padding-inline-end:8px!important}');
  });
});

describe('폰 지난 일 끝 말: 「건너뜀」 대신 까닭(팀장 12/02 04:11 · 조정 05:07)', () => {
  it('SKIPPED · MISSED 는 서버 run_code 까닭 · 모르는 코드는 「시작 못 함」 · 영어도', () => {
    expect(endedLine({ run_state: 'SKIPPED', run_code: 'LEASE_HELD' })).toBe('사람이 조종 중이라 미룸');
    expect(endedLine({ run_state: 'SKIPPED', run_code: 'STOP_LATCHED' })).toBe('사람이 멈춰 둬서 미룸');
    expect(endedLine({ run_state: 'MISSED', run_code: 'ROBOT_OFFLINE' })).toBe('로봇 연결이 끊겨 시작 못 함');
    expect(endedLine({ run_state: 'SKIPPED', run_code: 'NEW_CODE' })).toBe('시작 못 함');
    expect(endedLine({ run_state: 'DONE', run_code: null })).toBe('끝남');
    for (const c of ['LEASE_HELD', 'STOP_LATCHED', 'NEW_CODE']) expect(endedLine({ run_state: 'SKIPPED', run_code: c })).not.toContain('건너뜀');
    try { setLang('en'); expect(endedLine({ run_state: 'SKIPPED', run_code: 'LEASE_HELD' })).toBe('Held back: someone was driving'); } finally { setLang('ko'); }
  });
});

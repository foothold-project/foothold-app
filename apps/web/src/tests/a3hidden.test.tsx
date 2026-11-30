// A3 (팀장 11/29 19:10): 임무는 사람이 보든 안 보든 돈다. 직접 조종 중에 앱을 나가거나 탭을 바꾸면 그 로봇만 그 자리에 선다.
// 서버 feature/a3-hidden-mission-1129: 임무가 돌면 hidden 이 lease 를 RUN 으로 넘김(정지 없음) · 아니면 lease null → STOP.
// 웹: 임무 중 숨김 = 안내 없음 · 0 안 보냄. 직접 조종 숨김 = 이름 든 띠 한 줄 + 부연. 모두 재개 옆 글 = 「탭을 떠나도 임무는 계속」.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { HIDDEN_RUN_WHY, HIDDEN_STOP, HIDDEN_WHY, rt } from '../rt';
import { TAB_NOTE } from '../fleetunlock';
import { EN, EN_RULES } from '../lang.en';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { useLocalBell } from '../proto/toasts';
/** 종에 남긴 섬 알림(W128 · 긴 까닭은 종에만) */
const useLocalBellSnap = () => { let b: ReturnType<typeof useLocalBell> = []; const P = () => { b = useLocalBell(); return null; }; const r = createRoot(document.createElement('div')); act(() => r.render(<P />)); act(() => r.unmount()); return b; };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
let settingsMock: { mockRestore(): void }, hidden = false;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 }); } }) as never);
  hidden = false;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); });

function mount() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ON} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); push('r7'); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const hide = () => act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
const show = () => act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
/** W118: 로봇 탭(섬이 있는 화면)에서는 「그 자리에 세웠습니다」 가 머리줄 띠가 아니라 위 가운데 알림 섬 경고 한 줄(종에 남김) */
const isle = () => box.querySelector('[data-u4-alert] [data-u4-isle-note]')?.closest('.irow') as HTMLElement | null;
const isleSaid = () => isle()?.textContent ?? '';
const inIsle = (name = 'Go2-7') => { expect(isleSaid()).toContain(HIDDEN_STOP(name)); expect(box.querySelector('[data-hidden-stop]')).toBeNull(); };
const RUN = { run_id: 'run-1', status: 'MOVING', step: 1, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } as unknown as ScreenState['run'];

describe('A3 화면을 떠남: 임무는 계속 · 직접 조종만 섬', () => {
  it('(a) 임무가 도는 로봇(재개 뒤 조종권을 쥔 채) 탭 숨김 = hidden 한 번 · 띠 없음 · 그 뒤 0 안 보냄', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'RUNNING', run: RUN }); });
    expect(rt.get('r7').lease).toBe('L5');
    hide();
    expect(w.of('hidden').map((m) => m.robot)).toEqual(['r7']);
    const n = w.of('cmd').length;
    act(() => { vi.advanceTimersByTime(2000); });
    expect(w.of('cmd').length).toBe(n);
    show();
    expect(box.querySelector('[data-hidden-stop]')).toBeNull();
    expect(rt.get('r7').notice).toBeUndefined();
  });
  it('(b) 직접 조종 중(임무 없음) 탭 숨김 = 그 로봇 이름 든 띠 한 줄 + 부연 · 다시 조종권을 받으면 띠 사라짐', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'TELEOP' }); });
    hide();
    expect(w.of('hidden').map((m) => m.robot)).toEqual(['r7']);
    show();
    inIsle();
    expect(isleSaid()).not.toContain(HIDDEN_WHY);   // 한 줄 · 설명 문장 없음(W126 · R35)
    expect(isle()!.getAttribute('data-tone')).toBe('warn');
    expect(HIDDEN_STOP('K-03')).toBe('K-03 세움 · 화면 벗어남');
    expect(HIDDEN_WHY).toBe('앱을 나가거나 다른 탭으로 옮기면 직접 조종하던 로봇은 멈춥니다. 돌아와서 다시 조종하세요. 임무 중인 로봇은 계속 갑니다.');
    expect(rt.left()).toEqual([]);   // 섬 · 종에 냈으면 띠 목록에서 뺌(다른 화면으로 가도 머리줄에 다시 뜨지 않음)
    act(() => { w.recv(lease('r7', PARK, 'L6')); });
    expect(box.querySelector('[data-hidden-stop]')).toBeNull();
  });
  it('(b) 멈춘 임무(PAUSED)를 손으로 조종하던 로봇도 섬 = 띠', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'PAUSED', run: { ...RUN!, status: 'PAUSED' } as ScreenState['run'] }); });
    hide(); show();
    inIsle();
  });
  it('[reviewer H2] 임무가 MOVING 이어도 잠겨 있으면(latched true) 숨김 = 섬 · 띠', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: true, status: 'RUNNING', run: RUN }); });
    hide(); show();
    inIsle();
  });
  it.each(['COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'])('[reviewer H3] 끝난 임무(%s)가 남은 채 직접 조종 · 숨김 = 섬 · 띠', (status) => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'TELEOP', run: { ...RUN!, status } as ScreenState['run'] }); });
    hide(); show();
    inIsle();
  });
  it('[reviewer H5] 로그아웃 뒤 다음 계정 화면에 앞 계정의 「세웠습니다」 띠가 없음', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'TELEOP' }); });
    hide(); show();
    inIsle();
    act(() => { root?.unmount(); }); root = null; box.remove();
    act(() => { rt.disconnect(); });   // 로그아웃
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={ON} />); });   // 다른 계정
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); push('r7'); });
    expect(rt.left()).toEqual([]);
    expect(box.querySelector('[data-hidden-stop]')).toBeNull();
  });
  it('[reviewer H7 · W118] 섬 없는 화면(관제)으로 옮긴 뒤 돌아오면 머리줄 띠 · 「닫기」 = 띠 사라짐 · 같은 로봇이 다시 숨김으로 서면 띠가 다시 뜸', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'TELEOP' }); });
    hide(); act(() => { location.hash = '#/control'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); show();
    expect(box.querySelector('[data-u4-alert]:not([data-app-isle])')).toBeNull();   // 로봇 화면 섬이 없는 화면 · 머리줄 아래 작은 섬(W126)
    const close = () => [...box.querySelectorAll<HTMLButtonElement>('[data-hidden-stop="r7"] button')].find((b) => b.textContent === '닫기')!;
    expect(close()).toBeTruthy();
    // W126(R35): 옛 세 줄 빨간 상자 대신 작은 섬 한 줄 「Go2-7 세움 · 화면 벗어남」 · W128: title 없음 · 긴 설명은 종에만
    const line = box.querySelector<HTMLElement>('[data-band] > .isle[data-app-isle] .irow[data-tone="stop"] [data-hidden-stop="r7"]')!;
    expect(line.textContent!.replace(/닫기$/, '').trim()).toBe(`▲ ${HIDDEN_STOP('Go2-7')}`);
    expect(line.title).toBe(''); expect(line.textContent).not.toContain(HIDDEN_WHY);
    expect(useLocalBellSnap().some((x) => x.sub === HIDDEN_WHY && x.title === HIDDEN_STOP('Go2-7'))).toBe(true);
    expect(box.querySelector('.ap-toast, [data-toast]')).toBeNull();
    act(() => { close().click(); });
    expect(box.querySelector('[data-hidden-stop]')).toBeNull(); expect(rt.left()).toEqual([]);
    act(() => { w.recv(lease('r7', PARK, 'L6')); });   // 다시 조종 · 다시 숨김
    hide(); show();
    expect(box.querySelector('[data-band] [data-hidden-stop="r7"]')).not.toBeNull();
  });
  it('모두 재개 옆 글 · 영어 키', () => {
    expect(TAB_NOTE).toBe('탭을 떠나도 임무는 계속 갑니다 · 직접 조종하던 로봇만 멈춤');
    expect(EN[TAB_NOTE]).toBeTruthy();
    expect(EN[HIDDEN_WHY]).toBeTruthy();
    const rule = EN_RULES.find(([re]) => re.test(HIDDEN_STOP('K-03')));
    expect(rule && rule[1](rule[0].exec(HIDDEN_STOP('K-03'))!)).toContain('K-03');
  });
  it('(e) 임무가 도는 줄 알고 떠났는데 서버가 세움(시작 · 재개 · 복귀 · 손 조종 직후 1 s) = 돌아오면 왜 섰는지 띠 · 다시 받으면 사라짐', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'RUNNING', run: RUN }); });
    hide();
    act(() => { w.recv(lease('r7', null)); });   // 서버: lease null → STOP (넘기지 않음)
    show();
    inIsle();
    expect(isleSaid()).not.toContain(HIDDEN_RUN_WHY);   // 한 줄(W126)
    expect(HIDDEN_RUN_WHY).toBe('임무를 시작 · 재개 · 복귀하거나 손으로 조종한 직후라 임무가 도는지 확인하기 전에 떠나, 안전하게 세웠습니다. 조종권을 받고 재개를 누르면 이어 갑니다.');
    expect(EN[HIDDEN_RUN_WHY]).toBeTruthy();
    act(() => { w.recv(lease('r7', PARK, 'L6')); });
    expect(box.querySelector('[data-hidden-stop]')).toBeNull();
  });
  it('(e) 서버가 임무로 넘김(holder RUN) = 띠 없음', () => {
    mount();
    act(() => { w.recv(lease('r7', PARK, 'L5')); push('r7', { latched: false, status: 'RUNNING', run: RUN }); });
    hide();
    act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); w.recv(lease('r7', null)); });   // 넘김 뒤 임무가 끝나 비워짐 = 섬 아님
    show();
    expect(box.querySelector('[data-hidden-stop]')).toBeNull();
  });
});

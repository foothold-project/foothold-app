// 폰 흐름 4 판(menu PHONE_V4 · 시안 phone-flow-v4): 첫 화면 = 홈, 등록 한 페이지(머리 단계 막대 · 오른쪽 「순서」), 밝기 세 칸.
// setup.ts 가 시험마다 끄므로 여기서 켠다. 가짜 api · 실기 없음
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_V4, tabFromHash, tabsFor } from '../menu';
import { PairDone, PairName } from '../screens/phonepair';
import { themePref } from '../theme';
import { Settings } from '../screens/settings';
import type { Robot, User } from '../fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { PHONE_V4.on = true; });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const draw = async (el: JSX.Element) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); await act(async () => root!.render(el)); };
const R = (p: Partial<Robot> = {}) => ({ id: 'r1', name: 'K-01', sim: false, online: true, owner: 'o1', ownerName: '총괄', ...p }) as unknown as Robot;

describe('폰 4 판 첫 화면', () => {
  it('폰 첫 탭 = 홈 · #/fleet · #/check 는 숨은 탭으로 열림', () => {
    expect(tabsFor(true)[0].id).toBe('home');
    expect(tabFromHash('', true)).toBe('home');
    expect(tabFromHash('#/fleet/add', true)).toBe('fleet');
    expect(tabFromHash('#/check/r1', true)).toBe('check');
    expect(tabsFor(false).some((t) => t.id === 'home')).toBe(false);   // PC 메뉴는 그대로
  });
});

describe('폰 4 판 로봇 등록 한 페이지', () => {
  it('확인 · 이름(reg3) = 머리 「로봇 등록」 2 / 3 · 순서 셋째가 지금 · 떠 있는 카드 없음', async () => {
    await draw(<PairName fromOffer serial="B42D-1" expires={new Date(Date.now() + 9 * 60_000).toISOString()} name="Go2-0001" setName={() => {}} busy={false} msg="" submit={(e) => e.preventDefault()} close={() => {}} />);
    const s = box.querySelector('section')!;
    expect(s.classList.contains('p4')).toBe(true);
    expect(s.querySelector('h1')!.textContent).toBe('로봇 등록');
    expect(s.querySelector('[data-pair-steps]')!.getAttribute('aria-label')).toBe('3 단계 중 2 단계');
    expect(s.querySelector('[aria-current=step]')!.textContent).toContain('로봇 확인 · 이름');
    expect(s.querySelector('[data-pair-serial]')!.textContent).toBe('B42D-1');
    expect(s.querySelector('.g')).toBeNull();
  });
  it('끝(reg4) = 3 / 3 · 순서 넷 모두 지나감 · 내 로봇 보기', async () => {
    const toMine = vi.fn();
    await draw(<PairDone fromOffer name="K-01" again={false} robot={R()} user={{ id: 'o1', role: 'ORG_ADMIN' } as unknown as User} scan={() => {}} toMine={toMine} close={() => {}} />);
    expect(box.querySelector('[data-pair-steps]')!.getAttribute('aria-label')).toBe('3 단계 중 3 단계');
    expect(box.querySelectorAll('.p4-rail li.d').length).toBe(4);
    expect(box.querySelector('[data-pair-done]')!.textContent).toContain('K-01을 연결했습니다');
    act(() => [...box.querySelectorAll('button')].find((b) => b.textContent === '내 로봇 보기')!.click());
    expect(toMine).toHaveBeenCalledOnce();
  });
});

describe('폰 4 판 설정', () => {
  it('왼쪽 줄 = 계정 · 알림 · 밝기 · 사용자와 권한 · 현장 연결 · 로봇 · 정지 단추 없음 · 밝기 세 칸이 테마를 바꿈', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const home = vi.fn();
    await draw(<Settings user={{ id: 'o1', name: '총괄', role: 'ORG_ADMIN' } as unknown as User} setMe={() => {}} refresh={() => {}} v4={{ home, light: true }} />);
    expect([...box.querySelectorAll('[role=tab]')].map((b) => b.textContent)).toEqual(['계정', '알림', '밝기', '사용자와 권한총괄만', '현장 연결', '로봇']);
    expect([...box.querySelectorAll('button')].filter((b) => /^(정지|STOP)$/.test(b.textContent!.trim()))).toEqual([]);
    act(() => box.querySelector<HTMLButtonElement>('#st-t-view')!.click());
    expect([...box.querySelectorAll('[data-theme-pick]')].map((b) => b.textContent)).toEqual(['밝음', '어둠', '기기 따라']);
    act(() => box.querySelector<HTMLButtonElement>('[data-theme-pick=dark]')!.click());
    expect(themePref()).toBe('dark');
    act(() => box.querySelector<HTMLButtonElement>('[data-p4-back]')!.click());
    expect(home).toHaveBeenCalledOnce();
  });
});

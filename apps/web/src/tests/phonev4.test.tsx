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
  it('확인 · 이름(reg3) = 머리 「로봇 등록」 2 / 3 · 두 판(승인 모바일 판) · 떠 있는 카드 없음', async () => {
    await draw(<PairName fromOffer serial="B42D-1" expires={new Date(Date.now() + 9 * 60_000).toISOString()} name="Go2-0001" setName={() => {}} busy={false} msg="" submit={(e) => e.preventDefault()} close={() => {}} />);
    const s = box.querySelector('section')!;
    expect(s.classList.contains('p4')).toBe(true);
    expect(s.querySelector('h1')!.textContent).toBe('로봇 등록');
    expect(s.querySelector('[data-pair-steps]')!.getAttribute('aria-label')).toBe('3 단계 중 2 단계');
    // 팀장 12/03 13:30 7번 · 승인 모바일 판 check: 순서 줄 없이 왼 판(확인) · 오른 판(이름) 둘
    expect(s.querySelector('.p4-rail')).toBeNull();
    expect([...s.querySelectorAll('[data-p5-two]>.p5-pane')].map((p) => p.getAttribute('data-pair-card'))).toEqual(['check', 'name']);
    expect(s.querySelector('[data-pair-serial]')!.textContent).toBe('B42D-1');
    expect(s.querySelector('.g')).toBeNull();
  });
  it('끝(reg4) = 3 / 3 · 두 판 · 내 로봇 보기', async () => {
    const toMine = vi.fn();
    await draw(<PairDone fromOffer name="K-01" again={false} robot={R()} user={{ id: 'o1', role: 'ORG_ADMIN' } as unknown as User} scan={() => {}} toMine={toMine} close={() => {}} />);
    expect(box.querySelector('[data-pair-steps]')!.getAttribute('aria-label')).toBe('3 단계 중 3 단계');
    expect([...box.querySelectorAll('[data-p5-two]>.p5-pane')].map((p) => p.getAttribute('data-pair-card'))).toEqual(['done', 'robot']);   // 승인 모바일 판 done
    expect(box.querySelector('.p5-rdb')!.children.length).toBe(2);   // 스캔 · 내 로봇 보기 = 판 너비로 세로(글 넘침 없음 · 13:30 7번)
    expect(box.querySelector('[data-pair-done]')!.textContent).toContain('K-01을 연결했습니다');
    act(() => [...box.querySelectorAll('button')].find((b) => b.textContent === '내 로봇 보기')!.click());
    expect(toMine).toHaveBeenCalledOnce();
  });
});

describe('폰 4 판 설정', () => {
  it('왼쪽 줄 = 계정 · 알림 · 밝기 · 현장 연결 넷만(팀장 12/06 17:4x · 사용자와 권한 · 로봇은 PC) · 정지 단추 없음 · 밝기 세 칸이 테마를 바꿈', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const home = vi.fn();
    await draw(<Settings user={{ id: 'o1', name: '총괄', role: 'ORG_ADMIN' } as unknown as User} setMe={() => {}} refresh={() => {}} v4={{ home, light: true }} />);
    expect([...box.querySelectorAll('[role=tab]')].map((b) => b.textContent)).toEqual(['계정', '알림', '밝기', '현장 연결']);
    expect(box.querySelector('#st-p-users, #st-p-robot, #st-p-safety, [data-u9=robot]')).toBeNull();
    expect([...box.querySelectorAll('button')].filter((b) => /^(정지|STOP)$/.test(b.textContent!.trim()))).toEqual([]);
    act(() => box.querySelector<HTMLButtonElement>('#st-t-view')!.click());
    expect([...box.querySelectorAll('[data-theme-pick]')].map((b) => b.textContent)).toEqual(['밝음', '어둠', '기기 따라']);
    act(() => box.querySelector<HTMLButtonElement>('[data-theme-pick=dark]')!.click());
    expect(themePref()).toBe('dark');
    act(() => box.querySelector<HTMLButtonElement>('[data-p4-back]')!.click());
    expect(home).toHaveBeenCalledOnce();
  });
});

describe('폰 4 판 영어 글(mai 12/03 반려 「영어판 문구는 이번에 같이」)', () => {
  it('값 섞인 글 · 작은 칸 이름 · 센서 막힘 문장', async () => {
    const { en } = await import('../lang');
    expect(en('내 로봇 17 대')).toBe('My robots: 17');
    expect(en('위험 0 · 주의 13 · 정보 37')).toBe('Danger 0 · Caution 13 · Info 37');
    expect(en('3D · 누르면 크게')).toBe('3D · tap to enlarge');
    expect(en('K-08 출발 전 점검')).toBe('K-08 pre-start check');
    expect(en('시뮬 앞 카메라 연결을 확인한 뒤 점검 하기를 누르세요.')).toBe('Check the sim front camera connection, then press Check again.');
    expect(en('로봇 등록')).toBe('Register robot');
  });
});

describe('폰 4 판 판정 2(mai 12/03): 장애물 섬 · 폰 직결 안내 글', () => {
  it('거리 없는 완전한 문장 · 「현장 폰에서」 대신 지금 할 일 · 영어', async () => {
    const { OBSTACLE_LINE, PHONE_DIRECT_V4, SERVER_PHONE_DIRECT } = await import('../drive');
    const { en } = await import('../lang');
    expect(OBSTACLE_LINE).not.toMatch(/\d/);
    expect(PHONE_DIRECT_V4).not.toContain('현장 폰');
    expect(SERVER_PHONE_DIRECT).toBe('실기 조종·STOP은 현장 폰에서 직접 하세요.');
    expect(en(OBSTACLE_LINE)).toBe('An obstacle ahead is blocking the route. Drive around it.');
    expect(en(PHONE_DIRECT_V4)).toBe('Driving through the server is off for this robot. Use the remote.');
  });
});

describe('Codex 12/03 반려(폰 4 판 검증): 저장 섬 닫기 터치 · PC 영어 거절 글', () => {
  it('P2 스캔 저장 섬(.p4-isle)은 겹(u142-over)의 pointer-events:none 을 넘어 터치를 받음', async () => {
    const css = (await import('../screens/u142.app.css?raw')).default as string;
    expect(css).toMatch(/\.u142-over :is\([^)]*\.p4-isle[^)]*\)\{pointer-events:auto\}/);
  });
  it('P3 서버 「현장 폰에서 직접」 원문은 영어 사전에 없음(PC 로봇 탭 영어는 기준판처럼 원문 그대로 · 폰 4 판만 화면이 바꿈)', async () => {
    const { en } = await import('../lang');
    const { SERVER_PHONE_DIRECT } = await import('../drive');
    expect(en(SERVER_PHONE_DIRECT)).toBeNull();
  });
});

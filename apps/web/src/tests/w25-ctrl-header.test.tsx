// W25 관제 머리줄(팀장 12/02 00:12): 「전면 상태 보기」 단추 글 = 「전면 보기」 · 그 단추 왼쪽 끝 = 오른쪽 칸(작은 지도) 왼쪽 선.
// 두 자리를 같은 변수(--u5-side) 한 열 너비로 묶는다: 머리줄 오른쪽 묶음(.tbr) 폭 = 오른쪽 칸(.side) 폭 · 둘 다 오른쪽 24 px 에서 끝남 → 왼쪽 끝이 같은 세로선
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { fleetView } from '../proto/u5';
import { USERS, type Robot } from './fixtures';
import { FakeWS, state } from './fakeWs';
import { api } from '../api';
import { en } from '../lang';
import u5Css from '../proto/u5.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const win = (w: number, h: number) => { Object.defineProperty(window, 'innerWidth', { value: w, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: h, configurable: true }); };
const WIN0 = [innerWidth, innerHeight] as const;
const TWO: Robot[] = [1, 2].map((i) => ({ id: `k${i}`, name: `K-0${i}`, owner: 'u-lee', ownerName: '이OO', battery: 70, online: true, seenAt: '14:02:00', status: 'RUNNING', mission: '공정 순찰 A 2/4', serverDrive: true }));
let root: Root | null = null, box: HTMLDivElement;
const $ = (s: string) => box.querySelector<HTMLElement>(s)!;
beforeEach(() => {
  pcBoard.on = true; fleetView.v = 'tiles'; win(1920, 1080);
  vi.spyOn(api, 'version').mockImplementation(async (id: string) => ({ id, width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] }) as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={TWO} />); });
  act(() => { FakeWS.last.open(); for (const r of TWO) FakeWS.last.recv(state(r.id, { status: r.status, battery: { soc: 70, updated_at: '' } })); });
});
afterEach(() => { act(() => root?.unmount()); root = null; box.remove(); vi.restoreAllMocks(); localStorage.clear(); pcBoard.on = false; win(...WIN0); });

/** CSS 한 규칙의 선언 덩어리 */
const rule = (sel: string) => { const i = u5Css.indexOf(`${sel}{`); expect(i, sel).toBeGreaterThanOrEqual(0); return u5Css.slice(i + sel.length + 1, u5Css.indexOf('}', i)); };

describe('W25 관제 머리줄 「전면 보기」 · 세로선', () => {
  it('단추 글 = 누르면 될 시점(「전면 보기」 ↔ 「뒤 보기」) · 글이 바뀌어도 폭 고정 · 영어 판 Full view · Rear view', async () => {
    await act(async () => {});
    const first = $('.u5 .tb .flipb').textContent;
    expect(['전면 보기', '뒤 보기']).toContain(first);
    act(() => { $('.u5 .tb .flipb').click(); });
    expect($('.u5 .tb .flipb').textContent).toBe(first === '전면 보기' ? '뒤 보기' : '전면 보기');
    expect(rule('.u5 .tb .tbr .flipb')).toBe('justify-content:center;min-width:112px');   // 팀장 12/02 14:30 A1 · 「전면 보기」 다섯 글자가 드는 폭(다듬기 1): 글 길이가 달라도 옆 칸이 밀리지 않게
    expect(en('전면 보기')).toBe('Front view'); expect(en('뒤 보기')).toBe('Rear view');
  });
  it('단추는 머리줄 오른쪽 묶음(.tbr)의 첫 칸 · 묶음 폭 = 오른쪽 칸 폭 = 같은 변수 --u5-side', async () => {
    await act(async () => {});
    const g = $('.u5 .tb .tbr');
    expect(g.firstElementChild?.classList.contains('flipb')).toBe(true);
    expect(rule('.u5')).toContain('--u5-side:380px');
    expect(rule('.u5 .side')).toContain('width:var(--u5-side)');
    expect(rule('.u5 .side')).toContain('right:24px');
    expect(rule('.u5 .tb')).toContain('right:24px');   // 머리줄 · 오른쪽 칸 오른쪽 끝이 같음
    const tbr = rule('.u5 .tb .tbr');
    expect(tbr).toContain('width:var(--u5-side)');
    expect(tbr).toContain('margin-left:auto');
    expect(tbr).toContain('flex:none');   // 줄어들거나 늘지 않게(창 크기 · 글 길이와 상관없이 같은 열)
    expect(tbr).toContain('justify-content:space-between');
    expect(rule('.u5 .tb .tbr>*')).toBe('flex:none;white-space:nowrap');   // 열 안에서 칸이 줄어 글이 두 줄로 꺾이지 않게(화면 확인 1920 에서 「전면/보기」 꺾임)
    expect(u5Css).not.toContain('.u5[data-view="map"] .tb .tbr{');   // A1: 지도 보기도 같은 열(「로봇 탭에서 열기」 = .flipb 꼴 · 왼쪽 끝 = 오른쪽 칸 왼쪽 선)
    expect(rule('.u5 .tb .tbr .flipb,.u5 .tb .tbr .tgl')).toBe('padding:0 10px');   // 「뒤 시점 보기」 일 때도 세 칸이 380 안에(화면 확인: 14 px 그대로면 382 로 넘침)
    expect(g.getAttribute('style')).toBeNull();   // 옛 인라인 margin-left:auto 묶음 꼴은 지움(변수 한 곳)
    // 점검표 A1.3(12/03): 지도 보기 「로봇 탭에서 열기」 · 데모 표시 · 범위 세 칸도 380 안(1440 x 900 실측 넘침 14 px → 0)
    expect(rule('.u5 .tb .tbr .openb')).toContain('padding:0 6px');
    expect(rule('.u5 .tb .tbr .seg2 span')).toBe('padding:0 9px');
  });
});

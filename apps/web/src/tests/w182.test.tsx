// W182 · 5195 실제 흐름에서 막힌 폰 줄(근거 /home/jay/data/foothold/FLOW-5195-7ad20c29.md · 사진 flow-5195-7ad20c29 44 · 47~50 · 12 · 13)
// 1) 폰 알림 「기록에서 모두 보기」 = 머리 줄(늘 보임) · 누르면 폰 기록 화면 · 칸에는 굴림 없이 들어가는 3 건
// 2) 고른 값 없는 새 현장 폰 = 밝음(설정 「밝게 · 현장 폰 기본」) · PC = 어둠 · 스플래시도 같은 규칙
// 3) 폰 ⋯ 맨 아래 로그아웃 한 줄 + 확인 창 하나
// 4) 알림 본문에서 제목과 같은 말 뺌
// 5) 칩 판을 펼치면 「조종하는 사람 없음」 한 곳 · 「Wi-Fi 없음 · 로봇 연결됨」 줄 없앰(망 종류를 알 때만 「연결 · Wi-Fi」)
// 6) 기록 정보 등급 클립 칸 = 「기록만」 한 번(「정보 단계」 는 등급 칸 「정보」 와 같은 말)
// 7) 지도 탭 「층마다 지도 하나」 뺌(왼쪽 줄 「층마다 지도를 따로 등록합니다.」 한 곳)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev, ScreenState } from '../../../contracts/ts';
import { api } from '../api';
import { App } from '../App';
import { Bell, bodyBesides } from '../screens/history';
import { noClip } from '../screens/historyu8';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import html from '../../index.html?raw';
import pickSrc from '../screens/u7/pick.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement;
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 현장 폰(폰 틀 식 · 손가락) 또는 PC. 기기 밝음 설정은 따로 */
const media = (phone: boolean, sysLight = false) => {
  window.matchMedia = ((q: string) => ({ matches: q.includes('prefers-color-scheme: light') ? sysLight : phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
};
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

const NOTE = { id: 'n0', title: '관절 온도 경고', body: 'K-03 관절 온도 경고 · 61 °C.', link: '#/history?event_id=e1', read_at: null, created_at: '2026-12-01T04:56:00Z', kind: 'X', event_id: 'e1' };

describe('W182 1 · 폰 알림 「기록에서 모두 보기」', () => {
  beforeEach(() => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...NOTE, id: `n${i}` }));
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: many, unread_count: 9, next_cursor: null } as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    location.hash = '#/drive/r7';
    box = document.createElement('div'); document.body.append(box);
  });
  it('폰 종(route 있음) = 머리 줄에 링크 · 3 건만 · 누르면 #/history(막지 않음)', async () => {
    await act(async () => { root = createRoot(box); root.render(<Bell face={(n) => <b>{n}</b>} route={(l) => ({ go: l })} />); });
    const head = box.querySelector('[aria-label="알림 목록"] > .fh-row')!;
    const all = head.querySelector<HTMLAnchorElement>('[data-bell-all]');
    expect(all).not.toBeNull();
    expect(all!.textContent).toBe('기록에서 모두 보기');
    expect(box.querySelectorAll('[aria-label="알림 목록"] li')).toHaveLength(3);
    const e = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    act(() => { all!.dispatchEvent(e); });
    expect([all!.getAttribute('href'), e.defaultPrevented]).toEqual(['#/history', false]);   // 막지 않음 = 브라우저가 #/history(폰 기록 화면)로 감
  });
  it('PC 머리 종(route 없음)은 그대로: 5 건 · 링크는 목록 아래', async () => {
    await act(async () => { root = createRoot(box); root.render(<Bell face={(n) => <b>{n}</b>} />); });
    expect(box.querySelector('[aria-label="알림 목록"] > .fh-row [data-bell-all]')).toBeNull();
    expect(box.querySelectorAll('[aria-label="알림 목록"] li')).toHaveLength(5);
    expect(box.querySelector('[data-bell-all]')!.textContent).toBe('최근 5 건만 보입니다 · 기록에서 모두 보기');
  });
});

describe('W182 4 · 알림 본문에 제목과 같은 말 없음', () => {
  it('본문에서 제목 한 곳을 빼고 가운뎃점 · 빈칸을 고름', () => {
    expect(bodyBesides('관절 온도 경고', 'K-03 관절 온도 경고 · 61 °C.')).toBe('K-03 · 61 °C.');
    expect(bodyBesides('연결 끊김', 'K-03 연결 끊김.')).toBe('K-03.');
    expect(bodyBesides('경로 이탈', 'Go2-7 이 경로를 벗어났습니다')).toBe('Go2-7 이 경로를 벗어났습니다');   // 같은 말이 없으면 그대로
  });
  it('종 줄: 제목 「관절 온도 경고」 + 본문 「K-03 · 61 °C.」', async () => {
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<Bell />); });
    const li = box.querySelector('[aria-label="알림 목록"] li')!;
    expect(li.querySelector('b')!.textContent).toBe('관절 온도 경고');
    expect(li.querySelector('[data-bell-said]')!.textContent).toBe('K-03 · 61 °C.');
  });
});

describe('W182 2 · 기기 기본 밝기', () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); });
  it('고른 값 없는 현장 폰 = 밝음(기기 어둠이어도) · PC = 어둠 · 고른 값이 있으면 그 값', async () => {
    media(true);
    let t = await import('../theme');
    expect([t.themePref(), t.isLight()]).toEqual(['light', true]);
    localStorage.setItem('fh.theme', 'dark');
    expect([t.themePref(), t.isLight()]).toEqual(['dark', false]);
    localStorage.clear(); vi.resetModules(); media(false, true);
    t = await import('../theme');
    expect([t.themePref(), t.isLight()]).toEqual(['dark', false]);   // PC 기본 = 어둠(기기 밝음이어도 · 「어둡게 · 관제 PC 기본」)
  });
  it('스플래시도 같은 규칙(현장 폰 밝음 · PC 어둠 · 고른 값 우선)', () => {
    const run = (pref: string | null, phone: boolean) => {
      media(phone);
      if (pref) localStorage.setItem('fh.theme', pref); else localStorage.removeItem('fh.theme');
      const d = new DOMParser().parseFromString(html, 'text/html'), sp = d.querySelector('#fh-splash')!;
      document.body.append(sp);
      new Function([...d.querySelectorAll('script:not([src])')].map((s) => s.textContent).join('\n'))();
      const t = sp.getAttribute('data-t'); sp.remove();
      return t;
    };
    expect([run(null, true), run(null, false), run('dark', true), run('light', false)]).toEqual(['light', 'dark', 'dark', 'light']);
  });
});

describe('W182 3 · 5 · 폰 조종 화면(u1)', () => {
  let w: FakeWS;
  const PARK = { id: 'u-park', name: '박OO' };
  const push = (p: Partial<ScreenState> = {}) => act(() => { w.recv({ ...state('r7'), ...p }); });
  const mount = (logout = vi.fn()) => {
    vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
    localStorage.setItem('fh.theme', 'dark');
    media(true);
    location.hash = '#/drive/r7';
    box = document.createElement('div'); document.body.append(box);
    const robots: Robot[] = ROBOTS.map((r) => ({ ...r, serverDrive: true }));
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={robots} logout={logout} />); });
    w = FakeWS.last;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); if (m.t === 'lease.release') w.recv(lease('r7', null)); };
    act(() => { w.open(); });
    push();
    return logout;
  };
  it('⋯ 맨 아래 = 로그아웃 · 누르면 확인 창 하나 · 확인해야 로그아웃', () => {
    const out = mount();
    const card = box.querySelector('.u1-top .fh-more > .card')!;
    expect(card.lastElementChild!.textContent).toBe('로그아웃');
    click(card.lastElementChild!);
    expect(out).not.toHaveBeenCalled();
    const ask = $('[data-logout-ask]')!;
    expect(ask.getAttribute('role')).toBe('alertdialog');
    expect(ask.textContent).toContain('로그아웃할까요?');
    click([...ask.querySelectorAll('button')].find((b) => b.textContent === '취소')!);
    expect($('[data-logout-ask]')).toBeNull();
    click(card.lastElementChild!);
    click($('[data-logout-go]')!);
    expect(out).toHaveBeenCalledTimes(1);
  });
  it('칩 판을 펼치면 「조종하는 사람 없음」 은 판 「조종」 줄 한 곳 · 닫힌 칩이면 섬에 없음', () => {
    mount();
    const count = () => [...box.querySelectorAll('*')].filter((x) => !x.closest('[hidden]') && [...x.childNodes].some((n) => n.nodeType === 3 && n.textContent!.includes('조종하는 사람 없음'))).length;   // 보이는 곳(숨긴 칩 판 제외)
    expect(count()).toBe(0);   // 닫힌 칩: 섬에 「없음」 글 없음(mai 04:48)
    click($('.u1-chip')!);
    expect($('[data-pane-holder]')!.textContent).toContain('조종하는 사람 없음');
    expect(count()).toBe(1);
  });
  it('칩 판 연결 줄(1204c 대조 1 · 시안 u1_10 다섯 줄): 망 종류를 모르면 연결 여부 한 말 · 알면 「연결 · Wi-Fi」 · 옛 「Wi-Fi 없음 · 로봇 연결됨」 없음', () => {
    mount();
    click($('.u1-chip')!);
    expect($('[data-pane-link]')!.textContent).toMatch(/^연결(연결됨|연결 안 됨)$/);
    expect(box.textContent).not.toContain('로봇 연결됨');
    expect(box.textContent).not.toContain('Wi-Fi 없음');
    click($('.u1-chip')!);
    push({ metrics: { link: 'wifi' } } as unknown as Partial<ScreenState>);
    click($('.u1-chip')!);   // 판을 여는 그림이 담아 둔 최신 state 의 망 종류를 읽음
    expect($('[data-pane-link]')!.textContent).toMatch(/^연결Wi-Fi/);
  });
  it('칩 판 다섯 줄 차례 = 기체 · 조종 · 모드 · 연결 · 관절(시안 u1_10) · 연결 됨이면 덧말 지연 ms', () => {
    mount();
    push({ connection: 'ONLINE', metrics: { link: 'wifi', rtt_ms: 42.4 } } as unknown as Partial<ScreenState>);
    click($('.u1-chip')!);
    const rows = [...$('#u1-pane')!.children].map((x) => [...x.attributes].find((a) => a.name.startsWith('data-pane'))?.name);
    expect(rows.filter((x) => x !== 'data-pane-mode')).toEqual(['data-pane-id', 'data-pane-holder', 'data-pane-link', 'data-pane-temp']);
    expect(rows.indexOf('data-pane-mode') === -1 || rows.indexOf('data-pane-mode') === 2).toBe(true);
    expect($('[data-pane-link]')!.textContent).toBe('연결Wi-Fi지연 42 ms');
  });
  void PARK;
});

describe('W182 6 · 7 · 같은 말 한 번', () => {
  const ev = (p: Partial<Ev>) => ({ id: 'e', at: '2026-12-01T09:00:00Z', robot_at: null, severity: 'INFO', category: 'LEASE', code: 'RELEASE', message: 'x', data: {}, ...p }) as unknown as Ev;
  it('정보 등급 클립 칸 = 「기록만」 · 클립 길이 칸은 비움(「정보 단계」 없음)', () => {
    expect(noClip(ev({}))).toEqual(['기록만', '']);
    expect(noClip(ev({ data: { clip: false } } as Partial<Ev>))).toEqual(['기록만', '']);
    expect(noClip(ev({ severity: 'WARN' }))).toEqual(['기록만', '']);   // 다른 등급은 그대로
  });
  it('지도 탭: 「층마다 지도 하나」 없음 · 「층마다 지도를 따로 등록합니다.」 한 곳', () => {
    expect(pickSrc).not.toMatch(/>층마다 지도 하나</);
    expect(pickSrc.match(/>층마다 지도를 따로 등록합니다\.</g)).toHaveLength(1);
  });
});

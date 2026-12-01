// W78 폰 첫 화면 = 시안 u1_1 「내 로봇」: 탭 막대 없음 · 왼쪽 위 로봇 칩(누르면 u1_10 펼침) · 종 · 오른쪽 위 메뉴.
// 시안에 입구가 없는 것(로봇 목록 · 기록 · 설정 · 로그아웃)은 메뉴 안에 남는다.
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgSettings, RobotSummary, User } from '../../../contracts/ts';
import { PHONE_HOME } from '../menu';
import { Root } from '../session';
import '../App';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const robot = (id: string, name: string): RobotSummary => ({ id, name, model: 'unitree_go2', owner: { id: 'o1', display_name: '이운영' },
  simulation: false, server_drive_allowed: true, connection: 'OFFLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] });
const LIMITS: OrgSettings = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
type Reply = { status: number; body?: unknown };
function serve(robots: RobotSummary[]) {
  const routes: Record<string, Reply> = {
    'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
    'GET /me': { status: 200, body: LEE },
    'GET /robots': { status: 200, body: { items: robots, next_cursor: null } },
    'GET /org/settings': { status: 200, body: LIMITS },
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^\/api\/v1/, '').split('?')[0], rep = routes[`${init.method ?? 'GET'} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '없음', detail: {} } } };
    return new Response(JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(hash: string) {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const menuItems = () => [...$('header details.fh-more')!.querySelectorAll('.card button')].map((b) => b.textContent);
const click = async (el: Element) => { act(() => (el as HTMLElement).click()); await flush(); };
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;

beforeEach(() => { PHONE_HOME.on = true; });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); PHONE_HOME.on = true; });   // 제품 값으로 되돌림(전역 끔은 W84 에서 없앰)

describe('W78 폰 첫 화면 = 내 로봇(시안 u1_1)', () => {
  it('첫 주소(빈 주소 · #/drive)는 내 로봇 화면: 칩 · 종 · 메뉴, 탭 막대 없음', async () => {
    serve([robot('r-a', 'Go2-A')]);
    await open('');
    expect(location.hash).toBe('#/drive/r-a');
    expect($('[data-u1d]')).not.toBeNull();
    expect($('.u1-chip')!.textContent).toContain('Go2-A');
    expect($('header .u1-bell')).not.toBeNull();
    expect($('header .u1-top details.fh-more')).not.toBeNull();
    expect($('nav, [role="tablist"], .fh-nav')).toBeNull();   // 시안: 탭 막대 없음
    expect($('header h1')).toBeNull();   // 「로봇 연결」 머리글 없음
    expect($('[data-stop]')).not.toBeNull();   // 정지는 화면 안
  });
  it('칩을 누르면 펼침(시안 u1_10), 다시 누르면 닫힘', async () => {
    serve([robot('r-a', 'Go2-A')]);
    await open('#/drive');
    const pane = $('#u1-pane')!;
    expect(pane.hidden).toBe(true);
    await click($('.u1-chip')!);
    expect(pane.hidden).toBe(false);
    expect($('.u1-chip')!.getAttribute('aria-expanded')).toBe('true');
    await click($('.u1-chip')!);
    expect(pane.hidden).toBe(true);
  });
  it('메뉴 안: 로봇 연결 · 기록 · 설정 · 로그아웃 남음(시안에 없음 · 남김), 조종권 없으면 끝내기 없음', async () => {
    serve([robot('r-a', 'Go2-A')]);
    await open('#/drive');
    const items = menuItems();
    for (const t of ['로봇 연결', '기록', '설정']) expect(items).toContain(t);
    expect(items).not.toContain('끝내기');
  });
  it('메뉴 「로봇 연결」 = 옛 로봇 목록(다른 로봇 · 새 로봇) · 머리줄 「내 로봇」 으로 첫 화면에 돌아옴', async () => {
    serve([robot('r-a', 'Go2-A'), robot('r-b', 'Go2-B')]);
    await open('#/drive');
    expect(location.hash).toBe('#/drive/r-a');
    await click(btn('로봇 연결'));
    expect(location.hash).toBe('#/drive');
    expect($('header h1')!.textContent).toBe('로봇 연결');
    expect([...box.querySelectorAll('.dv-card b')].map((b) => b.textContent)).toEqual(['Go2-A', 'Go2-B']);
    expect(menuItems()).not.toContain('로봇 연결');   // 목록 화면 안에서는 다시 없음
    await click(btn('내 로봇'));
    expect(location.hash).toBe('#/drive/r-a');
    expect($('[data-u1d]')).not.toBeNull();
  });
  it('목록에서 다른 로봇 「연결」 → 그 로봇 화면', async () => {
    serve([robot('r-a', 'Go2-A'), robot('r-b', 'Go2-B')]);
    await open('#/drive');
    await click(btn('로봇 연결'));
    const card = [...box.querySelectorAll('.dv-card')].find((c) => c.querySelector('b')?.textContent === 'Go2-B')!;
    await click([...card.querySelectorAll('button')].find((b) => b.textContent === '연결' || b.textContent === '보기만')!);
    expect(location.hash).toBe('#/drive/r-b');
    expect($('.u1-chip')!.textContent).toContain('Go2-B');
  });
  it('기록 화면 머리줄 「내 로봇」 → 첫 화면', async () => {
    serve([robot('r-a', 'Go2-A')]);
    await open('#/history');
    expect(location.hash).toBe('#/history');
    await click(btn('내 로봇'));
    expect(location.hash).toBe('#/drive/r-a');
  });
  it('로봇이 없으면 첫 화면은 로봇 없음(시안 u13_4) 그대로', async () => {
    serve([]);
    await open('');
    expect(location.hash).toBe('#/drive');
    expect($('[data-u13="no-robot"]')).not.toBeNull();
  });
});

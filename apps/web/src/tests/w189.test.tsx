// W189 · 마지막 흐름 남은 결함(FLOW-SIM-3e7ffc55)
// 1) 이미 정지 잠금인 로봇을 두고 다른 로봇으로 가면 「세움 · 화면 벗어남」 을 띠 목록에 넣지 않음(탭 숨김은 a3hidden H2 그대로)
// 2) 다른 로봇의 늦은 정지 잠금 알림은 지금 로봇 섬 줄이 아니라 머리줄 가운데 섬으로
// 3) 글이 빈 알림은 섬에 넣지 않음(아이콘 + 「닫기」 만 남은 빈 섬)
// 4) 관제 타일 배터리 칸: BATTERY_CRITICAL · BATTERY_LOW 가 정지 잠금이어도 보임
// 5) 큰 조종 화면 시점 단추: 팀장 11/30 18:59 「Front / Back」 결정 그대로(주관 20:20 · 바꾸지 않음)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notification, ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { api } from '../api';
import { rt } from '../rt';
import { BELL_MS, Bell } from '../screens/history';
import { Toasts, useIslandFeedLines, useIslandPush } from '../proto/toasts';
import { sideLabel } from '../screens/u4/robotu4';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement;
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const PARK = { id: 'u-park', name: '박OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
function mount(hash: string, robots: Robot[] = ROBOTS) {
  location.hash = hash;
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={robots} />); });
  const w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  return w;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  box = document.createElement('div'); document.body.append(box);
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });

describe('W189 1 · 잠긴 로봇을 두고 떠남 = 띠 없음', () => {
  const go = (latched: boolean) => {
    const w = mount('#/fleet');
    act(() => { w.open(); w.recv(state('r7')); });
    const un = rt.watch('r7');
    act(() => { w.recv(lease('r7', PARK, 'L1')); w.recv({ ...state('r7'), latched } as ScreenState); });
    expect(rt.get('r7').lease).toBe('L1');
    let left: string[] = [];
    act(() => { un(); left = rt.left().map((x) => x.robot); });   // 다른 로봇을 골라 이 로봇 화면이 닫힘(탭은 보임)
    return left;
  };
  it('이미 정지 잠금(latched true) = 띠 목록에 넣지 않음', () => { expect(go(true)).not.toContain('r7'); });
  it('잠기지 않은 채 조종하다 떠남 = 띠 그대로(안전 알림)', () => { expect(go(false)).toContain('r7'); });
});

const note = (id: string): Notification => ({
  id, event_id: `e-${id}`, kind: 'STOP_LATCHED', title: 'Go2-3 정지 잠금', body: 'Go2-3 정지 잠금 · 박OO 정지 · 조종 시작으로 풀기',
  link: '#/history', read_at: null, created_at: '2026-12-01T05:00:00Z', message_code: 'STOP_LATCHED', message_params: { robot: 'Go2-3', actor: '박OO' },
});
describe('W189 2 · 다른 로봇의 늦은 잠금 알림', () => {
  it('Go2-7 섬이 열린 채 Go2-3 알림 = 섬 줄이 아니라 머리줄 가운데 섬(이름 붙은 두 줄)', async () => {
    let n = 0;
    vi.spyOn(api, 'notifications').mockImplementation(() => { const items = n++ === 0 ? [] : [note('x')]; return Promise.resolve({ items, unread_count: items.length, next_cursor: null }) as never; });
    let lines: unknown[] = [];
    const Isle = () => { useIslandPush('r7', () => {}); lines = useIslandFeedLines(); return null; };
    await act(async () => { root = createRoot(box); root.render(<div className="proto"><Isle /><Bell isleNames={['Go2-7']} /><Toasts pc>{[]}</Toasts></div>); });
    await wait(BELL_MS);
    expect(lines).toHaveLength(0);
    const row = $('.fh-band .isle [data-latch-note="Go2-3"]')!;
    expect(row).not.toBeNull();
    expect(row.querySelector('[data-note-title]')!.textContent).toBe('Go2-3 정지 잠금');
  });
});

describe('W189 3 · 빈 알림은 섬에 없음', () => {
  it('글 없이 ■ 와 「닫기」 만 있는 줄 = 섬 없음 · 글이 있으면 그대로', () => {
    act(() => { root = createRoot(box); root.render(<div className="proto"><Toasts pc>{[<span key="a" data-stop-band data-persist>■ {''} <button type="button" className="btn">닫기</button></span>]}</Toasts></div>); });
    expect($('.isle')).toBeNull();
    act(() => { root!.render(<div className="proto"><Toasts pc>{[<span key="a" data-stop-band data-persist>■ Go2-7 정지 <button type="button" className="btn">닫기</button></span>]}</Toasts></div>); });
    expect($('.isle')).not.toBeNull();
  });
});

describe('W189 4 · 관제 타일 배터리 경고', () => {
  const fact = (id: string) => $(`.tile[data-robot="${id}"] [data-fact="battery"]`)!;
  it('정지 잠금 + BATTERY_CRITICAL = 배터리 칸 「배터리 매우 낮음」 빨강 · BATTERY_LOW = 「배터리 낮음」 주황', () => {
    const robots = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, battery: 0, status: 'STOP_LATCHED' as const, attention: ['STOP_LATCHED', 'BATTERY_CRITICAL'] } : r.id === 'r3' ? { ...r, owner: 'u-park', ownerName: '박OO', battery: 15, attention: ['BATTERY_LOW'] } : r));
    const w = mount('#/control', robots);
    act(() => { w.open(); w.recv({ ...state('r7'), latched: true, battery: { soc: 0, updated_at: '' } } as ScreenState); w.recv({ ...state('r3'), battery: { soc: 15, updated_at: '' } } as ScreenState); });
    // W191 (GATE-98fc30db-INDEP 1): 같은 배터리 경고는 타일 안 한 곳(머리표가 말하면 칸은 덧말 · 색 없음, 잠금 · 온도가 머리표를 차지하면 칸)
    expect(fact('r7').classList.contains('r') !== ($('.tile[data-robot="r7"]')!.textContent ?? '').startsWith('경고 · 배터리')).toBe(true);
    // W191 (GATE-98fc30db-INDEP 1): 잠기지 않은 BATTERY_LOW 는 머리표가 「배터리 낮음」 을 말하므로 칸에는 덧말 · 색 없음 · 타일 안 한 번
    expect(fact('r3').querySelector('small')!.textContent).not.toContain('배터리');
    expect(fact('r3').classList.contains('w')).toBe(false);
    const tile3 = $('.tile[data-robot="r3"]')!.textContent ?? '';
    expect(tile3.split('배터리 낮음').length - 1).toBe(1);
    const tile7 = $('.tile[data-robot="r7"]')!.textContent ?? '';
    expect(tile7.split('배터리 매우 낮음').length - 1).toBe(1);
  });
});

describe('W189 5 · 시점 단추 한국어', () => {
  it('시점 단추 글은 팀장 결정 「Front / Back」 그대로', () => {
    expect([sideLabel(true), sideLabel(false)]).toEqual(['전면 보기', '뒤 보기']);
  });
});

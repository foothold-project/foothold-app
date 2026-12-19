// 조종권 넘겨주기(팀장 12/03 06:18 「ok」 · 12/05 21:06): 쥔 사람 「넘겨주기」 → 받을 사람 고르기(서버 lease.give.people) → lease.give(7 초 창).
// 받는 사람 창 「받기 · 거절」 = lease.give.respond. 거절 · 7 초 지남이면 쥔 사람이 그대로 쥠(글만). 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { simTune } from '../phone';
import { GIVE_TEXT, rt } from '../rt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' }, LEE = { id: 'u-lee', name: '이OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); settingsMock.mockRestore(); simTune(null); vi.useRealTimers(); });

function mount(user = 'u-park', hash = '#/drive/r7') {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve() {
  w = FakeWS.last; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); push('r7'); });
}
const $ = (s: string) => document.querySelector<HTMLElement>(s);
const tap = (el: Element | null) => { act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); }); };
const OFFER = '00000000-0000-4000-8000-0000000000aa';

describe('조종권 넘겨주기', () => {
  it('쥔 사람: 넘겨주기 → 사람 고르기 → lease.give(to_user · to_client) → 기다림 → 거절이면 계속 조종 글', () => {
    mount(); serve();
    act(() => { w.recv(lease('r7', PARK, 'L1')); });
    const b = $('[data-u1-give]');
    expect(b?.textContent).toBe('넘겨주기');
    tap(b);
    expect(w.of('lease.give.list').map((m) => m.robot)).toEqual(['r7']);
    expect($('[data-give-pick]')).not.toBeNull();
    act(() => { w.recv({ t: 'lease.give.people', robot: 'r7', people: [{ id: LEE.id, display_name: LEE.name, role: 'OPERATOR', client_kind: 'app' }] }); });
    const to = $(`[data-give-to="${LEE.id}"]`);
    expect(to?.textContent).toContain('이OO · 폰');
    tap(to);
    expect(w.of('lease.give')).toEqual([expect.objectContaining({ robot: 'r7', to_user: LEE.id, to_client: 'app' })]);
    act(() => { w.recv({ t: 'lease.give.result', robot: 'r7', offer_id: OFFER, result: 'PENDING', to: { id: LEE.id, display_name: LEE.name }, expires_at: new Date(Date.now() + 7000).toISOString() }); });
    expect($('[data-give-pick]')).toBeNull();
    expect($('[data-u1-give]')?.textContent).toBe('답 기다림');
    act(() => { w.recv({ t: 'lease.give.result', robot: 'r7', offer_id: OFFER, result: 'DECLINED' }); });
    expect(rt.get('r7').notice).toBe(GIVE_TEXT.DECLINED('이OO'));
    expect(rt.get('r7').lease).toBe('L1');
    expect($('[data-u1-give]')?.textContent).toBe('넘겨주기');
  });

  it('받는 사람: 7 초 창 「받기」 = lease.give.respond accept true · 「거절」 = false · 7 초 지나면 창이 내려가고 보내지 않음', () => {
    mount('u-park'); serve();
    act(() => { w.recv(lease('r7', LEE, null)); });
    act(() => { w.recv({ t: 'lease.offered', robot: 'r7', offer_id: OFFER, giver: { id: LEE.id, display_name: LEE.name, role: 'OPERATOR' }, expires_at: new Date(Date.now() + 7000).toISOString() }); });
    expect(document.body.textContent).toContain('조종권을 넘겨줍니다');
    tap($('[data-ask="give"]'));
    expect(w.of('lease.give.respond')).toEqual([expect.objectContaining({ robot: 'r7', offer_id: OFFER, accept: true })]);
    act(() => { w.recv({ t: 'lease.offered', robot: 'r7', offer_id: OFFER, giver: { id: LEE.id, display_name: LEE.name, role: 'OPERATOR' }, expires_at: new Date(Date.now() + 7000).toISOString() }); });
    tap($('[data-ask="keep"]'));
    expect(w.of('lease.give.respond').map((m) => m.accept)).toEqual([true, false]);
    act(() => { w.recv({ t: 'lease.offered', robot: 'r7', offer_id: OFFER, giver: { id: LEE.id, display_name: LEE.name, role: 'OPERATOR' }, expires_at: new Date(Date.now() + 7000).toISOString() }); });
    expect($('[data-takeover]')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(7250); });
    expect($('[data-takeover]')).toBeNull();
    expect(w.of('lease.give.respond').length).toBe(2);
  });
});

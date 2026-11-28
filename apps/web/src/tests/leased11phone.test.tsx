// D11 조종권 단추 · 폰 조종 화면(u1 · drive.tsx): PC 로봇 탭과 같은 규칙. 서버 lease 프레임 lease_actions 만 보고 단추 하나,
// 허가 창은 기존 폰 창(TakeoverAsk) 재사용, 회수 · 돌려주기 전에 내 입력 0. 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { simTune } from '../phone';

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

function mount() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve() {
  w = FakeWS.last; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); push('r7'); });
}
const leaseA = (holder: Parameters<typeof lease>[1], id: string | null, actions?: string) => ({ ...lease('r7', holder, id), ...(actions ? { lease_actions: actions } : {}) });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const btn = () => $('[data-u1-lease]');

describe('D11 폰 조종 화면 조종권 단추', () => {
  it('request · cancel · recall · return 글과 메시지 · none · 옛 서버 = 단추 없음', () => {
    mount(); serve();
    act(() => { w.recv(leaseA(LEE, null)); });
    expect(btn()).toBeNull();
    act(() => { w.recv(leaseA(LEE, null, 'request')); });
    expect(btn()!.textContent).toBe('조종권 요청');
    click(btn()!);
    expect(w.of('lease.request').map((m) => m.robot)).toEqual(['r7']);
    act(() => { w.recv(leaseA(LEE, null, 'cancel')); });
    expect(btn()!.textContent).toBe('요청 취소');
    click(btn()!);
    expect(w.of('lease.cancel').length).toBe(1);
    act(() => { w.recv(leaseA(LEE, null, 'recall')); });
    expect(btn()!.textContent).toBe('조종권 회수');
    click(btn()!);
    expect(w.of('lease.recall').length).toBe(1);
    act(() => { w.recv(leaseA(LEE, null, 'none')); });
    expect(btn()).toBeNull();
  });
  it('돌려주기 = 내 입력 0 을 먼저 보낸 뒤 lease.return · 정지 잠금 중에도 누름', () => {
    mount(); serve();
    act(() => { w.recv(leaseA(PARK, 'L9', 'return')); });
    push('r7', { latched: true });
    expect(btn()!.textContent).toBe('돌려주기');
    expect((btn() as HTMLButtonElement).disabled).toBe(false);
    click(btn()!);
    const ts = w.sent.map((m) => m.t), back = ts.lastIndexOf('lease.return'), zero = ts.lastIndexOf('cmd');
    expect(back).toBeGreaterThan(-1);
    expect(zero).toBeGreaterThan(-1);
    expect(zero).toBeLessThan(back);
    expect(w.sent[zero].axes).toEqual([0, 0, 0]);
  });
  it('담당자 · 총괄 경로(route) 요청이면 조종 중이 아니어도 기존 폰 허가 창 · 허가 = lease.respond', () => {
    mount(); serve();
    act(() => { w.recv(leaseA(null, null, 'none')); });
    act(() => { w.recv({ t: 'lease.requested', robot: 'r7', request_id: 'q1', route: 'OWNER', requester: { id: 'u-lee', display_name: '이OO', role: 'OPERATOR' }, expires_at: new Date(Date.now() + 30_000).toISOString() }); });
    expect(box.textContent).toContain('조종권을 요청했습니다');
    const give = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('넘기기'))!;
    act(() => { give.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(w.of('lease.respond').map((m) => [m.request_id, m.accept])).toEqual([['q1', true]]);
  });
});

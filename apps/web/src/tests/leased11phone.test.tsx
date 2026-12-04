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
const leaseA = (holder: Parameters<typeof lease>[1], id: string | null, actions?: string) => ({ ...lease('r7', holder, id), ...(actions ? { lease_actions: actions } : {}) });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
// A4(조정 21:13): 「조종권 요청」 은 기간 창을 먼저 연다 → 이 파일의 요청 흐름 시험은 기간 1 시간을 고른 것으로 이어 감(기간 창 자체는 a4duration.test)
const click = (el: Element) => { act(() => { (el as HTMLElement).click(); }); const d = document.querySelector<HTMLElement>('[data-duration-pick="H1"]'); if (d) act(() => { d.click(); }); };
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

describe('폰 동작 일곱도 화면이 먼저 막음(lead 06:57 · PC 로봇 탭과 같은 규칙)', () => {
  const acts = () => [...box.querySelectorAll<HTMLButtonElement>('.act [data-act]')];
  it('조종권 없음 = 모두 막힘 · 설명 · 눌러도 보내지 않음 · 인사도 같은 막음(순정 확인 전 없음 · W116)', () => {
    mount(); serve();
    act(() => { w.recv(leaseA(LEE, null)); });
    expect(acts().length).toBe(7);
    for (const a of acts()) expect(a.getAttribute('aria-disabled')).toBe('true');
    const sit = acts().find((a) => a.dataset.act === 'Sit')!;
    expect(sit.title).toBe('조종 시작 후 사용할 수 있습니다.');
    click(sit);
    expect(w.of('action')).toEqual([]);
    const greet = acts().find((a) => a.dataset.act === 'Greet')!;
    expect(greet.disabled).toBe(false);
    expect(greet.title).toBe('조종 시작 후 사용할 수 있습니다.');
  });
  it('내 조종 · 엎드림이어도 모두 열림(팀장 12/01 00:09) · 엎드리기 칸 = 일어서기', () => {
    mount(); serve();
    act(() => { w.recv(leaseA(PARK, 'L1')); push('r7', { latched: false, posture: { state: 'LYING' } as never }); });   // 잠금 풀린 엎드림(잠금 중 동작은 보내지 않음 · Codex 12/03 P1)
    const by = (n: string) => acts().find((a) => a.dataset.act === n)!;
    expect(by('Sit').getAttribute('aria-disabled')).toBeNull(); expect(by('Sit').title).toBe('');
    expect(by('StandDown').textContent).toContain('일어서기');   // W44: 엎드림의 일어서기 = L2+A 칸 하나(같은 명령 StandUp 칸은 숨김)
    expect(by('StandDown').getAttribute('aria-disabled')).toBeNull();
    expect(acts().some((a) => a.dataset.act === 'StandUp')).toBe(false);
  });
});

describe('[A4] 폰 조종 화면: 총괄 경로 요청은 총괄만', () => {
  const askA4 = () => ({ t: 'lease.requested', robot: 'r7', request_id: 'qa', route: 'ADMIN', requester: { id: 'u-lee', display_name: '운영자 A', role: 'OPERATOR' },
    assignee: { id: 'u-park', display_name: '운영자 B' }, robot_name: 'K-08', expires_at: new Date(Date.now() + 30_000).toISOString() });
  it('운영자 폰 = 창 없음', () => {
    mount(); serve();
    act(() => { w.recv(leaseA(PARK, 'L1', 'return')); });
    act(() => { w.recv(askA4()); });
    expect($('[data-takeover]')).toBeNull();
    expect(box.textContent).not.toContain('조종권을 요청했습니다');
  });
  it('총괄 폰 = 「운영자 A가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다」 · 수락 · 거절 · 거절 = accept false', () => {
    mount('u-kim'); serve();
    act(() => { w.recv(leaseA(LEE, null, 'recall')); });
    act(() => { w.recv(askA4()); });
    const ask = $('[data-takeover]')!;
    expect(ask.textContent).toContain('운영자 A가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다');
    expect(ask.textContent).toContain('수락하시겠습니까? 30 초 안에 답하지 않으면 요청이 끝납니다');
    expect($('[data-ask="give"]')!.textContent).toBe('수락');
    const keep = $('[data-ask="keep"]')!;
    expect(keep.textContent).toBe('거절');
    act(() => { keep.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(w.of('lease.respond').map((m) => [m.request_id, m.accept])).toEqual([['qa', false]]);
  });
  it('[L3b] 운영자 폰 앱 틀(조종 화면 밖 · App PcAsk) = 총괄 경로 요청 창 없음 · 담당자 경로는 뜸', () => {
    mount('u-park', '#/history'); serve();
    act(() => { w.recv(leaseA(PARK, 'L1', 'return')); });
    act(() => { w.recv(askA4()); });
    expect($('[data-takeover]')).toBeNull();
    act(() => { w.recv({ ...askA4(), route: 'OWNER', request_id: 'qo' }); });
    expect($('[data-takeover]')).not.toBeNull();   // 같은 틀에서 창 자체는 그려짐(시험이 헛돌지 않음)
  });
});

// 넘겨받기(mai 20:09 · app-lx 20:11 가안): 같은 사람 다른 기기에서 조종 시작 → 409 LEASE_HELD(client_kind) → 「가져오기」 창 → handover: true. 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' }, LEE = { id: 'u-lee', name: '이OO' }, KIM = { id: 'u-kim', name: '김OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });
function mount(user: string, robots: Robot[], phone = false, hash = '#/fleet') {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const leaseA = (r: string, holder: Parameters<typeof lease>[1], id: string | null, actions?: string, cause?: string) =>
  ({ ...lease(r, holder, id), ...(actions ? { lease_actions: actions } : {}), ...(cause ? { cause } : {}) });
let reply: (m: Record<string, unknown>) => unknown = () => ({ ok: true });
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { const x = reply(m); if (x !== null) w.recv({ t: 'reply', id: m.id, ...(x as object) }); };   // null = 답 안 함(아직 안 옴)
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const pick = (name: string) => click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === name)!);
const btn = () => $('[data-u4-lease]');
const ON = (extra: Partial<Robot> = {}) => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, ...extra } : r));
beforeEach(() => { reply = () => ({ ok: true }); });


// D11 한 규칙(lead 16:00): 조종권 일(요청 · 요청 취소 · 회수 · 돌려주기)은 서버 lease_actions 를 따르는 조종권 단추 하나에만.
import { HANDED, HANDOVER_ASK, rt } from '../rt';
import { en } from '../lang';

const kindLease = (holder: Parameters<typeof lease>[1], id: string | null, kind?: string, cause?: string) => {
  const f = leaseA('r7', holder, id, undefined, cause) as { holder: Record<string, unknown> | null };
  if (kind && f.holder) f.holder.client_kind = kind;
  return f;
};
/** 서버 409 본문(가안): holder.user.id + holder.client_kind. kind 없음 = 칸이 아직 없는 서버 */
const held = (who: string, kind?: string) => ({ ok: false, error: { code: 'LEASE_HELD', message: '', detail: { holder: { user: { id: who }, ...(kind ? { client_kind: kind } : {}) } } } });
const takes = () => w.of('lease.take');
const dlg = () => $('[data-handover]');
const go = () => $('.u1-go') as HTMLButtonElement;
const phone = (user = 'u-park') => { mount(user, ROBOTS.map((r) => ({ ...r, serverDrive: true })), true, '#/drive/r7'); serve('r7'); };
const pcDrive = () => $('[data-u4-drive]')!;

describe('넘겨받기 · 실패 쪽 먼저', () => {
  it('창 취소 = 창 닫힘 · handover take 보냄 0 · 요청도 0', () => {
    phone();
    reply = (m) => (m.t === 'lease.take' ? held('u-park', 'web') : { ok: true });
    act(() => { w.recv(kindLease(PARK, null, 'web')); });
    click(go());
    expect(dlg()?.textContent).toContain(HANDOVER_ASK.web);
    click($('[data-handover-btn="cancel"]')!);
    expect(dlg()).toBeNull();
    expect(takes()).toHaveLength(1);
    expect(takes().filter((m) => m.handover)).toHaveLength(0);
    expect(w.of('lease.request')).toHaveLength(0);
  });
  it('다른 사람이 쥔 로봇: 창 없음 · 지금처럼 요청(rt.take LEASE_HELD · 비담당)', () => {
    phone();
    reply = (m) => (m.t === 'lease.take' ? held('u-lee', 'app') : { ok: true });
    act(() => { w.recv(kindLease(LEE, null, 'app')); });
    act(() => { rt.take('r7', true, 'u-park'); });
    expect(dlg()).toBeNull();
    expect(rt.get('r7').handover ?? null).toBeNull();
    expect(w.of('lease.request').map((m) => m.robot)).toEqual(['r7']);
  });
  it('me 를 모르는 부르는 곳(옛 길)은 창 없음 · 요청 그대로', () => {
    phone();
    reply = (m) => (m.t === 'lease.take' ? held('u-park', 'web') : { ok: true });
    act(() => { w.recv(kindLease(PARK, null, 'web')); });
    act(() => { rt.take('r7'); });
    expect(rt.get('r7').handover ?? null).toBeNull();
  });
  it('client_kind 칸이 없는 서버: 「다른 기기」 글로 떨어짐 · 앞 기기 줄도', () => {
    phone();
    reply = (m) => (m.t === 'lease.take' ? held('u-park') : { ok: true });
    act(() => { w.recv(kindLease(PARK, null)); });
    click(go());
    expect(dlg()?.textContent).toContain(HANDOVER_ASK.none);
    click($('[data-handover-btn="cancel"]')!);
    act(() => { w.recv(kindLease(PARK, 'L1')); });
    act(() => { w.recv(kindLease(PARK, null, undefined, 'same_user_handover')); });
    expect(box.textContent).toContain(HANDED.none);
  });
});

describe('넘겨받기 · 되는 쪽', () => {
  for (const [kind, ask] of [['web', HANDOVER_ASK.web], ['app', HANDOVER_ASK.app]] as const) it(`쥔 기기 ${kind}: 창 글 · 「가져오기」 = lease.take handover: true · 받으면 창 닫힘`, () => {
    phone();
    reply = (m) => (m.t === 'lease.take' && !m.handover ? held('u-park', kind) : { ok: true });
    act(() => { w.recv(kindLease(PARK, null, kind)); });
    click(go());
    expect(dlg()?.textContent).toContain(ask);
    click($('[data-handover-btn="take"]')!);
    expect(takes().map((m) => [m.robot, !!m.handover])).toEqual([['r7', false], ['r7', true]]);
    expect(dlg()).toBeNull();
    act(() => { w.recv(kindLease(PARK, 'L2', 'app')); });
    expect(rt.get('r7').lease).toBe('L2');
  });
  it('409 본문에 kind 가 없으면 lease 프레임 holder.client_kind 로', () => {
    phone();
    reply = (m) => (m.t === 'lease.take' ? held('u-park') : { ok: true });
    act(() => { w.recv(kindLease(PARK, null, 'app')); });
    click(go());
    expect(dlg()?.textContent).toContain(HANDOVER_ASK.app);
  });
  for (const [kind, line] of [['web', HANDED.web], ['app', HANDED.app]] as const) it(`앞 기기: same_user_handover · 새 기기 ${kind} → 「${line}」 줄`, () => {
    phone();
    act(() => { w.recv(kindLease(PARK, 'L1', 'app')); });
    expect(rt.get('r7').lease).toBe('L1');
    act(() => { w.recv(kindLease(PARK, null, kind, 'same_user_handover')); });
    expect(rt.get('r7').lease).toBeNull();
    expect(box.textContent).toContain(line);
  });
  it('admin_takeover 등 다른 사유는 넘김 줄을 쓰지 않음', () => {
    phone();
    act(() => { w.recv(kindLease(PARK, 'L1', 'app')); });
    act(() => { w.recv(kindLease(KIM, null, 'web', 'admin_takeover')); });
    for (const t of Object.values(HANDED)) expect(box.textContent).not.toContain(t);
  });
  it('PC 로봇 탭 · 담당자(박OO)의 폰이 쥔 로봇: take → 창 · 가져오기 = handover take', () => {
    mount('u-park', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, leaseActions: 'take' } : r)));
    serve('r3', 'r7');
    reply = (m) => (m.t === 'lease.take' && !m.handover ? held('u-park', 'app') : { ok: true });
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    act(() => { w.recv({ ...leaseA('r7', PARK, null, 'take'), holder: { holder_type: 'USER', user: { id: 'u-park', display_name: '박OO' }, client_kind: 'app' } }); });
    click(pcDrive());
    expect(w.of('lease.request')).toHaveLength(0);
    expect(dlg()?.textContent).toContain(HANDOVER_ASK.app);
    expect(box.querySelectorAll('[data-handover]').length).toBe(1);   // 창은 한 번만
    click($('[data-handover-btn="take"]')!);
    expect(takes().filter((m) => m.handover).map((m) => m.robot)).toEqual(['r7']);
  });
  it('영어: 창 글 셋 · 넘김 줄 셋 · 단추', () => {
    for (const t of [...Object.values(HANDOVER_ASK), ...Object.values(HANDED), '가져오기']) expect(en(t)).not.toBe(t);
  });
});

describe('채용 데모: 다른 방문자가 쥔 로봇 (서버 detail.other_visitor)', () => {
  const visitor = { ok: false, error: { code: 'LEASE_HELD', message: '다른 방문자가 조종하고 있습니다.', detail: { client_kind: 'web', other_visitor: true } } };
  it('PC · 폰: 알리기만 하고 가져오기를 보내지 않는다 · 조종권이 비면 창이 스스로 닫힌다', () => {
    for (const small of [false, true]) {
      if (small) { act(() => root?.unmount()); box.remove(); phone(); } else { mount('u-park', ON(), false, '#/fleet'); serve('r7'); }
      reply = (m) => (m.t === 'lease.take' ? visitor : { ok: true });
      act(() => rt.take('r7', true, 'u-park'));
      expect(dlg()?.textContent).toContain('다른 방문자가 조종하고 있습니다');
      expect($('[data-handover-btn="take"]')).toBeNull();
      act(() => { w.recv(kindLease(PARK, null, 'web')); });
      expect(dlg()).not.toBeNull();
      act(() => { w.recv(kindLease(null, null)); });
      expect(dlg()).toBeNull();
      expect(takes().filter((m) => m.handover)).toHaveLength(0);
    }
  });
});

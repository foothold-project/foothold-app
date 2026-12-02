// A4 리모컨 우선(조정 20:55 · 서버 1057be47): ScreenState.remote_held · REMOTE_HELD 오류 → 「현장 리모컨이 조종하고 있습니다」 · 조종 단추 흐림 · STOP 그대로. 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { api } from '../api';
import { simTune } from '../phone';
import { REMOTE_TEXT, remoteHeld, rt } from '../rt';
import { EN } from '../lang.en';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); settingsMock.mockRestore(); simTune(null); vi.useRealTimers(); });
let reply: (m: Record<string, unknown>) => unknown = () => ({ ok: true });
beforeEach(() => { reply = () => ({ ok: true }); });
function mount(user: string, phone: boolean, hash: string) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { stop_applied: true } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ...(reply(m) as object) }); };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const held = (v: boolean | null | undefined) => act(() => { push('r7', { remote_held: v } as Partial<ScreenState>); });
const REMOTE_ERR = { ok: false, error: { code: 'REMOTE_HELD', message: 'remote', detail: {} } };

describe('리모컨 우선 · 폰 조종 화면(담당자)', () => {
  const go = () => $('.u1-go') as HTMLButtonElement;
  it('remote_held true: 「조종」 흐림 · 까닭 글 · 눌러도 take 0 · false 면 풀림 · null/없음 = 아무것도 안 보임', () => {
    mount('u-park', true, '#/drive/r7'); serve('r7');
    held(null);
    expect(go().disabled).toBe(false); expect(box.textContent).not.toContain(REMOTE_TEXT);
    held(true);
    expect(go().disabled).toBe(true);
    expect(box.textContent).toContain(REMOTE_TEXT);
    click(go()); expect(w.of('lease.take')).toHaveLength(0);
    held(false);
    expect(go().disabled).toBe(false); expect(box.textContent).not.toContain(REMOTE_TEXT);
  });
  it('lease.take 답 REMOTE_HELD: 같은 글 · 그 뒤 「조종」 흐림(상태 칸이 오기 전에도) · remote_held false 가 오면 풀림', () => {
    mount('u-park', true, '#/drive/r7'); serve('r7');
    reply = (m) => (m.t === 'lease.take' ? REMOTE_ERR : { ok: true });
    click(go());
    expect(box.textContent).toContain(REMOTE_TEXT);
    expect(go().disabled).toBe(true);
    held(false);
    expect(go().disabled).toBe(false);
    held(null);   // false 로 풀린 뒤 null(관측 없음)이 와도 옛 거절 기록으로 다시 막지 않음
    expect(go().disabled).toBe(false); expect(remoteHeld('r7')).toBe(false);
  });
  it('받는 중 lease.result CANCELED + error REMOTE_HELD: 평소 취소 글이 아니라 리모컨 글', () => {
    mount('u-park', true, '#/drive/r7'); serve('r7');
    w.auto = () => undefined;   // take 답 안 옴(받는 중)
    click(go());
    act(() => { w.recv({ t: 'lease.result', robot: 'r7', request_id: 'x', result: 'CANCELED', error: 'REMOTE_HELD' }); });
    expect(rt.get('r7').notice).toBe(REMOTE_TEXT);
    expect(box.textContent).not.toContain('요청이 취소되었습니다');
    expect(remoteHeld('r7')).toBe(true);   // 받는 중 취소도 리모컨 기록 → 조종 시작 흐림(holdWhy)
    expect(go().disabled).toBe(true);
  });
});

describe('리모컨 우선 · PC 로봇 탭', () => {
  it('remote_held true: 조종 단추 흐림 · 까닭 글 · STOP 은 그대로 누름', () => {
    mount('u-park', false, '#/fleet'); serve('r3', 'r7');
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    held(true);
    const drive = $('[data-u4-drive]')!;
    expect(drive.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-u4-isle-lease]')!.textContent).toBe('리모컨으로 조종 중입니다.'); expect($('[data-u4-alert]')!.textContent).not.toContain(REMOTE_TEXT);   // 정지 잠금 + 리모컨 = 리모컨 줄 하나(W115 · GUARD eb38dd29 1 · 옛 「현장 리모컨이 조종하고 있습니다」 줄)
    click(drive); expect(w.of('lease.take')).toHaveLength(0);
    const stop = $('[data-sd-stop="u4"]')!;
    expect(stop.getAttribute('aria-disabled')).toBeNull();
  });
  it('쥔 채로 리모컨이 가져감(lease 회수 프레임 remote_takeover): 조종 단추가 다시 흐리고 같은 글', () => {
    mount('u-park', false, '#/fleet'); serve('r3', 'r7');
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    act(() => { w.recv(lease('r7', { id: 'u-park', name: '박OO' }, 'L1')); });
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).toBe('mine');
    act(() => { w.recv({ ...lease('r7', null, null), cause: 'remote_takeover' }); });
    held(true);
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).toBe('take');
    expect($('[data-u4-isle-lease]')!.textContent).toBe('리모컨으로 조종 중입니다.'); expect($('[data-u4-alert]')!.textContent).not.toContain(REMOTE_TEXT);   // 정지 잠금 + 리모컨 = 리모컨 줄 하나(W115 · GUARD eb38dd29 1 · 옛 「현장 리모컨이 조종하고 있습니다」 줄)
  });
});

it('영어 키', () => { expect(EN[REMOTE_TEXT]).toBe('The handheld remote has control.'); });

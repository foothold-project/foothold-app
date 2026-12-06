// W127 (mai 02:16 빌드 사진): 끊김 섬 = 「로봇 연결 끊김 · 다시 연결 중」 한 줄(리모컨 · 조종권 줄 없음) · 정지 잠금 섬 = 「정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.」 한 줄(키 안내 없음) ·
// 로봇 탭에서 보는 로봇이 잠기면 머리줄 「… 조종 중」 칩 없음. 가짜 WS 만
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { LATCH_HEAD } from '../stopcopy';
import { ROBOT_OFF_LINE, ROBOT_GAP_LINE, barChipText } from '../screens/u4/robotu4';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };
let sm: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  sm = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); sm.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const rows = () => [...($('[data-u4-alert]')?.querySelectorAll('.irow') ?? [])].map((x) => (x.textContent ?? '').replace(/\s+/g, ' ').trim());
const chip = () => document.querySelector('.livechip')?.textContent ?? null;
const REMOTE = [{ key: 'go2-drive-input', kind: 'OTHER', label: '리모컨 조종 중', state: 'OK' }];
const LATCHED = { status: 'STOP_LATCHED', latched: true, stop_gen: 2, stop_applied: true, applied: [0, 0, 0], speed: 0, latch_reason: 'USER_STOP' };
function open(reply: (m: { t: string; id: string }) => object = () => ({ ok: true })) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet'; box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r))} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ...reply(m) }); };
  act(() => { w.open(); push('r7'); push('r3'); });
  act(() => { ([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7') as HTMLElement).click(); });
  act(() => { w.recv({ ...lease('r7', PARK, 'LP'), lease_actions: 'none' }); push('r7', { latched: false }); });
}

describe('W127 끊김 섬 한 줄', () => {
  it('내 조종 + 리모컨 조종 중이던 로봇이 끊기면 「로봇 연결 끊김 · 다시 붙으면 이어 감」 한 줄만(리모컨 · 내 조종 · 연결 확인 줄 없음 · 팀장 12/05)', () => {
    open();
    act(() => { push('r7', { devices: REMOTE } as never); });
    expect(rows()).toEqual(['리모컨으로 조종 중입니다.']);
    act(() => { push('r7', { connection: 'OFFLINE' } as never); });
    expect(rows()).toEqual([ROBOT_GAP_LINE]);
    expect($('[data-u4-isle-lease]')).toBeNull(); expect($('[data-u4-alert]')!.textContent).not.toContain('리모컨으로 조종 중입니다.');
    expect($('[data-u4-alert] .isub')).toBeNull();   // 제목 · 설명 두 줄로 나누지 않음
    tick(10_000);
    expect(rows()).toEqual([ROBOT_GAP_LINE]);
  });
});

describe('W127 정지 잠금 섬 한 줄', () => {
  it('로봇 탭: 잠기면 섬 = LATCH_LINE 한 줄(제목 · 설명으로 안 나눔) · 머리줄 「Go2-7 조종 중」 칩 없음 · 풀리면 칩 다시', () => {
    open();
    expect(chip()).toBe('Go2-7 조종권');
    act(() => { push('r7', LATCHED as never); });
    expect(rows()).toEqual([LATCH_HEAD]);   // W181: 옆 단추 「조종 시작」 과 겹말 없이 「정지 잠금」 한 줄
    expect($('[data-u4-stopped] .isub')).toBeNull();
    expect(chip()).toBeNull();
    act(() => { push('r7', { status: 'IDLE', latched: false } as never); });
    expect(chip()).toBe('Go2-7 조종권')   // 입력 없음 = 조종권(서버 lease.driving · Codex UI3 2);
  });
  it('큰 보기: 잠금 섬에 키 안내 줄 없음 · 서버 LATCHED 거절 알림이 와도 같은 줄 하나', () => {
    open((m) => (m.t === 'action' ? { ok: false, error: { code: 'LATCHED', message: 'latched', detail: {} } } : { ok: true }));
    act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect($('.right[data-u4-zoom]')).not.toBeNull();
    act(() => { push('r7', LATCHED as never); });
    const isle = $('[data-u4-keys][data-u4-alert]')!;
    expect(isle).not.toBeNull(); expect(isle.querySelector('.kin')).toBeNull();
    expect(rows()).toEqual([LATCH_HEAD]);   // W181: 옆 단추 「조종 시작」 과 겹말 없이 「정지 잠금」 한 줄
    const hello = $('[data-u4-act="Hello"]'); if (hello) act(() => { hello.click(); });
    expect(rows()).toEqual([LATCH_HEAD]);   // W181: 옆 단추 「조종 시작」 과 겹말 없이 「정지 잠금」 한 줄
  });
  it('barChipText 는 그대로(잠금 판단은 BarChip 이 보는 로봇만 빼서 넘김)', () => {
    expect(barChipText({ at: null, name: 'Go2-7', holder: null, driving: [], isle: true })).toBeNull();
    expect(barChipText({ at: null, name: 'Go2-7', holder: null, driving: ['Go2-3'], isle: true })).toBe('Go2-3 조종 중');
  });
});

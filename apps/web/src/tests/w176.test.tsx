// W176 승인 시안 반영(APPROVED-SIAN-1201 줄 2 · 3 · 덧붙임):
// 2) 조종 끝내기 창 = 「임무 이어 하기 · 충전 자리로」(+ 넘기기) · 「계속 조종」 고름 없음(시안 s5_end_choose 에 없음 · 창 닫기 X 는 남김)
// 3) 넘기기 완료 섬 = 「K-05 가 가스 점검을 이어 받았습니다」 + 「K-03 은 충전 자리로」(승인 그림 s7_alert_kinds 넘기기 완료) · 제목 크게(팀장 21:32 「너무 눈에 안 띈다」)
// 덧붙임) 서버 조종 판 STOP 뒤 안내 = 정지 잠금 한 줄 LATCH_LINE(app-lx 합의 · 사본 문자열 없이 같은 상수)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { setBatteryLevels } from '../fake';
import { SD_NOTE } from '../serverdrive';
import { LATCH_LINE } from '../stopcopy';
import { END_HOME, END_RESUME } from '../screens/u4/robotu4';
import { HAND_GO, handHomeDone, handNoReturn, resetHandover } from '../screens/u4/handover';
import u4css from '../screens/u4/u4.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const LIST_RUN = { id: 'run1', status: 'PAUSED', scenario_name: '가스 점검', progress: { done: 1, total: 4 } } as unknown as Robot['run'];
const R8: Robot = { id: 'r8', name: 'Go2-8', owner: 'u-park', ownerName: '박OO', battery: 86, online: true, seenAt: '14:05:20', status: 'IDLE' };
const LIST = () => [...ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, run: LIST_RUN } : r)), R8];
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void }, hand: { mockRestore(): void } | null = null;
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { stop_applied: true, field_gate: 'OPEN' } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
type Sent = { t: string; robot?: string };
const sentOf = (n0: number) => w.sent.slice(n0).map((x) => (typeof x === 'string' ? JSON.parse(x) : x) as Sent);
const PAUSED = { run: { run_id: 'run1', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as unknown as Partial<ScreenState>;
function ready() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={LIST()} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); push('r7'); push('r8', { battery: { soc: 86 } } as unknown as Partial<ScreenState>); });
  click($('[data-u4-drive]')!); tick(100);
  act(() => { push('r7', { latched: false }); }); tick(300);
  act(() => { push('r7', { ...PAUSED, latched: false }); }); tick(300);
}
const MH = { handover_id: 'h1', from_robot_id: 'r7', to_robot_id: 'r8', from_run_id: 'run1', to_run_id: 'run9', scenario_id: 's1', scenario_version: 1, scenario_name: '가스 점검', start_idx: 1, points: [] };
const ev = (code: string, data: object) => act(() => { w.recv({ t: 'event', code, robot: 'r7', data }); });

describe('W176 로봇 탭 승인 시안', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
  });
  afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); hand?.mockRestore(); hand = null; resetHandover(); setBatteryLevels(null); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

  it('2) 조종 끝내기 창: 「계속 조종」 고름 없음 · 닫기 X 는 「닫기」 · 닫으면 아무것도 보내지 않음(조종 그대로)', () => {
    ready();
    const n0 = w.sent.length;
    click($('[data-u4-drive="mine"]')!);
    const ask = $('[data-u4-end-ask]')!;
    expect($$('[data-u4-end-ask] .endopts button').map((b) => b.textContent)).toEqual([END_RESUME, END_HOME, HAND_GO]);
    expect(ask.textContent).not.toContain('계속 조종');
    expect([...ask.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label'))).not.toContain('계속 조종');
    const x = $('[data-u4-end="close"]')!;
    expect(x.getAttribute('aria-label')).toBe('닫기'); expect(x.classList.contains('xclose')).toBe(true);
    click(x);
    expect($('[data-u4-end-ask]')).toBeNull();
    expect(sentOf(n0).filter((m) => m.t === 'lease.release' || m.t === 'run.control')).toEqual([]);
  });

  it('3) 넘기기 완료 섬 = 제목 「Go2-8 이 가스 점검을 이어 받았습니다」 + 설명 「Go2-7 은 충전 자리로」 · 제목이 섬 보통 글보다 큼', async () => {
    ready();
    hand = vi.spyOn(api, 'handover').mockImplementation(() => Promise.resolve(MH) as never);
    click($('[data-u4-drive="mine"]')!); click($('[data-u4-end="handover"]')!);
    click($('[data-hand-go]')!);
    await act(async () => { await Promise.resolve(); });
    ev('RUN_HANDOVER', { ...MH, return_code: null });
    const note = $('[data-u4-alert] [data-u4-isle-note]')!;
    expect(note.querySelector('b')!.textContent).toBe('Go2-8 이 가스 점검을 이어 받았습니다');
    expect(note.querySelector('small')!.textContent).toBe(handHomeDone('Go2-7'));
    expect(handHomeDone('Go2-7')).toBe('Go2-7 은 충전 자리로');
    expect(note.closest('.irow')!.getAttribute('data-tone')).toBe('done');
    // 눈에 띄게: 넘기기 완료 제목 = 17 px(섬 보통 글 14.5 px) · 설명은 섬 설명 크기
    expect(u4css).toMatch(/\.u4 \.isle \.irow\[data-tone="done"\] \.itx\[data-u4-isle-note\]>b\{[^}]*font-size:17px/);
  });

  it('3) 충전 자리로 못 보냄(return_code) = 설명 줄이 그 까닭', async () => {
    ready();
    hand = vi.spyOn(api, 'handover').mockImplementation(() => Promise.resolve(MH) as never);
    click($('[data-u4-drive="mine"]')!); click($('[data-u4-end="handover"]')!);
    click($('[data-hand-go]')!);
    await act(async () => { await Promise.resolve(); });
    ev('RUN_HANDOVER', { ...MH, return_code: 'NO_DOCK' });
    expect($('[data-u4-alert] [data-u4-isle-note] small')!.textContent).toBe(handNoReturn('Go2-7'));
  });

  it('덧붙임) 서버 조종 판 STOP 뒤 안내 = LATCH_LINE 한 줄(같은 상수)', () => {
    expect(SD_NOTE.stop).toBe(LATCH_LINE);
  });
});

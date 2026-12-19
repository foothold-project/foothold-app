// W184 · 정지 잠금 알림(서버 notification message_code STOP_LATCHED · message_params.robot · actor)
// 1) 새로 들어오면 위 가운데 섬이 한 번 커졌다가 돌아옴(PC 머리줄 섬 · 로봇 탭 섬 · 폰 띠) · 끄는 설정 칸 없음
// 2) 두 줄: 제목 「{robot} 정지 잠금」 · 본문 「{actor} 정지 · 조종 시작으로 풀기」(actor 없으면 풀 길만) · LATCH_LINE 과 같은 말은 섬이 떠 있는 동안 한 곳만 · 영어는 evmsg
// 3) 알림 종 줄도 같은 제목 · 본문(서버 본문에 제목이 겹쳐 와도 한 번)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notification, ScreenState } from '../../../contracts/ts';
import { api } from '../api';
import { App } from '../App';
import { BELL_MS, Bell, bodyBesides, latchNote } from '../screens/history';
import { NotificationPreferences } from '../screens/notification-preferences';
import { TOAST_LEAVE_MS, TOAST_MS, Toasts } from '../proto/toasts';
import { enMessage } from '../evmsg';
import { setLang } from '../lang';
import { LATCH_HEAD, LATCH_LINE } from '../stopcopy';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement;
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const count = (s: string, x: string) => s.split(x).length - 1;
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 30, link_loss_wait_s: 30 };

const note = (id: string, actor: string | null = '박OO', p: Partial<Notification> = {}): Notification => ({
  id, event_id: `e-${id}`, kind: 'STOP_LATCHED', title: 'Go2-7 정지 잠금', body: `Go2-7 정지 잠금 · ${actor ? `${actor} 정지 · ` : ''}조종 시작으로 풀기`,
  link: '#/history', read_at: null, created_at: '2026-12-01T05:00:00Z', message_code: 'STOP_LATCHED', message_params: { robot: 'Go2-7', actor }, ...p,
});
/** 첫 받기 = 앞서 있던 알림만 · 그다음부터 = later 를 앞에 더함 */
const feed = (first: Notification[], later: Notification[]) => {
  let n = 0;
  return vi.spyOn(api, 'notifications').mockImplementation(() => {
    const items = n++ === 0 ? first : [...later, ...first];
    return Promise.resolve({ items, unread_count: items.filter((x) => !x.read_at).length, next_cursor: null }) as never;
  });
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  box = document.createElement('div'); document.body.append(box);
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); setLang('ko'); vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });

describe('W184 2 · 글', () => {
  it('한국어: 제목 「{robot} 정지 잠금」 · 본문 「{actor} 정지 · 조종 시작으로 풀기」 · actor 없음 = 풀 길만', () => {
    expect(latchNote(note('a'), 'ko')).toEqual({ robot: 'Go2-7', title: 'Go2-7 정지 잠금', body: '박OO의 정지로 잠겼습니다. 조종 시작을 눌러 조종을 시작해 주세요.' });
    expect(latchNote(note('a', null), 'ko')).toEqual({ robot: 'Go2-7', title: 'Go2-7 정지 잠금', body: '조종 시작을 눌러 조종을 시작해 주세요.' });
    expect(latchNote({ ...note('a'), message_code: 'BATTERY_LOW' }, 'ko')).toBeNull();
  });
  it('영어: message_code + message_params → evmsg 문장(사람 없으면 풀 길만)', () => {
    expect(enMessage('STOP_LATCHED', { robot: 'Go2-7', actor: 'Park' })).toBe('Go2-7 stop latched · Stopped by Park. Press Start driving to take control.');
    expect(enMessage('STOP_LATCHED', { robot: 'Go2-7', actor: null })).toBe('Go2-7 stop latched · Press Start driving to take control.');
    expect(latchNote(note('a', 'Park'), 'en')).toEqual({ robot: 'Go2-7', title: 'Go2-7 stop latched', body: 'Stopped by Park. Press Start driving to take control.' });
    expect(latchNote(note('a', null), 'en')!.body).toBe('Press Start driving to take control.');
  });
  it('서버 본문에 제목이 겹쳐 와도 bodyBesides 가 한 번만 남김', () => {
    expect(bodyBesides('Go2-7 정지 잠금', 'Go2-7 정지 잠금 · 박OO 정지 · 조종 시작으로 풀기')).toBe('박OO 정지 · 조종 시작으로 풀기');
  });
});

describe('W184 3 · 알림 종 줄', () => {
  it('제목 · 본문이 섬과 같은 꼴(제목 한 번) · 사람 없음 · 영어', async () => {
    feed([note('n1'), note('n2', null, { title: '정지 잠금', body: '정지 잠금.' })], []);
    await act(async () => { root = createRoot(box); root.render(<Bell />); });
    const li = [...box.querySelectorAll('[aria-label="알림 목록"] li')];
    expect(li.map((x) => [x.querySelector('b')!.textContent, x.querySelector('[data-bell-said]')!.textContent]))
      .toEqual([['Go2-7 정지 잠금', '박OO의 정지로 잠겼습니다. 조종 시작을 눌러 조종을 시작해 주세요.'], ['Go2-7 정지 잠금', '조종 시작을 눌러 조종을 시작해 주세요.']]);
    act(() => { setLang('en'); });
    expect(box.querySelector('[aria-label="알림 목록"] li b')!.textContent).toBe('Go2-7 stop latched');
    expect(box.querySelector('[aria-label="알림 목록"] li [data-bell-said]')!.textContent).toBe('Stopped by 박OO. Press Start driving to take control.');
  });
});

describe('W184 1 · 새 알림이 섬으로', () => {
  it('PC 머리줄 섬: 앞서 있던 알림은 띄우지 않고 새 것만 한 번 · 정지 단계 · 두 줄 · TOAST_MS 뒤 사라짐', async () => {
    feed([note('old')], [note('new')]);
    await act(async () => { root = createRoot(box); root.render(<div className="proto"><Bell /><Toasts pc>{[]}</Toasts></div>); });
    expect($('[data-latch-note]')).toBeNull();   // 처음 받은 목록 = 이미 있던 알림
    await wait(BELL_MS);
    const row = $('.isle .irow')!;
    expect(row).not.toBeNull();
    expect(row.getAttribute('data-tone')).toBe('stop');
    expect(row.querySelector('[data-note-title]')!.textContent).toBe('Go2-7 정지 잠금');
    expect(row.querySelector('[data-note-body]')!.textContent).toBe('박OO의 정지로 잠겼습니다. 조종 시작을 눌러 조종을 시작해 주세요.');
    await wait(TOAST_MS + TOAST_LEAVE_MS + 50);
    expect($('.isle')).toBeNull();
    await wait(BELL_MS);   // 같은 알림을 다시 받아도 다시 띄우지 않음
    expect($('.isle')).toBeNull();
  });
  it('폰 띠: 새 알림 = 두 줄 · 같은 로봇 잠금 한 줄(LATCH_LINE)은 떠 있는 동안 뺌 · 사라지면 돌아옴', async () => {
    feed([], [note('new', null)]);
    const band = [<span key="l" data-stop-band data-u1-latch="Go2-7">{LATCH_LINE}</span>];
    await act(async () => { root = createRoot(box); root.render(<div className="fh phone"><Bell route={(l) => ({ go: l })} /><Toasts pc={false}>{band}</Toasts></div>); });
    expect(flat($('[data-band]')!.textContent)).toBe(LATCH_LINE);
    await wait(BELL_MS);
    const b = $('[data-band]')!;
    expect(b.querySelector('[data-latch-note] [data-note-title]')!.textContent).toBe('Go2-7 정지 잠금');
    expect(b.querySelector('[data-latch-note] [data-note-body]')!.textContent).toBe('조종 시작을 눌러 조종을 시작해 주세요.');
    expect(count(b.textContent ?? '', '조종 시작을 눌러 조종을 시작해 주세요.')).toBe(1);
    expect(b.querySelector('[data-u1-latch]')).toBeNull();
    await wait(TOAST_MS + TOAST_LEAVE_MS + 50);
    expect($('[data-latch-note]')).toBeNull();
    expect(flat($('[data-band]')!.textContent)).toBe(LATCH_LINE);
  });
  it('끄는 설정 칸 없음(서버 설정에 STOP_LATCHED 가 있어도 칸은 그대로 다섯)', async () => {
    vi.spyOn(api, 'me').mockResolvedValue({ notify_prefs: { STOP_LATCHED: true, BATTERY_LOW: true } } as never);
    await act(async () => { root = createRoot(box); root.render(<NotificationPreferences />); });
    const sw = [...box.querySelectorAll('[role="switch"]')].map((x) => x.getAttribute('aria-label'));
    expect(sw).toHaveLength(5);
    expect(sw.join()).not.toMatch(/정지|STOP/);
  });
});

describe('W184 1 · 2 · 로봇 탭 섬', () => {
  it('잠긴 로봇 섬 = LATCH_LINE → 새 알림 동안 그 줄이 두 줄 알림으로 커짐(같은 말 한 번) → 원래대로', async () => {
    vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    feed([], [note('new')]);
    location.hash = '#/fleet';
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r))} />); });
    const w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    let s7: ScreenState = state('r7');
    const push = (p: Partial<ScreenState>) => { s7 = { ...s7, ...p }; w.recv(s7); };
    act(() => { w.open(); push({}); w.recv(state('r3')); });
    act(() => { ([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7') as HTMLElement).click(); });
    act(() => { w.recv({ ...lease('r7', { id: 'u-park', name: '박OO' }, 'LP'), lease_actions: 'none' }); push({ latched: false }); });
    act(() => { push({ status: 'STOP_LATCHED', latched: true, stop_gen: 2, stop_applied: true, applied: [0, 0, 0], speed: 0, latch_reason: 'USER_STOP' } as never); });
    const rows = () => [...($('[data-u4-alert]')?.querySelectorAll('.irow') ?? [])].map((x) => flat(x.textContent));
    expect(rows()).toEqual([LATCH_HEAD]);   // W181: 「조종 시작」 단추가 옆에 있으면 머리말만
    await wait(BELL_MS);
    expect(rows()).toEqual(['Go2-7 정지 잠금 · 박OO의 정지로 잠겼습니다. 조종 시작을 눌러 조종을 시작해 주세요.']);   // 내 조종권이어도 할 일은 「조종 시작」(팀장 11/30 · Codex UI3 1)
    expect(count($('[data-u4-alert]')!.textContent ?? '', '조종 시작을 눌러')).toBe(1);   // 할 일 한 번(섬 · 아래 단추 모두 「조종 시작」 · Codex UI3 1)
    expect($('.fh-band.u4 .isle')).toBeNull();   // 머리줄 작은 섬에 따로 뜨지 않음(섬 한 자리)
    await wait(TOAST_MS + TOAST_LEAVE_MS + 50);
    expect(rows()).toEqual([LATCH_HEAD]);
  });
});

describe('BUTTON-SWEEP F1 · 풀린 뒤 지난 잠금 알림', () => {
  it('알림이 떠 있는 동안 서버가 잠금 없음(latched false)을 알리면 섬의 「정지로 잠겼습니다」 줄이 바로 내려감', async () => {
    vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    feed([], [note('new')]);
    location.hash = '#/fleet';
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r))} />); });
    const w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    let s7: ScreenState = state('r7');
    const push = (p: Partial<ScreenState>) => { s7 = { ...s7, ...p }; w.recv(s7); };
    act(() => { w.open(); push({}); w.recv(state('r3')); });
    act(() => { ([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7') as HTMLElement).click(); });
    act(() => { w.recv({ ...lease('r7', { id: 'u-park', name: '박OO' }, 'LP'), lease_actions: 'none' }); push({ latched: false }); });
    act(() => { push({ status: 'STOP_LATCHED', latched: true, stop_gen: 2, stop_applied: true, applied: [0, 0, 0], speed: 0, latch_reason: 'USER_STOP' } as never); });
    await wait(BELL_MS);
    expect($('[data-u4-alert]')!.textContent).toContain('정지로 잠겼습니다');
    act(() => { push({ status: 'TELEOP', latched: false, latch_reason: null } as never); });
    expect($('[data-u4-alert]')?.textContent ?? '').not.toContain('정지로 잠겼습니다');
  });
});

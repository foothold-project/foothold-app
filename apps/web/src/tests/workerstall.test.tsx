// 조정 21:37 (app-lx K-06 21:33:44): 막대를 누른 채 워커가 0.7 s 멈췄다 풀리면, 풀린 첫 틱이 0 을 먼저 보냈다(펌프 deadman · 쌓인 주 스레드 값보다 틱이 먼저 돎).
// 그 0 이 에이전트 need_neutral 을 풀어 안내 없이 다시 움직였다. 규칙: 손을 떼지 않은 동안 웹은 0 을 끼워 넣지 않는다.
// 워커 몸(rtworkercore)을 같은 스레드에서 돌리고, 멈춤 = 틱 · 받은 글을 쌓아 둠 → 풀림 = 밀린 틱 먼저, 그 뒤 쌓인 글(브라우저가 고를 수 있는 나쁜 차례)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { rtWorker } from '../rtsock';
import { runRtWorker, type WIn } from '../rtworkercore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
let paused = false, queue: WIn[] = [], pumpTick: () => void = () => {}, listen: (d: WIn) => void = () => {};
const fakeWorker = (): Worker => {
  const me = { onmessage: null as ((e: { data: unknown }) => void) | null, onerror: null, postMessage: (m: WIn) => { if (paused) queue.push(m); else listen(m); }, terminate: () => {} };
  runRtWorker({ listen: (f) => { listen = f; }, post: (m) => me.onmessage?.({ data: m }), Ws: FakeWS as never, now: () => Date.now(), every: (f, ms) => { pumpTick = f; return setInterval(() => { if (!paused) f(); }, ms); }, later: (f, ms) => setTimeout(() => { if (!paused) f(); }, ms) });
  return me as unknown as Worker;
};
beforeEach(() => {
  me = PARK;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
  rtWorker.on = true; rtWorker.failed = false; rtWorker.make = fakeWorker; paused = false; queue = [];
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); settingsMock.mockRestore(); simTune(null); rtWorker.on = false; rtWorker.failed = false; vi.useRealTimers(); });

function mount(phone: boolean, hash: string, robots: Robot[], user = 'u-park') {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const PARK = { id: 'u-park', name: '박OO' };
let me = PARK;
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? rawState(r, { stop_applied: true } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };

/** 12/07 Codex 막음 2: 폰 「조종 시작」 은 정지 확인(stop_applied true · 출력 · 속도 0) 뒤에만 풂 → 누르기 전 이 고정 상태에 정지 적용 보고를 넣는다 */
const confirmStop = () => act(() => { Object.keys(st).forEach((id) => { if (st[id]?.latched === true) push(id, { stop_applied: true } as Partial<ScreenState>); }); });
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, me, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 팀장 12/06 19:38 「조종 시작」 한 번: 받은 뒤 정지 확인이면 바로 풀려 섬 「조종 시작」 이 없을 수 있음. 있으면 누름 */
const unlockIf = () => { const b = box.querySelector<HTMLElement>('[data-u4-drive-unlock]'); if (b) click(b); };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true })); });
const cmds = () => w.of('cmd').map((m) => m.axes as number[]);
const moving = (a: number[]) => a.some((v) => v !== 0);
/** 누른 채 워커 700 ms 멈춤 → 풀림(밀린 틱 먼저 · 그 뒤 쌓인 글) → 풀린 뒤 보낸 cmd */
function stallWhileHeld(code: string) {
  key('keydown', code); tick(300);
  expect(moving(cmds()[cmds().length - 1])).toBe(true);
  const n = cmds().length;
  paused = true; tick(700);
  expect(cmds().length).toBe(n);   // 멈춘 동안 아무것도 안 나감(에이전트가 input_deadman 으로 0)
  paused = false;
  act(() => { pumpTick(); queue.splice(0).forEach((m) => listen(m)); });
  tick(200);
  const after = cmds().slice(n);
  key('keyup', code); tick(100);
  return after;
}

describe('워커 멈춤 · 누른 채', () => {
  it('폰 조종: 풀린 뒤 첫 cmd 가 0 이 아님(누른 값) · 그 사이 0 없음 · 손을 떼면 0', () => {
    mount(true, '#/drive/r7', ROBOTS.map((r) => ({ ...r, serverDrive: true })));
    serve('r7');
    click(btn('조종'));
    (confirmStop(), click(btn('조종 시작'))); tick(100);
    const after = stallWhileHeld('KeyW');
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]).toEqual([1.5, 0, 0]);
    expect(after.every(moving)).toBe(true);
    expect(cmds()[cmds().length - 1]).toEqual([0, 0, 0]);   // 뗀 0 은 그대로
  });
  it('[조정 21:52] 폰 360 · 총괄(ADMIN) · 남의 로봇(담당 박) 을 쥐고: 풀린 뒤 첫 cmd 가 0 이 아님 · 그 사이 0 없음', () => {
    me = { id: 'u-kim', name: '김OO' };
    mount(true, '#/drive/r7', ROBOTS.map((r) => ({ ...r, serverDrive: true })), 'u-kim');
    serve('r3', 'r7', 'r1');
    click(btn('조종'));
    (confirmStop(), click(btn('조종 시작'))); tick(100);
    const after = stallWhileHeld('KeyW');
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]).toEqual([1.5, 0, 0]);
    expect(after.every(moving)).toBe(true);
  });
  it('[#16 app-lx 21:58] 폰 360 · 총괄 · 남의 로봇을 쥔 채 STOP_LATCHED: 잠금 글 · 「다시 시작」(풀기) 이 보이고 누르면 unlock', () => {
    me = { id: 'u-kim', name: '김OO' };
    mount(true, '#/drive/r7', ROBOTS.map((r) => ({ ...r, serverDrive: true })), 'u-kim');
    serve('r3', 'r7', 'r1');
    click(btn('조종'));
    (confirmStop(), click(btn('조종 시작'))); tick(100);
    act(() => { push('r7', { latched: true, latch_reason: 'STOP_LATCHED', stop_gen: st.r7.stop_gen! + 1 } as never); }); tick(100);   // 새 STOP = 새 세대(같은 세대 풀기를 기다리는 동안의 두 번째 누름은 무시 · Codex 막음 2)
    expect($('.u1-chip .u1-st')!.textContent).toBe('정지 잠금');   // W128 이름 하나
    const again = btn('조종 시작');
    expect(again).toBeTruthy(); expect(again.disabled).toBe(false);
    const n = w.of('unlock').length;
    click(again);
    expect(w.of('unlock').length).toBe(n + 1);
  });
  it('PC 로봇 탭: 풀린 뒤 첫 cmd 가 0 이 아님(누른 값) · 그 사이 0 없음 · 손을 떼면 0', () => {
    mount(false, '#/fleet', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r)));
    serve('r3', 'r7');
    click($('[data-u4-drive]')!);
    const un = $('[data-u4-drive-unlock]'); if (un) click(un);   // 12/07: 「조종 시작」 이 받기와 풀기를 한 번에(이미 풀렸으면 누를 것 없음)
    tick(200);
    const after = stallWhileHeld('ArrowUp');
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]).toEqual([1.5, 0, 0]);
    expect(after.every(moving)).toBe(true);
    expect(cmds()[cmds().length - 1]).toEqual([0, 0, 0]);
  });
});

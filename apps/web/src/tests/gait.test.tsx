// 걷기 모드 넷(Classic · Sports · START · AME-2) 칸 + Shift+1~4 (u03 · #525 계약 ScreenGait · GaitState · GaitResult).
// 지금 서버는 gait 를 GAIT_UNSUPPORTED(501)로 거절 · 화면은 받은 척하지 않고 까닭 한 줄. 결과 SUCCEEDED 에서만 «바꿨습니다».
// 움직이는 중 · 입력칸 초점 · 조종권 없음이면 보내지 않음. STOP 은 언제나 먼저. 가짜 WebSocket 은 serverdrive.test · drive.test 와 같은 흉내
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { fleetRow } from './fleetRow';
import { FakeWS, fail, lease, state, type Msg } from './fakeWs';
import { simTune } from '../phone';
import { ServerDrive } from '../serverdrive';
import { GAITS, GAIT_RELEASE_NOTE, GAIT_WAIT_MS, gaitWhy, notReady } from '../gait';
import { GAIT_FAILED, GAIT_READY, GAIT_SETTLE_MS } from '../statecue';
import { applyLang, setLang } from '../lang';
import { api } from '../api';
import { rt } from '../rt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, approvalUntil: new Date(Date.now() + 30 * 60_000).toISOString() } : r));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore: () => void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); settingsMock.mockRestore(); vi.restoreAllMocks(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
});

/** PC: 로봇 탭 + 서버 경유 작은 패널(serverdrive.test 와 같은 붙임) */
let r7patch: Record<string, unknown> = {};
function mountPc() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  const u = USERS.find((x) => x.id === 'u-park')!, side = { ...ON.find((x) => x.id === 'r7')!, ...r7patch };
  act(() => { root = createRoot(box); root.render(<><App user={u} robots={ON.map((x) => ({ ...x, serverDrive: false }))} />{<ServerDrive c={{ user: u }} r={side as typeof ON[number]} />}</>); });
}
/** 폰: 조종 화면(서버 경유 실기) */
function mountPhone() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((x) => x.id === 'u-park')!} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true, ...(r.id === 'r7' ? r7patch : {}) })) as Robot[]} />); });
}

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string, shiftKey = false, at: EventTarget = window) =>
  act(() => { at.dispatchEvent(new KeyboardEvent(type, { code, shiftKey, bubbles: true, cancelable: true })); });
const shift = (n: 1 | 2 | 3 | 4, at: EventTarget = window) => { key('keydown', `Digit${n}`, true, at); key('keyup', `Digit${n}`, true, at); };
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; act(() => { w.recv(st[r]); }); };
/** 서버 흉내. gait = 'unsupported'(지금 서버: 501 거절) | 'ok'(접수만, 결과는 시험이 state 로) */
let gaitMode: 'unsupported' | 'ok' | 'notready' = 'unsupported', notReadySaid = '';
function serve(sock: FakeWS) {
  w = sock; st = {};
  w.auto = (m: Msg) => {
    const r = m.robot as string;
    if (m.t === 'gait' && gaitMode === 'notready') { w.recv({ t: 'reply', id: m.id, ...fail('GAIT_NOT_READY', notReadySaid) }); return; }
    if (m.t === 'gait' && gaitMode === 'unsupported') { w.recv({ t: 'reply', id: m.id, ...fail('GAIT_UNSUPPORTED', '걷기 모드 바꾸기는 아직 준비 중입니다.') }); return; }
    w.recv({ t: 'reply', id: m.id, ok: true });
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') { st[r] = { ...st[r], latched: false }; w.recv(st[r]); }
    if (m.t === 'stop' && st[r]) { st[r] = { ...st[r], latched: true, stop_gen: st[r].stop_gen! + 1 }; w.recv(st[r]); }
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); }); push('r7');
}
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
const AVAIL = { gait: 'classic' as const, available: ['classic', 'start'] as ('classic' | 'start')[] };
/** PC: 박OO 가 Go2-7 조종 시작 → 잠금 해제 → 중립, 모드 보고(지금 Classic · 쓸 수 있음 Classic · START) */
function readyPc(gait: ScreenState['gait'] = AVAIL) {
  mountPc(); serve(rtSock());
  click(fleetRow(box, 'Go2-7'));
  click(btn('조종 시작')); click(btn('② 잠금 해제')); tick(100);
  push('r7', { gait }); tick(GAIT_SETTLE_MS);   // 처음 보고한 모드 = 섬 알림 기준(말 없음)
  expect($('[data-server-drive]')!.textContent).toContain('움직일 수 있음');
}
const gb = (g: string) => $(`[data-gait="${g}"]`) as HTMLButtonElement;
const msg = () => $('[data-gait-msg]')?.textContent ?? '';
/** 상태 바뀜 섬 한 줄(statecue · 실기 스피커와 같은 글): 모드 준비 완료 · 모드 전환 실패 */
const cue = () => [...box.ownerDocument.querySelectorAll('[data-state-cue]')].map((e) => e.textContent).join(' | ');
const sent = () => w.of('gait');
const result = (n: string, gait: 'classic' | 'sport' | 'start' | 'ame2', status: 'RUNNING' | 'SUCCEEDED' | 'REJECTED' | 'FAILED', code = '') =>
  push('r7', { gait_result: { request_id: n, gait, status, code, sdk_code: null } });

describe('걷기 모드 칸 (PC 서버 경유 조종)', () => {
  it('조종 중일 때 넷 · 지금 모드 표시 · 못 쓰는 모드는 까닭 한 줄(회색만 아님) · 키 안내에 Shift+1~4', () => {
    mountPc(); serve(rtSock()); click(fleetRow(box, 'Go2-7'));
    expect($('[data-gait-row]')).toBeNull();   // 조종 시작 전
    click(btn('조종 시작')); click(btn('② 잠금 해제')); tick(100); push('r7', { gait: AVAIL });
    expect(GAITS.map((x) => gb(x.g).textContent)).toEqual(['ClassicShift+1', 'SportsShift+2', 'STARTShift+3', 'AME-2Shift+4']);
    expect(gb('classic').getAttribute('aria-pressed')).toBe('true');
    expect(gb('start').getAttribute('aria-pressed')).toBe('false');
    expect([gb('sport'), gb('ame2')].map((b) => b.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    expect($('[data-gait-off]')!.textContent).toContain('Sports · AME-2');
    expect($('[data-gait-off]')!.textContent).toContain('쓸 수 없');
    expect($('[data-gait-row]')!.textContent).toContain('지금 Classic');
    click(gb('sport'));   // 못 쓰는 모드를 눌러도 보내지 않고 까닭
    expect(sent()).toHaveLength(0);
    expect(msg()).toContain('Sports');
    expect(box.textContent).toContain('Shift+1~4');
  });

  it('지금 서버(GAIT_UNSUPPORTED 501): 보냈지만 받은 척하지 않음 · 까닭 한 줄 · 모드 그대로', () => {
    gaitMode = 'unsupported'; readyPc();
    shift(3);
    expect(sent().map((m) => [m.robot, m.gait, typeof m.lease_id])).toEqual([['r7', 'start', 'string']]);
    expect(msg()).toBe(gaitWhy('GAIT_UNSUPPORTED'));
    expect(msg()).not.toContain('바꿨');
    expect(gb('classic').getAttribute('aria-pressed')).toBe('true');
    expect(gb('start').getAttribute('aria-pressed')).toBe('false');
  });

  it('AME-2 도 누를 수 있고(로봇이 쓸 수 있다고 보낸 때) GAIT_NOT_READY 거절은 서버 · 에이전트 글 그대로 · 글이 없으면 우리 한 줄 (lead 16:10 · W87)', () => {
    gaitMode = 'notready'; notReadySaid = 'AME-2 모델 준비 중'; readyPc({ gait: 'classic', available: ['classic', 'sport', 'start', 'ame2'] });
    expect(gb('ame2').getAttribute('aria-disabled')).toBe('false');
    click(gb('ame2'));
    expect(sent().map((m) => m.gait)).toEqual(['ame2']);
    expect(msg()).toBe('AME-2 모델 준비 중');
    notReadySaid = ''; shift(4);
    expect(sent()).toHaveLength(2); expect(msg()).toBe(gaitWhy('GAIT_NOT_READY'));
    // 로봇 결과(state.gait_result)로 온 거절: 글 칸이 있으면 그 글, 없으면 우리 한 줄
    gaitMode = 'ok'; click(gb('ame2'));
    push('r7', { gait_result: { request_id: String(sent()[2].id), gait: 'ame2', status: 'REJECTED', code: 'GAIT_NOT_READY', sdk_code: null, message: '모델 준비 중' } as never });
    expect(msg()).toBe(''); expect(cue()).toContain(`${GAIT_FAILED} · 모델 준비 중`);   // 결과 거절은 섬 한 줄(statecue)
    click(gb('ame2')); result(String(sent()[3].id), 'ame2', 'REJECTED', 'GAIT_NOT_READY');
    expect(cue()).toContain(`${GAIT_FAILED} · ${gaitWhy('GAIT_NOT_READY')}`);
    expect(gb('classic').getAttribute('aria-pressed')).toBe('true');
  });
  it('영어 화면: 사전에 있는 거절 글은 그대로(화면이 옮김) · 사전에 없는 한국어 글은 우리 한 줄(영어 사전 있음)로 · 한글 남지 않음', () => {
    try {
      act(() => setLang('en'));
      expect(notReady('모델 준비 중')).toBe('모델 준비 중');
      expect(notReady('에이전트가 처음 보는 한국어 거절 글')).toBe(gaitWhy('GAIT_NOT_READY'));
      expect(notReady('Model not ready (agent)')).toBe('Model not ready (agent)');
      expect(notReady(null)).toBe(gaitWhy('GAIT_NOT_READY'));
    } finally { act(() => setLang('ko')); }
    expect(notReady('에이전트가 처음 보는 한국어 거절 글')).toBe('에이전트가 처음 보는 한국어 거절 글');
  });

  it('보낸 뒤 결과 전엔 바꾸는 중, SUCCEEDED 에서만 바꿨습니다 · 거절은 코드의 다음 할 일 · 모르는 코드도 깨지지 않음', () => {
    gaitMode = 'ok'; readyPc();
    click(gb('start'));
    expect(sent()).toHaveLength(1);
    expect(msg()).toContain('바꾸는 중');
    expect(gb('classic').getAttribute('aria-pressed')).toBe('true');   // 결과 전 바뀜 표시 없음
    const id1 = String(sent()[0].id);
    result('other', 'start', 'SUCCEEDED', 'CONFIRMED');   // 같은 모드 이름이라도 다른 요청의 결과는 내 결과가 아님
    expect(msg()).toContain('바꾸는 중');
    result(id1, 'start', 'RUNNING', 'STARTED');
    expect(msg()).toContain('바꾸는 중'); expect(msg()).not.toContain('바꿨');
    shift(3); expect(sent()).toHaveLength(1);   // 바꾸는 중에는 또 보내지 않음
    push('r7', { gait: { gait: 'start', available: ['classic', 'start'] } }); result(id1, 'start', 'SUCCEEDED', 'CONFIRMED');
    expect(msg()).toBe('');   // 결과 글은 섬 한 줄(같은 말 두 번 없음) · 칩이 GAIT_SETTLE_MS 머문 뒤
    expect(cue()).not.toContain(GAIT_READY.start); tick(GAIT_SETTLE_MS); expect(cue()).toContain(GAIT_READY.start);
    expect(gb('start').getAttribute('aria-pressed')).toBe('true');
    click(gb('classic'));
    result(String(sent()[1].id), 'classic', 'REJECTED', 'GAIT_MOVING');
    expect(msg()).toBe('');
    expect(cue()).toContain(`${GAIT_FAILED} · ${gaitWhy('GAIT_MOVING')}`);
    expect(cue()).toContain('멈춘 뒤');
    expect(gb('start').getAttribute('aria-pressed')).toBe('true');
    click(gb('classic'));
    result(String(sent()[2].id), 'classic', 'FAILED', 'GAIT_SOMETHING_NEW');
    expect(cue()).toContain('GAIT_SOMETHING_NEW');
  });

  it('결과가 35 초 안에 안 오면 결과를 받지 못함 (모든 로봇 · 모드 · 에이전트 GAIT_TIMEOUT(실기 20 초 · 시뮬 30 초)보다 길게 · app-lx 19:15)', () => {
    gaitMode = 'ok'; readyPc();
    expect(GAIT_WAIT_MS).toBe(35000);
    shift(3); expect(msg()).toContain('바꾸는 중');
    tick(30500); expect(msg()).toContain('바꾸는 중');   // 에이전트 30 초 경계에서는 아직 기다림
    tick(GAIT_WAIT_MS - 30500 - 100); expect(msg()).toContain('바꾸는 중');
    tick(200); expect(msg()).toContain('결과를 받지 못했습니다');
    shift(3); expect(sent()).toHaveLength(2);
  });

  it.each([['실기 다른 모드', {}, 1], ['시뮬 START', { sim: true }, 3], ['데모 START', { sim: true, demo: true }, 3]] as const)('%s 도 같은 35 초', (_n, patch, k) => {
    r7patch = patch; gaitMode = 'ok';
    try {
      readyPc(k === 1 ? { ...AVAIL, gait: 'start' } : AVAIL);
      shift(k); expect(sent()).toHaveLength(1);
      tick(GAIT_WAIT_MS - 100); expect(msg()).toContain('바꾸는 중');
      tick(200); expect(msg()).toContain('결과를 받지 못했습니다');
    } finally { r7patch = {}; }
  });

  it('실기 START 단계 글: RUNNER_SENT → RUNNER_STARTED → SUCCEEDED (A7 3 판 fff42c96) · 남의 요청 단계는 내 글 아님', () => {
    gaitMode = 'ok'; readyPc();
    shift(3); const id1 = String(sent()[0].id);
    result(id1, 'start', 'RUNNING', 'RUNNER_SENT'); expect(msg()).toBe('START 모드로 바꾸는 중… 실행기에 START 를 보냄');
    result(id1, 'start', 'RUNNING', 'RUNNER_STARTED'); expect(msg()).toBe('START 모드로 바꾸는 중… 실행기 시작 · 정책 확인 중');
    result('other', 'start', 'RUNNING', 'RUNNER_SENT'); expect(msg()).toBe('START 모드로 바꾸는 중…');
    result(id1, 'start', 'SUCCEEDED', 'OK'); expect(msg()).toBe('');   // 실기는 손 뗌 줄 없음 · 결과는 섬(칩이 바뀐 때)
  });

  it('옛 RUNNER_WAIT_REMOTE 는 없어짐: 와도 단계 글 없음 · 보통 35 초에 풀림', () => {
    gaitMode = 'ok'; readyPc();
    shift(3); const id1 = String(sent()[0].id);
    result(id1, 'start', 'RUNNING', 'RUNNER_WAIT_REMOTE'); expect(msg()).toBe('START 모드로 바꾸는 중…');
    tick(GAIT_WAIT_MS + 100); expect(msg()).toContain('결과를 받지 못했습니다');
  });

  it.each([
    ['GAIT_BUSY', '리모컨을 쓰는 중'], ['GAIT_LATCHED', '정지 잠금 중'], ['GAIT_CANCELLED', '정지 요청으로'], ['GAIT_TIMEOUT', '이전 모드로 걷습니다'],
  ])('거절 %s = 쉬운 한 줄', (code, part) => {
    gaitMode = 'ok'; readyPc();
    shift(3); result(String(sent()[0].id), 'start', code === 'GAIT_TIMEOUT' ? 'FAILED' : 'REJECTED', code);
    const out = code === 'GAIT_CANCELLED' ? msg() : cue();   // 정지로 끊김은 섬 줄 없음(정지 알림이 말함) · 나머지는 섬 「모드 전환 실패, 지금 모드 유지 · 까닭」
    expect(out).toContain(gaitWhy(code, true)); expect(out).toContain(part);   // readyPc = 실기(GAIT_TIMEOUT 은 실기 20 초 글 · 조정 15:51)
  });

  it.each([['시뮬', { sim: true }], ['데모', { sim: true, demo: true }]])('%s: 바꾼 뒤 「막대를 한 번 뗀 뒤 움직입니다」 한 줄', (_n, patch) => {
    r7patch = patch; gaitMode = 'ok';
    try {
      readyPc();
      shift(3); result(String(sent()[0].id), 'start', 'SUCCEEDED', 'OK');
      expect(msg()).toBe(GAIT_RELEASE_NOTE);
    } finally { r7patch = {}; }
  });

  it('옛 코드(RUNNER_LAUNCHING · GAIT_DRY_RUN)는 모르는 코드: 기본 한 줄', () => {
    gaitMode = 'ok'; readyPc();
    shift(3); const id1 = String(sent()[0].id);
    result(id1, 'start', 'RUNNING', 'RUNNER_LAUNCHING'); expect(msg()).toBe('START 모드로 바꾸는 중…');
    result(id1, 'start', 'REJECTED', 'GAIT_DRY_RUN'); expect(cue()).toContain(gaitWhy('GAIT_DRY_RUN')); expect(cue()).toContain('GAIT_DRY_RUN');
  });

  it('움직이는 중(입력 0 아님)에는 보내지 않고 까닭 한 줄 · 떼면 보냄', () => {
    gaitMode = 'ok'; readyPc();
    key('keydown', 'ArrowUp'); tick(60);
    shift(3);
    expect(sent()).toHaveLength(0);
    expect(msg()).toBe(gaitWhy('GAIT_MOVING'));
    key('keyup', 'ArrowUp'); tick(60);
    shift(3);
    expect(sent().map((m) => m.gait)).toEqual(['start']);
  });

  it('입력칸 초점이면 Shift+1~4 무시(#533 규칙과 같게)', () => {
    gaitMode = 'ok'; readyPc();
    const inp = document.createElement('input'); box.append(inp); inp.focus();
    shift(3, inp);
    expect(sent()).toHaveLength(0);
    expect(msg()).toBe('');
  });

  it('Shift 없는 숫자 키 · Ctrl+Shift 는 모드 키가 아님', () => {
    gaitMode = 'ok'; readyPc();
    key('keydown', 'Digit3'); key('keyup', 'Digit3');
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', shiftKey: true, ctrlKey: true, bubbles: true, cancelable: true })); });
    expect(sent()).toHaveLength(0);
  });

  // 검토 3: STOP 을 보낸 뒤 로봇의 잠금 보고(state latched · 새 stop_gen)가 오기 전 틈에도 모드 키는 나가지 않는다
  it('STOP 직후 잠금 보고 전에 Shift+2 를 눌러도 보내지 않음 · 잠금 해제 뒤에는 다시 보냄', () => {
    gaitMode = 'ok'; readyPc({ gait: 'classic', available: ['classic', 'sport', 'start'] });
    const prev = w.auto!;
    w.auto = (m: Msg) => { if (m.t === 'stop') { w.recv({ t: 'reply', id: m.id, ok: true }); return; } prev(m); };   // 서버는 받았지만 로봇 잠금 보고는 아직
    key('keydown', 'Space'); key('keyup', 'Space');
    expect(w.of('stop')).toHaveLength(1);
    shift(2);
    expect(sent()).toHaveLength(0);
    expect(msg()).toContain('정지');
    push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1 });   // 로봇 잠금 보고
    shift(2); expect(sent()).toHaveLength(0);
    w.auto = prev;
    click(btn('② 잠금 해제')); tick(100);
    shift(2);
    expect(sent().map((m) => m.gait)).toEqual(['sport']);
  });

  // reviewer G1: 잠금 중 · 서버 끊김 검사가 각각 따로 지켜지는지
  it('정지 잠금 중(latched)이면 보내지 않고 까닭 한 줄', () => {
    gaitMode = 'ok'; readyPc();
    push('r7', { latched: true });
    shift(3);
    expect(sent()).toHaveLength(0);
    expect(msg()).toBe(gaitWhy('GAIT_LATCHED'));
  });
  // 실제로 소켓이 닫히면 rt 가 조종권부터 비워 «조종 시작 뒤» 가 먼저 나온다. 이 검사는 조종권이 남은 채 link 가 open 이 아닌 틈을 막는 두 번째 겹 · rt.link 를 바꿔 따로 본다
  it('서버 연결이 open 이 아니면(link · 조종권은 남음) 보내지 않고 까닭 한 줄', () => {
    gaitMode = 'ok'; readyPc();
    vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' });
    push('r7', { latency_ms: 41 });   // 다른 값으로 다시 그림(같은 state 는 rt 가 거른다)
    shift(3);
    expect(sent()).toHaveLength(0);
    expect(msg()).toBe('서버 연결이 끊겨 바꿀 수 없습니다.');
  });
  // reviewer G2: 키를 누르고 있어 생긴 반복(e.repeat)은 새 누름이 아님
  it('PC: 키 반복(e.repeat) Shift+3 은 보내지 않음', () => {
    gaitMode = 'ok'; readyPc();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', shiftKey: true, repeat: true, bubbles: true, cancelable: true })); });
    expect(sent()).toHaveLength(0);
  });

  it('조종권 없이는 보내지 않음(rt.gait 도)', () => {
    gaitMode = 'ok'; mountPc(); serve(rtSock()); click(fleetRow(box, 'Go2-7')); push('r7', { gait: AVAIL });
    shift(3);
    expect(sent()).toHaveLength(0);
    const why: (string | null)[] = [];
    act(() => rt.gait('r7', 'start', (bad) => why.push(bad)));
    expect(sent()).toHaveLength(0);
    expect(why).toHaveLength(1); expect(why[0]).toBeTruthy();
  });

  it('STOP 은 언제나 먼저: 바꾸는 중에도 Space · STOP 단추가 정지를 보낸다', () => {
    gaitMode = 'ok'; readyPc();
    shift(3); expect(msg()).toContain('바꾸는 중');
    const stop = $('[data-sd-stop="panel"]') as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    key('keydown', 'Space'); key('keyup', 'Space');
    expect(w.of('stop').length).toBeGreaterThanOrEqual(1);
    expect(msg()).not.toContain('바꾸는 중');
  });
});

describe('걷기 모드 칸 (폰 조종)', () => {
  // W88: 「정책」 시트 입구는 시안 u1_2 에 없어 뺌 · 조종권을 쥐면 오른쪽 모드 단추(시안 .ring)가 같은 시트를 연다(열려 있으면 그대로)
  const pol = () => { const m = $('[data-a23="mode"]')!; if (m.getAttribute('aria-expanded') !== 'true') click(m); };
  it.each([['실기', {}, GAIT_WAIT_MS], ['데모', { sim: true, demo: true }, GAIT_WAIT_MS]])('폰 %s START 기다림 = 35 초', (_n, patch, wait) => {
    r7patch = patch; gaitMode = 'ok';
    try {
      mountPhone(); serve(FakeWS.last);
      click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
      push('r7', { gait: AVAIL });
      shift(3); click($('[data-u1-mode-ask] button.dpri')!);
      expect(sent().map((m) => m.gait)).toEqual(['start']);
      tick(wait - 100); pol(); expect(msg()).toContain('바꾸는 중');
      tick(200); expect(msg()).toContain('결과를 받지 못했습니다');
    } finally { r7patch = {}; }
  });
  it('폰 실기 모드 단추 title = 고른 정책 이름: 저수준 + AME-2 면 「저수준 (AME-2)」, START 면 「저수준 (START)」 (PC 로봇 탭 모드 칸과 같은 controlText)', () => {
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    push('r7', { control: 'LOWLEVEL', gait: { gait: 'ame2', available: ['classic', 'sport', 'start', 'ame2'] } } as Partial<ScreenState>);
    expect($('[data-a23="mode"]')!.getAttribute('title')).toBe('저수준 (AME-2)');
    push('r7', { control: 'LOWLEVEL', gait: { gait: 'start', available: ['classic', 'sport', 'start', 'ame2'] } } as Partial<ScreenState>);
    expect($('[data-a23="mode"]')!.getAttribute('title')).toBe('저수준 (START)');
  });
  it('폰 데모: 바꾼 뒤 손 뗌 줄 · 폰 실기는 없음', () => {
    for (const [patch, note] of [[{ sim: true, demo: true }, true], [{}, false]] as const) {
      r7patch = patch; gaitMode = 'ok';
      try {
        mountPhone(); serve(FakeWS.last);
        click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
        push('r7', { gait: AVAIL });
        shift(3); click($('[data-u1-mode-ask] button.dpri')!);
        result(String(sent().slice(-1)[0].id), 'start', 'SUCCEEDED', 'OK');
        pol();
        expect(msg().includes(GAIT_RELEASE_NOTE)).toBe(note);
      } finally { r7patch = {}; act(() => root?.unmount()); root = null; box.remove(); }
    }
  });
  it('정책 시트에 넷 · Shift+1~4 로 보냄 · 입력칸 초점이면 무시', () => {
    gaitMode = 'ok'; mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    push('r7', { gait: AVAIL });
    pol();
    expect(GAITS.map((x) => !!gb(x.g))).toEqual([true, true, true, true]);
    const inp = document.createElement('input'); box.append(inp); inp.focus();
    shift(3, inp); expect(sent()).toHaveLength(0);   // START 는 쓸 수 있는 모드 · 막힌 까닭은 초점뿐
    inp.remove();
    shift(3);   // PC 로봇 탭(99a0c9c2)과 같은 규칙: Shift+N 도 그 모드를 고른 확인 창부터(시안 u1_14) · 창 없이 보내지 않음
    expect(sent()).toHaveLength(0);
    expect($('[data-u1-mode-ask] .h')!.textContent).toBe('START Mode 로 바꿀까요?');
    click($('[data-u1-mode-ask] button.dpri')!);
    expect(sent().map((m) => m.gait)).toEqual(['start']);
    pol();
    expect(msg()).toContain('바꾸는 중');
  });
  it('R-41 영어 화면: 조종권 없을 때 u1_14 확인 창 끝 줄도 영어(한글 0)', () => {
    gaitMode = 'ok'; mountPhone(); serve(FakeWS.last);
    push('r7', { gait: AVAIL });
    try {
      act(() => setLang('en'));
      shift(3);
      applyLang(document.body, 'en');
      const t = $('[data-u1-mode-ask] [data-u1-mode-lease]')!.textContent!;
      expect(t.trim()).toBe('Take control first, then change it.');
      expect(sent()).toHaveLength(0);
    } finally { act(() => setLang('ko')); applyLang(document.body, 'ko'); }
  });
  it('Shift+N: 조종권이 없으면 시안 u1_14 확인 창(mai 17:22 결정 3 · 보냄 0) · 그 모드를 못 쓰면 창 없이 원래 길이 까닭(보냄 0)', () => {
    gaitMode = 'ok'; mountPhone(); serve(FakeWS.last);
    push('r7', { gait: AVAIL });
    shift(3);
    expect($('[data-u1-mode-ask] [data-u1-mode-lease]')).not.toBeNull(); expect(sent()).toHaveLength(0);
    click(document.querySelector('[data-u1-mode-ask] [data-u1-mode-cancel]')!);   // W115: 창 안 모드 넷도 dsec 단추
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    push('r7', { gait: AVAIL });
    shift(2);   // sport 는 AVAIL 에 없음
    expect($('[data-u1-mode-ask]')).toBeNull(); expect(sent()).toHaveLength(0);
  });
  it('시안 u1_14: 시트에서 모드를 누르면 확인 창 「START Mode 로 바꿀까요?」 · 취소 = 보냄 0 · 바꾸기 = 한 번 (PC 로봇 탭 u4_7 과 같은 길)', () => {
    gaitMode = 'ok'; mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    push('r7', { gait: AVAIL });
    pol();
    click(gb('start'));
    const ask = () => $('[data-u1-mode-ask]');
    expect(ask()!.querySelector('.h')!.textContent).toBe('START Mode 로 바꿀까요?');
    expect(ask()!.querySelector('.s')!.textContent).toBe('지금 Classic Mode · 평지 기본. 바꾸는 동안 약 1 초 조종할 수 없습니다. 로봇이 멈춘 상태에서만 바뀝니다.');
    expect(sent()).toHaveLength(0);
    click(ask()!.querySelector('[data-u1-mode-cancel]')!);
    expect(ask()).toBeNull(); expect(sent()).toHaveLength(0);
    pol(); click(gb('start'));
    click(ask()!.querySelector('button.dpri')!);
    expect(ask()).toBeNull();
    expect(sent().map((m) => m.gait)).toEqual(['start']);
  });
  it('시안 u1_14: 확인 창이 떠 있는 동안 정지(stop_gen 바뀜)되면 창을 닫고 보내지 않음', () => {
    gaitMode = 'ok'; mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    push('r7', { gait: AVAIL });
    pol(); click(gb('start'));
    expect($('[data-u1-mode-ask]')).not.toBeNull();
    push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1 });
    expect($('[data-u1-mode-ask]')).toBeNull();
    expect(sent()).toHaveLength(0);
  });
  it('키 반복(e.repeat) Shift+3 은 보내지 않음 · 새로 누르면 보냄 (reviewer G2)', () => {
    gaitMode = 'ok'; mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    push('r7', { gait: AVAIL });
    pol();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', shiftKey: true, repeat: true, bubbles: true, cancelable: true })); });
    expect(sent()).toHaveLength(0);
    shift(3);
    expect($('[data-u1-mode-ask]')).not.toBeNull();
    click($('[data-u1-mode-ask] button.dpri')!);
    expect(sent().map((m) => m.gait)).toEqual(['start']);
  });
});

describe('시뮬 AME-2 바꾸는 중 단계 글 (app-lx 19:15 · c4ce1c1f)', () => {
  it('GAIT_LOADING · GAIT_WAITING_POSTURE 는 사람 말 · 영어 사전에 있음', async () => {
    const { en } = await import('../lang');
    for (const k of ['정책 불러오는 중', '자세 잡기를 기다리는 중', '30 초 안에 바뀌지 않아 이전 모드로 걷습니다.']) expect(en(k), k).toBeTruthy();
    expect(gaitWhy('GAIT_TIMEOUT')).toBe('30 초 안에 바뀌지 않아 이전 모드로 걷습니다.');
    expect(gaitWhy('GAIT_TIMEOUT', true)).toBe('20 초 안에 바뀌지 않아 이전 모드로 걷습니다.');   // 실기 마감 20 초(조정 15:51)
    for (const k of ['20 초 안에 바뀌지 않아 이전 모드로 걷습니다.', '실행기에 AME-2 를 보냄', '실행기에 보냄']) expect(en(k), k).toBeTruthy();
  });
});


// 팀장 12/03 04:23: 실기 스피커와 같은 글 · 같은 때를 섬 한 줄로(실기 = 데모 = 시뮬, 소리는 실기만)
describe('상태 바뀜 섬 한 줄 (statecue · 걸음 모드)', () => {
  it.each([['실기', {}], ['시뮬', { sim: true }], ['데모', { sim: true, demo: true }]] as const)('%s 걸음: 처음 모드는 말 없음 · 잇따라 바꾸면 머문 모드 하나만', (_n, patch) => {
   r7patch = patch; gaitMode = 'ok';
   try {
    readyPc();
    expect(cue()).toBe('');
    push('r7', { gait: { gait: 'start', available: ['classic', 'start'] } }); tick(500);
    push('r7', { gait: null as never }); tick(500);
    push('r7', { gait: { gait: 'ame2', available: ['classic', 'start', 'ame2'] } as never }); tick(GAIT_SETTLE_MS - 100);
    expect(cue()).toBe(''); tick(200); expect(cue()).toBe(GAIT_READY.ame2);
   } finally { r7patch = {}; }
  });
});

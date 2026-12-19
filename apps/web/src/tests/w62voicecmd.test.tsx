// W62 로봇 마이크 몸 명령 (contracts ScreenVoiceCommand · apps/server VOICE-ONB-WEB-NOTE · lead 13:39 확인 창 없이 바로).
// 서버가 조종권 쥔 화면 연결에 { t: 'voice_command', robot, lease_id, result } 를 보내면 화면은 앱 마이크(A6)와 같은 applyVoice 길로 실행한다.
// 가짜 WebSocket · 가짜 시계만 (실기 · 8830 서버 0).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState, ScreenVoiceCommand, VoiceResult } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { fleetRow } from './fleetRow';
import { FakeWS, fail, lease, state, type Msg } from './fakeWs';
import { simTune } from '../phone';
import { ServerDrive, TABLE } from '../serverdrive';
import { api } from '../api';
import { robotHeard, voiceAxes, VOICE_NOT_READY, VOICE_REAL_S } from '../voice';
import { rt } from '../rt';
import { EN_RULES } from '../lang.en';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let r7: Record<string, unknown> = { sim: true, demo: true };
let settingsMock: { mockRestore: () => void };
const LATCHED_WHY = '정지 잠금 중에는 자세를 바꿀 수 없습니다.';

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (k: (o: object) => void) => { k(ORG); } }) as never);
  const base = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (String(url).endsWith('/auth/session')) return new Response(JSON.stringify({ client: 'web', csrf_token: 'c', features: { voice: true } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return base ? base(url, init) : new Response('{}', { status: 404 });
  });
  await api.session();
});
afterEach(() => {
  r7 = { sim: true, demo: true };
  act(() => root?.unmount()); settingsMock.mockRestore(); vi.restoreAllMocks(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
});

function mountPc() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, approvalUntil: new Date(Date.now() + 30 * 60_000).toISOString(), ...r7 } : r));
  const u = USERS.find((x) => x.id === 'u-park')!, side = ON.find((x) => x.id === 'r7')!, real = !r7.sim;
  act(() => { root = createRoot(box); root.render(<><App user={u} robots={ON.map((x) => ({ ...x, serverDrive: real && x.id === 'r7' }))} />{!real && <ServerDrive c={{ user: u }} r={side} />}</>); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 팀장 12/06 19:38 「조종 시작」 한 번: 받은 뒤 정지 확인이면 바로 풀려 섬 「조종 시작」 이 없을 수 있음. 있으면 누름 */
const unlockIf = () => { const b = box.querySelector<HTMLElement>('[data-u4-drive-unlock]'); if (b) click(b); };
/** 팀장 12/06 19:38 「조종 시작」 한 번: 풀기 확인 창은 없어짐. 다른 확인 창(일어서기 · 재개)이 열려 있으면 누름 */
const goIf = () => { const b = $('[data-u4-restart-go]'); if (b) click(b); };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true })); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; act(() => { w.recv(st[r]); }); };

/** 12/07 Codex 막음 2: 폰 「조종 시작」 은 정지 확인(stop_applied true · 출력 · 속도 0) 뒤에만 풂 → 누르기 전 이 고정 상태에 정지 적용 보고를 넣는다 */
const confirmStop = () => { Object.keys(st).forEach((id) => { if (st[id]?.latched === true) push(id, { stop_applied: true } as Partial<ScreenState>); }); };
function serve(sock: FakeWS) {
  w = sock; st = {};
  w.auto = (m: Msg) => {
    const r = m.robot as string;
    if (m.t === 'posture' && st[r]?.latched) { w.recv({ t: 'reply', id: m.id, ...fail('STOP_LATCHED', LATCHED_WHY) }); return; }
    w.recv({ t: 'reply', id: m.id, ok: true });
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') { st[r] = { ...st[r], latched: false }; w.recv(st[r]); }
    if (m.t === 'stop' && st[r]) { st[r] = { ...st[r], latched: true, stop_gen: st[r].stop_gen! + 1 }; w.recv(st[r]); }
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); }); push('r7');
}
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
function readyPc() {
  mountPc(); serve(rtSock());
  click(fleetRow(box, 'Go2-7'));
  click(btn('조종 시작')); click(btn('② 잠금 해제')); tick(100);
  expect($('[data-server-drive]')!.textContent).toContain('움직일 수 있음');
}
function readyReal() {
  r7 = {};
  mountPc(); serve(rtSock());
  push('r7', { stop_applied: true } as Partial<ScreenState>);
  click(fleetRow(box, 'Go2-7'));
  click($('[data-u4-drive="take"]')!); tick(100);   // 12/07: 받기 + 정지 확인 뒤 풀기 한 번
  key('keydown', 'ArrowUp'); tick(100); expect(lastCmd()).toEqual(TABLE.up); key('keyup', 'ArrowUp'); tick(100); expect(lastCmd()).toEqual([0, 0, 0]);
}
const line = () => $('[data-u4-why]')?.textContent ?? '';
const lastCmd = () => w.of('cmd').slice(-1)[0]?.axes as number[] | undefined;
const res = (v: Partial<VoiceResult>): VoiceResult => ({ transcript: '', command: null, stop_delivered: null, drive: null, run_op: null, posture: null, ...v });
const FWD = res({ transcript: '앞으로 가', command: 'forward', drive: { axes: [0.5, 0, 0], duration_s: 2 } });
/** 서버가 조종권 쥔 화면에 보내는 것 · lease 없으면 지금 쥔 lease */
const hear = (result: VoiceResult, lease_id = rt.get('r7').lease!) => { const m: ScreenVoiceCommand = { t: 'voice_command', robot: 'r7', lease_id, result }; act(() => { w.recv(m); }); };
const noDialog = () => expect(box.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')).toBeNull();

describe('W62 로봇 마이크 몸 명령 · 실기 로봇 탭', () => {
  it('지금 쥔 lease 와 같으면 바로 실행: 키와 같은 표 값으로 2 초 · 그 뒤 0 · 「로봇이 들은 말」 한 줄 · 확인 창 없음', () => {
    readyReal();
    hear(FWD);
    noDialog();
    expect(line()).toBe(`${robotHeard('앞으로 가')} · 앞으로 ${VOICE_REAL_S} 초`);
    tick(200); expect(lastCmd()).toEqual(TABLE.up);
    tick(VOICE_REAL_S * 1000 - 300); expect(lastCmd()).toEqual(TABLE.up);
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]); expect(voiceAxes('r7')).toBeNull();
    tick(1000); expect(line()).toBe('');   // 잠깐 보이는 줄(2.6 초)
  });

  it('다른 lease_id 는 버림: 움직임 0 · 글 0', () => {
    readyReal();
    const n0 = w.of('cmd').length;
    hear(FWD, 'L-other');
    expect(voiceAxes('r7')).toBeNull(); expect(line()).toBe('');
    tick(500); expect(w.of('cmd').slice(n0).every((m) => (m.axes as number[]).every((x) => x === 0))).toBe(true);
  });

  it('이동 중 STOP(Space) = 남은 이동 버림 · STOP 보냄 · 0', () => {
    readyReal();
    hear(FWD); tick(200); expect(lastCmd()).toEqual(TABLE.up);
    const s0 = w.of('stop').length;
    key('keydown', 'Space'); key('keyup', 'Space');
    expect(w.of('stop').length).toBe(s0 + 1);
    expect(voiceAxes('r7')).toBeNull();
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('이동 중 손 입력(키) = 남은 이동 버림 · 새 말 = 앞 말 버림', () => {
    readyReal();
    hear(FWD); tick(200); expect(lastCmd()).toEqual(TABLE.up);
    key('keydown', 'ArrowLeft'); tick(100); key('keyup', 'ArrowLeft'); tick(100);
    expect(voiceAxes('r7')).toBeNull(); expect(lastCmd()).toEqual([0, 0, 0]);
    hear(FWD); tick(200); expect(lastCmd()).toEqual(TABLE.up);
    hear(res({ transcript: '오른쪽으로 돌아', command: 'turn_right', drive: { axes: [0, 0, -0.8], duration_s: 2 } }));
    tick(200); expect(lastCmd()).toEqual(TABLE.rotr);
  });

  it('자세 = 기존 rt.posture(stand_down · stand_up) · 임무 = 기존 rt.run(resume · return)', () => {
    readyReal();
    const pose = vi.spyOn(rt, 'posture'), run = vi.spyOn(rt, 'run');
    hear(res({ transcript: '엎드려', command: 'lie_down', posture: 'stand_down' }));
    expect(pose).toHaveBeenLastCalledWith('r7', 'stand_down', expect.any(Function));
    expect(w.of('posture').slice(-1)[0]).toMatchObject({ action: 'stand_down', robot: 'r7' });
    expect(line()).toBe(`${robotHeard('엎드려')} · 엎드리기를 보냈습니다`);
    hear(res({ transcript: '일어나', command: 'stand', posture: 'stand_up' }));
    expect(pose).toHaveBeenLastCalledWith('r7', 'stand_up', expect.any(Function));
    push('r7', { run: { run_id: 'run-1', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as never);
    hear(res({ transcript: '복귀해', command: 'return', run_op: 'return' }));
    expect(run).toHaveBeenLastCalledWith('r7', 'return', { run_id: 'run-1' });
    expect(w.of('run.control').slice(-1)[0]).toMatchObject({ op: 'return', run_id: 'run-1', robot: 'r7' });
    hear(res({ transcript: '재개', command: 'resume', run_op: 'resume' }));
    expect(run).toHaveBeenLastCalledWith('r7', 'resume', { run_id: 'run-1' });
    noDialog();
  });

  it('정지 잠김: 이동은 싣지 않고 앱 마이크와 같은 글 · 자세는 단추와 같은 rt.posture 거절 글 그대로', () => {
    readyReal();
    key('keydown', 'Space'); key('keyup', 'Space'); tick(100);
    expect(rt.get('r7').state?.latched).toBe(true);
    hear(FWD);
    expect(line()).toBe(`${robotHeard('앞으로 가')} · 앞으로: ${VOICE_NOT_READY}`);
    tick(300); expect(w.of('cmd').slice(-4).every((m) => (m.axes as number[]).every((x) => x === 0))).toBe(true);
    let button: string | null = null;
    rt.posture('r7', 'stand_up', (why) => { button = why; });   // 단추가 부르는 길 그대로
    expect(button).toBeTruthy();
    hear(res({ transcript: '일어나', command: 'stand', posture: 'stand_up' }));
    expect(line()).toBe(`${robotHeard('일어나')} · 일어서기: ${button}`);
    noDialog();
  });

  it('조종권이 없으면(반납 뒤) 같은 lease 값이 와도 버림', () => {
    readyReal();
    const old = rt.get('r7').lease!;
    act(() => { w.recv(lease('r7', null)); });
    expect(rt.get('r7').lease).toBeNull();
    const p0 = w.of('posture').length, a0 = w.of('action').length;
    hear(res({ transcript: '앉아', command: 'sit', posture: 'stand_down' }), old);
    expect(w.of('posture').length).toBe(p0); expect(w.of('action').length).toBe(a0); expect(line()).toBe('');
  });
});

describe('W62 로봇 마이크 몸 명령 · 시뮬 · 데모 조종 틱', () => {
  it('서버 축을 duration_s 동안 같은 cmd 틱으로 · 그 뒤 0', () => {
    readyPc();
    hear(FWD);
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    tick(1000); expect(lastCmd()).toEqual([0.5, 0, 0]);
    tick(1000); expect(lastCmd()).toEqual([0, 0, 0]);
    noDialog();
  });
});

describe('W62 로봇 마이크 몸 명령 · 폰 조종 화면', () => {
  it('폰 실기도 같은 길: 표 값 2 초 · 그 뒤 0 · 한 줄 · 다른 lease 는 버림', () => {
    r7 = {};
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/drive/r7';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((x) => x.id === 'u-park')!} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true, ...(r.id === 'r7' ? r7 : {}) })) as never} />); });
    serve(FakeWS.last);
    click(btn('조종')); (confirmStop(), click(btn('조종 시작'))); tick(100);
    hear(FWD, 'L-other'); tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
    hear(FWD);
    noDialog();
    expect($('[data-act-msg]')!.textContent).toContain(`${robotHeard('앞으로 가')} · 앞으로 ${VOICE_REAL_S} 초`);
    tick(200); expect(lastCmd()).toEqual(TABLE.up);
    tick(VOICE_REAL_S * 1000); expect(lastCmd()).toEqual([0, 0, 0]);
  });
});

describe('W62 영어 글', () => {
  const en = (t: string) => { for (const [re, f] of EN_RULES) { const g = re.exec(t); if (g) return f(g); } return t; };
  it('「로봇이 들은 말」 · 말 이름 「N 초」 · 「…을 보냈습니다」', () => {
    expect(en(`${robotHeard('앞으로 가')} · 앞으로 2 초`)).toBe('Robot heard: “앞으로 가” · Forward 2 s');
    expect(en(`${robotHeard('엎드려')} · 엎드리기를 보냈습니다`)).toBe('Robot heard: “엎드려” · Sent lie down');
  });
});

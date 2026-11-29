// 말하기 (A6 · 계약 VoiceResult · POST /robots/{id}/voice). 가짜 MediaRecorder · fetch · WebSocket.
// 정지 = 서버가 이미 걸었고 화면도 rt.stop · 이동 = 기존 cmd 틱이 duration_s 동안 그 축 뒤 0 (STOP · 새 말 · 손 입력이면 버림)
// 임무 재개 · 복귀 = run.control · 앉기 · 일어서기 = posture · 모르는 말 = 들린 글 · 오류는 쉬운 말 한 줄
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState, VoiceResult } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { fleetRow } from './fleetRow';
import { FakeWS, lease, state, type Msg } from './fakeWs';
import { simTune } from '../phone';
import { ServerDrive } from '../serverdrive';
import { api } from '../api';
import { applyVoice, heard, voiceAxes, VOICE_WHY } from '../voice';
import { ACT_NEED_LEASE } from '../robotact';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, approvalUntil: new Date(Date.now() + 30 * 60_000).toISOString() } : r));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };

class FakeRec {
  static made = 0;
  state: 'inactive' | 'recording' = 'inactive'; mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null;
  constructor() { FakeRec.made++; }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['opus'], { type: 'audio/webm' }) }); this.onstop?.(); }
}
type Reply = { status: number; body: unknown };
let reply: Reply, posts: { url: string; type: string | null; size: number }[] = [];
const ok = (v: Partial<VoiceResult>): Reply => ({ status: 200, body: { transcript: '', command: null, stop_delivered: null, drive: null, run_op: null, posture: null, ...v } });
const bad = (status: number, code: string): Reply => ({ status, body: { error: { code, message: `서버 글 ${code}` } } });

let settingsMock: { mockRestore: () => void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (k: (o: object) => void) => { k(ORG); } }) as never);
  FakeRec.made = 0; posts = [];
  vi.stubGlobal('MediaRecorder', FakeRec);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
  const base = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (String(url).endsWith('/voice')) {
      const b = init.body as Blob;
      posts.push({ url: String(url), type: (init.headers as Record<string, string>)['Content-Type'] ?? null, size: b.size });
      return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
    }
    return base ? base(url, init) : new Response('{}', { status: 404 });
  });
});
afterEach(() => {
  act(() => root?.unmount()); settingsMock.mockRestore(); vi.restoreAllMocks(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
});

function mountPc() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  const u = USERS.find((x) => x.id === 'u-park')!, side = ON.find((x) => x.id === 'r7')!;
  act(() => { root = createRoot(box); root.render(<><App user={u} robots={ON.map((x) => ({ ...x, serverDrive: false }))} />{<ServerDrive c={{ user: u }} r={side} />}</>); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true })); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; act(() => { w.recv(st[r]); }); };
function serve(sock: FakeWS) {
  w = sock; st = {};
  w.auto = (m: Msg) => {
    const r = m.robot as string;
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
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const talkBtn = () => $('[data-a23="talk"]')!;
/** 누르고(듣기) 떼면(보냄) 서버 답 r */
async function speak(r: Reply) {
  reply = r;
  await act(async () => { talkBtn().dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); });
  await flush();
  expect(talkBtn().getAttribute('data-voice')).toBe('listen');
  await act(async () => { talkBtn().dispatchEvent(new Event('pointerup', { bubbles: true })); });
  await flush();
}
const line = () => $('[data-u4-why]')?.textContent ?? '';
const lastCmd = () => w.of('cmd').slice(-1)[0]?.axes as number[] | undefined;
const FWD = { transcript: '전진.', command: 'forward' as const, drive: { axes: [0.5, 0, 0], duration_s: 2 } };

function mountPhone() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((x) => x.id === 'u-park')!} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true })) as Robot[]} />); });
}

describe('말하기 (A6 · 폰 조종 화면)', () => {
  it('같은 길: 들린 이동은 폰 cmd 틱이 그 시간 동안 싣고 뒤 0 · 손잡이 · 키가 오면 버림 · 정지는 rt.stop', async () => {
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('다시 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    expect(talkBtn()).not.toBeNull();
    await speak(ok(FWD));
    expect($('[data-act-msg]')!.textContent).toContain(`${heard('전진.')} · 앞으로 2 초`);
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    tick(2000); expect(lastCmd()).toEqual([0, 0, 0]);
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    key('keydown', 'ArrowLeft'); tick(100); key('keyup', 'ArrowLeft'); tick(100);
    expect(voiceAxes('r7')).toBeNull(); expect(lastCmd()).toEqual([0, 0, 0]);
    const n0 = w.of('stop').length;
    await speak(ok({ transcript: '멈춰', command: 'stop', stop_delivered: true }));
    expect(w.of('stop').length).toBe(n0 + 1);
  });
});

describe('말하기 (A6 · 폰 상한)', () => {
  it('폰도 들린 이동 축을 손 입력과 같은 허용 표로 검사 · 밖이면 0', async () => {
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('다시 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    await speak(ok({ ...FWD, drive: { axes: [9, 0, 0], duration_s: 2 } }));
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });
});

describe('말하기 (A6 · 로봇 탭)', () => {
  it('누르는 동안 듣고 떼면 녹음 조각을 POST /robots/r7/voice 로 (형식 그대로) · 모르는 말은 「들린 말」', async () => {
    readyPc();
    expect(talkBtn().getAttribute('data-voice')).toBe('idle');
    await speak(ok({ transcript: '안녕하세요' }));
    expect(FakeRec.made).toBe(1);
    expect(posts).toEqual([{ url: '/api/v1/robots/r7/voice', type: 'audio/webm', size: 4 }]);
    expect(line()).toBe('들린 말: 「안녕하세요」');
    expect(talkBtn().getAttribute('data-voice')).toBe('idle');
  });

  it('듣는 중 · 보내는 중에도 기존 20 Hz cmd 0 흐름은 끊기지 않음(에이전트 deadman · 다음 이동이 「손을 한 번 뗀 뒤」 로 0 이 되지 않게 · threadfin 6e6b5fdc)', async () => {
    readyPc();
    let resolve!: (r: Response) => void;
    vi.stubGlobal('fetch', (url: string) => (String(url).endsWith('/voice') ? new Promise<Response>((k) => { resolve = k; }) : Promise.resolve(new Response('{}', { status: 404 }))));
    await act(async () => { talkBtn().dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); });
    await flush();
    let n = w.of('cmd').length; tick(500);
    expect(w.of('cmd').length - n).toBeGreaterThanOrEqual(9); expect(lastCmd()).toEqual([0, 0, 0]);   // 듣는 중
    await act(async () => { talkBtn().dispatchEvent(new Event('pointerup', { bubbles: true })); });
    await flush();
    expect(talkBtn().getAttribute('data-voice')).toBe('send');
    n = w.of('cmd').length; tick(500);
    expect(w.of('cmd').length - n).toBeGreaterThanOrEqual(9); expect(lastCmd()).toEqual([0, 0, 0]);   // 보내는 중(답 대기)
    await act(async () => { resolve(new Response(JSON.stringify(ok(FWD).body), { status: 200, headers: { 'Content-Type': 'application/json' } })); });
    await flush();
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);   // 흐름이 이어져 있어 다음 이동이 바로 실림
  });

  it('정지: 서버가 이미 걸었고 화면도 기존 STOP 길(rt.stop)로 한 번 더', async () => {
    readyPc();
    const n0 = w.of('stop').length;
    await speak(ok({ transcript: '정지', command: 'stop', stop_delivered: true }));
    expect(w.of('stop').length).toBe(n0 + 1);
    expect(line()).toBe(`${heard('정지')} · 정지를 걸었습니다`);
  });

  it('이동: 기존 cmd 틱이 duration_s 동안 그 축 · 그 뒤 0', async () => {
    readyPc();
    await speak(ok(FWD));
    expect(line()).toBe(`${heard('전진.')} · 앞으로 2 초`);
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    tick(1000); expect(lastCmd()).toEqual([0.5, 0, 0]);
    tick(1000); expect(lastCmd()).toEqual([0, 0, 0]);
    expect(voiceAxes('r7')).toBeNull();
  });

  it('이동 축도 손 입력과 같은 상한 검사(allowedAxes) · 밖이면 0', async () => {
    readyPc();
    await speak(ok({ ...FWD, drive: { axes: [9, 0, 0], duration_s: 2 } }));
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('잠긴 동안(정지 뒤) 들린 이동은 싣지 않음', async () => {
    readyPc();
    key('keydown', 'Space'); key('keyup', 'Space'); tick(100);
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('엎드린 동안(조종 준비 안 됨 · 잠금은 풀림) 들린 이동은 싣지 않음 · 서면 다음 말부터', async () => {
    readyPc();
    push('r7', { posture: { state: 'LYING', mode: null } } as never); tick(100);
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('이동 중 STOP 이 오면 버림 (잠금이 풀려도 다시 가지 않음)', async () => {
    readyPc();
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    key('keydown', 'Space'); key('keyup', 'Space');
    expect(voiceAxes('r7')).toBeNull();
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('이동 중 손 입력(키)이 오면 버림 · 새로 말하기를 누르면 버림', async () => {
    readyPc();
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    key('keydown', 'ArrowLeft'); tick(100); key('keyup', 'ArrowLeft'); tick(100);
    expect(voiceAxes('r7')).toBeNull(); expect(lastCmd()).toEqual([0, 0, 0]);
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    await act(async () => { talkBtn().dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })); });
    await flush();
    expect(voiceAxes('r7')).toBeNull();
    tick(100); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('임무 복귀 · 재개 = run.control (지금 임무 run_id) · 임무가 없으면 보내지 않고 까닭', async () => {
    readyPc();
    await speak(ok({ transcript: '복귀', command: 'return', run_op: 'return' }));
    expect(w.of('run.control')).toHaveLength(0);
    expect(line()).toBe(`${heard('복귀')} · 복귀: 진행 중인 임무가 없습니다`);
    push('r7', { run: { run_id: 'run-1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as never);
    await speak(ok({ transcript: '복귀', command: 'return', run_op: 'return' }));
    expect(w.of('run.control').slice(-1)[0]).toMatchObject({ op: 'return', run_id: 'run-1', robot: 'r7' });
    await speak(ok({ transcript: '재개', command: 'resume', run_op: 'resume' }));
    expect(w.of('run.control').slice(-1)[0]).toMatchObject({ op: 'resume', run_id: 'run-1' });
  });

  it('앉기 · 일어서기 = posture', async () => {
    readyPc();
    await speak(ok({ transcript: '앉아', command: 'sit', posture: 'stand_down' }));
    expect(w.of('posture').slice(-1)[0]).toMatchObject({ action: 'stand_down', robot: 'r7' });
    expect(line()).toBe(`${heard('앉아')} · 앉기을 보냈습니다`);
  });

  it.each([
    [bad(415, 'UNSUPPORTED_MEDIA_TYPE'), VOICE_WHY[415]],
    [bad(413, 'PAYLOAD_TOO_LARGE'), VOICE_WHY[413]],
    [bad(400, 'VOICE_AUDIO_INVALID'), VOICE_WHY.VOICE_AUDIO_INVALID],
    [bad(503, 'VOICE_UNAVAILABLE'), VOICE_WHY.VOICE_UNAVAILABLE],
    [bad(503, 'VOICE_BUSY'), VOICE_WHY.VOICE_BUSY],
  ])('오류 %#: 쉬운 말 한 줄 · 아무것도 보내지 않음', async (r, want) => {
    readyPc();
    const n = w.sent.length;
    await speak(r);
    expect(line()).toBe(want);
    expect(w.sent.slice(n).filter((m) => m.t !== 'cmd' && m.t !== 'ping')).toEqual([]);
  });

  it('조종권 없이 들린 이동 · 자세 · 임무는 보내지 않고 기존 조종권 안내', () => {
    expect(applyVoice('nobody', { transcript: '전진', command: 'forward', stop_delivered: null, drive: { axes: [0.5, 0, 0], duration_s: 2 }, run_op: null, posture: null }))
      .toBe(`${heard('전진')} · 앞으로: ${ACT_NEED_LEASE}`);
    expect(voiceAxes('nobody')).toBeNull();
    expect(applyVoice('nobody', { transcript: '앉아', command: 'sit', stop_delivered: null, drive: null, run_op: null, posture: 'stand_down' }))
      .toBe(`${heard('앉아')} · 앉기: ${ACT_NEED_LEASE}`);
  });
});

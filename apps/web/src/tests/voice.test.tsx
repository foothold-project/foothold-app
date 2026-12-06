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
import { ServerDrive, TABLE } from '../serverdrive';
import { api, voiceFeature } from '../api';
import { applyVoice, heard, startVoiceDrive, voiceAxes, VOICE_MIN_MS, VOICE_NAME, VOICE_NO_SERVER, VOICE_REAL_NO, VOICE_REAL_S, VOICE_STALE, VOICE_WHY, VOICE_ROUTE_GONE, VOICE_NOT_READY } from '../voice';
import { shows } from '../screens/missionrun';
import { ACT_NEED_LEASE, writeRest } from '../robotact';
import { rt, VOICE_BACK, VOICE_TAKE } from '../rt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const on = () => ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, approvalUntil: new Date(Date.now() + 30 * 60_000).toISOString(), ...r7 } : r));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };

class FakeRec {
  static made = 0;
  /** late = 브라우저처럼 stop 뒤 onstop 을 나중에(held 를 불러야) */
  static late = false; static held: (() => void)[] = [];
  state: 'inactive' | 'recording' = 'inactive'; mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null;
  constructor() { FakeRec.made++; }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; const f = () => { this.ondataavailable?.({ data: new Blob(['opus'], { type: 'audio/webm' }) }); this.onstop?.(); }; if (FakeRec.late) FakeRec.held.push(f); else f(); }
}
type Reply = { status: number; body: unknown };
let voiceOn = true, feat = true, reply: Reply, posts: { url: string; type: string | null; size: number }[] = [];
const ok = (v: Partial<VoiceResult>): Reply => ({ status: 200, body: { transcript: '', command: null, stop_delivered: null, drive: null, run_op: null, posture: null, ...v } });
const bad = (status: number, code: string): Reply => ({ status, body: { error: { code, message: `서버 글 ${code}` } } });

let settingsMock: { mockRestore: () => void };
/** r7 의 종류: 기본 = 데모(시뮬 · 시간 이동 됨). 실기 시험은 {} */
let r7: Record<string, unknown> = { sim: true, demo: true };
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (k: (o: object) => void) => { k(ORG); } }) as never);
  FakeRec.made = 0; FakeRec.late = false; FakeRec.held = []; posts = [];
  vi.stubGlobal('MediaRecorder', FakeRec);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
  const base = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (String(url).endsWith('/auth/session')) return new Response(JSON.stringify({ client: 'web', csrf_token: 'c', ...(feat ? { features: { voice: voiceOn } } : {}) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (String(url).endsWith('/voice')) {
      const b = init.body as Blob;
      posts.push({ url: String(url), type: (init.headers as Record<string, string>)['Content-Type'] ?? null, size: b.size });
      return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
    }
    return base ? base(url, init) : new Response('{}', { status: 404 });
  });
  voiceOn = true; await api.session();
});
afterEach(() => {
  r7 = { sim: true, demo: true }; feat = true;
  act(() => root?.unmount()); settingsMock.mockRestore(); vi.restoreAllMocks(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
});

function mountPc() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  const ON = on(), u = USERS.find((x) => x.id === 'u-park')!, side = ON.find((x) => x.id === 'r7')!;
  // 실기(r7 = {}): 실제 앱처럼 로봇 탭 자신이 조종 조각(Driven · server_drive 허용)이라 말 관문도 그 조각 것. 시뮬 · 데모는 예전 그대로 옆 조각
  const real = !r7.sim;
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
/** 실기(r7 = {}): 실제 앱처럼 로봇 탭 자신이 조종 조각 · 「조종 시작」(data-u4-drive · 받기) → 잠김이면 「조종 시작」(풀기 · W95) → 확인 창 → 키로 움직일 수 있음 */
function readyReal() {
  mountPc(); serve(rtSock());
  push('r7', { stop_applied: true } as Partial<ScreenState>);   // 정지 확인 근거(robotu4drive 와 같음): 「다시 시작」 은 확인 뒤에만
  click(fleetRow(box, 'Go2-7'));
  click($('[data-u4-drive="take"]')!); tick(100);
  unlockIf(); goIf(); tick(100);
  key('keydown', 'ArrowUp'); tick(100); expect(lastCmd()).toEqual(TABLE.up); key('keyup', 'ArrowUp'); tick(100); expect(lastCmd()).toEqual([0, 0, 0]);
}
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const talkBtn = () => $('[data-a23="talk"]')!;
/** 한 번 눌러(듣기 켬) 다시 누르면(끔 · 보냄) 서버 답 r (팀장 12/03 14:34 8 · 옛 누르고 떼기) */
async function speak(r: Reply) {
  reply = r;
  await act(async () => { talkBtn().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
  await flush();
  expect(talkBtn().getAttribute('data-voice')).toBe('listen');
  tick(400);   // VOICE_MIN_MS 보다 길게 말함
  await act(async () => { talkBtn().dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await flush();
}
// W98 시안 u4_3: 알아들은 명령은 꼬리표 「「말」 알아들음」 + 말풍선으로 · 시험은 옛 한 줄 꼴로 되짚어 봄
const line = () => { const t = $('[data-u4-voice-tag]')?.textContent, b = $('[data-u4-voice-bub]')?.textContent; return t && b ? `들린 말: ${t.replace(/ 알아들음$/, '')} · ${b}` : $('[data-u4-why]')?.textContent ?? ''; };
const lastCmd = () => w.of('cmd').slice(-1)[0]?.axes as number[] | undefined;
const FWD = { transcript: '전진.', command: 'forward' as const, drive: { axes: [0.5, 0, 0], duration_s: 2 } };

function mountPhone() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((x) => x.id === 'u-park')!} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true, ...(r.id === 'r7' ? r7 : {}) })) as Robot[]} />); });
}

describe('말하기 (A6 · 폰 조종 화면)', () => {
  it('같은 길: 들린 이동은 폰 cmd 틱이 그 시간 동안 싣고 뒤 0 · 손잡이 · 키가 오면 버림 · 정지는 rt.stop', async () => {
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    expect(talkBtn()).not.toBeNull();
    expect($('[data-a24="wake"]')).toBeNull();   // 「헤이 <이름> 듣기」 알약은 화면에서 뺌(팀장 00:50)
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

describe('말하기 (A6 · 폰 준비)', () => {
  it('[MOB 6469fd58] 폰: 말 이동 중 걷기 모드 시트를 열면(입력 0) 말 이동도 버림 · 그 뒤 0', async () => {
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    click($('[data-a23="mode"]')!);
    expect(voiceAxes('r7')).toBeNull();
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });
  it('폰: 조종 준비 안 됨(연결 끊김)일 때 받은 이동은 받는 순간 버림 · 다시 준비돼도 그 말로 움직이지 않음 (Codex A6 2차 P2 · drive.tsx gate)', async () => {
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    push('r7', { connection: 'OFFLINE' } as never); tick(100);   // 폰 준비 = 잠금 칩 「조종 중」 (엎드림은 폰 준비를 바꾸지 않음)
    const n0 = w.of('cmd').length;
    await speak(ok(FWD));
    expect($('[data-act-msg]')!.textContent).toContain(`${heard('전진.')} · 앞으로: ${VOICE_NOT_READY}`);
    expect(voiceAxes('r7')).toBeNull();
    tick(300);
    push('r7', { connection: 'ONLINE' } as never);
    tick(500); expect(w.of('cmd').slice(n0).every((m) => (m.axes as number[]).every((x) => x === 0))).toBe(true);
  });
});

describe('말하기 (A6 · 폰 실기)', () => {
  it('폰 실기: 들린 앞으로 = 키와 같은 표 값 [1.5, 0, 0] 을 2 초 · 그 뒤 0 (서버 축 값 0.5 는 쓰지 않음 · mai 19:02)', async () => {
    r7 = {}; mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    await speak(ok(FWD));
    expect($('[data-act-msg]')!.textContent).toContain(`${heard('전진.')} · 앞으로 ${VOICE_REAL_S} 초`);
    tick(200); expect(lastCmd()).toEqual(TABLE.up);
    tick(VOICE_REAL_S * 1000); expect(lastCmd()).toEqual([0, 0, 0]); expect(voiceAxes('r7')).toBeNull();
  });
});

describe('말하기 (A6 · 폰 상한)', () => {
  it('폰도 들린 이동 축을 손 입력과 같은 허용 표로 검사 · 밖이면 0', async () => {
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    await speak(ok({ ...FWD, drive: { axes: [9, 0, 0], duration_s: 2 } }));
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });
});

describe('말하기 (A6 · 로봇 탭)', () => {
  it('덤 (서버 6d2a1eb51): 음성 자세 명령이 조종권을 잠깐 가져가면(cause voice_takeover) 「잠시 넘어갔습니다」 · 돌려받으면 「돌아왔습니다」', async () => {
    readyPc();
    const w = rtSock(), had = rt.get('r7').lease;
    expect(had).not.toBeNull();
    act(() => { w.recv({ ...lease('r7', null), cause: 'voice_takeover' } as never); });
    expect(rt.get('r7').lease).toBeNull(); expect(rt.get('r7').notice).toBe(VOICE_TAKE);
    act(() => { w.recv(lease('r7', PARK, 'L-back')); });
    expect(rt.get('r7').lease).toBe('L-back'); expect(rt.get('r7').notice).toBe(VOICE_BACK);
  });

  it('FIX-LIST 9 (R101): 「음성 명령 보기」 = 말하기 바로 다음(오른쪽) · 누르면 설정과 같은 음성 명령 창 · Esc 로 닫힘', async () => {
    readyPc();
    const help = $('[data-u4-voice-guide]')!;
    expect(help.textContent).toBe('음성 명령 보기');
    expect(talkBtn().nextElementSibling).toBe(help);
    click(help); await flush();
    const modal = $('[data-u9-voice-modal]')!;
    expect(modal.querySelector('[data-voice-guide]')).not.toBeNull();
    await act(async () => { modal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect($('[data-u9-voice-modal]')).toBeNull();
  });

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
    await act(async () => { talkBtn().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
    let n = w.of('cmd').length; tick(500);
    expect(w.of('cmd').length - n).toBeGreaterThanOrEqual(9); expect(lastCmd()).toEqual([0, 0, 0]);   // 듣는 중
    await act(async () => { talkBtn().dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    expect(talkBtn().getAttribute('data-voice')).toBe('send');
    n = w.of('cmd').length; tick(500);
    expect(w.of('cmd').length - n).toBeGreaterThanOrEqual(9); expect(lastCmd()).toEqual([0, 0, 0]);   // 보내는 중(답 대기)
    await act(async () => { resolve(new Response(JSON.stringify(ok(FWD).body), { status: 200, headers: { 'Content-Type': 'application/json' } })); });
    await flush();
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);   // 흐름이 이어져 있어 다음 이동이 바로 실림
  });

  /** 마이크 허락을 손으로 미룸: 부를 때마다 하나씩 쌓이고 grant(i) 로 허락 · 트랙 끈 횟수를 셈 */
  const slowMic = () => {
    const waits: { ok: (m: MediaStream) => void; stopped: number }[] = [];
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise<MediaStream>((ok) => {
      const w = { ok, stopped: 0 }; waits.push(w);
      w.ok = (m) => ok(m); (w as { stream?: MediaStream }).stream = { getTracks: () => [{ stop() { w.stopped++; } }] } as unknown as MediaStream;
    }) } });
    return { waits, grant: async (i: number) => { const w = waits[i] as unknown as { ok: (m: MediaStream) => void; stream: MediaStream }; await act(async () => { w.ok(w.stream); }); await flush(); } };
  };
  const pd = async () => { await act(async () => { talkBtn().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); await flush(); };
  const pu = async () => { await act(async () => { talkBtn().dispatchEvent(new MouseEvent('click', { bubbles: true })); }); await flush(); };

  it('마이크 허락 전에 떼면 그 누름은 끝: 허락이 와도 녹음 0 · 보냄 0 · 트랙 바로 끔 · idle (reviewer 17:48)', async () => {
    readyPc(); reply = ok(FWD);
    const m = slowMic();
    await pd(); expect(talkBtn().getAttribute('data-voice')).toBe('listen');
    await pu(); expect(talkBtn().getAttribute('data-voice')).toBe('idle');
    await m.grant(0);
    expect(FakeRec.made).toBe(0);
    expect(m.waits[0].stopped).toBe(1);
    tick(12_000); await flush();   // 옛 버그: 9.7 초 상한까지 녹음 뒤 POST
    expect(posts).toHaveLength(0);
    expect(talkBtn().getAttribute('data-voice')).toBe('idle');
    expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('누름 → 허락 → 떼면 보통대로 보냄', async () => {
    readyPc(); reply = ok({ transcript: '안녕' });
    const m = slowMic();
    await pd(); await m.grant(0);
    expect(FakeRec.made).toBe(1);
    tick(VOICE_MIN_MS + 100); await pu();
    expect(posts).toHaveLength(1);
    expect(line()).toBe('들린 말: 「안녕」');
  });

  it('첫 허락을 기다리는 사이 떼고 다시 누르면 둘째 누름만 녹음 · 첫 허락이 늦게 와도 섞이지 않음', async () => {
    readyPc(); reply = ok({ transcript: '둘째' });
    const m = slowMic();
    await pd(); await pu();
    await pd(); expect(m.waits).toHaveLength(2);
    await m.grant(0);   // 늦게 온 첫 허락
    expect(FakeRec.made).toBe(0); expect(m.waits[0].stopped).toBe(1);
    expect(talkBtn().getAttribute('data-voice')).toBe('listen');   // 둘째는 아직 듣는 중
    await m.grant(1);
    expect(FakeRec.made).toBe(1);
    tick(VOICE_MIN_MS + 100); await pu();
    expect(posts).toHaveLength(1); expect(m.waits[1].stopped).toBe(1);
    expect(line()).toBe('들린 말: 「둘째」');
  });

  it(`${VOICE_MIN_MS} ms 보다 짧은 녹음은 보내지 않고 idle`, async () => {
    readyPc(); reply = ok(FWD);
    await pd(); tick(VOICE_MIN_MS - 100); await pu();
    expect(FakeRec.made).toBe(1); expect(posts).toHaveLength(0);
    expect(talkBtn().getAttribute('data-voice')).toBe('idle');
  });

  // W100(팀장 11/30 18:59 「조종 전체 화면에서 말하기가 왜 빠졌나」): PC 로봇 탭은 서버 features.voice 가 없어도 단추를 두고(꺼진 꼴) 누르면 까닭 한 줄 · 녹음 · 전송 0
  it('PC: 서버가 features.voice 를 주지 않아도 말하기 단추는 남음(꺼진 꼴) · 누르면 「이 서버에는 음성 기능이 없습니다」 · 녹음 0 · 주면 켜짐', async () => {
    voiceOn = false; await act(async () => { await api.session(); });
    readyPc(); expect(talkBtn()).not.toBeNull(); expect(talkBtn().getAttribute('aria-disabled')).toBe('true'); expect($('[data-a24="wake"]')).toBeNull();
    await pd(); tick(VOICE_MIN_MS + 100); await pu();
    expect(FakeRec.made).toBe(0); expect(posts).toHaveLength(0); expect(line()).toBe(VOICE_NO_SERVER);
    voiceOn = true; await act(async () => { await api.session(); });
    expect(talkBtn().getAttribute('aria-disabled')).toBeNull();
    expect($('[data-a24="wake"]')).toBeNull();   // 알약은 화면에서 뺌(팀장 00:50)
    feat = false; await act(async () => { await api.session(); });   // 칸이 아예 없는 서버 = false
    expect(talkBtn().getAttribute('aria-disabled')).toBe('true');
  });

  it('로그인 답에는 기능 칸이 없어 로그인 뒤 GET /auth/session 의 features.voice 를 읽음 (계약 SessionFeatures · 25846c07)', async () => {
    voiceOn = false; await act(async () => { await api.session(); }); expect(voiceFeature.get()).toBe(false);
    voiceOn = true;
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (String(url).endsWith('/auth/login')
      ? new Response(JSON.stringify({ id: 'u', username: 'u', display_name: 'u', role: 'OPERATOR', locked: false, robot_ids: [], created_at: '2026-11-29T00:00:00Z', csrf_token: 'c' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      : base(url, init)));
    await act(async () => { await api.login('u', 'p'); }); await flush();
    expect(voiceFeature.get()).toBe(true);
  });

  it('폰도 features.voice 가 없으면 말하기 단추 없음', async () => {
    feat = false; await act(async () => { await api.session(); });
    mountPhone(); serve(FakeWS.last);
    click(btn('조종')); click(btn('조종 시작')); click(document.querySelector('[data-restart-ask] button.dpri')!); tick(100);
    expect($('[data-u1-talk]')).toBeNull();
    feat = true; await act(async () => { await api.session(); });
    expect($('[data-u1-talk]')).not.toBeNull();
  });

  it('말 이동 표: 서버 stop_gen 이 바뀌면 · 조종 입력 세대가 바뀌면 버림(단위)', () => {
    readyPc();
    startVoiceDrive('r7', [0.5, 0, 0], 5);
    expect(voiceAxes('r7')).toEqual([0.5, 0, 0]);
    push('r7', { stop_gen: (st.r7.stop_gen ?? 0) + 1 });
    expect(voiceAxes('r7')).toBeNull();
    startVoiceDrive('r7', [0.5, 0, 0], 5);
    expect(voiceAxes('r7', 7)).toEqual([0.5, 0, 0]); expect(voiceAxes('r7', 7)).toEqual([0.5, 0, 0]);
    expect(voiceAxes('r7', 8)).toBeNull();
  });

  it('PC 틱은 입력 세대를 넘김: 창이 숨으면(세대 +1) 말 이동 버림', async () => {
    readyPc();
    await speak(ok(FWD)); tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try { tick(100); expect(voiceAxes('r7')).toBeNull(); } finally { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); }
  });

  it('안전망: 길이 없는 404(서버 기본 「찾을 수 없습니다.」)면 「이 서버에는 음성 기능이 없습니다」 · 그 뒤 단추 숨김 (lead 17:51 (나))', async () => {
    readyPc();
    await speak({ status: 404, body: { error: { code: 'NOT_FOUND', message: VOICE_ROUTE_GONE, detail: {} } } });
    expect(line()).toBe(VOICE_NO_SERVER);
    expect(talkBtn().getAttribute('aria-disabled')).toBe('true');   // W100: 단추는 남고 꺼진 꼴
  });

  it('로봇을 못 찾은 404 는 그 로봇 일: 서버 글만 보이고 단추는 남음 (Codex A6 2차 P2)', async () => {
    readyPc();
    await speak({ status: 404, body: { error: { code: 'NOT_FOUND', message: '로봇을 찾을 수 없습니다.', detail: {} } } });
    expect(line()).toBe('로봇을 찾을 수 없습니다.');
    expect(talkBtn()).not.toBeNull(); expect(voiceFeature.get()).toBe(true);
  });

  it('W76 옛 서버: voice_command 가 끝내 오지 않아도 단추는 답을 받자마자 idle · 다시 누름 · 키 조종 · 정지 그대로', async () => {
    r7 = {}; readyReal();
    await speak(ok({ transcript: '안녕하세요' }));
    expect(talkBtn().getAttribute('data-voice')).toBe('idle'); expect(line()).toBe('들린 말: 「안녕하세요」');
    tick(10_000); await flush();   // 로봇 마이크 몸 명령(voice_command)이 오지 않는 서버
    expect(talkBtn().getAttribute('data-voice')).toBe('idle');
    await speak(ok({ transcript: '다시' }));
    expect(posts.length).toBe(2); expect(talkBtn().getAttribute('data-voice')).toBe('idle');
    key('keydown', 'ArrowUp'); tick(100); expect(lastCmd()).toEqual(TABLE.up); key('keyup', 'ArrowUp'); tick(100); expect(lastCmd()).toEqual([0, 0, 0]);
    const n = w.of('stop').length; key('keydown', 'Space'); key('keyup', 'Space'); tick(50);
    expect(w.of('stop').length).toBeGreaterThan(n);
  });

  it('답을 기다리는 사이 창 blur(입력 0) → 늦게 온 이동은 「그 사이 정지돼 버림」 · 이동 0 (Codex A6 2차 P1)', async () => {
    readyPc();
    let resolve!: (r: Response) => void;
    vi.stubGlobal('fetch', (url: string) => (String(url).endsWith('/voice') ? new Promise<Response>((k) => { resolve = k; }) : Promise.resolve(new Response('{}', { status: 404 }))));
    await pd(); tick(400); await pu();
    act(() => { window.dispatchEvent(new Event('blur')); });
    await act(async () => { resolve(new Response(JSON.stringify(ok(FWD).body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }); await flush();
    expect(line()).toBe(`${heard('전진.')} · 앞으로: ${VOICE_STALE}`);
    tick(300); expect(voiceAxes('r7')).toBeNull(); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('끝내는 중(onstop 이 늦게 옴)에는 두 번째 뗌(pointerleave 등)이 와도 바쁨 · 새 누름 막힘 · 끝나면 보냄 (Codex A6 2차 P2)', async () => {
    readyPc(); reply = ok({ transcript: '하나' }); FakeRec.late = true;
    await pd(); tick(VOICE_MIN_MS + 100); await pu();
    await pu();   // 떠남이 먼저 옴
    expect(talkBtn().getAttribute('data-voice')).toBe('listen');
    await pd(); expect(FakeRec.made).toBe(1);   // 새 누름은 막힘
    await act(async () => { FakeRec.held.shift()!(); }); await flush();
    expect(posts).toHaveLength(1); expect(line()).toBe('들린 말: 「하나」');
    expect(talkBtn().getAttribute('data-voice')).toBe('idle');
  });

  it('길이는 뗀 순간으로 잼: onstop 이 늦게 와도 짧게 누른 것은 보내지 않음 (Codex A6 2차 P2)', async () => {
    readyPc(); reply = ok(FWD); FakeRec.late = true;
    await pd(); tick(VOICE_MIN_MS - 100); await pu();
    tick(500);   // 바쁜 본 실행 줄: onstop 이 500 ms 늦음
    await act(async () => { FakeRec.held.shift()!(); }); await flush();
    expect(posts).toHaveLength(0); expect(talkBtn().getAttribute('data-voice')).toBe('idle');
  });

  it('실기: 들린 이동 = 키와 같은 고정 표 값만 2 초 · 그 뒤 0 · 보낸 0 아닌 축은 모두 표(서버 ALLOWED) 안 (mai 19:02)', async () => {
    r7 = {}; readyReal();
    const ALLOWED = Object.values(TABLE).map((x) => x.join(','));
    for (const [cmd, tok, axes] of [['forward', 'up', [0.5, 0, 0]], ['back', 'down', [-0.3, 0, 0]], ['left', 'left', [0, 0.4, 0]], ['right', 'right', [0, -0.4, 0]], ['turn_left', 'rotl', [0, 0, 0.8]], ['turn_right', 'rotr', [0, 0, -0.8]]] as const) {
      const n0 = w.of('cmd').length;
      await speak(ok({ transcript: cmd, command: cmd, drive: { axes: [...axes], duration_s: 3 } }));
      expect(line()).toBe(`${heard(cmd)} · ${VOICE_NAME[cmd]} ${VOICE_REAL_S} 초`);
      tick(200); expect(lastCmd()).toEqual(TABLE[tok]);
      tick(VOICE_REAL_S * 1000 - 300); expect(lastCmd()).toEqual(TABLE[tok]);   // 서버가 준 3 초가 아니라 2 초
      tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
      expect(w.of('cmd').slice(n0).every((m) => ALLOWED.includes((m.axes as number[]).join(',')))).toBe(true);
    }
  });

  it('실기 말 이동도 같은 조직 상한(permitted): 옆 상한 0 이면 「왼쪽으로」 는 0 만', async () => {
    settingsMock.mockRestore();
    settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (k: (o: object) => void) => { k({ ...ORG, real_max_vy: 0 }); } }) as never);
    r7 = {}; readyReal();
    await speak(ok({ transcript: '왼쪽', command: 'left', drive: { axes: [0, 0.4, 0], duration_s: 3 } }));
    tick(500); expect(w.of('cmd').slice(-4).every((m) => (m.axes as number[]).every((x) => x === 0))).toBe(true);
    await speak(ok(FWD)); tick(200); expect(lastCmd()).toEqual(TABLE.up);   // 앞은 상한 안
  });

  it('실기 뒤로 돌기는 표에 반 바퀴가 없어 움직이지 않음 · 까닭 한 줄', async () => {
    r7 = {}; readyReal();
    await speak(ok({ transcript: '뒤로 돌아', command: 'turn_around', drive: { axes: [0, 0, 1], duration_s: 3 } }));
    expect(line()).toBe(`${heard('뒤로 돌아')} · 뒤로 돌기: ${VOICE_REAL_NO}`);
    tick(300); expect(voiceAxes('r7')).toBeNull(); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it.each([
    ['Space', async () => { key('keydown', 'Space'); }],
    ['머리줄 정지', async () => { click($('[data-stop]')!); }],
    ['말 정지', async () => { await speak(ok({ transcript: '멈춰', command: 'stop', stop_delivered: true })); }],
    ['키 입력', async () => { key('keydown', 'ArrowLeft'); key('keyup', 'ArrowLeft'); }],
  ] as const)('실기 말 이동 중 %s → 바로 0 · 말 이동 버림', async (_n, cut) => {
    r7 = {}; readyReal();
    await speak(ok(FWD)); tick(200); expect(lastCmd()).toEqual(TABLE.up);
    await cut();
    expect(voiceAxes('r7')).toBeNull();
    expect(lastCmd()).toEqual([0, 0, 0]);   // 틱을 기다리지 않고
    tick(500); expect(w.of('cmd').slice(-5).every((m) => (m.axes as number[]).every((x) => x === 0))).toBe(true);
  });

  it('실기 조종권 없이: 말 정지는 그대로 STOP 길 · 이동은 보내지 않고 조종권 안내', () => {
    const stop = vi.spyOn(rt, 'stop').mockImplementation(() => true as never);
    vi.spyOn(rt, 'get').mockImplementation(() => ({ lease: null, state: null, stop: null }) as never);
    expect(applyVoice('r9', ok({ transcript: '멈춰', command: 'stop', stop_delivered: true }).body as VoiceResult, () => {}, true)).toContain('정지를 걸었습니다');
    expect(stop).toHaveBeenCalledWith('r9');
    expect(applyVoice('r9', ok(FWD).body as VoiceResult, () => {}, true)).toBe(`${heard('전진.')} · 앞으로: ${ACT_NEED_LEASE}`);
    expect(voiceAxes('r9')).toBeNull();
  });

  it('보낸 뒤 답이 오기 전에 STOP 이 나가면 정지 밖 명령은 「그 사이 정지돼 버림」 · 이동 0 (Codex A6 P1)', async () => {
    readyPc();
    let resolve!: (r: Response) => void;
    vi.stubGlobal('fetch', (url: string) => (String(url).endsWith('/voice') ? new Promise<Response>((k) => { resolve = k; }) : Promise.resolve(new Response('{}', { status: 404 }))));
    await pd(); tick(400); await pu();
    key('keydown', 'Space'); key('keyup', 'Space'); tick(100);
    await act(async () => { resolve(new Response(JSON.stringify(ok(FWD).body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }); await flush();
    expect(line()).toBe(`${heard('전진.')} · 앞으로: ${VOICE_STALE}`);
    expect(voiceAxes('r7')).toBeNull();
  });

  it('보낸 뒤 다른 임무로 바뀌면 복귀 · 재개를 보내지 않고 「그 사이 정지돼 버림」', async () => {
    readyPc(); push('r7', { run: { run_id: 'run-1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as never);
    let resolve!: (r: Response) => void;
    vi.stubGlobal('fetch', (url: string) => (String(url).endsWith('/voice') ? new Promise<Response>((k) => { resolve = k; }) : Promise.resolve(new Response('{}', { status: 404 }))));
    await pd(); tick(400); await pu();
    push('r7', { run: { run_id: 'run-2', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 0, total: 4 } } } as never);
    await act(async () => { resolve(new Response(JSON.stringify(ok({ transcript: '복귀', command: 'return', run_op: 'return' }).body), { status: 200, headers: { 'Content-Type': 'application/json' } })); }); await flush();
    expect(w.of('run.control')).toHaveLength(0);
    expect(line()).toBe(`${heard('복귀')} · 복귀: ${VOICE_STALE}`);
  });

  it('말 이동 중 창 blur(0 으로) · 서버 stop_gen 이 바뀌면 버림 (Codex A6 P1)', async () => {
    readyPc();
    await speak(ok(FWD)); tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(voiceAxes('r7')).toBeNull();   // 틱을 기다리지 않고 바로(0 으로 = 버림)
    tick(100); expect(lastCmd()).toEqual([0, 0, 0]);
    await speak(ok(FWD)); tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
    push('r7', { stop_gen: (st.r7.stop_gen ?? 0) + 1 }); tick(100);
    expect(voiceAxes('r7')).toBeNull(); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it('조종권 없이 임무 중 들린 재개 · 복귀는 ACT_NEED_LEASE · run.control 0 (reviewer V5)', async () => {
    mountPc(); serve(rtSock()); click(fleetRow(box, 'Go2-7'));
    push('r7', { run: { run_id: 'run-1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as never);
    for (const op of ['resume', 'return'] as const) {
      await speak(ok({ transcript: op, command: op, run_op: op }));
      expect(line()).toBe(`${heard(op)} · ${op === 'return' ? '복귀' : '재개'}: ${ACT_NEED_LEASE}`);
    }
    expect(w.of('run.control')).toHaveLength(0);
  });

  it('MediaRecorder 를 만들거나 시작하다 던지면 트랙 끔 · idle · 보냄 0 (Codex A6 P2)', async () => {
    readyPc();
    for (const where of ['ctor', 'start'] as const) {
      let stopped = 0;
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() { stopped++; } }] }) } });
      vi.stubGlobal('MediaRecorder', class extends FakeRec { constructor() { super(); if (where === 'ctor') throw new Error('x'); } start() { throw new Error('y'); } });
      await pd();
      expect(stopped).toBe(1); expect(talkBtn().getAttribute('data-voice')).toBe('idle'); expect(line()).toBe(VOICE_WHY.NO_RECORDER);
      tick(12_000); await flush(); expect(posts).toHaveLength(0);
    }
  });

  it('임무 표시: 복귀는 로봇 접수(같은 run)로 기다림 끝 · 도착(CANCELED) 을 기다리지 않음 (Codex A6 P2)', () => {
    const r = (status: string) => ({ run_id: 'run-1', status }) as never;
    expect(shows({ op: 'return', run_id: 'run-1' } as never, r('MOVING'))).toBe(true);
    expect(shows({ op: 'return', run_id: 'run-2' } as never, r('MOVING'))).toBe(false);
    expect(shows({ op: 'abort', run_id: 'run-1' } as never, r('MOVING'))).toBe(false);
  });

  it('정지(실기): 서버가 이미 걸었고 화면도 기존 STOP 길(rt.stop)로 한 번 더', async () => {
    r7 = {}; readyReal();
    const n0 = w.of('stop').length;
    await speak(ok({ transcript: '정지', command: 'stop', stop_delivered: true }));
    expect(w.of('stop').length).toBe(n0 + 1);
    // 실기 로봇 탭(조종 조각): STOP 뒤 입력 0 설명 글 없음 · 섬 정지 줄 하나가 말함(W128 · leased11codex 와 같은 규칙)
    expect($('[data-u4-notes] [data-sd-why]')).toBeNull();
    expect(document.body.textContent).not.toContain('위 가운데 알림');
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

  it('자세 바꾸는 중(조종 준비 안 됨 · 잠금은 풀림) 들린 이동은 싣지 않음', async () => {
    readyPc();
    push('r7', { posture: { state: 'TRANSITIONING', mode: null } } as never); tick(100);
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0, 0, 0]);
  });

  it.each(['LYING', 'SITTING', 'UNKNOWN'] as const)('W116 %s 자세에서도 말한 이동을 보냄(자세로 막지 않음 · 팀장 12/01 00:09)', async (p) => {
    readyPc();
    push('r7', { posture: { state: p, mode: null } } as never); tick(100);
    await speak(ok(FWD));
    tick(200); expect(lastCmd()).toEqual([0.5, 0, 0]);
  });

  it('준비 안 된 때 받은 이동은 받는 순간 버림: 곧 일어서도 그 말로 움직이지 않음 (Codex A6 2차 P2)', async () => {
    readyPc();
    push('r7', { posture: { state: 'TRANSITIONING', mode: null } } as never); tick(100);
    await speak(ok(FWD));
    expect(line()).toBe(`${heard('전진.')} · 앞으로: ${VOICE_NOT_READY}`);
    expect(voiceAxes('r7')).toBeNull();
    push('r7', { posture: { state: 'STANDING', mode: null } } as never);
    tick(500); expect(w.of('cmd').slice(-8).every((m) => (m.axes as number[]).every((x) => x === 0))).toBe(true);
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
    await act(async () => { talkBtn().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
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

  it('앉기 = 「앉기」 단추와 같은 Sit 동작(엎드리기 stand_down 아님 · LIST 06) · 앉은 뒤 일어서기 = RiseSit · 엎드리기 · 일어서기 = posture', async () => {
    readyPc();
    const p0 = w.of('posture').length;
    await speak(ok({ transcript: '앉아', command: 'sit' }));
    expect(w.of('action').slice(-1)[0]).toMatchObject({ action: 'Sit', robot: 'r7' });
    expect(line()).toBe(`${heard('앉아')} · 앉기를 보냈습니다`);
    await speak(ok({ transcript: '앉아', command: 'sit', posture: 'stand_down' }));   // 옛 서버(sit 에 stand_down)도 Sit
    expect(w.of('action').slice(-1)[0]).toMatchObject({ action: 'Sit' });
    expect(w.of('posture').length).toBe(p0);
    writeRest('r7', 'Sit');   // 앉기 접수 뒤(서버 답 ok 에서 기억)
    await speak(ok({ transcript: '일어나', command: 'stand', posture: 'stand_up' }));
    expect(w.of('action').slice(-1)[0]).toMatchObject({ action: 'RiseSit' });
    writeRest('r7', null);
    await speak(ok({ transcript: '엎드려', command: 'lie_down', posture: 'stand_down' }));
    expect(w.of('posture').slice(-1)[0]).toMatchObject({ action: 'stand_down', robot: 'r7' });
    await speak(ok({ transcript: '일어나', command: 'stand', posture: 'stand_up' }));
    expect(w.of('posture').slice(-1)[0]).toMatchObject({ action: 'stand_up', robot: 'r7' });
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

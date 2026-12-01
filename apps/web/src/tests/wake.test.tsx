// A24 「헤이 <로봇 이름>」 부르기 (wake.tsx): 소리 토막 자르기 · wav · 앱 스피커 말 · 흐름(깨움 / 안 깨움 / 정지 / 조종권 없음 / 실기) · 알약 · 마이크 켜고 끄기
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VoiceResult } from '../../../contracts/ts';
import { rt } from '../rt';
import { ACT_NEED_LEASE } from '../robotact';
import { api } from '../api';
import { voiceAt, voiceAxes, VOICE_REAL_NO } from '../voice';
import { makeWakeFlow, Segmenter, spoken, useWake, WAKE_LISTEN_MS, WAKE_TIP, WakePill, wav16k } from '../wake';
import { EN } from '../lang.en';
import u4Css from '../screens/u4/u4.css?raw';
import u1AppCss from '../screens/u1.app.css?raw';

const RATE = 48_000;
const tone = (s: number, amp = 0.3) => Float32Array.from({ length: Math.round(s * RATE) }, (_, i) => amp * Math.sin(2 * Math.PI * 220 * i / RATE));
const hush = (s: number) => Float32Array.from({ length: Math.round(s * RATE) }, (_, i) => 0.0005 * Math.sin(i));
const cat = (...xs: Float32Array[]) => { const o = new Float32Array(xs.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of xs) { o.set(x, k); k += x.length; } return o; };
const feedAll = (seg: Segmenter, x: Float32Array) => { const out: Float32Array[] = []; for (let i = 0; i < x.length; i += 4096) out.push(...seg.feed(x.slice(i, i + 4096))); return out; };

const res = (p: Partial<VoiceResult>): VoiceResult => ({ transcript: '', command: null, drive: null, run_op: null, posture: null, stop_delivered: null, ...p } as VoiceResult);
const FWD = res({ transcript: '앞으로', command: 'forward', drive: { axes: [0.5, 0, 0], duration_s: 2 } } as Partial<VoiceResult>);
const STOP = res({ transcript: '정지', command: 'stop', stop_delivered: true });

describe('소리 토막 (Segmenter)', () => {
  it('조용 · 말 0.6 초 · 조용 → 한 토막 · 길이는 말 + 앞 여유 안쪽', () => {
    const u = feedAll(new Segmenter(RATE), cat(hush(1), tone(0.6), hush(1)));
    expect(u).toHaveLength(1);
    expect(u[0].length / RATE).toBeGreaterThan(0.55); expect(u[0].length / RATE).toBeLessThan(1.2);
  });
  it('딸깍 (0.06 초) 은 말이 아님 · 조용만은 토막 0', () => {
    expect(feedAll(new Segmenter(RATE), cat(hush(1), tone(0.06), hush(1)))).toHaveLength(0);
    expect(feedAll(new Segmenter(RATE), hush(3))).toHaveLength(0);
  });
  it('두 말 사이 쉼이 길면 두 토막', () => {
    expect(feedAll(new Segmenter(RATE), cat(hush(1), tone(0.5), hush(0.8), tone(0.5), hush(1)))).toHaveLength(2);
  });
});

describe('wav16k', () => {
  it('48 kHz 1 초 → 16 kHz mono s16 wav (머리 44 + 표본 16000 × 2)', async () => {
    const b = wav16k(tone(1), RATE), v = new DataView(await b.arrayBuffer());
    expect(b.type).toBe('audio/wav'); expect(b.size).toBe(44 + 32_000);
    expect(v.getUint32(24, true)).toBe(16_000); expect(v.getUint16(22, true)).toBe(1); expect(v.getUint16(34, true)).toBe(16);
  });
});

describe('앱 스피커 말 (spoken) · 영어 키', () => {
  it('명령 없음 · 정지 · 실기 이동 · 조종권 없음 · 이동', () => {
    expect(spoken(res({ transcript: '안녕' }), '')).toBe('잘 못 들었어요');
    expect(spoken(STOP, '')).toBe('정지합니다');
    expect(spoken(FWD, `앞으로: ${VOICE_REAL_NO}`)).toBe('지금은 못 해요');   // 실기 뒤로 돌기 등 표에 없는 말
    expect(spoken(FWD, `앞으로: ${ACT_NEED_LEASE}`)).toBe('조종권이 없어서 못 해요');
    expect(spoken(FWD, '앞으로 2 초')).toBe('앞으로 갑니다');
  });
  it('화면 · 스피커 글은 모두 영어 키가 있음', () => {
    for (const k of ['부르기', '헤이', '듣기 · 끔', '듣는 중 · 헤이', '부르기: 네, 말씀하세요', VOICE_REAL_NO, '네', '잘 못 들었어요', '정지합니다', '조종권이 없어서 못 해요', '지금은 못 해요', '앞으로 갑니다', '복귀합니다'])
      expect(EN[k], k).toBeTruthy();
  });
});

describe('흐름 (makeWakeFlow · 마이크와 뗌)', () => {
  const setup = (real = false, wake: { woke: boolean; result: VoiceResult | null } = { woke: true, result: null }) => {
    let t = 1000;
    const said: string[] = [], heardSay: string[] = [];
    const deps = {
      voiceWake: vi.fn(async () => wake), voice: vi.fn(async () => FWD),
      speak: vi.fn((s: string, done: () => void) => { heardSay.push(s); done(); }), now: () => t,
    };
    const f = makeWakeFlow('rW', (m) => said.push(m), real, () => undefined, deps as never);
    return { f, deps, said, heardSay, wait: (ms: number) => { t += ms; } };
  };
  const blob = new Blob([new Uint8Array(4)], { type: 'audio/wav' });
  afterEach(() => { vi.restoreAllMocks(); });

  it('이름을 못 들으면 아무것도 안 함 (말 · 화면 · /voice 0)', async () => {
    const s = setup(false, { woke: false, result: null });
    expect(await s.f.utterance(blob, () => {})).toBe('listen');
    expect(s.deps.voice).not.toHaveBeenCalled(); expect(s.said).toEqual([]); expect(s.heardSay).toEqual([]);
  });
  it('이름만 → 「네」 · 6 초 안 다음 한 마디는 A6 /voice 길 · 조종권 없으면 안 움직이고 말로만 답', async () => {
    const s = setup();
    const mute = vi.fn();
    expect(await s.f.utterance(blob, mute)).toBe('woke');
    expect(s.heardSay).toEqual(['네']); expect(mute).toHaveBeenCalledWith(true); expect(mute).toHaveBeenLastCalledWith(false);
    expect(s.f.listening()).toBe(true);
    expect(await s.f.utterance(blob, mute)).toBe('listen');
    expect(s.deps.voice).toHaveBeenCalledWith('rW', blob);
    expect(s.said[s.said.length - 1]).toContain(ACT_NEED_LEASE);
    expect(s.heardSay[s.heardSay.length - 1]).toBe('조종권이 없어서 못 해요');
    expect(s.f.listening()).toBe(false);
  });
  it('6 초가 지나면 다음 말은 다시 이름부터 (/voice 안 감)', async () => {
    const s = setup();
    await s.f.utterance(blob, () => {});
    s.wait(WAKE_LISTEN_MS + 1);
    await s.f.utterance(blob, () => {});
    expect(s.deps.voice).not.toHaveBeenCalled(); expect(s.deps.voiceWake).toHaveBeenCalledTimes(2);
  });
  it('한숨 정지 (「헤이 X 정지」) → 화면 정지 · 스피커 「정지합니다」 (조종권 없어도)', async () => {
    const stop = vi.spyOn(rt, 'stop').mockImplementation(() => true as never);
    const s = setup(false, { woke: true, result: STOP });
    expect(await s.f.utterance(blob, () => {})).toBe('listen');
    expect(stop).toHaveBeenCalledWith('rW'); expect(s.heardSay).toEqual(['정지합니다']);
  });
  it('실기에 이동 말 → 실기 막음 없이 A6 과 같은 규칙(조종권 없으면 「조종권이 없어서 못 해요」 · mai 19:02)', async () => {
    const s = setup(true, { woke: true, result: FWD });
    await s.f.utterance(blob, () => {});
    expect(s.said[s.said.length - 1]).toContain(ACT_NEED_LEASE); expect(s.heardSay).toEqual(['조종권이 없어서 못 해요']);
  });
  it('서버 오류 → 화면 한 줄 · 듣는 창 닫힘', async () => {
    const s = setup();
    s.deps.voiceWake.mockRejectedValueOnce({ status: 503, code: 'VOICE_UNAVAILABLE', said: true, message: 'x' });
    expect(await s.f.utterance(blob, () => {})).toBe('listen');
    expect(s.said).toHaveLength(1); expect(s.f.listening()).toBe(false);
  });
});

describe('알약 · 마이크 (useWake · WakePill)', () => {
  let root: Root | null = null, box: HTMLDivElement;
  afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });   // document.hidden 흉내가 다음 시험에 남지 않게
  function mount() {
    const tracks = [{ stop: vi.fn() }];
    const gum = vi.fn(async () => ({ getTracks: () => tracks }));
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: gum } });
    const node = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
    const ctx = { sampleRate: RATE, destination: {}, close: vi.fn(async () => {}), createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }), createScriptProcessor: () => node };
    vi.stubGlobal('AudioContext', vi.fn(function () { return ctx; }));
    const said: string[] = [];
    let show!: (on: boolean) => void, phase = '';
    function T() { const w = useWake('rW', (x) => said.push(x), false), [on, setOn] = useState(true); show = setOn; phase = w.phase; return on ? <WakePill w={w} name="Go2-7" /> : null; }   // 폰은 정지 잠금 동안 알약을 숨김(drive.tsx)
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<T />); });
    /** 마이크에 말 한 토막을 흘려 넣는다 (Segmenter 가 끊어 서버로 보냄) */
    const hear = (x: Float32Array) => act(() => { for (let i = 0; i < x.length; i += 4096) (node.onaudioprocess as unknown as (e: object) => void)?.({ inputBuffer: { getChannelData: () => x.slice(i, i + 4096) } }); });
    return { gum, tracks, hear, said, show: (on: boolean) => act(() => { show(on); }), phase: () => phase, pill: () => box.querySelector<HTMLElement>('[data-a24="wake"]')! };
  }
  const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); }); };

  it('끔이 기본 · 마이크는 누를 때만 · 켜면 「듣는 중 · 헤이 Go2-7」 · 다시 누르면 놓음', async () => {
    const m = mount();
    expect(m.pill().textContent).toBe('헤이 Go2-7 듣기 · 끔'); expect(m.pill().getAttribute('aria-pressed')).toBe('false'); expect(m.gum).not.toHaveBeenCalled();
    act(() => { m.pill().click(); }); await flush();
    expect(m.gum).toHaveBeenCalledTimes(1);
    expect(m.pill().textContent).toBe('듣는 중 · 헤이 Go2-7'); expect(m.pill().dataset.wake).toBe('listen');
    expect(m.pill().querySelector('[translate="no"]')!.textContent).toBe('Go2-7');
    act(() => { m.pill().click(); });
    expect(m.tracks[0].stop).toHaveBeenCalled(); expect(m.pill().textContent).toBe('헤이 Go2-7 듣기 · 끔');
  });
  // 팀장 23:41: 「부르기」 는 뜻이 안 보임 → 부르는 말 · 켬/끔이 글에 보이고, 마우스를 올리거나 폰에서 길게 누르면 짧은 설명
  it('뜻이 보이는 이름 · 마우스 올림 설명(title) · 길게 누르면 설명이 뜨고 듣기는 켜지지 않음', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const m = mount();
    expect(m.pill().getAttribute('title')).toBe(WAKE_TIP('Go2-7'));
    act(() => { m.pill().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(700); });
    expect(box.querySelector('[data-wake-tip]')!.textContent).toBe(WAKE_TIP('Go2-7'));
    act(() => { m.pill().dispatchEvent(new MouseEvent('pointerup', { bubbles: true })); m.pill().click(); });
    await flush();
    expect(m.gum).not.toHaveBeenCalled();   // 길게 누름 끝의 click 은 켜기가 아님
    act(() => { vi.advanceTimersByTime(4000); });
    expect(box.querySelector('[data-wake-tip]')).toBeNull();
    vi.useRealTimers();
  });
  // 팀장 00:53 「키 조작 안내가 옆으로 밀림」: 알약의 인라인 position:relative 가 화면 css(로봇 u4 .ctl .wake · 폰 .u1-wake = absolute)를 이겨
  // 알약이 키 줄(.ctl flex) 안 자리를 차지해 키 안내를 오른쪽으로 밀었음(c17fc4e5). 자리는 화면 css 가 정하고 알약은 인라인 position 을 두지 않음
  it('알약은 인라인 position 을 두지 않음(화면 css 의 absolute 자리 그대로 · 키 줄을 밀지 않음)', () => {
    const m = mount();
    expect(m.pill().style.position).toBe('');
    expect(u4Css).not.toContain('.ctl .wake'); // 로봇 탭에는 알약이 없음(fa6eaee8 · 팀장 00:50) · 키 줄 안 자리 규칙도 없음
    expect(u1AppCss).toContain('.u1d .u1-wake{position:absolute;');
  });
  it('탭을 숨기면 끄고 마이크를 놓음', async () => {
    const m = mount();
    act(() => { m.pill().click(); }); await flush();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(m.tracks[0].stop).toHaveBeenCalled(); expect(m.pill().dataset.wake).toBe('off');
  });
  /** 권한 창이 떠 있는 동안: getUserMedia 가 아직 안 풀림. allow() 로 푼다. 부를 때마다 다른 스트림(트랙) */
  function mountAsk() {
    const m = mount(), opens: { stop: ReturnType<typeof vi.fn> }[] = [], waits: (() => void)[] = [];
    m.gum.mockImplementation(() => new Promise((ok) => { const t = { stop: vi.fn() }; opens.push(t); waits.push(() => ok({ getTracks: () => [t] })); }) as never);
    return { ...m, opens, allow: async () => { waits.splice(0).forEach((k) => k()); await flush(); } };
  }
  it('권한 창 중 언마운트 → 그 뒤 허용해도 트랙을 바로 놓음 (reviewer A24 P1)', async () => {
    const m = mountAsk();
    act(() => { m.pill().click(); }); await flush();
    act(() => root?.unmount()); root = null;
    await m.allow();
    expect(m.opens).toHaveLength(1); expect(m.opens[0].stop).toHaveBeenCalled();
  });
  it('권한 창 중 탭 숨김 → 허용해도 듣지 않고 트랙을 놓음 · 알약 끔 (P2)', async () => {
    const m = mountAsk();
    act(() => { m.pill().click(); }); await flush();
    const h = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await m.allow();
    expect(m.opens[0].stop).toHaveBeenCalled(); expect(m.pill().dataset.wake).toBe('off');
    h.mockRestore();
  });
  it('권한 창 중 두 번 누름 → getUserMedia 한 번 · 두 번째 누름은 끄기 · 허용되면 그 트랙도 놓음 (P3)', async () => {
    const m = mountAsk();
    act(() => { m.pill().click(); }); await flush();
    act(() => { m.pill().click(); }); await flush();
    expect(m.gum).toHaveBeenCalledTimes(1);
    await m.allow();
    expect(m.opens[0].stop).toHaveBeenCalled(); expect(m.pill().dataset.wake).toBe('off');
    act(() => { m.pill().click(); }); await m.allow();   // 다시 켜면 새로 하나만 열고 듣는다
    expect(m.gum).toHaveBeenCalledTimes(2); expect(m.opens[1].stop).not.toHaveBeenCalled(); expect(m.pill().dataset.wake).toBe('listen');
  });
  it.each(['끄기', '탭 숨김', '언마운트'] as const)('보내는 중 %s → 늦게 온 이동 답은 버림(이동 · 화면 글 · 스피커 0) · 입력 세대 올림 · 늦은 정지는 그래도 STOP 길 (reviewer A24 중간 2)', async (how) => {
    const stop = vi.spyOn(rt, 'stop').mockImplementation(() => true as never);
    vi.spyOn(rt, 'get').mockImplementation(() => ({ lease: { lease_id: 'L1' }, state: null, stop: null }) as never);   // 조종권 있음: 막는 것이 없으면 움직였을 말
    const lates: ((v: { woke: boolean; result: VoiceResult | null }) => void)[] = [];
    vi.spyOn(api, 'voiceWake').mockImplementation(() => new Promise((ok) => { lates.push(ok); }) as never);
    const m = mount();
    act(() => { m.pill().click(); }); await flush();
    m.hear(cat(hush(1), tone(0.6), hush(1)));
    expect(m.pill().dataset.wake).toBe('send'); expect(lates).toHaveLength(1);
    const cut0 = voiceAt('rW').cut;
    if (how === '끄기') act(() => { m.pill().click(); });
    else if (how === '탭 숨김') { vi.spyOn(document, 'hidden', 'get').mockReturnValue(true); act(() => { document.dispatchEvent(new Event('visibilitychange')); }); }
    else { act(() => root?.unmount()); root = null; }
    expect(voiceAt('rW').cut).toBe(cut0 + 1);
    await act(async () => { lates[0]({ woke: true, result: FWD }); }); await flush();
    expect(voiceAxes('rW')).toBeNull(); expect(m.said).toEqual([]);
    if (root) expect(m.pill().dataset.wake).toBe('off');
    expect(stop).not.toHaveBeenCalled();
  });
  it('보내는 중 끄기 → 늦게 온 정지 답은 그래도 rt.stop (정지는 언제나 · 화면 글은 없음)', async () => {
    const stop = vi.spyOn(rt, 'stop').mockImplementation(() => true as never);
    let late!: (v: { woke: boolean; result: VoiceResult | null }) => void;
    vi.spyOn(api, 'voiceWake').mockImplementation(() => new Promise((ok) => { late = ok; }) as never);
    const m = mount();
    act(() => { m.pill().click(); }); await flush();
    m.hear(cat(hush(1), tone(0.6), hush(1)));
    act(() => { m.pill().click(); });
    await act(async () => { late({ woke: true, result: STOP }); }); await flush();
    expect(stop).toHaveBeenCalledWith('rW'); expect(m.said).toEqual([]);
  });
  it('알약이 화면에서 빠지면 (폰 정지 잠금 등) 훅은 남아도 마이크를 끔 · 다시 보이면 끔 상태 (reviewer A24 낮음)', async () => {
    const m = mount();
    act(() => { m.pill().click(); }); await flush();
    expect(m.phase()).toBe('listen');
    m.show(false);
    expect(m.tracks[0].stop).toHaveBeenCalled(); expect(m.phase()).toBe('off');
    m.show(true); expect(m.pill().textContent).toBe('헤이 Go2-7 듣기 · 끔');
  });
  it('화면을 떠나면 (언마운트) 마이크를 놓음', async () => {
    const m = mount();
    act(() => { m.pill().click(); }); await flush();
    act(() => root?.unmount()); root = null;
    expect(m.tracks[0].stop).toHaveBeenCalled();
  });
});

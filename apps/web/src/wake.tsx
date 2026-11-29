// A24 「헤이 <로봇 이름>」 (팀장 18:15 · mai 18:18). 켜 두면 앱 마이크를 듣는다.
// 소리 크기로 말 한 토막씩 끊어 (모델 없음) 우리 서버 POST /robots/{id}/voice/wake 로만 보낸다 (서버 밖으로 안 나감).
// 서버가 이름을 들으면: 앱 스피커가 「네」 → 다음 한 마디 (6 초 안) 는 A6 말하기와 같은 길 (api.voice → applyVoice).
// 한숨 말 (「헤이 풋홀드 앞으로」) 이면 서버 답을 바로 applyVoice. 조종권 규칙은 applyVoice 그대로 (정지는 언제나, 나머지는 조종권 있을 때만).
// 결과는 화면 한 줄 (say) 과 앱 스피커의 짧은 말 (speechSynthesis, 이 기기 안 목소리).
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { en, langPref } from './lang';
import { api, ApiFail } from './api';
import { applyVoice, dropVoiceDrive, voiceAt, voiceFail, VOICE_NOT_READY, VOICE_REAL_NO, VOICE_STALE, type VoiceGate } from './voice';
import { ACT_NEED_LEASE } from './robotact';
import type { VoiceCommand, VoiceResult } from '../../contracts/ts';

export const WAKE_LISTEN_MS = 6_000;
/** 앱 스피커가 하는 짧은 말 (영어판은 lang.en.ts 키로 바꿔 읽음) */
export const WAKE_SAY: Partial<Record<VoiceCommand, string>> = {
  forward: '앞으로 갑니다', back: '뒤로 갑니다', left: '왼쪽으로 갑니다', right: '오른쪽으로 갑니다', turn_left: '왼쪽으로 돕니다', turn_right: '오른쪽으로 돕니다',
  turn_around: '뒤로 돕니다', resume: '재개합니다', return: '복귀합니다', sit: '앉습니다', stand: '일어섭니다',
};
const RATE = 16_000, FRAME_S = 0.03;

/** 소리 크기로 말 한 토막씩 자른다 (에이전트 voice/wake.py Segmenter 와 같은 규칙). feed(표본, 표본률) → 끝난 말 목록 */
export class Segmenter {
  noise = -50; speaking = false; loud = 0; silent = 0; voiced = 0;
  frames: Float32Array[] = []; recent: Float32Array[] = []; rest = new Float32Array(0);
  constructor(public rate: number, public margin = 12, public floor = -50, public quietS = 0.45, public minS = 0.15, public maxS = 6, public preS = 0.2) {}
  reset() { this.speaking = false; this.loud = this.silent = this.voiced = 0; this.frames = []; this.recent = []; this.rest = new Float32Array(0); }
  feed(x: Float32Array): Float32Array[] {
    const n = Math.round(this.rate * FRAME_S), out: Float32Array[] = [];
    const all = new Float32Array(this.rest.length + x.length); all.set(this.rest); all.set(x, this.rest.length);
    let i = 0;
    const quiet = Math.round(this.quietS / FRAME_S), min = Math.round(this.minS / FRAME_S), max = Math.round(this.maxS / FRAME_S), pre = Math.round(this.preS / FRAME_S);
    for (; i + n <= all.length; i += n) {
      const f = all.slice(i, i + n);
      let sum = 0; for (const v of f) sum += v * v;
      const db = 20 * Math.log10(Math.max(Math.sqrt(sum / n), 1 / 32768));
      const loud = db > Math.max(this.noise, this.floor) + this.margin;
      if (!this.speaking) {
        if (!loud) this.noise = 0.95 * this.noise + 0.05 * db;
        this.recent = [...this.recent, f].slice(-(pre + 2));
        this.loud = loud ? this.loud + 1 : 0;
        if (this.loud >= 2) { this.speaking = true; this.frames = [...this.recent]; this.silent = 0; this.voiced = 2; }
        continue;
      }
      this.frames.push(f);
      this.silent = loud ? 0 : this.silent + 1;
      this.voiced += loud ? 1 : 0;
      if (this.silent >= quiet || this.frames.length >= max) {
        const body = this.silent ? this.frames.slice(0, this.frames.length - this.silent + 2) : this.frames;
        if (this.voiced >= min) { const u = new Float32Array(body.length * n); body.forEach((b, k) => u.set(b, k * n)); out.push(u); }
        this.speaking = false; this.frames = []; this.recent = []; this.loud = 0;
      }
    }
    this.rest = all.slice(i);
    return out;
  }
}

/** 표본 (아무 표본률) → 16 kHz mono s16 wav */
export function wav16k(x: Float32Array, rate: number): Blob {
  const step = rate / RATE, n = Math.floor(x.length / step), pcm = new Int16Array(n);
  for (let k = 0; k < n; k++) {
    const a = Math.floor(k * step), b = Math.max(a + 1, Math.floor((k + 1) * step));
    let s = 0; for (let j = a; j < b && j < x.length; j++) s += x[j]; s /= (b - a);
    pcm[k] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
  }
  const head = new DataView(new ArrayBuffer(44)), w = (o: number, t: string) => [...t].forEach((c, k) => head.setUint8(o + k, c.charCodeAt(0)));
  w(0, 'RIFF'); head.setUint32(4, 36 + pcm.byteLength, true); w(8, 'WAVE'); w(12, 'fmt '); head.setUint32(16, 16, true);
  head.setUint16(20, 1, true); head.setUint16(22, 1, true); head.setUint32(24, RATE, true); head.setUint32(28, RATE * 2, true);
  head.setUint16(32, 2, true); head.setUint16(34, 16, true); w(36, 'data'); head.setUint32(40, pcm.byteLength, true);
  return new Blob([head.buffer, pcm.buffer], { type: 'audio/wav' });
}

/** 화면 한 줄 → 앱 스피커가 할 짧은 말 */
export function spoken(v: VoiceResult, line: string): string {
  if (!v.command) return '잘 못 들었어요';
  if (v.command === 'stop') return '정지합니다';
  if (line.includes(ACT_NEED_LEASE)) return '조종권이 없어서 못 해요';
  if (line.includes(VOICE_STALE) || line.includes(VOICE_NOT_READY) || line.includes(VOICE_REAL_NO) || line.includes('없습니다') || line.includes('확인하세요')) return '지금은 못 해요';
  return WAKE_SAY[v.command] ?? '알겠습니다';
}

export function speak(text: string, done: () => void) {
  const s = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  if (!s || typeof SpeechSynthesisUtterance === 'undefined') { done(); return; }
  const eng = langPref() === 'en', u = new SpeechSynthesisUtterance(eng ? en(text) ?? text : text);
  u.lang = eng ? 'en-US' : 'ko-KR'; u.rate = 1.1;
  const voice = s.getVoices().find((x) => x.lang?.startsWith(eng ? 'en' : 'ko') && x.localService);   // 이 기기 안 목소리만 (서버 목소리는 소리를 밖으로 보냄)
  if (voice) u.voice = voice;
  let end = false; const fin = () => { if (!end) { end = true; done(); } };
  u.onend = fin; u.onerror = fin; window.setTimeout(fin, 4000);
  s.speak(u);
}

export type WakePhase = 'off' | 'listen' | 'woke' | 'send';
type Deps = { voiceWake: typeof api.voiceWake; voice: typeof api.voice; speak: typeof speak; now: () => number };

/** 말 한 토막을 처리하는 흐름 (마이크와 떼어 시험한다). 돌려주는 값 = 다음 단계 */
/** live = 이 흐름이 아직 켜진 세대인가 (끄기 · 숨김 · 언마운트 뒤 늦게 온 답은 applyVoice 에 가지 않음 · reviewer A24 중간 2) */
export function makeWakeFlow(id: string, say: (m: string) => void, real: boolean, gate: () => VoiceGate | undefined, deps: Deps, live: () => boolean = () => true) {
  let until = 0;
  const finish = (v: VoiceResult, at: ReturnType<typeof voiceAt>, mute: (on: boolean) => void) => {
    if (!live()) { if (v.command === 'stop') applyVoice(id, v); return; }   // 꺼진 뒤 온 답: 정지만 기존 STOP 길로 (정지는 언제나) · 나머지 · 화면 글 · 스피커는 버림
    const line = applyVoice(id, v, say, real, at, gate());
    say(line);
    mute(true); deps.speak(spoken(v, line), () => mute(false));
  };
  return {
    listening: () => deps.now() < until,
    async utterance(u: Blob, mute: (on: boolean) => void): Promise<WakePhase> {
      const follow = deps.now() < until;
      if (follow) dropVoiceDrive(id);   // 새 말 = 앞 말 이동 버림 (A6 누름과 같음) · 맥락은 그 뒤에 잰다 (먼저 재면 자기 자신이 「그 사이 정지」)
      const at = voiceAt(id);
      try {
        if (follow) {
          until = 0;
          finish(await deps.voice(id, u), at, mute);
          return 'listen';
        }
        const w = await deps.voiceWake(id, u);
        if (!w.woke) return 'listen';
        if (w.result) { finish(w.result, at, mute); return 'listen'; }
        if (!live()) return 'listen';   // 꺼진 뒤 이름만 들림: 「네」 도 듣는 창도 없음
        until = deps.now() + WAKE_LISTEN_MS;
        mute(true); deps.speak('네', () => mute(false));
        say('부르기: 네, 말씀하세요');
        return 'woke';
      } catch (e) {
        until = 0;
        if (live() && (e as ApiFail).code !== 'CANCELED') say(voiceFail(e));
        return 'listen';
      }
    },
  };
}

/** 켜기 · 끄기 단추에 붙인다. on 동안 마이크를 연다 (켤 때 권한을 묻는다). 화면은 on 이면 늘 「듣는 중」 을 보인다 */
/** gate = 조종 화면의 지금 상태 (A6 useVoice 와 같은 것을 넘긴다) */
export function useWake(id: string, say: (m: string) => void, real: boolean, gate?: VoiceGate) {
  const [phase, setPhase] = useState<WakePhase>('off');
  const sayRef = useRef(say), gateRef = useRef(gate);
  sayRef.current = say; gateRef.current = gate;
  const stopRef = useRef<(() => void) | null>(null);
  // 마이크 권한 창이 떠 있는 동안 (getUserMedia 기다림) 은 stopRef 가 없다. 그 사이 끄기 · 숨김 · 언마운트 · 두 번째 누름이 오면
  // 세대(epoch)를 올려 두고, 권한이 늦게 풀리면 그 스트림을 바로 놓는다 (reviewer A24 중간 1 · 스트림은 늘 하나)
  const epoch = useRef(0), asking = useRef(false), mounted = useRef(true);
  const off = () => {
    epoch.current++; asking.current = false;
    if (stopRef.current) dropVoiceDrive(id);   // 입력 세대 올림: 날아가던 답은 보낸 때 맥락(voiceAt.cut)과 달라 VOICE_STALE (켜져 있던 때만)
    stopRef.current?.(); stopRef.current = null; setPhase('off');
  };
  // 화면을 떠나거나 (언마운트 · 로봇 바뀜) 탭을 숨기면 끄고 마이크를 놓는다 (app-design-lx 18:24)
  useEffect(() => {
    const hide = () => { if (document.hidden) off(); };
    document.addEventListener('visibilitychange', hide);
    mounted.current = true;
    return () => { document.removeEventListener('visibilitychange', hide); mounted.current = false; off(); };
  }, [id]);
  const on = async () => {
    if (stopRef.current || asking.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') { say('이 브라우저는 마이크 듣기를 지원하지 않습니다.'); return; }
    const my = ++epoch.current; asking.current = true;
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch { if (my === epoch.current) { asking.current = false; say('마이크를 쓸 수 없습니다. 브라우저의 마이크 권한을 확인하세요.'); } return; }
    if (my !== epoch.current || !mounted.current || document.hidden) { stream.getTracks().forEach((k) => k.stop()); return; }   // 기다리는 사이 꺼짐 · 떠남 · 숨김
    asking.current = false;
    const ctx = new AudioContext(), src = ctx.createMediaStreamSource(stream), node = ctx.createScriptProcessor(4096, 1, 1);
    const seg = new Segmenter(ctx.sampleRate);
    let muted = false, busy = false, alive = true;
    const mute = (m: boolean) => { if (m) muted = true; else window.setTimeout(() => { muted = false; seg.reset(); }, 300); };
    const flow = makeWakeFlow(id, (m) => sayRef.current(m), real, () => gateRef.current, { voiceWake: api.voiceWake, voice: api.voice, speak, now: () => performance.now() }, () => alive && my === epoch.current && mounted.current);
    node.onaudioprocess = (e) => {
      if (!alive || muted || busy) return;
      for (const u of seg.feed(e.inputBuffer.getChannelData(0).slice())) {
        busy = true; setPhase('send');
        void flow.utterance(wav16k(u, ctx.sampleRate), mute).then((p) => { busy = false; if (alive) setPhase(p); });
        break;
      }
    };
    src.connect(node); node.connect(ctx.destination);
    stopRef.current = () => { alive = false; node.disconnect(); src.disconnect(); stream.getTracks().forEach((k) => k.stop()); void ctx.close(); };
    setPhase('listen');
  };
  // 권한을 기다리는 중에 다시 누르면 끄기 (두 번째 getUserMedia 를 열지 않음)
  return { phase, on: phase !== 'off', off, toggle: () => (phase === 'off' && !asking.current ? void on() : off()) };
}

/** 「부르기」 알약 (app-design-lx 18:24): 말하기 단추 옆 · 끔이 기본 · 켜면 늘 「듣는 중 · 헤이 <이름>」 (파랑) · 이름을 들은 뒤 한 마디 동안은 A6 「듣는 중」 모양 */
export function WakePill({ w, name, className = '', style }: { w: ReturnType<typeof useWake>; name: string; className?: string; style?: CSSProperties }) {
  // 알약이 화면에서 빠지면 (폰 정지 잠금 중 · 말하기 꺼짐 등) 마이크도 끈다: 「듣는 중」 이 안 보이는데 듣지 않게 (reviewer A24 낮음)
  const offRef = useRef(w.off); offRef.current = w.off;
  useEffect(() => () => offRef.current(), []);
  // 팀장 23:41: 「부르기」 는 뜻이 안 보임 → 부르는 말과 켬/끔을 글에. 마우스를 올리면 title, 폰에서 길게 누르면 같은 설명이 3 초 (그 누름은 켜기가 아님)
  const [tip, setTip] = useState(false), hold = useRef(0), held = useRef(false);
  useEffect(() => () => clearTimeout(hold.current), []);
  const down = () => { held.current = false; clearTimeout(hold.current); hold.current = window.setTimeout(() => { held.current = true; setTip(true); hold.current = window.setTimeout(() => setTip(false), WAKE_TIP_MS); }, WAKE_HOLD_MS); };
  const up = () => { if (!held.current) clearTimeout(hold.current); };
  const click = () => { if (held.current) { held.current = false; return; } w.toggle(); };
  return <div className={`g dk btn wake ${className}`} style={{ position: 'relative', ...style }} role="button" tabIndex={0} aria-pressed={w.on} data-wake={w.phase} data-a24="wake" title={WAKE_TIP(name)}
    data-voice={w.phase === 'woke' ? 'listen' : undefined} onClick={click} onPointerDown={down} onPointerUp={up} onPointerLeave={up} onContextMenu={(e) => e.preventDefault()} onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) w.toggle(); }}>
    {w.phase === 'off' ? <>헤이 <span translate="no">{name}</span> 듣기 · 끔</> : w.phase === 'listen' ? <>듣는 중 · 헤이 <span translate="no">{name}</span></> : w.phase === 'woke' ? '듣는 중' : '보내는 중'}
    {tip && <span role="tooltip" data-wake-tip className="g dk" style={{ position: 'absolute', bottom: 'calc(100% + 8px)', right: 0, width: 240, padding: '8px 10px', borderRadius: 10, fontSize: 12, lineHeight: 1.45, whiteSpace: 'normal', pointerEvents: 'none' }}>{WAKE_TIP(name)}</span>}</div>;
}
/** 부르기 알약 설명 (마우스 올림 title · 폰 길게 누름 같은 글) */
export const WAKE_TIP = (name: string) => `「헤이 ${name}」 라고 부르면 다음 한 마디를 명령으로 듣습니다. 누르면 듣기를 켜고 끕니다.`;
const WAKE_HOLD_MS = 600, WAKE_TIP_MS = 3000;

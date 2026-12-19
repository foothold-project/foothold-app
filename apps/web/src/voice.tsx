// 말하기 (A6 · 계약 VoiceResult · 서버 POST /robots/{id}/voice, threadfin 71d4f1d8). PC 로봇 탭 · 폰 조종 화면이 같이 쓴다.
// 누르는 동안 녹음(MediaRecorder · 10 초 상한) → 뗀 순간 서버로 → 들린 글과 결과 한 줄.
// 정지: 서버가 이미 STOP 을 걸었다. 화면도 기존 rt.stop 을 한 번 더 보낸다(정지는 겹쳐도 안전 · 정지 줄이 기존 길로 뜸).
// 이동: 기존 조종 틱(serverdrive · drive 의 rt.cmd 50 ms)이 duration_s 동안 이 축을 쓰고 그 뒤 0. STOP · 새 말 · 손 입력이 오면 버린다.
// 임무 재개 · 복귀 = ScreenRunControl(rt.run) · 엎드리기 · 일어서기 = ScreenPosture(rt.posture) · 앉기 · 앉은 뒤 일어서기 = 자세 단추와 같은 ScreenAction(Sit · RiseSit, LIST 06). 조종권이 없으면 기존 안내 글.
import { eulReul } from './fake';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiFail, voiceFeature } from './api';
import { rt } from './rt';
import { ACT_NEED_LEASE, readRest, restOf, writeRest } from './robotact';
import { ACTION_NAMES } from './actioncopy';
import { command, type Tok } from './serverdrive';
import type { VoiceCommand, VoiceResult } from '../../contracts/ts';

export const VOICE_MAX_MS = 10_000;
export const VOICE_NAME: Partial<Record<VoiceCommand, string>> = {
  forward: '앞으로', back: '뒤로', left: '왼쪽 옆걸음', right: '오른쪽 옆걸음', turn_left: '왼쪽으로 돌기', turn_right: '오른쪽으로 돌기',
  turn_around: '뒤로 돌기', stop: '정지', resume: '재개', return: '복귀', sit: '앉기', stand: '일어서기',
  lie_down: '엎드리기', status: '상태 알려줘',
  Greet: ACTION_NAMES.Greet, Heart: ACTION_NAMES.Heart, Hello: ACTION_NAMES.Hello, Stretch: ACTION_NAMES.Stretch, pair_qr: 'QR 등록',   // 몸 동작은 robotact 단추 이름 · pair_qr 은 로봇 탭 「QR 등록」   // lie_down 의 자세는 posture stand_down 으로 온다
};
/** 오류 코드 · 상태 → 쉬운 말 한 줄 (lead 17:08) */
export const VOICE_WHY = {
  415: '이 브라우저의 녹음 형식을 서버가 받지 않습니다. 다른 브라우저로 해 보세요.',
  413: '녹음이 너무 깁니다. 10 초 안으로 짧게 말하세요.',
  VOICE_AUDIO_INVALID: '녹음을 알아듣지 못했습니다. 다시 눌러 말하세요.',
  VOICE_UNAVAILABLE: '음성 인식을 지금 쓸 수 없습니다. 키나 단추로 조종하세요.',
  VOICE_BUSY: '앞의 말을 처리하는 중입니다. 잠시 뒤 다시 말하세요.',
  NO_MIC: '마이크를 쓸 수 없습니다. 브라우저의 마이크 권한을 확인하세요.',
  NO_RECORDER: '이 브라우저는 녹음을 지원하지 않습니다.',
  FAIL: '말을 보내지 못했습니다. 서버 연결을 확인하세요.',
} as const;
export const heard = (t: string) => `들린 말: 「${t.trim() || '없음'}」`;

/** 이 기기에서 말하기를 쓸지(설정 · 조작 · 음성 스위치 u9_7). 이 기기에만 기억(localStorage fh.voice · lang.tsx 와 같은 방식), 못 읽으면 켬 */
const PREF_KEY = 'fh.voice';
let pref = (() => { try { return localStorage.getItem(PREF_KEY) !== 'off'; } catch { return true; } })();
const prefSubs = new Set<() => void>();
export const voicePref = {
  get: () => pref,
  sub: (f: () => void) => { prefSubs.add(f); return () => { prefSubs.delete(f); }; },
  set: (on: boolean) => { try { localStorage.setItem(PREF_KEY, on ? 'on' : 'off'); } catch { /* 기억 못 해도 이 탭에는 반영 */ } if (on !== pref) { pref = on; prefSubs.forEach((f) => f()); } },
};
export const useVoicePref = () => useSyncExternalStore(voicePref.sub, voicePref.get);
/** 서버가 말하기를 지원하고(features.voice) 이 기기에서 켰을 때만 단추를 보인다 */
export const useVoiceOn = () => { const server = useSyncExternalStore(voiceFeature.sub, voiceFeature.get), mine = useVoicePref(); return server && mine; };

/** 파형 막대 수(시안 u9_7 열네 개) */
export const MIC_BARS = 14;
/** 소리 크기(시간 영역 바이트 0~255, 128 = 조용) → 0~1. 실효값을 키워 말소리가 막대를 채우게 */
export function micLevel(buf: Uint8Array): number {
  if (!buf.length) return 0;
  let s = 0;
  for (const b of buf) { const x = (b - 128) / 128; s += x * x; }
  return Math.min(1, Math.sqrt(s / buf.length) * 4);
}
/** 설정 화면의 «누르는 동안 듣기»: 누르는 동안만 마이크를 열어(getUserMedia + AnalyserNode) 막대 MIC_BARS 개 크기를 보여 주고, 떼면 끈다.
 *  로봇이 정해지지 않은 화면이라 서버로 보내지 않는다(명령은 로봇 탭 · 폰 조종의 useVoice). why = 못 들은 까닭 한 줄(VOICE_WHY) */
export function useMicTest() {
  const [bars, setBars] = useState<number[]>(() => Array(MIC_BARS).fill(0));
  const [on, setOn] = useState(false), [why, setWhy] = useState('');
  const cur = useRef<{ stream?: MediaStream; ctx?: AudioContext; raf?: number; held: boolean; n: number }>({ held: false, n: 0 });
  const stop = () => {
    const c = cur.current; c.held = false;
    if (c.raf != null) cancelAnimationFrame(c.raf);
    c.stream?.getTracks().forEach((t) => t.stop()); void c.ctx?.close().catch(() => {});
    cur.current = { held: false, n: c.n };
    setOn(false); setBars(Array(MIC_BARS).fill(0));
  };
  useEffect(() => {
    let live = true;   // 들어올 때 이미 막힌 권한이면 누르기 전에 까닭을 보인다
    const q = navigator.permissions?.query?.({ name: 'microphone' as PermissionName });
    q?.then((p) => { if (live && p.state === 'denied') setWhy(VOICE_WHY.NO_MIC); }, () => {});
    return () => { live = false; stop(); };
  }, []);
  const down = async () => {
    const c = cur.current;
    if (c.held) return;
    const me = ++c.n; c.held = true; setWhy('');
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') { c.held = false; setWhy(VOICE_WHY.NO_RECORDER); return; }
    setOn(true);
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { if (cur.current.n === me) { cur.current.held = false; setOn(false); setWhy(VOICE_WHY.NO_MIC); } return; }
    if (cur.current.n !== me || !cur.current.held) { stream.getTracks().forEach((t) => t.stop()); return; }   // 허락을 기다리는 사이 뗌
    const ctx = new AudioContext(), an = ctx.createAnalyser();
    an.fftSize = 512; ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    Object.assign(cur.current, { stream, ctx });
    const tick = () => {
      if (!cur.current.held) return;
      an.getByteTimeDomainData(buf);
      const v = micLevel(buf);
      setBars((b) => [...b.slice(1), v]);
      cur.current.raf = requestAnimationFrame(tick);
    };
    tick();
  };
  return { bars, on, why, down, up: stop };
}
/** 실기 말 이동(mai 19:02 · 팀장 17:41): 키와 같은 고정 명령표 값(serverdrive TABLE · 서버 ALLOWED)으로만, 짧게 VOICE_REAL_S 초 뒤 0 */
export const VOICE_REAL_S = 2;
/** 실기 말 → 키 낱말(키보드와 같은 표 칸). 뒤로 돌기는 표에 「반 바퀴」 가 없어 실기에서는 움직이지 않음 */
const REAL_TOK: Partial<Record<VoiceCommand, Tok>> = { forward: 'up', back: 'down', left: 'left', right: 'right', turn_left: 'rotl', turn_right: 'rotr' };
export const VOICE_REAL_NO = '실기는 이 말로 움직이지 않음 · 왼쪽 · 오른쪽으로 돌기를 쓰세요';
export const VOICE_STALE = '그 사이 정지돼 버림';
export const VOICE_NO_SERVER = '이 서버에는 음성 기능이 없습니다.';
export const VOICE_NOT_READY = '지금은 움직일 수 없어 버림';

/** 말로 받은 이동(로봇마다 하나 · 시뮬 · 데모만). 틱이 voiceAxes 로 읽는다 */
type Drive = { axes: [number, number, number]; until: number; stopN: number | null; stopGen: number | null; gen?: number };
const drives = new Map<string, Drive>();
const nowMs = () => performance.now();
/** gen = 받은 순간의 조종 화면 입력 세대(있으면 그때 묶음 · Codex A6 2차 P2) */
export function startVoiceDrive(id: string, axes: number[], seconds: number, gen?: number) {
  const l = rt.get(id);
  drives.set(id, { axes: [axes[0] ?? 0, axes[1] ?? 0, axes[2] ?? 0], until: nowMs() + Math.max(0, seconds) * 1000, stopN: l.stop?.n ?? null, stopGen: l.state?.stop_gen ?? null, gen });
}
/** 입력을 0 으로(blur · 숨김 · 손 입력 · 새 말 등): 걸린 말 이동을 버리고, 아직 답을 기다리는 말도 무효(cut +1 · Codex A6 2차 P1) */
const cuts = new Map<string, number>();
export const dropVoiceDrive = (id: string) => { drives.delete(id); cuts.set(id, (cuts.get(id) ?? 0) + 1); };
/** 지금 쓸 말 이동 축 [전후, 옆, 돌기] · 없으면 null. 시간이 지났거나, 그 뒤 이 화면 STOP · 서버 stop_gen 이 바뀌었거나,
 *  조종 화면의 입력 세대(gen: 잠김 · 조종권 · blur · 숨김 · 0 으로 등에서 +1 · rt inputGen)가 첫 틱 뒤 바뀌면 버린다 (Codex A6 P1) */
export function voiceAxes(id: string, gen?: number): [number, number, number] | null {
  const d = drives.get(id);
  if (!d) return null;
  const l = rt.get(id);
  if (gen !== undefined && d.gen === undefined) d.gen = gen;
  if (nowMs() >= d.until || (l.stop?.n ?? null) !== d.stopN || (l.state?.stop_gen ?? null) !== d.stopGen || (gen !== undefined && gen !== d.gen)) { drives.delete(id); return null; }
  return d.axes;
}
/** 보낸 순간의 조종 맥락: 답이 왔을 때 이것이 바뀌었으면(STOP · 잠금 풀기 · 다른 임무) 정지 밖 명령은 버림 (Codex A6 P1) */
export type VoiceAt = { n: number | null; gen: number | null; latched: boolean | null; run: string | null; cut: number };
export const voiceAt = (id: string): VoiceAt => { const l = rt.get(id); return { n: l.stop?.n ?? null, gen: l.state?.stop_gen ?? null, latched: l.state?.latched ?? null, run: l.state?.run?.run_id ?? null, cut: cuts.get(id) ?? 0 }; };
const sameAt = (a: VoiceAt, b: VoiceAt) => a.n === b.n && a.gen === b.gen && a.latched === b.latched && a.run === b.run && a.cut === b.cut;
/** 조종 화면이 주는 지금 상태: ready = 지금 틱이 말 이동을 쓸 수 있음 · gen = 입력 세대 */
export type VoiceGate = () => { ready: boolean; gen: number };

/** 서버 답 하나를 기존 길로 옮기고 보일 글을 돌려준다 */
/** real = 실기(고정 명령표 값 · VOICE_REAL_S 초) · at = 보낸 순간 맥락(없으면 검사 안 함) */
export function applyVoice(id: string, v: VoiceResult, late: (m: string) => void = () => {}, real = false, at?: VoiceAt, gate?: VoiceGate): string {
  const h = heard(v.transcript);
  drives.delete(id);   // 새 말이 오면 앞 말 이동은 버림(cut 은 그대로: 이 답 자신을 무효로 만들지 않음)
  if (!v.command) return h;
  const name = VOICE_NAME[v.command] ?? v.command;
  if (v.command === 'stop') { rt.stop(id); return `${h} · 정지${v.stop_delivered === false ? ' · 서버가 로봇에 닿았는지 확인하지 못했습니다' : '를 걸었습니다'}`; }
  if (at && !sameAt(at, voiceAt(id))) return `${h} · ${name}: ${VOICE_STALE}`;
  const l = rt.get(id);
  if (v.drive) {
    if (!l.lease) return `${h} · ${name}: ${ACT_NEED_LEASE}`;
    const g = gate?.();
    if (g && !g.ready) return `${h} · ${name}: ${VOICE_NOT_READY}`;   // 누워 있음 · 설정 모름 등: 나중에 일어서도 이 말로 움직이지 않음
    if (real) {   // 실기: 서버 축 값은 쓰지 않고 키와 같은 표 값만(표 밖 값은 서버가 STOP) · 같은 조종 틱 · 같은 상한 검사(permitted)
      const tok = REAL_TOK[v.command];
      if (!tok) return `${h} · ${name}: ${VOICE_REAL_NO}`;
      startVoiceDrive(id, command([tok]), VOICE_REAL_S, g?.gen);
      return `${h} · ${name} ${VOICE_REAL_S} 초`;
    }
    startVoiceDrive(id, v.drive.axes, v.drive.duration_s, g?.gen);
    return `${h} · ${name} ${v.drive.duration_s} 초`;
  }
  if (v.run_op) {
    const run = l.state?.run;
    if (!l.lease) return `${h} · ${name}: ${ACT_NEED_LEASE}`;
    if (!run) return `${h} · ${name}: 진행 중인 임무가 없습니다`;
    return rt.run(id, v.run_op, { run_id: run.run_id }) === false ? `${h} · ${name}: 서버 연결을 확인하세요` : `${h} · ${name}${eulReul(name)} 보냈습니다`;
  }
  // 앉아 는 엎드리기(stand_down)가 아님(LIST 06): 「앉기」 단추와 같은 Sit 동작. 앉은 뒤 일어나 = RiseSit(단추 standCmd 와 같은 판정). 옛 서버가 sit 에 stand_down 을 실어 와도 이 길
  const seat = v.command === 'sit' ? 'Sit' : v.command === 'stand' && restOf(l.state?.posture?.state, readRest(id)).sitting ? 'RiseSit' : null;
  if (seat) {
    if (!l.lease) return `${h} · ${name}: ${ACT_NEED_LEASE}`;
    let sent = false, why: string | null = null;
    rt.action(id, seat, {}, false, (w) => { if (!w) writeRest(id, seat === 'Sit' ? 'Sit' : null); if (sent) { if (w) late(`${h} · ${name}: ${w}`); } else why = w; });
    sent = true;
    return why ? `${h} · ${name}: ${why}` : `${h} · ${name}${eulReul(name)} 보냈습니다`;
  }
  if (v.posture) {
    if (!l.lease) return `${h} · ${name}: ${ACT_NEED_LEASE}`;
    let sent = false, why: string | null = null;
    rt.posture(id, v.posture, (w) => { if (!w) writeRest(id, v.posture === 'stand_down' ? 'StandDown' : null); if (sent) { if (w) late(`${h} · ${name}: ${w}`); } else why = w; });   // 서버 답은 보통 늦게 온다
    sent = true;
    return why ? `${h} · ${name}: ${why}` : `${h} · ${name}${eulReul(name)} 보냈습니다`;
  }
  return h;
}

/** 서버의 «길 없음» 404 글(api.py http_error) */
export const VOICE_ROUTE_GONE = '찾을 수 없습니다.';
export function voiceFail(e: unknown): string {
  const f = e as ApiFail;
  if (f?.status === 415) return VOICE_WHY[415];
  if (f?.status === 413) return VOICE_WHY[413];
  // 안전망: 길 자체가 없는 서버(FastAPI 기본 404 = 서버 글 없음 또는 「찾을 수 없습니다.」)만 이 세션 동안 단추 숨김.
  // 로봇을 못 찾은 404(「로봇을 찾을 수 없습니다.」)는 그 로봇 일이라 서버 글만 보임 (Codex A6 2차 P2)
  if (f?.status === 404 && (!f.said || f.message === VOICE_ROUTE_GONE)) { voiceFeature.off(); return VOICE_NO_SERVER; }
  if (f?.status === 404) return f.message || VOICE_WHY.FAIL;
  if (f?.code === 'VOICE_AUDIO_INVALID' || f?.code === 'VOICE_UNAVAILABLE' || f?.code === 'VOICE_BUSY') return VOICE_WHY[f.code];
  return f?.message || VOICE_WHY.FAIL;
}

export type VoicePhase = 'idle' | 'listen' | 'send';
/** 이보다 짧은 녹음은 보내지 않는다(눌렀다 바로 뗌 · reviewer 17:48) */
export const VOICE_MIN_MS = 300;
/** 누르는 동안 듣기. down · up 을 단추에 붙인다. say = 화면의 한 줄 알림.
 *  누름마다 번호(press). 마이크 허락을 기다리는 사이 떼면(up) 그 누름은 끝: 허락이 와도 트랙을 바로 끄고 녹음 · 보냄 0 (reviewer 17:48 · 뗀 뒤 9.7 초 녹음 → 로봇 이동을 막음) */
/** gate = 조종 화면의 지금 상태(답을 받는 순간 읽음) · 녹음을 뗀 뒤 브라우저가 끝을 알릴 때까지(onstop) 단추는 바쁨 (Codex A6 2차 P2) */
export function useVoice(id: string, say: (m: string) => void, real: boolean, gate?: VoiceGate) {
  useVoiceCommand(id, say, real, gate);   // 로봇 마이크가 들은 몸 명령도 이 조종 화면이 같은 길로(확인 창 없음 · lead 13:39)
  const [phase, setPhaseState] = useState<VoicePhase>('idle');
  const phaseRef = useRef<VoicePhase>('idle'), setPhase = (x: VoicePhase) => { phaseRef.current = x; setPhaseState(x); };
  const rec = useRef<{ r: MediaRecorder; stream: MediaStream; t: number; at: number; end?: number } | null>(null), live = useRef(true), sayRef = useRef(say), gateRef = useRef(gate);
  const fin = useRef(false);   // 뗐고 onstop 을 기다리는 중
  gateRef.current = gate;
  const press = useRef(0), held = useRef(false);
  sayRef.current = say;
  useEffect(() => () => { live.current = false; held.current = false; const x = rec.current; rec.current = null; x?.stream.getTracks().forEach((k) => k.stop()); if (x && x.r.state !== 'inactive') x.r.stop(); }, []);
  const send = async (blob: Blob) => {
    setPhase('send');
    const at = voiceAt(id);
    try { const v = await api.voice(id, blob); if (live.current) sayRef.current(applyVoice(id, v, (m) => { if (live.current) sayRef.current(m); }, real, at, gateRef.current)); }
    catch (e) { if (live.current && (e as ApiFail).code !== 'CANCELED') sayRef.current(voiceFail(e)); }
    finally { if (live.current) setPhase('idle'); }
  };
  const down = async () => {
    if (phaseRef.current !== 'idle' || rec.current) return;
    const me = ++press.current; held.current = true;
    dropVoiceDrive(id);   // 새로 말하기 시작 = 앞 말 이동 버림
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) { held.current = false; return say(VOICE_WHY.NO_RECORDER); }
    setPhase('listen');
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { if (press.current === me) { held.current = false; setPhase('idle'); say(VOICE_WHY.NO_MIC); } return; }
    // 허락을 기다리는 사이 뗐거나(held) 새로 눌렀거나(press) 화면이 사라졌으면 이 누름은 끝: 트랙만 끔
    if (!live.current || press.current !== me || !held.current) { stream.getTracks().forEach((k) => k.stop()); return; }
    let r: MediaRecorder;
    const parts: Blob[] = [];
    try { r = new MediaRecorder(stream); } catch { stream.getTracks().forEach((k) => k.stop()); held.current = false; setPhase('idle'); return say(VOICE_WHY.NO_RECORDER); }
    r.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
    r.onstop = () => {
      stream.getTracks().forEach((k) => k.stop()); clearTimeout(cur.t); fin.current = false;
      if (!live.current) return;
      if ((cur.end ?? performance.now()) - cur.at < VOICE_MIN_MS) { if (press.current === me) setPhase('idle'); return; }   // 너무 짧음 = 보내지 않음
      void send(new Blob(parts, { type: r.mimeType || parts[0]?.type || 'audio/webm' }));
    };
    const cur: { r: MediaRecorder; stream: MediaStream; t: number; at: number; end?: number } = { r, stream, at: performance.now(), t: window.setTimeout(() => up(), VOICE_MAX_MS - 300) };
    rec.current = cur;
    try { r.start(); } catch { rec.current = null; clearTimeout(cur.t); r.onstop = null; stream.getTracks().forEach((k) => k.stop()); held.current = false; setPhase('idle'); say(VOICE_WHY.NO_RECORDER); return; }   // 시작이 던지면 트랙 · 타이머 정리 (Codex A6 P2)
    hearEnd(stream, () => rec.current === cur, () => up());
  };
  const up = () => {
    held.current = false;
    const x = rec.current;
    if (!x) { if (phaseRef.current === 'listen' && !fin.current) setPhase('idle'); return; }   // 허락 기다리는 중에 뗌 = 그 누름 끝(다시 누를 수 있음) · 끝내는 중이면 그대로 바쁨
    rec.current = null; x.end = performance.now();   // 길이는 뗀 순간으로 잰다(onstop 이 늦게 와도 · Codex A6 2차 P2)
    if (x.r.state !== 'inactive') { fin.current = true; x.r.stop(); }
  };
  /** 한 번 누르면 듣기 켬 · 다시 누르면 끔(팀장 12/03 14:34 8 · 옛 누르고 있기). 말이 끝나면(hearEnd) 저절로 끔 */
  const toggle = () => { if (phaseRef.current === 'idle' && !rec.current) void down(); else if (phaseRef.current === 'listen') up(); };
  return { phase, down, up, toggle };
}
/** 말 끝 알기(팀장 14:34 8): 한 번 말소리(VOICE_SPEAK 넘음)가 난 뒤 VOICE_QUIET_MS 동안 조용하면 end. live() 가 거짓이 되면(뗌 · 끝) 멈춤. AudioContext 없으면 VOICE_MAX_MS 끝까지 */
export const VOICE_SPEAK = 0.12, VOICE_HUSH = 0.06, VOICE_QUIET_MS = 1200;
export function hearEnd(stream: MediaStream, live: () => boolean, end: () => void) {
  if (typeof AudioContext === 'undefined') return;
  let ctx: AudioContext;
  try { ctx = new AudioContext(); } catch { return; }
  const an = ctx.createAnalyser(); an.fftSize = 512;
  try { ctx.createMediaStreamSource(stream).connect(an); } catch { void ctx.close().catch(() => {}); return; }
  const buf = new Uint8Array(an.fftSize);
  let spoke = false, quiet = 0;   // quiet = 말소리 뒤 조용한 시간(ms · 틱 100 ms 씩)
  const t = window.setInterval(() => {
    if (!live()) { clearInterval(t); void ctx.close().catch(() => {}); return; }
    an.getByteTimeDomainData(buf);
    const v = micLevel(buf);
    if (v > VOICE_SPEAK) { spoke = true; quiet = 0; } else if (spoke && v < VOICE_HUSH && (quiet += 100) >= VOICE_QUIET_MS) { clearInterval(t); void ctx.close().catch(() => {}); end(); }
  }, 100);
}

/** 로봇 마이크 몸 명령(실기 설치 길 · 서버 → 조종권 쥔 화면 연결 하나 · contracts ScreenVoiceCommand · apps/server VOICE-ONB-WEB-NOTE).
 *  lead 13:39: 확인 창 없이 바로 실행 · 정지는 언제나 바로. 실행은 앱 마이크와 같은 applyVoice(같은 조종 틱 · 같은 관문 · 같은 거절 글),
 *  보일 글만 「로봇이 들은 말」 로. lease 가 다르면 rt 가 버린다(onVoiceCommand). 입력원 스위치(source='voice') 는 그 단위가 합쳐진 뒤 */
export const robotHeard = (t: string) => `로봇이 들은 말: 「${t.trim() || '없음'}」`;
export function runVoiceCommand(id: string, v: VoiceResult, say: (m: string) => void, real: boolean, gate?: VoiceGate) {
  const h = heard(v.transcript), re = (m: string) => (m.startsWith(h) ? robotHeard(v.transcript) + m.slice(h.length) : m);
  say(re(applyVoice(id, v, (m) => say(re(m)), real, undefined, gate)));
}
/** 조종 화면(useVoice 를 부르는 곳: PC 로봇 탭 · 폰 조종)이 붙는 동안 그 로봇의 로봇 마이크 명령을 받는다 */
export function useVoiceCommand(id: string, say: (m: string) => void, real: boolean, gate?: VoiceGate) {
  const cur = useRef({ say, real, gate });
  cur.current = { say, real, gate };
  useEffect(() => {
    let live = true;
    const off = rt.onVoiceCommand(id, (v) => { const c = cur.current; runVoiceCommand(id, v, (m) => { if (live) cur.current.say(m); }, c.real, c.gate); });
    return () => { live = false; off(); };
  }, [id]);
}

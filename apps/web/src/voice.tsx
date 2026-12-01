// 말하기 (A6 · 계약 VoiceResult · 서버 POST /robots/{id}/voice, threadfin 71d4f1d8). PC 로봇 탭 · 폰 조종 화면이 같이 쓴다.
// 누르는 동안 녹음(MediaRecorder · 10 초 상한) → 뗀 순간 서버로 → 들린 글과 결과 한 줄.
// 정지: 서버가 이미 STOP 을 걸었다. 화면도 기존 rt.stop 을 한 번 더 보낸다(정지는 겹쳐도 안전 · 정지 줄이 기존 길로 뜸).
// 이동: 기존 조종 틱(serverdrive · drive 의 rt.cmd 50 ms)이 duration_s 동안 이 축을 쓰고 그 뒤 0. STOP · 새 말 · 손 입력이 오면 버린다.
// 임무 재개 · 복귀 = ScreenRunControl(rt.run) · 앉기 · 일어서기 = ScreenPosture(rt.posture). 조종권이 없으면 기존 안내 글.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiFail, voiceFeature } from './api';
import { rt } from './rt';
import { ACT_NEED_LEASE } from './robotact';
import { command, type Tok } from './serverdrive';
import type { VoiceCommand, VoiceResult } from '../../contracts/ts';

export const VOICE_MAX_MS = 10_000;
export const VOICE_NAME: Partial<Record<VoiceCommand, string>> = {
  forward: '앞으로', back: '뒤로', left: '왼쪽 옆걸음', right: '오른쪽 옆걸음', turn_left: '왼쪽으로 돌기', turn_right: '오른쪽으로 돌기',
  turn_around: '뒤로 돌기', stop: '정지', resume: '재개', return: '복귀', sit: '앉기', stand: '일어서기',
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

/** 서버가 말하기를 지원할 때만 단추를 보인다(features.voice) */
export const useVoiceOn = () => useSyncExternalStore(voiceFeature.sub, voiceFeature.get);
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
    return rt.run(id, v.run_op, { run_id: run.run_id }) === false ? `${h} · ${name}: 서버 연결을 확인하세요` : `${h} · ${name}을 보냈습니다`;
  }
  if (v.posture) {
    if (!l.lease) return `${h} · ${name}: ${ACT_NEED_LEASE}`;
    let sent = false, why: string | null = null;
    rt.posture(id, v.posture, (w) => { if (sent) { if (w) late(`${h} · ${name}: ${w}`); } else why = w; });   // 서버 답은 보통 늦게 온다
    sent = true;
    return why ? `${h} · ${name}: ${why}` : `${h} · ${name}을 보냈습니다`;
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
    try { r.start(); } catch { rec.current = null; clearTimeout(cur.t); r.onstop = null; stream.getTracks().forEach((k) => k.stop()); held.current = false; setPhase('idle'); say(VOICE_WHY.NO_RECORDER); }   // 시작이 던지면 트랙 · 타이머 정리 (Codex A6 P2)
  };
  const up = () => {
    held.current = false;
    const x = rec.current;
    if (!x) { if (phaseRef.current === 'listen' && !fin.current) setPhase('idle'); return; }   // 허락 기다리는 중에 뗌 = 그 누름 끝(다시 누를 수 있음) · 끝내는 중이면 그대로 바쁨
    rec.current = null; x.end = performance.now();   // 길이는 뗀 순간으로 잰다(onstop 이 늦게 와도 · Codex A6 2차 P2)
    if (x.r.state !== 'inactive') { fin.current = true; x.r.stop(); }
  };
  return { phase, down, up };
}

// 말하기 (A6 · 계약 VoiceResult · 서버 POST /robots/{id}/voice, threadfin 71d4f1d8). PC 로봇 탭 · 폰 조종 화면이 같이 쓴다.
// 누르는 동안 녹음(MediaRecorder · 10 초 상한) → 뗀 순간 서버로 → 들린 글과 결과 한 줄.
// 정지: 서버가 이미 STOP 을 걸었다. 화면도 기존 rt.stop 을 한 번 더 보낸다(정지는 겹쳐도 안전 · 정지 줄이 기존 길로 뜸).
// 이동: 기존 조종 틱(serverdrive · drive 의 rt.cmd 50 ms)이 duration_s 동안 이 축을 쓰고 그 뒤 0. STOP · 새 말 · 손 입력이 오면 버린다.
// 임무 재개 · 복귀 = ScreenRunControl(rt.run) · 앉기 · 일어서기 = ScreenPosture(rt.posture). 조종권이 없으면 기존 안내 글.
import { useEffect, useRef, useState } from 'react';
import { api, ApiFail } from './api';
import { rt } from './rt';
import { ACT_NEED_LEASE } from './robotact';
import type { VoiceCommand, VoiceResult } from '../../contracts/ts';

export const VOICE_MAX_MS = 10_000;
export const VOICE_NAME: Record<VoiceCommand, string> = {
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

/** 말로 받은 이동(로봇마다 하나). 틱이 voiceAxes 로 읽는다 */
type Drive = { axes: [number, number, number]; until: number; stopN: number | null };
const drives = new Map<string, Drive>();
const nowMs = () => performance.now();
export function startVoiceDrive(id: string, axes: number[], seconds: number) {
  drives.set(id, { axes: [axes[0] ?? 0, axes[1] ?? 0, axes[2] ?? 0], until: nowMs() + Math.max(0, seconds) * 1000, stopN: rt.get(id).stop?.n ?? null });
}
export const dropVoiceDrive = (id: string) => { drives.delete(id); };
/** 지금 쓸 말 이동 축 [전후, 옆, 돌기] · 없으면 null. 시간이 지났거나 그 뒤 STOP 이 나갔으면 버린다 */
export function voiceAxes(id: string): [number, number, number] | null {
  const d = drives.get(id);
  if (!d) return null;
  if (nowMs() >= d.until || (rt.get(id).stop?.n ?? null) !== d.stopN) { drives.delete(id); return null; }
  return d.axes;
}

/** 서버 답 하나를 기존 길로 옮기고 보일 글을 돌려준다 */
export function applyVoice(id: string, v: VoiceResult, late: (m: string) => void = () => {}): string {
  const h = heard(v.transcript);
  dropVoiceDrive(id);   // 새 말이 오면 앞 말 이동은 버림
  if (!v.command) return h;
  const name = VOICE_NAME[v.command] ?? v.command;
  if (v.command === 'stop') { rt.stop(id); return `${h} · 정지${v.stop_delivered === false ? ' · 서버가 로봇에 닿았는지 확인하지 못했습니다' : '를 걸었습니다'}`; }
  const l = rt.get(id);
  if (v.drive) {
    if (!l.lease) return `${h} · ${name}: ${ACT_NEED_LEASE}`;
    startVoiceDrive(id, v.drive.axes, v.drive.duration_s);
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

export function voiceFail(e: unknown): string {
  const f = e as ApiFail;
  if (f?.status === 415) return VOICE_WHY[415];
  if (f?.status === 413) return VOICE_WHY[413];
  if (f?.code === 'VOICE_AUDIO_INVALID' || f?.code === 'VOICE_UNAVAILABLE' || f?.code === 'VOICE_BUSY') return VOICE_WHY[f.code];
  return f?.message || VOICE_WHY.FAIL;
}

export type VoicePhase = 'idle' | 'listen' | 'send';
/** 누르는 동안 듣기. down · up 을 단추에 붙인다. say = 화면의 한 줄 알림 */
export function useVoice(id: string, say: (m: string) => void) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const rec = useRef<{ r: MediaRecorder; stream: MediaStream; t: number } | null>(null), live = useRef(true), sayRef = useRef(say);
  sayRef.current = say;
  useEffect(() => () => { live.current = false; const x = rec.current; rec.current = null; x?.stream.getTracks().forEach((k) => k.stop()); if (x && x.r.state !== 'inactive') x.r.stop(); }, []);
  const send = async (blob: Blob) => {
    setPhase('send');
    try { const v = await api.voice(id, blob); if (live.current) sayRef.current(applyVoice(id, v, (m) => { if (live.current) sayRef.current(m); })); }
    catch (e) { if (live.current && (e as ApiFail).code !== 'CANCELED') sayRef.current(voiceFail(e)); }
    finally { if (live.current) setPhase('idle'); }
  };
  const down = async () => {
    if (phase !== 'idle' || rec.current) return;
    dropVoiceDrive(id);   // 새로 말하기 시작 = 앞 말 이동 버림
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return say(VOICE_WHY.NO_RECORDER);
    setPhase('listen');
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { setPhase('idle'); return say(VOICE_WHY.NO_MIC); }
    if (!live.current) { stream.getTracks().forEach((k) => k.stop()); return; }
    const r = new MediaRecorder(stream), parts: Blob[] = [];
    r.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
    r.onstop = () => { stream.getTracks().forEach((k) => k.stop()); clearTimeout(cur.t); if (live.current) void send(new Blob(parts, { type: r.mimeType || parts[0]?.type || 'audio/webm' })); };
    const cur = { r, stream, t: window.setTimeout(() => up(), VOICE_MAX_MS - 300) };
    rec.current = cur; r.start();
  };
  const up = () => { const x = rec.current; if (!x) return; rec.current = null; if (x.r.state !== 'inactive') x.r.stop(); };
  return { phase, down, up };
}

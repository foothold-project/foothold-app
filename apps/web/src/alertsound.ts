// 알림 소리 (설정 › 알림 › 소리 = 조직 설정 alert_sound · REMAINING 6 · 12/05).
// 종이 새로 받은 안 읽은 알림 가운데 사건 등급이 INFO 가 아닌 것 (WARN 주의 · ERROR 위험) 이 있으면 한 번 울린다.
// 저장소 · foothold-brand · 시안에 소리 파일이 없어 WebAudio 로 짧은 두 음을 낸다 (파일이 생기면 beep 만 바꾼다).
import type { Event, Notification } from '../../contracts/ts';
import { api } from './api';

const done = new Set<string>();   // 한 알림은 한 번만 (종이 둘 떠도 겹쳐 울리지 않게)
let ctx: AudioContext | null = null;

/** 두 음 (880 Hz → 660 Hz · 0.16 초씩). 브라우저가 소리를 막으면 (사용자 동작 전) 조용히 넘어간다 */
export function beep() {
  try {
    if (typeof AudioContext === 'undefined') return;
    ctx ??= new AudioContext();
    void ctx.resume?.();
    const t0 = ctx.currentTime;
    [880, 660].forEach((hz, i) => {
      const o = ctx!.createOscillator(), g = ctx!.createGain(), t = t0 + i * 0.18;
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g).connect(ctx!.destination);
      o.start(t); o.stop(t + 0.17);
    });
  } catch { /* 소리 장치 없음 */ }
}

/** fresh = 이번 받기에서 처음 본 안 읽은 알림. 울렸으면 true. 설정 · 사건은 그때 서버에 묻는다 (스위치를 바꾸면 다음 알림부터) */
export async function soundFor(fresh: readonly Notification[], cancel?: AbortSignal, play: () => void = beep): Promise<boolean> {
  const ids = [...new Set(fresh.filter((n) => n.event_id && !done.has(n.id)).map((n) => (done.add(n.id), n.event_id!)))];
  if (!ids.length) return false;
  try {
    if ((await api.settings(cancel)).alert_sound !== true) return false;
  } catch { return false; }
  const got = await Promise.allSettled(ids.slice(0, 5).map((id) => api.event(id, cancel)));
  if (!got.some((r) => r.status === 'fulfilled' && (r.value as Event).severity?.toUpperCase() !== 'INFO')) return false;
  play();
  return true;
}

/** 시험용: 울린 기록 비우기 */
export const resetSound = () => { done.clear(); };

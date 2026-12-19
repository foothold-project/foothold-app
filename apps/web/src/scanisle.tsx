// 스캔 둔 채 다른 탭에 있을 때 위쪽 가운데 알림(팀장 12/04 18:21 · 시안 scan-ux-1808 2 · 3).
// 초록 = 「● 지도 스캔 중 · 로봇 · 층 · 경과 · 돌아가기」, 5 분 넘게 걸은 거리 · 점 수가 그대로이거나 스캔이 스스로 멈추면 같은 자리 노랑.
// 값은 서버 지도 만들기 진행(GET /robots/{id}/slam)만. 스캔이 끝나면(진행 상태가 스캔 중이 아님) 화면 밖에서 쥐던 조종권을 놓는다(scanTrip.unhold).
// 자리 = 머리줄(64) 가운데 빈 칸 · 모든 탭 같은 자리 · 아래 탭 내용(관제 거르기 줄 등)과 겹치지 않음(팀장 검토 18:49).
// 모양은 앱의 한 줄 알림(.line1 ok · amb · proto/u11.css) 그대로.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MappingProgress } from '../../contracts/ts';
import { api } from './api';
import { scanBusy, scanTrip } from './scanbusy';

/** 경과 시간 글(mapmake clock 과 같은 꼴 · App 이 부르는 이 파일은 mapmake 를 부르지 않음: 순환 import 로 폰 스캔의 clock 이 비던 것) */
const two = (n: number) => String(n).padStart(2, '0');
const clock = (s: number) => { const t = Math.max(0, Math.floor(s)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60; return h ? `${h}:${two(m)}:${two(t % 60)}` : `${two(m)}:${two(t % 60)}`; };
/** 움직임 없음 문턱(시안 3 「5 분 넘게」) */
export const STILL_MS = 5 * 60_000;
const POLL_MS = 2000;
const ACTIVE = new Set(['STARTING', 'RUNNING', 'UNKNOWN']);
export const ISLE_GO = '돌아가기', ISLE_ON = '지도 스캔 중', ISLE_STILL = '스캔이 5 분째 멈춰 있습니다', ISLE_ENDED = '스캔이 멈췄습니다';

/** 진행 한 번 → 알림 판정(시험용 순수 함수). last = 앞서 본 걸음 · 점과 그때 시각 */
export function isleState(p: MappingProgress | null | undefined, last: { d: number; n: number; at: number } | null, now: number) {
  if (p === undefined) return { tone: 'ok' as const, text: ISLE_ON, last };
  if (!p || !ACTIVE.has(p.status)) return { tone: 'warn' as const, text: ISLE_ENDED, last, ended: true };
  const d = typeof p.distance_m === 'number' ? p.distance_m : 0, n = typeof p.point_count === 'number' ? p.point_count : 0;
  const moved = !last || Math.abs(d - last.d) >= 0.2 || n > last.n;
  const next = moved ? { d, n, at: now } : last;
  return { tone: now - next.at > STILL_MS ? 'warn' as const : 'ok' as const, text: now - next.at > STILL_MS ? ISLE_STILL : ISLE_ON, last: next };
}

/** away = 지금 위쪽 탭이 지도 탭이 아님(지도 탭 안 층 화면은 그 층 스캔 상태를 이미 보임 · 시안 「다른 탭에 있는 동안」) */
export function ScanIsle({ away }: { away: boolean }) {
  const t = useSyncExternalStore(scanBusy.sub, scanTrip.get), here = useSyncExternalStore(scanBusy.sub, scanTrip.here) || !away;
  const [p, setP] = useState<MappingProgress | null | undefined>(undefined), last = useRef<{ d: number; n: number; at: number } | null>(null), [, tick] = useState(0);
  const robot = t?.robot ?? '';
  useEffect(() => () => scanTrip.end(), []);   // 앱이 내려감(로그아웃) = 화면 밖 조종권도 놓음
  useEffect(() => { setP(undefined); last.current = null; }, [robot]);
  useEffect(() => {
    if (!robot || here) return undefined;
    let live = true;
    const look = () => api.slam(robot).then((x) => { if (live) setP(x); }, () => undefined);   // 못 받음 = 앞 값 그대로(끊김으로 끝을 짐작하지 않음)
    void look(); const k = setInterval(() => { void look(); tick((x) => x + 1); }, POLL_MS);
    return () => { live = false; clearInterval(k); };
  }, [robot, here]);
  const s = isleState(p, last.current, Date.now());
  last.current = s.last;
  const ended = 'ended' in s && s.ended;
  useEffect(() => { if (ended && !here && scanTrip.held()) scanTrip.unhold(); }, [ended, here]);   // 스스로 멈춘 스캔 = 화면 밖에서 쥐던 조종권을 놓음
  if (!t || here) return null;
  const el = p && typeof p.elapsed_s === 'number' ? clock(p.elapsed_s) : clock((Date.now() - t.at) / 1000);
  const back = () => { if (ended) scanTrip.set(null); location.hash = t.href; };
  return <div className={`line1 ${s.tone === 'warn' ? 'amb' : 'ok'}`} role="status" data-scan-isle={s.tone === 'warn' ? (ended ? 'ended' : 'still') : 'on'}
    style={{ position: 'absolute', left: '50%', top: '12px', transform: 'translateX(-50%)', zIndex: 46, height: '40px', borderRadius: '999px', padding: '0 6px 0 16px', gap: '10px', whiteSpace: 'nowrap', cursor: 'pointer', backdropFilter: 'blur(12px)' }}
    onClick={back}>
    <span aria-hidden="true" style={{ width: '8px', height: '8px', borderRadius: '50%', background: s.tone === 'warn' ? '#f2b705' : '#00c389', boxShadow: `0 0 0 4px ${s.tone === 'warn' ? 'rgba(242,183,5,.2)' : 'rgba(0,195,137,.2)'}` }} />
    <b>{s.text}</b>
    <small translate="no">{[t.name, t.place, s.tone === 'warn' ? '' : el].filter(Boolean).join(' · ')}</small>
    <button type="button" className={s.tone === 'warn' ? 'btns' : 'btnp'} style={{ height: '32px', padding: '0 14px', borderRadius: '999px', fontSize: '13px' }} data-scan-isle-go onClick={(e) => { e.stopPropagation(); back(); }}>{ISLE_GO}</button>
  </div>;
}

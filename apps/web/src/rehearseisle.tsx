// 하루 모의 실행을 둔 채 다른 탭에 있을 때 위쪽 가운데 알림(팀장 12/05 19:46 · 조정 20:25: 스캔 중 알림과 같은 틀 · scanisle.tsx).
// 재생 시계는 이 모듈이 쥔다(벽시계 기준): 임무 탭을 떠나도 진행이 이어지고, 돌아오면 그 자리에서 다시 그린다.
// 진행 중 = 「● 하루 모의 실행 중 · 지도 · 40 %」 + 돌아가기, 끝 = 「모의 실행 끝 · 예행 보고서 저장」 + 예행 보고서 보기.
import { useEffect, useState, useSyncExternalStore } from 'react';

/** 한 하루 모의 실행의 재생 상태. t = w0 때의 모의 시각 · running 이면 지금 모의 시각 = t + (지금 - w0) × speed(끝에서 멈춤) */
export type DayRun = { floor: string; map: string; t0: number; end: number; t: number; w0: number; speed: number; running: boolean; reportId: string | null;
  /** 「이대로 배정」 대상: 저장한 보고서의 scope.slot_ids · 그때 오른쪽 입력 칸(돌아와도 이 범위로만 · Codex VERIFY-UIOWNER2 막음 1 · 2) */ scope?: string[]; draft?: import('../../contracts/ts').ScheduleSlot | null;
  /** 저장한 보고서 그대로(돌아와도 최신 일정으로 다시 계산하지 않음 · Codex VERIFY-UIOWNER2 재검수 막음 2) */ report?: import('./screens/rehearsereport').MissionReport;
  /** 이 보고서로 이미 확정한 칸 id(돌아와도 다시 제안하지 않음 · Codex 06:50 막음) */ done?: string[] };
let cur: DayRun | null = null;
const subs = new Set<() => void>();
const emit = () => { for (const f of subs) f(); };
export const dayRun = {
  get: () => cur,
  set: (v: DayRun | null) => { cur = v; emit(); },
  sub: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
  /** 지금 모의 시각 */
  now: (r: DayRun, wall = Date.now()) => (r.running ? Math.min(r.end, r.t + (wall - r.w0) * r.speed) : r.t),
};
export const dayPct = (r: DayRun, wall = Date.now()) => Math.floor(Math.min(1, Math.max(0, (dayRun.now(r, wall) - r.t0) / Math.max(1, r.end - r.t0))) * 100);
/** 기록 탭 예행 보고서 쪽에서 이 보고서를 엶(missionreport openInHistory 와 같은 열쇠 · 이미 기록 탭이면 알림 사건으로) */
export const OPEN_EVENT = 'fh:open-report';
export const openReport = (id: string) => {
  try { sessionStorage.setItem('fh.mission-report.open', id); } catch { /* 못 두면 기록 탭은 목록 */ }
  if (location.hash.startsWith('#/history')) dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id })); else location.hash = '#/history';
};
/** 알림 「돌아가기」 로 임무 탭에 옴 = 첫 화면이 아니라 그 모의 실행 재생 화면을 바로 엶(Codex 12/05 21:42 막음 B · missionsu6 첫 화면) */
export const dayBack = { want: false };
/** 임무 탭이 처음 그릴 때: 「돌아가기」 로 왔고 모의 실행이 남아 있으면 그 층 · 아니면 null(저장 요청 없음 · 같은 dayRun 을 이어 그림) */
export const dayBackFloor = () => (dayBack.want ? dayRun.get()?.floor ?? null : null);
export const RISLE_ON = '하루 모의 실행 중', RISLE_DONE = '모의 실행 끝 · 예행 보고서 저장', RISLE_GO = '돌아가기', RISLE_OPEN = '예행 보고서 보기';

/** away = 지금 위쪽 탭이 임무 탭이 아님. open = 예행 보고서를 기록 탭에서 열기(missionreport openInHistory) */
export function RehearseIsle({ away, open }: { away: boolean; open: (id: string) => void }) {
  const r = useSyncExternalStore(dayRun.sub, dayRun.get);
  const [, tick] = useState(0);
  const live = !!r && away && r.running && dayRun.now(r) < r.end;
  useEffect(() => { if (!live) return undefined; const k = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(k); }, [live]);
  if (!r || !away) return null;
  const done = dayRun.now(r) >= r.end, pct = dayPct(r);
  if (!done && !r.running) return null;   // 멈춰 둔 것은 알리지 않음(임무 탭에 돌아가면 그대로)
  const go = () => { if (done) { dayRun.set(null); if (r.reportId) open(r.reportId); } else { dayBack.want = true; location.hash = '#/missions'; } };
  return <div className="line1 ok" role="status" data-day-isle={done ? 'done' : 'on'}
    style={{ position: 'absolute', left: '50%', top: '12px', transform: 'translateX(-50%)', zIndex: 46, height: '40px', borderRadius: '999px', padding: '0 6px 0 16px', gap: '10px', whiteSpace: 'nowrap', cursor: 'pointer', backdropFilter: 'blur(12px)' }}
    onClick={go}>
    <span aria-hidden="true" style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#00c389', boxShadow: '0 0 0 4px rgba(0,195,137,.2)' }} />
    <b>{done ? RISLE_DONE : RISLE_ON}</b>
    <small translate="no">{done ? r.map : `${r.map} · ${pct} %`}</small>
    <button type="button" className="btnp" style={{ height: '32px', padding: '0 14px', borderRadius: '999px', fontSize: '13px' }} data-day-isle-go onClick={(e) => { e.stopPropagation(); go(); }}>{done ? RISLE_OPEN : RISLE_GO}</button>
  </div>;
}

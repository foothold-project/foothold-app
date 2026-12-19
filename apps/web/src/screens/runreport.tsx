// 실행 기록 보기(u15_3 중 지금 계약으로 되는 것): 끝난 · 도는 실행 한 건의 실제 값만.
// 실행 = GET /runs/{id}/history(이름 · 상태 · 시작 · 끝), 지점 = GET /events?run_id= 의 RUN_WAYPOINT_ARRIVED · RECORDED 사건(도착 시각 · 단계 결과).
// 예상(걸린 시간 · 배터리 · 작업별)은 계약에 없어 「예상 값은 서버에 아직 없음」 한 줄만 쓰고 수를 짓지 않는다.
import { useEffect, useRef, useState } from 'react';
import type { Event as Ev, RunHistory, RunStepResult } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import { RUN_STATUS } from '../run';
import type { Robot, User } from '../fake';
import { RecordedRouteRecovery } from './missionrun';
import './records.css';

type Got<T> = { ok: T } | { why: string } | null;
type Evs = { items: Ev[]; cut: boolean };
const fail = (e: unknown) => (e instanceof ApiFail ? e.message : '서버에 닿지 못했습니다. 잠시 뒤 다시 시도하세요.');
/** 한 실행의 사건을 끝까지(쪽 상한 20 × 100 건) */
export const PAGES = 20, PER = 100;
export const clock = (at: string) => new Date(at).toTimeString().slice(0, 8);
const day = (at: string, n = 8) => { const d = new Date(at); return `${d.getMonth() + 1}/${d.getDate()} ${clock(at).slice(0, n)}`; };
/** 시작 ~ 끝: 끝이 다른 날(현지)이면 끝에도 날짜 */
export const span = (a: string, b: string, n = 8) => `${day(a, n)} ~ ${new Date(a).toDateString() === new Date(b).toDateString() ? clock(b).slice(0, n) : day(b, n)}`;
/** 걸린 시간: 한 시간 아래 «M 분 S 초», 넘으면 «H 시간 M 분» */
export const took = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h} 시간 ${m} 분` : `${m} 분 ${s % 60} 초`;
};
export type Stop = { idx: number; name: string; arrived?: string; results?: { mode?: string; steps?: RunStepResult[] } };
/** 지점 줄(지점 번호 순): 도착 사건 · 결과 사건을 idx 로 모은다. 같은 idx 가 또 오면 먼저 온 것(도착)을 둔다 */
export function stops(evs: Ev[]): Stop[] {
  const by = new Map<number, Stop>();
  for (const e of [...evs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const d = (e.data ?? {}) as Record<string, unknown>, idx = d.idx;
    if (typeof idx !== 'number' || (e.code !== 'RUN_WAYPOINT_ARRIVED' && e.code !== 'RUN_WAYPOINT_RECORDED')) continue;
    const s = by.get(idx) ?? { idx, name: typeof d.mission_name === 'string' ? d.mission_name : '' };
    if (e.code === 'RUN_WAYPOINT_ARRIVED') s.arrived ??= e.at;
    else s.results = (d.results ?? {}) as Stop['results'];
    by.set(idx, s);
  }
  return [...by.values()].sort((a, b) => a.idx - b.idx);
}
/** RUN_WAYPOINT_SKIPPED 의 까닭(지점 할 일은 안 돎). HANDOVER = 앞 로봇의 남은 지점을 이어받아 그 앞 지점부터 시작하지 않음(에이전트 scenario_run start_reason) */
export const SKIP_WHY: Record<string, string> = { MANUAL_CONTROL: '멈춘 동안 사람 조종으로 이미 닿은 지점이라 할 일 안 함', OPERATOR_RETURN: '복귀를 눌러 가지 않음', OPERATOR_SELECTED: '이어 갈 지점을 골라 가지 않음', ROUTE_RECOVERY: '길이 막혀 빠져나오고 다시 찾아도 닿지 못해 건너뜀', HANDOVER: '이어받은 임무라 앞 로봇 몫 지점은 가지 않음' };
/** 보고서 지점 줄에 RUN_WAYPOINT_SKIPPED(까닭) 지점을 더한다(stops 는 다른 화면 저장 값이라 그대로) */
export function withSkips(list: Stop[], evs: Ev[]): (Stop & { skip?: string })[] {
  const by = new Map<number, Stop & { skip?: string }>(list.map((s) => [s.idx, { ...s }]));
  for (const e of evs) { const d = (e.data ?? {}) as Record<string, unknown>; if (e.code !== 'RUN_WAYPOINT_SKIPPED' || typeof d.idx !== 'number') continue;
    const s = by.get(d.idx) ?? { idx: d.idx, name: typeof d.mission_name === 'string' ? d.mission_name : '' }; s.skip ??= typeof d.reason === 'string' ? d.reason : ''; by.set(d.idx, s); }
  return [...by.values()].sort((a, b) => a.idx - b.idx);
}
export const result = (r?: Stop['results']) => {
  if (!r) return '결과 기록 없음';
  if (r.mode !== 'EXECUTED') return '표시만 · 실행 단계 없음';
  // 근무조 순찰의 「운영자 확인 없음」 (CONFIRM_UNANSWERED) 은 실패가 아니라 다음 할 일로 간 기록: 따로 센다 (12/03 재검토 4)
  const all = r.steps ?? [], quiet = all.filter((x) => x.failure_code === 'CONFIRM_UNANSWERED'),
    bad = all.filter((x) => x.status === 'FAILED' && x.failure_code !== 'CONFIRM_UNANSWERED'), g = gasText(all);
  const head = bad.length ? `단계 ${all.length} 개 중 ${bad.length} 개 실패 · ${bad[0].failure_reason || bad[0].failure_code || '까닭 없음'}` : `단계 ${all.length} 개 마침`;
  return (quiet.length ? `${head} · 운영자 확인 없음 ${quiet.length} 개` : head) + (g ? ` · ${g}` : '');
};
/** 가스 측정 결과(GAS_MEASURE · 상위 · 가상 값, 서버 GasReading): 「가스 상위 · 가상 값 정상 · O2 20.9 % · CO 3 ppm …」. 판정 창 평균, 없으면 빈 글 */
type GasReading = { virtual?: boolean; level?: 'NORMAL' | 'WARN' | 'DANGER'; channels?: { gas: string; unit: string; avg: number }[] };
const GAS_LEVEL = { NORMAL: '정상', WARN: '주의', DANGER: '위험' } as const;
export function gasText(steps: readonly RunStepResult[]): string {
  const g = steps.map((x) => (x as { gas?: GasReading | null }).gas).find((x) => x && x.level);
  if (!g?.level) return '';
  const v = (g.channels ?? []).map((c) => `${c.gas} ${Number.isInteger(c.avg) ? c.avg : c.avg.toFixed(c.avg < 1 ? 2 : 1)} ${c.unit}`).join(' · ');
  return `가스 상위 · 가상 값 ${GAS_LEVEL[g.level]}${v ? ` · ${v}` : ''}`;
}

/** 한 실행의 머리(GET /runs/{id}/history) · 사건(GET /events?run_id) 받기 · 다시 받기 */
export function useRun(id: string, cancel?: AbortSignal) {
  const [run, setRun] = useState<Got<RunHistory>>(null), [evs, setEvs] = useState<Got<Evs>>(null), [again, setAgain] = useState(0), [head, setHead] = useState(0);
  useEffect(() => {
    let live = true;
    setRun(null);
    api.runHistory(id, cancel).then((r) => live && setRun({ ok: r }), (e) => live && setRun({ why: fail(e) }));
    return () => { live = false; };
  }, [id, head]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    setEvs(null);
    (async () => {
      const all: Ev[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < PAGES; i++) {
        const q = new URLSearchParams({ run_id: id, limit: String(PER) });
        if (cursor) q.set('cursor', cursor);
        const r = await api.events(q, cancel);
        all.push(...r.items); cursor = r.next_cursor;
        if (!cursor) break;
      }
      return { items: all, cut: !!cursor };   // 쪽 상한을 다 쓰고도 더 있으면 잘렸다고 알린다
    })().then((x) => live && setEvs({ ok: x }), (e) => live && setEvs({ why: fail(e) }));
    return () => { live = false; };
  }, [id, again]);   // eslint-disable-line react-hooks/exhaustive-deps
  return { run, evs, setAgain, setHead };
}

export function RunReport({ id, cancel, close, robotId, robots, user }: { id: string; cancel?: AbortSignal; close: () => void; robotId?: string; robots?: Robot[]; user?: User }) {
  const { run, evs, setAgain, setHead } = useRun(id, cancel);
  const title = useRef<HTMLElement>(null);
  useEffect(() => { title.current?.focus(); }, []);   // 열면 초점을 제목으로(표 아래에서 눌러도 보고서가 보이게). 닫을 때는 부른 쪽이 누른 단추로 돌려줌
  const r = run && 'ok' in run ? run.ok : null, list = evs && 'ok' in evs ? stops(evs.ok.items) : [];
  return <section className="lv-card rr-card" role="region" aria-label="실행 기록">
    <div className="fh-row"><b className="rr-title" tabIndex={-1} ref={title} data-run-title>실행 기록{r ? ` · ${r.scenario_name}` : ''}</b><span className="fh-grow" />
      <button type="button" className="btn" onClick={close}>닫기</button></div>
    {!run && <p className="lv-note" role="status">실행 기록을 받는 중…</p>}
    {run && 'why' in run && <p className="fh-msg" role="alert" data-run-head-why>실행 기록을 받지 못했습니다. {run.why} <button type="button" className="btn" onClick={() => setHead((n) => n + 1)}>다시 시도</button></p>}
    {r && <>
      <dl className="rr-sum">
        <div><dt>층</dt><dd>{r.floor_name}</dd></div>
        <div><dt>상태</dt><dd data-run-status>{RUN_STATUS[r.status] ?? r.status}</dd></div>
        <div><dt>시작 ~ 끝</dt><dd className="mono" data-run-span>{r.ended_at ? span(r.started_at, r.ended_at) : `${day(r.started_at)} ~ 끝나지 않음`}</dd></div>
        {r.ended_at && <div><dt>걸린 시간</dt><dd data-run-took>{took(Date.parse(r.ended_at) - Date.parse(r.started_at))}</dd></div>}
      </dl>
      <RecordedRouteRecovery run={r} events={evs && 'ok' in evs ? evs.ok.items : []} robotId={robotId} robots={robots} user={user} />
      <p className="lv-note" data-run-expect>예상 값은 서버에 아직 없음</p>
      {!evs && <p className="lv-note" role="status">지점 기록을 받는 중…</p>}
      {evs && 'why' in evs && <p className="fh-msg" role="alert" data-run-why>지점 기록을 받지 못했습니다. {evs.why} <button type="button" className="btn" onClick={() => setAgain((n) => n + 1)}>다시 시도</button></p>}
      {evs && 'ok' in evs && evs.ok.cut && <p className="lv-note" data-run-cut>사건이 많아 앞 {(PAGES * PER).toLocaleString('en-US')} 건만 보았습니다. 뒤 지점은 빠졌을 수 있습니다.</p>}
      {evs && 'ok' in evs && (list.length ? <div className="hs-wrap"><table className="hs-table" aria-label="지점별 실제">
        <thead><tr><th scope="col">지점</th><th scope="col">도착</th><th scope="col">구간 걸린 시간</th><th scope="col">결과</th></tr></thead>
        <tbody>{list.map((s, i) => { const from = i ? list[i - 1].arrived : r.started_at;
          return <tr key={s.idx}><td>{s.idx + 1}{s.name ? ` · ${s.name}` : ''}</td><td className="mono">{s.arrived ? clock(s.arrived) : '도착 기록 없음'}</td>
            <td>{s.arrived && from ? took(Date.parse(s.arrived) - Date.parse(from)) : '계산 못함'}</td><td>{result(s.results)}</td></tr>; })}</tbody>
      </table></div> : <p className="lv-note">이 실행에는 지점 기록이 없습니다.</p>)}
    </>}
  </section>;
}


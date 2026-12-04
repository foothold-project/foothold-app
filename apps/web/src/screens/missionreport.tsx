/** 예행 · 실제 임무 보고서 화면(팀장 12/02 19:16 승인 시안 report-sian-2 r1 · r2 · r3, 틀 proto u15_3).
 *  r1 RehearsalWin = 임무 탭 하루 모의 실행이 끝나면 뜨는 창 · r2 CompareBody = 기록 탭 「실행 기록 보기」 창 몸통 · r3 ReportPanel = 기록 탭 임무 묶음 아래 칸.
 *  꼴은 기록 탭 u15_3 창(.md · .kp · .tbl)을 그대로 쓰고(missionreport.css 가 같은 값을 .mrep 한 겹으로), 값은 rehearsereport 의 저장 형식에서 셈. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Event as Ev, RunHistory, ScheduleSlot } from '../../../contracts/ts';
import { api } from '../api';
import { batPct, type Robot, type User } from '../fake';
import { RecordedRouteRecovery } from './missionrun';
import { PAGES, PER, clock, result, span, stops, useRun } from './runreport';
import { RUN_STATUS } from '../run';
import { codeOf, nameIn } from './missionname';
import { LOW_BAT, SAME_S, SOURCE_TEXT, actualReport, compare, dayRows, findReports, firstLate, localDay, planFor, sideRows, storeReport, type MissionReport, type ReportRun, type SideRow } from './rehearsereport';
import './missionreport.css';

const two = (n: number) => String(n).padStart(2, '0');
export const hmOf = (iso: string) => { const d = new Date(iso); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
export const hmsOf = (iso: string) => new Date(iso).toTimeString().slice(0, 8);
/** 출발 뒤 초 → 「16 분 36 초」 */
export const minSec = (s: number) => `${Math.floor(s / 60)} 분 ${two(Math.round(s % 60))} 초`;
/** 차이 글: 30 초 안이면 「같음」, 아니면 +2.3 분 · −0.5 분 */
export const diffText = (d: number) => (Math.abs(d) <= SAME_S ? '같음' : `${d > 0 ? '+' : '−'}${(Math.abs(d) / 60).toFixed(1)} 분`);
const sign = (n: number, unit: string) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)} ${unit}`;
const X = <svg className="ic" viewBox="0 0 24 24" style={{ width: '20px', height: '20px' }} aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>;
export const DL = <svg className="ic" viewBox="0 0 24 24" style={{ width: '17px', height: '17px' }} aria-hidden="true"><path d="M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5" /></svg>;
const IC_W = <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true"><circle cx="12" cy="12" r="10" /><line x1="12" x2="12" y1="8" y2="12" /><line x1="12" x2="12.01" y1="16" y2="16" /></svg>;
const IC_I = <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg>;
const IC_R = <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }} aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></svg>;

/** 설명 칸 .kp 의 긴 글(시안 bold 15 px) */
const Note = ({ label, children, tone, k }: { label: string; children: ReactNode; tone?: 'next'; k?: string }) =>
  <div className={`kp mrep-note${tone ? ` ${tone}` : ''}`} data-rep-note={k}><span>{label}</span><b>{children}</b></div>;
const Kp = ({ label, v, s, up, k }: { label: string; v: ReactNode; s?: ReactNode; up?: boolean; k?: string }) =>
  <div className="kp" data-rep-kp={k}><span>{label}</span><b>{v}{s != null && s !== '' && <small className={up ? 'up' : undefined}>{s}</small>}</b></div>;
const Code = ({ c }: { c: string | null }) => (c ? <span className="mrep-code" translate="no">{c}</span> : null);

/* ── r1 예행 보고서 ── */

/** 예행 보고서 몸통(네 수치 · 임무 표 · 아래 둘). r1 창과 r3 칸(실행이 없을 때)이 같이 씀 */
export function DayBody({ report, scen, robot, draft = 0, max = 12, notes = true }: { report: MissionReport; scen: (id: string) => string; robot: (id: string) => string; /** 넣으려는(아직 일정에 없는) 출동 수 */ draft?: number;
  /** 표 줄 상한(r3 칸은 좁음) · 아래 두 칸 보이기 */ max?: number; notes?: boolean }) {
  const rows = dayRows(report), chk = (k: string) => report.checks.find((c) => c.key === k);
  const total = report.runs.reduce((a, x) => a + (x.minutes ?? 0), 0) / 60, low = Math.min(...report.runs.map((x) => x.end_battery_pct ?? 100));
  const dock = chk('DOCK_CROWD'), overlap = chk('OVERLAP'), lowN = chk('LOW_BATTERY');
  const names = report.runs.map((x) => scen(x.scenario_id));
  return <>
    <div className="mrep-kps">
      <Kp k="runs" label="출동 · 걸린 시간 합" v={`${report.runs.length} 번`} s={`${total.toFixed(1)} 시간`} />
      <Kp k="overlap" label="겹침 · 같은 길 2 m 안" v={`${overlap?.count ?? 0} 곳`} s={overlap?.count ? overlap.items[0]?.text : undefined} up={!!overlap?.count} />
      <Kp k="dock" label="충전소 입구 몰림 · 1 분 안" v={`${dock?.count ?? 0} 번`} s={dock?.count ? dock.items[0]?.text : undefined} up={!!dock?.count} />
      <Kp k="battery" label="끝 배터리 · 가장 낮음" v={report.runs.length ? `${batPct(low)} %` : '계산 전'} s={`${LOW_BAT} % 아래 ${lowN?.count ?? 0} 번`} up={!!lowN?.count} />
    </div>
    <div className="mrep-tblbox"><table className="tbl" aria-label="임무별 예행"><thead><tr><th>임무</th><th className="n">횟수</th><th className="n">한 번</th><th className="n">길이</th><th className="n">끝 배터리</th><th>로봇</th><th className="n">처음 ~ 끝</th></tr></thead>
      <tbody>{rows.slice(0, max).map((r) => { const n = scen(r.scenario_id), c = codeOf(n), t = nameIn(n, names).title;
        return <tr key={r.scenario_id} data-rep-day={r.scenario_id}><td><Code c={c.code} /><span translate="no">{t}</span></td><td className="n">{r.count} 번</td><td className="n">{r.minutes != null ? `${r.minutes} 분` : '계산 전'}</td>
          <td className="n">{r.walk_m != null ? `${Math.round(r.walk_m).toLocaleString('en-US')} m` : '계산 전'}</td><td className={`n${r.low_battery != null && r.low_battery < LOW_BAT ? ' up' : ''}`}>{r.low_battery != null ? `${batPct(r.low_battery)} %` : '계산 전'}</td>
          <td className="mu" translate="no">{r.robots.map(robot).sort().join(' · ')}</td><td className="n mu">{hmOf(r.first)} ~ {r.last ? hmOf(r.last) : '끝 모름'}</td></tr>; })}
        {rows.length > max && <tr><td colSpan={7} className="mu" data-rep-more>나머지 임무 {rows.length - max} 개는 임무 탭 예행 보고서 창에서 봅니다.</td></tr>}
        {!rows.length && <tr><td colSpan={7} className="mu">이 지도에 오늘 일정이 없어 돌린 출동이 없습니다. 임무 탭에서 일정을 넣고 다시 돌리세요.</td></tr>}</tbody></table></div>
    {notes && <div className="mrep-notes">
      <Note k="after" label="실제 임무가 끝나면">같은 양식으로 실제 임무 보고서가 생기고, 지점마다 이 예행과 맞대어 기록 탭에서 봅니다.</Note>
      <Note k="basis" label="이 예행의 근거">오늘 일정 {report.runs.length - draft} 건{draft ? `과 넣으려는 ${draft} 건` : ''} · 임무 지점 · 걷기 모드 속도 (시뮬에서 잰 값). 넘어짐 같은 물리 점검과 지점별 늦어짐은 재지 않았습니다.</Note>
    </div>}
  </>;
}
/** r1 창: 하루 모의 실행이 끝나면(임무 탭). 「기록 탭에서 보기」 = 기록 탭 임무 묶음 · 아래 칸에 이 예행 */
export function RehearsalWin({ report, mapName, scen, robot, draft, saved, close, toHistory }: { report: MissionReport; mapName: string; scen: (id: string) => string; robot: (id: string) => string; draft: number;
  /** 저장된 곳: 서버 · 이 브라우저만 · 못 함 */ saved: 'server' | 'local' | 'none' | null; close: () => void; toHistory: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [close]);
  const d = new Date(`${report.scope.day}T00:00:00`), robots = new Set(report.runs.map((x) => x.robot_id)).size;
  const first = report.runs.map((x) => x.start).sort()[0], last = report.runs.map((x) => x.end).filter((x): x is string => !!x).sort().pop();
  const nextDay = first && last && localDay(Date.parse(last)) !== localDay(Date.parse(first));
  return <div className="mrep" data-rehearsal-report={report.id}><div className="dim" onClick={close} />
    <div className="md" role="dialog" aria-label="예행 보고서" style={{ left: '270px', top: '150px', width: '1380px', padding: '30px 36px 32px' }}>
      <div className="mrep-head"><div><h2 tabIndex={-1} ref={title}>예행 보고서 · <span translate="no">{mapName}</span> · {d.getMonth() + 1}월 {d.getDate()}일 하루</h2>
        <div className="sb">오늘 하루 모의 실행 · 로봇 {robots} 대 · 출동 {report.runs.length} 번{draft ? ` (넣으려는 임무 ${draft} 건 포함)` : ''}{first ? ` · ${hmOf(first)} ~ ${nextDay ? '다음 날 ' : ''}${last ? hmOf(last) : ''}` : ''} · 실제 임무 보고서와 같은 양식</div>
        {saved && saved !== 'server' && <div className="sb up" role="status" data-report-where>{saved === 'local' ? '서버에 저장 자리가 아직 없어 이 브라우저에만 두었습니다. 같은 브라우저 기록 탭에서 봅니다.' : '저장하지 못했습니다. 브라우저 저장 공간을 확인하세요.'}</div>}</div>
        <div className="mrep-btns"><button type="button" className="btns mrep-btn" onClick={toHistory} data-report-history>기록 탭에서 보기</button>
          <button type="button" aria-label="닫기" className="mrep-x" onClick={close} data-report-close>{X}</button></div></div>
      <DayBody report={report} scen={scen} robot={robot} draft={draft} />
    </div></div>;
}
/** 기록 탭에서 열 보고서(r1 「기록 탭에서 보기」 → 기록 탭 임무 묶음). 한 번 읽으면 지움 */
const OPEN_KEY = 'fh.mission-report.open';
export const openInHistory = (id: string) => { try { sessionStorage.setItem(OPEN_KEY, id); } catch { /* 저장 못 해도 기록 탭은 최근 것을 보임 */ } location.hash = '#/history'; };
export const takeOpen = () => { try { const v = sessionStorage.getItem(OPEN_KEY); sessionStorage.removeItem(OPEN_KEY); return v; } catch { return null; } };

/* ── r2 · r3 예행 → 실제 맞대기 ── */

/** 이 임무 동안의 사건: 지점 도착 · 기록과 시작 · 끝 알림을 뺀 것 */
const QUIET = new Set(['RUN_STARTED', 'RUN_COMPLETED', 'SCHEDULE_RUN_STARTED', 'SCHEDULE_RUN_DONE']);
export const runEvents = (items: Ev[]) => items.filter((e) => !/^RUN_WAYPOINT_/.test(e.code) && !QUIET.has(e.code)).sort((a, b) => a.at.localeCompare(b.at));

export type Compare = ReturnType<typeof useCompare>;
/** 한 실행의 실제 보고서를 만들고 같은 날 예행 보고서에서 맞댈 출동을 찾는다. 끝난 실행이면 실제 보고서를 한 번 저장 */
export function useCompare(id: string, robotId: string | null, cancel?: AbortSignal) {
  const { run, evs, setAgain, setHead } = useRun(id, cancel);
  const r: RunHistory | null = run && 'ok' in run ? run.ok : null;
  const day = r ? localDay(Date.parse(r.started_at)) : null;
  const [slots, setSlots] = useState<ScheduleSlot[] | null>(null), [reports, setReports] = useState<MissionReport[] | null>(null);
  useEffect(() => {
    if (!day) return;
    let live = true;
    // 새벽 실행(06:00 전)은 하루 모의 실행 · 일정의 전날 하루(06:00 ~ 다음 날 06:00)에 든다: 전날 · 그날 둘 다 받아 맞댐(납품 14 · H31 · 04:11 K-14 가 12/03 예행과 못 맞대던 것)
    const days = [day, localDay(Date.parse(r!.started_at) - 864e5)];   // 통합 1204b: 임무 가지(db085e285)의 두 날 + 기준(a3360da77)의 id 겹침 없애기
    Promise.all(days.map((d) => api.schedule(d, 'Asia/Seoul', cancel).then((x) => x.slots, () => [] as ScheduleSlot[])))
      .then((l) => live && setSlots([...new Map(l.flat().map((x) => [x.id, x])).values()]));
    Promise.all(days.map((d) => findReports(d, (q) => api.missionReports(q, cancel))))
      .then((l) => live && setReports([...new Map(l.flat().map((x) => [x.id, x])).values()]));
    return () => { live = false; };
  }, [day]);   // eslint-disable-line react-hooks/exhaustive-deps
  const items = evs && 'ok' in evs ? evs.ok.items : null;
  const v = useMemo(() => {
    if (!r || !items) return null;
    const list = stops(items), slot = slots?.find((s) => s.run_id === id) ?? null, robot = robotId ?? slot?.robot_id ?? null;
    // 끝 배터리 · 걸은 거리 = 서버가 실행 자취에서 잰 값(RunHistory.checks · 고칠 일 5). 옛 서버 · 자취 없음이면 null(「재지 않음」)
    const real = actualReport(r, { id: `act-${id}`, slot_id: slot?.id ?? null, scenario_id: slot?.scenario_id ?? r.scenario_version_id ?? '', robot_id: robot ?? '',
      end_battery_pct: r.checks?.end_battery_pct ?? null, walk_m: r.checks?.walk_m ?? null,
      stops: list.map((s) => ({ idx: s.idx, name: s.name || null, arrived: s.arrived ?? null, failed: !!s.results?.steps?.some((x) => x.status === 'FAILED') })), planned_end: slot?.end ?? null });
    // 지점 수 맞대기는 끝까지 간 실행만(멈춘 실행은 도착 기록이 적은 것이 정상). 층은 임무 판의 층(시뮬은 짝 SIM 층에서 돌아도 같은 층)
    const plan = reports ? planFor(reports, { slot_id: slot?.id ?? null, robot_id: robot, start: r.started_at, scenario_id: slot?.scenario_id ?? null, floor_id: r.checks?.scenario_floor_id ?? r.floor_id,
      points: r.status === 'COMPLETED' ? list.length || null : null }) : null;
    const fails = Object.fromEntries(list.filter((s) => s.results?.steps?.some((x) => x.status === 'FAILED')).map((s) => [s.idx, result(s.results)]));
    const a = real.runs[0], rows = sideRows(plan?.run ?? null, a, fails);
    const diff = plan ? compare({ ...plan.report, runs: [plan.run] }, { ...real, runs: [{ ...a, slot_id: plan.run.slot_id, scenario_id: plan.run.scenario_id }] })[0] : null;
    const later = slot?.scenario_id ? (slots ?? []).filter((s) => s.scenario_id === slot.scenario_id && s.start > r.started_at && s.id !== slot.id).sort((x, y) => x.start.localeCompare(y.start)) : [];
    // 인계 수: 서버가 실행 id 로 센 값(감사 사건은 run_id 칸이 비어 이 실행 사건 목록에 없음). 옛 서버면 이 실행 사건에서
    const handover = r.checks?.handovers ?? items.filter((e) => /HANDOVER/.test(e.code) && !/FAILED$/.test(e.code)).length;
    return { list, slot, real, a, plan, rows, diff, later, events: runEvents(items), status: r.status, handover, floor: r.floor_name, batFrom: r.checks?.end_battery_from ?? null };
  }, [r, items, slots, reports, id, robotId]);
  // 끝난 실행: 실제 보고서를 한 번 저장(서버 · 이 브라우저). 같은 id 가 이미 있으면 서버가 409 로 막음
  const kept = useRef(false);
  useEffect(() => {
    if (kept.current || !v || !r?.ended_at || !reports || reports.some((x) => x.id === v.real.id)) return;
    kept.current = true;
    void storeReport(v.real, (w) => api.saveMissionReport(w as Parameters<typeof api.saveMissionReport>[0], cancel));
  }, [v, r?.ended_at, reports]);   // eslint-disable-line react-hooks/exhaustive-deps
  return { run, evs, r, v, ready: !!v && reports != null && slots != null, setAgain, setHead };
}

export type Mode = 'plan' | 'real' | 'both';
const GAIT: Record<string, string> = { start: 'START', ame2: 'AME-2', classic: 'Classic', sport: 'Sports', sports: 'Sports' };
/** 가스 측정 자리(에이전트 gas_virtual.SPOT_TEXT 와 같은 말) · 센서 기록 장치. 「가스 normal」 「기록 lidar」 같은 시드 낱말을 사용자 말로(다듬기 35 · H7) */
const GAS: Record<string, string> = { normal: '가스 측정', wastewater: '폐수 가스 측정', loading: '적재구 가스 측정', underground: '지하 가스 측정' };
const LOG: Record<string, string> = { battery: '배터리 기록', lidar: '라이다 기록', depth: '깊이 기록', imu: 'IMU 기록', camera: '카메라 기록' };
/** 지점 줄 이름(팀장 22:30 그림 264): 시드가 붙인 내부 이름 「v3 모드 start · 88f8e2」 「v3 지나가기 (할 일 없음)」 을 사용자 말로.
 *  「v3」 · 끝 해시 · 「(할 일 없음)」 을 떼고 모드는 「걷기 모드 START 로 바꿈」. 사람이 지은 이름(「K-01 정비동 동쪽」)은 그대로. 앞에 「지점 n」 */
export function stopLabel(name: string | null, n: number) {
  const s = (name ?? '').replace(/^v\d+\s+/, '').replace(/\s*·\s*[0-9a-f]{6,}$/i, '').trim();
  const task = s.split(/\s*·\s*/).filter(Boolean).map((p) => {
    const m = /^모드\s+(\w+)$/i.exec(p), g = /^가스(?:\s+(\w+))?$/i.exec(p), l = /^기록\s+(\w+)$/i.exec(p);
    if (g) return GAS[(g[1] ?? 'normal').toLowerCase()] ?? '가스 측정';
    if (l) return LOG[l[1].toLowerCase()] ?? '센서 기록';
    return m ? `걷기 모드 ${GAIT[m[1].toLowerCase()] ?? m[1].toUpperCase()} 로 바꿈` : p.replace(/\s*\(할 일 없음\)/, '');
  }).join(' · ');
  return task ? `지점 ${n} · ${task}` : `지점 ${n}`;
}
/** 지점 표(r2 창 · r3 칸 같은 칸). mode 에 따라 예행 · 실제 칸만 */
export function PointTable({ rows, mode, running, planless, compact }: { rows: SideRow[]; mode: Mode; running: boolean; planless: boolean; compact?: boolean }) {
  const P = mode !== 'real', R = mode !== 'plan', B = mode === 'both';
  return <table className={`tbl${compact ? ' mrep-t3' : ''}`} aria-label="지점별 예행과 실제"><thead><tr><th>#</th><th>지점</th>{P && <th className="n">예행 도착</th>}{R && <th className="n">실제 도착</th>}{B && <th className="n">차이</th>}{B && <th>까닭</th>}</tr></thead>
    <tbody>{rows.slice(0, compact ? 12 : 8).map((x) => <tr key={x.idx} data-run-row={x.idx + 1}><td className="mu mrep-no">{rows.indexOf(x) + 1}</td><td translate="no" data-stop-label>{stopLabel(x.name, rows.indexOf(x) + 1)}</td>
      {P && <td className={`n${x.plan_s == null ? ' mu' : ''}`}>{x.plan_s != null ? minSec(x.plan_s) : planless ? '예행 보고서 없음' : '예행에 없는 지점'}</td>}
      {R && <td className={`n${x.real_s == null ? ' mu' : ''}`}>{x.real_s != null ? minSec(x.real_s) : running ? '아직 도착 전' : '도착 기록 없음'}</td>}
      {B && <td className={`n${x.diff_s == null ? ' mu' : Math.abs(x.diff_s) <= SAME_S ? ' ok' : x.diff_s > 0 ? ' up' : ''}`} data-run-diff>{x.diff_s != null ? diffText(x.diff_s) : ''}</td>}
      {B && <td className="mu mrep-why">{x.why}</td>}</tr>)}
      {!rows.length && <tr><td colSpan={6} className="mu">이 실행에는 지점 기록이 없습니다.</td></tr>}</tbody></table>;
}

/** 수치 넷(걸린 시간 · 끝 배터리 · 점검 지점 · 사건): 예행 → 실제. 값이 없는 쪽은 할 일 글 */
export function compareNumbers(c: NonNullable<Compare['v']>, running: boolean) {
  const pm = c.plan?.run.minutes ?? null, rm = c.a.minutes, pb = c.plan?.run.end_battery_pct ?? null, rb = c.a.end_battery_pct;
  const ok = c.a.points.filter((p) => p.result === 'OK').length, late = firstLate(c.rows);
  const warn = c.events.filter((e) => e.severity !== 'INFO').length, info = c.events.length - warn;
  const took = pm != null && rm != null ? { v: `${Math.round(pm)} → ${Math.round(rm)} 분`, s: sign(Math.round(rm) - Math.round(pm), '분'), up: rm - pm >= 1 }
    : rm != null ? { v: `${Math.round(rm)} 분`, s: '모의 실행을 돌리면 예행과 비교', up: false } : { v: pm != null ? `${Math.round(pm)} 분 →` : '진행 중', s: running ? '임무가 끝나면 예행과 비교' : '', up: false };
  const bat = pb != null && rb != null ? { v: `${batPct(pb)} → ${batPct(rb)} %`, s: sign(batPct(rb) - batPct(pb), '%'), up: rb < pb - 1 }
    : rb != null ? { v: `${batPct(rb)} %`, s: c.plan ? '예행에 끝 배터리 값 없음' : '모의 실행을 돌리면 예행과 비교', up: false }
    : { v: pb != null ? `${batPct(pb)} % →` : running ? '임무 끝난 뒤' : '재지 않음', s: running ? '끝 배터리는 임무가 끝나면 나옴' : '이 실행은 배터리 값을 남기지 않음', up: false };
  const pts = { v: `${ok} / ${c.a.points.length || c.plan?.run.points.filter((p) => p.name).length || 0}`, s: late ? `${late} 번 지점부터 늦어짐` : c.plan ? '예행과 1 분 안' : '', up: !!late };
  const ev = { v: String(c.events.length), s: c.events.length ? [warn && `주의 ${warn}`, info && `정보 ${info}`].filter(Boolean).join(' · ') : '주의 0 · 위험 0' };
  const m = (x: number) => `${Math.round(x).toLocaleString('en-US')} m`, pw = c.plan?.run.walk_m ?? null, rw = c.a.walk_m;
  const walk = pw != null && rw != null ? `${m(pw)} → ${m(rw)}` : rw != null ? `실제 ${m(rw)}` : pw != null ? `예행 ${m(pw)} · 실제 ${running ? '임무 끝난 뒤' : '재지 않음'}` : '재지 않음';
  return { took, bat, pts, ev, walk };
}

/** 맞댄 방식 · 어긋난 곳(같은 칸 · 같은 로봇 · 같은 층 · 같은 지점 수가 아니면 그 줄) */
export function matchText(c: NonNullable<Compare['v']>) {
  if (!c.plan) return c.a.slot_id ? '같은 일정 칸의 예행 없음' : '맞댈 예행 없음 (일정 칸 없이 시작한 실행)';
  const by = c.plan.by === 'SLOT' ? '같은 일정 칸' : '같은 로봇 · 임무 · 시작 30 분 안';
  return [by + (c.plan.candidates > 1 ? ` (예행 ${c.plan.candidates} 개 중 ${c.plan.by === 'SLOT' ? '가장 최근' : '시작이 가장 가까운'} 것)` : ''), ...c.plan.gaps].join(' · ');
}
/** 비교의 근거 줄(화면 · CSV 같은 글): 예행 출처 · 맞댐 · 실제 값 · 상태 · 인계 */
export function basisParts(c: NonNullable<Compare['v']>, running: boolean) {
  const n = compareNumbers(c, running);
  return [
    `예행 = ${c.plan ? `${hmOf(c.plan.report.made_at)} 저장 · ${SOURCE_TEXT[c.plan.report.basis.source] ?? c.plan.report.basis.source}` : '없음'}`,
    `맞댐 = ${matchText(c)}`,
    `실제 = 실행 기록 지점 도착 · 끝 배터리 ${c.batFrom === 'SENSOR_LOG' ? '배터리 기록 마지막 표본' : c.batFrom === 'PATH' ? '자취 표본' : running ? '임무 끝난 뒤' : '재지 않음'} · 걸은 거리 ${n.walk}`,
    ...(c.status === 'FAILED' || c.status === 'CANCELED' ? [`실행 ${RUN_STATUS[c.status] ?? c.status}`] : []),
    ...(c.handover ? [`인계 ${c.handover} 번`] : []),
  ];
}

const cell = (v: unknown) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
/** 내보내기 CSV 앞 칸: 화면의 네 수치 · 거리 · 근거 · 지점 표를 같은 계산(compareNumbers · sideRows · basisParts)으로. 사건은 뒤에 붙는 서버 CSV */
export function compareCsv(c: NonNullable<Compare['v']>, running: boolean, o: { name: string; robot: string; run_id: string }) {
  const n = compareNumbers(c, running), P = c.plan?.run ?? null, line = (...l: unknown[]) => l.map(cell).join(',');
  const out = [line('항목', '예행', '실제', '화면 글', '비고'),
    line('임무', P?.scenario_id ?? '', c.a.scenario_id, o.name, ''),
    line('실행', '', o.run_id, RUN_STATUS[c.status] ?? c.status, ''),
    line('일정 칸', P?.slot_id ?? '', c.a.slot_id ?? '', '', matchText(c)),
    line('로봇', P?.robot_id ?? '', c.a.robot_id, o.robot, ''),
    line('층', c.plan?.report.scope.floor_id ?? '', c.real.scope.floor_id ?? '', c.floor, ''),
    line('예행 출처', c.plan ? c.plan.report.basis.source : '', '', c.plan ? SOURCE_TEXT[c.plan.report.basis.source] : '예행 없음', c.plan ? c.plan.report.id : ''),
    line('시작', P?.start ?? '', c.a.start, '', ''),
    line('걸린 시간 (분)', P?.minutes ?? '', c.a.minutes ?? '', n.took.v, n.took.s),
    line('끝 배터리 (%)', P?.end_battery_pct ?? '', c.a.end_battery_pct ?? '', n.bat.v, n.bat.s),
    line('걸은 거리 (m)', P?.walk_m ?? '', c.a.walk_m ?? '', n.walk, ''),
    line('점검 지점', P?.points.length ?? '', c.a.points.length, n.pts.v, n.pts.s),
    line('인계', '', c.handover, c.handover ? `인계 ${c.handover} 번` : '없음', ''),
    line('사건', '', c.events.length, n.ev.v, n.ev.s),
    line('비교의 근거', '', '', basisParts(c, running).join(' · '), ''),
    '', line('#', '지점', '예행 도착 (초)', '실제 도착 (초)', '차이 (초)', '까닭'),
    ...c.rows.map((x, i) => line(i + 1, stopLabel(x.name, i + 1), x.plan_s ?? '', x.real_s ?? '', x.diff_s ?? '', x.why)), ''];
  return out.join('\r\n');   // 뒤에 서버 사건 CSV(GET /events/export.csv?run_id)가 붙음
}

/** 다음 모의 실행에 반영할 것: 걸린 시간이 1 분 넘게 늘면 그 분으로 · 가장 크게 늘어난 지점에 여유 · 그 밖의 compare 안내(마감 넘김 · 배터리) */
function more(c: NonNullable<Compare['v']>, code: string) {
  const out: string[] = [], rm = c.a.minutes, pm = c.plan?.run.minutes;
  if (rm != null && pm != null && rm - pm >= 1) out.push(`${code} 걸린 시간을 ${Math.ceil(rm)} 분으로 잡기`);
  let best: SideRow | null = null, gain = 0, prev = 0;
  for (const x of c.rows) { if (x.diff_s == null) continue; if (x.diff_s - prev > gain) { gain = x.diff_s - prev; best = x; } prev = x.diff_s; }
  if (best && gain > SAME_S) out.push(`${stopLabel(best.name, c.rows.indexOf(best) + 1)} 에 ${Math.ceil(gain / 60)} 분 여유 두기`);
  for (const t of c.diff?.next ?? []) if (!/걸린 시간을|앞 구간에/.test(t)) out.push(t);
  return out;
}
/** 다음 모의 실행에 반영 · 다음 임무 안내 글 */
export function guide(c: NonNullable<Compare['v']>, running: boolean, name: string) {
  const code = codeOf(name).code ?? codeOf(name).title;
  const next = !c.plan ? '이 임무의 예행 보고서가 없습니다. 임무 탭에서 하루 모의 실행을 돌리면 다음부터 지점마다 맞댑니다.'
    : running ? '임무가 끝나면 예행과 맞대어 다음 모의 실행에 반영할 것을 여기에 씁니다.'
      : more(c, code).length ? `${more(c, code).join(' · ')}.` : '예행과 실제가 1 분 안으로 맞습니다. 다음 모의 실행도 그대로 둡니다.';
  const n = c.later[0], rm = c.a.minutes, pm = c.plan?.run.minutes;
  const ahead = !n ? `오늘 ${code} 남은 출동 0 번` : `다음 ${code} (${hmOf(n.start)}) ${rm != null && pm != null && rm - pm >= 1 ? `부터 ${Math.ceil(rm)} 분 칸으로` : '는 지금 칸 그대로'}`;
  return { next, ahead, left: c.later.length };
}

/** r2 창 몸통: 네 수치 · 지점 표 · 이 임무 동안의 사건 · 아래 둘(다음 모의 실행에 반영 · 비교의 근거) */
export function CompareBody({ c, running, name, robot, tag = '' }: { c: NonNullable<Compare['v']>; running: boolean; name: string; robot: string; /** 로봇 표지(실제 · 모의 실행) */ tag?: string }) {
  const n = compareNumbers(c, running), g = guide(c, running, name);
  return <>
    <div className="mrep-kps">
      <Kp k="took" label="걸린 시간 · 예행 → 실제" v={<em data-run-took>{n.took.v}</em>} s={n.took.s} up={n.took.up} />
      <Kp k="battery" label="종료 시 배터리 · 예행 → 실제" v={n.bat.v} s={n.bat.s} up={n.bat.up} />
      <Kp k="points" label="점검 지점" v={<em data-run-stops>{n.pts.v}</em>} s={n.pts.s} up={n.pts.up} />
      <Kp k="events" label="사건" v={<em data-run-bad>{n.ev.v}</em>} s={n.ev.s} />
    </div>
    <div className="mrep-tblbox"><PointTable rows={c.rows} mode="both" running={running} planless={!c.plan} /></div>
    <div className="mrep-sec">이 임무 동안의 사건</div>
    {c.events.slice(0, 2).map((e) => <EvRow key={e.id} e={e} robot={robot} tag={tag} />)}
    {!c.events.length && <p className="mrep-none mu">이 임무 동안 지점 도착 말고 남은 사건이 없습니다.</p>}
    {c.events.length > 2 && <p className="mrep-none mu">나머지 {c.events.length - 2} 건은 내보내기 CSV 에 있습니다.</p>}
    <div className="mrep-notes">
      <Note k="next" label="다음 모의 실행에 반영">{g.next}</Note>
      <Note k="basis" label="비교의 근거">{basisParts(c, running).join(' · ')}</Note>
    </div>
  </>;
}
function EvRow({ e, robot, tag }: { e: Ev; robot: string; tag: string }) {
  const lv = e.severity === 'ERROR' ? ['r', '위험', IC_R] as const : e.severity === 'WARN' ? ['w', '주의', IC_W] as const : ['i', '정보', IC_I] as const;
  const msg = e.message.replace(/^\d\d:\d\d(:\d\d)? /, '');
  return <div className="mrep-ev" data-rep-ev={e.id}><span className={`lv ${lv[0]}`}>{lv[2]}{lv[1]}</span><div>{msg}</div>
    <div className="rb" translate="no">{robot}{tag && <span className="rt2">{tag}</span>}</div><div className="tm">{hmsOf(e.at)}</div></div>;
}

/* ── r3 기록 탭 임무 묶음 아래 칸 ── */

/** 기록 탭 임무 묶음 아래 칸: 가장 최근 실행이 있으면 예행 | 실제 맞대기, 없으면 가장 최근 예행 보고서 */
export function ReportPanel({ runEv, robot, robotOf, cancel, exp, toMissions, want }: { runEv: Ev | null; robot: string; robotOf: (id: string) => string; cancel?: AbortSignal;
  exp?: { go: (head?: string) => void; busy: boolean; note?: string }; toMissions: () => void; /** r1 「기록 탭에서 보기」 로 연 예행 id */ want: string | null }) {
  const [mode, setMode] = useState<Mode>('both');
  const [day, setDay] = useState<MissionReport[] | null>(null), [scens, setScens] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    findReports(null, (q) => api.missionReports(q, cancel)).then((l) => live && setDay(l.filter((x) => x.kind === 'REHEARSAL').sort((a, b) => b.made_at.localeCompare(a.made_at))));
    api.allPlans('scenarios', cancel).then((l) => live && setScens(Object.fromEntries(l.map((x) => [x.id, x.name]))), () => undefined);
    return () => { live = false; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const wanted = want ? day?.find((x) => x.id === want) : undefined;
  if (runEv?.run_id && !wanted) return <RunPanel key={runEv.run_id} id={runEv.run_id} robotId={runEv.robot_id ?? null} robot={robot} mode={mode} setMode={setMode} cancel={cancel} exp={exp} toMissions={toMissions} />;
  const rep = wanted ?? day?.[0];
  return <div className="pane mrep mrep-panel" aria-label="임무 보고서" data-report-panel={rep ? 'rehearsal' : 'empty'}>
    <div className="mrep-head"><div><div className="mrep-ttl">{rep ? `예행 보고서 · ${new Date(`${rep.scope.day}T00:00:00`).getMonth() + 1}월 ${new Date(`${rep.scope.day}T00:00:00`).getDate()}일 하루` : '임무 보고서'}</div>
      <div className="mrep-sub">{rep ? `${hmOf(rep.made_at)} 에 저장한 하루 모의 실행 · 실제 임무가 끝나면 같은 지점끼리 맞댑니다` : day == null ? '보고서를 찾는 중…' : '아직 저장된 보고서가 없습니다'}</div></div>
      <div className="seg2 mrep-seg" role="group" aria-label="보기"><button type="button" className="on" aria-pressed>예행</button><button type="button" disabled title="실제 임무가 끝나면 고를 수 있습니다">실제</button><button type="button" disabled title="실제 임무가 끝나면 고를 수 있습니다">예행 | 실제</button></div></div>
    {rep ? <div className="mrep-panel-body"><DayBody report={rep} scen={(id) => scens[id] ?? '임무'} robot={robotOf} draft={rep.scope.slot_ids.filter((x) => x === 'draft').length} max={12} notes={false} /></div>
      : day != null && <div className="mrep-empty"><p>임무 탭에서 하루 모의 실행을 돌리면 예행 보고서가 여기 쌓이고, 실제 임무가 끝나면 지점마다 맞대어 다음 임무 설정을 안내합니다.</p>
        <button type="button" className="btns mrep-btn" onClick={toMissions} data-report-to-missions>임무 탭에서 모의 실행</button></div>}
  </div>;
}

function RunPanel({ id, robotId, robot, mode, setMode, cancel, exp, toMissions }: { id: string; robotId: string | null; robot: string; mode: Mode; setMode: (m: Mode) => void; cancel?: AbortSignal;
  exp?: { go: (head?: string) => void; busy: boolean; note?: string }; toMissions: () => void }) {
  const c = useCompare(id, robotId, cancel), r = c.r, v = c.v, running = !r?.ended_at;
  const name = r?.scenario_name ?? '', k = codeOf(name);
  const n = v ? compareNumbers(v, running) : null, g = v ? guide(v, running, name) : null;
  const Stat = ({ l, x }: { l: string; x?: { v: string; s?: string; up?: boolean } }) => <div className="mrep-stat"><span>{l}</span><b>{x?.v ?? ''}</b>{x?.s && <small className={x.up ? 'up' : undefined}>{x.s}</small>}</div>;
  return <div className="pane mrep mrep-panel" aria-label="임무 보고서" data-report-panel="run" data-report-run={id}>
    <div className="mrep-head"><div><div className="mrep-ttl" data-run-title>임무 보고서{r ? <> · <span translate="no">{k.code ? `${k.code} ${k.title}` : name}</span> · <span translate="no">{robot}</span> · {hmOf(r.started_at)}</> : ''}</div>
      <div className="mrep-sub" data-rep-basis>{v ? basisParts(v, running).join(' · ') : '가장 최근 임무 · 예행(오늘 모의 실행)과 실제를 같은 지점끼리 한 줄로'}</div></div>
      <div className="seg2 mrep-seg" role="group" aria-label="보기">{([['plan', '예행'], ['real', '실제'], ['both', '예행 | 실제']] as const).map(([m, t]) =>
        <button key={m} type="button" className={mode === m ? 'on' : undefined} aria-pressed={mode === m} onClick={() => setMode(m)} data-rep-mode={m}>{t}</button>)}</div>
      <button type="button" className="btns mrep-btn" disabled={!exp || exp.busy} onClick={() => exp?.go(v ? compareCsv(v, running, { name, robot, run_id: id }) : undefined)} data-run-export>{DL}{exp?.busy ? '내보내는 중…' : '내보내기'}</button></div>
    {exp?.note && <p className="u8-msg" role="status">{exp.note}</p>}
    {c.run && 'why' in c.run && <p className="u8-msg" role="alert">실행 기록을 받지 못했습니다. {c.run.why} <button type="button" className="btns" onClick={() => c.setHead((x) => x + 1)}>다시 시도</button></p>}
    {c.evs && 'why' in c.evs && <p className="u8-msg" role="alert">지점 기록을 받지 못했습니다. {c.evs.why} <button type="button" className="btns" onClick={() => c.setAgain((x) => x + 1)}>다시 시도</button></p>}
    {!v && !(c.run && 'why' in c.run) && !(c.evs && 'why' in c.evs) && <p className="u8-msg mu2" role="status">임무 기록을 받는 중…</p>}
    {v && n && g && <>
      <div className="mrep-stats"><Stat l="걸린 시간" x={n.took} /><Stat l="끝 배터리" x={n.bat} /><Stat l="점검 지점" x={n.pts} /><Stat l="사건" x={n.ev} /></div>
      <div className="mrep-grid">
        <PointTable rows={v.rows} mode={mode} running={running} planless={!v.plan} compact />
        <div className="mrep-side">
          <Note k="ahead" tone="next" label={`다음 임무 안내 · 오늘 ${k.code ?? k.title} ${g.left} 번 남음`}>{g.ahead}</Note>
          <div className="kp mrep-note mrep-grow" data-rep-note="next"><span>다음 모의 실행에 반영</span><b>{g.next}</b>
            <button type="button" className="btns mrep-btn mrep-again" onClick={toMissions} data-report-to-missions>임무 탭에서 모의 실행 다시</button></div>
        </div>
      </div></>}
  </div>;
}

/* ── r2 기록 탭 「실행 기록 보기」 창 ── */
/** 시안 u15_3 임무 보고서 = 승인 시안 r2 「실제 임무 보고서」(PC 기록 탭 · 사건 자세히의 「실행 기록 보기」). 틀 · 클래스는 u15_3 그대로(.dim · .md · .kp · .tbl),
 *  예행 칸 = 같은 날 저장된 예행 보고서(missionreport useCompare) · 실제 칸 = 실행 기록 · 지점 사건. 내보내기 = 이 실행의 사건 CSV(GET /events/export.csv?run_id) */
export function RunReportU15({ id, cancel, close, robot, robotId, sim, robots, user, exp }: { id: string; cancel?: AbortSignal; close: () => void; robot?: string; robotId?: string | null; sim?: boolean;
  /** 길 못 찾음 실패면 다시 가기 · 건너뛰기(경로 복구 · MB39 팀장 12/03 13:30) */ robots?: Robot[]; user?: User | null;
  /** 이 실행의 사건 CSV 받기(부른 쪽이 내려받기 · 결과 줄을 맡음). 없으면 단추 잠금 */ exp?: { go: (head?: string) => void; busy: boolean; note?: string } }) {
  const c = useCompare(id, robotId ?? null, cancel), r = c.r, v = c.v;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [close]);
  const k = r ? codeOf(r.scenario_name) : null, d = r ? new Date(r.started_at) : null;
  return <><div className="dim" onClick={close} />
    <div className="md mrep" role="dialog" aria-label="실행 기록" style={{ left: '300px', top: '118px', width: '1320px', padding: '30px 36px 32px' }} data-run-report>
      <div style={{ display: 'flex', alignItems: 'flex-start' }}><div><h2 tabIndex={-1} ref={title} data-run-title>{r?.ended_at ? '실제 임무 보고서' : '임무 보고서'}{r ? <> · <span translate="no">{k?.code ? `${k.code} ${k.title}` : r.scenario_name}</span></> : ''}</h2>
        <div className="sb">{r && d ? <>{[robot, sim === undefined ? '' : sim ? '모의 실행 로봇' : '실제 로봇', `${d.getMonth() + 1}월 ${d.getDate()}일 ${r.ended_at ? span(r.started_at, r.ended_at, 5).replace(/^\d+\/\d+ /, '') : `${clock(r.started_at).slice(0, 5)} ~ 끝나지 않음`}`].filter(Boolean).join(' · ')} · <span data-run-status>{RUN_STATUS[r.status] ?? r.status}</span> · 예행 보고서와 같은 양식 · 예행 = 오늘 모의 실행</> : c.run && 'why' in c.run ? '' : '실행 기록을 받는 중…'}</div></div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '8px' }}>
          <button type="button" className="btns" style={{ height: '44px', padding: '0 16px', fontSize: '14px' }} disabled={!exp || exp.busy} onClick={() => exp?.go(v && r ? compareCsv(v, !r.ended_at, { name: r.scenario_name, robot: robot ?? '', run_id: id }) : undefined)} data-run-export>{DL}{exp?.busy ? '내보내는 중…' : '내보내기'}</button>
          <button type="button" aria-label="닫기" style={{ width: '44px', height: '44px', borderRadius: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,.06)' }} id="go-x" onClick={close}>{X}</button></div></div>
      {exp?.note && <p className="u8-msg" role="status" data-run-export-note>{exp.note}</p>}
      {c.run && 'why' in c.run && <p className="u8-msg" role="alert" data-run-head-why>실행 기록을 받지 못했습니다. {c.run.why} <button type="button" className="btns" onClick={() => c.setHead((n) => n + 1)}>다시 시도</button></p>}
      {r && <>
        {!c.evs && <p className="u8-msg mu2" role="status">지점 기록을 받는 중…</p>}
        {c.evs && 'why' in c.evs && <p className="u8-msg" role="alert" data-run-why>지점 기록을 받지 못했습니다. {c.evs.why} <button type="button" className="btns" onClick={() => c.setAgain((n) => n + 1)}>다시 시도</button></p>}
        <RecordedRouteRecovery run={r} events={c.evs && 'ok' in c.evs ? c.evs.ok.items : []} robotId={robotId ?? undefined} robots={robots} user={user} plain="btns" primary="btnp" />
        {c.evs && 'ok' in c.evs && c.evs.ok.cut && <p className="u8-msg mu2" data-run-cut>사건이 많아 앞 {(PAGES * PER).toLocaleString('en-US')} 건만 보았습니다. 뒤 지점은 빠졌을 수 있습니다.</p>}
        {v && <CompareBody c={v} running={!r.ended_at} name={r.scenario_name} robot={robot ?? ''} tag={sim === undefined ? '' : sim ? '모의 실행' : '실제'} />}
      </>}
    </div></>;
}

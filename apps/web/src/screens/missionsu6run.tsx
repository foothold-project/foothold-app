/** 시안 u6_6 모의 실행 · u6_7 보고서. 모의 실행 = 시뮬 로봇에서 시나리오를 실제로 돌리는 run.start(05 §6.5, 파란 점선 rehearse).
 *  진행은 그 로봇 state.run(상태 · 지점 n/N), 보고서는 끝난 실행 기록(GET /runs/{id}/history · /events?run_id=)만 쓴다.
 *  시작 · 멈춤 · 이어 가기는 u15_2 와 같은 관문(useRunGate: 배정 · 조종권 · 잠금)을 이 칸 단추로 푼다(옛 실행 칸 없음).
 *  혼잡은 조직 설정과 시간대, 보고서의 겹침은 실행에 저장된 예행 사건을 쓴다. */
import { useEffect, useRef, useState } from 'react';
import type { Event as Ev, RunChecks, RunHistory, RunSnapshot, Scenario } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import type { Robot } from '../fake';
import { RUN_FAIL, RUN_STATUS } from '../run';
import { rt, useLive } from '../rt';
import type { Ctx } from '../screens';
import { useLang } from '../lang';
import { DAY_KEYS, busyDuring, busyOverlap, busyText, durText, useOrgBusy } from '../orgbusy';
import { floorName } from './maps';
import { robotKind } from '../fleetorder';
import { hm, MODES, type Plan, type Route } from './missiontab';
import { IC, Ic, Pager, RouteStage, Why, type Fix } from './missionsu6';
import { DupAsk, REHEARSE_MAP_MISMATCH, useRunGate } from './missionsu6pre';
import type { Rehearse as AtMap } from './keep';
import { RecordedRouteRecovery, RouteRecovery } from './missionrun';
import { useRouteView } from './missionsu6map3d';
import { result, stops, took } from './runreport';
import { evText } from './history';
import { NAME_AS } from './u4/barchip';
import { useRehearsal } from './missionsu6plan';
/** 끝난 모의 실행 id → 화면 이름(예행 로봇 기준). 보고서가 「모의 실행 · K-08」 대신 이 이름을 씀 */
/** 예행 로봇이 돈 실행: 기록 탭에 안 남고 이 보고서에만 */
export const REH_RUNS = new Set<string>();
export const RUN_AS = new Map<string, string>();
/** 지점 이름: 시나리오 지점 이름 → 「n 번째 지점 · x, y」 (할 일 이름은 아래 줄) */
export const stopName = (x: Scenario, idx: number) => { const w = x.waypoints[idx] as { name?: string | null; x?: number; y?: number } | undefined;
  return w?.name || (w && w.x != null && w.y != null ? `${idx + 1} 번째 지점 · x ${Math.round(w.x)}, y ${Math.round(w.y)}` : `${idx + 1} 번째 지점`); };

const DONE = ['COMPLETED', 'FAILED', 'CANCELED'];
export const NO = '서버에 값 없음';
/** 실행 중 점검 칸: 겹침 · 충돌 · 물리는 끝난 실행 자취로 서버가 계산(RunHistory.checks) */
export const AFTER = '실행이 끝나면 계산';
type Chk = { text: string; bad?: boolean };
/** 끝난 실행의 점검 줄 글(시안 u6_7: 「로봇 · 벽 · 배관 충돌 없음」 · 「같은 곳 4 시간 안에 다시 가지 않음」 · 「넘어짐 0」). 팀장 12/03 18:28 빈 값 글 금지 */
export function checkText(t: '겹침' | '충돌' | '중복' | '물리 점검', c: RunChecks): Chk {
  const near = c.closest_m != null && c.closest_robot ? `${c.closest_robot} 와 ${c.closest_m} m${c.closest_at ? ` · ${hm(c.closest_at)}` : ''}` : '';
  if (t === '겹침') return c.overlaps ? { text: `${near} · 기준 ${c.overlap_m} m 안`, bad: true }
    : { text: c.peers_checked ? `같은 시간 다른 실행 ${c.peers_checked} 건 · 가장 가까이 ${c.closest_m ?? '-'} m · 겹침 없음` : '같은 시간 다른 실행 0 건 · 겹침 없음' };
  if (t === '충돌') {
    const bad = [c.contacts ? `로봇 닿음 · ${near}` : '', c.wall_hits ? `벽 · 배관 막힌 칸 ${c.wall_hits} 번` : ''].filter(Boolean);
    if (bad.length) return { text: bad.join(' · '), bad: true };
    return { text: c.wall_hits == null ? '로봇 충돌 없음 · 벽 · 배관은 지도 칸을 읽지 못해 못 봄' : '로봇 · 벽 · 배관 충돌 없음' };
  }
  if (t === '중복') return c.dup_last_ended_at ? { text: `${hm(c.dup_last_ended_at)} 에 끝난 같은 임무 · ${durText(c.dup_inspect_min)} 안에 다시 감`, bad: true }
    : { text: `같은 곳 ${durText(c.dup_inspect_min)} 안에 다시 가지 않음` };
  return c.falls ? { text: `넘어짐 ${c.falls} 번 · 미끄러짐 · 헛디딤은 재는 장치 없음`, bad: true } : { text: '넘어짐 0 · 미끄러짐 · 헛디딤은 재는 장치 없음' };
}
/** 끝난 이 실행의 점검 값(GET /runs/{id}/history · checks). 끝나기 전 · 못 받으면 null */
function useChecks(run: RunSnapshot | null, cancel?: AbortSignal) {
  const [c, setC] = useState<RunChecks | null>(null), done = !!run && DONE.includes(run.status), id = run?.run_id ?? '';
  // 로봇 상태가 끝남을 먼저 알리고 서버 기록(ended_at)은 조금 늦게 닫힘 → checks 가 올 때까지 2 초마다 (최대 30 번)
  useEffect(() => { let live = true, n = 0, t: ReturnType<typeof setTimeout> | undefined; setC(null);
    const get = () => api.runHistory(id, cancel).then((r) => { if (!live) return; if (r.checks) setC(r.checks); else if (++n < 30) t = setTimeout(get, 2000); }, () => { if (live && ++n < 30) t = setTimeout(get, 2000); });
    if (done && id) get(); return () => { live = false; clearTimeout(t); }; }, [done, id]);   // eslint-disable-line react-hooks/exhaustive-deps
  return c;
}
/** RUN_WAYPOINT_SKIPPED 의 까닭(지점 할 일은 안 돎) */
const SKIP_WHY: Record<string, string> = { MANUAL_CONTROL: '멈춘 동안 사람 조종으로 이미 닿은 지점이라 할 일 안 함', OPERATOR_RETURN: '복귀를 눌러 가지 않음', OPERATOR_SELECTED: '이어 갈 지점을 골라 가지 않음' };
/** 배속: 서버에 배속 값이 없어 시뮬은 실제 속도(1 배) 로만 돈다. 위 띠 · 배속 칸이 같은 값을 쓴다 */
export const SPEEDS = [1, 10, 30, 60] as const, SPEED = 1;
/** 진행 칸 시간 눈금: 일정 칸의 시작 ~ 끝(HH:MM)을 셋으로 나눈 네 눈금 (시안 15:00 · 15:10 · 15:20 · 15:30). 끝이 시작보다 이르면 다음 날로 본다 */
export function ticks(start: string, end: string): string[] {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)), a = m(start), b = m(end), len = ((b - a + 1440) % 1440) || 1440;
  if (!/^\d\d:\d\d/.test(start) || !/^\d\d:\d\d/.test(end)) return [];
  return [0, 1, 2, 3].map((k) => { const t = Math.round(a + (len * k) / 3) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; });
}

/** 모의 실행에 쓸 수 있는 로봇: 데모가 아닌 시뮬(simmgr 로 띄운 것)만 · 켜진 것 먼저. 데모 로봇은 sim 이어도 조종 길이 없어 「시작」 이 막혔음(팀장 15:54 e2e · K-02) */
export function rehearsalSims(robots: Robot[]): Robot[] {
  const sims = robots.filter((r) => robotKind(r) === 'sim');
  return [...sims.filter((r) => r.online), ...sims.filter((r) => !r.online)];
}
function useSimRobot(robots: Robot[]) { return rehearsalSims(robots); }

/** 시뮬 로봇 한 대의 위치 점(그 층 · 그 지도 판일 때만) */
function Dot({ robot, route }: { robot: Robot; route: Route }) {
  const l = useLive(robot.id), at = l.state?.location ?? robot.location, rv = useRouteView(route);   // 3D 겹이면 화면 투영 자리
  if (!rv.v || !at || at.x == null || at.y == null || at.floor_id !== rv.floor) return null;
  const [x, y] = rv.px({ x: at.x, y: at.y });
  return <g data-sim-dot={robot.id}><circle cx={x} cy={y} r={rv.r * 1.6} style={{ fill: 'rgba(76,155,255,.25)' }} />
    <circle cx={x} cy={y} r={rv.r * 0.8} style={{ fill: '#1d3b7a', stroke: '#4c9bff', strokeWidth: 2.5 }} vectorEffect="non-scaling-stroke" /></g>;
}

/** u6_6 모의 실행 중 */
export function Rehearse({ x, route, robots, chosenMap, savedMapMismatch, user, cancel, p, close, result: toResult }: { x: Scenario; route: Route; robots: Robot[]; chosenMap: AtMap | null; savedMapMismatch: boolean; user: Ctx['user']; cancel?: AbortSignal; p: Plan; close: () => void; result: (run: string, robot: string) => void }) {
  // 고른 로봇이 이 조직의 시뮬이면 그 로봇(로봇 탭 「시뮬 돌리기」 · mai 20:19). 실기 · 데모를 고르면 그 로봇의 지금 자리에 예행 로봇을 띄워 거기서 바로 돈다
  // (조정 12/03 19:41: 멀리 있는 시뮬이 걸어오던 330 초를 없앰). 예행 로봇 기록은 이 보고서에만(서버 rehearsal · 목록 · 관제 · 기록 탭 숨김)
  const sims = useSimRobot(robots), chosen = robots.find((r) => r.id === p.rid), pick = chosen ? sims.find((r) => r.id === chosen.id) : sims[0];
  const w0 = x.waypoints[0], cl = chosen?.location, at = cl?.floor_id === route.floor && cl.x != null && cl.y != null ? { x: cl.x, y: cl.y } : w0 ? { x: w0.x, y: w0.y } : undefined;
  const reh = useRehearsal(!!chosen && !pick, route.floor, at), sim = pick ?? reh.bot ?? undefined, g = useRunGate(sim, x, user, cancel, chosenMap);
  const mapMismatch = g.mapReady ? g.mapMismatch : savedMapMismatch;
  // 시작하면 조종권이 실행(RUN)으로 넘어가 내 lease 가 없음 → 멈춤이 꺼졌음(팀장 15:54 e2e). 임무 탭 실행 칸(missionrun runHeld)과 같이 조종권 없이 멈춤(pauseRun) · 이어 가기는 조종권을 다시 잡은 뒤
  const rehearsing = !!chosen && !pick, shownName = rehearsing ? `${chosen.name} 예행` : sim?.name ?? '', finished = !!g.own && DONE.includes(g.own.status), checks = useChecks(finished ? g.own : null, cancel);
  useEffect(() => { if (!rehearsing || !sim) return; NAME_AS.set(sim.name, shownName); return () => { NAME_AS.delete(sim.name); }; }, [sim?.name, shownName]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (g.own?.run_id && shownName) { RUN_AS.set(g.own.run_id, shownName); if (rehearsing) REH_RUNS.add(g.own.run_id); } }, [g.own?.run_id, shownName]);   // eslint-disable-line react-hooks/exhaustive-deps
  const lv = useLive(sim?.id ?? ''), held = !!sim && !g.lease && lv.holder?.type === 'RUN' && !!g.own && g.ownOn && g.own.status !== 'PAUSED';
  // 모의 실행은 시뮬 로봇의 실행일 뿐이라 화면을 떠날 때 그 로봇을 세우지 않는다(mai 18:00 결정 1 · u6_7). 실행이 끝났거나 아직 안 돌면 조종권만 조용히 반납, 도는 실행은 서버가 RUN 으로 이어 간다
  const bye = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => { if (sim) { const l = rt.get(sim.id), run = l.state?.run; if (l.lease && !(run && !DONE.includes(run.status) && run.status !== 'PAUSED')) rt.release(sim.id); } f(...a); };
  const leave = bye(close), toReport = bye(toResult);
  // 혼잡 = 조직 설정 busy_hours 가운데 오늘 요일 · 이 일정 시간(p.start ~ p.end)과 겹치는 것(웹 계산 · 서버 판정 아님). 중복은 점검 기록 판정이라 서버 몫(아직 없음)
  const org = useOrgBusy(cancel), todayBusy = org.busy?.filter((b) => b.day === DAY_KEYS[new Date().getDay()]), hits = org.busy && busyOverlap(org.busy, DAY_KEYS[new Date().getDay()], p.start, p.end);
  return <>
    <div className="band" data-band><Ic d={IC.play} />모의 실행 · 시뮬 · {SPEED} 배<span className="u6-bandsub">실제 로봇은 움직이지 않습니다</span></div>
    <div className="map" style={{ left: '24px', top: '128px', width: '1476px', height: '692px', border: '1.5px dashed rgba(159,182,255,.5)' }} aria-label="모의 실행 지도">
      <div className="stage" style={{ inset: 0 }}><RouteStage x={x} route={route} rehearse>{sim && <Dot robot={sim} route={route} />}</RouteStage></div>
      <div className="chips"><span className="g dk" style={{ gap: '8px' }}><Ic d={IC.robot} />{shownName || '시뮬 로봇 없음'}</span>
        <span className="g dk" style={{ gap: '10px' }}><i style={{ width: '22px', borderTop: '3px solid #00c389' }} />실제<i style={{ width: '22px', borderTop: '3px dashed #4c9bff' }} />모의 실행</span></div>
    </div>
    <Progress sims={sim ? [sim, ...sims.filter((r) => r !== sim)] : sims} lead={shownName} x={x} own={g.own?.run_id ?? g.mine} at={ticks(p.start, p.end)} checks={checks} />
    <div className="pane" style={{ left: '1524px', top: '128px', right: '24px', bottom: '24px', padding: '22px' }} aria-label="모의 실행">
      <div className="lab">모의 실행 · {x.name}</div>
      <div className="ttl" style={{ marginTop: '4px' }}>{p.start} ~ {p.end} · {shownName}</div>
      <div className="lab" style={{ margin: '18px 0 8px' }}>배속</div>
      <div className="mseg" aria-disabled="true" title="배속은 서버에 값이 없어 바꿀 수 없습니다" data-locked>{SPEEDS.map((k) => <span key={k} className={k === SPEED ? 'on' : undefined}>{k} 배</span>)}</div>
      <div className="row" style={{ justifyContent: 'space-between', margin: '20px 0 6px' }}><span className="lab">지금까지 점검</span><span className="lab">생기면 지도에 표시</span></div>
      {(['겹침', '충돌', '중복', '혼잡'] as const).map((t) => { const v: Chk = t === '혼잡' ? { text: hits ? (hits.length ? `겹침 · ${hits.map(busyText).join(' · ')}` : '겹치지 않음') : org.busy === null ? '혼잡 시간 받는 중' : NO }
          : checks ? checkText(t, checks) : t === '중복' && org.dup != null ? { text: `같은 곳 ${durText(org.dup)} 안 · 시작할 때 서버가 봄` } : { text: AFTER };
        return <div key={t} className="chk" data-chk={t}><span className={v.bad ? 'bad' : checks ? 'ok' : 'mu2'}><Ic d={IC.clock} /></span><div>{t}</div><span className={`v ${v.bad ? 'bad' : 'mu2'}`}>{v.text}</span></div>; })}
      {sim && <Battery robot={sim} />}
      <div style={{ marginTop: '22px', padding: '16px 18px', borderRadius: '14px', background: 'rgba(255,255,255,.03)', border: '1px solid var(--line)' }} data-rehearse-basis>
        <div className="lab" style={{ marginBottom: '10px' }}>이 모의 실행의 기준</div>
        <div style={{ display: 'grid', gridTemplateColumns: '92px 1fr', rowGap: '10px', fontSize: '13.5px', fontWeight: '600' }}>
          <span className="lab">지도</span><span>{route.place ? `${floorName(route.place.floor.name)}${route.v ? ` · 판 ${route.v.number}` : ''}` : NO}</span>
          <span className="lab">물리</span><span>MuJoCo{p.gait ? ` · ${MODES.find(([, v]) => v === p.gait)?.[0] ?? p.gait} Mode` : ''}</span>
          <span className="lab">중복</span><span className="mu2">{org.dup != null ? `같은 곳을 ${durText(org.dup)} 안에 다시 점검하면 겹침` : NO}</span>
          <span className="lab">혼잡</span><span className="mu2">{todayBusy ? (todayBusy.length ? `오늘 ${todayBusy.length} 번 · ${todayBusy.map(busyText).join(' · ')}` : '오늘 0 번') : NO}</span></div></div>
      {mapMismatch && <Why alert data-rehearse-map-mismatch>{REHEARSE_MAP_MISMATCH}</Why>}
      {!sim && <Why alert={!rehearsing || !!reh.msg}>{rehearsing ? reh.msg || `${chosen.name} 자리에 예행 로봇을 띄우는 중` : '이 조직에 시뮬 로봇이 없어 모의 실행을 돌릴 수 없습니다.'}</Why>}
      {/* 이 화면이 띄운 실행이 아니면(다른 실행 중 포함) 까닭을 보임: 전엔 !g.on 이라 시뮬이 다른 실행 중일 때 「시작」 만 꺼지고 까닭이 없었음(팀장 15:54 e2e · Go2 X) */}
      {sim && !mapMismatch && !finished && (!g.ownOn || (!g.lease && !held)) && (g.why || g.say || g.failedRoute) && <div className="u6-whyslot" style={{ bottom: '92px' }}>
        <p className={`lab u6-why${g.say ? ' bad' : ''}`} role={g.say ? 'alert' : 'status'} data-rehearse-gate>{g.say || g.why}</p>
        {g.failedRoute && <RouteRecovery key={`${g.failedRoute.run_id}:${g.failedRoute.step}`} robotId={sim.id} robot={sim}
          runId={g.failedRoute.run_id} step={g.failedRoute.step} plain="btns" primary="btnp" onDelivered={g.trackRecovery} />}
        {g.act && <button type="button" className="btns" style={{ height: '40px', padding: '0 14px', borderColor: 'rgba(242,183,5,.5)', color: '#f2b705' }} disabled={g.act.busy} onClick={g.act.run} data-rehearse-act><Ic d={IC.warn} />{g.act.label}</button>}</div>}
      <div className="row" style={{ position: 'absolute', left: '22px', right: '22px', bottom: '22px', gap: '8px' }}>
        {g.ownOn ? <button type="button" className="btns" style={{ width: '110px', height: '54px', fontSize: '14.5px' }} disabled={g.sending || !(g.lease || held)} title={g.lease || held ? undefined : '이어 가기는 조종권이 있어야 보냅니다'} data-rehearse-pause
            onClick={() => held ? rt.pauseRun(sim!.id, g.own!.run_id) : g.control(g.own!.status === 'PAUSED' ? 'resume' : 'pause')}>{g.own!.status === 'PAUSED' ? '이어 가기' : '멈춤'}</button>
          : !g.failedRoute && <button type="button" className="btns" style={{ width: '110px', height: '54px', fontSize: '14.5px' }} disabled={mapMismatch || !g.can} data-rehearse-start onClick={g.go}><Ic d={IC.play} />{g.sending ? '보내는 중…' : '시작'}</button>}
        <Done robot={sim} run={g.own} go={toReport} /></div>
    </div>
    <button type="button" className="u6-close lab u6-link" onClick={leave} data-rehearse-close>‹ 임무 목록</button>
    {g.dup && <DupAsk dup={g.dup} cancel={g.dupCancel} go={g.dupGo} />}
  </>;
}

function Battery({ robot }: { robot: Robot }) {
  const l = useLive(robot.id), b = l.state?.battery?.soc ?? robot.battery;
  return <div className="chk" data-chk="배터리"><span className={b == null ? 'mu2' : 'ok'}><Ic d={IC.battery} /></span><div>배터리</div><span className={`v ${b == null ? 'mu2' : 'ok'}`}>{b == null ? NO : `지금 ${Math.round(b)} %`}</span></div>;
}

/** 결과 바로 보기: 이 화면에서 본 실행이 끝났을 때(끝난 실행 id 로 보고서) */
function Done({ robot: r, run, go }: { robot?: Robot; run: RunSnapshot | null; go: (run: string, robot: string) => void }) {
  const ok = !!r && !!run && DONE.includes(run.status);
  return <button type="button" className="btns endr" style={{ flex: '1', height: '54px', fontSize: '14.5px' }} disabled={!ok} title={ok ? undefined : '실행이 끝나면 보고서를 봅니다'}
    onClick={() => run && r && go(run.run_id, r.id)} data-to-result>결과 바로 보기</button>;
}

/** 아래 진행 칸: 시뮬 로봇마다 지점 진행(state.run.progress) · 상태 · 이 화면에서 본 경과 */
function Progress({ sims, lead, x, own, at, checks }: { sims: Robot[]; lead: string; x: Scenario; own: string; at: string[]; checks: RunChecks | null }) {
  // 지난 만큼 채움의 기준 시간: 지점 사이 직선 길이 / 0.5 m/s + 지점마다 5 초(시뮬 START 걸음 · 대략)
  const est = Math.max(10, x.waypoints.reduce((a, w, k) => a + (k ? Math.hypot(w.x - x.waypoints[k - 1].x, w.y - x.waypoints[k - 1].y) : 0), 0) / 0.5 + 5 * x.waypoints.length);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  return <div className="pane" style={{ left: '24px', top: '844px', width: '1476px', bottom: '24px', padding: '18px 24px', border: '1.5px dashed rgba(159,182,255,.4)' }} aria-label="모의 실행 진행">
    <div className="row" style={{ gap: '16px', marginBottom: '10px' }}><span className="row num" style={{ gap: '8px', fontSize: '24px', fontWeight: '800', color: '#4c9bff' }}><Ic d={IC.clock} s={22} />{hm(now.toISOString())}</span>
      <span className="lab">지금 시각 · 지점 진행은 로봇이 보낸 실행 상태</span>
      <span className="row" style={{ marginLeft: 'auto', gap: '10px', fontSize: '13.5px', fontWeight: '600', color: '#c9cfd8' }}><Ic d={IC.cube} />물리 점검 · MuJoCo · {checks ? checkText('물리 점검', checks).text : AFTER}</span></div>
    <div style={{ position: 'relative' }}>{sims.map((r, k) => <Row key={r.id} r={r} label={k === 0 && lead ? lead : r.name} lead={k === 0} est={est} now={now.getTime()} own={k === 0 ? own : ''} />)}</div>
    {sims.length > 0 && at.length > 0 && <div className="row lab num" style={{ gap: '14px', fontSize: '11.5px', marginTop: '4px' }} data-ticks>
      <span style={{ width: '120px' }} /><span style={{ flex: '1', display: 'flex', justifyContent: 'space-between' }}>{at.map((t, k) => <span key={k}>{t}</span>)}</span><span style={{ width: '300px' }} /></div>}
    {!sims.length && <Why>로봇 탭에서 시뮬 로봇을 만들면 여기서 고릅니다.</Why>}
  </div>;
}
/** 이 화면이 보낸 실행(own)만 이 임무의 진행. 로봇이 다른 실행 중이면 그렇다고만 적는다 */
/** 첫 줄 = 이번 예행. 다른 시뮬은 같은 시간 다른 실행이 돌 때만 줄을 보인다(팀장 12/03 19:21) */
function Row({ r, label, lead, est, now, own }: { r: Robot; label: string; lead: boolean; est: number; now: number; own: string }) {
  const l = useLive(r.id), cur = l.state?.run, other = !!cur && cur.run_id !== own && !DONE.includes(cur.status), run = cur && cur.run_id === own ? cur : null, seen = useRef<{ id: string; at: number } | null>(null);
  if (run && seen.current?.id !== run.run_id) seen.current = { id: run.run_id, at: now };
  const s0 = seen.current ? Math.round((now - seen.current.at) / 1000) : 0, f = !run ? 0 : DONE.includes(run.status) ? 1 : Math.max(run.progress.total ? run.progress.done / run.progress.total : 0, Math.min(.95, s0 / est)), s = seen.current ? Math.round((now - seen.current.at) / 1000) : 0;
  if (!lead && !other) return null;
  return <div className="row" style={{ height: '30px', gap: '14px' }} data-progress={r.id}><span style={{ width: '120px', fontSize: '13.5px', fontWeight: '800', whiteSpace: 'nowrap' }} translate="no" data-progress-label>{label}</span>
    <span style={{ position: 'relative', flex: '1', height: '20px', borderRadius: '6px', background: 'rgba(255,255,255,.04)' }}>
      <i style={{ position: 'absolute', left: 0, width: '100%', top: 0, bottom: 0, borderRadius: '6px', border: '1.5px dashed #4c9bff', background: 'rgba(159,182,255,.12)' }} />
      <i style={{ position: 'absolute', left: 0, width: `${f * 100}%`, top: 0, bottom: 0, borderRadius: '6px', background: 'rgba(159,182,255,.35)' }} /></span>
    <span className="lab" style={{ width: '300px' }} data-progress-text>{(other ? `같은 시간 다른 실행 중` : run ? `${RUN_STATUS[run.status]} · ${run.progress.done}/${run.progress.total} · 본 지 ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}${run.wait_reason === 'LINK_LOST' ? ' · 연결 끊김으로 멈춤' : ''}` : '시작 전')}</span></div>;
}

type Got<T> = { ok: T } | { why: string } | null;
const fail = (e: unknown) => (e instanceof ApiFail ? e.message : '서버에 닿지 못했습니다. 잠시 뒤 다시 시도하세요.');

/** u6_7 모의 실행 보고서: 끝난 실행 기록 · 지점 도착 · 단계 결과 · 실패 까닭. 추천은 서버에 없음 */
export function Result({ x, route, run, robot, user, cancel, close, again, edit, fix, applyFix }: { x: Scenario; route: Route; run: string; robot?: Robot; user?: Ctx['user']; cancel?: AbortSignal; close: () => void; again: () => void; edit: () => void;
  fix?: Fix | null; applyFix?: () => void }) {
  const lang = useLang();
  const [h, setH] = useState<Got<RunHistory>>(null), [evs, setEvs] = useState<Got<Ev[]>>(null), [n, setN] = useState(0), [page, setPage] = useState(0);
  useEffect(() => {
    let live = true; setH(null); setEvs(null);
    api.runHistory(run, cancel).then((r) => live && setH({ ok: r }), (e) => live && setH({ why: fail(e) }));
    api.events(new URLSearchParams({ run_id: run, limit: '100' }), cancel).then((r) => live && setEvs({ ok: r.items }), (e) => live && setEvs({ why: fail(e) }));
    return () => { live = false; };
  }, [run, n]);   // eslint-disable-line react-hooks/exhaustive-deps
  const r = h && 'ok' in h ? h.ok : null, list = evs && 'ok' in evs ? withSkips(stops(evs.ok), evs.ok) : [];
  const crossing = evs && 'ok' in evs ? evs.ok.find((e) => e.code === 'SIM_ROUTE_CONFLICT') : undefined;
  const failEv = evs && 'ok' in evs ? evs.ok.find((e) => e.code === 'RUN_FAILED' || e.code === 'RUN_CANCELED') : undefined;
  const failCode = failEv && typeof (failEv.data as Record<string, unknown>)?.fail_code === 'string' ? String((failEv.data as Record<string, unknown>).fail_code) : '';
  const checkBad = !!r?.checks && (['겹침', '충돌', '중복', '물리 점검'] as const).some((t) => checkText(t, r.checks!).bad);
  const pass = r?.status === 'COMPLETED' && !checkBad, badN = list.filter((s) => s.results?.steps?.some((t) => t.status === 'FAILED')).length;
  const total = x.waypoints.length, arrived = list.filter((s) => s.arrived).length;
  // 추천 = 이 실행 기록에서 바로 나오는 것만(실패 · 할 일 안 한 지점 · 점검 문제). 새 출발 시각 계산은 서버에 없어 내지 않음
  const recs: string[] = [];
  if (r) {
    for (const st of list) { const bad = st.results?.steps?.find((t) => t.status === 'FAILED');
      if (bad) recs.push(`${stopName(x, st.idx)}: ${bad.failure_reason || bad.failure_code || '단계 실패'} → 그 지점 할 일을 확인하고 다시 모의 실행`);
      else if (st.skip != null && !st.arrived) recs.push(`${stopName(x, st.idx)}: 할 일을 안 했습니다 → 지점 사이를 띄우거나 멈추지 말고 다시 모의 실행`); }
    const c = r.checks;
    if (c?.overlaps && c.closest_robot) recs.push(`${c.closest_robot} 와 ${c.closest_m} m${c.closest_at ? ` (${hm(c.closest_at)})` : ''} → 그 로봇이 지난 뒤로 출발을 늦추거나 다른 길`);
    if (c?.wall_hits) recs.push(`벽 · 배관 막힌 칸을 ${c.wall_hits} 번 지났습니다 → 그 구간 경로를 옮기세요`);
    if (c?.falls) recs.push(`넘어짐 ${c.falls} 번 → 걷기 모드를 바꾸고 다시 모의 실행`);
    if (c?.dup_last_ended_at) recs.push(`${hm(c.dup_last_ended_at)} 에 같은 임무가 끝났습니다 → ${durText(c.dup_inspect_min)} 뒤로 일정`);
    if (r.status !== 'COMPLETED') recs.push(`${RUN_STATUS[r.status] ?? r.status}: ${failCode ? RUN_FAIL[failCode] ?? failCode : '까닭 받기 전'} → 다시 모의 실행`);
  }
  // 주의할 곳(시안 u6_7 · 1204c 대조 4): 이 실행 기록에서 나온 자리만 = 실패 · 할 일 안 한 지점(시나리오 지점 이름) + 예행 겹침 사건(SIM_ROUTE_CONFLICT). 좌표가 없어 지도 위 표지는 그리지 않음
  const spots: { k: string; bad: boolean; t: string; d: string; href?: string }[] = [
    ...list.filter((st) => st.results?.steps?.some((t) => t.status === 'FAILED') || (st.skip != null && !st.arrived)).map((st) => { const bad = st.results?.steps?.find((t) => t.status === 'FAILED');
      return { k: `s${st.idx}`, bad: !!bad, t: stopName(x, st.idx), d: bad ? bad.failure_reason || bad.failure_code || '단계 실패' : SKIP_WHY[st.skip!] ?? `가지 않음 · ${st.skip || '까닭 없음'}` }; }),
    ...(evs && 'ok' in evs ? evs.ok.filter((e) => e.code === 'SIM_ROUTE_CONFLICT').map((e) => ({ k: e.id, bad: true, t: '겹침', d: evText(e, lang), href: `#/history?event_id=${encodeURIComponent(e.id)}` })) : []),
  ].slice(0, 2);
  const shown = list.slice(page * 3, page * 3 + 3);
  const org = useOrgBusy(cancel), busyRun = org.busy && r ? busyDuring(org.busy, r.started_at, r.ended_at) : null;
  return <>
    <div className="band" data-band><Ic d={IC.play} />모의 실행 끝 · 시뮬<span className="u6-bandsub">결과를 보고 다음 단계를 고르세요</span></div>
    <div className="map" style={{ left: '24px', top: '128px', width: '820px', bottom: '24px', border: '1.5px dashed rgba(159,182,255,.5)' }} aria-label="모의 실행 지도">
      <div className="stage" style={{ inset: 0 }}><RouteStage x={x} route={route} rehearse>{robot && <Dot robot={robot} route={route} />}</RouteStage></div>
      <div className="g dk pill" style={{ left: '16px', top: '16px' }}><Ic d={IC.pin} /><span data-result-tag>도착 {arrived} / {total}{badN ? ` · 실패 지점 ${badN}` : ''}</span></div>
    </div>
    <div className="pane" style={{ left: '868px', top: '128px', width: '560px', bottom: '24px', padding: '24px' }} aria-label="모의 실행 보고서">
      <div className="row" style={{ gap: '10px' }}><span className={pass ? 'ok' : 'bad'}><Ic d={IC.doc} s={20} /></span><span className="ttl">모의 실행 보고서</span>
        {r && <span data-verdict style={{ marginLeft: 'auto', height: '32px', padding: '0 12px', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13.5px', fontWeight: '800',
          ...(pass ? { color: '#00c389', background: 'rgba(0,195,137,.12)', border: '1px solid rgba(0,195,137,.45)' } : { color: '#ff4d4f', background: 'rgba(255,77,79,.12)', border: '1px solid rgba(255,77,79,.45)' }) }}>
          <Ic d={pass ? IC.check : IC.x} />{pass ? '통과' : '통과 못 함'}</span>}</div>
      {!h && <Why>실행 기록을 받는 중…</Why>}
      {h && 'why' in h && <p className="lab u6-why" role="alert">실행 기록을 받지 못했습니다. {h.why} <button type="button" className="btns" onClick={() => setN((k) => k + 1)}>다시 시도</button></p>}
      {r && <>
        <div className="row" style={{ justifyContent: 'space-between', margin: '20px 0 6px' }}>
          <div><div className="lab">걸린 시간</div><b className="num" style={{ fontSize: '22px' }} data-took>{r.ended_at ? took(Date.parse(r.ended_at) - Date.parse(r.started_at)) : '끝나지 않음'}</b></div>
          <div><div className="lab">도착 지점</div><b className="num" style={{ fontSize: '22px' }}>{arrived}</b><small className="mu2"> / {total}</small></div>
          <div><div className="lab">실패 지점</div><b className="num" style={{ fontSize: '22px' }}>{badN}</b><small className="mu2"> 곳</small></div>
          <div><div className="lab">층</div><b style={{ fontSize: '16px' }}>{floorName(r.floor_name)}</b></div></div>
        {!pass && <div className="row" style={{ gap: '14px', padding: '14px 0', borderBottom: '1px solid var(--line)' }} data-fail><span className="bad"><Ic d={IC.warn} /></span>
          <div style={{ flex: '1' }}><div style={{ fontSize: '15px', fontWeight: '800' }}>{RUN_STATUS[r.status] ?? r.status}</div><div className="lab" style={{ marginTop: '3px' }}>{failCode ? RUN_FAIL[failCode] ?? failCode : '까닭 받기 전'}</div></div>
          <span className="bad" style={{ fontSize: '14px', fontWeight: '800' }}>통과 못 함</span></div>}
        {/* 겹침은 저장된 예행 기록만 표시한다. 사건이 없으면 측정 여부를 알 수 없다. */}
        {(['겹침', '충돌', '중복', '혼잡', '물리 점검'] as const).map((t) => { const v: Chk = t === '혼잡' ? { text: busyRun ? (busyRun.length ? `겹침 · ${busyRun.map(busyText).join(' · ')}` : '겹치지 않음') : '혼잡 시간 받는 중' }
            : r.checks ? checkText(t, r.checks) : { text: r.ended_at ? '이 서버 판은 점검 값을 계산하지 않습니다' : AFTER };
          return <div key={t} className="row" style={{ gap: '14px', padding: '12px 0', borderBottom: '1px solid var(--line)' }} data-chk={t}>
          <span className={v.bad ? 'bad' : r.checks || t === '혼잡' ? 'ok' : 'mu2'}><Ic d={v.bad ? IC.warn : IC.check} /></span><div style={{ flex: '1', fontSize: '15px', fontWeight: '800' }}>{t}</div>
          <span className={`lab${v.bad ? ' bad' : ''}`} style={{ fontSize: '13px', fontWeight: '700', maxWidth: '75%', overflowWrap: 'anywhere' }}>
            {t === '겹침' && crossing ? <a className="u6-link" translate="no" href={`#/history?event_id=${encodeURIComponent(crossing.id)}`}>{evText(crossing, lang)}</a> : v.text}
          </span></div>; })}
        {!!spots.length && <><div className="lab" style={{ margin: '20px 0 10px' }}>주의할 곳</div>
          {spots.map((c) => <div key={c.k} className="row" style={{ gap: '12px', padding: '12px 14px', borderRadius: '13px', background: 'rgba(255,255,255,.03)', border: '1px solid var(--line)', marginBottom: '8px' }} data-spot={c.k}>
            <span className={c.bad ? 'bad' : 'wn'}><Ic d={IC.pin} /></span><div style={{ minWidth: 0 }}><div style={{ fontSize: '14px', fontWeight: 700 }}>{c.t}</div>
              <div className="lab" style={{ marginTop: '2px', overflowWrap: 'anywhere' }}>{c.href ? <a className="u6-link" translate="no" href={c.href}>{c.d}</a> : c.d}</div></div></div>)}</>}
        <div className="lab" style={{ margin: '18px 0 6px' }}>지점</div>
        {shown.map((s) => { const bad = s.results?.steps?.some((t) => t.status === 'FAILED');
          return <div key={s.idx} className="row" style={{ gap: '14px', padding: '14px 0', borderBottom: '1px solid var(--line)' }} data-stop-row={s.idx + 1}>
            <span className={bad ? 'bad' : s.arrived ? 'ok' : 'wn'}><Ic d={bad ? IC.warn : s.arrived ? IC.check : IC.clock} /></span>
            <div style={{ flex: '1' }}><div style={{ fontSize: '15px', fontWeight: '800' }} data-stop-name>{stopName(x, s.idx)}</div><div className="lab" style={{ marginTop: '3px' }} data-stop-why>{s.name ? `할 일 ${s.name} · ` : ''}{s.skip != null && !s.arrived ? SKIP_WHY[s.skip] ?? `가지 않음 · ${s.skip || '까닭 없음'}` : `${s.arrived ? `${hm(s.arrived)} 도착` : '도착 기록 없음'} · ${result(s.results)}`}</div></div>
            <span className={bad ? 'bad' : s.arrived ? 'ok' : 'wn'} style={{ fontSize: '14px', fontWeight: '800' }}>{bad ? '실패' : s.arrived ? '도착' : s.skip != null ? '할 일 안 함' : ''}</span></div>; })}
        {evs && 'ok' in evs && !list.length && <Why>이 실행의 지점 기록 0 건</Why>}
        {evs && 'why' in evs && <p className="lab u6-why" role="alert">지점 기록을 받지 못했습니다. {evs.why}</p>}
        <Pager n={list.length} per={3} at={page} go={setPage} label="지점" />
        <div className="lab row" style={{ gap: '6px', position: 'absolute', left: '24px', bottom: '24px' }}><Ic d={IC.doc} />{REH_RUNS.has(run) ? <>예행 기록은 이 보고서에만 남습니다 ·</> : <>보고서는 기록 탭에 남습니다 ·</>} {hm(r.started_at)} 모의 실행{(RUN_AS.get(run) ?? robot?.name) ? ` · ${RUN_AS.get(run) ?? robot?.name}` : ''}</div>
      </>}
    </div>
    <div className="pane" style={{ left: '1452px', top: '128px', right: '24px', padding: '24px' }} aria-label="추천" data-rec>
      <div className="ttl" style={{ fontSize: '18px' }}>{pass ? '다음 할 일' : '추천'}</div>
      {r && <RecordedRouteRecovery run={r} events={evs && 'ok' in evs ? evs.ok : []} robotId={robot?.id} robots={robot && [robot]}
        user={user} plain="btns" primary="btnp" />}
      {r && (pass ? <p className="lab" style={{ margin: '8px 0 18px', fontSize: '14px' }} data-rec-pass>통과 · 이대로 일정에 넣을 수 있습니다. 임무 목록에서 「일정에 추가」 를 누르세요.</p>
        : <><div className="lab" style={{ margin: '4px 0 16px' }}>통과 못 함 항목을 피하는 방법</div>
          {/* 시안 u6_7 .rec 카드: 제목 = 할 일(「→」 뒤) · 설명 = 까닭(앞). 첫 카드만 초록 테(.rec.on). 오른쪽 「겹침 0」 같은 예상 값은 서버에 없어 뺌 */}
          <div data-rec-items>{recs.map((t, k) => { const [why, todo] = t.includes(' → ') ? [t.slice(0, t.indexOf(' → ')), t.slice(t.indexOf(' → ') + 3)] : ['', t];
            return <div key={k} className={k === 0 ? 'rec on' : 'rec'} style={{ padding: '16px', borderRadius: '16px', marginBottom: '10px', ...(k === 0 ? { border: '1px solid rgba(0,195,137,.55)', background: 'rgba(0,195,137,.08)' } : { border: '1px solid var(--line)', background: 'rgba(255,255,255,.03)' }) }} data-rec-item>
              <b style={{ fontSize: '15.5px' }}>{todo}</b>{why && <div className="lab" style={{ marginTop: '5px', lineHeight: 1.5 }}>{why}</div>}</div>; })}</div></>)}
      {fix && <Why data-fix-note>{pass ? `고장 로봇의 남은 일 ${fix.items.length} 건을 이 배정으로 바꿀 수 있습니다.` : '모의 실행이 통과해야 재배정을 일정에 넣습니다.'}</Why>}
      {fix?.msg && !fix.msg.ok && <Why alert>{fix.msg.text}</Why>}
      <div style={{ display: 'grid', gap: '10px' }}>
        {fix && pass ? <button type="button" className="btnp again" style={{ height: '54px', fontSize: '15px' }} disabled={fix.busy} onClick={applyFix} data-fix-apply><Ic d={IC.check} />{fix.busy ? '바꾸는 중…' : '이 배정으로 일정 바꾸기'}</button>
          : <button type="button" className={pass ? 'btns again' : 'btnp again'} style={{ height: '50px', fontSize: '15px' }} onClick={again} data-again><Ic d={IC.play} />{pass ? '다시 모의 실행' : '이 방법으로 다시 모의 실행'}</button>}
        {!pass && <button type="button" className="btns fix" style={{ height: '50px', fontSize: '14.5px' }} onClick={edit} data-fix-route><Ic d={IC.pin} />경로 직접 고치기</button>}</div>
    </div>
    <button type="button" className="u6-close lab u6-link" onClick={close}>‹ 임무 목록</button>
  </>;
}


/** 보고서 지점 줄에 RUN_WAYPOINT_SKIPPED(까닭) 지점을 더한다(runreport.stops 는 다른 화면 저장 값이라 그대로) */
export function withSkips(list: ReturnType<typeof stops>, evs: Ev[]): (ReturnType<typeof stops>[number] & { skip?: string })[] {
  const by = new Map<number, ReturnType<typeof stops>[number] & { skip?: string }>(list.map((s) => [s.idx, { ...s }]));
  for (const e of evs) { const d = (e.data ?? {}) as Record<string, unknown>; if (e.code !== 'RUN_WAYPOINT_SKIPPED' || typeof d.idx !== 'number') continue;
    const s = by.get(d.idx) ?? { idx: d.idx, name: typeof d.mission_name === 'string' ? d.mission_name : '' }; s.skip ??= typeof d.reason === 'string' ? d.reason : ''; by.set(d.idx, s); }
  return [...by.values()].sort((a, b) => a.idx - b.idx);
}

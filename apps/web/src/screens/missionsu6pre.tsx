/** 시안 u15_2 «실제 로봇 시작 전 점검» 창과, 모의 실행(u6_6)이 같이 쓰는 실행 관문.
 *  관문 순서는 옛 실행 칸(missionrun RunCtl)과 같다: 실기 실행 기능 · 조종권 · 정지 잠금 · 배정 · 판 확인. 서버가 다시 본다.
 *  점검 줄은 모두 실제 값: 연결(화면 소켓 · 로봇 latency_ms) · 조종권(holder) · 로봇 상태(걸음 · 자세 · 배터리 · 관절 온도 최고) · 시작 자리(로봇 위치와 첫 지점 거리) */
import { useEffect, useRef, useState } from 'react';
import type { Assignment, RunSnapshot, Scenario } from '../../../contracts/ts';
import { useStopPress } from '../App';
import { ApiFail, api } from '../api';
import type { Robot, User } from '../fake';
import { failStamp, routeFailed, rt, runSay, useLive, type DupInspect, type RunReq } from '../rt';
import { dupText } from '../robotact';
import { gateGo, leaseGate, RouteRecovery, useAssign, useRef0, useRunPrecheck } from './missionrun';
import { IC, Ic } from './missionsu6';
import type { Rehearse as AtMap } from './keep';

const DONE: RunSnapshot['status'][] = ['COMPLETED', 'FAILED', 'CANCELED'];
const GAIT: Record<string, string> = { classic: 'Classic', sport: 'Sports', start: 'START', ame2: 'AME-2' };
/** 로봇 상태 줄의 앉음(서버 SITTING · 043a4349): 앉은 채로는 걷지 못해 주의 · 먼저 할 일 */
export const PRE_SITTING = '앉아 있음 · 걸으려면 먼저 앉은 자세에서 일어서기';
const POSE: Record<string, string> = { STANDING: '서 있음', LYING: '엎드림', TRANSITIONING: '자세 바꾸는 중', UNKNOWN: '자세 모름', SITTING: PRE_SITTING };
/** 시작 자리 어긋남이 이보다 크면 주의(m) */
export const START_OFF_M = 0.5;

export type Row = { key: string; ok: boolean; label: string; text: string };
export type Act = { label: string; run: () => void; busy?: boolean } | null;

export const REHEARSE_MAP_MISMATCH = '이 임무는 다른 지도 판에 저장돼 있습니다. 선택한 지도로 저장된 임무에서 모의 실행을 시작하세요.';

/** 한 로봇 · 한 임무의 실행 관문. go = 실행(run.start), act = 지금 막힌 관문을 푸는 한 단추(조종권 잡기 · 잠금 해제 · 배정) */
export function useRunGate(robot: Robot | undefined, scen: Scenario | undefined, user: User, cancel?: AbortSignal, chosenMap?: AtMap | null) {
  const id = robot?.id ?? '';
  useEffect(() => (id ? rt.watch(id) : undefined), [id]);
  const l = useLive(id), link = rt.link(), s = l.state, run = s?.run, on = !!run && !DONE.includes(run.status), q = l.runReq;
  const [n, setN] = useState(0), a0 = useAssign(id, scen?.id, cancel), [made, setMade] = useState<Assignment | null>(null);
  useEffect(() => setMade(null), [id, scen?.id]);
  const assign = made ?? a0, ref = useRef0(scen ?? null, assign);
  const mapMismatch = !!chosenMap && !!ref && (ref.floor_id !== chosenMap.floor || (!!chosenMap.version && ref.map_version_id !== chosenMap.version));
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [key, setKey] = useState(''), [mine, setMine] = useState('');
  const [recoverySource, setRecoverySource] = useState('');
  void n;
  useEffect(() => { setErr(''); setKey(''); setMine(''); setRecoverySource(''); }, [id, scen?.id]);
  const [errAt, setErrAt] = useState(0);   // 배정 실패를 담은 차례(rt failStamp · 조종권 실패 · 실행 거절과 같은 셈)
  // 경로 구역(12/03): 서버 실행 전 점검의 ROUTE_ZONES 한 항목. 서버 점검은 실기만이라 시뮬은 묻지 않는다(시뮬은 run.start 관문이 같은 규칙으로 거절).
  // 서버가 그 항목을 주지 않으면(이전 서버 · 실패) 줄을 두지 않는다
  const aid = assign?.status === 'ACTIVE' && robot && !robot.sim ? assign.id : '';
  const [zone, setZone] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    setZone(null);
    if (!aid) return;
    let live = true;
    api.precheck(aid, cancel).then((r) => { const z = r?.items?.find((i) => i.key === 'ROUTE_ZONES'); if (live && z) setZone({ ok: z.ok, text: z.message }); }, () => {});
    return () => { live = false; };
  }, [aid]);   // eslint-disable-line react-hooks/exhaustive-deps

  const rows: Row[] = [];
  const net = link.at === 'open', lat = s?.latency_ms;
  rows.push({ key: 'link', ok: net && s?.connection === 'ONLINE', label: '연결',
    text: !net ? link.why ?? '서버에 연결하는 중' : s?.connection !== 'ONLINE' ? '로봇이 끊겨 있음' : `서버 · 로봇${lat != null ? ` ${Math.round(lat)} ms` : ''}` });
  rows.push({ key: 'lease', ok: !!l.lease, label: '조종권',
    text: l.lease ? '나만 조종' : l.holder?.type === 'USER' ? `${l.holder.name} 님이 조종 중` : l.holder ? '다른 실행이 쥐고 있음' : '비어 있음 · 잡아야 시작' });
  const temps = (s?.robot_info?.temperature?.joints ?? []).filter((t): t is number => t != null), hot = temps.length ? Math.max(...temps) : null;
  const bat = s?.battery?.soc ?? robot?.battery ?? null;
  rows.push({ key: 'state', ok: !s?.latched && s?.status !== 'ERROR' && s?.posture?.state !== 'SITTING', label: '로봇 상태',
    text: [s?.gait?.gait ? GAIT[s.gait.gait] : null, s?.posture ? POSE[s.posture.state] : null, bat != null ? `배터리 ${Math.round(bat)} %` : null,
      hot != null ? `최고 관절 온도 ${Math.round(hot)} °C` : null, s?.latched ? '정지 잠금' : null, s?.status === 'ERROR' ? '오류' : null].filter(Boolean).join(' · ') || '상태를 받는 중' });
  const w0 = scen?.waypoints[0], at = s?.location;
  const off = w0 && at && at.x != null && at.y != null && at.floor_id === w0.floor_id ? Math.hypot(at.x - w0.x, at.y - w0.y) : null;
  rows.push({ key: 'start', ok: off != null && off <= START_OFF_M, label: '시작 자리',
    text: !w0 ? '지점을 먼저 찍기' : off == null ? (at?.floor_id && at.floor_id !== w0.floor_id ? '로봇이 다른 층에 있음' : '로봇 위치를 받지 못함') : off <= START_OFF_M ? `첫 지점과 ${off.toFixed(1)} m` : `첫 지점에서 ${off.toFixed(1)} m 떨어짐` });   // 로봇 지금 자리 ↔ 첫 지점 직선 거리(위치 오류 아님 · 주의만 · app-lx 23:42)

  const checking = !!robot && !robot.sim && !on && !!ref;
  const check = useRunPrecheck(checking ? ref.assignment_id : undefined, net && s?.connection === 'ONLINE', cancel);
  for (const item of check.items) {
    rows.push({ key: item.key, ok: item.ok, label: item.name,
      text: `${item.ok ? '통과' : '실패'} · ${item.message}` });
  }

  // 실행을 막는 관문(옛 RunCtl 과 같은 순서). 시작 자리는 주의만(서버가 막지 않음)
  let why = '', act: Act = null;
  const may = !!robot && (user.role === 'ORG_ADMIN' || robot.owner === user.id);
  if (!robot || !scen) why = '로봇과 임무를 고르세요.';
  else if (mapMismatch) why = REHEARSE_MAP_MISMATCH;
  // 로봇이 첫 지점과 다른 층(시뮬은 다른 세계)에 있으면 서버 지도 증명이 422 로 거절: 시작을 열어 두지 않음(Codex 20:25 img3 · 지붕 세계 K-03 의 1층 일정)
  else if (!on && w0 && at?.floor_id && at.floor_id !== w0.floor_id) why = `${robot.name} 이 이 임무 지도와 다른 층에 있어 시작할 수 없습니다. 같은 층 로봇에게 넘기세요.`;
  else if (!on && assign === null) {
    why = may ? '이 로봇에 배정하면 시작합니다.' : '이 로봇에 배정해야 시작합니다. 배정은 담당 로봇에만 할 수 있습니다.';
    // 답을 못 받은 시도를 다시 보내면 같은 key(서버가 첫 결과를 돌려줌 · 두 번 배정 안 됨). 서버가 답한 거절이면 key 를 비운다
    if (may) act = { label: busy ? '배정하는 중…' : '이 로봇에 배정', busy, run: () => {
      const k = key || crypto.randomUUID();
      setKey(k); setBusy(true); setErr('');
      api.assign({ scenario_id: scen.id, scenario_version: scen.version, robot_id: robot.id }, k, cancel).then((x) => { setBusy(false); setKey(''); setMade(x); setN((c) => c + 1); },
        (e: ApiFail) => { setBusy(false); if (e.code === 'CANCELED') return; if (e.said) setKey(''); setErrAt(failStamp());   // 실패마다 새 차례(같은 글이 다시 와도 가장 새 것)
          setErr(e.said ? `배정하지 못했습니다. ${e.message} (${e.code})` : `배정 요청의 답을 받지 못했습니다. ${e.message} 다시 누르면 같은 요청으로 보냅니다.`); });
    } };
  } else if (!on && assign?.status === 'PENDING') why = '배정이 결재를 기다립니다.';
  else if (!robot.sim && s?.real_run_ready !== true) why = '실기 실행기 연결과 현장 승인을 확인하세요.';
  else if (!l.lease) {
    why = [l.holder?.type === 'USER' ? (l.holder.id === user.id ? '다른 기기에서 조종 중입니다.' : `${l.holder.name} 님이 조종 중입니다.`) : l.holder ? '다른 실행이 조종권을 쥐고 있습니다.' : '실행은 조종권이 있어야 보냅니다.', l.notice].filter(Boolean).join(' ');   // 조종권 결과(회수 정지 확인 실패 등)도 이 줄에(Codex P2 b316d98a)
    const g = l.holder?.type === 'RUN' ? null : leaseGate(l, robot, user);   // 담당자 take · 담당 아닌 운영자 request · 총괄 lease_actions(lead 07:28)
    act = g && { label: g.busy && g.op === 'recall' ? '회수 중…' : g.label, run: () => gateGo(robot.id, g, user.id), busy: g.busy };
  } else if (s?.latched) { why = '로봇이 정지 잠금 상태입니다.'; act = { label: '잠금 해제', run: () => rt.unlock(robot.id) }; }
  else if (!on && assign === undefined) why = '배정을 확인하는 중…';
  else if (!on && !ref) why = '배정 · 지도 판을 확인하는 중…';
  else if (on) why = '이 로봇은 이미 임무를 실행 중입니다.';
  else if (checking && !check.ok) why = check.why;

  const sending = !!q && (q.phase === 'sending' || q.phase === 'sent');
  // 이 화면이 보낸 실행만 «내 실행»(멈춤 · 결과 보기). 로봇이 다른 임무를 돌리는 중이면 그 실행은 건드리지 않는다
  const start = (fromBeginning: boolean) => {
    if (why || sending || !ref || !robot) return;
    const rid = crypto.randomUUID();
    setMine(rid);
    rt.run(robot.id, 'start', { run_id: rid, ...ref, ...(fromBeginning && { start_from_beginning: true }) });
  };
  const own = run && mine && run.run_id === mine ? run : null;
  // 길 못 찾음(NAV_ROUTE_FAILED)으로 멈춘 이 실행: 다시 가기 · 건너뛰기(경로 복구 · MB39 팀장 12/03 13:30 · 11/26 14:50 「건너뛰기, 다시 가기」)
  const failedRoute = routeFailed(run) && (run === own || run.run_id === recoverySource) ? run : null;
  const trackRecovery = (runId: string) => {
    if (!failedRoute) return;
    setRecoverySource(failedRoute.run_id);
    setMine(runId);
  };
  // 시뮬 · 데모: 에이전트가 알린 run 은 서버가 RUN_STARTED 를 받아 적기 전(거절 · 격리될 수도 있음)에도 보인다.
  // 「시작했습니다」 는 서버 기록(GET /runs/{id}/history 200)이 생긴 뒤만(12/05 K-02 RUN_REPORT_CONFLICT 인데 시작 글)
  const [recorded, setRecorded] = useState(''), [unrecorded, setUnrecorded] = useState('');
  const ownEnded = useRef(false);
  ownEnded.current = !!own && DONE.includes(own.status);
  useEffect(() => {
    const runId = own?.run_id;
    if (robot?.sim !== true || !runId || recorded === runId || unrecorded === runId) return;
    const ac = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    const tick = () => api.runHistory(runId, ac.signal).then(() => setRecorded(runId), () => {
      if (ac.signal.aborted) return;
      if (ownEnded.current) setUnrecorded(runId); else t = setTimeout(tick, 1000);
    });
    tick();
    return () => { ac.abort(); clearTimeout(t); };
  }, [robot?.sim, own?.run_id, recorded, unrecorded]);
  const accepted = !!own && (robot?.sim === true ? recorded === own.run_id : (q?.run_id === mine && q.op === 'start' && q.phase === 'done')
                            || ['MOVING', 'AT_WAYPOINT', 'PERFORMING', 'WAIT_CONFIRM', 'COMPLETED'].includes(own.status));
  const lostStart = !!own && unrecorded === own.run_id && robot
    ? `${robot.name} 임무를 시작하지 못했습니다. 서버에 실행 기록이 생기지 않았습니다 (${own.fail_code ?? own.status}).` : '';
  const delivery = robot?.sim === false && q?.run_id === mine && sending
    ? q.phase === 'sent' ? '로봇의 실행 응답을 기다리는 중…' : '서버에 보내는 중…'
    : '';
  const control = (op: RunReq['op']) => { if (robot && own) rt.run(robot.id, op, { run_id: own.run_id }); };
  // 가장 새 실패가 앞(03 U8 · Codex 98d1936b · 51141c0c · 8318bde6): 배정 실패 · 조종권 실패(회수 정지 확인 실패 등 · 새 조종권을 받으면 지워짐) · 실행 거절 중
  // 담을 때 매긴 차례(rt failStamp)가 가장 늦은 것. 화면을 닫았다 열어도 차례는 그대로
  const leaseFail = l.fail && l.fail.text === l.notice ? l.fail.text : '',   // 글이 다른 안내로 바뀌면 실패로 보지 않음
    dup = q?.phase === 'rejected' ? q.dup : undefined,   // 중복 점검(u9_8): 거절 줄 대신 확인 창(DupAsk)
    runFail = q?.phase === 'rejected' && robot && !dup ? runSay(q.code ?? '', robot.name) : '';
  const say = ([[errAt, err], [l.fail?.seq ?? 0, leaseFail], [q?.at ?? 0, runFail], [Number.MAX_SAFE_INTEGER, lostStart]] as const).filter((x) => x[1]).reduce<readonly [number, string] | null>((b, x) => (!b || x[0] > b[0] ? x : b), null)?.[1] ?? '';
  return { rows, zone, why, act, go: () => start(false), goFromBeginning: () => start(true), mapMismatch, mapReady: !!ref, can: !why && !sending, sending, run, on, control, say, accepted, delivery,
    assigned: !!assign && assign.status === 'ACTIVE', lease: !!l.lease, mine, own, ownOn: !!own && !DONE.includes(own.status),
    failedRoute, trackRecovery, dup, dupGo: () => { if (robot) rt.runDupGo(robot.id); }, dupCancel: () => { if (robot) rt.runDupCancel(robot.id); } };
}
export type Gate = ReturnType<typeof useRunGate>;

/** 중복 점검 확인 창(u9_8 · 서버 RUN_DUPLICATE_INSPECTION) · 꼴은 이 파일의 점검 창(.dim · .md) 그대로, 점검 창 위에 겹친다. 취소 = 아무것도 보내지 않음 */
export function DupAsk({ dup, cancel, go }: { dup: DupInspect; cancel: () => void; go: () => void }) {
  const t = dupText(dup);
  return <>
    <div className="dim" style={{ zIndex: 22 }} />
    <div className="md" role="alertdialog" aria-labelledby="dup-ask-t" style={{ left: '660px', top: '300px', width: '600px', padding: '26px 30px 24px', zIndex: 23 }} data-dup-ask>
      <h2 id="dup-ask-t" style={{ fontSize: '20px' }}>{t.title}</h2>
      <div className="sb" data-dup-last>{t.last}</div><div className="sb" data-dup-allowed>{t.allowed}</div>
      <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
        <button type="button" className="btns" style={{ height: '52px', padding: '0 22px', fontSize: '15px' }} onClick={cancel} data-dup-cancel>취소</button>
        <button type="button" className="btnp" style={{ height: '52px', flex: '1', fontSize: '15.5px' }} onClick={go} data-dup-go>그래도 시작</button></div>
    </div>
  </>;
}

/** 시안 u15_2: 일정 칸 위에 뜨는 «○○ 실제 로봇으로 시작» 창 */
export function Preflight({ robot, scen, sub, user, cancel, close, stop }: { robot: Robot; scen: Scenario; sub: string; user: User; cancel?: AbortSignal; close: () => void; stop?: () => void }) {
  const g = useRunGate(robot, scen, user, cancel);
  const started = g.accepted;
  const stopPress = useStopPress(stop ?? (() => rt.stop(robot.id)));
  return <>
    <div className="dim" onClick={close} />
    <div className="md" role="dialog" aria-label="실제 로봇 시작 전 점검" style={{ left: '560px', top: '120px', width: '800px', padding: '28px 32px 26px' }} data-preflight-box>
      <div style={{ display: 'flex', alignItems: 'flex-start' }}><div><h2><span translate="no">{robot.name}</span> {robot.sim ? '시뮬 로봇' : '실제 로봇'}으로 시작</h2><div className="sb">{sub}</div></div>
        <button type="button" aria-label="닫기" onClick={close} data-preflight-x style={{ marginLeft: 'auto', width: '40px', height: '40px', borderRadius: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,.06)' }}><Ic d={IC.x} /></button></div>
      <div style={{ marginTop: '16px' }}>
        {g.rows.map((r, i) => <div key={r.key} className="ck" data-ck={r.key} data-ok={r.ok} style={i === g.rows.length - 1 ? { border: '0' } : undefined}>
          <span className={`o${r.ok ? '' : ' w'}`}><Ic d={r.ok ? IC.check : IC.warn} /></span>{r.label}<em className={r.ok ? undefined : 'up'} style={r.ok ? undefined : { color: '#f2b705' }}>{r.text}</em></div>)}
      </div>
      {g.failedRoute && <RouteRecovery key={`${g.failedRoute.run_id}:${g.failedRoute.step}`} robotId={robot.id} robot={robot}
        runId={g.failedRoute.run_id} step={g.failedRoute.step} plain="btns" primary="btnp" onDelivered={g.trackRecovery} />}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '20px', alignItems: 'center' }}>
        <button type="button" className="btns" style={{ height: '52px', padding: '0 22px', fontSize: '15px' }} onClick={close} data-preflight-cancel>취소</button>
        {stop && <button type="button" className="btns" style={{ height: '52px', padding: '0 22px', borderColor: 'var(--warn)', color: 'var(--warn)' }}
          data-preflight-stop {...stopPress}>STOP</button>}
        {g.act && <button type="button" className="btns" style={{ height: '52px', padding: '0 22px', fontSize: '15px', borderColor: 'rgba(242,183,5,.5)', color: '#f2b705' }} disabled={g.act.busy} onClick={g.act.run} data-preflight-act><Ic d={IC.warn} />{g.act.label}</button>}
        {!g.failedRoute && !robot.sim && g.can && !started && <button type="button" className="btns" style={{ height: '52px', padding: '0 22px', fontSize: '15px' }}
          onClick={g.goFromBeginning}>처음부터 실행</button>}
        {!g.failedRoute && <button type="button" className="btnp" style={{ height: '52px', flex: '1', fontSize: '15.5px' }} disabled={!g.can || !!started} onClick={g.go} data-preflight-go>{started ? '시작함' : g.sending ? '보내는 중…' : '실행'}</button>}</div>
      <div style={{ fontSize: '12.5px', fontWeight: '600', color: g.say ? '#ff4d4f' : 'var(--mu2)', marginTop: '10px', textAlign: 'right' }} role={g.say ? 'alert' : 'status'} data-preflight-why>
        {g.say || (started ? (robot.sim ? `${robot.name} 임무를 시작했습니다. 오늘 일정에서 진행을 봅니다.`
          : '임무를 시작했습니다. 이 창을 닫으면 조종권이 반납됩니다.') : g.delivery || g.why)}</div>
    </div>
    {g.dup && <DupAsk dup={g.dup} cancel={g.dupCancel} go={g.dupGo} />}
  </>;
}

// 임무 실행 단추(팀장 05:09 «시작 · 일시정지 · 이어 가기 모든 기기» · 05 §6.5 서버 실시간 길 run.start · run.control).
// 관문(담당 · 조종권 · 배정 · 멈춤 확인)은 서버가 본다. 여기는 지금 상태에 맞는 주 단추 하나, 조종권 · 잠금 해제로 잇기, 보내는 중 · 거절 문구,
// 그리고 state.run 이 실제로 바뀐 뒤에만 성공 문구. STOP 은 머리줄 그대로(이 칸은 STOP 자리를 쓰지 않는다).
import { useEffect, useRef, useState } from 'react';
import type { Assignment, Event, RouteRecoveryRequest, RouteRecoveryResponse, RunHistory, RunPrecheckResult, RunSnapshot, Scenario } from '../../../contracts/ts';
import { api, ApiFail, demoFeature } from '../api';
import type { Robot, User } from '../fake';
import { leaseAction, routeFailed, routeRecoverySay, rt, runSay, useLive, type Live, type RunReq } from '../rt';
import { DupAskBox, RestartAskBox, useRestartAsk } from '../robotact';
import './missiontab.css';   // .mr 틀(폰 시나리오 시트에서도)

const DONE = ['COMPLETED', 'FAILED', 'CANCELED'];
export const STATUS: Record<RunSnapshot['status'], string> = {
  QUEUED: '줄 서는 중', PREPARING: '준비 중', MOVING: '이동 중', AT_WAYPOINT: '지점 도착', PERFORMING: '할 일 하는 중', WAIT_CONFIRM: '확인 기다림',
  PAUSED: '일시정지', COMPLETED: '끝남', FAILED: '실패', CANCELED: '취소됨',
};
const OK: Record<RunReq['op'], string> = { start: '임무를 시작했습니다.', pause: '임무를 일시정지했습니다.', resume: '임무를 이어 갑니다.', abort: '임무를 취소했습니다.', return: '복귀를 시작했습니다.' };
/** 로봇 결과만이 아니라 state.run 이 그 명령대로 바뀌었는가 */
export const shows = (q: RunReq, r: RunSnapshot | null | undefined) => !!r && r.run_id === q.run_id
  && (q.op === 'start' || q.op === 'return' ? true :   // 복귀: 로봇 접수가 기다림 끝(CANCELED 는 도착 뒤라 기다리지 않음 · Codex A6 P2)
     q.op === 'pause' ? r.status === 'PAUSED' : q.op === 'resume' ? r.status !== 'PAUSED' && !DONE.includes(r.status) : r.status === 'CANCELED');

/** 이 로봇 · 이 임무의 ACTIVE 배정(없으면 null, 받는 중 undefined) */
export function useAssign(robot: string, scen: string | undefined, cancel?: AbortSignal) {
  const [a, setA] = useState<Assignment | null | undefined>(undefined);
  useEffect(() => {
    if (!scen) return setA(null);
    let live = true; setA(undefined);
    api.assignments(robot, cancel).then((l) => { if (live) setA(l.find((x) => x.status === 'ACTIVE' && x.scenario_id === scen) ?? null); }, () => { if (live) setA(null); });
    return () => { live = false; };
  }, [robot, scen]);
  return a;
}

/** 배정의 판(효력 판)이 화면의 판과 다르면 그 판의 층 · 지도 판을 받는다 */
export function useRef0(scen: Scenario | null | undefined, a: Assignment | null | undefined) {
  const v = a ? a.effective_scenario_version ?? a.scenario_version : null;
  const [x, setX] = useState<Scenario | null>(null);
  useEffect(() => {
    setX(null);
    if (!scen || v == null || v === scen.version) return;
    let live = true;
    api.plan('scenarios', scen.id, v).then((s) => { if (live) setX(s as Scenario); }, () => {});
    return () => { live = false; };
  }, [scen?.id, scen?.version, v]);
  const s = scen && v === scen.version ? scen : x;
  return a && s && v != null && s.floor_ids[0] && s.map_version_ids[0]
    ? { assignment_id: a.id, scenario_id: s.id, scenario_version: v, floor_id: s.floor_ids[0], map_version_id: s.map_version_ids[0] } : null;
}

const PRECHECK_KEYS = ['BATTERY', 'LOCALIZATION', 'MAP_VERSION', 'DEVICES'] as const;

/** Refresh the current assignment's server assessment while the start panel is open. */
export function useRunPrecheck(assignment: string | undefined, connected: boolean, cancel?: AbortSignal) {
  const [checked, setChecked] = useState<{ assignment: string; result: RunPrecheckResult | null }>();
  useEffect(() => {
    setChecked(undefined);
    if (!assignment || !connected || cancel?.aborted) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    cancel?.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let result: RunPrecheckResult | null;
      try {
        const value = await api.runPrecheck(assignment, controller.signal);
        result = value?.simulation === false && Array.isArray(value.items) &&
          value.items.length === PRECHECK_KEYS.length &&
          PRECHECK_KEYS.every((key) => value.items.some((item) => item?.key === key && typeof item.ok === 'boolean' &&
            typeof item.name === 'string' && typeof item.message === 'string')) ? value : null;
      } catch {
        result = null;
      }
      if (controller.signal.aborted) return;
      setChecked({ assignment, result });
      timer = setTimeout(refresh, 2000);
    };
    void refresh();
    return () => {
      abort();
      cancel?.removeEventListener('abort', abort);
      clearTimeout(timer);
    };
  }, [assignment, connected, cancel]);
  const result = assignment && connected && checked?.assignment === assignment ? checked.result : undefined;
  return {
    items: result?.items ?? [],
    ok: result?.ok === true && result.items.every((item) => item.ok === true),
    why: result === undefined ? '실행 전 점검 중…' : result === null ? '실행 전 점검 결과를 받지 못했습니다.'
      : result.ok && result.items.every((item) => item.ok) ? '' : '실행 전 점검 결과를 확인하세요.',
  };
}

/** 임무 화면 조종권 단추 하나(lead 07:28 · D11): 담당자 = take(남이 쥐어도 되찾기) · 담당 아닌 운영자 = request · 총괄 = 서버 lease_actions(회수 · 돌려주기),
 *  총괄이 남이 쥔 로봇에서 회수가 아니면 단추 없음 · 비었으면 잡기. 시나리오(RUN)가 쥐면 null(부르는 쪽 글). user 를 모르면(옛 부르는 곳) 옛 규칙 */
export type Gate = { op: 'take' | 'request' | 'recall' | 'return'; label: string; busy: boolean };
export function leaseGate(l: Live, robot: Robot, user?: User | null): Gate | null {
  if (l.lease || l.holder?.type === 'RUN') return null;
  const held = l.holder?.type === 'USER' && l.holder.id !== user?.id;
  if (!user) return held ? { op: 'request', label: '조종권 요청', busy: !!l.outgoing } : { op: 'take', label: '조종권 잡기', busy: l.busy === 'take' };
  if (l.holder?.type === 'USER' && l.holder.id === user.id) return { op: 'take', label: demoFeature.get() ? '조종 시작' : '조종권 가져오기', busy: l.busy === 'take' };   // 내 다른 기기가 쥠 = 넘겨받기(담당 · 총괄 · 빌린 운영자 같음 · app-lx 20:42 서버 take)
  if (user.role === 'ORG_ADMIN') {
    const a = l.actions ?? leaseAction(robot.leaseActions);
    if (a === 'recall') return { op: 'recall', label: '조종권 회수', busy: l.busy === 'take' };
    if (a === 'return') return { op: 'return', label: '돌려주기', busy: false };
    return held ? null : { op: 'take', label: '조종권 잡기', busy: l.busy === 'take' };
  }
  if (robot.owner === user.id) return { op: 'take', label: held ? '조종권 되찾기' : '조종권 잡기', busy: l.busy === 'take' };
  return { op: 'request', label: '조종권 요청', busy: !!l.outgoing };
}
export const gateGo = (id: string, g: Gate, me?: string) => (g.op === 'request' ? rt.request(id) : g.op === 'recall' ? rt.recall(id) : g.op === 'return' ? rt.giveBack(id) : rt.take(id, false, me));   // 잡기 · 되찾기는 요청으로 바꾸지 않음(담당 아닌 운영자는 request)

type RecoveryTarget = { robotId: string; runId: string; step: number };

function recordedRouteFailure(run: RunHistory, events: Event[]): RecoveryTarget | null {
  if (run.status !== 'FAILED') return null;
  const e = events.find((x) => x.code === 'RUN_FAILED' && x.run_id === run.id && x.data?.fail_code === 'NAV_ROUTE_FAILED');
  const step = e?.data?.step;
  return e?.robot_id && typeof step === 'number' && Number.isInteger(step) && step >= 0 && step <= 200
    ? { robotId: e.robot_id, runId: run.id, step } : null;
}

export function RecordedRouteRecovery({ run, events, robotId: openingRobotId, robots = [], user, plain, primary }: {
  run: RunHistory; events: Event[]; robotId?: string; robots?: Robot[]; user?: User | null; plain?: string; primary?: string;
}) {
  const recorded = recordedRouteFailure(run, events);
  const robotId = recorded?.robotId ?? events.find((e) => e.run_id === run.id && e.robot_id)?.robot_id ?? openingRobotId ?? '';
  const current = useLive(robotId).state?.run;
  const live = run.status === 'FAILED' && routeFailed(current) && current.run_id === run.id
    ? { robotId, runId: run.id, step: current.step } : null;
  // 보내면 로봇이 새 실행을 보고해 live 로는 이 실패를 못 찾는다 (그 보고가 202 보다 먼저 올 수 있음). 기록 사건이 없으면 줄이 말없이 사라지므로
  // 한 번 보인 실패 지점은 남겨 「보냈습니다」 · 「현재 실패 지점이 바뀌었습니다」 를 보인다 (격리 12/04)
  const [kept, setKept] = useState<RecoveryTarget | null>(null);
  useEffect(() => { if (live) setKept(live); }, [live?.robotId, live?.runId, live?.step]);   // eslint-disable-line react-hooks/exhaustive-deps
  const target = live ?? recorded ?? (kept?.runId === run.id ? kept : null);
  return target && <RouteRecovery key={`${target.runId}:${target.step}`} {...target} watch
    robot={robots.find((r) => r.id === robotId)} user={user} plain={plain} primary={primary} />;
}

export function RouteRecovery({ robotId, runId, step, robot, user, watch = false, plain = 'btn', primary = 'btn pri', onDelivered }: RecoveryTarget & {
  robot?: Robot; user?: User | null; watch?: boolean; plain?: string; primary?: string; onDelivered?: (runId: string) => void;
}) {
  // 보고서 · 기록처럼 조종 화면이 없는 곳: 조종권을 잡은 뒤 0 을 심장 박동으로 보내야 15 s 뒤 풀리지 않는다 (격리 12/04 확인 · 모두 재개와 같은 keep)
  useEffect(() => watch ? rt.keep(robotId) : undefined, [robotId, watch]);
  const l = useLive(robotId), state = l.state, run = state?.run;
  const exact = routeFailed(run) && run.run_id === runId && run.step === step;
  const [sending, setSending] = useState(false), [error, setError] = useState(''), [sent, setSent] = useState<RouteRecoveryResponse | null>(null);
  const pending = useRef(false);
  const restart = useRestartAsk(() => { const x = rt.get(robotId); return { mine: !!x.lease, latched: x.state?.latched, gen: x.state?.stop_gen, lease: x.lease }; });
  const mayTake = robot && user && (user.role === 'ORG_ADMIN' || (user.role === 'OPERATOR' && robot.owner === user.id));
  const connected = rt.link().at === 'open' && state?.connection === 'ONLINE';
  const gate = exact && connected && mayTake && leaseGate(l, robot, user);
  const reply = state?.run_result;
  const rejected = !!sent && !!reply && reply.request_id === sent.request_id && reply.status === 'REJECTED';
  const can = exact && connected && !!l.lease && state.latched === false && !state.safety_reason;
  const last = exact && step + 1 >= run.progress.total;
  const disabled = !can || sending || (!!sent && !rejected);
  const name = robot?.name ?? '로봇';
  const why = !connected ? '로봇 연결을 확인하세요.'
    : !exact ? '현재 실패 지점이 바뀌었습니다.'
      : !l.lease ? '조종권을 잡은 뒤 복구할 수 있습니다.'
        : state.latched !== false || state.safety_reason ? '정지 잠금과 안전 상태를 확인하세요.' : '';
  const go = async (action: RouteRecoveryRequest['action']) => {
    if (disabled || pending.current || (action === 'skip' && last)) return;
    pending.current = true;
    setSending(true); setError(''); setSent(null);
    try {
      const result = await rt.recoverRoute(robotId, runId, step, action);
      if (result?.status !== 'DELIVERED' || result.source_run_id !== runId || result.action !== action || !result.request_id || !result.run_id) {
        setError('경로 복구 요청의 답을 확인하지 못했습니다. 현재 실행을 확인하세요.');
        return;
      }
      setSent(result);
      onDelivered?.(result.run_id);
    } catch (e) {
      if (e instanceof ApiFail && e.code !== 'CANCELED') setError(routeRecoverySay(e.code, name, e.message));
    } finally {
      pending.current = false;
      setSending(false);
    }
  };
  const failed = error || (rejected && reply ? routeRecoverySay(reply.code, name) : '');
  return <div data-route-recovery>
    <div className="fh-row" role="group" aria-label={`경로 복구 · 지점 ${step + 1}`}>
      <span>{`경로 실패 · 지점 ${step + 1}`}</span>
      {/* 같은 꼴 단추 넷. 지금 누를 단추 하나만 primary (못 누르면 다시 시도도 plain · 꺼짐) · mai 12/04 05:48 */}
      <button type="button" className={disabled ? plain : primary} onClick={() => void go('retry')} disabled={disabled} data-rr-retry>다시 시도</button>
      <button type="button" className={plain} onClick={() => void go('skip')} disabled={disabled || last}
        title={last ? '이어서 시작할 임무 지점이 없습니다.' : undefined} data-rr-skip>건너뛰기</button>
      {gate && <button type="button" className={primary} onClick={() => gateGo(robotId, gate)} disabled={gate.busy} data-rr-gate>{gate.label}</button>}
      {watch && exact && connected && l.lease && state.latched === true && <button type="button" className={restart.live ? plain : primary} onClick={restart.open} data-rr-restart>다시 시작</button>}
    </div>
    {restart.live && <RestartAskBox name={name} inline plain={plain} primary={primary} cancel={restart.close} go={() => restart.go(() => rt.unlock(robotId))} />}
    {failed ? <p className="fh-msg" role="alert">{failed}</p>
      : (sending || sent || why) && <p className="lv-note" role="status">{sending ? '경로 복구 요청을 보내는 중…'
        : sent ? '로봇에 경로 복구 요청을 보냈습니다.' : why}</p>}
  </div>;
}

/** robot 한 대의 실행 칸. watch = 이 칸이 그 로봇의 조종 화면 노릇(조종권을 쥐고 있게, 닫으면 돌려줌). 폰 조종 화면 안에서는 이미 조종 화면이라 false */
export function RunCtl({ robot, scen, assign, watch = false, user }: { robot: Robot; scen?: Scenario | null; assign: Assignment | null | undefined; watch?: boolean; user?: User | null }) {
  useEffect(() => (watch ? rt.watch(robot.id) : undefined), [robot.id, watch]);
  const l = useLive(robot.id), r = l.state?.run, on = !!r && !DONE.includes(r.status), q = l.runReq;
  const ref = useRef0(scen, assign), [ask, setAsk] = useState(false);
  const checking = !robot.sim && !on && !!ref;
  const check = useRunPrecheck(checking ? ref.assignment_id : undefined,
    rt.link().at === 'open' && l.state?.connection === 'ONLINE');
  // 「다시 시작」 확인 창(u4_10 · 연 때의 stop_gen · 조종권에 묶음 · 21:08 결정)
  const restart = useRestartAsk(() => { const x = rt.get(robot.id); return { mine: !!x.lease, latched: x.state?.latched, gen: x.state?.stop_gen, lease: x.lease }; });
  const busy = !!q && (q.phase === 'sending' || q.phase === 'sent' || (q.phase === 'done' && !shows(q, r)));
  // A3 Codex P2: 탭을 숨겨 임무(RUN)로 조종권을 넘긴 뒤 돌아옴 · 예약 칸 임무 = 내 조종권 없이 일시정지만(서버 schedule_pause · 담당 · 총괄). 남(USER)이 쥐면 아래 까닭 줄 그대로
  const runHeld = !!robot.sim && !l.lease && l.holder?.type === 'RUN' && on && r!.status !== 'PAUSED' && (!user || user.role === 'ORG_ADMIN' || robot.owner === user.id);
  // 실기 시작은 서버 실행 전 점검(SF-12 · 3fa827d9f)이 통과해야 보냄 · 처음부터 실행 = start_from_beginning(cf76d580e)
  const send = (op: RunReq['op'], fromBeginning = false) => {
    setAsk(false);
    if (runHeld) { if (op === 'pause') rt.pauseRun(robot.id, r!.run_id); return; }
    if (op === 'start') {
      if (ref && (robot.sim || check.ok)) rt.run(robot.id, 'start', {
        run_id: crypto.randomUUID(), ...ref, ...(fromBeginning && { start_from_beginning: true }),
      });
    } else if (r) rt.run(robot.id, op, { run_id: r.run_id });
  };

  // 앞 단계: 조종권 · 다시 시작(잠금 해제) · 배정. 단추를 회색으로 두지 않고 그다음 할 일로 잇는다
  let gate: JSX.Element | null = null;
  if (!robot.sim && l.state?.real_run_ready !== true) gate = <span>실기 실행기 연결과 현장 승인을 확인하세요.</span>;
  else if (!l.lease && !runHeld) {
    const g = leaseGate(l, robot, user), b = g && <button type="button" className={`btn${g.op === 'take' && !l.holder ? ' pri' : ''}`} disabled={g.busy} onClick={() => gateGo(robot.id, g, user?.id)} data-run-lease={g.op}>{g.busy && g.op === 'recall' ? '회수 중…' : g.label}</button>;
    const said = l.notice ? <span role="status" data-run-lease-note> {l.notice}</span> : null;   // 조종권 결과(회수 정지 확인 실패 등 · Codex P2 b316d98a)
    gate = l.holder && l.holder.type === 'USER' ? <><span>{user && l.holder.id === user.id ? '다른 기기에서 조종 중입니다.' : `${l.holder.name} 님이 조종 중입니다.`}</span>{said}{b}</>
      : l.holder ? <><span>다른 실행이 조종권을 쥐고 있습니다. 끝나거나 멈춘 뒤 다시 보세요.</span>{said}</>
      : <><span>실행 단추는 조종권이 있어야 보냅니다.</span>{said}{b}</>;
  }
  else if (l.state?.latched) gate = <><span>로봇이 정지 잠금 상태입니다.</span><button type="button" className="btn pri" onClick={restart.open}>다시 시작</button></>;
  else if (!on && assign === null) gate = <span>이 로봇에 이 임무의 배정이 없습니다. PC 임무 탭에서 로봇에 배정하세요.</span>;
  else if (!on && !ref) gate = <span role="status">배정 · 지도 판을 확인하는 중…</span>;

  const dup = q?.phase === 'rejected' ? q.dup : undefined;   // 중복 점검(u9_8): 거절 줄 대신 확인 창
  const say = dup ? '' : q?.phase === 'rejected' ? runSay(q.code ?? '', robot.name)
    : busy ? robot.sim ? '보내는 중…' : q?.phase === 'sending' ? '서버에 보내는 중…' : '로봇의 실행 응답을 기다리는 중…'
      : q?.phase === 'done' ? OK[q.op] : '';
  const main = on ? (r!.status === 'PAUSED' ? ['resume', '이어 가기'] : ['pause', '일시정지']) : ['start', '실행'];
  return <div className="mr" data-run-ctl={robot.id}>
    <div className="mr-head"><b>{robot.name}</b>{r && <span className="lbl" data-run-status>{STATUS[r.status]}{on ? ` · ${r.progress.done}/${r.progress.total}` : ''}</span>}</div>
    {restart.live && <RestartAskBox name={robot.name} inline cancel={restart.close} go={() => restart.go(() => rt.unlock(robot.id))} />}
    {checking && check.items.length > 0 && <ul className="mr-checks" aria-label="실행 전 점검">
      {check.items.map((item) => <li key={item.key} data-run-check={item.key} data-ok={item.ok}>
        <strong>{item.name} · {item.ok ? '통과' : '실패'}</strong> {item.message}
      </li>)}
    </ul>}
    {checking && !gate && check.why && <p className="mr-gate" role="status">{check.why}</p>}
    {gate ? <p className="mr-gate" data-run-gate>{gate}</p>
      : !routeFailed(r) && <div className="mr-row">
        <button type="button" className="btn pri" data-run-main={main[0]} disabled={busy || (checking && !check.ok)} onClick={() => send(main[0] as RunReq['op'])}>{main[1]}</button>
        {!on && !robot.sim && <button type="button" className="btn" disabled={busy || !check.ok}
          onClick={() => send('start', true)}>처음부터 실행</button>}
        {on && !ask && !runHeld && <button type="button" className="btn" disabled={busy} onClick={() => setAsk(true)}>취소</button>}
      </div>}
    {ask && on && !gate && <p className="mr-gate" data-run-confirm><span>임무를 취소할까요? 로봇은 그 자리에서 멈춥니다.</span>
      <button type="button" className="btn" onClick={() => send('abort')}>취소 확정</button><button type="button" className="btn" onClick={() => setAsk(false)}>아니오</button></p>}
    {dup && <DupAskBox dup={dup} cancel={() => rt.runDupCancel(robot.id)} go={() => rt.runDupGo(robot.id)} />}
    {say && <p className={q?.phase === 'rejected' ? 'fh-msg' : 'lv-note'} role={q?.phase === 'rejected' ? 'alert' : 'status'} data-run-say>{say}</p>}
    {routeFailed(r) && <RouteRecovery key={`${r.run_id}:${r.step}`} robotId={robot.id} robot={robot} runId={r.run_id} step={r.step} />}
  </div>;
}

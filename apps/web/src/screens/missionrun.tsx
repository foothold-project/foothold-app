// 임무 실행 단추(팀장 05:09 «시작 · 일시정지 · 이어 가기 모든 기기» · 05 §6.5 서버 실시간 길 run.start · run.control).
// 관문(담당 · 조종권 · 배정 · 멈춤 확인)은 서버가 본다. 여기는 지금 상태에 맞는 주 단추 하나, 조종권 · 잠금 해제로 잇기, 보내는 중 · 거절 문구,
// 그리고 state.run 이 실제로 바뀐 뒤에만 성공 문구. STOP 은 머리줄 그대로(이 칸은 STOP 자리를 쓰지 않는다).
import { useEffect, useState } from 'react';
import type { Assignment, RunPrecheckResult, RunSnapshot, Scenario } from '../../../contracts/ts';
import { api } from '../api';
import type { Robot, User } from '../fake';
import { leaseAction, rt, runSay, useLive, type Live, type RunReq } from '../rt';
import { RestartAskBox, useRestartAsk } from '../robotact';
import './missiontab.css';   // .mr 틀(폰 시나리오 시트에서도)

const DONE = ['COMPLETED', 'FAILED', 'CANCELED'];
export const STATUS: Record<RunSnapshot['status'], string> = {
  QUEUED: '줄 서는 중', PREPARING: '준비 중', MOVING: '이동 중', AT_WAYPOINT: '지점 도착', PERFORMING: '할 일 하는 중', WAIT_CONFIRM: '확인 기다림',
  PAUSED: '일시정지', COMPLETED: '끝남', FAILED: '실패', CANCELED: '취소됨',
};
const OK: Record<RunReq['op'], string> = { start: '임무를 시작했습니다.', pause: '임무를 일시정지했습니다.', resume: '임무를 이어 갑니다.', abort: '임무를 취소했습니다.', return: '복귀를 시작했습니다.' };
/** 로봇 결과만이 아니라 state.run 이 그 명령대로 바뀌었는가 */
const shows = (q: RunReq, r: RunSnapshot | null | undefined) => !!r && r.run_id === q.run_id
  && (q.op === 'start' || q.op === 'return' ? true : q.op === 'pause' ? r.status === 'PAUSED' : q.op === 'resume' ? r.status !== 'PAUSED' && !DONE.includes(r.status) : r.status === 'CANCELED');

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
/** 경로 구역(12/03): 서버가 더하는 다섯째 항목. 없는 서버(이전 판)와도 맞도록 있어도 되고 없어도 된다 */
const PRECHECK_OPTIONAL = ['ROUTE_ZONES'] as const;
const PRECHECK_KNOWN: readonly string[] = [...PRECHECK_KEYS, ...PRECHECK_OPTIONAL];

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
          value.items.every((item) => PRECHECK_KNOWN.includes(item?.key)) &&
          new Set(value.items.map((item) => item.key)).size === value.items.length &&
          PRECHECK_KEYS.every((key) => value.items.some((item) => item?.key === key)) &&
          value.items.every((item) => typeof item.ok === 'boolean' && typeof item.name === 'string' && typeof item.message === 'string') ? value : null;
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
  if (user.role === 'ORG_ADMIN') {
    const a = l.actions ?? leaseAction(robot.leaseActions);
    if (a === 'recall') return { op: 'recall', label: '조종권 회수', busy: l.busy === 'take' };
    if (a === 'return') return { op: 'return', label: '돌려주기', busy: false };
    return held ? null : { op: 'take', label: '조종권 잡기', busy: l.busy === 'take' };
  }
  if (robot.owner === user.id) return { op: 'take', label: held ? '조종권 되찾기' : '조종권 잡기', busy: l.busy === 'take' };
  return { op: 'request', label: '조종권 요청', busy: !!l.outgoing };
}
export const gateGo = (id: string, g: Gate) => (g.op === 'request' ? rt.request(id) : g.op === 'recall' ? rt.recall(id) : g.op === 'return' ? rt.giveBack(id) : rt.take(id, false));   // 잡기 · 되찾기는 요청으로 바꾸지 않음(담당 아닌 운영자는 request)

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
  const send = (op: RunReq['op'], fromBeginning = false) => {
    setAsk(false);
    if (op === 'start') {
      if (ref && (robot.sim || check.ok)) rt.run(robot.id, 'start', {
        run_id: crypto.randomUUID(), ...ref, ...(fromBeginning && { start_from_beginning: true }),
      });
    } else if (r) rt.run(robot.id, op, { run_id: r.run_id });
  };

  // 앞 단계: 조종권 · 다시 시작(잠금 해제) · 배정. 단추를 회색으로 두지 않고 그다음 할 일로 잇는다
  let gate: JSX.Element | null = null;
  if (!robot.sim && l.state?.real_run_ready !== true) gate = <span>실기 실행기 연결과 현장 승인을 확인하세요.</span>;
  else if (!l.lease) {
    const g = leaseGate(l, robot, user), b = g && <button type="button" className={`btn${g.op === 'take' && !l.holder ? ' pri' : ''}`} disabled={g.busy} onClick={() => gateGo(robot.id, g)} data-run-lease={g.op}>{g.busy && g.op === 'recall' ? '회수 중…' : g.label}</button>;
    const said = l.notice ? <span role="status" data-run-lease-note> {l.notice}</span> : null;   // 조종권 결과(회수 정지 확인 실패 등 · Codex P2 b316d98a)
    gate = l.holder && l.holder.type === 'USER' ? <><span>{l.holder.name} 님이 조종 중입니다.</span>{said}{b}</>
      : l.holder ? <><span>다른 실행이 조종권을 쥐고 있습니다. 끝나거나 멈춘 뒤 다시 보세요.</span>{said}</>
      : <><span>실행 단추는 조종권이 있어야 보냅니다.</span>{said}{b}</>;
  }
  else if (l.state?.latched) gate = <><span>로봇이 정지 잠금 상태입니다.</span><button type="button" className="btn pri" onClick={restart.open}>다시 시작</button></>;
  else if (!on && assign === null) gate = <span>이 로봇에 이 임무의 배정이 없습니다. PC 임무 탭에서 로봇에 배정하세요.</span>;
  else if (!on && !ref) gate = <span role="status">배정 · 지도 판을 확인하는 중…</span>;

  const say = q?.phase === 'rejected' ? runSay(q.code ?? '', robot.name, q.why)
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
      : <div className="mr-row">
        <button type="button" className="btn pri" data-run-main={main[0]} disabled={busy || (checking && !check.ok)} onClick={() => send(main[0] as RunReq['op'])}>{main[1]}</button>
        {!on && !robot.sim && <button type="button" className="btn" disabled={busy || !check.ok}
          onClick={() => send('start', true)}>처음부터 실행</button>}
        {on && !ask && <button type="button" className="btn" disabled={busy} onClick={() => setAsk(true)}>취소</button>}
      </div>}
    {ask && on && !gate && <p className="mr-gate" data-run-confirm><span>임무를 취소할까요? 로봇은 그 자리에서 멈춥니다.</span>
      <button type="button" className="btn" onClick={() => send('abort')}>취소 확정</button><button type="button" className="btn" onClick={() => setAsk(false)}>아니오</button></p>}
    {say && <p className={q?.phase === 'rejected' ? 'fh-msg' : 'lv-note'} role={q?.phase === 'rejected' ? 'alert' : 'status'} data-run-say>{say}</p>}
  </div>;
}

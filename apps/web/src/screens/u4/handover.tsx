// 임무 넘기기(W108 · 팀장 21:32 · 시안 s6_hand_choose · s6_hand_pick · s6_hand_done): 조종 끝내기 창의 셋째 고름.
// 서버 계약(app-lx 21:59 · 서버 구현 전 · 모의로만 잼): POST /robots/{A}/mission/handover {to_robot_id, lease_id} → 202 MissionHandover(받음일 뿐) · 거절은 code(아래 handSay).
// 끝은 사건 RUN_HANDOVER(A) · RUN_HANDOVER_RECEIVED(B) · RUN_HANDOVER_FAILED, 10 초 안에 안 오면 GET …/handover/{handover_id} 로 물음(useHandover).
// 받을 로봇 = 대기(IDLE) · 연결 · 도는 임무 없음 · 배터리가 조직 설정 run_min_battery_pct 초과(fake handoverMinBat · 옛 서버 30).
// 거리 = 같은 지도 판 위에 두 로봇 위치가 다 있을 때만(직선) · 위치 없으면 「거리 모름」 · 다른 지도면 「다른 지도」 로 보이고 못 고름(서버도 거절).
import { useEffect, useRef, useState } from 'react';
import type { Location, MissionHandoverStatus, ScreenState } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import { batPct, eulReul, eunNeun, handoverMinBat, iGa, idleSim, runOn, type Robot } from '../../fake';
import { onMap } from '../../proto/u5';
import { rt, runSay } from '../../rt';
import { ISLAND_CAUTION_MS, ISLAND_WARN_MS, pushIsland } from '../../proto/toasts';

export const HAND_GO = '임무 넘기기', HAND_ASK = '누구에게 넘길까요?', HAND_SUB = '대기 중이고 배터리가 넉넉한 로봇만 보입니다';
export const HAND_NONE = '넘겨받을 수 있는 로봇이 없습니다', HAND_FAR = '거리 모름', HAND_MAP = '다른 지도', HAND_BUSY = '넘기는 중';
/** 서버에 넘기기 길이 없을 때(옛 서버 · 길 없음 404 · 405 · 501) 단추를 끄고 보이는 까닭 한 줄 */
export const HAND_OFF = '이 서버는 아직 임무 넘기기를 받지 않습니다';
export const handTo = (name: string) => `${name} 에게 넘기기`;
/** 실기 받는 로봇은 넘겨받은 뒤 사람의 「시작」 을 기다림(MS51 · 서버 WAITING_START · 10 분 안) */
export const handWait = (name: string) => `${name} ${iGa(name)} 시작을 기다립니다`, HAND_WAIT_SUB = '실기 로봇은 「시작」 을 눌러야 움직입니다. 10 분 안에 누르세요', HAND_START = '시작';
/** 시작을 기다리는 동안 상태를 묻는 틈(10 분 넘김 · 다른 화면에서 시작을 알아채려고) */
export const HAND_WAIT_POLL_MS = 10_000;
export const handHome = (name: string) => `넘기면 ${name} ${eunNeun(name)} 충전 자리로 갑니다`;
/** 끝 알림(섬): 「K-05 가 가스 점검을 이어 받았습니다」 */
export const handDone = (to: string, mission: string) => `${to} ${iGa(to)} ${mission}${eulReul(mission)} 이어 받았습니다`;
/** 넘기기 기다림 한도: 서버가 받을 로봇의 임무 시작까지 최대 약 20 초(app-lx 21:37) + 여유 */
export const HAND_MS = 35_000;
/** 202 뒤 사건이 이만큼 안 오면 상태를 물음 · PENDING 이면 이 틈으로 다시(전체 HAND_MS 안) */
export const HAND_POLL_MS = 10_000, HAND_REPOLL_MS = 3_000;
/** 상태 묻기 404 HANDOVER_UNKNOWN(서버가 다시 켜짐) · 한도 넘김: 조종권은 쥔 채 */
export const HAND_UNKNOWN = '넘기기 결과를 알 수 없습니다. 임무 탭에서 확인하세요';
/** 넘김은 됐으나 A 를 충전 자리로 못 보냄(return_code 있음) */
export const handNoReturn = (a: string) => `${a}${eulReul(a)} 충전 자리로 보내지 못했습니다`;
/** 넘김 끝 설명 줄(승인 그림 s7_alert_kinds 넘기기 완료 「K-03 은 충전 자리로」 · W176) */
export const handHomeDone = (a: string) => `${a} ${eunNeun(a)} 충전 자리로`;

/** 202 본문 · 사건 data · 상태 묻기 답(MissionHandover · app-lx 21:59) */
export type MissionHandover = { handover_id?: string; from_robot_id: string; to_robot_id: string; from_run_id?: string; to_run_id?: string; scenario_id?: string; scenario_version?: number;
  scenario_name?: string | null; start_idx?: number; points?: unknown; return_code?: string | null; reason?: string | null; state?: MissionHandoverStatus['state'];
  /** 받는 로봇이 실기면 true: 사람이 「시작」 을 눌러야 움직임(계약 MissionHandover.wait_start · 서버 0293ef60d · MS51) */ wait_start?: MissionHandoverStatus['wait_start'] };
export const isHandover = (x: unknown): x is MissionHandover => !!x && typeof (x as MissionHandover).from_robot_id === 'string' && typeof (x as MissionHandover).to_robot_id === 'string';

/** 서버 넘기기 길이 없다고 답한 적이 있으면 그 까닭(이 탭이 열린 동안 · 새로고침하면 다시 시도) */
let off = '';
export const handoverOff = () => off;
/** 길 없음이면 끄고 true: 501 · 405 · 404 인데 계약 NOT_FOUND 가 아닌 것(서버 라우트 없음 = 일반 「찾을 수 없습니다.」 · 계약 본문 없음).
 *  서버가 알고 낸 404 NOT_FOUND(로봇 없음) · 409 · 422 등은 false(거절 한 줄) */
export function handoverGone(e: Pick<ApiFail, 'status' | 'code' | 'message' | 'said'>) {
  if (e.status === 501 || e.status === 405 || (e.status === 404 && (!e.said || e.code !== 'NOT_FOUND' || e.message === '찾을 수 없습니다.'))) { off = HAND_OFF; return true; }
  return false;
}
/** 시험용 */
export const resetHandover = () => { off = ''; shown = ''; settled.clear(); handed.clear(); };

/** 거절 사람 말 한 줄(app-lx 21:37 코드표). a = 넘기는 로봇 이름, b = 받을 로봇 이름 */
export function handSay(code: string, detail: Record<string, unknown> | undefined, a: string, b: string, message?: string): string {
  switch (code) {
    case 'HANDOVER_SELF': return '같은 로봇에는 넘길 수 없습니다';
    case 'NOT_FOUND': return message && message !== '찾을 수 없습니다.' ? message : '받을 로봇을 찾을 수 없습니다';
    case 'HANDOVER_FORBIDDEN': return '이 임무를 넘길 권한이 없습니다';
    case 'HANDOVER_NOT_CONTROLLER': return `${a} 조종권을 쥔 사람만 넘길 수 있습니다`;
    case 'HANDOVER_NO_MISSION': return detail?.reason === 'HANDOVER_PENDING' ? '이미 넘기는 중입니다' : `${a}에 넘길 임무가 없습니다`;
    case 'SERVER_BUSY': return '서버가 바쁩니다. 잠시 뒤 다시 누르세요';
    case 'HANDOVER_TARGET_OFFLINE': return `${b} 연결이 끊겨 넘길 수 없습니다`;
    case 'HANDOVER_TARGET_BUSY': switch (detail?.reason) {
      case 'REAL_ROBOT_DISABLED': return `${b} 실기 예약 실행이 꺼져 있어 넘길 수 없습니다`;
      case 'LEASE_HELD': return `다른 사람이 ${b}${eulReul(b)} 조종하고 있어 넘길 수 없습니다`;
      case 'RUN_ACTIVE': return `${b} ${eunNeun(b)} 임무 중이라 넘길 수 없습니다`;
      case 'STOP_LATCHED': return `${b} ${eunNeun(b)} 정지 잠금 상태라 넘길 수 없습니다`;
      case 'SAFETY_STOP': return `${b} ${eunNeun(b)} 안전 정지 중이라 넘길 수 없습니다`;
      default: return `${b} ${eunNeun(b)} 다른 일을 하고 있어 넘길 수 없습니다`;
    }
    case 'HANDOVER_TARGET_BATTERY': return typeof detail?.battery_pct === 'number' ? `${b} 배터리 ${batPct(detail.battery_pct)} % 라 넘길 수 없습니다` : `${b} 배터리가 모자라 넘길 수 없습니다`;
    case 'HANDOVER_TARGET_MAP': return `${b} ${eunNeun(b)} 다른 지도에 있어 넘길 수 없습니다`;
    case 'START_TIMEOUT': return `${b} ${iGa(b)} 10 분 안에 시작하지 않아 넘기기를 그만뒀습니다`;
    case 'HANDOVER_NOT_WAITING': return '시작을 기다리는 넘기기가 아닙니다';
    case 'HANDOVER_START_FAILED': return typeof detail?.code === 'string' ? runSay(detail.code, b) : `${b} 임무를 시작하지 못했습니다`;
    default: return runSay(code, a);
  }
}

/** 넘긴 로봇(A)의 임무 카드(시안 s6_hand_done): 「충전 자리로 가는 중」 · 「넘김」 · 「가스 점검은 K-05 가 12 / 30 부터」 */
export const HAND_HOME_GO = '충전 자리로 가는 중', HAND_TAG = '넘김';
export const handLine = (mission: string, to: string, at: number, total: number) => `${mission}${eunNeun(mission)} ${to} ${iGa(to)} ${at} / ${total} 부터`;
type Handed = { run?: string; to: string; mission: string; at?: number };
/** 넘긴 로봇 id → 넘김 내용(A 가 그 run 으로 충전 자리로 가는 동안 카드에 씀 · 이 탭이 열린 동안) */
const handed = new Map<string, Handed>();
export const handedDone = (robot: string) => { handed.delete(robot); };
export const handedOf = (robot: string, run: string | null | undefined): Handed | null => { const h = handed.get(robot); return h && (!h.run || !run || h.run === run) ? h : null; };

/** 넘긴 끝 알림을 섬에 한 번(내 200 답과 실시간 RUN_HANDOVER 가 같은 넘김이면 한 번만). name = 로봇 id → 이름 */
let shown = '';
/** 끝을 낸 넘김(handover_id) · 사건과 상태 묻기 답이 겹쳐도 한 번만 */
const settled = new Set<string>();
export function showHandover(d: MissionHandover, name: (id: string) => string) {
  const key = d.handover_id ?? `${d.from_robot_id}:${d.to_robot_id}:${d.to_run_id ?? d.from_run_id ?? ''}`;
  handed.set(d.from_robot_id, { run: d.from_run_id, to: name(d.to_robot_id), mission: d.scenario_name || '임무', at: d.start_idx });
  if (key === shown) return;
  shown = key;
  // 섬 알림 한 곳(W111 pushIsland): 넘기기 완료 = ISLAND_DONE_MS(4 초 · DESIGN-RULES 2 절) 펼친 뒤 접힘 + 종에 남김(W191: C3 의 6 초 예외 거둠)
  pushIsland([d.from_robot_id, d.to_robot_id], {
    tone: 'done',
    title: handDone(name(d.to_robot_id), d.scenario_name || '임무'),
    sub: (d.return_code ? handNoReturn : handHomeDone)(name(d.from_robot_id)),
  });
}

/** 넘기기 흐름(이 화면 로봇 robot = A). go = POST(202 받음) → 사건 또는 상태 묻기로 끝. 기다리는 동안 busy.
 *  done = 넘김 끝(쥔 조종권 반납 · 창 닫기는 부르는 쪽) · warn = 창 안 까닭 한 줄 · gone = 길 없음(단추 끔) */
export function useHandover(o: { robot: string; name: (id: string) => string; cancel?: AbortSignal; done: (m: MissionHandover) => void; warn: (t: string) => void; gone: () => void }) {
  const [busy, setBusy] = useState(false), [wait, setWait] = useState<{ id: string; to: HandRow } | null>(null);
  const cb = useRef(o); cb.current = o;
  const waitRef = useRef(wait); waitRef.current = wait;
  const pend = useRef<{ id: string | null; to: HandRow; at: number } | null>(null), timer = useRef<number | undefined>(undefined);
  const stop = () => { window.clearTimeout(timer.current); pend.current = null; setBusy(false); setWait(null); };
  const key = (m: MissionHandover) => m.handover_id ?? `${m.from_robot_id}:${m.to_run_id ?? ''}`;
  const finish = (m: MissionHandover) => {
    if (settled.has(key(m))) return;
    settled.add(key(m));
    const mine = !!pend.current || !!rt.get(o.robot).lease;
    stop(); showHandover(m, cb.current.name);
    if (mine) cb.current.done(m);
  };
  const failed = (m: Partial<MissionHandover>, reason: string | null | undefined) => {
    if (m.handover_id) { if (settled.has(m.handover_id)) return; settled.add(m.handover_id); }
    stop();
    const t = handSay(reason ?? '', undefined, cb.current.name(o.robot), m.to_robot_id ? cb.current.name(m.to_robot_id) : '');
    pushIsland(o.robot, { tone: 'warn', title: t, ms: ISLAND_WARN_MS, bell: true }); cb.current.warn(t);   // 넘기기 실패 = 경고 단계(W111)
  };
  const unknown = () => { stop(); pushIsland(o.robot, { tone: 'warn', title: HAND_UNKNOWN, ms: ISLAND_WARN_MS, bell: true }); cb.current.warn(HAND_UNKNOWN); };   // 결과 모름 = 경고 단계(W111)
  const later = () => { const p = pend.current; if (!p) return; if (Date.now() - p.at >= HAND_MS) unknown(); else timer.current = window.setTimeout(poll, HAND_REPOLL_MS); };
  function poll() {
    const p = pend.current; if (!p) return;
    if (!p.id) { later(); return; }
    api.handoverState(o.robot, p.id, cb.current.cancel).then((x) => {
      if (pend.current !== p) return;
      if (!isHandover(x)) { later(); return; }
      if (x.state === 'DONE') finish(x); else if (x.state === 'FAILED') failed(x, x.reason); else if (x.state === 'WAITING_START' && x.handover_id) waitFor(x.handover_id, p.to); else later();
    }, (e: ApiFail) => { if (pend.current !== p || e.code === 'CANCELED') return; if (e.code === 'HANDOVER_UNKNOWN') unknown(); else later(); });
  }
  const go = (to: HandRow, lease: string | null) => {
    if (busy || pend.current) return;
    const p = { id: null as string | null, to, at: Date.now() }; pend.current = p; setBusy(true);
    api.handover(o.robot, { to_robot_id: to.id, lease_id: lease }, HAND_MS, cb.current.cancel).then((x) => {
      if (pend.current !== p) return;
      if (isHandover(x) && x.handover_id) { if (settled.has(x.handover_id)) { stop(); return; } p.id = x.handover_id; }
      if (isHandover(x) && x.handover_id && (x.wait_start || x.state === 'WAITING_START')) { waitFor(x.handover_id, to); return; }
      timer.current = window.setTimeout(poll, HAND_POLL_MS);
    }, (e: ApiFail) => {
      if (pend.current !== p) return;
      stop();
      if (e.code === 'CANCELED') return;
      if (handoverGone(e)) { cb.current.gone(); return; }
      cb.current.warn(e.said ? handSay(e.code, e.detail, cb.current.name(o.robot), to.name, e.message) : e.message);
    });
  };
  // 시작 기다림(MS51): 넘기기 창이 「시작」 을 보임 · 기다리는 동안 10 초마다 상태(10 분 넘김 FAILED START_TIMEOUT · 다른 화면에서 시작)
  function waitFor(id: string, to: HandRow) {
    window.clearTimeout(timer.current); pend.current = null; setBusy(false);
    if (waitRef.current?.id !== id) pushIsland(o.robot, { tone: 'caution', title: handWait(to.name), sub: HAND_WAIT_SUB, ms: ISLAND_CAUTION_MS });
    setWait({ id, to }); waitRef.current = { id, to };
    timer.current = window.setTimeout(() => {
      if (waitRef.current?.id !== id) return;
      api.handoverState(o.robot, id, cb.current.cancel).then((x) => {
        if (waitRef.current?.id !== id || !isHandover(x)) return;
        if (x.state === 'DONE') finish(x); else if (x.state === 'FAILED') failed(x, x.reason);
        else if (x.state === 'PENDING') { setWait(null); pend.current = { id, to, at: Date.now() }; setBusy(true); later(); }
        else waitFor(id, to);
      }, (e: ApiFail) => { if (e.code === 'CANCELED' || waitRef.current?.id !== id) return; if (e.code === 'HANDOVER_UNKNOWN') unknown(); else waitFor(id, to); });
    }, HAND_WAIT_POLL_MS);
  }
  /** 「시작」(넘긴 로봇의 지금 조종권으로) → 202 면 PENDING 과 같은 기다림 */
  const start = (lease: string | null) => {
    const w = waitRef.current; if (!w || busy || pend.current) return;
    window.clearTimeout(timer.current);
    const p = { id: w.id as string | null, to: w.to, at: Date.now() }; pend.current = p; setBusy(true);
    api.handoverStart(o.robot, w.id, { lease_id: lease }, cb.current.cancel).then(() => {
      if (pend.current !== p) return;
      setWait(null); timer.current = window.setTimeout(poll, HAND_POLL_MS);
    }, (e: ApiFail) => {
      if (pend.current !== p) return;
      pend.current = null; setBusy(false);
      if (e.code === 'CANCELED') return;
      cb.current.warn(e.said ? handSay(e.code, e.detail, cb.current.name(o.robot), w.to.name, e.message) : e.message);
      waitFor(w.id, w.to);   // 상태를 다시 물어 시작됐는지 · 그만뒀는지 따름
    });
  };
  useEffect(() => rt.onEvent((e) => {
    const m = e.data;
    if (!isHandover(m)) return;
    if (e.code === 'RUN_HANDOVER' && m.from_robot_id === o.robot) finish(m);
    else if (e.code === 'RUN_HANDOVER_RECEIVED' && m.to_robot_id === o.robot) showHandover(m, cb.current.name);
    else if (e.code === 'RUN_HANDOVER_FAILED' && m.from_robot_id === o.robot) failed(m, m.reason);
  }), [o.robot]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { busy, go, wait: wait?.to ?? null, start };
}

export type HandRow = { id: string; name: string; battery: number; dist: number | null; other?: true };
type LiveOf = (id: string) => ScreenState | null | undefined;

const has = (a: Location | null): a is Location => !!a && a.x != null && a.y != null;
/** 두 위치가 다른 지도인가(지도 판이 둘 다 있으면 판으로, 아니면 층으로) */
const otherMap = (a: Location, b: Location) => (a.map_version_id && b.map_version_id ? a.map_version_id !== b.map_version_id : a.floor_id !== b.floor_id);
const rank = (x: HandRow) => (x.other ? 2 : x.dist == null ? 1 : 0);

/** 받을 로봇 줄(가까운 차례 → 거리 모름(배터리 높은 차례) → 다른 지도) */
export function handoverRows(from: Robot, robots: readonly Robot[], live: LiveOf, min = handoverMinBat()): HandRow[] {
  const at = onMap(live(from.id)?.location ?? from.location ?? null);
  return robots.flatMap((x): HandRow[] => {
    if (x.id === from.id || x.unknown) return [];
    const s = live(x.id) ?? null;
    if (idleSim(x, s) || runOn(x, s)) return [];
    const online = s?.connection ? s.connection === 'ONLINE' : x.online, status = s?.status ?? x.status;
    const bat = s?.battery?.soc ?? x.battery;
    if (!online || status !== 'IDLE' || bat == null || !(bat > min)) return [];
    const loc = onMap(s?.location ?? x.location ?? null);
    if (has(at) && has(loc) && otherMap(at, loc)) return [{ id: x.id, name: x.name, battery: bat, dist: null, other: true }];
    return [{ id: x.id, name: x.name, battery: bat, dist: has(at) && has(loc) ? Math.hypot(loc.x! - at.x!, loc.y! - at.y!) : null }];
  }).sort((a, b) => rank(a) - rank(b) || (a.dist != null && b.dist != null ? a.dist - b.dist : b.battery - a.battery));
}

/** 배터리 막대 길이(0 ~ 100 · 글이 아님) */
const barW = (x: HandRow) => Math.min(100, Math.max(0, x.battery));
/** 받을 로봇 고르기 창 안(시안 s6_hand_pick). 고른 줄 = 처음엔 고를 수 있는 맨 위(가장 가까움). 보내는 동안(최대 약 20 초) 단추 둘 다 잠금 · 두 번 누름 막음 */
export function HandoverPick({ from, rows, busy, why, back, go, wait = null, start }: { from: Robot; rows: HandRow[]; busy: boolean; why: string; back: () => void; go: (to: HandRow) => void; wait?: HandRow | null; start?: () => void }) {
  const [pick, setPick] = useState<string | null>(null);
  const once = useRef(false), sent = useRef<{ rows: HandRow[]; id: string } | null>(null);
  if (!busy) { once.current = false; sent.current = null; }
  // 넘기는 중에는 누른 때의 줄 · 고른 로봇 그대로(받은 로봇이 대기에서 빠져 목록이 다시 계산돼도 다른 줄이 켜져 보이지 않게 · 팀장 12/04 00:24)
  const list = sent.current ? sent.current.rows : rows;
  const ok = list.filter((x) => !x.other), sel = ok.find((x) => x.id === (sent.current?.id ?? pick)) ?? ok[0] ?? null;
  const choose = (x: HandRow) => { if (!x.other && !busy) setPick(x.id); };
  // 시작 기다림(MS51): 같은 창 · 같은 아래 단추 줄. 오른쪽 주 단추(넘기기 자리)가 「시작」
  if (wait) return <>
    <span className="ttl" data-hand-wait={wait.id}>{handWait(wait.name)}</span>
    <p className="mu hsub">{HAND_WAIT_SUB}</p>
    {why && <p className="hwhy" role="status" data-hand-why>{why}</p>}
    <div className="endopts hbtns">
      <button type="button" className="fld" onClick={back} disabled data-hand-back>뒤로</button>
      <button type="button" className="btnp" disabled={busy} aria-busy={busy || undefined} data-hand-start={wait.id} onClick={() => { if (!busy) start?.(); }}>{busy ? HAND_BUSY : HAND_START}</button>
    </div>
    <p className="mu hfoot">{handHome(from.name)}</p>
  </>;
  return <>
    <span className="ttl">{HAND_ASK}</span>
    <p className="mu hsub">{HAND_SUB}</p>
    {list.length ? <>
      <div className="hhead" aria-hidden="true"><span>로봇</span><span>상태</span><span>배터리</span><span>거리</span></div>
      <div className="hrows" role="radiogroup" aria-label={HAND_ASK}>
        {list.map((x) => <div key={x.id} className={`hrow${sel?.id === x.id ? ' on' : ''}`} role="radio" aria-checked={sel?.id === x.id} aria-disabled={x.other || busy || undefined} tabIndex={x.other ? -1 : 0} data-hand-row={x.id} data-hand-other={x.other || undefined}
          onClick={() => choose(x)} onKeyDown={(e) => { if (e.key === 'Enter') choose(x); }}>
          <b translate="no">{x.name}</b><span>대기</span><span className="hbar"><i style={{ width: `${barW(x)}%` }} /></span>
          <b className="hpct">{batPct(x.battery)} %</b><b className="hdist">{x.other ? HAND_MAP : x.dist == null ? HAND_FAR : `${Math.round(x.dist)} m`}</b><span className="hdot" aria-hidden="true" /></div>)}
      </div></> : <p className="hnone" role="status" data-hand-none>{HAND_NONE}</p>}
    {why && <p className="hwhy" role="status" data-hand-why>{why}</p>}
    <div className="endopts hbtns">
      <button type="button" className="fld" onClick={back} disabled={busy} data-hand-back>뒤로</button>
      <button type="button" className="btnp" disabled={!sel || busy} aria-busy={busy || undefined} data-hand-go={sel?.id ?? ''}
        onClick={() => { if (sel && !busy && !once.current) { once.current = true; sent.current = { rows: list, id: sel.id }; go(sel); } }}>{busy ? HAND_BUSY : sel ? handTo(sel.name) : HAND_GO}</button>
    </div>
    <p className="mu hfoot">{handHome(from.name)}</p>
  </>;
}

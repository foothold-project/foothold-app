// 임무 넘기기(W108 · 팀장 21:32 · 시안 s6_hand_choose · s6_hand_pick · s6_hand_done): 조종 끝내기 창의 셋째 고름.
// 서버 계약(app-lx 21:37 · 서버 구현 전 · 모의로만 잼): POST /robots/{A}/mission/handover {to_robot_id, lease_id} → 200 HandoverDone · 거절은 code(아래 handSay).
// 받을 로봇 = 대기(IDLE) · 연결 · 도는 임무 없음 · 배터리가 조직 설정 run_min_battery_pct 초과(fake handoverMinBat · 옛 서버 30).
// 거리 = 같은 지도 판 위에 두 로봇 위치가 다 있을 때만(직선) · 위치 없으면 「거리 모름」 · 다른 지도면 「다른 지도」 로 보이고 못 고름(서버도 거절).
import { useRef, useState } from 'react';
import type { Location, ScreenState } from '../../../../contracts/ts';
import type { ApiFail } from '../../api';
import { batPct, eulReul, eunNeun, handoverMinBat, iGa, idleSim, runOn, type Robot } from '../../fake';
import { onMap } from '../../proto/u5';
import { runSay } from '../../rt';
import { peekIsland } from './island';

export const HAND_GO = '임무 넘기기', HAND_ASK = '누구에게 넘길까요?', HAND_SUB = '대기 중이고 배터리가 넉넉한 로봇만 보입니다';
export const HAND_NONE = '넘겨받을 수 있는 로봇이 없습니다', HAND_FAR = '거리 모름', HAND_MAP = '다른 지도', HAND_BUSY = '넘기는 중';
/** 서버에 넘기기 길이 없을 때(옛 서버 · 길 없음 404 · 405 · 501) 단추를 끄고 보이는 까닭 한 줄 */
export const HAND_OFF = '이 서버는 아직 임무 넘기기를 받지 않습니다';
export const handTo = (name: string) => `${name} 에게 넘기기`;
export const handHome = (name: string) => `넘기면 ${name} ${eunNeun(name)} 충전 자리로 갑니다`;
/** 끝 알림(섬): 「K-05 가 가스 점검을 이어 받았습니다」 */
export const handDone = (to: string, mission: string) => `${to} ${iGa(to)} ${mission}${eulReul(mission)} 이어 받았습니다`;
/** 넘기기 기다림 한도: 서버가 받을 로봇의 임무 시작까지 최대 약 20 초(app-lx 21:37) + 여유 */
export const HAND_MS = 35_000;

/** 200 본문 · 실시간 RUN_HANDOVER data(같은 꼴) */
export type HandoverDone = { from_robot_id: string; to_robot_id: string; from_run_id?: string; to_run_id?: string; scenario_id?: string; scenario_name?: string | null; start_idx?: number; waypoints?: unknown };
export const isHandoverDone = (x: unknown): x is HandoverDone => !!x && typeof (x as HandoverDone).from_robot_id === 'string' && typeof (x as HandoverDone).to_robot_id === 'string';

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
export const resetHandover = () => { off = ''; shown = ''; };

/** 거절 사람 말 한 줄(app-lx 21:37 코드표). a = 넘기는 로봇 이름, b = 받을 로봇 이름 */
export function handSay(code: string, detail: Record<string, unknown> | undefined, a: string, b: string, message?: string): string {
  switch (code) {
    case 'HANDOVER_SELF': return '같은 로봇에는 넘길 수 없습니다';
    case 'NOT_FOUND': return message && message !== '찾을 수 없습니다.' ? message : '받을 로봇을 찾을 수 없습니다';
    case 'HANDOVER_FORBIDDEN': return '이 임무를 넘길 권한이 없습니다';
    case 'HANDOVER_NOT_CONTROLLER': return `${a} 조종권을 쥔 사람만 넘길 수 있습니다`;
    case 'HANDOVER_NO_MISSION': return `${a}에 넘길 임무가 없습니다`;
    case 'HANDOVER_TARGET_OFFLINE': return `${b} 연결이 끊겨 넘길 수 없습니다`;
    case 'HANDOVER_TARGET_BUSY': return detail?.reason === 'REAL_ROBOT_DISABLED' ? `${b} 실기 예약 실행이 꺼져 있어 넘길 수 없습니다` : `${b} ${eunNeun(b)} 다른 일을 하고 있어 넘길 수 없습니다`;
    case 'HANDOVER_TARGET_BATTERY': return typeof detail?.battery_pct === 'number' ? `${b} 배터리 ${batPct(detail.battery_pct)} % 라 넘길 수 없습니다` : `${b} 배터리가 모자라 넘길 수 없습니다`;
    case 'HANDOVER_TARGET_MAP': return `${b} ${eunNeun(b)} 다른 지도에 있어 넘길 수 없습니다`;
    case 'HANDOVER_START_FAILED': return typeof detail?.code === 'string' ? runSay(detail.code, b) : `${b} 임무를 시작하지 못했습니다`;
    default: return runSay(code, a);
  }
}

/** 넘긴 끝 알림을 섬에 한 번(내 200 답과 실시간 RUN_HANDOVER 가 같은 넘김이면 한 번만). name = 로봇 id → 이름 */
let shown = '';
export function showHandover(d: HandoverDone, name: (id: string) => string) {
  const key = `${d.from_robot_id}:${d.to_robot_id}:${d.to_run_id ?? d.from_run_id ?? ''}`;
  if (key === shown) return;
  shown = key;
  peekIsland(handDone(name(d.to_robot_id), d.scenario_name || '임무'));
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
export function HandoverPick({ from, rows, busy, why, back, go }: { from: Robot; rows: HandRow[]; busy: boolean; why: string; back: () => void; go: (to: HandRow) => void }) {
  const [pick, setPick] = useState<string | null>(null);
  const once = useRef(false);
  if (!busy) once.current = false;
  const ok = rows.filter((x) => !x.other), sel = ok.find((x) => x.id === pick) ?? ok[0] ?? null;
  const choose = (x: HandRow) => { if (!x.other && !busy) setPick(x.id); };
  return <>
    <span className="ttl">{HAND_ASK}</span>
    <p className="mu hsub">{HAND_SUB}</p>
    {rows.length ? <>
      <div className="hhead" aria-hidden="true"><span>로봇</span><span>상태</span><span>배터리</span><span>거리</span></div>
      <div className="hrows" role="radiogroup" aria-label={HAND_ASK}>
        {rows.map((x) => <div key={x.id} className={`hrow${sel?.id === x.id ? ' on' : ''}`} role="radio" aria-checked={sel?.id === x.id} aria-disabled={x.other || busy || undefined} tabIndex={x.other ? -1 : 0} data-hand-row={x.id} data-hand-other={x.other || undefined}
          onClick={() => choose(x)} onKeyDown={(e) => { if (e.key === 'Enter') choose(x); }}>
          <b translate="no">{x.name}</b><span>대기</span><span className="hbar"><i style={{ width: `${barW(x)}%` }} /></span>
          <b className="hpct">{batPct(x.battery)} %</b><b className="hdist">{x.other ? HAND_MAP : x.dist == null ? HAND_FAR : `${Math.round(x.dist)} m`}</b><span className="hdot" aria-hidden="true" /></div>)}
      </div></> : <p className="hnone" role="status" data-hand-none>{HAND_NONE}</p>}
    {why && <p className="hwhy" role="status" data-hand-why>{why}</p>}
    <div className="endopts hbtns">
      <button type="button" className="fld" onClick={back} disabled={busy} data-hand-back>뒤로</button>
      <button type="button" className="btnp" disabled={!sel || busy} aria-busy={busy || undefined} data-hand-go={sel?.id ?? ''}
        onClick={() => { if (sel && !busy && !once.current) { once.current = true; go(sel); } }}>{busy ? HAND_BUSY : sel ? handTo(sel.name) : HAND_GO}</button>
    </div>
    <p className="mu hfoot">{handHome(from.name)}</p>
  </>;
}

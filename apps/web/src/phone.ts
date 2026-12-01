// 폰 ↔ 시뮬 로봇 직결(09 ADR-002 §3·§5·§6, 05 API §13 fh-phone/1·§13.7 출입증·§13.8 카메라·§13.9 시뮬 중계).
// 띄우기·정리·출입증은 관제 서버 REST(api.ts), 조종·STOP·영상은 그 로봇 에이전트 폰 포트에 직접 WS — 서버 실시간(rt.ts) 조종 경로를 쓰지 않는다.
// 조종권·잠금·deadman 판정은 에이전트. 폰은 요청만 보내고 state 로 확인한다: 자동 취득·자동 해제·자동 재연결 없음.
import { useSyncExternalStore } from 'react';
import { stickVelocity, type TeleopCaps } from '../../contracts/teleop';
import type { OrgSettings, PhoneReply, PhoneState, PhoneWelcome, RunSnapshot, Scenario, SimCatalog, SimCleanupSlot, SimFailureDetail, SimProvision, SimRobot, SimRobotList, SimWorldFloor } from '../../contracts/ts';
import { ApiFail, api, authMark } from './api';
import { media } from './media';
import { phoneUrl } from './phoneTransport';
import { GAP_MS, bumpInputs } from './rt';
import { unsureStopLine } from './stopcopy';
import { holdReload } from './chunkreload';


/** pick 고르기 · starting 띄우는 중 · unsure 시작 확인 안 됨(서버 STARTING 일 수 있음) · linking 출입증·연결 · drive 조종 화면 · ending 끝내는 중 · checking 정리 확인 안 됨 */
/** handoff = 띄운 · 고른 내 시뮬을 서버 경유 조종 화면으로 넘기는 중(로봇 목록에 들 때까지 · 그동안 STOP 은 옛 길: 이 슬롯 정리) */
export type Step = 'pick' | 'starting' | 'unsure' | 'linking' | 'drive' | 'ending' | 'checking' | 'handoff';
type Cam = 'wait' | 'frame' | 'none' | 'lost' | 'off';
export type Link = {
  at: 'connecting' | 'open' | 'closed'; welcome: PhoneWelcome | null; st: PhoneState | null; stAt: number; /** st 를 보낸 연결(gen) · 그 뒤 연결이 바뀌어도 이 보고의 출처 */ stConn?: number; lease: string | null;
  /** 닫힌 이유(사람 문구)·닫기 코드 */
  why: string; code: number;
  /** 요청 실패·조종권 알림 한 줄 */
  notice: string; busy: '' | 'take' | 'unlock' | 'release' | 'run';
  /** 요청을 받아들여 넘기는 중(상태 보고로 lease 가 바뀌거나 넘김이 무산될 때까지) — busy 와 따로: 실행·잠금 해제 답이 busy 를 덮어도 무산 판정은 이것으로(RV-432) */
  giving: boolean;
  /** 마지막 cmd.ack 가 잘렸는지(«명령 범위 조정») */
  clipped: boolean; rtt: number | null; cam: Cam; img: string;
  /** 다른 사람의 조종권 요청(내가 조종자일 때) */
  ask: { id: string; until: number } | null;
  /** 출입증 만료(UTC 초) */
  exp: number;
  /** 시나리오 실행(05 §13.10) — 에이전트가 알린 마지막 상태(state.run·run.update), 지점 도착 한 줄, NAV_UNAVAILABLE 로 시작을 거절받음 */
  run: RunSnapshot | null; arrived: string; navOff: boolean;
  /** 마지막 lease.take 가 LEASE_HELD 였으면 그 조종자 종류(#537 reply.holder_type). 다시 조종 시작을 누르면 비움 */
  held: 'USER' | 'RUN' | null;
};
export type Sim = {
  step: Step; catalog: SimCatalog | null; worldsOk: boolean; mine: SimRobot[]; listed: boolean; err: string; robot: SimRobot | null; since: number; link: Link | null;
  /** STOP: agent = 에이전트에 직접 보냄, cleanup = 로봇에 연결 전이라 명령 없이 그 슬롯을 정리(서버 STOP 경로는 쓰지 않음 — ADR-002 §5) */
  stop: { at: number; via: 'agent' | 'cleanup' | 'none'; g0?: number; conn?: number; latched?: true; /** 이 STOP 의 확인(STOP 연결 = 보고 연결 · 잠금 · 출력 0) 글과 그 시각. 다시 연결(fresh) · 실패한 다시 시도에도 남는 이력. 로봇이 풀리거나 출력이 다시 나면 지움 */ seen?: { text: string; at: string };
    /** 확인됐다가 잠긴 채 출력이 다시 남(at = 확인 시각 · back = 다시 난 시각): 「확인 못 받음」 과 가름(Codex 4e5342bd P2 · F-COM-02) */ undone?: { at: string; back: string } } | null;   // g0·conn = STOP 때 stop_gen·연결(gen), latched = 그 뒤 새 세대 잠금을 이 연결에서 받음. none = 실기에 연결 전(보낼 길 없음)
  /** 이 시각(단조) 전에는 다시 연결하지 않는다(1013 뒤 늘리는 간격·출입증 429 retry_after) */
  retryAt: number;
  /** 관리자 remaining_s를 받은 뒤의 단조 시계 기한(폰 UTC 시계와 무관). */
  runtimeUntil: number | null;
  /** unsure 가 SIM_SLOT_BUSY 때문(남의 로봇일 수 있어 목록으로 내 것인지 먼저 확인) · 남이 쓰는 것으로 확인한 슬롯 */
  slotBusy: boolean; busyWhy: string; taken: string[]; cleanup: SimCleanupSlot[]; managerError: SimRobotList['manager_error'];
  /** 실기(주변 찾기에서 고른 에이전트) — 있으면 시뮬 띄우기·정리(DELETE) 길을 타지 않는다. relay = 앱 중계의 127.0.0.1 포트(0 = 아직) */
  real: Real | null; relay: number;
  /** 시뮬 = 실기(lead 09:01): 띄웠거나 고른 내 시뮬 로봇 id. App 이 서버 경유 조종 화면(폰 u1 #/drive/<id> · PC 로봇 탭 robotu4)으로 옮긴 뒤 sim.opened() 로 비운다 */
  drive: string | null;
  /** 넘기기 다시 시도 횟수(로봇 목록 다시 받기 · App 이 이 값이 바뀌면 다시 받는다) */
  driveTry: number;
};
/** 실기 에이전트(mDNS agent=ws://host:port/phone/ws). 앱 WebView 는 https 화면이고 Go2 Wi-Fi 는 기본 망이 아닐 수 있어 직접 붙지 못한다 —
 *  앱(Go2Link.java)이 127.0.0.1 임시 포트를 열고 Wi-Fi 에 묶은 소켓으로 host:port 에 바이트만 잇는다(출입증·fh-phone/1 은 끝까지 그대로) */
export type Real = { host: string; port: number; name: string };
export const UNVERIFIED = '실기 연결은 아직 실제 기체에서 확인하지 않았습니다(미검증). 현장 비상 정지 수단을 곁에 두세요.';
/** 앱이 중계 포트를 이 안에 안 알리면 중계를 모르는 옛 앱 */
export const NO_RELAY_MS = 4500;

export const CMD_MS = 50, PING_MS = 1000;
const now = () => performance.now();
const blank = (): Sim => ({ step: 'pick', catalog: null, worldsOk: false, mine: [], cleanup: [], managerError: null, listed: false, err: '', robot: null, since: 0, link: null, stop: null, retryAt: 0, runtimeUntil: null, slotBusy: false, busyWhy: '', taken: [], real: null, relay: 0, drive: null, driveTry: 0 });
const runtimeUntil = (r: SimRobot) => typeof r.remaining_s === 'number' && Number.isFinite(r.remaining_s) && r.remaining_s >= 0
  ? now() + r.remaining_s * 1000 : null;
/** 05 §13.9 시작 전 확실한 거부 (status, code) 고정 목록 — 이 밖(SIM_SLOT_BUSY 포함)은 불확실 */
const REJECTED = new Set(['400 SIM_VALIDATION', '400 SIM_IDENTITY_INVALID', '400 SIM_CREDENTIAL_INVALID', '404 SIM_WORLD_NOT_FOUND', '404 SIM_SLOT_NOT_FOUND',
  '409 SIM_WORLD_BUSY', '409 SIM_OWNER_LIMIT', '409 SIM_NATIVE_SINGLE_ONLY', '409 SIM_ROBOT_LIMIT']);
// gen = 연결 세대(close 마다), epoch = 화면 세션(clear 마다), cancel = 띄우는 중 STOP(POST 답이 오면 바로 정리), me = 내 사용자 id(총괄 목록은 조직 전체라 owner 로 내 것 판정)
let S = blank(), lastEcho = '', ws: WebSocket | null = null, cam: WebSocket | null = null, timer = 0, tick = 0, lastSimPing = -Infinity, seq = 0, ids = 0, backoff = 0, gen = 0, epoch = 0, cancel = false, me = '', myName = '';   // myName = 로그인한 사람 이름(hello.display_name · 1~64 자, App 이 sim.as 로 넣음)
let axes: Axes = [0, 0];   // [전후, 회전, 옆] -1..1, 조종 화면이 넣는다
let axesKeyF = false;   // 지금 전후 축이 키에서 왔나(P2-4)
let lastCmd = Infinity;   // 마지막 cmd 를 보낸 때(단조) — 명령 틱 공백 검사
let surface: 'pc' | undefined;   // PC «시뮬» 탭이 열려 있으면 'pc' — 출입증 요청에 싣는다(ADR-003 §6.2, 폰은 보내지 않음)
const replies = new Map<string, (ok: boolean, r?: PhoneReply) => void>();
/** 실행 끝 상태 · 이 화면 id · 이 화면이 건 실행의 이어서 비밀값(05 §13.10.4 — 이 탭 메모리에만: 서버·기록·URL·저장소 0, 새로고침하면 잃는다)
 *  pausedAt = 일시정지를 본 단조 시각(자동 취소 남은 시간 어림), dismissed = «닫기»로 내린 끝난 실행 */
export const RUN_END = ['COMPLETED', 'FAILED', 'CANCELED'];
/** 에이전트가 PAUSED 를 이 초 뒤 취소(run_pause_timeout_s 기본값) */
export const PAUSE_S = 600;
let screen = '', own: { run_id: string; token: string } | null = null, pausedAt: { run_id: string; at: number } | null = null, dismissed = '';
const screenId = () => (screen ||= crypto.randomUUID());
/** 실행이 로봇을 움직이는 중(일시정지·끝 아님) — 이때 화면은 cmd 를 보내지 않고 ping 만(§13.10.2) */
export const runMoving = (r: RunSnapshot | null | undefined) => !!r && r.status !== 'PAUSED' && !RUN_END.includes(r.status);
/** 앱 전체 오류 뒤: 이 화면이 건 실행이 움직이는 보고가 오면 일시정지(1 s 에 한 번 · 답을 기다리는 중이면 다음 보고에). 시작 · 이어서 요청이 답 전이라
 *  깨진 순간엔 움직이지 않아도 뒤에 움직일 수 있어 화면이 내려갈 때까지(clear) 켜 둔다(Codex 7ca28676) */
let crashGuard = false, guardAt = -Infinity, guardLease: string | null = null, guardNote = '';
const GUARD_STOP = new Set(['NOT_CONTROLLER', 'RUN_OWNER_MISMATCH']);
/** 지킴을 끄고 실행이 아직 움직이면 안내 화면에 한 줄(매초 오류 대신) */
function disarm() { crashGuard = false; guardNote = runMoving(S.link?.run) ? '실행을 더는 일시정지할 수 없습니다 · STOP 을 쓰세요' : ''; emit(); }
function guardRun() {
  if (guardNote && (!runMoving(S.link?.run) || stopConfirmed())) { guardNote = ''; emit(); }   // 멈춤이 확인되거나 실행이 서면 「STOP 을 쓰세요」 를 거둠
  if (!crashGuard) return;
  if ((S.link?.lease ?? null) !== guardLease || !guardLease) return disarm();   // 조종권이 바뀌거나 끝나면(회수 · 반납) 이 연결로는 멈출 수 없다
  if (!runMoving(S.link?.run) || S.link?.busy === 'run' || now() - guardAt < 1000) return;
  guardAt = now(); sim.runControl('pause');
}
function seeRun(r: RunSnapshot | null) {
  if (r?.status === 'PAUSED') { if (pausedAt?.run_id !== r.run_id) pausedAt = { run_id: r.run_id, at: now() }; }
  else if (r && pausedAt?.run_id === r.run_id) pausedAt = null;
  if (r && RUN_END.includes(r.status) && own?.run_id === r.run_id) own = null;
  return r;
}
const subs = new Set<() => void>();
const emit = () => { S = { ...S }; subs.forEach((f) => f()); };
// 폰 · PC 시뮬 조종 화면이거나 조종권이 있으면 조각 실패의 새로 고침을 미룬다(Codex P1-1 · chunkreload)
holdReload(() => S.step === 'drive' || !!S.link?.lease, { stop: () => sim.stop(), leave: () => sim.leave(),
  stopText: () => heldStopText(), watch: (f) => sim.subscribe(f),
  crashed: () => { crashGuard = true; guardLease = S.link?.lease ?? null; guardNote = ''; guardRun(); },   // 지켜볼 화면이 없는 실행은 일시정지(§13.10.4 · 이 화면이 건 실행만) · 시작 · 이어서 답 전이면 움직이는 보고가 올 때
  end: () => sim.clear() });   // 앱 전체가 깨져도 정지 · 나가기(session Broken)
/** STOP 결과 한 줄. 보냈다는 것과 로봇이 알린 잠금 · 멈춤 출력(applied)을 나눠 쓴다(확인 안 된 «정지됨» 없음, F-COM-01). 조종 화면 · 앱 오류 안내가 같은 글 */
/** 시뮬 정지 줄을 알림 자리에 남길지: 경고(▲), 보낼 길 없음(via none), 직결 STOP 뒤 연결이 끊겨 지금 상태를 모름 */
export const simStopHold = (s: Sim) => { const t = simStopText(s); return !!t && (t.startsWith('▲') || s.stop?.via === 'none' || (s.stop?.via === 'agent' && s.link?.at !== 'open')); };
export function simStopText(s: Sim) {
  const t = stopBase(s), p = s.stop;
  if (!t || p?.via !== 'agent') return t;
  // 다시 연결해 열린 뒤: 새 연결은 옛 연결의 STOP 을 확인할 수 없다(연결 id 검사). 새 연결의 보고와 옛 STOP 의 확인 이력을 나눠 씀 · 「확인 대기」 로 남지 않음(F-COM-02 · Codex 8825e7ef P2)
  if (s.link?.at === 'open' && p.conn !== gen) {
    const st = s.link.st;   // 다시 연결하면 link 는 새것(fresh · st null)이라 이 보고는 늘 새 연결의 것
    const now = st ? `지금 보고(새 연결): 로봇 ${st.latched ? '잠김' : '풀림'} · 출력 ${st.applied?.length ? (st.applied.every((v) => v === 0) ? '0' : '있음') : '보고 없음'}` : '새 연결의 보고를 기다립니다';
    return `다시 연결됨 · ${now} · ${p.seen ? `이력 ${p.seen.at} STOP 확인: ${p.seen.text}` : p.undone ? undoneText(p.undone) : '이전 연결의 STOP 은 로봇 확인 전에 끊겼습니다'}`;
  }
  if (s.link?.at === 'open') return t;
  // 끊긴 뒤(조종 화면 · 앱 오류 안내 같은 글): 이 STOP 의 보고를 받았으면 그 확인과 지금 모름을 나눠 씀(STOP 연결 = 보고 연결 · 중계가 닫혀 gen 이 바뀌어도), 못 받았으면 확인 못 함(F-COM-02)
  // 같은 연결의 보고면 그것이 가장 새 보고. 다시 연결로 link 가 바뀌었으면 새 연결의 가장 새 보고를 「마지막으로 받은 보고」 로(이 STOP 의 확인은 아님),
  // 이 STOP 의 확인은 시각을 단 이력으로만(Codex dca55a3b · 3374f5a7 · app-lx 08:44)
  if (reportedIn(s)) return `지금 상태는 알 수 없습니다(연결 끊김) · 마지막으로 받은 보고: ${t}`;
  const st = s.link?.st, other = st && s.link!.stConn !== p.conn
    ? ` · 마지막으로 받은 보고(새 연결): 로봇 ${st.latched ? '잠김' : '풀림'} · 출력 ${st.applied?.length ? (st.applied.every((v) => v === 0) ? '0' : '있음') : '보고 없음'}` : '';
  return p.seen ? `지금 상태는 알 수 없습니다(연결 끊김)${other} · 이력 ${p.seen.at} STOP 확인: ${p.seen.text}`
    : p.undone ? `지금 상태는 알 수 없습니다(연결 끊김)${other} · ${undoneText(p.undone)}`
    : `■ 정지 요청을 보냈지만 로봇 확인 전에 연결이 끊겼습니다. 멈췄는지 알 수 없습니다. 리모컨이나 현장에서 멈추세요.${other}`;
}
/** 확인됐다가 잠긴 채 출력이 다시 난 STOP 의 이력 한 토막(「확인 전에 끊김」 과 다름) */
const undoneText = (u: { at: string; back: string }) => `이력 ${u.at} STOP 확인 · ${u.back} 잠긴 채 출력이 다시 나옴`;
function stopBase({ stop: p, link: l, step, slotBusy }: Sim) {
  if (!p) return '';
  if (p.via === 'none') return '■ 로봇에 연결되지 않아 정지 명령을 보낼 길이 없습니다. 로봇은 폰 입력이 끊기면 스스로 멈춥니다(실기 미검증). 현장 비상 정지 수단을 쓰세요.';
  if (p.via === 'cleanup') return step === 'pick' ? '' : slotBusy ? '■ 로봇에 연결 전 · 명령 없음. 내 시뮬 로봇으로 확인되면 정리합니다.'
    : step === 'checking' ? '■ 로봇에 연결 전 · 명령 없음. 정리를 확인하지 못했습니다. 다시 끝내기를 누르세요.' : '■ 로봇에 연결 전 · 명령 없음, 정리 중입니다.';
  const st = l?.st;
  if (!st || l!.stAt <= p.at || p.conn !== l!.stConn) return '■ 정지 요청을 직결로 로봇에 보냈습니다(서버를 거치지 않음). 로봇 확인을 기다립니다.';
  // 이 STOP 뒤 세대의 잠금만 확인으로 본다(STOP 전에 떠난 옛 세대 잠금 · 0 출력은 확인이 아님 · F-COM-01 · stopping 과 같은 afterStop)
  if (!afterStop(p, st) || !st.latched) return '■ 정지 요청을 보냈지만 로봇이 아직 잠금을 알리지 않았습니다.';
  // 빈 applied = 출력 보고 없음(현장 승인 닫힘 등) · [].every 는 참이라 따로
  if (!st.applied?.length) return unsureStopLine();   // 「멈춤 확인 안 됨」 카드 글(W59 · 팀장 12:01)
  return st.applied.every((v) => v === 0) ? '■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.' : '▲ 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.';
}
/** 지금 STOP 에 대한 로봇 보고가 왔나: 같은 연결(gen) · STOP 뒤에 받음 · STOP 뒤 세대 */
const reportedIn = ({ stop: p, link: l }: Sim) => !!p && !!l?.st && p.conn === l.stConn && l.stAt > p.at && afterStop(p, l.st);
export const stopReported = () => reportedIn(S);
/** 이 STOP 을 로봇이 잠금 · 멈춤 출력으로 확인함 */
const stopConfirmed = () => stopReported() && !!S.link!.st!.latched && !!S.link!.st!.applied?.length && S.link!.st!.applied.every((v) => v === 0);
/** 앱 오류 안내 화면: 조종 화면과 같은 글(simStopText) 에 지킴 안내 한 줄 · 정리 실패 글만 이 화면 단추로 */
export function heldStopText() {
  const p = S.stop;
  // 안내 화면에는 끝내기 단추가 없다(STOP · 나가기만)
  if (p?.via === 'cleanup' && S.step === 'checking') return '■ 로봇에 연결 전 · 명령 없음. 정리를 확인하지 못했습니다. 나가기로 로봇 연결 화면에 간 뒤 다시 끝내세요.';
  return [guardNote, simStopText(S)].filter(Boolean).join(' · ');
}
const set = (p: Partial<Sim>) => { Object.assign(S, p); emit(); };
const setLink = (p: Partial<Link>) => { if (S.link) { S.link = { ...S.link, ...p }; emit(); } };
const fresh = (): Link => ({ at: 'connecting', welcome: null, st: null, stAt: 0, lease: null, why: '', code: 0, notice: '', busy: '', giving: false, clipped: false, rtt: null, cam: 'wait', img: '', ask: null, exp: 0, run: null, arrived: '', navOff: false, held: null });

// 실기 중계 통로: 화면이 window.fhGo2Link={seq,host,port} 를 두면 앱 0.5 s 읽기가 보고 중계를 열어 'fh-go2-link' {seq,port} 또는 {seq,why} 로 알린다(JS → 네이티브 호출 0).
// 지우면 중계와 그 위 연결을 모두 닫는다 — 앱이 가려졌다 돌아오면 새 포트로 다시 알린다
type W = Window & { fhGo2Link?: { seq: string; host: string; port: number } };
let relaySeq = 0, heard = 0, nonce = '';   // heard = 앱이 답한 마지막 seq(옛 앱 판정), nonce = 앱이 이번 중계에만 준 일회 값(한 번 쓰면 비움)
const RELAY_WHY: Record<string, string> = {
  'wifi-off': '폰이 로봇 Wi-Fi 에 연결되어 있지 않습니다 · 로봇 Wi-Fi(또는 Go2 핫스팟)에 연결한 뒤 다시 연결하세요.',
  'other-subnet': '폰 Wi-Fi 와 로봇 주소의 망이 달라 연결하지 않았습니다 · 로봇과 같은 Wi-Fi 에 연결하세요.',
  'not-found': '앱이 찾은 로봇 목록에 이 주소가 없습니다 · 로봇을 다시 찾은 뒤 연결하세요.',
};
const relayUrl = () => (S.relay && nonce ? `ws://127.0.0.1:${S.relay}/phone/ws?fh=${nonce}` : null);
/** 앱 중계는 한 번만 받는다(첫 수락 뒤 닫힘, nonce 맞아야 로봇에) — 포트는 연결을 기다리는 중이고 화면이 보일 때만 바로 쓴다.
 *  그 밖(앱 복귀 뒤 다시 열린 중계·늦은 답)은 버림: 자동 연결 0, «다시 연결»이 새 포트·nonce 를 받는다 */
function onRelay(e: Event) {
  const d = (e as CustomEvent).detail as { seq?: unknown; port?: unknown; nonce?: unknown; why?: unknown } | null;
  if (!S.real || d?.seq !== String(relaySeq)) return;
  heard = relaySeq;
  const p = d.port, k = d.nonce;
  if (typeof p === 'number' && Number.isInteger(p) && p > 0 && p < 65536 && typeof k === 'string' && /^[0-9a-f]{32}$/.test(k)) {
    if (ws || S.link?.at !== 'connecting' || document.visibilityState === 'hidden') return;
    nonce = k;
    set({ relay: p });
    sim.connect();
  } else abandon(RELAY_WHY[String(d.why)] ?? '로봇 Wi-Fi 연결을 준비하지 못했습니다. 다시 연결하세요.');   // 앱이 중계를 닫음(Wi-Fi 끊김·망 바뀜·대상 아님)
}
/** 중계를 버림: 연결·진행 중 출입증 요청 무효화(gen+1 — 늦게 성공한 출입증으로 옛 포트에 hello 0), 포트·nonce 비움. «다시 연결»이 중계부터 새로 연다 */
function abandon(why: string) {
  sim.close();
  nonce = '';
  set({ relay: 0 });
  setLink({ at: 'closed', why });
}
/** 연결 중에 앱이 가려지면 진행 중 중계·출입증 요청을 버린다(돌아와도 자동 연결 0) */
function onRealHide() {
  if (document.visibilityState === 'hidden' && S.real && S.link?.at === 'connecting') abandon('앱이 가려져 연결을 멈췄습니다 · 다시 연결하세요.');
}
function arm(t: Real | null) {
  const w = window as W;
  removeEventListener('fh-go2-link', onRelay);
  document.removeEventListener('visibilitychange', onRealHide);
  nonce = '';
  if (!t) { delete w.fhGo2Link; return; }
  w.fhGo2Link = { seq: String(++relaySeq), host: t.host, port: t.port };
  addEventListener('fh-go2-link', onRelay);
  document.addEventListener('visibilitychange', onRealHide);
  set({ relay: 0 });
  const k = relaySeq;
  setTimeout(() => { if (S.real && relaySeq === k && heard !== k) setLink({ at: 'closed', why: '이 앱 판은 실기 직접 연결을 지원하지 않습니다 · FOOTHOLD 앱을 업데이트하세요.' }); }, NO_RELAY_MS);
}
/** 실기 출입증 거절 → 쉬운 말(서버 문구는 «발급하지 못했습니다» 하나라 code 로 나눈다) */
const REAL_PASS: Record<string, string> = {
  NOT_FOUND: '서버에 이 로봇이 등록되어 있지 않거나 내 담당 로봇이 아닙니다 · 총괄 관리자에게 등록·배정을 요청하세요.',
  PASS_KEY_MISSING: '서버에 이 로봇의 출입증 열쇠가 아직 없습니다 · 총괄 관리자에게 실기 연결 설정을 요청하세요.',
  PASS_OTHER_ROBOT: '다른 로봇(시뮬 포함)의 조종 출입증이 아직 살아 있습니다 · 그 연결을 끝내고 몇 분 뒤 다시 하세요.',
  NETWORK: '서버에 닿지 않아 출입증을 받지 못했습니다 · 모바일 데이터(LTE)를 켜세요. 로봇 Wi-Fi 에는 인터넷이 없습니다.',
  TIMEOUT: '서버 응답이 늦어 출입증을 받지 못했습니다 · 모바일 데이터(LTE)를 확인하세요.',
};

/** 설치 단위 기기 UUID(§13.2 — 탭마다 만들지 않음). 저장소를 못 쓰면 이 창에서만 */
let mem = '', loadErr = '';
export function deviceId() {
  try { const v = localStorage.getItem('fh-device'); if (v) return v; } catch { /* 저장 불가 */ }
  mem ||= crypto.randomUUID();
  try { localStorage.setItem('fh-device', mem); } catch { /* 저장 불가 */ }
  return mem;
}

const ERR: Record<string, string> = {
  LEASE_HELD: '다른 사람이 조종 중입니다.', NOT_CONTROLLER: '조종권이 없습니다.', FORBIDDEN: '보기만 출입증이라 조종할 수 없습니다.',
  UNLOCK_REJECTED: '잠금을 풀지 못했습니다. 로봇의 정지 확인을 기다렸다가 다시 누르세요.',
  STOP_CONFIRM_FAILED: '로봇 정지를 확인하지 못해 조종권을 받지 못했습니다.',
  LEASE_REQUEST_PENDING: '이미 다른 요청이 기다리는 중입니다.', LEASE_REQUEST_EXPIRED: '요청 시간이 지났습니다.',
  LEASE_REQUEST_COOLDOWN: '잠시 뒤 다시 요청하세요.', LEASE_ACQUIRE_LIMIT: '요청이 많습니다. 잠시 뒤 다시 누르세요.', REQUEST_FLOOD: '요청이 많습니다. 잠시 뒤 다시 누르세요.',
  RUN_ACTIVE: '시나리오 실행 중에는 수동 조종·새 실행이 막혀 있습니다. 먼저 «일시정지»하세요.', RUN_CONFLICT: '같은 실행 요청이 다른 내용으로 와서 거절됐습니다.',
  RUN_NOT_FOUND: '이 실행을 찾지 못했습니다. 이미 끝났을 수 있습니다.', RUN_STATE_CONFLICT: '지금 실행 상태에서는 할 수 없습니다.',
  RUN_OWNER_MISMATCH: '다른 화면에서 건 실행입니다. 일시정지·이어서·조종 전환은 그 화면에서만 할 수 있습니다.',
  RESUME_REJECTED: '아직 이어갈 수 없습니다. 로봇의 목표 취소 확인을 기다렸다가 «조종» → «다시 시작» → 손을 뗀 뒤 다시 누르세요.',
  UNSUPPORTED_OPERATION: '아직 지원하지 않는 동작입니다.', RECORDING_UNAVAILABLE: '실행 기록 장애로 시작·이어서를 막았습니다. 시뮬을 «끝내기» 한 뒤 다시 띄우면(에이전트 재시작) 새로 실행할 수 있습니다.',
  NAV_UNAVAILABLE: '이 로봇에는 자율 이동(내비게이션)이 준비되지 않아 시나리오를 실행할 수 없습니다.',
  MAP_VERSION_MISMATCH: '시나리오의 지도 판이 로봇 지도와 달라 실행하지 않았습니다.', FLOOR_TRANSITION_UNSUPPORTED: '여러 층을 지나는 시나리오는 아직 실행할 수 없습니다.',
  PLAN_UNAVAILABLE: '시나리오 자료를 받지 못해 실행하지 않았습니다.', MAP_PROOF_UNAVAILABLE: '이 지도로는 시나리오를 실행할 수 없습니다 · 지도 원본을 증명할 수 없는 판입니다(사람이 고친 판 등).',
};
/** 조종권 거절 중 안전 글(등급 2 · 결정 1-4): 정지 확인 실패 · 다른 사람 조종 중. 알림 칸에서 접지 않는다(검수 #548 R1) */
export const SAFE_NOTICE = [ERR.STOP_CONFIRM_FAILED, ERR.LEASE_HELD];
/** 예약 실행(RUN)이 시뮬 Hub 를 쥠(#537 state.holder_type). 이때 lease.take 는 에이전트가 늘 LEASE_HELD 로 거절한다(agent phone/hub.py lease.take · owner 가 다른 peer) */
/** 예약 실행이 쥐어 «조종» 이 막힌 까닭(LEASE_HELD + RUN 답과 시뮬 탭 · 폰 HeldRun 이 같은 말) */
export const HELD_RUN = '예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.';
export const runHolds = (l: Link | null | undefined) => l?.st?.holder_type === 'RUN';
/** LEASE_HELD 거절의 조종자(#537 holder_type · holder_name, 그 reply 에만 실림). 이름은 표시용 · 모르면 이름 없이 한 줄 */
function heldText(r: PhoneReply) {
  const who = r.holder_name?.trim();
  if (r.holder_type === 'RUN') return HELD_RUN;
  if (r.holder_type === 'USER') return `${who ? `${who} 님이` : '다른 사람이'} 다른 화면에서 조종 중입니다 · 거기서 조종을 놓으면 잡을 수 있습니다.`;   // 어느 화면(관제 · 폰 · 시뮬 탭)인지는 계약에 없음
  return ERR.LEASE_HELD;
}
export const RESULT: Record<string, string> = { ACCEPTED: '조종권을 넘겼습니다.', DECLINED: '조종권 요청을 거절했습니다.', TIMEOUT: '조종권 요청이 시간이 지나 거절됐습니다.', CANCELED: '조종권 요청이 취소됐습니다.' };
/** 닫기 코드(§13.6) → 문구. 4401·4403 은 새 출입증 전 자동 재연결하지 않는다 */
export function closeText(code: number) {
  const t = code === 4401 ? '출입증이 만료됐거나 로봇이 연결을 확인하지 못했습니다.'
    : code === 4403 ? '로봇이 출입증을 거절했습니다. 다른 창·기기에서 이미 연결했거나 출입증이 이 로봇과 맞지 않습니다.'
    : code === 4406 ? '앱과 로봇의 통신 판이 맞지 않습니다.'
    : code === 1013 ? '로봇이 지금 연결을 받을 수 없습니다. 잠시 뒤 다시 연결하세요.'
    : code === 1012 || code === 1007 || code === 1003 || code === 1009 ? '로봇이 잘못된 메시지로 보고 연결을 닫았습니다.'
    : '로봇 연결이 끊겼습니다.';
  return `${t.replace(/\.$/, '')} (${code}). 로봇은 입력이 끊기면 스스로 멈춥니다.`;   // «끊겼습니다 (1006). 로봇은 …»
}

function send(m: Record<string, unknown>, wait?: (ok: boolean, r?: PhoneReply) => void): string | false {
  if (!ws || ws.readyState !== 1 || !S.robot) return false;
  const id = `p${++ids}`;
  if (wait) replies.set(id, wait);
  ws.send(JSON.stringify({ t: m.t, id, robot: S.robot.robot_id, ...m }));
  return id;   // 보낸 요청 id(참 값) · 못 보내면 false
}
/** 답을 기다리는 「조종 시작」(lease.take) 의 요청 id */
let takeId = '';
/** 연속 모드 전후·옆 조이스틱 데드존(입력 비율 — 속도 값이 아님) */
export const DEAD = 0.1;
/** 시뮬 눌린 데드존 wz: 에이전트 회전 문턱(±0.5 rad/s) 훨씬 아래라 돌지 않고, 정확한 0 이 아니라 손 뗌으로 보지 않음 */
export const NUDGE = 0.001;
/** 왼쪽 조이스틱 축 고정(실기 직결만): 작은 축이 큰 축의 이 비율 미만이면 0 — 10-25 실폰 앞 밀기 옆 흔들림 |옆| ≤ 0.25(vy ≤ 0.05)·|전후| ≥ 0.5 */
export const AXIS_LOCK = 0.5;
/** 조직 시뮬 조작값(05 §8 OrgSettings sim_*·stick_deadzone, 설정 › 시뮬)의 계약 범위(apps/contracts/models.py OrgSettings) */
const TUNE = { sim_max_vx: [0.2, 1.5], sim_min_vx: [0, 0.5], sim_max_vy: [0, 0.5], sim_max_wz: [0, 1.2], sim_key_vx: [0.1, 1.5], stick_deadzone: [0, 0.5] } as const;
export const REAL_CAPS = { real_max_vx: 1.5, real_max_vx_back: 1.5, real_max_vy: 1, real_max_wz: 2.5 } as const;
export function realCaps(o: Partial<OrgSettings> | null) {
  return Object.fromEntries(Object.entries(REAL_CAPS).map(([k, max]) => {
    const v = o?.[k as keyof typeof REAL_CAPS];
    return [k, typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : max];
  })) as Record<keyof typeof REAL_CAPS, number>;
}
let tuneSettings: Partial<OrgSettings> | null = null;
const tuneSubs = new Set<() => void>();
export const useTuneSettings = () => useSyncExternalStore((f) => { tuneSubs.add(f); return () => { tuneSubs.delete(f); }; }, () => tuneSettings);
/** Old names are resolved only when selecting; override keys stay canonical. */
export function effectiveSettings(o: Partial<OrgSettings> | null, modeId = '') {
  const id = modeId === 'foothold-v2' ? 'nvidia-demo' : modeId;
  return { ...o, ...(id && o?.model_overrides?.[id]) };
}
/** 연결할 때 받고 설정에서 저장하면 바로 바뀐다. 숫자가 아니거나·유한하지 않거나·범위 밖·교차 조건(최소·키보드 ≤ 최대)을 어긴 필드는
 *  버린다 — 그 필드만 에이전트 limits·DEAD·KEY_VX 로 돌아감 */
export function simTune(o: Partial<OrgSettings> | null) {
  if (o === tuneSettings) return;
  tuneSettings = o;
  axes = [0, 0]; bumpInputs();   // 데드존·상한이 바뀌면 누른 채인 입력이 다른 값이 된다 — 0, 새로 눌러야(RV-429 ②, 서버 경유와 같게)
  tuneSubs.forEach((f) => f());
}
function simulationTune(modeId = '') {
  const o = effectiveSettings(tuneSettings, modeId);
  const t: Partial<Record<keyof typeof TUNE, number>> = {};
  for (const k of Object.keys(TUNE) as (keyof typeof TUNE)[]) {
    const v: unknown = o?.[k], [lo, hi] = TUNE[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi) t[k] = v;
  }
  if (t.sim_max_vx != null) {
    if (t.sim_min_vx != null && t.sim_min_vx > t.sim_max_vx) delete t.sim_min_vx;
    if (t.sim_key_vx != null && t.sim_key_vx > t.sim_max_vx) delete t.sim_key_vx;
  }
  return t;
}
/** 연결의 에이전트 limits 를 조직 값으로 좁힌다. 실기·시뮬 설정은 서로 적용하지 않는다. */
export function tuned(w: PhoneWelcome) {
  if (w.simulation !== true) {
    const L = w.limits, c = realCaps(tuneSettings);
    if (L.vx_max <= c.real_max_vx && L.vx_min >= -c.real_max_vx_back
        && L.vy_max <= c.real_max_vy && L.vy_min >= -c.real_max_vy
        && L.wz_max <= c.real_max_wz && L.wz_min >= -c.real_max_wz) return { L, dead: DEAD, key: undefined };
    return { L: { ...L, vx_max: Math.min(L.vx_max, c.real_max_vx), vx_min: Math.max(L.vx_min, -c.real_max_vx_back),
      vy_max: Math.min(L.vy_max, c.real_max_vy), vy_min: Math.max(L.vy_min, -c.real_max_vy),
      wz_max: Math.min(L.wz_max, c.real_max_wz), wz_min: Math.max(L.wz_min, -c.real_max_wz) }, dead: DEAD, key: undefined };
  }
  const tune = simulationTune(w.policy?.name);
  const L = w.limits, { sim_max_vx: vx, sim_min_vx: lo, sim_max_vy: vy, sim_max_wz: wz } = tune;
  const vx_max = vx == null ? L.vx_max : Math.min(L.vx_max, vx);
  // 후진도 앞과 같은 조직 상한 sim_max_vx(계약 teleopCaps: 시뮬 max_vx_back = sim_max_vx · Codex 16a04452 P2-3)
  const vx_min = vx == null ? L.vx_min : Math.max(L.vx_min, -vx);
  return { L: { ...L, vx_max, vx_min, ...(lo != null && { vx_min_moving: Math.min(lo, vx_max) }),
    ...(vy != null && { vy_max: Math.min(L.vy_max, vy), vy_min: Math.max(L.vy_min, -vy) }),
    ...(wz != null && { wz_max: Math.min(L.wz_max, wz), wz_min: Math.max(L.wz_min, -wz) }) },
    dead: tune.stick_deadzone ?? DEAD, key: tune.sim_key_vx };
}
/** [전후, 회전, 옆(왼쪽 +)] -1..1. 옆은 없으면 0 */
export type Axes = [number, number, number?];
/** 실기 직결(simulation 아님) = 옛 식 그대로(로봇 limits 비례 · 옆 데드존 밖 비례 · 축 고정). 실기 고정 명령표(serverdrive command)처럼 teleop 로 바꾸지 않음(a388a36c · 6de6ae9f 와 같은 선) */
function realVelocity([f0, t, y0 = 0]: Axes, w: PhoneWelcome) {
  const s = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v >= 0 ? v * hi : -v * lo));
  const { L, dead } = tuned(w), side = L.vy_max > 0 || L.vy_min < 0;
  const f = side && Math.abs(f0) < AXIS_LOCK * Math.abs(y0) ? 0 : f0, y = side && Math.abs(y0) < AXIS_LOCK * Math.abs(f0) ? 0 : y0;
  const past = (v: number) => (Math.abs(v) - dead) / (1 - dead);
  const vx = s(f, L.vx_min, L.vx_max), vy = y > dead ? L.vy_max * past(y) : y < -dead ? L.vy_min * past(y) : 0, turn = s(t, L.wz_min, L.wz_max);
  const spin = allowed(w).spin, wz = vx === 0 && vy === 0 && !spin ? 0 : turn;
  return { vx, vy, wz };
}
/** 연결 limits(조직 값으로 좁힌 tuned L) → 공용 식 축 상한(teleop). 뒤 = |vx_min| · 옆 · 돌기는 양쪽 중 큰 쪽(뒤에서 L 범위로 다시 자름) */
export function limitCaps(L: PhoneWelcome['limits']): TeleopCaps {
  return { max_vx: Math.max(0, L.vx_max), max_vx_back: Math.max(0, -L.vx_min), max_vy: Math.max(0, L.vy_max, -L.vy_min), max_wz: Math.max(0, L.wz_max, -L.wz_min) };
}
/** 조이스틱(-1..1) → 명령 = 공용 식 contracts/teleop stickVelocity(키보드 · 화면 손잡이 · 서버 경유 시뮬 · 에이전트 · 리모컨과 같은 식):
 *  문턱 = 데드존(설정 stick_deadzone), 전후 s·|s| × (앞 vx_max · 뒤 |vx_min|), 옆 · 돌기 직선. 그 뒤 로봇 limits 범위로 자른다(후진 · 옆이 0 이면 0 · 실기).
 *  시뮬 옛 식(vx_min_moving 에서 시작하는 직선 ramp · 회전 문턱 ±wz_max · AXIS_LOCK)은 팀장 11-28 23:08 한 식 지시로 뺐다. 실기 직결은 realVelocity */
export function velocity([f0, t, y0 = 0]: Axes, w: PhoneWelcome, keyF = false) {
  if (w.simulation !== true) return realVelocity([f0, t, y0], w);
  const { L, dead } = tuned(w), clip = (v: number, lo: number, hi: number) => Math.max(Math.min(0, lo), Math.min(Math.max(0, hi), v)) + 0;
  // 데드존은 손잡이(아날로그)에만. 키 전후 자리는 sim_key_vx 가 되는 자리라 문턱 없이 같은 식으로(Codex 16a04452 P2-4)
  const [a0, b, c] = stickVelocity([f0, y0, t], limitCaps(L), dead), a = keyF ? stickVelocity([f0, 0, 0], limitCaps(L), 0)[0] : a0;
  const vx = clip(a, L.vx_min, L.vx_max), vy = clip(b, L.vy_min, L.vy_max), turn = clip(c, L.wz_min, L.wz_max);
  // 제자리 회전(전후·옆 0)은 turn_in_place 허가가 있을 때만 — 없으면 wz 0 을 보낸다(안내는 화면)
  const spin = allowed(w).spin, wz = vx === 0 && vy === 0 && !spin ? 0 : turn;
  // 시뮬(제자리 회전 허가)은 스틱이 눌려 있으면 정확한 0 을 보내지 않는다 — 에이전트는 정확한 0 만 새 중립으로 받아(simulation_velocity) deadman 뒤 손 뗌 관문이 풀린다.
  // 데드존 안 누름은 돌지 않는 아주 작은 wz(NUDGE). 허가 없는 limits 는 wz 를 보내지 않는다(PR #88 B1, 기존대로)
  if (w.simulation === true && L.vx_mode === 'continuous' && spin && vx === 0 && vy === 0 && wz === 0 && (f0 || t || y0)) return { vx, vy, wz: NUDGE };
  return { vx, vy, wz };
}
/** limits 가 허용하는 방향(화면은 이 값만 본다 — 숫자를 박지 않음). 제자리 회전은 시뮬 limits.experimental 에 turn_in_place 가 있을 때만 */
export function allowed(w: PhoneWelcome | null) {
  const L = w ? tuned(w).L : null, exp = L?.experimental ?? [];
  return { back: !!L && L.vx_min < 0, left: !!L && L.vy_max > 0, right: !!L && L.vy_min < 0, spin: exp.includes('turn_in_place'), experimental: exp.length > 0 };
}
/** STOP 을 보낸 뒤 이 STOP 의 새 세대 보고(stop_gen > g0)가 오기 전 — 옛 latched=false 가 남아 있어도 입력 0(rt.cmd 와 같은 규칙) */
/** 그 STOP 뒤 세대의 보고인가(stop_gen > g0 · g0 를 모르면 아님). stopping · 정지 글이 같은 규칙 */
const afterStop = (p: NonNullable<Sim['stop']>, st: { stop_gen: number }) => st.stop_gen > (p.g0 ?? Infinity);
export const stopping = () => { const p = S.stop, st = S.link?.st; return !!p && !p.latched && !!st && !afterStop(p, st); };
/** 50 ms 박자: 조종권이 있으면 cmd(중립 0 포함), 1 s 마다 ping(§13.1 — cmd 가 ping 을 대신하지 않음) */
function beat() {
  const l = S.link;
  if (!l || l.at !== 'open' || !l.welcome) return;
  if (l.lease && !runMoving(l.run)) {
    // 틱이 GAP_MS 넘게 끊기면 에이전트는 입력 끊김으로 새 중립을 요구한다 — 앞 입력을 다시 보내지 않고 0, 화면 세대 +1(RV-429 ①, rt inputGen.tick 과 같은 규칙)
    // 기준은 실제로 보낸 cmd 만(보내지 못하면 그대로, RV-430 ①). 넘기는 중·받는 중·반납 중이면 0(서버 경유 rt.cmd 의 busy === 'give' 와 같게, RV-430 ②)
    const at = now(); if (at - lastCmd > GAP_MS) { axes = [0, 0]; bumpInputs(); }
    const hold = l.giving || l.busy === 'take' || l.busy === 'release';
    if (send({ t: 'cmd', lease_id: l.lease, seq: ++seq, ...velocity(l.st?.latched === false && !stopping() && !hold ? axes : [0, 0], l.welcome, axesKeyF) })) lastCmd = at;
  }
  if (l.welcome.simulation === true) simPing();
  else if (tick++ % (PING_MS / CMD_MS) === 0) send({ t: 'ping', client_time_ms: Date.now() });
  if (l.ask && l.ask.until < now()) setLink({ ask: null });
}
/** 시뮬은 10 Hz state 수신에서도 ping — 숨긴 탭의 50 ms 타이머가 1 s/1 min 로 느려져도 연결을 유지한다.
 *  타이머·수신이 함께 와도 단조 시계로 1 s 에 한 번만. 실기의 ping·3 s 안전 판정은 그대로. */
function simPing() {
  if (S.link?.welcome?.simulation !== true || now() - lastSimPing < PING_MS) return;
  if (send({ t: 'ping', client_time_ms: Date.now() })) lastSimPing = now();
}
function onHide() {
  if (document.visibilityState !== 'hidden') return;
  if (S.link?.welcome?.simulation !== true) { sim.release(); return; }   // 실기·미확인 = 기존 반납(F-TO-03)
  axes = [0, 0];   // 손 조종 입력은 버리되 에이전트가 실행하는 시뮬 임무·연결은 유지
  simPing();
}

function drop(code: number) {
  clearInterval(timer); timer = 0; document.removeEventListener('visibilitychange', onHide);
  replies.forEach((f) => f(false)); replies.clear();
  const c = cam; cam = null; c?.close();
  media.reset();   // 관측 영상은 부모 연결에 묶임 — 끊기면 닫고 비운다
  const w = ws; ws = null;
  if (w && w.readyState < 2) { w.onclose = null; w.close(1000); }
  axes = [0, 0];
  const r = S.link?.run;   // 실행을 건 연결이 끊기면 에이전트가 일시정지(LINK_LOST) — 그때부터 자동 취소 시간을 센다
  if (runMoving(r) && own?.run_id === r!.run_id) pausedAt = { run_id: r!.run_id, at: now() };
  if (code === 1013) { backoff = Math.min(8000, backoff ? backoff * 2 : 1000); S.retryAt = now() + backoff; }   // 1 s 부터 늘림(§13.6)
  setLink({ at: 'closed', lease: null, busy: '', giving: false, ask: null, code, why: closeText(code), cam: S.link?.cam === 'off' ? 'off' : 'lost' });
}
/** 넘김 무산(취소·시간 지남·거절) — 넘기는 중 누른 입력도 앞 세대, 떼고 다시 눌러야 쓰인다(RV-431 ①) */
function giveFailed() { axes = [0, 0]; bumpInputs(); setLink({ giving: false }); }
function onMsg(raw: string) {
  let m: { t?: string; [k: string]: unknown };
  try { m = JSON.parse(raw); } catch { return; }
  const l = S.link; if (!l) return;
  if (m.t === 'hello') {
    backoff = 0;
    if (S.stop?.via === 'none') S.stop = null;   // 연결 전 실기 STOP 안내 — 새 연결은 잠금으로 시작한다
    setLink({ at: 'open', welcome: m as unknown as PhoneWelcome });
    set({ step: 'drive' });
    media.offer((m as { media?: unknown }).media, S.robot!.agent_address, m.simulation === true);   // 형상 검사는 media.ts — 틀리면 받지 않음
    openCamera(media.has('rgb') ? null : m.camera_token as string | null);   // RGB 를 media/1 로 받으면 옛 카메라 경로는 열지 않는다(같은 영상 두 번 0)
  } else if (m.t === 'media.update' && l.at === 'open' && m.robot === l.welcome?.robot) {
    const info = m.media as { robot?: unknown } | null;
    if (info !== null && (!info || info.robot !== m.robot)) return;
    media.offer(info ?? undefined, S.robot!.agent_address, l.welcome?.simulation === true);
    if (media.has('rgb')) {
      const c = cam; cam = null; c?.close();
      setLink({ cam: 'off', img: '' });
    }
  } else if (m.t === 'reply') {
    const r = m as unknown as PhoneReply, f = replies.get(r.id);
    replies.delete(r.id);
    // 「조종 시작」 을 기다리는 중에 온 다른 답(1 s ping 답 등)은 그 기다림을 끝내지 않는다 · 그 요청의 답(id)만(Codex P2 · 나가기가 늦은 취득을 놓치지 않게)
    const other = l.busy === 'take' && !!takeId && r.id !== takeId;
    if (r.id === takeId) takeId = '';
    setLink({ busy: other ? 'take' : '', ...(r.lease_id ? { lease: r.lease_id } : {}), ...(r.error?.code === 'LEASE_HELD' ? { held: r.holder_type ?? null } : {}), ...(r.ok ? {} : { notice: r.error?.code === 'LEASE_HELD' ? heldText(r) : ERR[r.error?.code ?? ''] ?? `요청을 처리하지 못했습니다(${r.error?.code}).` }) });
    f?.(r.ok, r);   // 안내를 고쳐 쓸 수 있게 기본 안내 뒤에 부른다
    guardRun();   // 시작 · 이어서 답이 와 이 화면의 실행이 된 뒤 이미 움직이는 중이면(앱 오류 뒤)
  } else if (m.t === 'cmd.ack') {
    if (!!m.clipped !== l.clipped) setLink({ clipped: !!m.clipped });
  } else if (m.t === 'state') {
    simPing();
    const raw = m as unknown as PhoneState, st: PhoneState = raw.applied == null || Array.isArray(raw.applied) ? raw : ({ ...raw, applied: null } as unknown as PhoneState);   // 배열 아닌 applied = 보고 없음(그리기 · STOP 글의 applied.every 가 터지지 않게)
    const echo = st.echo, fresh = echo && echo.id !== lastEcho;   // 같은 echo 는 10 Hz 로 되풀이 — 새 짝일 때만 왕복 시간
    if (fresh) lastEcho = echo.id;
    if (l.st && (st.stop_gen !== l.st.stop_gen || st.latched !== l.st.latched)) axes = [0, 0];   // 잠김·해제·stop_gen 이 바뀌면 이전 입력을 버린다 — 화면은 새로 누른 입력만 다시 넣는다
    // 반납 답 전의 옛 state 로 lease 를 되살리지 않음
    setLink({ st, stAt: now(), stConn: gen, lease: l.busy === 'release' ? null : st.lease_id, ...(l.giving && st.lease_id !== l.lease && { giving: false }),   // 넘김 끝 = 보고의 lease 가 바뀜
      rtt: fresh ? Date.now() - echo.client_time_ms : l.rtt,
      run: st.run === undefined ? l.run : seeRun(st.run) });   // run 이 없는 옛 에이전트면 그대로
    const zero = !!st.applied?.length && st.applied.every((v) => v === 0);
    // 잠긴 채 출력이 다시 남 = 잠김 보고 · applied 가 길이 3 · 모두 유한 숫자 · 0 아닌 값 있음(빈 · 모자란 applied · 풀린 보고는 아님 · Codex 12f7fce9 P2)
    const outLatched = st.latched === true && Array.isArray(st.applied) && st.applied.length === 3 && st.applied.every((v) => typeof v === 'number' && Number.isFinite(v)) && st.applied.some((v) => v !== 0);
    // 확인한 STOP 뒤 한 연결에서 잠김 → 풀림을 봄(사람이 풂 · 어느 연결이든): 이 STOP 은 끝 · 옛 확인을 마지막 보고처럼 내지 않음.
    // 새 연결의 첫 보고가 풀림인 것만으로는 지우지 않는다(옛 소켓 잠금으로 STOP 을 지우지 않음 · stopNote)
    if (S.stop?.seen && st.latched === false && l.st?.latched === true) set({ stop: null });
    else if (S.stop?.seen && outLatched) set({ stop: { ...S.stop, seen: undefined, undone: { at: S.stop.seen.at, back: new Date().toTimeString().slice(0, 8) } } });   // 확인 뒤 출력이 다시 남: 옛 확인은 지금 것이 아님 · 「확인됐다가 뒤집힘」 이력으로
    if (S.stop && reportedIn(S) && st.latched && zero && !S.stop.seen) set({ stop: { ...S.stop, seen: { text: stopBase(S), at: new Date().toTimeString().slice(0, 8) } } });
    guardRun();
    // 같은 연결에서 이 STOP 뒤 세대(stop_gen > g0)의 잠금을 받은 뒤 latched=false 가 와야 STOP 안내를 지운다. 옛 세대·옛 연결의 보고로는 지우지 않는다
    const p = S.stop;
    if (p?.conn === gen && st.stop_gen > p.g0!) { if (st.latched && !p.latched) set({ stop: { ...p, latched: true } }); else if (st.latched === false && p.latched) set({ stop: null }); }
  } else if (m.t === 'run.update') {
    const { t: _, ...r } = m as unknown as RunSnapshot & { t: string };
    setLink({ run: seeRun(r), ...(RUN_END.includes(r.status) ? { arrived: '' } : {}) });
    guardRun();
  } else if (m.t === 'event' && (m.code === 'RUN_WAYPOINT_ARRIVED' || m.code === 'RUN_WAYPOINT_RECORDED')) {
    const d = m.data as { run_id?: string; idx?: number; mission_name?: string } | undefined;
    if (d && d.run_id === l.run?.run_id && typeof d.idx === 'number')
      setLink({ arrived: `지점 ${d.idx + 1} 도착 · ${d.mission_name ?? '임무'}${m.code === 'RUN_WAYPOINT_RECORDED' ? ' · 표시·기록만 했습니다(실제 작업 없음)' : ''}` });
  } else if (m.t === 'lease.requested') {
    setLink({ ask: { id: m.request_id as string, until: now() + 10_000 } });
  } else if (m.t === 'lease.result') {
    if (l.giving && m.result !== 'ACCEPTED') giveFailed();
    setLink({ ask: null, notice: RESULT[m.result as string] ?? '' });   // 넘김 무산(취소·시간 지남) = 내 조종권 그대로
  }
}
/** 영상(§13.8): 같은 포트 /phone/camera/ws, 첫 프레임 camera.hello. 끊겨도 조종·STOP 에는 영향 없음, 다시 열려면 새 연결 */
function openCamera(token: string | null) {
  // ponytail: 실기는 앱 중계가 한 번만 받아(조정 조건 ②) 옛 카메라 연결을 열지 않음 — 영상은 같은 연결의 media/1 이 오면
  if (!token || !S.robot || S.real) return setLink({ cam: 'off' });
  const url = phoneUrl(S.robot.agent_address, location, 'camera');
  if (!url) return setLink({ cam: 'lost' });
  const robot = S.robot.robot_id, c = new WebSocket(url);
  cam = c;
  c.onopen = () => c.send(JSON.stringify({ t: 'camera.hello', robot, token }));
  c.onmessage = (e: { data?: string }) => {
    if (cam !== c) return;
    try {
      const f = JSON.parse(String(e.data));
      if (f.t === 'camera.frame' && f.mime === 'image/jpeg' && typeof f.jpeg === 'string') setLink({ cam: 'frame', img: `data:image/jpeg;base64,${f.jpeg}` });
      else if (f.t === 'camera.status') setLink({ cam: 'none' });
    } catch { /* 깨진 프레임은 버린다 */ }
  };
  c.onclose = () => { if (cam === c) { cam = null; setLink({ cam: 'lost' }); } };
}
const message = (e: unknown) => (e instanceof ApiFail ? e.message : '요청을 처리하지 못했습니다.');
const notCreated = (e: ApiFail) => e.status === 503 && e.code === 'SIM_UNAVAILABLE'
  && e.detail?.reason === 'resources_low' && e.detail.start_not_created === true;
/** 목록 받기 실패 한 줄. «서버 연결을 확인» 은 서버에 닿지 못했을 때만(fetch TypeError · api 가 status 0 으로 바꾼 것).
 *  닿았는데 거절 · 오류면 코드 + 까닭 한 줄(401 로그인 · 403 권한 · 5xx 서버 오류). 서버 본문은 붙이지 않는다 */
function listFail(what: string, e: unknown) {
  const status = e instanceof ApiFail ? e.status : 0;
  if (e instanceof TypeError || status === 0) return `${what}을 받지 못했습니다 · 서버 연결을 확인한 뒤 다시 여세요.`;
  const why = status === 401 ? '로그인이 끝났습니다. 다시 로그인하세요.' : status === 403 ? '이 목록을 볼 권한이 없습니다.'
    : status >= 500 ? '서버 오류입니다. 잠시 뒤 다시 여세요.' : '요청을 처리하지 못했습니다. 다시 여세요.';
  return `${what}을 받지 못했습니다 (${status}) · ${why}`;
}
/** 서버가 증명한 시작 전 거부만 다시 띄우기 안내를 준다. */
function simulationMessage(e: unknown): string | undefined {
  if (!(e instanceof ApiFail)) return;
  if (e.code === 'SIM_DISABLED') return '시뮬 관리자 연결 설정이 없습니다. 관리자에게 설정을 요청하세요.';
  if (e.code === 'SIM_RECOVERY_UNPROVEN') return '남은 시뮬이 없는지 확인하지 못해 자리를 보존했습니다. 관리자를 다시 켠 뒤 정리하세요. 이전 관리자 기록이 없으면 관리자에게 문의하세요.';
  const reason = e.detail?.reason as SimFailureDetail['reason'] | undefined;
  if (reason === 'resources_low') return notCreated(e)
    ? 'PC 자원이 부족해 시뮬을 띄우지 않았습니다(메모리·부하). 잠시 뒤 다시 띄우세요.'
    : 'PC 자원이 부족합니다(메모리·부하). 시뮬이 떴는지 다시 확인하거나 정리하세요.';
  if (reason === 'manager_unreachable') return '시뮬 관리자가 꺼져 있습니다. 관리자를 다시 켠 뒤 정리하세요.';
  if (reason === 'slot_busy') return e.message;
}

/** 시뮬 = 실기(lead 09:01): 웹은 시뮬 에이전트에 직결하지 않는다(출입증 · 에이전트 WS 없음 · MuJoCo 에이전트는 폰 수신이 없어 늘 1006).
 *  띄우기 · 다시 들어가기는 그 로봇을 서버 경유 조종 화면으로 넘긴다. 조종권 · STOP · 입력은 실기와 같은 rt(서버 중계). 이 슬롯 직결 상태는 비운다 */
function toServer(r: SimRobot): Promise<void> | undefined {
  if (direct) { set({ robot: r, stop: null }); return sim.connect(); }   // 시험만(아래 sim.directLink)
  // 로봇 목록에 들어 서버 STOP 후보가 될 때까지 robot 은 남겨 sim.live() 가 그 슬롯을 가리킨다: 그 사이 STOP = 옛 길(연결 전이라 그 슬롯 정리 · DELETE) (Codex c5c42222 P1)
  sim.close(); set({ step: 'handoff', robot: r, link: null, stop: null, drive: r.robot_id }); return undefined;
}
/** 시뮬 직결(옛 길) 시험 전용 스위치: 직결 기계(STOP 잠금 · 세대 · 숨김 · 영상)는 실기 직결(sim.real → connect)이 그대로 쓰므로 그 시험이 시뮬로 이 길을 연다.
 *  시험 이음매(test seam): 화면 코드는 부르지 않는다(App · screens · drive 등에서 0 곳, simrelay.test 가 찾아 본다). 부르면 시뮬 직결이 되살아난다 */
let direct = false;

export const sim = {
  get: () => S,
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
  /** 조종 화면 조이스틱 값. 손을 떼면 [0,0] */
  /** keyF = 전후 축이 키에서 왔음(데드존 없이 · P2-4) */
  axes(v: Axes, keyF = false) { axes = v; axesKeyF = keyF; },
  /** PC «시뮬» 탭이 열고 닫을 때 — 다음 출입증 요청부터 surface 를 싣는다 */
  pc(on: boolean) { surface = on ? 'pc' : undefined; },
  /** 월드·내 시뮬 로봇 목록. 내 로봇 목록을 이번에 받았으면 true */
  async load() {
    const g = gen, e0 = epoch;
    const [c, r] = await Promise.allSettled([api.simWorlds(), api.simRobots()]);
    if (g !== gen || e0 !== epoch) return false;
    const completed = r.status === 'fulfilled' && S.robot && r.value.expired?.some((x) =>
      x.robot_id === S.robot!.robot_id && x.generation === S.robot!.generation && x.owner_id === S.robot!.owner_id);
    if (completed && (S.step === 'drive' || S.step === 'linking' || S.step === 'checking' || S.step === 'handoff')) {   // 넘기는 사이 끝남도(목록에 안 든 채 · Codex 788d28ed P2)
      sim.close();
      set({ ...blank(), catalog: c.status === 'fulfilled' ? c.value : S.catalog, worldsOk: c.status === 'fulfilled',
        mine: r.status === 'fulfilled' ? r.value.items : [], listed: true,
        err: '시간이 다 되어 시뮬을 끝냈습니다 · 다시 띄우기' });
      return true;
    }
    const managerError = r.status === 'fulfilled' ? r.value.manager_error ?? null : 'SIM_UNAVAILABLE';
    const e = c.status === 'rejected' ? simulationMessage(c.reason) ?? listFail('시뮬 월드 목록', c.reason)
      : r.status === 'rejected' ? simulationMessage(r.reason) ?? listFail('내 시뮬 로봇 목록', r.reason)
      : managerError === 'SIM_DISABLED' ? '시뮬 관리자 연결 설정이 없습니다. 관리자에게 설정을 요청하세요.'
      : managerError ? '시뮬 관리자에 연결하지 못했습니다. 관리자가 켜져 있는지와 연결을 확인한 뒤 정리하세요.' : '';
    // 목록 오류만 지운다 — 띄우기 거부·정리 확인 실패 문구는 남김
    set({ catalog: c.status === 'fulfilled' ? c.value : S.catalog, worldsOk: c.status === 'fulfilled', mine: r.status === 'fulfilled' ? r.value.items : S.mine, listed: r.status === 'fulfilled' || S.listed,
      cleanup: r.status === 'fulfilled' ? r.value.cleanup ?? [] : S.cleanup, managerError,
      err: e || (S.err === loadErr ? '' : S.err) });
    const current = S.robot;
    const latest = current && S.mine.find((x) => x.robot_id === current.robot_id
      && x.generation === current.generation && x.owner_id === current.owner_id);
    if (r.status === 'fulfilled' && latest && current) set({ robot: { ...current, state: latest.state,
      expires_at: latest.expires_at, remaining_s: latest.remaining_s }, runtimeUntil: runtimeUntil(latest) });
    if (current && S.runtimeUntil !== null && S.runtimeUntil <= now()
      && (S.step === 'drive' || S.step === 'linking') && S.mine.some((x) => x.robot_id === current.robot_id
        && x.generation === current.generation && x.owner_id === current.owner_id && x.state === 'ERROR')) {
      sim.close();
      set({ step: 'checking', err: '시간이 다 되었지만 정리를 확인하지 못했습니다. 다시 끝내기를 누르세요.' });
    }
    loadErr = e;
    return r.status === 'fulfilled' && !managerError;
  },
  /** 띄우기: 남이 쓰는 것으로 확인한 슬롯을 뺀 첫 슬롯 1개만(자동으로 다음 슬롯을 시도하지 않음). 요청 슬롯은 답 전에 robot 에 둔다(STOP·정리 대상).
   *  201 = ACTIVE → 바로 연결. §13.9 확실한 거부 목록 = 고르기로. SIM_SLOT_BUSY = «확인 중» + 목록으로 내 것인지(recheck).
   *  그 밖(답 없음·5xx·목록 밖 4xx) = 불확실(서버 STARTING 일 수 있음 — «확인 중», 정리는 DELETE).
   *  답 전에 화면 세션이 끝났으면(clear) 연결하지 않고, 같은 로그인 세션이면 생긴(또는 불확실한) 로봇만 DELETE 로 정리한다 */
  async start(world: string, user = me, spawn_floor_id?: SimProvision['spawn_floor_id']) {
    const slots = S.catalog?.slots ?? [], slot = slots.find((x) => !S.taken.includes(x)) ?? slots[0];
    if (!slot) return set({ err: '띄울 수 있는 시뮬 슬롯이 없습니다.' });
    me = user; cancel = false;
    const e0 = epoch, mark = authMark(), placeholder = { robot_id: slot, world_id: world } as SimRobot;
    set({ step: 'starting', robot: placeholder, since: now(), err: '', stop: null, slotBusy: false });
    let r: SimRobot | null = null, fail: unknown = null;
    try { r = await api.simStart({ world_id: world, robot_id: slot, ...(spawn_floor_id && { spawn_floor_id }) }); } catch (e) { fail = e; }
    const f = fail instanceof ApiFail ? fail : null, sure = !!f && (REJECTED.has(`${f.status} ${f.code}`) || notCreated(f)), busy = f?.status === 409 && f.code === 'SIM_SLOT_BUSY';
    if (e0 !== epoch) {   // 세션이 끝난 뒤 온 답 — 연결하지 않음. 남의 것일 수 있는 SLOT_BUSY·다른 로그인 세션이면 손대지 않음
      if (!sure && !busy && mark === authMark()) api.simEnd(slot).catch(() => {});
      return;
    }
    if (sure) { set({ step: 'pick', robot: null, stop: null, err: simulationMessage(f) ?? `시뮬 로봇을 띄우지 못했습니다. ${f!.message}` }); sim.load(); return; }
    if (busy) { set({ step: 'unsure', slotBusy: true, busyWhy: f!.message, err: `${f!.message} 내 시뮬 로봇인지 목록으로 확인합니다.` }); return sim.recheck(); }
    if (r) set({ robot: r, runtimeUntil: runtimeUntil(r) });
    if (cancel) return sim.end();   // 띄우는 중 STOP — 생겼거나 불확실한 그 슬롯을 DELETE 1회
    if (!r) { set({ step: 'unsure', err: simulationMessage(fail) ?? `시뮬 로봇이 떴는지 확인하지 못했습니다. ${message(fail)}` }); sim.load(); return; }
    toServer(r); sim.load();
  },
  /** «확인 중» 다시 확인. SLOT_BUSY 면 목록으로 내 것인지 정한다: 내 것 = 고르기(위 목록에서 연결·끝내기, STOP 뒤면 바로 정리),
   *  아니면 «사용 중»으로 표시하고 사람이 다시 고른다. 목록을 못 받으면 «확인 중» 그대로 */
  async recheck() {
    const slot = S.robot?.robot_id, ok = await sim.load();
    if (!ok || S.step !== 'unsure' || !S.slotBusy || S.robot?.robot_id !== slot || !slot) return;
    const it = S.mine.find((x) => x.robot_id === slot && (!me || x.owner_id === me));
    const cleanup = S.cleanup.find((x) => x.robot_id === slot && (!me || x.owner_id === me));
    if (it && cancel) return sim.end(it);
    if (cleanup && cancel) return sim.cleanupSlot(cleanup);
    if (cleanup) { set({ step: 'pick', robot: null, slotBusy: false, stop: null, err: '이전 시뮬이 정리되지 않았습니다 · 아래 정리를 누르세요.' }); return; }
    const taken = [...S.taken, slot], more = S.catalog?.slots.some((x) => !taken.includes(x));
    set(it ? { step: 'pick', robot: null, slotBusy: false, stop: null, err: '이 슬롯은 이미 내 시뮬 로봇입니다. 위에서 연결하거나 끝내세요.' }
      : { step: 'pick', robot: null, slotBusy: false, stop: null, taken, err: `${S.busyWhy} ${more ? '띄우기를 다시 누르면 다른 슬롯을 시도합니다.' : '사용이 끝난 뒤 다시 누르세요.'}` });
  },
  /** 이미 떠 있는 내 시뮬 로봇에 다시 붙기 */
  /** 내 이름(PhoneHello.display_name, 계약 1~64 자). 비면 hello 에 넣지 않는다 */
  as(name: string) { myName = Array.from(name.trim()).slice(0, 64).join(''); },
  attach(r: SimRobot) { set({ err: '', runtimeUntil: runtimeUntil(r) }); return toServer(r); },
  /** 시험 전용 · 위 direct 참고 */
  directLink(on: boolean) { direct = on; },
  /** App 이 조종 화면으로 옮김(drive 비움) */
  opened() { if (S.drive || S.step === 'handoff') set({ drive: null, ...(S.step === 'handoff' && { step: 'pick' as const, robot: null }) }); },
  /** 넘기기 다시 시도(로봇 목록 다시 받기) */
  retryOpen() { if (S.drive) set({ driveTry: S.driveTry + 1 }); },
  /** 실기 연결(주변 찾기 «연결»): 앱 중계를 열고, 포트가 오면 출입증 → 직접 hello(connect). 1폰 1대 — 다른 로봇이 걸려 있으면 하지 않는다 */
  real(t: Real, robotId: string) {
    if (sim.live()) return;
    sim.close();
    set({ ...blank(), catalog: S.catalog, mine: S.mine, cleanup: S.cleanup, listed: S.listed, taken: S.taken, real: t, robot: { robot_id: robotId } as SimRobot, step: 'linking', link: fresh() });
    arm(t);
  },
  /** 관리자가 연결 주소를 확인하지 못한 DB 슬롯에는 DELETE만 제공한다. */
  cleanupSlot(r: SimCleanupSlot) { return sim.end({ robot_id: r.robot_id } as SimRobot); },
  /** 새 출입증 → 에이전트에 직접 hello. 출입증은 hello 에만 싣고 버린다 */
  async connect() {
    const r = S.robot; if (!r || now() < S.retryAt) return;
    sim.close();
    const g = gen, url = S.real ? relayUrl() : phoneUrl(r.agent_address, location);
    nonce = '';   // 실기 중계 포트·nonce 는 한 번만
    set({ step: S.step === 'drive' ? 'drive' : 'linking', link: fresh() });
    if (S.real && !url) return arm(S.real);   // 중계가 아직(또는 Wi-Fi 문제로 못 염) — 다시 열고 포트가 오면 onRelay 가 잇는다
    if (!url) return setLink({ at: 'closed', why: '로봇 연결 주소가 올바르지 않습니다.' });
    // 조직 조작값은 연결의 선행 조건이 아니다 — 받기 전·못 받으면 에이전트 limits·기본값(앞 로그인 값도 비움), 받으면 같은 연결 세대일 때만 적용
    simTune(null);
    api.settings().then((o) => { if (g === gen) simTune(o); }, () => {});
    let pass;
    try { pass = await api.phonePass(r.robot_id, { device: deviceId(), purpose: 'control', ...(surface && { surface }) }); } catch (e) {
      if (g !== gen) return;
      const ra = e instanceof ApiFail && e.status === 429 ? Number(e.detail?.retry_after) : 0;   // 429 는 retry_after(초)보다 일찍 다시 받지 않음(§13.7 D13)
      if (ra > 0) S.retryAt = now() + ra * 1000;
      // 403 WEB_SIM_ONLY = 서버가 이 로봇에 웹 시뮬 출입증을 주지 않음(simulation 꺼짐). 서버 문구 그대로, 화면은 «다시 연결»을 내지 않는다(code 403)
      if (e instanceof ApiFail && e.status === 403 && e.code === 'WEB_SIM_ONLY') return setLink({ at: 'closed', code: 403, why: e.message });
      const plain = S.real && e instanceof ApiFail ? ra > 0 ? `요청이 많습니다. ${Math.ceil(ra)}초 뒤 다시 연결하세요.` : REAL_PASS[e.code] : undefined;
      setLink({ at: 'closed', why: plain ?? `출입증을 받지 못했습니다. ${message(e)}` });
      return;
    }
    if (g !== gen) return;
    setLink({ exp: pass.exp });
    const w = new WebSocket(url), ticket = pass.token;
    ws = w; seq = 0; tick = 0; lastSimPing = -Infinity; lastCmd = Infinity;
    w.onopen = () => {
      if (ws !== w) return;
      w.send(JSON.stringify({ t: 'hello', id: `p${++ids}`, robot: r.robot_id, proto: 'fh-phone/1', device: deviceId(), ticket, ...(myName && { display_name: myName }) }));
      timer = window.setInterval(beat, CMD_MS);
      document.addEventListener('visibilitychange', onHide);
    };
    w.onmessage = (e: { data?: string }) => { if (ws === w) onMsg(String(e.data)); };
    w.onclose = (e: { code?: number }) => { if (ws === w) drop(e.code ?? 1006); };
  },
  /** 연결만 닫음(로봇은 입력이 끊겨 스스로 0) */
  close() { gen++; if (ws || cam || timer) drop(1000); },
  take() { const id = send({ t: 'lease.take' }); if (id) { takeId = id; setLink({ busy: 'take', giving: false, notice: '', held: null }); } },
  /** 명시 해제(현재 stop_gen). 성공 답은 해제 확인이 아니다 — state.latched=false 를 본다 */
  unlock() { const l = S.link; if (l?.lease && l.st && send({ t: 'unlock', lease_id: l.lease, stop_gen: l.st.stop_gen })) setLink({ busy: 'unlock', notice: '' }); },
  /** 0 + 반납(보기는 남음). 보내면서 lease 를 먼저 비운다(옛 lease 로 cmd 를 더 보내지 않음). 답을 기다릴 수 있게 Promise */
  /** 조종 화면을 떠남(그 화면을 못 불러왔을 때 App Guard 의 나가기 · Codex 재검토): 0 → 조종권 반납(답 2 s 까지) → 확인된 반납만 연결을 닫고
   *  로봇 연결 화면으로(reset). 못 하면 false(남음 · 입력 0). 끊긴 연결 = 로봇이 이미 0 · 잠금 · 조종권 비움(RealDrive 나가기와 같은 판정) */
  async leave() {
    axes = [0, 0];
    // 「조종 시작」 답을 기다리는 중이면 그 답까지(2 s) 기다린다: 늦게 온 취득이 조종권을 남기지 않게(SimDrive 나가기와 같은 길 · Codex 재검토)
    if (S.link?.busy === 'take') await new Promise<void>((f) => {
      const t = setTimeout(() => { off(); f(); }, 2000), off = sim.subscribe(() => { if (S.link?.busy !== 'take') { clearTimeout(t); off(); f(); } });
    });
    const k = S.link;
    // 조종권 없음 = 반납할 것 없음. 서버가 아직 내 것이라 알리거나 반납 · 취득 답을 기다리는 중이면 확인 못 함 → 연결을 남김. 끊긴 연결은 로봇이 이미 0 · 잠금
    const ok = k?.lease ? await Promise.race([sim.release(), new Promise<boolean>((f) => setTimeout(() => f(false), 2000))])
      : k?.at === 'closed' || !k?.st?.lease_id && k?.busy !== 'release' && k?.busy !== 'take';
    if (ok) sim.reset();
    return ok;
  },
  release() {
    axes = [0, 0];
    return new Promise<boolean>((done) => { if (!S.link?.lease || !send({ t: 'lease.release' }, done)) done(false); else setLink({ busy: 'release', giving: false, lease: null }); });
  },
  /** 시나리오 실행 시작(05 §13.10.2): 조종권·잠금 해제·중립 뒤. 지점은 참조만(고정 판·층·지도 판) — 에이전트가 서버에서 그 판을 받는다.
   *  성공 답의 이어서 비밀값은 이 화면 메모리에만 둔다 */
  runStart(sc: Scenario, floor: SimWorldFloor) {
    const l = S.link; if (!l?.lease) return;
    axes = [0, 0];
    const run_id = crypto.randomUUID();
    setLink({ busy: 'run', notice: '', arrived: '' });   // 답보다 먼저(답이 busy 를 비운다)
    if (!send({ t: 'run.start', lease_id: l.lease, run_id, screen_id: screenId(), scenario_id: sc.id, scenario_version: sc.version,
      floor_id: floor.floor_id, map_version_id: floor.map_version_id }, (ok, r) => {
      if (ok && r?.detail?.run_id === run_id && r.detail.resume_token) own = { run_id, token: r.detail.resume_token };
      if (!ok && r?.error?.code === 'NAV_UNAVAILABLE') setLink({ navOff: true });
    })) setLink({ busy: '' });
  },
  /** 일시정지·이어서 = 이 화면이 건 실행만(조종권·화면 id, 이어서는 비밀값 — 답의 새 비밀값으로 바꾼다).
   *  취소 = 화면 id·비밀값 없이(일시정지 중 담당자·총괄 권한은 에이전트가 출입증으로 판정) */
  runControl(op: 'pause' | 'resume' | 'abort') {
    const l = S.link, r = l?.run, mine = !!r && own?.run_id === r.run_id;
    if (!r || (op !== 'abort' && (!mine || !l.lease))) return;
    if (op === 'resume') axes = [0, 0];
    const body = op === 'abort' ? {} : { lease_id: l.lease, screen_id: screenId(), ...(op === 'resume' && { resume_token: own!.token }) };
    setLink({ busy: 'run', notice: '' });
    if (!send({ t: 'run.control', run_id: r.run_id, op, ...body }, (ok, x) => {
      if (ok && op === 'resume' && x?.detail?.resume_token && own?.run_id === r.run_id) own = { run_id: r.run_id, token: x.detail.resume_token };
      // 앱 오류 뒤 지킴의 일시정지를 에이전트가 거절(이 연결 · 조종권이 아님) → 되풀이하지 않고 한 줄(app-lx · scenario_run 306-311)
      if (!ok && op === 'pause' && crashGuard && GUARD_STOP.has(x?.error?.code ?? '')) disarm();
      if (!ok && op === 'abort' && x?.error?.code === 'FORBIDDEN') setLink({ notice: '이 실행을 취소할 권한이 없습니다. 일시정지 중일 때 로봇 담당자·총괄만 취소할 수 있습니다.' });
    })) setLink({ busy: '' });
  },
  /** 이 화면이 건 실행인가(이어서 비밀값을 가짐) */
  runMine: (r: RunSnapshot | null | undefined) => !!r && own?.run_id === r.run_id,
  /** 자동 취소까지 남은 초(어림 — 이 화면이 일시정지를 본 때부터. 계약에 마감 필드 없음) */
  pauseLeft: (r: RunSnapshot) => (pausedAt?.run_id === r.run_id ? Math.max(0, Math.ceil(PAUSE_S - (now() - pausedAt.at) / 1000)) : null),
  /** 끝난 실행 안내 내리기 */
  dismiss(id: string) { dismissed = id; emit(); },
  dismissed: (id: string) => dismissed === id,
  /** 받아들이면 누른 순간 입력 0 + 세대 +1, 상태 보고 전까지 넘기는 중(beat 가 0) — 서버 경유 rt.respond 와 같게(RV-430 ②) */
  respond(accept: boolean) {
    const a = S.link?.ask; if (!a || !send({ t: 'lease.respond', request_id: a.id, accept }, (ok) => { if (!ok && accept && S.link?.giving) giveFailed(); })) return;
    if (accept) { axes = [0, 0]; bumpInputs(); }
    setLink({ ask: null, ...(accept && { giving: true }) });
  },
  /** 지금 STOP 이 갈 시뮬 로봇 — 고르기 밖 모든 단계(띄우는 중·확인 중 포함). 있으면 머리줄 STOP 은 다른 로봇(rt)으로 가지 않는다 */
  live: () => (S.robot && S.step !== 'pick' ? S.robot : null),
  /** STOP: 직결(hello 끝남)이면 에이전트에 직접(보기 연결도 됨). 연결 전·끊김·확인 중이면 로봇에 보낼 길이 없다 —
   *  서버 STOP 대체 경로는 쓰지 않고(ADR-002 §5) 그 슬롯을 정리: 띄우는 중이면 POST 답이 오는 즉시, 그 밖은 지금 DELETE 1회(끝내는 중이면 이미 보냄) */
  stop() {
    if (!sim.live()) return;
    axes = [0, 0];
    if (S.link?.welcome && send({ t: 'stop' })) return set({ stop: { at: now(), via: 'agent', g0: S.link.st?.stop_gen ?? -1, conn: gen } });
    if (S.real) return set({ stop: { at: now(), via: 'none' } });   // 실기는 정리할 슬롯이 없다 — 보낼 길이 없다고만 알린다
    set({ stop: { at: now(), via: 'cleanup' } });
    if (S.step === 'starting') cancel = true;
    else if (S.slotBusy) { cancel = true; sim.recheck(); }   // 남의 로봇일 수 있어 내 것으로 확인된 뒤에만 정리
    else if (S.step !== 'ending') sim.end();
  },
  /** 끝내기: 0·반납(답 2 s 까지) → 연결 닫기 → DELETE → 204 면 IDLE. 실패·불확실은 «확인 중» + 목록 다시 */
  async end(r = S.robot) {
    if (!r || S.step === 'ending') return;
    const e0 = epoch;
    cancel = false;
    set({ step: 'ending', robot: r, err: '', slotBusy: false, drive: null });   // 끝내면 조종 화면으로 넘기기도 거둠
    if (S.link?.lease) await Promise.race([sim.release(), new Promise((f) => setTimeout(f, 2000))]);
    if (e0 !== epoch) return;
    if (S.real) return sim.reset();   // 실기 = 연결·중계만 닫음(로봇은 입력이 끊겨 스스로 0, 조종권은 에이전트가 비움) — 서버 DELETE 없음
    sim.close();
    try {
      await api.simEnd(r.robot_id);
      if (e0 !== epoch) return;
      set({ ...blank(), catalog: S.catalog, err: '' });
      await sim.load();
      set({ err: S.mine.some((x) => x.robot_id === r.robot_id) ? '정리 요청은 끝났지만 목록에 아직 보입니다. 잠시 뒤 다시 확인하세요.' : '시뮬 로봇을 정리했습니다.' });
    } catch (e) {
      if (e0 !== epoch) return;
      set({ step: 'checking', err: simulationMessage(e) ?? `정리를 확인하지 못했습니다. ${message(e)}` });
      sim.load();
    }
  },
  /** 처음(고르기)으로 — 연결은 닫는다. 이전 목록 확인은 거둔다(listed=false): 정리가 불확실했던 슬롯이 없다고 새 목록이 확인하기 전엔 폰 홈 STOP 을 숨기지 않게 */
  reset() { sim.close(); cancel = false; arm(null); set({ ...blank(), catalog: S.catalog, mine: S.mine, cleanup: S.cleanup, taken: S.taken }); sim.load(); },
  /** 화면 세션 끝(로그아웃·화면 내림)·시험: 연결을 닫고 비운다. 진행 중인 띄우기·끝내기의 늦은 답은 이 상태를 건드리지 않는다 */
  clear() { epoch++; crashGuard = false; guardAt = -Infinity; guardLease = null; guardNote = ''; sim.close(); arm(null); backoff = 0; cancel = false; screen = ''; own = pausedAt = null; dismissed = ''; S = blank(); emit(); },
};
export const useSim = () => useSyncExternalStore(sim.subscribe, sim.get);

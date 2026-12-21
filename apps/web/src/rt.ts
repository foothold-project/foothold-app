// 실시간 연결 하나(05 API §9, apps/server/README «실시간 연결»). 화면 ↔ 서버 WS /api/v1/ws — 쿠키 fh_s + Origin, 메시지마다 proto.
// 조종권·넘김·정지 확인 판정은 서버 중재기가 한다. 여기는 서버가 준 lease·state 를 그대로 들고,
// 화면 쪽 안전 규칙(넘김 중·잠금 중 0, 새 조종권은 새 중립부터, 숨기거나 떠나면 반납)만 더한다. 시각 판정은 단조 시계.
import { phoneNotify } from './phonenotify';
import { noteLink } from './linklog';
import { useSyncExternalStore } from 'react';
import type { ErrorBody, RobotSummary, RouteRecoveryRequest, RunSnapshot, ScreenRunStart, ScreenLeaseRequested, ScreenLeaseResult, ScreenLeaseUpdate, ScreenPosture, ScreenAction, ScreenGait, ScreenReply, ScreenState, ScreenSubscriptionRevoked, ScreenVoiceCommand, VoiceResult } from '../../contracts/ts';
import { api, ApiFail, demoFeature, expireAuth, onRestOk } from './api';
import { type Holder, type Robot, type Status, type Tone } from './fake';
import { iGa } from './josa';
import { holdReload } from './chunkreload';
import { openSock, type RtSock } from './rtsock';
import { handleVoiceReply } from './voice-reply';
import { CmdPump } from './cmdpump';
import { LATCH_LINE, gateStopText } from './stopcopy';
import type { CmdSource } from './padkeys';


/** 요청 응답(조직 기본값)·재요청 제한·무수신 끊김·연결 확인·입력 주기 */
export const REQUEST_S = 10, COOLDOWN_S = 30, SILENT_MS = 3000, PING_MS = 1000, CMD_MS = 50;
/** 수락 전 시한(12-07 00:50): 부하 걸린 서버의 늦은 수락을 기다린다. 게이트웨이 업그레이드 시한과 같은 10 s. 열린 뒤 조용함은 SILENT_MS 그대로 */
export const ACCEPT_MS = 10000, ACCEPT_MAX_MS = 30000;
/** 수락 전 시간 초과가 이어진 횟수(12-07 01:48 Codex: 매번 12 s 늦게 받는 서버에 10 s 로는 끝없이 끊김) → 시한 10 · 20 · 30 s. 수락되면 0 */
let acceptMiss = 0;
const acceptMs = () => Math.min(ACCEPT_MAX_MS, ACCEPT_MS * (acceptMiss + 1));
/** STOP 응답 시한: WS 답이 이만큼 없으면 HTTP 대체 경로(서버는 받는 즉시 답한다), HTTP 도 이만큼 없으면 접수 확인 못함. 재시도 간격 초기화 = 3 s 유지(§9.4) */
export const STOP_WS_MS = 2000, STOP_HTTP_MS = 5000, STEADY_MS = 3000;
/** 「보내는 중」 이 WS + HTTP 시한을 넘어 이만큼 더 남으면 접수 확인 못 함으로 내림(img4) */
export const STOP_STUCK_MS = 1500;
/** 반납: 이 안에 서버 답이 없으면 «확인 못함»(늦은 성공은 그래도 받는다) */
export const RELEASE_MS = 3000;
/** 요청 창 수락 · 거절 답 기다림 한도(요청 창 남은 시간이 더 짧으면 그쪽 · 조정 22:33) */
export const ANSWER_MS = 10_000;
/** 조종권을 받은 안내(조종권과 함께 끝남 · 실패 글은 남김 · 명세 02 지금 상태 대 마지막 상태) */
export const GRANT_TEXT = '조종권을 받았습니다. 잠금 해제 후 조종하세요.';
const LATE_GRANT = '취소하기 전에 조종권을 받았습니다. 조종하지 않으려면 조종 끝내기를 누르세요.';
const granted = (n?: string) => n === GRANT_TEXT || n === LATE_GRANT;
export const FAIL_TEXT = '로봇 정지 확인 실패. 조종권은 비어 있고 로봇은 정지 요청 상태입니다. 현장을 확인한 뒤 다시 조종 시작하세요.';
export const FREE_TEXT = '조종권이 비었습니다. 조종 시작으로 받을 수 있습니다.';
const LINK_LOST = '서버 연결이 끊겼습니다.';

/** idle = 연결 안 함, connecting = 첫 연결 중, lost = 끊김(다시 연결 중), denied = 서버가 거부(다시 연결 안 함) */
export type Link = { at: 'idle' | 'connecting' | 'open' | 'lost' | 'denied'; why?: string; /** 섬 줄 끝 짧은 까닭(거부 · W128) */ short?: string; retryAt?: number; latencyMs?: number; latencyAt?: number };
/** sending → sent(서버 접수) | fallback(HTTP 대체 경로 접수) | unsure(보냈지만 접수 답을 못 받음) | failed(보내지 못함). 로봇이 멈췄는지는 state 로만 본다 */
export type Stop = { phase: 'sending' | 'sent' | 'fallback' | 'unsure' | 'failed'; at: number; n: number; why?: string; /** 실패 · 불확실의 서버 오류 코드(글만 고를 때 · 판정은 phase) */ code?: string; g0: number; conn: number; rev: number; latched?: true; delivered?: false; /** 처음 잠김을 받은 세대(이 STOP 이 건 잠금의 stop_gen · 모두 재개는 이 세대만 풂) */ gen?: number };   // at = 이 단계가 된 때, g0·conn·rev = STOP 때 stop_gen·소켓·lease 차례, latched = 그 뒤 새 세대 잠금을 이 소켓에서 받음
/** 서버가 이 화면의 구독을 거둠(담당 바뀜·로봇 지움, apps/server README). n = 몇 번째인지(화면이 한 번씩 처리) */
/** 임무 실행 명령 하나(05 §6.5 · ScreenRunStart · ScreenRunControl). sending = 서버 답 전, sent = 서버가 로봇에 넘김, done = 로봇이 SUCCEEDED(화면 반영은 state.run 으로 따로 봄),
 *  rejected = 서버 · 로봇 거절(code). id = request_id(state.run_result 와 맞춤) */
export type RunReq = { op: 'start' | 'pause' | 'resume' | 'abort' | 'return'; id: string; run_id: string; phase: 'sending' | 'sent' | 'done' | 'rejected'; code?: string; at?: number; stopN?: number | null; held?: boolean; dup?: DupInspect; ref?: RunRef };   // held = RUN 이 쥔 임무를 조종권 없이 멈춤(pauseRun · 로봇 run_result 없음 → state.run PAUSED 가 끝)   // at = 거절을 담은 차례(failStamp) · stopN = 보낼 때의 STOP 차례(그 뒤 새 STOP 이면 STOP 줄이 이김)
// start_from_beginning = 처음부터 실행(넘기기 대기 만료 뒤 · cf76d580e)
export type RunStartRef = Pick<ScreenRunStart, 'assignment_id' | 'scenario_id' | 'scenario_version'
  | 'floor_id' | 'map_version_id' | 'start_from_beginning'>;
type RunRef = { run_id: string } & Partial<RunStartRef>;
/** 중복 점검 거절(u9_8 · 서버 RUN_DUPLICATE_INSPECTION 409 detail). 화면이 사람에게 묻고 「그래도 시작」 이면 같은 run.start 에 confirm_duplicate 를 한 번 */
export type DupInspect = { last_run_id?: string; last_ended_at: string; allowed_at: string; retry_after_s?: number; dup_inspect_min: number };
const dupOf = (d: unknown): DupInspect | undefined => {
  const x = d as Partial<DupInspect> | null | undefined;
  return x && typeof x.last_ended_at === 'string' && typeof x.allowed_at === 'string' && typeof x.dup_inspect_min === 'number' ? x as DupInspect : undefined;
};
export type Revoked = { robot: string; reason: ScreenSubscriptionRevoked['reason']; n: number };
/** STOP 을 보낸 뒤 이 STOP 의 새 세대 보고(stop_gen > g0) 전(RV-426 ②) · 거절된 STOP · 그 뒤 새 조종권은 제외. 이 동안 이동 0 · 동작 없음 */
/** 전달 실패(delivered=false) STOP 은 로봇에 닿지 않아 새 세대 보고가 오지 않는다 · 기다리지 않음(로봇 보고 latched 를 따름 · Codex 12/03 r2 P2: 같은 세대 unlock 뒤 동작이 막히던 것) */
export const stopPending = (l: Pick<Live, 'stop' | 'rev' | 'state'>) => { const s = l.stop; return !!s && s.phase !== 'failed' && s.delivered !== false && s.rev === l.rev && (l.state?.stop_gen ?? -1) <= s.g0; };
export const STOP_PENDING_ACT = '정지 확인을 기다리는 중입니다. 확인된 뒤 조종 시작으로 이어 가세요.';
/** 넘겨주기 받을 사람(이 로봇을 지금 보는 다른 사람 · client web = PC · app = 폰) */
export type GivePerson = { id: string; display_name: string; role: string; client_kind: string };
/** 넘겨주기 창은 7 초(서버 GIVE_TIMEOUT_S) */
export const GIVE_MS = 7_000;
export const GIVE_TEXT = {
  DECLINED: (n: string) => `${n} 님이 받지 않았습니다. 계속 조종합니다.`,
  TIMEOUT: (n: string) => `7 초 안에 ${n} 님이 받지 않았습니다. 계속 조종합니다.`,
  CANCELED: '넘겨주기가 취소되었습니다.',
  ACCEPTED: (n: string) => `${n} 님에게 조종권을 넘겼습니다.`,
  TOOK: '조종권을 받았습니다. 잠겨 있으면 조종 시작을 누르세요.',
} as const;
export type Live = {
  state: ScreenState | null;
  stateAt: number;
  holder: Holder | null;
  lease: string | null;                  // 내 연결의 lease_id(서버는 조종권자 연결에만 준다)
  rev: number;                           // 내 lease 가 바뀐 횟수 — 바뀌면 이전 입력은 버리고 새 중립부터
  neutral: boolean;
  zeroed?: boolean;                      // 이 중립 뒤 0 명령을 실제로 보냄(재개는 이 뒤 · Codex 44df44ae P2). neutral 이 false 가 되면 함께 false
  busy: 'take' | 'give' | null;          // 넘김 중: take = 정지 확인 뒤 받는 중, give = 넘기는 중
  failed: boolean;                       // 마지막 넘김이 정지 확인 실패로 끝남(조종권 빔)
  fail?: { text: string; seq: number } | null;   // 마지막 조종권 실패 글과 그 차례(failStamp) — 늘 leaseFail 로 함께 바꿈(글만 바뀌지 않게 · Codex 31401128)
  incoming: { id: string; name: string; role: string; until: number; ms: number; route?: LeaseRoute; assignee?: string | null; robotName?: string | null; duration?: Duration | null } | null;
  outgoing: { until: number; canceling?: boolean } | null;    // 내가 보낸 요청(보낸 때부터 — 서버 답 전에도 취소할 수 있다)
  cooldown: number;
  notice?: string;
  stop: Stop | null;
  /** 반납 확인 기다림(why null) 또는 확인 못함(why). 이 lease 의 반납을 서버가 확인하거나 조종권이 이 lease 가 아니게 됐다는 알림이 올 때만 지운다
   *  — 화면을 옮겨도 남는다. 잠금 보고는 내가 누른 STOP 과 구별할 수 없어 보지 않는다.
   *  lease = 반납하는 내 lease_id(같은 반납의 다시 시도는 같은 값 — 앞 반납의 늦은 답이 새 반납을 지우지 않게), n = 몇 번째 시도(앞 시도의 시간 초과·거절은 버림), me = 반납한 사람 */
  releasing: { lease: string; why: string | null; n: number; me: string | null } | null;
  released: number;                      // 확인된 반납 수(지울 때마다 +1 — 같은 틀에 켜졌다 꺼져도 화면이 안다)
  runReq: RunReq | null;                 // 이 화면이 보낸 마지막 임무 실행 명령
  /** 서버가 이 사람에게 주는 조종권 단추(lease 프레임 lease_actions · D11). 모르는 값 · 옛 서버 = null(단추 없음). 웹은 규칙을 따로 계산하지 않는다 */
  actions: LeaseAction | null;
  /** 같은 사람이 다른 기기에서 쥠(서버 409 LEASE_HELD · 넘겨받기 mai 20:09). 「가져오기」 확인 창 · kind = 쥔 기기(서버 client_kind · 모르면 none) */
  handover?: { kind: DeviceKind; visitor?: boolean } | null;   // visitor = 채용 데모의 다른 방문자가 쥠(데모 서버만 detail.other_visitor 를 싣음 · 가져오기 없음)
  /** REMOTE_HELD 거절을 받음(state.remote_held false 가 오면 지움) */
  remote?: boolean;
  /** 「조종권 요청」 을 눌러 기간 창이 열림(App 한 곳이 그림) */
  durAsk?: boolean;
  /** 넘겨주기(팀장 12/05 21:06): giveOpen = 받을 사람 고르기 창 · givePeople = 서버 lease.give.people · giveOut = 내가 넘기는 중(7 초) · giveIn = 내게 온 넘겨주기(받기 · 거절) */
  giveOpen?: boolean;
  givePeople?: GivePerson[] | null;
  giveOut?: { offer: string; name: string; until: number; ms: number } | null;
  giveIn?: { offer: string; name: string; role: string; until: number; ms: number } | null;
  /** 요청 창에서 수락 · 거절을 눌렀는데 서버 답이 ok:false(서버 멈춤 · POLICY_STALE 등 · 조정 22:21). App 띠가 닫기까지 보임. 새 요청이 오면 지움 */
  answerFail?: { accept: boolean; code: string } | null;
  /** 조종 입력 끊김(W115 · 팀장 23:15): 내가 쥔 조종권이 내 「조종 끝」 · STOP · 화면 떠남 없이 끝나고 아무도 받지 않음 → +1. 화면이 섬에 DRIVE_CUT 한 번 */
  cut?: number;
  /** 마지막 끊김 까닭: idle = 서버가 조종을 끝냄(까닭 프레임 · 옛 서버는 추론), link = 조종 중 이 화면 소켓이 닫힘. 소켓이 닫힐 때마다 다시 정함(쥐지 않았으면 지움) */
  cutWhy?: 'idle' | 'link';
};
/** 쥔 기기 종류(서버 client_kind 'web' · 'app' · 'phone'). 칸이 없거나 모르는 값 = none(「다른 기기」 글). 「휴대폰」 글은 phone 일 때만(app-lx ad38c2cb) */
export type DeviceKind = 'web' | 'app' | 'phone' | 'none';
export const deviceKind = (v: unknown): DeviceKind => (v === 'web' || v === 'app' || v === 'phone' ? v : 'none');
/** 넘겨받기 확인 창 글(쥔 기기 기준) · 앞 기기에 남는 줄(새로 쥔 기기 기준).
 *  W181: 서버 client_kind 는 로그인 방식이다(web = 쿠키 세션 · PC 브라우저와 폰 앱 WebView 둘 다 · api.login, app = Bearer 토큰 연결 · 스크립트 포함).
 *  PC 인지 폰인지는 서버가 주지 않으므로 지어내지 않는다(옛 app = 「휴대폰」 은 PC 에서 쥔 유지 스크립트에도 떴음 · 5195 FLOW 7ad20c29) */
export const HANDOVER_ASK: Record<DeviceKind, string> = { app: '다른 연결에서 조종 중입니다. 여기로 가져올까요? 그 연결 조종은 끝납니다', web: '다른 화면에서 조종 중입니다. 여기로 가져올까요? 그 화면 조종은 끝납니다', phone: '휴대폰에서 조종 중입니다. 여기로 가져올까요? 그 휴대폰 조종은 끝납니다', none: '다른 기기에서 조종 중입니다. 여기로 가져올까요? 그 기기 조종은 끝납니다' };
export const VOICE_TAKE = '음성 명령으로 조종권이 잠시 넘어갔습니다', VOICE_BACK = '조종권이 돌아왔습니다';
/** 음성이 잠깐 쥔 로봇(돌려받는 lease 프레임에서 VOICE_BACK 한 번) */
const voiceTook = new Set<string>();
export const TAKEN_OTHER = '다른 화면이 조종권을 가져갔습니다';
export const HANDED: Record<DeviceKind, string> = { web: '다른 화면으로 조종이 넘어갔습니다', app: '다른 연결로 조종이 넘어갔습니다', phone: '휴대폰으로 조종이 넘어갔습니다', none: '다른 기기로 조종이 넘어갔습니다' };
export type LeaseAction = 'none' | 'take' | 'request' | 'cancel' | 'recall' | 'return';   // take = 바로 받음(app-lx s20 · 결정 81 · 총괄)
const LEASE_ACTIONS: readonly string[] = ['none', 'take', 'request', 'cancel', 'recall', 'return'];
/** 지금 보일 조종권 단추(D11 Codex P1): lease 프레임(또는 그 뒤 요청 · 결과로 고친 값)이 먼저, 없으면 목록 RobotSummary.lease_actions */
/** 이 로봇에 조종 조각을 붙일 서버 신호(웹에서 규칙을 계산하지 않음): 마지막 lease 프레임이 내 lease_id · 내 요청 진행 중(lease_actions cancel) · 허가 뒤 정지 확인 중(내 요청 뒤 lease null) */
/** 총괄은 요청하지 않는다(lead 07:28 · 05:24 규칙): 남이 쥐면 조종 시작 대신 이 한 줄, 단추는 서버 lease_actions(회수 · 돌려주기) */
/** 총괄 · 남의 시뮬 · 데모: 서버가 lease_actions take 를 주지 않음(넘기는 중 · 쥔 사람 있음). 「내 담당 … 만」 은 총괄에게 틀린 까닭(2 단계 조정 21:18) */
export const CHIEF_NO_TAKE = '지금은 서버가 이 로봇의 조종권을 주지 않습니다.';
export const USE_RECALL = '다른 사람이 조종 중입니다 · 「조종권 회수」 를 쓰세요.';
export const leaseParty = (id: string) => { const l = get(id); return !!l.lease || l.actions === 'cancel' || !!l.outgoing; };   // 보낸 요청(답 전 · 허가 뒤 정지 확인 중 포함)
/** 쥔 동안은 목록(그 전 값)으로 되돌아가지 않음. 실시간 lease 프레임을 받았으면 그 값만(프레임에 lease_actions 가 없으면 목록 값 · 다만 목록 cancel 은 걸린 요청 기록이라 실시간 프레임을 받은 뒤에는 모름 = null · 낡은 cancel 로 막지 않음 · Codex P2 17:08) */
export const leaseNow = (r: { id: string; leaseActions?: string | null }) => { const l = get(r.id); if (l.actions || l.lease) return l.actions ?? null; const x = leaseAction(r.leaseActions); return x === 'cancel' && leaseSeen.has(r.id) ? null : x; };
/** 시뮬 · 데모 로봇의 조종 관문(결정 81): 담당자, 또는 서버가 take 를 줌(아무도 안 쥔 로봇 · 총괄). 회수 · 허가로 쥔 남의 로봇은 robotu4 빌린 조종 길(leaseParty)이 따로. 실기는 늘 참(실기 관문은 따로) */
/** 내 다른 기기가 쥠(서버 lease 프레임 holder = 나)도 연다: 「조종 시작」 = take → 서버 409 → 「가져오기」 창(넘겨받기 mai 20:09 · 2 단계 조정 21:18) */
export const simDriveOk = (r: { id: string; sim?: boolean; owner?: string | null; leaseActions?: string | null; holder?: Holder | null }, me: string) => r.sim !== true || r.owner === me || leaseNow(r) === 'take'
  || (() => { const h = holderOf({ id: r.id, holder: r.holder ?? null }); return h?.type === 'USER' && h.id === me; })();
/** 조종 입력 끊김(팀장 23:15): 서버가 입력 없음 5 초 · 조종 화면 연결 끊김으로 조종을 끝냄(로봇은 선 채 · 조종권 풀림 · 정지 잠금 아님). 다시 하려면 「조종 시작」 */
export const DRIVE_CUT = '연결 끊김 · 조종 끝';
/** 조종 중 이 화면의 실시간 연결이 닫힘(cutWhy link): 서버가 같은 사람 · 같은 세션 화면에 15 s 조종권을 쥐어 둠(Arbiter.rebind · 팀장 12/01 · 12/05) */
export const DRIVE_RELINK = '연결 끊김 · 15 초 안에 다시 붙으면 이어 감';
/** 내 조종권이 비고 나서 아무도 받지 않았는지 보는 시간: 넘김 · 회수는 정지 확인(서버 2 s) 뒤 새 조종권자가 오므로 그보다 길게 */
export const CUT_WAIT_MS = 2500;
/** 서버 lease 프레임 까닭(holder null): 열린 화면이 5 초 cmd 를 안 보내 서버가 조종을 끝냄(app-lx 00:08 · 서버 22228044 · 이름이 바뀌면 이 한 줄) */
export const CUT_CAUSE = 'control_link_lost';
/** D11 한 규칙(lead 16:00 · 16:21 나 · 16:34 폰도): 조종 단추를 막는 실제 조종권 상태와 그 까닭(다음 할 일). '' = 막지 않음. 내가 쥐었는지는 부르는 쪽이 먼저 본다.
 *  막음: 남이 쥠 · 걸린 요청(내 기록 또는 서버 action cancel · Codex P2) · 서버 action request · recall. 까닭도 같은 상태에서(P3: 회수 중 · 답 기다림)
 *  담당자(총괄 아님)는 서버가 되찾기를 주지 않아(none) 조종권 단추를 가리키지 않음(app-lx 16:21) */
export const LEASE_NEXT: Partial<Record<LeaseAction, string>> = { request: '조종하려면 조종권 요청을 누르세요', recall: '조종하려면 조종권 회수를 누르세요' };
export const LEASE_HELD = '다른 사람이 조종 중입니다', LEASE_OWNER = '다른 사람이 조종 중입니다 · 되찾기는 총괄에게 요청하세요';   // action none · 없음이면 조종권 단추가 없으니 가리키지 않음(Codex P3 16:41)
type LeaseRoute = 'OWNER' | 'ADMIN' | 'SITE';
const leaseRoute = (v: unknown): LeaseRoute | undefined => v === 'OWNER' || v === 'ADMIN' || v === 'SITE' ? v : undefined;
export const approvalRoute = (v?: LeaseRoute) => v === 'ADMIN' || v === 'SITE';
export const ASK_APPROVAL = '조종권을 요청했습니다', CHIEF_DECLINED = '총괄님이 조종권 요청을 반려했습니다.', CHIEF_TIMEOUT = '총괄이 30 초 안에 답하지 않아 요청이 끝났습니다. 다시 요청하세요.';
/** 총괄 창 제목(이름은 서버 display_name 그대로): 「운영자 A 가 운영자 B 담당 로봇 K-08 조종권을 요청했습니다」 · 담당자 없으면 「운영자 A 가 K-08 조종권을 요청했습니다」 */
/** A4 요청 기간(서버 24fe8c22 LeaseDuration). 고르지 않음 = null(기간 없음) */
export type Duration = 'URGENT' | 'H1' | 'TODAY' | 'PERMANENT';
export const DURATIONS: readonly Duration[] = ['URGENT', 'H1', 'TODAY', 'PERMANENT'];
export const DURATION_NAME: Record<Duration, string> = { URGENT: '긴급 · 조종을 마치면 바로 반납', H1: '1 시간', TODAY: '오늘 23:59 까지', PERMANENT: '계속 · 담당자를 나로 바꿈(총괄 결재)' };
/** 채용 데모(demo_mode.Shared): 2 분 입력이 없어 데모 서버가 조종권을 푼 화면 */
export const DEMO_IDLE = '2 분 동안 입력이 없어 조종이 끝났습니다. 「조종 시작」 으로 다시 조종할 수 있습니다';
export const PERIOD_END = '요청한 기간이 끝나 조종권이 담당자에게 돌아갔습니다';
const durationOf = (v: unknown): Duration | null => (typeof v === 'string' && (DURATIONS as readonly string[]).includes(v) ? v as Duration : null);
export const chiefAsk = (q: NonNullable<Live['incoming']>, robot: string) => {
  const who = q.name || '다른 사람', name = q.robotName || robot;
  const t = q.assignee ? `${who}${iGa(who)} ${q.assignee} 담당 로봇 ${name} 조종권을 요청했습니다` : `${who}${iGa(who)} ${name} 조종권을 요청했습니다`;   // 조사는 이름 받침대로 붙여 씀(F13)
  return t + durTail(q);   // A4 기간(고르지 않았으면 글 그대로)
};
/** 요청 창 글 끝 기간(총괄 · 쥔 사람 창 같은 꼴 「 · 1 시간」 · 조정 22:07) */
export const durTail = (q: { duration?: Duration | null }) => (q.duration ? ` · ${DURATION_NAME[q.duration]}` : '');
export const LEASE_WAIT = '조종권 요청의 답을 기다리는 중입니다.', LEASE_RECALLING = '조종권을 회수하는 중입니다.';
/** A4 리모컨 우선(서버 1057be47): 리모컨이 쥔 동안 화면 조종 · 입력은 서버가 REMOTE_HELD 로 거절. STOP 은 그대로 */
export const REMOTE_TEXT = '현장 리모컨이 조종하고 있습니다';
/** state.remote_held true, 또는 REMOTE_HELD 거절을 받은 뒤 state.remote_held false 가 오기 전(null · 없음 = 관측 없음 → 거절 기록만 봄) */
export const remoteHeld = (id: string) => { const l = get(id), v = l.state?.remote_held; return v === true || !!l.remote; };   // false 가 오면 onState 가 remote 를 같은 set 에서 지움
export function holdWhy(r: { id: string; owner?: string | null; leaseActions?: string | null; holder?: Holder | null }, me: string) {
  if (remoteHeld(r.id)) return REMOTE_TEXT;
  const l = get(r.id), la = leaseNow(r), h = holderOf({ id: r.id, holder: r.holder ?? null }),   // 실시간 lease 프레임을 받았으면 그 값(holder null = 아무도 안 쥠 · 낡은 목록 값으로 막지 않음 · Codex P2 16:41)
    otherHolds = h?.type === 'USER' && h.id !== me, asked = !!l.outgoing || la === 'cancel';
  if (!(otherHolds || asked || (!!h && (la === 'request' || la === 'recall')))) return '';   // request · recall 은 쥔 사람이 있을 때만 뜻이 있음(요청이 끝난 뒤 rt 가 미리 둔 request 로 빈 로봇을 막지 않음)
  return otherHolds && l.busy === 'take' ? LEASE_RECALLING : asked ? LEASE_WAIT : LEASE_NEXT[la ?? 'none'] ?? (r.owner === me ? LEASE_OWNER : LEASE_HELD);
}
/** 서버가 lease_actions 'take' 를 한 번이라도 보냈다(s20 판 서버). 그 전(옛 서버)은 take 가 없어 총괄 실기 조종을 옛 규칙(none 이어도 바로)으로 둔다(Codex D11 P1) · 로그아웃 · 다시 로그인에 비움 */
let takeOn = false;
export const serverTakes = () => takeOn;
/** 서버 값(목록 lease_actions · lease 프레임)을 받을 때 부른다 */
export const noteTake = (v: unknown) => { if (typeof v === 'string' && LEASE_ACTIONS.includes(v)) takeOn = true; };   // 어떤 lease_actions 값이든 받으면 새 서버(reviewer · take 만 기다리지 않음)
export const leaseAction = (v: unknown): LeaseAction | null => (noteTake(v), typeof v === 'string' && LEASE_ACTIONS.includes(v) ? v as LeaseAction : null);
const EMPTY: Live = { state: null, stateAt: 0, holder: null, lease: null, rev: 0, neutral: false, busy: null, failed: false, incoming: null, outgoing: null, cooldown: 0, stop: null, releasing: null, released: 0, runReq: null, actions: null };

/** 서버 오류 code → 무엇이 + 어떻게(03 U8). 없으면 서버 message 그대로 */
const TEXT: Record<string, string> = {
  LEASE_HELD: '다른 사람이 조종 중이거나 조종권을 넘기는 중입니다. 잠시 뒤 다시 누르세요.',
  SIM_ACTION_UNSUPPORTED: '시뮬에서는 아직 못 하는 동작입니다',   // 서버 거절 글(한국어)을 그대로 두지 않고 코드로 글을 정한다 · 영어 사전에 있는 글(actiontrial SIM_OFF_WHY 와 같은 글 · GATE 058372ea)
  REMOTE_HELD: REMOTE_TEXT,
  LEASE_REQUEST_COOLDOWN: `요청이 거절·시간 초과·취소로 끝난 뒤 ${COOLDOWN_S}초 안에는 다시 요청할 수 없습니다. 잠시 뒤 다시 누르세요.`,
  LEASE_REQUEST_PENDING: '이미 처리 중인 요청이 있습니다. 잠시 뒤 다시 누르세요.',
  LEASE_REQUEST_STALE: '요청이 이미 끝났습니다(넘겨받는 중이거나 거절·시간 초과). 지금 조종권 상태를 확인하세요.',
  SUBSCRIPTION_REQUIRED: '이 로봇을 볼 수 있는지 다시 확인해야 합니다. 목록을 새로 받은 뒤 로봇 화면을 다시 열어 주세요.',
  LEASE_FREE: FREE_TEXT,
  LEASE_MISMATCH: '조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.',
  STOP_GEN_MISMATCH: LATCH_LINE,   // 잠금 해제 단추는 없음 · 잠금은 조종 시작으로 푼다(C6 · W147)
  ROBOT_OFFLINE: '로봇 연결이 끊겨 조종할 수 없습니다. 현장에서 로봇 전원과 통신을 확인하세요.',
  ROBOT_AUTH_PENDING: '서버가 로봇 연결을 확인하는 중입니다. 잠시 뒤 다시 누르세요.',
  POLICY_STALE: '서버가 권한을 확인하는 중입니다. 잠시 뒤 다시 누르세요.',
  SERVER_BUSY: '서버가 바쁩니다. 잠시 뒤 다시 누르세요.',
  FORBIDDEN: '이 로봇을 조종할 권한이 없습니다. 총괄 운영 관리자에게 문의하세요.',
  // D11 조종권 새 규칙(서버 77a4adbe · 이름이 바뀌면 같이)
  LEASE_REQUEST_REQUIRED: '담당 로봇이 아니라 조종권을 요청해야 합니다. 조종권 요청을 누르세요.',
  LEASE_REQUEST_NOT_NEEDED: '내 담당 로봇이라 요청 없이 조종할 수 있습니다.',
  LEASE_NOT_APPROVER: '이 요청을 허가할 사람이 아닙니다. 로봇 담당자나 총괄이 답합니다.',
  LEASE_NO_APPROVER: '허가할 현장 책임자나 총괄이 접속해 있지 않습니다. 잠시 뒤 다시 누르세요.',
  LEASE_NOT_RECALLED: '회수하지 못했습니다. 지금 조종권 상태를 확인한 뒤 다시 누르세요.',
  LEASE_ADMIN_ONLY: '총괄만 조종권을 회수하거나 돌려줄 수 있습니다.',
  NOT_ROBOT_OWNER: '이 로봇의 담당자가 아닙니다.',
  NETWORK: `${LINK_LOST} 다시 연결되면 누르세요.`,
  LATCHED: LATCH_LINE,   // 정지 잠금 중 자세 · 동작 · 목표점 거절(app-lx 01:31 · mai 01:39 글 하나 · W123)
};
/** 서버 SITTING 거절 글(서버 realtime SITTING_TEXT 043a4349 와 같은 글): 앉아 있는 동안 RiseSit 밖 동작 · 자세 · 이동을 막은 까닭 */
export const SITTING_TEXT = '앉아 있어 앉은 자세에서 일어서기만 할 수 있습니다.';
/** WRONG_POSTURE 가운데 앉음 때문인 것(서버 글이 SITTING_TEXT 이거나 로봇이 SITTING)은 SITTING_TEXT · 아니면 null */
const sitSay = (id: string, e?: ErrorBody | null) => (e?.code === 'WRONG_POSTURE' && (e.message === SITTING_TEXT || get(id).state?.posture?.state === 'SITTING') ? SITTING_TEXT : null);
/** 동작 단추 거절 code → 사람 말(app-lx 11/30 01:15 서버 code 목록 · 단추 아래 까닭 한 줄). 없으면 위 TEXT · 서버 message */
const ACT_TEXT: Record<string, string> = {
  NOT_AUTHORIZED: '조종권 또는 현장 승인이 유효하지 않습니다. 조종 시작부터 다시 하세요.',
  BUSY: '다른 동작이나 자세 바꾸기가 끝난 뒤 다시 누르세요.',
  DUPLICATE: '이미 접수한 요청입니다.',
  STOPPED: '정지가 걸려 있어 동작을 보낼 수 없습니다.',
  STALE_STATE: '로봇 상태가 늦게 와서 거절했습니다. 잠시 뒤 다시 누르세요.',
  MOVING: '움직이는 중이라 거절했습니다. 완전히 멈춘 뒤 다시 누르세요.',
  ACTION_MOVING: '정지가 확인되지 않아 거절했습니다. 완전히 멈춘 뒤 다시 누르세요.',
  WRONG_POSTURE: '지금 자세에서는 할 수 없습니다. 일어서기는 엎드리거나 앉은 뒤, 몸짓은 선 채에서만 됩니다.',
  LEASE_MISMATCH: '조종권을 받는 중입니다. 잠시 뒤 다시 누르세요.',
  POLICY_STALE: '서버가 조종 권한을 확인하는 중입니다. 잠시 뒤 다시 누르세요.',
};
/** 실행 명령 거절 문구 — 서버 event_messages 틀(RUN_*)을 그대로, 그 밖은 위 TEXT, 둘 다 없으면 코드 그대로 + 한 줄 */
const RUN_TEXT: Record<string, string> = {
  RUN_NOT_ALLOWED: '{robot} 조종권 · 현장 승인을 확인할 수 없어 임무 실행 요청을 거절했습니다.',
  RUN_MOVING: '{robot} 정지가 확인되지 않아 임무 시작 · 이어 가기 요청을 거절했습니다.',
  RUN_ASSIGNMENT_INVALID: '{robot} 승인된 배정이 아니어서 임무 시작 요청을 거절했습니다.',
  // 팀장 12/06 img3: 시뮬 로봇이 임무 지도와 다른 세계(다른 층 · 다른 현장)에 있음 = 그 지도를 돌릴 수 없음
  MAP_PROOF_UNAVAILABLE: '{robot} 은 이 임무 지도와 다른 층 · 현장에 있어 시작하지 않았습니다. 오늘 일정에서 이 지도에 있는 로봇으로 넘기세요.',
  RUN_STOPPED: '{robot} 배정 확인 중 정지가 눌려 임무 시작 요청을 거절했습니다.',
  RUN_ACTIVE: '{robot} 끝나지 않은 임무가 있어 새 임무를 시작하지 않았습니다. 지금 임무를 멈추거나 끝낸 뒤 다시 누르세요.',
  // 에이전트 거절(BUTTONS-SERVER-1130): 사진 단계가 있는 지점으로 되돌아가기 · 복귀 중 · 끝 자리로 가는 중의 이전 지점 · 정지 잠김 · 길 찾기 준비 안 됨
  RESUME_REJECTED: '{robot} 그 지점부터 이어 갈 수 없어 거절했습니다. 사진을 찍는 지점으로는 되돌아갈 수 없고, 복귀 중 · 정지 잠금 중 · 길 찾기 준비 전에도 안 됩니다.',
  RUN_SPEED_POLICY: '{robot} 조직의 실기 속도 설정에서 임무 주행이 제한되었습니다.',
  RUN_PRECHECK_FAILED: '{robot} 배터리 · 위치 · 지도 판 · 장치를 확인한 뒤 다시 누르세요.',
  RUN_BATTERY_LOW: '{robot} 배터리가 실행 기준보다 낮습니다. 충전 뒤 다시 누르세요.',
  REAL_ROBOT_SCHEDULE_DISABLED: '{robot} 실기 임무 넘기기가 꺼져 있습니다.',
  RUN_UNSUPPORTED: '{robot} 이 실행기에서 실기 임무를 지원하지 않습니다.',
};
export const runSay = (code: string, robot: string, fallback?: string) =>
  RUN_TEXT[code]?.replace('{robot}', robot) ?? TEXT[code] ?? fallback ?? `${robot} 실행 요청 거절 (${code}). 서버 기록에서 까닭을 확인하세요.`;
const ROUTE_CONFLICT = '현재 로봇의 경로 실패 지점이 바뀌었거나 이미 이어서 시작했습니다.';
export const routeRecoverySay = (code: string, robot: string, fallback?: string) =>
  code === 'RUN_STATE_CONFLICT' ? ROUTE_CONFLICT
    : code === 'NO_NEXT_WAYPOINT' ? '이어서 시작할 임무 지점이 없습니다.'
      : runSay(code, robot, fallback);
export const routeFailed = (r: RunSnapshot | null | undefined): r is RunSnapshot & { status: 'FAILED'; fail_code: 'NAV_ROUTE_FAILED' } =>
  r?.status === 'FAILED' && r.fail_code === 'NAV_ROUTE_FAILED';
const say = (e?: ErrorBody | null) => (e && (TEXT[e.code] ?? e.message)) || '요청을 처리하지 못했습니다. 잠시 뒤 다시 누르세요.';
const RESULT_ERR: Record<string, string> = {
  STOP_CONFIRM_FAILED: FAIL_TEXT,
  REMOTE_HELD: REMOTE_TEXT,
  STOP_REF_EXHAUSTED: '로봇을 다시 연결해야 조종권을 줄 수 있습니다. 현장에서 로봇 연결을 확인하세요.',
};

export const now = () => performance.now();
let screen = '';
const screenId = () => (screen ||= crypto.randomUUID());   // 이 창의 화면 id(실행 명령 screen_id)
/** 관문 닫힘 동안 STOP 한 줄(#602 G1). 이때는 «정지 확인»을 쓰지 않는다 */
export const GATE_STOP_TEXT = gateStopText('APPROVAL_OFF');   // 승인 꺼짐 글(옛 이름 · 시험 호환). 화면은 까닭별 gateStopText(state.field_gate_reason) · 비교는 isGateStopText(팀장 12/03 15:54)
/** 서버가 stop_applied 를 알리지 않아 잠금이 이 STOP 때문인지 모를 때 한 줄. «로봇 정지 확인» 을 쓰지 않는다(app-lx 08:23) */
export const STOP_UNKNOWN_TEXT = '정지 요청 받음 · 로봇 정지 미확인 (서버 보고 없음)';   // «로봇 정지 확인» 글귀를 넣지 않는다(훑어 읽다 확인으로 오해 · Codex 97309640)
/** 이 상태에서 사람 STOP 을 어떻게 읽나(#602): gate = field_gate CLOSED 라 STOP 이 로봇에 가지 않음, other = 잠금이 사람 STOP 이 아닌 다른 까닭(stop_applied false),
 *  applied = 사람 STOP 을 반영한 잠금(stop_applied true 만), unknown = 값 없음(undefined · null) · 확인으로 읽지 않음. «로봇 정지 확인»은 applied 일 때만 */
// stop_applied 는 잠긴 동안(latched true)만 읽는다. 서버는 풀린 뒤에도 앞 STOP 의 true 를 남김(app-lx 09:57 · S11 에서 null 로) → 풀린 동안은 unknown
export const stopReach = (s: Pick<ScreenState, 'field_gate' | 'stop_applied' | 'latched'> | null | undefined): 'gate' | 'other' | 'applied' | 'unknown' =>
  s?.field_gate === 'CLOSED' ? 'gate' : s?.latched !== true ? 'unknown' : s.stop_applied === true ? 'applied' : s.stop_applied === false ? 'other' : 'unknown';
/** 조종 준비에 보일 조종 불가 이유: 허용이 아니면 서버 목록 그대로, 허용이어도 FIELD_GATE_CLOSED(앱 STOP 이 로봇에 안 감)만은 보인다. 허용 판단은 바꾸지 않는다 */
export const shownDriveBlocked = (allowed: boolean | undefined, blocked: RobotSummary['server_drive_blocked'] | undefined): NonNullable<RobotSummary['server_drive_blocked']> | null =>
  !allowed ? blocked ?? null : blocked?.includes('FIELD_GATE_CLOSED') ? ['FIELD_GATE_CLOSED'] : null;
/** 움직임 문턱(관제 걷기 · 모두 정지 후보 · 변화 감지가 같은 값 · Codex dc43e90a P1-2) */
export const MOVE_MIN = 0.05;
/** 계약에 잰 각속도가 없음(speed = 수평 속도) → 제자리 돌기는 보낸 출력 applied[2](wz) 크기로 봄(reviewer dc43e90a 낮음) */
export const movingNow = (s: Pick<ScreenState, 'speed' | 'applied'> | null | undefined) => (s?.speed ?? 0) > MOVE_MIN || Math.abs(s?.applied?.[2] ?? 0) > MOVE_MIN;
/** 이 연결에서 lease 프레임을 받은 로봇: 그 뒤에는 실시간 holder 가 이김(null = 놓음 · Codex dc43e90a P2). 받기 전에는 목록 요약 holder */
const leaseSeen = new Set<string>();
export const holderOf = (r: Pick<Robot, 'id' | 'holder'>) => (leaseSeen.has(r.id) ? get(r.id).holder : get(r.id).holder ?? r.holder ?? null);
/** 쓰이는 중 = 조종권 holder 가 있거나 움직임. 끝낸 시뮬 슬롯 · 총괄에게 남의 시뮬도 이러면 정지 후보 · 로봇 탭에서 빼지 않음(조정 14:48 B) */
export const inUse = (r: Pick<Robot, 'id' | 'holder'>) => !!holderOf(r) || movingNow(get(r.id).state);
const clock = () => new Date().toTimeString().slice(0, 8);   // 13:40:05 — 목록의 seenAt 과 같은 꼴
/** 출력 0 보고(빈 목록은 보고 없음이라 0 아님 · 정지띠가 [] ↔ [0,0,0] 바뀜을 다시 그리게) */
const zero = (a: number[] | null | undefined) => !!a?.length && a.every((v) => v === 0);

let link: Link = { at: 'idle' };
const live = new Map<string, Live>();
const last = new Map<string, { status: Status | null; battery: number | null; at: string }>();   // 마지막 ONLINE 상태(끊김 문구용)
/** 마지막으로 본 stop_gen(끊김 state 는 null 이라 덮지 않음). 끊긴 로봇 STOP 의 g0 = 끊기기 전 세대 (Codex #535 H2 · 조정 11:09) */
const gens = new Map<string, number>();
const active = new Map<string, number>();   // 조종 화면이 열린 로봇(여는 곳 수 · 로봇 화면과 조종 조각이 같이 열 수 있음) — 그 밖의 로봇에 온 내 lease 는 바로 돌려준다
// 담당 아닌 사람이 허가로 쥔(또는 넘겨받는 중인) 로봇(D11 A · lead 07:31/07:32): 서버가 그동안 ROBOT_READ 를 빌려준다 — 목록 구독에 더하고, 조종권이 끝나면 뺀다
const lent = new Set<string>();
// 조종 화면이 열렸거나 내 lease 가 있으면 조각 실패의 새로 고침을 미룬다(Codex P1-1 · chunkreload)
// 앱 전체가 깨져도(AppGuard 안내 화면) 서버 조종의 STOP · Space · 나가기가 남게(F-COM-01 · Codex gate-dialog P1). 깨지기 직전에 쥐었거나 연 로봇을 적어 둔다
let crashIds: string[] = [], leaveNote = '';
/** 깨진 순간 쥐었던 조종권 · 그 연결 번호 · 반납 수(Codex 7cf00b95 P2): 정리가 hidden 만 보내고 조종권을 지워도 나가기는 이 조종권으로 반납을 보내고 확인을 기다림 · 연결이 바뀌었으면 15 초 줄 */
let crashLeases = new Map<string, string>(), crashRel = new Map<string, number>(), crashConn = -1;
/** 소켓이 이미 끊겨 반납을 보낼 수 없을 때 안내 화면의 나가기: 이 줄을 보인 채 이만큼 뒤 새로 고침. 서버는 끊긴 연결의 조종권을 마지막 heartbeat 뒤 15 s 에 풀고, 입력은 agent deadman 이 0.3 s 안에 0 (app-lx 13:47) */
export const LEAVE_NOTE_MS = 1500;
export const LEASE_EXPIRES_TEXT = '연결이 끊겨 반납을 보내지 못했습니다 · 조종권은 15 초 안에 풀립니다';
/** 끊긴 연결의 조종권을 서버가 쥐는 시간(마지막 heartbeat 뒤 15 s · app-lx 13:47) */
export const LEASE_HOLD_MS = 15_000;
/** 안내 화면 STOP 이 답을 기다리는 동안: 이 길은 rt.stop 만(STOP 요청) 보내고 입력 0 명령은 보내지 않음(Codex r2 P2) */
export const HELD_STOP_SENDING = '정지 요청을 보내는 중입니다.';
/** 쥔 채(또는 반납 확인 전) 연결이 끊긴 로봇 → 끊긴 때(Codex r2 P2): 화면은 조종권을 지우지만 서버는 그 연결의 조종권을 LEASE_HOLD_MS 동안 쥠.
 *  새 소켓의 반납 답(LEASE_MISMATCH)은 옛 연결을 말하지 않음. 새 조종권 · 회수 · 안내 화면 내림이면 지움 */
const lost = new Map<string, number>();
const lostFresh = (id: string) => { const t = lost.get(id); return t != null && now() - t < LEASE_HOLD_MS; };
/** 끊겨 서버가 쥔 조종권이 새 연결로 돌아온 때(로봇마다) · RESUME_MS 동안 = 다시 붙은 직후 */
const relinked = new Map<string, number>();
/** 다시 붙은 직후 화면은 구독 · 그림을 다시 하느라 주 스레드가 수백 ms 씩 막힌다(Codex 12:28 실측 · 이 작업 실측 383 · 474 · 509 ms).
 *  그 동안의 명령 공백은 입력 세대를 올리지 않고 그 틱만 쉰다(inputGen.tick) = 누른 키는 뗄 때까지 이어 감 */
export const RESUME_MS = 5000;
/** 쥔 조종권을 서버가 기다리는 동안(lostFresh) 다시 연결 간격 · 그 밖은 1 · 2 · 4 · 8 · 10 s 그대로 */
export const RELINK_RETRY_MS = 300;
const holding = () => [...new Set([...[...live].filter(([, l]) => !!l.lease).map(([id]) => id), ...active.keys()])];
// 깨진 세션(crashIds)은 나가기 · 안내 화면 내림으로 풀릴 때까지 새로 고침을 막음(Codex P1: 정리가 active · 조종권을 지워도 STOP · Space 전에 새로 고치지 않게)
holdReload(() => active.size > 0 || [...live.values()].some((l) => !!l.lease) || crashIds.length > 0, {
  freeze: () => {
    crashIds = holding(); crashConn = conn;
    crashLeases = new Map(crashIds.flatMap((id) => { const x = get(id).lease; return x ? [[id, x] as const] : []; }));
    crashRel = new Map(crashIds.map((id) => [id, get(id).released]));
  },   // 깨진 순간 한 번(AppGuard) · 그 뒤 조종 화면이 반납해도 STOP 할 로봇은 그대로
  stop: () => { for (const id of crashIds) rt.stop(id); },   // rt.stop = 머리줄 STOP 과 같은 함수(소켓이 죽었으면 HTTP)
  leave: () => {
    // 조종권을 쥔 연결이 아님(끊김 · 다시 이음) = 서버가 옛 연결 조종권을 15 s 쥠 → 그 로봇은 15 초 줄 · 반납을 보내지 않음.
    // 다른 로봇(지금 소켓에서 쥔 조종권)은 그대로 반납하고 확인을 기다림(Codex 68efd6ee P2)
    // 끊긴 지 LEASE_HOLD_MS 가 지나고 지금 조종권이 없는 로봇 = 서버 조종권 창이 끝남 → 옛 반납을 다시 보내거나 기다리지 않음(새 조종권은 그대로 반납 · Codex f65cbb7c P2)
    const expired = (id: string) => lost.has(id) && !lostFresh(id) && !get(id).lease;
    for (const id of crashIds) if (expired(id) && get(id).releasing) set(id, { releasing: null });
    const moved = sock?.readyState !== 1 || conn !== crashConn, unsure = (id: string) => !expired(id) && (lostFresh(id) || (crashLeases.has(id) && moved));
    const left = crashIds.filter((id) => !unsure(id) && !expired(id)), noted = crashIds.some(unsure);
    const note = noted ? LEASE_EXPIRES_TEXT : '';   // 다시 누름에 기다릴 조종권이 없으면 옛 줄을 지움(Codex f65cbb7c P3)
    if (note !== leaveNote) { leaveNote = note; emit(); }
    const owed = (id: string) => crashLeases.has(id) && get(id).released === crashRel.get(id);   // 잡아 둔 조종권의 반납 확인이 아직 없음
    for (const id of left) {
      const l = get(id);
      if (l.lease || l.releasing?.why) rt.release(id);
      else if (!l.releasing && owed(id)) { set(id, { releasing: { lease: crashLeases.get(id)!, why: null, n: 0, me: null } }); rt.release(id); }   // 정리가 hidden 만 보냄 → 명시 반납
    }
    const done = () => left.every((id) => !get(id).lease && !get(id).releasing);   // 명시 반납도 releasing 으로 따라감(답이 와야 비워짐)
    // 15 초 줄은 LEAVE_NOTE_MS 동안 보인 뒤에 새로 고침
    return new Promise<boolean>((ok) => { const t0 = now(), poll = () => (done() && (!noted || now() - t0 >= LEAVE_NOTE_MS) ? ok(true) : !done() && now() - t0 > RELEASE_MS + 500 ? ok(false) : setTimeout(poll, 100)); poll(); });
  },
  // 로봇마다 한 줄(이름은 화면이 로봇 목록에서 · Codex r2 P1) · 로봇 탭 STOP 줄과 같은 판정(받았으나 못 넣음 · 로봇 정지 확인 · Codex P2). 답 전에는 요청만(입력 0 은 이 길이 보내지 않음)
  stopLines: () => crashIds.flatMap((id) => { const l = get(id), t = l.stop?.phase === 'sending' ? HELD_STOP_SENDING : stopLine(l)?.text; return t ? [{ id, text: t }] : []; }),
  note: () => leaveNote,
  watch: (f) => rt.subscribe(f),
  end: () => { crashIds = []; crashLeases = new Map(); crashRel = new Map(); crashConn = -1; leaveNote = ''; rt.disconnect(); },   // 안내 화면이 내려감 = 남겨 둔 실시간 연결도 닫음
});
const gone = new Set<string>();     // 내가 돌려준 lease — 반납 전에 나간 늦은 알림이 되살리지 않게
const waiting = new Map<string, (r: ScreenReply) => void>();
// 구독을 거둔 로봇 → 그 시각. 그 뒤에 요청한 목록이 다시 볼 수 있다고 할 때까지 sub 에 넣지 않는다(범위 밖 sub 는 서버가 4403 으로 연결 전체를 닫는다)
const revoked = new Map<string, number>();
let lastRevoked: Revoked | null = null;
// 서버가 받아 둔 구독(마지막으로 ok 받은 sub). sub 가 거절되면 서버는 이전 구독을 그대로 둔다(apps/server README «S0»)
// robots = 화면이 원하는 구독, held = 서버가 받아들인 구독, sending = 답을 기다리는 sub(한 번에 하나 — 서버도 연결당 대기 구독 1개)
let held: string[] = [], sending: string[] | null = null, subTries = 0, subRetry: ReturnType<typeof setTimeout> | undefined, missedKey = '';
/** 구독 거절(404): 목록의 로봇 중 실시간으로 볼 수 없는 것이 있음. again = 같은 목록이 또 거절됨(목록을 다시 받지 않는다) */
export type Missed = { n: number; again: boolean };
let lastMissed: Missed | null = null;
const subs = new Set<() => void>();
let ver = 0, n = 0, seq = 0, releases = 0, tries = 0, lastRx = 0, lastPing = 0, want = false;
const answers = new Map<string, number>();   // 로봇마다 몇 번째 lease.respond(시간 넘긴 앞 답을 가림)
let era = new AbortController();   // 이번 로그인 세션: 끊으면(disconnect) 그 세션이 시작한 STOP 타이머·HTTP 를 모두 거둔다
let sock: RtSock | null = null, robots: string[] = [], conn = 0;   // conn = 몇 번째 소켓
let retry: ReturnType<typeof setTimeout> | undefined, beat: ReturnType<typeof setInterval> | undefined, keepBeat: ReturnType<typeof setInterval> | undefined;
/** 조종 화면 없이 조종권을 쥐는 곳(모두 재개 · keep) 수. 조종권은 cmd 로만 이어짐(마지막 cmd 뒤 15 s · app-lx 18:04) → 화면이 없으면 rt 가 KEEP_MS 마다 0 을 보냄.
 *  조종 화면 입력 고리(50 ms)가 보내는 동안은 그 고리만(마지막 cmd 뒤 KEEP_GAP_MS 안이면 쉼) = 로봇마다 보내는 곳 하나 · seq 하나(++seq).
 *  보기만 하는 화면(watch 만 · cmd 없음: 임무 실행 · 로봇 탭 보기 등)이 열려도 0 은 이어 감(reviewer 17d2c3d2) */
/** 지도 스캔 중이라 화면 · 탭을 떠나도 쥐는 로봇(holdScan 수) */
const scanHold = new Map<string, number>();
const keepers = new Map<string, number>(), lastZero = new Map<string, boolean>();
/** 화면을 숨겨 조종권을 돌려놓은 뒤(lease cause screen_hidden) 안내 */
export const HIDDEN_BACK = '화면을 떠나 있어서 멈추고 조종권을 돌려놓았습니다';
/** A3 (팀장 11/29 19:10): 직접 조종 중에 앱을 나가거나 탭을 바꿈 → 그 로봇만 그 자리에 섬. App 띠가 목록 이름으로 채움(rt 는 로봇 id 만 앎) */
export const HIDDEN_STOP = (name: string, run?: boolean) => `${name} 세움 · 화면 벗어남${run ? ` · ${HIDDEN_RUN_SHORT}` : ''}`;   // 섬 한 줄(W126 · mai 01:48 R35 · 옛 「조종 화면을 벗어나 K 를 그 자리에 세웠습니다」 세 줄 상자)
/** 수락 · 거절이 서버에서 처리되지 않음(App 띠 · 로봇 이름 뒤에 붙음). 요청 창은 이미 닫혔고 조종권은 바뀌지 않음 */
/** 답이 아예 없음(TIMEOUT · 조정 22:39): 반영됐는지 모르므로 「안 됐다」 고 하지 않고 확인을 부탁 */
export const ANSWER_LOST = { accept: '조종권 수락에 서버 답을 받지 못했습니다. 넘어갔는지 로봇 탭에서 확인하세요.', reject: '조종권 거절에 서버 답을 받지 못했습니다. 조종권이 어떻게 됐는지 로봇 탭에서 확인하세요.' } as const;
export const ANSWER_FAIL = { accept: '조종권 수락이 반영되지 않았습니다. 조종권은 그대로입니다. 다시 요청이 오면 답하세요.', reject: '조종권 거절이 반영되지 않았습니다. 조종권은 그대로입니다. 다시 요청이 오면 답하세요.' } as const;
export const HIDDEN_WHY = '앱을 나가거나 다른 탭으로 옮기면 직접 조종하던 로봇은 멈춥니다. 돌아와서 다시 조종하세요. 임무 중인 로봇은 계속 갑니다.';
/** 임무가 도는 줄 알고 떠났는데 서버가 확인하지 못해 세운 경우(시작 · 재개 · 복귀 · 손 조종 직후 1 s, 서버 A3 창) */
export const HIDDEN_RUN_WHY = '임무를 시작 · 재개 · 복귀하거나 손으로 조종한 직후라 임무가 도는지 확인하기 전에 떠나, 안전하게 세웠습니다. 조종권을 받고 재개를 누르면 이어 갑니다.';
/** 임무 쪽 섬 줄 끝 짧은 까닭(W128 · mai 02:43): 긴 글(HIDDEN_RUN_WHY)은 종에만 */
export const HIDDEN_RUN_SHORT = '재개로 이어 가기';
/** 화면을 떠나 세운 로봇(id · 차례 · 임무 쪽이면 run). 다시 조종권을 받거나 「닫기」 면 빠짐 */
let leftStops: { robot: string; n: number; run?: true }[] = [];
/** 임무가 돌아 넘겼다고 본 로봇: 다음 lease 프레임이 비었음(서버가 세움)이면 띠, RUN 이면 넘김 확인 */
const leftGoing = new Set<string>();
const addLeft = (robot: string, run?: true) => { leftStops = [...leftStops.filter((x) => x.robot !== robot), { robot, n: (leftStops[leftStops.length - 1]?.n ?? 0) + 1, ...(run ? { run } : {}) }]; };
const RUN_DONE = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'ABORTED']);   // fake RUN_END 과 같음(fake 가 rt 를 불러 여기서 다시 적음)
/** KEEP_GAP_MS = 등록 안 한 다른 곳이 보낸 cmd 뒤 쉼(안전망 · lease 15 s 에 넉넉). 조종 고리는 rt.driving 으로 등록 = 아예 쉼(reviewer c2b00e99) */
export const KEEP_MS = 100, KEEP_GAP_MS = 1000;

/** 실패를 담은 차례(모듈 하나 · 늘기만 함). 화면은 이 값으로 가장 새 실패를 고른다 · 화면을 다시 열어도 그대로(Codex 8318bde6) */
let failSeq = 0;
export const failStamp = () => ++failSeq;
const emit = () => { ver++; subs.forEach((f) => f()); };
const get = (id: string) => live.get(id) ?? EMPTY;
const set = (id: string, p: Partial<Live>) => { const o = get(id), n = { ...o, ...p }; if (!n.neutral) n.zeroed = false; live.set(id, n); if (o.lease && n.lease !== o.lease) { sock?.end?.(id); mainPump.end(id); } emit(); };   // 조종권이 끝나거나 바뀜 = 워커 펌프도 그 로봇을 그침
/** 조종권 실패 한 곳: 안내 글과 실패 차례를 같이 담는다(모든 조종권 오류 길) */
const leaseFail = (id: string, text: string, p: Partial<Live> = {}) => set(id, { ...p, notice: text, fail: { text, seq: failStamp() } });
/** leaseFail 의 짝: 새 조종권 동작을 보내거나 성공하면 앞 실패(글 · 차례)를 지움 */
const leaseClear = (id: string, p: Partial<Live> = {}) => set(id, { ...p, ...(get(id).fail ? { notice: undefined, fail: null } : {}) });
const setLink = (l: Link) => { noteLink(link, l); link = l; emit(); };
const hiddenPage = () => document.visibilityState === 'hidden';

/** 조종 cmd 한 길: 워커 소켓이면 펌프에 지금 값(펌프가 50 ms 마다 보내고 seq 를 올림 · 주 스레드가 막혀도), 아니면 바로 보냄. 닫혀 있으면 false */
/** 워커 없는 길(워커 실패 · 시험 jsdom)도 워커 펌프와 같은 한도(CmdPump 한 곳 · 움직임 60 ms 넘게 · 1 초 16 개 · 0 은 바로 · STOP 은 거치지 않음 · 조정 21:27) */
const newPump = () => new CmdPump((f) => send({ t: 'cmd', robot: f.robot, lease_id: f.lease_id, seq: ++seq, axes: f.axes, ...(f.source ? { source: f.source } : {}) }), () => performance.now(), (f, ms) => { setTimeout(f, ms); });
let mainPump = newPump();
/** source = 이 움직임을 낸 입력 장치(서버 입력 장치별 끄기 · W57) · 0 cmd 에는 싣지 않음(0 은 늘 지남) */
function sendCmd(id: string, lease: string, axes: number[], source?: CmdSource) {
  const src = axes.some((v) => v !== 0) ? source : undefined;
  if (!sock?.cmd) return sock?.readyState === 1 ? mainPump.set(id, lease, axes, true, src) : send({ t: 'cmd', robot: id, lease_id: lease, seq: ++seq, axes, ...(src ? { source: src } : {}) });
  if (sock.readyState !== 1) return false;
  sock.cmd(id, lease, axes, src); return true;
}

/** 입력 장치별 끄기(서버 org settings input_*_enabled · 팀장 11/30 11:42): 꺼진 장치의 움직이는 cmd 를 서버가 INPUT_SOURCE_DISABLED(403 · detail.source)로 거절.
 *  화면은 그 장치 입력을 0 으로 바꿔 보낸다(뗄 때까지 · 0 과 STOP 은 막지 않음). 떼면(그 장치의 0) 풀려 다음 누름은 다시 서버가 판정(총괄이 다시 켰으면 지남) */
export const INPUT_OFF_NOTICE: Record<CmdSource, string> = {
  keyboard: '키보드 입력은 설정에서 꺼져 있습니다. 정지는 늘 됩니다.',
  joystick: '조이스틱 입력은 설정에서 꺼져 있습니다. 정지는 늘 됩니다.',
  mobile: '모바일 입력은 설정에서 꺼져 있습니다. 정지는 늘 됩니다.',
};
const inputOff = new Set<CmdSource>();
/** 로봇마다 마지막 움직임 cmd 의 장치('both' = 장치를 싣지 않음 → 서버가 키보드 · 조이스틱 둘 다 봄) */
const lastSrc = new Map<string, CmdSource | 'both'>();
function onInputOff(src: CmdSource) {
  inputOff.add(src);
  const held = [...live].filter(([, l]) => l.lease).map(([id]) => id), hit = held.filter((id) => { const x = lastSrc.get(id); return x === src || (x === 'both' && src !== 'mobile'); });
  for (const id of hit.length ? hit : held) if (get(id).notice !== INPUT_OFF_NOTICE[src]) set(id, { notice: INPUT_OFF_NOTICE[src] });
}
const SOURCES: readonly string[] = ['keyboard', 'joystick', 'mobile'];

/** 보내기. 닫혀 있으면 false(답 함수에는 NETWORK) */
function send(body: Record<string, unknown>, done?: (r: ScreenReply) => void, requestId?: string) {
  const id = requestId ?? String(++n);
  if (sock?.readyState !== 1) { done?.({ t: 'reply', id, ok: false, error: { code: 'NETWORK', message: LINK_LOST, detail: {} } }); return false; }
  const robot = typeof body.robot === 'string' ? body.robot : null;
  const fin = robot ? (r: ScreenReply) => { if (r.error?.code === 'REMOTE_HELD') set(robot, { remote: true }); done?.(r); } : done;   // 어느 명령이든 REMOTE_HELD = 리모컨이 쥠
  if (fin && (done || body.t !== 'cmd')) waiting.set(id, fin);
  sock.send(JSON.stringify({ ...body, id, proto: 'fh-rt/1' }));
  return true;
}

/** 지금 소켓을 버림: 처리기를 떼고 닫는다(연결 중이어도 — 나중에 열려 자원이 남지 않게) */
function drop(code?: number) {
  const ws = sock; sock = null;
  if (!ws) return;
  ws.onopen = ws.onmessage = ws.onclose = null;
  ws.close(code);
}

/** 지금 robots 를 구독. 앞 sub 의 답을 기다리는 중이면 보내지 않고, 답이 오면 그동안 바뀐 목록을 이어 보낸다(늦은 성공도 held 에 남는다).
 *  404 = 목록의 어떤 로봇을 서버가 모름 → 서버에 남은 구독(held)으로 되돌리고 목록을 한 번 다시 받게 알린다(같은 목록이 또 거절되면 다음 목록 갱신까지 기다림),
 *  503(SERVER_BUSY·POLICY_STALE 등 일시 오류) = 1·2·4·8·10 s 뒤 다시(즉시 반복 안 함). 4401/4403 은 서버가 연결을 닫는다(closed) */
function subscribe() {
  clearTimeout(subRetry);
  if (sending) return;
  const ids = sending = robots;
  send({ t: 'sub', robots: ids, streams: ['state'] }, (r) => {
    sending = null;
    const code = r.error?.code;
    if (code === 'NETWORK') return;   // 연결이 끝남 — 다시 열리면 처음부터 보낸다
    if (r.ok) { held = ids; subTries = 0; if (ids === robots) missedKey = ''; }
    else if (ids !== robots) { /* 그사이 목록이 바뀜 — 바뀐 목록을 바로 보낸다 */ }
    else if (r.error?.detail?.status === 503) { subRetry = setTimeout(subscribe, Math.min(10, 2 ** subTries++) * 1000); return; }
    else if (code === 'NOT_FOUND') {
      const again = missedKey === ids.join();
      missedKey = ids.join(); robots = held;
      lastMissed = { n: (lastMissed?.n ?? 0) + 1, again };
      emit();
      return;
    }
    if (ids !== robots) subscribe();
  });
}

/** 서버가 돌아옴(W142 · mai 05:48 가): 끊긴 채 다음 시도를 기다리는 중(소켓 없음)에 REST 가 2xx 로 답하면 기다림(최대 10 s)을 끝내고 한 번 바로 다시 잇는다.
 *  한 끊김에 한 번: 여러 요청이 한꺼번에 와도 nudged 하나로 묶고, 열리면(onopen) 다시 쓸 수 있다. 여러 탭이 같은 때 몰리지 않게 0~500 ms 흩뜨림.
 *  그 밖의 늘어나는 간격(1·2·4·8·10 s · §9.4)은 그대로 — 막 살아난 서버에 요청을 쌓지 않는다 */
export const NUDGE_JITTER_MS = 500;
let nudged = false, nudgeT: ReturnType<typeof setTimeout> | undefined;
const waitingRetry = () => want && link.at === 'lost' && !sock;
function nudge() {
  if (nudged || !waitingRetry()) return;
  nudged = true;
  nudgeT = setTimeout(() => { if (waitingRetry()) { tries = 0; open(); } }, Math.random() * NUDGE_JITTER_MS);
}
onRestOk(nudge);

function open() {
  clearTimeout(retry); clearTimeout(nudgeT); clearTimeout(subRetry); drop();
  if (link.at !== 'lost') setLink({ at: 'connecting' });
  mainPump.endAll(); mainPump = newPump();   // 옛 펌프의 미뤄 둔 움직임은 버림(검토 stage 3 · 3) · 새 소켓 = 새 한도 기록(시계가 다시 시작해도 옛 기록이 막지 않게)
  const ws = openSock(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/ws`);
  let up = -1;   // 열린 시각(-1 = 수락 전)
  sock = ws; lastRx = now(); conn++;
  ws.onopen = () => {
    if (ws !== sock) return;
    lastRx = lastPing = up = now(); acceptMiss = 0;
    held = []; sending = null; subTries = 0; nudged = false;
    setLink({ at: 'open' });
    subscribe();
  };
  ws.onmessage = (e) => {
    if (ws !== sock || typeof e.data !== 'string') return;
    let m: { t?: unknown };
    try { m = JSON.parse(e.data); } catch { return; }
    lastRx = now();
    receive(m);
  };
  ws.onclose = (e) => { if (ws === sock) closed(e.code ?? 1006, up < 0 ? -1 : now() - up); };
}

/** 서버 거부 섬 줄 끝 짧은 까닭(W128 · mai 02:43): 긴 글(DENIED)은 종에만 */
export const DENIED_SHORT = { 401: '로그인 끝남', 403: '권한 없음' } as const;
const DENIED = { 401: '로그인이 끝났습니다. 다시 로그인하세요.', 403: '서버가 실시간 연결을 거부했습니다(권한 없음). 다시 로그인하거나 총괄 운영 관리자에게 권한을 확인하세요.' };
/** 영구 거부(4401/4403, 수락 전 HTTP 401/403): 다시 연결하지 않는다. 401 이면 로그인 화면 */
function deny(status: 401 | 403) {
  want = false; stopBeat(); clearTimeout(retry); drop();
  setLink({ at: 'denied', why: DENIED[status], short: DENIED_SHORT[status] });
  if (status === 401) expireAuth();
}

/** 수락 전에 끊김: 브라우저는 HTTP 401/403 도 503 도 1006 으로만 알린다. REST 가 401/403 이면 영구 거부로 멈추고,
 *  그 밖(REST 정상·안 닿음)은 원인을 단정하지 않고 늘려 가며 계속 다시 연결한다(10-19 조정 결정) */
function probe() {
  const s = era.signal;
  api.me(s).catch((e: ApiFail) => { if (!s.aborted && want && (e.status === 401 || e.status === 403)) deny(e.status); });
}

/** 연결이 끝남(upMs = 열려 있던 시간, -1 = 수락 전): 조종권·요청은 연결에 묶여 있어 모두 비운다(서버도 이 연결의 lease 를 쓰지 못하게 한다) */
function closed(code: number, upMs: number) {
  sock = null; leaseSeen.clear();   // 새 연결의 lease 프레임 전까지는 목록 요약 holder
  for (const [id, l] of live) if ((l.lease || l.releasing) && !lost.has(id)) lost.set(id, now());   // 서버는 이 연결의 조종권을 LEASE_HOLD_MS 쥠(Codex r2 P2) · 끊긴 때는 처음 한 번(다시 잇기 실패로 늘리지 않음 · Codex 68efd6ee P2)
  // 연결의 조종권·요청·lease_actions 와 함께 빌린 ROBOT_READ 도 끝남: 새 소켓은 영구 권한 로봇만 구독(남기면 서버가 4403 으로 소켓을 닫음 · 명세 05)
  // 조종 중(쥔 조종권) 이 화면의 실시간 연결이 닫힘(W115 후속 · app-lx 00:08): 서버 프레임이 오지 않으므로 화면이 DRIVE_CUT 을 냄(cutWhy link).
  //  조종 화면은 그때 일반 「서버 연결이 끊겼습니다 …」 줄을 쓰지 않음(섬 한 줄). 쥐지 않았으면 cutWhy 를 지워 일반 줄 그대로. 기다리던 추론은 버림
  for (const [id] of live) cutDrop(id);
  for (const [id, l] of live) live.set(id, { ...l, ...(want && l.lease ? { cut: (l.cut ?? 0) + 1, cutWhy: 'link' as const } : { cutWhy: undefined }), state: null, holder: null, lease: null, busy: null, incoming: null, outgoing: null, neutral: false, zeroed: false, actions: null, notice: granted(l.notice) ? undefined : l.notice });
  if (lent.size) { robots = robots.filter((id) => !lent.has(id)); lent.clear(); }
  const fail = [...waiting.values()]; waiting.clear();
  fail.forEach((f) => f({ t: 'reply', id: '', ok: false, error: { code: 'NETWORK', message: LINK_LOST, detail: {} } }));
  if (code === 4401 || code === 4403) return deny(code === 4401 ? 401 : 403);
  if (!want) { setLink({ at: 'idle' }); return; }
  // 1013 서버 바쁨·1012 다시 연결 요청은 1 s, 그 밖은 1·2·4·8·10 s — 3 s 넘게 유지된 연결이 끊기면 다시 1 s 부터(§9.4)
  if (upMs >= STEADY_MS) tries = 0;
  // 쥔 조종권을 서버가 15 s 기다리는 동안은 RELINK_RETRY_MS 로 짧게(Codex 12:28: 1 s 실패 뒤 2 s 를 기다려 3.4 s 에 다시 받음)
  const ms = code === 1013 || code === 1012 ? 1000 : [...lost.keys()].some(lostFresh) ? RELINK_RETRY_MS : Math.min(10, 2 ** tries++) * 1000;
  setLink({ at: 'lost', why: LINK_LOST, retryAt: now() + ms });
  retry = setTimeout(open, ms);
  if (upMs < 0) probe();
}

/** 1 s 마다 ping(조종 중에도 — 받는 쪽 3 s 판정용), 3 s 동안 아무것도 못 받으면 끊김으로 보고 다시 연결 */
function startBeat() {
  stopBeat();
  keepBeat = setInterval(() => { for (const [id] of keepers) { if (drivers.get(id) || !get(id).lease) continue; const t = cmdAt.get(id), g = t == null ? Infinity : now() - t; if (cmdKeep.get(id) || g >= KEEP_GAP_MS || g < 0) { keeping = true; try { rt.cmd(id, [0, 0]); } finally { keeping = false; } } } }, KEEP_MS);   // g < 0 = 시계가 앞선 옛 기록(새 세션)
  beat = setInterval(() => {
    if (!sock) return;
    const t = now();
    // 열린 채 조용함(3 s) = 유지된 연결이 끊김(1 s 부터), 수락 전 10 · 20 · 30 s(이어진 횟수마다) 넘게 매달림 = 거부가 아니라 시간 초과(REST 확인 안 함)
    const up = sock.readyState === 1;
    if (t - lastRx >= (up ? SILENT_MS : acceptMs())) {
      if (!up) acceptMiss++;
      // 조종 중이면 0 을 한 번 보내고 끊는다 — 그 뒤 cmd 는 없다(closed 가 조종권을 비움). 로봇은 0.3 s deadman 으로 이미 멈춘다
      if (up) for (const [id, l] of live) if (l.lease) sendCmd(id, l.lease, [0, 0, 0]);
      drop(); closed(4000, up ? STEADY_MS : 0); return;
    }
    if (sock.readyState === 1 && t - lastPing >= PING_MS) {
      lastPing = t;
      const connection = conn;
      const pingId = String(n + 1);
      send({ t: 'ping' }, (r) => {
        if (r.ok && connection === conn && link.at === 'open' && now() - t < SILENT_MS)
          setLink({ ...link, latencyMs: now() - t, latencyAt: now() });
      });
      setTimeout(() => waiting.delete(pingId), SILENT_MS);
    }
  }, 250);
}
const stopBeat = () => { clearInterval(beat); clearInterval(keepBeat); };

function receive(m: { t?: unknown }) {
  switch (m.t) {
    case 'reply': { const r = m as ScreenReply, f = waiting.get(r.id); if (f) { waiting.delete(r.id); f(r); }
      else if (typeof (m as { goal_id?: unknown }).goal_id === 'string') for (const g of goalSubs) g(m);   // 목표점 거절이 id 없이 goal_id 로 짝지어 옴(GOAL-API 판 1.1)
      if (!r.ok && r.error?.code === 'INPUT_SOURCE_DISABLED') { const src = (r.error.detail as { source?: unknown } | undefined)?.source; if (typeof src === 'string' && SOURCES.includes(src)) onInputOff(src as CmdSource); }   // cmd 답은 기다리는 함수가 없음(펌프 · 워커) · 여기서 봄
      return; }
    case 'state': return onState(m as ScreenState);
    case 'lease': return onLease(m as ScreenLeaseUpdate);
    case 'lease.requested': return onRequested(m as ScreenLeaseRequested);
    case 'lease.result': return onResult(m as ScreenLeaseResult);
    case 'lease.give.people': return onGivePeople(m as { robot?: unknown; people?: unknown });
    case 'lease.offered': return onOffered(m as { robot?: unknown; offer_id?: unknown; giver?: { display_name?: unknown; role?: unknown }; expires_at?: unknown });
    case 'lease.give.result': return onGiveResult(m as { robot?: unknown; offer_id?: unknown; result?: unknown; to?: { display_name?: unknown } | null; expires_at?: unknown });
    case 'subscription.revoked': return onRevoked(m as ScreenSubscriptionRevoked);
    case 'voice.reply': return handleVoiceReply(m as { robot?: unknown; cue?: unknown });
    case 'voice_command': return onVoiceCommand(m as ScreenVoiceCommand);
    case 'pairing_qr': return onPairingQr(m as Partial<PairingQr>);
    case 'event': return onEvent(m as { code?: unknown; robot?: unknown; data?: unknown });
    case 'goal.state': for (const f of goalSubs) f(m); return;   // 목표점 상태(W119 · goal.ts 가 읽음)
    // ping·notify·run·모르는 t 는 받은 것(생존)만 센다 — 사건·알림·실행 화면은 다음 작업
  }
}

/** 섬 잠깐 글(W109 · GUARD d7ad3456): 조종권 없이 이동 · 동작 · 목표점 입력을 쓸 때. 아무도 안 쥔 로봇은 「조종 시작」, 남이 쥐었으면 「회수」 */
export const PEEK_TAKE = '조종하려면 조종권 회수', PEEK_START = '조종 시작을 먼저 누르세요';
/** 목표점 상태 프레임 받을 곳(W119 · 모양 · 이름은 goal.ts 한 곳) */
const goalSubs = new Set<(m: unknown) => void>();
/** 실시간 사건 프레임 {t:'event', code, robot?, data}(W108 임무 넘기기 RUN_HANDOVER · RUN_HANDOVER_FAILED). 받을 화면이 rt.onEvent 로 등록 */
export type RtEvent = { code: string; robot?: string; data: unknown };
const eventSubs = new Set<(e: RtEvent) => void>();
function onEvent(m: { code?: unknown; robot?: unknown; data?: unknown }) {
  if (typeof m.code !== 'string') return;
  const e: RtEvent = { code: m.code, ...(typeof m.robot === 'string' ? { robot: m.robot } : {}), data: m.data };
  for (const f of eventSubs) f(e);
}

/** PC 가 「폰으로 보내기」 한 로봇 추가 QR(서버 프레임 pairing_qr {offer_id, code, expires_at} · OWNER-1859). 같은 사람의 다른 로그인 연결만 받는다.
 *  마지막 것을 시간이 지날 때까지 들고 있다가 폰 로봇 추가 화면(pairing.tsx)이 열리면 그린다 */
type PairingQr = { offer_id: string; code: string; expires_at: string };
let pairingQr: PairingQr | null = null;
const pendingPairingQr = () => pairingQr && Date.parse(pairingQr.expires_at) > Date.now() ? pairingQr : null;
const pairingQrSubs = new Set<(o: PairingQr) => void>();
function onPairingQr(m: Partial<PairingQr>) {
  if (typeof m.offer_id !== 'string' || typeof m.code !== 'string' || typeof m.expires_at !== 'string') return;
  pairingQr = { offer_id: m.offer_id, code: m.code, expires_at: m.expires_at };
  for (const f of pairingQrSubs) f(pairingQr);
}

/** 로봇 마이크 몸 명령(ScreenVoiceCommand · 서버가 조종권 쥔 연결 하나에만 · VOICE-ONB-WEB-NOTE). 이 화면이 지금 그 lease 를 쥐었을 때만,
 *  마지막에 붙은 조종 화면 하나(voicecmd.ts useVoiceCommand)에 넘긴다. 다른 lease · 반납 뒤 · 받을 화면 없음 = 버림 */
const voiceCmds = new Map<string, ((v: VoiceResult) => void)[]>();
function onVoiceCommand(m: ScreenVoiceCommand) {
  if (typeof m.robot !== 'string' || typeof m.lease_id !== 'string' || !m.result || typeof m.result !== 'object') return;
  const l = get(m.robot);
  if (!l.lease || l.lease !== m.lease_id) return;
  const fs = voiceCmds.get(m.robot);
  fs?.[fs.length - 1]?.(m.result);
}

/** 상세 서랍에 보이는 위치(0.1 m·초)·장치 — 이것만 바뀌어도 다시 그린다.
 *  11-20 RB-UNITREE-LOOK-FIX(RS-JOINTS-PATH 1): 관절·몸 자세는 새 표본(수신 시각)과 신선함(age_s ≤ 1 — pcdrive go2Pose 와 같은 선)이 바뀔 때만 — 같은 표본의 나이만 바뀌면 그대로 */
const d1 = (rad?: number | null) => (rad == null ? null : ((rad * 180) / Math.PI).toFixed(1));
const info = (x?: ScreenState['robot_info']) => x && [d1(x.attitude?.roll), d1(x.attitude?.pitch), x.error_code, x.fallen,
  x.joints && [x.joints.received_at, x.joints.age_s <= 1], x.quaternion?.received_at, x.temperature?.joints?.map((c) => (c == null ? null : Math.round(c)))];   // 관절 온도는 1 °C 단위로 바뀔 때(폰 칩 펼침 · 온도 띠 u3_2)
const shown = (s: ScreenState) => {
  const l = s.location;
  const relay = s.phone_relay;
  // 층 · 판 · 맞춤 약함(confidence 0.5 문턱)도: 지도 위치 맞추기가 붙거나 풀리면 같은 표본 시각이어도 다시 그림(W68)
  return JSON.stringify([l && [l.x?.toFixed(1), l.y?.toFixed(1), l.updated_at.slice(0, 19), l.floor_id, l.map_version_id, l.confidence != null && l.confidence < 0.5], s.devices, info(s.robot_info),
    relay && [relay.source, relay.battery, relay.speed, relay.devices, Math.floor(relay.age_s), Math.floor(relay.valid_for_s), info(relay.robot_info)]]);
};
/** 실시간 정보 칸이 보일 글 · 색(screens/u4/metrics 가 불러질 때 넣음 · 이 파일이 화면 조각을 끌어오지 않게). 없으면 metrics 로는 다시 그리지 않음(값은 늘 저장) */
let metricsKey: ((s: ScreenState) => string) | null = null;
export const showMetrics = (f: (s: ScreenState) => string) => { metricsKey = f; };
/** 실시간 정보 칸이 붙은 로봇(붙은 곳 수). 그 밖의 로봇은 칸 글을 만들어 비교하지 않는다(날 state 는 그대로 담음 · Codex P3) */
const metricsOn = new Map<string, number>();
export const mountMetrics = (id: string) => {
  metricsOn.set(id, (metricsOn.get(id) ?? 0) + 1);
  if (live.get(id)?.state) emit();   // 첫 그림과 등록 사이에 비교 없이 담긴 state 가 있을 수 있어 한 번 다시 그림(Codex P3 9dde7358)
  return () => { const k = (metricsOn.get(id) ?? 1) - 1; if (k > 0) metricsOn.set(id, k); else metricsOn.delete(id); };
};
const mins = (s: ScreenState) => (s.battery as { minutes_left?: unknown } | null | undefined)?.minutes_left ?? null;
const qrShown = (x: ScreenState) => { const q = (x as { qr_wait?: { state?: unknown; left_s?: unknown } | null }).qr_wait; return q ? `${q.state}:${typeof q.left_s === 'number' ? Math.ceil(q.left_s) : ''}` : ''; };
/** 연결 칩 본체 끊김 글이 바뀌는 단위(robotu4 bodyLostLine 과 같은 꼴 · 2 초 아래는 끊김 아님) */
const bodyShown = (x: ScreenState) => { const a = x.body_age_s; return a == null || !(a > 2) ? '' : a < 120 ? `s${Math.floor(a)}` : a < 3600 ? `m${Math.floor(a / 60)}` : `h${Math.floor(a / 3600)}`; };
function onState(s: ScreenState) {
  const l0 = get(s.robot);
  if (l0.lease && s.latched === false && granted(l0.notice)) set(s.robot, { notice: undefined });   // 「잠금 해제 후 조종하세요」 는 풀린 보고에서 지움(잠기지 않은 채 받음 포함 · 2 단계 조정 21:18 나)
  const l = get(s.robot);
  if (s.connection === 'ONLINE') last.set(s.robot, { status: s.status, battery: s.battery?.soc ?? null, at: clock() });
  if (s.stop_gen != null) gens.set(s.robot, s.stop_gen);
  const p = l.state;
  // 화면에 보이는 값이 바뀔 때만 다시 그림(10 Hz 그대로 그리지 않음)
  const same = p && p.remote_held === s.remote_held && p.connection === s.connection && p.status === s.status && p.battery?.soc === s.battery?.soc && p.latched === s.latched
    && (p.safety_reason ?? null) === (s.safety_reason ?? null) && (p.stop_applied ?? null) === (s.stop_applied ?? null) && (p.field_gate ?? null) === (s.field_gate ?? null)
    && (p.field_gate_reason ?? null) === (s.field_gate_reason ?? null) && bodyShown(p) === bodyShown(s)   // 관문 닫힌 까닭 · 본체 끊김 칩(보이는 초 · 분이 바뀔 때만 · 팀장 12/03 15:54 · 16:11)
    && (p.control ?? null) === (s.control ?? null)   // 순정 · 저수준 (단추 끄기 · contracts ControlMode)
    && p.latency_ms === s.latency_ms
    // 실시간 정보(S5 metrics · 대체 본체 온도): 화면에 보이는 글 · 색이 바뀔 때만(4.8 → 4.9 fps 는 둘 다 「5 fps」 라 그리지 않음 · Codex). 보이는 칸이 없으면 보지 않음
    && (!metricsKey || !metricsOn.has(s.robot) || metricsKey(p) === metricsKey(s))
    && ((p as { latch_reason?: string | null }).latch_reason ?? null) === ((s as { latch_reason?: string | null }).latch_reason ?? null)   // 잠금 까닭(서버 latch_reason · 계약 생성물에 오기 전이라 선택 칸)
    && mins(p) === mins(s)   // 배터리 남은 시간(battery.minutes_left · 계약 타입이 base 에 오기 전이라 선택 칸으로 읽음)
    && JSON.stringify(p.response_health ?? null) === JSON.stringify(s.response_health ?? null)
    && shown(p) === shown(s)
    && JSON.stringify(p.unlock_refused ?? null) === JSON.stringify(s.unlock_refused ?? null)
    && qrShown(p) === qrShown(s)   // 음성 「QR 등록」 QR 읽기 대기(qr_wait {state, left_s} · OWNER-1859 · 계약 생성물에 오기 전이라 선택 칸) · 보이는 초가 바뀔 때만   // 잠금 해제 거절 사유(contracts UnlockRefused)
    && JSON.stringify([p.posture?.state, p.posture_result, p.action_result]) === JSON.stringify([s.posture?.state, s.posture_result, s.action_result])   // 자세·자세 명령 결과(contracts PostureState·PostureResult)
    && JSON.stringify([p.gait ?? null, p.gait_result ?? null]) === JSON.stringify([s.gait ?? null, s.gait_result ?? null])   // 걷기 모드 · 바꾸기 결과(contracts GaitState · GaitResult)
    && JSON.stringify([p.run ?? null, p.run_result ?? null]) === JSON.stringify([s.run ?? null, s.run_result ?? null])   // 임무 실행 · 실행 명령 결과(contracts RunSnapshot · RunCommandResult)
    && p.real_run_ready === s.real_run_ready
    && p.stop_gen === s.stop_gen && zero(p.applied) === zero(s.applied) && (p.speed ?? 0).toFixed(1) === (s.speed ?? 0).toFixed(1) && movingNow(p) === movingNow(s)
    && !(l.stop && l.stateAt <= l.stop.at);   // STOP 뒤 첫 state 는 그려야 «로봇 보고»가 보인다
  if (same) { l.state = s; l.stateAt = now(); return; }
  // 같은 소켓에서 이 STOP 뒤 세대(stop_gen > g0)의 잠금을 받은 뒤 latched=false 가 와야 STOP 안내를 지운다.
  // 옛 세대·옛 소켓의 보고로는 지우지 않고, OFFLINE(latched=null)은 해제가 아니라 확인 기록만 버린다(«상태 알 수 없음» 안내는 남음)
  let stop = l.stop;
  if (stop && s.latched === null) stop = { ...stop, latched: undefined };
  else if (stop?.conn === conn && (s.stop_gen ?? -1) > stop.g0) stop = s.latched ? { ...stop, latched: true, gen: stop.gen ?? s.stop_gen ?? undefined } : stop.latched ? null : stop;
  // 내 실행 명령의 로봇 결과(같은 request_id 만)
  const q = l.runReq, rr = s.run_result;
  const runReq = q?.held && q.phase === 'sent' && s.run?.run_id === q.run_id && s.run.status === 'PAUSED' ? { ...q, phase: 'done' as const }
    : q && rr && rr.request_id === q.id && q.phase !== 'rejected' ? { ...q, phase: rr.status === 'SUCCEEDED' ? 'done' as const : 'rejected' as const, code: rr.status === 'SUCCEEDED' ? undefined : rr.code, at: rr.status === 'SUCCEEDED' ? undefined : failStamp() } : q;
  if (s.latched === true && p?.latched !== true) { mainPump.end(s.robot); sock?.end?.(s.robot); }   // 다른 곳의 STOP 으로 잠김 보고 = 한도로 미뤄 둔 움직임 · 펌프의 지금 값을 버림(잠금이면 명령 없음 · Codex 12/03 P1)
  set(s.robot, { ...(s.remote_held === false ? { remote: false } : {}), state: s, stateAt: now(), neutral: s.latched === false && l.neutral && s.stop_gen === p?.stop_gen, stop, runReq });   // 잠기면·잠김 보고 없이 세대만 올라도 해제 뒤 새 중립부터
}

function onLease(m: ScreenLeaseUpdate) {
  if (typeof m.robot === 'string') leaseSeen.add(m.robot);
  const h = m.holder as { holder_type?: string; user?: { id: string; display_name: string } | null } | null;
  const holder: Holder | null = h ? { type: h.holder_type === 'RUN' ? 'RUN' : 'USER', id: h.user?.id ?? null, name: h.user?.display_name ?? '', ...('client_kind' in h ? { kind: deviceKind((h as { client_kind?: unknown }).client_kind) } : {}) } : null;
  const x = m as unknown as { lease_actions?: unknown; cause?: unknown };
  const l = get(m.robot), lease = m.lease_id && !gone.has(m.lease_id) ? m.lease_id : null, p: Partial<Live> = { holder, lease, actions: leaseAction(x.lease_actions) };
  if (x.cause === 'owner_takeover' && !lease) p.notice = '담당자가 조종권을 되찾았습니다. 보는 중입니다.';
  if (x.cause === 'same_user_handover' && !lease) p.notice = HANDED[holder?.kind ?? 'none'];   // 같은 사람 다른 기기가 가져감(admin_takeover 와 다른 사유 · app-lx 20:11 가안)
  if (lease || (!holder && l.handover?.visitor)) p.handover = null;
  if (x.cause === 'lease_period_end' && !lease) p.notice = demoFeature.get() ? DEMO_IDLE : PERIOD_END;
  // 음성 자세 명령이 잠깐 가져감(서버 6d2a1eb51 · cause voice_takeover) → 돌려받으면 한 번 「돌아왔습니다」(덤 · 조정 12/04 01:48)
  if (x.cause === 'voice_takeover' && !lease) { p.notice = VOICE_TAKE; voiceTook.add(m.robot); }   // A4: H1 · TODAY 기간 끝(서버가 0 으로 세우고 푼다)
  if (x.cause === 'screen_hidden' && !lease) p.notice = HIDDEN_BACK;   // 탭을 숨겨 hidden 으로 돌려줌(정지 · 잠김) → 돌아오면 보이는 안내(app-lx 18:25 · 서버 틀 그대로)   // D11 · 서버는 원인 없는 방송 뒤 옛 조종권자에게만 cause 를 붙여 다시 보냄(Codex P2)
  // 서버 까닭 CUT_CAUSE = 바로 한 번(쥔 조종권 · 또는 까닭 없는 앞 프레임으로 추론을 기다리던 중). 두 번째 같은 프레임은 lease · 기다림이 없어 다시 내지 않음
  if (x.cause === CUT_CAUSE && !lease && !holder && (!!l.lease || cutWait.has(m.robot))) { cutDrop(m.robot); Object.assign(p, { cut: (l.cut ?? 0) + 1, cutWhy: 'idle' }); }
  else if (lease || holder || x.cause) cutDrop(m.robot);   // 누가 받음 · 다른 까닭이 붙음 = 끊김 아님
  else if (l.lease && cutOk(l)) cutLater(m.robot);   // 까닭 없는 옛 서버: 추론(CUT_WAIT_MS)
  if (lease && lostFresh(m.robot)) relinked.set(m.robot, now());   // 같은 사람 · 세션의 조종권이 새 연결로 돌아옴(다른 lease 면 세대는 lease 로 바뀜)
  else if (!lease) relinked.delete(m.robot);
  if (lease || !holder) lost.delete(m.robot);   // 새 연결에서 새 조종권 · 조종권자 없음 보고 = 옛 연결 것은 끝남(Codex 68efd6ee P3)
  if (leftGoing.has(m.robot) && (!holder || holder.type === 'RUN' || lease)) {   // A3: 떠난 뒤 서버 판정(넘김 = RUN · 세움 = 비었음)
    leftGoing.delete(m.robot);
    if (!holder) addLeft(m.robot, true);
  }
  if (lease && leftStops.some((x) => x.robot === m.robot)) leftStops = leftStops.filter((x) => x.robot !== m.robot);   // 다시 조종권을 받음 = 「세웠습니다」 띠 끝
  if (lease && lease !== l.lease) Object.assign(p, {
    ...(l.stop && l.stop.phase !== 'sending' ? { stop: null } : {}),   // 새 조종권 = 앞 STOP 요청 줄은 끝(지금 잠금은 로봇 보고 · 정지 잠금 칩이 말함 · 팀장 12/06 19:50)
    rev: l.rev + 1, neutral: false, busy: null, failed: false, fail: null, outgoing: null, incoming: l.incoming?.route ? l.incoming : null,   // 담당자 · 총괄 경로 허가 창은 조종권과 따로(D11 검토 ④)
    notice: l.busy === 'take' || l.outgoing ? GRANT_TEXT : undefined,
  });
  if (lease && voiceTook.has(m.robot)) { voiceTook.delete(m.robot); p.notice = VOICE_BACK; }
  else if (x.cause && x.cause !== 'voice_takeover') voiceTook.delete(m.robot);
  // 내 조종권이 까닭 없이 다른 사람 · 화면으로 감(넘김 · 회수 · 받기): 저절로 끝난 것처럼 보이지 않게 누가 가져갔는지 한 줄(팀장 12/06 19:39)
  if (!lease && l.lease && !p.notice && holder?.type === 'USER' && !x.cause) p.notice = holder.name ? `${holder.name} 님이 조종권을 가져갔습니다` : TAKEN_OTHER;
  if (!lease && l.lease) Object.assign(p, { neutral: false, incoming: l.incoming?.route ? l.incoming : null, ...(granted(l.notice) && !p.notice ? { notice: undefined } : {}) });   // 담당자 · 총괄 허가 요청은 조종권과 따로(D11)
  // 내가 요청한 로봇의 조종권이 비면 넘김이 시작된 것 — 수락이면 곧 내 lease, 아니면 CANCELED 결과가 뒤따른다.
  // 정지 확인 중(최대 2 s)에도 서버가 취소를 받으므로 요청(outgoing)은 확정(내 lease)·결과까지 남긴다
  if (!holder && l.outgoing && !lease) p.busy = 'take';
  if (holder && !lease && l.busy === 'take') Object.assign(p, { busy: null, outgoing: null });
  // 반납 확인 중: 반납 뒤에 받은 알림이 조종권자가 내가 아니라고 하면(비었음·시나리오·다른 사람, 서버 만료 포함) 반납된 것.
  // 내 lease_id 가 그대로 오거나(모순) 조종권자가 나(이 창 또는 같은 계정의 다른 창)면 아직 모름
  const r = l.releasing;
  if (r && m.lease_id !== r.lease && (!holder || holder.type === 'RUN' || holder.id !== r.me)) Object.assign(p, { releasing: null, released: l.released + 1 });
  set(m.robot, p);
  if (lease && !robots.includes(m.robot)) { lent.add(m.robot); robots = [...robots, m.robot]; subscribe(); }   // 허가로 쥠 = 상태를 받음(서버가 ROBOT_READ 를 빌려줌)
  else if (!lease && lent.has(m.robot) && !leaseParty(m.robot)) { lent.delete(m.robot); robots = robots.filter((x) => x !== m.robot); leaseSeen.delete(m.robot); subscribe(); }
  if (lease && (!active.get(m.robot) || (hiddenPage() && !scanHold.get(m.robot)))) leave(m.robot);   // 떠났거나 숨긴 화면은 조종권을 갖지 않는다
}

function onRequested(m: ScreenLeaseRequested) {
  const left = Date.parse(m.expires_at) - Date.now();
  // ponytail: 벽시계 차로 남은 시간을 얻는다. 시계가 크게 어긋나면(0 이하·30 s 초과) 기본 10 s — 판정은 서버가 한다
  // 시계가 어긋나도 서버 기다림(최대 30 s)보다 먼저 닫지 않게 범위 밖은 자른다(D11 검토 중간). 날짜를 못 읽으면 기본값
  const ms = left > 0 && left <= 30_000 ? left : 30_000;   // (0, 30 s] 밖(시계 어긋남 · 못 읽음)은 받은 순간부터 30 s · 닫는 판단은 서버 lease.result(lead 06:57)
  const route = leaseRoute(m.route);
  const x = m as unknown as { assignee?: { display_name?: unknown } | null; robot_name?: unknown };
  const assignee = typeof x.assignee?.display_name === 'string' ? x.assignee.display_name : null, robotName = typeof x.robot_name === 'string' ? x.robot_name : null;
  phoneNotify('lease', `lease-${m.robot}`, robotName ? `${robotName} 조종권` : '조종권', `${m.requester.display_name ?? '다른 사람'} 님이 조종권을 요청했습니다. 앱에서 답하세요.`);   // 폰 로컬 알림(12/05)
  set(m.robot, { answerFail: null, incoming: { id: m.request_id, name: m.requester.display_name ?? '', role: m.requester.role ?? '', until: now() + ms, ms, route, assignee, robotName, duration: durationOf((m as { duration?: unknown }).duration) } });
}

/** 남은 ms: 서버 expires_at 기준, 시계가 어긋나 (0, 7 s] 밖이면 받은 순간부터 7 s(판정은 서버) */
const giveLeft = (at: unknown) => { const left = typeof at === 'string' ? Date.parse(at) - Date.now() : NaN; return left > 0 && left <= GIVE_MS ? left : GIVE_MS; };
function onGivePeople(m: { robot?: unknown; people?: unknown }) {
  if (typeof m.robot !== 'string' || !Array.isArray(m.people)) return;
  const people = m.people.filter((x): x is GivePerson => !!x && typeof x.id === 'string' && typeof x.display_name === 'string');
  set(m.robot, { givePeople: people });
}
function onOffered(m: { robot?: unknown; offer_id?: unknown; giver?: { display_name?: unknown; role?: unknown }; expires_at?: unknown }) {
  if (typeof m.robot !== 'string' || typeof m.offer_id !== 'string') return;
  const ms = giveLeft(m.expires_at);
  phoneNotify('lease', `lease-${m.robot}`, '조종권 넘겨주기', `${typeof m.giver?.display_name === 'string' ? m.giver.display_name : '다른 사람'} 님이 조종권을 넘겨줍니다. 7 초 안에 받기를 누르세요.`);
  set(m.robot, { giveIn: { offer: m.offer_id, name: typeof m.giver?.display_name === 'string' ? m.giver.display_name : '', role: typeof m.giver?.role === 'string' ? m.giver.role : '', until: now() + ms, ms } });
}
function onGiveResult(m: { robot?: unknown; offer_id?: unknown; result?: unknown; to?: { display_name?: unknown } | null; expires_at?: unknown }) {
  if (typeof m.robot !== 'string' || typeof m.offer_id !== 'string') return;
  const l = get(m.robot), out = l.giveOut, inn = l.giveIn;
  if (m.result === 'PENDING') {
    const ms = giveLeft(m.expires_at), name = typeof m.to?.display_name === 'string' ? m.to.display_name : out?.name ?? '';
    return set(m.robot, { giveOpen: false, giveOut: { offer: m.offer_id, name, until: now() + ms, ms } });
  }
  if (inn && inn.offer === m.offer_id) return set(m.robot, { giveIn: null, ...(m.result === 'ACCEPTED' ? { notice: GIVE_TEXT.TOOK } : {}) });
  const name = out?.name ?? '';
  const text = m.result === 'ACCEPTED' ? GIVE_TEXT.ACCEPTED(name) : m.result === 'DECLINED' ? GIVE_TEXT.DECLINED(name) : m.result === 'TIMEOUT' ? GIVE_TEXT.TIMEOUT(name) : GIVE_TEXT.CANCELED;
  set(m.robot, { giveOut: null, notice: text });
}

/** 거절 글(lead 09:31 · 13:19): 거절한 사람은 지금 조종권자가 아니라 허가 경로의 담당자 · 총괄(D11). lease.result.route(S10 계약 · ACCEPTED · DECLINED 에만)로 고르고,
 *  없으면(옛 서버 · null) 역할을 꾸미지 않는다. 담당자이자 총괄이면 서버가 ADMIN */
export const DECLINE_TEXT = { OWNER: '담당자가 거절했습니다.', ADMIN: '총괄이 거절했습니다.', SITE: '현장 책임자가 조종권 요청을 거절했습니다.', none: '조종권 요청이 거절되었습니다.' } as const;
/** 조종권 없이 허가만 한 로봇(담당자 · 총괄 경로) — 결과 글을 「허가했습니다」 로 */
const approvedOnly = new Set<string>();
function onResult(m: ScreenLeaseResult) {
  // 내 take 의 결과(request_id null)도 ACCEPTED 로 온다 — 지금 lease 를 쥐었다고 넘긴 쪽이 아니다
  const l = get(m.robot), giver = l.busy === 'give' || (!!l.incoming && l.incoming.id === m.request_id), asker = !!l.outgoing || l.busy === 'take';
  const moving = l.busy === 'give' || l.busy === 'take';   // 수락 뒤 정지 확인 중이던 넘김 — 취소되면 조종권은 이미 비었다
  if (!giver && !asker) return;
  const err = m.error ? RESULT_ERR[m.error] ?? say({ code: m.error, message: '', detail: {} }) : undefined;
  const only = approvedOnly.delete(m.robot), route = leaseRoute(m.route), chief = route === 'ADMIN';
  const back = asker && !giver && m.result !== 'ACCEPTED' && (l.actions ?? 'cancel') === 'cancel' ? { actions: 'request' as const } : {};   // 요청이 끝남 = 다시 요청(서버 lease 프레임이 뒤따르면 그 값)
  if (m.result === 'ACCEPTED') return set(m.robot, giver ? { busy: null, incoming: null, notice: only ? '허가했습니다.' : '조종권을 넘겼습니다. 보는 중입니다.' } : {});
  // 요청자가 취소해도 양쪽에 같은 CANCELED 가 온다 — 요청자의 대기 표시와 조종권자의 «넘겨줄까요» 창을 둘 다 닫는다
  if (m.result === 'CANCELED') {
    if (m.error === 'REMOTE_HELD') set(m.robot, { remote: true });   // 받는 중 리모컨이 쥠 → 같은 글 · 조종 단추 흐림
    const p: Partial<Live> = { ...back, busy: null, outgoing: null, incoming: null, failed: m.error === 'STOP_CONFIRM_FAILED' };
    if (err) return leaseFail(m.robot, err, p);   // 정지 확인 실패 등 = 조종권 실패(글 · 차례 함께)
    return set(m.robot, { ...p, notice: moving && giver ? `요청자가 넘김을 취소했습니다. ${FREE_TEXT}` : giver ? (l.lease ? '요청이 취소되었습니다. 계속 조종합니다.' : '요청이 취소되었습니다.')   // 반납한 · 안 쥔 사람에게 「계속 조종」 은 쓰지 않음(reviewer 20:20)
      : l.outgoing?.canceling ? `요청을 취소했습니다.${moving ? ` ${FREE_TEXT}` : ''}` : get(m.robot).holder ? '요청이 취소되었습니다.' : FREE_TEXT });
  }
  if (giver) return set(m.robot, { incoming: null, notice: m.result === 'TIMEOUT' ? (l.lease ? '응답하지 않아 요청이 끝났습니다. 계속 조종합니다.' : '응답하지 않아 요청이 끝났습니다.') : undefined });
  set(m.robot, { ...back, outgoing: null, cooldown: now() + COOLDOWN_S * 1000,
    notice: chief ? (m.result === 'TIMEOUT' ? CHIEF_TIMEOUT : CHIEF_DECLINED)
      : m.result === 'TIMEOUT' ? '응답이 없어 요청이 끝났습니다.' : DECLINE_TEXT[route ?? 'none'] });
}

/** 구독 회수: 서버가 조종권을 먼저 비우고(lease null → 정지) 보낸다. 이 로봇의 조종권·요청·상태를 버리고 구독에서 뺀다 — STOP 결과 줄만 남긴다.
 *  다른 로봇 구독과 소켓은 그대로 */
function onRevoked(m: ScreenSubscriptionRevoked) {
  if (typeof m.robot !== 'string') return;
  const l = get(m.robot);
  if (l.lease) gone.add(l.lease);
  crashLeases.delete(m.robot); crashRel.delete(m.robot); lost.delete(m.robot);   // 서버가 조종권을 먼저 비우고 보냄 = 안내 화면이 잡아 둔 조종권도 풀림(반납은 권한 없음으로 거절됨 · Codex r2 P2)
  live.set(m.robot, { ...EMPTY, stop: l.stop }); last.delete(m.robot); gens.delete(m.robot); leaseSeen.delete(m.robot);
  revoked.set(m.robot, now());
  robots = robots.filter((id) => id !== m.robot); held = held.filter((id) => id !== m.robot); lent.delete(m.robot);
  lastRevoked = { robot: m.robot, reason: m.reason === 'ROBOT_DELETED' ? 'ROBOT_DELETED' : 'ACCESS_REVOKED', n: (lastRevoked?.n ?? 0) + 1 };
  emit();
}

/** 조종권을 내려놓을 때 남길 요청: 담당자 · 총괄 경로(route) 허가 창은 조종권과 따로라 그대로, 쥔 사람에게 온 옛 요청만 지움(onLease 와 같은 규칙) */
const kept = (l: Live) => (l.incoming?.route ? l.incoming : null);
/** 조종 입력 끊김 판정(W115). 서버 lease 프레임에 까닭 칸(입력 없음 · 화면 끊김)이 없어서(cause 는 owner_takeover 등 넷뿐) 가정으로 가린다:
 *  내 lease 가 내 반납 · 화면 떠남 없이 비었고(그 둘은 lease 를 먼저 지움), 내 STOP 잠금이 걸려 있지 않고, 넘겨주는 중이 아니며,
 *  CUT_WAIT_MS 안에 새 조종권자 · 까닭 붙은 프레임이 오지 않음 = 끊김. 서버가 까닭 코드를 주면 그 값으로 바꾼다 */
const cutWait = new Map<string, ReturnType<typeof setTimeout>>();
const myStopHolds = (l: Live) => !!l.stop && l.stop.rev === l.rev && l.state?.latched !== false;
const cutOk = (l: Live) => !!l.lease && l.busy !== 'give' && !myStopHolds(l);
const cutDrop = (id: string) => { const t = cutWait.get(id); if (t != null) { clearTimeout(t); cutWait.delete(id); } };
function cutLater(id: string) {
  cutDrop(id);
  cutWait.set(id, setTimeout(() => { cutWait.delete(id); const l = get(id); if (!l.lease && !l.holder) set(id, { cut: (l.cut ?? 0) + 1, cutWhy: 'idle' }); }, CUT_WAIT_MS));
}
/** 숨기거나 떠남: 조종권(또는 넘겨받는 중인 것)을 0·잠금·반납.
 *  hidden = 탭 숨김 · 페이지 떠남(잠긴 로봇도 알림 · reviewer H2). 아니면 로봇을 바꿔 떠남 = 이미 정지 잠금인 로봇은 띠에 넣지 않음(W189) */
function leave(id: string, hidden = hiddenPage()) {
  const l = get(id);
  if (!l.lease && l.busy !== 'take') return;
  send({ t: 'hidden', robot: id });
  // A3: 임무가 도는 로봇(멈춤 · 끝 · 잠김 아님)은 서버가 lease 를 임무(RUN)로 넘겨 계속 감 = 안내 없음. 그 밖(직접 조종 · 멈춘 임무 손 조종) = 섬 · 띠
  const run = l.state?.run, going = !!run && !RUN_DONE.has(run.status) && run.status !== 'PAUSED' && l.state?.latched === false;
  if (l.lease && !going) { if (hidden || l.state?.latched !== true) addLeft(id); }
  else if (l.lease) leftGoing.add(id);
  if (l.lease) gone.add(l.lease);
  set(id, { lease: null, busy: null, neutral: false, incoming: kept(l), notice: undefined });   // «계속 조종합니다» 같은 앞 안내를 남기지 않음 · 담당자 · 총괄 경로 허가 창은 남김(A4 · 조정 19:31)
}
const onVisible = () => { if (hiddenPage()) for (const [id] of live) if (!scanHold.get(id)) leave(id); };   // 지도 스캔 중인 로봇은 창을 숨겨도 쥔 채(팀장 12/04 18:21 · holdScan) · 창을 닫는 pagehide 는 그대로 돌려줌
const onPageHide = () => { for (const [id] of live) leave(id, true); };

export const rt = {
  now,
  get,
  /** 로봇 마이크 몸 명령을 받을 조종 화면 등록(돌려준 함수 = 풀기) */
  onVoiceCommand(id: string, f: (v: VoiceResult) => void) {
    voiceCmds.set(id, [...(voiceCmds.get(id) ?? []), f]);
    return () => { const x = (voiceCmds.get(id) ?? []).filter((g) => g !== f); if (x.length) voiceCmds.set(id, x); else voiceCmds.delete(id); };
  },
  link: () => link,
  /** 쥔 채 이 화면 연결이 끊겨 LEASE_HOLD_MS 안이고 새 연결의 lease 프레임을 아직 못 봄 = 서버가 같은 사람 · 같은 세션의 새 연결로 조종권을 옮겨 줄 수 있는 동안(팀장 12/01 · 12/05) */
  relinking: (id: string) => lostFresh(id) && !leaseSeen.has(id) && !get(id).lease,
  /** 끊겼던 조종권이 돌아온 직후(RESUME_MS) · 쥔 동안만 */
  resuming: (id: string) => { const t = relinked.get(id); return t != null && now() - t < RESUME_MS && !!get(id).lease; },
  /** 실시간 사건 받기(돌려준 함수 = 풀기) */
  onEvent(f: (e: RtEvent) => void) { eventSubs.add(f); return () => { eventSubs.delete(f); }; },
  /** 폰: PC 가 보낸 로봇 추가 QR 받기. 이미 받은 것(시간 안)은 바로 한 번. 돌려준 함수 = 풀기 */
  pendingPairingQr,
  onPairingQr(f: (o: PairingQr) => void) {
    const pending = pendingPairingQr();
    if (pending) f(pending);
    pairingQrSubs.add(f);
    return () => { pairingQrSubs.delete(f); };
  },
  clearPairingQr(offerId: string) { if (pairingQr?.offer_id === offerId) pairingQr = null; },
  /** 마지막 구독 회수(없으면 null) */
  revoked: () => lastRevoked,
  /** A3: 화면을 떠나 그 자리에 세운 로봇(App 띠) · 닫기 */
  left: () => leftStops,
  dismissAnswer(id: string) { set(id, { answerFail: null }); },
  dismissLeft(id: string) { leftStops = leftStops.filter((x) => x.robot !== id); emit(); },
  /** 마지막 구독 거절(404, 없으면 null) */
  missed: () => lastMissed,
  /** 로그인 뒤 한 번. ids = 상태를 받을 로봇(총괄 전체, 운영 관리자는 담당 로봇만 — 남의 로봇을 구독하면 서버가 연결을 닫는다) */
  connect(ids: string[]) {
    robots = ids; want = true; tries = 0; acceptMiss = 0;
    document.addEventListener('visibilitychange', onVisible); addEventListener('pagehide', onPageHide);
    startBeat(); open();
  },
  /** 로그아웃·화면 내림: 쥔 조종권을 먼저 돌려주고 닫는다 */
  disconnect() {
    for (const [id] of live) leave(id);
    want = false; robots = []; held = []; sending = null; missedKey = ''; lastMissed = null; stopBeat(); clearTimeout(retry); clearTimeout(subRetry); clearTimeout(nudgeT); nudged = false;
    document.removeEventListener('visibilitychange', onVisible); removeEventListener('pagehide', onPageHide);
    era.abort(); era = new AbortController(); drop(1000); inputOff.clear(); lastSrc.clear();   // 다음 사람에게 앞 사람의 장치 끔 기록을 넘기지 않음
    for (const id of [...cutWait.keys()]) cutDrop(id);
    live.clear(); last.clear(); gens.clear(); active.clear(); keepers.clear(); scanHold.clear(); lastZero.clear(); cmdAt.clear(); cmdTry.clear(); cmdKeep.clear(); drivers.clear(); gone.clear(); lent.clear(); waiting.clear(); revoked.clear(); lastRevoked = null; leaseSeen.clear(); lost.clear(); relinked.clear(); takeOn = false; leftStops = []; leftGoing.clear(); pairingQr = null;   // 로그아웃 · 다시 로그인: 옛 실시간 lease 기록을 남기지 않음(Codex ae6b4573 P2)
    link = { at: 'idle' }; emit();
  },
  /** 상태를 받을 로봇이 바뀜(목록 갱신으로 담당이 바뀜 등): 빠진 로봇은 조종권을 돌려주고 상태를 지우며, 열려 있으면 sub 를 다시 보낸다.
   *  소켓은 그대로(쥔 조종권을 잃지 않게). at = 그 목록을 요청한 시각(now()) — 회수 뒤에 요청한 목록이어야 거둔 로봇을 다시 구독한다 */
  follow(ids: string[], at = 0) {
    for (const [id, t] of revoked) if (t < at) revoked.delete(id);
    ids = ids.filter((id) => !revoked.has(id));
    for (const id of [...lent]) if (ids.includes(id)) lent.delete(id);   // 빌리던 로봇이 목록(영구 권한)에 들어옴 = 더는 빌림 아님(끊김 정리에서 빼지 않게 · Codex e7c6d551)
    for (const id of lent) if (!ids.includes(id) && !revoked.has(id)) ids = [...ids, id];   // 허가로 쥔 로봇은 목록 갱신에도 놓지 않음
    if (ids.join() === robots.join()) return;
    for (const id of robots) if (!ids.includes(id)) { leave(id); live.delete(id); last.delete(id); gens.delete(id); leaseSeen.delete(id); }   // 구독에서 빠지면 실시간 lease 기록도(Codex 44df44ae P3)
    robots = ids;
    subscribe();
    emit();
  },
  /** 끊김·거부 뒤 [다시 연결] */
  reconnect() { if (!want) { want = true; startBeat(); } tries = 0; open(); },
  /** 마지막으로 실제 보낸 cmd 때와 0 이었는지(모두 재개의 0.3 s 0 확인) */
  lastCmd(id: string) { return { at: cmdAt.get(id) ?? null, zero: lastZero.get(id) ?? false }; },
  /** 화면 없이 조종권을 쥠(모두 재개): watch 와 같고 + 화면이 없는 동안 rt 가 0 을 KEEP_MS 마다(심장 박동). 닫으면 watch 처럼 마지막이 돌려줌 */
  /** 입력을 보내는 조종 고리(drive · serverdrive 50 ms)가 도는 동안 등록 = 그 로봇에 rt keep 0 을 아예 보내지 않음(고리가 늦어도 사이에 0 이 끼지 않음 · reviewer c2b00e99). watch 와 따로 */
  driving(id: string) {
    drivers.set(id, (drivers.get(id) ?? 0) + 1);
    return () => { const k = (drivers.get(id) ?? 1) - 1; if (k > 0) drivers.set(id, k); else drivers.delete(id); };
  },
  /** 지도 스캔 중(팀장 12/04 18:21): keep 과 같고(화면 없이 0 심장 박동) + 창 숨김(screen_hidden)으로도 돌려주지 않음. 닫으면 keep 처럼 마지막이 돌려줌 */
  holdScan(id: string) {
    scanHold.set(id, (scanHold.get(id) ?? 0) + 1); const un = rt.keep(id);
    return () => { const k = (scanHold.get(id) ?? 1) - 1; if (k > 0) scanHold.set(id, k); else scanHold.delete(id); un(); };
  },
  keep(id: string) {
    keepers.set(id, (keepers.get(id) ?? 0) + 1); const un = rt.watch(id);
    return () => { const k = (keepers.get(id) ?? 1) - 1; if (k > 0) keepers.set(id, k); else keepers.delete(id); un(); };
  },
  /** 조종 화면이 이 로봇을 연 동안. 닫으면 조종권을 돌려준다 */
  watch(id: string) {
    active.set(id, (active.get(id) ?? 0) + 1);
    return () => { const k = (active.get(id) ?? 1) - 1; if (k > 0) { active.set(id, k); return; } active.delete(id); leave(id); };   // 마지막으로 닫는 곳이 돌려준다
  },

  /** ask=false: 담당자(D11 · 서버가 정지 확인 넘김으로 되찾음) — LEASE_HELD 여도 요청으로 바꾸지 않음 */
  take(id: string, ask = true, me?: string, handover = false) {
    // 받는 중은 보내기 전에 — 결과(CANCELED 등)가 응답보다 먼저 와도 내 것으로 처리한다
    set(id, { notice: undefined, failed: false, fail: null, busy: 'take', handover: null });
    send({ t: 'lease.take', robot: id, ...(handover ? { handover: true } : {}) }, (r) => {
      if (r.ok) return;
      set(id, { busy: null });
      // 넘겨받기(mai 20:09): 같은 사람이 다른 기기에서 쥠 → 요청 대신 「가져오기」 확인 창. 쥔 사람 · 기기는 409 본문(없으면 lease 프레임 값)
      const d = (r.error?.detail ?? {}) as { holder?: { user?: { id?: unknown } | null; user_id?: unknown; client_kind?: unknown } | null; client_kind?: unknown; same_user?: unknown; other_visitor?: unknown }, held = get(id).holder;
      const who = d.holder?.user?.id ?? d.holder?.user_id ?? held?.id;
      if (r.error?.code === 'LEASE_HELD' && d.other_visitor === true) return set(id, { handover: { kind: 'web', visitor: true } });
      if (!handover && r.error?.code === 'LEASE_HELD' && (d.same_user === true || (!!me && who === me))) return set(id, { handover: { kind: deviceKind(d.holder?.client_kind ?? d.client_kind ?? held?.kind) } });
      if (ask && r.error?.code === 'LEASE_HELD' && get(id).holder?.type === 'USER') return rt.request(id);
      // 담당이 바뀐 뒤 옛 담당(A9 · 서버 LEASE_REQUEST_REQUIRED): 목록이 새로 오기 전에도 [조종권 요청] 단추를 바로 보인다
      leaseFail(id, say(r.error), r.error?.code === 'LEASE_REQUEST_REQUIRED' ? { actions: 'request' } : {});
    });
  },
  /** 「가져오기」: handover: true 로 다시 take(서버가 0 한 번 뒤 이 기기 입력). 「취소」 = 창만 닫고 아무것도 보내지 않음 */
  handover(id: string, me: string) { if (get(id).handover) rt.take(id, false, me, true); },
  keepOther(id: string) { set(id, { handover: null }); },
  /** 「조종권 요청」: 기간 창을 연다(App DurationWin) · 고르면 request(id, 기간) */
  askDuration(id: string) { set(id, { durAsk: true }); },
  closeDuration(id: string) { set(id, { durAsk: false }); },
  request(id: string, duration: Duration | null = null) {
    set(id, { durAsk: false, outgoing: { until: now() + REQUEST_S * 1000 }, notice: undefined });
    send({ t: 'lease.request', robot: id, ...(duration ? { duration } : {}) }, (r) => { if (!r.ok) leaseFail(id, say(r.error), { outgoing: null }); else if (get(id).outgoing && !get(id).lease) set(id, { actions: 'cancel' }); });   // 접수 = 취소 단추(서버 lease 프레임이 앞서 와도 같은 값)
  },
  /** 보낸 요청 취소(답 전에도). 닫는 것은 서버의 lease.result(CANCELED). 취소도 서버의 30 s 재요청 제한에 들어간다 — 화면이 따로 세지 않고 서버 답을 따른다 */
  cancel(id: string) {
    const o = get(id).outgoing ?? (get(id).actions === 'cancel' ? { until: now() + REQUEST_S * 1000 } : null);   // 새로고침 뒤에도 서버가 cancel 을 주면 취소할 수 있게(D11)
    if (!o || o.canceling) return;
    set(id, { outgoing: { ...o, canceling: true } });
    send({ t: 'lease.cancel', robot: id }, (r) => {
      const left = get(id).outgoing;
      if (!r.ok && !left && get(id).lease) return set(id, { notice: LATE_GRANT });
      if (r.ok || !left) return;   // 요청이 이미 다른 결과로 끝났으면 그 안내를 둔다
      leaseFail(id, say(r.error), { outgoing: { until: left.until } });
    });
  },
  /** 넘겨주기 창 열기: 받을 사람 목록을 서버에 묻는다(쥔 연결만) */
  giveAsk(id: string) {
    if (!get(id).lease || get(id).giveOut) return;
    set(id, { giveOpen: true, givePeople: null, notice: undefined });
    send({ t: 'lease.give.list', robot: id }, (r) => { if (!r.ok) leaseFail(id, say(r.error), { giveOpen: false }); });
  },
  giveClose(id: string) { set(id, { giveOpen: false, givePeople: null }); },
  /** 고른 사람에게 넘겨주기(7 초 창). 조종권은 받기 전까지 그대로(입력도 그대로) */
  give(id: string, p: GivePerson) {
    if (!get(id).lease) return;
    set(id, { giveOpen: false, giveOut: { offer: '', name: p.display_name, until: now() + GIVE_MS, ms: GIVE_MS } });
    send({ t: 'lease.give', robot: id, to_user: p.id, ...(p.client_kind === 'web' || p.client_kind === 'app' ? { to_client: p.client_kind } : {}) },
      (r) => { if (!r.ok) leaseFail(id, say(r.error), { giveOut: null }); });
  },
  /** 받는 사람: 받기 · 거절. 마감이 지났으면 보내지 않는다(판정은 서버) */
  giveAnswer(id: string, accept: boolean) {
    const q = get(id).giveIn;
    if (!q) return;
    set(id, { giveIn: null });
    if (q.until <= now()) return;
    send({ t: 'lease.give.respond', robot: id, offer_id: q.offer, accept }, (r) => { if (!r.ok) leaseFail(id, say(r.error)); });
  },
  respond(id: string, accept: boolean) {
    const q = get(id).incoming;
    if (!q || q.until <= now()) return;   // 마감 지난 창은 누르지 않는다(판정은 서버)
    if (accept && !get(id).lease) approvedOnly.add(id); else approvedOnly.delete(id);   // 쥐지 않은 승인자의 허가(D11 검토 ③)
    leaseClear(id, { incoming: null, busy: accept ? 'give' : null, answerFail: null });   // 앞 응답 거절 글이 남아 시작 안내를 가리지 않게(Codex 702e285e)
    // 답이 아예 없으면(서버 멈춤 · 조정 22:33) 요청 창 남은 시간과 ANSWER_MS 중 짧은 쪽 뒤 넘기는 중을 풀고 같은 띠(TIMEOUT). 늦게 온 성공 답은 그 띠를 지움
    const k = (answers.get(id) ?? 0) + 1;
    answers.set(id, k);
    const before = get(id).holder?.id ?? null;   // 수락 뒤 바뀌어야 할 쥔 사람
    let late = false;
    const t = setTimeout(() => {
      if (answers.get(id) !== k) return;
      late = true;
      set(id, { ...(get(id).busy === 'give' ? { busy: null } : {}), answerFail: { accept, code: 'TIMEOUT' } });
    }, Math.max(0, Math.min(q.until - now(), ANSWER_MS)));
    send({ t: 'lease.respond', robot: id, request_id: q.id, accept }, (r) => {
      clearTimeout(t);
      if (late && answers.get(id) !== k) return;   // 시간 넘긴 뒤 다른 응답이 시작됨 — 앞 답은 버림
      if (late && r.ok && get(id).answerFail?.code === 'TIMEOUT') set(id, { answerFail: null });
      if (!r.ok) return leaseFail(id, say(r.error), { ...(late ? {} : { busy: null }), answerFail: { accept, code: r.error?.code ?? '' } });
      // 수락 접수(ok:true) 뒤 ANSWER_MS 안에 쥔 사람이 바뀌는 lease 프레임이 없으면 말없이 두지 않음(NO_GRANT · 조정 22:43 F12). 띠 글은 TIMEOUT 과 같은 「확인하세요」
      if (accept) setTimeout(() => {
        const c = get(id);
        if (answers.get(id) !== k || c.answerFail || c.busy !== 'give' || (c.holder?.id ?? null) !== before) return;   // 넘김이 다른 결과(lease.result 실패 글 등)로 끝났으면 그 글을 둔다
        set(id, { busy: null, answerFail: { accept, code: 'NO_GRANT' } });
      }, ANSWER_MS);
      // A4 PERMANENT: 담당 바꾸기는 서버가 수락과 한 트랜잭션으로(894578c7 · LEASE_OWNER_CHANGED 알림) · 화면은 PATCH 를 보내지 않음
    });
  },
  /** 총괄 조종권 회수(D11 · 서버가 먼저 0 입력 · 정지 확인). 결과는 lease 프레임으로 */
  // 접수는 넘김 시작일 뿐 — take 처럼 받는 중(busy take)으로 두고 내 lease(성공) · lease.result CANCELED STOP_CONFIRM_FAILED(실패 글)까지 따라감(Codex P2)
  recall(id: string) { set(id, { notice: undefined, failed: false, fail: null, busy: 'take' }); send({ t: 'lease.recall', robot: id }, (r) => { if (!r.ok) leaseFail(id, say(r.error), { busy: null }); }); },
  /** 총괄 돌려주기(회수한 조종권을 원래 담당자에게 · D11) */
  giveBack(id: string) { set(id, { notice: undefined }); send({ t: 'lease.return', robot: id }, (r) => { if (!r.ok) leaseFail(id, say(r.error)); }); },
  /** 조종권 반납. 입력은 바로 멈추고(내 lease 를 지움) 서버 확인까지 releasing 에 남긴다. RELEASE_MS 안에 답이 없거나 거절이면 why.
   *  반납 확인 중이면 lease 가 이미 없어도 다시 보낸다([다시 시도]). «내 조종권 아님»(LEASE_MISMATCH) 답 = 이미 반납됨 */
  release(id: string) {
    const l = get(id), lease = l.lease, k = ++releases;
    if (!lease && !l.releasing) return;
    const target = lease ?? l.releasing!.lease, r = { lease: target, why: null, n: k, me: l.releasing?.me ?? l.holder?.id ?? null };
    if (lease) gone.add(lease);
    set(id, { releasing: r, ...(lease ? { lease: null, neutral: false, incoming: kept(l) } : {}) });   // 보내기 전에 — 닫힌 소켓은 바로 답한다
    const fail = (why: string) => { if (get(id).releasing?.n === k) set(id, { releasing: { ...r, why } }); };
    const t = setTimeout(() => fail('서버가 답하지 않습니다.'), RELEASE_MS);
    send({ t: 'lease.release', robot: id }, (x) => {
      clearTimeout(t);
      if (x.ok || x.error?.code === 'LEASE_MISMATCH') { const c = get(id); if (c.releasing?.lease === target) set(id, { releasing: null, released: c.released + 1 }); }   // 같은 반납의 앞 시도 늦은 성공도 확인, 다른 lease 의 반납은 아님
      else fail(say(x.error));
    });
  },
  /** done = 서버 답(null 접수 · 글 거절). 모두 재개(fleetunlock)가 로봇마다 결과를 알리려고 받음 */
  unlock(id: string, done?: (why: string | null) => void) {
    const l = get(id), gen = l.state?.stop_gen;
    if (!l.lease) return done?.(say());
    if (gen == null) { const t = '로봇 상태를 아직 받지 못했습니다. 잠시 뒤 다시 누르세요.'; set(id, { notice: t }); return done?.(t); }
    // 풀기 접수 = 로봇이 잠금을 알리지 않은 앞 STOP 요청 줄은 끝(팀장 12/06 19:50: 「정지 요청됨 · 로봇이 아직 잠금을 알리지 않았습니다」 가 풀린 뒤 내내 남음).
    // 잠금을 알린 STOP(stop.latched)은 로봇이 풀림을 알릴 때 onState 가 지운다(그 사이 「풀리지 않음」 · 거절 까닭은 타일 · 섬에 남음)
    // 지우는 것은 풀기를 보낸 때의 그 STOP(n) 만: 풀기 답보다 늦게 누른 새 STOP 은 늦은 풀기 답이 지울 수 없다
    // (final9c · Codex LIVE9 막음 1: 지우면 stopPending 이 꺼져 이동 축 0.4 가 나감)
    const s0 = l.stop?.n;
    send({ t: 'unlock', robot: id, lease_id: l.lease, stop_gen: gen }, (r) => {
      const p = get(id).stop, clear = r.ok && p != null && p.n === s0 && p.phase !== 'sending' && !p.latched;
      set(id, { neutral: false, notice: r.ok ? undefined : say(r.error), ...(clear ? { stop: null } : {}) });
      done?.(r.ok ? null : say(r.error));
    });
  },
  /** 자세 명령(contracts ScreenPosture: 일어서기 stand_up·엎드리기 stand_down) — 조종권자만. done(null) = 서버 접수, done(글) = 거부 이유.
   *  로봇이 한 결과는 state.posture_result 로 온다 */
  posture(id: string, action: ScreenPosture['action'], done: (why: string | null) => void) {
    const l = get(id);
    if (!l.lease) return done(say());
    send({ t: 'posture', robot: id, lease_id: l.lease, action }, (r) => done(r.ok ? null : sitSay(id, r.error) ?? say(r.error)));
  },
  /** 걷기 모드 바꾸기(contracts ScreenGait) · 조종권자만. done(null) = 서버 접수, done(글, 코드, 서버 글) = 거절(지금 서버는 GAIT_UNSUPPORTED 501).
   *  서버 글 = 서버 · 에이전트가 보낸 거절 글 그대로(AME-2 «모델 준비 중» 등 · W87). 로봇이 한 결과는 state.gait_result 로 온다 */
  gait(id: string, gait: ScreenGait['gait'], done: (why: string | null, code?: string, message?: string) => void): string | null {
    const l = get(id);
    if (!l.lease) { done(say(), 'NO_LEASE'); return null; }
    // 돌려주는 id = 보낸 메시지 id. 로봇 결과 gait_result.request_id 와 짝짓는다(자세 명령처럼 서버가 메시지 id 를 request_id 로 넘김)
    const rid = crypto.randomUUID();
    send({ t: 'gait', robot: id, lease_id: l.lease, gait }, (r) => done(r.ok ? null : say(r.error), r.ok ? undefined : r.error?.code, r.ok ? undefined : r.error?.message), rid);
    return rid;
  },
  /** 목표점 보내기 · 취소(W119 · app-lx GOAL-API-1201 판 1.1). 몸 모양은 goal.ts 한 곳 · 여기는 자세 · 동작과 같은 보내기 길과 거절 글(say)만.
   *  조종권은 부르는 쪽이 lease_id 로 넣는다. done(null) = 서버 접수 · done(글, 코드) = 거절 */
  goalSend(body: Record<string, unknown>, done: (why: string | null, code?: string) => void) {
    if (link.at !== 'open') { done(say({ code: 'NETWORK', message: LINK_LOST, detail: {} }), 'NETWORK'); return; }
    send(body, (r) => done(r.ok ? null : sitSay(String(body.robot ?? ''), r.error) ?? say(r.error), r.ok ? undefined : r.error?.code), crypto.randomUUID());
  },
  /** 목표점 상태 프레임 받기(돌려준 함수 = 풀기) */
  onGoal(f: (m: unknown) => void) { goalSubs.add(f); return () => { goalSubs.delete(f); }; },
  action(id: string, action: ScreenAction['action'], params: ScreenAction['params'], confirmed: boolean, done: (why: string | null, id?: string) => void) {
    const l = get(id);
    if (!l.lease || link.at !== 'open') return done('조종권과 서버 연결을 확인하세요.');
    if (stopPending(l)) return done(STOP_PENDING_ACT);   // STOP 을 누른 뒤 이 STOP 의 보고 전 = 동작 보내지 않음(Codex 12/03 재검증 P1 · 이동 0 과 같은 표지)
    // Results can outlive a page reload; action IDs must not restart at 1.
    send({ t: 'action', robot: id, lease_id: l.lease, action, params, confirmed }, (r) => done(r.ok ? null : sitSay(id, r.error) ?? ((r.error && ACT_TEXT[r.error.code]) || say(r.error)), r.id), crypto.randomUUID());
  },
  /** 임무 실행 시작 · 일시정지 · 이어 가기 · 취소(05 §6.5 · 서버 실시간 길). 조종권(USER lease)이 있어야 보낸다 — 없으면 false(보내지 않음).
   *  서버 답이 거절이면 rejected(code), 접수면 sent. 로봇 결과는 state.run_result(같은 request_id) · 진행은 state.run.
   *  x.resume_from = 이어 갈 지점 순번(resume 만 · 0 부터 · 이전 = run.step - 1 · 다음 = + 1). x.ok = 서버 답이 ok 일 때 한 번(조종 끝내기 뒤 lease.release 등) */
  run(id: string, op: RunReq['op'], ref: RunRef, confirmDup = false, x: { resume_from?: number; ok?: () => void } = {}) {
    const l = get(id);
    if (!l.lease || link.at !== 'open') return false;
    const rid = crypto.randomUUID(), q: RunReq = { op, id: rid, run_id: ref.run_id, phase: 'sending', stopN: l.stop?.n ?? null };
    set(id, { runReq: q });
    const dupOk: Pick<ScreenRunStart, 'confirm_duplicate'> = confirmDup ? { confirm_duplicate: true } : {};
    const from = op === 'resume' && x.resume_from != null ? { resume_from: x.resume_from } : {};
    const body = op === 'start' ? { t: 'run.start', ...ref, ...dupOk } : { t: 'run.control', op, run_id: ref.run_id, ...from };
    const mine = () => get(id).runReq?.id === rid;
    return send({ ...body, robot: id, lease_id: l.lease, screen_id: screenId() }, (r) => {
      if (!mine() || get(id).runReq!.phase !== 'sending') return;
      // 중복 점검(u9_8): 확인하지 않은 시작만 묻는다(다시 보낸 시작이 또 거절되면 그 거절 줄 그대로 · 되풀이 없음)
      const dup = !r.ok && op === 'start' && !confirmDup && r.error?.code === 'RUN_DUPLICATE_INSPECTION' ? dupOf(r.error.detail) : undefined;
      set(id, { runReq: r.ok ? { ...q, phase: 'sent' } : { ...q, phase: 'rejected', code: r.error?.code ?? 'NETWORK', at: failStamp(), ...(dup && { dup, ref }) } });
      if (r.ok) x.ok?.();
    }, rid);
  },
  /** 중복 점검 창 「그래도 시작」: 거절된 그 run.start 를 그대로(같은 run_id · 배정 · 판) + confirm_duplicate 로 한 번. 창은 새 요청으로 바로 닫힌다 */
  runDupGo(id: string) {
    const q = get(id).runReq;
    if (!q?.dup || !q.ref) return false;
    const ok = rt.run(id, 'start', q.ref, true);
    if (ok === false && get(id).runReq === q) set(id, { runReq: { ...q, dup: undefined } });   // 조종권 · 연결이 없어 못 보냄 → 창을 닫고 거절 줄
    return ok;
  },
  /** 중복 점검 창 「취소」: 아무것도 보내지 않고 창만 닫는다 */
  runDupCancel(id: string) { if (get(id).runReq?.dup) set(id, { runReq: null }); },
  /** A3 Codex P2: 임무(RUN)가 조종권을 쥔 로봇(탭 숨김 넘김 · 예약 칸)의 일시정지 = 내 조종권 없이 run.control pause(lease_id 없이 · 그 run_id).
   *  서버 4f9580fa schedule_pause: RUN holder · 같은 run 이면 RUN lease 를 run_paused 로 거두고 임무는 PAUSED. 담당 · 총괄(O_OWN)만. 그 밖은 서버가 거절 */
  pauseRun(id: string, run_id: string) {
    const l = get(id);
    if (l.lease || l.holder?.type !== 'RUN' || link.at !== 'open') return false;
    const rid = crypto.randomUUID(), q: RunReq = { op: 'pause', id: rid, run_id, phase: 'sending', stopN: l.stop?.n ?? null, held: true };
    set(id, { runReq: q });
    const mine = () => get(id).runReq?.id === rid;
    return send({ t: 'run.control', op: 'pause', run_id, robot: id, screen_id: screenId() }, (r) => {
      if (!mine() || get(id).runReq!.phase !== 'sending') return;
      set(id, { runReq: r.ok ? { ...q, phase: 'sent' } : { ...q, phase: 'rejected', code: r.error?.code ?? 'NETWORK', at: failStamp() } });
    }, rid);
  },
  async recoverRoute(robot: string, runId: string, step: number, action: RouteRecoveryRequest['action']) {
    const l = get(robot), run = l.state?.run;
    if (link.at !== 'open' || !l.lease) throw new ApiFail(403, 'LEASE_MISMATCH', TEXT.LEASE_MISMATCH);
    if (!routeFailed(run) || run.run_id !== runId || run.step !== step) throw new ApiFail(409, 'RUN_STATE_CONFLICT', ROUTE_CONFLICT);
    return api.recoverRoute(runId, { action, expected_step: step, lease_id: l.lease, screen_id: screenId() }, era.signal);
  },
  /** 50 ms 마다(0 포함, 조종권 심장 박동 겸). 넘기는 중·잠금 중(또는 상태 모름)은 0, 새 lease·잠금 해제 뒤에는 중립을 본 다음부터 보낸다.
   *  [전후, 회전] + 옆걸음 fy(서버 경유 실기 시험만 — serverdrive.tsx, 그 밖 0) → 계약 axes [fx, fy, fw] */
  cmd(id: string, [fx, fw]: [number, number], fy = 0, stale = false, source?: CmdSource) {   // 화면은 이번 입력 세대에 새로 누른 입력만 보낸다(inputGen). stale = 앞 세대 입력이 아직 눌림 → 0·«중립 확인 중»
    const l = get(id), s = l.stop;
    if (!l.lease) { if (rt.relinking(id)) cmdTry.set(id, now()); return; }   // 끊겨 서버가 조종권을 쥔 동안 = 못 보낸 cmd(세대 그대로 · 팀장 12/01 · 12/05)
    if (hiddenPage() && !scanHold.get(id)) return leave(id);
    let axes = [fx, fy, fw];
    // STOP 을 보낸 뒤 이 STOP 의 새 세대 보고(stop_gen > g0 — 잠김이든 해제든)가 오기 전에는 0(RV-426 ②). 거절된 STOP·그 뒤 새로 받은 조종권은 기다리지 않음
    const stopping = stopPending(l);
    if (l.busy === 'give' || l.state?.latched !== false || stopping) axes = [0, 0, 0];
    // 앞 세대 입력이 없으면 중립으로 본다 — 해제 직후 첫 틱 전에 새로 누른 입력도 바로 인정(RV-426 ⑧)
    else if (!l.neutral) { if (stale) axes = [0, 0, 0]; else set(id, { neutral: true }); }
    // 서버가 끈 장치(INPUT_SOURCE_DISABLED): 그 장치 입력은 누르는 동안 0 · 손을 모두 떼면(화면 입력 0) 풂 → 다음 누름은 서버가 다시 판정. 0 · STOP 은 여기서 막지 않음
    if (fx === 0 && fy === 0 && fw === 0) inputOff.clear();
    else if (source && inputOff.has(source)) axes = [0, 0, 0];
    if (link.at !== 'open') cmdTry.set(id, now());   // 끊긴 동안도 화면 고리는 돈다(누른 채 이어 감 · 12/05)
    if (sendCmd(id, l.lease, axes, source)) { if (axes.some((v) => v !== 0)) lastSrc.set(id, source ?? 'both'); cmdAt.set(id, now()); cmdKeep.set(id, keeping); lastZero.set(id, axes.every((v) => v === 0)); if (get(id).neutral && !get(id).zeroed && axes.every((v) => v === 0)) set(id, { zeroed: true }); }   // 공백 기준 = 실제로 보낸 때만(RV-430 ①)
  },
  /** STOP — 어떤 상태에서도 바로. 실시간이 끊겼거나 STOP_WS_MS 안에 답이 없으면 HTTP 대체 경로(같은 STOP 을 한 번 더 — 정지는 겹쳐도 안전),
   *  그것도 안 되면: WS 로 보낸 적이 있거나 시한 초과면 «접수 확인 못함», 아니면 «보내지 못함».
   *  같은 STOP 의 WS 접수(ok)는 늦게 와도 반영하고 뒤의 HTTP 실패가 덮지 않는다. 대체 경로로 넘어간 뒤의 늦은 WS 거절은 버린다.
   *  타이머·HTTP 는 이 로그인 세션에 묶여 로그아웃·계정 전환 때 거둔다(다음 사람의 CSRF 로 나가지 않게) */
  stop(id: string) {
    const k = ++n, s = era.signal, mark = (p: Pick<Stop, 'phase' | 'why' | 'code'> & { delivered?: unknown }) => { const t = get(id).stop; if (!s.aborted && t?.n === k) set(id, { stop: { ...t, phase: p.phase, why: p.why, code: p.code, at: now(), delivered: p.delivered === false ? false : undefined } }); };
    set(id, { stop: { phase: 'sending', at: now(), n: k, g0: get(id).state?.stop_gen ?? gens.get(id) ?? -1, conn, rev: get(id).rev } });
    let via: 'ws' | 'http' = 'ws', acked = false, viaWs = false;   // viaWs = WS 로 실제로 보냄(닫혀 있으면 send 가 바로 답을 불러 false)
    const http = () => {
      via = 'http'; clearTimeout(late);
      api.stop(id, { ms: STOP_HTTP_MS, cancel: s }).then((b) => { if (!acked) mark({ phase: 'fallback', delivered: (b as { delivered?: unknown } | null)?.delivered }); }, (e: ApiFail) => {
        if (!acked && e.code !== 'CANCELED') mark({ phase: !viaWs && e.said && e.status >= 400 && e.status < 500 ? 'failed' : 'unsure', why: e.message, code: e.code });   // 서버의 명시적 거절(4xx + 오류 본문)만 실패 · 응답 못 받음·5xx·프록시 오류는 처리됐을 수 있음
      });
    };
    const late = setTimeout(() => { if (via === 'ws') http(); }, STOP_WS_MS);
    // 안전망(팀장 12/06 18:47 img4 「정지 요청을 보내는 중」 에 머묾): WS · HTTP 어느 답도 이 STOP 을 끝내지 못하면(HTTP 거둠 CANCELED · 주 스레드 밀림) 「보내는 중」 대신 접수 확인 못 함 · 현장 확인. STOP 을 다시 보내지 않음
    setTimeout(() => { const t = get(id).stop; if (t?.n === k && t.phase === 'sending') set(id, { stop: { ...t, phase: 'unsure', at: now() } }); }, STOP_WS_MS + STOP_HTTP_MS + STOP_STUCK_MS);
    mainPump.end(id);   // 주 스레드 길: 한도로 미뤄 둔 움직임이 STOP 뒤에 나가지 않게
    const L = get(id).lease; if (L) sock?.cmd?.(id, L, [0, 0, 0]);   // 워커 펌프에 0 을 먼저(바뀌면 바로 보냄): STOP 글과 이 글 사이에 펌프 틱이 옛 축을 보내지 않게(reviewer 19:57)
    viaWs = send({ t: 'stop', robot: id }, (r) => {
      if (r.ok) { acked = true; clearTimeout(late); return mark({ phase: 'sent', delivered: r.delivered }); }
      if (via !== 'ws') return;
      clearTimeout(late);
      if (r.error?.code === 'NETWORK') http(); else mark({ phase: 'failed', why: say(r.error), code: r.error?.code });
    });
  },
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
};

const version = () => ver;
/** 실시간 저장소가 바뀌면 다시 그림 */
/** 명령 틱이 이만큼 끊기면 에이전트 Core 가 입력 끊김(0.3 s)으로 새 중립을 요구한다 — 화면도 입력 세대를 올린다 */
export const GAP_MS = 300;
/** 서버가 STOP 을 받았지만 붙은 에이전트에 넣지 못함(delivered=false · Codex #536 M1). 에이전트가 끊겼으면 NOT_SENT(W1 #529 · #535 와 같은 문구) */
export const NO_WAY_TEXT = '지금 로봇으로 보낼 길이 없습니다. 리모컨이나 현장에서 멈추세요.';
export const NOT_SENT_TEXT = '연결이 끊겨 정지를 보내지 못했습니다. 다시 연결되면 로봇은 잠긴 상태로 시작합니다. 지금 멈춰야 하면 리모컨이나 현장에서 멈추세요.';
/** delivered=false 인 STOP 의 한 줄(이 STOP 뒤 새 세대 잠금을 보면 없음 — 그때는 로봇 보고를 따른다). 옛 답(칸 없음)은 null */
export const undelivered = (s: Stop | null | undefined, st: ScreenState | null | undefined) =>
  !s || s.delivered !== false || s.latched || (s.phase !== 'sent' && s.phase !== 'fallback') ? null : st?.connection === 'ONLINE' ? NO_WAY_TEXT : NOT_SENT_TEXT;
/** STOP 상태 한 줄: 입력 0 보냄(요청 중) / 정지 요청 접수 / 로봇 정지 확인 / 실패. «로봇 정지 확인»은 이 STOP 뒤 이 소켓에서 받은 새 세대 잠금(rt stop.latched)
 *  + 지금 보고가 ONLINE·잠김·출력(applied) 0·수평 속도 0 + 서버가 stop_applied true 를 알릴 때만(값 없음이면 «확인 안 됨») */
export function stopLine({ stop: p, state: s }: Pick<Live, 'stop' | 'state'>): { tone: Tone; text: string } | null {
  if (!p) return null;
  const why = p.why ? ` (${p.why})` : '';
  if (p.phase === 'failed') return { tone: 'bad', text: `정지 요청 실패 · 현장 확인${why}` };
  if (p.phase === 'unsure') return { tone: 'bad', text: `정지 접수 확인 못함 · 현장 확인${why}` };
  if (p.phase === 'sending') return { tone: 'warn', text: '입력 0 보냄 · 정지 요청 보내는 중' };
  if (stopReach(s) === 'gate') return { tone: 'bad', text: gateStopText(s?.field_gate_reason) };
  const no = undelivered(p, s); if (no) return { tone: 'bad', text: no };
  const reach = stopReach(s);
  if (p.latched && (reach === 'applied' || reach === 'unknown') && s?.connection === 'ONLINE' && s.latched === true && !!s.applied?.length && s.applied.every((v) => v === 0) && s.speed != null && s.speed < 0.05)
    return reach === 'applied' ? { tone: 'ok', text: '로봇 정지 확인 · 잠금·출력 0·수평 속도 0' }
      : { tone: 'warn', text: p.phase === 'fallback' ? STOP_UNKNOWN_TEXT.replace('받음', '받음(대체 경로)') : STOP_UNKNOWN_TEXT };   // 값이 없으면 이 STOP 의 잠금인지 모름(app-lx 08:23)
  return { tone: 'warn', text: `정지 요청 접수${p.phase === 'fallback' ? '(대체 경로)' : ''} · 로봇 정지 확인 대기` };
}
/** 입력 세대(RB-DRIVE-FRESH-PRESS): 화면은 키(e.code)·포인터(pointerId)마다 누른 순간의 세대(current)를 적고, 지금 세대 입력만 명령에 쓴다.
 *  앞 세대에 눌린 입력이 하나라도 아직 눌려 있으면 명령 전체가 0 — 떼었다가 다시 눌러야 한다(손을 뗐는지 추측하지 않음).
 *  sync = 조종권·잠금·stop_gen·연결·넘김·STOP·숨김·bumpInputs 와 화면이 주는 값(설정·ready) 중 하나라도 바뀌면 +1, tick = 마지막으로 보낸 cmd 뒤 GAP_MS 넘으면 +1 */
/** 화면의 키·손가락 기록 밖에서 일어나 모든 입력 세대를 다음 sync 에서 +1 하는 일(RV-429): 직결 명령 틱 공백(phone.ts beat)·조직 설정 바뀜(phone.ts simTune) */
let outer = 0;
/** 로봇마다 cmd 를 실제로 보낸 마지막 때(단조) — 명령 틱 공백 검사의 유일한 기준. 키 누름·화면 이벤트·보내지 못한 전송은 갱신하지 않는다(RV-430 ①) */
const cmdAt = new Map<string, number>();
/** 실시간이 끊겨 보내지 못한 cmd 의 때(12/05): 화면은 살아 있고 연결만 끊김 = 입력 세대를 올리지 않는 기준 */
const cmdTry = new Map<string, number>();
/** 마지막 cmd 를 rt keep 이 보냈는가 · 조종 고리 등록 수 */
const cmdKeep = new Map<string, boolean>(), drivers = new Map<string, number>();
let keeping = false;
export const bumpInputs = () => { outer++; };
/** 맥은 Cmd(Meta) 누른 동안 다른 키의 keyup 을 주지 않을 수 있다 — Meta 를 누르거나 뗄 때·Meta 가 눌린 채 온 키 = 적은 키를 모두 지우고 세대 +1(RV-429 ③) */
export const metaCut = (e: KeyboardEvent) => e.key === 'Meta' || e.metaKey;
export function inputGen() {
  let n = 0, k: unknown[] = [], seen = NaN;   // seen = 이미 +1 한 공백의 기준(같은 공백으로 두 번 올리지 않음)
  return {
    get current() { return n; },
    bump() { return ++n; },
    sync(id: string, extra: unknown[]) {
      // neutral 은 넣지 않음 — 이번 세대 입력으로 중립이 되면 그 입력이 앞 세대가 됨.
      // 연결(connection)도 넣지 않음: 끊겼다 다시 붙으면 누른 채 이어 감(팀장 12/05 · 손 떼기는 STOP · 조종권 경계에만)
      // 이 화면 연결이 끊겨 서버가 조종권을 쥐고 있는 동안(relinking)은 판단 보류 · 같은 조종권이 돌아왔는데 첫 state 전이면 앞 잠금 · stop_gen 그대로(팀장 12/01 · 12/05)
      if (rt.relinking(id)) return n;
      const l = get(id), st = l.state ?? (l.lease && l.lease === k[0] ? { latched: k[1] as boolean | undefined, stop_gen: k[2] as number | undefined } : null);
      const x = [l.lease, st?.latched, st?.stop_gen, l.busy, l.stop?.n, document.visibilityState, outer, ...extra];
      if (x.length !== k.length || x.some((v, i) => v !== k[i])) { k = x; n++; }
      return n;
    },
    /** 명령 공백 검사: id 로봇에 마지막으로 보낸 cmd 뒤 GAP_MS 가 지났으면 +1(그 공백에 한 번). 기준은 바꾸지 않는다 — rt.cmd 가 보낼 때만 */
    // 워커 소켓이어도 같은 GAP_MS(reviewer 19:57): 멈춤 동안 손을 뗐는데 keyup 이 틱 뒤에 줄 서 있으면 이어 간 cmd 가 뗀 키를 다시 보낸다 → 멈춤 뒤에는 새로 눌러야 움직임
    // 12/05: 연결이 끊겨 못 보낸 cmd(cmdTry)도 기준에 넣는다 = 연결 끊김은 세대를 올리지 않고 누른 채 이어 감. 화면 멈춤(rt.cmd 를 아예 못 부름)은 그대로 +1(줄 선 keyup)
    // 다시 붙은 직후(rt.resuming)의 공백은 세대를 올리지 않고 true = 이번 틱은 보내지 않음(그 사이 줄 선 keyup 이 먼저 돌고, 워커 펌프는 300 ms 뒤 스스로 0) · 다음 틱이 지금 누른 것으로 이어 감
    tick(id: string): boolean { const a = cmdAt.get(id), b = cmdTry.get(id), t = a == null && b == null ? Infinity : Math.max(a ?? -Infinity, b ?? -Infinity); if (now() - t > GAP_MS && t !== seen) { seen = t; if (t !== Infinity && rt.resuming(id)) { cmdTry.set(id, now()); return true; } n++; } return false; },
  };
}
export const useRt = () => useSyncExternalStore(rt.subscribe, version);
export const useLive = (id: string) => { useRt(); return get(id); };

/** 서버 목록 값 위에 실시간 state 를 얹는다. 상태를 단정할 수 없으면 unknown(02 F-COM-02):
 *  link = 실시간이 끊김, wait = 이번 연결의 첫 state 전(소켓이 열린 것은 로봇 확인이 아니다),
 *  summary = 구독하지 않는 로봇(운영 관리자에게 남의 로봇) — 목록 요약 값뿐이고 서버의 목록 연결값은 아직 실제가 아니라 확인 안 됨.
 *  끊긴 로봇은 마지막 ONLINE 상태 + 그 시각 */
export function withLive(r: Robot): Robot {
  const entry = live.get(r.id);
  if (entry?.state) r = { ...r, phoneRelay: entry.state.phone_relay ?? null, phoneRelayAt: entry.stateAt, robotInfo: entry.state.robot_info ?? null };
  if (!robots.includes(r.id)) return { ...r, online: false, unknown: 'summary', phoneRelay: null, robotInfo: null };
  if (link.at === 'lost' || link.at === 'denied') return { ...r, online: false, unknown: 'link', phoneRelay: null, robotInfo: null };
  const s = live.get(r.id)?.state;
  if (!s) return { ...r, online: false, unknown: 'wait' };
  if (s.connection === 'ONLINE') return { ...r, online: true, status: s.status, battery: s.battery?.soc ?? null, seenAt: clock() };
  const k = last.get(r.id);
  return { ...r, online: false, status: k?.status ?? r.status, battery: k?.battery ?? r.battery, seenAt: k?.at ?? r.seenAt };
}

// 폰 조종(09 ADR-002 §3 — 02 기능 F-TO-01~05, 03 UX §5.7): 로봇 연결 → 조종(가로, 카메라 전체·양쪽 조이스틱·아래 줄 시트).
// 조종권·잠금·STOP 은 실시간 연결(rt.ts → 관제 서버)만 부른다 — 판정은 서버 중재기. 시뮬 로봇은 폰 ↔ 에이전트 직결(phone.ts·simdrive.tsx).
// 카메라·라이다·뎁스는 서버 drive-media(PC 와 같은 drivemedia.ts · 받기만), 시나리오 제어는 자리만. 키보드(한 배치 · 11-28 17:25): W·↑ 전진, ← / → 옆걸음(조직 옆 상한이 허락할 때), A / D 회전, S·↓ 후진(조직 뒤 상한이 허락할 때 · 손잡이와 같은 규칙). Space = STOP 은 App 공통 층(모든 화면).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { linkInvite, onLinkInvite } from './linkinvite';
import { driveBlock, ownerName, robotStatus, type Holder, type Robot, type Tone, batPct } from './fake';
import { useVoice, useVoiceOn, dropVoiceDrive, voiceAxes } from './voice';
import { PEEK_START, PEEK_TAKE, STOP_PENDING_ACT, stopPending, holderOf, CHIEF_NO_TAKE, CMD_MS, GRANT_TEXT, USE_RECALL, approvalRoute, chiefAsk, durTail, holdWhy, inputGen, simDriveOk, leaseNow, metaCut, rt, runSay, undelivered, useLive, useRt, type LeaseAction, type Live } from './rt';
import { STATUS as RUN_STATUS } from './screens/missionrun';
import { PHONE_HOME, PHONE_SHEETS, PHONE_V4, type SheetId } from './menu';
import { ModeList, P4_SUBS, SubPick, type P4Sub } from './screens/phonev4drive';
import { FallChip } from './go2status';
import { DriveInputNote } from './driveinput';
import { Chip, Scenario, inApp, type Ctx } from './screens';
import { Nearby } from './nearby';
import { AddRobot, ManageRobot } from './pairing';
import { NoRobot } from './screens/norobot';
import { TakeoverAsk } from './screens/takeover';
import { PhoneCheck } from './screens/phonepair';
import { useTheme } from './theme';
import { RobotWakeSwitch } from './screens/voice-guide';
import { useLang } from './lang';
import { simTune, useSim, useTuneSettings } from './phone';
import { LATCH_LINE, UNLOCK_WAIT_LINE, latchLine, unsureStopLine } from './stopcopy';
import { COMBO_BLOCK, DriveView, FeedNone, UNLOCK_WAIT_MS, refusedText, stopConfirmed, allowedAxes, axesOf, command, isSettings, permitted, REAL_WAIT, SIDE_BLOCK, TABLE, tokStick, unknownCombo, type Tok } from './serverdrive';
import { BODY_FAULT, MEDIA_FAULT, closedText, driveFeedText, hasPicture, quietFeed, useDepthFeed, useDriveFeed, useFeedClock, type DriveFeed } from './drivemedia';
import { LidarMap, onBoard } from './lidarmap';
import { useLiveMesh, useLiveSplat } from './livesplat';
import { EmptyArt } from './emptyart';
import type { GaitName, OrgSettings, ScreenAction } from '../../contracts/ts';
import { beforeRun } from './screens/u4/route';
import { goalLine, useGoal } from './goal';
import { useGoalClock } from './screens/u4/goalview';
import { LINK } from './screens/u4/metrics';
import { ADD_MISSION_PC, ADD_MISSION_PC_EN, HomeCard, MissionCards, MissionMap, ROUTE_TITLE, TILT_NO_DAMP_DEG, missionChip, missionOn, routeBlocked, routeWhere, tiltDeg, tiltText, useHomeMap, useMission, useRouteAt, type MapSight } from './screens/u1mission';
import { useScanLive, useScanRunning } from './screens/phonescan';
import { ACTS, ACT_NEED_LEASE, ACT_OFFLINE, BUSY_TEXT, RESTART_ASK, requestLine, RESTART_TEXT_PHONE, stickTok, usePoseActs, useRestartAsk } from './robotact';
import { useActionSay } from './screens/actiontrial';
import { ACT_WAIT, actionTimeoutText } from './actioncopy';
import { api } from './api';
import { STALLED, SimLaunch, field } from './simdrive';
import { resumeAll, resumePlan } from './fleetunlock';
import { GAITS, GAIT_KEYS, GAIT_UNKNOWN, gaitShown, gaitEntering, GAIT_ENTERING, GAIT_NOTE, controlText, gaitKey, useGait } from './gait';
import './drive.css';
import './proto/ui.pv.css';
import './proto/light.pv.css';
import './screens/u1d.css';
import './screens/u1.app.css';
import { SERVER_DENIED_STOP, SERVER_OFF_STOP, STOP_TRIED_DOWN, askShown, giveLabel, remoteWhy } from './proto/u11';
import { HEAT_SAY, HEAT_WORD, heatGroup, heatRed, heatStage, hotJoint, hotJoints, poseLast, type HeatStage } from './proto/u5';
import { VOICE_CMD_SOURCE, inputSource, keyCode } from './padkeys';
import { KIND_NAME, robotKind } from './fleetorder';

/** 동작 접수 뒤 이 시간 안에 결과가 오지 않으면 안내를 바꾼다(W187). */
const ACT_WAIT_MS = 10_000;
/** 잠금 띠 「조종 시작」 뒤 정지 확인을 기다리는 상한(PC 로봇 탭 AUTO_RESUME_MS 와 같은 10 s · 12/07) */
const START_UNLOCK_MS = 10_000;
/** 남은 시간을 그리려고 on 인 동안 0.2 s 마다 다시 그림. 시각은 단조 시계 */
function useNow(on: boolean) {
  const [, tick] = useState(0);
  useEffect(() => { if (!on) return; const i = setInterval(() => tick((n) => n + 1), 200); return () => clearInterval(i); }, [on]);
  return rt.now();
}
const secs = (until: number, now: number) => Math.max(0, Math.ceil((until - now) / 1000));
const pct = (b: number | null) => (b == null ? '' : `${batPct(b)}%`);
const clamp = (v: number) => Math.max(-1, Math.min(1, v));
/** 임무 바탕 3D 를 못 그릴 때(판이 공장 현장 좌표가 아니거나 WebGL · 모형 없음) 「3D」 단추 까닭 */
/** 큰 지도 빈 상태(W80): 판도 라이다도 없을 때 · 3D 칸에 라이다 점이 없을 때 */
/** 영상 거절(drive-media 닫힘 4401 · 4403 · 1008 · 그 밖 다시 붙지 않는 코드 · 실기 · 시뮬 같은 규칙)을 받은 칸인지. 조종 전 큰 지도 화면에는 영상 칸이 없어 그 글을 띠로 보인다(W84 · app-design 16:37) */
const GONE = closedText(9999)!.replace(/ \(코드 9999\)$/, '');
export const feedRefused = (f: DriveFeed) => f.state === 'none' && !!f.why && ([4401, 4403, 1008].map(closedText).includes(f.why) || f.why.startsWith(GONE));
/** 조직 속도 상한 밖 명령(손잡이 · 키) 까닭 한 줄 · PC 서버 경유 조종(serverdrive)과 같은 글 */
export const CAP_BLOCK = '조직 속도 상한을 넘는 명령입니다.';
/** 조종권 요청 창 단추는 마우스·터치로만(F-TO-04 규칙 4): 키보드로 생긴 click 은 detail 0 */
const pointerOnly = (f: () => void) => (e: MouseEvent) => { if (e.detail > 0) f(); };

/** 아무도 조종권을 쥐지 않음(칩 판 「조종」 줄 · 섬에는 띄우지 않음) */
const NO_HOLDER = '조종하는 사람 없음';
function who(h: Holder | null, me: string) {
  if (!h) return NO_HOLDER;
  if (h.type === 'RUN') return '시나리오 실행 중';
  return h.id === me ? '다른 창에서 조종 중(나)' : `${h.name}님 조종 중`;
}
/** 구독 안 하는 로봇은 목록 요약의 조종권자 + 받은 시각. 목록의 null 은 «없음»으로 단정하지 않는다(서버 목록 lease 가 아직 늘 null) */

/** 폰 u1 세로: App 의 정지 결과 띠(.fh-band)를 위 띠 줄(.u1-says) 맨 위 칸에 넣어 한 줄로 쌓는다. 따로 떠 있으면 같은 자리(위 222)의
 *  「서버 연결 안 됨 · 다시 연결」을 덮고 누름까지 가져간다(Codex 715442e0 P2) */
let bandSlot: HTMLElement | null = null;
const slotSubs = new Set<() => void>();
const setBandSlot = (n: HTMLElement | null) => { if (n !== bandSlot) { bandSlot = n; slotSubs.forEach((f) => f()); } };
export const useBandSlot = () => useSyncExternalStore((f) => { slotSubs.add(f); return () => { slotSubs.delete(f); }; }, () => bandSlot);
/** 시안 u1_3 · u1_5: 정지 잠금 중 정지 자리를 Damping(u1_3) · 「다시 시작 · 일어섭니다」(u1_5)가 대신한다. 그동안 App 의 화면 정지 단추는 숨김(Space 정지 · 누름 길은 그대로) */
let swap = false;
const swapSubs = new Set<() => void>();
const setStopSwap = (v: boolean) => { if (v !== swap) { swap = v; swapSubs.forEach((f) => f()); } };
export const useStopSwap = () => useSyncExternalStore((f) => { swapSubs.add(f); return () => { swapSubs.delete(f); }; }, () => swap);
/** 폰 u1 깊이 보기(mai 17:22 결정 7): 오른쪽 줄에 자리를 두지 않고 App 의 ⋯ 메뉴 「깊이 보기」 · 「카메라 보기」 가 조종 화면 큰 보기를 바꾼다. null = 조종 중인 u1 화면이 없음(메뉴에 없음) */
export type DepthCtl = { on: boolean; flip: () => void };
let depthCtl: DepthCtl | null = null;
const depthSubs = new Set<() => void>();
const setDepthCtl = (v: DepthCtl | null) => { if (v !== depthCtl) { depthCtl = v; depthSubs.forEach((f) => f()); } };
export const useDepthCtl = () => useSyncExternalStore((f) => { depthSubs.add(f); return () => { depthSubs.delete(f); }; }, () => depthCtl);
/** 폰 u1 순서 점검(시안 u2_4 · W90 PhoneCheck): App ⋯ 메뉴 「순서 점검」 이 조종 화면 위 점검 겹을 연다(W150 · 끊김 띠 단추는 PC 와 같은 「다시 연결」 이 되어 입구를 ⋯ 로 옮김).
 *  null = 조종 화면이 없음(메뉴에 없음) */
let checkOpen: (() => void) | null = null;
const checkSubs = new Set<() => void>();
const setCheckOpen = (v: (() => void) | null) => { if (v !== checkOpen) { checkOpen = v; checkSubs.forEach((f) => f()); } };
export const useCheckOpen = () => useSyncExternalStore((f) => { checkSubs.add(f); return () => { checkSubs.delete(f); }; }, () => checkOpen);
export const CHECK_MENU = '순서 점검';
/** Damping 첫 누름 안내(시안 u1_3 위 줄 빨간 띠) · Damp 뒤 엎드림(시안 u1_5 노란 띠) · 리모컨 우선(시안 u1_9 노란 띠) */
export const DAMP_HINT = '한 번 더 누르면 엎드려 힘을 뺍니다';
/** 조종권 없이 모드를 고른 뒤(시안 u1_14 확인 창 → 조종권 요청) 조종권을 받지 못함(mai 17:22 결정 3 · 위 줄 띠) */
export const MODE_NO_LEASE = '조종권을 받지 못해 모드를 바꾸지 않았습니다';
export const MODE_LEASE_FIRST = '조종권을 받은 뒤 바꿉니다.';
export const DAMPED_TEXT = '엎드린 뒤 다리 힘을 뺐습니다';
export const REMOTE_BACK = '리모컨을 놓으면 앱으로 돌아옵니다';
/** Damping 이 정지 자리에 나타난 뒤 이 시간 동안은 눌러도 무시(정지를 두 번 누른 손가락이 Damping 으로 이어지지 않게 · 시안 u1_3 「1 초 잠김」) */
export const DAMP_LOCK_MS = 1000;

export function holderText(l: Live, me: string, r: Robot) {
  if (r.unknown === 'summary') return r.holder ? `${who(r.holder, me)}(목록 ${r.listedAt})` : '조종권자 확인 안 됨';
  if (l.lease) return '조종 중(나)';
  if (l.releasing) return '이 창 · 반납 확인 중';
  if (l.busy) return '조종권 넘기는 중';
  if (r.unknown && !l.holder) return '조종권자 확인 안 됨';   // 연결 끊김(4403 포함)·첫 state 전: 비어 있는지 모름
  return who(l.holder, me);
}
function lockChip(l: Live, r: Robot, down = false): { tone: Tone; text: string; keep?: boolean } {
  if (r.unknown === 'summary') return { tone: 'off', text: '확인 안 됨' };
  if (l.failed) return { tone: 'bad', text: '정지 확인 실패' };
  if (l.busy) return { tone: 'warn', text: '정지 확인 중' };
  if (down) return { tone: 'off', text: '리모컨만' };   // 서버 실시간이 끊김(시안 u1_8): 앱 조종 길이 없고 리모컨만 남음
  if (!l.state || l.state.connection !== 'ONLINE') return { tone: 'off', text: '상태 모름' };
  if (l.state.latched !== false) return { tone: 'bad', text: '정지 잠금' };   // 사람 STOP 뒤 상태 이름은 「정지 잠금」 하나(W128 · mai 02:43 · 옛 「정지됨」 · 시안 u1_3 자리)
  if (!l.lease) return { tone: 'off', text: '보는 중' };
  if (l.state.posture?.state === 'SITTING') return { tone: 'warn', text: '앉아 있음', keep: true };   // 서버 SITTING(043a4349) 자세 보고 · 막음 아님(팀장 12/01 00:09 · 거절은 서버 답 글)
  return l.neutral ? { tone: 'ok', text: '조종 중' } : { tone: 'warn', text: '중립 확인 중' };   // 「조종 중」 = 시안 u1_2
}
const NOT_LATCHED = '정지 요청됨 · 로봇이 아직 잠금을 알리지 않았습니다.';
/** STOP 결과 한 줄 — 서버가 받았는지와 로봇이 알린 잠금을 나눠 쓴다. 확인 안 된 «정지됨»은 쓰지 않는다(F-COM-01).
 *  hold = 알림 자리에서 상태가 바뀔 때까지 남길 줄(상태로 정함 · 글 첫 글자로 정하지 않음 · Codex P2):
 *  실패 · 불확실 · 닿지 않음 · 폰 경유만 · 끊겨 모름 · 로봇이 잠금을 아직 안 알림(wait) · 출력 확인 안 됨 · 출력 남음.
 *  지나감 = 보내는 중 · 서버 접수 뒤 로봇 보고 기다림 · 대체 경로 접수 · 잠금과 멈춤 출력 확인 */
type StopLine = { text: string; hold: boolean; wait?: boolean; /** 사람 STOP 확인된 잠금(잠금 · 출력 0) */ latched?: true };
function stopLine(r: Robot, l: Live): StopLine {
  const s = l.stop, st = l.state, go = (text: string) => ({ text, hold: false }), keep = (text: string) => ({ text, hold: true });
  if (!s) return go('');
  if (s.phase === 'sending') return go(`■ ${r.name} 정지 요청을 보내는 중입니다.`);
  if (s.phase === 'failed') return keep(`▲ ${r.name} 정지 요청을 보내지 못했습니다. ${s.why ?? ''} 현장에서 로봇을 직접 멈추세요.`);
  if (s.phase === 'unsure') return keep(`▲ ${r.name} 정지 요청을 보냈지만 서버 접수를 확인하지 못했습니다. 현장에서 로봇을 직접 멈추세요.`);   // 까닭(응답 없음 · 5xx 일반 글)은 같은 뜻이라 붙이지 않음(W173)
  const no = undelivered(s, st); if (no) return keep(`▲ ${r.name} ${no}`);
  // 대체 경로로 보낸 뒤에는 다시 연결되어 요청 뒤 state 가 와야 로봇 확인을 본다
  if (s.phase === 'fallback' && !(st && l.stateAt > s.at)) return go(`■ ${r.name} 정지 요청됨(대체 경로) · 실시간 연결이 끊겨 로봇 확인은 보이지 않습니다. 현장을 확인하세요.`);
  if (!st || l.stateAt <= s.at) return go(`■ ${r.name} 정지 요청됨 · 서버가 받았습니다. 로봇 확인을 기다립니다.`);
  if (st.phone_relay && (st.connection !== 'ONLINE' || st.latched === null || st.applied === null))
    return keep(`▲ ${r.name} 정지 요청됨 · 폰 경유 자료는 받았지만 직접 로봇 보고로 정지를 확인하지 못했습니다. 현장을 확인하세요.`);
  if (st.connection !== 'ONLINE') return keep(`▲ ${r.name} 정지 요청 뒤 로봇 연결이 끊겼습니다. 지금 상태는 알 수 없습니다. 현장을 확인하세요.`);
  if (!st.latched) return { text: `■ ${r.name} ${NOT_LATCHED}`, hold: true, wait: true };
  // applied 가 비었거나 없으면 출력 보고가 없는 것(현장 승인 관문이 닫힌 에이전트는 latched · applied [] 만 보냄). [].every 는 참이라 따로 거른다
  if (!st.applied?.length) return keep(unsureStopLine(r.name));   // 「멈춤 확인 안 됨」 카드 글(W59 · 팀장 12:01 · 띠가 카드로 그림)
  return st.applied.every((v) => v === 0) ? { ...go(`${r.name} ${LATCH_LINE}`), latched: true }   // W181: 옛 「■ …」 출력 보고 글(개발자 말) → 잠금 한 줄
    : keep(`▲ ${r.name} 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.`);
}
export const stopText = (r: Robot, l: Live) => stopLine(r, l).text;
/** 알림 자리에서 상태가 바뀔 때까지 남길 정지 줄(stopLine 의 hold) · 알림 쪽은 data-persist 속성만 본다 */
export const stopHold = (r: Robot, l: Live) => stopLine(r, l).hold;
/** 서버가 받았고 그 뒤 state 도 왔는데 로봇이 아직 잠금을 알리지 않음 = 시안 u1_7 「명령이 닿지 않았습니다」 */
export const stopWaiting = (r: Robot, l: Live) => !!stopLine(r, l).wait;
/** 정지 잠금 확인됨(폰 섬 = PC 와 같은 LATCH_LINE 한 줄 · W133 mai 03:56) */
/** 서버 PHONE_DIRECT_REQUIRED 글(실기 서버 경유 조종이 꺼짐). 이 화면이 곧 폰이라 폰 4 판은 「현장 폰에서」 대신 지금 할 일(mai 12/03 판정 2 · 3) */
/** 폰 4 판 장애물 섬 문장(거리 · 방향 자료 없음 · 계약 밖 값을 지어내지 않음) */
export const OBSTACLE_LINE = '앞에 장애물이 있어 경로가 막혔습니다. 조종해서 돌아가 주세요.';
export const SERVER_PHONE_DIRECT = '실기 조종·STOP은 현장 폰에서 직접 하세요.';
/** PC 로봇 탭(robotu4 GOTO_PREV · GOTO_NEXT · gotoSent · PLAY_NONE · UNLOCK_WAIT · RESUME_NEUTRAL)과 같은 글. robotu4 는 폰에서 늦게 불러 여기 같은 글을 둠 */
export const GOTO_PREV = '이전 지점', GOTO_NEXT = '다음 지점', PLAY_NONE = '멈춘 임무가 없습니다', UNLOCK_WAIT = '로봇 정지 확인 뒤 누를 수 있습니다', RESUME_NEUTRAL = '조종 키 · 손잡이에서 손을 뗀 뒤 재개할 수 있습니다';
export const gotoSent = (n: number) => `${n} 번 지점으로 보냈습니다`;
export const PHONE_DIRECT_V4 = '이 로봇은 서버를 거친 조종이 꺼져 있습니다. 리모컨으로 조종하세요.';
export const stopLatched = (r: Robot, l: Live) => !!stopLine(r, l).latched;

/** 끝내기(머리줄·조종 판 같은 길): 입력 0 → 조종권 반납(확인은 rt releasing, 확인되면 App 이 로봇 연결로). 조종권이 없으면 바로 로봇 연결 */
/** D11 조종권 단추 글(서버 lease_actions → 글). none 은 단추 없음 */
export const LEASE_LABEL: Partial<Record<LeaseAction, string>> = { request: '조종권 요청', cancel: '요청 취소', recall: '조종권 회수', return: '돌려주기' };
/** 단추 하나 = 서버가 준 동작 하나. 회수 · 돌려주기 전에는 내 입력 0(조종권이 내게 있을 때) */
export function leaseGo(id: string, a: LeaseAction, neutral?: () => void) {
  if (a === 'request') return rt.askDuration(id);   // A4: 기간을 고른 뒤 보냄
  if (a === 'cancel') return rt.cancel(id);
  if (rt.get(id).lease) { neutral?.(); rt.cmd(id, [0, 0]); }   // 누르던 손잡이 · 키도 버림(다시 눌러야 · PC d.zero 와 같음 · Codex P2)
  if (a === 'recall') rt.recall(id); else if (a === 'return') rt.giveBack(id);
}
/** 폰 4 판 「뒤로」: 조종권을 쥔 채 누름 = 반납이 확인된 뒤에만 홈(App 반납 효과가 읽음). 거절 · 실패면 조종 화면에 남아 STOP · 다시 시도가 보임(Codex 12/03 P1) */
export const v4Back = { id: '' };   // 반납을 보낸 로봇(App 반납 효과가 읽고 비움). 내 조종권 · 반납 대기가 모두 없으면 뒤로는 이 값과 상관없이 홈(Codex 12/03 r2 P2: 거절 뒤 남은 값이 재로그인 뒤 뒤로를 막던 것)
export function endDrive(id: string, go: Ctx['go']) {
  const l = rt.get(id);
  if (l.releasing) return;
  rt.cmd(id, [0, 0]);
  if (l.lease) rt.release(id); else go('drive');
}
/** 실기 조종 안내: 비례가 아니라 켜짐/꺼짐 */
/** 내가 띄운 사용자 시뮬(목록 sim · demo 아님) 손 조종 = serverdrive axesOf(시뮬) 하나: 공용 식 apps/contracts/teleop.ts ·
 *  표에 없는 조합도 막지 않음(fe299a01 · 조합은 정책 몫) · 상한 검사 allowedAxes. 실기 · 데모 로봇은 고정 명령표(command · permitted · 실기 천장)
 *  (W52 · 팀장 11:21 「데모도 실제 로봇」 · 서버 realtime.py:186 은 화면 축을 그대로 받음 app-lx 11:27) */
export const DEMO_RULE: { mark: boolean } = { mark: true };   // 후진 · 옆걸음 「시험 기능」 표시 — 팀장 확인 대기(app-lead 11-28 23:12)
/** 키 → 손잡이와 같은 입력 부호: 앞 +1 · 뒤 -1 · 왼 옆 +1 · 오른 옆 -1 · 왼 돌기 +1(실기 화면 손잡이 표시용) */
export const keyInput = (keys: Tok[]) => { const [vx, vy, wz] = command(keys); return { f: Math.sign(vx), s: Math.sign(vy), t: Math.sign(wz) }; };
/** 사용자 시뮬 키 → 화면 손잡이 자리(axesOf 가 보내는 것과 같은 tokStick) */
const demoKin = (keys: Tok[], o: Partial<OrgSettings> | null) => { const [f, s, t] = tokStick(keys, o, true); return { f, s, t }; };
/** 사용자 시뮬 후진 · 옆걸음 표시(app-lx 11-28 22:59 · DEMO_RULE.mark · 데모 로봇은 실기 식이라 이 표시 없음 W52) */
export const DEMO_EXP = '시험 기능 · 후진과 옆걸음은 시뮬에서 시험 중입니다.';
export const REAL_STICK = '실기는 손잡이를 30 % 넘게 밀면 정해진 속도로 움직입니다. 한 손잡이는 큰 쪽 한 방향만 보냅니다.';
export { REAL_WAIT };
/** 설정을 모를 때 입력이 0 이 되는 순간만 뜨는 작은 알약(시안 밖 · 새로 그림 · app-lead 11-28 22:26). 10 초 넘게 모르면 위 띠 REAL_WAIT */
export const REAL_WAIT_PILL = '설정 확인 중 · 입력 0';
const RELEASING = '조종권 반납을 확인하는 중입니다. 확인되면 다시 누르세요.';

/** 폰 범위 = «내 로봇»(mai 11/30 17:58): 폰 로봇 연결 목록에는 시뮬 시작 카드가 없다(PC 는 그대로).
 *  시뮬 카드를 거쳐 들어가는 옛 시험만 setup.ts 의 전역 __fhPhoneSim 으로 이 길을 연다. 앱 빌드는 MODE 가 'test' 가 아니라 이 조건이 통째로 빠진다 */
const phoneSimForTest = () => import.meta.env.MODE === 'test' && (globalThis as { __fhPhoneSim?: boolean }).__fhPhoneSim === true;

export function Drive(c: Ctx) {
  return c.open ? <Screen {...c} /> : <Connect {...c} />;
}

/** W167(run15): 아래 띠 줄(.u1-says · 위 64 부터 아래로 쌓임) 아래끝 + 8 → 조종 틀(.u1d) 변수 --u1-says-b. 「지도 없음」 카드 칸이 그 아래에서 시작(u1.app.css)
 *  · 노란 안내가 카드 그림 윗부분을 35 px 가리던 것. 띠 줄이 비면 0(화면 전체 가운데 그대로). 띠가 늘고 줄면 ResizeObserver 로 다시 잼 */
function useSaysFloor() {
  const ro = useRef<ResizeObserver | null>(null);
  return useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect(); ro.current = null;
    const notices = el?.parentElement, host = notices?.parentElement; if (!el || !notices || !host) return;
    const put = () => { const r = el.getBoundingClientRect(); host.style.setProperty('--u1-says-b', r.height > 0 ? `${Math.ceil(r.bottom - host.getBoundingClientRect().top + 8)}px` : '0px'); };
    put();
    if (typeof ResizeObserver !== 'undefined') {
      ro.current = new ResizeObserver(put);
      ro.current.observe(el);
      ro.current.observe(notices);
    }
  }, []);
}

/** 로봇 연결(ADR-002 §3.2): 위 = 내 로봇 목록 → [연결](조종 화면), 못 하면 [보기만] + 이유. 아래 = 시뮬 로봇 띄우기(simdrive.tsx — 직결)
 *  «+ 로봇 연결하기»: 연결된 실기가 없으면 목록 위에 크게, 있으면 목록 아래 작게 → 앱 안은 고르기: «새 로봇 추가»(운영 관리자 — pairing.tsx, ROBOT-PAIRING) · «주변 로봇 찾기»(nearby.tsx).
 *  앱 밖은 고를 것이 «새 로봇 추가»뿐(단추도 운영 관리자만)이라 메뉴 없이 바로 새 로봇 추가(RB-EASY-PAIR).
 *  총괄도 로봇을 붙인다(11/28 · 서버 #544). 내가 담당인 실기 카드에는 «관리», 총괄이 보는 남 담당 실기는 2 차 전이라 까닭 한 줄 */
export function Connect(c: Pick<Ctx, 'user' | 'robots' | 'go'> & Partial<Pick<Ctx, 'refresh' | 'cancel' | 'phone'>> & { borrowable?: readonly Robot[]; logout?: () => void }) {
  useRt();
  const s = useSim(), light = useTheme()[1];
  const [view, setView] = useState<'menu' | 'pair' | 'nearby' | null>(null), app = inApp();   // 운영 관리자 · 총괄 모두 붙임(11/28)
  // 앱 열기 QR 초대(wifilink-1202)가 오면 로봇 추가 화면을 연다(그 안에서 PC 와 짝 맺기)
  useEffect(() => { const go = (v: unknown) => { if (v) setView('pair'); }; go(linkInvite()); return onLinkInvite(go); }, []);
  const [simWant, setSimWant] = useState(false);   // 로봇 없음 화면(u13_4)의 «시뮬 로봇 띄우기» → 아래 시뮬 띄우기 칸
  const [lists, setLists] = useState(false);   // 로봇 없음 화면(u13_4)의 «조종권을 요청할 수 있는 로봇» → 옛 목록 화면(요청 목록 · 시뮬)
  const live = c.robots.some((r) => (!r.sim || r.demo === true) && (r.online || !!r.unknown));   // 상태 모름(실시간 끊김·첫 상태 전)은 «연결 없음»으로 단정하지 않는다 — 깜빡임 방지
  const add = (pri: boolean) => <button type="button" className={`btn${pri ? ' pri' : ''}`} onClick={() => setView(app ? 'menu' : 'pair')} data-robot-connect>+ 로봇 연결하기</button>;
  const refresh = c.refresh ?? (() => {});
  // 폰 · 로봇 0대 · 시뮬도 고르기 단계에 아무것도 없으면 시안 u13_4. 시뮬을 띄우는 중 · 띄운 시뮬 · 정리할 자리가 있으면 그 칸이 보이는 옛 배치.
  // 조종권을 요청할 남의 로봇이 있어도 시안 카드가 먼저(u13_4 재검 W25) · 그 목록은 카드 아래 한 줄로 연다
  const bare = !!c.phone && !c.robots.length && view === null && !simWant && !lists && !s.real && s.step === 'pick' && !s.mine.length && !s.cleanup.length;
  const borrowN = c.borrowable?.length ?? 0;
  if (bare) return <NoRobot role={c.user.role} light={light} add={() => setView(app ? 'menu' : 'pair')} sim={() => setSimWant(true)} borrow={borrowN ? { n: borrowN, open: () => setLists(true) } : undefined} logout={c.logout} />;
  return <>
    {view === 'nearby' || (s.real && s.step !== 'drive') ? <Nearby robots={c.robots} close={() => setView(null)} />
      : view === 'pair' ? <AddRobot user={c.user} mine={c.robots.map((r) => r.id)} names={c.robots.map((r) => r.name)} close={() => setView(null)} refresh={refresh} cancel={c.cancel} />
      : view === 'menu' ? <section className="lv-card" style={{ flexBasis: '100%' }} aria-label="로봇 연결하기">
        <div className="fh-row"><h2 className="fh-grow">로봇 연결하기</h2><button type="button" className="btn" onClick={() => setView(null)}>닫기</button></div>
        <button type="button" className="btn pri" onClick={() => setView('pair')} data-pair-start>새 로봇 추가</button>
        <span className="lbl">폰에 뜬 QR 을 로봇 앞 카메라에 보여 주면 등록됩니다. 로봇이 말해 주는 6자리 코드로도 됩니다. 다시 설치한 로봇도 여기서 다시 연결합니다.</span>
        {app ? <button type="button" className="btn" onClick={() => setView('nearby')}>주변 로봇 찾기</button>
          : <p className="lv-note" data-robot-connect-note>주변 로봇 찾기(Wi-Fi·블루투스)는 FOOTHOLD Android 앱에서만 됩니다 · 브라우저는 블루투스·같은 망 기기를 찾을 수 없습니다.</p>}
      </section>
      : <section className="lv-card" style={{ flexBasis: '100%' }} aria-label="내 로봇">
      <h2>내 로봇</h2>
      {/* 한 사실은 한 곳: 남 담당 실기 관리(2 차) 까닭은 카드마다가 아니라 목록 머리 아래 한 번 */}
      {!live && add(true)}
      {c.robots.length ? <ul className="dv-cards">{c.robots.map((r) => <Card key={r.id} c={c} r={r} refresh={refresh} />)}</ul>
        : <p className="lv-note">{c.user.role === 'ORG_ADMIN' ? '로봇이 없습니다. + 로봇 연결하기를 누르고 폰에 뜬 QR 을 로봇 앞 카메라에 보여 주세요. 로봇이 말해 주는 6자리 코드로도 됩니다.' : '담당 로봇이 없습니다. + 로봇 연결하기를 누르고 폰에 뜬 QR 을 로봇 앞 카메라에 보여 주세요. 로봇이 말해 주는 6자리 코드로도 됩니다.'}</p>}
      {live && add(false)}
    </section>}
    {view === null && !s.real && !!c.borrowable?.length && <section className="lv-card" aria-labelledby="borrow-robots" style={{ flexBasis: '100%' }}>
      <h2 id="borrow-robots">조종권을 요청할 수 있는 로봇</h2>
      <ul className="dv-cards">{c.borrowable.map((r) => <li className="card dv-card" key={r.id}>
        <button type="button" className="btn" data-borrow-pick={r.id} onClick={() => c.go('drive', r.id)}><span translate="no">{r.name}</span></button>
        <span className="lbl">{ownerName(r)}</span>
      </li>)}</ul>
    </section>}
    {(!c.phone || phoneSimForTest()) && <SimLaunch me={c.user.id} />}
  </>;
}

export function BorrowRequest({ robot, back }: { robot: Robot; back: () => void }) {
  const l = useLive(robot.id), now = useNow(!!l.outgoing || l.cooldown > rt.now());
  const action = l.outgoing ? 'cancel' : leaseNow(robot);
  const waiting = requestLine(l, now), disconnected = rt.link().at !== 'open';
  const note = disconnected ? '서버와 연결이 끊겼습니다' : l.notice || waiting;
  return <section className="lv-card" aria-labelledby="borrow-robot" style={{ flexBasis: '100%' }}>
    <h2 id="borrow-robot" translate="no">{robot.name}</h2>
    <p className="lv-note">{ownerName(robot)}</p>
    {note && <p className="lv-note" role="status" data-borrow-status>{note}</p>}
    {(action === 'request' || action === 'cancel') &&
      <button type="button" className={`btn${action === 'request' ? ' pri' : ''}`} data-borrow-lease={action}
        disabled={disconnected || !!l.outgoing?.canceling || (action === 'request' && l.cooldown > now)}
        onClick={() => leaseGo(robot.id, action)}>{LEASE_LABEL[action]}</button>}
    <button type="button" className="btn" data-borrow-back onClick={back}>로봇 연결</button>
  </section>;
}
/** 담당 로봇 0대 안내(운영 관리자) */
export const NO_ROBOT = '담당 로봇이 없습니다. + 로봇 연결하기로 로봇이 말해 주는 코드를 넣어 로봇을 등록하세요.';
function Card({ c, r, refresh }: { c: Pick<Ctx, 'user' | 'go' | 'cancel'>; r: Robot; refresh: () => void }) {
  const why = driveBlock(c.user, r), id = `why-${r.id}`, l = rt.get(r.id), rel = l.releasing, own = !r.sim && (r.owner === c.user.id || (c.user.role === 'ORG_ADMIN' && !!r.owner));   // 관리 = 담당 또는 총괄(A9 · 서버 ROBOT_WRITE)
  const [manage, setManage] = useState(false);
  // 서버 실시간 끊김(unknown 'link' · W164 · GATE 8c0d0132): 위 띠 한 줄(「서버 연결 끊김 · 정지는 리모컨으로」)이 말함 → 카드는 끊김 글(까닭 · 「상태 모름」 · 「조종권자 확인 안 됨」)을 쓰지 않고
  //  마지막으로 받은 이름 · 배터리 줄을 흐리게(data-dim). 상태 칩은 뺌: 목록의 옛 상태(「정지 잠금」 등)를 끊긴 동안 보이면 확인 안 된 정지를 말하게 됨(F-COM-01 · realconnect d2).
  //  조종권자는 끊길 때 비워져 모르므로 줄을 뺌. 서버는 살아 있고 로봇만 모름(wait · summary)은 글 그대로
  const down = r.unknown === 'link';
  return <li className="card dv-card" data-dim={down ? '' : undefined}>
    <div className="fh-row"><b translate="no">{r.name}</b>{r.sim && !r.demo && <Chip tone="off" text="시뮬" />}{!down && <Chip {...robotStatus(r)} />}<FallChip x={r} /><span className="mono">{pct(r.battery)}</span></div>
    {!down && <span className="lbl">{holderText(l, c.user.id, r)}</span>}
    {rel && <div className="fh-row" role="status" data-releasing><span className="fh-why">{rel.why ? `조종권 반납을 확인하지 못했습니다. ${rel.why}` : RELEASING}</span>
      {rel.why && <button type="button" className="btn" onClick={() => rt.release(r.id)}>다시 시도</button>}</div>}
    {r.sim && r.demo !== true && r.owner !== c.user.id ? <span className="lbl" data-sim-card>띄운 사람만 조종할 수 있는 시뮬 로봇입니다.</span>   // 내가 띄운 시뮬은 실기처럼 「연결」(서버 경유 · 시뮬 = 실기)
      : <><button type="button" className={`btn${why ? '' : ' pri'}`} aria-describedby={why && !down ? id : undefined} onClick={() => c.go('drive', r.id)}>{why ? '보기만' : '연결'}</button>
        {why && !down && <span id={id} className="fh-why" data-why>{why}</span>}</>}
    {/* 실기 관리 메뉴: 담당 또는 총괄(A9). 담당 바꾸기는 총괄만 */}
    {own && <>
      <details className="dv-fold" onToggle={(e) => setManage(e.currentTarget.open)}><summary className="btn">관리</summary>{manage && <ManageRobot r={r} admin={c.user.role === 'ORG_ADMIN'} refresh={refresh} cancel={c.cancel} />}</details></>}
  </li>;
}

/** 아래 줄 시트(조종 화면 위에 열림 — 화면은 그대로, STOP 이 있는 머리줄은 덮지 않음) */
export function Sheet({ title, close, children, act }: { title: string; close: () => void; children: ReactNode; act?: boolean }) {
  return <section className="fh-sheet" role="dialog" aria-label={title} data-sheet data-act-sheet={act || undefined}>
    <div className="fh-row"><h2 className="fh-grow">{title}</h2><button type="button" className="btn" onClick={close}>닫기</button></div>
    {children}
  </section>;
}
const Later = ({ text }: { text: string }) => <p className="lv-note">준비 중입니다. {text}</p>;
const SHEET: Record<SheetId, (c: Ctx) => JSX.Element> = {
  scenario: (c) => <Scenario {...c} />,
  goal: () => <Later text="지도 위에 목표를 찍어 보내는 기능은 다음 단계에서 열립니다." />,
  policy: () => <p className="dv-note" data-gait-wait>조종 시작 뒤 걷기 모드를 바꿀 수 있습니다. {GAIT_KEYS}</p>,   // 조종 중이면 Screen 이 걷기 모드 칸을 그린다(u03)
};

/** 물리 키(e.code) → 방향. 누른 키는 e.code 마다 누른 순간의 입력 세대로 적는다(rt inputGen) */
export const KEY: Record<string, string> = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', KeyD: 'r', ArrowLeft: 'sl', ArrowRight: 'sr' };
const held = (keys: Map<string, number>, d: string) => [...keys.keys()].some((c) => KEY[keyCode(c)] === d);
/** 누른 키 → 서버 명령표 낱말. 표에 없는 조합이면 0 + COMBO_BLOCK · 상한 밖이면 0 + 까닭(손잡이와 같은 규칙) */
const TOK = { f: 'up', b: 'down', l: 'rotl', r: 'rotr', sl: 'left', sr: 'right' } as const;
const keyToks = (keys: Map<string, number>) => [...new Set([...keys.keys()].map((c) => TOK[KEY[keyCode(c)] as keyof typeof TOK]).filter(Boolean))];

/** F-TO-02~05: 조종 화면 */
function Screen(c: Ctx) {
  // 데모 = 실기처럼 서버 경유(목록 server_drive 는 늘 거짓 · app-lx 11-28 22:41). 내가 띄운 시뮬도 같은 길(시뮬 = 실기 · lead 09:01):
  // 시뮬 입력(teleopCaps 시뮬 천장 · 공용 식) · 조작 설정 받기 · 영상 구독. 이 뜻에서 demo = 「서버 경유 시뮬 입력」 (Codex c5c42222 P1)
  const r = c.robot, me = c.user.id, l = useLive(r.id), mine = !!l.lease, link = rt.link().at;
  const demo = !!r.sim && (r.demo === true || r.owner === me || mine), real = (!!r.serverDrive && !r.sim) || demo;
  // simIn = 시뮬 축 식(teleop · 시뮬 천장 · 조합 막지 않음): 사용자 시뮬 · 데모 둘 다(데모 몸도 시뮬 · 서버가 시뮬 상한으로 봄 · 팀장 12/02 15:20 대각선, PC serverdrive 와 같음)
  const simIn = demo;
  const simGate = r.sim === true && r.demo !== true;   // 시뮬 조종 관문(simDriveOk · 결정 81)은 사용자 시뮬만 · 데모는 실기처럼 조종권 흐름(W52)
  const settings = useTuneSettings(), settingsRef = useRef(settings); settingsRef.current = settings;
  // got = 이 화면이 조직 설정을 받음. 받기 전(앞 화면이 남긴 값 포함)·못 받으면 실기 입력은 0 — 서버가 상한 밖이라 거절·STOP 하지 않게
  const [got, setGot] = useState(false), gotRef = useRef(got); gotRef.current = got;
  const [check, setCheck] = useState(false);   // 시안 u2_4 「순서 점검」(W90 PhoneCheck) · 입구 = App ⋯ 메뉴(useCheckOpen · W150)
  useEffect(() => { const f = () => setCheck(true); setCheckOpen(f); return () => setCheckOpen(null); }, []);
  const [view, setView] = useState<'rgb' | 'depth' | 'map' | 'lidar' | '3d'>('rgb');   // lidar = 작은 칸 라이다를 누름(맞바꿈 · 팀장 12/03 06:44)   // 큰 보기: 카메라 ↔ 지도(시안 u1_2 「지도로」). 깊이는 오른쪽 줄이 아니라 ⋯ 메뉴 「깊이 보기」(mai 17:22 결정 7 · useDepthCtl)
  // 임무 전에도 「지도로」 는 시안 u1_2 그대로(mai 17:22 결정 2 · 시안이 W48 팀장 11:02 「임무 전은 지도 탭을 뺀다」 보다 먼저). 임무 없는 큰 지도는 있는 판만, 없으면 「지도 없음」(useHomeMap · mapNone)
  const scanLive = useScanLive(r.id);   // 몰며 스캔 겹이 스캔 중(시안 u14_2 칩 「지도 스캔 중」 · 「지도로」)
  const scanRun = useScanRunning(r.id);   // 칩 글만 단계에 맞춤(W172): 「지도 스캔 중」 = RUNNING 만 · 시작 · 저장 중은 「지도 스캔」(상태는 겹 가운데 한 줄 · phonescan 칩과 같은 규칙)
  const noMap = beforeRun(r, l.state?.run) && !scanLive;   // 임무 전: 작은 칸은 라이다(판 없음). 「지도로」 는 시안 u1_2 처럼 늘 있고 큰 지도는 다음 일 판 → 승인 판 → 라이다 → 지도 없음 차례(useHomeMap)
  // 카메라 · 라이다 · 뎁스(시안 u1_2): PC 로봇 탭과 같은 서버 drive-media 를 받기만. 서버 경유 실기 · 데모만 연다. 뎁스는 고른 동안만
  // 보기 구독은 조종 관문(server_drive_allowed)과 떼어 둔다(s20 · Codex P2 17:50): 실기 · 데모면 늘 연다 · 조종만 막는다
  const see = r.sim !== true || demo;
  // 폰 4 판 작은 칸 보기(팀장 12/03 07:48 · PC f09e58b89 와 같은 규칙): 큰 칸은 늘 카메라 기본 · 고르개는 작은 칸만 고름 · 작은 칸 누름 = 맞바꿈
  const [subPick, setSubPick] = useState<P4Sub | null>(null), [modeOpen, setModeOpen] = useState(false);
  // 4 판 작은 칸 보기(mai 09:05): 3D 는 늘(지도 없는 로봇도 · PC 로봇 탭 뒤 2 m 3D) · 라이다는 3D 점 판(바닥 · 모형 · 빈 칸 없음) · 깊이는 서버가 보내는 실기만 · 지도는 승인 판이 있을 때만
  // 깊이 = 시뮬도(PC 로봇 탭과 같은 몸 깊이 · 점검 1946) · 지도 = 임무 전이라도 로봇이 선 승인 판이 있으면(PC 임무 전 지도와 같음 · 점검 1946)
  const atMap = !!(l.state?.location ?? r.location)?.map_version_id;
  // 실기는 지도 · 위치가 없어도 「지도」 를 늘 연다(팀장 · Codex final5b): 큰 지도 칸이 빈 3D(Go2 원점 · 3DGS 배경 · mapNone)로 열림. 시뮬 · 데모는 옛 규칙
  const subHas: P4Sub[] = (['lidar', 'depth', 'map', '3d'] as P4Sub[]).filter((v) => v !== 'map' || !noMap || atMap || !r.sim);
  const subv: P4Sub = subPick && subHas.includes(subPick) ? subPick : '3d';
  const fs = { rgb: useDriveFeed(r.id, 'rgb', see, !!r.sim, r.demo === true), lidar: useDriveFeed(r.id, 'lidar', see, !!r.sim, r.demo === true), depth: useDepthFeed(r.id, see && (!r.sim || view === 'depth' || (PHONE_V4.on && subv === 'depth' && view === 'rgb')), !!r.sim, r.demo === true) };   // 실기 = 라이다 · 깊이 늘 받음(RB13 · 작은 칸에 무엇을 골랐든)
  useFeedClock(see);   // 시뮬은 drivemedia simMedia 가 켜질 때만(S9)   // 판이 멈춰도(소켓은 열림) 2 초 뒤 «마지막 그림» — PC 와 같은 시계
  const [mview, setMview] = useState<MapSight>('follow'), [fit, setFit] = useState(true), [can3, setCan3] = useState(false);   // fit = 처음 열 때 맞춤(로봇 · 길 · 지점 · 출입 금지가 다 들어옴 · 조정 15:32) · 고르개를 누르면 끝   // 바탕 지도 시점(시안 u1_1 왼쪽 고르개) · can3 = 이 판을 현장 3D 로 그릴 수 있음(MissionMap on3d). 3D 인데 현장 3D 가 없으면 라이다 3D(W80 · GATE 5553bd8e)
  const [ask, setAsk] = useState<string | null>(null);   // 시나리오 일시정지 확인창(F-TO-03, 03 §2 U10) = 그 창을 연 임무 run_id(다른 임무 B 에는 다시 뜨지 않음 · Codex P2 17:30)
  const [back, setBack] = useState(false), [side, setSide] = useState(false), [combo, setCombo] = useState(false);   // combo = 표에 없는 키 조합을 누르는 중   // side = 옆걸음 키를 누르는 중(막혔으면 까닭 한 줄)
  const [sheet, setSheet] = useState<SheetId | null>(null);   // 아래 줄 시트(조종권은 그대로, 입력은 0으로)
  const [chip, setChip] = useState(false), themeLight = useTheme()[1], en = useLang() === 'en';   // chip = 로봇 칩 펼침(시안 u1_10)
  const [routeShut, setRouteShut] = useState('');   // 길 막힘 띠(시안 u3_1 · W177)를 닫은 실행 id
  const [tempShut, setTempShut] = useState<HeatStage | null>(null);   // 관절 온도 띠(시안 u3_2)를 닫은 단계 · 그 단계 이하는 다시 띄우지 않음
  // 「다시 시작」 확인 창(u4_10 글): 연 때의 stop_gen · 조종권에 묶음(robotact useRestartAsk · reviewer H1)
  const restart = useRestartAsk(() => { const x = rt.get(r.id); return { mine: !!x.lease, latched: x.state?.latched, gen: x.state?.stop_gen, lease: x.lease }; });
  const [actMsg, setActMsg] = useState(''), [pending, setPending] = useState<string | null>(null), tm = useRef(0);   // 동작 까닭 · 결과 한 줄(2.6 초) · 접수된 요청 id
  const goalNow = useGoal(r.id), goalRow = goalLine(goalNow);   // 목표점 한 줄(W119 · 섬과 같은 글)
  useGoalClock(goalNow);
  // 접수된 동작(pend)은 결과가 올 때까지 「결과를 기다리고」 한 줄을 남기고, ACT_WAIT_MS 안에 결과가 없으면 「결과를 받지 못했습니다」 한 줄 뒤 사라짐(결과 없이 사라지지 않게 · W187)
  const pend = useRef<{ at: number; action: ScreenAction['action'] } | null>(null);
  const acceptAct = (id: string | undefined, action: ScreenAction['action']) => {
    pend.current = id ? { at: rt.now(), action } : null;
    setPending(id ?? null);
    say(ACT_WAIT);
  };
  const finishAct = () => { pend.current = null; setPending(null); };
  const after = () => {
    const act = pend.current; if (!act) return setActMsg('');
    const left = act.at + ACT_WAIT_MS - rt.now();
    if (left > 0) { setActMsg(ACT_WAIT); tm.current = window.setTimeout(after, left); return; }
    finishAct(); say(actionTimeoutText(act.action));
  };
  function say(m: string) { setActMsg(m); clearTimeout(tm.current); tm.current = window.setTimeout(after, 2600); }
  const voiceGate = () => ({ ready: !!(readyRef.current && real && gotRef.current && isSettings(settingsRef.current)), gen: gen.current });
  const talk = useVoice(r.id, say, !r.sim, voiceGate), voiceOn = useVoiceOn();
  const res = l.state?.action_result;
  useActionSay(res, pending, finishAct, say);   // 결과 · 앞 단계(PREPARING) 글(app-lx 01:12)
  useEffect(() => () => clearTimeout(tm.current), []);   // 「다시 시작」 확인 창(시안 u4_10 과 같은 글) · 일어서기만 잠금 해제를 보낸다
  // 입력 세대(rt inputGen): 키(e.code)·스틱 손가락마다 누른 순간의 세대. 잠김·해제·조종권·시트/⋯·blur/숨김·STOP·설정·ready 가 바뀌면 +1.
  // 앞 세대에 누른 키·손가락이 아직 눌려 있으면 명령 전체 0 — 떼었다가 다시 눌러야 한다. sg = 스틱마다 아직 닿은 손가락 중 가장 앞 세대(없으면 null)
  const [gen] = useState(inputGen);
  const input = useRef({ keys: new Map<string, number>(), st: [[], []] as Tok[][], sg: [null, null] as (number | null)[], an: { f: 0, s: 0, t: 0 } });   // an = 데모 손잡이 비례 값(앞 + · 왼쪽 + · 왼쪽 돌기 +)   // st = 손잡이마다 보내는 낱말(robotact stickTok)
  const readyRef = useRef(false);
  const sync = () => gen.sync(r.id, [settingsRef.current, readyRef.current]);
  /** 시트·⋯ 가 조이스틱을 가리면 입력을 0으로: 세대를 올려 바로 0을 보낸다 — 누르던 포인터·키는 떼고 새로 눌러야 쓴다 */
  const neutral = () => { dropVoiceDrive(r.id); gen.bump(); setBack(false); setSide(false); send(); };   // 시트 · ⋯ 를 열면 말 이동(A6)도 끊음(MOB 6469fd58)
  // 낮은 세로 폰의 「동작」 시트(Codex #2 A · lead 13:18): 아래 줄 일곱을 한 단추로 접음. 다른 시트와 한 번에 하나 · 열고 닫을 때 입력 0
  const [acts, setActs] = useState(false);
  const pick = (s: SheetId | null) => { neutral(); setSheet(s); setActs(false); };
  const pickActs = () => { neutral(); setSheet(null); setActs((x) => !x); };
  useEffect(() => { setActs(false); }, [l.stop?.n, l.state?.latched === true]);   // 다른 곳의 STOP 으로 잠금 보고가 와도 닫음(Codex 12/03 P1)   // STOP(머리줄 · Space · 어디서든)이면 닫음 · 걷기 모드 칸(gait)이 STOP 을 보는 것과 같은 값
  const now = useNow(!!l.incoming || !!l.outgoing || l.cooldown > rt.now());
  useEffect(() => { askShown.add(r.id); return () => { askShown.delete(r.id); }; }, [r.id]);   // 이 화면이 요청 창을 그린다(PC 시안 틀의 PcAsk 는 비켜 줌)
  /** 지금 세대 입력만 → 명령표 낱말(키 + 두 손잡이). 앞 세대 입력이 남아 있으면 null(→ 0). 키 S · ↓ 는 down(뒤 상한 밖이면 0 + 까닭) */
  const toks = (): Tok[] | null => {
    const { keys: k, st, sg } = input.current, n = sync();
    if ([...k.values(), ...sg].some((x) => x != null && x !== n)) return null;
    return [...new Set<Tok>([...keyToks(k), ...st[0], ...st[1]])];
  };
  /** 손잡이 까닭 한 줄(PC 로봇 탭 useServerDrive stick 과 같은 순서): 표 밖 조합 · 옆 상한 · 그 밖 상한 */
  const [padWhy, setPadWhy] = useState('');
  const [exp, setExp] = useState(false), [kin, setKin] = useState({ f: 0, s: 0, t: 0 });   // kin = 누른 키의 손잡이 입력(화면 손잡이에 보이기만)   // 데모 후진 · 옆걸음을 보내는 중(시험 기능 표시)
  const cmdOf = (t: Tok[]) => (simIn ? axesOf(t, settingsRef.current, true) : command(t)), allow = (a: [number, number, number]) => (simIn ? allowedAxes(a, settingsRef.current, true) : permitted(a, settingsRef.current));
  const [zero, setZero] = useState(false), [long, setLong] = useState(false);   // zero = 누르는데 설정을 몰라 0 을 보냄 · long = 10 초 넘게 모름
  const stickSay = () => {
    const t = toks();
    setPadWhy(!readyRef.current || !t || !(input.current.st[0].length || input.current.st[1].length) ? ''
      : simIn ? '' : unknownCombo(t) ? COMBO_BLOCK : !allow(cmdOf(t)) ? (cmdOf(t)[1] ? SIDE_BLOCK : CAP_BLOCK) : '');
  };

  /** 틱과 즉시 전송(놓음·blur·시트)이 같이 쓰는 한 길: 명령 공백(GAP_MS) 검사로 세대를 맞춘 뒤 보낸다(RV-426 ③⑨).
   *  이 화면은 실기만 연다(시뮬은 App 이 막고 simdrive 직결) — 비례는 없다. 서버 경유 확인 + 설정 받음 = 표 값, 그 밖(목록 갱신 전 등)은 0 */
  const send = () => {
    if (!rt.get(r.id).lease) return;
    gen.tick(r.id);
    const t = toks(), known = real && gotRef.current && isSettings(settingsRef.current), cmd = t && known ? (simIn ? axesOf(keyToks(input.current.keys), settingsRef.current, true, [input.current.an.f, input.current.an.s, input.current.an.t]) : command(t)) : TABLE[''];
    setZero(!known && !!t && t.length > 0);
    if (t?.length) dropVoiceDrive(r.id);   // 말 이동(A6)은 손 입력이 오면 버림 · 손 입력이 없을 때만 그 축(같은 allow 검사)
    const v = t && !t.length && known ? voiceAxes(r.id, gen.current) : null, pick = (v ?? cmd) as typeof cmd;
    const [vx, vy, wz] = allow(pick) ? pick : TABLE[''];   // 표 밖 · 조직 상한 밖이면 0
    setExp(simIn && DEMO_RULE.mark && (vx < 0 || vy !== 0));
    // 입력 장치(W57 · padkeys inputSource): 폰 화면 손잡이 = mobile(설정 「모바일 (폰 터치)」) · 조이스틱 키 = joystick · 자판 키 = keyboard · 말 이동 = VOICE_CMD_SOURCE
    const { keys: k0, st: st0 } = input.current, src = v ? VOICE_CMD_SOURCE : t?.length ? inputSource([...k0.keys()], st0[0].length + st0[1].length > 0, 'mobile') : undefined;
    rt.cmd(r.id, [vx, wz], vy, !t, src);
  };
  const sendRef = useRef(send); sendRef.current = send;
  /** 누른 순간의 세대 — 공백 검사를 먼저(공백 뒤 새 누름은 새 세대) */
  const now0 = () => { gen.tick(r.id); return sync(); };
  const nowRef = useRef(now0); nowRef.current = now0;
  // 걷기 모드(u03): 누른 키 · 스틱 손가락이 있거나 로봇이 0 아닌 명령을 적용 중이면 «움직이는 중» · 보내지 않고 까닭
  // 걷기 모드 확인 창(시안 u1_14 · PC 로봇 탭 u4_7 modeBind 와 같은 규칙): 연 때의 stop_gen · 조종권에 묶음 — 바뀌면 닫고, 바꾸기는 그때 다시 보고 같을 때만 press
  const [modeAsk, setModeAsk] = useState<GaitName | null>(null), askMode = (g: GaitName) => { pick(null); setModeAsk(g); modeBind.open(); };
  // 조종권 없이 연 창(mai 17:22 결정 3)은 서버 연결이 열린 동안 lease null 에 묶음: 그새 조종권 · stop_gen 이 바뀌면 닫힘(바꾸기는 그때 다시 봄)
  const modeBind = useRestartAsk(() => { const x = rt.get(r.id); return { mine: x.lease ? true : rt.link().at === 'open', latched: null, gen: x.state?.stop_gen, lease: x.lease }; });
  useEffect(() => { if (modeAsk && !modeBind.live) setModeAsk(null); }, [modeAsk, modeBind.live]);
  const gait = useGait(r.id, () => input.current.keys.size > 0 || input.current.sg.some((x) => x != null) || !!rt.get(r.id).state?.applied?.some((v) => v !== 0),
    !r.sim, (g) => askMode(g));   // 시트 단추 = 확인 창 · 실기 여부(시뮬 · 데모 = sim)
  // Shift+1~4 도 그 모드를 고른 확인 창부터(PC 로봇 탭 99a0c9c2 와 같은 규칙). 조종권이 없어도 모드 단추와 같은 확인 창(시안 u1_14 · mai 17:22 결정 3 · 바꾸기 = 조종권 요청 뒤).
  // 로봇이 쓸 수 있는 모드가 없거나 못 쓰는 모드면 원래 길(press)이 까닭을 알림
  const gaitRef = useRef(gait.press); gaitRef.current = (g: GaitName) => (gait.scan ? undefined : gait.avail?.length !== 0 && (!gait.avail || gait.avail.includes(g)) ? askMode(g) : gait.press(g));

  // 키보드(F-TO-05). 요청 창이 떠 있어도 방향키는 조종
  useEffect(() => {
    const keys = input.current.keys;
    const down = (e: KeyboardEvent) => {
      if (metaCut(e)) { if (keys.size) blur(); return; }   // Cmd 동안은 keyup 이 안 올 수 있다 — 적은 키를 지우고 세대 +1(RV-429 ③)
      const gk = gaitKey(e); if (gk) { if (!field(e.target) && !e.repeat) { e.preventDefault(); gaitRef.current(gk); } return; }   // Shift+1~4 걷기 모드 · 입력칸 초점이면 무시
      const k = KEY[keyCode(e.code)]; if (!k) return;
      if (field(e.target)) { if (!keys.has(e.code)) { keys.set(e.code, -1); sendRef.current(); } return; }   // 글 입력칸: 글자는 그대로, 조종은 아님. 뗄 때까지 앞 세대(0)
      if (!e.ctrlKey && !e.altKey) e.preventDefault();   // Ctrl·Alt 조합도 같은 누름으로 적는다(브라우저 단축키는 막지 않음)
      if (!e.repeat) keys.set(e.code, nowRef.current());
      else if (!keys.has(e.code)) keys.set(e.code, -1);   // 반복은 새 누름이 아니다 — 모르는 키면 앞 세대로 적어 뗄 때까지 0
      if (k === 'b') setBack(true);
      if (k === 'sl' || k === 'sr') setSide(true);
      setCombo(!simIn && unknownCombo(keyToks(keys))); setKin(simIn ? demoKin(keyToks(keys), settingsRef.current) : keyInput(keyToks(keys)));
    };
    const up = (e: KeyboardEvent) => {
      if (metaCut(e)) { if (keys.size) blur(); return; }
      const k = KEY[keyCode(e.code)]; if (k && keys.delete(e.code)) { if (k === 'b') setBack(held(keys, 'b')); setSide(held(keys, 'sl') || held(keys, 'sr')); setCombo(!simIn && unknownCombo(keyToks(keys))); setKin(simIn ? demoKin(keyToks(keys), settingsRef.current) : keyInput(keyToks(keys))); sendRef.current(); }   // 뗀 그 자리에서 한 번 보냄(RV-426 ⑨)
    };
    // 창 밖에서 뗀 키는 keyup 이 안 온다 — 적은 키를 모두 지우고 세대 +1, 바로 0(앞 세대는 이미 무시되므로 지워도 안전, RV-426 ⑦⑨)
    const blur = () => { dropVoiceDrive(r.id); keys.clear(); setBack(false); setSide(false); setCombo(false); setKin({ f: 0, s: 0, t: 0 }); gen.bump(); sendRef.current(); };
    const hide = () => { if (document.visibilityState === 'hidden') blur(); };
    addEventListener('keydown', down, true); addEventListener('keyup', up, true); addEventListener('blur', blur); document.addEventListener('visibilitychange', hide);
    return () => { removeEventListener('keydown', down, true); removeEventListener('keyup', up, true); removeEventListener('blur', blur); document.removeEventListener('visibilitychange', hide); };
  }, [r.id]);
  // 이 화면이 이 로봇을 연 동안만 조종권을 쥔다: 떠나면 반납, 숨기면 정지·잠금·반납(F-TO-03) — rt 가 처리
  useEffect(() => rt.watch(r.id), [r.id]);
  // 머리줄 ⋯ 메뉴(App 의 details)가 열려도 입력 0 — toggle 은 거품이 없어 잡기 단계로 받는다
  const neutralRef = useRef(neutral); neutralRef.current = neutral;
  useEffect(() => {
    const f = (e: Event) => { if ((e.target as HTMLDetailsElement).open) neutralRef.current(); };
    document.addEventListener('toggle', f, true); return () => document.removeEventListener('toggle', f, true);
  }, []);
  // 실기는 조직 속도 상한(서버와 같은 값)을 받아 permitted 로 거른다 — PC 조종(serverdrive)과 같은 길
  useEffect(() => {
    setGot(false); if (!real) return;   // got 과 함께 지금 공용 설정이 검증된 객체여야 받음(simTune(null) 로 비면 못 받음)
    const stop = new AbortController(); api.settings(stop.signal).then((o) => { if (isSettings(o)) { simTune(o); setGot(true); } }, () => {}); return () => stop.abort();
  }, [r.id, real]);
  // 입력은 50 ms 마다(0 포함) — 조종권 심장 박동 겸. 손을 떼면 바로 0(입력이 끊기면 로봇도 0.3 s 뒤 멈춘다)
  useEffect(() => {
    if (!mine) return;
    const i = setInterval(() => sendRef.current(), CMD_MS), un = rt.driving(r.id);   // 도는 동안 rt keep 0 은 쉼
    return () => { clearInterval(i); un(); };
  }, [mine, r.id]);

  const la = leaseNow(r), recalling = la === 'recall' && l.busy === 'take';   // D11: lease 프레임 → 없으면 목록 값 · 회수는 정지 확인까지 진행 중
  /** pauseRun = 일시정지 창에서 확인한 임무 run_id(없으면 「조종」). 지금 임무가 그 임무가 아니거나 회수 · 받기가 걸려 있으면 보내지 않는다(Codex P2 17:30 · 두 번째 lease.take 막음) */
  const start = (pauseRun: string | null = null) => {
    setAsk(null);
    if (rt.get(r.id).releasing) return;   // 반납 확인 전에는 요청·받기를 보내지 않는다(내게 요청하게 됨)
    const runNow = rt.get(r.id).state?.run?.run_id ?? '';
    if (pauseRun != null && (pauseRun !== runNow || !!rt.get(r.id).busy)) return;
    if (l.holder?.type === 'RUN' && pauseRun == null) return setAsk(runNow);
    if (pauseRun == null && (holdWhy(r, c.user.id) || (simGate && !simDriveOk(r, c.user.id)))) return;   // D11: 남이 쥠 · 걸린 요청이면 「조종」 은 아무것도 보내지 않음(조종권 일은 u1-lease 단추에만) · 임무 일시정지(창 확인 뒤)는 조종권 일이 아님
    // 담당자는 남이 쥐어도 lease.take(서버가 정지 확인 넘김으로 되찾음 · D11 Codex P1). 담당 아닌 사람만 요청
    const admin = c.user.role === 'ORG_ADMIN', assignee = r.owner === c.user.id && !admin;
    if (admin && l.holder?.type === 'USER' && l.holder.id !== c.user.id) return;   // 총괄은 요청하지 않음 · 회수 단추(lease_actions)로(lead 07:28)
    const self = l.holder?.type === 'USER' && l.holder.id === c.user.id;   // 내 다른 기기가 쥠 = 요청 아님 · take → 409 → 「가져오기」 창(넘겨받기 mai 20:09)
    if (l.holder?.type === 'USER' && !assignee && !self) rt.askDuration(r.id);
    else rt.take(r.id, !assignee && !admin, c.user.id);
  };
  const wait = link !== 'open' ? '서버 연결이 끊겨 조종할 수 없습니다. 다시 연결되면 누르세요.'
    : c.user.role === 'ORG_ADMIN' && !mine && l.holder?.type === 'USER' && l.holder.id !== c.user.id && l.busy !== 'take' ? USE_RECALL
    : l.releasing ? (l.releasing.why ? '반납 확인 못함 · 다시 시도' : '반납 확인 중')   // 자세한 이유는 머리줄 아래 한 곳(320 에서 보기 단추를 밀지 않게 짧게)
    : requestLine(l, now);   // 요청자 줄 = PC 로봇 탭과 같은 글(robotact)
  const q = (l.incoming?.route === 'ADMIN' ? c.user.role === 'ORG_ADMIN' : mine || !!l.incoming?.route) && l.incoming && l.incoming.until > now ? l.incoming : null;   // 담당자 · 총괄 경로(D11)는 조종 중이 아니어도 · 총괄 경로는 총괄 화면만(A4)
  // ready 에는 «중립 확인 중»도 넣는다 — 중립은 이번 세대 입력으로 정해지므로 세대 키(sync)에 넣으면 그 입력이 앞 세대가 된다(RV-426 ⑧)
  const down = link === 'lost' || link === 'denied', lock = lockChip(l, r, down), ready = mine && (lock.text === '조종 중' || lock.text === '중립 확인 중' || lock.text === '앉아 있음'), stopHeld = !!l.state && l.state.latched !== false, ok = got && isSettings(settings);   // stopHeld: 정지 잠금 중 = 조이스틱 · 동작 줄 숨김(시안 u1_3) · 앉아 있어도 손잡이 켬(W116 · 팀장 12/01 00:09)
  // 서버가 끊기면 rt 가 조종권을 비운다. 끊기기 전 조종 중이었으면 시안 u1_8 처럼 조종 화면 꼴(카메라 · 작은 지도 · 모드 · 지도로)을 그대로 둔다 — 보이기만, 명령 판정은 mine
  const wasMine = useRef(false); if (!down) wasMine.current = mine;
  const drv = mine || (down && wasMine.current);
  // ⋯ 메뉴 「깊이 보기」 · 「카메라 보기」(mai 17:22 결정 7): 조종 중(카메라 큰 보기가 있을 때)만 메뉴에 둔다. 조종이 끝나면 카메라로 되돌림
  useEffect(() => { setDepthCtl(drv ? { on: view === 'depth', flip: () => setView((v) => (v === 'depth' ? 'rgb' : 'depth')) } : null); }, [drv, view]);
  useEffect(() => () => setDepthCtl(null), []);
  useEffect(() => { if (!drv) setView((v) => (v === 'depth' || v === 'lidar' ? 'rgb' : v)); }, [drv]);
  readyRef.current = ready; sync();   // 그릴 때도 세대를 맞춘다(조이스틱 누름이 새 세대를 보게)
  // 잠금 사유 OUTPUT_STALLED(에이전트 출력 지연 → 0·STOP·잠금) — 폰 시뮬 조종(simdrive.tsx)과 같은 문구. 잠금 해제·STOP 동작은 그대로
  const stalled = l.state?.connection === 'ONLINE' && !!l.state.latched && l.state.safety_reason === 'OUTPUT_STALLED';
  // A3 폰 한 번 재개(mai 23:22): 시뮬 · 데모가 정지로 잠기고 임무가 멈췄으면 「이어 가기」 한 번 = (조종권 받기) → 풀기 → 0 → resume.
  // PC 로봇 탭 「재개」 · 관제 「모두 재개」 와 같은 길(fleetunlock resumePlan · resumeAll). 엎드려 있으면(LYING) 일어서야 하므로 「일어서기」 확인 한 번 뒤 같은 길. 실기는 그대로(조종 받기)
  const quick = (!!r.sim || !!r.demo) && stopHeld && stopConfirmed(l.state) && l.state?.run?.status === 'PAUSED', lying = l.state?.posture?.state === 'LYING';
  const [standGo, setStandGo] = useState(false);   // 엎드림: 받은 뒤 확인 창을 열고, 「일어서기」 면 풀기 → 재개까지
  const goOnce = () => { const p = resumePlan(c.user, [r]), g = p.go[0]; if (!g) return say(p.no[0]?.why ?? ''); resumeAll([g], (n) => say(n.text)); };
  const resumeOnce = () => { if (!quick) return start(); if (!lying) return goOnce(); setStandGo(true); if (mine) restart.open(); else start(); };
  useEffect(() => { if (!standGo) return; if (!quick) return setStandGo(false); if (mine && !restart.live) restart.open(); }, [standGo, mine, quick, l.state?.stop_gen]);   // eslint-disable-line react-hooks/exhaustive-deps   // 받을 때 넘김 STOP 으로 세대가 오르면 창이 닫히므로 그 세대로 다시 엶
  // 동작 일곱(시안 u1 .act): PC 로봇 탭(robotu4 act)과 같은 규칙 · 같은 길(조종권 · 연결 → rt.action). 결과는 로봇 보고(state.action_result)
  const online = l.state?.connection === 'ONLINE';
  // 자세 단추 규칙은 PC 로봇 탭과 한 벌(robotact usePoseActs · 0f4c81c8): 엎드리기 ↔ 일어서기 · 앉은 뒤 RiseSit. 걷기 모드 · 제어 · 자세로 막지 않음(팀장 12/01 00:09)
  const pose = usePoseActs(l.state?.posture?.state, r.id);
  // 앉기 · 엎드리기가 거절 · 실패 · 멈춤으로 끝나면 쉬는 자세 기억을 지움: MOVING · UNKNOWN 뒤 다시 누른 「앉기」 = Sit (PC 로봇 탭과 같음 · Codex 12/06 4 차 막음 3)
  useEffect(() => { pose.failed(l.state?.action_result?.action, l.state?.action_result?.status); }, [l.state?.action_result?.request_id, l.state?.action_result?.status]);   // eslint-disable-line react-hooks/exhaustive-deps
  const doAct = (name: (typeof ACTS)[number][0]) => {
    if (!mine) return say(ACT_NEED_LEASE);
    if (!online) return say(ACT_OFFLINE);
    const cmd = pose.sendOf(name);   // 거절은 서버 답 글
    neutral(); say('서버 접수를 기다리고 있습니다.');
    rt.action(r.id, cmd, {}, false, (why, id) => { if (why) say(why === LATCH_LINE ? why : `거부 · ${why}`); else { acceptAct(id, cmd); pose.sent(name); } });
  };
  /** 아래 동작 일곱(시안 u1_2 .act): 줄과 「동작」 시트가 같이 씀. 조종권 · 연결이 없을 때만 흐리게(.na), 눌러도 보내지 않고 까닭 */
  const actBtns = (cls = '') => ACTS.filter(([name]) => !pose.hidden(name)).map(([name, t, , ic]) => {
    const running = l.state?.action_result?.status === 'RUNNING' ? l.state.action_result.action : null;   // 지금 하는 동작 = 로봇 보고(시안 .act .run 초록 테)
    // 화면이 먼저 막음(lead 06:57 · PC 로봇 탭과 같은 차례): 조종권 · 연결만
    const why = !mine ? ACT_NEED_LEASE : !online ? ACT_OFFLINE : l.state?.latched === true ? LATCH_LINE : stopPending(l) ? STOP_PENDING_ACT : '';   // 잠금 중 동작 = 보내지 않음(Codex 12/03 P1 · 「조종 시작」 으로 풂)
    return <button key={name} type="button" className={[cls, why ? 'na' : running === name ? 'run' : ''].filter(Boolean).join(' ') || undefined} data-act={name} aria-disabled={why ? true : undefined} title={why || undefined} onClick={() => (why ? say(why) : doAct(name))}>
      <span><Ic s={17}>{ic}</Ic></span>{PHONE_V4.on ? <em>{pose.label(name, t)}</em> : pose.label(name, t)}</button>;   {/* 시안 u1_2: 못 누르는 것은 흐림(.na)만 · 까닭은 title 과 누르면 한 줄(작은 글 「순정 확인 전」 은 시안에 없어 뺌 · W88) */}
  });
  // Damping(시안 u1_3 · PC 로봇 탭 robotu4 damp 와 같은 규칙 · 같은 길): 내 조종 · 정지 잠금 · 서 있을 때. 한 번 = 안내, 3 초 안에 한 번 더 = Damp(확인됨).
  // 처음 값은 -Infinity: 0 이면 페이지를 연 뒤 3 초 안의 첫 누름이 바로 Damp 가 된다(performance.now 는 페이지 시작부터 셈)
  const [arm, setArm] = useState(-Infinity), dampOn = !PHONE_V4.on && mine && online && l.state?.latched === true && l.state?.posture?.state !== 'LYING';
  useEffect(() => { if (!dampOn) setArm(-Infinity); }, [dampOn]);
  // 시안 u1_4(W177): 정지 잠금 중 많이 기울었으면(계단 · 경사) Damping 회색 · 누름 무시 · 위 줄 빨간 띠 한 줄. 값 = robot_info.attitude
  const tilt = dampOn ? tiltDeg(l.state?.robot_info?.attitude) : null, noDamp = tilt != null && tilt >= TILT_NO_DAMP_DEG ? tilt : null;
  // 첫 누름 안내(mai 17:22 결정 1): 시안 u1_3 위 줄 빨간 띠를 두 번째 누름을 받는 3 초 동안만. 아래 띠 줄(동작 결과 한 줄)에는 두지 않는다
  const [armed, setArmed] = useState(false);
  useEffect(() => { setArmed(arm !== -Infinity); if (arm === -Infinity) return; const t = window.setTimeout(() => setArmed(false), 3000); return () => clearTimeout(t); }, [arm]);
  const [dampReady, setDampReady] = useState(false);
  useEffect(() => { setDampReady(false); if (!dampOn) return; const t = window.setTimeout(() => setDampReady(true), DAMP_LOCK_MS); return () => clearTimeout(t); }, [dampOn]);
  // 시안 u1_5: Damp 를 로봇이 끝냈다고 알렸고 엎드려 잠김 = 「힘 뺌」 칩 · 노란 띠. 그 밖의 엎드림(엎드리기 뒤 정지 등)은 다리 힘을 뺐는지 모르므로 띠 없음
  const damped = l.state?.latched === true && l.state?.posture?.state === 'LYING' && l.state?.action_result?.action === 'Damp' && l.state.action_result.status === 'SUCCEEDED';
  const lyingStop = mine && l.state?.latched !== false && lying;   // 시안 u1_5: 정지 자리 = 큰 초록 「조종 시작 · 일어섭니다」(W181 이름은 PC 와 같은 「조종 시작」)
  // W181: 풀기(「일어서기」) 누름의 결과 한 줄 · 옛 길은 rt.unlock 만 보내고 글이 없어 눌러도 아무 일 없어 보였음(5195 44).
  //  보냄 → 「푸는 중」 · 서버 거절 글은 rt notice 띠(l.notice) 하나 · UNLOCK_WAIT_MS 안에 안 풀리면 「풀리지 않음」(서버 거절 까닭 unlock_refused 가 있으면 그 까닭 · PC 섬과 같은 latchLine 꼬리)
  const [unlockAt, setUnlockAt] = useState<{ at: number; gen: number | null | undefined } | null>(null), [, unlockKick] = useState(0);
  const unlockGo = () => { setUnlockAt({ at: rt.now(), gen: l.state?.stop_gen }); rt.unlock(r.id); };
  // 팀장 12/07 실기 21:11 (owner-test-2101 · 11/30 「풀기는 「조종 시작」」): 잠금 띠 · 정지 자리 「조종 시작」 한 번 = 확인 창 없이 풀기. 몸은 그대로(자세 명령 없음).
  //  Codex 22:23 막음 2: 누른 때의 stop_gen 에만 · 내 조종권 · 정지 확인(stopConfirmed: 정지 적용 · 출력 · 속도 0)이 서는 첫 순간 unlock 한 번(PC 로봇 탭 startGo 와 같은 관문).
  //  기다리는 중 · 보낸 답을 기다리는 중의 두 번째 누름은 무시. START_UNLOCK_MS 안에 정지 확인이 안 서면 보내지 않고 까닭 한 줄
  //  기다림 · 보낸 풀기는 ref 로 잡는다: 받은 답이 같은 틱에 다시 그리게 해도 옛 상태로 두 번 보내지 않게(12/07 시험 51 건)
  const goAt = useRef<{ at: number; gen: number | null | undefined } | null>(null), goSent = useRef<{ at: number; gen: number | null | undefined } | null>(null), [, goKick] = useState(0);
  const startUnlock = () => {
    const gen = rt.get(r.id).state?.stop_gen, sent = goSent.current;
    if (goAt.current || (sent && rt.now() - sent.at < UNLOCK_WAIT_MS && gen === sent.gen)) return;
    goAt.current = { at: rt.now(), gen }; goKick((k) => k + 1);
  };
  useEffect(() => {
    const go = goAt.current;
    if (!go) return;
    const x = rt.get(r.id), xs = x.state;
    if (!x.lease || xs?.latched !== true || xs.stop_gen !== go.gen) { goAt.current = null; return; }   // 조종권 잃음 · 다른 곳에서 풀림 · 새 STOP = 보내지 않음(검토 H1)
    if (stopConfirmed(xs)) { goAt.current = null; goSent.current = { at: rt.now(), gen: go.gen }; unlockGo(); return; }
    if (rt.now() - go.at > START_UNLOCK_MS) { goAt.current = null; say(STOP_PENDING_ACT); return; }
    const t = window.setTimeout(() => goKick((k) => k + 1), 100); return () => clearTimeout(t);
  });
  const unlockLive = !!unlockAt && mine && l.state?.latched === true && l.state?.stop_gen === unlockAt.gen;
  useEffect(() => { if (unlockAt && !unlockLive) setUnlockAt(null); }, [unlockAt, unlockLive]);
  useEffect(() => { if (!unlockLive) return; const t = window.setTimeout(() => unlockKick((k) => k + 1), Math.max(0, UNLOCK_WAIT_MS - (rt.now() - unlockAt!.at)) + 10); return () => clearTimeout(t); }, [unlockLive, unlockAt]);
  const unlockWhy = refusedText(l.state?.unlock_refused);
  const unlockNote = !unlockLive || l.notice ? '' : latchLine({ why: unlockWhy, phase: rt.now() - unlockAt!.at >= UNLOCK_WAIT_MS ? 'kept' : 'wait' });
  const swapOn = dampOn;   // 누워 잠김(lyingStop)은 STOP 을 숨기지 않음 · 「조종 시작」 은 STOP 위(Codex 12/03 P1: 잠금 길에서 STOP 이 늘 보임)
  useEffect(() => { setStopSwap(swapOn); }, [swapOn]);
  useEffect(() => () => setStopSwap(false), []);   // 단추가 사라지면 한 번 누른 기록도 버림(다시 나타나 한 번에 Damp 가 나가지 않게 · 검토 낮음)
  const damp = () => {
    if (!dampReady || noDamp != null) return;   // 나타난 뒤 1 초(DAMP_LOCK_MS) 잠김 · 기울어 있으면 엎드리지 않음(시안 u1_4)
    if (rt.now() - arm > 3000) { setArm(rt.now()); return; }   // 첫 누름 = 위 줄 빨간 띠(armed) 만 · 보냄 0
    setArm(-Infinity); neutral(); rt.action(r.id, 'Damp', {}, true, (why, id) => { if (why) say(why === LATCH_LINE ? why : `거부 · ${why}`); else acceptAct(id, 'Damp'); });
  };

  // 꼴 = 시안 u1_2(조종 판 안 시안 겹 .proto.pv.u1d · 마크업은 시안 그대로, 단추 div 는 button). 글 · 단추 · 동작 · 표지(data-*)는 옛 상태 판 그대로
  // D11 폰도 PC 와 같은 막음 · 까닭(rt.holdWhy · lead 16:34): 연결 끊김 · 반납 확인 · 내 요청 줄(남은 초)이 먼저, 그다음 조종권 상태, 그다음 담당 · 기체 관문
  const hold = mine ? '' : holdWhy(r, c.user.id);
  // 로봇 끊김 · 상태 모름(driveBlock)이 조종권 상태보다 먼저(Codex P2 17:08). 시뮬 · 데모는 담당 · 서버 take · 내 lease 만(결정 81 · PC canDrive 와 같은 rt.simDriveOk)
  // 데모 로봇은 실기와 같은 조종권 흐름(W52 · 「내 담당 데모 로봇만」 막음 없음 · 서버도 같은 realtime 조종권 길 app-lx 11:27): 막음 · 까닭은 driveBlock · holdWhy · wait 와 lease_actions 단추
  const simNo = mine || !simGate || simDriveOk(r, c.user.id) ? '' : c.user.role === 'ORG_ADMIN' ? CHIEF_NO_TAKE : '내 담당 시뮬 로봇만 조종할 수 있습니다.';
  const why = mine ? null : ((link !== 'open' || !!l.releasing) && wait) || driveBlock(c.user, r) || (l.outgoing && requestLine(l, now)) || hold || simNo || wait || null, whyId = `why-${r.id}`;
  const pauseWhy = mine ? null : driveBlock(c.user, r) ?? (wait || null);   // 「일시정지」 는 79ae27fd 전 조건 그대로(holdWhy 로 닫지 않음 · reviewer 16:55)
  // 몰며 스캔(W74 · 팀장 14:23): 스캔 겹이 열리면 「조종」 을 한 번 누른 것과 같다 = 조이스틱이 바로 나옴. 같은 start() 길 · 같은 막음(why)이고,
  // 아무도 쥐지 않았고(조종권자 확인됨) 임무가 없을 때만 보낸다. 남이 쥐었거나 요청 중이면 보내지 않고 지금 규칙(조종 · 조종권 요청 단추) 그대로. 겹을 닫았다 다시 열면 다시 한 번
  const scanOn = !!c.scan, scanTook = useRef(false);
  useEffect(() => {
    if (!scanOn) { scanTook.current = false; return; }
    if (scanTook.current || mine || why || missionOn(l.state?.run) || r.unknown || l.holder || l.busy || link !== 'open') return;
    scanTook.current = true; start();
  });   // eslint-disable-line react-hooks/exhaustive-deps
  // 지금 걷기 모드(gaitShown): 연결 중 로봇이 보고한 값만 · 보고 없음 · 끊김 = 「모름」(지어내지 않음 · W115 · app-lx 23:57)
  const gaitCur = gaitShown(l.state, r.id);
  const gaitIn = gaitEntering(l.state);   // 저수준으로 일어서는 3.5 초 = 「START 준비 중」(팀장 15:29)
  const gaitNow = gaitIn ? GAIT_ENTERING(gaitIn) : (gaitCur ? GAITS.find((x) => x.g === gaitCur)?.name : null) ?? GAIT_UNKNOWN;
  /** 모드 단추 아래 글(시안 u1_2 「험지 기본」 · u14_2 「지도 스캔용」): 알면 그 모드 설명, 모르면 비움(「모름」 한 낱말 · 「모름 · 모드 확인 못 함」 같은 말 두 번 없음 · GUARD bf53a6ee W120) */
  const gaitSub = scanLive ? '지도 스캔용' : gaitIn ? '' : gaitCur ? GAIT_NOTE[gaitCur] ?? '' : '';
  /** 모드 단추(시안 u1_14): 조종 중이면 고르는 칸(정책 시트 · 고르면 확인 창), 조종권이 없으면 바로 시안 확인 창(Classic ↔ START) */
  // 조종권 없이 누르면 Shift+N 과 같은 길(gaitRef) = 확인 창. 「바꾸기」 = 조종권 요청(「조종」 과 같은 start 길 · 같은 막음) → 받으면 그때 press(gait.tsx 막음 그대로) · 못 받으면 위 줄 띠(mai 17:22 결정 3)
  const modeTap = () => { if (PHONE_V4.on) { pick(null); setModeOpen(!modeOpen); return; } if (mine) return pick(sheet === 'policy' ? null : 'policy'); gaitRef.current(l.state?.gait?.gait === 'classic' ? 'start' : 'classic'); };   // 폰 4 판: START 단추 왼쪽 세로 목록(고르면 Shift+N 과 같은 길 gaitRef = 확인 창)
  // modeWant = 조종권을 요청하고 기다리는 모드. seen = 요청 · 받기가 진행 중인 것을 봄, fail = 보낼 때의 조종권 실패 차례(rt leaseFail)
  const [modeWant, setModeWant] = useState<{ g: GaitName; seen: boolean; fail: number } | null>(null), [modeNo, setModeNo] = useState('');
  const modeDone = useRef<object | null>(null);   // 이미 처리한 modeWant(동기 저장소 갱신이 앞서 그려도 press · 거절을 두 번 하지 않게)
  const refuseMode = (t = MODE_NO_LEASE) => { modeDone.current = modeWant; setModeWant(null); setModeNo(t); };
  const modeLease = (g: GaitName) => {
    setModeNo('');
    if (why) return refuseMode();   // 「조종」 단추가 꺼진 까닭(남이 쥠 · 끊김 · 반납 확인 등)이면 보내지 않음 · 까닭은 아래 띠 줄 그대로
    setModeWant({ g, seen: false, fail: l.fail?.seq ?? 0 });
    start();
  };
  const leaseGoing = l.busy === 'take' || !!l.outgoing || !!l.durAsk || !!l.handover || ask != null;
  useEffect(() => {
    if (!modeWant || modeDone.current === modeWant) return;
    if (mine) { modeDone.current = modeWant; setModeWant(null); gait.press(modeWant.g); return; }   // 받음 → 그 모드 한 번(정지 잠금 · 움직임 등은 gait 가 막고 까닭)
    if ((l.fail?.seq ?? 0) !== modeWant.fail || (modeWant.seen && !leaseGoing)) return refuseMode();   // 거절 · 실패 · 요청이 끝났는데 조종권 없음
    if (leaseGoing && !modeWant.seen) setModeWant({ ...modeWant, seen: true });
  });   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!modeWant || modeWant.seen) return; const t = window.setTimeout(() => refuseMode(), 1500); return () => clearTimeout(t); }, [modeWant]);   // eslint-disable-line react-hooks/exhaustive-deps   // 아무것도 보내지 못함(start 가 막음)
  useEffect(() => { if (!modeNo) return; const t = window.setTimeout(() => setModeNo(''), 4000); return () => clearTimeout(t); }, [modeNo]);
  const unknown = ready && !(real && ok);
  useEffect(() => { setLong(false); if (!unknown) return; const id = window.setTimeout(() => setLong(true), 10000); return () => clearTimeout(id); }, [unknown]);
  const whoLine = holderText(l, me, r);
  const ban = (cls: string, x: ReactNode, p: Record<string, string | boolean> = {}) => <p className={`ban ${cls}`} role="status" {...p}>{x}</p>;
  // 정지 잠금 중(시안 u1_3): 조이스틱 · 동작 줄은 숨긴다(visibility · u1.app.css). 지우지 않는 까닭: 누른 손가락 · 세대(RV-425)는 부품이 붙어 있어야 그대로 판정
  // 임무 화면(시안 u1_1 · u1_15 · 보이기만): 끝나지 않은 실행이 있고 내 조종이 아닐 때 바탕 층 지도 · 왼쪽 아래 카드 · 칩 글. 칩 글만 바꾸고 lock(조종 판정)은 그대로
  const run = l.state?.run, mrun = !mine && missionOn(run) ? run : null;
  const blockedRun = routeBlocked(run) ? run : null;
  const mapRun = mrun ?? (!drv ? blockedRun : null);   // u3_1: 막힌 경로와 임무 카드를 볼 수 있게 두고 임무 조작은 끝낸다.
  const mis = useMission(r.id, mapRun?.run_id ?? '');
  const routeAt = useRouteAt(blockedRun);   // 시안 u3_1 띠 아래 줄 시각
  const lockFirst = mrun && lock.text !== '보는 중' ? lock : null, chipBase = mrun && !lockFirst ? missionChip(mrun) : lock;   // 안전 표시: 정지 잠금 · 확인 중 · 상태 모름이면 임무 글보다 그 글이 먼저(칩 · 카드 줄)
  // 칩 글만(조종 판정 lock · ready 는 그대로): 정지 뒤 잠금 보고 전 「안 멈춤」(u1_7) → 정지 잠금 · 확인 중 · 모름 → 리모컨 우선 「리모컨 조종」(u1_9) → 관절 위험 「과열」(u3_2) → 임무 · 조종 글
  const net = l.state?.metrics?.link, linkKind = net ? LINK[net.toLowerCase()] ?? net : '';   // 칩 판 연결 줄(W182)
  const rInfo = l.state ? { ...r, robotInfo: l.state.robot_info ?? null } : r, hot = hotJoint(rInfo), hotG = heatGroup(hotJoints(rInfo)), lv = heatStage(hot?.t ?? null, l.state?.posture?.state === 'LYING', l.state?.robot_info?.sim_heat_rest === true), remote = rt.now() - l.stateAt < 3000 ? remoteWhy(l.state?.devices) : null, calm = ['조종 중', '중립 확인 중', '보는 중'].includes(lock.text);
  const chipNow: { tone: Tone; text: string; keep?: boolean } = stopWaiting(r, l) ? { tone: 'bad', text: '안 멈춤' } : calm && remote ? { tone: 'warn', text: '리모컨 조종' } : calm && heatRed(lv) ? { tone: 'bad', text: '과열' } : calm && scanLive ? { tone: 'ok', text: scanRun ? '지도 스캔 중' : '지도 스캔' } : lock.text === '정지 잠금' && l.state?.latched === true && damped ? { tone: 'warn', text: '힘 뺌' } : calm && blockedRun ? { tone: 'warn', text: '길 막힘' } : chipBase;   // 시안 u14_2 칩 · 길 막힘(시안 u3_1 · W177)
  const batNow = (() => { const b = robotStatus({ ...r, online: true, unknown: undefined, status: 'IDLE' }); return b.text.startsWith('배터리') ? b : null; })();   // 배터리 주의 · 경고만(조직 문턱 · 다른 상태와 따로 · W187)
  const RANK = { warn: 1, rest: 1, crit: 2, guard: 3 } as const, hotBand = lv && !(tempShut && RANK[tempShut] >= RANK[lv]) ? lv : null;
  useEffect(() => { if (!lv) setTempShut(null); }, [lv]);   // 60 °C 아래로 내려가면 닫은 기록을 지움
  // 일시정지 · 이어 가기(시안 u1_1 · u1_11 · 제안 A · 새 명령 길 없음). 조종권 없는 임무 화면: 일시정지 = 「일시정지하고 조종」 창(조종권 받기), 일시정지된 임무 · 쥔 사람 없음 = 조종권 받기.
  // 내 조종권 · 내 임무 = PC RunCtl 과 같은 조건 · 같은 길(rt.run pause · resume): 실기 막음 · 정지 잠금이면 까닭
  const myRun = mine && missionOn(l.state?.run) ? l.state!.run! : null, rq = l.runReq, runBusy = !!rq && (rq.phase === 'sending' || rq.phase === 'sent');
  const runMain = myRun?.status === 'PAUSED' ? (['resume', '이어 가기'] as const) : (['pause', '일시정지'] as const);
  // 이전 · 다음 지점(PC robotu4 gotoGo 와 같은 길): 멈춘 임무 · 정지 잠금 풀림 · 손 뗌(0 입력) 뒤 run.control resume + resume_from(0 부터 · 다음은 마지막에서도 = 끝 자리)
  const gotoGo = (i: number) => {
    if (!myRun || runBusy) return;
    if (runGate) return say(runGate);
    if (myRun.status !== 'PAUSED') return say(PLAY_NONE);
    if (l.state?.latched !== false) return say(UNLOCK_WAIT);
    if (!(l.neutral && l.zeroed)) return say(RESUME_NEUTRAL);
    if (i < 0 || i > myRun.progress.total) return;
    neutral(); rt.run(r.id, 'resume', { run_id: myRun.run_id }, false, { resume_from: i, ...(i < myRun.progress.total && { ok: () => say(gotoSent(i + 1)) }) });
  };
  const runGate = !myRun ? '' : !r.sim ? '실기는 아직 화면에서 임무를 이어 갈 수 없습니다 · 멈추려면 STOP.' : l.state?.latched !== false && !quick ? '「다시 시작」 뒤 이어 갈 수 있습니다.' : '';
  // 큰 바탕 규칙(W80 · 시안 u1_1 · u1_2 · u1_12): 내가 조종 중(조종권)이면 카메라(u1_2), 그 밖(조종 전 · 임무 중 · 남이 조종)은 지도(u1_1).
  // 조종 중에 「지도」(시안 u1_2 · u14_2 「지도로」)를 고르면 지도, 작은 칸 · 보기 단추로 다시 카메라. 지도는 임무 판 → 다음 일 판 → 로봇이 선 승인 판 → 라이다 위에서 본 그림 → 「지도 없음」 차례
  // 옛 흐름(PHONE_HOME 끔 · 로봇 목록에서 들어오던 조종 화면 · 옛 시험)은 임무 중 · 「지도」 만 지도
  const mapBig = (PHONE_V4.on ? !drv && !!mapRun : PHONE_HOME.on ? !drv : !!mapRun) || view === 'map', loc = l.state?.location ?? r.location;
  // 폰 5 판(팀장 12/03 12:07 1번 「기존 임무 화면 그대로」): 4 판이 끈 임무 지도(시안 u1_1 · u1_11 · u1_12 · u1_15)를 되살림 · 임무 중이고 내가 조종 중이 아니면 지도
  const light = themeLight && (PHONE_V4.on || mapBig);   // 시안 u1_2~u1_9: 영상 위 조작부는 어두운 유리, 큰 지도는 기기 테마 · 폰 4 판은 카메라 위도 고른 밝기(시안 d1 밝음 = 흰 유리)
  const home = useHomeMap(r.id, loc, mapBig && !mapRun), trail = useTrail(r.id, loc);
  // 길게 누른 목표점(큰 지도 · 큰 라이다 3D · 큰 3D 같은 길 · PC 우클릭과 같은 judgePick · sendGoal · 점검 1946 「폰 라이다 · 3D 목표 0 건」)
  const goalG = { robot: r.id, mine, say, lease: () => say(holderOf(r) ? PEEK_TAKE : PEEK_START) };
  const lidarOn = see && fs.lidar.n > 0;
  // 빈 상태 카드 = 지도 탭 빈 층과 같은 map 그림만(팀장 12:29 같은 그림 · W165). 글 없음(W171 · 빈 상태 글 금지) · 읽기 도구에는 「지도 없음」
  // 스캔 겹 · 고르기가 떠 있는 동안(scanOn)은 빈 상태 카드 없이 바탕만: 쌓이는 지도는 겹의 작은 지도 칸(W153 · mai 08:30 · 빈 상태 글 금지)
  // 팀장 12/05 22:00: 지도가 없으면 「지도 없음」 그림 대신 우리 격자 바닥 빈 3D 공간에 Go2 모형(받은 자세) · 라이다 점(PC 로봇 탭 지도 칸과 같음)
  // 지도 없는 실기의 폰 지도 칸 배경도 PC 와 같은 카메라 3DGS(livesplat.ts · Codex final5 막음 1). 큰 지도가 떠 있고 그릴 현장 지도가 없을 때만 묻는다
  // 3DGS 는 「실사 표면」 단추로만(조정 12/06 19:31 · Codex 18:32 1). 폰 조종 화면에는 그 단추가 없어(폰 시안 범위) 받지 않음
  const liveSplat = useLiveSplat(r.id, false);
  const liveMesh = useLiveMesh(r.id, !r.sim && mapBig && !(mapRun ? mis : home));   // 그 위 실시간 메시 선틀(PC 와 같음 · 팀장 12/06 02:47)
  const over = mview === '3d' && !can3;   // 큰 지도 위 「3D」 칸(라이다 3D)이 떠 있음
  const mapNone = scanOn && !lidarOn ? null : <div className="u1-l3" data-u1-map-none data-u1-map3d data-u1-livesplat={liveSplat ? liveSplat.byteLength / 32 : undefined} data-u1-livemesh={liveMesh ? liveMesh.byteLength : undefined}><Map3D fs={fs} site={{ c, r, g: goalG }} go2={poseLast(r.id)} splat={over ? null : liveSplat} wire={over ? null : liveMesh} /></div>;
  // 시안 u1_7 · u1_8 · u1_9: 정지가 닿지 않음 · 서버 끊김 · 리모컨 우선이면 조이스틱 · 동작 줄을 접는다(정지 잠금 u1_3 과 같은 visibility · 부품은 붙어 있음)
  const waitStop = stopWaiting(r, l), fold = waitStop || down || !!remote;
  const saysRef = useSaysFloor();
  const u1 = <div className={`proto pv u1d${light ? ' light' : ''}${PHONE_V4.on ? ' p4d' : ''}`} data-u1d data-u1-camera={!mapBig ? '' : undefined} data-stop-held={stopHeld ? '' : undefined} data-mission={mrun ? '' : undefined} data-map-big={mapBig ? '' : undefined} data-scan-on={scanOn ? '' : undefined} data-fold={fold ? '' : undefined}>
    {mapBig && <div className="u1-bigmap" data-u1-bigmap>
      <MissionMap m={mapRun ? mis : home} run={mapRun} pose={loc} view={fit && mview === 'follow' ? 'fit' : mview} fallback={mapNone} on3d={setCan3} name={r.name} trail={trail}
        goal={goalG} />
      {/* 3D(시안 u1_12): 판이 공장 현장 좌표이고 WebGL · 모형이 되면 현장 3D(MissionMap 안). 아니면 라이다 3D(로봇 탭과 같은 Lidar3D · 뒤 2 m · 한 손가락 돌기 · 두 손가락 확대 · 「뒤 2 m」 복귀) */}
      {/* 「3D」 칸도 바탕과 같은 3DGS · 선틀 · 길게 누름 목표 (Codex 12/06 막음 2). 그동안 바탕은 격자만(over · 폰 GPU 두 번 그리지 않음) */}
      {over && <div className="u1-l3" data-u1-lidar3d><Map3D fs={fs} site={{ c, r, g: goalG }} go2={poseLast(r.id)} splat={liveSplat} wire={liveMesh} />{lidarOn && <div className="g toast" data-two-finger><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></svg>한 손가락으로 돌리기</div>}</div>}   {/* 점이 없으면 점 없는 판(바닥 · 모형)만 · 글 없음(W171) */}
    </div>}
    {mapBig && !chip && <div className={light ? 'g u1-vcol' : 'g dk u1-vcol'} role="group" aria-label="지도 시점">
      {([['follow', en ? 'Robot' : '로봇', <path key="p" d="M12 3l7 16-7-4-7 4z" />], ['top', en ? 'Top' : '평면', <><path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z" /><path d="M9 3v15M15 6v15" /></>],
        ['3d', '3D', <><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /></>]] as const).map(([v, t, ic]) =>
        <button key={v} type="button" className="btn" aria-pressed={mview === v && !(fit && v === 'follow')} onClick={() => { setMview(v); setFit(false); }} data-view-3d={v === '3d' ? (can3 ? 'site' : 'lidar') : undefined}><svg className="ic" viewBox="0 0 24 24">{ic}</svg><span translate="no">{t}</span></button>)}{/* 46 px 칸: 글은 여기서 직접 고름(사전 「로봇」 = 탭 이름 Robots 로 넘침 · W89 16:48) */}
    </div>}
    {!light && <div className="vig" />}
    <div className="tl">
      {/* 폰 4 판 왼쪽 위 「뒤로」(시안 d1 .gback): 홈으로. 조종권을 쥐었으면 기존 끝내기(입력 0 → 반납) · 반납 확인 뒤에만 홈 */}
      {PHONE_V4.on && <button type="button" className="g dk u1-back" aria-label="홈으로" data-u1-back onClick={() => { if (l.lease) { v4Back.id = r.id; endDrive(r.id, c.go); } else if (!l.releasing) { v4Back.id = ''; c.go('home'); } }}>
        <Ic s={20}><path d="m15 18-6-6 6-6" /></Ic></button>}
      <button type="button" className="g dk row u1-chip" aria-expanded={chip} aria-controls="u1-pane" onClick={() => setChip(!chip)} style={{ left: PHONE_V4.on ? '56px' : '12px', top: '12px', height: '44px', padding: '0 12px 0 7px', gap: '9px' }}>
        <span className="u1-ico"><Ic s={17}><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4" /></Ic>
          {r.sim && !r.demo && <span className="u1-simk" title="시뮬" aria-hidden="true"><Ic s={9}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></Ic></span>}   {/* 세로 폰: 「시뮬」 표 대신 아이콘 머리 표(W36 · 글은 .tag 에 숨겨 읽기 프로그램용) */}
          {/* 시안 머리 표: 사람(앱 · 담당 조종) · 리모컨이 먼저면 게임패드(u1_9) */}
          <span className="op" data-u1-op={remote ? 'pad' : 'person'}><Ic s={10}>{remote ? PAD : PERSON}</Ic></span></span>
        <span className="chipnum" translate="no">{r.name}</span>{r.sim && !r.demo && <span className="tag">시뮬</span>}
        {r.battery != null && <span className="bat" data-tone={batNow?.tone} style={{ marginLeft: 0, '--soc': `${Math.max(0, Math.min(100, r.battery))}%` } as CSSProperties}><i /><span className="u1-batt">{pct(r.battery)}</span></span>}
        {!(chipNow.text === '정지 잠금' && stopLatched(r, l)) && !(scanOn && chipNow.text === '상태 모름') && <span className={`u1-st ${chipNow.tone}`} data-keep={chipNow.keep ? '' : undefined} title={chipNow.text}>{chipNow.text}</span>}{/* 잠금 확인됨 = 섬 LATCH_LINE 한 곳(W133) · 왼쪽 위 빨간 「정지 잠금」 은 뺌 · 스캔 겹 · 고르기 칸 동안 「상태 모름」 글은 뺌(겹 한 줄 · 고르기 섬 한 줄이 같은 뜻 · 걸음 칩 「모름」 과 같은 규칙 W153 · W155) */}
        {(chip || mapRun) && <svg className="ic" viewBox="0 0 24 24" style={{ width: '14px', height: '14px', color: 'var(--mu)' }} aria-hidden="true" data-u1-chip-fold={chip ? 'up' : 'down'}><path d={chip ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} /></svg>}{/* 시안: 임무 화면(u1_1 · u1_11) 닫힌 칩은 아래 꺾쇠 · 펼치면 위(u1_10) · 조종 화면(u1_2) 은 없음 */}
      </button>
    </div>
    {/* 칩 펼침(시안 u1_10 .pane 네 줄): 기종 · 기체번호 / 조종 / Wi-Fi / 관절 최고 °C. 속도 · 지연 · 걷기 · 제어 줄과 시나리오 · 지도·목표 · 정책 단추는 시안에 없어 뺌(W88 · 폰 범위 lead 16:10) */}
    <div className="g pane" id="u1-pane" aria-label="로봇 상태" hidden={!chip}>
      <div className="row" style={{ gap: '7px' }} data-pane-id><span className="tag">{KIND_NAME[robotKind(r)]}</span><span style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--mu)' }}>{r.serial || '연결 때 받음'}</span></div>
      <div className="r" data-pane-holder><Ic s={15}>{PERSON}</Ic><span className="k">조종</span>{mine ? '나' : holderText(l, me, r)}{mine && <span className="v">폰</span>}</div>
      {/* 시안 u1_10 Wi-Fi 줄 자리: 로봇이 붙은 망 이름(SSID)은 서버가 주지 않음. 옛 「Wi-Fi 없음 · 로봇 연결됨」 은 「망 이름 모름」 과 「서버 연결됨」 을 한 줄에 붙여 반대 말로 읽혔다(W182 · 5195 흐름 48).
          실시간 metrics.link(망 종류 · 로봇 탭 링크 칸과 같은 값)가 있을 때만 「연결 · Wi-Fi/LTE/유선」 한 줄 · 없으면 줄 없음. 로봇 연결 상태는 오른쪽 위 연결 아이콘 한 곳(시안 u1_10 「서버 · 로봇 연결됨은 겹쳐 뺌」) */}
      {linkKind && <div className="r" data-pane-link><Ic s={15}><path d="M12 20h.01" /><path d="M2 8.82a15 15 0 0 1 20 0" /><path d="M5 12.859a10 10 0 0 1 14 0" /><path d="M8.5 16.429a5 5 0 0 1 7 0" /></Ic><span className="k">연결</span>{linkKind}</div>}
      <div className="r" data-pane-temp><Ic s={15}>{THERMO}</Ic><span className="k">관절</span>{hot ? `최고 ${Math.round(hot.t)} °C` : '온도 받지 못함'}{hot && <span className="v">{lv ? HEAT_WORD[lv] : '정상'}</span>}</div>
    </div>
    {/* 작은 지도(시안 .mm 자리 · 꼴). 누르면 큰 보기를 지도로. 반납 중에는 숨김(보기 단추로 같은 일) */}
    {/* 임무 전(W48 · 팀장 11:02): 지도 없이 라이다만(폰에는 라이다 단추가 없어 이 칸이 라이다 자리) · 누름 없음 · 받는 영상이 없으면 칸도 없음 */}
    {/* W187: 라이다 그림이 아직 없으면 칸도 없음(빈 흰 상자 · 사진 41-k09-control-932) · 큰 지도는 오른쪽 「지도로」 */}
    {/* 작은 칸 누름 = 큰 칸과 맞바꿈(팀장 12/03 06:44 · PC 로봇 탭과 같은 규칙): 라이다 · 지도 작은 칸을 누르면 그 보기가 크게, 카메라는 작은 칸으로 */}
    {PHONE_V4.on ? <>
      {!l.releasing && real && view === 'rgb' && !mapBig && <button type="button" className="g dk mm dv-mini p4-sub" aria-label={`${P4_SUBS[subv]} 크게`}
        data-u1-mini-lidar={subv === 'lidar' || undefined} data-u1-mini-depth={subv === 'depth' || undefined} data-u1-mini-map={subv === 'map' || undefined} data-u1-mini-3d={subv === '3d' || undefined} onClick={() => setView(subv)}>
        {subv === 'depth' ? r.sim ? <Depth4 fs={fs} c={c} r={r} small /> : <Video fs={fs} depth small /> : subv === 'lidar' ? <Lidar4 fs={fs} sim={!!r.sim} small /> : subv === '3d' ? <View3D c={c} r={r} /> : <MapView fs={fs} site={{ c, r }} />}
        <span className="sl" aria-hidden="true">{`${P4_SUBS[subv]} · 누르면 크게`}</span></button>}
      {!l.releasing && real && view !== 'rgb' && <button type="button" className="g dk mm dv-mini p4-sub" aria-label="카메라 크게" data-u1-mini-cam onClick={() => setView('rgb')}>
        <CamView fs={fs} c={c} r={r} small bright={down} /><span className="sl" aria-hidden="true">카메라 · 누르면 크게</span></button>}
      {!l.releasing && real && !mapBig && <SubPick cur={subv} light={light} has={subHas}
        pick={(v) => { setSubPick(v); if (view !== 'rgb') setView('rgb'); }} />}
      {/* MB21(팀장 11/29 05:24 「'앞 카메라'가 있었는데 빠졌네, 다시 넣어」): 큰 칸이 카메라일 때 이름 표지 · 작은 칸 고르개 아래 */}
      {real && view === 'rgb' && !mapBig && <span className="g dk u1-vtag" data-u1-vtag>앞 카메라</span>}</>
    : <>    {!l.releasing && !mapBig && view !== 'lidar' && noMap && real && hasPicture(fs.lidar) && <button type="button" className="g dk mm dv-mini" style={{ left: '12px', top: '64px', width: '140px', height: '96px', borderRadius: '16px', overflow: 'hidden', padding: 0 }}
      aria-label="라이다 크게" data-u1-mini-lidar onClick={() => setView('lidar')}><MapView fs={fs} /></button>}
    {!l.releasing && drv && (view === 'map' || view === 'lidar') && real && <button type="button" className="g dk mm dv-mini" style={{ left: '12px', top: '64px', width: '140px', height: '96px', borderRadius: '16px', overflow: 'hidden', padding: 0 }}
      aria-label="카메라 크게" data-u1-mini-cam onClick={() => setView('rgb')}><Video fs={fs} small bright={down} /></button>}
    {!l.releasing && !mapBig && view !== 'lidar' && !noMap && real && <button type="button" className="g dk mm dv-mini" style={{ left: '12px', top: '64px', width: '140px', height: '96px', borderRadius: '16px', overflow: 'hidden', padding: 0 }}
      aria-label="지도 크게" onClick={() => setView('map')}>
      <MapView fs={real ? fs : null} site={{ c, r }} /></button>}</>}   {/* 지도가 큰 바탕이면(W80) 이 칸은 없고 보기 단추 「카메라」 로 돌아옴(왼쪽 지도 시점 열 자리) */}
    {/* 오른쪽 줄(시안 .col): 첫 줄(연결 · ⋯)은 머리줄 겹 .u1-top. 조종 중(시안 u1_2 · u14_2) = 모드 · 지도로, 조종 전 · 임무(시안 u1_1 · u1_11) = 모드 · 조종 · 일시정지(이어 가기).
        「조종 끝내기」 는 시안에 없어 ⋯ 메뉴 「끝내기」 하나로(W88). 조종권 단추(D11 lease_actions)는 그 일이 있을 때만 */}
    <div className="col u1-col">
      {/* 걷기 모드를 모름(「모름」) + 스캔 겹 · 서버 끊김 = 칩을 숨김(빈 상태 글 금지 · W153). 그 밖(조종 · 조종 전)은 「모름」 칩 그대로 */}
      {!(gaitCur == null && (scanOn || down)) && <button type="button" className="g dk u1-mode" data-a23="mode" title={r.sim ? undefined : controlText(l.state?.control, gaitCur)} aria-expanded={sheet === 'policy'} onClick={modeTap}>
        <b>{gaitNow}</b><span data-control={l.state?.control ?? ''}>{gaitSub}</span></button>}
      {drv ? !PHONE_V4.on && <button type="button" className="g dk btn u1-tomap" style={{ height: '44px', borderRadius: '14px' }} data-u1-tomap={view === 'map' ? 'cam' : 'map'} onClick={() => setView(view === 'map' ? 'rgb' : 'map')}>
          <Ic s={18}>{view === 'map' ? <><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z" /><circle cx="12" cy="13" r="3" /></> : MAP_IC}</Ic><span translate="no">{view === 'map' ? (en ? 'Camera' : '카메라로') : (en ? 'Map' : '지도로')}{/* 92 px 칸: 영어 글은 여기서 고름(사전 「지도로」 = Back to map 은 두 줄 · W89 16:48) */}</span></button>
        : <button type="button" className="g dk btn u1-go" style={{ height: '44px', borderRadius: '14px' }} disabled={!!why} aria-describedby={why && !scanOn ? whyId : undefined} onClick={() => start()}>
          <Ic s={18}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /></Ic>조종</button>}
      {la && LEASE_LABEL[la] && <button type="button" className="g dk btn u1-lease" style={{ height: '44px', borderRadius: '14px' }} data-u1-lease={la} data-a23={la === 'recall' ? 'recall' : undefined}
        disabled={recalling || undefined} onClick={() => leaseGo(r.id, la, neutral)}>{recalling ? '회수 중…' : LEASE_LABEL[la]}</button>}   {/* D11: 서버 lease_actions 그대로(PC 로봇 탭과 같은 규칙) */}
      {l.lease && <button type="button" className="g dk btn u1-lease" style={{ height: '44px', borderRadius: '14px' }} data-u1-give disabled={!!l.giveOut || undefined} onClick={() => rt.giveAsk(r.id)}>{giveLabel(l)}</button>}   {/* 넘겨주기(12/05): PC 로봇 탭과 같은 길 */}
      {mrun && mrun.status !== 'PAUSED' && <button type="button" className="g dk btn" style={{ height: '44px', borderRadius: '14px' }} disabled={!!pauseWhy || l.holder?.type !== 'RUN'} title={l.holder?.type !== 'RUN' ? '임무가 조종권을 쥐고 있을 때 일시정지할 수 있습니다.' : undefined} onClick={() => start()} data-u1-pause>
        <Ic s={18}><path d="M9 6v12M15 6v12" /></Ic>일시정지</button>}
      {mrun && mrun.status === 'PAUSED' && !l.holder && <button type="button" className="g btn u1-resume" style={{ height: '44px', borderRadius: '14px' }} disabled={!!why} onClick={resumeOnce} data-u1-resume-take>
        <Ic s={18}>{PLAY}</Ic><span translate="no">{r.sim ? (en ? 'Resume' : '이어 가기') : (en ? 'Take over' : '조종 받기')}</span></button>}   {/* 실기는 받은 뒤에도 화면에서 잇지 못함(runGate) → 하는 일(조종권 받기) 그대로 「조종 받기」 (검토 65d8fae1 짚을 것 1) */}
    </div>
    {PHONE_V4.on && modeOpen && !(gaitCur == null && (scanOn || down)) && <ModeList cur={gaitCur} avail={gait.avail} light={light} close={() => setModeOpen(false)} pick={(g) => gaitRef.current(g)} />}
    {/* 「조종 시작」(시안 u1_3 자리 · 정지 위 92 × 48) = 잠금 해제 한 번(12/07: 확인 창 없음 · startUnlock = 옛 창 「일어서기」 와 같은 unlockGo). 엎드림(u1_5)이면 정지 자리의 큰 초록 단추(「일으킬까요?」 창)가 대신 */}
    {/* 4 판 정지 잠금 섬(시안 d4 .isle.full.warn.cs): 자물쇠 · 잠금 문장(PC 섬 · 관제 타일과 같은 latchLine) · 섬 안 「조종 시작」(= 오른쪽 「조종 시작」 과 같은 startUnlock) */}
    {/* 폰 4 판 d5 장애물 섬(시안 d5 · mai 12/03 판정 2 · 5): 계약에 장애물 거리 · 방향이 없어 거리 없는 완전한 문장. 자료 = 임무 길 막힘(NAV_GOAL_REJECTED) · 목표점 막힘(BLOCKED · STALL) */}
    {PHONE_V4.on && !stopLatched(r, l) && l.state?.latched !== true && (blockedRun && routeShut !== blockedRun.run_id || (goalNow?.reason === 'BLOCKED' || goalNow?.reason === 'STALL') && !!goalRow) && <div className="p4-isle caution" role="status" data-u1-route data-p4-obstacle>
      <span className="iic"><Ic s={15}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4M12 17h.01" /></Ic></span>
      <span className="tx">{OBSTACLE_LINE}</span>
      {blockedRun && routeShut !== blockedRun.run_id && <button type="button" className="ib" onClick={() => setRouteShut(blockedRun.run_id)}>닫기</button>}</div>}
    {PHONE_V4.on && (stopLatched(r, l) || (mine && l.state?.latched === true && !lying)) && <div className="p4-isle warn" role="status" data-stop-band data-u1-latch={r.name}>
      <span className="iic"><Ic s={15}><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></Ic></span>
      <span className="tx">{latchLine({ why: refusedText(l.state?.unlock_refused) })}</span>
      {mine && !lying && <button type="button" className="ib u1-unlock" onClick={startUnlock}>조종 시작</button>}</div>}
    {!PHONE_V4.on && mine && l.state?.latched !== false && !lying && <button type="button" className="g dk btn u1-unlock" style={{ right: '12px', bottom: '88px', width: '92px', height: '48px', borderRadius: '14px', zIndex: 5 }} onClick={startUnlock}>
      <Ic s={18}>{PLAY}</Ic>조종 시작</button>}
    {lyingStop && <button type="button" className="go u1-rise" style={{ right: '12px', bottom: '88px', width: '92px', height: '68px', zIndex: 5 }} onClick={restart.open} data-u1-rise>
      <Ic s={20}>{PLAY}</Ic>조종 시작<small>일어섭니다</small></button>}
    {/* 말하기(시안 u1_2 · 정지 위 68 × 44 · 높이는 u1.app.css 아래 기준). PC 로봇 탭 말하기와 같은 길(voice.tsx · 누르는 동안 듣기 → 서버 → 결과 한 줄). 「다시 시작」 이 그 자리를 쓰는 동안은 숨김(시안 u1_3) */}
    {/* 로봇 마이크 「헤이 풋홀드」 켜고 끄기: 조종 화면에 늘 보임(팀장 12/07 13:51 · Codex 0dd5 막음 4 모바일 가로 조종). 말하기 위 · 시뮬 · 끊김은 밝은 회색 */}
    <RobotWakeSwitch robot={r.id} sim={!!r.sim} />
    {voiceOn && !(mine && l.state?.latched !== false) && !down && !waitStop && <button type="button" className="g dk btn u1-talk" style={{ right: '24px', width: '68px', height: '44px', borderRadius: '22px', zIndex: 5 }} onClick={talk.toggle}
      aria-pressed={talk.phase === 'listen'} data-voice={talk.phase} data-u1-talk data-a23="talk">
      {/* 시안 u1_13: 듣는 동안 초록 채움 · 소리 막대 */}
      {talk.phase === 'listen' ? <span className="row u1-bars" aria-hidden="true">{[6, 12, 16, 9, 13, 5].map((h, i) => <i key={i} style={{ height: `${h}px` }} />)}</span>
        : <Ic s={18}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></Ic>}{talk.phase === 'listen' ? '듣는 중' : talk.phase === 'send' ? '보내는 중' : '말하기'}</button>}
    {/* Damping(시안 u1_3): 정지 잠금 중 정지 자리(오른쪽 아래 92 × 68)를 대신한다. App 정지 단추는 그동안 숨김(useStopSwap) · Space 정지는 그대로.
        나타난 뒤 1 초는 잠김(DAMP_LOCK_MS · 정지를 두 번 누른 손가락이 이어지지 않게) · 한 번 = 위 줄 안내, 3 초 안에 한 번 더 = Damp */}
    {dampOn && <button type="button" className={`stop u1-damp${noDamp != null ? ' gray' : ''}`} style={{ right: '12px', bottom: '12px', width: '92px', height: '68px' }} onClick={damp} aria-disabled={!dampReady || noDamp != null || undefined} data-u1-damp data-lock={dampReady ? undefined : ''} data-u1-tilt-no={noDamp != null ? '' : undefined}>
      <Ic s={20}><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="9" /></Ic>{en ? <>Damping<small>힘 빼기</small></> : '힘 빼기'}</button>}   {/* 한국어 = 「힘 빼기」 하나(W128 · 다른 단추와 같은 결) · 영어는 그대로 */}
    <div className="u1-notices">
      {/* 위 줄 띠(시안 .ban · top 12 · 칩과 종 사이): 정지 결과(App 띠 칸) · Damping 안내 · 힘 뺌 · 서버 끊김 · 리모컨 우선 · 관절 온도(시안 u3_2 .al) */}
      <div className="u1-topban" data-u1-top><div data-u1-band-slot ref={setBandSlot} />
        {down ? <p className="ban amb" role="status" data-u1-down>
            {/* 시안 u1_8 자리 · 글 = 「서버 연결 끊김 · 정지는 리모컨으로」(정지 길을 이 한 줄에 · 끊긴 동안 누른 정지의 결과도 이 줄 글 STOP_TRIED_DOWN · W168 · W153 · 옛 W148 「… 다시 연결 중」) · 단추도 PC 와 같은 「다시 연결」 = rt.reconnect(W150 · 옛 「점검」 = u2_4 순서 점검 화면).
                PC 의 「핫스팟으로 바꾸기」 는 넣지 않음: 칩과 종 사이 띠 폭에 글 + 두 단추가 넘치고, 누르면 펼치는 네 줄 안내가 가로 폰 430 px 높이에서 조종 판을 덮음(앱 폰 띠 data-link-band 도 같은 까닭으로 「다시 연결」 하나) */}
            <Ic s={17}><path d="M10.94 5.274A7 7 0 0 1 15.71 10h1.79a4.5 4.5 0 0 1 4.222 6.057" /><path d="M18.796 18.81A4.5 4.5 0 0 1 17.5 19H9A7 7 0 0 1 5.79 5.78" /><path d="m2 2 20 20" /></Ic>{l.stop?.phase === 'sending' || l.stop?.phase === 'unsure' ? STOP_TRIED_DOWN : link === 'denied' ? SERVER_DENIED_STOP : SERVER_OFF_STOP}<button type="button" className="banbt" data-reconnect onClick={() => rt.reconnect()}>다시 연결</button></p>
          : <>
          {noDamp != null && <p className="ban red" role="status" data-u1-tilt><Ic s={16}><path d="M3 20h5v-5h5v-5h5V5h3" /></Ic>{tiltText(noDamp)}</p>}{/* 시안 u1_4 .ban.red · 계단 아이콘 */}
          {armed && dampOn && noDamp == null && <p className="ban red" role="status" data-damp-hint><Ic s={16}><path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></Ic>{DAMP_HINT}</p>}{/* 아이콘 = 시안 u1_3 .ban.red 팔각 */}
          {/* 다시 시작 창(u1_6)이 뜨면 힘 뺀 띠는 숨김(시안 · GATE 9645a37e R-11) */}
          {damped && mine && !restart.live && <p className="ban amb" role="status" data-damped><Ic s={17}><path d="M4 17h16" /><path d="M7 17c0-3 2-5 5-5s5 2 5 5" /><path d="M12 4v5M9.5 6.5L12 9l2.5-2.5" /></Ic>{DAMPED_TEXT}</p>}
          {modeNo && <p className="ban amb" role="status" data-u1-mode-no><Ic s={17}><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></Ic>{modeNo}</p>}{/* 조종권 없이 고른 모드 · 조종권 못 받음(mai 17:22 결정 3) */}
          {remote && <p className="ban amb" role="status" data-u1-remote><Ic s={17}>{PAD}</Ic>{REMOTE_BACK}</p>}
          {blockedRun && routeShut !== blockedRun.run_id && <div className="g dk al" role="status" data-u1-route><span className="ico" style={{ background: 'rgba(217,162,31,.16)', color: '#d9a21f' }}><Ic s={17}><circle cx="6" cy="19" r="3" /><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" /><circle cx="18" cy="5" r="3" /></Ic></span>
            <div style={{ flex: 1, minWidth: 0 }}><b>{ROUTE_TITLE}</b><p>{routeWhere(blockedRun, mis, routeAt)}</p></div>
            <button type="button" className="bt sbtn" onClick={() => setRouteShut(blockedRun.run_id)}>닫기</button></div>}{/* 시안 u3_1 · 「다시 시도 · 건너뛰기」 는 끝난 실행을 잇는 서버 길이 없어 뺌(W177) */}
          {hotBand && hot && <div className="g dk al" role="status" data-temp-band={hotBand}><span className="ico" style={heatRed(hotBand) ? { background: 'rgba(224,74,47,.12)', color: '#b8361f' } : { background: 'rgba(217,162,31,.14)', color: '#a86a00' }}><Ic s={17}>{THERMO}</Ic></span>
            {/* 시안 u3_2 배치: 굵은 줄 = 「관절 온도 71 °C · 위험」, 아래 줄 = 관절 이름 · 할 일. 할 일 글은 팀장 12:54 HEAT_SAY 그대로(시안의 「걷기 계속」 안내는 실기 과열 보호와 맞지 않음 · GATE 208d5a68) */}
            <div style={{ flex: 1, minWidth: 0 }}><b>{'관절 온도 '}{hotG?.vals ?? `${Math.round(hot.t)} °C`}{' · '}{HEAT_WORD[hotBand]}</b><p>{hotG ? <>{hotG.name}{' · '}</> : null}{HEAT_SAY[hotBand]}</p></div>
            <button type="button" className="bt sbtn" onClick={() => setTempShut(hotBand)}>닫기</button></div>}   {/* 시안 u3_2 · 단계 · 글은 proto/u5 heatStage 한 곳(팀장 11/30 12:54 · 실기는 과열 보호로 주저앉음) */}
        </>}
      </div>
      {/* 아래 띠 줄: 작은 지도와 오른쪽 줄 사이 · 조종 까닭 · 막음 · 결과 한 줄(시안 밖 · 앱 글). 서버가 끊기면 위 줄 띠 하나만(시안 u1_8) */}
      <div className="u1-says" data-u1-stack ref={saysRef}>{down ? null : <>
        {see && (['rgb', 'lidar'] as const).filter((ch) => feedRefused(fs[ch])).slice(0, 1).map((ch) => ban('amb', driveFeedText(fs[ch], ch), { 'data-u1-feed-refused': ch }))}   {/* 영상 거절 글은 띠로(W133 · mai 04:24: 조종 중에도 칸은 「… 신호 없음」 한 줄) */}
        {see && (fs.rgb.why === BODY_FAULT || fs.lidar.why === BODY_FAULT) && ban('amb', MEDIA_FAULT, { 'data-u1-media-fault': true })}   {/* W133(mai 04:24): 칸은 「… 신호 없음」 한 줄 · 사람이 할 일(랜선)만 띠 한 줄 */}
        {/* 스캔 겹 · 고르기 칸이 떠 있는 동안(scanOn)은 조종 상태 두 줄(조종하는 사람 · 막는 까닭)을 쉼: 겹 · 고르기가 그 자리 한 줄(알림 한 자리 C1 · W150 run7). 겹이 없으면 그대로 */}
        {!mine && !mapRun && !scanOn && !chip && !actMsg && whoLine !== NO_HOLDER && ban('u1-who', whoLine)}   {/* mai 04:48: 아무도 안 쥠 = 섬 글 없음(「없음」 글 금지 · 할 일 「조종」 은 오른쪽 단추) · 동작 결과 한 줄이 뜨면 그 하나만(섬 하나 · 하나씩) */}   {/* 임무 화면은 칩 · 카드가 같은 정보(시안 u1_1) · 칩 판을 펼치면 판 「조종」 줄 한 곳(W182) */}
        {why && !scanOn && <p className={`ban ${driveBlock(c.user, r) ? 'amb' : 'u1-info'}`} role="status"><span id={whyId} className="fh-why" data-why>{why}</span>
          {l.outgoing && <button type="button" className="banbt" disabled={l.outgoing.canceling} onClick={() => rt.cancel(r.id)}>요청 취소</button>}</p>}
        {stalled && ban('red', STALLED, { 'data-stalled': true })}
        {!remote && <DriveInputNote devices={rt.now() - l.stateAt < 3000 ? l.state?.devices : null} cls="ban amb" />}
        {l.notice && l.notice !== GRANT_TEXT && ban('u1-info', PHONE_V4.on && l.notice === SERVER_PHONE_DIRECT ? PHONE_DIRECT_V4 : l.notice)}   {/* 「조종권을 받았습니다 · 잠금 해제 후 조종하세요」 는 시안에 없음: 「다시 시작」 단추가 같은 일(W88) */}
        {ready && !(real && ok) && long && ban('u1-info', REAL_WAIT, { 'data-real-wait': true })}   {/* 실기 손잡이 안내(REAL_STICK) 두 줄은 시안에 없어 뺌(W88) */}
        {batNow && batNow.text !== chipNow.text && ban(batNow.tone === 'bad' ? 'red' : 'amb', `${batNow.text} · 배터리를 확인하세요`, { 'data-u1-bat-warn': batNow.tone })}   {/* W187: 정지 잠금 등 다른 상태가 칩을 차지해도 배터리 주의 · 경고는 한 줄(칩이 이미 같은 글이면 없음) */}
        {actMsg && ban('u1-info', actMsg, { 'data-act-msg': true })}
        {!actMsg && unlockNote && ban(unlockNote.includes(UNLOCK_WAIT_LINE) ? 'u1-info' : 'amb', unlockNote, { 'data-u1-unlock': true })}   {/* W181 풀기 누름 결과 한 줄 */}
        {goalRow && !actMsg && !(PHONE_V4.on && (goalNow?.reason === 'BLOCKED' || goalNow?.reason === 'STALL')) && ban(goalRow.tone === 'caution' ? 'amb' : 'u1-info', goalRow.text, { 'data-u1-goal-line': true })}   {/* 목표점 한 줄(W119) */}
        {sheet !== 'policy' && gait.msg && ban('u1-info', gait.msg, { 'data-gait-out': true })}   {/* 걷기 모드 결과 · 거절: 확인 창이 정책 시트를 닫으므로 시트 밖 띠에도(시트가 열리면 그 안 한 줄) */}
        {padWhy && mine && ban('amb', padWhy, { 'data-stick-why': true })}
        {back && mine && real && ok && !combo && !padWhy && !allow(cmdOf(['down'])) && ban('amb', CAP_BLOCK, { 'data-back-block': true })}
        {side && mine && real && ok && !combo && !allow(cmdOf(['left'])) && ban('amb', SIDE_BLOCK, { 'data-side-block': true })}
        {combo && mine && ban('amb', COMBO_BLOCK, { 'data-combo-block': true })}
        {exp && mine && ban('u1-info', DEMO_EXP, { 'data-demo-exp': true })}
        {myRun && <p className="ban u1-info dv-run" role="status" data-u1-runctl><span>임무 {RUN_STATUS[myRun.status]} · {myRun.progress.done}/{myRun.progress.total}</span>
          {runGate ? <span>{runGate}</span> : <button type="button" className="banbt" disabled={runBusy} onClick={() => (quick ? resumeOnce() : rt.run(r.id, runMain[0], { run_id: myRun.run_id }))}>{runMain[1]}</button>}
          {/* PC 임무 중 「이전 지점 · 다음 지점」(robotu4 jflow · gotoGo)과 같은 길 · 같은 판정(팀장 12/03 13:30 4번) */}
          {!runGate && <><button type="button" className="banbt" aria-disabled={runBusy || myRun.step <= 0 || undefined} onClick={() => (myRun.step <= 0 ? undefined : gotoGo(myRun.step - 1))} data-u1-goto="prev">{GOTO_PREV}</button>
          <button type="button" className="banbt" aria-disabled={runBusy || myRun.step >= myRun.progress.total || undefined} onClick={() => (myRun.step >= myRun.progress.total ? undefined : gotoGo(myRun.step + 1))} data-u1-goto="next">{GOTO_NEXT}</button></>}</p>}
        {myRun && rq?.phase === 'rejected' && ban('amb', runSay(rq.code ?? '', r.name), { 'data-u1-run-why': true })}
        {r.mission && !myRun && <p className="ban u1-info dv-run"><span>시나리오: {r.mission}</span><span data-run-stop>멈추려면 STOP</span></p>}
      </>}
      </div>
    </div>
    {/* 손잡이(팀장 11-28 17:33 · PC 로봇 탭과 같은 robotact stickTok): 왼쪽 = 이동(앞 · 뒤 · 옆 · 큰 축 하나), 오른쪽 = 돌기. 문턱 0.3 */}
    {mine && <><Stick cls="stick" label="이동" both shown={[kin.f, kin.s]} on={ready} epoch={0} gen={gen} press={nowRef.current} set={(y, x) => { input.current.st[0] = stickTok('L', -x, -y); input.current.an.f = y; input.current.an.s = x; stickSay(); }} grip={(o) => { input.current.sg[0] = o; }} lift={send} />
      <Stick cls="stick" label="회전" shown={[0, kin.t]} on={ready} epoch={0} gen={gen} press={nowRef.current} set={(x) => { input.current.st[1] = stickTok('R', -x, 0); input.current.an.t = x; stickSay(); }} grip={(o) => { input.current.sg[1] = o; }} lift={send} /></>}
    {/* 설정 확인 알약: 시안 밖 · 새로 그림. 설정을 몰라 입력이 0 이 되는 순간만 동작 줄 위 가운데(10 초 넘으면 위 띠로) */}
    {unknown && zero && !long && <p className="u1-pill" role="status" data-real-wait-pill data-off-proto="settings-pill">{REAL_WAIT_PILL}</p>}
    {mapRun && (mrun || mis) && <MissionCards key={mapRun.run_id} robot={r.id} m={mis} run={mapRun} hold={lockFirst?.text} />}
    {/* 임무 없는 첫 화면(V15 · 조정 04:20): 다음 일 카드 · 오늘 남은 일이 없으면 「임무 추가」(폰에는 임무 탭이 없어 PC 에서 하라는 한 줄) */}
    {!mapRun && !mine && mapBig && !scanOn && <HomeCard robot={r.id} add={() => say(en ? ADD_MISSION_PC_EN : ADD_MISSION_PC)} />}
    {/* 아래 동작 줄(시안 u1_2 .act 일곱): 지금 못 누르는 것(순정 확인 전 · 저수준 중 · START 중 일어서기)은 흐리게(.na), 눌러도 보내지 않고 까닭 */}
    <div className="act" aria-label="동작">{actBtns()}</div>
    {/* 낮은 세로 폰(u1.app.css 높이 문턱)에서만 보임: 줄 대신 이 단추 → 「동작」 시트(같은 일곱 · 같은 막음 · 같은 길) */}
    <button type="button" className="g dk btn u1-acts" aria-expanded={acts} onClick={pickActs} data-u1-acts>동작</button>
    {/* 시나리오가 쥔 로봇 «조종 시작» 확인(시안 .scrim + .dlg · 가림막은 손가락을 막지 않음) */}
    {ask != null && ask === (l.state?.run?.run_id ?? '') && l.holder?.type === 'RUN' && <><div className="scrim" />
      <div className="g dk dlg dv-ask" role="dialog" aria-labelledby="dv-run-t">
        <div className="h" id="dv-run-t">조종 시작</div>
        <div className="s"><span translate="no">{r.name}</span>이 시나리오를 실행 중입니다. 조종을 시작하면 시나리오가 일시정지됩니다.</div>
        <div className="bts"><button type="button" className="dsec" onClick={() => setAsk(null)}>취소</button><button type="button" className="dpri" onClick={() => start(ask)}>일시정지하고 조종</button></div>
      </div></>}
    {modeAsk && modeBind.live && <><div className="scrim" />
      <div className="g dk dlg" role="dialog" aria-label="걷기 모드 바꾸기" data-u1-mode-ask>
        <div className="h">{GAITS.find((x) => x.g === modeAsk)!.name} Mode 로 바꿀까요?</div>
        <div className="s">{gaitIn ? `지금 ${gaitNow}.` : gaitCur ? `지금 ${gaitNow} Mode · ${GAIT_NOTE[gaitCur] ?? ''}.` : '지금 모드는 모릅니다.'} 바꾸는 동안 약 1 초 조종할 수 없습니다. 로봇이 멈춘 상태에서만 바뀝니다.{!mine && <span data-u1-mode-lease> {MODE_LEASE_FIRST}</span>}</div>
        {/* 모드 넷을 늘 보임(W115 · 팀장 23:15 · PC 로봇 탭 u4_7 창과 같게): 고르면 위 제목이 바뀜 · 로봇이 못 쓰는 모드는 흐리고 못 고름 */}
        <div className="bts" role="group" aria-label="걷기 모드" data-u1-gaits>{GAITS.map((x) => {
          const off = !!gait.avail && !gait.avail.includes(x.g), on = x.g === modeAsk;
          return <button key={x.g} type="button" className="dsec" aria-pressed={on} aria-disabled={off || undefined} data-u1-gait={x.g}
            style={{ ...(on ? { border: '1.5px solid var(--pr)', color: 'var(--pr)' } : {}), ...(off ? { opacity: 0.45 } : {}) }} onClick={() => { if (!off) setModeAsk(x.g); }}>{x.name}</button>;
        })}</div>
        <div className="bts"><button type="button" className="dsec" data-u1-mode-cancel onClick={() => { setModeAsk(null); modeBind.close(); }}>취소</button>
          <button type="button" className="dpri" onClick={() => { const g = modeAsk; setModeAsk(null); modeBind.go(() => (rt.get(r.id).lease ? gait.press(g) : modeLease(g))); }}>바꾸기</button></div>
      </div></>}
    {restart.live && <><div className="scrim" />
      <div className="g dk dlg" role="dialog" aria-label="다시 시작 확인" data-restart-ask>
        <div className="h">{RESTART_ASK(r.name)}</div>
        <div className="s">{RESTART_TEXT_PHONE}</div>
        <div className="bts"><button type="button" className="dsec" onClick={() => { setStandGo(false); restart.close(); }}>취소</button>
          <button type="button" className="dpri" onClick={() => { const once = standGo && quick; setStandGo(false); restart.go(() => (once ? goOnce() : unlockGo())); }}>일어서기</button></div>
      </div></>}
  </div>;

  return <section className="dv ph" style={{ flexBasis: '100%' }} aria-label="조종" onContextMenu={(e) => e.preventDefault()}>
    <div className="dv-body">
      <div className={`dv-stage ${view}`}>
        {view === 'map' ? null : view === '3d' ? <View3D c={c} r={r} g={goalG} /> : view === 'lidar' ? PHONE_V4.on && real ? <Lidar4 fs={fs} sim={!!r.sim} site={{ c, r, g: goalG }} /> : <MapView fs={real ? fs : null} big /> : view === 'rgb' ? <CamView fs={real ? fs : null} c={c} r={r} bright={down} /> : r.sim && real ? <Depth4 fs={fs} c={c} r={r} /> : <Video fs={real ? fs : null} depth bright={down} />}{/* 지도 큰 보기는 u1 바탕 층(u1-bigmap · W80) */}
        {u1}
        {c.scan}{/* 지도 스캔 겹(시안 u14_2): 단추 겹(.u1d)과 같은 z 1 이라 그 뒤에 두어 위에 보이고 누름도 받음(W148 · 큰 바탕 지도 u1-bigmap 이 덮던 것) · 조종권 요청 창보다 아래 */}
        {check && <div className="u1-check" data-u1-check style={{ position: 'absolute', inset: 0, zIndex: 70 }}><PhoneCheck r={r} server={!down} again={() => rt.reconnect()} back={() => setCheck(false)} /></div>}{/* 정지(머리 겹 z 80)는 그 위 그대로 */}
        {q && <TakeoverAsk id="dv-ask-t" chief={approvalRoute(q.route)} title={approvalRoute(q.route) ? chiefAsk(q, r.name) : `${q.name || '다른 사람'} 님이 ${r.name} 조종권을 요청했습니다${durTail(q)}`}
          left={secs(q.until, now)} bar={(Math.max(0, q.until - now) / q.ms) * 100}
          give={pointerOnly(() => rt.respond(r.id, true))} keep={pointerOnly(() => rt.respond(r.id, false))} />}
        {sheet && <Sheet title={PHONE_SHEETS.find((x) => x.id === sheet)!.label} close={() => pick(null)}>{sheet === 'policy' && gait.row || SHEET[sheet](c)}</Sheet>}
        {acts && <Sheet title="동작" close={() => setActs(false)} act><div className="fh-row" role="group" aria-label="동작">{actBtns('btn')}</div></Sheet>}
      </div>
    </div>
  </section>;
}
const THERMO = <path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />;
const PERSON = <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>;
const PAD = <><line x1="6" x2="10" y1="11" y2="11" /><line x1="8" x2="8" y1="9" y2="13" /><line x1="15" x2="15.01" y1="12" y2="12" /><line x1="18" x2="18.01" y1="10" y2="10" /><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z" /></>;
const PLAY = <path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" />;
const MAP_IC = <><path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z" /><path d="M9 3v15M15 6v15" /></>;
const Ic = ({ s, children }: { s: number; children: ReactNode }) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px` }} aria-hidden="true">{children}</svg>;

/** RGB·뎁스·지도 칸. fs = 서버 drive-media 로 받은 자료(PC serverdrive DriveView · LidarMap 그대로). 받은 값이 없으면 흐린 카메라 꼴만(가짜 그림 0 · critique 11-10 · 빈 상태 글 없음 W171).
 *  fs 가 없으면(서버 경유가 아닌 로봇) 연결 시도 없이 같은 꼴. 지도 칸 = 라이다 한 판을 위에서 본 그림(지도 만들기는 지도 탭) */
type Fs = Record<'rgb' | 'lidar' | 'depth', DriveFeed>;
function Video({ fs, depth, small, bright }: { fs: Fs | null; depth?: boolean; small?: boolean; bright?: boolean }) {
  if (fs) return <DriveView f={depth ? fs.depth : quietFeed(fs.rgb)} ch={depth ? 'depth' : 'rgb'} big={!small} bright={bright} quiet />;
  return <FeedNone ch={depth ? 'depth' : 'rgb'} label={depth ? '깊이 영상' : '카메라 영상'} />;   // 서버 경유가 아닌 로봇: 같은 칸 받는 중 빈 상태와 같은 흐린 카메라 꼴 · 글 없음(W171)
}
/** site = 폰 작은 지도(시안 u1_2 .mm · W31): 로봇 위치에 현장 판이 있으면 PC 로봇 탭 지도 칸(robotu4 SiteMini · 받는 대로)을 깔고 그 위에 같은 축척 · 로봇 가운데로 라이다.
 *  판이 없거나 · 아직 못 받았거나 · 라이다가 지도 기준(frame map · 판과 맞춤 모름)이면 오늘처럼 라이다만 */
let siteMini: SiteMiniT | null = null;
type SiteMiniT = typeof import('./screens/u4/robotu4').SiteMini;
function useSiteMini(on: boolean) {
  const [C, setC] = useState<SiteMiniT | null>(() => siteMini);
  useEffect(() => { if (on && !C) import('./screens/u4/robotu4').then((m) => { siteMini = m.SiteMini; setC(() => m.SiteMini); }, () => {}); }, [on]);   // eslint-disable-line react-hooks/exhaustive-deps
  return C;
}
/** 폰 4 판 카메라 칸: 받은 영상이 있으면 그것, 없는 시뮬 · 데모는 PC 로봇 탭 카메라 칸과 같은 시뮬 시점(robotu4 PhoneCam · 나중에 받음) */
type PhoneCamT = typeof import('./screens/u4/robotu4').PhoneCam;
let phoneCam: PhoneCamT | null = null;
function CamView({ fs, c, r, small, bright }: { fs: Fs | null; c: Ctx; r: Robot; small?: boolean; bright?: boolean }) {
  const [C, setC] = useState<PhoneCamT | null>(() => phoneCam), want = PHONE_V4.on && !!fs && !!r.sim && !hasPicture(fs.rgb);
  useEffect(() => { if (want && !C) import('./screens/u4/robotu4').then((m) => { phoneCam = m.PhoneCam; setC(() => m.PhoneCam); }, () => {}); }, [want]);   // eslint-disable-line react-hooks/exhaustive-deps
  const v = <Video fs={fs} small={small} bright={bright} />;
  return want && C ? <div className="dv-video p4-simview" style={{ position: 'absolute', inset: 0 }} data-u1-camera-sim><C c={c} r={r} none={v} /></div> : v;
}
/** 4 판 라이다 칸: PC 로봇 탭 라이다 칸과 같은 3D 점 판(바닥 · 로봇 모형 · 점이 없어도 판은 그림) */
/** 폰 시뮬 깊이 칸(robotu4 PhoneDepth · 나중에 받음 · PC 깊이 칸과 같은 시뮬 몸 깊이) */
type PhoneDepthT = typeof import('./screens/u4/robotu4').PhoneDepth;
let phoneDepth: PhoneDepthT | null = null;
function Depth4({ fs, c, r, small }: { fs: Fs; c: Ctx; r: Robot; small?: boolean }) {
  const [C, setC] = useState<PhoneDepthT | null>(() => phoneDepth);
  useEffect(() => { if (!C) import('./screens/u4/robotu4').then((m) => { phoneDepth = m.PhoneDepth; setC(() => m.PhoneDepth); }, () => {}); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return C ? <div className="dv-video p4-depth" style={{ position: 'absolute', inset: 0 }} data-u1-depth-sim><C c={c} r={r} fs={fs} big={!small} /></div> : <Video fs={fs} depth small={small} />;
}
type PhoneG = { robot: string; mine: boolean; say: (m: string) => void; lease: () => void };
type PhoneLidarT = typeof import('./screens/u4/robotu4').PhoneLidar;
let phoneLidar: PhoneLidarT | null = null;
function Lidar4({ fs, sim, small, site }: { fs: Fs; sim: boolean; small?: boolean; /** 큰 칸 길게 누름 목표점(robotu4 PhoneLidar · 로봇 위치 판으로 judgePick) */ site?: { c: Ctx; r: Robot; g: PhoneG } }) {
  const [C, setC] = useState<PhoneLidarT | null>(() => phoneLidar);
  useEffect(() => { if (site && !C) import('./screens/u4/robotu4').then((m) => { phoneLidar = m.PhoneLidar; setC(() => m.PhoneLidar); }, () => {}); }, [!!site]);   // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="dv-video p4-lidar" style={{ position: 'absolute', inset: 0 }}>{site && C ? <C c={site.c} r={site.r} g={site.g} feed={fs.lidar} />
    : <LidarMap feed={fs.lidar} real={!sim} empty="" bare compact={small} rear={false} wide={!small} />}</div>;
}
/** 지도 없는 큰 지도 칸 3D: 3DGS · 선틀 + 길게 누름 목표점(robotu4 PhoneLidar map · PC 우클릭 lidarPick 과 같은 식 · Codex 12/06 막음 2). 받기 전에는 목표 없는 같은 판 */
function Map3D({ fs, site, go2, splat, wire }: { fs: Fs; site: { c: Ctx; r: Robot; g: PhoneG }; go2: ReturnType<typeof poseLast>; splat: ArrayBuffer | null; wire: ArrayBuffer | null }) {
  const [C, setC] = useState<PhoneLidarT | null>(() => phoneLidar);
  useEffect(() => { if (!C) import('./screens/u4/robotu4').then((m) => { phoneLidar = m.PhoneLidar; setC(() => m.PhoneLidar); }, () => {}); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return C ? <C c={site.c} r={site.r} g={site.g} feed={fs.lidar} map go2={go2} splat={splat} wire={wire} />
    : <LidarMap feed={fs.lidar} empty="" start="3d" bare real={!site.r.sim} go2={go2} splat={splat} wire={wire} />;
}
/** 4 판 「3D」 칸(robotu4 Phone3D · 나중에 받음) */
type Phone3DT = typeof import('./screens/u4/robotu4').Phone3D;
let phone3d: Phone3DT | null = null;
function View3D({ c, r, g }: { c: Ctx; r: Robot; g?: PhoneG }) {
  const [C, setC] = useState<Phone3DT | null>(() => phone3d);
  useEffect(() => { if (!C) import('./screens/u4/robotu4').then((m) => { phone3d = m.Phone3D; setC(() => m.Phone3D); }, () => {}); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="dv-video p4-3d" style={{ position: 'absolute', inset: 0 }} data-u1-3d>{C && <C c={c} r={r} g={g} />}</div>;
}
function MapView({ fs, big, site }: { fs: Fs | null; big?: boolean; site?: { c: Ctx; r: Robot } }) {
  const Mini = useSiteMini(!!fs && !big && !!site);
  if (fs) {
    const only = <LidarMap feed={fs.lidar} empty="" small={!big} start="top" bare />;
    return Mini && site && !big && fs.lidar.frame !== 'map'
      ? <Mini c={site.c} r={site.r} none={only} lidar={(ppm, rot) => <LidarMap feed={onBoard(fs.lidar, rot)} empty="" small start="top" bare ppm={ppm} />} /> : only;
  }
  // 자료 없는 칸(W165): 큰 지도 칸 「지도 없음」 카드와 같은 map 그림만 · 작은 칸이라 글 없음(같은 말 두 번 · 개발자 말 없음) · 읽기 도구에는 「지도 없음」
  return <div className="dv-video" role="img" aria-label="지도 없음" data-map-none><EmptyArt kind="map" w={big ? 240 : 120} className="dv-map-none-art" /></div>;
}

/** 폰 엄지 조이스틱(03 §5.7): 왼쪽 전후(세로), 오른쪽 회전(가로). both = 세로·가로 두 축(시뮬 왼쪽 상하좌우, set 둘째 값 = 가로, 왼쪽 +).
 *  처음 잡은 손가락(pointerId) 하나만 쓴다 — 그 손가락을 떼기 전까지 다른 손가락은 무시, 떼면 값 0 이고 남은 손가락도 무시(RV-426 ⑩, 실기·시뮬 같게).
 *  잡은 순간의 세대(press(), 없으면 gen)를 적고 지금 세대일 때만 움직인다(on 이 아닐 때 잡으면 앞 세대 -1).
 *  grip = 잡은 손가락의 세대(없으면 null) — 조종 화면은 지금 세대가 아니면 명령 전체를 0 으로. lift = 뗀 뒤(바로 보내기).
 *  cls = 덧붙일 꼴(폰 실기 조종 화면은 시안 u1 .stick).
 *  epoch 가 바뀌거나 처음 붙거나 사라지면 쥔 포인터를 놓고 값 0(부모 축 값도 — RV-426 ⑤). children = 판 위 그림(화살표) */
export function Stick({ label, vertical, both, on, epoch, gen, press, set, grip, lift, children, cls, shown }: { shown?: [number, number]; cls?: string; label: string; vertical?: boolean; both?: boolean; on: boolean; epoch: number; gen: { current: number }; press?: () => number; set: (v: number, side: number) => void; grip?: (n: number | null) => void; lift?: () => void; children?: ReactNode }) {
  const [k, setK] = useState<[number, number]>([0, 0]);   // [세로, 가로]
  const el = useRef<HTMLDivElement>(null), own = useRef<{ id: number; n: number } | null>(null);   // 잡은 손가락·잡은 세대
  const cb = useRef({ set, grip, lift }); cb.current = { set, grip, lift };
  const drop = () => {
    const o = own.current; own.current = null;
    if (o && el.current?.hasPointerCapture?.(o.id)) el.current.releasePointerCapture(o.id);
    cb.current.set(0, 0); cb.current.grip?.(null);
  };
  useEffect(() => { drop(); setK([0, 0]); }, [epoch]);
  useEffect(() => () => { drop(); cb.current.lift?.(); }, []);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const y = clamp((b.top + b.height / 2 - e.clientY) / (b.height / 2)), x = clamp((b.left + b.width / 2 - e.clientX) / (b.width / 2));
    setK(both ? [y, x] : vertical ? [y, 0] : [0, x]); set(both || vertical ? y : x, both ? x : 0);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => { if (own.current?.id !== e.pointerId) return; own.current = null; setK([0, 0]); set(0, 0); grip?.(null); lift?.(); };
  return <div ref={el} className={`dv-stick ${vertical || both ? 'v' : 'h'}${cls ? ` ${cls}` : ''}`} aria-label={`${label} 조이스틱`} aria-disabled={!on} data-a23={both ? 'stick' : undefined}
    onPointerDown={(e) => {
      if (own.current) return;   // 이미 잡은 손가락이 있으면 무시
      own.current = { id: e.pointerId, n: on ? press?.() ?? gen.current : -1 }; grip?.(own.current.n);
      e.currentTarget.setPointerCapture?.(e.pointerId); if (on) move(e);
    }}
    onPointerMove={(e) => { const o = own.current; if (o?.id === e.pointerId && o.n === gen.current) move(e); }}
    onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
    {children}
    {/* shown = 키 입력을 같은 손잡이 자리에 보이기만(app-lead 11-28 23:12). 손가락으로 잡은 동안은 손가락 자리 */}
    {(() => { const p = !own.current && shown && (shown[0] || shown[1]) ? shown : k; return <i style={{ transform: `translate(${-p[1] * 36 || 0}px, ${-p[0] * 36 || 0}px)` }} />; })()}
    <span>{label}</span>
  </div>;
}

/** 걸은 길(W80 · 시안 u1_1 지난 길): 받은 로봇 위치(층 · 판이 있는 것만)를 0.3 m 마다 이은 선. 판이 바뀌면 처음부터 · 400 점 넘으면 하나 걸러 줄임 */
function useTrail(id: string, loc: { floor_id?: string | null; map_version_id?: string | null; x: number | null; y: number | null } | null | undefined) {
  const [t, setT] = useState<{ key: string; pts: { x: number; y: number }[] }>({ key: '', pts: [] });
  const key = `${id}/${loc?.map_version_id ?? ''}`, x = loc?.floor_id ? loc.x : null, y = loc?.floor_id ? loc.y : null;
  useEffect(() => {
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return;
    setT((o) => {
      const pts = o.key === key ? o.pts : [], last = pts[pts.length - 1];
      if (last && Math.hypot(x - last.x, y - last.y) < 0.3) return o.key === key ? o : { key, pts };
      const out = [...pts, { x, y }];
      return { key, pts: out.length > 400 ? out.filter((_, i) => i % 2 === 0 || i === out.length - 1) : out };
    });
  }, [key, x, y]);
  return t.key === key ? t.pts : [];
}

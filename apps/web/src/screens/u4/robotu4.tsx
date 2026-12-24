// 로봇 탭(PC) = 시안 proto/screens/u4_1_robot.html 의 body 를 그대로 옮긴 것(scripts/proto2jsx.py 로 뽑은 뒤 고정 글 자리만 서버 값으로).
// 태그 · 클래스 · 순서 · 글 · 인라인 style 은 시안 그대로. 머리줄 .bar 는 앱 껍데기(W1)가 그리므로 뺐다.
// 값: 목록 = 서버 로봇 목록 · 머리 칩 = 실시간 state(연결 왕복 ms · 제어 모드 · 배터리 · 관절 최고 온도 · 조종하는 사람) · 3D = 실제 관절값 ·
// 보기 = 지도(승인 지도 + 로봇 위치) · 카메라 · 라이다 · 깊이. 값이 없으면 시안 틀은 그대로 두고 그 칸 글을 비우거나 「없음」(시안 u4_8 배터리 칸과 같은 말).
// 조종 · STOP 은 serverdrive.tsx useServerDrive 하나(이 파일은 자리만): 키는 ↑ 앞으로 · ↓ 뒤로 · ← → 옆걸음 · A D 돌기 · Space 정지(팀장 11-28 17:25 · Q · E 없음).
import { en, useLang } from '../../lang';
import { EN_ACTION } from '../../lang.en';
import { RobotDemoIncident } from '../../demoIncidents';
import { DEMO_LOCK, demoLocked } from '../../demo';
import { Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as KEv, type PointerEvent as PEv, type ReactElement, type ReactNode } from 'react';
import type { GaitName, MapVersion, RunSnapshot, ScreenAction } from '../../../../contracts/ts';
import { api, demoFeature, fallbackText, voiceFeature } from '../../api';
import { VOICE_NO_SERVER, useVoice, useVoicePref } from '../../voice';
import { RobotWakeSwitch, VoiceModal } from '../voice-guide';
import { keptMission } from '../keep';
import { GATE_STOP_TITLE, StopCard } from '../../stopcard';
import { gatePartsOf, gateStopText, isGateStopText } from '../../stopcopy';
import { PEEK_START, PEEK_TAKE, ANSWER_FAIL, ANSWER_LOST, ASK_APPROVAL, CHIEF_NO_TAKE, DRIVE_CUT, DRIVE_RELINK, HIDDEN_BACK, HIDDEN_RUN_WHY, HIDDEN_STOP, HIDDEN_WHY, LEASE_NEXT, REMOTE_TEXT, USE_RECALL, holdWhy, holderOf, inUse, leaseNow, leaseParty, movingNow, rt, runSay, shownDriveBlocked, stopReach, useLive, useRt, type LeaseAction, type Live } from '../../rt';
import { typing, useStopPress } from '../../App';
import { RUN_END, idleSim, runOn, lost, ownerName, robotStatus, type Robot, batPct } from '../../fake';
import { KIND_NAME, fleetOrder, robotKind, stageOf, type Stage, type Urgent } from '../../fleetorder';
import { HEAT_SAY, HEAT_WORD, IC, ic, heatGroup, hotOver, PLAN_DARK, facts, heatRed, heatStage, onMap, hotJoint as hotOf, lying as tileLying, stateWord, tempLevel, tileBadge, useAvail, availOnRun, type Avail, type HeatStage, type Job } from '../../proto/u5';
import { Battery } from './battery';
import { Lock } from '../mapscen';
import { mapDots } from '../../proto/u5map';
import { KindIcon } from './kindicon';
import { LiveMetrics, rttOf } from './metrics';
import { heatCss, heatPaint, jointHeat } from './jointheat';
import { RAIL_CHIP, RAIL_CUT, RAIL_GROUPS, RAIL_HEAD, SHIFTS, SHIFT_HEAD, foldPeekParts, foldShift, foldTap, railBuckets, railGroup, shiftBuckets, type RailPick, type Shift } from './railgroup';
import { actOf, isLost, needs } from '../control';
import type { ApiFail } from '../../api';
import { BODY_FAULT, MEDIA_FAULT, SIM_DEPTH_NONE, type DriveFeed, depthIsle, driveFeedHeld, driveFeedText, driveMediaGate, hasPicture, noteRx, simMedia, useDepthFeed, useDriveFeed } from '../../drivemedia';
import { WebRtcCamera } from '../../cameraWebrtc';
import { ZERO_HOLD_MS } from '../../fleetunlock';
import { DriveView, FeedNone, KEY as DRIVE_KEY, MEAS_VY, POSE_WAIT_MS, POSTURE_HALTED, SD_NOTE, canDrive, keepDrive, measLine, measLog, postureHalted, refusedText, stopConfirmed, stopLine, tokStick, useServerDrive, type Tok } from '../../serverdrive';
import { useTuneSettings } from '../../phone';
import { teleopCaps } from '../../../../contracts/teleop';
import { GAITS, GAIT_UNKNOWN, NO_GAIT, SCAN_GAIT_LOCK, gaitShown, gaitEntering, GAIT_ENTERING, controlText, gaitKey } from '../../gait';
import { keyCode } from '../../padkeys';
import { field } from '../../simdrive';
import { FeedDot, LidarMap } from '../../lidarmap';
import { FLOOR_DZ, type SplatAt } from '../../lidar3d';
import { MapSplat, splatKey } from './mapsplat';
import { useLiveMesh, useLiveSplat } from '../../livesplat';
import { GoalMarks, bindGoalPress, shownGoal, useGoalClock } from './goalview';
import { judgePick, lidarGoalAt, lidarGoalWhy, worldOf, type Grid } from '../../goalpick';
import { activeGoal, cancelGoal, drawMarks, goalBusy, goalLine, popGoal, sendGoal, useGoal } from '../../goal';
import { loadOccParts, withObjects } from '../zoneroute';
import { REPORT_STALE_MS, go2Pose, go2Temps, JOINTS, type Pose as Go2Pose } from '../../go2model';
/** 로봇 탭 관절 이름은 시안 u4_2 꼴 「오른쪽 앞다리 고관절」(W98 · 관제 · 폰의 짧은 이름 「앞 오른 고관절」 은 그대로) */
import { FACE_LABEL, jointName } from '../../proto/u5';
import { ACT_ALREADY_LYING, useActionSay } from '../actiontrial';
import { ACT_WAIT, actionTimeoutText } from '../../actioncopy';
import { LATCH_GO, LATCH_HEAD, LATCH_LINE, LATCH_MOVING, REMOTE_LINE, SELF_LOCK_LINE, latchGapLine, latchLine, latchWith, sentence } from '../../stopcopy';
import { ACTS, ACT_NEED_LEASE, ACT_OFFLINE, requestLine, stickTok, usePoseActs, useRestartAsk, RESTART_ASK } from '../../robotact';
import { approvedMapPlaces, boxCorners, floorName, floorsOf, isVersion, shape, toPixel, useTree } from '../mapbase';
import { DEVICE, type Ctx } from '../../screens';
import { pickInfo, sdeg } from '../../go2status';
import { AssignOwner, TransferOwner } from '../../pairing';
import { PairFlow } from '../u2/pairflow';
import { Top, WifiChange } from './wifichange';
import { SimAdd } from '../u2/sim-add';
import { ChargePoseField } from './chargepose';
import { HAND_GO, HAND_HOME_GO, HAND_OFF, HAND_TAG, HandoverPick, handLine, handedDone, handedOf, handoverOff, handoverRows, useHandover, type HandRow } from './handover';
import { ALIGN_AGAIN, ALIGN_NO_RIGHT, ALIGN_STALE, ALIGN_WEAK_WHY, AlignPane, WEAK_BELOW, useAlignLost } from './align';
/** 첫 맞춤 단추 글(W100 · 팀장 18:59: 「지도 위치 맞추기 전」 글과 「지도 위치 맞추기」 단추를 단추 하나로) */
export const ALIGN_FIRST = '위치 맞추기';
import { Pick } from './pick';
import { WIFI_CONNECTED, WIFI_NAME_WAIT, WIFI_SIGNAL, serialReadable, seqLines, type SeqLine, type SeqState } from '../readycheck';
import { robotFail } from '../settings';
import { DRIVE_BLOCKED, driveBlockedText } from '../fleet';
import { Empty as EmptyCard } from '../../empty';
import { attOf, legMode, mapPose, mount, type Go2Api, type MapPose, type Odom, type PadKind, type StageView } from './go2view';
import { WALK_MIN_SPEED, demoBoards, poseLast, poseNow } from '../../proto/u5';
import { REAR_DIST, tiles as tileGl, type TileLook, type TileRay } from '../../proto/tileview';
import { RearBack } from '../../rearback';
import { ORBIT0, dragOrbit, orbitBack, type Orbit3 } from '../../orbit3';
import { sitePose } from '../../proto/site';
import { RecentEvents } from '../history';
import { HOT_LABEL, HotSteps, SERVER_DENIED, SERVER_OFF, giveLabel, serverDenied, useRobotLine } from '../../proto/u11';
import { ISLAND_CAUTION_MS, ISLAND_DONE_MS, ISLAND_WARN_MS, ISLE_IC, TOAST_MS, holdsLine, isleLine, isleTop, lineIcon, lineTone as feedLineTone, lineText, noteKey, pushIsland, sameNote, useIslandFeedLines, useIslandPush, type IslandNote, type IslandTone } from '../../proto/toasts';
import { ISLAND_MORPH_MS, ISLE_GROW_AT, reducedMotion, useIslandExpand, useIslandMorph } from './island';
import { stageRect, sx, sy } from '../../stage';
import { useSiteTop } from '../../proto/site-top';
import { attach, factoryFrame, site, siteKey, tileModel } from './simcam';
import { PoseTrack, WEAK_MS } from './posetrack';
import { useSimDepth, useSimLidar } from './simsense';
import { useLidarAccum } from '../../lidaracc';
import { nextIdx, remaining, ro, runOf, useRoute, type Route, type Run } from './route';
import { STATUS as RUN_STATUS } from '../missionrun';
import '../../proto/ui.pv.css';
import '../../proto/pc.pv.css';
import '../../proto/light.pv.css';
import './u4.css';
import { DetectOverlay, useDetect } from '../../detectboxes';

/** 값 없음 표시(시안 u4_8 배터리 칸 「없음」) · em dash 는 쓰지 않는다 */
const NONE = '이름 모름';
/** 값 없는 칸(W133 · mai 03:56 「빈 상태 글 금지」): 글 대신 줄표 하나 · 회색은 칸의 data-empty */
export const EMPTY = '–';
/** 서버 끊김 때 머리 연결 칸은 아이콘만 · 읽기 프로그램 이름(섬 「서버 연결 끊김 …」 과 같은 말을 두 번 쓰지 않음) */
const LINK_CUT = '서버 연결 안 됨';
const IC17: CSSProperties = { width: '17px', height: '17px' }, IC24: CSSProperties = { width: '24px', height: '24px' };
/** 머리 칸 배터리(팀장 20:03 · 14): 옆 칸처럼 선 아이콘 + 글(「79 %」) · 아이폰식 그림은 왼쪽 목록에만 */
const BAT_IC = <svg className="ic" viewBox="0 0 24 24" style={IC17}><path d="M10 14v-4" /><path d="M22 14v-4" /><path d="M6 14v-4" /><rect x="2" y="6" width="16" height="12" rx="2" /></svg>;

/** 데모 로봇(가용 RobotAvailability.demo = true)은 시뮬이어도 실기와 같은 꼴(개 그림 · 배터리 · 연결 ms · 걷기 · 위치 알약 · 실기 모형), 차이는 「데모」 칩 하나. 시뮬 꼴은 사용자 시뮬만 */
const Demo = createContext<ReadonlySet<string>>(new Set());
const useSimLook = () => { const d = useContext(Demo); return (x: Robot) => robotKind(x, d.has(x.id)) === 'sim'; };
/** 10 초마다 GET /robots/availability(지금 ~ 1 분 뒤)의 demo. 받지 못하면 지난 값 그대로(처음엔 빈 묶음 = 시뮬 꼴, 지어내지 않음) */
function useDemo(cancel?: AbortSignal) {
  const [got, setGot] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    const load = () => { const now = new Date(); api.availability(now.toISOString(), new Date(now.getTime() + 60_000).toISOString(), cancel)
      .then((a) => { if (live) setGot(new Set(a.items.filter((x) => x.demo).map((x) => x.robot_id))); }, () => {}); };
    load(); const h = setInterval(load, 10_000);
    return () => { live = false; clearInterval(h); };
  }, []);
  return got;
}
/** 이름 옆 종류 표지(팀장 12/02 14:30 A1): 시뮬 = 「· 시뮬」 파랑 · 실기 = 「· 실제」 초록 · 데모 = 실기와 같은 로봇이라 관제 타일 「데모」 칩과 같은 꼴(u5 .chip 값 그대로 · u4.css .u4 .kchip) */
const KIND_TAG = { position: 'static', display: 'inline-flex', verticalAlign: 'middle', marginLeft: '10px', fontSize: '12px' } as const;
const DEMO = <span className="kchip" style={{ marginLeft: '10px' }} data-demo data-robot-kind="demo">데모</span>;
const SIM_TAG = <span className="tag ksim" style={KIND_TAG} data-robot-kind="sim">시뮬</span>;
const REAL_TAG = <span className="tag kreal" style={KIND_TAG} data-robot-kind="real">실제</span>;
/** 남은 시간 = 서버 battery.minutes_left(정수 0 ~ 1440 · 실기는 null). 계약 타입이 base 에 오기 전이라 선택 칸으로 읽음. 없으면 null(지어내지 않음) */
export const minutesLeft = (b: unknown) => { const m = (b as { minutes_left?: unknown } | null | undefined)?.minutes_left; return typeof m === 'number' && Number.isInteger(m) && m >= 0 && m <= 1440 ? m : null; };


/** 목록 한 줄의 작은 글: 실제/데모/시뮬 · 지금 하는 일 · 조종하는 사람 */
/** 조종 단추 글: 내 조종권 = 「조종 중」(리모컨 우선이어도 조종권은 내 것) · 그 밖 = 「조종 시작」.
 *  D11 한 규칙(lead 16:00): 조종권 일(요청 · 요청 취소 · 회수 · 돌려주기)은 서버 lease_actions 를 따르는 조종권 단추 하나에만 — 조종 단추는 조종만 */
/** 조종 단추 이름: 쥐고 있으면 누르면 끝나는 일 그대로(팀장 · mai 11/30 01:38 「조종 중」 이 상태처럼 보임). 영어는 사전 End control */
export const driveLabel = (o: { mine: boolean; other?: boolean }) => (o.mine ? '조종 끝내기' : o.other && !demoFeature.get() ? TAKE_BACK : '조종 시작');
/** 같은 계정의 다른 화면(다른 탭 · 기기)이 조종권을 쥠(팀장 12/06 19:57): 3D 섬 · 조종 단추 · 목록이 한 말 */
/** 채용 데모는 방문자가 모두 같은 계정이라 이 화면이 쥐지 않은 「나」 는 다른 방문자다 */
const otherScreen = (short = false) => (demoFeature.get() ? (short ? '다른 방문자' : '다른 방문자가 조종 중') : short ? OTHER_SCREEN_SHORT : OTHER_SCREEN);
export const OTHER_SCREEN = '다른 화면에서 조종 중', TAKE_BACK = '가져오기', OTHER_SCREEN_SHORT = '다른 화면';   // W133 결정 (나)(mai 03:56): 이름은 「조종 시작 / 조종 끝내기」 하나(폰 · 스캔 · 안내 글과 같게) · 쥐면 같은 자리
export { BarChip, barChipText } from './barchip';   // 머리줄 칩은 barchip.tsx(11-29: 관제 묶음이 로봇 탭 없이 쓰게)

/** 시안 u4_1 「끌어서 돌려 보기」 아이콘 · 시점 바꾸기 화살 */
const DRAG_IC = <svg className="ic" viewBox="0 0 24 24" style={{ width: '14px', height: '14px' }}><path d="M16.466 7.5C15.643 4.237 13.952 2 12 2 9.239 2 7 6.477 7 12s2.239 10 5 10c.342 0 .677-.069 1-.2" /><path d="m15.194 13.707 3.814 1.86-1.86 3.814" /><path d="M19 15.57c-1.804.885-4.274 1.43-7 1.43-5.523 0-10-2.239-10-5s4.477-5 10-5c4.838 0 8.873 1.718 9.8 4" /></svg>;
/** 앞 · 뒤 한 단추 글 = 지금 보는 쪽(팀장 11/30 18:59 「Front / Back」 · W100). 로봇 탭 3D · 조종 큰 보기 3D 둘 다 기본 Front */
/** 조종 큰 보기 3D 의 Front 거리 = Back 과 같은 2 m(app-design 19:50: 관제 FRONT_DIST 1.25 m 면 발이 동작 단추 줄을 덮음 · 관제 값은 그대로) */
export const BIG_FRONT_DIST = REAR_DIST;
/** 시점 단추 글 = 지금 보는 쪽(W100 · mai 20:04 그대로). 낱말은 관제 시점 단추(u5 FACE_LABEL)와 같게 「앞 보기」 · 「뒤 보기」:
 *  글 길이가 같아 단추 자리가 틀어지지 않음(팀장 12/02 14:30 · 옛 영어 Front · Back) */
export const sideLabel = (front: boolean) => (front ? FACE_LABEL.front : FACE_LABEL.rear);
/** 시점 단추의 화면 밖 글(툴팁 없음 · GUARD w100-pre 2-1): 지금 쪽과 누르면 갈 쪽 */
export const sideAria = (front: boolean) => `지금 ${sideLabel(front)} · 누르면 ${sideLabel(!front)}`;
const SWAP_IC = <svg className="ic" viewBox="0 0 24 24" style={{ width: '14px', height: '14px' }}><path d="m16 3 4 4-4 4" /><path d="M20 7H4" /><path d="m8 21-4-4 4-4" /><path d="M4 17h16" /></svg>;
/** 시뮬 순정 동작(MuJoCo 재생 · 8830 711fe214b)이 도는 동안 다른 동작 단추를 막는 까닭 */
const ACT_SIM_BUSY = '동작을 마치면 다시 누를 수 있습니다.';
const INFO = <svg className="ic" viewBox="0 0 24 24" style={{ width: '15px', height: '15px' }}><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></svg>;
/** 시안 u4_2 경고 말풍선 첫 줄 「(관절)이/가 온도가 높습니다 · 62 °C」 · 조사는 끝 글자 받침대로(시안 「고관절가」 는 틀린 조사라 고침) */
export const hotBub = (joint: string, c: number | string) => { const k = joint.charCodeAt(joint.length - 1) - 0xac00; return `${joint}${k >= 0 && k <= 11171 && k % 28 ? '이' : '가'} 온도가 높습니다 · ${typeof c === 'number' ? `${Math.round(c)} °C` : c}`; };   // c 글 = 묶음 온도 몫(「79 · 78 °C」)
/** word = 관제 타일 배지와 같은 상태 낱말(proto/u5 stateWord · W15 11/30: K-04 타일 「충전 중」 · 목록 「조종 중」 이 어긋났음).
 *  주면 그 낱말이 줄의 둘째 마디이고, 조종권을 쥔 사람이 있으면 덧말(조종 중 = 서버 lease.driving · 아니면 조종권)과 이름을 뒤에 붙인다.
 *  조종권 판정은 타일 담당 칸과 같은 출처(목록 holder 먼저 · 없으면 실시간). 낱말을 아직 모르면(null · 요약 로봇) 예전 규칙 */
export function railLine(x: Robot, me: string, demo = false, word?: string | null) {
  const live = rt.get(x.id), h = x.holder ?? live.holder ?? null;
  const kind = KIND_NAME[robotKind(x, demo)];
  // 서버 실시간 끊김 · 첫 연결 중(W157 · 12-07 00:50): 끊김 글은 섬 「서버 연결 끊김 · 다시 연결 중」 한 곳 · 줄은 종류 · 「연결 중」 만(마지막 상태를 모름)
  if (x.unknown === 'link' || (x.unknown && rt.link().at === 'connecting')) return `${kind} · 연결 중`;
  const meHere = (u: { id: string | null } | null) => !!u && u.id === me && !!live.lease;   // 같은 계정이어도 이 화면이 쥔 것만 「나」 · 다른 화면이면 「다른 화면」(팀장 12/06 19:57)
  const meName = (u: { id: string | null; name?: string } | null) => (meHere(u) ? '나' : u?.id === me ? otherScreen(true) : u?.name || '');
  const who = h?.type === 'USER' ? meName(h) : '';
  if (word) {
    const note = h?.type === 'USER' && word !== '조종 중' ? (x.holder?.driving === true ? '조종 중' : '조종권') : '';   // 조종 중 = 서버 lease.driving(입력 2 초 안 · 팀장 01:4x) · 내 조종권도 같은 기준(Codex UI3 2)
    const by = h ? (h.type === 'USER' ? meName(h) : h.name || '') : '';   // 임무(RUN)를 건 사람 이름도 예전처럼 남김(타일 담당 칸 「운영자 A 임무」)
    return [kind, word, x.status === 'ERROR' && word === '대기' ? '오류' : '', note, by].filter(Boolean).join(' · ');
  }
  if (!x.online && (!x.sim || demo) && x.unknown !== 'summary') return `${kind} · 연결 끊김`;   // summary = 구독 안 하는 남의 로봇(목록 요약 값으로 적음)
  const doing = h?.type === 'USER' ? '조종 중' : x.run?.returning && x.status === 'RUNNING' ? '복귀 중' : x.status === 'RUNNING' ? (x.mission ? `${x.mission} 중` : '임무 중')
    : x.status === 'STOP_LATCHED' ? '정지 잠금' : x.status === 'ERROR' ? '오류' : '대기';
  return [kind, doing, who].filter(Boolean).join(' · ');
}
/** 목록 줄 배터리(D2): 아이폰식 그림 · 값 없으면 「없음」 */
const bat = (x: Robot, charging: boolean) => { const v = isLost(x) ? null : rt.get(x.id).state?.battery?.soc ?? x.battery;   // W121: 끊긴 로봇(isLost)은 마지막 값 대신 「없음」
  return v == null ? EMPTY : <Battery v={v} charging={charging} />; };   // W133: 목록 배터리도 값 없으면 「–」

/** 로봇 목록 줄 순서 = 관제 타일과 같은 배열 우선순위(팀장 11/28 16:14 · 11/30 00:47 다시 · 공용 fleetOrder): 위험 → 경고 → 주의 → 연결 끊김 → 임무 중 → 충전 → 점검 → 대기 → 연결 전(팀장 01:15), 같은 단계는 실기 → 데모 → 시뮬 → 이름 순.
 *  긴급 판정은 관제 타일(proto/u5 facts)과 같다(관절 온도 단계, 아니면 연결 중 로봇의 경고 · 오류 · 정지 잠금). 끊김 = isLost(한 번 붙었다 끊김 · 「연결 전」 은 아님) */
export const railUrgent = (x: Robot): Urgent => tempLevel(hotOf(x)?.t ?? null) ?? (isLost(x) ? 'lost' : !needs(x) ? null : robotStatus(x).tone === 'bad' ? 'bad' : 'warn');
export const railOrder = (l: readonly Robot[], demo: ReadonlySet<string>, stage?: (x: Robot) => Stage) => fleetOrder(l, railUrgent, (x) => robotKind(x, demo.has(x.id)), stage, (x) => x.name);
const NOPLACE = new Map<string, string>();
function Rail({ c, sel, add }: { c: Ctx; sel: string; add: () => void }) {
  useRt();
  const look = useSimLook(), demo = useContext(Demo), av = useAvail(c.cancel), [want, setWant] = useState<RailPick>('all');
  // 근무조 · 대기조 중 펼친 하나(팀장 12/02 15:20 · 한 화면). 처음은 근무조. chosen = 사용자가 머리 줄을 눌러 고름 · 휠 · 위아래 단추 없음(팀장 12/03 12:06)
  const [fold, setFoldNow] = useState<Shift>('duty'), [chosen, setChosen] = useState(false);
  const setFold = (k: Shift) => { setFoldNow(k); setChosen(true); };
  // 상태 묶음(D1): 관제 타일 배지와 같은 판정(facts → tileBadge)
  const rows = railOrder(c.robots, demo, (x) => stageOf(tileBadge(facts(x, c.user.id, NOPLACE, av?.get(x.id)))?.key)), by = railBuckets(rows, (x) => railGroup(tileBadge(facts(x, c.user.id, NOPLACE, av?.get(x.id)))));
  const card = (x: Robot) => <div key={x.id} className={`rcard ${x.id === sel ? 'on' : ''}${look(x) ? ' rehearse' : ''}`} data-r={x.name} data-robot-row={x.id} role="button" tabIndex={0}
    aria-current={x.id === sel || undefined} onClick={() => c.pick(x.id)}>
    <span className="av"><KindIcon kind={robotKind(x, demo.has(x.id))} /></span>
    <div style={{ flex: '1', minWidth: 0 }}><span translate="no" title={x.name} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} data-rail-name>{x.name}</span><small>{railLine(x, c.user.id, demo.has(x.id), stateWord(facts(x, c.user.id, NOPLACE, av?.get(x.id))))}</small></div>
    <span className="mu2 rbat" data-rail-bat>{look(x) ? '시뮬' : bat(x, facts(x, c.user.id, NOPLACE, av?.get(x.id)).charging)}</span></div>;
  const shown = want === 'all' ? RAIL_GROUPS.filter((k) => by[k].length) : [want], sh = shiftBuckets(rows, (x) => railGroup(tileBadge(facts(x, c.user.id, NOPLACE, av?.get(x.id)))), (x) => x.shiftGroup, (x) => robotKind(x, demo.has(x.id)) === 'real');
  // W181: 대기 묶음 머리는 연결된 대기와 끊긴 로봇을 따로 셈(옛 「대기 · 연결 끊김 8」 이 연결 1 ms 로봇까지 셌음) · 끊김 = 관제 배지 lost · relink
  //  배지를 아직 모르면(상태 받기 전) 줄 글(railLine 「연결 끊김」)과 같은 규칙
  const isCut = (x: Robot) => { const b = tileBadge(facts(x, c.user.id, NOPLACE, av?.get(x.id))); return b ? b.key === 'lost' || b.key === 'relink' : x.unknown !== 'link' && x.unknown !== 'summary' && !x.online && (!x.sim || demo.has(x.id)); };
  const down = rt.link().at === 'lost' || rt.link().at === 'denied', quiet = down || rt.link().at === 'connecting';   // quiet = 서버 끊김 · 첫 연결 중(로봇 끊김을 셀 수 없음)
  const cutN = quiet ? 0 : by.idle.filter(isCut).length;
  // 서버 실시간 끊김(W157 · 12-07 00:50): 목록 틀(조 머리 · 근무조 펼침 · 대기조 접힘)은 그대로, 머리의 「연결 끊김 N」 만 빼 끊김 글은 섬 한 곳 · 로봇 자체 끊김(서버 정상)은 그대로
  // 접혀도 밖에 남기는 로봇: 고른 로봇 · 경고 · 주의 · 로봇 자체 끊김. 서버 끊김(unknown link)은 16 대 모두라 사유에서 뺌(그대로 두면 머리 없이 16 줄)
  const keepRow = (x: Robot) => x.id === sel || (railUrgent(x) != null && x.unknown !== 'link');
  // 펼친 조 머리를 다시 누르면 다른 조가 펼쳐짐(팀장 12/03 18:33 · foldTap). 접힌 줄 미리 보기(rpeek)는 그 조를 펼치기만
  const tap = (k: Shift) => foldTap(fold, k, (s) => sh[s].length > 0);
  // 한 화면 맞춤 · 스크롤 없음(팀장 12/03 07:25 그림 179 · R10 · 12/05 15:39 · 2fd9b0fa 되살림. 7a04f8a7b 가 지웠음):
  //  그린 뒤 목록이 칸을 넘으면 한 단계씩 줄임. 전체 · 고르기 전 = 1 펼친 근무조도 접힘 · 2 임무 중도 접힘. 머리 줄을 눌러 고른 뒤 = 1 임무 중 접힘 · 2 부터 펼친 칸 끝에서 한 대씩 「외 N」.
  //  칩으로 한 묶음만 볼 때 = 1 한 줄 줄(대기조 펼침과 같은 40 px) · 2 부터 끝에서 한 대씩 「외 N」. 접혀도 경고 · 주의 · 끊김 · 고른 로봇은 밖.
  //  로봇 · 묶음 · 펼친 칸 · 고른 로봇 · 창 크기가 바뀌면 0 부터 다시 잼(같은 판에서는 줄이기만 해 오락가락 없음)
  const list = useRef<HTMLDivElement>(null), [win, setWin] = useState(0);
  useEffect(() => { const re = () => setWin((n) => n + 1); addEventListener('resize', re); return () => removeEventListener('resize', re); }, []);
  const fitKey = [want, ...SHIFTS.map((k) => sh[k].map((x) => `${x.id}:${keepRow(x) ? 1 : 0}`).join(',')), ...RAIL_GROUPS.map((k) => by[k].map((x) => x.id).join(',')), fold, chosen, sel, win, down].join('|');
  const [fit, setFit] = useState({ key: '', lv: 0 }), lv = fit.key === fitKey ? fit.lv : 0, lvMax = want !== 'all' ? 1 + rows.length : chosen ? 1 + rows.length : 2;
  useLayoutEffect(() => { const el = list.current; if (el && lv < lvMax && el.scrollHeight > el.clientHeight + 1) setFit({ key: fitKey, lv: lv + 1 }); });
  const runFold = fold !== 'run' && (chosen ? lv >= 1 : lv >= 2), cutN0 = want !== 'all' || chosen ? Math.max(0, lv - 1) : 0;
  // 「외 N」 줄을 누르면 접힌 로봇이 차례로 앞에 나옴(Codex VERIFY-ROBOTTAB-1931: 펼친 칸 끝에서 접힌 K-19 를 고를 길이 없었음).
  //  칩 · 펼친 조가 바뀌면 처음부터. 줄 수는 그대로라 한 화면 맞춤(lv)을 다시 재지 않음
  const turnKey = `${want}|${fold}`, [turn, setTurn] = useState({ key: '', n: 0 }), tn = turn.key === turnKey ? turn.n : 0;
  /** 펼친 칸 끝에서 n 대(경고 · 고른 로봇 빼고)를 「외 N」 줄로. tn 만큼 돌려 앞에 접혔던 로봇부터 보임 */
  const cutTail = (f: { show: Robot[]; hid: Robot[] }, n: number) => {
    if (n <= 0) return f;
    const free = f.show.filter((x) => !keepRow(x)), at = free.length ? tn % free.length : 0;
    const drop = new Set([...free.slice(at), ...free.slice(0, at)].slice(-n).map((x) => x.id));
    return { show: f.show.filter((x) => !drop.has(x.id)), hid: [...f.hid, ...f.show.filter((x) => drop.has(x.id))] };
  };
  const more = (hid: number) => setTurn({ key: turnKey, n: tn + hid });
  const peekKey = (go: () => void) => ({ role: 'button', tabIndex: 0, onClick: go, onKeyDown: (e: KEv) => { if (e.key === 'Enter') { e.preventDefault(); go(); } } });
  const peekText = (hid: readonly Robot[]) => (([who, more]) => <span><span translate="no">{who}</span>{more}</span>)(foldPeekParts(hid.map((x) => x.name)));
  return <div className="pane rail"><div className="row" style={{ justifyContent: 'space-between', padding: '0 6px 12px' }}><span className="ttl" data-rail-title><span>로봇</span> <b className="rn" data-rail-count>{rows.length}</b></span>
    <span data-go="u4_6_add" className="btns addbtn" style={{ height: '34px', padding: '0 11px', fontSize: '12.5px' }} role="button" tabIndex={0} onClick={add} data-u4-add>
      <svg className="ic" viewBox="0 0 24 24" style={{ width: '14px', height: '14px' }}><path d="M5 12h14" /><path d="M12 5v14" /></svg>로봇 추가</span></div>
    <div className="rchips" role="tablist" aria-label="상태 골라 보기">{(['all', ...RAIL_GROUPS] as RailPick[]).map((k) => <span key={k} role="tab" tabIndex={0} aria-selected={want === k}
      className={want === k ? 'on' : ''} data-rail-chip={k} onClick={() => setWant(k)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setWant(k); } }}>{/* Space 는 STOP 만(F-COM-01 · Codex 재검토) */}
      <span>{RAIL_CHIP[k]}</span>{' '}<b>{k === 'all' ? rows.length : by[k].length}</b></span>)}</div>
    <div className="rlist" ref={list} data-fit={lv}>
      {want === 'all' ? SHIFTS.filter((k) => sh[k].length).map((k) => {
        // 근무조 · 대기조는 머리 줄을 눌러 펼침(하나만) · 임무 중은 칸이 모자랄 때만 접힘(위 한 화면 맞춤) · 접혀도 경고 · 주의 · 끊김 · 고른 로봇은 밖
        const can = k !== 'run', open = can ? fold === k && (chosen || lv < 1) : !runFold, f = cutTail(foldShift(sh[k], open, keepRow), fold === k && open ? cutN0 : 0);
        // 근무조 · 대기조 머리도 W181 처럼 연결된 로봇과 끊긴 로봇을 따로 셈(임무 중 칸에는 끊긴 로봇이 없음: 끊기면 배지가 끊김)
        const cut = k === 'run' || quiet ? 0 : sh[k].filter(isCut).length;
        const head = <><span>{SHIFT_HEAD[k]}</span>{' '}<b>{sh[k].length - cut}</b>{cut > 0 && <>{' · '}<span>{RAIL_CUT}</span>{' '}<b data-rail-cut>{cut}</b></>}</>;
        return <div key={k} className="rgrp" data-rail-shift={k} data-open={open || undefined}>
          {can ? <div className="rhead rfold" role="button" tabIndex={0} aria-expanded={open} onClick={() => setFold(tap(k))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setFold(tap(k)); } }}>
            {head}<span className="rchev">{ic(14, IC.down)}</span></div> : <div className="rhead">{head}</div>}
          {f.show.map(card)}
          {f.hid.length > 0 && <div className="rpeek" data-rail-peek={k} {...peekKey(() => (open ? more(f.hid.length) : setFold(k)))}>
            {peekText(f.hid)}</div>}</div>;
      }) : shown.map((k) => { const f = cutTail({ show: by[k], hid: [] }, cutN0); return <div key={k} className="rgrp" data-rail-group={k} data-compact={lv >= 1 || undefined}>
        <div className="rhead"><span>{RAIL_HEAD[k]}</span>{' '}<b>{by[k].length - (k === 'idle' ? cutN : 0)}</b>{k === 'idle' && cutN > 0 && <>{' · '}<span>{RAIL_CUT}</span>{' '}<b data-rail-cut>{cutN}</b></>}</div>
        {by[k].length ? f.show.map(card) : <p className="rnone">이 상태인 로봇이 없습니다</p>}
        {f.hid.length > 0 && <div className="rpeek" data-rail-peek={k} {...peekKey(() => more(f.hid.length))}>{peekText(f.hid)}</div>}</div>; })}
    </div></div>;
}

/** 이 로봇의 서버 위치와 그 지도판(받는 중 · 없음 = null). 지도 칸 · 지도 이름 · 시뮬 시점이 같은 값을 쓴다 */
/** 3D 판 맥락을 잃은 뒤 새 캔버스로 다시 그리기까지 */
const STAGE_REVIVE_MS = 300;
/** 지도판 받기 실패 뒤 다시 받기까지 */
const BOARD_RETRY_MS = 3000;
/** 위치가 지도에서 잠깐 빠져도(시뮬 · 데모 에이전트가 CPU 에 밀려 한 state 가 묵음 · 실기 한 박자 끊김) 앞 위치 · 판을 이만큼 그대로 둠.
 *  예전엔 한 번 빠지면 판을 비우고 다시 받아 카메라 칸 회색 · 큰 보기 공장 장면이 점 바닥으로 바뀌었다 돌아옴(팀장 12/03 03:46 그림 141 · 142) */
export const BOARD_HOLD_MS = 1500;
/** 로봇마다 위치 외삽(posetrack · 팀장 12/03 04:20): useBoard 가 새 표본을 넣고 뒤 3D · 시뮬 시점이 틀마다 읽음 */
const TRACKS = new Map<string, PoseTrack>();
/** 서버가 묵은 위치를 마지막 값 + 나이로 줄 때의 나이(ms · 서버 fix/sim-state-fresh-1203 Location.stale_ms) · 없으면 0 */
export const staleMs = (l: object | null | undefined) => (l as { stale_ms?: number | null } | null)?.stale_ms ?? 0;
export const trackOf = (id: string) => { let t = TRACKS.get(id); if (!t) { t = new PoseTrack(); TRACKS.set(id, t); } return t; };
/** 받은 지도판(판 id → 판): 같은 판으로 돌아오면 다시 받지 않고 바로 그림(판 내용은 id 마다 바뀌지 않음) */
const boardCache = new Map<string, MapVersion>();
/** 시험 사이 판 캐시 비움(같은 판 id 를 다른 모양으로 쓰는 시험) */
export const forgetBoards = () => boardCache.clear();
function useBoard(c: Ctx, r: Robot) {
  // floor_id 없는 위치(11/30 Go2 X Point-LIO · 원점 = 켠 자리, 승인 지도와 안 맞춤)는 지도 칸 · 작은 지도에 찍지 않음(onMap)
  const live = onMap(rt.get(r.id).state?.location ?? r.location ?? null), held = useRef<{ loc: NonNullable<typeof live>; at: number } | null>(null), [, setTick] = useState(0);
  const nowMs = performance.now();
  if (live) held.current = { loc: live, at: nowMs };
  else if (held.current && nowMs - held.current.at > BOARD_HOLD_MS) held.current = null;
  const loc = live ?? held.current?.loc ?? null, vid = loc?.map_version_id ?? null, holding = !live && !!held.current;
  if (live && live.x != null && live.y != null && live.yaw != null && !staleMs(live)) trackOf(r.id).push({ x: live.x, y: live.y, yaw: live.yaw }, `${live.map_version_id}:${live.updated_at}`, nowMs);
  else if (!loc) trackOf(r.id).push(null, null);
  // 새 표본이 WEAK_MS 안에 안 오면 「신호 약함」 을 그리게 한 번 더 그림(상태 틀이 끊기면 다시 그릴 까닭이 없음)
  useEffect(() => { if (!live) return; const t = window.setTimeout(() => setTick((n) => n + 1), WEAK_MS + 30); return () => clearTimeout(t); }, [live?.updated_at]);
  // 붙든 동안 새 state 가 안 오면(끊김) 시한 끝에 한 번 다시 그림
  useEffect(() => { if (!holding) return; const t = window.setTimeout(() => setTick((n) => n + 1), BOARD_HOLD_MS + 50); return () => clearTimeout(t); }, [holding]);
  const [v, setV] = useState<MapVersion | null>(() => (vid ? boardCache.get(vid) ?? null : null));
  useEffect(() => {
    if (!vid) { setV(null); return; }
    const had = boardCache.get(vid); if (had) { setV(had); return; }
    setV(null);
    // 한 번 실패하면(서버 잠깐 끊김 · 재기동) 3 초 뒤 다시: 예전엔 그대로 두어 지도 칸 · 시뮬 시점 · 「현장」 이 판이 바뀔 때까지 비었음(팀장 23:41)
    let alive = true, t = 0;
    const get = () => api.version(vid, c.cancel).then(shape(isVersion)).then((x) => { boardCache.set(x.id, x); if (alive) setV(x); }, () => { if (alive) t = window.setTimeout(get, BOARD_RETRY_MS); });
    get();
    return () => { alive = false; clearTimeout(t); };
  }, [vid]);
  const shown = v && v.id === vid ? v : vid ? boardCache.get(vid) ?? null : null;
  return { loc, v: shown };
}
type Board = ReturnType<typeof useBoard>;
const xy = (l: Board['loc']) => (l && l.x != null && l.y != null ? { x: l.x, y: l.y } : null);

/** 지도 칸: 로봇이 있는 승인 지도 + 내 위치(가운데) + 임무 경로(끝낸 길 초록 · 남은 길 점선 · 지점 번호) + 같은 판의 다른 로봇. 시안처럼 3200 px 폭 그림 위에 그린다.
 *  그림 = 서버 판 그림(…/image). 그 그림을 못 받으면 판이 시안 공장 터와 같은 좌표계일 때만 시안 공장 지도, 아니면 그림 없이 점 · 경로만 */
/** 서버 판 그림 어두운 판 색: 회색으로 뺀 밝기 0 (벽) → #464e56 · 1 (빈 곳) → --paper #12161d · 미확인 회색은 그 사이 */
export { PLAN_DARK };   // 값은 proto/u5.tsx 한 곳(관제 작은 지도와 같은 색 · W52)
/** 지도 칸 옮김(팀장 05:24 D12): 로봇을 칸 가운데(세로 0.55)로, 지도 끝이면 지도 경계 안에서 멈춤(빈 칸 없음) · 지도가 칸보다 작으면 가운데 */
export function fitShift(box: { w: number; h: number }, me: readonly [number, number], W: number, H: number): [number, number] {
  const one = (want: number, view: number, size: number) => (size <= view ? Math.round((view - size) / 2) : Math.min(0, Math.max(view - size, want)));
  return [one(Math.round(box.w / 2 - me[0]), box.w, W), one(Math.round(box.h * 0.55 - me[1]), box.h, H)];
}
/** 작은 지도 다른 로봇 이름표 자리(W15 B · 11/30 K-02 「조종 중」 이 K-06 내 위치 표시를 덮음). 글 폭은 15 px 굵은 글 추정(한글 15 · 그 밖 9 · 빈칸 5).
 *  자리 차례: 전체 글(이름 · 상태) 점 오른쪽 → 왼쪽 → 아래 → 위, 그다음 이름만 같은 차례. 내 위치(반지름 66 원 = 시야 부채꼴까지) · 다른 점 · 앞에 놓은 이름표와
 *  겹치지 않고 보이는 칸(view · 지도 좌표) 안인 첫 자리 · 칸 안 자리가 없으면 겹치지 않는 첫 자리 · 다 겹치면 오른쪽 이름만 */
export type OtherLabel = { text: string; at: 'right' | 'left' | 'below' | 'above'; dx?: number; dy?: number };
export function otherLabels(items: { id: string; x: number; y: number; name: string; word: string }[], me: readonly [number, number] | null, view?: readonly [number, number, number, number], avoid: readonly (readonly [number, number, number, number])[] = []) {
  const tw = (t: string) => [...t].reduce((a, ch) => a + (/[\uac00-\ud7a3]/.test(ch) ? 15 : ch === ' ' ? 5 : 9), 0);
  type Box = [number, number, number, number];
  const hitBox = (q: Box, k: Box) => q[0] < k[2] && q[2] > k[0] && q[1] < k[3] && q[3] > k[1];
  const hitMe = (q: Box) => { if (!me) return false; const dx = Math.max(q[0] - me[0], 0, me[0] - q[2]), dy = Math.max(q[1] - me[1], 0, me[1] - q[3]); return dx * dx + dy * dy < 66 * 66; };
  const put: Box[] = [], out = new Map<string, OtherLabel>();
  for (const o of items) {
    const dots = items.filter((d) => d.id !== o.id).map((d): Box => [d.x - 9, d.y - 9, d.x + 9, d.y + 9]);
    const full = o.word ? `${o.name} · ${o.word}` : o.name, ats: OtherLabel['at'][] = ['right', 'left', 'below', 'above'];
    const tries: OtherLabel[] = [...ats.map((at) => ({ text: full, at })), ...ats.map((at) => ({ text: o.name, at }))];
    const box0 = (l: OtherLabel): Box => { const w = tw(l.text);
      return l.at === 'right' ? [o.x + 16, o.y - 12, o.x + 16 + w, o.y + 6] : l.at === 'left' ? [o.x - 16 - w, o.y - 12, o.x - 16, o.y + 6]
        : l.at === 'below' ? [o.x - w / 2, o.y + 12, o.x + w / 2, o.y + 30] : [o.x - w / 2, o.y - 30, o.x + w / 2, o.y - 12]; };
    const box = (l: OtherLabel): Box => { const q = box0(l), dx = l.dx ?? 0, dy = l.dy ?? 0; return [q[0] + dx, q[1] + dy, q[2] + dx, q[3] + dy]; };
    const free = (l: OtherLabel) => { const q = box(l); return !hitMe(q) && !dots.some((k) => hitBox(q, k)) && !put.some((k) => hitBox(q, k)) && !avoid.some((k) => hitBox(q, k as Box)); };
    const inside = (l: OtherLabel) => { if (!view) return true; const q = box(l); return q[0] >= view[0] && q[1] >= view[1] && q[2] <= view[2] && q[3] <= view[3]; };
    // 칸 안 빈 자리가 없으면: 칸 안에서 다른 글(이름표 · 칸 이름)과는 겹치지 않는 자리, 이름만 먼저(점 · 내 위치 원 위는 허용 · 칸 밖으로 잘려 안 보이는 것보다 나음 · W37)
    const soft = (l: OtherLabel) => { const q = box(l); return inside(l) && !put.some((k) => hitBox(q, k)) && !avoid.some((k) => hitBox(q, k as Box)); };
    // 작은 칸(avoid 있음)에서 점이 칸 안이면 이름표도 칸 안 · 칸 이름과 안 겹침(GATE 1bacf9f4 · OWNER-0243 19 · SPEC R06): 네 자리를 칸 끝으로 당기고(clamp) 칸 이름에 걸리면 그 아래 · 오른쪽으로 민 자리까지 후보.
    //  차례: 빈 자리 → 다른 이름표와 안 겹침(점 · 내 위치 원 위 허용) → 다른 이름표와 겹침도 허용. 칸 이름 위 · 칸 밖은 끝까지 안 씀. 점이 칸 밖이면 예전 규칙
    const dotIn = !!view && o.x >= view[0] && o.x <= view[2] && o.y >= view[1] && o.y <= view[3];
    const fit = (l: OtherLabel): OtherLabel[] => { if (!view) return [l];
      const q = box0(l), w = q[2] - q[0], h = q[3] - q[1], cl = (a: number, lo: number, hi: number) => Math.min(Math.max(a, lo), Math.max(lo, hi));
      const x0 = cl(q[0], view[0] + 2, view[2] - 2 - w), y0 = cl(q[1], view[1] + 2, view[3] - 2 - h), out: OtherLabel[] = [{ ...l, dx: x0 - q[0], dy: y0 - q[1] }];
      for (const k of avoid) if (hitBox([x0, y0, x0 + w, y0 + h], k as Box)) {
        if (k[3] + 2 + h <= view[3] - 2) out.push({ ...l, dx: x0 - q[0], dy: k[3] + 2 - q[1] });   // 칸 이름 아래
        if (k[2] + 2 + w <= view[2] - 2) out.push({ ...l, dx: k[2] + 2 - q[0], dy: y0 - q[1] });   // 칸 이름 오른쪽
      }
      return out.map((x) => (x.dx === 0 && x.dy === 0 ? l : x)); };
    const clean = (l: OtherLabel) => inside(l) && !avoid.some((k) => hitBox(box(l), k as Box));
    const near = [...tries.slice(4), ...tries.slice(0, 4)].flatMap(fit).filter(clean);   // 이름만 먼저
    const pick = tries.find((l) => free(l) && inside(l))
      ?? (avoid.length && dotIn ? near.find(free) ?? near.find(soft) ?? near[0] : undefined)
      ?? (avoid.length ? [...tries.slice(4), ...tries.slice(0, 4)].find(soft) : undefined) ?? tries.find(free) ?? tries[4];
    put.push(box(pick)); out.set(o.id, pick);
  }
  return out;
}
/** 지도 칸 판 그림 크기: 서버 판을 3200 px 폭으로 늘림(실기 · 데모 · 시뮬 같은 규칙 · W52) */
export const boardBox = (v: Pick<MapVersion, 'width' | 'height'> | null | undefined) => { const k = v ? 3200 / v.width : 1; return { W: 3200, H: v ? Math.round(v.height * k) : 2000 }; };
/** 서버 판 m → 지도 칸 px(toPixel × 3200 / 판 폭). 데모 현장 판도 시안 변환 없이 이 식 하나(W52) */
export const boardPx = (v: Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>, x: number, y: number) => { const k = 3200 / v.width, [px, py] = toPixel(v, x, y); return [px * k, py * k] as const; };
/** mid = 로봇 점을 칸 한가운데에(지도 끝에서도 멈추지 않음 · 폰 작은 지도가 위에 라이다를 같은 가운데로 겹침 · SiteMini) */
/** 작은 칸 왼쪽 위 칸 이름 자리(u4.css .small .cl · .simtag: left 8 top 7 · 「시뮬 시점」 표 폭까지) */
const INSET_CAP = [104, 30] as const;
/** inset = 오른쪽 위 작은 칸에 들어감: 왼쪽 위 칸 이름(「지도」 · 시뮬 시점 표) 자리를 이름표가 피함(W37 · 팀장 그림 29 · OWNER-0243 12 · SCREEN-SPEC-1130 R06) */
/** 목표점 찍기 자리(W119): 3D 큰 보기 = 그 칸 광선(없으면 null · 위치 · 시점 없음) · 지도 칸 = 누른 지도 좌표 */
export type GoalSrc = { ray: TileRay | null } | { at: { x: number; y: number } | null; /** at 이 없을 때 까닭(라이다 3D) */ why?: string };
/** 맞춤 약함 위치(W127 · RELOC-WEB-NOTE): 실기 · confidence < WEAK_BELOW(0 = 다듬기 상한). 지도 칸의 로봇 표지를 흐리게 · 로봇 탭 섬 줄(weak)과 같은 문턱 */
export const weakFix = (r: Pick<Robot, 'sim'>, l: { confidence?: number | null } | null | undefined) => !r.sim && typeof l?.confidence === 'number' && l.confidence < WEAK_BELOW;
function MapView({ c, r, b, run, route, avs, mid = false, inset = false, pick, weak = false, fixed = NO_FIXED, blockedAt = -1 }: { c: Ctx; r: Robot; b: Board; run: Run | null; route: Route | null; avs?: Map<string, Avail> | null; mid?: boolean; inset?: boolean; /** 우클릭 · 길게 누름 목표점(지도 큰 칸만) */ pick?: (s: GoalSrc) => void; /** 이 로봇 위치 맞춤 약함 = 내 표지 흐림(robotu4 weak) */ weak?: boolean;
  /** 시뮬 고정물 상자(지도 m · 시뮬 로봇만) · 막혀서 멈춘 자리의 상자 번호(-1 없음) */ fixed?: [number, number][][]; blockedAt?: number }) {
  useRt();
  const { loc, v } = b, view = useRef<HTMLDivElement>(null), [box, setBox] = useState({ w: 816, h: 600 });
  // 목표점(W119): 이 판 위 목표 · 경로 그림, 우클릭 · 길게 누름 = 누른 판 그림 px → 지도 좌표
  const goal = shownGoal(useGoal(r.id)), inner = useRef<HTMLDivElement>(null), pickR = useRef(pick), vR = useRef(v);
  pickR.current = pick; vR.current = v;
  useGoalClock(goal);
  useEffect(() => {
    const el = view.current; if (!el || !pick) return undefined;
    return bindGoalPress(el, (x, y) => {
      const vv = vR.current, m = inner.current;
      if (!vv || !m) return pickR.current?.({ at: null });
      // 화면 맞춤으로 앱 전체가 줄면(1289 px 창 · 3200 → 2148 px) 화면 px ≠ 지도 칸 px: 그려진 폭 ÷ 놓인 폭(3200)으로 되돌린 뒤 판 칸으로
      const a = m.getBoundingClientRect(), e = el.getBoundingClientRect(), k = 3200 / vv.width, z = m.offsetWidth ? a.width / m.offsetWidth : 1;
      const [wx, wy] = worldOf({ h: vv.height, res: vv.resolution, origin: vv.origin }, (x + e.left - a.left) / z / k, (y + e.top - a.top) / z / k);
      pickR.current?.({ at: { x: wx, y: wy } });
    });
  }, [!!pick]);
  const [miss, setMiss] = useState<string | null>(null);
  useEffect(() => { setMiss(null); }, [v?.id]);
  useEffect(() => {   // 확대 · 되돌림으로 칸 크기가 바뀌면 다시 잼(팀장 05:24 D12 · 처음 한 번만 재면 확대에서 로봇이 왼쪽으로 쏠림)
    const el = view.current; if (!el) return;
    const put = () => { if (el.clientWidth) setBox({ w: el.clientWidth, h: el.clientHeight }); };
    put();
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(put); o.observe(el); return () => o.disconnect();
  }, []);
  // 판 그림 · 좌표 = 데모 현장도 실기와 같이 서버 등록 판 그림 · 판 좌표 · 축척 그대로(W52 · 팀장 11:21 「등록한 지도는 실제 지도 · 데모도 실제 로봇」)
  const { W, H } = boardBox(v), at = (x: number, y: number) => boardPx(v!, x, y);
  const here = xy(loc), me = v && here ? at(here.x, here.y) : null;
  const others = v ? c.robots.filter((x) => x.id !== r.id).flatMap((x) => {
    const l = rt.get(x.id).state?.location ?? x.location;
    return l && l.map_version_id === v.id && l.x != null && l.y != null ? [{ x, p: at(l.x, l.y), weak: weakFix(x, l) }] : [];
  }) : [];
  const sh = me ? (mid ? [box.w / 2 - me[0], box.h / 2 - me[1]] : fitShift(box, me, W, H)) : [0, 0], shift = `translate(${sh[0].toFixed(1)}px,${sh[1].toFixed(1)}px)`;
  const yaw = loc?.yaw ?? null;
  // 이름표 글 = 관제 타일 배지와 같은 상태 낱말(stateWord) · 내 위치 · 다른 이름표와 겹치면 다른 자리, 그래도 겹치면 이름만(otherLabels) · 보이는 칸 = 지도 칸에서 옮긴 만큼 뺀 자리
  // 대기조 로봇 = 이름 없는 점(지도 보기 · 관제 작은 지도와 같은 mapDots 한 함수 · 팀장 12/03 07:25 교대하면 네 곳이 같이). 이 로봇(r)은 고른 로봇
  const dotIds = mapDots(others.map(({ x }) => facts(x, c.user.id, NOPLACE, avs?.get(x.id))), r.id, null);
  const tags = otherLabels(others.filter(({ x }) => !dotIds.has(x.id)).map(({ x, p }) => ({ id: x.id, x: p[0], y: p[1], name: x.name, word: x.unknown === 'link' ? '' : stateWord(facts(x, c.user.id, NOPLACE, avs?.get(x.id))) ?? railLine(x, c.user.id).split(' · ')[1] ?? '' })), me,
    [-sh[0], -sh[1], box.w - sh[0], box.h - sh[1]], inset ? [[-sh[0], -sh[1], -sh[0] + INSET_CAP[0], -sh[1] + INSET_CAP[1]]] : []);
  const wps = route && 'wps' in route && v ? route.wps.map((w, i) => ({ w, i })).filter(({ w }) => w.map_version_id === v.id) : [];
  const nx = run && route && 'wps' in route ? nextIdx(run.progress, route.wps.length) : null;
  const pts = (l: (readonly [number, number])[]) => l.map((p) => `${p[0].toFixed(0)},${p[1].toFixed(0)}`).join(' ');
  const done = nx != null && me ? [...wps.filter(({ i }) => i < nx).map(({ w }) => at(w.x, w.y)), me] : [];
  const left = nx != null && me ? [me, ...wps.filter(({ i }) => i >= nx).map(({ w }) => at(w.x, w.y))] : wps.map(({ w }) => at(w.x, w.y));
  const fac = useSiteTop(light(), miss === 'server' && !!v && factoryFrame(v));
  // 시뮬 판에 3D 모형이 있으면(지형 코스처럼 점유 그림이 거의 빈 판) 지도 탭 미리 보기와 같은 위에서 본 그림(thumbnail · 판 px 그대로)을 먼저, 못 받으면 서버 판 그림(12/03 조정 04:39).
  // 공장 좌표계 판은 원래대로(공장 그림 대체 길)
  const thumb = v && r.sim && v.model_sha256 && v.source !== 'SLAM' && !factoryFrame(v) ? api.mapThumbUrl(v.id, v.model_sha256) : null;
  const src = !v ? null : miss === 'server' ? fac : thumb && !miss ? thumb : api.imageUrl(v.id);   // 서버 그림이 없고 공장 좌표계인 판이면 같은 자리에 공장 그림
  // 어두운 판에서 서버 판 그림(흰 바탕 · 검은 벽)을 그대로 깔면 흰 판이 된다 → 밝기를 어두운 바탕 --paper(#12161d) ~ 벽(관제 공장 그림 어두운 판의 건물 회색 #464e56)으로 옮겨 칠함. 공장 그림 · 모형 그림은 그대로
  const dark = !light() && !!src && src !== fac && src !== thumb;
  return <div className="mapv" ref={view} data-u4-map={v?.id ?? ''} data-u4-goal-pick={pick ? '' : undefined}><div className="mapin" ref={inner} style={{ transform: shift }}>
    {dark && <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden><filter id="u4-plan-d" colorInterpolationFilters="sRGB">{PLAN_DARK}</filter></svg>}
    {src && <img src={src} alt="" style={{ width: `${W}px`, height: `${H}px`, filter: dark ? 'url(#u4-plan-d)' : undefined }} data-u4-mapimg={src === thumb ? 'model' : miss === 'server' ? 'factory' : 'server'} data-u4-plan={dark ? 'dark' : undefined}
      onError={() => setMiss((m) => (thumb && !m ? 'thumb' : m && m !== 'thumb' ? 'none' : 'server'))} />}
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ position: 'absolute', left: '0', top: '0' }}>
      {/* 시뮬 물체(23) = 지도 탭과 같은 점선 상자 · 같은 자리 · 같은 크기(물리로 막히는 곳) */}
      {(r.sim ? v?.features.objects ?? [] : []).map((o) => <polygon key={o.id} data-u4-object={o.name} points={pts(boxCorners(o).map(([x, y]) => at(x, y)))}
        style={{ fill: 'var(--accent)', fillOpacity: 0.08, stroke: 'var(--accent)', strokeWidth: 1.8, strokeDasharray: '6 4', pointerEvents: 'none' }} vectorEffect="non-scaling-stroke"><title>{`${o.name} · 시뮬에만 있는 물체`}</title></polygon>)}
      {/* 시뮬 고정물(Codex 재검증 05:02 23) = 위 시뮬 물체와 같은 점선 상자. 막혀서 멈춘 자리는 맨 아래(로봇 점 위)에 알림 색(주의)으로 다시 그림 */}
      {r.sim && fixed.map((q, i) => <polygon key={`f${i}`} data-u4-fixed={i} points={pts(q.map(([x, y]) => at(x, y)))}
        style={{ fill: 'var(--accent)', fillOpacity: 0.08, stroke: 'var(--accent)', strokeWidth: 1.8, strokeDasharray: '6 4', pointerEvents: 'none' }} vectorEffect="non-scaling-stroke"><title>{FIXED_TITLE}</title></polygon>)}
      {left.length > 1 && <polyline points={pts(left)} fill="none" stroke="rgba(255,255,255,.75)" strokeWidth="4" strokeDasharray="2 12" strokeLinecap="round" data-u4-route="left" />}
      {done.length > 1 && <polyline id="done" points={pts(done)} fill="none" stroke="#00c389" strokeWidth="6" strokeLinejoin="round" strokeLinecap="round" data-u4-route="done" />}
      {wps.map(({ w, i }) => { const p = at(w.x, w.y), ok = nx != null && i < nx; return <g key={i} transform={`translate(${p[0].toFixed(0)},${p[1].toFixed(0)})`} data-u4-wp={i + 1} data-done={ok || undefined}>
        <circle r="15" fill="#0b0e12" stroke={ok ? '#00c389' : 'rgba(255,255,255,.55)'} strokeWidth="2.5" />
        <text y="5" textAnchor="middle" fontSize="14" fontWeight="800" fill={ok ? '#00c389' : '#fff'}>{i + 1}</text></g>; })}
      {others.map(({ x, p, weak: wk }) => { const lb = tags.get(x.id); return <g key={x.id} data-u4-other data-u4-other-dot={dotIds.has(x.id) || undefined} data-u4-weak={wk || undefined} transform={`translate(${p[0].toFixed(0)},${p[1].toFixed(0)})`}>
        <circle r="9" fill={x.online ? '#9aa4ae' : '#5e6662'} stroke="#0b0e12" strokeWidth="3" />
        {!dotIds.has(x.id) && <text x={(lb?.at === 'left' ? -16 : lb?.at === 'right' || !lb ? 16 : 0) + (lb?.dx ?? 0)} y={(lb?.at === 'below' ? 26 : lb?.at === 'above' ? -16 : 5) + (lb?.dy ?? 0)} textAnchor={lb?.at === 'left' ? 'end' : lb?.at === 'right' || !lb ? 'start' : 'middle'} fontSize="15" fontWeight="700" fill="#cfd6dc" data-u4-other-label={lb?.at ?? 'right'}>{lb?.text ?? x.name}</text>}</g>; })}
      {goal && v && goal.frame === 'map' && goal.map_version_id === v.id && <GoalMarks g={goal} at={at} from={me} />}
      {me && <g id="me" data-u4-weak={weak || undefined} transform={`translate(${me[0].toFixed(1)},${me[1].toFixed(1)}) rotate(${yaw == null ? 0 : (-yaw * 180 / Math.PI).toFixed(1)})`}>
        <circle r="46" fill="rgba(0,195,137,.10)" />
        {yaw != null && <path id="cone" d="M0 0 L60 -26 A66 66 0 0 1 60 26 Z" fill="rgba(0,195,137,.30)" />}
        <circle r="13" fill="#fff" stroke="#00c389" strokeWidth="5" /></g>}
      {/* 막힌 자리 상자: 고정물이 몇 칸(4 px)뿐이면 로봇 점(지름 36 px)에 가려 안 보임(격리 실측 07:06) → 로봇 점 위에, 점보다 큰 칸으로 */}
      {r.sim && fixed[blockedAt] && <polygon data-u4-blocked-at={blockedAt} points={pts(seenBox(fixed[blockedAt].map(([x, y]) => at(x, y)), BLOCKED_MIN_PX))}
        style={{ fill: 'var(--warn)', fillOpacity: 0.25, stroke: 'var(--warn)', strokeWidth: 3, strokeDasharray: '6 4', pointerEvents: 'none' }} vectorEffect="non-scaling-stroke"><title>{BLOCKED_FIXED}</title></polygon>}
    </svg></div></div>;
}
/** 폰 조종 화면 작은 지도(시안 u1_2 .mm · 현장 판 위 라이다 · 로봇 점 가운데 · W31): 이 탭 지도 칸(MapView)을 반 크기(MINI)로 그대로 쓰고,
 *  위에 lidar(축척 px/m, 돌림) 를 겹친다. 로봇 위치에 판이 없거나 아직 못 받았으면 none(오늘 라이다만 그림) */
const MINI = 0.5;
type MiniP = { c: Ctx; r: Robot; lidar: (ppm: number, rot: number) => ReactNode; none: ReactNode };
/** 폰 조종 화면 큰 카메라 칸(폰 4 판 · 시안 「앱에서 고칠 것」 폰 조종 메인을 PC 와 같은 카메라로): 받은 영상이 없는 시뮬 · 데모는 PC 카메라 칸(Cam)과 같은 시뮬 시점.
 *  서버 위치 · 방향 · 3D 현장이 있는 지도판이 없으면 none(받은 영상 칸 그대로) */
export function PhoneCam({ c, r, none }: { c: Ctx; r: Robot; none: ReactNode }) {
  const b = useBoard(c, r), l = b.loc;
  return b.v && l && l.x != null && l.y != null && l.yaw != null && siteKey(b.v) ? <SimCam v={b.v} pose={{ x: l.x, y: l.y, yaw: l.yaw }} sim={r.demo !== true} robot={r.id} /> : <>{none}</>;
}
/** 폰 4 판 작은 칸 · 큰 칸 「3D」(시안 d1 · mai 09:05 「지도 없는 로봇이라도 3D」): PC 로봇 탭 큰 보기 뒤 2.0 m 3D(RearCam) 그대로.
 *  현장 판이 없으면 RearCam 이 점 바닥 위 로봇을 그린다(빈 칸 없음). 걷기 = 받은 속도가 관제 문턱 이상 */
export function Phone3D({ c, r, g }: { c: Ctx; r: Robot; /** 큰 칸 길게 누름 목표점(점검 1946) */ g?: PhoneG }) {
  const b = useBoard(c, r), [, demoSite] = usePlace(c, b), demo = useDemo(c.cancel), sim = robotKind(r, demo.has(r.id)) === 'sim', s = rt.get(r.id).state, sp = s?.speed;   // 데모 = PC 로봇 탭과 같은 Demo 판정(폰에는 Demo 틀이 없어 직접 받음 · 데모 = 회색 · 시뮬 = 파란 결 · mai 12/03 판정 2 · 2)
  return <RearCam r={r} b={b} site={demoSite} cyber={sim} down={s?.posture?.state === 'LYING'} walk={sp != null && sp >= WALK_MIN_SPEED} pick={g ? (src) => phonePick(b, g, src) : undefined} />;
}
/** 폰 큰 칸 길게 누름 목표점(점검 1946 「폰 라이다 · 3D 목표 0 건」): PC 로봇 탭 goalPick 과 같은 judgePick · sendGoal. 판 = 로봇이 선 판(useBoard).
 *  막힌 칸 검사는 하지 않음(폰 현장 3D phoneGoal 과 같음 · 서버 NO_PATH) */
type PhoneG = { robot: string; mine: boolean; say: (m: string) => void; lease: () => void };
function phonePick(b: Board, g: PhoneG, src: GoalSrc) {
  const st = rt.get(g.robot).state, v = b.v && b.loc?.map_version_id === b.v.id ? b.v : null;
  const out = judgePick({ inView: true, mine: g.mine, latched: st?.latched === true, remote: st?.remote_held === true, busy: goalBusy(g.robot),
    grid: v ? { w: v.width, h: v.height, res: v.resolution, origin: v.origin, free: null } : null,
    ray: 'ray' in src ? src.ray ?? { hits: [], floorAt: () => NaN, front: null, dirZ: -1, top: false } : null, at: 'at' in src ? src.at : null, atWhy: 'at' in src ? src.why : undefined });
  if (out.kind === 'lease') return g.lease();
  if (out.kind === 'why') return g.say(out.why);
  if (out.kind === 'goal' && v && !sendGoal(g.robot, { frame: 'map', map_version_id: v.id, floor_id: v.floor_id, x: out.x, y: out.y, z: Number.isFinite(out.z) ? out.z : undefined, yaw: null })) g.lease();
}
/** 폰 4 판 시뮬 깊이 칸(점검 1946 「폰 시뮬 깊이 빠짐」): PC 로봇 탭 깊이 칸과 같은 시뮬 몸 깊이(useSimDepth · 같은 현장 3D 자리). 실기는 받은 판 */
export function PhoneDepth({ c, r, fs, big }: { c: Ctx; r: Robot; fs: Record<'rgb' | 'lidar' | 'depth', DriveFeed>; big: boolean }) {
  const b = useBoard(c, r), l0 = b.loc, on = r.sim === true && simMedia.on;
  const at = l0 && l0.x != null && l0.y != null && l0.yaw != null ? { x: l0.x, y: l0.y, yaw: l0.yaw } : null;
  const simF = useSimDepth(on ? b.v : null, at, on, r.id);
  return <Feed fs={fs as Feeds} ch="depth" big={big} can sim={!!r.sim} see simF={simF} />;
}
/** 폰 4 판 큰 라이다 칸: drive Lidar4 와 같은 점 판 + 길게 누름 목표점(PC 라이다 3D 우클릭 lidarPick 과 같은 식) */
export function PhoneLidar({ c, r, g, feed, map = false, go2 = null, splat = null, wire = null }: { c: Ctx; r: Robot; g: PhoneG; feed: DriveFeed; /** 큰 지도 칸 (지도 없는 실기 · drive mapNone): 그 칸의 기본 3D 꼴 + 3DGS · 선틀 (Codex 12/06 막음 2) */ map?: boolean; go2?: Go2Pose; splat?: ArrayBuffer | null; wire?: ArrayBuffer | null }) {
  const b = useBoard(c, r), goal = (p: { fwd: number; left: number } | null) => phonePick(b, g, { at: lidarGoalAt(b.loc, p), why: lidarGoalWhy(b.loc, p) });
  return map ? <LidarMap feed={feed} real={!r.sim} empty="" start="3d" bare go2={go2} splat={splat} wire={wire} goal={goal} />
    : <LidarMap feed={feed} real={!r.sim} empty="" bare rear={false} wide goal={goal} />;
}
export function SiteMini(p: MiniP) {
  const b = useBoard(p.c, p.r);   // 판이 없는 로봇은 현장 목록(/sites)도 받지 않음
  return b.v && b.loc && b.loc.x != null && b.loc.y != null ? <SiteMiniOn {...p} b={b} /> : <>{p.none}</>;
}
function SiteMiniOn({ c, r, lidar, b }: MiniP & { b: Board }) {
  const loc = b.loc!, v = b.v!;
  // 판 그림 1 m = 화면 몇 px(서버 판은 3200 px 폭으로 늘림 · 데모 현장도 같음 W52) · 라이다 돌림 = 판 위 로봇 방향 - 판 원점 회전
  const ppm = 3200 / v.width / v.resolution * MINI, rot = (loc.yaw ?? 0) - v.origin[2];
  return <div className="u4" style={{ position: 'absolute', inset: 0 }} data-site-mini={v.id}>
    <div style={{ position: 'absolute', left: 0, top: 0, width: `${100 / MINI}%`, height: `${100 / MINI}%`, transform: `scale(${MINI})`, transformOrigin: '0 0' }}>
      <MapView c={c} r={r} b={b} run={null} route={null} mid weak={weakFix(r, loc)} /></div>
    {loc.yaw != null && lidar(ppm, rot)}</div>;
}
/** 지도 이름(시안 「큰 공장 1 층 · 지도 2026-11-25」): 건물 층 · 지도 판 만든 날 */
/** 그리고 이 판이 데모 건물(/sites 의 building.demo === true) 층의 승인 판인가. 2D 지도 칸은 이 값을 보지 않음(W52 · 실기와 같은 서버 판 그림) · 큰 보기 뒤 2.0 m 3D 현장(RearCam site)만 */
function usePlace(c: Ctx, b: Board) {
  const t = useTree(c.cancel), p = floorsOf(t.tree).find((x) => x.floor.id === b.loc?.floor_id);
  const lang = useLang();
  const lost = !!t.err && !t.tree;
  useEffect(() => { if (!lost) return; const x = window.setInterval(t.again, BOARD_RETRY_MS); return () => clearInterval(x); }, [lost]);   // 현장 목록 받기 실패면 다시(「현장 모름」 이 남지 않게 · 팀장 23:41)
  const demo = !!b.v && demoBoards(t.tree).has(b.v.id);   // 관제 타일과 같은 판정(데모 건물 층만 · 지형 코스 등 같은 시뮬 월드의 다른 세계 층은 빠짐)
  const maps = approvedMapPlaces(floorsOf(t.tree)).length > 0;   // 맞출 승인 지도가 하나라도 있나(지도 위치 맞추기 단추 · W100)
  if (!p) return ['', demo, null, maps] as const;
  const name = p.building.name;
  const floor = p.floor.name.startsWith(name + ' ') ? p.floor.name.slice(name.length + 1) : p.floor.name;
  // 영어: 층 이름 「1 층」(띄어 씀)은 사전 규칙 「N floors」 에 걸려 「Large Factory 1 floors」 가 됨 → 붙인 꼴(「1층」 → Floor 1)로 옮겨 찾음(W37 · AUDIT-tabs-0243 15행 · OWNER-0243 7)
  // 실서버 층 이름은 「1층 · 마당과 배관」 처럼 「 · 」 뒤 설명이 붙음(W41 live-0953) → 조각마다 바꿈(설명은 등록 자료라 사전에 없으면 그대로)
  const one = (x: string) => en(x.replace(/^(\d+) 층$/, '$1층')) ?? x;
  const display = (part: string) => lang === 'en' ? part.split(' · ').map(one).join(' · ') : part;
  return [name === floor ? display(name) : `${display(name)} ${display(floor)}`, demo, p.floor.approved_version_id, maps] as const;   // 셋째 = 그 층 지금 승인 판(지도 위치 맞추기 판 바뀜)
}
function MapName({ place, b }: { place: string; b: Board }) {
  const lang = useLang();
  const day = b.v?.created_at.slice(0, 10);
  if (!place && !day) return null;   // 지도가 없으면 「지도 없음」 표지도 두지 않음(팀장 11/30 18:59 · W100)
  return <span className="g dk mapname" data-u4-mapname>
    {place && <span translate="no">{place}</span>}{place && day && ' · '}
    {day && <span translate="no">{lang === 'en' ? 'Map' : '지도'} {day}</span>}
  </span>;
}
/** 임무 칸(시안 「공정 순찰 A」 · 「할 일 2 / 4 · 게이지 읽기로 가는 중 · 남은 약 330 m」 · 막대). 남은 거리는 지점까지 곧은 줄을 더한 값이라 「직선」 */
export function jobLine(run: Run | null, route: Route | null, b: Board) {
  if (!run) return { name: '대기 중', line: '', pct: 0 };
  const { done, total } = run.progress, wps = route && 'wps' in route ? route.wps : null, nx = wps ? nextIdx(run.progress, wps.length) : null;
  const to = wps && nx != null ? wps[nx] : null, nm = to ? to.name || `${nx! + 1} 번 지점` : '';
  const go = to && run.status === 'MOVING' ? `${nm}${ro(nm)} 가는 중` : RUN_STATUS[run.status as RunSnapshot['status']] ?? '';
  const here = xy(b.loc), rest = wps && nx != null && here && b.v && b.loc?.map_version_id === b.v.id ? remaining(here, wps, nx, b.v.id) : null;
  const left = rest ? `남은 직선 약 ${Math.round(rest.m)} m${rest.more ? ' · 다른 층 지점 더' : ''}` : '';
  return { name: run.name, line: [`할 일 ${Math.min(done + 1, total)} / ${total}`, go, left].filter(Boolean).join(' · '), pct: total ? Math.round((done / total) * 100) : 0 };
}

/** 카메라 · 깊이 · 라이다 받기. 세 채널 다 이 로봇 화면에 붙여 두고 늘 켠다. 숨겼다 다시 열어도 epoch 기록이 이어진다(RV-450 ② · RV-452).
 *  can = 서버가 이 화면의 조종을 허용한 로봇만 받는다(허용 안 된 로봇은 보기만 · 카메라 · 라이다 연결도 없음 · 옛 세 칸 화면과 같음) */
//  팀장 12/03 17:50: 라이다 · 깊이는 고른 칸(큰 칸 · 작은 칸 보기)과 상관없이 로봇 탭이 열린 동안 늘 둘 다 받는다. 센서 흐름 칸 · 로봇 뷰 라이다 누적 ·
//  작은 칸이 서로를 끊지 않게(옛 07:27 f09e58b89 규칙: 고른 칸 하나만 열어 깊이 칸이면 라이다 「안 받음」, 라이다 칸이면 깊이 「-」)
function useFeeds(id: string, can: boolean, sim: boolean, demo = false) {
  // 카메라를 먼저(팀장 12/06 15:27 · 8830 16:03 rgb 소켓이 라이다 · 깊이 뒤 8.8 s): Chrome 은 한 호스트에 연결 중 소켓을 하나씩 두므로 연 차례 = 붙는 차례
  const rgb = useDriveFeed(id, 'rgb', can, sim, demo);
  const lidar = useDriveFeed(id, 'lidar', can, sim, demo), depth = useDepthFeed(id, can, sim, demo);
  return { rgb: useQuiet(rgb), depth, lidar: useQuiet(lidar), fault: rgb.why === BODY_FAULT || lidar.why === BODY_FAULT };   // fault = 칸 글에서 지운 까닭 중 사람이 할 일(W133 결정 가 · 섬 한 줄)
}
/** 로봇 탭 카메라 · 라이다 칸(W124 · mai 01:39): 로봇 상태 확인 중(BODY_CHECK) 까닭은 덧줄로 쓰지 않고 「카메라 신호 없음」 · 「라이다 신호 없음」 만.
 *  다른 까닭(끊김 · 거절 · 랜선)은 그대로. 받는 쪽(drivemedia) · 폰 · 관제 첫 연결 단계 글은 손대지 않음 */
//  W133(mai 03:28 · GUARD c1fa8b59): 까닭과 상관없이 한 줄(받지 못하는 동안의 까닭 덧줄 · 「로봇에서 영상을 받지 못하고 있습니다」 등은 지움)
const useQuiet = (f: DriveFeed) => useMemo(() => (f.state !== 'live' && f.why ? { ...f, why: '' } : f), [f]);
/** 지도가 없는 현장(로봇 위치에 지도 판이 없음): 빈 검은 칸 대신 할 일 한 줄(팀장 23:07) */
export const NO_MAP_HERE = '지도 탭에서 이 현장 스캔';
type Feeds = ReturnType<typeof useFeeds>;
/** 보기만 하는 로봇의 빈 칸 까닭(영상 연결을 열지 않음) */
export const VIEW_ONLY = '보기만 하는 로봇이라 영상을 받지 않습니다';
/** 실기 보기(카메라 · 깊이 · 라이다)는 조종 관문 없이 연다(서버 s20). 아직 그림이 없으면 이 한 줄 — 지금은 깊이만 올 수 있음(미확인) */
export const FIELD_LATER = '현장 승인 뒤 보임';
/** 기체 확인 영구 오류(BODY_FAULT) 섬 한 줄(W133 결정 가) */
export { MEDIA_FAULT } from '../../drivemedia';
/** 조종권 없이 걷기 모드 칸을 누름: 창을 열지 않고 까닭 한 줄(검토 21:25 · noGait 과 같은 꼴) */
/** 시안 u4_7 「Shift + 3 을 눌렀습니다.」 · 조사는 숫자 읽기(일 · 이 · 삼 · 사) 받침대로 */
export const modeKeySay = (n: number) => `Shift + ${n} ${n === 2 || n === 4 ? '를' : '을'} 눌렀습니다.`;
export const MODE_REST = '바꾸는 동안 약 1 초 조종할 수 없습니다. 로봇이 멈춘 상태에서만 바뀝니다.';
/** 기체번호 네 자씩(시안 u4_5 「B42D 4000 0P61」) */
export const serialGroups = (x: string) => /^[A-Za-z0-9]{9,}$/.test(x) ? x.replace(/(.{4})(?=.)/g, '$1 ') : x;   // 이미 나눈 번호(1234-5678 등)는 그대로
/** 음성 답 한 줄(voice applyVoice 「들린 말: 「앉아」 · 앉기를 보냈습니다」) → 꼬리표 · 말풍선 몫. 명령을 못 알아들었거나 거절(「이름: 까닭」)이면 null */
export const voiceCard = (m: string) => { const g = /^들린 말: 「(.*)」 · ([^:]+)$/.exec(m); return g ? { h: g[1], t: g[2] } : null; };
export const VOICE_CARD_MS = 6000;
export const MODE_NEED_DRIVE = '조종을 시작해야 걷기 모드를 바꿀 수 있습니다.';
const NoFeed = ({ ch }: { ch: 'rgb' | 'depth'; why?: string }) => <FeedNone ch={ch} />;   // 카메라 · 깊이 칸 = 글 없이 흐린 카메라 꼴(W171 · W172 · 빈 상태 글 금지 · 읽기 도구에만 「… 신호 없음」 · 까닭 덧줄 없음)
/** sim = 시뮬 · 데모(r.sim): 서버가 깊이를 보내지 않아 받기 칸 대신 이름 붙은 빈칸(D7 · 소켓도 열지 않음 — drivemedia SIM_CH) · see = 조종 관문 없이 보기(s20) */
/** simF = 시뮬 · 데모 깊이(A3 · simsense: 현장 3D 에서 잰 거리 → 실기 V2 와 같은 그림 · 숫자). 현장 3D 가 없는 지도판이면 null → 예전 빈칸 */
const Feed = ({ fs, ch, big, can, sim, see, simF = null }: { fs: Feeds; ch: 'depth'; big: boolean; can: boolean; sim: boolean; see?: boolean; simF?: DriveFeed | null }) => (!(can || see) ? <NoFeed ch={ch} why={VIEW_ONLY} />
  : sim && simMedia.on ? (simF ? <DriveView f={simF} ch="depth" big={big} quiet /> : <FeedNone ch="depth" label={SIM_DEPTH_NONE} />)   // W172: 이름 붙은 빈칸(D7)도 글 없이 그림만 · 읽기 도구에만 「깊이 · 서버가 아직 보내지 않음」
  : <DriveView f={fs[ch]} ch={ch} big={big} quiet />);   // 실기 깊이 = 서버 V2 판만(옛 겹쳐 보기 없음 · 팀장 12/03 04:42) · 그림 없으면 FeedNone(W172)
/** 보기 이름표 한 꼴(팀장 12/03 14:34 7): 큰 칸 위 가운데 · 작은 칸 왼쪽 위 = 「● 앞 카메라」 · 「● 라이다」 · 「● 깊이」(점 + 이름 · 카메라 camtag 와 같은 simtag) */
export const SrcTag = ({ v }: { v: 'lidar' | 'depth' | 'rgb' }) => <span className="g dk tag simtag" data-u4-simtag data-u4-srctag={v}>{v === 'lidar' ? '라이다' : v === 'depth' ? '깊이' : '앞 카메라'}</span>;
/** compact = 작은 칸(점만 · 이름은 칸 아래 「라이다」 · 조정 23:39) */
/** feed = 그릴 판(A3): 실기는 받은 odom 판을 쌓은 것(lidaracc), 시뮬 · 데모는 현장 3D 에서 잰 점을 쌓은 것(simsense) · 둘 다 없으면 받은 판 그대로 */
/** same = 큰 칸도 작은 칸과 같은 그림(팀장 12/03 17:55 「라이다 전체 뷰도 서브 뷰처럼 똑같이」): 넓게 보기(wide · 큰 점 · 바닥 띠 어둡게 · 높이 색 눈금 펼침)를 끄고 작은 칸 값 그대로.
 *  누적은 robotu4 useLidarAccum(로봇 단위 · lidaracc) 하나를 두 칸이 같이 쓴다 */
/** 작은 칸 크기(u4.css .views .small 248 × 150) — 큰 칸이 이 칸과 같은 그림이 되게(lidar3d likeView) */
export const SMALL_PANE = [248, 150] as const;
/** 칸 하나 화면 가득(팀장 12/06 04:32 왼쪽 3D 칸 · 12/09 02:08 스캔 화면 3D 칸도 같은 동작): 두 번 누름 · Esc · 「돌아가기」 로 돌아옴.
 *  커지고 줄 때 그 자리에서 날아옴(컷 없음 · 280 ms). 3D 조작 · 보던 시점은 칸 안 그대로(확대만). 단추 · 링크 위 두 번 누름은 넘김 */
export function useBigView() {
  const el = useRef<HTMLDivElement>(null), from = useRef<DOMRect | null>(null), [big, setBig] = useState(false);
  const set = (on: boolean) => { if (el.current) from.current = el.current.getBoundingClientRect(); setBig(on); };
  useLayoutEffect(() => {
    const e = el.current, a = from.current; from.current = null;
    if (!e || !a || typeof e.animate !== 'function' || matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
    const b = e.getBoundingClientRect(); if (!b.width || !b.height) return;
    e.animate([{ transformOrigin: '0 0', transform: `translate(${a.left - b.left}px,${a.top - b.top}px) scale(${a.width / b.width},${a.height / b.height})` }, { transformOrigin: '0 0', transform: 'none' }],
      { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }, [big]);
  useEffect(() => {
    if (!big) return;
    const esc = (e: KeyboardEvent) => { if ((e.key === 'Escape' || e.code === 'Escape') && !field(e.target)) set(false); };
    addEventListener('keydown', esc); return () => removeEventListener('keydown', esc);
  }, [big]);   // eslint-disable-line react-hooks/exhaustive-deps
  const dbl = (e: { target: EventTarget | null }) => { if ((e.target as Element | null)?.closest?.('[role="button"], button, a, input, select')) return; set(!big); };
  return { el, big, set, setBig, dbl };
}
/** 화면 가득 칸 왼쪽 위 「돌아가기 Esc」(u4.css .zback · 로봇 탭 3D 칸 · 스캔 3D 칸 같은 자리) */
export const ZBack = ({ go, mark }: { go: () => void; mark: string }) => <div className="g dk zback" role="button" tabIndex={0} {...{ [mark]: '' }} onClick={go} onKeyDown={(e) => { if (e.key === 'Enter') go(); }}>
  <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><path d="m15 18-6-6 6-6" /></svg>돌아가기<small>Esc</small></div>;
/** JPEG 카메라 첫 판이 이만큼 안 오면 WebRTC 신호를 그냥 연다 */
export const RTC_WAIT_MS = 3000;
/** goal = 우클릭 · 길게 누름 목표점(팀장 12/03 18:56 · 19:13 「앱 안 3D 공간 조작은 모두 같게」 · 큰 칸 · 작은 칸 둘 다). 시점은 뒤 2 m 하나(앞 / 뒤 단추 없음) */
function Lidar({ feed, compact = false, sim = false, go2 = null, same = false, goal, splat = null, wire = null }: { feed: DriveFeed; compact?: boolean; sim?: boolean; /** 배경 카메라 3DGS(지도 없는 실기 지도 칸 · livesplat.ts) */ splat?: ArrayBuffer | null; /** 그 위 실시간 메시 선틀(useLiveMesh) */ wire?: ArrayBuffer | null; /** 받은 관절 · 기울기(W61 · 라이다 속 모형도 실제 자세) */ go2?: Go2Pose; same?: boolean; goal?: (p: { fwd: number; left: number } | null) => void }) {
  // 앞 / 뒤 단추 뺌(팀장 12/03 21:04 · 12/05 15:39 · 12/06 15:27 「뒤보기 필요 없음」): 라이다 큰 칸 · 작은 칸 · 지도 칸 모두 기본 뒤 2 m 하나. 끌기 · 휠 · 우클릭 목표는 그대로
  return <LidarMap feed={feed} go2={go2} real={!sim} empty="" bare compact={compact} rear={false} wide={!compact && !same} like={same ? SMALL_PANE : undefined} goal={goal} front={false} splat={splat} wire={wire} />;
}

/** 시뮬 시점 칸: 렌더러 하나(simcam)에 붙여 서버 위치에서 본 현장을 그린다. 못 그리면 「카메라 신호 없음 · 까닭」 */
export function SimCam({ v, pose, sim, robot = '' }: { v: MapVersion; pose: { x: number; y: number; yaw: number }; sim: boolean; /** 센서 흐름 앞 카메라 「받는 값」(그린 주기 · noteRx) */ robot?: string }) {
  const cv = useRef<HTMLCanvasElement>(null), h = useRef<ReturnType<typeof attach>>(null);
  const [s, setS] = useState<Awaited<ReturnType<typeof site>>>(null), [why, setWhy] = useState(''), key = siteKey(v);
  useEffect(() => { let n = 0; const a = cv.current ? attach(cv.current, robot ? () => noteRx(robot, 'rgb', `sim:${++n}`) : undefined) : null; h.current = a; if (!a) setWhy('이 브라우저는 3D 를 그리지 못합니다'); if (a && robot) a.setPredict(() => trackOf(robot).at()); return () => a?.drop(); }, []);   // 외삽 자리(12/03)
  useEffect(() => {
    let alive = true; setS(null);
    if (!h.current) return;   // WebGL 없음: 받지도 않음
    site(v)?.then((x) => { if (alive) setS(x); }, () => { if (alive) setWhy('현장 3D 를 받지 못했습니다'); });
    return () => { alive = false; };
  }, [key]);
  useEffect(() => { h.current?.set(s, pose); });
  return <>{why ? <NoFeed ch="rgb" why={why} /> : <canvas ref={cv} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} data-u4-simcam={key ?? ''} aria-label={sim ? '시뮬 시점' : '앞 카메라'} />}
    {/* 보기 표지(D8 · Codex 16a04452 P2-5 · lead 14:32): 사용자 시뮬 · RGB 없는 실기의 3D 대체 그림 = 「시뮬 시점」(파랑) · 실제 영상으로 오해하지 않게.
        데모(가용 demo = 실기 꼴 · 목록 아이콘 · 칩과 같은 useSimLook 판정)의 3D 그림 = 「앞 카메라」 */}
    {sim ? <span className="g dk tag rehearse simtag" data-u4-simtag>시뮬 시점</span> : <span className="g dk tag simtag" data-u4-simtag>앞 카메라</span>}</>;
}
/** 시뮬 앞 카메라 숨은 칸(12/03 조정 04:14 · 실기 = 데모 = 시뮬): 카메라 칸이 화면에 없을 때(큰 보기 뒤 3D · 지도 · 라이다)도 시뮬 카메라를 작은 크기로 계속 그려
 *  센서 흐름 「앞 카메라」 에 실제 그린 주기를 싣는다(실기는 카메라 소켓을 늘 열어 둠 · 옛: 「실기에서만」). 자리가 그대로면 다시 그리지 않음(simcam tick) */
export const SIM_CAM_HIDDEN = { w: 160, h: 90 };
function useSimCamRate(v: MapVersion | null | undefined, pose: { x: number; y: number; yaw: number } | null, on: boolean, robot: string) {
  const h = useRef<ReturnType<typeof attach>>(null), key = v ? siteKey(v) : null, vv = useRef(v), p = useRef(pose);
  vv.current = v; p.current = pose;
  useEffect(() => {
    if (!on || !key || !vv.current) return;
    let n = 0, alive = true;
    const a = attach(document.createElement('canvas'), () => noteRx(robot, 'rgb', `sim:${++n}`), SIM_CAM_HIDDEN); h.current = a; a?.setPredict(() => trackOf(robot).at());
    site(vv.current)?.then((x) => { if (alive) a?.set(x, p.current); }, () => {});
    return () => { alive = false; h.current = null; a?.drop(); };
  }, [on, key, robot]);
  useEffect(() => { const a = h.current; if (a) a.setPose(pose); });
}
/** 조종 큰 보기의 뒤 2.0 m(팀장 11/30 00:53): 관제 타일과 같은 그리개 · 같은 시점 값(REAR_DIST · 높이 0.55 · 가림 당김). 현장은 그 판이 시안 공장 터 좌표일 때만(관제 타일과 같은 현장 glb),
 *  아니면 점 바닥 위 로봇. 열릴 때 앞 카메라 자리에서 뒤 2.0 m 로 날아온다(FLY_MS · 컷 없음) */
function RearCam({ r, b, site, cyber, down, walk, pick }: { r: Robot; b: Board; site: boolean; cyber: boolean; down: boolean; walk: boolean; /** 우클릭 · 길게 누름 목표점(W119) */ pick?: (s: GoalSrc) => void }) {
  const ref = useRef<HTMLCanvasElement>(null), at = useRef(performance.now()), sideAt = useRef(at.current);
  const goal = shownGoal(useGoal(r.id)), pickR = useRef(pick); pickR.current = pick;
  useGoalClock(goal);
  const goalLook = goal && goal.frame === 'map' && goal.map_version_id === b.v?.id ? { marks: drawMarks(goal), path: goal.path } : null;
  // 현장 배경: 관제 타일(tilePose)처럼 데모 현장 승인 판이면 그 자리에 · 시안 공장 좌표 판도. 큰 공장 판은 모형 판이라 factoryFrame 만 보면 빠져 점 바닥만 나왔음(mai 01:38)
  // 그 밖의 판(지형 코스 등)은 그 판의 3D 모형 위에(팀장 12/04 03:13 · 공장 현장을 깔지 않음). 모형도 없으면 점 바닥
  const model = useMemo(() => (b.v && !site && !factoryFrame(b.v) ? tileModel(b.v) : null), [b.v?.id, b.v?.model_sha256, site]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 현장 · 판 모형이 없는 판(시뮬 창고 등)도 자리는 둔다: 점 바닥을 로봇 지도 자리에 붙여야 우클릭이 발 높이 평면 → 지도 좌표로 바뀜.
  //  옛: 자리 없음(null) → 칸이 시점을 못 남겨 모든 우클릭이 「걸을 수 있는 바닥을 찍으세요」(팀장 12/05 20:56 · 실기 = 시뮬 같은 길)
  const bare = !(b.v && (site || factoryFrame(b.v) || model));
  const pose = b.v ? sitePose(b.loc) : null;
  // 앞 · 뒤 한 단추(팀장 11/30 18:59 · W100): 조종 큰 보기는 기본 뒤(Back · 뒤 2 m · 팀장 00:53 R-31 · mai 20:04) · 누르면 앞(Front)으로 날아감. 끌어 돌린 시점은 손을 떼도 그대로(mai 18:18)
  const [front, setFront] = useState(false);
  // 12/03 팀장 04:20: 서버 위치 사이(약 0.1 s · 부하에서 1 s)를 외삽으로 이어 그림(posetrack) · 따라가기 보간(follow)은 그대로
  const predict = useCallback(() => { const p = trackOf(r.id).at(); return p ? sitePose(p as unknown as Parameters<typeof sitePose>[0]) : null; }, [r.id]);
  const look = useRef<TileLook>({ pose, bare, predict, front, frontDist: BIG_FRONT_DIST, cyber, walk, down, hot: {}, fly: at.current, sideAt: sideAt.current, goal: goalLook, driveLight: true, model });
  look.current = { pose, bare, predict, front, frontDist: BIG_FRONT_DIST, cyber, walk, down, hot: {}, fly: at.current, sideAt: sideAt.current, goal: goalLook, driveLight: true, model };
  const id = r.id;
  // 마우스로 시점 돌리기(팀장 11/30 17:24 10 · GUARD 208d5a68 4 · W95): 끌면 로봇 둘레로 돎(orbit3 · 가운데 3D 와 같은 손).
  //  mai 18:18 (3) · W98: 손을 떼도 그 시점에 머묾(옛: 떼면 저절로 뒤 2 m) · 돌린 뒤에는 로봇이 돌아도 시점 각도를 덮어쓰지 않고 자리만 따라감(hold).
  //  위 가운데 Front / Back 단추를 누르면 그 쪽 기본 시점으로 날아감(orbitBack · 컷 없음). 키는 받지 않음(Space = 정지 그대로)
  const user = useRef<Orbit3>(ORBIT0), back = useRef(false), held = useRef(false), last = useRef(performance.now()), [moved, setMoved] = useState(false), home = useRef(() => {});
  useEffect(() => {
    const el = ref.current; if (!el) return undefined;
    const bake = (d: number) => { user.current = { ...user.current, az: user.current.az + d }; };
    const off = tileGl().add(el, () => {
      const now = performance.now(), dt = Math.min(0.1, (now - last.current) / 1000); last.current = now;
      if (back.current) { user.current = reducedMotion() ? ORBIT0 : orbitBack(user.current, dt); if (user.current === ORBIT0) back.current = false; }
      return { ...look.current, ...poseNow(id), orbit: user.current, hold: held.current, bake };
    });
    const hand = dragOrbit(el, () => user.current, (u) => { back.current = false; held.current = true; user.current = { ...user.current, ...u }; setMoved(true); });
    home.current = () => { held.current = false; back.current = true; hand.clear(); setMoved(false); };
    const unpick = bindGoalPress(el, (x, y, w, h) => pickR.current?.({ ray: w && h ? tileGl().pick(el, x / w, y / h) : null }));
    return () => { off(); hand.dispose(); unpick(); };
  }, []);
  return <><canvas ref={ref} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'grab' }} data-u4-rear={pose && !bare ? (model ? 'model' : 'site') : 'dots'} data-u4-rear-moved={moved || undefined} aria-label={sideLabel(front)} />
    <button type="button" className="g dk tag simtag vbtn" style={{ pointerEvents: 'auto', cursor: 'pointer', fontFamily: 'inherit' }} data-u4-simtag data-u4-rear-back data-u4-side={front ? 'front' : 'back'} aria-pressed={front} aria-label={sideAria(front)}
      onClick={(e) => { sideAt.current = performance.now(); setFront((x) => !x); home.current(); e.currentTarget.blur(); }}>{SWAP_IC}{sideLabel(front)}</button></>;
}
/** 카메라 칸: 받은 영상(지금 · 마지막 그림)이 먼저. 영상이 없으면 서버 위치 · 지도판 3D 로 시뮬 시점, 그것도 없으면 신호 없음 + 까닭 */
/** demo = 데모 로봇(실기 꼴): 3D 대체 그림 표지를 「앞 카메라」 로. 실기 · 사용자 시뮬은 「시뮬 시점」 */
function Cam({ fs, big, can, b, demo = false, see = false, sim = false, robot = '' }: { fs: Feeds; big: boolean; can: boolean; b: Board; demo?: boolean; see?: boolean; sim?: boolean; robot?: string }) {
  const f = fs.rgb, l = b.loc;
  // 앞 카메라 박스 (detect-2216): 실기 큰 칸 · 받은 그림이 있을 때만 연다 (시뮬 · 데모 · 작은 칸은 열지 않음). 마지막 그림 위에는 그리지 않는다
  const boxes = useDetect(robot, big && !sim && !demo && hasPicture(f));
  // 실기 보기도 받은 그림 위 「앞 카메라」 표지(시뮬 · 데모 칸과 같게 · 팀장 11/30 17:24 2-2 · GUARD 208d5a68 6 · W95: 웹 조종 허용 전 · 정지 잠김에서 표지가 없었음)
  if (!can && see && !sim) { const held0 = !!driveFeedHeld(f); return !hasPicture(f) && driveFeedText(f, 'rgb') ? <NoFeed ch="rgb" why={FIELD_LATER} /> : <><DriveView f={f} ch="rgb" big={big} quiet />{!held0 && <DetectOverlay d={boxes} />}
    <span className={`g dk tag simtag${held0 ? ' held' : ''}`} data-u4-simtag data-u4-camtag data-u4-held={held0 ? '' : undefined}>앞 카메라</span></>; }   // 실기 보기 = 조종 관문 없이(s20). 받은 그림이 있으면 멈춰도 마지막 그림 · 경고(DriveView · Codex P2)
  // 멈춰 마지막 그림이면 배지 자체로 실시간이 아님을(Codex b5b87a70 P2). 경고 글은 큰 칸 위 가운데(u4.css) · 지도 작은 창에 가리지 않게
  const held = can && !!driveFeedHeld(f);
  if (can && (!driveFeedText(f, 'rgb') || held)) return <><DriveView f={f} ch="rgb" big={big} quiet />{!held && <DetectOverlay d={boxes} />}
    <span className={`g dk tag simtag${held ? ' held' : ''}`} data-u4-simtag data-u4-camtag data-u4-held={held ? '' : undefined}>앞 카메라</span></>;   // 멈춤은 그림 위 글 없이 흐림 + 보기 단추 옆 점(팀장 11/30 13:02 · 옛 판: 「앞 카메라 · 멈춤」)
  const why = !l || l.x == null || l.y == null ? '서버 위치 받기 전' : l.yaw == null ? '서버 방향 받기 전' : !b.v ? (l.map_version_id ? '지도판 받는 중' : '지도판 정하기 전')
    : !siteKey(b.v) ? null : '';   // null = 지도판에 3D 현장 없음 · 「카메라 신호 없음」 만(GUARD cc2e06e9 문구 · 까닭 설명 뺌)
  if (why === '') return <SimCam v={b.v!} pose={{ x: l!.x!, y: l!.y!, yaw: l!.yaw! }} sim={!demo} robot={robot} />;
  return can && !sim ? <><DriveView f={f} ch="rgb" big={big} quiet /><DetectOverlay d={boxes} /></> : <NoFeed ch="rgb" why={sim ? why ?? '' : VIEW_ONLY} />;   // 시뮬 · 데모: 보기만이어도 시뮬 시점을 못 그리는 실제 까닭(서버 위치 없음 등 · 팀장 23:41)
}

/** 가운데 3D(팀장 23:48): 로봇 정보를 보는 자리 · 늘 정면(현장 장면 없음 · 운행은 오른쪽 칸). 실제 관절값 · 자세 · 서버 applied 로 움직이고,
 *  충전 · 점검이면 시안 u5_1 바닥 표시(padMesh), 시뮬은 파란 로봇 · 파란 점(관제 타일과 같은 cyber 꼴) */
function Stage({ r, q, down, walk, pad, drive, hot, temps, tracks = [], at, atAt, view = 'front', tilt = null, odom = null }: { r: Robot; q: number[] | null; down: boolean; walk: boolean; pad: PadKind | null; drive: Go2Api['drive']; hot: Record<string, string>;
  /** 몸 자세 wxyz · 오돔(robot_info · W61 attOf) · 실기 · 데모 · 시뮬 같은 규칙 */ tilt?: number[] | null; odom?: Odom | null;
  /** 자세가 있을 때 카메라 자리(팀장 14:33): 기본 앞에서 · 고르면 뒤따라 */ view?: StageView;
  /** 지도 자세(D5 매치무브, state.location x · y · yaw) · 없으면 바닥 흐름 */ at?: MapPose | null; /** 그 자세의 updated_at(묵으면 걸음 멈춤) */ atAt?: string | null;
  /** 관절을 따라가는 경고 라벨(D4) · 넘은 관절마다 하나 · j = glb 마디 이름 · heat = 단계(밝은 판 색) */ tracks?: { j: string; text: string; color: string; heat?: HeatStage }[];
  /** 점검 탭: 관절 온도(JOINTS 순서) · 주면 마우스를 올린 관절의 이름 · 온도를 띄움(시안 u4_4) */ temps?: (number | null)[] | null }) {
  const cv = useRef<HTMLCanvasElement>(null), g = useRef<Go2Api | null>(null), sim = useSimLook()(r), [gen, setGen] = useState(0), [tip, setTip] = useState<{ j: string; x: number; y: number } | null>(null);
  const real = robotKind(r, useContext(Demo).has(r.id)) === 'real';   // 실기만 자세 거르기(W71) · 데모 · 시뮬 꼴은 그대로
  const [, setMoved] = useState(false);   // 끌기 · 휠 · 두 손가락으로 시점을 옮김(끈 시점은 그대로 · Front / Back 을 누르면 그 쪽 기본 시점으로)
  // WebGL 맥락을 잃으면(숨긴 탭 · 맥락 수 한도) 새 캔버스 · 새 렌더러로 다시(예전: 빈 판이 그대로 · 팀장 23:41 10-hidden)
  useEffect(() => {
    const el = cv.current; if (!el) return;
    let t = 0; const lost = (e: Event) => { e.preventDefault(); clearTimeout(t); t = window.setTimeout(() => setGen((n) => n + 1), STAGE_REVIVE_MS); };
    el.addEventListener('webglcontextlost', lost);
    return () => { el.removeEventListener('webglcontextlost', lost); clearTimeout(t); };
  }, [r.id, sim, gen]);
  useEffect(() => {
    if (typeof WebGLRenderingContext === 'undefined' || !cv.current) return;
    const a = mount(cv.current, { pin: true, orbit: true, glow: true, cyber: sim }); g.current = a; a.onMoved = setMoved; setMoved(false);
    if (a.fallback) cv.current.style.visibility = 'hidden';   // WebGL 을 못 만든 캔버스는 숨겨 시안 어두운 바탕 그대로
    return () => { a.dispose(); g.current = null; };
  }, [r.id, sim, gen]);
  useEffect(() => { if (g.current) { g.current.q = q; g.current.down = down; g.current.walk = walk; g.current.pad = pad; g.current.drive = drive; g.current.pose = at ?? null; g.current.poseAt = atAt ?? null; g.current.view = view; g.current.tilt = tilt; g.current.odom = odom; g.current.real = real; } });
  const pins = useRef(new Map<string, HTMLSpanElement>()), tk = tracks.map((x) => x.j).join();
  useEffect(() => { const a = g.current; if (!a) return; const js = tracks.map((x) => x.j); js.forEach((j) => { const el = pins.current.get(j); if (el) a.tags.set(j, el); }); return () => { js.forEach((j) => a.tags.delete(j)); }; }, [tk, r.id, sim, gen]);
  const key = JSON.stringify(hot);
  useEffect(() => { g.current?.setHot(hot); }, [key]);
  // 로봇 · 꼴(데모가 늦게 와 시뮬 → 실기 꼴)이 바뀌면 새 캔버스: 지난 렌더러가 forceContextLoss 한 캔버스에 다시 붙이면 맥락을 잃어 흰 판이 된다
  const move = (e: { clientX: number; clientY: number }) => {
    const el = cv.current; if (!temps || !el || !g.current) return setTip(null);
    const b = el.getBoundingClientRect(), k = el.clientWidth ? b.width / el.clientWidth : 1, x = (e.clientX - b.left) / k, y = (e.clientY - b.top) / k;   // 무대 배율(scale) 을 걷어 낸 캔버스 px
    const j = g.current.pick(x, y); setTip(j ? { j, x, y } : null);
  };
  const tv = tip && temps ? temps[JOINTS.indexOf(`${tip.j}_joint`)] : null;
  return <><canvas key={`${r.id}:${sim}:${gen}`} id="go2" ref={cv} data-robot-3d={r.id} onPointerMove={temps ? move : undefined} onPointerLeave={() => setTip(null)} />
    {tracks.map((t) => <span key={t.j} className="jpin" ref={(el) => { if (el) pins.current.set(t.j, el); else pins.current.delete(t.j); }} style={{ left: '150px', top: '300px' }} data-u4-pin={t.j}><svg className="jline" aria-hidden="true"><path d="M0 0 L26 -26" /></svg>
      <span className="g dk tag warntag" style={{ color: t.color }} data-u4-hot data-heat={t.heat}>{t.text}</span></span>)}
    {/* 「뒤 2 m」 따로 단추는 두지 않음(팀장 11/30 18:59 · W100): 오른쪽 위 Front / Back 한 단추가 시점을 바꾸며 끈 시점도 풂 */}
    {tip && <span className="g dk tag" style={{ left: `${tip.x + 14}px`, top: `${tip.y - 16}px`, pointerEvents: 'none', color: tv == null ? undefined : tempLevel(tv) === 'crit' ? '#ff4d4f' : tempLevel(tv) ? '#f2b705' : '#00c389' }} data-u4-jtip={tip.j}>{jointTip(tip.j, tv)}</span>}</>;
}
/** 「뒤 2 m」 단추는 rearback.tsx 한 곳(라이다 3D 와 같이 씀 · W73) */
export { RearBack };
/** 시안 u4_4 마우스 온도 꼬리표: 「앞 오른 종아리 48 °C」 · 값이 없으면 「온도 보고 없음」(지어내지 않음) */
export const jointTip = (j: string, c: number | null | undefined) => `${jointName(`${j}_joint`)} ${c == null ? '온도 받기 전' : `${Math.round(c)} °C`}`;

/** 손잡이 뜻(실패 49 · 마우스를 올리면): 왼쪽 = 앞뒤 · 옆걸음(키 W S ↑↓ · ← →) · 오른쪽 = 돌기(키 A D) */
export const STICK_TITLE: Record<'L' | 'R', string> = { L: '왼쪽 손잡이 · 위아래 = 앞뒤(W S ↑ ↓) · 좌우 = 옆걸음(← →)', R: '오른쪽 손잡이 · 좌우 = 돌기(A D)' };
/** 손잡이 하나(시안 .stick): 왼쪽 = 앞뒤 · 옆(시뮬 · 데모는 두 축 함께 · 실기는 큰 축 하나) · 오른쪽 = 돌기(가로만). 처음 잡은 손가락 하나만 */
/** 시뮬 손잡이 기울기 [전후, 옆, 돌기] → 방향 토큰(문턱 없음 · 0 이 아니면 그 방향). 속도 · 데드존은 serverdrive axesOf(teleop) 가 기울기로 정함 */
export const simTok = ([f, y, t]: [number, number, number]): Tok[] => [...(f > 0 ? ['up'] : f < 0 ? ['down'] : []), ...(y > 0 ? ['left'] : y < 0 ? ['right'] : []), ...(t > 0 ? ['rotl'] : t < 0 ? ['rotr'] : [])] as Tok[];   // 대각선(앞 + 옆)은 둘 다(팀장 12/02 15:20)
export function Stick({ side, put, show, sim }: { side: 'L' | 'R'; put: (p: number, el: HTMLElement, t: Tok[], an?: [number, number, number]) => void;
  /** 시뮬 · 데모: 방향 토큰 문턱(0.3) 없이 기울기 그대로 → 문턱은 teleop 데드존 하나(serverdrive axesOf). 실기는 표라 stickTok 문턱 */ sim?: boolean;
  /** 키로 누른 막대 자리(-1..1 · 화면 x 오른쪽 + · y 아래 +) · 손가락으로 끄는 동안은 끈 자리가 이김 (팀장 23:08 키보드를 누르면 화면 손잡이도 움직임) */ show?: [number, number] }) {
  const own = useRef<number | null>(null), [xy, setXy] = useState([0, 0]), box = useRef<HTMLDivElement>(null);
  const km = (box.current?.clientWidth ?? 0) * 0.3, shown = xy[0] || xy[1] || !show ? xy : [show[0] * km, show[1] * km];
  const move = (e: PEv<HTMLDivElement>) => {
    // 화면 맞춤(PC 틀이 1920x1080 무대를 창에 맞춰 scale)에서도 맞게: 포인터 · 판 상자 모두 무대 px(stage.ts) = 손잡이 css px
    const el = e.currentTarget, b = stageRect(el), m = b.width * 0.3 || 1;
    let x = (sx(e) - b.left - b.width / 2) / m, y = (sy(e) - b.top - b.height / 2) / m; const n = Math.hypot(x, y); if (n > 1) { x /= n; y /= n; }
    // 시뮬 · 데모 왼쪽 손잡이는 앞뒤 · 옆 두 축을 함께(대각선 · 팀장 12/02 15:20 「학습한 대각선이 되어야」 · 키 ↑+← 와 같은 뜻). 실기는 고정 표라 큰 축 하나
    const both = side === 'L';   // 실기도 두 축(팀장 12/05 19:46 · 명령표 대각선)
    // 손잡이 그림도 보내는 축 위에(왼쪽은 시뮬 두 축 · 실기 큰 축, 오른쪽은 가로)
    if (both) setXy([x * m, y * m]);
    else setXy([x * m, 0]);
    // 기울기(시뮬은 teleop 비례 · 실기는 표라 안 씀) [전후, 옆, 돌기]
    const an: [number, number, number] = side === 'R' ? [0, 0, -x] : [-y, -x, 0];
    put(e.pointerId, el, sim ? simTok(an) : stickTok(side, x, y), an);
  };
  const end = (e: PEv<HTMLDivElement>) => { if (e.pointerId !== own.current) return; own.current = null; setXy([0, 0]); put(e.pointerId, e.currentTarget, []); };
  return <div ref={box} className={`stick${shown[0] || shown[1] ? ' on' : ''}`} style={side === 'L' ? { left: '26px' } : { right: '26px' }} title={STICK_TITLE[side]} data-u4-stick={side} data-u4-stick-key={show && (show[0] || show[1]) ? show.map((v) => v.toFixed(3)).join(',') : undefined}
    onPointerDown={(e) => { if (own.current !== null) return; own.current = e.pointerId; e.currentTarget.setPointerCapture?.(e.pointerId); move(e); }}
    onPointerMove={(e) => { if (e.pointerId === own.current) move(e); }} onPointerUp={end} onPointerCancel={end}>
    <i style={{ transform: `translate(${shown[0]}px,${shown[1]}px)` }} /></div>;
}

type Tab = 'drive' | 'check' | 'settings';
/** 다음에 그려질 로봇 화면이 처음 열 탭(한 번 읽고 비움). 시뮬 상한 「내 시뮬 로봇 정리」 = 내 시뮬 로봇의 로봇 설정(로봇 삭제 · 확인 한 번 · 시뮬 몸도 내려감).
 *  옛 #/sim 화면으로 보내지 않는다(BUTTON-SWEEP-1547 F6 · 승인 시안 u4_5 로봇 설정 자리) */
let firstTab: Tab | null = null;
export const takeFirstTab = (): Tab => { const t = firstTab ?? 'drive'; firstTab = null; return t; };
/** 정리할 내 시뮬 로봇(데모 아님 · 내 담당만): 시뮬 자리를 쥔 것(연결됨)을 먼저 · 없으면 null */
export const tidyTarget = (robots: readonly Robot[], me: string): Robot | null => {
  // 내 담당 시뮬만(Codex VERIFY-SWEEP-F3F6 · 총괄이 다른 담당 시뮬을 보관하던 일). 자리를 쥔(연결된) 것 먼저 · 없으면 null = 정리 단추 회색 잠금
  const sims = robots.filter((x) => x.sim && x.demo !== true && x.owner === me);
  return sims.find((x) => x.online) ?? sims[0] ?? null;
};
type View = 'map' | 'rgb' | 'lidar' | 'depth';
/** 보기 고르개 차례 = 숫자 키(W114 팀장 23:03 「1 카메라 · 2 라이다 · 3 깊이 · 4 지도」 · 옛 D10 「2 지도」 를 대신함) */
/** D11 조종권 단추 글(서버 lease_actions → 글). none 은 단추 없음 */
const LEASE_LABEL: Partial<Record<LeaseAction, string>> = { request: '조종권 요청', cancel: '요청 취소', recall: '조종권 회수' };   // 돌려주기 = 조종 끝내기(letGo)
/** 지도는 맨 끝(팀장 23:03 「지도를 맨 끝으로 해. 그럼 어디서나 1,2,3 으로 할 수 있잖아」 · W114). 이 결정이 옛 차례(카메라 · 지도 · 라이다 · 깊이 · DESIGN-RULES 기준선 그림 포함)보다 이김 */
export const VIEWS: [View, string][] = [['rgb', '카메라'], ['lidar', '라이다'], ['depth', '깊이'], ['map', '지도']];
/** 숫자 줄 물리 키(e.code) → 작은 칸 보기 · 번호 고정(임무 전에는 4 지도 단추가 회색 잠금이라 4 = 아무것도 안 함).
 *  팀장 12/03 06:44: 큰 칸은 늘 카메라 · 1~4 는 작은 칸(오른쪽 위)만 바꾼다(1 = 카메라를 큰 칸으로). 작은 칸을 누르면 그 보기와 큰 칸이 맞바뀜 */
export const VIEW_KEY: Record<string, View> = { Digit1: 'rgb', Digit2: 'lidar', Digit3: 'depth', Digit4: 'map' };
/** 단축키 글(팀장 05:24 D10): [키, 뜻]. 키 글자는 빈칸으로 나눠 한 칸씩 kbd, 「1~4」 는 1 ~ 4, 화살표 넷은 한 글자씩. 확대 조종도 같은 틀 */
/** 로봇 탭 · 조종 전체 화면 같은 글(팀장 글 「방향키 이동 · A D 돌기 · Space 정지 · 1~4 화면 · Shift 1~4 모드」 · GUARD 208d5a68 5 · W95). 방향키는 낱말 한 칸이라 한 줄에 듦 */
// 장부 C10(팀장 12/05 19:46 「W · S 넣어 두기」 · 11/30 01:06 뺐던 것을 되살림): 이동 칸 맨 앞에 W S(따로 「앞뒤」 칸을 두면 조종권 회수 단추가 있을 때 두 줄로 넘침).
//  키는 serverdrive KEY 그대로(W = ↑ 앞 · S = ↓ 뒤)
export const KEY_HINT: [string, string][] = [['W S 위 아래 좌 우', '이동'],   // 팀장 11/29 05:24 L2374 「위,아래,좌,우 이동 AD 돌기 …」 그대로(FIX-LIST 다듬기 11 · R41 · 「방향키」 로 줄였던 것)
  ['A D', '돌기'], ['Space', '정지'], ['1~4', '작은 칸'], ['Shift 1~4', '모드']];
export const KEY_HINT_ZOOM: [string, string][] = KEY_HINT;
/** 임무 전(지도 보기 없음 · W48): 단추 넷은 늘 그 자리 · 4 지도는 회색 잠금이라 키 줄도 같은 「1~4」(W114 · 팀장 23:05 「그냥 단추도 다 똑같이 해 놔. gray 로 잠그면 되잖아」) */
export const KEY_HINT_NOMAP: [string, string][] = KEY_HINT;
export const KEY_HINT_ZOOM_NOMAP: [string, string][] = KEY_HINT_NOMAP;
/** 키 안내 보이는 시간(팀장 01:06 「계속 떠 있어야 하겠어? 3 초 있다 없어지게」). W S 는 12/05 19:46 안내에 다시 넣음(장부 C10) */
export const KEY_SHOW_MS = 3000;
/** 큰 보기 키 안내가 한 줄로 줄 때 보간 시간 · 줄어든 한 줄(웹 조종이 되는 로봇: 지금 상태 짧게 · 팀장 12:50) */
export const KEYS_MORPH_MS = ISLAND_MORPH_MS, KEYS_MINE = '조종 중', KEYS_READY = '조종 시작 전';   // 팀장 21:32(W109): 조종 중이면 「조종 중」 만(옛 「조종 중 · ? 키 안내」 는 틀린 글)
/** R10 · R35(12/03): 큰 보기에서 조종권이 있고 키 안내가 접히면 「조종 중」 글은 머리줄 칩과 같은 말이라 숨김(W181) · 대신 키보드 아이콘 알약 하나를 남겨 다시 펼칠 자리(글 없음 · 화면 밖 이름) */
export const KEYS_REOPEN = '키 안내 펼치기';
const KEYS_IC = <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }} aria-hidden="true"><rect width="20" height="16" x="2" y="4" rx="2" /><path d="M6 8h.01" /><path d="M10 8h.01" /><path d="M14 8h.01" /><path d="M18 8h.01" /><path d="M8 12h.01" /><path d="M12 12h.01" /><path d="M16 12h.01" /><path d="M7 16h10" /></svg>;   // 팀장 21:32(W109): 조종 중이면 「조종 중」 만(옛 「조종 중 · ? 키 안내」 는 틀린 글)
/** 섬 잠깐 펼쳐 보이기(W109 · 팀장 21:32): 조종권 없이 이동 · 동작 입력을 쓰면 섬이 커지며 이 글, ISLAND_PEEK_MS 뒤 원래 꼴로(크기 보간 · 컷 없음) */
export const ISLAND_PEEK_MS = 2200;
export { PEEK_START, PEEK_TAKE };   // 글은 rt.ts 한 곳(폰 목표점 길게 누름도 같은 글 · W119)   // GUARD d7ad3456: 아무도 안 쥔 로봇은 「회수」 가 아니라 지금 할 일
/** 지나가는 알림이 섬에 머무는 시간(옛 조이스틱 칸 위 글 2.6 초 그대로) */
export const SAY_MS = 2600;
/** 로봇 탭 알림 섬 위 끝: 3D 칸 왼쪽 위 줄 칸(실시간 정보 표) 아래(승인 그림 s7_alert_plan_tab) */
export const ISLE_TOP = 182;
/** 섬 한 줄 글(W118 round 2b · 팀장 01:06 「짧은 말 · 한 상태 한 줄 · 같은 뜻 두 번 없음」): 로봇 끊김 · 서버 끊김 */
export const ALIGN_WEAK_LINE = '로봇 주변이 지도와 어긋남';   // 할 일(다시 맞추기)은 아래 단추 한 곳
/** 로봇 끊김 섬 한 줄(mai 01:35 · 같은 조종권으로 다시 붙으면 잠그지 않음 · 손을 한 번 떼면 이어 조종 · 「조종 시작을 누르세요」 없음) */
export const ROBOT_OFF_LINE = '로봇 연결 끊김 · 다시 연결 중';
/** 내가 조종 중인 로봇이 끊김(팀장 12/05): 누른 채면 다시 붙을 때 바로 이어 감 · 같은 한 줄 자리(W127) */
export const ROBOT_GAP_LINE = '로봇 연결 끊김 · 다시 붙으면 이어 감';
export const ROBOT_OFF = '로봇 연결 끊김';
export { SERVER_DENIED, SERVER_OFF };   // 서버 끊김 한 줄은 다른 탭 작은 섬(App)도 같은 글(proto/u11 · W126)
/** 위 한 줄(u11 driveLine)을 섬 한 줄 글로: 리모컨은 조종권 알약 「리모컨 조종 중」 이 말하므로 없음 */
export const lineShort = (f: { at: string; title: string; sub: string } | null, denied?: string) => !f || f.at === 'remote' ? ''
  : f.at === 'link' ? (f.sub === '서버가 연결을 받지 않습니다' ? serverDenied(denied) : SERVER_OFF)
  : f.at === 'ask' ? `조종권 요청 · ${f.sub.replace('답을 기다리는 중 · ', '답 기다림 ').replace('요청을 취소하는 중입니다', '취소 중')}`
  : f.title.replace(/^조종권을 (.+) 님에게 넘겼습니다$/, '$1 님에게 조종권 넘김');
/** 조종권 알약 글(내 조종 · 로봇 탭. 큰 보기는 키 안내 섬 「조종 중」) */
export const LEASE_MINE = '내가 조종 중';
/** 내 조종권 · 입력 없음(서버 lease.driving 아님 · 팀장 01:4x 조종 중 = 입력 2 초 안 · Codex UI3 2) */
export const LEASE_HELD = '내 조종권';
/** 아무도 조종권을 쥐지 않은 로봇의 섬 한 줄(남이 쥐면 「총괄 조종 중」 · 회수 글과 같은 자리 · 팀장 12/02 14:30 A1) */
export const START_NEXT = '조종하려면 조종 시작을 누르세요';
/** 섬 지나가는 알림 한 장 + 옛 자리 표지(why = 옛 조이스틱 칸 위 글 data-u4-why · voice = 말하기 답) */
export type IsleFlash = IslandNote & { mark?: 'why' | 'voice' | 'peek' };
/** 섬 지나가는 안내 우선순위(Codex VERIFY-SWEEP-F3F6 2 · 3 차): 경고 · 정지 > 모드 결과 > 동작 결과 · 그 밖 안내 > 접수 안내.
 *  모드 「바꾸는 중」 대기 줄은 여기 들지 않는다(로봇 탭 섬의 따로 된 상태 줄 · data-u4-gait-wait · 3 차) */
export const NOTE_RANK = { accept: 0, result: 1, mode: 2, alert: 3 } as const;
/** 낮은 안내는 아직 보일 시간이 남은 높은 안내를 덮지 않고 차례(단계마다 마지막 하나)를 기다린다.
 *  동작 결과가 오면 기다리던 접수 안내는 버린다(이미 결과가 나온 동작의 접수를 다시 내지 않음). 경고 · 정지는 늘 바로 */
export const holdNotes = <N extends { tone: IslandTone }>(show: (n: N, ms: number) => void, now: () => number = Date.now) => {
  let cur = { rank: -1, until: 0 }, t = 0;
  const held = new Map<number, { n: N; ms: number }>();
  const put = (n: N, ms: number, rank: number) => { if (rank === NOTE_RANK.result) held.delete(NOTE_RANK.accept); show(n, ms); cur = { rank, until: now() + ms }; plan(); };
  const blocked = (rank: number) => rank < cur.rank && now() < cur.until;
  const flush = () => {
    const top = Math.max(-1, ...held.keys()); if (top < 0) return;
    if (blocked(top)) { plan(); return; }
    const h = held.get(top)!; held.delete(top); put(h.n, h.ms, top);
  };
  function plan() { clearTimeout(t); if (held.size) t = window.setTimeout(flush, Math.max(0, cur.until - now())); }
  return {
    note: (n: N, ms: number, rank: number = NOTE_RANK.result) => {
      const r = n.tone === 'warn' || n.tone === 'stop' ? NOTE_RANK.alert : rank;
      if (r < NOTE_RANK.alert && blocked(r)) { if (r === NOTE_RANK.result) held.delete(NOTE_RANK.accept); held.set(r, { n, ms }); plan(); return; }
      put(n, ms, r);
    },
    stop: () => clearTimeout(t),
  };
};
export { ISLE_IC, isleTop } from '../../proto/toasts';   // 섬 아이콘 · 단계 고르기는 알림 한 자리(proto/toasts)로 옮김(W126 · 다른 탭 작은 섬과 같은 줄 부품)
/** 섬 글: 첫 「 · 」 앞 = 제목(굵게), 뒤 = 설명(작게). 나눈 자리 글은 숨김(.isep)이라 글 전체는 원문 그대로(시험).
 *  영어판: 나누기 전에 글 전체를 사전으로 옮겨 그 결과를 나눔(나눈 조각이 사전에 없어 한글이 남지 않게 · NoteText 와 같은 길) */
/** 목표점 섬 꼴 열쇠: 단계(tone)만. 「목표점 2/3」 → 「1/2」 처럼 번호가 바뀌어도 같은 꼴 */
export const goalTone = (g: { tone: string }) => `goal:${g.tone}`;
export function IsleText({ t, more, one, sent }: { t: string; more?: ReactNode; /** 한 줄 그대로(목표점 「목표점 2/3 · 남은 X.X m」 · mai 01:13) */ one?: boolean;
  /** 첫 문장 = 제목(한 줄) · 뒷 문장 = 설명(두 줄까지). 팀장 15:29 그림 209: 「정지 잠금 중입니다. 속도를 … 현장 폰에서 정…」 이 제목 한 줄에 다 들어가 잘림 */ sent?: boolean }) {
  const l = useLang(), e = l === 'en' ? en(t) : null, x = e ?? t;
  const cut = sent && !more ? x.search(/(?<=[.?!]) \S/) : -1;
  if (cut > 0) return <><b className="ihead" translate={e ? 'no' : undefined}>{x.slice(0, cut)}</b><small className="isub" translate={e ? 'no' : undefined}>{x.slice(cut)}</small></>;   // 설명 앞 빈칸 하나 = textContent 는 옛 한 문장 그대로
  const i = one ? -1 : x.indexOf(' · '), head = i < 0 ? x : x.slice(0, i), rest0 = i < 0 ? '' : x.slice(i + 3), rest = sameNote(rest0, head) ? '' : rest0;   // 설명이 제목과 같으면 한 줄(W118)
  return <><b className="ihead" translate={e ? 'no' : undefined}>{head}</b>{(rest || more) && <><span className="isep"> · </span><small className="isub">{rest && <span translate={e ? 'no' : undefined}>{rest}</span>}{rest && more && ' · '}{more}</small></>}</>;
}
/** 섬에 글(또는 섬 알림 한 장)을 잠깐 펼쳐 보이는 장치. flash(값, ms) = 펼침 · 다시 부르면 값을 바꾸고 시계만 늘림. 꼴 바뀜 보간은 islandMorph.
 *  키 안내 칸(data-u4-keys)의 「조종하려면 조종권 회수」(W109) · 알림 섬(data-u4-alert)의 지나가는 알림(W111 · pushIsland)이 같이 씀 */
export function useIslandPeek<T = string>(): [T | '', (x: T, ms?: number) => void] {
  const [peek, setPeek] = useState<T | ''>(''), t = useRef(0);
  const flash = useCallback((x: T, ms = ISLAND_PEEK_MS) => { if (!x) return; setPeek(x); clearTimeout(t.current); t.current = window.setTimeout(() => setPeek(''), ms); }, []);
  useEffect(() => () => clearTimeout(t.current), []);
  return [peek, flash];
}
export { islandMorph, reducedMotion } from './island';   // 섬 꼴 바뀜 보간 · 움직임 줄이기는 island.tsx(팀장 12/03 04:35 섬 한 틀)
/** 키 안내 보이기: 조종 시작(mine 이 켜질 때) · 큰 보기에 들어갈 때 KEY_SHOW_MS 보이고 숨김. 돌려준 show 는 마우스 올림 · ? 키(입력 칸 밖)에 다시 */
/** 조종권이 이보다 짧게 꺼졌다 켜지면(받기 중 holder 없는 프레임 · 다시 마운트) 새 조종 시작으로 보지 않음 → 키 안내를 다시 켜지 않음(mai 11/30 01:38 「3 초 숨김 안 먹음」) */
export const KEY_REARM_MS = KEY_SHOW_MS;
/** 셋째 = 마우스 올림(true) · 내림(false): 올린 동안은 펼친 채(3 초 시계가 마우스 아래에서 접어 다시 펼치는 되풀이 · 팀장 11/30 17:24 그림 58 「호버하면 뒤틀림」 · W95), 내리면 3 초 뒤 접음 */
export function useKeyShow(mine: boolean, zoom: boolean): [boolean, () => void, (over: boolean) => void] {
  const [on, setOn] = useState(false), t = useRef(0), was = useRef({ mine, zoom }), off = useRef(-Infinity), over = useRef(false);
  const show = useCallback(() => { setOn(true); clearTimeout(t.current); if (!over.current) t.current = window.setTimeout(() => setOn(false), KEY_SHOW_MS); }, []);
  const hover = useCallback((x: boolean) => { over.current = x; show(); }, [show]);
  const [pz, setPz] = useState(zoom);
  if (pz !== zoom) { setPz(zoom); if (zoom && !on && !reducedMotion()) setOn(true); }   // 큰 보기 첫 그림부터 다 보임(한 줄 꼴이 한 번 번쩍이고 펼쳐지지 않게) · 3 초 시계는 아래 효과
  useEffect(() => {
    const p = was.current, now = performance.now(); was.current = { mine, zoom };
    if (p.zoom && !zoom) over.current = false;
    if (!mine && p.mine) off.current = now;
    if ((mine && !p.mine && now - off.current >= KEY_REARM_MS) || (zoom && !p.zoom && !reducedMotion())) show();   // 움직임 줄이기: 큰 보기는 바로 좁은 꼴(팀장 12:50)
  }, [mine, zoom, show]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key !== '?' || e.repeat || (e.target as HTMLElement | null)?.closest?.('input,textarea,select,[contenteditable="true"]')) return; show(); };
    addEventListener('keydown', k); return () => { removeEventListener('keydown', k); clearTimeout(t.current); };
  }, [show]);
  return [on, show, hover];
}
export const hintText = (h: [string, string][]) => h.map(([k, t]) => `${k} ${t}`).join(' · ');
const ARROW_NAME: Record<string, string> = { '↑': '위', '↓': '아래', '←': '왼쪽', '→': '오른쪽' };
const kbds = (k: string) => k.split(' ').flatMap((w, i) => {
  const one = w === '↑↓←→' ? [...w].map((c) => <kbd key={`${i}${c}`} aria-label={ARROW_NAME[c]}>{c}</kbd>) : /^\d~\d$/.test(w) ? [<kbd key={`${i}a`}>{w[0]}</kbd>, '~', <kbd key={`${i}b`}>{w[2]}</kbd>] : [<kbd key={i}>{w}</kbd>];
  return one;
});
/** 짧은 글 뒤 긴 뜻(마우스를 올리면) · 「돌며 앞」 조합은 글에서 빠져 여기로 */
const HINT_TITLE: Record<string, string> = { 이동: 'W ↑ 앞 · S ↓ 뒤 · ← → 옆걸음 · 앞과 A 또는 D 를 같이 누르면 앞으로 가며 돕니다', 돌기: '제자리 돌기', 회전: '제자리 돌기', 정지: '정지',
  '작은 칸': '작은 칸 바꾸기 · 1 카메라 · 2 라이다 · 3 깊이 · 4 지도 · 작은 칸을 누르면 큰 칸과 맞바꿈', 모드: 'Shift + 1 ~ 4 걷기 모드', 카메라: '카메라 보기', 라이다: '라이다 보기', 깊이: '깊이 보기' };   // 확대 키 줄(KEY_HINT_ZOOM) 칸 제목 · 영어는 사전
/** 영어판 한 칸 표지: 「지도」 는 사전에서 탭 이름(Maps)이라, 단축키 칸에서는 한 칸 뜻 Map 으로(lead 06:12) */
const ONE_EN: Record<string, string> = { 지도: 'Map' };
/** 한 칸 표지 · 보기 단추 글(단축키 칸 · 보기 고르개 · 작은 칸 이름): 영어판에서 「지도」 = Map */
/** 동작 단추 글(상태 낱말과 같은 한국어 · 영어는 EN_ACTION) */
/** 정지 자리 힘 빼기 단추 글(W133 · mai 03:14): 한국어 = 「힘 빼기」 하나(폰 W128 과 같음) · 영어판은 Damping 그대로 */
const DampFace = () => (useLang() === 'en' ? <>Damping<small>엎드려 힘 빼기</small></> : <>힘 빼기</>);
export const ActLabel = ({ t }: { t: string }) => (useLang() === 'en' && EN_ACTION[t] ? <span translate="no">{EN_ACTION[t]}</span> : <>{t}</>);
export const One = ({ t }: { t: string }) => (useLang() === 'en' && ONE_EN[t] ? <span translate="no">{ONE_EN[t]}</span> : <>{t}</>);
/** 키 줄(#18 · 조정 22:07): 넘쳐 두 줄로 접히면 줄 첫 칸에 data-line-start → 그 칸 앞 구분점 「·」 을 숨김(같은 줄 사이에만 점) */
export function KeyLine({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const mark = () => { let top = NaN; for (const s of el.children) { const t = (s as HTMLElement).offsetTop; s.toggleAttribute('data-line-start', t !== top); top = t; } };
    mark();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(mark) : null; ro?.observe(el);
    return () => ro?.disconnect();
  });
  return <div className="khint" ref={ref}>{children}</div>;
}
export const Hint = ({ h }: { h: [string, string][] }) => <>{h.map(([k, t]) => <span key={k + t} title={HINT_TITLE[`${k} ${t}`] ?? HINT_TITLE[t] ?? `${t} 보기`}>{kbds(k)}<One t={t} /></span>)}</>;

/** 이 화면이 쓰는 조종 조각. 조종할 수 있는 로봇(keepDrive = 지금 canDrive 이면 기록도 남김)만 useServerDrive 를 붙인다(키 · 조종권은 한 화면에 하나 · 옛 세 칸 화면과 같은 규칙) */
/** STOP 직후 섬 한 줄(W128): 정지 확인 중 → 확인되면 잠금 줄. 로봇이 아직 잠금을 알리지 않음은 짧은 한 줄(drive NOT_LATCHED 와 같은 글) */
/** 배터리 칸 덧말(W186 · 관제 ATTN 과 같은 말) */
const BAT_WORD = { bad: '배터리 매우 낮음', warn: '배터리 낮음' } as const;
export const STOP_CONFIRMING = '정지 확인 중', STOP_NOT_LATCHED = '정지 요청됨 · 로봇이 아직 잠금을 알리지 않았습니다.';
/** 접수 뒤 이만큼 지나도 새 상태가 잠기지 않으면 「아직 잠금을 알리지 않음」(바로 뒤 한 틀 늦은 상태로 깜빡이지 않게) */
export const STOP_LATCH_WAIT_MS = 1000;
export function stopIsle(row: ReturnType<typeof stopLine>, l: Pick<Live, 'stop' | 'state' | 'stateAt'>, lockBelow: boolean, now: number): ReturnType<typeof stopLine> {
  const p = l.stop;
  if (!row || !p) return row;
  if (row.tone === 'ok') return lockBelow ? null : row;   // 확인 = 아래 잠금 줄 하나
  if (row.tone !== 'warn') return row;   // 실패 · 접수 모름 · 관문 · 닿지 않음
  if (p.phase === 'sending') return { tone: 'warn', text: STOP_CONFIRMING };
  if (!row.text.startsWith('정지 요청 접수')) return row;   // 미확인(서버 보고 없음) 그대로
  const st = l.state;
  return st && l.stateAt > p.at && st.connection === 'ONLINE' && st.latched === false && now - p.at > STOP_LATCH_WAIT_MS ? { tone: 'warn', text: STOP_NOT_LATCHED } : { tone: 'warn', text: STOP_CONFIRMING };
}
type D = Pick<ReturnType<typeof useServerDrive>, 'l' | 's' | 'mine' | 'off' | 'why' | 'ready' | 'voiceGate' | 'zero' | 'stick' | 'stopPress' | 'unlockAsk' | 'unlockState' | 'refused' | 'notes' | 'stopLine' | 'gait' | 'take' | 'takeWhy'> & Partial<Pick<ReturnType<typeof useServerDrive>, 'gaitAsk' | 'on' | 'sim' | 'measure'>>;
/** 로봇 탭 STOP 뒤 입력 0 안내: 정지 확인 줄은 로봇 그림 왼쪽 위(SD_NOTE.stop 의 «STOP 옆» 은 서버 조종 판 자리 · lead 09:14 Q2) */
/** 본체 끊김(팀장 12/03 16:11): 에이전트가 알린 Go2 본체 상태 나이(서버 body_age_s)가 이 초를 넘으면 연결 칩이 본체 끊김을 보인다.
 *  에이전트 화면 값 수명(2 초)과 같음. 옛 에이전트 · 본체 상태를 한 번도 못 받음(null)은 지금 칩 그대로 */
export const BODY_STALE_S = 2;
export const BODY_LOST = '본체 끊김';
const BODY_LOST_STYLE: CSSProperties = { color: '#f2b705' };
export const bodyLostAge = (s: { body_age_s?: number | null } | null | undefined) => {
  const a = s?.body_age_s;
  return a != null && Number.isFinite(a) && a > BODY_STALE_S ? a : null;
};
/** 「본체 상태 없음 N 초」 · 2 분부터는 분 · 1 시간부터는 시간(칸이 넘치지 않게) */
export const bodyLostLine = (a: number) => `본체 상태 없음 ${a < 120 ? `${Math.floor(a)} 초` : a < 3600 ? `${Math.floor(a / 60)} 분` : `${Math.floor(a / 3600)} 시간`}`;
const COL_TAG: CSSProperties = { position: 'static', whiteSpace: 'normal', fontSize: '14px', fontWeight: '800', lineHeight: 1.35 };
const NO_FIXED: [number, number][][] = [];
export const FIXED_TITLE = '시뮬에만 있는 고정물';
export const BLOCKED_FIXED = '지도 점선 칸 · 시뮬에만 있는 고정물';
/** 몸(지도 m)에서 maxM 안의 가장 가까운 상자 번호(상자 변까지 거리) · 없으면 -1 */
/** 막힌 자리 상자 최소 한 변(px · 로봇 점 바깥 고리 지름 36 px 보다 크게) */
export const BLOCKED_MIN_PX = 44;
/** 그림 px 상자를 가운데는 그대로 두고 한 변이 min 보다 작으면 min 으로 넓힌 네 귀 */
export function seenBox(q: readonly (readonly [number, number])[], min: number): [number, number][] {
  const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hw = Math.max(x1 - x0, min) / 2, hh = Math.max(y1 - y0, min) / 2;
  return [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]];
}
export function nearBox(boxes: [number, number][][], at: { x?: number | null; y?: number | null } | null | undefined, maxM: number) {
  if (!at || typeof at.x !== 'number' || typeof at.y !== 'number') return -1;
  let best = -1, bd = maxM;
  boxes.forEach((q, i) => {
    const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    const dx = Math.max(Math.min(...xs) - at.x!, 0, at.x! - Math.max(...xs)), dy = Math.max(Math.min(...ys) - at.y!, 0, at.y! - Math.max(...ys)), d = Math.hypot(dx, dy);
    if (d <= bd) { bd = d; best = i; }
  });
  return best;
}
export const LENT_BLOCKED = '서버가 이 로봇의 실기 조종을 아직 허용하지 않았습니다 · 입력이 로봇에 가지 않을 수 있습니다';
/** 허가로 조종권을 받은 사람에게 보이는 기체 관문 까닭(서버 server_drive_blocked 그대로 · 목록이 없으면 일반 한 줄) */
const lentBlocked = (r: Robot) => {
  const b = shownDriveBlocked(r.serverDrive, r.serverDriveBlocked)?.filter((x) => DRIVE_BLOCKED[x]);
  return b?.length ? b.map((x) => driveBlockedText(x, r)).join(' · ') : r.serverDrive ? '' : LENT_BLOCKED;
};
/** 보기(고른 칸 · 받는 영상)는 Robot1 이 쥔다: 조종권이 바뀌어 Driven ↔ Viewed 가 바뀌어도 고른 칸 · 소켓이 그대로(Codex D11 P2) */
type DriveOpen = 'take' | 'recall' | null;
type Look = { view: View; setView: (v: View) => void; pick: View | null; setPick: (v: View | null) => void; fs: Feeds; zoom: boolean; setZoom: (on: boolean) => void;
  go: DriveOpen; setGo: (how: DriveOpen) => void; recall: () => void };
function Driven({ c, r, lent = false, o }: { c: Ctx; r: Robot; lent?: boolean; o: Look }) {
  const d = useServerDrive(c, r, undefined, lent, '', true),   // STOP 뒤 입력 0 안내 글 없음(W128 · 섬 정지 줄 하나가 말함)
    z = useRef(d.zero); z.current = d.zero;
  useEffect(() => () => z.current(), []);   // 조각이 떨어지면(조종권 끝 · 다른 로봇) 누르던 입력 0
  return <Body c={c} r={r} d={d} can o={o} />;
}
/** 보기만 하는 화면의 STOP = rt.stop(정지 요청)만 · 입력 0 명령(cmd)은 보내지 않음 → 답 전 글도 요청만(조정 16:24). 그 뒤 단계는 stopLine 그대로 */
export const VIEW_STOP_SENDING = '정지 요청을 보내는 중입니다.';
const viewStopLine = (l: Parameters<typeof stopLine>[0]) => (l.stop?.phase === 'sending' ? { tone: 'warn' as const, text: VIEW_STOP_SENDING } : stopLine(l));
function Viewed({ c, r, o, see }: { c: Ctx; r: Robot; o: Look; see: boolean }) {
  const l = useLive(r.id), stopPress = useStopPress(() => rt.stop(r.id));
  return <Body c={c} r={r} d={{ l, s: l.state, mine: false, off: true, why: '', ready: false, voiceGate: () => ({ ready: false, gen: 0 }), zero: () => {}, stick: () => {}, stopPress, unlockAsk: () => {}, unlockState: null, refused: '', notes: <></>, stopLine: viewStopLine(l), take: () => {}, takeWhy: '', gait: { busy: false, row: false, press: () => {}, scan: false, cur: l.state?.gait?.gait ?? null, avail: l.state?.gait?.available ?? null, msg: '' } }} can={false} see={see} o={o} />;   // 실기 보기는 조종 관문 없이(s20)
}
function Robot1({ c, r }: { c: Ctx; r: Robot }) {
  // D11 A: 담당 아닌 사람도 서버가 내 lease_id 를 주거나 내 요청이 진행 중이면 조종 조각을 붙인다(server_drive_allowed 는 기체 관문이라 보지 않음 · lead 07:32).
  // 조종권이 끝나면(돌려줌 · 회수 · 시간 끝) 신호가 꺼져 조각이 떨어진다(떨어질 때 입력 0 · Driven)
  useLive(r.id);
  const others = !c.phone && r.owner !== c.user.id;   // 빌린 운영자 · 회수하는 총괄(담당자는 옛 관문 keepDrive 그대로)
  // 남의 로봇: 조종권을 지킬지는 이 로봇 화면이 열려 있는지로(조각은 회수로 떨어져도 화면에 남아 있으면 돌려받은 lease 를 지킴 · Codex P2 b316d98a).
  // 총괄도: 회수로 받은 lease 가 오는 순간 watch 가 없으면 rt 가 hidden 을 보내 서버가 바로 놓는다(실서버 W2 cand-real 09:01)
  useEffect(() => (others ? rt.watch(r.id) : undefined), [r.id, others]);
  // W186: 이미 정지 잠금인 로봇은 다른 로봇을 골라 이 화면을 떠나도 「세움 · 화면 벗어남」 을 다시 알리지 않음(이미 멈춰 잠김 · 섬 · 지도 · 기록 · 설정 머리줄로 따라오던 줄).
  //  조종권 반납(rt leave)은 이 정리 뒤 같은 커밋 안에서 돌아 띠 목록에 넣으므로, 그다음 마이크로태스크에서 그 로봇 줄만 뺌(그리기 전)
  useEffect(() => { const id = r.id; return () => { if (rt.get(id).state?.latched === true) queueMicrotask(() => { if (rt.get(id).state?.latched === true) rt.dismissLeft(id); }); }; }, [r.id]);
  const own = keepDrive(c, r), lent = !own && others && (leaseParty(r.id) || c.user.role !== 'ORG_ADMIN' && leaseNow(r) === 'take'),   /* 빌린 운영자의 다른 기기: 서버 lease_actions take(넘겨받기 · app-lx 20:42) */ see = r.sim === true || r.owner === c.user.id || c.user.role === 'ORG_ADMIN';   // 실기 보기는 조종 관문 없이(s20)
  const [go, setGo] = useState<DriveOpen>(null);
  // 조종 큰 보기: 이 화면에서 받기(조종 시작 take · 조종권 회수 recall = busy take)를 보낸 뒤 내 조종권이 오면 한 번
  const lz = rt.get(r.id), asked = useRef<DriveOpen>(null), had = useRef(!!lz.lease), open = useRef<DriveOpen>(null);
  const recall = () => { asked.current = 'recall'; rt.recall(r.id); };
  // 받기를 보냄(busy take)은 rt 가 바뀔 때마다 바로 본다: 답이 같은 틱에 오면 그리기 사이에 busy 를 못 볼 수 있음
  useEffect(() => rt.subscribe(() => {
    const x = rt.get(r.id);
    if (x.busy === 'take') asked.current ??= 'take';
    else if (!x.lease) asked.current = null;
  }), [r.id]);
  if (lz.lease && !had.current) { open.current = asked.current; asked.current = null; }
  had.current = !!lz.lease;
  useEffect(() => { if (open.current) { setGo(open.current); open.current = null; } });
  const [view, setView] = useState<View>('rgb'), [pick, setPick] = useState<View | null>(null), [zoom, setZoom] = useState(false);
  const o: Look = { view, setView, pick, setPick, zoom, setZoom, go, setGo, recall, fs: useFeeds(r.id, own || lent || see, !!r.sim, r.demo === true) };
  // 실패 57: take 를 보낸 뒤 서버는 내 holder 프레임 전에 take 없는 lease 프레임(holder null · none)을 먼저 보낸다. 그 사이 canDrive 가 잠깐 거짓이 되어
  // Driven → Viewed → Driven 으로 Body 가 다시 마운트되면 받은 뒤 일 · 열린 창 · 확인 줄 · 입력이 모두 사라졌음. 받는 중(busy take)에는 앞 조각을 그대로 둔다
  const was = useRef<'own' | 'lent' | null>(null), taking = rt.get(r.id).busy === 'take';
  const kind = own ? 'own' : lent ? 'lent' : taking ? was.current : null;
  was.current = kind;
  return kind === 'own' ? <Driven c={c} r={r} o={o} /> : kind === 'lent' ? <Driven c={c} r={r} lent o={o} /> : <Viewed c={c} r={r} o={o} see={see} />;
}
/** 사람 STOP 의 정지 잠금이 로봇 보고로 확인됨(연결 · 잠금 · 출력 0 · 수평 속도 0 = rt stopLine 「로봇 정지 확인」 과 같은 조건). 이 전에는 풀기 · 재개 단추 없음(팀장 14:33) */
export const stopHeld = stopConfirmed;
/** 정지 잠금 판정 흔들림 막기(팀장 12/03 07:25 그림 180~183): 같은 잠금(같은 stop_gen) 안에서 「정지 확인」 이 꺼져도 이만큼은 확인으로 둠.
 *  처음 확인 · 잠금 풀림 · 새 잠금은 바로 보임 · 확인이 이만큼 넘게 끊겨야 빈칸 줄로 바뀜 */
export const LATCH_STEADY_MS = 3000;
export function useStickyHeld(on: boolean, key: string, ms = LATCH_STEADY_MS): boolean {
  const last = useRef<{ key: string; at: number } | null>(null), [, bump] = useState(0), now = Date.now();
  if (on) last.current = { key, at: now };
  const left = !on && last.current?.key === key ? ms - (now - last.current.at) : 0, keep = left > 0;
  useEffect(() => { if (!keep) return undefined; const t = window.setTimeout(() => bump((n) => n + 1), left + 5); return () => clearTimeout(t); }, [keep, left]);
  return on || keep;
}
/** 시뮬 · 데모에서 정지 확인 전에 「재개」 를 누름 = 할 것 없음 한 줄(reviewer 17:46 낮음 1) */
export const NOTHING_HELD = '멈춰 있지 않아 재개할 것이 없습니다';
/** 「정지 풀기」 를 보일 때 하나(lead 11/30 13:40): 로봇이 정지 잠김을 알렸을 때만(state.latched). 그 밖(K-08 처럼 임무 없이 서 있는 시뮬)은 없음 */
export const releaseShown = (s: { latched?: boolean | null } | null | undefined) => s?.latched === true;
/** 「임무 이어 가기」 를 보일 때 하나(lead 13:40): 임무가 멈춤(PAUSED)일 때만 · 임무 카드 안 */
export const continueShown = (s: { run?: { status?: string | null } | null } | null | undefined) => s?.run?.status === 'PAUSED';
/** 정지 잠금 보고는 왔는데 확인 근거가 모자람(조정 14:47 · 14:49 Codex P1-2): 단추 없이 무엇이 없는지 한 줄 */
/** sim = 시뮬 · 데모(stop_applied 를 채워 보냄 · app-lx 실측). 실기는 stop_applied null · false 면 서버 STOP · unlock 이 몸에 닿는 연결이 아님(폰 LTE 중계 · app-lx 15:15) → 현장 폰 길 한 줄. true(go2_direct --server)면 단추 */
const FIELD_PHONE = '조종 시작으로 잠금 풀기';   // 팀장 12/06 Go2 X: PC 가 곧 조종 화면이라 「현장 폰에서」 대신 이 화면의 「조종 시작」 (REQ-AUDIT-1508 2)
export const REAL_UNAPPLIED = `정지 적용 확인 못 함 · ${FIELD_PHONE}`;   // false · null = 최근 STOP 미확인일 뿐 · 연결 꼴을 단정하지 않음(조정 15:46 · Codex 44df44ae P2)
/** 에이전트가 스스로 건 잠금의 까닭(서버 latch_reason · robots.py LATCH_REASONS: startup → BOOT · connection_changed 등 → LINK_LOST ·
 *  output_stalled 등 → DEVICE_FAULT · approval_replaced 등 → POLICY). stop_applied null(서버가 보낸 STOP 없음)과 함께면 SELF_LOCK_LINE(팀장 12/03 18:06).
 *  USER_STOP · FALL · LEASE_END · OTHER · stop_applied false(보낸 STOP 이 안 맞음)는 REAL_UNAPPLIED 그대로 */
const SELF_LATCH = new Set(['BOOT', 'LINK_LOST', 'DEVICE_FAULT', 'POLICY']);
const unappliedText = (s: NonNullable<Live['state']>) => stopReach(s) === 'unknown' && SELF_LATCH.has((s as { latch_reason?: string | null }).latch_reason ?? '') ? SELF_LOCK_LINE : REAL_UNAPPLIED;
export const heldGap = (s: Live['state'], sim: boolean) => s?.connection !== 'ONLINE' || s.latched !== true || stopConfirmed(s) ? ''
  : stopReach(s) === 'gate' ? gateStopText(s.field_gate_reason) : s.applied == null ? '출력 확인 못 함' : s.speed == null && s.control !== 'LOWLEVEL' ? (sim ? '속도 확인 못 함' : `속도 확인 못 함 · ${FIELD_PHONE}`) : movingNow(s) ? LATCH_MOVING : !sim && (stopReach(s) === 'other' || stopReach(s) === 'unknown') ? unappliedText(s) : stopReach(s) !== 'applied' ? '정지 적용 확인 못 함' : '';
/** 조종권 없이 정지 잠금을 본 사람에게: 무엇을 하면 풀 수 있는지(서버 lease_actions 단추와 같은 판정 → 쥔 사람 → 조종 허용) */
/** 멈춘 임무 단추 이름(팀장 11/30 01:13 「이거 뭐야?」 → 한눈에). 이름은 팀장 말 「충전 자리로 복귀」 하나(팀장 11/30 02:48 · 충전 자리가 없으면 서버가 임무 출발점으로 보냄 · 로봇 설정 「충전 자리」 글) */
/** 목록에 아직 없는 실시간 임무(이름은 목록이 따라오면 채움) */
export const RUN_NAME_WAIT = '임무 이름 받는 중';
const liveRun = (x: RunSnapshot | null | undefined): Run | null =>
  x && !RUN_END.has(x.status) ? { name: RUN_NAME_WAIT, status: x.status, progress: x.progress } : null;
/** 「조종 시작」 으로 풀린 뒤 몸이 엎드림 · 앉음이면 섬 한 줄(팀장 12/03 21:19 239 「일어서기 를 눌러 진행」) */
export const STAND_NEXT = (p: 'LYING' | 'SITTING') => `조종을 시작했습니다 · ${p === 'LYING' ? '엎드려' : '앉아'} 있으니 「일어서기」 를 누르세요`;
/** STOP_UNCONFIRMED 거절 뒤 다시 풀기 간격 · 최대 시간(조정 21:58) */
export const GO_RETRY_MS = 400, GO_RETRY_FOR_MS = 3000;
/** 정지 잠김 중 조종권만 놓는 작은 단추(mai 18:18) */
export const UNLOCK_WAIT = '로봇 정지 확인 뒤 누를 수 있습니다';
export const RUN_RESUME = '임무 이어 가기', RUN_ABORT = '임무 취소', RUN_FOLDED = '손을 떼면 임무 단추가 보입니다';   // 옛 RUN_RESUME '임무 재개'(lead 13:40: 정지 풀기와 헷갈림)
export const returnText = (_r?: Pick<Robot, 'chargePose'>) => '충전 자리로 복귀';
/** W100 조종 중 임무 흐름 · 조종 끝내기 고르기 · 대기 로봇 단추(팀장 11/30 18:59) */
export const GOTO_PREV = '이전 지점', GOTO_NEXT = '다음 지점';
export const gotoSent = (n: number) => `${n} 번 지점으로 보냈습니다`;
export const PLAY_NONE = '멈춘 임무가 없습니다';
/** 음성 「QR 등록」(pair_qr) 뒤 로봇이 QR 읽기를 기다리는 중(ScreenState.qr_wait {state: WAITING, left_s} · OWNER-1859 · 끝나면 null) */
export const qrWaitText = (left: number) => `QR 등록 대기 ${left}초. 앱의 로봇 추가 화면을 써 주세요.`;
type QrWait = { state?: unknown; left_s?: unknown };
export const qrWaitLeft = (st: unknown): number | null => {
  const q = (st as { qr_wait?: QrWait | null } | null | undefined)?.qr_wait;
  return q && q.state === 'WAITING' && typeof q.left_s === 'number' && Number.isFinite(q.left_s) ? Math.max(0, Math.ceil(q.left_s)) : null;
};
export const END_ASK = '임무를 어떻게 할까요?', END_RESUME = '임무 이어 하기', END_HOME = '충전 자리로';
/** 조종 끝내기 창 임무 진행 줄(승인 시안 s5_end_choose · s6_hand_choose 「가스 점검 · 12 / 30 밸브 B-12 에서 멈춤」 + 칸 나뉜 막대 · W180).
 *  값은 서버 임무 상태(run.step = 지금 지점 0 부터 · progress.total) · 이름은 목록 · 지점 이름은 경로(지점 수가 총수와 같을 때만). 모르는 조각은 뺌 · 총수가 없으면 null(줄 · 막대 없음 · 가짜 값 없음) */
export function endProgress(snap: Pick<RunSnapshot, 'status' | 'step' | 'progress'> | null | undefined, name: string, route: Route | null): { line: string; n: number; total: number } | null {
  const total = snap?.progress?.total ?? 0;
  if (!snap || !(total > 0)) return null;
  const n = Math.min(total, Math.max(1, (Number.isInteger(snap.step) ? snap.step : snap.progress.done) + 1));
  const wps = route && 'wps' in route && route.wps.length === total ? route.wps : null, wp = wps?.[n - 1]?.name ?? '';
  const at = `${n} / ${total}${wp ? ` ${wp}` : ''}${snap.status === 'PAUSED' ? ' 에서 멈춤' : ''}`;
  return { line: [name && name !== RUN_NAME_WAIT ? name : '', at].filter(Boolean).join(' · '), n, total };
}
export const IDLE_MISSION = '임무 추가';
/** 머리 줄 「정지 잠금」 칩 옆 짧은 까닭 한 줄(GUARD cc2e06e9 · mai 20:04 6): 3D 칸 위 빨간 두 줄 상자 대신. 긴 풀 길 글(lockHow)은 큰 보기 알림 칸에 그대로 */
export const LOCK_OWNER = '내 담당 로봇', LOCK_NO_WEB = '웹 조종 안 됨', LOCK_NOT_MINE = '내 담당 아님', LOCK_RUN = '임무가 조종권을 쥠';
export const LOCK_REQUEST = '조종권 요청이 먼저', LOCK_SENT = '요청 보냄', LOCK_RECALL = '조종권 회수가 먼저', LOCK_OTHER = '다른 운영자 조종 중';
export function lockShort(c: Ctx, r: Robot, holder: Live['holder'], can: boolean) {
  const a = leaseNow(r);
  if (a === 'request') return LOCK_REQUEST;
  if (a === 'cancel') return LOCK_SENT;
  if (a === 'recall') return LOCK_RECALL;
  if (holder?.type === 'USER' && holder.id !== c.user.id && r.owner === c.user.id) return LOCK_OWNER;
  if (holder?.type === 'USER' && holder.id !== c.user.id) return holder.name ? `${holder.name} 님이 조종 중` : LOCK_OTHER;
  if (holder?.type === 'RUN') return LOCK_RUN;
  if (!can) return r.owner !== c.user.id && c.user.role !== 'ORG_ADMIN' ? LOCK_NOT_MINE : LOCK_NO_WEB;
  return '';
}
export function lockHow(c: Ctx, r: Robot, holder: Live['holder'], can: boolean) {
  const a = leaseNow(r);
  if (a === 'request') return latchWith('조종권을 요청해 받으면 풀 수 있습니다');
  if (a === 'cancel') return latchWith('보낸 요청이 받아들여지면 풀 수 있습니다');
  if (a === 'recall') return latchWith('조종권을 회수하면 풀 수 있습니다');
  if (holder?.type === 'USER' && holder.id !== c.user.id && r.owner === c.user.id) return latchWith('내 담당 로봇이라 조종 시작을 눌러 풀 수 있습니다');   // 담당자는 쥔 사람 승인 없이 되찾음(useServerDrive.take · Codex P3)
  if (holder?.type === 'USER' && holder.id !== c.user.id) return latchWith(`${holder.name ? `${holder.name} 님이 조종 중입니다` : '다른 운영자가 조종 중입니다'}. 그 사람이 풀 수 있습니다`);
  if (holder?.type === 'RUN') return latchWith('임무 실행이 조종권을 쥐고 있습니다');
  if (!can) return latchWith(noDrive(c, r));
  return LATCH_LINE;   // 정지 잠금 한 줄 하나(mai 01:39 · 「…풉니다」 보다 짧게 · W123)
}
/** 정지 잠김인데 「재개」 를 못 누르는 까닭 한 줄(짧게 · 팀장 12:50). 조종권이 없으면 받는 길, 있으면 정지 확인이 모자란 것 */
export function resumeWhyOff(c: Pick<Ctx, 'user'>, r: Robot, holder: Live['holder'], can: boolean, mine: boolean, demo: boolean, gap: string) {
  if (mine) return gap || '로봇 정지 확인 뒤 누를 수 있습니다';
  if (holder?.type === 'USER' && holder.id !== c.user.id) return `${holder.name ? `${holder.name} 님` : '다른 운영자'}이 조종 중이라 누를 수 없습니다`;
  if (holder?.type === 'RUN') return '임무 실행이 조종권을 쥐고 있습니다';
  if (!can) return noDrive(c, r, demo);
  return '조종 시작 뒤 누를 수 있습니다';
}
/** 조종 못 하는 까닭(서버 허용 · 담당 · 총괄 실기). 데모 로봇은 실기 문구(W52 · 「데모도 실제 로봇」 · 조종권 요청 · 회수 · 돌려주기는 서버 lease_actions 단추 그대로 · 서버도 같은 realtime 조종권 길 app-lx 11:27) */
export const noDrive = (c: Pick<Ctx, 'user'>, r: Robot, demo = false) => r.sim === true && !demo && r.demo !== true ? (r.owner !== c.user.id ? c.user.role === 'ORG_ADMIN' ? CHIEF_NO_TAKE : '내 담당 시뮬 로봇만 조종할 수 있습니다.' : '시뮬 로봇이 서버에 연결되어 있지 않습니다.')
  : r.owner !== c.user.id && c.user.role !== 'ORG_ADMIN' ? '내 담당 로봇만 조종할 수 있습니다.'
  : r.sim === true ? (r.owner !== c.user.id ? CHIEF_NO_TAKE : '로봇이 서버에 연결되어 있지 않습니다.')   // 데모: 총괄 = 서버가 take 를 주지 않음 · 담당 = 연결 끊김(server_drive 는 데모에 늘 거짓이라 「웹 조종 허용」 은 틀린 까닭)
  : !r.online ? '로봇 연결 안 됨' : driveBlockText(r) || '웹 조종 꺼짐';   // B2(12/02): 옛 점검 「조종 준비 3」 에만 있던 서버 막힘 까닭(server_drive_blocked)을 섬 한 줄로   // W133(mai 04:17 · app-lx 04:18): 연결 안 된 실기(에이전트 없음)에 「서버가 허용 안 함」 은 틀린 까닭 · 연결됐을 때만 서버가 막은 것
/** 서버가 알린 실기 조종 막힘 까닭(server_drive_blocked · 쉬운 말). 없으면 빈 글 */
export const driveBlockText = (r: Robot) => (shownDriveBlocked(r.serverDrive, r.serverDriveBlocked)?.filter((x) => DRIVE_BLOCKED[x]) ?? []).map((x) => driveBlockedText(x, r)).join(' · ');
/** 풀린 뒤 키를 누른 채면 재개 못 함 */
/** 「재개」 한 번 누름이 풀림 보고 뒤 resume 까지 이어 가는 상한 */
export const AUTO_RESUME_MS = 10_000;
/** 조종 시작 한 흐름의 섬 글(팀장 12/03 14:34 6 · 10 · 12 d: 실패 · 기다림을 늘 한 줄로) */
export const TAKING = '조종권을 받는 중입니다.', UNLOCKING = '정지 잠금을 푸는 중입니다.', TAKE_LATE = '조종권을 받지 못했습니다. 다시 눌러 주세요.', UNLOCK_FAIL = '정지 잠금을 풀지 못했습니다.';
type Op = 'resume' | 'return';
/** 「복귀」(run.control op return · threadfin 71d4f1d8) 단추. 계약(ScreenRunControl op return)이 합쳐져 켬(F7 · 조정 23:40) · 시험이 끌 수 있게 값으로 둠 */
export const returnOp = { on: true };
export const RESUME_NEUTRAL = '조종 키 · 손잡이에서 손을 뗀 뒤 재개할 수 있습니다';
const CHEV = <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><path d="m6 9 6 6 6-6" /></svg>;

/** 로봇 설정 창(시안 u4_5 칸 · 순서 · 글 그대로): 이름 · 기체번호 · 담당 | 연결 끊기 · 로봇 삭제 | 지우면 … 기록은 남습니다.
 *  논리는 pairing ManageRobot 과 같다(이름 PATCH · 연결 끊기 · 지우기 확인 · 담당 넘기기). 시안에 없는 것(확인 줄 · 결과 · 담당 넘기기 목록 · 총괄 담당 지정)은 그 아래 */
/** A9(서버 ROBOT_WRITE 한 규칙 · 시뮬 · 데모 · 실기 같음): 이름 · 걷기 · 연결 끊기 · 다시 연결 · 보관(로봇 삭제)은 담당 운영자 또는 총괄. 담당 바꾸기는 총괄만 */
/** 로봇 보관(DELETE /robots/{id} · 서버 ROBOT_WRITE): 시뮬 · 데모 · 실기 모두 담당 또는 총괄(lead 15:31). 409 는 이 글로 */
export const DEL_409: Record<string, string> = {
  SIM_SLOT_BUSY: '시뮬 자리를 띄우거나 정리하는 중입니다 · 잠시 뒤 다시',   // 서버 글이 있으면 그 글(lead 17:55) · 없을 때 이 글
  VERSION_CONFLICT: '조종 중 · 넘기는 중 · 임무 중인 로봇은 보관할 수 없습니다',
  SIM_GENERATION_MISMATCH: '시뮬 몸이 바뀌는 중입니다 · 잠시 뒤 다시',
};
/** 보관 성공 한 줄(lead 17:55) */
export const archivedText = (name: string) => `${name} 로봇을 보관했습니다 · 기록은 남습니다.`;
const delFail = (e: unknown) => {
  const f = e as ApiFail;
  if (f.status === 409 && f.code === 'SIM_SLOT_BUSY') return f.message && f.message !== fallbackText(409) ? f.message : DEL_409.SIM_SLOT_BUSY;
  return (f.status === 409 && DEL_409[f.code]) || robotFail(e);
};
/** 속도 한도(S19 RobotSummary · RobotPatch max_speed_mps): 0.2 ~ 1.5 m/s · null = 기본. 시뮬만 적용(실기 409) · 시뮬도 총괄만(담당 운영자 403) */
export const SPEED_MIN = 0.2, SPEED_MAX = 1.5;
/** 운용 조 값 · 이름(관제 머리 「근무조」 · 「대기조」 와 같은 글) */
type ShiftGroup = 'ON_DUTY' | 'STANDBY';
export const SHIFT_PICK: [ShiftGroup, string][] = [['ON_DUTY', '근무조'], ['STANDBY', '대기조']];
// 사용자 말(팀장 12/03 22:30 262 「실기는 아직 상한 적용 안 됨」): 무엇을 따르는지. 값 칸 회색 글 = 지금 적용되는 조직 실기 앞 속도 한도(설정 › 안전)
export const SPEED_REAL = '실제 로봇은 설정 › 안전의 속도 한도를 따릅니다';
export const SPEED_ADMIN = '담당자와 총괄만 바꿀 수 있습니다';   // A9: 시뮬 · 데모 담당 운영자도 바꿈(서버 087e97bc)
/** 「Wi-Fi 바꾸기」 자리 단추를 눌렀을 때 한 줄(기능은 다음 판 · 팀장 12/02 16:38) */
const LINK_WORD: Record<string, string> = { wifi: 'Wi-Fi 연결', lte: 'LTE 연결', wired: '유선 연결', ethernet: '유선 연결' };
/** 로봇 설정 「연결」 묶음의 로봇 쪽 프로그램 줄 제목(사용자 말) */
export const AGENT_ROW = 'foothold-robot';   // 시안 m5 줄 제목 그대로(팀장 12/08 13:12)
/** 관리 단추 아래 설명 · 단추마다 한 줄 */
export const CUT_NOTE = '연결 키를 폐기합니다. 다시 쓰려면 로봇 추가로 다시 연결합니다.';
export const DELETE_NOTE_V2 = '지워도 기록은 남습니다';
/** 담당 · 운용 조는 총괄만 바꿈(서버 403) · 그 밖에게는 같은 자리 회색 잠금 까닭 */
export const OWNER_LOCK = '총괄만 바꿀 수 있습니다';
export const DELETE_NOTE = '지우면 다시 연결하기 전까지 이 로봇에 명령을 보낼 수 없습니다. 기록은 남습니다.';
export const SPEED_RANGE = '속도 한도는 0.2 ~ 1.5 m/s 사이로 넣으세요. 비우면 기본입니다.';
/** 마지막 연결 시각 = 시안 m5 꼴 「12/01 20:52」(이 브라우저 시각) · 읽지 못하면 빈 글 */
export const seenText = (iso: string) => { const d = new Date(iso), t = (n: number) => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime()) ? '' : `${t(d.getMonth() + 1)}/${t(d.getDate())} ${t(d.getHours())}:${t(d.getMinutes())}`; };
/** 로봇 설정 기본 걷기 모드 칸 순서 · 이름 = 승인 시안 m5 그대로(Sport · Classic · START · AME-2 · 팀장 12/08 13:12). 조종 칸 · Shift 숫자 키 순서(GAITS)는 그대로 */
export const M5_GAITS = (['sport', 'classic', 'start', 'ame2'] as const).map((g) => ({ g, name: g === 'sport' ? 'Sport' : GAITS.find((x) => x.g === g)!.name }));
function Settings({ c, r, head }: { c: Ctx; r: Robot; head?: ReactNode }) {
  const own = r.owner === c.user.id, admin = c.user.role === 'ORG_ADMIN', may = own || admin;   // 비담당 운영자: 남의 로봇은 보기만(담당 전용 단추 없음 · lead 09:14)
  const [name, setName] = useState(r.name), [ask, setAsk] = useState<'cut' | 'delete' | 'reset' | null>(null), [wifi, setWifi] = useState(false), [assign, setAssign] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok?: boolean } | null>(null), [busy, setBusy] = useState(false), box = useRef<HTMLDivElement>(null);
  const run = async (f: () => Promise<unknown>, ok: string, fail: (e: unknown) => string = robotFail) => {
    if (busy) return;
    setBusy(true); setAsk(null); setMsg(null);
    try { await f(); setMsg({ text: ok, ok: true }); c.refresh(); }
    catch (e) { if ((e as ApiFail).code !== 'CANCELED') setMsg({ text: fail(e) }); }
    finally { setBusy(false); }
  };
  const rename = () => {
    const v = name.trim();
    if (!v) return setMsg({ text: '로봇 이름을 넣으세요.' });
    if (v === r.name) return;
    run(() => api.saveRobot(r.id, { name: v }, c.cancel), '이름을 바꿨습니다.');
  };
  const why = (t: string) => setMsg({ text: t });
  /** 기본 걷기 모드(W4 ②): PATCH default_gait · null = 정하지 않음(일정 · 임무가 모드를 안 고르면 서버 기본) */
  const setGait = (g: GaitName | null) => { if (g !== r.defaultGait) run(() => api.saveRobot(r.id, { default_gait: g }, c.cancel), '기본 걷기 모드를 바꿨습니다.'); };
  /** 운용 조(12/02 · PATCH shift_group): 총괄만(서버 담당 운영자 403). 관제 조 넘기기가 이 값으로 근무조 · 대기조 장을 나눈다 */
  const setShift = (g: ShiftGroup) => { if (g !== r.shiftGroup) run(() => api.saveRobot(r.id, { shift_group: g }, c.cancel), g === 'STANDBY' ? '대기조로 옮겼습니다.' : '근무조로 옮겼습니다.'); };
  const look = useSimLook()(r), sn = serialReadable(r.serial), maint = useMaint(c, r);
  const tune = useTuneSettings(), realCap = tune ? teleopCaps(tune as Record<string, unknown>, false).max_vx : null;   // 실기 = 조직 실기 앞 속도 한도(로봇마다 바꾸지 않음)
  // 속도 한도(S19): 시뮬 · 총괄만 씀. 실기는 처음부터 잠금(서버 409 SPEED_CAP_REQUIRES_SIMULATION) · 담당 운영자도 잠금(403).
  //   서버가 잠금 까닭으로 거절하면 그 자리에서 잠금. 옛 서버(칸 없음 = undefined)는 「서버에 아직 없음」
  const [speed, setSpeed] = useState(r.maxSpeed == null ? '' : String(r.maxSpeed)), [speedLock, setSpeedLock] = useState('');
  // 확정 값: 저장이 끝나면 PATCH 답 값 · 목록이 새 값을 가져오면 그 값(목록이 늦어도 옛 값 기준으로 비교하지 않게 · Codex P2)
  const [speedNow, setSpeedNow] = useState(r.maxSpeed ?? null);
  useEffect(() => { setSpeedNow(r.maxSpeed ?? null); }, [r.maxSpeed]);
  const speedWhy = speedLock || (!r.sim ? SPEED_REAL : !may ? SPEED_ADMIN : '');
  const speedFail = (e: unknown) => {
    const f = e as ApiFail, lock = f.status === 409 && f.code === 'SPEED_CAP_REQUIRES_SIMULATION' ? SPEED_REAL : f.status === 403 ? SPEED_ADMIN : '';
    if (lock) setSpeedLock(lock);
    setSpeed(speedNow == null ? '' : String(speedNow));
    return lock || robotFail(e);
  };
  const saveSpeed = (el: HTMLInputElement) => {
    if (speedWhy) return;
    // 숫자로 읽을 수 없는 입력(예: 0.5e)은 브라우저가 값을 '' 로 줌 → null(상한 지움)로 읽지 않고 막음(Codex P2)
    if (el.validity?.badInput) return setMsg({ text: SPEED_RANGE });
    const v = speed.trim(), n = v === '' ? null : Number(v);
    if (n !== null && !(n >= SPEED_MIN && n <= SPEED_MAX)) return setMsg({ text: SPEED_RANGE });
    if (n === speedNow) return;
    run(async () => { const x = await api.saveRobot(r.id, { max_speed_mps: n }, c.cancel); setSpeedNow(x?.max_speed_mps ?? null); }, n === null ? '속도 한도를 기본으로 돌렸습니다.' : '속도 한도를 바꿨습니다.', speedFail);
  };
  // D22: 네트워크 = 서버 계약(apps/contracts RobotSummary · RobotPatch)에 로봇 설정 칸이 없음 → 이름 붙인 빈 칸 · 쓰기 없음.
  //      링크는 실시간 metrics.link(LiveMetrics) 만 보기로
  const not = '내 담당 로봇만 설정을 바꿀 수 있습니다.';
  // 연결 끊기 · 다시 연결 · 보관 = 서버 ROBOT_WRITE(A9): 담당 운영자 또는 총괄 · 시뮬 · 데모 · 실기 같음. 막히면 서버 403 · 409 쉬운 글(robotFail)
  // 데모 서버는 연결 끊기 · 삭제를 막는다 (demo_mode BLOCKED): 숨기지 않고 같은 회색 잠금에 데모 까닭
  const demoCut = may && demoLocked(), link = may && !demoCut, del = may && !demoCut;
  const can = (k: 'cut' | 'delete' | 'reset') => (k === 'cut' ? link : k === 'delete' ? del : may), cant = (k: 'cut' | 'delete' | 'reset') => (demoCut && k !== 'reset' ? DEMO_LOCK.robot : not);
  const press = (k: 'cut' | 'delete' | 'reset') => (!can(k) ? why(cant(k)) : busy ? undefined : k === 'reset' ? (setResetErr(''), setResetShown(resetList), setResetAsk('ask')) : setAsk(k));
  // 「기본값으로 되돌리기」(팀장 12/02 16:38 설정 · 로봇 · 안전과 같은 단추 · 같은 자리 = 머리 줄 오른쪽): 이 로봇의 운용 값만(기본 걷기 모드 → START · 속도 한도 → 기본).
  //  이름 · 담당 · 운용 조 · 충전 자리 · 연결은 그대로. 실기 속도 한도는 조직 한도라 여기서 바꾸지 않음. 되돌리기 전에 바뀌는 값을 한 줄로 묻는다
  const gaitName = (g: GaitName | null | undefined) => GAITS.find((x) => x.g === (g ?? 'start'))?.name ?? 'START';
  const resetGait = r.defaultGait !== undefined && r.defaultGait !== null && r.defaultGait !== 'start';
  const resetSpeed = !speedWhy && speedNow != null;
  const resetList = [resetGait && `기본 걷기 모드 ${gaitName(r.defaultGait)} → START`, resetSpeed && `속도 한도 ${speedNow} m/s → 기본`].filter(Boolean).join(' · ');
  const [resetAsk, setResetAsk] = useState<'ask' | 'done' | null>(null), [resetErr, setResetErr] = useState(''), [resetShown, setResetShown] = useState('');
  const resetAll = () => run(async () => {
    const patch: { default_gait?: GaitName; max_speed_mps?: null } = {};
    if (resetGait) patch.default_gait = 'start';   // null 은 시뮬이면 조직 기본 보행 정책을 따라 START 가 아닐 수 있다: 창에 쓴 대로 START 를 저장 (팀장 12/04 04:23)
    if (resetSpeed) patch.max_speed_mps = null;
    if (!Object.keys(patch).length) return;
    const x = await api.saveRobot(r.id, patch, c.cancel);
    if (resetSpeed) { setSpeedNow(x?.max_speed_mps ?? null); setSpeed(''); }
    setResetAsk('done');
  }, '', (e) => { const t = speedFail(e); setResetErr(t); return t; });
  // 확인 줄이 열린 사이 목록 새로 고침으로 담당 · 권한이 바뀌면 확인을 닫고 까닭(Codex 0b3264b4 P2 #3) · 보낼 때도 다시 본다
  const askOk = !ask || can(ask);
  useEffect(() => { if (ask && !askOk) { setAsk(null); why(cant(ask)); } }, [ask, askOk]);   // eslint-disable-line react-hooks/exhaustive-deps
  const send = (k: 'cut' | 'delete' | 'reset') => {
    if (!can(k)) { setAsk(null); return why(cant(k)); }
    if (k === 'reset') { setAsk(null); return resetAll(); }
    return k === 'cut' ? run(() => api.disconnectRobot(r.id, c.cancel), '연결을 끊었습니다. 연결 키를 폐기했습니다.') : run(() => api.deleteRobot(r.id, c.cancel), archivedText(r.name), delFail);
  };
  // 담당 바꾸기는 총괄만(A9 · 서버 PATCH owner_user_id 403 · 후보 목록도 총괄만). 운영자 화면에는 「담당자 바꾸기」 · 「담당 넘기기」 가 없다
  //  담당 없는 실기(총괄)는 같은 줄 값 칸 아래에 담당 지정(AssignOwner) · 관리 묶음 아래 따로 두지 않음(mai 12/03 B2.3 「담당」 두 번)
  const assignable = admin && !r.sim && !r.owner;
  const owner = () => (assignable ? setAssign((v) => !v) : admin ? box.current?.querySelector<HTMLButtonElement>('[data-transfer] button[aria-expanded]')?.click() : undefined);
  // 연결 묶음(팀장 12/02 16:38 B2 가): 실제 · 데모 = 현장 Wi-Fi(지금 망) + 「Wi-Fi 바꾸기」 자리, 시뮬 = 시뮬 세계. 둘 다 foothold-robot 줄.
  //  망 이름 · 프로그램 판은 서버가 아직 보내지 않음(계약 RobotSummary · LiveMetrics 에 칸 없음) → 받은 것(연결 방식 · 켜짐)만, 나머지는 「서버 값 없음」
  const kind = robotKind(r, useContext(Demo).has(r.id)), simLook = kind === 'sim', live = r.online && !r.unknown;
  const m = live ? (rt.get(r.id).state?.metrics ?? null) : null, linkName = m?.link ? LINK_WORD[m.link.toLowerCase()] ?? m.link : null;
  const tree = useTree(c.cancel), loc = rt.get(r.id).state?.location ?? r.location ?? null, fp = floorsOf(tree.tree).find((x) => x.floor.id === loc?.floor_id);
  const world = fp ? `${fp.building.name} ${floorName(fp.floor.name)}` : '';
  // 실기(B2.3 · 시안 m5): 망 이름 = 서버 last_ssid · 판 = agent_version · 마지막 연결 = agent_seen_at. 값이 없으면 칸은 두고 회색 상태 글(「없음」 글 없음)
  // 데모도 망 이름 · 신호를 받는다(서버 데모 자료 · PUBLIC-GAP A2 · 시안 B2 m1 「FACTORY-5G · 신호 좋음」)
  const real = kind === 'real', ssid = !simLook ? r.lastSsid ?? null : null, wifiName = ssid ?? linkName, signal = ssid && live && r.wifiSignal ? WIFI_SIGNAL[r.wifiSignal] : '';
  // 망 이름을 못 받았을 때(팀장 12/03 22:30 262 「연결 방식 받기 전」 못 알아들음): 연결 여부만 사람 말로. 아래 작은 글이 「지금 연결됨」 을 또 말하지 않게
  const wifiWait = r.unknown === 'summary' ? '확인 안 됨' : real && !live && !r.status && !r.agentSeenAt ? '연결 전' : live ? WIFI_CONNECTED : '연결 안 됨';
  // 로봇 프로그램 줄(mai 12/03): 실기 · 데모 · 시뮬 한 꼴 = 「판 X」 + 마지막 연결 시각(시뮬은 시뮬 서버 쪽 에이전트 판). 「켜짐」 글 없음
  const ver = r.agentVersion ?? null, seen = r.agentSeenAt ? seenText(r.agentSeenAt) : '';
  const verWait = r.unknown === 'summary' ? '확인 안 됨' : live || r.status || r.agentSeenAt ? '판 받기 전' : '연결 전';
  // 한 줄 = 이름 | 값 · 줄마다 아래 선(시안 B2 m5 · m6 .kv 꼴 · 상세 칸과 같은 선 · 점검표 B2.3 · S05). more = 같은 줄 값 칸 아래(담당 넘기기 목록)
  const row = (t: string, v: ReactNode, more?: ReactNode) => <div className="srow" data-u4-row={t}><span className="slab">{t}</span>{v}{more}</div>;
  const save = () => { rename(); const el = box.current?.querySelector<HTMLInputElement>('input[data-u4-limit]'); if (el) saveSpeed(el); };
  const GDESC: Record<string, string> = { classic: '순정 · 기본 걸음', sport: '순정 · 빠른 걸음', start: '학습 정책', ame2: '학습 정책 · 지형' };
  return <div ref={box} role="group" aria-label={own ? '내 로봇 관리' : '로봇 설정'} {...(own ? { 'data-manage': '' } : {})} data-u4-settings data-u4-kind={kind} data-u4-v2>
    {/* 로봇 설정 v2(팀장 12/08 18:54 시안 B2-robot-v2 「가」): 칸 머리 「저장」 하나(설정 탭과 같은 자리) = 이름 · 속도 한도 저장(입력칸 떠날 때 저장도 그대로) */}
    {head && <div className="row u4-check-tools" style={{ padding: '0 0 8px' }}>{head}
      {/* 「기본값으로 되돌리기」 = 8830(a4d02400a) 동작 그대로 되살림(304e05b9c 시안 m5 맞춤에서 빠짐 · 되던 것은 빼지 않음 · 조정 12/08 22:24) */}
      {may && <button type="button" className="btns sb u9-reset" style={{ marginLeft: 'auto', height: '40px', padding: '0 16px', fontSize: '13.5px' }} aria-expanded={!!resetAsk} onClick={() => press('reset')} data-u4-reset>기본값으로 되돌리기</button>}{may ? <button type="button" className="btnp chkgo" style={{ marginLeft: '8px', width: '96px' }} disabled={busy} onClick={save} data-u4-save>저장</button>
      : <button type="button" className="btns chkgo lkb" style={{ marginLeft: 'auto', width: '96px' }} aria-disabled="true" title={not} onClick={() => why(not)} data-u4-save="lock"><Lock />저장</button>}</div>}
    {/* 확인 창 = 설정 › 로봇 · 안전의 「기본값으로 되돌리기」 와 같은 결(바뀌는 값 한 줄 · 취소 | 되돌리기 1:1) · 로봇 탭 바탕에 띄움(칸 아래 끝에 두면 잘림) */}
    {resetAsk && <Top><div className="veil" onClick={() => !busy && setResetAsk(null)} />
      <div className="g modal" style={{ width: '560px' }} role="dialog" aria-modal="true" aria-label={`${r.name} 기본값으로 되돌리기`} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) setResetAsk(null); }} data-u4-reset-ask={resetAsk}>
        <span className="ttl">{resetAsk === 'done' ? '기본값으로 되돌렸습니다' : `${r.name} 운용 값을 기본값으로 되돌릴까요?`}</span>
        <p className="mu" style={{ fontSize: '14px', marginTop: '10px', lineHeight: '1.55' }} data-u4-ask="reset">{resetShown ? `${resetAsk === 'done' ? '바뀐 값' : '바뀌는 값'}: ${resetShown}` : '지금 값이 모두 기본값입니다.'}</p>
        {resetAsk === 'ask' && resetShown && <p className="mu2" style={{ fontSize: '13px', marginTop: '6px' }}>이름 · 담당 · 운용 조 · 충전 자리 · 연결은 그대로 둡니다.</p>}
        {resetErr && <p className="hwhy" role="alert">{resetErr}</p>}
        <div style={{ display: 'flex', gap: '10px', marginTop: '22px' }}>
          {resetAsk === 'ask' && resetShown ? <>
            <div className="fld xclose" role="button" tabIndex={0} style={{ flex: 'none', width: 'calc(50% - 5px)', boxSizing: 'border-box', justifyContent: 'center', height: '52px' }} onClick={() => !busy && setResetAsk(null)} data-u4-reset-cancel>취소</div>
            <div className="btnp" role="button" tabIndex={0} aria-disabled={busy || undefined} style={{ flex: 'none', width: 'calc(50% - 5px)', boxSizing: 'border-box', height: '52px', fontSize: '15px' }} onClick={() => !busy && send('reset')} data-u4-ask-go>되돌리기</div></>
            : <div className="btnp" role="button" tabIndex={0} style={{ flex: 1, height: '52px', fontSize: '15px' }} onClick={() => setResetAsk(null)} data-u4-reset-cancel>닫기</div>}
        </div>
      </div></Top>}
    <div className="sgrp" data-u4-group="info">정보</div>
    <div className="mrow">
      {row('이름', may ? <input className="fld" style={{ fontWeight: 800, font: 'inherit', fontSize: '15px', color: 'inherit', width: '100%', boxSizing: 'border-box' }} name="name" maxLength={128} aria-label="로봇 이름"
        value={name} disabled={busy} onChange={(e) => setName(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === 'Enter') rename(); }} data-u4-name />
        : <div className="fld" style={{ fontWeight: 800 }} translate="no">{r.name}</div>)}
      {row('기체번호', <b className={simLook || sn ? 'sval' : 'sval mu2'} translate={simLook || sn ? 'no' : undefined} title={r.serial && !sn ? `로봇이 보낸 값 ${r.serial}` : undefined} data-u4-serial={r.serial && !sn ? 'raw' : ''}>{simLook ? <>시뮬 로봇<small>시뮬 서버</small></> : sn ? serialGroups(sn) : r.serial ? '확인 중' : '연결 때 받음'}</b>)}
      {admin ? row('담당', <div className="fld" role="button" tabIndex={0} onClick={owner} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); owner(); } }} aria-expanded={assignable ? assign : undefined} data-u4-owner>{!r.owner ? '담당 지정' : <>{own ? '나' : ownerName(r)}</>}<span className="schg">바꾸기</span></div>,
      r.sim || !!r.owner ? <div className="smore" data-u4-transfer-row><TransferOwner r={r} refresh={c.refresh} cancel={c.cancel} bare /></div>
        : assignable && assign && <div className="smore" data-u4-assign-row><AssignOwner r={r} refresh={c.refresh} cancel={c.cancel} bare /></div>)
        : row('담당', <div className={r.owner ? 'fld' : 'fld mu2'} data-u4-owner>{own ? '나' : r.owner ? ownerName(r) : '총괄이 지정합니다'}
          <span className="schg lkb" role="button" tabIndex={0} aria-disabled="true" title={OWNER_LOCK} onClick={() => why(OWNER_LOCK)} onKeyDown={(e) => { if (e.key === 'Enter') why(OWNER_LOCK); }} data-u4-owner-lock><Lock />바꾸기</span></div>)}
      {/* 운용 조: 끌어내림 대신 두 칸 고르기 · 정보 묶음 안(옛 관리 묶음 아래 홀로) · 바꾸기는 총괄만 */}
      {r.shiftGroup !== undefined && row('운용 조', <div className="seg2 sshift2" role="radiogroup" aria-label="운용 조" aria-disabled={!admin || busy || undefined} title={admin ? undefined : OWNER_LOCK} data-u4-lock={!admin || undefined} data-u4-shift-row data-u4-shift={r.shiftGroup}>
        {SHIFT_PICK.map(([g, t]) => { const on = r.shiftGroup === g; return <span key={g} className={on ? 'on' : undefined} role="radio" aria-checked={on} tabIndex={admin ? 0 : -1} data-u4-shift-pick={g}
          onClick={() => (admin ? !busy && !on && setShift(g) : undefined)} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && admin && !busy && !on) { e.preventDefault(); setShift(g); } }}>{t}</span>; })}</div>)}
    </div>
    <div className="sgrp" data-u4-group="ops">걷기{maint && <span className="smaint" data-u4-maint>{MAINT_WORD} · {maintNote(maint)}</span>}</div>
    {/* 기본 걷기 = 설정 탭 「기본 보행 정책」 카드와 같은 순서 · 이름 · Shift 표기(Classic · Sports · START · AME-2) */}
    {r.defaultGait === undefined ? <div className="fld mu2" data-u4-gait>기본값</div>
      : <div className="gait4c" role="radiogroup" aria-label="기본 걷기 모드" aria-disabled={!may || busy || undefined} title={may ? undefined : not} data-u4-lock={!may || undefined} data-u4-gait>
        {GAITS.map((x) => { const on = (r.defaultGait ?? 'start') === x.g; return <button type="button" key={x.g} className={on ? 'on' : undefined} role="radio" aria-checked={on} tabIndex={may ? 0 : -1} data-u4-gait-pick={x.g}
          onClick={() => (!may ? why(not) : !busy && !on && setGait(x.g))}><b>{x.name}<kbd>Shift {x.n}</kbd></b><small>{GDESC[x.g]}</small></button>; })}</div>}
    <div className="mrow">
      {row('속도 한도', r.maxSpeed === undefined ? <b className="sval mu2" data-u4-limit data-a23="speedcap">기본값</b>
        : speedWhy ? <b className="sval slk" title={speedWhy} data-u4-limit data-a23="speedcap"><span className="lkn"><Lock />{r.maxSpeed != null ? `${r.maxSpeed} m/s` : !r.sim && realCap != null ? `${realCap.toFixed(1)} m/s` : '기본'}</span><small data-u4-limit-why>{speedWhy}</small></b>
        : simLook ? <div className="sspd" data-u4-limit-look="sim">{/* 시뮬 = 승인 시안 m6: 칸 안 「값 m/s」 + 오른쪽 끝 범위 */}
          <span style={{ position: 'relative', display: 'inline-flex', flex: 'none' }}><input className="fld" style={{ fontWeight: 800, font: 'inherit', fontSize: '15px', color: 'inherit', width: '180px', height: '40px', boxSizing: 'border-box', paddingRight: '44px' }} type="number" inputMode="decimal"
          min={SPEED_MIN} max={SPEED_MAX} step={0.1} placeholder="기본" aria-label="속도 한도 m/s(비우면 기본)" value={speed} disabled={busy}
          onChange={(e) => setSpeed(e.target.value)} onBlur={(e) => saveSpeed(e.currentTarget)} onKeyDown={(e) => { if (e.key === 'Enter') saveSpeed(e.currentTarget); }} data-u4-limit data-a23="speedcap" />
          {speed.trim() !== '' && <span style={{ position: 'absolute', left: '15px', top: '50%', transform: 'translateY(-50%)', fontSize: '15px', whiteSpace: 'pre', pointerEvents: 'none' }} aria-hidden="true" data-u4-limit-after>{/* 시안 m6 「0.8 m/s」: 값과 같은 글꼴의 보이지 않는 사본 뒤에 한 칸 띄워 단위 (테두리 1 + 안쪽 여백 14 = 15px 에서 시작) */}<span style={{ visibility: 'hidden' }} data-u4-limit-mirror>{speed}</span> <span style={{ fontWeight: 800 }} data-u4-limit-unit>m/s</span></span>}</span>
          <span className="mu2" style={{ fontSize: '13px', fontWeight: 600, marginLeft: 'auto' }} data-u4-limit-range>{SPEED_MIN} ~ {SPEED_MAX}</span></div>
        : <div className="sspd" data-u4-limit-look="demo"><input className="fld" style={{ fontWeight: 800, font: 'inherit', fontSize: '15px', color: 'inherit', width: '120px', height: '40px', boxSizing: 'border-box' }} type="number" inputMode="decimal"
          min={SPEED_MIN} max={SPEED_MAX} step={0.1} placeholder="기본" aria-label="속도 한도 m/s(비우면 기본)" value={speed} disabled={busy}
          onChange={(e) => setSpeed(e.target.value)} onBlur={(e) => saveSpeed(e.currentTarget)} onKeyDown={(e) => { if (e.key === 'Enter') saveSpeed(e.currentTarget); }} data-u4-limit data-a23="speedcap" />
          <span className="mu2" style={{ fontSize: '13px', fontWeight: 600 }}>{SPEED_MIN} ~ {SPEED_MAX} m/s</span></div>)}   {/* 데모 = ecb182b07 꼴 그대로(Codex 14:38) */}
      {row('충전 자리', <ChargePoseField pose={r.chargePose} may={may} why={not} busy={busy} cancel={c.cancel}
        save={(p) => run(() => api.saveRobot(r.id, { charge_pose: p }, c.cancel), p ? '충전 자리를 저장했습니다.' : '충전 자리를 지웠습니다. 복귀는 임무 출발점으로 갑니다.')} />)}
    </div>
    <div className="sgrp" data-u4-group="link">연결</div>
    <div className="mrow">
      {/* 연결 망 한 줄(실기 · 데모 = 현장 Wi-Fi, 시뮬 = 시뮬 세계 · 같은 자리 · 바꾸기는 시뮬이면 회색 잠금) */}
      {row('연결 망', <div className={simLook ? 'sline lk' : 'sline'}><b className={simLook || wifiName ? 'sval' : 'sval mu2'} translate={ssid ? 'no' : undefined} data-u4-wifi={simLook ? 'sim' : wifiName ? '' : 'wait'} {...(simLook ? { 'data-u4-world': '' } : {})}>
          {simLook ? (world || (loc ? '지도 모름' : '위치 없음')) : wifiName ?? wifiWait}
          <small>{simLook ? '시뮬 서버' : ssid && !live ? '마지막으로 붙은 망 · 지금 연결 안 됨' : wifiName ? (live ? ['지금 연결됨', signal].filter(Boolean).join(' · ') : '지금 연결 안 됨') : WIFI_NAME_WAIT}</small></b>
          <button type="button" className="btns" style={{ height: '40px', padding: '0 16px', fontSize: '13.5px', whiteSpace: 'nowrap', marginLeft: 'auto' }} aria-disabled={simLook || !may || undefined} title={simLook ? '시뮬 로봇은 망을 바꾸지 않습니다' : may ? undefined : not}
            onClick={() => (simLook ? undefined : may ? (setMsg(null), setWifi(true)) : why(not))} data-u4-wifi-change>{simLook && <Lock />}바꾸기</button></div>)}
      {row(AGENT_ROW, <b className={ver ? 'sval' : 'sval mu2'} data-u4-agent={ver ? 'ver' : 'wait'}>{ver ? <span translate="no">판 {ver}</span> : verWait}
        <small>{simLook ? (live ? '켜짐' : r.unknown ? '시뮬 서버' : '꺼짐') : seen ? `마지막 연결 ${seen}` : ''}</small></b>)}   {/* 시뮬 = 시안 m6 「판 1.4 · 켜짐」 */}
    </div>
{wifi && <WifiChange robot={r.id} name={r.name} cancel={c.cancel} close={(moved) => {
      setWifi(false);
      if (moved !== null) { setMsg({ text: moved ? `현장 Wi-Fi 를 ${moved} 로 바꿨습니다.` : '현장 Wi-Fi 를 바꿨습니다.', ok: true }); c.refresh(); }
    }} />}
<div className="smanage2" data-u4-manage data-u4-lock={!may || undefined}>
      {/* 드문 일은 맨 끝 작은 짝 단추 1:1(시안 v2) · 설명 한 줄. 담당 · 총괄이 아니면 숨기지 않고 회색 잠금 + 까닭 한 줄(Codex 19:19 3 절) */}
      <span className="mu2 snote" data-u4-delete-note>{demoCut ? DEMO_LOCK.robot : may ? DELETE_NOTE_V2 : not}</span>
      {r.sim && r.disconnectedAt && <button type="button" className={link ? 'btns' : 'btns lkb'} aria-disabled={!link || busy || undefined} title={link ? undefined : cant('cut')}
        onClick={() => (link ? !busy && run(() => api.reconnectRobot(r.id, c.cancel), '다시 연결했습니다.') : why(cant('cut')))} data-u4-reconnect>{!link && <Lock />}다시 연결</button>}
      <button type="button" className={link ? 'btns' : 'btns lkb'} aria-disabled={!link || busy || undefined} title={link ? undefined : cant('cut')} onClick={() => press('cut')} data-u4-cut>{!link && <Lock />}연결 끊기</button>
      <button type="button" className={del ? 'btns sdel' : 'btns lkb'} aria-disabled={!del || busy || undefined} title={del ? undefined : cant('delete')} onClick={() => press('delete')} data-u4-delete>{!del && <Lock />}로봇 삭제</button>
    </div>
    {ask && askOk && <div className="fh-row" role="group" aria-label="확인" style={{ marginTop: '12px' }}>
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }} data-u4-ask={ask}>{ask === 'cut'
        ? `${r.name} 연결을 끊을까요? 연결 키가 폐기되고 진행 중인 조종은 정지·잠금됩니다. 다시 쓰려면 로봇 추가에서 다시 연결합니다.`
        : `${r.name} 로봇을 보관합니다 · 기록은 남습니다${r.sim ? ' · 시뮬 몸도 내려갑니다' : ''}`}</span>
      <button type="button" className="btn bad" onClick={() => send(ask)}>{ask === 'cut' ? '연결 끊기' : '보관'}</button>
      <button type="button" className="btn" onClick={() => setAsk(null)}>취소</button></div>}
    {msg?.text && <p className={`fh-msg${msg.ok ? ' ok' : ''}`} role={msg.ok ? 'status' : 'alert'} style={{ marginTop: '10px' }}>{msg.text}</p>}
  </div>;
}

/** 순서 점검 줄 표지: ok 통과 · bad 막힘 · off 값 없음 · 재지 않음 · wait 아직 안 잼(멈춘 줄 아래) · run 재는 중 */
const CHECK_IC = { ok: <path d="M20 6 9 17l-5-5" />, bad: <><path d="M12 8v4" /><path d="M12 16h.01" /><circle cx="12" cy="12" r="10" /></>, off: <path d="M5 12h14" />,
  wait: <circle cx="12" cy="12" r="8" />, run: <g className="u4-spin"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></g> };
const CHECK_TONE = { ok: 'var(--pr3)', bad: '#ff4d4f', off: 'var(--mu2)', wait: 'var(--mu2)', run: 'var(--pr3)' } as const;
type CheckLook = keyof typeof CHECK_TONE;
const SEQ_LOOK: Record<SeqState, CheckLook> = { ok: 'ok', blocked: 'bad', none: 'off', skip: 'off' };
/** 한 줄 재는 데 보이는 시간(실제로는 받은 값으로 바로 판정 · 한 줄씩 넘어가는 것을 눈으로 따라가게) */
export const CHECK_STEP_MS = 320;
const hhmm = () => { const t = new Date(); return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
/** 머리 오른쪽 한 줄: 점검 중 · k / 7 → HH:MM · 모두 통과 | n 번째에서 멈춤 | k 곳 값 없음 */
export function checkHead(list: SeqLine[], at: string, i: number | null): string {
  if (i != null) return `점검 중 · ${i + 1} / ${list.length}`;
  const stop = list.findIndex((x) => x.state === 'blocked'), none = list.filter((x) => x.state === 'none').length;
  return `${at} · ${stop >= 0 ? `${stop + 1} 번째에서 멈춤` : none ? `${none} 곳 받기 전` : '모두 통과'}`;
}
/** 줄마다 보이는 꼴: 재는 중(i)이면 앞은 결과 · i 는 돎 · 뒤는 빈 동그라미. 끝났으면 처음 막힌 줄까지 결과, 그 아래는 빈 동그라미 */
export function checkLooks(list: SeqLine[], i: number | null): CheckLook[] {
  const stop = list.findIndex((x) => x.state === 'blocked'), end = i ?? (stop >= 0 ? stop + 1 : list.length);
  return list.map((x, k) => (k < end ? SEQ_LOOK[x.state] : i != null && k === i ? 'run' : 'wait'));
}

/** 점검(시안 u4_4 · 팀장 12/02 16:38 B2): 순서 점검 일곱 줄을 위에서부터 한 줄씩 재고, 처음 막힌 줄에서 멈춰 그 아래에 까닭과 할 일(proto u2_4 결).
 *  시뮬 · 데모 · 실제가 같은 줄 · 같은 자리(데모 = 실제). 시뮬이 재지 않는 Wi-Fi 만 같은 자리 회색. 「점검 하기」 = 목록 다시 받기 + 위에서부터 다시 잼(로봇 명령 없음) */
/** 점검 중(정비 칸 · GET /robots/availability MAINTENANCE) 로봇의 지금 정비 칸: 관제 타일 · 목록 「점검 중」 과 같은 판정(availOnRun · 임무 중이면 없음) */
function useMaint(c: Ctx, r: Robot): Job | null {
  const job = availOnRun(useAvail(c.cancel)?.get(r.id), runOn(r, rt.get(r.id).state))?.job;
  return job?.kind === 'maint' ? job : null;
}
/** 점검 중 한 줄 작은 글: 「정비 · 15:30 까지」(끝 시각은 이 브라우저 시각 · 읽지 못하면 뺌) */
export const maintNote = (j: Job) => { const d = j.until ? new Date(j.until) : null, t = (n: number) => String(n).padStart(2, '0');
  return [j.text, d && !Number.isNaN(d.getTime()) ? `${t(d.getHours())}:${t(d.getMinutes())} 까지` : ''].filter(Boolean).join(' · '); };
/** 점검 중 표시 글(G25 점검 중 = 쉐이딩 · 새 단추 없음) */
export const MAINT_WORD = '점검 중';
/** 조종권 없는 총괄에게 「측정」 이 회색인 까닭 */
export const MEAS_LOCK = '조종권을 받으면 잴 수 있습니다';
/** 점검 v2(팀장 12/08 18:54 시안 B2-robot-v2 「가」 셋): 서버 · foothold-robot 두 줄 = 「연결」 한 줄(판정은 둘 중 나쁜 쪽), 센서 줄 아래 네 흐름 값,
 *  「상세」 탭 뺌(최근 일 바로 아래) · 「다시 점검」 은 머리 오른쪽 · 「측정」 은 「움직여 재기」(조종권 없으면 회색 잠금). 판정 · 동작은 그대로(seqLines · start) */
export function joinLink(list: SeqLine[]): SeqLine[] {
  const sv = list.find((x) => x.key === 'server'), ag = list.find((x) => x.key === 'agent');
  if (!sv || !ag) return list;
  const bad = sv.state === 'blocked' ? sv : ag.state === 'blocked' ? ag : null;
  const one: SeqLine = { key: 'server', name: '연결', state: bad ? 'blocked' : sv.state === 'ok' && ag.state === 'ok' ? 'ok' : sv.state === 'ok' ? ag.state : sv.state,
    value: bad === ag ? ag.value : sv.value, why: [sv.why, ag.why].filter(Boolean).join(' · '), sub: `foothold-robot ${ag.value}`, ...(bad?.fix ? { fix: bad.fix } : {}) };
  return list.flatMap((x) => (x.key === 'server' ? [one] : x.key === 'agent' ? [] : [x]));
}
/** 센서 줄 아래 네 흐름 값(옛 3D 위 「센서 흐름」 표를 이 줄로 옮김) */
const SENS_V2: [string, string, string][] = [['cam_fps', '앞 카메라', 'fps'], ['lidar_hz', '라이다', 'Hz'], ['depth_fps', '깊이', 'fps'], ['imu_hz', 'IMU', 'Hz']];
export const MEAS_V2 = '움직여 재기';
export const NOT_RECEIVED = '미수신';
export const EVENTS_NONE = '최근 일 없음';
type LiveState = NonNullable<ReturnType<typeof rt.get>['state']>;
/** 점검 센서 줄 아래 한 줄 = [자세 · 장치 · 위치] 이름과 값(옛 detail.tsx 자세 · 장치 · 위치 줄과 같은 값). 값이 없으면 「미수신」 */
export function checkExtra(r: Robot, s: LiveState | null, tree: Parameters<typeof floorsOf>[0]): [string, string][] {
  const info = r.unknown ? null : pickInfo(r.sim && r.robotInfo ? { ...r, sim: false } : r), v = info?.v ?? null;
  const pose = v ? [`roll ${sdeg(v.roll) ?? NOT_RECEIVED} · pitch ${sdeg(v.pitch) ?? NOT_RECEIVED}`, v.code != null && v.code !== 0 ? `상태 번호 ${v.code}` : '', info?.via ?? ''].filter(Boolean).join(' · ') : '';
  const devices = r.unknown ? [] : s ? s.devices ?? [] : r.devices ?? [];
  const bad = devices.filter((x) => x.state !== 'OK' || (x.status_code && x.status_code.level !== 'OK'))
    .map((x) => [x.label, (DEVICE[x.state] ?? DEVICE.ERROR).text, x.status_code?.raw != null && x.status_code.level !== 'OK' ? `상태 코드 ${x.status_code.raw}` : ''].filter(Boolean).join(' '));
  const loc = r.unknown ? null : s ? s.location : r.location ?? null, p = floorsOf(tree).find((x) => x.floor.id === loc?.floor_id);
  const xy = loc && loc.x != null && loc.y != null ? `${p ? `${p.building.name} ${floorName(p.floor.name)} · ` : ''}x ${loc.x.toFixed(1)} · y ${loc.y.toFixed(1)} m` : '';
  return [['자세', pose || NOT_RECEIVED], ['장치', bad.length ? bad.join(' · ') : devices.length ? DEVICE.OK.text : NOT_RECEIVED], ['위치', xy || NOT_RECEIVED]];
}
function Check({ c, r, meas, measLock = '' }: { c: Ctx; r: Robot; meas?: NonNullable<D['measure']> | null; measLock?: string }) {
  useRt();
  const [lockWhy, setLockWhy] = useState(false);
  const mineOrAdmin = r.owner === c.user.id || c.user.role === 'ORG_ADMIN';
  const st = rt.get(r.id).state, list = joinLink(seqLines(r, rt.link().at === 'open', st, useSimLook()(r), rt.link().latencyMs));
  const [sub, setSub] = useState<'list' | 'meas'>('list');
  const [run, setRun] = useState<{ at: string; i: number | null }>(() => ({ at: hhmm(), i: null }));
  const stopAt = list.findIndex((x) => x.state === 'blocked');
  useEffect(() => {
    if (run.i == null) return undefined;
    const i = run.i, t = window.setTimeout(() => setRun(i === stopAt || i >= list.length - 1 ? { at: hhmm(), i: null } : { at: run.at, i: i + 1 }), CHECK_STEP_MS);
    return () => window.clearTimeout(t);
  }, [run.i, stopAt]);   // eslint-disable-line react-hooks/exhaustive-deps
  const start = () => { if (run.i != null) return; c.refresh(); setSub('list'); setRun({ at: run.at, i: 0 }); };
  const looks = checkLooks(list, run.i), maint = useMaint(c, r);
  const live = r.online && !r.unknown, mx = live ? (st?.metrics as Record<string, number | null | undefined> | null | undefined) : null;
  const sens = SENS_V2.map(([k, n, u]) => { const v = mx?.[k]; const ok = typeof v === 'number' && Number.isFinite(v) && v > 0;
    return <span key={k} data-u4-sens={k}><i className={ok ? '' : 'off'} />{n}<b>{ok ? `${Math.round(v * 10) / 10} ${u}` : '없음'}</b></span>; });
  // 옛 「상세」 의 자세 수치 · 장치 상태 코드 · 위치 좌표(Codex 19:19 4 절): 센서 줄 아래 작은 회색 한 줄 · 값이 없으면 「미수신」
  const extra = checkExtra(r, live ? st ?? null : null, useTree(c.cancel).tree);
  return <div className="pane2 chk v2" style={{ position: 'absolute', inset: '0', padding: '22px 8px 8px' }} aria-label="점검" data-u4-tab="check" data-u4-check-run={run.i != null || undefined}>
    <div className="row u4-check-tools" style={{ padding: '0 18px 12px' }}><span className="ttl">점검</span>
      <span className="mu2" style={{ fontSize: '13px' }} role="status" data-u4-check-head>{mineOrAdmin ? checkHead(list, run.at, run.i) : ''}</span>
      <span className="chkact">
      {/* 움직여 재기(옛 「측정」): 조종권이 없으면 같은 자리 회색 잠금 · 누르면 까닭 한 줄(숨기지 않음) */}
      {meas ? <span className="meas" data-u4-measure data-open={sub === 'meas' || undefined}><button type="button" className="btn" aria-expanded={sub === 'meas'} onClick={() => setSub(sub === 'meas' ? 'list' : 'meas')} data-u4-meas-open>{MEAS_V2}</button></span>
        : measLock && <span className="meas" data-u4-measure="lock"><button type="button" className="btn" aria-disabled="true" title={measLock} onClick={() => setLockWhy(!lockWhy)} data-u4-meas-open><Lock />{MEAS_V2}</button></span>}
      <button type="button" className="btnp chkgo" disabled={run.i != null || !mineOrAdmin} aria-busy={run.i != null || undefined} onClick={start} data-u4-recheck>
        {run.i != null && <svg className="ic" viewBox="0 0 24 24" style={{ width: '16px', height: '16px' }}>{CHECK_IC.run}</svg>}{run.i != null ? '점검 중' : '다시 점검'}</button></span></div>
    {lockWhy && !meas && measLock && <p className="chkwhy" role="status" data-u4-meas-lock>{measLock}</p>}
    {sub === 'meas' && meas ? <Measure m={meas} /> : !mineOrAdmin ? <p className="mu" style={{ padding: '0 18px' }} data-u4-check-none>내 담당 로봇만 점검할 수 있습니다 · 이 로봇은 요약만 보입니다.</p>
      : <><div data-readycheck-list>{maint && <div className="r maint" data-check="maint" data-u4-maint title="정비 일정 칸 안입니다. 이 동안 임무를 맡지 않습니다.">
          <span style={{ color: 'var(--mu2)' }}><svg className="ic" viewBox="0 0 24 24" style={{ width: '20px', height: '20px' }}>{IC.wrench}</svg></span>{MAINT_WORD}<small>{maintNote(maint)}</small></div>}
        {list.map((x, k) => { const lk = looks[k], shown = lk !== 'wait' && lk !== 'run';
        return <Fragment key={x.key}><div className={`r ${lk}`} data-check={x.key} data-state={shown ? x.state : lk} title={shown ? x.why : undefined}>
          <span style={{ color: CHECK_TONE[lk] }}><svg className="ic" viewBox="0 0 24 24" style={{ width: '20px', height: '20px' }}>{CHECK_IC[lk]}</svg></span>
          <span className="rn">{x.name}{x.sub && <em data-u4-check-sub>{x.sub}</em>}{x.key === 'sensors' && <><span className="sens" data-u4-sens-row>{sens}</span>
            <span className="sx" title={extra.map(([k, v]) => `${k} ${v}`).join('  ')} data-u4-check-extra>{extra.map(([k, v]) => <span key={k} data-u4-extra={k}>{k}<b>{v}</b></span>)}</span></>}</span>
          <small>{lk === 'run' ? '재는 중' : shown ? x.value : ''}</small></div>
          {lk === 'bad' && x.fix && <p className="chkwhy" data-check-fix={x.key}>{x.fix}</p>}</Fragment>; })}</div>
        <div className="chkev"><div className="chkevh">최근 일</div><div className="u4-events"><RecentEvents robot={r.id} cancel={c.cancel} open code merge empty={<p className="chkev0" data-u4-events-none>{EVENTS_NONE}</p>} /></div></div></>}
  </div>;
}
/** 고정 속도 측정(조정 18:36 · 총괄만): 점검 칸 머리 「측정」 → 이 칸 안 보기(상세와 같은 자리 · 표를 덮지 않음). 옆 속도 단추 넷 · 마지막 한 줄 · 「JSON 받기」 = 이 탭 메모리의 마지막 20 개 */
export const MEAS_HOW = '정한 옆 속도로 10 초 동안 걷게 하고 보낸 명령 수를 남깁니다.';
function Measure({ m }: { m: NonNullable<D['measure']> }) {
  const save = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(measLog(), null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `measure-${Date.now()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const whys = [...new Set(MEAS_VY.map((v) => m.why(v)).filter(Boolean))];
  return <section className="measpane" role="group" aria-label="측정" data-u4-meas-pane>
    <div className="kv"><span>옆 속도</span><span className="v">
      {MEAS_VY.map((v) => { const why = m.why(v); return <button key={v} type="button" className="btn" disabled={!!why || (!!m.now && m.now.end == null)} title={why || undefined} onClick={() => m.start(v)} data-u4-meas={v}>vy {v > 0 ? '+' : '−'}{Math.abs(v).toFixed(2)}</button>; })}
    </span></div>
    <div className="kv"><span>마지막 측정</span><span className="v">{m.now ? <span className="mono" role="status" data-u4-meas-line>{measLine(m.now)}</span> : <span className="mu2">아직 없음</span>}</span></div>
    <div className="kv"><span>기록</span><span className="v"><button type="button" className="btn" onClick={save} data-u4-meas-json>JSON 받기</button><small>이 창에서 잰 마지막 20 개 · 관절 · IMU · 오도메트리 자동 기록</small></span></div>
    <p className="chkwhy" data-u4-meas-how>{whys.length ? <span data-u4-meas-why>{whys.join(' · ')}</span> : MEAS_HOW}</p>
  </section>;
}
function Body({ c, r, d, can, see = false, o }: { c: Ctx; r: Robot; d: D; can: boolean; see?: boolean; o: Look }) {
  const { l, s, mine } = d;
  const [tab, setTab] = useState<Tab>(takeFirstTab);
  useEffect(() => { const on = (e: Event) => { const t = (e as CustomEvent<Tab>).detail; if (t) setTab(t); }; addEventListener('fh:u4-tab', on); return () => removeEventListener('fh:u4-tab', on); }, []);
  const [cameraLive, setCameraLive] = useState(false);
  const { view, fs, zoom, setZoom, go, setGo } = o;
  const [recallRear, setRecallRear] = useState(false);
  // 확대 큰 칸 앞 카메라 ↔ 뒤 3D(시뮬 · 데모): 「카메라」 누름으로 맞바꿈. 옛: 시뮬 · 데모는 큰 칸이 늘 뒤 3D 라 큰 칸이 이미 카메라 자리(vw = rgb)면 누름이 아무 일도 안 함(팀장 12/05 20:56)
  const [camBig, setCamBig] = useState(false);
  const setView = (next: View) => { setRecallRear(false); setCamBig(false); o.setView(next); };
  const pickRef = useRef<(v: View) => void>(() => {});   // 1~4 키 · 보기 단추 = 작은 칸 고르기(아래 subV 를 셈한 뒤 채움)
  const [aligning, setAligning] = useState(false);   // 지도 위치 맞추기 칸(보기 칸 안 · W68). 큰 보기 · 다른 탭이면 닫음
  useEffect(() => { if (zoom || tab !== 'drive') setAligning(false); }, [zoom, tab]);
  // 메인 칸 확대(팀장 11-28 17:33 · 시안 밖 · 새로 그림): 더블클릭 · Esc · 「돌아가기」. 브라우저 전체 화면이 아니라 무대 안에서 제자리 → 무대 전체로(FLIP · transform 만)
  const viewsEl = useRef<HTMLDivElement>(null), from = useRef<DOMRect | null>(null);
  const flip = (on: boolean) => { if (viewsEl.current) from.current = viewsEl.current.getBoundingClientRect(); if (!on) setRecallRear(false); setZoom(on); };
  useLayoutEffect(() => {
    const el = viewsEl.current, a = from.current; from.current = null;
    if (!el || !a || typeof el.animate !== 'function' || matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
    const b = el.getBoundingClientRect(); if (!b.width || !b.height) return;
    el.animate([{ transformOrigin: '0 0', transform: `translate(${a.left - b.left}px,${a.top - b.top}px) scale(${a.width / b.width},${a.height / b.height})` }, { transformOrigin: '0 0', transform: 'none' }],
      { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }, [zoom]);
  useEffect(() => { if (tab !== 'drive') { setZoom(false); setRecallRear(false); } }, [tab]);
  const [keysOn, showKeys, hoverKeys] = useKeyShow(mine, zoom);
  const peekNeed = useRef(() => {});   // peekNeed 는 아래(까닭 계산 뒤)에서 채움
  // 조종권 없이 이동 키(방향키 · W S A D) · 걷기 모드 키(Shift+숫자)를 누르면 섬 펼침. Space(정지) · 보기 숫자 키는 그대로 · 입력은 로봇에 보내지 않음(useServerDrive 가 mine 일 때만 보냄)
  useEffect(() => {
    if (mine || tab !== 'drive') return;
    const k = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.code === 'Space' || typing(e.target)) return;
      if ((!e.shiftKey && DRIVE_KEY[keyCode(e.code)]) || gaitKey(e)) peekNeed.current();
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [mine, tab]);   // 키 안내: 큰 보기에서 조종하는 동안만 3 초 뒤 숨김(팀장 01:06 · 02:50 「보통 로봇 탭은 늘 보임」)
  useEffect(() => {
    if (!go) return;
    setGo(null); setTab('drive'); o.setView('rgb'); o.setPick(null); setRecallRear(go === 'recall');
    if (!zoom) flip(true);
  }, [go]);
  useEffect(() => {
    if (!zoom) return;
    const esc = (e: KeyboardEvent) => { if ((e.key === 'Escape' || e.code === 'Escape') && !field(e.target)) flip(false); };
    addEventListener('keydown', esc); return () => removeEventListener('keydown', esc);
  }, [zoom]);
  const zoomDbl = (e: { target: EventTarget | null }) => { if ((e.target as Element | null)?.closest?.('[role="button"], button, a, input, select')) return; flip(!zoom); };
  // 왼쪽 3D 칸 전체 화면(팀장 12/06 04:32 · 발표용): 오른쪽 칸 큰 보기(flip · zoomDbl)와 같은 길. 두 번 누름 · Esc · 「돌아가기」 로 돌아옴. 3D 조작 · 보던 시점은 Stage 그대로(확대만)
  const { el: stageEl, big: stageBig, set: bigStage, setBig: setStageBig, dbl: stageDbl } = useBigView();
  useEffect(() => { if (zoom || tab !== 'drive') setStageBig(false); }, [zoom, tab]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 숫자 = 보기 단추 차례(1 카메라 · 2 라이다 · 3 깊이 · 4 지도 · 고정 · W114). Shift+1~4 는 걷기 모드라 수정 키 없을 때만 · 글 입력칸이면 무시
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.repeat || field(e.target)) return;
      const v = VIEW_KEY[e.code]; if (!v) return;   // 지도 없어도 4 키(지도) = 빈 3D 공간(팀장 12/05 22:00 · 옛 W48 · W114 잠금 뺌)
      e.preventDefault(); pickRef.current(v);
    };
    addEventListener('keydown', down); return () => removeEventListener('keydown', down);
  }, []);
  const [pending, setPending] = useState<{ id: string; action: ScreenAction['action'] } | null>(null);
  // 지나가는 알림 한 자리 = 알림 섬(W111 · 팀장 21:52): say(옛 조이스틱 칸 위 글) · 말하기 답(옛 3D 칸 왼쪽 위 꼬리표 · 말풍선) · pushIsland(넘기기 완료 등)
  const [inote, flashNote0] = useIslandPeek<IsleFlash>();
  // 지나가는 안내는 우선순위대로(holdNotes · Codex VERIFY-SWEEP-F3F6 2 차). 모드 「바꾸는 중」 은 아래 gaitWait 상태 줄(3 차)
  const show = useRef(flashNote0); show.current = flashNote0;
  const gaitHold = useMemo(() => holdNotes<IsleFlash>((n, ms) => show.current(n, ms)), []);
  const flashNote = (n: IsleFlash, ms: number) => gaitHold.note(n, ms);
  useEffect(() => () => gaitHold.stop(), []);   // eslint-disable-line react-hooks/exhaustive-deps
  useIslandPush(r.id, (n) => flashNote(n, n.ms ?? (n.tone === 'done' ? ISLAND_DONE_MS : SAY_MS)));
  // 머리줄 STOP · 모두 정지 결과(W118 · mai 00:56): 이 섬 한 줄로(App 이 카드 대신 넣음). 풀릴 때까지 남길 줄(data-persist)이 있으면 남고, 아니면 글이 바뀐 뒤 TOAST_MS 동안
  const feedLines = useIslandFeedLines(), feedSig = feedLines.map((e) => lineText(e)).join('\u0001'), [feedOpen, setFeedOpen] = useState(false);
  useEffect(() => { if (!feedSig) { setFeedOpen(false); return undefined; } setFeedOpen(true); const t = window.setTimeout(() => setFeedOpen(false), TOAST_MS); return () => clearTimeout(t); }, [feedSig]);
  const feedOn = feedLines.length > 0 && (feedOpen || feedLines.some(holdsLine));
  // 정지 결과 밖의 줄(W126 · 다른 로봇 세움 · 조종권 회수 · 재개 결과 등 App 머리줄 알림): 정지 줄은 정지 한 줄, 나머지는 제 단계 줄로(같은 섬 · 같은 줄 부품)
  const isStopFeed = (e: ReactElement) => { const p = e.props as Record<string, unknown>; return p['data-stop-band'] !== undefined || p['data-sim-stop-band'] !== undefined; };
  const feedStops = feedLines.filter(isStopFeed), feedRest0 = feedLines.filter((e) => !isStopFeed(e));
  // 이 로봇의 정지 잠금 알림(W184 · 종 history.tsx data-latch-note): 잠금 한 줄(LATCH_LINE)이 떠 있으면 그 줄이 알림 두 줄로 커졌다 돌아옴(같은 말 한 곳 · 「조종 시작」 단추 자리 그대로)
  const latchFeed = feedOn ? feedRest0.find((e) => (e.props as Record<string, unknown>)['data-latch-note'] === r.name) : undefined, latchText = latchFeed ? lineText(latchFeed) : '';   // 할 일은 「조종 시작」 하나(팀장 11/30 · 내 조종권이어도 섬 · 아래 단추 모두 「조종 시작」 · Codex UI3 1)
  const feedTone: IslandTone | null = !feedOn ? null : feedStops.length ? 'stop' : isleTop(feedRest0.map((e) => { const t = feedLineTone(e); return t === 'info' ? null : t; }));
  // 조종 입력 끊김(W115 · 팀장 23:15 · 23:29): 서버가 입력 없음 5 초 · 화면 연결 끊김으로 조종을 끝냄 = 경고 한 번 · 종에 남김. 로봇은 선 채(정지 잠금 아님) · 다시 하려면 「조종 시작」
  const cutSeen = useRef(l.cut ?? 0);
  useEffect(() => { const n = l.cut ?? 0; if (n === cutSeen.current) return; cutSeen.current = n; pushIsland(r.id, { tone: 'warn', title: l.cutWhy === 'link' ? DRIVE_RELINK : DRIVE_CUT, ms: ISLAND_WARN_MS, bell: true }); }, [l.cut]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 화면을 떠나 그 자리에 세움(A3 · W118 팀장): 머리줄 빨간 상자(App 띠) 대신 이 섬에 경고 한 번 · 종에 남김. 돌아와 화면이 보일 때 냄(숨은 동안 펼친 시계가 다 가지 않게) · 낸 뒤 띠 목록에서 뺌
  const leftMe = rt.left().find((x) => x.robot === r.id), hiddenSaid = useRef(false);   // hiddenSaid = 이번 일을 섬이 말함 → 같은 일의 입력 0 글(SD_NOTE.hidden) · 돌려놓음 글(HIDDEN_BACK)은 경고가 접힌 뒤에도 다시 쓰지 않음(다시 조종하면 풀림)
  useEffect(() => { if (mine) hiddenSaid.current = false; }, [mine]);
  useEffect(() => {
    if (!leftMe) return undefined;
    const go = () => { if (document.visibilityState === 'hidden') return; hiddenSaid.current = true; const run = !!leftMe.run; pushIsland(r.id, { tone: 'warn', title: HIDDEN_STOP(r.name, run), ms: ISLAND_WARN_MS, bell: true, bellSub: run ? HIDDEN_RUN_WHY : HIDDEN_WHY, bellKey: `left-${r.id}-${leftMe.n}` }); /* 한 줄 「K 세움 · 화면 벗어남」(임무 쪽 「 · 재개로 이어 가기」) · 긴 까닭은 종에만(W128) */ rt.dismissLeft(r.id); };
    go(); document.addEventListener('visibilitychange', go); return () => document.removeEventListener('visibilitychange', go);
  }, [leftMe?.n]);   // eslint-disable-line react-hooks/exhaustive-deps
  const noMapR = useRef(false);   // 그릴 지도 없음(아래 noMap) · 숫자 키 처리기가 본다
  const [modeAsk, setModeAsk] = useState<GaitName | null>(null);   // 시안 u4_7 「걷기 모드를 X 로 바꿀까요?」 창 · 고른 모드
  /** 시안 u4_10 「K 을 일으킬까요?」 창 · 일어서기만 잠금 풀기(unlockAsk)를 보낸다. 값 = 창을 연 때의 stop_gen(그 STOP 하나에만 · 검토 H1 11/28) */
  const say = (m: string) => { if (m) flashNote({ tone: 'caution', title: m, mark: 'why' }, SAY_MS); };
  // 시안 u4_3: 알아들은 말은 섬에 「「앉아」 알아들음」 + 답(6 초). 못 알아들음 · 거절 · 오류는 say 한 줄
  const voiceSay = (m: string) => { const g = voiceCard(m); if (!g) return say(m); flashNote({ tone: 'done', title: `「${g.h}」 알아들음`, sub: g.t, mark: 'voice' }, VOICE_CARD_MS); };
  const talk = useVoice(r.id, voiceSay, !r.sim, d.voiceGate);
  // 말하기(W100 · 팀장 18:59 「조종 전체 화면에서 말하기가 왜 빠졌나」): 서버 세션이 features.voice 를 주지 않으면 단추 자체가 사라졌음(dde47793 의 useVoiceOn 관문).
  //  이제 단추는 늘 두고(이 기기 설정에서 끈 때만 숨김), 서버가 말하기를 받지 않으면 누를 때 까닭 한 줄
  const voiceSrv = useSyncExternalStore(voiceFeature.sub, voiceFeature.get), voiceOn = useVoicePref();
  useEffect(() => { if (d.why && d.why !== DRIVE_CUT && d.why !== DRIVE_RELINK) say(d.why); }, [d.why]);   // 끊김은 pushIsland 경고 한 번(W115)   // STOP 안내는 말풍선(d.notes) 한 곳만 · 글은 U4_STOP_NOTE(로봇 그림 왼쪽 위 · Codex a93b9c18 P2)
  // 바꾸는 중(결과 기다림)은 지나가는 안내가 아니라 섬의 따로 된 상태 줄(gaitWait · BUTTON-SWEEP-1547 F3 · Codex VERIFY-SWEEP-F3F6 3 차):
  //  보내는 순간 생기고 결과 · 거절 · 조종권 놓음 · GAIT_WAIT_MS 시간 넘김(gait.tsx 가 ask 를 비움) 때 바로 사라진다. 다른 안내 · 경고와 겹쳐도 덮이지 않는다.
  //  결과 글(바꿨습니다 · 거절 · 못 받음 · 바꿀 수 없는 까닭)만 지나가는 안내(모드 결과 단계)로
  const gaitWait = d.gait.busy ? d.gait.msg : '';
  useEffect(() => { if (d.gait.msg && !d.gait.busy) gaitHold.note({ tone: 'caution', title: d.gait.msg, mark: 'why' }, SAY_MS, NOTE_RANK.mode); }, [d.gait.msg, d.gait.busy]);   // eslint-disable-line react-hooks/exhaustive-deps
  const res = s?.action_result;
  useActionSay(res, pending?.id ?? null, () => setPending(null), say);   // 결과 · 앞 단계(PREPARING) 글(app-lx 01:12)
  // W186: 접수 뒤 결과가 POSE_WAIT_MS 안에 오지 않으면 그 동작 이름 + 시간 넘김 한 줄(옛: 「서버 접수」 가 SAY_MS 뒤 결과 글 없이 사라짐)
  useEffect(() => { if (!pending) return undefined; const t = window.setTimeout(() => { setPending(null); say(actionTimeoutText(pending.action)); }, POSE_WAIT_MS); return () => clearTimeout(t); }, [pending]);   // eslint-disable-line react-hooks/exhaustive-deps
  /** 접수됨 = 결과가 올 때까지(최대 POSE_WAIT_MS) 섬에 남는 한 줄 · 결과 · 시간 넘김 글이 같은 자리를 바꿈 */
  const accepted = (id: string | undefined, action: ScreenAction['action']) => { setPending(id ? { id, action } : null); gaitHold.note({ tone: 'caution', title: ACT_WAIT, mark: 'why' }, POSE_WAIT_MS, NOTE_RANK.accept); };
  const rl = useRobotLine(r.id, c.user.id), line = tab === 'drive' ? rl : null;   // 시안 u11_2 ~ u11_5 한 줄. 뜨면 아래 옛 글은 비켜 섬
  // 시안 u11_5: 서버와 실시간이 끊기거나 거절되면 연결 칸 = 「서버 연결 안 됨」(노랑). 덧말 「현장 Wi-Fi」 는 줄 값이 없어 비움(지어내지 않음)
  // 덧말 ms = 로봇 왕복(3D 칸 왕복 칩 · 펼친 표와 같은 rttOf · D6). 브라우저 소켓 지연과 섞지 않음 · 없으면 덧말 비움(「끊김 없음」 · 「연결 없음」 두 말 없음 · W124)
  const link = rt.link(), cut = link.at === 'lost' || link.at === 'denied';
  const online = s?.connection === 'ONLINE';
  // W121(팀장 12/01 01:06 · 끊긴 뒤 배터리 29 % 가 살아 있는 값처럼 보임): 실시간 칸(왕복 · 모드 · 배터리 · 관절 · 걷기 · 센서 흐름)은 live 일 때만 값.
  //  live = 로봇 연결(online · state.connection) 이고 서버 실시간도 열림(!cut · 머리 연결 칸 「서버 연결 안 됨」 과 같은 조건). 아니면 마지막 값을 지우고 「없음」 · 「모름」(새 타이머 없음)
  const live = online && !cut, rtt = live ? rttOf(s) : null, ms = rtt != null ? `${Math.round(rtt)} ms` : '';
  const now = rt.now(), fresh = !!s && live && now - l.stateAt < REPORT_STALE_MS;
  // 모형 자세(12/03 팀장 04:58): 관제 타일 · 큰 보기와 같은 추적기의 마지막 받은 자세. 묵어도(fresh 아님) 선 자세로 되돌리지 않음 · 끊김은 섬 「신호 약함」 으로만
  const shown = poseLast(r.id);
  const pose = go2Pose(s, fresh), att = attOf(s, fresh), temps = go2Temps(s, fresh, s ? (now - l.stateAt) / 1000 : 0);
  const entering = live ? gaitEntering(s) : null;   // 저수준으로 일어서는 3.5 초: 「START 준비 중」(팀장 15:29 · gait.tsx gaitEntering)
  const gaitNow = live ? gaitShown(s, r.id) : null, modeName = entering ? GAIT_ENTERING(entering) : gaitNow ? GAITS.find((x) => x.g === gaitNow)?.name : null, mode = modeName ?? GAIT_UNKNOWN;
  // 칩 덧글: 다리 쥔 쪽(control)을 알면 그 값(순정 · 저수준), 모르면 비움(「Classic · 모드 확인 못 함」 · 「모름 · 모드 확인 못 함」 처럼 같은 말 두 번이 되지 않게 · GUARD eb38dd29 nit · GUARD bf53a6ee W120)
  const ctl = live ? s?.control : null, ctlNote = ctl === 'FACTORY' || ctl === 'LOWLEVEL' ? controlText(ctl, gaitNow) : '';   // 걷기 모드(gaitShown: 연결 중 로봇이 보고한 값만 · 보고 없음 · 끊김 = 「모름」 · 지어내지 않음 · W115 · app-lx 23:57) · Shift+1~4 는 useServerDrive
  const tune = useTuneSettings(), keyPos = tokStick(d.on ? (d.on.split('+') as Tok[]) : [], tune, !!d.sim);   // 누른 키 → 화면 손잡이 자리(보내는 식과 같은 teleop keyStick)
  // 총괄이 회수로 쥔 남의 실기 · 서버 조종 허용 꺼짐: 조종권 · 돌려주기는 그대로, 이동 · 동작은 막고 까닭(server_drive_blocked · Codex P2 400be3ff)
  const adminGate = c.user.role === 'ORG_ADMIN' && r.owner !== c.user.id && mine && !r.sim && !r.serverDrive ? lentBlocked(r) : '';
  const borrower = r.owner !== c.user.id && c.user.role !== 'ORG_ADMIN';
  // 같은 관문으로 「다시 시작」(일어서기) · Damping · 걷기 모드도 막음 · 정지 · 돌려주기는 그대로(Codex P2 0b3264b4 · 05 API 실기 조종 규칙)
  const lentWhy = (borrower && mine && !r.sim ? lentBlocked(r) : '') || adminGate;   // 허가로 쥔 사람 · 실기 관문 닫힘: 패널은 그대로, 까닭만 패널 안(lead 07:52)
  const modeTap = () => (d.gait.scan ? say(SCAN_GAIT_LOCK) : noGait ? say(NO_GAIT) : !mine ? say(MODE_NEED_DRIVE) : lentWhy ? say(lentWhy) : openMode());
  const noGait = !!d.gait.avail && !d.gait.avail.length;   // 쓸 수 있는 모드 빈 목록 = 바꾸기 꺼짐 · 까닭
  const sim = useSimLook()(r), demo = robotKind(r, useContext(Demo).has(r.id)) === 'demo', left = minutesLeft(s?.battery);
  const [stageView, setStageView] = useState<StageView>('front');   // 무대 시점: 기본 앞(팀장 11/30 17:24 「기본 시점은 앞」 · W95) · 뒤따라 보기는 고를 때만
  // 화면 가득은 보던 시점(앞 · 뒤) 그대로 확대만 하고 돌아와도 그 시점(팀장 12/07 02:10 「카메라 그대로 확대만」 · 옛 뒤 2 m 전환 뺌)
  const soc = cut || (s && !online) ? null : s?.battery?.soc ?? (sim ? null : r.battery);   // W121: 끊기면(서버 끊김 · 로봇 state 가 OFFLINE) 마지막 값 대신 「없음」 · 첫 state 전은 목록 값 그대로
  const hotJ = temps && temps.hot >= 0 ? temps.joints[temps.hot] : null;
  const holder = holderOf(r), who = /* 실시간 lease 를 받았으면 그 값(null 포함 · 낡은 목록 RUN 을 쓰지 않음 · A3 22:50) */ holder?.type === 'USER' ? (holder.id === c.user.id ? (mine ? '나' : otherScreen(true)) : holder.name || NONE) : EMPTY;
  const a = s?.applied ?? null, sp = s?.speed;
  const moving = live && sp != null && sp >= WALK_MIN_SPEED;   // 관제 타일과 같은 문턱(proto/u5 WALK_MIN_SPEED)
  const located = online && s?.location?.x != null, aligned = located && !!onMap(s?.location);   // 위치는 오는데 floor_id 없음 = 지도 위치 맞추기 전
  // 바닥 점 흐름 = 서버 state.applied [0] vx(앞 m/s) · [1] vy(왼 m/s) · [2] wz(왼쪽 돎 rad/s) · 연결(ONLINE)일 때만(측정 속도 칸은 아직 계약에 없음 · 조정 23:56)
  const drive = a && live ? { v: a[0] ?? 0, side: a[1] ?? 0, turn: a[2] ?? 0 } : null;
  // 바닥 표시: 관제 타일과 같은 판정(proto/u5 useAvail · GET /robots/availability state CHARGING / MAINTENANCE). 충전이면 관절값이 없을 때 엎드림
  const avs = useAvail(c.cancel), av = availOnRun(avs?.get(r.id), runOn(r, s)), pad: PadKind | null = av?.charging ? 'charge' : av?.job?.kind === 'maint' ? 'maint' : null;
  // 관절값이 없을 때 엎드림으로 그릴지 = 관제 타일과 같은 함수(proto/u5 lying: 충전 > 자세 보고 > 상태). 모형 · 아래 두 글이 이 하나를 따른다
  const down = tileLying({ x: r, act: actOf(r, false), charging: !!av?.charging });
  // 글도 모형과 같은 차례: 관절값이 오면 모형은 그 값대로라 자세 보고(LYING)만, 없으면 관제 타일 판단(down)
  const lie = pose ? s?.posture?.state === 'LYING' : down;
  const simStock = r.sim === true, posture = s?.posture?.state;
  const postureBusy = s?.posture_result?.status === 'RUNNING';
  const heldSimPose = simStock && posture === 'TRANSITIONING' && !postureBusy && res?.status !== 'RUNNING'
    && (postureHalted(s) || res?.status === 'FAILED');
  const walk = moving ? `걷는 중 · ${sp.toFixed(1)} m/s ${a && a[0] < 0 ? '뒤로' : a && Math.abs(a[1] ?? 0) > Math.abs(a[0] ?? 0) ? '옆으로' : '앞으로'}`
    : !live ? GAIT_UNKNOWN : (simStock ? heldSimPose : postureHalted(s)) ? POSTURE_HALTED : (pad === 'charge' ? '충전 중 · ' : '') + (lie ? '엎드림' : s?.posture?.state === 'SITTING' ? '앉아 있음' : pose || sp != null || s?.posture?.state === 'STANDING' ? '서 있음' : GAIT_UNKNOWN);   // 시뮬은 순정 동작 재생 중 붙잡힌 자세(heldSimPose · 8830 51458745a)만 「멈춤」
  // W124(mai 01:39 · 「걷기 보고 없음」 은 읽히지 않음): 끊김 · 자세 보고 없음 = 회색 「모름」 한 낱말, 연결 중이면 자세 이름(서 있음 · 앉아 있음 · 엎드림)
  const walkNone = walk === GAIT_UNKNOWN, walkTxt = walkNone ? EMPTY : walk;   // W133(mai 03:56): 빈 상태 글 없음 = 「–」(걷기 모드 칸 「모름」 은 W121 그대로)
  // 3D 관절 색(D4): 두 칸 · 시뮬 · 데모 · 실기 모두 jointHeat 하나 = 관절마다 주의 60 노랑 · 위험 70 빨강(관제 타일과 같은 색 · 팀장 11/30 12:54)
  const hot: Record<string, string> = heatPaint(jointHeat(temps?.joints));
  const ready = d.ready;
  // 시안 u4_9 정지됨 · u4_10 다시 시작 확인: 내 조종 중 로봇이 정지 잠김이면 정지 칸 자리에 「다시 시작」(잠금 해제) · Damping, 조종 줄 · 손잡이는 흐리게
  // 막기(.ctl · .deck dim)는 잠금 보고 그대로(locked), 「다시 시작」 · Damping 을 보이는 것은 정지 확인(latched · Codex P1-3)
  // 정지 잠금 한 원인 한 줄(팀장 12/03 07:25 그림 180~183): 실기 보고(출력 · 속도 · stop_applied)가 흔들리면 「정지 확인」 이 켜졌다 꺼져 섬이 빨강 「조종 시작으로 풀기」 ↔ 노랑 「정지 적용 확인 못 함」,
  //  단추가 나타났다 사라지고 상자 크기가 바뀌었음(8830 Go2 X 30 초 60 표본: 빨강 52 · 노랑 8). 같은 잠금 안에서 확인이 LATCH_STEADY_MS 넘게 끊길 때만 빈칸 줄 · 잠금이 풀리거나 새 잠금이면 바로
  const held = useStickyHeld(stopHeld(s), s?.connection === 'ONLINE' && s.latched === true ? `${r.id}|${s.stop_gen ?? ''}` : ''), gapNow = held ? '' : heldGap(s, r.sim === true);
  const locked = mine && online && s?.latched === true, latched = mine && held && releaseShown(s), lying = s?.posture?.state === 'LYING';
  // 연 창은 그때의 STOP 에만: 잠금이 다른 곳에서 풀리거나 세대(stop_gen)가 바뀌면 창 자체를 닫는다(숨기기만 하면 새 STOP 때 저절로 다시 뜸 · 검토 H1)
  // 「다시 시작」 · 걷기 모드 창은 연 때의 stop_gen · 조종권(lease)에 묶는다(robotact useRestartAsk · 폰 조종과 같은 규칙). 바뀌거나 조종권을 잃으면 창을 닫고,
  // 보내는 단추는 누르는 순간 저장소 값으로 다시 봐서 같을 때만 보낸다. 걷기 모드 창은 잠김과 무관(잠김이면 stop_gen 이 바뀌어 닫힘)
  const askOf = () => { const x = rt.get(r.id); return { mine: !!x.lease, latched: x.state?.latched, gen: x.state?.stop_gen, lease: x.lease }; };
  const restart = useRestartAsk(askOf), modeBind = useRestartAsk(() => ({ ...askOf(), latched: null }));
  const unlockBusy = d.unlockState === 'wait';   // 보낸 잠금 풀기의 답(잠금 풀림 보고) 전 = 눌림 · 다시 열지 않음
  // 조정 16:53 · 16:54: 「잠금 풀기」 · 「임무 재개」 = 단추 하나 「재개」(unlock → 풀림 보고 → 0 입력 → resume). 시뮬 · 데모 = 확인 창 없음(몸이 일어서지 않음 · lead 11/28 05:31),
  // 실기 = 「일으킬까요?」 창 그대로(사람 안전). 멈춘 임무가 없으면 풀기만. autoRes = 누른 때의 STOP 차례 · 시각(그 STOP 한 번에만 · 10 s 안)
  const noAsk = r.sim === true || r.demo === true || demo;
  // op = 풀린 뒤 보낼 임무 명령(재개 resume · 복귀 return). 실기 창은 누른 단추의 op 를 기억했다가 「일어서기」 때 그대로
  const [autoRes, setAutoRes] = useState<{ op: Op | 'none'; n: number | null; at: number; z0?: number } | null>(null), [, kick] = useState(0), askOp = useRef<Op | 'none'>('resume');   // none = 풀기만(「조종 시작」 · W95)
  // 「조종 시작」 한 흐름(아래 startGo): goPhase take = 받는 중 · unlock = 창에서 눌렀음 · goSent = unlock 보냄 · goFirst = 첫 보낸 시각 · goRef = 마지막으로 본 거절(at)
  const goPhase = useRef<'take' | 'unlock' | null>(null), goSent = useRef(false), goGen = useRef<number | null | undefined>(null), goFirst = useRef(0), goRef = useRef<string | null | undefined>(null), goAgain = useRef<number | null>(null);
  /** 조용히 다시 풀기 중(조정 21:58 · 에이전트 20389cd33): 로봇이 0.3 s 정지 유지 확인 전이면 STOP_UNCONFIRMED 로 거절 → 글 없이 GO_RETRY_MS 뒤 다시(GO_RETRY_FOR_MS 까지) */
  const goQuiet = goPhase.current === 'unlock' && goSent.current && s?.unlock_refused?.reason === 'STOP_UNCONFIRMED' && rt.now() - goFirst.current <= GO_RETRY_FOR_MS;
  /** 「조종 시작」 뒤 로봇이 아직 멈추지 않음(Codex 22:39 반려): 풀기는 보내지 않고 기다림 한 줄만(옛 「잠금을 푸는 중」 · 거절 글 대신) */
  const goWait = goPhase.current === 'unlock' && online && s?.latched === true && !stopHeld(s) && [LATCH_MOVING, ''].includes(heldGap(s, r.sim === true));
  const pausedOn = s?.run?.status === 'PAUSED';
  useEffect(() => { if (!mine || !pausedOn) return undefined; const t = window.setInterval(() => kick((k) => k + 1), 250); return () => clearInterval(t); }, [mine, pausedOn]);
  // 풀기 거절(서버 unlock 답 ok false)은 섬 한 줄로(팀장 14:34 6 · 10 · 12 d: 조용히 실패 금지 · 옛: rt notice 에만 남아 화면에 안 보임)
  const resumeNow = (op: Op | 'none' = 'resume') => { setAutoRes({ op, n: l.stop?.n ?? null, at: rt.now() }); d.unlockAsk((why) => { if (why) say(`${UNLOCK_FAIL} ${why}`); }); };
  /** 확인 창(복귀 · 재개 「일어서기」)을 보낼 수 없는 까닭(없으면 '') · 조용히 닫지 않고 이 줄을 섬에 */
  //  보내기 직전 최신 프레임의 정지 확인(날값 stopHeld)은 그대로 본다(안전 · u4unlockresume speed null). 다른 점: 옛 꼴처럼 창을 조용히 닫지 않고 까닭 한 줄 · 창은 열린 채 다시 누를 수 있음
  const unlockNo = () => { const x = rt.get(r.id); return lentWhy ? lentWhy : !x.lease ? TAKE_LATE : x.state?.latched !== true ? '' : !stopHeld(x.state) ? heldGap(x.state, r.sim === true) || UNLOCK_WAIT : ''; };
  const openRestart = (op: Op | 'none' = 'resume') => (lentWhy ? say(lentWhy) : unlockBusy ? undefined : noAsk ? (stopHeld(rt.get(r.id).state) ? resumeNow(op) : say(NOTHING_HELD)) : (askOp.current = op, restart.open()));
  // 멈춘 임무 재개(run.control resume · 임무 탭과 같은 길): 보낸 뒤 서버 답 · 상태 바뀜 전 = 눌림, 거절 = 까닭 글
  // 잠금 확인됨(latched) 또는 풀린 뒤(잠금 아님 보고) · 내 조종권 · 연결. 잠김 보고는 왔으나 정지 확인 전에는 없음
  // 재개는 잠금이 풀렸다는 보고(latched false) 뒤에만(05 API: resume 은 잠금을 풀지 않고 잠긴 채면 거절 · Codex P2). 잠긴 동안은 정지 줄에 다음 할 일만
  // 임무 칸(runOf: 목록 current_run + 실시간 진행)이 「임무 없음」 이면 멈춘 임무 단추 · 취소도 없음(팀장 11/30 02:48 30.png: 실시간 run PAUSED 만 남고 목록에 임무가 없을 때 단추가 떴음)
  // 임무 칸 = 목록 current_run(이름) · 목록이 아직 안 따라왔으면 실시간 state.run(끝나지 않은 것)으로 대신(목록 갱신이 rt 보다 늦어도 멈춘 임무 재개 단추를 잃지 않게 · app-design 03:22)
  const runNow = runOf(r, s?.run) ?? liveRun(s?.run), hasRun = !!runNow;
  const pausedRun = hasRun && mine && online && s?.run?.status === 'PAUSED' ? s.run : null, paused = pausedRun && s?.latched === false ? pausedRun : null, rq = l.runReq;
  // 보낸 때의 조종권(rev)이 바뀌면(다시 연결 · 새 lease) 「보내는 중」 을 풂(Codex b77e858c P2)
  const sentRev = useRef<number | null>(null);
  // 복귀 대상: 멈춘 임무 · 또는 내 조종권으로 도는 임무(GUARD 5d890ced 3 · 계약 RunControlOp return 「움직이는 중이면 pause 와 같은 관문」)
  const live1 = hasRun && s?.run && !RUN_END.has(s.run.status) && s.run.status !== 'PAUSED' && mine && online ? s.run : null, retRun = paused ?? live1;
  const returnBusy = !!retRun && rq?.op === 'return' && rq.run_id === retRun.run_id && (rq.phase === 'sending' || rq.phase === 'sent') && sentRev.current === l.rev;
  const resumeBusy = !!paused && rq?.op === 'resume' && rq.run_id === paused.run_id && (rq.phase === 'sending' || rq.phase === 'sent') && sentRev.current === l.rev;
  const resumeWhy = pausedRun && (rq?.op === 'resume' || rq?.op === 'return') && rq.run_id === pausedRun.run_id && rq.phase === 'rejected' ? runSay(rq.code ?? '', r.name) : '';
  // 새 중립(풀린 뒤 이 조종권으로 0 입력을 보냄 · rt neutral) 전에는 재개 꺼짐(05 API 재개 차례 · 에이전트 _safe · Codex 99003c5a P2)
  const resumeWait = paused && !(l.neutral && l.zeroed) ? RESUME_NEUTRAL : '';
  // 직접 조종 중 = 마지막으로 보낸 조종 명령이 0 이 아님(스틱 · 키를 누르는 중) → 멈춘 임무 단추를 접음. 명령은 조종 중 50 ms 마다 나가 상태 프레임이 없어도 250 ms 마다 다시 봄
  const driving = !!paused && !rt.lastCmd(r.id).zero;   // 0 명령을 실제로 보낸 뒤(Codex 44df44ae P2)
  // 재개를 보낸 때의 STOP 차례: 그 뒤 새 STOP 이 없으면 재개 거절이 옛 STOP 줄보다 먼저(Codex 44df44ae P2) · 새 STOP 이면 STOP 줄(b77e858c P1)
  // 다시 잠김(다른 콘솔 STOP 포함)이면 재개 거절보다 지금 잠금 · 정지 확인 줄이 먼저(Codex 62a9b905 P1 · 02 L60)
  const stopNewer = (l.stop?.n ?? null) !== (rq?.stopN ?? null);   // 보낸 때의 STOP 차례는 rt 재개 요청에(다시 마운트해도 같음 · reviewer 62a9b905)
  // 팀장 11/30 01:13: 조종권이 없을 때의 「재개」 · 「조종 받고 복귀」 · 「조종 받고 취소」(받기 + 그 일 합친 단추 · 실패 52 · 57)는 없앰.
  // 조종권이 없으면 위의 「조종 시작」 · 「조종권 회수」 하나만. 쥔 뒤 멈춘 임무가 있으면 아래 「임무 재개」 · 「… 복귀」 · 「임무 취소」
  const [askAbort, setAskAbort] = useState(false);
  // x = rt.run 덧붙임(resume_from: 이전 · 다음 지점 · ok: 서버 답 ok 뒤 한 번 · 조종 끝내기의 lease.release)
  const runGo = (op: Op, x?: Parameters<typeof rt.run>[4]) => { if (lentWhy) return say(lentWhy); if (resumeWait) return say(resumeWait); if (!resumeBusy && !returnBusy && paused) { sentRev.current = l.rev; rt.run(r.id, op, { run_id: paused.run_id }, false, x); } };
  /** 도는 임무의 복귀(멈추지 않은 채 · 풀린 뒤 0 입력 기다림 없음 · 서버가 pause 와 같은 관문) */
  const returnLive = (x?: Parameters<typeof rt.run>[4]) => { if (lentWhy) return say(lentWhy); if (!returnBusy && live1) { sentRev.current = l.rev; rt.run(r.id, 'return', { run_id: live1.run_id }, false, x); } };
  const resumeGo = () => runGo('resume');
  useEffect(() => {
    if (!autoRes) return;
    if (!mine || (!!l.stop && l.stop.n !== autoRes.n) ||   // 새 STOP = 다른 값으로 바뀐 기록만(풀린 뒤 기록이 비는 것은 새 STOP 아님 · Codex c856e6f4 P2)
      rt.now() - autoRes.at > AUTO_RESUME_MS || (s?.latched === false && (!pausedRun || autoRes.op === 'none'))) return setAutoRes(null);
    if (autoRes.op === 'none') return;   // 「조종 시작」 은 풀기만 · 멈춘 임무는 「임무 이어 가기」 로 따로(팀장 11/30 17:24 · W95)
    if (s?.latched !== false || !paused || resumeWait || resumeBusy || returnBusy) return;
    // 풀린 뒤 0 입력(조종 고리 CMD_MS)을 0.3 s 이상 보낸 다음 resume(에이전트 규칙 · app-lx 17:08 · fleetunlock 과 같은 값)
    if (autoRes.z0 == null) { setAutoRes({ ...autoRes, z0: rt.now() }); const t = window.setTimeout(() => kick((k) => k + 1), ZERO_HOLD_MS); return () => clearTimeout(t); }
    if (rt.now() - autoRes.z0 < ZERO_HOLD_MS) { const t = window.setTimeout(() => kick((k) => k + 1), ZERO_HOLD_MS - (rt.now() - autoRes.z0)); return () => clearTimeout(t); }
    setAutoRes(null); runGo(autoRes.op);
  });
  // 창은 잠금 보고(locked) 동안 열려 있음(팀장 14:34 12: 실기 정지 확인이 흔들리면 옛 latched(확인 포함) 조건으로 창이 떴다 사라졌음). 보내기는 아래 go 에서 확인(held) 뒤
  // 풀기를 보낸 뒤 로봇이 거절(state.unlock_refused · 예: 앉음 · 엎드림 POLICY_NOT_RUNNING)하면 까닭 한 줄(Jetson 원인 표 15:05 · 14:27 · 14:32 거절이 화면에 안 보였음)
  const refusedNow = autoRes && !goQuiet ? refusedText(s?.unlock_refused) : '';
  useEffect(() => { if (refusedNow) say(`${UNLOCK_FAIL} ${refusedNow}`); }, [refusedNow]);   // eslint-disable-line react-hooks/exhaustive-deps
  const askNow = restart.live && locked, modeNow = !!modeAsk && modeBind.live, [askWhy, setAskWhy] = useState('');
  useEffect(() => { if (!askNow) setAskWhy(''); }, [askNow]);
  useEffect(() => { if (modeAsk && !modeBind.live) setModeAsk(null); }, [modeAsk, modeBind.live]);
  const [modeKey, setModeKey] = useState<number | null>(null);   // Shift + N 으로 연 창(시안 u4_7 「Shift + 3 을 눌렀습니다.」) · 칩으로 열면 null
  /** 조종 뷰 칩 한 길(폰 gaitRef · askMode 와 같은 차례): 스캔 = 까닭 한 줄(LIST 03) · 모드 없음 · 조종권 없음 · 빌린 막음 = 까닭 한 줄 · 쓸 수 있으면 확인 창 · 아니면 press 가 까닭 */
  const gaitChip = (g: GaitName) => (d.gait.scan ? say(SCAN_GAIT_LOCK) : noGait ? say(NO_GAIT) : !mine ? say(MODE_NEED_DRIVE) : lentWhy ? say(lentWhy) : !d.gait.avail || d.gait.avail.includes(g) ? openMode(g, GAITS.findIndex((x) => x.g === g) + 1 || null) : d.gait.press(g));
  const openMode = (g?: GaitName, key: number | null = null) => { setModeAsk(g ?? d.gait.cur ?? GAITS[0].g); setModeKey(key); modeBind.open(); }, closeMode = () => { setModeAsk(null); modeBind.close(); };
  // 시안 u4_7: Shift+N 도 칩과 같은 확인 창을 그 모드를 고른 채 연다(창 없이 보내지 않음). 못 여는 때(조종권 없음 · 그 모드를 못 씀)는 원래 길(press)이 까닭을 알림
  if (d.gaitAsk) d.gaitAsk.current = (g) => (d.gait.scan ? say(SCAN_GAIT_LOCK) : !mine ? (tab === 'drive' ? undefined : say(MODE_NEED_DRIVE)) : lentWhy ? say(lentWhy) : mine && !noGait && (!d.gait.avail || d.gait.avail.includes(g)) ? openMode(g, GAITS.findIndex((x) => x.g === g) + 1 || null) : d.gait.press(g));   // 조종권 없음 = 조종 칸이면 섬 펼침 하나만(W109 · 위 키 처리기) · 다른 칸이면 까닭 한 줄(LIST 03 · 조용히 버리던 것)
  const [arm, setArm] = useState(-Infinity);   // 처음 = 아직 안 누름(0 이면 페이지 연 뒤 3 초 안 첫 누름이 바로 Damp · 폰 drive 와 같게)
  // Damping 단추가 보이는 조건 하나(정지 잠금 = 내 조종 · 연결 · latched, 그리고 엎드리지 않음). 이 값이 바뀌거나 칸을 바꾸면 한 번 누른 것을 버림 —
  // 다시 나타난 뒤 첫 누름은 안내만(검토 00:41 · 00:47: 정지 풀림 · 엎드림 · 조종권 잃음 · 끊김 모두 이 한 조건으로)
  const dampShown = latched && !lying;
  useEffect(() => { setArm(-Infinity); }, [dampShown, tab]);
  const damp = () => {
    if (lentWhy) return say(lentWhy);
    if (rt.now() - arm > 3000) { setArm(rt.now()); return say('한 번 더 누르면 엎드려 힘을 뺍니다'); }
    setArm(-Infinity); d.zero(); rt.action(r.id, 'Damp', {}, true, (why, id) => { if (why) say(why === LATCH_LINE ? why : `거부 · ${why}`); else accepted(id, 'Damp'); });
  };
  // 잠금 섬 한 줄(W181): 관제 타일 · 폰 띠와 같은 함수(stopcopy latchLine) · 같은 서버 값(거절 까닭 unlock_refused · 자세). 옆에 「조종 시작」 단추(isleGo)가 있으면 「정지 잠금」 만(단추 말 되풀이 없음)
  //  옛 「미확인 · 로봇이 정지 확인을 못 해 …」 는 같은 때 관제 타일 「로봇 정지 확인」 과 반대 말이라 뺌(풀기를 보낸 뒤 시간 넘김 = 「풀리지 않음」)
  // 팀장 12/03 22:19 「무조건 가져가게」: 내 조종 · 잠김 보고인데 정지 확인 전이고 빈칸 글도 없음(= 아직 움직이는 중 · 속도 · 출력 0 아님)이어도 잠금 줄 + 「조종 시작」. 까닭 없으면 기다림 한 줄(거절 글 아님)
  //  움직임이 보고되면(movingNow) 현장 폰 줄 대신 같은 기다림 한 줄(heldGap LATCH_MOVING · Codex 22:39 3)
  const settling = locked && !held && (!gapNow || gapNow === LATCH_MOVING);   // 엎드려 가만히 있으면(움직임 보고 없음) 「멈추기를 기다리는 중」 대신 엎드림 줄(팀장 12/06 19:39)
  const stopTag = !(latched || settling || (locked && goWait)) ? null : latchLine({ why: goWait ? (lying && !movingNow(s) ? '' : LATCH_MOVING) : goQuiet ? '' : d.refused || (settling && !d.unlockState && !(lying && !movingNow(s)) ? LATCH_MOVING : ''), phase: d.unlockState === 'unconfirmed' ? 'kept' : d.unlockState === 'wait' ? 'wait' : null, lying, btn: online && s?.latched === true && can });
  // 한 번 허용된 로봇이 끊김(keepDrive): 화면은 그대로 두고 조종 시작만 꺼 둔다(누른 것 버림 · 0 · 조종권 반납은 useServerDrive)
  // 옛 내 STOP 의 실패 · 접수 확인 못함 뒤(이 소켓에서 새 세대 잠금 = stop.latched) 관문 닫힘이면 지금 잠금 줄(「리모컨으로」)이 이김(Codex P2).
  // 그 밖의 빈칸(출력 · 속도 확인 못 함)은 실패 줄의 「현장 확인」 을 정지 확인까지 남기고 빈칸은 꼬리로(Codex 31e82e66 P2)
  // 사람 STOP 시도의 실패 · 대기 · 미확인 줄이 있으면 「안전을 위해 잠가 두었습니다 … 바로 움직일 수 있습니다」 를 붙이지 않는다(서버 null 은 STOP echo 가 없을 때도 옴 · Codex 18:27)
  const gap = gapNow === SELF_LOCK_LINE && d.stopLine && d.stopLine.tone !== 'ok' ? REAL_UNAPPLIED : gapNow, oldGate = isGateStopText(gap) && !!l.stop?.latched && l.stop.g0 >= 0 && (l.stop.phase === 'failed' || l.stop.phase === 'unsure');   // g0 ≥ 0 = 누를 때 세대를 앎(첫 상태 전 STOP 의 실패는 첫 잠김 상태가 덮지 않음 · Codex 00a68908 P2)
  const gapTag = gap && (!d.stopLine || oldGate) ? latchGapLine(gap) : null;
  // 정지 줄이 이미 말하는 것(관문 · 적용 미확인)은 겹쳐 붙이지 않음 · 출력 · 속도 · 실기 현장 폰 길만 꼬리로(Codex b77e858c P3)
  const gapTail = gap && !isGateStopText(gap) && gap !== '정지 적용 확인 못 함' ? gap : '';
  // 내 STOP 이 닿지 않았다는 경고(관문 · 실패 · 미전달)는 옛 잠금의 풀 길 줄보다 이김(Codex 99003c5a P1)
  const lockTag = !mine && held && d.stopLine?.tone !== 'bad' ? lockHow(c, r, holderOf(r), can) : null;
  const latchIn = !!latchText && (stopTag ? (stopTag === LATCH_LINE || stopTag === LATCH_HEAD) : lockTag === LATCH_LINE), feedRest = latchIn || (latchFeed && s?.latched === false) ? feedRest0.filter((e) => e !== latchFeed) : feedRest0;   // 서버가 잠금 없음을 알리면 지난 잠금 알림은 섬에서 내림(BUTTON-SWEEP F1: 풀린 뒤에도 「정지로 잠겼습니다」 가 남아 화면 잠김 · 로봇 움직임)   // 정지 잠금 알림이 잠금 줄 자리로(W184)
  const offTag = can && d.off ? (mine ? ROBOT_GAP_LINE : ROBOT_OFF_LINE) : null;
  // STOP 상태 줄(로봇 정지 확인 · 모름 · 대기)이 먼저 · 그 아래 잠금 안내(lead 09:14 Q2). 끊김(offTag)은 둘을 대신한다
  const tagTop = 24;   // 위 한 줄(u11)은 섬 안 줄(W118 round 2b) · 그 자리 비움
  // 정지 줄 아래 칸(왼쪽 위 줄 칸 흐름): 잠금 · 풀 길 · 이어 가기 까닭 · 정지 빈칸
  // 옛 내 STOP 실패 뒤 다른 콘솔의 새 잠금 · 관문 닫힘(oldGate)이면 옛 정지 줄은 내리고 지금 잠금 줄만(Codex P2 · 위 gapTag)
  const stopRaw = d.stopLine && !(gapTag && oldGate) ? d.stopLine : null;
  const below = stopTag ? <div className="g dk tag" style={{ ...COL_TAG, color: lying && !d.unlockState ? '#f2b705' : '#ff4d4f' }} role="status" data-u4-stopped data-a23="stop-line"><IsleText t={latchIn ? latchText : stopTag} one={(stopTag === LATCH_LINE || stopTag === LATCH_HEAD) && !latchIn} sent={!latchIn && stopTag !== LATCH_LINE && stopTag !== LATCH_HEAD} more={pausedRun && !paused && <span data-u4-stop-more>잠금을 풀면 임무를 이어 갈 수 있습니다</span>} /></div>
    : lockTag ? <div className="g dk tag" style={{ ...COL_TAG, color: '#ff4d4f' }} role="status" data-u4-lock-how><IsleText t={latchIn ? latchText : lockTag} /></div>   // 옛 로봇 탭 머리 줄 칩(lockCell) · 큰 보기 알림 칸 → 섬(W111)
    : resumeWhy && !stopNewer && s?.latched === false ? <div className="g dk tag" style={{ ...COL_TAG, color: '#ff4d4f' }} role="status" data-u4-resume-why><IsleText t={resumeWhy} /></div>
    // 관문 닫힘은 알림 카드(제목 · 설명 · 뜻 마디에서만 줄바꿈 · W59 팀장 12:01). 그 밖의 빈칸은 옛 줄(앞말 · 글을 따로 번역 · Codex 00a68908 P2)
    : gapTag ? isGateStopText(gap) ? <StopCard className="g dk" title={GATE_STOP_TITLE} parts={gatePartsOf(gap)!} data-u4-held-gap data-a23="stop-line" />
      : <div className="g dk tag" style={{ ...COL_TAG, color: '#ff4d4f' }} role="status" data-u4-held-gap data-a23="stop-line"><IsleText t={latchGapLine(gap)} sent /></div>   // 정지 잠금 = 한 색(빨강 · 팀장 12/03 07:25 그림 181 노랑 ↔ 180 빨강)
    : resumeWhy && !d.stopLine ? <div className="g dk tag" style={{ ...COL_TAG, color: '#ff4d4f' }} role="status" data-u4-resume-why><IsleText t={resumeWhy} /></div> : null;
  // STOP 직후 섬 한 줄(W128 · mai 02:43): 보내는 중 · 접수 뒤 확인 대기 = 「정지 확인 중」 → 확인되면 같은 자리에 아래 잠금 줄(정지 확인 줄은 뺌 · 두 줄 동시 없음).
  //  실패 · 접수 모름 · 관문 · 닿지 않음 · 미확인(서버 보고 없음)은 그 줄 그대로. 접수 뒤 1 초 넘게 로봇이 잠금을 알리지 않으면 짧은 한 줄(STOP_NOT_LATCHED)
  const stopRow = stopIsle(stopRaw, l, !!(stopTag || lockTag), rt.now());
  // 섬 단계(W111): 정지 잠금 · 잠금 풀 길 · 정지 빈칸 = 정지, 엎드린 뒤 잠금 · 그 밖의 빈칸 = 주의, 재개 거절 = 경고
  const belowTone: IslandTone = stopTag ? (lying && !d.unlockState ? 'caution' : 'stop') : lockTag ? 'stop' : gapTag ? 'stop' : 'warn';   // 정지 잠금 빈칸도 정지 단계(한 색 · 그림 181)
  const qrInfo = online && qrWaitLeft(s) != null ? <span className="g dk tag" style={{ position: 'static', color: '#00c389' }} role="status" data-u4-qr-wait>{qrWaitText(qrWaitLeft(s)!)}</span> : null;   // 정보 = 로봇 뷰 아래 한 줄(W111)
  // 관절 온도 단계(proto/u5 heatStage 한 곳 · 팀장 11/30 12:54): 칩 · 3D 꼬리표 · 말풍선 · 전체 조종 카드가 이 값 하나
  // 넘은 관절 모두(팀장 12:58 48.png): 3D 이름표는 관절마다 하나 · 칩 · 말풍선 · 전체 조종 카드는 묶음 한 줄(heatGroup). 단계 색은 가장 높은 값
  const rest = !!temps && s?.robot_info?.sim_heat_rest === true;   // 고정 시뮬이 스스로 식히는 쉼 (과열 보호 아님 · 임무 이어 감)
  const heat: HeatStage | null = heatStage(hotJ, lying, rest), hots = hotOver(temps?.joints), g0 = heat ? heatGroup(hots) : null, group = g0 && hots.length === 1 ? { ...g0, name: jointName(hots[0].j), line: `${jointName(hots[0].j)} ${g0.vals}` } : g0;
  const tracks = heat ? hots.map((h) => { const k = heatStage(h.t, lying, rest) ?? 'warn'; return { j: h.j.replace(/_joint$/, ''), text: `${jointName(h.j)} ${Math.round(h.t)} °C · ${HEAT_WORD[k]}`, color: heatCss(heatRed(k) ? 'crit' : 'warn'), heat: k }; }) : [];
  // 앉기 · 엎드리기 뒤 일어서기(팀장 11/30 01:12): 접수받은 쉬는 자세를 기억해 「일어서기」 · 다시 누른 「엎드리기」 가 standCmd 로 보냄
  const acts = usePoseActs(posture, r.id), up = acts.up;
  useEffect(() => { acts.failed(res?.action, res?.status); }, [res?.request_id, res?.status]);   // eslint-disable-line react-hooks/exhaustive-deps
  const act = (name: ScreenAction['action']) => {
    if (!can) return say(noDrive(c, r, demo));
    if (!mine) return say('조종 시작 후 사용할 수 있습니다.');
    if (!online) return say('로봇과 서버 연결을 확인하세요.');
    const cmd = acts.sendOf(name);   // 모드 · 제어 · 자세로 막지 않음(팀장 12/01 00:09) · 거절은 서버 답 글
    d.zero(); say('서버 접수를 기다리고 있습니다.');
    rt.action(r.id, cmd, {}, false, (why, id) => { if (why) say(why === LATCH_LINE ? why : `거부 · ${why}`); else { acts.sent(name); accepted(id, cmd); } });
  };
  // 동작 막힘을 화면이 먼저(lead 06:57): 조종 허용 · 조종권 · 연결 · 관리자 관문만. 걷기 모드 · 제어 · 자세로는 막지 않음(팀장 12/01 00:09)
  const actCommon = !can ? noDrive(c, r, demo) : !mine ? ACT_NEED_LEASE : !online ? ACT_OFFLINE : adminGate;
  // D11 A 요청자(담당 아닌 운영자): 폰과 같은 요청 줄 + 서버 결과 글을 조종 시작 옆 한 줄에(조종 중이어도 · 남은 초는 250 ms 마다)
  const [, setTickN] = useState(0);
  const ticking = borrower && (!!l.outgoing || l.cooldown > now);
  useEffect(() => { if (!ticking) return; const t = setInterval(() => setTickN((n) => n + 1), 250); return () => clearInterval(t); }, [ticking]);
  const askLine = borrower ? [requestLine(l, now), l.notice].filter(Boolean).join(' · ') : '';
  // D11: 남이 쥐거나 요청이 걸렸으면 조종 단추는 흐리고 까닭에 다음 할 일(rt.holdWhy · 폰 u1 과 같은 규칙) — 조종 단추는 요청 · 회수를 부르지 않음
  const next = mine ? '' : holdWhy(r, c.user.id);
  const driveWhy = [lentWhy, askLine].filter(Boolean).join(' · ') || (mine ? '' : next || (!can ? noDrive(c, r, demo) : d.off ? ROBOT_OFF : d.takeWhy || ''));
  const b = useBoard(c, r), [place, demoSite, nowVer, hasMaps] = usePlace(c, b),
    run = runNow, route = useRoute(r.id, run && run.name !== RUN_NAME_WAIT ? run.name : null, c.cancel, run);
  // 넘긴 로봇(A)이 그 run 으로 충전 자리로 가는 동안 카드 = 시안 s6_hand_done 「충전 자리로 가는 중」 · 「넘김」 · 「가스 점검은 K-05 가 12 / 30 부터」(팀장 12/04 00:24)
  const handed = run ? handedOf(r.id, r.run?.id ?? s?.run?.run_id) : null;
  useEffect(() => { if (!run) handedDone(r.id); }, [run, r.id]);
  const job = handed ? { name: HAND_HOME_GO, line: handLine(handed.mission, handed.to, (handed.at ?? 0) + 1, run!.progress.total), pct: 100 } : jobLine(run, route, b);
  // 임무 전이면 작은 지도 칸 없음(W48 · 팀장 11:02). 「지도」 보기 단추는 12/03 03:46 부터 현장 지도만 있으면 엶(아래 noMap)
  // 지도 위치 맞추기(W68 · 실기만 · 서버가 REAL 만 받음): 위치 판이 그 층 지금 승인 판과 다르면(새 판 승인) 그리지 않고 다시 맞추게(RELOC-WEB-NOTE 「남은 것」)
  // 새 판 승인으로 서버가 맞춤을 지운 때(floor 없음 · GET null · W72)도 「판 바뀜」
  const realBot = !r.sim && !demo, lostAlign = useAlignLost(r.id, realBot, online ? s?.location?.floor_id : undefined, c.cancel);
  const stale = realBot && (aligned ? !!nowVer && nowVer !== s?.location?.map_version_id : located && lostAlign), placed = aligned && !stale;
  // 지도 보기는 현장 지도가 있으면 임무가 없어도 엶(팀장 12/03 03:46 · K-02 대기 중 큰 공장 1 층): 잠금은 그릴 지도가 정말 없을 때만 · 실기 · 데모 · 시뮬 같은 규칙. 오른쪽 위 작은 칸은 임무 중에만 지도(그 밖은 라이다 그대로)
  const mapOk = !!b.loc?.map_version_id && !!b.v && !stale, noMap = !mapOk, vw: View = view; noMapR.current = noMap;   // noMap = 그릴 지도 없음(임무 전 · 또는 지도 판 · 위치 없음 · 판 바뀜) → 4 단추 · 4 키 · 작은 칸 같은 조건(GATE 2e4e702c) · vw = 그리는 보기
  const keyHint = noMap ? (zoom ? KEY_HINT_ZOOM_NOMAP : KEY_HINT_NOMAP) : zoom ? KEY_HINT_ZOOM : KEY_HINT;
  // 큰 보기 키 안내 줄임(팀장 12:50): 3 초 뒤 한 줄 = 못 하는 까닭(driveWhy) · 아니면 지금 상태 짧게. 줄 때는 폭 · 높이 보간(컷 없음) · 움직임 줄이기면 바로 좁은 꼴(useKeyShow)
  // 웹 조종 불가 같은 글은 한 곳만(GUARD 208d5a68 1 · 팀장 1724-1): 왼쪽 위 상태 줄(lockTag)이 이미 말하면 키 줄 위 · 접힌 줄에는 다시 쓰지 않음
  // 위 한 줄이 요청 기다림(u11_2) · 넘김(u11_3)이면 조종권 까닭(요청했습니다 · 답 기다림 · 회수를 누르세요)은 그 줄이 이미 말하므로 키 줄에는 다시 쓰지 않음(W102). 누를 때 말하는 글(driveClick)은 그대로
  const lineSaid = !mine && (line?.at === 'ask' || line?.at === 'handed'), leaseWait = d.takeWhy === USE_RECALL || d.takeWhy === `${ASK_APPROVAL}.`;
  const shownWhy = lineSaid ? [lentWhy, borrower ? l.notice : ''].filter(Boolean).join(' · ') || (!can ? noDrive(c, r, demo) : d.off ? ROBOT_OFF : leaseWait ? '' : d.takeWhy || '') : driveWhy;
  const keyWhy = shownWhy && !(lockTag && lockTag.includes(shownWhy.replace(/\.$/, ''))) ? shownWhy : '';
  const keysMini = zoom && !keysOn, miniLine = mine ? KEYS_MINE : KEYS_READY;   // 조종 중이면 「조종 중」 만(W109) · 못 하는 까닭은 알림 섬 주의(W111)
  // 섬 펼침 글: 조종권을 쥘 수 있으면 「조종하려면 조종권 회수」, 권한이 없으면 지금 앱의 같은 글(동작 단추 noDrive · 요청 · 기다림 까닭 holdWhy)
  // 위 가운데 알림 섬에 잠깐(GUARD d7ad3456 · 팀장 21:32 「섬이 펼쳐졌다 돌아감」): 키 줄은 그대로. 아무도 안 쥐었으면 「조종 시작을 먼저 누르세요」, 남이 쥐었으면 회수 · 요청 글
  peekNeed.current = () => { if (!mine) flashNote({ tone: 'lease', title: !can ? noDrive(c, r, demo) : !holderOf(r) ? PEEK_START : next && next !== LEASE_NEXT.recall ? next : PEEK_TAKE, mark: 'peek' }, ISLAND_PEEK_MS); };
  const isle: 'mini' | 'full' = keysMini ? 'mini' : 'full';
  // 화면 손잡이: 조종권 없이 끌면 섬 펼침(입력은 지금처럼 d.stick 이 mine 일 때만 보냄)
  const stickPut: typeof d.stick = (p, el, t, an) => { if (!mine && t.length) peekNeed.current(); d.stick(p, el, t, an); };
  const keysEl = useRef<HTMLDivElement>(null);   // 큰 보기 키 안내 섬(꼴 바뀜 = useIslandMorph · 아래 알림 섬과 같은 규칙)
  const splat = vw === 'map' ? splatKey(b.v) : null;
  const [scanSplat, setScanSplat] = useState<ArrayBuffer | null>(null);   // 실기 · 스캔 지도 판 3DGS 바이트(MapSplat onBytes) → 지도 칸 Go2 뒤 2 m 3D 보기 배경
  // F7 (W1 23:32): PC 에서 도는 임무 일시정지 · 취소(run.tsx 와 같은 규칙). 내 조종권 = 일시정지 · 취소(확인 창 뒤) · 멈춤이면 취소만(재개는 위 「임무 재개」).
  // 예약 임무(RUN 이 쥠)는 일시정지만(lease 없이 · rt.pauseRun · 담당 · 총괄만 서버가 받음). 서버 거절은 까닭 한 줄
  const live0 = hasRun && s?.run && !RUN_END.has(s.run.status) ? s.run : null, runRq = l.runReq;
  const ctlBusy = !!live0 && (runRq?.op === 'pause' || runRq?.op === 'abort') && runRq.run_id === live0.run_id && runRq.phase === 'sending';
  const ctlWhy = live0 && (runRq?.op === 'pause' || runRq?.op === 'abort') && runRq.run_id === live0.run_id && runRq.phase === 'rejected' ? runSay(runRq.code ?? '', r.name) : '';
  // 멈춘 임무 단추 묶음(vgos: 임무 재개 · 복귀 · 임무 취소 · 직접 조종 중이면 접힘)이 있으면 임무 카드의 「취소」 는 빼서 한 자리에만(W37 · SCREEN-SPEC-1130 R06 40행 · R08 42행). 확인 줄은 여기 그대로
  const runConfirm = askAbort && live0 ? <p role="group" aria-label="임무 취소 확인" data-u4-run-confirm><span>임무를 취소할까요? 로봇은 그 자리에서 멈춥니다.</span>{' '}
      <button type="button" className="btns" onClick={() => { setAskAbort(false); if (mine) rt.run(r.id, 'abort', { run_id: live0.run_id }); }}>취소 확정</button>{' '}
      <button type="button" className="btns" onClick={() => setAskAbort(false)}>아니오</button></p> : null, runWhyEl = ctlWhy ? <span role="alert" data-u4-run-why>{ctlWhy}</span> : null;
  // 보통 보기: 임무 카드 안 일시정지 · 취소(도는 임무). 큰 보기는 카드에 단추를 두지 않고 오른쪽 아래 임무 단추 묶음(vgos) 한 자리(GUARD 208d5a68 3 · W95)
  // 일시정지 단추는 없음(팀장 11/30 18:59: 조종을 잡으면 임무는 이미 멈춤 · W100). 임무 취소는 오른쪽 아래 임무 단추 자리 하나, 카드에는 확인 줄 · 거절 까닭만
  // 정지 잠금 중(임무 단추 자리 없음)에는 카드 「취소」 하나(옛 자리 그대로)
  const vgosOn = !latched && mine && !!live0 && zoom;   // GATE 7b684e5b: 로봇 탭은 멈춘 임무도 「임무 취소」 를 카드 흐름 줄에(cardAbort) · 따로 칸은 큰 보기만
  const runCtl = !zoom && live0 && (mine || askAbort) ? <>{runConfirm}{runWhyEl}</> : null;
  // 카드 「임무 취소」(GUARD cc2e06e9 3 · mai 20:04): 큰 보기와 같은 글 · 같은 초록 단추 꼴 · 이전 · 재생 · 다음과 한 줄(위아래 선 맞춤)
  const cardAbort = !zoom && live0 && mine && !askAbort && !vgosOn
    ? <button type="button" className="jfb jtxt" disabled={ctlBusy} onClick={() => setAskAbort(true)} data-u4-runctl data-u4-run-abort>{RUN_ABORT}</button> : null;
  const mayAlign = c.user.role === 'ORG_ADMIN' || r.owner === c.user.id, conf = s?.location?.confidence;
  const weak = placed && realBot && typeof conf === 'number' && conf < WEAK_BELOW;   // 맞춤 약함: 점군이 지도 벽과 맞지 않음(0.5 미만 · 다듬기 상한이면 0 · null = 아직 대 보지 않음)
  const alignOpen = () => (mayAlign ? (setTab('drive'), setAligning(true)) : say(ALIGN_NO_RIGHT));
  const alignBtn = realBot && located && mayAlign && hasMaps && !aligning, alignText = placed || stale ? ALIGN_AGAIN : ALIGN_FIRST;   // 맞춤 약함은 섬 한 줄(W118 round 2b) · 단추는 할 일만
  // 목표점 찍기(W119 · 팀장 00:37): 큰 보기 3D · 지도 칸에서 우클릭(PC) · 길게 누름(폰). 규칙 = goalpick(옛 앱 goTo) · 보내기 = goal.ts.
  //  조종권이 없으면 찍지 않고 섬에 조종권 글(peek) · 못 고르는 자리는 섬 주의 한 줄(옛 안내 글)
  const pairTree = useTree(c.cancel, true), gv = b.v && b.loc?.map_version_id === b.v.id ? b.v : null, [walls, setWalls] = useState<{ id: string; w: Uint8Array | null; fixed: [number, number][][] } | null>(null);
  useEffect(() => {
    if (!gv) return undefined;
    // 막힌 칸 = 서버 판정과 같게(loadOccParts: 짝 시뮬 점유판, 없으면 그림 .196 · Codex 재검증 02:34 20). 판 나무가 오면 짝을 찾아 한 번 더
    // 실기는 짝 시뮬 점유판을 쓰지 않는다: 이 판 그림 서버 규칙만(Codex 재검증 05:02 23 · 이 가지 전 웹이 허용한 칸은 그대로 허용)
    // 시뮬 물체(23)는 시뮬 로봇에만 막힌 칸(시뮬 물리로 막힘 · 실기에는 없는 물체 · 지도 칸 점선 상자와 같은 모서리)
    const objs = r.sim ? (gv.features.objects ?? []).map((o) => boxCorners(o).map(([x, y]) => toPixel(gv, x, y))) : [];
    const stop = new AbortController();
    loadOccParts(gv, r.sim ? floorsOf(pairTree.tree) : [], stop.signal).then(({ wall, fixed }) => { if (!stop.signal.aborted) setWalls({ id: gv.id, w: withObjects(wall, gv.width, gv.height, objs), fixed: r.sim ? fixed : [] }); });
    return () => stop.abort();
  }, [gv?.id, !!pairTree.tree, r.sim]);
  // 시뮬 고정물(짝 시뮬 점유판의 작은 막힌 덩어리 · 배관 기둥 등): 조종 지도에 시뮬 물체와 같은 점선 상자. 「막혀서 멈췄습니다」면 몸에서 가장 가까운 상자(2 m 안)를 가리킨다
  const fixed = walls && gv && walls.id === gv.id ? walls.fixed : NO_FIXED;
  const goalNow = useGoal(r.id), goalRow0 = goalLine(goalNow);
  const blockedAt = goalRow0 && goalNow?.state === 'failed' && goalNow.reason === 'BLOCKED' ? nearBox(fixed, b.loc, 2) : -1;
  const goalRow = goalRow0 && blockedAt >= 0 ? { ...goalRow0, text: `${goalRow0.text} · ${BLOCKED_FIXED}` } : goalRow0;
  const goalPick = (src: GoalSrc) => {
    const st = rt.get(r.id).state, wall = walls?.id === gv?.id ? walls?.w ?? null : null;
    const grid: Grid | null = gv ? { w: gv.width, h: gv.height, res: gv.resolution, origin: gv.origin, free: wall ? (cx, ry) => !wall[ry * gv.width + cx] : null } : null;
    const out = judgePick({ inView: true, mine, latched: st?.latched === true, remote: st?.remote_held === true, busy: goalBusy(r.id), grid,
      ray: 'ray' in src ? src.ray ?? { hits: [], floorAt: () => NaN, front: null, dirZ: -1, top: false } : null, at: 'at' in src ? src.at : null, atWhy: 'at' in src ? src.why : undefined });
    if (out.kind === 'lease') return peekNeed.current();
    if (out.kind === 'why') return say(out.why);
    if (out.kind === 'goal' && gv && !sendGoal(r.id, { frame: 'map', map_version_id: gv.id, floor_id: gv.floor_id, x: out.x, y: out.y, z: Number.isFinite(out.z) ? out.z : undefined, yaw: null })) peekNeed.current();
  };
  /** 라이다 3D(큰 칸 · 작은 칸) 우클릭 = 가운데 3D 와 같은 규칙 · 못 가는 까닭은 말로(바닥 밖 · 지도 위치 없음 · 팀장 12/03 21:19 241) */
  const lidarPick = (p: { fwd: number; left: number } | null) => goalPick({ at: lidarGoalAt(b.loc, p), why: lidarGoalWhy(b.loc, p) });
  useGoalClock(goalNow);
  // Esc = 목표 취소(옛 앱 Esc 취소). 목표가 있는 동안은 Esc 한 번이 목표만 지우고 큰 보기는 그대로(다음 Esc 가 돌아가기)
  // Delete = 쌓인 목표 가운데 마지막 점만 지움 · 또 누르면 그 앞 점(팀장 12/05 19:46). 조종 키(WASD · 방향키)와 겹치지 않음
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (field(e.target) || !activeGoal(r.id)) return;
      const esc = e.key === 'Escape' || e.code === 'Escape', del = e.key === 'Delete' || e.code === 'Delete';
      if ((esc && cancelGoal(r.id)) || (del && popGoal(r.id))) { e.stopImmediatePropagation(); e.preventDefault(); }
    };
    addEventListener('keydown', k, true); return () => removeEventListener('keydown', k, true);
  }, [r.id]);
  // 지도 없는 실기: 지도 칸 배경 = 카메라로 키우는 3DGS(팀장 12/05 22:40 · 서버 live-splat). 지도 칸이 큰 칸이거나 작은 칸에 보일 때만 묻는다
  // X5 · C17 (팀장 12/06 18:47 · 23:26 「가우시안 안 되어 있는데?」): 지도 없는 실기의 큰 지도 칸은 3DGS 를 기본으로 깐다. 「실사 표면」 단추로 끔.
  // 스캔 지도 판의 3DGS(MapSplat) 는 지도가 있으니 기본 끔 그대로(조정 12/06 18:39). 작은 칸에는 단추가 없어 받지 않음
  const [liveOn, setLiveOn] = useState(true), liveAsk = realBot && noMap && vw === 'map';
  const liveSplat = useLiveSplat(r.id, liveAsk && liveOn);
  // 그 위 실시간 메시 선틀(팀장 12/06 02:47 · 서버 live-mesh): 같은 때만 묻고, 3DGS 가 없어도 선틀 + Go2
  const liveMesh = useLiveMesh(r.id, realBot && noMap && (view === 'map' || o.pick === 'map'));
  // 작은 칸: 임무 전 = 깊이(없으면 라이다) · 큰 칸이 이미 그것이면 앞 카메라(지도 칸 없음 · W48 팀장 11:02). 임무 중 = 지도(지도가 크면 앞 카메라)
  // 작은 칸 규칙(팀장 11/30 11:55): 큰 칸이 깊이 · 라이다 · 지도면 작은 칸은 앞 카메라(안전 · 카메라는 늘 보임).
  // 큰 칸이 카메라면 임무 전은 라이다, 임무 중은 지도(W48 · 임무 중은 지도를 씀)
  const rear = zoom && vw === 'rgb' && !camBig && (r.sim === true || demo || recallRear);
  const subV: View = aligning ? 'lidar' : vw !== 'rgb' || (rear && recallRear && realBot) ? 'rgb' : o.pick && o.pick !== 'rgb' ? o.pick : !run || noMap ? 'lidar' : 'map';
  // 작은 칸 누름 = 그 보기와 큰 칸 맞바꿈(팀장 12/03 06:44 · 모든 작은 칸 보기 · PC · 확대 같은 규칙). 큰 칸으로 가는 보기 자리엔 지금 큰 칸 보기가 작은 칸으로
  const swapSub = () => { if (subV === 'rgb') { setView('rgb'); if (vw !== 'rgb') o.setPick(vw); } else { setView(subV); } };
  // 1~4 키 · 보기 단추 = 작은 칸에 그 보기(큰 칸은 카메라로 돌아옴). 1 카메라 = 카메라를 큰 칸으로(작은 칸은 지금 고른 보기 그대로)
  pickRef.current = (k: View) => { if (k === 'rgb') { if (vw === 'rgb' && !recallRear && zoom && (r.sim === true || demo)) { setCamBig((on) => !on); return; } if (vw !== 'rgb') o.setPick(vw); setView('rgb'); return; } o.setPick(k); setView('rgb'); };
  // A3 라이다 · 깊이(팀장 12/02 14:30): 실기 = 받은 odom 판을 쌓음 · 시뮬 · 데모 = 시뮬 시점과 같은 현장 3D · 같은 서버 자리에서 재어 쌓음(현장 3D 가 없으면 받은 판)
  const simBody = r.sim === true && simMedia.on && (can || see), l0 = b.loc;
  const at = l0 && l0.x != null && l0.y != null && l0.yaw != null ? { x: l0.x, y: l0.y, yaw: l0.yaw } : null;
  // 깊이는 칸이 닫혀도 재어 센서 흐름 「깊이」 에 실제 주기(12/03 조정 04:14 · 옛: 깊이 칸일 때만 → 「실기에서만」)
  const simLidar = useSimLidar(simBody ? b.v : null, at, simBody, r.id), simDepth = useSimDepth(simBody ? b.v : null, at, simBody, r.id);
  const stacked = useLidarAccum(fs.lidar, r.id, shown?.wxyz), lidarFeed = simLidar ?? stacked;   // 몸 기울기로 세움(b9c8e7669) · 우클릭 까닭은 lidarPick(1a34eaa2f)
  // 실기 + 스캔 지도 판에 3DGS(팀장 12/06 17:04): 지도 칸 = 그 3DGS 를 기본 배경으로 깐 Go2 뒤 2 m 3D 보기(지도 없는 실기 지도 칸과 같은 Lidar 보기) · 「실사 표면」 끄면 지도
  const scanAt = realBot && mapOk && scanSplat ? splatFrame(lidarFeed.pose ?? null, b.loc, null) : null;
  const map = scanAt && scanSplat ? <div className="mapv" data-u4-map3d data-u4-big={view === 'map' ? 'map' : undefined} data-u4-scansplat={scanSplat.byteLength / 32}><LidarMap feed={lidarFeed} go2={shown} real empty="" bare compact={view !== 'map'} rear={false} like={SMALL_PANE} goal={lidarPick} splat={scanSplat} splatAt={scanAt} /></div>
    : mapOk ? <MapView c={c} r={r} b={b} run={run} route={route} avs={avs} inset={view !== 'map'} pick={vw === 'map' && !aligning ? goalPick : undefined} weak={weak} fixed={fixed} blockedAt={blockedAt} /> : null;   // 지도 없음 = 아래 map3d(빈 3D 공간) · 잠금 · 「지도 없음」 글 없음(팀장 12/05 22:00)
  // 지도 없는 로봇(팀장 12/05 22:00 · PC · 폰 같게): 지도 칸 = 우리 격자 바닥 빈 3D 공간에 Go2 모형(받은 자세) · 라이다 점 · 우클릭 목표는 라이다 칸과 같은 길
  const map3d = map ?? <div className="mapv" data-u4-map3d data-u4-big={view === 'map' ? 'map' : undefined} data-u4-livesplat={liveSplat ? liveSplat.byteLength / 32 : undefined} data-u4-livemesh={liveMesh ? liveMesh.byteLength : undefined}>{<Lidar feed={lidarFeed} compact={view !== 'map'} sim={!!r.sim} go2={shown} same goal={lidarPick} splat={liveSplat} wire={liveMesh} />}</div>;
  const small = subV === 'lidar' ? <Lidar feed={lidarFeed} compact sim={!!r.sim} go2={shown} goal={lidarPick} /> : subV === 'depth' ? <Feed fs={fs} ch="depth" big={false} can={can} sim={!!r.sim} see={see} simF={simDepth} /> : map3d;
  const mainCamera = !aligning && vw === 'rgb' && !rear;
  const insetCamera = subV === 'rgb';
  // 켜진 탭 = 카메라 아닌 쪽 보기(큰 칸이 라이다 · 깊이 · 지도면 그것, 큰 칸이 카메라면 작은 칸) · 맞바꾼 뒤 「카메라」 가 켜져 있던 것(팀장 12/03 18:52)
  const tabOn: View = vw !== 'rgb' ? vw : subV;
  useSimCamRate(simBody ? b.v : null, at, simBody && !mainCamera && !insetCamera, r.id);
  // WebRTC 신호는 JPEG 카메라 첫 판 뒤(또는 RTC_WAIT_MS 뒤)에 연다 · 한 번 열면 이 로봇 동안 그대로(WebRtcCamera ready)
  const [rtcGo, setRtcGo] = useState(false), picNow = hasPicture(fs.rgb);
  useEffect(() => { setRtcGo(false); const t = setTimeout(() => setRtcGo(true), RTC_WAIT_MS); return () => clearTimeout(t); }, [r.id]);
  useEffect(() => { if (picNow) setRtcGo(true); }, [picNow]);
  const camera = <Cam fs={fs} big={mainCamera} can={can} see={see} b={b} demo={demo} sim={!!r.sim} robot={r.id} />;
  const canStream = (can || see) && !r.sim && !demo && driveMediaGate(r.id, s) === 'ok';
  const front = canStream ? <WebRtcCamera key={r.id} robot={r.id} fallback={camera} onLive={setCameraLive} ready={rtcGo} /> : camera;
  // STOP 상태 줄 · 잠금 안내(보통 = 3D 칸 왼쪽 위 줄 칸 · 큰 보기 = 키 줄 아래 위 가운데 알림 한 칸 ztoast · 팀장 11/30 02:43 29.png: 임무 카드 · 실시간 정보 위에 겹쳤음)
  const notes = offTag ? <div className="g dk tag" style={{ ...COL_TAG, color: '#ff4d4f' }} role="status" data-u4-offline><IsleText t={offTag} one /></div>
          : <>{stopRow && isGateStopText(stopRow.text) && !gapTail ? <StopCard className="g dk" tone={stopRow.tone === 'bad' ? 'bad' : 'warn'} title={GATE_STOP_TITLE} parts={gatePartsOf(stopRow.text)!} data-a23="stop-line" data-sd-stop-phase />
            : stopRow && <div className="g dk tag" style={{ ...COL_TAG, color: stopRow.tone === 'bad' ? '#ff4d4f' : stopRow.tone === 'ok' ? '#00c389' : '#f2b705' }} role="status" data-a23="stop-line" data-sd-stop-phase data-tone={stopRow.tone}><IsleText t={stopRow.text} one={stopRow.text === STOP_CONFIRMING || stopRow.text === STOP_NOT_LATCHED} more={gapTail && <span data-u4-gap-tail>{gapTail}</span>} /></div>}
            {below}</>;
  // 조종 중 임무 흐름(팀장 11/30 18:59 · W100 · 서버 계약 BUTTONS-SERVER-1130): 이전 · 다음 = 조종권을 쥔 채 run.control resume + resume_from(지금 지점 run.step ∓ 1 · 0 부터).
  //  로봇이 그 지점으로 가서 그 지점 일. 다음은 마지막 지점에서도 됨(resume_from = total · 끝 자리로 가거나 임무를 끝냄). 가운데 재생 = 멈춘 임무 이어 하기(resume_from 없음)
  //  거절(RESUME_REJECTED · RUN_MOVING …)은 재생과 같은 거절 줄(resumeWhy · runSay)
  const total = s?.run?.progress.total ?? run?.progress.total ?? 0, at0 = s?.run?.step ?? 0;
  const gotoGo = (i: number) => {
    if (!mine) return say(ACT_NEED_LEASE);
    if (!paused) return say(playWhy);
    if (i < 0 || i > total) return;
    d.zero(); runGo('resume', { resume_from: i, ...(i < total && { ok: () => say(gotoSent(i + 1)) }) });   // 마지막 다음(= total)은 끝 자리 · 지점 번호 없음
  };
  const playWhy = !paused ? (pausedRun ? UNLOCK_WAIT : PLAY_NONE) : lentWhy || resumeWait;
  // 임무 중 · 조종권 없음(승인 시안 s1_A_before · 팀장 12/03 23:50 「조종 뷰에 임무 다음 단계 UI 가 없다」): 이전 · 다음 두 단추는 보이고 재생은 없음.
  //  누르면 조종권이 먼저라는 까닭(gotoGo · ACT_NEED_LEASE). 옛 꼴은 조종권을 쥔 뒤에만 줄을 그려 임무 중 로봇을 열면 다음 지점 길이 안 보였음
  const flow = run && !handed ? <div className="jflow" data-u4-flow data-u4-flow-mine={mine || undefined}>
    {cardAbort}
    <button type="button" className="jfb" aria-label={GOTO_PREV} title={mine ? GOTO_PREV : ACT_NEED_LEASE} aria-disabled={resumeBusy || at0 <= 0 || undefined} onClick={() => (at0 <= 0 ? undefined : gotoGo(at0 - 1))} data-u4-goto="prev">
      <svg className="ic" viewBox="0 0 24 24"><path d="M17 18 9 12l8-6z" /><path d="M6 6v12" /></svg></button>
    {mine && <button type="button" className="jfb play" aria-label={RUN_RESUME} title={playWhy || RUN_RESUME} aria-disabled={!!playWhy || resumeBusy || undefined} aria-busy={resumeBusy || undefined} onClick={() => (playWhy ? say(playWhy) : resumeGo())} data-u4-play data-u4-resume={paused && !driving ? "" : undefined} data-a23={paused && !driving ? "resume" : undefined}>
      <svg className="ic" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg></button>}
    <button type="button" className="jfb" aria-label={GOTO_NEXT} title={mine ? GOTO_NEXT : ACT_NEED_LEASE} aria-disabled={resumeBusy || at0 >= total || undefined} onClick={() => (at0 >= total ? undefined : gotoGo(at0 + 1))} data-u4-goto="next">
      <svg className="ic" viewBox="0 0 24 24"><path d="m7 6 8 6-8 6z" /><path d="M18 6v12" /></svg></button>
    {/* 장부 C14(팀장 12/03 23:48 「조종 뷰에서 임무 넘기기」): 승인 시안 s6_hand_choose 의 넘기기 자리는 조종 끝내기 창(그대로 둠) · 카드에는 시안 자리가 없어 이전 · 다음 줄 끝에 같은 둥근 단추.
        누르면 같은 받을 로봇 창(HandoverPick) · 조종권이 없으면 이전 · 다음과 같은 까닭(ACT_NEED_LEASE) */}
    <button type="button" className="jfb" aria-label={HAND_GO} title={handoverOff() || (mine ? HAND_GO : ACT_NEED_LEASE)} aria-disabled={!!handoverOff() || resumeBusy || undefined} onClick={() => handCard()} data-u4-goto="handover">
      <svg className="ic" viewBox="0 0 24 24"><path d="m15 17 5-5-5-5" /><path d="M4 18v-2a4 4 0 0 1 4-4h12" /></svg></button></div> : null;
  const goMission = () => { keptMission.robot = r.id; keptMission.setupRobot = { user: c.user.id, id: r.id }; c.go('missions'); };
  // 임무 칸(팀장 21:32 · W109): 임무가 없으면 그 자리에 「임무 추가」 단추 하나만(「시뮬 돌리기」 · 「임무 없음」 글 없음). 칸 자리 · 아래 끝은 임무 카드와 같음
  const idleBar = !run ? <div className="g dk job idle" data-u4-idle>
    <button type="button" className="btns" onClick={goMission} data-u4-go-mission>{IDLE_MISSION}</button></div> : null;
  const jobCard = handed ? <div className="g dk job" data-u4-job data-u4-handed><div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}><b>{job.name}</b><span className="kchip" data-u4-handed-tag>{HAND_TAG}</span></div><span>{job.line}</span>{runCtl}</div>
    : run ? <div className="g dk job" data-u4-job><b>{job.name}</b><span>{job.line}</span><i><em style={{ width: `${job.pct}%` }} /></i>{flow}{runCtl}</div> : idleBar;
  // 머리 칩 값 한 벌(연결 · 모드 · 배터리 · 온도 · 조종자): 머리 줄과 큰 보기 로봇 카드가 같은 값 · 같은 색(W67 · 팀장 12:53)
  // 본체 끊김(팀장 12/03 16:11): 로봇 컴퓨터 ↔ 서버는 살아 있어도 Go2 본체 상태가 끊기면 같은 칩 자리에 「본체 끊김 · 본체 상태 없음 N 초」(노랑)
  const bodyAge = live && !sim ? bodyLostAge(s) : null, bodyLost = bodyAge != null;
  // 한 번도 붙은 적 없음(seenAt 없음) = 「연결 전」: 관제 타일 배지(u5 tileBadge pre) · 목록 줄과 같은 말(BUTTON-SWEEP F5 · 오프라인 데모 K-02 머리 칩 「끊김」 · 목록 「연결 전」)
  const linkMain = cut ? '' : sim && online ? '시뮬' : bodyLost ? BODY_LOST : online ? '연결' : r.online ? '연결 중' : !r.unknown && !r.seenAt ? '연결 전' : '끊김', linkSub = cut ? '' : sim && online ? '서버 계산' : bodyLost ? bodyLostLine(bodyAge) : ms;
  // W124(mai 01:39): 값이 없으면 값 자리 회색 「없음」(모드 = 「모름」) 하나 · 둘째 줄(덧말)은 비움. 「없음 배터리」 · 「없음 최고 관절 온도」 처럼 두 말이 되지 않게
  const modeNone = !modeName, modeSub = modeNone || entering ? '' : noGait ? '바꿀 수 있는 모드 없음' : ctlNote.includes(mode) ? '' : ctlNote;   // W181: 「START · 저수준 (START)」 = 모드 이름 두 번 → 한 번
  // W186: 배터리 주의 · 경고 = 서버 attention(BATTERY_LOW · BATTERY_CRITICAL · 조직 문턱 규칙). 옛 화면은 이 칸에서 attention 을 읽지 않았고 상태 글(robotStatus)은 정지 잠금이 먼저라 0 % 도 말이 없었음
  const batTone = r.attention?.includes('BATTERY_CRITICAL') ? 'bad' as const : r.attention?.includes('BATTERY_LOW') ? 'warn' as const : undefined;
  const batOn = r.unknown !== 'summary' && soc != null, batMain = batOn ? `${batPct(soc!)} %` : r.unknown === 'summary' ? '확인 안 됨' : EMPTY, batSub = !batOn ? '' : batTone ? BAT_WORD[batTone] : sim ? '시뮬' : av?.charging ? '충전 중' : left != null ? `약 ${left} 분` : '';
  const batStyle = batOn && batTone ? { color: batTone === 'bad' ? '#ff4d4f' : '#f2b705' } : undefined;
  const tempMain = hotJ == null ? EMPTY : group ? group.vals : `${Math.round(hotJ)} °C`, tempSub = hotJ == null ? '' : group ? group.name : '최고 관절 온도', tempCls = heat ? heatRed(heat) ? ' bad warncell' : ' warn' : '';
  const IC_LINK = <svg className="ic" viewBox="0 0 24 24" style={IC17}><path d="M12 20h.01" /><path d="M2 8.82a15 15 0 0 1 20 0" /><path d="M5 12.859a10 10 0 0 1 14 0" /><path d="M8.5 16.429a5 5 0 0 1 7 0" /></svg>;
  const IC_MODE = <svg className="ic" viewBox="0 0 24 24" style={IC17}><path d="m8 3 4 8 5-5 5 15H2L8 3z" /></svg>, IC_TEMP = <svg className="ic" viewBox="0 0 24 24" style={IC17}><path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" /></svg>;
  const IC_WHO = <svg className="ic" viewBox="0 0 24 24" style={IC17}><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>;
  // 큰 보기 로봇 카드(팀장 12:50 · 12:53 · 폰 u1_10 칩 펼침 꼴): 「이름 종류 · 임무」 + 진행 막대 + 머리 칩과 같은 값 다섯 줄 + 관절 경고(말풍선과 같은 글)
  const zcard = <div className="g dk zcard" data-u4-zcard data-u4-job>
    <div className="zc-head"><span className="zc-ico"><KindIcon kind={robotKind(r, demo)} size={18} /></span>
      <span className="zc-name" data-u4-zname><b translate="no">{r.name}</b><span>{KIND_NAME[robotKind(r, demo)]}</span></span>{run && <span className="zc-run" data-u4-zrun>{job.name}</span>}</div>
    {run && <><i className="zc-bar"><em style={{ width: `${job.pct}%` }} /></i>{job.line && <span className="zc-line">{job.line}</span>}{flow}</>}
    <div className="zc-rows">
      {!mine && <div className="r" data-zc="holder">{IC_WHO}<span className="k">조종</span><b>{who}</b></div>}{/* W181: 내 조종은 머리줄 「K-03 조종 중」 칩 한 곳 */}
      <div className="r" data-zc="mode" data-empty={modeNone || undefined}>{IC_MODE}<span className="k">모드</span><b>{mode}</b><small>{modeSub}</small></div>
      {/* 조종 뷰 걷기 모드 칩(팀장 12/02 14:52 「조종 뷰에서 걷기 모드 전환 반드시」 · 12/03 14:34 11): 폰 gait.row 와 같은 넷 · 같은 길(조종권 · 확인 창 openMode → press · Shift+1~4 와 같음) */}
      <div className="zc-gait" role="group" aria-label="걷기 모드" data-u4-zgait aria-disabled={noGait || d.gait.scan || undefined}>
        {GAITS.map((x) => <button key={x.g} type="button" className="zc-chip" data-u4-zgait-pick={x.g} aria-pressed={gaitNow === x.g} aria-disabled={(!!d.gait.avail && !d.gait.avail.includes(x.g)) || d.gait.scan || undefined}
          onClick={() => gaitChip(x.g)}>{x.name}<small>Shift+{x.n}</small></button>)}</div>
      <div className="r" data-zc="link" data-body-lost={bodyLost || undefined} aria-label={cut ? LINK_CUT : undefined}>{cut || bodyLost ? <span style={{ color: '#f2b705', display: 'inline-flex' }}>{IC_LINK}</span> : IC_LINK}<span className="k">연결</span><b style={bodyLost ? BODY_LOST_STYLE : undefined}>{linkMain}</b><small>{linkSub}</small></div>
      <div className="r" data-zc="battery" data-empty={!batOn || undefined} data-tone={(batOn && batTone) || undefined}>{BAT_IC}<span className="k">배터리</span><b style={batStyle}>{batMain}</b><small style={batStyle}>{batSub}</small></div>
      <div className={`r${tempCls ? heatRed(heat) ? ' bad' : ' warn' : ''}`} data-zc="temp" data-heat={heat ?? undefined} data-empty={hotJ == null || undefined}>{IC_TEMP}<span className="k">관절</span><b>{tempMain}</b><small>{tempSub}</small></div>
    </div>
    {group && <div className={`zc-heat${heatRed(heat) ? ' bad' : ' warn'}`} role="status" data-u4-zheat data-heat={heat}><b>{hotBub(group.name, group.vals)}</b><small>{HEAT_SAY[heat!]}</small></div>}</div>;
  // 정지 칸(정지 · 잠금 뒤 재개 · Damping · 복귀)과 멈춘 임무 단추. 큰 보기에서는 오른쪽 아래 조종 단추 한 줄 칸(zdock) 안 자기 자리(팀장 11/30 02:43 · 02:48)
  // 정지 칸(팀장 11/30 17:24 · GUARD 208d5a68 1 · 2 · W95): 「정지 풀기」 단추 · 정지 위 까닭 상자 없음. 잠금은 「조종 시작」 이 풂(startGo).
  //  내 조종 · 정지 확인됨이면 정지 자리에 Damping(서 있을 때) · 멈춘 임무가 있으면 그 위 「복귀」(잠금을 풀고 복귀 · 확인 창 openRestart 그대로)
  const stopBtn = <div data-go="u4_9_stopped" className="vstop stop" role="button" tabIndex={0} aria-label="비상 정지 · 이 로봇" data-sd-stop="u4" {...d.stopPress}>
    <svg className="ic" viewBox="0 0 24 24" style={{ width: '26px', height: '26px' }}><path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></svg>정지<small>Space</small></div>;
  const stopSlot = latched ? <div className="vslot" data-u4-restart>
        {returnOp.on && pausedRun && <button type="button" className="vgo" onClick={() => openRestart('return')} aria-disabled={lentWhy ? true : undefined} aria-busy={unlockBusy || undefined} title={lentWhy || undefined} data-u4-return data-a23="return">복귀</button>}
        {dampShown ? <button type="button" data-go="u4_10_restart" className="stop damp" onClick={damp} aria-disabled={lentWhy ? true : undefined} title={lentWhy || undefined} data-u4-damp><svg className="ic" viewBox="0 0 24 24" style={{ width: '22px', height: '22px' }}><path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></svg><DampFace /></button>
          : <div className="vstop stop" role="button" tabIndex={0} aria-label="비상 정지 · 이 로봇" data-sd-stop="u4" {...d.stopPress} style={{ position: 'relative', right: 'auto', bottom: 'auto', width: 'auto' }}>
            <svg className="ic" viewBox="0 0 24 24" style={{ width: '26px', height: '26px' }}><path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></svg>정지<small>Space</small></div>}
      </div> : stopBtn;
  // 「조종 시작」 = 정지 잠금 풀기 + 조종(팀장 11/30 17:24 2 · GUARD 208d5a68 2 · W95 · 옛 「정지 풀기」 단추 없앰). 로봇이 정지 잠김이면 실기 · 시뮬 · 데모 모두 확인 창 없이 바로(팀장 12/07 21:11 · owner-test-2101).
  //  풀기 길 · 차례는 옛 「정지 풀기」 그대로: 내 조종권 + 로봇 정지 확인(stopHeld) 뒤 unlockAsk. 조종권이 없으면 받기(take · 넘김 STOP) → 내 조종권 · 정지 확인이 오면 풀기(AUTO_RESUME_MS 안 · fleetunlock 과 같은 차례)
  // 내 조종권인데 정지 확인 전(속도 · 출력 남음 · 확인 못 함)이면 옛 꼴 그대로 「조종 끝내기」(풀 수 없음 · 정지 줄이 까닭) · 확인되면 「조종 시작」 = 풀기
  // 누른 뒤 AUTO_RESUME_MS 안에 조종권 · 정지 확인(날값)이 오는 첫 순간 unlock 을 한 번 보낸다(옛 12/03 「풀고 조종 시작」 확인 창은 12/07 에 뺌)
  // 팀장 12/03 22:13 「무조건 막힘 없이」: 내 조종권이어도 정지 확인 전에 「조종 시작」 을 숨기지 않는다. 누르면 정지 확인이 서는 첫 순간 unlock(아래 goPhase unlock 대기 · STOP_UNCONFIRMED 조용한 재시도 그대로)
  const relatch = online && s?.latched === true, goAt = useRef<number | null>(null), unlockGo = goAt.current;
  // 내 조종권이면 바로 풀기 차례(goNow) · 아니면 받기 → 정지 확인 뒤 같은 길
  // 정지 확인은 흔들림을 거른 값(held · useStickyHeld)으로 본다(팀장 14:34 6 · 10 · 12: 옛 날값 stopHeld 는 실기에서 30 초에 8 번 꺼져 누를 때마다 창이 뜨거나 안 뜸)
  // 차례(팀장 12/03 21:19): 조종권이 없으면 받기(take) → 내 조종권이 오면 정지 확인(날값)이 처음 선 순간 unlock 한 번.
  //  goPhase: take = 받는 중 · unlock = 보낼 때를 기다림(그 세대에만)
  /** 풀기 차례로: 지금 stop_gen 에만 보냄 */
  const goNow = () => { goSent.current = false; goGen.current = rt.get(r.id).state?.stop_gen; goPhase.current = 'unlock'; goAt.current = rt.now(); kick((k) => k + 1); };
  // 팀장 12/07 실기 21:11 (owner-test-2101 · 11/30 규칙 「풀기는 「조종 시작」」): 실기도 확인 창 없이 한 번. 받기 → 정지 확인(날값)이 서는 첫 순간 unlock 한 번 · 자세 명령 없음
  const startGo = () => {
    if (lentWhy) return say(lentWhy);
    if (mine) return goNow();
    goGen.current = rt.get(r.id).state?.stop_gen;   // 누른 때의 잠금 세대(Codex 22:23 막음 1): 받는 동안 새로 걸린 STOP 은 풀지 않음
    goPhase.current = 'take'; goAt.current = rt.now(); d.take(); kick((k) => k + 1);
  };
  useEffect(() => {
    const at = goAt.current; if (at == null) return undefined;
    const x = rt.get(r.id), xs = x.state, end = () => { goAt.current = null; goPhase.current = null; kick((k) => k + 1); };
    if (x.lease && xs?.latched === false) {
      end();
      // 엎드림 · 앉음에서 풀렸으면 다음 할 일 한 줄(풀기는 그대로 · 몸은 그 자세)
      const p = xs.posture?.state; if (goSent.current && (p === 'LYING' || p === 'SITTING')) say(STAND_NEXT(p));
      return undefined;
    }
    // 「조종 시작」 뒤 로봇이 움직이는 동안은 시간을 세지 않는다(멈출 때까지 기다림 · Codex 22:39 반려 2). 다시 풀기 상한(GO_RETRY_FOR_MS)도 멈춘 때부터
    if (goPhase.current === 'unlock' && xs?.latched === true && movingNow(xs)) { goAt.current = rt.now(); goFirst.current = rt.now(); }
    // 시간 안에 조종권 · 정지 확인이 안 오면 까닭 한 줄(옛: 조용히 끝 = 「눌렀는데 아무 일도 없음」)
    if (rt.now() - goAt.current! > AUTO_RESUME_MS) { end(); if (!goSent.current) say(!x.lease ? (d.takeWhy || TAKE_LATE) : heldGap(xs, r.sim === true) || UNLOCK_WAIT); return undefined; }
    // 받기가 끝났으면 창 한 번(실기) · 시뮬 · 데모는 곧장 풀기 차례
    // 받기 끝: 누른 때의 세대 그대로일 때만 풀기 차례(세대는 누른 때 값 유지 · goNow 처럼 새로 잡지 않음). 그 사이 새 STOP 이면 풀지 않고 까닭 한 줄
    if (goPhase.current === 'take' && x.lease) {
      if (xs?.latched === true && xs.stop_gen !== goGen.current) { end(); say(UNLOCK_WAIT); return undefined; }
      goSent.current = false; goPhase.current = 'unlock'; goAt.current = rt.now(); kick((k) => k + 1); return undefined;
    }
    // 창에서 누른 뒤 새 STOP(세대 바뀜)이면 그 STOP 은 풀지 않음(검토 H1 · 다시 「조종 시작」)
    if (goPhase.current === 'unlock' && xs?.latched === true && xs.stop_gen !== goGen.current) { end(); say(UNLOCK_WAIT); return undefined; }
    // 기다리는 중 조종권을 잃으면 끝(풀기 없음)
    if (goPhase.current === 'unlock' && !x.lease) { end(); return undefined; }
    // 한 번만 보낸다: 조종권(lease) + 잠김 + 정지 확인(날값 · 에이전트도 같은 값으로 다시 봄) 이 처음 함께 선 순간
    if (goPhase.current === 'unlock' && !goSent.current && x.lease && xs?.latched === true && stopHeld(xs) && !lentWhy) { goSent.current = true; goFirst.current = rt.now(); goRef.current = xs.unlock_refused?.at; goAgain.current = null; resumeNow('none'); }
    // 보낸 뒤 새 거절이 STOP_UNCONFIRMED(정지 유지 확인 전)면 같은 조종권 · 같은 세대로 GO_RETRY_MS 뒤 조용히 다시(GO_RETRY_FOR_MS 까지). 다른 거절 · 시간 넘김은 까닭 줄(refusedNow)
    else if (goPhase.current === 'unlock' && goSent.current && xs?.latched === true) {
      const rf = xs.unlock_refused;
      if (rf?.at && rf.at !== goRef.current) {
        goRef.current = rf.at;
        if (rf.reason === 'STOP_UNCONFIRMED' && rt.now() - goFirst.current < GO_RETRY_FOR_MS) goAgain.current = rt.now() + GO_RETRY_MS;
        else { end(); return undefined; }   // 다른 거절 · 3 초 넘김 = 아래 refusedNow 가 까닭 한 줄
      }
      // 다시 보내는 것도 첫 보냄과 같은 관문: 화면이 받은 최신 상태가 정지(속도 0 · stop_applied true)일 때만. 움직이는 동안은 기다림(Codex 22:39 반려 2)
      if (goAgain.current != null && rt.now() >= goAgain.current && stopHeld(xs)) {
        goAgain.current = null;
        if (x.lease && xs.stop_gen === goGen.current && !lentWhy) resumeNow('none'); else { end(); return undefined; }
      }
      if (goAgain.current == null && rt.now() - goFirst.current > GO_RETRY_FOR_MS && xs.unlock_refused?.reason === 'STOP_UNCONFIRMED') { end(); return undefined; }
    }
    const t = window.setTimeout(() => kick((k) => k + 1), 100); return () => clearTimeout(t);
  });
  // 임무 단추 자리(W100 · 팀장 18:59): 임무 취소 하나(이어 하기 = 임무 칸 재생 · 충전 자리로 = 조종 끝내기 고르기 창 · 일시정지 없음). 직접 조종 중 멈춘 임무면 접힘(RUN_FOLDED)
  const vgos = vgosOn ? <div className="vgos" data-u4-vgos data-u4-vgos-n={1} data-u4-vgos-fold={paused && driving ? '' : undefined}>
      {paused && driving ? <span className="g dk vfold" data-u4-vgos-folded>{RUN_FOLDED}</span>
        : <button type="button" className="vgo resume" onClick={() => setAskAbort(true)} disabled={askAbort || ctlBusy} data-u4-abort>{RUN_ABORT}</button>}
      {zoom && runConfirm}{zoom && runWhyEl}
      </div> : zoom && (runConfirm || runWhyEl) ? <div className="vgos" data-u4-vgos>{runConfirm}{runWhyEl}</div> : null;
  // 조종 끝내기(팀장 18:59 · W100): 임무가 있으면 반드시 고르는 창(임무 이어 하기 · 충전 자리로 · 그냥 세워 두기 없음). 임무가 없으면 창 없이 바로 놓음
  const [endAsk, setEndAsk] = useState(false), endRun = !!(pausedRun || live1);
  const [voiceHelp, setVoiceHelp] = useState(false);   // 「음성 명령 보기」 창(설정 > 조작과 같은 창 · FIX-LIST 9)
  const endProg = endAsk ? endProgress(pausedRun ?? live1, run?.name ?? '', route) : null;   // 창 제목 아래 진행 줄 · 막대(W180)
  useEffect(() => { if (endAsk && (!mine || !endRun)) setEndAsk(false); }, [endAsk, mine, endRun]);
  // 조종권 놓기 한 길(팀장 12/02 15:20 「돌려주기는 뭐냐, 조종 끝내기와 뭐가 다르냐」): 단추는 「조종 끝내기」 하나. 회수로 쥐었으면(서버 lease_actions return)
  //  놓을 때 회수해 온 사람에게 돌려준다(lease.return · 그 사람이 없으면 서버가 그냥 놓음 · leases.return_). 아니면 그냥 놓음(lease.release)
  const letGo = () => { if (leaseNow(r) === 'return') rt.giveBack(r.id); else rt.release(r.id); };
  const endDrive = () => { d.zero(); letGo(); if (zoom) flip(false); };
  // 고른 run.control(이어 하기 resume · 충전 자리로 return)의 서버 답 ok 를 받은 뒤 바로 lease.release(서버가 같은 lease 를 임무에 돌려줌 · BUTTONS-SERVER-1130).
  //  거절이면 놓지 않음(조종권 그대로 · 거절 줄)
  const endWith = (op: Op) => {
    setEndAsk(false);
    const let1 = { ok: () => { letGo(); if (zoom) flip(false); } };
    if (op === 'resume') { if (paused) runGo('resume', let1); else if (live1) endDrive(); else say(UNLOCK_WAIT); }
    else if (paused) runGo('return', let1); else if (live1) returnLive(let1); else say(UNLOCK_WAIT);
  };
  // 임무 넘기기(W108 · 팀장 21:32 · 서버 계약 app-lx 21:59): 조종 끝내기 창의 셋째 고름 → 받을 로봇 고르기(같은 창 안).
  //  POST 202 = 받음일 뿐(놓지 않음) → 사건 RUN_HANDOVER(또는 10 초 뒤 상태 묻기 DONE)에서 lease.release · 섬 알림. 실패 · 결과 모름 = 쥔 채 까닭.
  //  기다리는 동안 「넘기는 중」 잠금. 거절 = 창은 열린 채 까닭 한 줄. 길 없음(옛 서버) = 단추 끔
  const [hand, setHand] = useState(false), [handWhy, setHandWhy] = useState('');
  // 카드 넘기기 단추(장부 C14): 조종 끝내기 창을 거치지 않고 받을 로봇 창을 바로 엶. 뒤로 = 창을 닫음(끝내기 창으로 가지 않음)
  const handFromCard = useRef(false);
  const handCard = () => { if (handoverOff()) return; if (!mine) return say(ACT_NEED_LEASE); handFromCard.current = true; setHandWhy(''); setEndAsk(true); setHand(true); };
  const names = useRef(c.robots); names.current = c.robots;
  const handOpen = useRef(false); handOpen.current = hand;
  const handFlow = useHandover({ robot: r.id, name: (id) => names.current.find((x) => x.id === id)?.name ?? id, cancel: c.cancel,
    done: (m) => {   // 서버가 넘김을 마침: 쥔 조종권이 있으면 놓음(「충전 자리로」 와 같은 반납)
      setHand(false); setEndAsk(false);
      if (rt.get(r.id).lease) rt.release(r.id);
      if (zoom) flip(false);
      // 충전 자리로 못 보냄(return_code)은 넘기기 완료 섬 알림의 설명 줄(showHandover · W111)
    },
    warn: (t) => { if (handOpen.current) setHandWhy(t); },   // 창 밖이면 섬 경고만(handover.tsx)
    gone: () => setHand(false) });
  const handBusy = handFlow.busy || !!handFlow.wait;   // 시작 기다림(MS51)도 창을 닫지 않음
  useEffect(() => { if (!endAsk && !handBusy) setHand(false); }, [endAsk, handBusy]);
  // 받을 로봇 창이 닫히면(바깥 누름 · 넘김 끝 · 뒤로) 카드 진입 표시도 지움: 남으면 다음 끝내기 창 길의 「뒤로」 가 끝내기 창까지 닫음(장부 C14 Codex 막음 1)
  useEffect(() => { if (!hand) handFromCard.current = false; }, [hand]);
  const handGo = (to: HandRow) => { setHandWhy(''); handFlow.go(to, rt.get(r.id).lease); };
  // 회수로 쥔 조종권(서버 lease_actions return)은 조종이 막혀도(서버 조종 허용 꺼짐 · 빌린 실기) 「조종 끝내기」 로 돌려줄 수 있다(옛 돌려주기 단추와 같게)
  const backable = mine && leaseNow(r) === 'return';
  // 「다시 눌러 주세요」(풀림 보고 없음 · unlockState unconfirmed)가 뜨면 단추는 바로 다시 눌림(Codex UI3 3: 옛 goAt 이 AUTO_RESUME_MS 까지 남아 aria-busy · TAKING)
  const kept = d.unlockState === 'unconfirmed', goBusy = !kept && (unlockGo != null || unlockBusy);
  const retryGo = () => { goAt.current = null; goPhase.current = null; goSent.current = false; goAgain.current = null; startGo(); };
  const driveClick = () => { if (next) say(next); else if (!can && !backable) say(noDrive(c, r, demo)); else if (mine && !relatch) { if (endRun) setEndAsk(true); else endDrive(); } else if (!mine && d.off) say(ROBOT_OFF); else if (!mine && d.takeWhy) say(d.takeWhy); else if (relatch) { if (kept) retryGo(); else if (unlockGo != null) say(TAKING); else if (unlockBusy) say(UNLOCKING); else startGo(); } else d.take(); };
  // 정지 잠금 칩(머리 줄 · GUARD cc2e06e9 · mai 20:04 6 · 20:29): 「정지 잠금」 + 짧은 까닭 한 줄. Space 처리 · 안전 값은 그대로
  // 시안 u11_4 리모컨 우선: 「걷는 중 · 멈춘 뒤 바꾸기」 = 정보 한 줄 · 「리모컨 조종 중」 = 섬 조종권 알약(W111 · 옛 떠 있는 덧말 둘)
  const remoteWalk = line?.at === 'remote' && moving ? <span className="g dk tag" style={{ position: 'static' }} data-u4-whyb="mode">{INFO}걷는 중 · 멈춘 뒤 바꾸기</span> : null;
  // 알림 섬(W111 · 팀장 21:52 승인안 s7_alert_*): 정지 · 경고 = 풀릴 때까지 펼침 → 지나가는 알림(say · 말하기 · pushIsland) → 주의(ISLAND_CAUTION_MS 펼친 뒤 알약) → 조종권 알약.
  //  로봇 탭 = 3D 칸 위 가운데 · 큰 보기 = 키 안내 섬 아래 가운데(옛 ztoast 자리). 큰 보기의 내 조종은 키 안내 섬 「조종 중」(W109)이 말하므로 알약을 다시 쓰지 않음
  // 정지 잠금 · 멈춤 줄(stopRow · below)은 조종 탭 섬에만(팀장 12/07 03:08 item 7 답 2): 점검 · 로봇 설정 탭에는 넣지 않음. 연결 끊김 줄(offTag)은 모든 탭 그대로
  const driveTab = tab === 'drive';
  const holdEl = offTag || (driveTab && (stopRow || below)) ? notes : null;
  const holdTone: IslandTone | null = offTag ? 'warn' : !holdEl ? null : isleTop([stopRow ? (stopRow.tone === 'bad' ? 'stop' : stopRow.tone === 'ok' ? 'done' : 'caution') : null, below ? belowTone : null]);
  const heatHold = !zoom && !!group && heatRed(heat);   // 큰 보기는 로봇 카드 관절 줄(zc-heat)이 말함(데이터 칸 그대로)
  const heatEl = !zoom && group ? <span data-u4-hotbub data-heat={heat}><IsleText t={hotBub(group.name, group.vals)} /><small className="isub">{HEAT_SAY[heat!]}</small></span> : null;
  // 리모컨 먼저(W115 · 팀장 23:29): 앱 STOP 잠금 중에도 리모컨 막대를 움직이면 로봇이 따르고 잠금은 그대로. 잠금 중에는 에이전트 장치 줄이 「비상정지」 라 위 줄(remote)이 안 뜸 →
  //  START 실행기 답 remote · stopped 가 둘 다 참인 때 = 가정: 서버 state.remote_held true · state.latched true(새 값 1 초 안). 섬 알약 「리모컨 조종 중」 을 같은 줄로(큰 보기 포함)
  const remoteReported = tab === 'drive' && fresh && s?.remote_held === true && line?.at !== 'link';
  const remote = live && !lost(r) && (line?.at === 'remote' || remoteReported);
  // 정지 잠금 중 「리모컨 조종 중」 알약이 있으면 주의 줄의 같은 뜻 「현장 리모컨이 조종하고 있습니다」(REMOTE_TEXT)는 뺌 = 리모컨 줄 하나(GUARD eb38dd29 1 · 로봇 탭 · 큰 보기)
  const noRemote = (t: string) => (remote || d.off || lost(r) ? t.split(' · ').filter((x) => x.replace(/\.$/, '') !== REMOTE_TEXT).join(' · ') : t);
  const keyWhyR = noRemote(keyWhy);
  const actWhyShown = noRemote(actCommon && actCommon !== noDrive(c, r, demo) && actCommon !== ACT_NEED_LEASE && actCommon !== keyWhy && !(actCommon === ACT_OFFLINE && (d.off || lost(r))) ? actCommon : '');   // 끊김 줄이 있으면 「로봇과 서버 연결을 확인하세요」 는 같은 뜻(W127 · 끊김 섬 한 줄)
  const notesBox = useRef<HTMLDivElement>(null), [notesOn, setNotesOn] = useState(false);
  // 섬 한 줄 한 번(W118 · 팀장 「창이 가려져 …」 굵은 줄 + 작은 줄): 섬 줄(irow)이 이미 말하는 글은 아래 덧말(d.notes)에서 숨김. 덧말이 하나도 안 보이면 notesOn 아님(빈 알약 없게)
  useLayoutEffect(() => {
    const box = notesBox.current, said = new Set<string>();
    box?.parentElement?.querySelectorAll('.irow .itx').forEach((x) => { for (const y of [x, ...Array.from(x.children), ...Array.from(x.querySelectorAll('b'))]) said.add(noteKey(y.textContent ?? '')); });
    if (hiddenSaid.current || said.has(noteKey(HIDDEN_STOP(r.name))) || said.has(noteKey(HIDDEN_STOP(r.name, true)))) { said.add(noteKey(SD_NOTE.hidden)); said.add(noteKey(HIDDEN_BACK)); }
    if (line?.at === 'link' && !mine) said.add(noteKey(SD_NOTE.link));   // 조종권 없이 서버 끊김(GATE 34194de4 R-11): 섬 「서버 연결 끊김 · 다시 연결 중」 이 말함 · 보낸 입력이 없어 「입력 0 전달 모름」 은 뜻 없음   // 「그 자리에 세웠습니다」 경고가 있으면 「창이 가려져 조종권을 반납했습니다」 · 「화면을 떠나 있어서 … 돌려놓았습니다」 는 같은 일
    let on = false;
    for (const el of Array.from(box?.children ?? [])) {
      const t = noteKey(el.textContent ?? ''), h = noteKey(el.querySelector('[data-note-title]')?.textContent ?? '');
      const dup = said.has(t) || (!!h && said.has(h));
      el.toggleAttribute('data-u4-note-dup', dup); (el as HTMLElement).hidden = dup;
      if (!dup) on = true;
    }
    if (on !== notesOn) setNotesOn(on);
  });
  const cautionKey = [heatHold ? '' : heatEl ? `heat${heat}` : '', keyWhyR, actWhyShown, notesOn ? 'notes' : ''].filter(Boolean).join('|');
  const [cOpen, setCOpen] = useState(false);
  // 다이나믹 아일랜드(팀장 12/07 그림 1): 섬이 펼쳐져 있지 않았으면 알약으로 먼저 내려온 뒤 ISLE_GROW_AT 에 커짐 · 이미 펼쳐 있으면 바로 새 글
  const cOpenNow = useRef(false); cOpenNow.current = cOpen;
  useEffect(() => {
    if (!cautionKey) { setCOpen(false); return undefined; }
    let t1 = 0;
    // 접히는 때는 주의가 생긴 때부터 ISLAND_CAUTION_MS(useIslandExpand 와 같은 시계) · 늦게 펼친 만큼 짧게
    const open = (wait: number) => { setCOpen(true); t1 = window.setTimeout(() => setCOpen(false), ISLAND_CAUTION_MS - wait); };
    const t0 = cOpenNow.current ? (open(0), 0) : window.setTimeout(() => open(ISLE_GROW_AT), ISLE_GROW_AT);
    return () => { clearTimeout(t0); clearTimeout(t1); };
  }, [cautionKey]);
  // 섬 잠깐 글(peek)이 조종권 글을 말하는 동안 아래 주의 줄의 같은 뜻 글(「조종하려면 조종권 회수를 누르세요」 등)은 빼서 섬 안 회수 글이 하나(GATE 12b5e5c4 · 팀장 21:32 글만)
  const leaseSaid = !!inote && inote.mark === 'peek' && Object.values(LEASE_NEXT).some((t) => !!t && keyWhy.replace(/\.$/, '') === t.replace(/\.$/, ''));
  const keyWhyIsle = leaseSaid ? '' : keyWhyR;
  // 이 로봇의 머리줄 알림을 섬으로(W118 · App 이 섬 열린 로봇은 머리줄 상자를 내지 않음): 연결 끊김(조종 쪽 offTag 가 없을 때) · 조종권 요청 답 처리 안 됨(닫기까지)
  const lostLine = !offTag && lost(r) ? ROBOT_OFF_LINE : '';   // 옛 머리줄 긴 글(lostText) 대신 섬 한 줄(W118 round 2b · W123 정확히 한 줄)
  // 서버 끊김 줄 오른쪽 끝 「핫스팟으로 바꾸기」(W118 이 위 띠를 섬으로 옮길 때 빠짐 · W123 되살림): u11 HotBtn 과 같은 조건(줄 link) · 같은 동작(안내 펼침 · 닫음)
  const hotOn = line?.at === 'link', [hotOpen, setHotOpen] = useState(false);
  useEffect(() => { if (!hotOn) setHotOpen(false); }, [hotOn]);
  // 서버 줄 = 섬 한 줄(W133 · GATE R-11 · mai 03:40 · 03:56): 조종권을 쥔 채 끊겨도 「서버 연결 끊김 · 다시 연결 중」(끊김은 서 있기만 · 같은 사람이 다시 붙으면 계속 · 팀장 규칙).
  //  그동안 「연결 끊김 · 조종 끝」 알림 줄은 섬에 따로 쓰지 않음(종에는 남음) · 거부면 거부 줄 하나
  const cutOnLink = line?.at === 'link' && !!inote && (inote.title === DRIVE_CUT || inote.title === DRIVE_RELINK);
  // 서버가 다시 붙었으면(link open) 끊김 경고(8 s 머묾)는 지난 일 · 「조종 중」 칩과 함께 보이지 않게 바로 내림(Codex 12/06 16:47 그림 07 · 한 상태만)
  const cutBack = !!inote && inote.title === DRIVE_RELINK && rt.link().at === 'open';   // DRIVE_CUT(연결은 살아 있고 조종권만 빔)은 그대로
  const lineTxt = lineShort(line, rt.link().short), lineTone: IslandTone = line?.at === 'link' ? 'warn' : line?.at === 'handed' ? 'done' : 'lease';
  const ansFail = l.answerFail, ansLine = ansFail ? (ansFail.code === 'TIMEOUT' || ansFail.code === 'NO_GRANT' ? ANSWER_LOST : ANSWER_FAIL)[ansFail.accept ? 'accept' : 'reject'] : '';
  const warnRows = !!(lostLine || ansLine);
  // 주의 줄이 위 줄(끊김 · 정지 · 지나가는 알림)과 같은 제목이면 뺌(W118: 「로봇 연결이 끊겼습니다 · 다시 연결되면 조종 시작을 누르세요」 아래 「로봇 연결이 끊겼습니다 · 다시 연결되면 누르세요」)
  const headKey = (t: string) => noteKey(t.split(' · ')[0]);
  const leadHeads = new Set([offTag, lostLine, lineTxt, inote ? inote.title : '', d.stopLine?.text ?? ''].filter(Boolean).map((t) => headKey(t as string)));
  // 서버 끊김 줄이 있으면 아래 「서버 연결이 끊겨 조종할 수 없습니다 …」 주의 줄은 같은 뜻(W123 · 섬 한 상태 한 줄)
  const linkSaid = line?.at === 'link';
  const inoteDup = !!inote && (cutOnLink || cutBack || (!!lineTxt && headKey(inote.title) === headKey(lineTxt)) || (inote.title === LATCH_LINE && (!!stopTag || lockTag === LATCH_LINE)) || (!!lockTag && lockTag.endsWith(` ${sentence(inote.title)}`)));   // W133(mai 04:17): 잠금 줄 꼬리에 이미 있는 까닭(「로봇 연결 안 됨」 · 「웹 조종 꺼짐」)은 다시 쓰지 않음   // 잠금 줄이 이미 있으면 LATCHED 거절 알림(같은 글)은 다시 쓰지 않음(W127 · 섬 한 줄)   // 지나가는 알림이 위 줄과 같은 제목(「서버 연결 끊김 · 입력 0 전달 모름」)이면 그 줄 하나
  // 점검 · 로봇 설정 탭(팀장 X4 「옛 문구 삭제」 · 12/07 02:31): 조종 단추가 없는 칸이라 조종 안내(조종하려면 … 누르세요 · 조종권 까닭 · 동작 단추 까닭)는 섬에 쓰지 않음(driveTab 은 위 holdEl 자리). 리모컨 · 경고 · 끊김 줄은 그대로
  const keyWhyRow = driveTab && keyWhyIsle && !linkSaid && !leadHeads.has(headKey(keyWhyIsle)) ? keyWhyIsle : '', actWhyRow = driveTab && actWhyShown && !linkSaid && !leadHeads.has(headKey(actWhyShown)) ? actWhyShown : '';
  const leaseEl = remote ? <b data-u4-whyb="drive">{REMOTE_LINE}</b> : !driveTab ? null : mine ? (zoom ? null : <b>{r.holder?.driving === true ? LEASE_MINE : LEASE_HELD}</b>)
    : holder?.type === 'USER' && holder.id === c.user.id ? <b data-u4-other-screen>{otherScreen()}</b>
    : holder?.type === 'USER' ? <b><span translate="no">{holder.name || NONE}</span> <span>조종 중</span></b>
    : !holder && can && !d.off && !zoom ? <b data-u4-isle-start>{START_NEXT}</b> : null;   // 큰 보기는 키 안내 알약 「조종 시작 전」 이 같은 말   // 아무도 안 쥔 로봇(시뮬 등)도 남이 쥔 로봇과 같은 섬 한 줄(팀장 12/02 14:30 A1)
  // 알약은 보일 줄이 있을 때만(W118 · 팀장 「조종 시작 전 아래 빈 알약」): 주의가 덧말(d.notes)뿐이면 알약 꼴에서 덧말을 숨기므로 빈 알약이 됐음 → 조종권 줄로, 그것도 없으면 섬 없음
  const cautionRow = !!((heatEl && !heatHold) || keyWhyRow || actWhyRow);
  const isleLead = holdEl || heatHold || inote || warnRows || feedOn || !!lineTxt;
  // 맞춤 약함(W68)은 섬 주의 한 줄(W118 round 2b · mai 01:16 「쉬운 말 한 줄」) · 목표점 줄(W119)은 「조종 중」 알약 자리를 대신함(mai 01:12)
  const alignWeakTxt = weak ? ALIGN_WEAK_LINE : '';
  // W133 결정 (가)(mai 03:56): 카메라 · 라이다 칸은 「… 신호 없음」 한 줄 · 사람이 할 일이 있는 까닭만 섬 한 줄(랜선 · 현장 승인). 「보기만 하는 로봇」 · 시뮬 「서버 위치 없음」 은 버림
  //  섬 한 줄(W149 · run6 R-11): 서버 끊김이면 끊김 줄 하나 · 연결 전 · 끊긴 실기면 「로봇 연결 안 됨」(주의 줄)이 더 급해 「현장 승인 뒤 보임」 은 뺌
  //  깊이 보기(실기): 서버 V2 꺼짐(4404) · 늦음(마지막 판 그대로)은 칸 위 글 · 흐림 대신 섬 한 줄(팀장 12/03 04:42)
  const mediaTxt = line?.at === 'link' ? '' : o.fs.fault ? MEDIA_FAULT : !can && see && !r.sim && r.online && !hasPicture(o.fs.rgb) && !!driveFeedText(o.fs.rgb, 'rgb') ? FIELD_LATER
    : o.view === 'depth' && !r.sim && (can || see) ? depthIsle(o.fs.depth) : '';
  // 목표점 한 줄이 내 조종 알약(로봇 탭 「내가 조종 중」 · 큰 보기 키 안내 「조종 중」)을 대신함 = 섬 한 줄(mai 01:13 · 정지 · 경고 · 주의 · 리모컨이 있으면 그쪽이 먼저)
  const goalOwns = !!goalRow && mine && !isleLead && !cautionRow && !remote && !gaitWait;
  const leaseRow = !!leaseEl && !goalOwns && (remote || (!isleLead && !cautionRow && !alignWeakTxt && !mediaTxt && !gaitWait));
  // 한 줄 상태(연결 안 됨 · 맞춤 약함 · 보기 까닭) 하나만 있으면 알약으로 쉼: 작게 내려와 커졌다 돌아옴(팀장 12/07 그림 1 「의미 없이 넓게 시작」 · 다이나믹 아일랜드)
  const oneTxt = [lostLine, alignWeakTxt, mediaTxt, gaitWait].filter(Boolean);
  const oneLine = oneTxt.length === 1 && !holdEl && !heatHold && !(inote && !inoteDup) && !ansFail && !feedOn && !lineTxt && !goalRow && !cautionRow;
  const isleForm: 'full' | 'pill' | 'none' = oneLine ? 'pill' : isleLead || goalRow || alignWeakTxt || mediaTxt || gaitWait ? 'full' : cautionKey && cOpen ? 'full' : cautionRow || leaseRow ? 'pill' : 'none';
  const isleTone: IslandTone = holdEl || warnRows || feedOn || lineTxt ? isleTop([holdEl ? holdTone : null, warnRows ? 'warn' : null, feedTone, lineTxt ? lineTone : null]) : heatHold ? 'warn' : inote ? inote.tone : goalRow ? goalRow.tone : alignWeakTxt || mediaTxt || gaitWait ? 'caution' : cautionKey && (cOpen || cautionRow) ? 'caution' : 'lease';
  // 알약도 처음 · 글이 바뀔 때 펼친 꼴로 보인 뒤 알약(팀장 12/03 04:35 그림 150 · 152 「작게만 나오는 것 금지」 · island.tsx)
  const isleShown = useIslandExpand(isleForm, isleForm === 'none' ? '' : `${isleTone}|${cautionRow ? cautionKey : ''}|${leaseRow ? (remote ? 'remote' : mine ? 'mine' : holder?.type === 'USER' ? `u${holder.name}` : 'start') : ''}|${oneLine ? oneTxt[0] : ''}`);
  // 큰 보기(W118 round 2 · 팀장 「조종 시작 전」 자리가 곧 알림 자리): 알림이 있으면 키 안내 알약 자체가 그 알림으로 펼쳐짐(섬 하나 · 경고면 빨간 테). 따로 아래 상자 없음
  const merged = zoom && isleForm !== 'none';
  // W186: 알림이 있는 큰 보기 섬(merged)은 알림 줄만 · 키 안내 줄은 숨김(옛 키 줄 아래 알림이 붙어 684×140 덩어리 · 정지 잠금만 빼던 W127 을 모든 알림으로)
  const cutIsle = zoom && !!inote && !cutBack && (inote.title === DRIVE_CUT || inote.title === DRIVE_RELINK);   // 큰 보기: 끊김 섬이 떠 있는 동안 위 가운데 키 안내 알약(「조종 시작 전」)은 숨겨 표지 하나(GUARD eb38dd29 nit)
  const isleEl = useRef<HTMLDivElement>(null);
  const isleKey = `${isleShown}|${isleTone}|${inote ? inote.title : ''}|${holdEl ? 'h' : ''}${cautionKey}|${goalRow ? goalTone(goalRow) : ''}|${gaitWait ? 'g' : ''}`;   // 목표점 섬: 번호 · 남은 거리만 바뀌면 같은 꼴(글만 바꿈 · 앞 그림 교차 없음). 팀장 12/05 22:00 「목표점 1/2 · 남은 2.5 …」 잘림 = Delete 뒤 0.4 s 교차 중 앞 그림 말줄임
  // 섬 꼴 바뀜(island.tsx 한 규칙): 로봇 탭 알림 섬 = 나타남 내려옴 · 사라짐 올라감 · 꼴 바뀜 테 보간 + 글 교차 페이드. 큰 보기 키 안내 섬도 같은 보간(보통 보기 키 줄은 폭이 줄 폭 그대로라 보간 없음)
  useIslandMorph(isleEl, isleKey, { on: true, drop: true, keep: `isle:${r.id}` });
  useIslandMorph(keysEl, merged ? `alert|${isleKey}` : isle, { on: zoom, keep: `keys:${r.id}` });
  // 「조종 시작」(잠금 풀고 조종)은 섬 오른쪽 끝 한 자리(W118 round 2b · 팀장 01:06)
  // 내 조종 · 잠김이면 이 단추가 잠금 풀기 자리(W133: 아래 조종 단추는 「조종 끝내기」) → 빌린 조종 막음(lentWhy)이어도 보이고 누르면 까닭 · 풀기 표시(data-u4-drive-unlock)는 여기
  const isleGo = holdEl && relatch && can && (!lentWhy || mine) ? <button type="button" className="ibtn" onClick={driveClick} data-u4-isle-go data-u4-drive-unlock={mine || undefined} data-a23={mine ? 'resume' : undefined}
    aria-disabled={(mine && !!lentWhy) || undefined} aria-busy={(mine && goBusy) || undefined} title={(mine && lentWhy) || undefined}>{driveLabel({ mine: false })}</button> : null;   // 잠금 풀기 = 섬 「조종 시작」 하나(팀장 11/30 · Codex UI3 1) · 아래 「조종 끝내기」 = 잠금 유지한 채 반납(Codex UI4)
  const isleInner = <><div className="ibody">
    <div className="irows">
      {isleLead ? <>
        {lineTxt && <div className="irow" data-tone={lineTone} data-drive-line={line!.at}>{ISLE_IC[lineTone]}<div className="itx" role="status"><IsleText t={lineTxt} one={line!.at === 'link'} />
          {hotOn && hotOpen && <div id="isle-hotspot" className="ihot" data-hotspot-guide><HotSteps /></div>}</div>
          {hotOn && <button type="button" className="ibtn" data-reconnect onClick={() => rt.reconnect()}>다시 연결</button>}{/* 옛 머리줄 빨간 띠의 「다시 연결」(W126 · 띠를 섬 한 줄로 합침) */}
          {hotOn && <button type="button" className="ibtn" aria-expanded={hotOpen} aria-controls="isle-hotspot" data-hot onClick={() => setHotOpen(!hotOpen)}>{HOT_LABEL}</button>}</div>}
        {holdEl && <div className="irow" data-u4-isle-hold>{ISLE_IC[holdTone!]}<div className="itx">{holdEl}</div></div>}
        {feedOn && !!feedStops.length && <div className="irow" data-tone="stop" data-u4-isle-stops>{ISLE_IC.stop}<div className="itx" role="status">{feedStops.map((e, i) => <div key={String(e.key ?? i)} className="ifeed">{e}</div>)}</div></div>}
        {feedOn && feedRest.map((e, i) => { const t = feedLineTone(e); return <div key={String(e.key ?? i)} className="irow" data-tone={t} data-u4-isle-feed>{lineIcon(t)}<div className="itx">{isleLine(e)}</div></div>; })}
        {lostLine && <div className="irow" data-tone="warn" data-u4-isle-lost>{ISLE_IC.warn}<div className="itx" role="status"><IsleText t={lostLine} one /></div></div>}
        {ansFail && <div className="irow" data-tone="warn" role="alert" data-answer-fail={r.id} data-answer-code={ansFail.code}>{ISLE_IC.warn}<div className="itx"><IsleText t={`${r.name} · ${ansLine}`} /></div>
          <button type="button" className="ibtn" onClick={() => rt.dismissAnswer(r.id)}>닫기</button></div>}
        {heatHold && heatEl && <div className="irow" data-u4-safety>{ISLE_IC.warn}<div className="itx">{heatEl}</div></div>}
        {inote && !inoteDup && <div className="irow" data-tone={inote.tone}>{ISLE_IC[inote.tone]}<div className="itx" role="status" {...(inote.mark === 'why' ? { 'data-u4-why': '' } : inote.mark === 'peek' ? { 'data-u4-peek': '' } : inote.mark === 'voice' ? {} : { 'data-u4-isle-note': '' })}>
          {inote.sub && !sameNote(inote.sub, inote.title) ? <><b {...(inote.mark === 'voice' ? { 'data-u4-voice-tag': '' } : {})}>{inote.title}</b><small {...(inote.mark === 'voice' ? { 'data-u4-voice-bub': '' } : {})}>{inote.sub}</small></> : <IsleText t={inote.title} one={inote.title === LATCH_LINE} />}</div></div>}
      </> : null}
      {/* 목표점 한 줄(W119): 길 찾는 중 · 가는 중 · 남은 m · 도착 · 멈춘 까닭 */}
      {goalRow && <div className="irow" data-tone={goalRow.tone} data-u4-goal-line>{ISLE_IC[goalRow.tone]}<div className="itx" role="status"><IsleText t={goalRow.text} one /></div></div>}
      {alignWeakTxt && <div className="irow" data-tone="caution" data-u4-isle-align-weak>{ISLE_IC.caution}<div className="itx" role="status"><IsleText t={alignWeakTxt} /></div></div>}
      {gaitWait && <div className="irow" data-tone="caution" data-u4-gait-wait>{ISLE_IC.caution}<div className="itx" role="status"><IsleText t={gaitWait} one /></div></div>}
      {mediaTxt && <div className="irow" data-tone="caution" data-u4-isle-media>{ISLE_IC.caution}<div className="itx" role="status"><IsleText t={mediaTxt} one /></div></div>}
      {/* 주의(못 하는 까닭 · 관절 주의 · 입력 장치 · 느린 응답): 혼자면 ISLAND_CAUTION_MS 펼친 뒤 알약 · 정지 · 경고와 같이 있으면 그 아래 줄로 펼친 채 */}
      {cautionKey && cautionRow ? <div className="irow" data-tone="caution" data-u4-safety={(!heatHold && !!heatEl) || undefined}>{ISLE_IC.caution}<div className="itx">
        {!heatHold && heatEl}{keyWhyRow && <div role="status" data-u4-drive-why title={keyWhyRow}><IsleText t={keyWhyRow} /></div>}{actWhyRow && <div data-u4-act-why><IsleText t={actWhyRow} /></div>}</div></div> : null}
      {leaseRow ? <div className="irow" data-u4-isle-lease>{ISLE_IC.lease}<div className="itx">{leaseEl}</div></div> : null}
    </div>
    <div className="inotes" ref={notesBox} data-u4-notes>{d.notes}</div>
  </div>{isleGo}</>;
  const island = <div ref={isleEl} className="isle" data-u4-alert={isleShown} data-u4-alert-tone={isleTone} style={zoom ? undefined : { top: `${tagTop + ISLE_TOP}px` }} aria-live="polite">{isleInner}</div>;
  // 정보 한 줄(W111): 로봇 탭 = 3D 칸 아래 줄(foot) 앞 · 큰 보기 = 아래 동작 단추 줄 위 가운데
  const infoEls = <>{qrInfo}{remoteWalk}</>;
  const hasInfo = !!(qrInfo || remoteWalk);
  const ctlBtns = <>
        {/* 조종 단추 한 자리(W133 · mai 03:14): 조종권 없음 = 「조종 시작」(잠금이면 풀고 조종) · 내 조종 = 「조종 끝내기」(잠금이어도 같은 자리 · 잠금은 유지한 채 lease.release · final9 그대로 · Codex UI4). 잠금 풀기는 섬 「조종 시작」 하나(isleGo · 팀장 11/30) */}
        <div className={`g dk btn${mine ? ' drv' : ''}`} role="button" tabIndex={0} data-u4-drive={mine ? 'mine' : 'take'} data-u4-drive-unlock={(!mine && relatch) || undefined} data-a23={!mine && relatch ? 'resume' : undefined} aria-disabled={mine ? (!can && !relatch && !backable) || undefined : !can || d.off || !!d.takeWhy || !!next || (relatch && !!lentWhy) || undefined} aria-busy={(!mine && relatch && goBusy) || undefined} title={(!mine && relatch && lentWhy) || driveWhy || undefined}
          onClick={mine && relatch ? endDrive : driveClick}>
          <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><line x1="6" x2="10" y1="11" y2="11" /><line x1="8" x2="8" y1="9" y2="13" /><line x1="15" x2="15.01" y1="12" y2="12" /><line x1="18" x2="18.01" y1="10" y2="10" /><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z" /></svg>{driveLabel({ mine, other: !mine && holder?.type === 'USER' && holder.id === c.user.id })}</div>
        {(() => {   // D11 조종권 단추: 서버 lease_actions 그대로(none · 모름 = 없음). 회수 · 돌려주기 전에는 내 입력을 0 으로
          const x = rt.get(r.id), now0 = leaseNow(r), a = now0 === 'request' && x.outgoing && !x.lease ? 'cancel' as const : now0, recalling = a === 'recall' && x.busy === 'take', t = a && (recalling ? '회수 중…' : LEASE_LABEL[a]);   // 보낸 요청의 답 전 · 서버 프레임 전에는 「요청 취소」(서버가 다른 값을 주면 그 값)
          const held = recalling || (a === 'cancel' && !!x.outgoing?.canceling) || (a === 'request' && x.cooldown > rt.now());   // 취소 중 · 재요청 제한(폰 조종 단추와 같게)
          if (!a || !t || a === 'return') return null;   // 돌려주기는 「조종 끝내기」 가 한다(letGo · 같은 역할 단추 둘 없음 · 팀장 12/02 15:20)
          const go = () => { if (a === 'request') rt.askDuration(r.id); else if (a === 'cancel') rt.cancel(r.id); else { d.zero(); o.recall(); } };
          return <div className="g dk btn lease" role="button" tabIndex={0} data-u4-lease={a} data-a23={a === 'recall' ? 'recall' : undefined} aria-disabled={held || undefined} onClick={held ? undefined : go} onKeyDown={(e) => { if (e.key === 'Enter' && !held) go(); }}>{t}</div>;
        })()}
        {(() => {   // 넘겨주기(팀장 12/05 21:06): 내 조종권일 때만. 받는 사람이 7 초 안에 받기를 눌러야 넘어감(GiveWin)
          const x = rt.get(r.id);
          if (!mine || !x.lease) return null;
          const waiting = !!x.giveOut, go = () => { if (!waiting) rt.giveAsk(r.id); };
          return <div className="g dk btn lease" role="button" tabIndex={0} data-u4-give aria-disabled={waiting || undefined} onClick={go} onKeyDown={(e) => { if (e.key === 'Enter') go(); }}>{giveLabel(x)}</div>;
        })()}
        {/* 로봇 마이크 「헤이 풋홀드」 켜고 끄기 = 말하기 위에 늘 보임(팀장 12/07 13:51). 시뮬 · 연결 끊김은 밝은 회색 · 누르면 까닭 한 줄 */}
        <RobotWakeSwitch robot={r.id} sim={!!r.sim} why={say} />
        {voiceOn && <div data-go="u4_3_voice" className="g dk btn talk" role="button" tabIndex={0} aria-pressed={talk.phase === 'listen'} data-voice={talk.phase} data-a23="talk" aria-disabled={voiceSrv ? undefined : true}
          onClick={() => { if (voiceSrv) talk.toggle(); else say(VOICE_NO_SERVER); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) { if (voiceSrv) talk.toggle(); else say(VOICE_NO_SERVER); } }}>
          <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><path d="M12 19v3" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><rect x="9" y="2" width="6" height="13" rx="3" /></svg>{talk.phase === 'listen' ? '듣는 중' : talk.phase === 'send' ? '보내는 중' : '말하기'}</div>}
        {/* 「음성 명령 보기」 = 말하기 단추 오른쪽(R101 · 팀장 12/02 14:30 · FIX-LIST 9). 조종권과 상관없이 늘 누를 수 있음(보기만) */}
        {voiceOn && <div className="g dk btn talkhelp" role="button" tabIndex={0} data-u4-voice-guide onClick={() => setVoiceHelp(true)}
          onKeyDown={(e) => { if (e.key === 'Enter') setVoiceHelp(true); }}>
          <svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><path d="M12 17h.01" /></svg>음성 명령 보기</div>}
  </>;
  // 종류 표지 한 자리(B2.3 · 시안 m5 · m6): 로봇 설정 탭은 설정 제목 옆, 그 밖 탭은 머리 줄 이름 옆. 두 곳에 함께 두지 않음(같은 정보 두 번)
  const kindTag = demo ? DEMO : r.sim ? SIM_TAG : REAL_TAG;
  return <>
    <div className="hdr" data-robot-head={r.id}><span className="ttl" style={{ fontSize: '26px', marginRight: '6px', display: 'inline-flex', alignItems: 'center', minWidth: 0, maxWidth: '300px', flexShrink: 1 }}>
      <span translate="no" title={r.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} data-robot-name>{r.name}</span>{kindTag}</span>
      <span className="g dk st" data-cell="link" data-cut={cut || undefined} data-body-lost={bodyLost || undefined} aria-label={cut ? LINK_CUT : undefined} title={cut ? LINK_CUT : undefined}>{cut || bodyLost ? <span style={{ color: '#f2b705', display: 'inline-flex' }}>{IC_LINK}</span> : IC_LINK}{bodyLost ? <span style={BODY_LOST_STYLE}>{linkMain}</span> : linkMain}<small>{linkSub}</small></span>
      <span data-go="u4_7_mode" className="g dk st" data-cell="mode" data-a23="mode" aria-disabled={noGait || d.gait.scan || undefined} data-scan-lock={d.gait.scan || undefined} title={noGait ? NO_GAIT : 'Shift + 1 ~ 4'} role="button" tabIndex={0} data-empty={modeNone || undefined}
        onClick={modeTap} onKeyDown={(e) => { if (e.key === 'Enter') modeTap(); }}>{IC_MODE}{mode}<small data-control={s?.control ?? ''} {...(noGait ? { 'data-gait-none': '' } : {})}>{modeSub}</small></span>
      <span className="g dk st" data-cell="battery" data-empty={!batOn || undefined} data-tone={(batOn && batTone) || undefined}>{BAT_IC}{batOn ? <span data-bat={batPct(soc!)} data-charging={av?.charging || undefined} style={batStyle}>{batMain}</span> : batMain}<small style={batStyle}>{batSub}</small></span>
      <span className={`g dk st${tempCls}`} data-cell="temp" data-heat={heat ?? undefined} data-empty={hotJ == null || undefined}>{IC_TEMP}{tempMain}<small>{tempSub}</small></span>
      <div className="seg2" style={{ marginLeft: 'auto' }} role="tablist">
        {([['drive', '조종', ''], ['check', '점검', 'u4_4_check'], ['settings', '로봇 설정', 'u4_5_settings']] as const).map(([k, t, go]) =>
          <span key={k} {...(go ? { 'data-go': go } : {})} className={tab === k ? 'on' : ''} data-seg={t} role="tab" aria-selected={tab === k} tabIndex={0} onClick={() => setTab(k)}>{t}</span>)}
      </div></div>
    {/* 시안 u11_4: 리모컨 우선이면 모드 칸 아래 「걷는 중 · 멈춘 뒤 바꾸기」(걷는 동안만) · 조종 단추 위 「리모컨 조종 중」. 큰 보기는 임무 카드 아래 · 조종 단추 칸 맨 위 */}
    <div className="stage3d" ref={stageEl} onDoubleClick={tab === 'drive' ? stageDbl : undefined} title={tab === 'drive' && !stageBig ? '더블클릭하면 화면 가득 봅니다' : undefined} {...(stageBig ? { 'data-u4-stagebig': '' } : {})} data-stale={pose ? undefined : ''} data-line={line?.at} data-u4-legs={legMode(shown?.q ?? null, down, moving)} data-u4-pad={pad ?? ''} data-u4-sim={sim ? '' : undefined}><Stage r={r} q={shown?.q ?? null} tilt={shown?.wxyz ?? null} odom={att?.odom ?? null} down={down} walk={moving} pad={pad} drive={drive} hot={hot} temps={tab === 'check' ? temps?.joints ?? null : null}
      at={mapPose(online && !stale ? onMap(s?.location) : null)} atAt={online ? s?.location?.updated_at ?? null : null} view={stageView}
      tracks={tracks} />
      <RobotDemoIncident robotId={r.id} />
      {stageBig && <ZBack go={() => bigStage(false)} mark="data-u4-stageback" />}
      {/* 오른쪽 위(시안 u4_1 「끌어서 돌려 보기」 안내 자리) · 시점 바꾸기는 점 없는 단추(화살 + 바뀔 시점 · GUARD 5d890ced 1 · W98): 점 칩은 지금 시점 표지로 읽혔음 */}
      {/* 왼쪽 위 줄 칸(STOP 상태 → 잠금 안내 → 실시간 정보): 흐름으로 쌓고 줄바꿈 · 폭은 말풍선(left 58%) 앞에서 끝나 겹치지 않음(Codex a93b9c18 P2 · K5) */}
      {!zoom && tab === 'drive' && <div className="leftcol" style={{ top: `${tagTop + (stageBig ? 56 : 0)}px` }} data-u4-leftcol>
        <LiveMetrics s={live ? s : null} robot={r.id} sim={robotKind(r) !== 'real'} />
      </div>}{/* D6 실시간 정보 · 안전 알림이 있으면 그 아래 */}
      {/* 오른쪽 위 줄 칸(W100 · 팀장 18:59 「모든 칸은 위아래 줄이 맞아야」): 시점 단추 줄 → 그 아래 안내 말풍선. 왼쪽 줄 칸과 같은 위 · 같은 안쪽 여백(24) */}
      <div className="stager" style={{ top: `${tagTop}px` }} data-u4-stager>
      <div className="stagetr" data-u4-stagetr><button type="button" className="g dk tag vbtn" style={{ position: 'static', cursor: 'pointer', pointerEvents: 'auto' }} data-u4-stageview={stageView} aria-pressed={stageView === 'follow'}
        aria-label={sideAria(stageView === 'front')} onClick={() => setStageView((v) => (v === 'front' ? 'follow' : 'front'))}>{SWAP_IC}{sideLabel(stageView === 'front')}</button>
        {tab === 'drive' && <span className="g dk tag hint" style={{ position: 'static' }} data-u4-drag-hint>{DRAG_IC}끌어서 돌려 보기</span>}
      </div>
      </div>
      {!zoom && island}{/* 로봇 탭 알림 섬: 3D 칸 위 가운데(W111) */}
      {tab === 'check' ? <div className="foot" data-u4-legend><span className="g dk tag" style={{ position: 'static', color: '#00c389' }}>보통</span><span className="g dk tag" style={{ position: 'static', color: heatCss('warn') }}>주의 60 °C</span><span className="g dk tag" style={{ position: 'static', color: heatCss('crit') }}>위험 70 °C</span></div>
      // 아래 알약 한 틀(팀장 12/03 04:55 168~174.png · 실기 = 데모 = 시뮬): 자세 · 걷기 알약 + 위치 알약. 시뮬은 위치 알약에 현장 이름(옛 파란 「시뮬 · 현장」 + 「시뮬 로봇」 따로 꼴)
      : tab === 'settings' ? null : <div className="foot" data-u4-simfoot={sim ? '' : undefined}>{!zoom && infoEls}<span className="g dk tag" style={{ position: 'static', color: '#00c389', minWidth: '178px', justifyContent: 'center' }} data-u4-walk={walkNone ? 'none' : ''} data-a23="speed" aria-label={walkNone ? GAIT_UNKNOWN : undefined}>{walkTxt}</span>
        {/* 지도 위치 맞추기(W100 · 팀장 18:59): 승인 지도가 있고 맞출 수 있을 때(실기 · 위치 옴 · 담당 · 총괄)만 단추 하나 · 상태는 단추 글. 그 밖에는 글 · 단추 둘 다 없음 */}
        {sim ? <span className="g dk tag" style={{ position: 'static', color: '#ffffff' }} data-u4-loc data-u4-simplace>{place ? <span translate="no">{place}</span> : '현장 모름'}</span>
          : alignBtn ? <button type="button" className="g dk tag u4-al-open" style={{ position: 'static', ...(weak ? { color: '#f2b705' } : {}) }} title={weak ? ALIGN_WEAK_WHY : stale ? ALIGN_STALE : undefined}
          onClick={alignOpen} data-u4-align-open={placed || stale ? 'again' : 'first'} data-u4-align-weak={weak || undefined} data-u4-loc>{alignText}</button>
          : placed && <span className="g dk tag" style={{ position: 'static', color: '#ffffff' }} data-u4-loc>위치 추정 켜짐</span>}
        <span className="mu2 jnote" data-u4-jointnote={pose ? 'q' : down ? 'posture' : moving ? 'walk' : 'none'}>{pose ? '' : down ? (pad === 'charge' ? '관절값이 없어 충전 자세(엎드림)로 그림' : '관절값이 없어 자세 값(엎드림)으로 그림') : moving ? '관절값이 없어 걷는 속도로 걷기 꼴을 그림' : ''}</span></div>}</div>
    {tab === 'settings' ? <div className="right" data-u4-can={can || undefined}>{/* 로봇 설정도 점검처럼 오른쪽 칸(팀장 20:03 · 16) · 창(팝업) 아님 */}
      <div className="pane2 set" role="region" aria-label="로봇 설정" data-u4-tab="settings">
        {/* 「점검으로 돌아가기」 는 위 탭(점검)과 같은 일이라 뺌(시안 u4_5 · W98). 머리 줄은 Settings 가 그림(오른쪽 「기본값으로 되돌리기」) */}
        <Settings c={c} r={r} head={<span className="ttl">로봇 설정</span>} /></div></div>
      : tab === 'check' ? <div className="right" data-u4-can={can || undefined}><Check key={r.id} c={c} r={r} meas={c.user.role === 'ORG_ADMIN' && can && mine && d.measure ? d.measure : null} measLock={c.user.role === 'ORG_ADMIN' && !(can && mine) ? MEAS_LOCK : ''} /></div>
      : <div className="right" data-u4-can={can || undefined} {...(zoom || stageBig ? { 'data-u4-zoom': '' } : {})} {...(stageBig ? { 'data-u4-over': '' } : {})}><div className="views" ref={viewsEl} aria-label="로봇 보기" onDoubleClick={zoomDbl} title={zoom ? undefined : '더블클릭하면 크게 봅니다'}>
      {/* 큰 보기 왼쪽 위: 돌아가기 · 보기 고르기 줄 아래에 어떤 로봇인지(이름 · 종류 · 팀장 11/30 00:53) */}
      {zoom && <div className="g dk zback" role="button" tabIndex={0} data-u4-zback onClick={() => flip(false)} onKeyDown={(e) => { if (e.key === 'Enter') flip(false); }}><svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><path d="m15 18-6-6 6-6" /></svg>돌아가기<small>Esc</small></div>}
      {aligning ? <AlignPane robot={r.id} loc={online ? s?.location : null} may={mayAlign} moving={moving} cancel={c.cancel} close={() => setAligning(false)} done={(m) => { setAligning(false); say(m); }} />
        : vw === 'map' ? map3d : !mainCamera && <div className="mapv" data-u4-big={vw}>{vw === 'lidar' ? <Lidar feed={lidarFeed} sim={!!r.sim} go2={shown} same goal={lidarPick} /> : vw === 'rgb' ? <RearCam r={r} b={b} site={demoSite} cyber={sim} down={down} walk={moving} pick={goalPick} /> : <Feed fs={fs} ch={vw} big can={can} sim={!!r.sim} see={see} simF={simDepth} />}
          {vw !== 'rgb' && <SrcTag v={vw} />}</div>}   {/* 큰 칸 위 가운데 이름 섬 「● 라이다」 · 「● 깊이」(팀장 12/03 14:34 「앞 카메라 섬 정보가 '점 라이다' 로」 · FIX-LIST 다듬기 13 · RB56). 라이다는 앞 / 뒤 단추와 나란히 */}
      {(mainCamera || insetCamera) && <div className={insetCamera ? 'small' : 'mapv'} data-u4-big={mainCamera ? 'rgb' : undefined}
        data-swap={insetCamera ? '1' : undefined} data-cam-inset={insetCamera || undefined} data-u4-sub-view={insetCamera ? 'rgb' : undefined}
        role={insetCamera ? 'button' : undefined} tabIndex={insetCamera ? 0 : undefined}
        onClick={insetCamera ? swapSub : undefined} onKeyDown={insetCamera ? (e) => { if (e.key === 'Enter') swapSub(); } : undefined}>
        {front}
        {canStream && cameraLive && <span className="g dk tag simtag" data-u4-simtag data-u4-camtag>앞 카메라</span>}
        {insetCamera && <span className="cl" data-u4-srctag="rgb">앞 카메라</span>}{/* 작은 칸 이름표도 「● 앞 카메라」(라이다 · 깊이 작은 칸과 같은 꼴 · RB56) */}
      </div>}
      {/* 신호 약함(12/03 팀장 04:20): 새 위치가 WEAK_MS 넘게 안 오거나 서버가 묵은 위치(stale_ms)를 줄 때. 장면 · 지도는 그대로, 로봇은 마지막 자리 */}
      {b.loc && (staleMs(b.loc) > 0 || (trackOf(r.id).age() ?? 0) > WEAK_MS) && <span className="g dk tag weaksig" data-u4-weak role="status">신호 약함</span>}
      {splat && b.v && !aligning && <MapSplat key={splat} version={b.v.id} onBytes={realBot ? setScanSplat : undefined} />}
      {!splat && liveAsk && !aligning && <button type="button" className="g dk u4-splat-toggle" data-u4-splat-toggle data-u4-livesplat-toggle aria-pressed={liveOn} onClick={() => setLiveOn((x) => !x)}>실사 표면</button>}
      {!aligning && (() => { const sel = <div className="g dk vsel">{VIEWS.map(([k, t]) => { const lock = false; return <span key={k} className={tabOn === k ? 'on' : undefined} data-view={k} role="button" tabIndex={lock ? -1 : 0} aria-pressed={tabOn === k} aria-disabled={lock || undefined} onClick={lock ? undefined : () => pickRef.current(k)}><One t={t} />{k !== 'map' && (k === vw || k === subV) && (can || see) && !r.sim && (k === 'rgb' && vw === 'rgb' && canStream && cameraLive ? <i className="fd-dot" data-feed-dot="live" aria-label="받는 중" /> : <FeedDot f={fs[k]} ch={k} quiet />)}</span>; })}</div>;   // 단추 넷 늘 같은 자리 · 임무 전 4 지도 = 회색 잠금 · 글 · 배지 없음(W114 · 팀장 23:05 · 21:32)
        // 지도 이름표(「지도 없음」)는 큰 보기 · 일반 보기 모두 보기 단추 줄 바로 오른쪽(팀장 12:50 47.png · 조정 14:55)
        return <div className="zbar" data-u4-zbar>{sel}<MapName place={place} b={b} /></div>; })()}
      {!insetCamera && <div className="small" data-swap="1" data-cam-inset data-u4-sub-view={subV} role="button" tabIndex={0} onClick={swapSub}
        onKeyDown={(e) => { if (e.key === 'Enter') swapSub(); }}>
        {small}<span className="cl" data-u4-srctag={subV === 'map' ? undefined : subV}><One t={VIEWS.find(([k]) => k === subV)![1]} /></span>
      </div>}
      {zoom ? <div className="zleft" data-u4-zleft>{zcard}<LiveMetrics s={live ? s : null} robot={r.id} sim={robotKind(r) !== 'real'} /></div>
        : !aligning && jobCard}
      {/* 멈춘 임무 단추(팀장 11/30 01:13 · 01:06 배열): 조종권을 쥔 뒤 멈춘 임무가 있을 때만 「임무 재개」 · 「… 복귀」 · 「임무 취소」. 스틱 · 키 입력이 도는 동안은 접고(조종을 가리지 않게)
          입력이 0 이 되면(손을 뗌 · 정지 · 조종 끝) 다시 보인다. 큰 보기에서는 오른쪽 아래 조종 단추 한 줄 칸(zdock) 맨 위 작은 묶음 */}
      {zoom || stageBig ? <div className={`zdock${locked ? ' dim' : ''}`} data-u4-zdock>{vgos}{ctlBtns}{stopSlot}</div> : <>{stopSlot}{vgos}</>}
    </div>
      <div className={`ctl${locked ? ' dim' : ''}`}>
        {!zoom && !stageBig && ctlBtns}
        {/* 한 줄(시안 u4_1)에 맞게 짧은 말 · 긴 뜻은 title. 1920 폭에서 넘침 0 을 잼(조정 11-28 20:07) */}
        {/* D10: 단축키 칸은 늘 보임 · 못 누르는 까닭은 그 칸 위 한 줄(잘리면 title 로 전체 글 · 확대 화면은 두 줄까지) */}
        {/* 큰 보기 키 안내(팀장 12:50): 들어오면 3 초 다 보이고, 그 뒤 다이나믹 아일랜드처럼 폭 · 높이가 줄며 한 줄(까닭 · 지금 상태)로. 마우스 · ? 로 다시 펼침 */}
        {merged ? <div ref={keysEl} className="isle" data-u4-keys data-u4-island="alert" data-u4-keys-hide={keysMini || undefined} data-u4-alert={isleShown} data-u4-alert-tone={isleTone} aria-live="polite" onMouseEnter={() => hoverKeys(true)} onMouseLeave={() => hoverKeys(false)}>
          {isleInner}</div>
          : <div ref={keysEl} className={`g dk keys${isle === 'mini' ? ' mini' : ''}`} data-u4-keys data-u4-island={isle} data-u4-keys-hide={keysMini || undefined} data-u4-keys-cut={cutIsle || undefined} style={cutIsle ? { visibility: 'hidden' } : keysMini && goalOwns ? { display: 'none' } : undefined} data-u4-keys-goal={(keysMini && goalOwns) || undefined} onMouseEnter={() => hoverKeys(true)} onMouseLeave={() => hoverKeys(false)} title={keysMini ? undefined : hintText(keyHint)}>
          {keysMini && mine ? <button type="button" className="kre" aria-label={KEYS_REOPEN} title={KEYS_REOPEN} onClick={showKeys} data-u4-keys-reopen>{KEYS_IC}</button>
          : keysMini ? <div className="kmini" role="status" data-u4-keys-mini title={miniLine}>{miniLine}</div> : <div className="kin">
          <KeyLine><Hint h={keyHint} /></KeyLine></div>}</div>}
        {zoom && !merged && island}{/* 큰 보기: 알림이 없을 때 자리 없는 섬(덧말 재기용) · 알림이 있으면 위 키 안내 알약이 곧 섬(W118) */}
      </div>
      <div className={`deck joybig${locked ? ' dim' : ''}`} data-u4-deck data-ready={ready || undefined}>
        <Stick side="L" put={stickPut} show={[-keyPos[1], -keyPos[0]]} sim={!!d.sim} /><Stick side="R" put={stickPut} show={[-keyPos[2], 0]} sim={!!d.sim} />
        <div className="act">{ACTS.map(([name, t, em, ic]) => {
          // W181 단추 표: 엎드린 동안 「엎드리기」 는 숨기지 않고 회색 · 누르면 섬 한 줄 까닭(ACT_ALREADY_LYING). 「일어서기」 는 제 자리 그대로.
          //  단추마다 리모컨 조합 글(팀장 12/02 15:20 빠짐 금지): 일어서기 L2+A(엎드리기와 같은 키 · 리모컨이 오감) · 앉은 뒤 일어서기 = RiseSit R1+B
          const lyingDown = name === 'StandDown' && acts.lying, why = actCommon || (simStock && res?.status === 'RUNNING' ? ACT_SIM_BUSY : '') || (lyingDown ? ACT_ALREADY_LYING : '');
          const key = name === 'StandUp' && up === 'RiseSit' ? 'R1+B' : em;
          return <div key={name} className={why ? 'no' : undefined} role="button" tabIndex={0} data-u4-act={name}
            aria-disabled={why ? true : undefined} title={why || undefined} onClick={() => (!mine ? peekNeed.current() : why ? say(why) : act(name))}>
            <span><svg className="ic" viewBox="0 0 24 24" style={IC24}>{ic}</svg></span>{t}<em>{key}</em></div>;
        })}</div>
        {zoom && hasInfo && <div className="zinfo" data-u4-info>{infoEls}</div>}{/* 큰 보기 정보 한 줄: 동작 단추 줄 위 가운데(W111 · 옛 조이스틱 칸 위 글 자리) */}
      </div>
    </div>}
    {voiceHelp && <VoiceModal veil="veil" robot={{ id: r.id, sim: !!r.sim }} close={() => { setVoiceHelp(false); requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-u4-voice-guide]')?.focus()); }} />}
    {modeNow && <><div className="veil" onClick={closeMode} />
      <div className="g modal" style={{ width: '560px' }} role="dialog" aria-label="걷기 모드 바꾸기" data-u4-mode>
        <span className="ttl">걷기 모드를 {GAITS.find((x) => x.g === modeAsk)!.name} 로 바꿀까요?</span>
        <p className="mu" style={{ fontSize: '14px', marginTop: '10px', lineHeight: '1.55' }}>{`${modeKey ? modeKeySay(modeKey) : 'Shift + 1 ~ 4 로도 바꿉니다.'} ${MODE_REST}`}</p>
        <div style={{ display: 'flex', gap: '8px', marginTop: '18px' }}>{GAITS.map((x) => {
          const off = !!d.gait.avail && !d.gait.avail.includes(x.g), on = x.g === modeAsk;
          return <div key={x.g} className="fld" role="button" tabIndex={0} aria-pressed={on} aria-disabled={off || undefined} title={off ? '이 로봇에서 지금 쓸 수 없는 모드입니다.' : undefined} data-u4-gait={x.g}
            style={{ flex: '1', justifyContent: 'center', ...(on ? { border: '1.5px solid var(--pr)', color: 'var(--pr3)', fontWeight: 800 } : {}), ...(off ? { opacity: 0.45 } : {}) }}
            onClick={() => { if (!off) setModeAsk(x.g); }}>{x.name}</div>;
        })}</div>
        <div style={{ display: 'flex', gap: '10px', marginTop: '22px' }}>
          <div className="fld xclose" role="button" tabIndex={0} style={{ flex: 'none', width: 'calc(50% - 5px)', boxSizing: 'border-box', justifyContent: 'center', height: '52px' }} data-u4-mode-cancel onClick={closeMode}>취소</div>
          <div className="btnp" role="button" tabIndex={0} style={{ flex: 'none', width: 'calc(50% - 5px)', boxSizing: 'border-box', height: '52px', fontSize: '15px' }} data-u4-mode-go
            onClick={() => { const g = modeAsk!; setModeAsk(null); if (lentWhy) say(lentWhy); else modeBind.go(() => d.gait.press(g)); }}>{GAITS.find((x) => x.g === modeAsk)!.name} 로 바꾸기</div>
        </div>
      </div></>}
    {endAsk && hand && <><div className="veil" onClick={() => { if (!handBusy) setEndAsk(false); }} />
      <div className="g modal hpick" style={{ width: '640px' }} role="dialog" aria-label={HAND_GO} aria-busy={handBusy || undefined} data-u4-hand>
        <HandoverPick from={r} rows={handoverRows(r, c.robots, (id) => rt.get(id).state)} busy={handFlow.busy} why={handWhy} back={() => { setHand(false); setHandWhy(''); if (handFromCard.current) { handFromCard.current = false; setEndAsk(false); } }} go={handGo} wait={handFlow.wait} start={() => { setHandWhy(''); handFlow.start(rt.get(r.id).lease); }} />
      </div></>}
    {endAsk && !hand && <><div className="veil" onClick={() => setEndAsk(false)} />
      <div className="g modal" style={{ width: '520px' }} role="dialog" aria-label={END_ASK} data-u4-end-ask>
        <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">{END_ASK}</span>
          {/* 팀장 18:59 · 21:32 · 시안 s5_end_choose: 고름은 이어 하기 · 충전 자리로(+ 넘기기)만 · 「계속 조종」 고름 없음(W176). X 는 창 닫기(조종권 그대로) */}
          <span className="xclose" role="button" tabIndex={0} aria-label="닫기" data-u4-end="close" onClick={() => setEndAsk(false)} onKeyDown={(e) => { if (e.key === 'Enter') setEndAsk(false); }}><svg className="ic" viewBox="0 0 24 24" style={{ width: '22px', height: '22px' }}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></span>
        </div>
        {endProg && <><p className="endline" data-u4-end-line>{endProg.line}</p>
          <div className="endbar" aria-hidden="true" data-u4-end-bar>{Array.from({ length: endProg.total }, (_, i) => <i key={i} data-on={i < endProg.n || undefined} />)}</div></>}
        <div className="endopts">
          <button type="button" className="btnp" onClick={() => endWith('resume')} data-u4-end="resume">{END_RESUME}</button>
          {returnOp.on && <button type="button" className="fld" onClick={() => endWith('return')} data-u4-end="return">{END_HOME}</button>}
          {/* W108 임무 넘기기(옛 「임무 취소」 자리 · 시안 s6_hand_choose) */}
          <button type="button" className="fld" disabled={!!handoverOff()} onClick={() => { handFromCard.current = false; setHandWhy(''); setHand(true); }} data-u4-end="handover">{HAND_GO}</button>
        </div>
        {handoverOff() && <p className="hwhy" role="status" data-hand-off>{HAND_OFF}</p>}
      </div></>}
    {askNow && <><div className="veil" onClick={restart.close} />
      <div className="g modal" style={{ width: '560px' }} role="dialog" aria-label="다시 시작 확인" data-u4-restart-ask>
        <span className="ttl">{RESTART_ASK(r.name)}</span>
        <p className="mu" style={{ fontSize: '14px', marginTop: '10px', lineHeight: '1.55' }}>그 자리에서 일어선 뒤 조종과 동작이 다시 켜집니다. 주변에 사람이 없는지 보세요.</p>
        {askWhy && <p role="status" style={{ fontSize: '13.5px', marginTop: '10px', color: '#ff4d4f' }} data-u4-restart-why>{askWhy}</p>}
        <div style={{ display: 'flex', gap: '10px', marginTop: '22px' }}>
          <button type="button" className="fld xclose" style={{ flex: 'none', width: 'calc(50% - 5px)', boxSizing: 'border-box', justifyContent: 'center', height: '52px', fontFamily: 'inherit', fontSize: 'inherit', color: 'inherit', cursor: 'pointer' }} data-u4-restart-cancel onClick={restart.close}>취소</button>
          <button type="button" className="btnp" style={{ flex: 'none', width: 'calc(50% - 5px)', boxSizing: 'border-box', height: '52px', fontSize: '15px', fontFamily: 'inherit', border: '0', cursor: 'pointer' }} data-u4-restart-go
            onClick={() => { const no = unlockNo(); if (rt.get(r.id).state?.latched !== true && rt.get(r.id).lease) restart.close(); else if (!no) restart.go(() => resumeNow(askOp.current)); else { setAskWhy(no); say(no); } }}>일어서기</button>
        </div>
      </div></>}
  </>;
}

/** 로봇 0대: 시안 틀(목록 제목 · 추가 단추 · 머리 칩 · 칸)은 그대로, 값만 「없음」 */
function Empty({ add, none }: { add: () => void; none?: ReactNode }) {
  return <>
    <div className="pane rail"><div className="row" style={{ justifyContent: 'space-between', padding: '0 6px 12px' }}><span className="ttl">로봇</span>
      <span data-go="u4_6_add" className="btns addbtn" style={{ height: '34px', padding: '0 11px', fontSize: '12.5px' }} role="button" tabIndex={0} onClick={add} data-u4-add>
        <svg className="ic" viewBox="0 0 24 24" style={{ width: '14px', height: '14px' }}><path d="M5 12h14" /><path d="M12 5v14" /></svg>로봇 추가</span></div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }} /></div>
    <div className="hdr" data-robot-head=""><span className="ttl" style={{ fontSize: '26px', marginRight: '6px' }}>로봇 0 대</span>
      {['연결', '모드', '배터리', '최고 관절 온도', '조종자'].map((k) => <span key={k} className="g dk st"><small>{k}</small></span>)}</div>
    <div className="stage3d">{none}</div>
    <div className="right"><div className="views" aria-label="로봇 보기" /></div>
  </>;
}
/** 목록 = 시안 u4 처럼 실기 + 시뮬(시뮬 줄은 rehearse 파란 점선). 끝낸 시뮬 슬롯(fake idleSim: 담당 없음 · 데모 아님 · 임무 없음)만 뺀다.
 *  임무 판정 state 는 App 고르기와 같게(요약만 받는 로봇은 목록 current_run). 고른 로봇이 목록에 없으면 첫 줄로(머리줄 STOP 대상 = 화면) */
function Real({ c, add }: { c: Ctx; add: () => void }) {
  // 쥔 · 움직이는 끝낸 슬롯은 빼지 않음: App pool(STOP 대상)과 같은 판정(Codex dc43e90a P1-1)
  const robots = c.robots.filter((x) => inUse(x) || !idleSim(x, x.unknown === 'summary' ? null : rt.get(x.id).state)), robot = robots.find((x) => x.id === c.robot.id) ?? robots[0], demo = useDemo(c.cancel);
  useEffect(() => { if (robot && robot.id !== c.robot.id) c.pick(robot.id); }, [robot?.id, c.robot.id]);
  if (!robot) return <Empty add={add} />;
  const rc = { ...c, robot, robots };
  return <Demo.Provider value={demo}><Rail c={rc} sel={robot.id} add={add} /><Robot1 key={robot.id} c={rc} r={robot} /></Demo.Provider>;
}

const light = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';

/** 로봇 탭 PC 화면(App 의 로봇 탭 본문). c 가 null 이면 로봇 0대 */
export function RobotTab({ c, user, refresh, cancel }: { c: Ctx | null; user: Ctx['user']; refresh: () => void; cancel?: AbortSignal }) {
  const [adding, setAdding] = useState<null | 'pick' | 'real' | 'sim'>(null), [kind, setKind] = useState<'real' | 'sim'>('real'), add = () => { setKind('real'); setAdding('pick'); };
  const want = useRef('');
  useEffect(() => { if (want.current && c?.robots.some((x) => x.id === want.current)) { c.pick(want.current); want.current = ''; } }, [c?.robots, adding]);
  const done = (id: string) => { want.current = id; setAdding(null); refresh(); };
  return <div className={`proto${light() ? ' light' : ''} u4`} data-u4 aria-label="로봇">
    {c ? <Real c={c} add={add} /> : <Empty add={add} none={user.role === 'ORG_ADMIN'   // 로봇 0대(U11-04 빈 화면) · 문구는 폰 · 옛 PC 와 같게. 관제 요약 · 운영 관리자 표는 W1 u5
      ? <EmptyCard kind="robots" title="등록된 로봇이 없습니다" why="실기를 연결하거나 시뮬을 띄우면 여기에 보입니다"><a className="btn pri" href="#/sim">시뮬 탭 열기</a></EmptyCard>
      : <EmptyCard kind="robots" title="담당 로봇이 없습니다" why="연결 코드로 실기를 등록하거나 총괄에게 담당을 요청하세요"><button type="button" className="btn pri" onClick={add} data-pair-start>+ 새 로봇 추가</button><a className="btn" href="#/sim">시뮬 탭 열기</a></EmptyCard>} />}
    {adding === 'real' && <PairFlow user={user} mine={(c?.robots ?? []).filter((x) => x.owner === user.id).map((x) => x.id)} names={(c?.robots ?? []).map((x) => x.name)} close={() => setAdding(null)} cancel={cancel}
      done={done} />}
    {adding === 'sim' && <SimAdd close={() => setAdding(null)} cancel={cancel} done={done} names={(c?.robots ?? []).map((x) => x.name)} tidy={c && tidyTarget(c.robots, user.id) ? () => {
      setAdding(null); const t = c && tidyTarget(c.robots, user.id); if (!t) return;
      firstTab = 'settings'; if (t.id === c.robot.id) { firstTab = null; window.dispatchEvent(new CustomEvent('fh:u4-tab', { detail: 'settings' })); } else { c.pick(t.id); setTimeout(() => { firstTab = null; }, 3000); } } : undefined} />}
    {adding === 'pick' && <><div className="veil" onClick={() => setAdding(null)} /><div className="g modal" style={{ width: '680px' }} role="dialog" aria-label="로봇 추가" data-u4-adding={adding}>
      {<>
        <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">로봇 추가</span>
          <span data-go="u4_1_robot" className="xclose" role="button" tabIndex={0} aria-label="닫기" data-u4-close onClick={() => setAdding(null)}><svg className="ic" viewBox="0 0 24 24" style={{ width: '22px', height: '22px' }}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg></span></div>
        <div style={{ display: 'flex', gap: '14px', marginTop: '22px' }} role="radiogroup" aria-label="로봇 종류">
          <button type="button" className={`opt${kind === 'real' ? ' on' : ''}`} role="radio" aria-checked={kind === 'real'} onClick={() => setKind('real')} data-u4-kind="real"><KindIcon kind="real" size={30} /><b>실기</b><p>QR 을 로봇에게 보여 주면 연결됩니다.</p></button>
          <button type="button" className={`opt${kind === 'sim' ? ' on' : ''}`} role="radio" aria-checked={kind === 'sim'} onClick={() => setKind('sim')} data-u4-kind="sim"><KindIcon kind="sim" size={30} /><b>시뮬</b><p>지도와 출발점을 정해 시뮬 로봇을 만듭니다.</p></button>
        </div>
        <button type="button" className="btnp" style={{ width: '100%', height: '52px', marginTop: '22px', fontSize: '15px' }} data-u4-next
          onClick={() => setAdding(kind)}>다음</button></>}</div></>}
  </div>;
}

/** 스캔 지도 판 3DGS(지도 틀) 를 오돔 틀 장면에 까는 자리: 같은 때의 로봇 오돔 자세 o 와 지도 위치 m 으로 T_odom_map(2D yaw + 이동).
 *  z: 지도 바닥(floor_z)을 장면 바닥(로봇 z + FLOOR_DZ)에 맞춤 · floor_z 모르면 지도 틀 로봇 z = 0 으로 봄. 오돔 자세가 아직 없으면 원점(지도 없는 실기 Go2 와 같은 자리) */
export function splatFrame(o: { x: number; y: number; z?: number | null; yaw: number } | null, m: { x?: number | null; y?: number | null; yaw?: number | null } | null, floorZ: number | null): SplatAt | null {
  if (!m || m.x == null || m.y == null || m.yaw == null) return null;
  const r = o ?? { x: 0, y: 0, z: 0, yaw: 0 }, yaw = r.yaw - m.yaw, c = Math.cos(yaw), s = Math.sin(yaw), z = r.z ?? 0;
  return { x: r.x - (c * m.x - s * m.y), y: r.y - (s * m.x + c * m.y), z: floorZ != null ? z + FLOOR_DZ - floorZ : z, yaw };
}

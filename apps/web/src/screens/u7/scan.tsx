// 지도 탭 지도 만들기 = 시안 u7_6_scan (걷는 중) · u7_7_lost (위치 잃음) · u7_8_process (저장 · GLIM 다듬는 중). 시안 body 틀 그대로, 값은 서버 지도 만들기 진행(GET /robots/{id}/slam)만.
// 모드 칩 = 로봇 실시간 state.gait(계약 GaitState) · 처리 화면 GLIM 칸 = 진행 glim_preview(0.25 m 칸).
// 동작은 옛 창과 같은 useMakeMap: 시작 · 저장(= 스캔 끝내기) · 취소. 서버에 없는 값(남은 시간 · 출발점까지 · 닫은 바퀴 · 길 어긋남)은 「확인 안 됨」. 카메라 사진 = 3DGS 작업 보고 splat.frames(없으면 「확인 안 됨」).
import { useLang } from '../../lang';
import { mapName, placeLabel } from './map-names';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { batPct, lost as robotLost } from '../../fake';
import type { MapVersion, MappingPostJob, MappingProgress, SimStartRequest } from '../../../../contracts/ts';
import type { Robot, User } from '../../fake';
import { DriveView, FeedNone, SD_NOTE, canDrive, useServerDrive } from '../../serverdrive';
import { quietFeed, useDriveFeed, type DriveCh, type DriveFeed } from '../../drivemedia';
import { LidarMap } from '../../lidarmap';
import { useLidarAccum } from '../../lidaracc';
import { usePhone, useStopPress } from '../../App';
import { GAITS, gaitShown } from '../../gait';
import { TOAST_MS, useToast } from '../../proto/toasts';
import { leaseNow, leaseParty, rt, useLive } from '../../rt';
import { GO_RETRY_FOR_MS, GO_RETRY_MS, SMALL_PANE, SimCam, Stick, ZBack, stopHeld, useBigView } from '../u4/robotu4';
import { leaving, scanHash } from '../../menu';
import { useSimLidar } from '../u4/simsense';
import { busyRun, scanNext, scanOff, scanRobotTags, scanRobots } from '../scanentry';
import { SCAN_BUSY_BEAT, scanBusy, scanTrip } from '../../scanbusy';
import { CANCEL_LABEL, CANCEL_YES, actFail, devPlain, makers, POST_BACKOFF_MS, POST_GAVE_UP, postStop, POST_DONE, NOT_STARTED, notStarted, notStartedLine, ROBOT_CUT, KEEPS_REC, LINK_LOST, SETTLING, SETTLING_LINE, useSettling } from '../mapmake';
import { demoSlamApi } from '../demoscan';
import { api, ApiFail } from '../../api';
import { GLIM_STAGE, MapBox, POST_STAGE, SPLAT_NONE, postFail, postDiverged, POST_DIVERGED, postUnpublished, postLine, postPct, upPct, splatNone, Sources, LIO_RESTART, LIO_WHY, RECEIVED_TEXT, SLOW_TEXT, STALE_TEXT, clock, failText, meters, points, useLioRestart, useMakeMap } from '../mapmake';
import type { Place } from '../maps';
import { SlamGrid, SlamView, useSlamLive } from '../slammap';
import { MOCK_WHY, simBattery, useMockScan } from './mockscan';
import '../../proto/ui.pv.css';
import '../../proto/pc.pv.css';
import '../../proto/light.pv.css';
import './u7.css';

const NOPE = '확인 안 됨';
/** 서버가 잠시 멈춤 · 이어 하기를 받는 상태(MAPPING.md A1 · 그 밖 409 MAPPING_STATE_CONFLICT) */
const PAUSABLE = new Set(['STARTING', 'RUNNING', 'UNKNOWN']);
/** 배지 「지도 스캔 중」을 켤 때 = 모의는 걷는 중 · 멈춤, 실기는 시작 · 스캔 중(로봇을 고르기만 한 때 · 저장 뒤 · 취소 · 실패는 아님) */
export const scanActive = (mock: string | null, status: string | null | undefined) => mock !== null ? mock === 'run' || mock === 'paused' : status === 'STARTING' || status === 'RUNNING';
/** 스캔 고르기에서 연결 안 된 실기 줄을 누름 = 섬 한 줄(mai 04:08) */
/** rbtn 열쇠 → 기다리는 동작(회전 표시) */
const ACT_OF: Record<string, string> = { start: 'start', restart: 'start', finish: 'save', 'cancel-yes': 'cancel', cancel: 'cancel', pause: 'pause', resume: 'resume' };
export const OFF_PICK = '로봇 연결 안 됨', NO_PICK = '스캔할 로봇 0 대';
export const WORLD_WAIT = '이 층 시뮬 월드를 확인하는 중입니다. 잠시 뒤 다시 고르세요.', WORLD_RETRY = '이 층 시뮬 월드를 확인하지 못해 다시 확인합니다.';
export const MOVE_NO_WORLD = '이 층은 시뮬 월드가 없어 시뮬 로봇을 옮길 수 없습니다. 실기 로봇으로 스캔하세요.', MOVE_FAIL = '이 층으로 옮기지 못했습니다.';
/** 실기가 다른 층에 있을 때 안내(팀장 22:30 3 · 막지 않음) */
export const REAL_ELSEWHERE = (name: string) => `${name} 은 다른 층에 있습니다. 로봇을 이 층으로 옮긴 뒤 스캔을 시작하세요.`;
/** 스캔 중 다른 탭 확인 창(시안 scan-ux-1808 1) */
export const LEAVE_TITLE = '지도 스캔이 진행 중입니다', LEAVE_KEEPS = '나가도 로봇은 계속 스캔합니다. 조종권도 그대로 둡니다.', LEAVE_MOCK = '모의 스캔은 이 화면에서 쌓아 나가면 멈춥니다.';
export const PAUSED_TEXT = '잠시 멈춤 · 점을 더하지 않습니다(위치 · 녹화는 이어 감). 「이어 하기」 를 누르면 다시 모읍니다.';
const light = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const Ic = ({ d, s = 17 }: { d: string; s?: number }) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px` }} dangerouslySetInnerHTML={{ __html: d }} />;
const I = {
  ok: '<path d="M20 6 9 17l-5-5"/>', now: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  robot: '<path d="M4 13h11l3-3h2v4l-2 1H5z"/><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4"/>', mode: '<path d="m8 3 4 8 5-5 5 15H2L8 3z"/>',
  pin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  bat: '<path d="M10 14v-4"/><path d="M22 14v-4"/><path d="M6 14v-4"/><rect x="2" y="6" width="16" height="12" rx="2"/>',
  flag: '<path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  pause: '<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>',
  play: '<path d="M6 3l14 9-14 9z"/>',
  warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  chip: '<path d="M12 20v2"/><path d="M12 2v2"/><path d="M17 20v2"/><path d="M17 2v2"/><path d="M2 12h2"/><path d="M2 17h2"/><path d="M2 7h2"/><path d="M20 12h2"/><path d="M20 17h2"/><path d="M20 7h2"/><path d="M7 20v2"/><path d="M7 2v2"/><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
  cam: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  joy: '<line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258A4 4 0 0 0 17.32 5z"/>',
  stop: '<path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z"/><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none"/>',
};

/** 위치 맞춤(Point-LIO): 신선 · 위치 유효 · 이유 없음 = 좋음, 이유 코드 = 나쁨(켜는 · 저장 중 자료 없음은 기다림), 그 밖 = 모름 */
export function lioOf(p: MappingProgress | null): 'ok' | 'bad' | null {
  const pl = (p?.sources && typeof p.sources === 'object' ? p.sources.point_lio : null) as Record<string, unknown> | null;
  if (!p || !pl || typeof pl !== 'object') return null;
  const code = typeof pl.reason_code === 'string' ? pl.reason_code : '', waiting = p.status !== 'RUNNING';
  if (pl.fresh === true && pl.position_valid === true && !code) return 'ok';
  if (code && !(waiting && (code === 'MISSING_DATA' || code === 'STALE'))) return 'bad';
  return null;
}

/** 후처리 일(GET .../post)로 세 칸: GLIM · 3DGS · 저장. SPLAT 미구현은 실패가 아니라 그 칸만 「준비 안 됨」 */
const postSteps = (j: MappingPostJob, at: Place) => {
  const st = (k: string) => j.stages?.[k], run = (k: string) => j.state === 'RUNNING' && j.stage === k;
  const glim: '' | 'done' | 'now' = st('GLIM') === 'DONE' ? 'done' : j.state === 'FAILED' ? '' : 'now';
  const none = splatNone(j), sp: '' | 'done' | 'now' = none ? '' : st('SPLAT') === 'DONE' ? 'done' : run('SPLAT') ? 'now' : '';
  const save: '' | 'done' | 'now' = j.state === 'DONE' ? 'done' : run('TOPVIEW') || run('POINTS') ? 'now' : '';
  return [['glim', glim, '지도 다듬기', glim === 'now' ? (j.state === 'RUNNING' ? POST_STAGE.GLIM : j.state === 'WAITING_UPLOAD' ? [`로봇 원본을 받는 중`, upPct(j), fin(j.received_bytes) && j.received_bytes > 0 && mb(j.received_bytes)].filter(Boolean).join(' · ') : '차례를 기다리는 중') : glim === 'done' ? '다듬음' : postDiverged(j) ? '다듬기 실패 · 실시간 지도로 저장' : '실패'],
    ['3dgs', sp, '실사 표면 만들기', none ? SPLAT_NONE : sp === 'done' ? (fin(j.splat?.frames) ? `카메라 사진 ${j.splat!.frames!.toLocaleString('ko-KR')} 장` : '만듦') : sp === 'now' ? POST_STAGE.SPLAT : st('SPLAT') === 'FAILED' ? '만들지 못함' : NOPE],
    ['save', save, '실측 지도로 저장', save === 'now' ? POST_STAGE[j.stage ?? ''] ?? '' : `${at.building.name} · ${at.floor.name}`]] as const;
};
/** 스캔 화면 조종 조각: 조종할 수 있는 로봇(canDrive)만 useServerDrive(키 · 조이스틱 · 조종권 · 정지 = 로봇 탭과 같은 길 하나). 보기만이면 정지 요청만 */
type Drv = { can: boolean; mine: boolean; sim: boolean; stick: Parameters<typeof Stick>[0]['put']; stopPress: ReturnType<typeof useStopPress>; take: () => void; takeWhy: string; zero: () => void; why: string };
/** 「스캔 시작」 = 조종권 잡기 + 정지 잠금 풀기(팀장 12/04 18:21 「왜 조종하기도 눌러야 해?」). 누른 로봇 · 시각 · 그때의 STOP 차례.
 *  풀기는 조종 시작과 같은 길(rt.unlock): 내 조종권 · 잠김 보고 · 로봇 정지 확인(stopHeld) 뒤 한 번, 정지 확인 전 거절(STOP_UNCONFIRMED)은 GO_RETRY_FOR_MS 안에서 조용히 다시.
 *  사람이 그 뒤 STOP 을 누르면(차례가 바뀜) 풀지 않음 · 리모컨 우선 · 앉음 등 거절은 에이전트 규칙 그대로 */
export const scanGo: { id: string; at: number; stopN: number | null; sent: number; done: boolean } = { id: '', at: 0, stopN: null, sent: 0, done: true };
export const SCAN_GO_MS = 15_000;
export function scanGoStep(id: string, now: number): 'wait' | 'unlock' | 'done' {
  if (scanGo.done || scanGo.id !== id) return 'done';
  const l = rt.get(id), s = l.state;
  if (now - scanGo.at > SCAN_GO_MS || (l.stop?.n ?? null) !== scanGo.stopN) { scanGo.done = true; return 'done'; }
  if (!l.lease) return 'wait';
  if (s?.latched === false) { scanGo.done = true; return 'done'; }
  if (s?.latched !== true || !stopHeld(s)) return 'wait';
  if (scanGo.sent && now - scanGo.sent < GO_RETRY_MS) return 'wait';
  if (scanGo.sent && now - scanGo.at > GO_RETRY_FOR_MS + SCAN_GO_MS) { scanGo.done = true; return 'done'; }
  return 'unlock';
}
function Driven({ user, r, children }: { user: User; r: Robot; children: (d: Drv) => ReactNode }) {
  const d = useServerDrive({ user }, r), z = useRef(d.zero); z.current = d.zero;
  useEffect(() => () => z.current(), []);   // 화면을 떠나면 누르던 입력 0(조종권 반납은 useServerDrive)
  useEffect(() => {   // 스캔 시작이 잡은 조종권의 잠금 풀기(scanGo) · 실시간 프레임마다 다시 봄 + 기다리는 동안 250 ms
    if (scanGo.done || scanGo.id !== r.id) return undefined;
    const go = () => { if (scanGoStep(r.id, rt.now()) === 'unlock') { scanGo.sent = rt.now(); d.unlockAsk((why) => { if (!why) return; if (rt.get(r.id).state?.unlock_refused?.reason !== 'STOP_UNCONFIRMED') scanGo.done = true; }); } };
    go(); const t = setInterval(go, 250); return () => clearInterval(t);
  });
  return <>{children({ can: true, mine: d.mine, sim: !!d.sim, stick: d.stick, stopPress: d.stopPress, take: d.take, takeWhy: d.takeWhy, zero: d.zero, why: d.why })}</>;
}
function Viewed({ r, children }: { r: Robot; children: (d: Drv) => ReactNode }) {
  useLive(r.id);
  const stopPress = useStopPress(() => rt.stop(r.id));
  return <>{children({ can: false, mine: false, sim: false, stick: () => {}, stopPress, take: () => {}, takeWhy: '', zero: () => {}, why: '' })}</>;
}
const NoDrive = ({ children }: { children: (d: Drv) => ReactNode }) => <>{children({ can: false, mine: false, sim: false, stick: () => {}, stopPress: null as unknown as Drv['stopPress'], take: () => {}, takeWhy: '', zero: () => {}, why: '' })}</>;
/** 카메라 · 라이다 한 칸(로봇 탭 · 조종 화면과 같은 DriveView · 같은 영상 길) */
function Cam({ r, ch }: { r: Robot; ch: DriveCh }) {
  const f0 = useDriveFeed(r.id, ch, true, !!r.sim, r.demo === true);
  // 그림이 없을 때 글 없음(W172 · 빈 상태 글 금지 · 로봇 탭 W171 과 같은 칸): 카메라 = 흐린 카메라 꼴(FeedNone · 읽기 도구에만 「카메라 신호 없음」), 라이다 = 점 없는 판
  const f = useMemo(() => quietFeed(f0), [f0]), stacked = useLidarAccum(f, r.id);
  // 라이다 = 로봇 탭 작은 라이다 칸과 같은 판(로봇 단위 누적 lidaracc · 같은 LidarMap compact · 팀장 12/09 02:08 「조종 뷰 라이다처럼 쌓여」)
  return ch === 'lidar' ? <LidarMap feed={stacked} empty="" bare compact rear={false} /> : <DriveView f={f} ch={ch} big={false} quiet />;
}
/** 스캔 3D 칸 실기 판(팀장 12/09 02:08 「조종 뷰 라이다처럼」): 로봇 탭 라이다 칸과 같은 길 = 받은 판(useDriveFeed) → 로봇 단위 누적(useLidarAccum · 같은 고리라 카메라 칸 라이다와 함께 씀) */
function useScanLidar(r: Robot | null, on: boolean): DriveFeed {
  const f0 = useDriveFeed(r?.id ?? '', 'lidar', on && !!r, !!r?.sim, r?.demo === true), f = useMemo(() => quietFeed(f0), [f0]);
  return useLidarAccum(f, r?.id ?? '');
}
/** 모의 스캔 카메라 · 라이다 칸 = 로봇 탭의 시뮬 로봇 칸 그대로: 카메라 = 서버 위치에서 본 현장 3D(SimCam · 「시뮬 시점」 표지),
 *  라이다 = 같은 현장에서 잰 시뮬 라이다를 쌓은 판(useSimLidar · 로봇 탭 작은 라이다 칸과 같은 LidarMap compact). 위치 · 현장 3D 를 받기 전만 흐린 카메라 꼴 */
function MockCam({ r, ch, v }: { r: Robot; ch: DriveCh; v: MapVersion | null }) {
  const l = useLive(r.id).state?.location, at = l && l.x != null && l.y != null && l.yaw != null && v && l.map_version_id === v.id ? { x: l.x, y: l.y, yaw: l.yaw } : null;
  const lidar = useSimLidar(v, at, ch === 'lidar', r.id);
  // 위치 · 현장 3D 를 받기 전 라이다 = 점 없는 3D 격자 판(팀장 12/07 13:30 「빈 카메라 금지」)
  if (ch === 'lidar') return <LidarMap feed={lidar ?? NO_POINTS} empty="" bare compact rear={false} />;
  return v && at ? <SimCam v={v} pose={at} sim robot={r.id} /> : <FeedNone ch="rgb" />;
}
/** 3D 칸 화면 가득 = 로봇 탭 3D 칸 화면 가득과 같은 자리(u4.css .stage3d[data-u4-stagebig] · 머리줄 「모두 정지」 는 그대로) */
const BIG_3D = { position: 'fixed', left: '0', top: '64px', right: 'auto', bottom: 'auto', width: '1920px', height: '1016px', borderRadius: '0', border: '0', zIndex: 6, overflow: 'hidden', padding: '0' } as const;
const NO_POINTS: DriveFeed = { state: 'wait', why: '', at: 0, seq: -1, img: '', xyz: new Float32Array(0), n: 0, frame: '', truncated: false, ver: 0, range: null, pose: null };
const LEASE_TEXT: Record<string, string> = { request: '조종권 요청', cancel: '요청 취소', recall: '조종권 회수', return: '돌려주기' };

/** mock = 지도 있는 시뮬 층 지도 보기의 「모의 스캔」 단추로 연 화면(팀장 12/05 14:4x): 고르기 줄은 시뮬 로봇만 = 고른 로봇으로 곧 모의 스캔(mockscan.ts) */
type Args = { floor: string; user: User; robots: Robot[]; places: Place[]; cancel?: AbortSignal; made: (version: string, text: string) => void; approved: string | null; list: MapVersion[] | null; demo?: boolean; mock?: boolean };

/** 스캔 시작 때 Classic 은 서버가 slam/start 안에서 바꿈(mai 03:06 · app-lx 몫). 화면은 걸음 바꾸기를 부르지 않고 보고 모드 칩과, Classic 이 아니면 한 줄만(막지 않음) */
export const NOT_CLASSIC = (mode: string) => `지금 ${mode} · 스캔은 Classic 으로 걷습니다`;
/** 데모 재생 끝(저장 · 지도 목록 추가 없음) */
export const DEMO_DONE = '데모 재생이라 지도 목록에는 넣지 않았습니다.';
/** 저장 뒤 후처리 전(post null = 아직) · 로봇 원본 받는 중(올리기 %는 없음 · 받은 양만) */
const LINK_CHIP = '연결 끊김';
export const POST_WAIT = '로봇 원본을 기다리는 중';
const mb = (b: number) => `${b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(0.1, b / 1e6).toFixed(1) + ' MB'}`;

/** p = 지금 층 지도 만들기. back = 층 화면(u7_3) 또는 지도 고르기(u7_1) · 지도 목록(u7_8 「지도 목록으로」) = toList.
 *  place = null 이면(u7_1 「+ 지도 만들기」) 머리줄 층 칩에서 floors 중 하나를 고른다(pick) · 고르기 전에는 스캔 시작을 막는다 */
export function ScanScreen({ a, place, back, toList, floors = [], pick }: { a: Args; place: Place | null; back: (session?: boolean) => void; toList: () => void; floors?: Place[]; pick?: (floor: string) => void }) {
  const m = useMakeMap(a), { p, robot, busy, act } = m;
  const leave = () => back(!!p || !!m.saved);   // 그 층 스캔 세션이 있으면 층의 스캔 상태로, 없으면 지도 탭 고르기로(maps.tsx · 팀장 12/07 img19)
  // 로봇 고르기(필요할 때만 · 팀장 11/30 13:15): 실기 전부 · 연결되고 임무 없는 로봇 위. 실기가 하나거나 내 담당이 하나면 고르기 없이 그 로봇.
  // 스캔은 총괄 · 운영자 누구나 어느 실기로든(서버 2348eab9) · 조종이 안 되면 조종 칸 「조종권 요청」. 실기가 없으면 다음 일 단추(로봇 연결)
  // PC 고르기 = 지금 비어 있는 로봇 전부(팀장 12/03 22:30 그림 253 「내 담당만이 아니라」): 실기 + 시뮬(데모 시뮬 · 남의 담당 포함) 중 임무가 없는 것.
  // 임무 중인 로봇은 줄에서 빼고 수만 한 줄(busyN). 폰은 그대로 실기만
  const phone = usePhone(), all = useMemo(() => (phone || a.demo ? scanRobots(a.user, a.robots, a.demo, false) : scanRobots(a.user, a.robots.map((r) => (r.sim && r.demo ? { ...r, demo: false } : r)), false, true)), [a.user, a.robots, a.demo, phone]);
  const pool = useMemo(() => (phone || a.demo ? all : all.filter((r) => !busyRun(r) && (!a.mock || r.sim === true))), [all, phone, a.demo, a.mock]), busyN = all.filter((r) => !a.mock || r.sim === true).length - pool.length;
  const [picking, setPicking] = useState(true);   // 실기가 0 · 1 대여도 고르기가 첫 단계 · 누른 뒤에야 스캔 시작(mai 04:08)
  const [pickWhy, setPickWhy] = useState('');
  const leaseSeen = useRef(false);
  const seen = !!m.p; useEffect(() => { if (seen) setPicking(false); }, [seen]);   // 세션이 있던 화면은 끝나도 고르기로 되돌리지 않음(W135)   // 연결 안 된 줄을 누름 = 섬 한 줄
  const [chPick, setCh] = useState<DriveCh | null>(null), [say, setSay] = useState('');
  // 모의 스캔(팀장 12/03 01:51): 고른 로봇이 시뮬(파랑 배지)이면 서버 스캔 작업 없이 이 화면이 시뮬 라이다로 쌓는다(mockscan.ts). makers 는 실기만이라 시뮬은 고르기 목록에서 찾음
  const simR = !a.demo && !phone ? all.find((r) => r.id === m.rid && r.sim === true) ?? null : null, mock = !!simR;
  const mk = useMockScan(m.rid, a.floor, a.list, mock && !!place), mp = mock ? mk.phase : null;
  const covPct = mk.stat.cov == null ? null : Math.round(mk.stat.cov * 1000) / 10;
  const [mockAsk, setMockAsk] = useState(false), [cloudV, setCloudV] = useState<'top' | '3d'>('3d');   // 3D 칸 기본 = 조종 화면 라이다와 같은 뒤 2 m 3D(팀장 12/09 02:08 · 옛 기본 위에서)
  const cur = robot ?? simR ?? null, canPick = pool.length > 1 && !busy && !(m.here && !m.stuck);
  // 오른쪽 아래 칸 기본: 시뮬(모의 스캔) · 고르기 전 = 라이다(빈 판 = 점 없는 3D 격자 · 팀장 12/07 13:30 「빈 카메라 금지」) · 실기 = 카메라(시안 u7_6)
  const ch: DriveCh = chPick ?? 'lidar';   // 오른쪽 아래 칸 기본 = 라이다(팀장 12/03 22:30 그림 252 1 · 실기도)
  const pickShown = picking && !m.open && !p;
  // 3D 칸(팀장 12/09 02:08 「조종 뷰처럼」): 실기 = 로봇 탭 라이다 칸과 같은 누적 판 · 모의 = 시뮬 라이다를 쌓은 판(mk.cloud). 두 번 누름 = 화면 가득(로봇 탭 3D 칸과 같은 useBigView)
  const real3d = useScanLidar(mock ? null : robot ?? null, !mock && !pickShown), big3d = useBigView();
  const cloud = mock ? mk.cloud : real3d, slam3d = !mock && real3d.n === 0;   // 실기 · 조종용 라이다 쌓은 점 0 = 옛 SLAM 3D 표시(Codex 03:08)
  // 이 층에 시뮬 월드가 없음 = 시뮬 줄은 고르기 전에 회색 · 「이 층 시뮬 없음」(LIST 27 · 고른 뒤에야 「옮기지 못했습니다」 가 뜨던 것)
  // 층의 시뮬 월드를 확인하기 전 · 확인 실패 = 시뮬 줄만 잠금(실기 줄은 그대로). 실패 줄을 누르면 다시 확인(Codex 검증 27 · 조회 전 누르면 창이 닫히던 경합)
  const [worldOf, setWorldOf] = useState<{ floor: string; has: boolean | null; err?: boolean } | null>(null), [worldAgain, setWorldAgain] = useState(0);
  useEffect(() => {
    if (phone || a.demo || !pickShown) return undefined;
    let live = true;
    setWorldOf({ floor: a.floor, has: null });
    api.simWorlds().then((c) => { if (live) setWorldOf({ floor: a.floor, has: c.worlds.some((w) => w.floors?.some((f) => f.floor_id === a.floor)) }); },
      () => { if (live) setWorldOf({ floor: a.floor, has: null, err: true }); });
    return () => { live = false; };
  }, [a.floor, phone, a.demo, pickShown, worldAgain]);
  const worldNow = worldOf?.floor === a.floor ? worldOf : null;
  const simShut = (r: Robot) => !!r.sim && !phone && !a.demo && worldNow?.has !== true;
  const simNone = (r: Robot) => simShut(r) && worldNow?.has === false;
  const simTag = worldNow?.has === false ? '이 층 시뮬 없음' : worldNow?.err ? '확인 못 함 · 다시' : '확인 중';
  const locked = pickShown || !(robot ?? simR);   // 로봇을 고르기 전 = 조종 시작 · 스캔 시작 회색(팀장 22:30 4)   // 실기 0 대 = 빈 목록 · 섬 「스캔할 로봇 없음」(mai 04:11 · 격리 스택)
  const nextFor = !pickShown && !m.open && !m.mine.length && !mock ? scanNext(null) : null;
  const noLive = pool.every((r) => (scanOff(r) && !r.sim) || simNone(r));   // 꺼진 시뮬은 고르면 이 층에 띄우므로 「로봇 연결」 까닭이 아님   // 실기 0 대 · 다 연결 안 됨 = 할 일 단추 「로봇 연결」(mai 04:44 (나))
  // 세션 없음(취소 · 끝난 뒤 포함) + 고른 로봇 연결 안 됨 = 처음 열 때와 같은 고르기 칸 · 섬 「로봇 연결 안 됨」 풀릴 때까지 · 「로봇 연결」(W141 · run4 남는 점 2 · C4)
  const offIdle = !p && !m.open && m.prog !== undefined && !!robot && scanOff(robot);
  useEffect(() => { if (offIdle) setPicking(true); }, [offIdle]);
  const choose = (r: Robot) => {
    if (scanOff(r) && !r.sim) return setPickWhy(OFF_PICK);
    if (simShut(r)) {
      if (worldNow?.err) { setWorldAgain((x) => x + 1); return setPickWhy(WORLD_RETRY); }
      return setPickWhy(worldNow?.has === false ? MOVE_NO_WORLD : WORLD_WAIT);
    }   // 회색 줄 = 고르지 않음(실기만 · 시뮬은 「이 층으로 옮기기」 로 띄움 · 팀장 22:30 3)
    setPicking(false); setSay(''); setPickWhy('');
    if (r.id !== m.rid) { m.setRid(r.id); m.setProg(undefined); m.setMsg(null); m.setStale(false); }
    // 시뮬 로봇이 이 층에 없음(다른 층 · 꺼짐) = 고른 것이 곧 「이 층으로 옮겨 모의 스캔」(팀장 22:30 3 · 막는 칸 없음)
    const at = rt.get(r.id).state?.location?.floor_id;   // 위치를 아직 모르면(연결됨) 기다림 · 옮기지 않음
    if (r.sim && !phone && !a.demo && (scanOff(r) || (!!at && at !== a.floor))) void moveHere(r);
  };
  // 스캔 중인 로봇 = 관제 · 로봇 화면 배지 「지도 스캔 중」(팀장 22:30 2 · scanbusy.ts · 이 창 안). 고르기만 한 때 · 끝난 뒤 · 화면을 떠나면 뺌(감사 0053 P47)
  const chosen = !pickShown && cur && scanActive(mock ? mk.phase : null, p?.status) ? cur.id : '';
  useEffect(() => { if (!chosen) return undefined; scanBusy.set(chosen, true); const t = setInterval(() => scanBusy.set(chosen, true), SCAN_BUSY_BEAT); return () => { clearInterval(t); scanBusy.set(chosen, false); }; }, [chosen]);
  // 시뮬 로봇이 다른 층 · 꺼짐 = 이 층 시뮬 월드로 다시 띄움(팀장 22:30 3 「막지 말고 이 층으로 옮겨 모의 스캔」). 서버 길 = 내리기(DELETE /simulation/robots/{id}) + 이 층 월드로 띄우기(POST · 같은 robot_id).
  // 이 층이 어느 시뮬 월드의 층인지는 GET /simulation/worlds 의 floors[].floor_id. 월드가 없는 층 · 남의 슬롯 · 실패는 서버 글 그대로 한 줄
  const [moving, setMoving] = useState(false), [moveWhy, setMoveWhy] = useState('');
  // 고른 시뮬이 위치 없음(noloc)일 때만 몸의 월드와 이 층의 월드를 견줌. other = 다른 지형 이름(같은 월드면 '' · 「위치를 기다리는 중」 그대로)
  // ended = 시뮬 시간이 다 되어 서버가 내림(GET /simulation/robots expired · reason time_limit). 납품 22 격리: 옮긴 뒤 9 s 만에 내려졌는데 화면은 옛 「다른 지형」 글을 그대로 보였다
  const [simWorld, setSimWorld] = useState<{ rid: string; floor: string; other: string; ended?: boolean } | null>(null);
  const simNoLoc = !!simR && mk.why === 'noloc' && !moving;
  useEffect(() => {
    if (!simNoLoc || !simR) return undefined;
    let live = true;
    // 위치 없음 동안 5 s 마다 다시 견줌(옮긴 직후 아직 목록에 없던 몸 · 그 뒤 시간 끝남을 놓치지 않게)
    const look = () => Promise.all([api.simRobots(), api.simWorlds()]).then(([l, c]) => {
      if (!live) return;
      const body = l.items.find((x) => x.robot_id === simR.id), here = c.worlds.find((w) => w.floors?.some((f) => f.floor_id === a.floor));
      if (!body) { setSimWorld({ rid: simR.id, floor: a.floor, other: '', ended: !!l.expired?.some((x) => x.robot_id === simR.id) }); return; }   // 몸 없음 = 옛 「다른 지형」 글을 지움
      const there = c.worlds.find((w) => w.id === body.world_id);
      setSimWorld({ rid: simR.id, floor: a.floor, other: here && body.world_id === here.id ? '' : there?.name
        || (body.world_id.startsWith('terrain-') ? '시험 지형' : body.world_id) });   // 지형 만들기 세계 = terrain-<지형 내용 해시>(목록에 없음) · 해시를 그대로 보이지 않음(납품 22 격리 그림)
    }, () => undefined);
    void look(); const t = setInterval(() => void look(), 5000);
    return () => { live = false; clearInterval(t); };
  }, [simR?.id, simNoLoc, a.floor]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setMoveWhy(''); }, [m.rid]);
  const moveHere = async (r: Robot) => {
    if (moving) return;
    setMoving(true); setMoveWhy('');
    try {
      const w = (await api.simWorlds()).worlds.find((x) => x.floors?.some((f) => f.floor_id === a.floor));
      const f = w?.floors?.find((x) => x.floor_id === a.floor);
      if (!w || !f) { setMoveWhy(MOVE_NO_WORLD); return; }
      // 먼저 내림(떠 있으면 다른 층 몸 · 꺼져 있으면 정리 기다리는 슬롯 · 서버 「내린 뒤 다시 띄우세요」). 이미 없으면 실패를 무시하고 띄우기의 답을 씀
      await api.simEnd(r.id).catch(() => undefined);
      const sp = w.spawn_floor_ids?.length && f.ros_floor_id ? { spawn_floor_id: f.ros_floor_id as NonNullable<SimStartRequest['spawn_floor_id']> } : {};
      await api.simStart({ world_id: w.id, robot_id: r.id, ...sp });
    } catch (e) { setMoveWhy(e instanceof ApiFail ? `${MOVE_FAIL} ${e.message}` : MOVE_FAIL); }
    finally { setMoving(false); }
  };
  // 「스캔 시작」 이 보낸 조종권 잡기(rt.take) 답을 기다리는 동안 · 쥔 동안은 조종 조각을 그대로(isolated 12/09 02:3x: 시작 직후 서버 lease 프레임이 holder 없이 먼저 와
  // canDrive 가 잠깐 거짓 → Driven 이 내려가며 막 받은 조종권을 반납 → 시뮬이 걷지 않았다). 로봇 탭 leaseParty 와 같은 판정
  const dr = cur && !phone ? (canDrive({ user: a.user, phone }, cur) || leaseParty(cur.id) || rt.get(cur.id).busy === 'take' ? 'drive' : 'view') : null;
  const liveSt = useLive(m.rid).state, pic = useSlamLive(m.rid, p, m.link, m.src), gait = gaitShown(liveSt, m.rid);
  const simBat = mock ? simBattery(liveSt?.battery) : null;   // 모의 스캔 배터리 = 시뮬 로봇 실시간 soc · 없거나 묵으면 회색 「배터리 -」(mai 14:16)
  const mode = GAITS.find((x) => x.g === gait)?.name ?? NOPE;
  const settle = useSettling(p);   // 시작 뒤 30 초 위치 맞추는 중 = 실패 글 · 빨간 띠 없음(LIST 07)
  const nost = notStarted(p) && !settle;
  const st = p?.status ?? null, saving = st === 'SAVING' || st === 'FINALIZING', lio = lioOf(p), lost = st === 'RUNNING' && lio === 'bad';
  // 실기가 다른 층에 있음 = 막지 않고 안내 한 줄(팀장 22:30 3)
  const realAt = !mock && robot ? rt.get(robot.id).state?.location ?? null : null, realAway = !!realAt?.floor_id && realAt.floor_id !== a.floor && !st;
  // 걷기 안내 = 스캔 중 · 저장 전 · 연결됨만 · 칩 점 = 상태 색(W135 둘째 판)
  const walking = mock ? mp === 'run' : st === 'RUNNING' && !p?.times?.save_requested_at && !!robot && !scanOff(robot);
  const dotTone = mock ? (mp === 'run' ? 'ok' : mp === 'paused' ? 'warn' : 'off') : st === 'RUNNING' && !lost && !p?.paused ? 'ok' : !st || nost ? 'off' : 'warn';
  const lioRe = useLioRestart(p) && (st === 'RUNNING' || st === 'UNKNOWN' || st === 'STARTING');   // Point-LIO 재시작 한 줄: 그 스캔이 끝날 때까지 지도 칸 위 상태 한 자리(W123)
  const lang = useLang();
  const title = place ? `${mapName(place.building.name, lang)} ${mapName(place.floor.name, lang)}` : '';
  // 스캔 둔 채 다른 탭(팀장 12/04 18:21 · 시안 scan-ux-1808): 실기 스캔이 도는 동안 위쪽 알림에 적고 · 조종권은 화면 밖에서도 쥠(rt.holdScan · 창 숨김에도 놓지 않음).
  // 모의 스캔은 이 화면이 쌓으므로 떠나면 멈춤 = 「둔 채 이동」 없이 묻기만
  const tripOn = !!chosen && !mock && !!cur;
  useEffect(() => { scanTrip.setHere(true); return () => scanTrip.setHere(false); }, []);
  const tripStart = useRef(0); if (!tripOn) tripStart.current = 0; else if (!tripStart.current) tripStart.current = Date.now() - (fin(p?.elapsed_s) ? p!.elapsed_s! * 1000 : 0);
  const tripWas = useRef(false);   // 이 화면에서 스캔이 돌다가 끝남 = 알림 · 화면 밖 조종권을 놓음(열자마자 진행을 받기 전에는 놓지 않음 · 알림에서 돌아온 때)
  useEffect(() => {
    if (tripOn && cur) { tripWas.current = true; scanTrip.set({ robot: cur.id, name: cur.name, place: title, at: tripStart.current, href: scanHash(a.floor) }); scanTrip.hold(cur.id, () => rt.holdScan(cur.id)); return; }
    if (tripWas.current) { tripWas.current = false; scanTrip.end(); }
  }, [tripOn, cur?.id, title]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [leaveAsk, setLeaveAsk] = useState<null | (() => void)>(null);
  const asking = !!chosen;
  useEffect(() => {
    if (!asking) return undefined;
    const ask = (go: () => void) => setLeaveAsk(() => go);
    leaving.tab = ask;
    return () => { if (leaving.tab === ask) leaving.tab = null; };
  }, [asking]);
  useEffect(() => { if (!asking) setLeaveAsk(null); }, [asking]);
  const leaveGo = (end: boolean) => { const go = leaveAsk; setLeaveAsk(null); leaving.tab = null; if (end) { if (mock) mk.finish(); else void act('save'); } go?.(); };
  const at = place!;   // 처리 화면(u7_8)은 이 층 세션일 때만(p) = 층이 정해져 있음
  const code = (p?.sources?.point_lio as { reason_code?: string } | undefined)?.reason_code;
  const gpv = p?.glim_preview ?? null;   // GLIM 칸만(로봇 화살표 · Point-LIO 조각은 기준이 달라 뺌) · 칸 검사 · 상한은 SlamView
  const gp = useMemo(() => (gpv && Array.isArray(gpv.cells) ? { cells: gpv.cells, res: gpv.resolution ?? 0.25 } : null), [gpv]);
  const glimPic = useMemo(() => ({ ...pic, pose: null }), [pic]);
  const g = (p?.sources?.glim ?? null) as { stage?: string; processed_chunks?: number; gpu?: boolean | null } | null;
  // 앱 끊김 경고(상태를 받은 뒤 끊긴 로봇 · 「K 연결이 끊겼습니다」)가 떠 있는 동안 LINK_LOST 섬은 쉼 · 옆 칸 안내 줄에 「지도 기록은 로봇에서 계속」 만(W154 둘째 · W145 와 같은 길)
  const appCut = st === 'UNKNOWN' && !lioRe && p?.error_code === 'LINK_LOST' && !!robot && robotLost(robot);
  const failIsle = !!p && !appCut && !settle && (st === 'FAILED' || (st === 'UNKNOWN' && !lioRe && (p.error_code === 'LINK_LOST' || !!p.reason)));   // 섬에 까닭이 나가면 옆 칸 글은 뺌(W135)
  const step = (k: string, state: 'done' | 'now' | 'fail' | '', name: string, small: string) => <div key={k} className={`step ${state}`} data-step={k} data-state={state || 'wait'}>
    <i style={state === 'fail' ? { borderColor: '#ff4d4f', background: 'rgba(255,77,79,.18)', color: '#ff4d4f' } : undefined}>{state === 'done' ? <Ic d={I.ok} s={15} /> : state === 'now' ? <Ic d={I.now} s={15} /> : state === 'fail' ? <Ic d={I.x} s={15} /> : null}</i><div>{name}{small && <small>{small}</small>}</div></div>;
  // 서버가 아직 안 준 값은 칸째 뺌(「확인 안 됨」 대신 · 팀장 13:15)
  // 걸은 시간: 녹화가 확인된 뒤(RUNNING)에만 흐름 · 그 밖은 마지막 값에 멈춤 · 시작 확인 전 · 시작 안 됨이면 칸 없음(mai 03:30)
  const ran = useRef<{ sid: string; t: number } | null>(null);
  if (p && st === 'RUNNING' && fin(p.elapsed_s)) ran.current = { sid: p.session_id, t: p.elapsed_s };
  const clockS = !p || nost ? null : st === 'RUNNING' ? p.elapsed_s : ran.current?.sid === p.session_id ? ran.current.t : null;
  const big = (k: string, name: string, v: unknown, f: (n: number) => string, unit: string) => fin(v) && <div data-scan-walk={k}><div className="mu2" style={{ fontSize: '12.5px', fontWeight: '600' }}>{name}</div>
    <div className="big">{f(v)}<small>{unit}</small></div></div>;
  // 머리줄 맞춤: 제목이 넘치면 1 = 칩 보조 글 숨김 · 2 = 칩을 아이콘 + 값으로 좁힘. 단추 · 이전 단추는 그대로(useFitHead)
  const headRef = useFitHead();
  const chip = (k: string, d: string, text: string, small: string, warn?: boolean, mute?: boolean) => <span key={k} className="g dk st" style={{ position: 'relative', ...(warn ? { borderColor: 'rgba(242,183,5,.7)' } : {}), ...(mute ? { color: 'var(--mu2)' } : {}) }} data-chip={k} data-tone={mute ? 'none' : undefined}><Ic d={d} /><span className="v">{text}</span>{small && <small>{small}</small>}</span>;
  // 서버 끊김 = 동작 단추 모두 회색 · 누름 없음(섬은 앱 「서버 연결 끊김」 하나 · W139 S2-2)
  const linkAt = rt.link().at, serverDown = linkAt === 'lost' || linkAt === 'denied';
  // free = 답을 기다리는 중에도 누름(취소 · W134: 저장 답이 늦어도 취소는 보냄)
  /** 스캔 시작 = 그 로봇 조종권 잡기(조종 시작과 같은 d.take) + 잡은 뒤 잠금 풀기(scanGo) + 스캔. 조종할 수 없는 로봇(보기만) · 이미 쥔 조종권은 스캔만 */
  const withDrive = (d: Drv, f: () => void) => () => {
    if (cur && d.can && !moving) {
      scanGo.id = cur.id; scanGo.at = rt.now(); scanGo.stopN = rt.get(cur.id).stop?.n ?? null; scanGo.sent = 0; scanGo.done = false;
      if (!d.mine) { if (d.takeWhy) setSay(d.takeWhy); else { setSay(''); d.take(); } }
    }
    f();
  };
  const rbtn = (k: string, d: string, text: string, on: () => void, opt: { pri?: boolean; off?: boolean; free?: boolean } = {}) => { const no = opt.off || (busy && !opt.free) || serverDown; return <div key={k} className="g dk btn" role="button" tabIndex={0} aria-disabled={no || undefined} data-scan-act={k}
    style={opt.pri && !no ? { background: 'linear-gradient(180deg,rgba(0,195,137,.55),rgba(0,195,137,.40))', borderColor: 'rgba(0,195,137,.5)' } : undefined}
    onClick={() => { if (!no) on(); }}
    onKeyDown={(e) => { if (e.key === 'Enter' && !no) on(); }}>{m.doing && m.doing === ACT_OF[k] ? <span className="u7-spin" aria-hidden="true" data-spin /> : <Ic d={d} s={18} />}{text}</div>; };
  // 옛 창의 안내 글은 그대로 옆 칸 아래 한 줄씩(시안 그 자리는 도움말 한 줄)
  // 상태는 한 자리(W170 · GATE bef5d815 4 항): 정본 = 왼쪽 단계(지금 단계 · 부제), 지도 칸 칩 = 이름만, 이 안내 = 할 일만 → 시작하는 중 · 저장하는 중은 여기 쓰지 않음
  const mockNotes: [string, string, boolean][] = ([
    // 막힘(다른 층 · 현장 3D 없음 · 위치 없음) = 지도 칸 가운데 카드 + 할 일 단추(팀장 12/07 img18). 옆 칸 빨간 줄은 뺌
    [!!mk.why && mk.why !== 'loading' && pickShown, `mock-${mk.why}`, mk.why ? MOCK_WHY[mk.why] : '', false],
    [mk.why === 'loading', 'mock-loading', MOCK_WHY.loading, false],
    [mp === 'idle' && !mk.why, 'mock-idle', '시뮬 로봇으로 하는 모의 스캔입니다. 실제 지도는 바뀌지 않습니다.', false],
    [mp === 'paused', 'paused', '잠시 멈춤 · 점을 더하지 않습니다. 「이어 하기」 를 누르면 다시 모읍니다.', false],
    [mp === 'done' && mk.stat.kept === 'ok', 'mock-kept', '이 PC 에 지도 후보로 남겼습니다. 승인 지도는 그대로입니다.', false],
    [mp === 'done' && mk.stat.kept === 'fail', 'mock-keep-fail', '지도 후보를 이 PC 에 남기지 못했습니다. 「점구름 받기」 로 파일을 받으세요.', true],
  ] as [boolean, string, string, boolean][]).flatMap(([on, k, t, bad]) => (on && t ? [[k, t, bad] as [string, string, boolean]] : []));
  const realNotes: [string, string, boolean][] = ([
    [m.open && !m.here, 'elsewhere', `이 로봇은 ${m.elsewhere ? `${m.elsewhere.building.name} ${m.elsewhere.floor.name}` : '다른 층'}에서 지도를 만드는 중입니다. 그 층에서 저장하거나 취소하세요.`, true],
    [realAway && !pickShown, 'real-away', REAL_ELSEWHERE(robot?.name ?? ''), false],
    [!!m.got, 'received', RECEIVED_TEXT, false],
    [!!gait && gait !== 'classic' && (!st || st === 'STARTING' || st === 'RUNNING'), 'notclassic', NOT_CLASSIC(mode), false],
    [!place, 'nofloor', '머리줄에서 지도 만들 층을 고르세요.', false],
    [m.prog === undefined && !m.poll, 'checking', '진행 상황을 확인하는 중…', false],
    [m.slow, 'slow', SLOW_TEXT, true],
    [!!p?.paused, 'paused', PAUSED_TEXT, false],
    [settle, 'settling', SETTLING_LINE, false],
    [st === 'RUNNING' && !lost && !p?.paused && !m.asked, 'running', `${m.how} 로봇을 천천히 움직이세요.`, false],
    [appCut, 'keeps-rec', KEEPS_REC, false],
    [!nost && !failIsle && !appCut && !settle && ((st === 'UNKNOWN' && !lioRe) || st === 'FAILED'), st === 'FAILED' ? 'failed' : 'unknown', p ? (st === 'UNKNOWN' && p.error_code !== 'LINK_LOST' && !p.reason ? '로봇 상태를 확인하지 못했습니다. 저장하거나 취소하세요.' : failText(p)) : '', true],
    [m.isStale && !m.msg && st !== 'FAILED', 'stale', STALE_TEXT, true],
    [!!m.rej, 'rejected', `로봇이 보낸 자료 일부를 서버가 받지 않았습니다: ${devPlain(m.rej?.reason ?? '')}`, false],
    [!m.postOn && !!m.postMsg, 'post-stop', m.postMsg, true],
    [m.demo && m.post?.state === 'DONE', 'demo-done', DEMO_DONE, false],   // 후처리 조회를 멈춘 까닭(A1 낮음) · 처리 화면(u7_8)이면 그 칸의 data-post-msg 가 보임
  ] as [boolean, string, string, boolean][]).flatMap(([on, k, t, bad]) => (on && t ? [[k, t, bad] as [string, string, boolean]] : []));
  const notes = mock ? mockNotes : realNotes;
  const noteList = <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }} data-scan-notes>{notes.map(([k, t, bad]) =>
    <span key={k} role={bad ? 'alert' : 'status'} style={bad ? { color: '#ff4d4f' } : undefined} data-note={k} {...{ [`data-${k}`]: '' }}>{t}</span>)}
    {!mock && m.got?.map_version_id && <span role="button" tabIndex={0} style={{ textDecoration: 'underline', cursor: 'pointer' }} data-scan-received onClick={() => m.madeRef.current(m.got!.map_version_id!, RECEIVED_TEXT)}>받은 지도 보기</span>}</div>;

  // 실패 · 끊김 · 상태 모름(까닭 글) = 섬 한 줄 · 지도 칸 왼쪽 위는 짧은 말만(긴 까닭이 가운데 안내와 겹치던 것 · 팀장 사진 scan-1201-during)(W132 · 알림은 한 자리). 옆 칸 안내 글은 그대로
  // 스캔이 시작되지 않음 = 섬 한 곳만(mai 03:45): 지도 칸 왼쪽 위 글 · 가운데 글 · 왼쪽 아래 빨간 글 · 단계 글 없음(단계는 빨간 표시만)
  // 섬 = 가장 중요한 것 하나(W135): 동작 답(취소함 · 실패) → 고르기 까닭 → 시작 안 됨 → 실패 · 끊김 까닭 → 조회 실패 → 스캔 전 로봇 연결 안 됨
  const off0 = !st && !pickShown && !!robot && scanOff(robot);
  // 서버 끊김(serverDown) = 앱 섬 하나만(이 화면 섬은 비움 · W135 mai 04:30)
  const isle0 = serverDown ? '' : mock && !pickShown ? '' : (m.msg ? m.msg.text : '') || (pickShown ? pickWhy || (!pool.length ? NO_PICK : noLive ? OFF_PICK : '') : '') || (nost && p ? notStartedLine(p) : '') || (failIsle ? failText(p!) : '') || m.poll || (off0 ? OFF_PICK : '');
  // 같은 까닭 한 줄(W145 · GATE 34194de4 · C1): 상태를 받은 뒤 끊긴 로봇은 앱이 「K-01 연결이 끊겼습니다 …」 경고를 풀릴 때까지 띄움 → 이 화면의 「로봇 연결 안 됨」(409 ROBOT_OFFLINE · 고르기 · 스캔 전)은 다시 쓰지 않음
  const isle = isle0 === OFF_PICK && !!robot && robotLost(robot) ? '' : isle0;
  // 고르기 칸의 「로봇 연결 안 됨」 · 「스캔할 로봇 없음」 은 풀릴 때까지 남는 상태(6 초 뒤 사라지면 회색 줄을 눌러도 같은 글이라 다시 안 뜸 · W135 S1-4 05:06)
  // 스캔 세션 중 「로봇 연결 끊김 · 지도 기록은 로봇에서 계속」 도 로봇이 끊긴 동안 남김(걷히면 화면 어디에도 끊김 표시가 없던 것 · W156 run10 남는 점 3). 로봇이 돌아와 진행이 바뀌면 섬이 빠짐
  const isleHold = (pickShown && (isle === OFF_PICK || isle === NO_PICK)) || isle === LINK_LOST;
  // 섬이 로봇 연결을 말하는 동안(이 화면 「로봇 연결 안 됨」 · 「로봇 연결 끊김 …」 · 앱 「… 연결이 끊겼습니다」) 머리 로봇 칩의 「연결 안 됨」 은 뺌(W154 · run9 같은 뜻 알림 1 · 2). 고르기 칸 회색 줄은 그대로(mai 04:08)
  // 서버 끊김 동안은 앱 섬 「서버 연결 끊김」 이 연결을 말하므로 칩도 평소 글(W156 run10 남는 점 4)
  const linkSaid = serverDown || isle === OFF_PICK || isle.startsWith(ROBOT_CUT) || (!!robot && robotLost(robot));
  // 동작 답(「취소함」)은 섬 한 줄로 혼자(data-solo): 그 6 초 동안 앱 「K 연결이 끊겼습니다」 경고는 쉬고 그 뒤 다시(두 줄 · 말줄임 없음 · W160 GATE 9e80e0c7)
  const isleOk = !!m.msg?.ok && isle === m.msg.text;
  useToast('scan-isle', isle ? <span data-tone={isleOk ? 'ok' : 'warn'} data-persist={isleHold || undefined} data-solo={isleOk || undefined} data-scan-isle>{isle}</span> : null);
  const okMsg = m.msg?.ok ? m.msg : null, setMsg = m.setMsg;
  useEffect(() => { if (!okMsg) return; const t = setTimeout(() => setMsg((x) => (x === okMsg ? null : x)), TOAST_MS); return () => clearTimeout(t); }, [okMsg, setMsg]);   // 「취소함」 은 섬 한 장 시간(TOAST_MS)만큼 · 그 뒤 다음 상태 줄(W139 S2-3)
  const pr = saving && p ? p : m.postOn ? m.saved : null, j = m.postOn ? m.post! : null;   // 처리 화면: 저장 중 · 저장 뒤 서버 후처리(A1)
  // 처리 화면 머리 줄 = 몇 % · 창을 닫아도 계속(W170): 지금 단계 말(다듬는 중 · 원본 기다림 · 차례 기다림)은 단계 부제가 말하고, 끝남 · 실패는 단계 · 실패 줄이 말함
  if (pr && !mock) return <div className={`proto${light() ? ' light' : ''} u7`} aria-label="새 지도 처리 중" data-u7="u7_8_process">
    <div className="pane" style={{ left: '24px', top: '88px', right: '24px', height: '170px', padding: '26px 30px' }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: '22px' }}><span className="row" style={{ gap: '12px' }}><span className="g dk" style={{ position: 'relative', width: '36px', height: '36px', borderRadius: '11px', display: 'flex', alignItems: 'center', justifyContent: 'center' }} role="button" tabIndex={0} aria-label="지도로" data-u7-back onClick={leave}><svg className="ic" viewBox="0 0 24 24" style={{ width: '18px', height: '18px' }}><path d="m15 18-6-6 6-6" /></svg></span><span className="ttl">새 지도 처리 중 · {title}</span></span>{!(j && (j.state === 'DONE' || j.state === 'FAILED')) && <span className="mu2" style={{ fontSize: '13.5px', fontWeight: '600' }} data-post-line>{(j && postPct(j)) || `남은 시간 ${NOPE}`} · 창을 닫아도 계속됩니다</span>}</div>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        {([['scan', 'done', '지도 스캔', [ '실시간 지도', fin(pr.elapsed_s) && clock(pr.elapsed_s), fin(pr.distance_m) && meters(pr.distance_m), fin(pr.point_count) && `${points(pr.point_count)} 점`].filter(Boolean).join(' · ')],
          ...(j ? postSteps(j, at) : [['glim', 'now', '지도 다듬기', [m.postWait ? POST_WAIT : GLIM_STAGE[g?.stage ?? ''] ?? NOPE, fin(g?.processed_chunks) && `${g!.processed_chunks!.toLocaleString('ko-KR')} 조각 처리`].filter(Boolean).join(' · ')],
          ['3dgs', '', '실사 표면 만들기', NOPE], ['save', '', '실측 지도로 저장', `${at.building.name} · ${at.floor.name}`]] as const)] as const).map(([k, s2, name, small], i) =>
          <div key={k} className={`step ${s2}`} style={{ flex: '1', flexDirection: 'column', gap: '10px', padding: '0' }} data-step={k} data-state={s2 || 'wait'}>
            <div className="row" style={{ width: '100%', gap: '10px' }}><i>{s2 === 'done' ? <Ic d={I.ok} s={15} /> : s2 === 'now' ? <Ic d={I.now} s={15} /> : null}</i>
              <span style={{ flex: '1', height: '2px', background: s2 === 'done' ? '#00c389' : 'rgba(255,255,255,.12)', display: i === 3 ? 'none' : undefined }} /></div>
            <div style={{ paddingRight: '20px' }}>{name}<small>{small}</small></div></div>)}
      </div></div>
    <div className="pane" style={{ left: '24px', top: '282px', width: '930px', height: '580px', overflow: 'hidden', padding: '0' }}>
      <SlamView pic={pic} empty="받은 지도 칸이 없습니다." />
      <div className="g dk tl" style={{ left: '20px', top: '20px', height: '38px', padding: '0 14px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: '700' }}>보정 전 · 실시간 지도로 받은 것</div></div>
    <div className="pane" style={{ left: '978px', top: '282px', right: '24px', height: '580px', overflow: 'hidden', padding: '0' }}>
      {gp ? <div style={{ position: 'absolute', inset: '0' }} data-glim-pic="cells"><SlamView pic={glimPic} over={gp} hideBase empty="받은 다듬은 지도 칸이 없습니다." /></div>
        : <p className="mu2" style={{ padding: '120px 24px', textAlign: 'center' }} data-glim-pic="none">다듬은 지도 미리보기를 아직 받지 못했습니다</p>}
      <div className="g dk tl" style={{ left: '20px', top: '20px', height: '38px', padding: '0 14px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: '700' }}><Ic d={I.chip} s={16} />다듬은 지도 · {GLIM_STAGE[g?.stage ?? ''] ?? NOPE}</div></div>
    <div className="pane" style={{ left: '24px', top: '886px', width: '930px', bottom: '24px', padding: '18px 20px', display: 'flex', gap: '18px' }}>
      <div style={{ width: '210px', flex: 'none' }}><div className="row" style={{ gap: '8px', fontSize: '14px', fontWeight: '700' }}><Ic d={I.cam} />카메라 사진</div>
        {/* 컬러 프레임 수 = 3DGS 작업 보고 splat.frames(서버 slam_worker · 시안 「1,284 장」) · 끝나기 전 · 3DGS 없음은 「확인 안 됨」 */}
        <div className="big" style={{ marginTop: '10px' }} data-post-frames>{fin(j?.splat?.frames) ? <>{j!.splat!.frames!.toLocaleString('ko-KR')}<small>장</small></> : NOPE}</div><div className="mu2" style={{ fontSize: '12.5px', marginTop: '4px' }}>실사 표면 층에 씁니다</div></div>
      <div style={{ flex: '1', borderRadius: '12px', border: '1px solid var(--line)' }} /></div>
    <div className="pane" style={{ left: '978px', top: '886px', right: '24px', bottom: '24px', padding: '22px 24px', display: 'flex', alignItems: 'center', gap: '44px' }}>
      <div><div className="mu2" style={{ fontSize: '12.5px', fontWeight: '600' }}>처리한 조각</div><div className="big" style={{ fontSize: '26px', marginTop: '6px' }}>{fin(g?.processed_chunks) ? g!.processed_chunks!.toLocaleString('ko-KR') : NOPE}</div></div>
      <div><div className="mu2" style={{ fontSize: '12.5px', fontWeight: '600' }}>길 어긋남</div><div className="big" style={{ fontSize: '26px', marginTop: '6px' }}>{NOPE}</div></div>
      <div style={{ marginLeft: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '10px' }}>
        <div className="btns" style={{ height: '46px', padding: '0 18px', fontSize: '14px' }} role="button" tabIndex={0} data-scan-tolist onClick={toList}>지도 목록으로</div>
        <span className="mu2" style={{ fontSize: '12px' }}>끝나면 {mapName(at.building.name, lang)} · {mapName(at.floor.name, lang)} 실측 지도로 저장됩니다</span>
        {(j?.state === 'FAILED' || postUnpublished(j)) && <span role="alert" style={{ fontSize: '12.5px', color: '#ff4d4f', maxWidth: '420px', textAlign: 'right' }} data-post-fail>{postFail(j!)}</span>}
        {j?.state === 'FAILED' && <div className="btnp" style={{ height: '42px', padding: '0 18px', fontSize: '14px' }} role="button" tabIndex={0} aria-disabled={busy || undefined} data-post-retry onClick={() => { if (!busy) m.retry(); }}>다시 처리</div>}
        {!!m.postMsg && <span role="alert" style={{ fontSize: '12.5px', color: '#ff4d4f' }} data-post-msg>{m.postMsg}</span>}
        <span className="mu2" style={{ fontSize: '12px' }}>{noteList}</span>
        <div style={{ fontSize: '12px' }} data-scan-sources><Sources st={pr.status} s={pr.sources} /></div></div></div>
  </div>;

  const lease = (d: Drv) => {   // leaseSeen = 한 번 보인 조종권 단추는 서버가 끊겨도 자리 유지(회색)   // D11 조종권 단추(서버 lease_actions 그대로 · 로봇 탭과 같은 rt 길). 회수 · 돌려주기 전에는 내 입력 0
    if (!cur || d.mine) return null;
    const x = rt.get(cur.id), a0 = leaseNow(cur), la = a0 === 'request' && x.outgoing && !x.lease ? 'cancel' : a0, t = la && LEASE_TEXT[la];
    if (la && t) leaseSeen.current = true;
    if (!la || !t) return serverDown && !d.mine && leaseSeen.current ? <div key="lease" className="g dk btn" role="button" tabIndex={0} aria-disabled data-scan-lease="off"><Ic d={I.joy} s={18} />{LEASE_TEXT.request}</div> : null;   // 서버 끊김 = 자리 유지 · 회색(W135)
    const go = () => { if (la === 'request') rt.askDuration(cur.id); else if (la === 'cancel') rt.cancel(cur.id); else { d.zero(); if (la === 'recall') rt.recall(cur.id); else rt.giveBack(cur.id); } };
    return <div key="lease" className="g dk btn" role="button" tabIndex={0} data-scan-lease={la} onClick={go} onKeyDown={(e) => { if (e.key === 'Enter') go(); }}><Ic d={I.joy} s={18} />{t}</div>;
  };
  // 지도 칸 왼쪽 위 상태 칩. 「연결 끊김」 은 섬(이 화면 「로봇 연결 끊김 · …」 · 앱 「서버 연결 끊김」 · 앱 「… 연결이 끊겼습니다」)이 말하는 동안 숨김(W152 · 같은 말 두 번 없음)
  const tlText = mock ? (mp === 'run' ? '모의 스캔 중' : mp === 'paused' ? '잠시 멈춤' : mp === 'done' ? '모의 스캔 끝' : '모의 스캔 전') : p?.paused ? '잠시 멈춤' : lioRe ? <span data-lio-restart>{LIO_RESTART}</span> : settle ? <span data-settling>{SETTLING}</span> : st === 'RUNNING' ? '실시간 스캔 중' : st === 'STARTING' ? '시작하는 중' : nost ? NOT_STARTED : st === 'FAILED' ? '저장 실패' : p?.error_code === 'LINK_LOST' ? LINK_CHIP : st === 'UNKNOWN' ? '상태 확인 필요' : st ? '저장 중' : '스캔 전';
  const linkIsle = serverDown || failIsle || appCut || (!!robot && robotLost(robot));
  // 시뮬 로봇을 골랐는데 이 층에서 모의 스캔을 못 함 = 무엇이 막혔는지 + 할 일(팀장 12/07 img18 「되는지 안 되는지 알 수 없다」)
  const simAt = simR ? rt.get(simR.id).state?.location ?? null : null, simPlace = simAt?.floor_id ? a.places.find((x) => x.floor.id === simAt.floor_id) : undefined;
  // 다른 지형(시험 지형 · 다른 시뮬 월드)에 떠 있는 시뮬은 이 층 위치를 영영 받지 못한다(서버가 승인 지도와 안 맞는 위치의 floor_id · x · y 를 비움) →
  // 「위치를 기다리는 중」 대신 「이 층에 없음 · 이 층으로 옮기기」(FIX-LIST 22 · P48). 몸의 월드 = GET /simulation/robots world_id, 이 층의 월드 = GET /simulation/worlds floors[].floor_id
  const otherWorld = !!simR && simWorld?.rid === simR.id && simWorld.floor === a.floor && !!simWorld.other && mk.why === 'noloc';
  const timeUp = !!simR && simWorld?.rid === simR.id && simWorld.floor === a.floor && !!simWorld.ended && mk.why === 'noloc';
  const away = mk.why === 'elsewhere' || (mk.why === 'noloc' && !!simR && scanOff(simR)) || otherWorld || timeUp;   // 이 층에 없음(다른 층 · 꺼짐 · 다른 지형)
  const block = mock && !pickShown && simR && (away || moving || !!moveWhy || mk.why === 'nosite' || mk.why === 'noloc') ? (
    moving ? { title: `${simR.name} 을 이 층으로 옮기는 중`, why: '시뮬 로봇을 이 층 시뮬 월드에 다시 띄웁니다. 자리를 받으면 바로 시작할 수 있습니다.', act: null, wait: true }
    : moveWhy ? { title: `${simR.name} 을 이 층으로 옮기지 못했습니다`, why: moveWhy, act: moveWhy === MOVE_NO_WORLD ? null : { label: '다시 옮기기', go: () => void moveHere(simR) } }
    : timeUp ? { title: `${simR.name} 시뮬 시간이 다 되었습니다`, why: '시간이 다 되어 서버가 시뮬을 끝냈습니다. 이 층 시뮬 월드로 다시 띄워 모의 스캔합니다.', act: { label: '이 층으로 다시 띄우기', go: () => void moveHere(simR) } }
    : away ? { title: `${simR.name} 은 이 층에 없습니다`, why: `${simPlace ? `지금 ${placeLabel(simPlace, lang)} 에 있습니다. ` : otherWorld && simWorld?.other ? `지금 다른 지형 「${simWorld.other}」 에 있습니다. ` : ''}이 층 시뮬 월드로 옮겨 모의 스캔합니다.`, act: { label: '이 층으로 옮기기', go: () => void moveHere(simR) } }
    : mk.why === 'nosite' ? { title: '이 층에는 현장 3D 가 없습니다', why: '시뮬 라이다는 현장 3D 가 있는 층에서만 잽니다. 지도 파일을 올리거나 실기 로봇으로 스캔합니다.', act: { label: '지도 올리기', go: back } }
    : { title: `${simR.name} 위치를 기다리는 중`, why: '시뮬 로봇 위치를 받으면 바로 시작할 수 있습니다.', act: null, wait: true }) : null;
  // 스캔 전 = 시안 u7_6 스캔 그림을 흐리게 깐다(팀장 12/05 18:11 「빈 검은 화면 말고」 · 12/03 12:06 P62). 스캔 시작 뒤에는 168522963 대로 바탕 없이 받은 점만
  const backdrop = mock ? mp === 'idle' && mk.pic.n === 0 : !st;
  // 조종권 없이 서버 끊김 = 앱 섬 「서버 연결 끊김 · 다시 연결 중」 이 말함 · 보낸 입력이 없어 「입력 0 전달 모름」 은 뜻 없음(W160 · 로봇 탭 R-11 과 같은 규칙)
  const dWhy = (d: Drv) => (serverDown && !d.mine && d.why === SD_NOTE.link ? '' : d.why);
  const body = (d: Drv) => <div className={`proto${light() ? ' light' : ''} u7`} aria-label="지도 만들기" data-u7={lost ? 'u7_7_lost' : 'u7_6_scan'} data-mock={mp ?? undefined}>
    <div className="pane side"><span className="ttl">지도 만들기</span>
      {/* 고른 로봇 정보(팀장 22:30 4): 로봇 · 모드 · 배터리 · 단계. 고르기 전에는 칸째 없음 */}
      {!locked && cur && <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: '14px', rowGap: '8px', margin: '14px 6px 2px', fontSize: '13px' }} data-scan-info>
        {([['robot', '로봇', `${cur.name} · ${cur.sim ? '시뮬' : '실제'}`], ['mode', '모드', gait ? `${mode} Mode` : NOPE],
          ['bat', '배터리', mock ? (simBat == null ? '-' : `${batPct(simBat)} %`) : cur.battery != null ? `${batPct(cur.battery)} %` : '-'], ['stage', '단계', moving ? '이 층으로 옮기는 중' : lioRe ? '실시간 스캔 중' : tlText]] as const).map(([k, n, v]) =>
          <div key={k} style={{ display: 'contents' }} data-scan-info-row={k}><span className="mu2" style={{ fontWeight: 600 }}>{n}</span><b style={{ fontWeight: 700 }}>{v}</b></div>)}</div>}
      <div style={{ marginTop: '10px' }}>
        {mock ? <>
          {step('start', mp !== 'idle' ? 'done' : '', '스캔 시작', '시뮬 로봇 · 모의 스캔')}
          {step('scan', mp === 'run' || mp === 'paused' ? 'now' : mp === 'done' ? 'done' : '', '지도 스캔', '실시간 점구름')}
          {step('cover', mp === 'done' ? 'done' : '', '빈 곳 확인', '빗금이 남은 곳을 다시 걷기')}
          {step('keep', mp === 'done' ? (mk.stat.kept === 'ok' ? 'done' : mk.stat.kept === 'fail' ? 'fail' : 'now') : '', '지도 후보로 남기기', '실제 지도는 그대로')}
        </> : <>
        {step('start', nost ? 'fail' : st === 'RUNNING' || saving ? 'done' : st === 'STARTING' || settle ? 'now' : '', '스캔 시작', nost ? '' : settle ? SETTLING : st === 'STARTING' ? '로봇이 지도 만들 준비를 하는 중' : st ? (gait === 'classic' ? 'Classic Mode 로 바뀜' : '로봇이 지도 만들기를 시작함') : '')}
        {step('scan', st === 'RUNNING' ? 'now' : saving ? 'done' : '', '지도 스캔', '실시간 지도')}
        {step('glim', saving ? 'now' : '', '지도 다듬기', '저장할 때 서버가 다듬음')}
        {step('save', '', '실측 지도로 저장', '지도 목록에 추가')}
        </>}
      </div>
      <div style={{ height: '1px', background: 'var(--line)', margin: '16px 4px' }} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '0 6px' }}>
        {mock ? <>{big('time', '걸은 시간', mp === 'idle' ? null : mk.stat.t, clock, '분 : 초')}{big('dist', '걸은 거리', mp === 'idle' ? null : mk.stat.dist, (n) => meters(n).replace(/ m$/, ''), 'm')}
          {big('points', '모은 점', mp === 'idle' ? null : mk.stat.pts, points, '점')}</>
          : <>{big('time', '걸은 시간', clockS, clock, '분 : 초')}{big('dist', '걸은 거리', p?.distance_m, (n) => meters(n).replace(/ m$/, ''), 'm')}
        {big('points', '모은 점', p?.point_count, points, lost ? '점 · 멈춤' : '점')}</>}</div>
      {mock ? covPct != null && <div style={{ padding: '0 6px', marginTop: '18px' }}><div className="mu2" style={{ fontSize: '12.5px', fontWeight: '600' }}>덮인 면적</div>
        <div className="row" style={{ gap: '10px', marginTop: '8px' }} data-mock-cov={covPct}><div className="u7-track" style={{ flex: '1', height: '8px', borderRadius: '4px', overflow: 'hidden' }}>
          <div style={{ width: `${Math.min(100, covPct)}%`, height: '100%', background: '#00c389' }} /></div><b style={{ fontSize: '13.5px' }}>{covPct} %</b></div>
        <div className="mu2" style={{ marginTop: '10px', fontSize: '12px' }}>지도의 빈 바닥 중 빔이 닿은 곳</div></div>
      : <div style={{ padding: '0 6px', marginTop: '18px' }}><div className="mu2" style={{ fontSize: '12.5px', fontWeight: '600' }}>위치 맞춤</div>
        <div className="row" style={{ gap: '10px', marginTop: '8px' }} data-lio={lio ?? 'none'}><div className="u7-track" style={{ flex: '1', height: '8px', borderRadius: '4px', overflow: 'hidden' }}>
          {lio && <div style={{ width: '100%', height: '100%', background: lio === 'ok' ? '#00c389' : '#f2b705' }} />}</div><b style={{ fontSize: '13.5px' }}>{lio === 'ok' ? '좋음' : lio === 'bad' ? '나쁨' : '대기'}</b></div>
        <div style={{ marginTop: '10px', fontSize: '12px' }} data-scan-sources><Sources st={st} s={p?.sources} /></div></div>}
      <div style={{ position: 'absolute', left: '20px', right: '20px', bottom: '20px', fontSize: '12.5px', lineHeight: '1.55', color: 'var(--mu2)' }}>
        {notes.length || (!mock && m.got?.map_version_id) ? noteList : walking ? (d.can ? '방향키와 A D, 조이스틱으로 천천히 걸으세요.' : '리모컨이나 폰으로 천천히 걸으세요.') : null}
        {(say || dWhy(d)) && <span role="status" style={{ display: 'block', marginTop: '6px' }} data-scan-drive-why>{say || dWhy(d)}</span>}</div>
    </div>
    <div className="head" ref={headRef} data-scan-head><span className="g dk" style={{ position: 'relative', width: '44px', height: '44px', borderRadius: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center' }} role="button" tabIndex={0} aria-label="지도로" data-u7-back onClick={leave}>
      <svg className="ic" viewBox="0 0 24 24" style={{ width: '20px', height: '20px' }}><path d="m15 18-6-6 6-6" /></svg></span>
      {/* 제목은 한 줄 · 넘치면 말줄임 · 전체 이름은 마우스를 올리면(title) · 머리줄 단추는 줄이지 않음(Codex VERIFY-SCANBTN 12/07 00:04 막음) */}
      <span className="ttl" style={{ fontSize: '24px', marginRight: '6px' }} title={place ? `새 지도 · ${title}` : undefined} data-scan-title>{place ? `새 지도 · ${title}` : '새 지도'}</span>
      {!place && <span className="g dk st" style={{ position: 'relative' }} data-chip="floor"><Ic d={I.pin} />
        <select className="u7-select" value="" aria-label="지도 만들 층" onChange={(e) => e.target.value && pick?.(e.target.value)}>
          <option value="">층 고르기</option>{floors.map((x) => <option key={x.floor.id} value={x.floor.id}>{placeLabel(x, lang)}</option>)}</select>
        <small>지도 만들 층</small></span>}
      <span className="g dk st" style={{ position: 'relative' }} data-chip="robot" role={canPick ? 'button' : undefined} tabIndex={canPick ? 0 : undefined} aria-label={canPick ? '로봇 바꾸기' : undefined}
        onClick={canPick ? () => setPicking(true) : undefined}><Ic d={I.robot} /><span className="v" title={cur?.name}>{cur?.name ?? '로봇 고르기'}</span>
        <small>{cur && scanOff(cur) && !linkSaid ? '연결 안 됨' : canPick ? '바꾸기' : '스캔 로봇'}</small></span>
      {/* 실기 스캔은 서버가 slam/start 안에서 Classic 으로 바꿈(NOT_CLASSIC · mai 03:06). 모의 스캔은 slam/start 를 부르지 않아 시뮬 로봇의 지금 걸음 그대로 */}
      {gait && (mock ? chip('mode', I.mode, `${mode} Mode`, '지금 걸음') : chip('mode', I.mode, `${mode} Mode`, gait === 'classic' ? '지도 만들기 걸음' : 'Classic 아님', gait !== 'classic'))}
      {mock ? chip('lidar', I.box, '시뮬 라이다', 'Mid-360 모의')
        : chip('lio', I.pin, lio === 'ok' ? '위치 잡힘' : lio === 'bad' ? '위치 잃음' : '위치 대기', '실시간 지도', lio === 'bad')}
      {mock ? (simBat == null ? chip('bat', I.bat, '배터리 -', '', false, true) : chip('bat', I.bat, `${batPct(simBat)} %`, '배터리'))
        : cur?.battery != null && chip('bat', I.bat, `${batPct(cur.battery)} %`, '배터리')}
      <div className="u7-scan-acts" data-scan-acts>
      {/* 팀장 12/06 23:40 「이 공간을 낭비하지 말자고 스캔 버튼을 위로 올리라고 했지?」: 오른쪽 세로 열을 없애고 머리줄 오른쪽(칩 오른쪽 빈자리)으로. 비운 폭은 지도 · 3D · 카메라 칸이 나눠 씀 */}
      {/* 「조종 시작」 단추는 뺌(팀장 12/05 18:11 「조종 시작은 필요 없잖아」): 스캔 시작이 조종권을 함께 잡는다(withDrive). 오른쪽 열 맨 위 = 스캔 시작 · 스캔 중에는 그 자리에 잠시 멈춤(시안 u7_6 .rcol · 12/03 13:30 · 22:30) */}
      {/* 진행 상황을 한 번도 못 받음 = 취소는 살아 있음(누르면 한 번 더 읽고 열린 세션을 취소 · app-lx 04:41) */}
      {mock ? (mp === 'idle' ? rbtn('start', I.ok, '스캔 시작', withDrive(d, mk.start), { pri: true, off: !!mk.why || locked || moving })
        : mp === 'done' ? <>{rbtn('mock-list', I.ok, '지도 목록으로', toList, { pri: true })}{rbtn('mock-ply', I.box, '점구름 받기', mk.download)}{rbtn('mock-again', I.play, '다시 스캔', mk.reset)}</>
        : <>{mp === 'paused' ? rbtn('resume', I.play, '이어 하기', mk.resume, { pri: true }) : rbtn('pause', I.pause, '잠시 멈춤', mk.pause)}
          {rbtn('finish', I.ok, '스캔 끝내기', () => { setMockAsk(false); mk.finish(); }, { pri: true, off: !mk.stat.pts })}
          {mockAsk ? rbtn('cancel-yes', I.x, CANCEL_YES, () => { setMockAsk(false); mk.reset(); }) : rbtn('cancel', I.x, CANCEL_LABEL, () => setMockAsk(true))}</>) : <>
      {m.prog === undefined && !!m.poll && (m.ask ? rbtn('cancel-yes', I.x, CANCEL_YES, () => act('cancel'), { free: true }) : rbtn('cancel', I.x, CANCEL_LABEL, () => m.setAsk(true), { free: true }))}
      {m.open && !m.here ? null : !st
        ? rbtn('start', I.ok, '스캔 시작', withDrive(d, () => act('start')), { pri: true, off: !place || !robot || scanOff(robot) || m.prog === undefined || locked })
        : <>{/* A1 잠시 멈춤 · 이어 하기(POST slam/pause · resume · 진행 paused) · 스캔 중(STARTING · RUNNING · UNKNOWN)만 */}
          {/* 시작 안 된 스캔은 멈출 것이 없음: 「잠시 멈춤」 없이 스캔 시작 하나 + 취소 (팀장 12/06 16:11 「스캔 시작 버튼은?」) */}
          {nost ? null : p?.paused ? rbtn('resume', I.play, '이어 하기', () => act('resume'), { pri: true, off: !PAUSABLE.has(st ?? '') })
            : rbtn('pause', I.pause, '잠시 멈춤', () => act('pause'), { off: !PAUSABLE.has(st ?? '') })}
          {/* 시작 안 된 스캔: 끝낼 것이 없음 → 맨 위 = 「스캔 시작」 (새 slam/start · 새 session_id · mai 03:45) */}
          {nost ? rbtn('restart', I.ok, '스캔 시작', withDrive(d, () => act('restart')), { pri: true, off: !place || !robot || scanOff(robot) })
            : !m.isStale && rbtn('finish', I.ok, m.stuck ? (m.asked || st === 'FAILED' ? '다시 저장' : '스캔 끝내기') : '스캔 끝내기', () => act('save'), { pri: true, off: settle || !(st === 'RUNNING' || m.stuck) })}
          {m.ask ? rbtn('cancel-yes', I.x, CANCEL_YES, () => act('cancel'), { free: true }) : rbtn('cancel', I.x, CANCEL_LABEL, () => m.setAsk(true), { free: true })}
          {/* 스캔 중(시작 확인 · 위치 맞추기 · 녹화 · 잠시 멈춤) 「스캔 시작」 이 있던 자리(오른쪽 끝)는 진행 표시. 최소 폭 120 px = 「스캔 시작」 단추(약 88 px) 영역 전체를
              모서리까지 덮음(Codex 20:24 3 차: 「스캔 중」 이 좁아 왼쪽 6 px 이 「취소」 에 닿음). 기다리다 같은 자리를 거듭 눌러도
              취소 · 버리고 취소 · 끝내기에 닿지 않는다(Codex 12/08 19:25 막음 3 · 20:03 2 차: RUNNING 이 되면 그 자리가 취소가 되던 것). 취소 · 끝내기는 그 왼쪽 그대로 */}
          {!nost && (PAUSABLE.has(st ?? '') || settle) && <div key="progress" className="g dk btn" role="status" aria-disabled="true" data-scan-act="progress"
            style={{ minWidth: '120px', justifyContent: 'center' }}>
            {st === 'STARTING' || settle ? <span className="u7-spin" aria-hidden="true" data-spin /> : <i className={`dot ${dotTone}`} aria-hidden="true" />}
            {st === 'STARTING' ? '시작하는 중' : settle ? SETTLING : p?.paused ? '잠시 멈춤 중' : '스캔 중'}</div>}</>}</>}
      {lease(d)}
      {/* 이 화면의 큰 「정지」 는 뺌(팀장 12/03 22:30 그림 252 1 · 정지는 머리줄 「모두 정지」 · 키보드 Space 는 useServerDrive 그대로) */}
      </div>
    </div>
    <div className="view nr u7-live-map" data-scan-view>
      {/* 스캔 시작 뒤 = 받은 점만(팀장 12/04 17:29 · 17:54) · 스캔 전 = 시안 스캔 그림 바탕(팀장 12/05 18:11) */}
      {mock ? <SlamGrid pic={mk.pic} /> : p && !nost ? <MapBox robot={m.rid} p={p} link={m.link} given={pic} fill cells3d={false} quiet /> : <SlamView pic={pic} empty="" />}
      {backdrop && /* 빗금 판 위 (아래면 불투명 빗금에 가림) */ <div className="u7-scan-backdrop" aria-hidden="true" data-scan-backdrop="map" />}
      {!nost && !(tlText === LINK_CHIP && linkIsle) && <div className="g dk tl" style={{ left: '20px', top: '20px', height: '38px', padding: '0 14px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: '700' }}>
        <i className={`dot ${dotTone}`} data-scan-dot={dotTone} />{tlText}</div>}
      {lost ? <div className="g dk tl u7-scan-guide" data-lost>
          <span className="u7-scan-guide-icon"><Ic d={I.warn} s={20} /></span>
          <b>위치를 놓쳤습니다</b><span className="mu2">{(code && LIO_WHY[code]) || '마지막으로 위치를 알던 곳으로 천천히 돌아가세요'}</span></div>
        : mp === 'run' ? <div className="g dk tl u7-scan-guide" data-mock-guide>
          <span className="u7-scan-guide-icon"><Ic d={I.flag} s={18} /></span>빗금은 아직 빔이 닿지 않은 곳입니다</div>
        : st === 'RUNNING' && !m.asked && <div className="g dk tl u7-scan-guide" data-scan-return>
          <span className="u7-scan-guide-icon"><Ic d={I.flag} s={18} /></span>출발점으로 돌아와 끝내면 더 정확합니다</div>}
      {pickShown && <div className="g dk u7-scanpick" role="group" aria-label="로봇 고르기" data-scan-pick style={pool.length > 6 ? { width: '780px', overflow: 'hidden' } : undefined}>
        <span className="ttl" style={{ fontSize: '18px' }}>어떤 로봇으로 스캔할까요</span>
        {title && <span className="mu2" style={{ fontSize: '13px', fontWeight: 600 }} data-scan-pick-where translate="no">{title}</span>}
        <div style={pool.length > 6 ? { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '8px' } : { display: 'contents' }} data-scan-pick-rows>
        {pool.map((r) => { const [own, link0] = scanRobotTags(a.user, r), gone = (scanOff(r) && !r.sim) || simShut(r), link = simShut(r) ? '' : r.sim && scanOff(r) ? '꺼짐' : link0;   // 꺼진 시뮬 = 고르면 이 층에 띄움   // 연결 안 됨 = 회색 줄 · 줄에 따로 글 없음(까닭은 누르면 섬)
          return <div key={r.id} className="frow" role="button" tabIndex={0} aria-pressed={!picking && cur?.id === r.id} aria-disabled={gone || undefined} data-scan-robot={r.id} data-scan-link={link}
            onClick={() => choose(r)} onKeyDown={(e) => { if (e.key === 'Enter') choose(r); }}>
            <Ic d={I.robot} s={18} /><b>{r.name}</b>{!a.demo && <span className={`tag ${r.sim ? 'rehearse' : 'm'}`} data-scan-kind={r.sim ? 'sim' : 'real'}>{r.sim ? '시뮬' : '실제'}</span>}{simShut(r) && <span className="tag" data-scan-noworld={worldNow?.has === false ? 'none' : worldNow?.err ? 'error' : 'wait'}>{simTag}</span>}{link && !gone && <span className={`tag${link === '비어 있음' ? ' m' : link === '임무 중' ? ' w' : ''}`}>{link}</span>}<span className="tag">{own}</span></div>; })}</div>
        {busyN > 0 && <span className="mu2" style={{ fontSize: '12.5px', textAlign: 'center' }} data-scan-pick-busy>{`임무 중인 로봇 ${busyN} 대는 뺐습니다`}</span>}
        {noLive && scanNext(null).acts.map((x) => <a key={x.k} className="btnp" href={x.href} data-scan-act={x.k}>{x.label}</a>)}
      </div>}
      {block && <div className="g dk u7-scanpick" role="group" aria-label="막힌 까닭" data-scan-block={moving ? 'moving' : moveWhy ? 'move-fail' : timeUp ? 'time-up' : away ? 'away' : mk.why}>
        <span className="ttl" style={{ fontSize: '18px', display: 'flex', alignItems: 'center', gap: '10px' }}>{'wait' in block && block.wait && <span className="u7-spin" aria-hidden="true" />}{block.title}</span>
        <span className="mu2" style={{ fontSize: '13.5px', fontWeight: 600, lineHeight: 1.55 }} data-scan-block-why>{block.why}</span>
        <div className="row u7-scanpick-acts">
          {block.act && <button type="button" className="btnp" data-scan-block-act="go" onClick={() => block.act?.go?.()}>{block.act.label}</button>}
          <button type="button" className="btns" data-scan-block-act="repick" onClick={() => { setPicking(true); setPickWhy(''); }}>다른 로봇 고르기</button></div>
      </div>}
      {nextFor && <div className="g dk u7-scanpick" role="group" aria-label="다음 할 일" data-scan-next>
        <span className="ttl" style={{ fontSize: '18px' }}>지도 스캔</span>
        <span className="mu2" style={{ fontSize: '14px', fontWeight: '600' }} data-scan-why>{nextFor.why}</span>
        <div className="row" style={{ gap: '10px', flexWrap: 'wrap' }}>
          {nextFor.acts.map((x) => (x.href ? <a key={x.k} className="btnp" href={x.href} data-scan-act={x.k}>{x.label}</a>
            : <div key={x.k} className="btnp" role="button" tabIndex={0} data-scan-act={x.k} onClick={x.go} onKeyDown={(e) => { if (e.key === 'Enter') x.go?.(); }}>{x.label}</div>))}
</div>
      </div>}
    </div>
    {/* 3D 칸(팀장 12/09 02:08 「조종 뷰처럼」): 로봇 탭 라이다 칸과 같은 그리개(LidarMap · 뒤 2 m 3D · Go2 모형) · 같은 누적(실기 useLidarAccum · 모의 mk.cloud = 같은 Accum 고리).
        조작 = 앱 다른 3D 칸 그대로(왼쪽 끌기 돌리기 · 오른쪽 · Shift 끌기 옮기기 · 휠 확대 = lidar3d dragOrbit) · 두 번 누름 = 화면 가득(로봇 탭 3D 칸과 같은 useBigView · 「돌아가기 Esc」 같은 자리) */}
    <div className="pane u7-scan3d" ref={big3d.el} style={big3d.big ? BIG_3D : { right: '24px', top: '160px', width: '472px', height: '380px', overflow: 'hidden', padding: '0' }} aria-label="실시간 3D"
      onDoubleClick={big3d.dbl} title={big3d.big ? undefined : '더블클릭하면 화면 가득 봅니다'} {...(big3d.big ? { 'data-scan-3d-big': '' } : {})}>
      {backdrop && <div className="u7-scan-backdrop vox" aria-hidden="true" data-scan-backdrop="3d" />}
      {/* 실기에서 조종용 라이다가 비었거나 없으면(쌓은 점 0) 옛 SLAM 3D 표시 그대로(받은 3D 칸 · 위에서/3D 상자 · 높이 범례). Codex 03:08 막음: 실기 점이 안 보이는 일 없게 */}
      {slam3d ? <>{pic.n > 0 && <div className="row" style={{ position: 'absolute', left: big3d.big ? '170px' : '18px', top: big3d.big ? '34px' : '16px', gap: '8px', fontSize: '13px', fontWeight: '700', zIndex: 2 }}><Ic d={I.box} s={16} />받은 3D 칸 {pic.n.toLocaleString('ko-KR')}</div>}
      <div style={{ position: 'absolute', left: '0', right: '0', top: big3d.big ? '0' : '44px', bottom: '0' }} data-scan-cloud="slam"><SlamView pic={pic} empty="" first3d /></div></>
      : <>{/* 머리 줄 = 쌓은 점 수 · 보기 고르기(점과 겹치지 않게 칸 위 줄). 화면 가득이면 「돌아가기」 오른쪽으로 */}
      <div className="row" style={{ position: 'absolute', left: big3d.big ? '170px' : '18px', right: '10px', top: big3d.big ? '26px' : '8px', height: '36px', gap: '8px', fontSize: '13px', fontWeight: '700', zIndex: 2 }}>
        <Ic d={I.box} s={16} />쌓은 점{cloud.n > 0 && ` ${cloud.n.toLocaleString('ko-KR')}`}
        <span className="g dk" style={{ position: 'relative', marginLeft: 'auto', height: '34px', padding: '0 3px', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '2px' }} role="group" aria-label="점구름 보기">
          {(['top', '3d'] as const).map((k) => <button key={k} type="button" className="u7-seg" aria-pressed={cloudV === k} data-mock-view={k} onClick={() => setCloudV(k)}>{k === 'top' ? '위에서' : '3D'}</button>)}</span></div>
      <div style={{ position: 'absolute', left: '0', right: '0', top: big3d.big ? '0' : '50px', bottom: '0' }} data-mock-cloud={cloudV} data-scan-cloud={mock ? 'mock' : 'real'}>
        <LidarMap key={cloudV} feed={cloud} empty="" start={cloudV} fit={mock ? mk.fit : undefined} real={!mock && !cur?.sim} bare compact={!big3d.big} rear={false} like={SMALL_PANE} /></div></>}
      {big3d.big && <ZBack go={() => big3d.set(false)} mark="data-scan-3d-back" />}</div>
    {/* 시안 카메라 칸 = 로봇 영상(카메라 · 라이다, 로봇 탭과 같은 DriveView) + 조종할 수 있으면 조이스틱 둘(로봇 탭 Stick · 같은 useServerDrive) */}
    <div className="pane u7-scancam" style={{ right: '24px', top: '556px', width: '472px', bottom: '24px', overflow: 'hidden', padding: '0' }} data-scan-cam={ch}
      data-mine={d.mine || undefined} {...(d.can ? { 'data-make-drive': '' } : {})}>
      {cur ? <div style={{ position: 'absolute', inset: '0' }}>{mock ? <MockCam key={`${cur.id}:${ch}`} r={cur} ch={ch} v={mk.v} /> : <Cam key={`${cur.id}:${ch}`} r={cur} ch={ch} />}</div>
        : ch === 'lidar' ? <LidarMap feed={NO_POINTS} empty="" bare compact rear={false} /> : <FeedNone ch="rgb" label="로봇을 고르면 영상이 보입니다" />}{/* 고르기 전 = 흐린 카메라 꼴만(W172 · 빈 상태 글 금지 · 할 일은 왼쪽 고르기 칸) */}
      <div className="g dk tl" style={{ left: '14px', top: '14px', height: '36px', padding: '0 4px', borderRadius: '11px', display: 'flex', alignItems: 'center', gap: '2px' }} role="group" aria-label="영상">
        {(['rgb', 'lidar'] as const).map((k) => <button key={k} type="button" className="u7-seg" aria-pressed={ch === k} data-scan-ch={k} onClick={() => setCh(k)}>{k === 'rgb' ? '카메라' : '라이다'}</button>)}</div>
      {d.can && <><Stick side="L" put={d.stick} sim={d.sim} /><Stick side="R" put={d.stick} sim={d.sim} /></>}
    </div>
      {leaveAsk && <><div className="veil" style={{ inset: 0 }} onClick={() => setLeaveAsk(null)} />
        <div className="g dk modal" style={{ width: '440px', background: 'rgba(23,27,32,.96)', border: '1px solid rgba(255,255,255,.1)', boxShadow: '0 20px 50px rgba(0,0,0,.5)' }} role="alertdialog" aria-modal="true" aria-label={LEAVE_TITLE} data-scan-leave-ask onKeyDown={(e) => { if (e.key === 'Escape') setLeaveAsk(null); }}>
          <span className="ttl" style={{ fontSize: '18px', fontWeight: 800, color: '#e8eaed' }}>{LEAVE_TITLE}</span>
          <p className="mu2" style={{ fontSize: '14px', fontWeight: 600, marginTop: '10px', lineHeight: 1.6 }} translate="no">{[cur?.name, title, mock ? (mk.stat.pts ? `${points(mk.stat.pts)} 점` : '') : p && fin(p.elapsed_s) ? [clock(p.elapsed_s), fin(p.point_count) && `${points(p.point_count)} 점`].filter(Boolean).join(' · ') : ''].filter(Boolean).join(' · ')}<br />{mock ? LEAVE_MOCK : LEAVE_KEEPS}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '18px' }}>
            <button type="button" className="btnp mbtn" autoFocus onClick={() => setLeaveAsk(null)} data-scan-leave="stay">스캔 화면에 머무르기</button>
            <button type="button" className="mbtn" style={{ background: 'rgba(255,255,255,.07)', border: '1px solid rgba(255,255,255,.12)', color: '#e8eaed' }} onClick={() => leaveGo(true)} data-scan-leave="save">스캔 끝내고 저장</button>
            {!mock && <button type="button" className="mbtn" style={{ background: 'transparent', color: 'var(--mu2)', height: '40px' }} onClick={() => leaveGo(false)} data-scan-leave="keep">스캔 둔 채 이동</button>}</div></div></>}
  </div>;
  return !cur ? <NoDrive>{body}</NoDrive> : dr === 'drive' ? <Driven key={cur.id} user={a.user} r={cur}>{body}</Driven> : <Viewed key={cur.id} r={cur}>{body}</Viewed>;
}

/** 층 화면(u7_3)에 승인 지도가 아직 없을 때 그 층의 스캔 세션(W132 · 팀장 03:2x 「여기도 에러임」): 빈 상태 글 · 「파일 올리기」 권함 대신
 *  스캔할 수 있는 로봇마다 GET /robots/{id}/slam 을 읽어 이 층(floor_id) 세션을 찾고, 저장 뒤면 GET .../post 로 처리 단계까지.
 *  처리 중(단계) · 실패(이유 + 다시 스캔) · 완료(지도 보기) · 아무것도 없음(스캔 시작 하나 + 파일 올리기 보조). 서버 값만 · 명령 0 */
export type FloorScanKind = 'live' | 'processing' | 'failed' | 'notstarted' | 'done' | 'none';
const POST_STAGES = ['GLIM', 'TOPVIEW', 'POINTS', 'SPLAT'] as const;
const STAGE_NAME: Record<string, string> = { GLIM: '지도 다듬기', TOPVIEW: '2D 지도', POINTS: '3D 점 지도', SPLAT: '실사 표면' };
type FloorScanGot = { rid: string; p: MappingProgress; j: MappingPostJob | null | undefined; e?: string; none?: boolean } | null | undefined;   // e = 후처리 조회를 멈춘 까닭 · none = 404 · 409 후처리 없음(hold 만)
/** 그 층 스캔 세션 읽기(층 화면 FloorScan · 지도 탭 목록 오른쪽 칸 FloorFlow 가 같이 씀 · W158). off = 읽지 않음(지도 있는 층).
 *  undefined = 읽는 중 · null = 없음. 살아 있거나 처리 중이면 2 초마다 다시 읽음 */
export function useFloorScan(floor: string, user: User, robots: Robot[], demo = false, off = false, again = 0, hold = false): FloorScanGot {
  const [got, setGot] = useState<FloorScanGot>();
  const ids = useMemo(() => makers(user, robots, demo).map((r) => r.id).join(','), [user, robots, demo]);
  useEffect(() => {
    if (off) { setGot(undefined); return; }
    const ac = new AbortController(); let t: ReturnType<typeof setTimeout> | undefined, bad = 0;   // bad = 잇달아 실패한 5xx · 끊김 수(hold · mapmake 와 같은 셈)
    const go = async () => {
      let hit: { rid: string; p: MappingProgress; j: MappingPostJob | null | undefined; e?: string; none?: boolean } | null = null, wait: number | null = null;
      for (const rid of ids ? ids.split(',') : []) {
        const src = demo ? demoSlamApi(rid, () => null) : api;
        try {
          const p = await src.slam(rid, ac.signal);
          if (ac.signal.aborted) return;
          if (!p || p.floor_id !== floor || (p.status === 'CANCELLED' && !notStarted(p))) continue;
          let j: MappingPostJob | null | undefined;
          let e: string | undefined, none = false;
          if (p.status === 'SAVED' || p.status === 'RECEIVED_ONLY') {
            try { j = (await src.slamPost(rid, p.session_id, ac.signal)) ?? null; bad = 0; }
            catch (x) {
              j = undefined; const f = x as ApiFail;
              if (ac.signal.aborted) return;
              // hold(FloorPost) = final9 u7_8 과 같게: 404 · 409 = 후처리 없음 · 4xx(권한 등) = 바로 멈추고 글 · 5xx · 끊김 = 1 · 2 · 4 s 뒤 세 번만, 그래도 안 되면 멈추고 글 (Codex 12/06 20:19 VERIFY-GO2X-SCAN6)
              if (hold && f.code !== 'CANCELED') {
                if (f.status === 404 || f.status === 409) { j = null; none = true; }   // final9 mapmake: 후처리 없음 = 저장 끝 · 다시 묻지 않음(Codex 12/06 VERIFY-GO2X-SCAN7)
                else if (f.status > 0 && f.status < 500) e = postStop(actFail(f));
                else if (bad >= POST_BACKOFF_MS.length) e = POST_GAVE_UP;
                else wait = POST_BACKOFF_MS[bad++];
              }
            }
          }
          hit = { rid, p, j, e, none }; break;
        } catch { /* 이 로봇은 모름 · 다음 로봇 */ }
      }
      if (ac.signal.aborted) return;
      setGot(hit);
      const k = hit ? kindOf(hit.p, hit.j) : 'none';
      // hold = 이 화면에서 막 저장한 층(FloorPost): 후처리가 아직 없으면(post null) 늦게 생길 수 있어 계속 묻는다(final9 u7_8 과 같음 · Codex 12/06 19:31)
      const late = hold && !!hit && hit.j === null && (hit.p.status === 'SAVED' || hit.p.status === 'RECEIVED_ONLY');
      if (hit?.e || hit?.none) return;   // 멈춤 = 다시 묻지 않음(다시 처리 · 다시 열기로만)
      if (wait !== null) t = setTimeout(go, wait);
      else if (k === 'live' || k === 'processing' || late) t = setTimeout(go, 2000);
    };
    go();
    return () => { ac.abort(); clearTimeout(t); };
  }, [floor, ids, demo, off, again, hold]);
  return got;
}
/** 지금 스캔 중인 세션의 덧줄(걸은 시간 · 점 수) · 없으면 undefined */
export const liveLine = (p: MappingProgress) => [fin(p.elapsed_s) && clock(p.elapsed_s), fin(p.point_count) && `${points(p.point_count)} 점`].filter(Boolean).join(' · ') || undefined;
export const floorScanKind = (got: FloorScanGot): FloorScanKind => (got ? kindOf(got.p, got.j) : 'none');
export const SCAN_LIVE = '이 층을 스캔하는 중', SCAN_OPEN = '스캔 화면 열기';
export function FloorScan({ floor, user, robots, demo = false, scan, upload, open }: { floor: string; user: User; robots: Robot[]; demo?: boolean;
  scan: (() => void) | null; upload: (() => void) | null; open: (version: string) => void }) {
  const got = useFloorScan(floor, user, robots, demo);
  if (got === undefined) return <p className="lv-note" role="status" data-floor-scan="checking">스캔 기록을 확인하는 중</p>;
  const k: FloorScanKind = got ? kindOf(got.p, got.j) : 'none', p = got?.p, j = got?.j;
  const ttl = (t: string, sub?: string) => <><b style={{ fontSize: '18px' }}>{t}</b>{sub && <span className="mu2" style={{ fontSize: '13.5px', fontWeight: 600 }} data-floor-scan-why>{sub}</span>}</>;
  const box = (body: ReactNode) => <div className="g dk" style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)', width: k === 'none' ? 'auto' : 'min(560px, calc(100% - 48px))', padding: '26px 28px', borderRadius: '18px', display: 'flex', flexDirection: 'column', gap: '14px', ...(k === 'none' ? { alignItems: 'center' } : {}) }} data-floor-scan={k}>{body}</div>;
  const pri = (t: string, on: () => void, key: string) => <div className="btnp" role="button" tabIndex={0} style={{ height: '46px', padding: '0 20px', fontSize: '14px', alignSelf: k === 'none' ? 'center' : 'flex-start' }} data-floor-scan-act={key} onClick={on} onKeyDown={(e) => { if (e.key === 'Enter') on(); }}>{t}</div>;
  if (k === 'none') return box(<>{scan ? pri('스캔 시작', scan, 'scan') : null}
    {upload && <span role="button" tabIndex={0} className="u7-link" style={{ fontSize: '13px' }} data-floor-scan-act="upload" onClick={upload}>지도 파일 올리기</span>}</>);
  if (k === 'live') return box(<>{ttl(SCAN_LIVE, liveLine(p!))}{scan && pri(SCAN_OPEN, scan, 'open')}</>);
  if (k === 'done') { const id = j?.map_version_id ?? p!.map_version_id!; return box(<>{ttl('스캔한 지도가 완성되었습니다', postDiverged(j) ? POST_DIVERGED : POST_DONE)}{pri('지도 보기', () => open(id), 'view')}</>); }
  if (k === 'notstarted') return box(<>{ttl(NOT_STARTED, notStartedLine(p!).slice(NOT_STARTED.length + 3) || undefined)}{scan && pri('다시 스캔', scan, 'rescan')}</>);
  const why = k === 'failed' ? (j?.state === 'FAILED' ? postFail(j) : failText(p!)) : '';
  const step = (s: string) => { const r = j?.stages?.[s]; return r === 'DONE' ? 'done' : r === 'SKIPPED' ? 'skip' : r === 'FAILED' ? 'fail' : j?.state === 'RUNNING' && j.stage === s ? 'now' : 'wait'; };
  return box(<>
    {ttl(k === 'failed' ? '스캔한 지도를 만들지 못했습니다' : '스캔한 지도를 만드는 중', k === 'failed' ? why : j ? postLine(j) + (j.state === 'WAITING_UPLOAD' && fin(j.received_bytes) && j.received_bytes > 0 ? ` · ${mb(j.received_bytes)}` : '') : p!.status === 'SAVED' ? POST_WAIT : '저장하는 중')}
    <div className="row" style={{ gap: '8px', flexWrap: 'wrap' }} data-floor-scan-steps>{POST_STAGES.map((s) => { const x = step(s);
      return <span key={s} className={`tag${x === 'done' ? ' m' : x === 'now' ? ' d' : x === 'fail' ? ' r' : ''}`} data-stage={s} data-state={x}>{`${STAGE_NAME[s]}${x === 'skip' ? ' · 건너뜀' : ''}`}</span>; })}</div>
    {k === 'failed' && scan && pri('다시 스캔', scan, 'rescan')}</>);
}
function kindOf(p: MappingProgress, j: MappingPostJob | null | undefined): FloorScanKind {
  if (notStarted(p)) return 'notstarted';
  if (p.status === 'STARTING' || p.status === 'RUNNING') return 'live';
  if (p.status === 'UNKNOWN' && (p.error_code === 'LINK_LOST' || p.error_code === 'POINTLIO_RESTARTING')) return 'live';   // 로봇은 녹화를 이어 감
  if (p.status === 'FAILED' || p.status === 'UNKNOWN') return 'failed';
  if (p.status === 'SAVING' || p.status === 'FINALIZING') return 'processing';
  if (j?.state === 'FAILED') return postDiverged(j) && p.map_version_id ? 'done' : 'failed';   // 발산 = 실시간 지도로 끝남
  if (j?.state === 'DONE') return j.map_version_id || p.map_version_id ? 'done' : 'failed';
  if (j) return 'processing';
  if (p.status === 'RECEIVED_ONLY') return p.map_version_id ? 'done' : 'failed';
  // SAVED · post 없음(null): Point-LIO 길이면 아직(원본 기다림) · 옛 길이면 저장 끝
  if (p.source === 'point_lio' || p.pipeline === 'point_lio+glim') return 'processing';
  return p.map_version_id ? 'done' : 'failed';
}

/** 지도가 있는 층의 후처리 상태(Codex 12/06 18:57 VERIFY-GO2X-SCAN5 막음): PC 저장 뒤 지도 탭으로 바로 옮기면서 u7_8 의 처리 중 · 실패 안내 ·
 *  「다시 처리」 가 사라졌다. 저장한 층 지도 위 왼쪽 아래(이 화면에서 저장한 층만 · 스캔 화면이 닫힌 뒤)에 u7_8 과 같은 글 · 같은 단추(data-post-fail · data-post-retry)를 둔다. 끝남 · 없음이면 그리지 않음 */
export function FloorPost({ floor, user, robots, demo = false }: { floor: string; user: User; robots: Robot[]; demo?: boolean }) {
  const [n, setN] = useState(0), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const got = useFloorScan(floor, user, robots, demo, false, n, true);
  const k = got ? kindOf(got.p, got.j) : 'none', j = got?.j;
  const post = got && (got.p.status === 'SAVED' || got.p.status === 'RECEIVED_ONLY');
  if (got && got.j === undefined && !got.e) return null;   // 5xx · 끊김 다시 묻는 중 = 아직 모름 · 원본 대기로 보이지 않음(final9 mapmake 와 같음 · Codex 12/06 VERIFY-GO2X-SCAN8)
  if (!got || got.none || !post || (k !== 'processing' && k !== 'failed' && j !== null && !got.e)) return null;   // post 없음(null) = 후처리를 기다리는 중으로 보임
  const retry = async () => {
    if (busy) return; setBusy(true); setMsg('');
    try { await api.slamPostRetry(got.rid, got.p.session_id); setN((x) => x + 1); }
    catch (e) { setMsg((e as ApiFail).message); }
    finally { setBusy(false); }
  };
  return <div className="g dk" style={{ position: 'absolute', left: '24px', bottom: '24px', zIndex: 3, maxWidth: '460px', padding: '16px 18px', borderRadius: '14px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '10px' }} data-floor-post={k}>
    {(!got.e || j) && <span style={{ fontSize: '13.5px', fontWeight: 700 }}>새 지도 처리 중 · {j ? postLine(j) : POST_WAIT}</span>}
    {(j?.state === 'FAILED' || postUnpublished(j)) && <span role="alert" style={{ fontSize: '12.5px', color: '#ff4d4f', textAlign: 'right' }} data-post-fail>{postFail(j!)}</span>}
    {j?.state === 'FAILED' && <div className="btnp" style={{ height: '42px', padding: '0 18px', fontSize: '14px' }} role="button" tabIndex={0} aria-disabled={busy || undefined} data-post-retry onClick={retry}>다시 처리</div>}
    {!!got.e && <span role="alert" style={{ fontSize: '12.5px', color: '#ff4d4f' }} data-post-stop>{got.e}</span>}
    {!!msg && <span role="alert" style={{ fontSize: '12.5px', color: '#ff4d4f' }} data-post-msg>{msg}</span>}
  </div>;
}

/** 스캔 머리줄: 제목이 한 줄에 다 안 들어가면 칩부터 줄인다(0 → 1 보조 글 숨김 → 2 아이콘 + 값). 렌더마다 · 창 크기 · 단추 묶음 폭이 바뀔 때 다시 잰다.
 *  data-fit 은 DOM 에 바로 써서(React 상태 아님) 한 번의 레이아웃 안에서 끝남 · 깜박임 없음 */
export function useFitHead() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const head = ref.current, ttl = head?.querySelector<HTMLElement>('[data-scan-title]');
    if (!head || !ttl) return;
    const fit = () => { for (const lv of ['0', '1', '2']) { head.dataset.fit = lv; if (ttl.scrollWidth <= ttl.clientWidth + 1) return; } };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit); ro.observe(head); const acts = head.querySelector('[data-scan-acts]'); if (acts) ro.observe(acts); return () => ro.disconnect();
  });
  return ref;
}

// 관제 탭 = 시안 u5_1 타일 · u5_2 고름 · u5_3 지도 보기 · u5_4 뒤집기 · u5_5 경보 · u5_6 운영자. 여섯 장의 body 를 JSX 로 옮기고(태그 · 클래스 · 순서 · 글 그대로)
// 고정 글 자리만 서버 값으로 바꿨다. 서버에 없는 값은 칸을 두고 그 글만 비운다. 명령은 기존 모듈(STOP = App 의 정지 처리, 고름 = controlPick)만 부른다.
import { SCAN_BADGE, scanBusy } from '../scanbusy';
import { driveFeedText, useDriveFeed } from '../drivemedia';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Event, Location, MapSimObject, MapSite, MapVersion, RobotAvailability, RobotSummary, ScreenState, SiteTree } from '../../../contracts/ts';
import { api, onAuthEnd, type ApiFail } from '../api';
import { RUN } from '../screens';
import { realDash } from '../fleetorder';
import { useSeats, useWallFlip, type Lines } from './wallflip';
import { refusedText, stopLine } from '../serverdrive';
import { latchLine } from '../stopcopy';
/** 타일 정지 한 줄(W181): 로봇 정지 확인(잠금 · 멈춤)이면 로봇 탭 섬과 같은 함수 · 같은 서버 값(거절 까닭 · 자세)으로 사람 말 한 줄. 옛 「로봇 정지 확인 · 잠금·출력 0·수평 속도 0」 은 개발자 말이고,
 *  같은 때 로봇 탭은 「풀리지 않음」 이라 반대 말로 읽혔음. 그 밖(보내는 중 · 접수 · 실패 · 관문)은 stopLine 그대로 */
export const tileStop = (l: Parameters<typeof stopLine>[0]) => {
  const x = stopLine(l), s = l.state;
  return x && x.tone === 'ok' ? { ...x, text: latchLine({ why: refusedText(s?.unlock_refused), lying: s?.posture?.state === 'LYING' }) } : x;
};
import { ownerName, robotStatus, runOn, returningOf, type Robot, batPct } from '../fake';
import { GAITS } from '../gait';
import { pickInfo } from '../go2status';
import { JOINTS, REPORT_STALE_MS, go2Pose, jointName as legName } from '../go2model';
import { tweenQuat } from '../screens/u4/go2view';
import { stageOn, vh } from '../stage';
import { fleetKind, fleetOrder, robotKind, stageOf, type Urgent } from '../fleetorder';
import { rt, useRt } from '../rt';
import type { Ctx } from '../screens';
import { actOf, controlPick, pickPress, flagNote, isLost, lastly, needs, useControlPick } from '../screens/control';
import { floorName, floorsOf, toPixel, useTree } from '../screens/mapbase';
import { factoryFrame, tileModel } from '../screens/u4/simcam';
import { EmptyPane } from './u11';
import { sitePose, toMapPx } from './site';
import { useSiteTop } from './site-top';
import { useTheme } from '../theme';
import { FRONT_DIST, REAR_DIST, REAR_LABEL, heatName, tiles as tileGl, type TileLook, type TileModel, type TilePad } from './tileview';
import { SiteView, mapDots, routeLines, useRunRoutes, type RouteLine } from './u5map';
import type { Route } from '../screens/u4/route';
import { SHIFTS, SHIFT_HEAD, dutyFirst, foldPeekParts, foldShift, railGroup, shiftBuckets, type Shift } from '../screens/u4/railgroup';
import { DemoIncidents, incidentLink, incidentText } from '../demoIncidents';
import './u5.css';

// 시안 아이콘(lucide 선) 그대로
/** hide = 자리만 두고 보이지 않음(글이 없는 줄 · 칸의 높이를 지킴) */
const I = (w: number, d: ReactNode, color?: string, hide = false) => <svg className="ic" viewBox="0 0 24 24" aria-hidden={hide || undefined} style={{ width: `${w}px`, height: `${w}px`, ...(color ? { color } : {}), ...(hide ? { visibility: 'hidden' as const } : {}) }}>{d}</svg>;
export const IC = {
  tiles: <><rect width="7" height="7" x="3" y="3" rx="1" /><rect width="7" height="7" x="14" y="3" rx="1" /><rect width="7" height="7" x="14" y="14" rx="1" /><rect width="7" height="7" x="3" y="14" rx="1" /></>,
  dense: <path d="M3 3h4v4H3z M10 3h4v4h-4z M17 3h4v4h-4z M3 10h4v4H3z M10 10h4v4h-4z M17 10h4v4h-4z M3 17h4v4H3z M10 17h4v4h-4z M17 17h4v4h-4z" />,
  up: <path d="m6 15 6-6 6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  map: <><path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" /><path d="M15 5.764v15" /><path d="M9 3.236v15" /></>,
  flag: <path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528" />,
  bolt: <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />,
  wrench: <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z" />,
  wifi: <><path d="M12 20h.01" /><path d="M2 8.82a15 15 0 0 1 20 0" /><path d="M5 12.859a10 10 0 0 1 14 0" /><path d="M8.5 16.429a5 5 0 0 1 7 0" /></>,
  box: <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>,
  warn: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>,
  flip: <><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" /></>,
  cam: <><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" /><rect x="2" y="6" width="14" height="12" rx="2" /></>,
  mode: <path d="m8 3 4 8 5-5 5 15H2L8 3z" />,
  pin: <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" /><circle cx="12" cy="10" r="3" /></>,
  bat: <><path d="M10 14v-4" /><path d="M22 14v-4" /><path d="M6 14v-4" /><rect x="2" y="6" width="16" height="12" rx="2" /></>,
  temp: <path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />,
  user: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
  home: <><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" /><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></>,
  dog: <><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4" /></>,
  undo: <><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></>,   // 되돌리기(앱의 다른 화면과 같은 꼴)
  stop: <><path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></>,
};
export const ic = I;

// ── 서버 값 → 시안 글 ─────────────────────────────────────────
const SIDE: Record<string, string> = { FL: '왼쪽 앞다리', FR: '오른쪽 앞다리', RL: '왼쪽 뒷다리', RR: '오른쪽 뒷다리' };
const PART: Record<string, string> = { hip: '고관절', thigh: '허벅지', calf: '무릎' };
/** 관절 이름(JOINTS 순서 · FL_calf_joint) → «왼쪽 앞다리 무릎» */
export const jointName = (j: string) => { const [s, p] = j.split('_'); return `${SIDE[s] ?? s} ${PART[p] ?? p}`; };
export type Level = 'crit' | 'bad' | 'warn' | null;
/** 관절 온도 단계 한 곳(팀장 11/30 12:54 · 실기 Go2 X 가 79 °C 에서 과열 보호로 엎드림): 60 주의(노랑) · 70 위험(빨강). 옛 문턱 50 주의 · 60 경고 · 70 위험 */
export const TEMP_WARN = 60, TEMP_CRIT = 70;
export const tempLevel = (t: number | null): Level => (t == null ? null : t >= TEMP_CRIT ? 'crit' : t >= TEMP_WARN ? 'warn' : null);
/** 과열 보호 동작 들어감 판정 한 곳. 서버 계약에 과열 보호 신호가 없음(robot_info error_code = SportModeState 원 값 · fallen = IMU 기울기 추정 · posture = 자세만).
 *  가정: 위험(70 °C 이상) + 엎드림(posture LYING). 서버 신호가 생기면 이 함수만 바꾼다 */
export const heatGuard = (t: number | null, lying: boolean) => t != null && t >= TEMP_CRIT && lying;
export type HeatStage = 'warn' | 'crit' | 'guard' | 'rest';
/** 관절 온도 단계(주의 · 위험 · 보호 동작). 로봇 탭 칩 · 3D 꼬리표 · 말풍선 · 전체 조종 카드 · 관제 타일 · 최근 경고 · 폰 띠가 이 하나를 씀 */
/** rest: 고정 시뮬이 80 °C 보호 전에 스스로 식히려 엎드린 쉼 (robot_info.sim_heat_rest · 72 °C 쉼 · 60 °C 아래 다시 걸음). 과열 보호가 아니고 임무도 이어 감 */
export const heatStage = (t: number | null, lying = false, rest = false): HeatStage | null => (rest && t != null ? 'rest' : heatGuard(t, lying) ? 'guard' : tempLevel(t) === 'crit' ? 'crit' : tempLevel(t) === 'warn' ? 'warn' : null);
export const HEAT_WORD: Record<HeatStage, string> = { warn: '주의', crit: '위험', guard: '과열로 멈춤', rest: '식히는 중' };
/** 단계마다 할 일 한 줄(팀장 12:54 글 그대로 · 짧게). 주의 글: 팀장 12/06 15:52 「80 도 정도면 주저앉아」(시뮬 몸도 80 °C 에서 엎드림, simagent/vitals.mjs HEAT_GUARD) */
export const HEAT_SAY: Record<HeatStage, string> = { warn: '80 °C 가까이 되면 스스로 주저앉습니다', crit: '곧 보호 동작으로 주저앉습니다 · 앉혀서 식히세요', guard: '과열로 멈춤 · 50 도 아래까지 세우지 마세요', rest: '임무 중 · 잠깐 식히는 중 · 60 °C 아래에서 다시 걷습니다' };
/** 빨강(위험 · 보호 동작) · 노랑(주의) */
/** 관제 칸 머리표처럼 좁은 자리의 짧은 글(긴 글은 HEAT_SAY.rest · title) */
export const REST_SHORT = '식히는 중 · 60 °C 아래에서 다시 걸음';
export const heatRed = (h: HeatStage | null) => h === 'crit' || h === 'guard';
/** 로봇의 엎드림 보고(state.posture LYING) · heatStage 의 lying 값 */
export const lyingNow = (x: Robot) => stateOf(x)?.posture?.state === 'LYING';
/** 연결 중인 고정 시뮬이 스스로 식히는 쉼 중인가 (robot_info.sim_heat_rest) · heatStage 의 rest 값 */
export const restNow = (x: Robot) => !!(x.online && !x.unknown && x.robotInfo?.sim_heat_rest === true);
const LEVEL_TEXT: Record<Exclude<Level, null>, string> = { crit: '위험', bad: '경고', warn: '주의' };
/** 연결 중인 실기의 관절 온도 최고값과 그 관절(robot_info.temperature.joints · JOINTS 순서). 없으면 null */
export function hotJoint(x: Robot): { t: number; j: string } | null {
  const q = x.online && !x.unknown ? x.robotInfo?.temperature?.joints : null;
  if (!q || q.length !== 12) return null;
  let best: { t: number; j: string } | null = null;
  q.forEach((c, i) => { if (c != null && Number.isFinite(c) && (!best || c > best.t)) best = { t: c, j: JOINTS[i] }; });
  return best;
}
export type Hot = { t: number; j: string };
/** 문턱(주의 60 °C)을 넘은 관절 모두 · 높은 순(팀장 11/30 12:58 48.png: 뒤 두 고관절이 다 빨간데 이름표 · 칩은 하나만이었음). q = JOINTS 순서 12 개 */
export const hotOver = (q: readonly (number | null | undefined)[] | null | undefined): Hot[] =>
  q && q.length === 12 ? q.flatMap((c, i) => (c != null && Number.isFinite(c) && tempLevel(c) ? [{ t: c, j: JOINTS[i] }] : [])).sort((a, b) => b.t - a.t) : [];
/** 연결 중인 로봇의 넘은 관절 모두(hotJoint 와 같은 값 출처 robot_info.temperature.joints) */
export const hotJoints = (x: Robot): Hot[] => hotOver(x.online && !x.unknown ? x.robotInfo?.temperature?.joints : null);
const COUNT = ['', '한', '두', '세', '네'];
/** 넘은 관절 묶음 한 줄(칩 · 경고 카드 · 관제 타일 · 최근 경고 · 전체 조종 카드 같은 글): 한 곳 「뒤 오른 고관절 79 °C」 ·
 *  같은 부위 「뒤 고관절 두 곳 79 · 78 °C」 · 다른 부위 「관절 세 곳 · 가장 높음 79 °C」. name = 이름 몫 · vals = 온도 몫(칩은 둘을 나눠 씀) */
export function heatGroup(list: readonly Hot[]): { name: string; vals: string; line: string } | null {
  if (!list.length) return null;
  const deg = (t: number) => Math.round(t), n = list.length, cnt = `${COUNT[n] ?? n} 곳`;
  if (n === 1) { const name = legName(list[0].j), vals = `${deg(list[0].t)} °C`; return { name, vals, line: `${name} ${vals}` }; }
  const parts = new Set(list.map((h) => h.j.split('_')[1])), fb = new Set(list.map((h) => h.j[0])), lr = new Set(list.map((h) => h.j[1]));
  if (parts.size === 1) {
    const part = legName(list[0].j).split(' ').pop()!, side = fb.size === 1 ? (list[0].j[0] === 'F' ? '앞' : '뒤') : lr.size === 1 ? (list[0].j[1] === 'R' ? '오른' : '왼') : '';
    const name = `${side ? `${side} ` : ''}${part} ${cnt}`, vals = `${list.map((h) => deg(h.t)).join(' · ')} °C`;
    return { name, vals, line: `${name} ${vals}` };
  }
  const name = `관절 ${cnt}`, vals = `가장 높음 ${deg(list[0].t)} °C`;
  return { name, vals, line: `${name} · ${vals}` };
}
const hm = (iso?: string | null) => { if (!iso) return null; const m = /(\d\d:\d\d)/.exec(iso.includes('T') ? new Date(iso).toTimeString() : iso); return m?.[1] ?? null; };
const missionOf = (m?: string) => { const g = m ? /^(.*) (\d+)\/(\d+)$/.exec(m) : null; return g ? { name: g[1], done: +g[2], total: +g[3] } : m ? { name: m, done: 0, total: 0 } : null; };
const GAIT_NAME = Object.fromEntries(GAITS.map((g) => [g.g, g.name])) as Record<string, string>;
const stateOf = (x: Robot): ScreenState | null => (x.unknown === 'summary' ? null : rt.get(x.id).state);
/** 지금 시각의 가용 한 줄: 데모(RobotAvailability.demo) · 구역 이름(location_label) · 충전(state CHARGING 만)
 *  · 하는 일(job): 점검 = state MAINTENANCE, 배터리 교체 = 지금 걸친 일정 칸 kind BATTERY_SWAP. 글은 서버 busy_label 그대로(없으면 «점검 중» · «배터리 교체») */
export type Job = { kind: 'maint' | 'swap'; text: string; /** 그 칸 끝(서버 busy_until · ISO) · 없으면 없음 */ until?: string | null };
/** 값 없음 = 줄표 하나(규칙 C3 · 로봇 탭 robotu4 EMPTY · metrics NONE 과 같은 '–' · em dash 아님 · W139) */
export const NONE_VAL = '–', NO_PLACE = '위치 없음';
export type Avail = { demo: boolean; label: string | null; charging: boolean; job: Job | null };
/** 진행 중 실행이 가용보다 먼저(팀장 12/04 18:43 K-15 · 서버 schedule.active_slot 과 같은 규칙): 임무 중이면 충전 · 점검 · 교체를 지운 가용. 관제 타일 · 로봇 탭 패드 · 목록 배터리가 이 하나 */
export const availOnRun = (av: Avail | undefined, running: boolean): Avail | undefined => (av && running ? { ...av, charging: false, job: null } : av);
const two = (v: number) => String(v).padStart(2, '0');
/** 10 초마다 GET /robots/availability(지금 ~ 1 분 뒤) + GET /schedule(오늘). 받지 못하면 null(충전 수는 빈 칸 · 위치는 층 이름 또는 좌표).
 *  한 화면에 여러 칸이 이 훅을 써도(로봇 탭 목록 + 고른 로봇 칸) 받기는 한 벌만 돈다 (감사 23:14 36 줄 · 같은 두 GET 을 10 초마다 겹쳐 보내 서버 DB 자리를 두 배로 잡던 것) */
type AvailSub = (v: Map<string, Avail> | null) => void;
const availHub: { subs: Set<AvailSub>; last: Map<string, Avail> | null; timer: ReturnType<typeof setInterval> | undefined; cancel?: AbortSignal } = { subs: new Set(), last: null, timer: undefined };
const availPut = (v: Map<string, Avail> | null) => { availHub.last = v; availHub.subs.forEach((f) => f(v)); };
const availLoad = () => {
  const now = new Date(), d = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  Promise.all([api.availability(now.toISOString(), new Date(now.getTime() + 60_000).toISOString(), availHub.cancel),
    api.schedule(d, Intl.DateTimeFormat().resolvedOptions().timeZone, availHub.cancel).catch(() => null)]).then(([a, day]) => {
    if (!availHub.subs.size) return;
    const kind = new Map((day?.slots ?? []).map((s) => [s.id, s.kind]));
    availPut(new Map(a.items.map((r: RobotAvailability) => [r.robot_id, {
      demo: r.demo, label: r.location_label, charging: r.state === 'CHARGING',
      job: (r.state as string) === 'MAINTENANCE' ? { kind: 'maint', text: r.busy_label || '점검 중', until: r.busy_until }
        : r.busy_slot_id && kind.get(r.busy_slot_id) === 'BATTERY_SWAP' ? { kind: 'swap', text: r.busy_label || '배터리 교체' } : null } as Avail])));
  }, () => { if (availHub.subs.size) availPut(null); });
};
export function useAvail(cancel?: AbortSignal) {
  const [got, setGot] = useState<Map<string, Avail> | null>(() => availHub.last);
  useEffect(() => {
    availHub.subs.add(setGot);
    if (availHub.subs.size === 1) { availHub.cancel = cancel; availLoad(); availHub.timer = setInterval(availLoad, 10_000); }
    else setGot(availHub.last);
    return () => { availHub.subs.delete(setGot); if (!availHub.subs.size) { clearInterval(availHub.timer); availHub.timer = undefined; availHub.last = null; } };
  }, []);
  return got;
}

/** 시안 «대기 중 · 임무 중» 상태 글(그 밖은 기존 상태 글 robotStatus) */
const idleNow = (x: Robot) => x.online && !x.unknown && x.status === 'IDLE';
const stText = (x: Robot) => (idleNow(x) ? '대기 중' : robotStatus(x).text);

/** 걷는 다리를 틀 실제 속도 문턱(m/s · WS state 최상위 speed). 0.05 = rt 가 state 를 0.1 m/s 자리까지만 견주므로(rt.ts speed toFixed(1)) 그 반,
 *  가장 느린 시뮬 이동(sim_min_vx 기본 0.2)보다 한참 아래. 조종권을 쥔 채 0 축 명령(속도 0)이면 선 자세(팀장 20:51) */
export const WALK_MIN_SPEED = 0.05;
/** 다리를 걷게 그릴지: 서버 속도가 문턱 이상일 때만(없으면 서 있음). 끊김 · 상태 모름 · 엎드림 · 일시정지는 걷지 않음 */
export const walking = (act: string, paused: string | null, speed: number | null | undefined) => (act === 'walk' || act === 'stand') && !paused && typeof speed === 'number' && speed >= WALK_MIN_SPEED;
/** 서버 관절 12 개(로봇 탭 · 옛 관제 3D 와 같은 go2Pose 판정: ONLINE · 받은 지 1 초 안 · age_s ≤ 1). 없으면 null */
export const jointsNow = (id: string) => { const l = rt.get(id); return go2Pose(l.state, rt.now() - l.stateAt <= REPORT_STALE_MS)?.q ?? null; };
/** 몸 자세 wxyz(같은 go2Pose 판정 · 관절과 같은 보고). 큰 보기 · 관제 타일이 앉기 · 인사 기울기를 그림(12/01 00:09). 없으면 null */
export const tiltNow = (id: string) => { const l = rt.get(id); return go2Pose(l.state, rt.now() - l.stateAt <= REPORT_STALE_MS)?.wxyz ?? null; };
/** 관절 보간(서버 최대 10 Hz · 약 0.1 s 떨림): 새 값이 «도착한 화면 시각»을 기준으로 마지막 두 값 사이를 선형으로 잇는다.
 *  지금 그리는 자세에서 새 값까지를 도착 간격(떨림을 줄이려 지수 평균 · 50~300 ms)에 걸쳐 옮기고, 다음 값이 안 오면 마지막 값에 멈춘다(앞질러 짐작하지 않음).
 *  값이 없어지면(1 초 넘게 묵음 · 끊김) null = 기존 규칙대로 걷기 기록 */
export function jointLerp() {
  let from: number[] | null = null, to: number[] | null = null, at = 0, gap = 100;
  const blend = (t: number) => { if (!from || !to) return to; const k = Math.min(1, Math.max(0, (t - at) / gap)); return to.map((v, i) => from![i] + (v - from![i]) * k); };
  return (q: number[] | null, t: number): number[] | null => {
    if (!q) { from = to = null; return null; }
    if (!to) { from = to = q; at = t; return q; }
    if (q !== to && q.some((v, i) => v !== to![i])) {   // 새 값이 왔다(같은 관절값이 다시 온 state 는 새 값이 아님)
      const was = blend(t)!, d = t - at;
      if (d > 0) gap = Math.min(300, Math.max(50, gap * 0.7 + d * 0.3));
      from = was; to = q; at = t;
    }
    return blend(t);
  };
}
/** 관절 · 기울기가 빠졌을 때(12/03 팀장 04:35 · 04:58 「앉아 있던 로봇이 갑자기 일어섰다 다시 앉는다」): 서버 state 가 묵으면(부하에서 5 s 넘게도)
 *  jointsNow 가 null 이 되어 걷기 기록 · 선 자세로 바뀌었다. 이제 한 번 받은 자세는 시간과 상관없이 마지막 값을 그대로 둔다(기본 자세로 되돌리지 않음).
 *  오래 끊긴 것은 섬의 상태 표시(신호 약함)로만 알린다 */
const LEVEL = [1, 0, 0, 0];
/** 관절 12 · 몸 기울기(wxyz)를 같은 시계로 잇고, 빠지면 마지막 값 유지. now = 그릴 값(보간 중), last = 마지막으로 받은 값. 실기 · 데모 · 시뮬 같은 규칙 */
export function poseTrack() {
  const lerp = jointLerp(), tw = tweenQuat(300);
  let last: { q: number[]; tilt: number[] } | null = null;
  const feed = (q: number[] | null, tilt: number[] | null) => { if (q) last = { q, tilt: tilt ?? LEVEL }; };
  return {
    now(q: number[] | null, tilt: number[] | null, t: number): { q: number[] | null; tilt: number[] | null } {
      feed(q, tilt);
      return last ? { q: lerp(last.q, t), tilt: tw(last.tilt, t) } : { q: null, tilt: null };
    },
    last(q: number[] | null, tilt: number[] | null) { feed(q, tilt); return last; },
  };
}
const TRACKS = new Map<string, ReturnType<typeof poseTrack>>();
const trackOf = (id: string) => { let f = TRACKS.get(id); if (!f) { f = poseTrack(); TRACKS.set(id, f); } return f; };
/** 로봇마다 하나(관제 타일 · 로봇 탭 큰 보기가 같은 값을 그림 · 틀마다 부름) */
export const poseNow = (id: string) => trackOf(id).now(jointsNow(id), tiltNow(id), rt.now());
/** 같은 추적기의 마지막 받은 자세(라이다 뷰 · 미니 라이다 · 로봇 탭 가운데 3D: 그릴 때마다 읽지 않고 화면이 바뀔 때 읽는 곳). 받은 적 없으면 null */
/** 마지막 유효 관절 표본 시각(화면 시계) · 로봇마다 */
const SAMPLE_AT = new Map<string, number>();
/** at = 붙든 자세의 실제 표본 시각. 지금 온 보고의 관절이 무효(NaN · 빈 배열 · 이름 틀림 · age 초과)면 −Infinity — 라이다 칸 격자가 다시 그려도 붙든 자세를 쓰지 않게(Codex 19:54 막음). 모형 자세는 그대로 마지막 값 */
export const poseLast = (id: string): { q: number[]; wxyz: number[]; at: number } | null => {
  const r = rt.get(id), fresh = rt.now() - r.stateAt <= REPORT_STALE_MS, p = go2Pose(r.state, fresh, r.stateAt);
  if (p) SAMPLE_AT.set(id, p.at!);
  const l = trackOf(id).last(p?.q ?? null, p?.wxyz ?? null);
  if (!l) return null;
  const bad = !p && fresh && r.state?.connection === 'ONLINE' && !!r.state?.robot_info?.joints;
  return { q: l.q, wxyz: l.tilt, at: bad ? -Infinity : SAMPLE_AT.get(id) ?? -Infinity };
};
/** 시험 사이 비움 */
export const resetPoseTracks = () => { TRACKS.clear(); SAMPLE_AT.clear(); };
/** 관절이 없을 때 엎드림으로 그릴지: 자세 보고(posture) 가 먼저 · 보고가 없을 때만 상태(잠금 · 오류) · 충전 중은 엎드림.
 *  순서 = 관절 > 자세 보고 > 상태 > 선 자세(팀장 20:55 «Go2 X 가 일어섰는데 앉아 있게 그려진다») */
export const lying = (f: Pick<TileFacts, 'x' | 'act' | 'charging'>) => {
  const p = stateOf(f.x)?.posture?.state;
  return f.charging || (p === 'LYING' ? true : p === 'STANDING' || p === 'TRANSITIONING' || p === 'SITTING' ? false : f.act === 'lie');
};
/** 정지 잠금 까닭 = 서버 latch_reason(화면 소켓 state 가 칸을 주면 그 값, 아니면 로봇 목록 값) 하나만. 없거나 모르는 값이면 «까닭 미상»(다른 값으로 짐작하지 않음 · 팀장 21:37) */
export const LATCH_WHY: Record<string, string> = { BOOT: '기동 잠금', USER_STOP: '사람 정지', FALL: '넘어짐', LINK_LOST: '연결 끊김', DEVICE_FAULT: '장치 고장', POLICY: '권한 확인 늦음', LEASE_END: '조종권 끝남', OTHER: '기타' };
export const lockWhy = (x: Robot, s: ReturnType<typeof stateOf>) => {
  const st = s as { latch_reason?: string | null } | null | undefined, v = st && 'latch_reason' in st ? st.latch_reason : x.latchReason;
  return (v && LATCH_WHY[v]) || '까닭 미상';
};
/** 타일 한 장의 글 · 칸(서버 값만 · 없으면 그 글을 비움) */
export type TileFacts = {
  x: Robot; demo: boolean; charging: boolean; job: Job | null; level: Level; flag: string | null; why: string; alert: boolean; sim: boolean; lostAt: string | null; lostNow: boolean;
  act: ReturnType<typeof actOf>; walk: boolean; paused: string | null;
  /** 머리표 · 최근 경고 제목이 관절 온도에서 왔음(아니면 잠금 · 상태 · 주의 코드) */ byTemp: boolean;
  /** 스스로 식히는 쉼의 긴 안내(HEAT_SAY.rest): 칸 머리표 · 최근 경고에 짧은 글, 마우스를 올리면 이 글(VERIFY-AME2-C2 막음 2) */ say?: string | null;
  /** 조종 중 = 서버 목록 lease.driving === true(사람 조종권 · 입력 2 초 안). 값이 없으면 false */ driving: boolean;
  /** 그 로봇에 진행 중인 임무(state.run · 끝남 · 실패 · 취소 아님)가 있음 = 임무 중 보기(뒤 2.0 m + 현장 · 0db6092c). 팀장 21:16 */ onRun: boolean;
  /** 정지 한 줄(serverdrive stopLine 과 같은 판정 · 미전달 · 현장 관문 포함). 정지를 보낸 적 없으면 null */ stop: { tone: string; text: string } | null;
  mode: string; mission: { name: string; done: number; total: number } | null; place: string;
  /** 복귀 중(서버 current_run.returning) · 배지 «복귀 중» · 임무 진척 없음 */ returning: boolean;
  incident?: Event;
  bat: [string, string, '' | ' w' | ' r']; temp: [string, string, '' | ' w' | ' r']; link: [string, string, '' | ' w']; who: [string, string]; hot: { t: number; j: string } | null; /** 문턱 넘은 관절 모두(높은 순 · 묶음 글 heatGroup) */ hots: Hot[];
};
export function facts(x: Robot, me: string, places: Map<string, string>, av?: Avail, incident?: Event): TileFacts {
  // 데모 로봇(가용 demo = true)은 시뮬이어도 실기 타일과 똑같이(2.0 m 뒤 모형 · 배터리 · 온도 · 연결 · 걸음 · 담당), 차이는 «데모» 칩 하나. 시뮬 꼴은 사용자 시뮬만
  const s = stateOf(x), h = hotJoint(x), hs = heatStage(h?.t ?? null, lyingNow(x), restNow(x)), lvTemp: Level = hs === 'guard' ? 'crit' : hs === 'rest' ? 'warn' : hs, gone = isLost(x), demo = robotKind(x, av?.demo) === 'demo' || isFake(x.id), sim = !!x.sim && !demo, st = robotStatus(x);   // 가짜 로봇 = 데모 꼴(조정 03:00)
  // 테두리 · 머리표: 관절 온도 단계, 아니면 연결 중인 로봇의 기존 경고(잠금 · 오류 = 빨강, 배터리 낮음 · 일시정지 · 남은 주의 코드 = 주황). 끊김은 칸 위 «다시 연결 중»(시안 K-07)
  // 팀장 21:26: 정지 잠금이면 머리표 = 잠금(+ 서버가 준 까닭). 관절 온도는 위험(70 °C ~)일 때만 잠금보다 앞서고, 그 아래 온도는 온도 칩에만 단계 색
  const latched = !gone && x.online && x.status === 'STOP_LATCHED';
  // 관제 요약의 online은 false로 내려오므로, 끊김이 없는 요약의 0%도 경고로 표시한다.
  const criticalBat = !gone && !listOffline(x) && (x.attention?.includes('BATTERY_CRITICAL')
    || st.text === '배터리 매우 낮음' || (x.battery === 0 && (x.online || x.unknown === 'summary')));
  const lk: Level = gone ? null : criticalBat ? 'bad' : !needs(x) ? null : st.tone === 'bad' ? 'bad' : 'warn';
  const level: Level = lvTemp === 'crit' ? 'crit' : lk === 'bad' || incident?.severity === 'ERROR' ? 'bad'
    : lvTemp ?? lk ?? (incident ? 'warn' : null);
  const byTemp = !!lvTemp && !!h && (lvTemp === 'crit' || (!latched && !criticalBat)), lw = latched ? lockWhy(x, s) : '';
  const hots = hotJoints(x), why = byTemp ? heatGroup(hots)?.line ?? '' : latched ? (lw ? `${st.text} · ${lw}` : st.text)
    : criticalBat && !(x.online && x.status === 'ERROR') ? '배터리 매우 낮음' : flagNote(x) || st.text;
  const run = s?.run ?? null, pr = s ? run : x.run ?? null, paused = pr?.status === 'PAUSED' ? (('wait_reason' in pr ? pr.wait_reason : null) === 'LINK_LOST' ? '일시정지 · 연결 끊김' : '일시정지') : null;
  // 진행 막대: 목록 current_run(x.mission), 없으면 화면 state.run 이 아직 도는 임무일 때만(01:02 K-07: 끝난 run 이 state 에 남아 «할 일 34/36» 이 남던 것)
  const returning = returningOf(x, s);   // 복귀 중: 진행 막대 없음(넘긴 지점은 완료가 아님 · 조정 12/04 04:30)
  const m = returning ? null : missionOf(x.mission) ?? (run && runOn(x, s) && run.progress.total ? { name: '', done: run.progress.done, total: run.progress.total } : null);
  const loc = s?.location ?? (x.unknown === 'summary' ? null : x.location ?? null);
  const fl = loc?.floor_id ? places.get(loc.floor_id) : undefined;
  // mai 12:46: floor_id 없는 위치(Point-LIO 켠 자리 원점)는 좌표 대신 「지도 위치 맞추기 전」 (옛: `위치 x, y m`)
  const at = av?.label ?? (loc ? fl ?? (loc.x != null && loc.y != null ? (loc.floor_id ? `위치 ${loc.x.toFixed(1)}, ${loc.y.toFixed(1)} m` : NOT_ALIGNED) : null) : null);
  // 충전 = 가용 CHARGING 이면서 지금 붙어 있는 로봇만. 연결 전 · 끊김 로봇에 「연결 전」 배지와 「충전 중」 글 · 엎드린 모형이 함께 뜨던 것(FIX-LIST 다듬기 8 · C27 · C35 · C44 · 배지와 한 규칙)
  const unlinked = gone || x.unknown === 'link' || (!x.unknown && !x.online) || listOffline(x);
  // 진행 중 실행이 가용(점검 · 충전 · 배터리 교체)보다 먼저(팀장 12/04 18:43 K-15 · 서버 schedule.active_slot 과 같은 규칙): 임무 중이면 충전 · 하는 일 없음
  const runNow = runOn(x, s), avn = availOnRun(av, runNow), job = avn?.job ?? null;
  const place = at ? `${at}${gone ? ' (마지막 위치)' : ''}` : '', charging = !!avn?.charging && !unlinked;
  const lat = s?.latency_ms, act = actOf(x, false);
  // 임무 중 = state.run, state 를 받지 않는 로봇(요약만)은 목록 current_run
  const rs = s ? run : x.run ?? null, onRun = runNow;
  // 걷기: speed 가 오면 speed(0 = 서 있음). 요약만 받는 로봇은 speed 칸 자체가 없어 임무 중 + RUNNING(일시정지 · 잠금 · 끊김 아님)이면 걷기(D1 · 조정 21:27)
  const noSpeed = s ? s.speed === undefined : x.unknown === 'summary';   // 첫 state 전(wait)은 모름 = 걷지 않음
  // 요약 로봇은 rt 가 online 을 false 로 덮어 끊김을 모름 → 서버 목록 attention OFFLINE 으로 끊김을 봄
  const walk = noSpeed ? onRun && x.status === 'RUNNING' && rs?.status !== 'PAUSED' && !gone && !listOffline(x) : walking(act, paused, s?.speed);
  const holder = x.holder ?? rt.get(x.id).holder;
  // 사람 칸(팀장 02:21 · 조정 02:38): RUN = «임무», USER + driving = «조종»(배지 «조종 중» 과 같은 판정), USER 이고 driving 아님 = «조종권»
  // 조종 중 = 서버 lease.driving(입력 2 초 안 · 팀장 01:4x). 내 조종권도 같은 기준(조종권만 쥐고 입력 없으면 「조종권」 · 머리줄 칩도 같은 값 · Codex UI3 2)
  const driving = holder?.type === 'USER' && x.holder?.driving === true;
  const who: [string, string] = holder ? [holder.id === me ? '나' : holder.name, holder.type === 'RUN' ? '임무' : driving ? '조종' : '조종권'] : [x.owner ? (x.owner === me ? '나' : ownerName(x)) : NONE_VAL, '담당자'];
  // 남은 시간 = 서버 battery.minutes_left(정수 0 ~ 1440 · 실기 모형 없으면 null). 계약 타입이 base 에 오기 전이라 선택 칸으로 읽음. null 이면 % 만(지어내지 않음)
  const ml = (s?.battery as { minutes_left?: number | null } | null | undefined)?.minutes_left, left = typeof ml === 'number' && Number.isInteger(ml) && ml >= 0 && ml <= 1440 ? ml : null;
  // W191: 머리표가 이미 배터리를 말하면(잠기지 않은 BATTERY_LOW 등) 아래 배터리 칸은 덧말 · 색 없이(같은 말 두 번 금지 · GATE-98fc30db-INDEP 1). 잠금 · 온도가 머리표를 차지하면 칸에 한 번
  const batHead = !incident && level != null && why.includes('배터리');
  const batTone = batHead ? null : criticalBat || x.attention?.includes('BATTERY_CRITICAL') ? 'r' : x.attention?.includes('BATTERY_LOW') ? 'w' : null;
  const bat = x.battery != null ? `${batPct(x.battery)} %` : null, tv = h ? lastly(x, `${Math.round(h.t)} °C`, x.seenAt) : null;
  return {
    stop: x.unknown === 'summary' ? null : tileStop(rt.get(x.id)),
    x, byTemp, demo, charging, job, level, why, alert: criticalBat || needs(x) || !!lvTemp || !!incident,
    flag: incident ? incidentText(incident) : byTemp && hs === 'rest' ? REST_SHORT : byTemp && hs ? `${HEAT_WORD[hs]} · ${why}` : level ? `${LEVEL_TEXT[level]} · ${why}` : null,
    say: hs === 'rest' ? `${HEAT_SAY.rest} · ${why}` : null,
    incident, sim, lostNow: gone, lostAt: gone ? hm(x.seenAt) ?? '' : null, paused,
    act, walk, onRun, driving, returning, mode: s?.gait?.gait ? GAIT_NAME[s.gait.gait] ?? s.gait.gait : '', mission: m, place, hot: h, hots,
    // 시뮬도 서버가 배터리 · 관절 온도를 보낸다(조정 02:30 · K-08). 값이 없으면 실기 · 데모 · 시뮬 모두 줄표(로봇 탭 EMPTY 와 한 규칙 · 팀장 11:32 W50 실기 Go2 X 빈칸)
    // W189: 배터리 주의 · 경고 = 서버 attention(로봇 탭 W186 과 한 규칙). 정지 잠금 배지가 있어도 배터리 칸 덧말 · 색으로 남음
    bat: bat == null ? [NONE_VAL, charging ? '충전 중' : job ? (job.kind === 'maint' ? '점검 중' : '배터리 교체') : '', ''] : batTone ? [bat, batTone === 'r' ? '배터리 매우 낮음' : '배터리 낮음', ` ${batTone}` as ' w' | ' r'] : [bat, charging ? '충전 중' : job ? (job.kind === 'maint' ? '점검 중' : '배터리 교체') : left != null ? `약 ${left} 분` : '', ''],
    temp: tv ? [tv, hs ? HEAT_WORD[hs] : '보통', heatRed(hs) ? ' r' : hs ? ' w' : ''] : [NONE_VAL, '', ''],
    // 시뮬도 붙기 전이면 배지와 같은 「연결 전」(BUTTON-SWEEP F4 · 칩 「연결 전」 인데 연결 칸 「서버 · 시뮬 계산」)
    link: sim ? (!x.unknown && !x.online && !x.seenAt ? ['연결 전', '', ''] : ['서버', '시뮬 계산', '']) : gone ? ['연결 중', hm(x.seenAt) ? `${hm(x.seenAt)} 끊김` : '', ' w'] : x.online ? ['연결', lat != null ? `${Math.round(lat)} ms` : '', ''] : [st.text, '', ''],
    who,
  };
}
/** 경고 타일 맨 앞(위험 → 경고 → 주의), 그 밖은 받은 순서 그대로(기존 관제 order 와 같음) */
/** 배열 우선순위(팀장 11/28 16:14 「배열 우선순위 맞아」 · 11/30 00:47 다시): 1) 위험 → 경고 → 주의 → 연결 끊김 → 그 밖 2) 같은 단계 안은 실기 → 데모 → 시뮬 3) 서버가 준 순서.
 *  연결 끊김 = 배지 「다시 연결 중」 · 「연결 끊김」(머리 줄 「연결 중」 칸과 같은 판정). 한 번도 붙지 않은 「연결 전」 은 끊김이 아니라 그 밖 */
export const tileUrgent = (f: TileFacts): Urgent => { const k = tileBadge(f)?.key; return f.level ?? (k === 'lost' || k === 'relink' ? 'lost' : null); };
/** 줄 차례: 위 규칙. 가짜 로봇(화면 검토용)은 늘 진짜 뒤(조정 03:00) */
export const order = (l: TileFacts[]) => { const o = fleetOrder(l, tileUrgent, (f) => fleetKind(f.x.sim, f.demo), (f) => stageOf(tileBadge(f)?.key), (f) => f.x.name); return [...o.filter((f) => !isFake(f.x.id)), ...o.filter((f) => isFake(f.x.id))]; };
/** 타일 벽에 둘 로봇(팀장 23:53 · 01:08 · 시안 u5_1 처럼 섞어 8 칸, 시안 밖 · 새로 그림 = 고르는 규칙). 차례대로 빈 칸이 있을 때만 넣는다:
 *  사용자 시뮬은 8 칸 안에 하나뿐: 위험 · 경고 시뮬 → 임무 중 시뮬 → 대기 시뮬(시뮬이 그것뿐일 때). 데모는 대기여도 시뮬보다 먼저.
 *  1) 위험 · 경고(칸을 빨갛게 칠하는 crit · bad)  2) 실기(사용자 시뮬도 데모도 아님 · Go2 X) · 섞기 셋 자리는 남기고
 *  3) 섞기 한 대씩: 점검 중(가용 MAINTENANCE) → 충전 중(가용 CHARGING) → 연결 끊김 또는 주의(warn)
 *  4) 남은 실기  5) 데모(임무 중 먼저)  6) 시뮬 하나  7) 그 밖은 받은 차례(order).
 *  고른 로봇은 원래 줄 차례(order)대로 둔다. 남은 로봇은 지도 보기 · 작은 지도 · 최근 경고 · 로봇 탭 목록에 그대로 나온다 */
export const WALL_MAX = 8;
const SMALL_WALL_MAX = 16, SMALL_COLS = 4;   // 작게 = 한 장 16 칸 · 조마다 4 열 × 2 줄(팀장 12/02 14:30 A1 · 시안 A)
export function wallPick(all: TileFacts[], max = WALL_MAX): TileFacts[] {
  if (all.length <= max) return all;
  const red = (f: TileFacts) => f.level === 'crit' || f.level === 'bad', sims = all.filter((f) => f.sim);
  const sim1 = sims.find(red) ?? sims.find((f) => f.onRun) ?? sims[0], ok = (f: TileFacts) => !f.sim || f === sim1;
  const got = new Set<TileFacts>(), add = (f?: TileFacts) => { if (f && ok(f) && got.size < max) got.add(f); };
  const free = (p: (f: TileFacts) => boolean) => all.find((f) => !got.has(f) && !f.sim && p(f));
  const real = (f: TileFacts) => !f.sim && !f.demo, MIX = 3;
  all.filter(red).forEach(add);
  all.filter(real).forEach((f) => { if (got.size < max - MIX) add(f); });
  add(free((f) => f.job?.kind === 'maint')); add(free((f) => f.charging)); add(free((f) => f.lostNow || f.level === 'warn'));
  all.filter(real).forEach(add);
  all.filter((f) => f.demo && f.onRun).forEach(add); all.filter((f) => f.demo).forEach(add);
  add(sim1);
  all.forEach(add);
  return all.filter((f) => got.has(f));
}
/** 타일 장 나누기(Codex 운영 검증 12/02 17:47 · 우선순위로 8 대씩 잘라 근무조 장에 대기조 K-09 · 대기조 장에 근무조 Go2 X 가 섞였음):
 *  지도 보기 목록과 같은 규칙(shiftBuckets · 서버 shift_group 으로 근무조 · 대기조 · 조 안에서 실기 먼저 · 조 값이 아무에게도 없으면 앞 8 대 근무조).
 *  임무 중이어도 제 조 장에(타일 장 머리는 조). 한 묶음 = 한 조의 size 대까지. 근무조가 size 를 넘으면 근무조 묶음이 둘, 대기조 묶음은 그 뒤 */
export function wallBlocks(wall: readonly TileFacts[], size = WALL_MAX, seats?: Lines): { shift: 'duty' | 'rest'; robots: TileFacts[] }[] {
  const sh = wallBuckets(wall), out: { shift: 'duty' | 'rest'; robots: TileFacts[] }[] = [];
  // 자리 고정(useSeats): 조 안 차례를 자리 차례로. 자리에 없는 로봇은 정렬 차례 그대로 뒤에
  if (seats) for (const k of ['duty', 'rest'] as const) { const at = new Map(seats[k].map((id, i) => [id, i])); sh[k] = sh[k].map((f, i) => [at.get(f.x.id) ?? seats[k].length + i, f] as const).sort((a, b) => a[0] - b[0]).map(([, f]) => f); }
  sh.duty = dutyFirst(sh.duty, size, (f) => !f.demo || railGroup(tileBadge(f)) !== 'idle');   // 1 쪽 = 일하는 근무조(dutyFirst)
  for (const k of ['duty', 'rest'] as const) for (let i = 0; i < sh[k].length; i += size) out.push({ shift: k, robots: sh[k].slice(i, i + size) });
  return out;
}
const wallBuckets = (wall: readonly TileFacts[]) => shiftBuckets(wall, () => 'idle', (f) => f.x.shiftGroup, (f) => !f.sim && !f.demo);
/** 조마다 정렬 차례(로봇 id) = 자리 고정의 바탕 */
export const wallLines = (wall: readonly TileFacts[]): Lines => { const sh = wallBuckets(wall); return { duty: sh.duty.map((f) => f.x.id), rest: sh.rest.map((f) => f.x.id) }; };
/** 걸러 1 · 2 대(2 분할 · 팀장 11/30 03:25): 두 대가 근무조 · 대기조로 갈려도 한 장에 나란히(장부 G9 · 전에는 한 장에 한 대만 반쪽) */
export function splitBlocks(blocks: ReturnType<typeof wallBlocks>, split: boolean): { shift: 'duty' | 'rest' | 'both'; robots: TileFacts[] }[] {
  return split && blocks.length > 1 ? [{ shift: 'both', robots: blocks.flatMap((b) => b.robots) }] : blocks;
}
/** 타일 칸 배치. 8 대까지는 시안 그대로(2×2 · 4×2). 9 대부터는 시안 한 칸(357.5 × 440)을 줄여 가장 크게 들어가는 열 · 줄을 고르고,
 *  남는 칸이 생기면 줄마다 대수를 고르게 나눠(예: 9 대 = 5 + 4) 빈 칸 없이 한 줄을 꽉 채운다(span = 각 타일이 차지하는 칸 수, 열 = 줄별 대수의 최소공배수) */
/** 타일 벽 높이: 시안 무대 1080 - 위 156 - 아래 24. 무대가 세로로 늘면(stage.ts · 16:10 · 4:3) 그만큼 커짐 */
export const WALL_H = 900;
export const wallH = () => (stageOn() ? vh() : 1080) - 180;
export function wallGrid(n: number, h = WALL_H): { cols: number; rows: number; zoom: number; units?: number; span?: number[] } {
  if (n <= 4) return { cols: 2, rows: 2, zoom: 1 };
  if (n <= 8) return { cols: 4, rows: 2, zoom: 1 };
  return fillWallRows(n, fitGrid(n, h));
}
function fillWallRows(n: number, b: { cols: number; rows: number; zoom: number }): ReturnType<typeof wallGrid> {
  if (b.cols * b.rows === n) return b;
  const base = Math.floor(n / b.rows), extra = n % b.rows, ks = Array.from({ length: b.rows }, (_, r) => base + (r < extra ? 1 : 0));
  const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x), units = ks.reduce((l, k) => (l * k) / gcd(l, k), 1);
  return { ...b, units, span: ks.flatMap((k) => Array<number>(k).fill(units / k)) };
}
/** 상태 태그로 걸러 남은 로봇이 1 · 2 대면(팀장 11/30 03:25) 4 칸 대신 크게: 1 대 = 벽 한 칸 · 2 대 = 나란히 두 칸. 거르지 않았거나 3 대 이상은 wallGrid 그대로 */
export const wallGridFor = (n: number, filtered: boolean, h = WALL_H): ReturnType<typeof wallGrid> => (filtered && n >= 1 && n <= 2 ? { cols: n, rows: 1, zoom: 1 } : wallGrid(n, h));
function fitGrid(n: number, H: number): { cols: number; rows: number; zoom: number } {
  const W = 1472, TW = 357.5, TH = 440;   // 시안 4×2 한 칸 · H = 타일 벽 높이(.wall top 156 · bottom 24)
  let best = { cols: 4, rows: Math.ceil(n / 4), zoom: 0 };
  for (let c = 4; c <= n; c++) {
    const r = Math.ceil(n / c), z = Math.min(1, (W - 14 * (c - 1)) / c / TW, (H - 20 * (r - 1)) / r / TH);
    if (z > best.zoom + 1e-6) best = { cols: c, rows: r, zoom: z };
  }
  return best;
}

// ── 타일 ──────────────────────────────────────────────────
/** 타일 · 작은 지도 공통: 데모 현장 승인 판(boards)의 위치만 현장 좌표로. 판 id 가 다르거나 없으면 null(엉뚱한 자리보다 뺌) */
export const tilePose = (l: Location | null | undefined, boards: Set<string>) => (l?.map_version_id && boards.has(l.map_version_id) ? sitePose(l) : null);
/** 타일 시점(팀장 21:16): 임무 중 = 뒤 2.0 m 따라가기(0db6092c) + 현장 glb(서버 위치 그대로), 임무 전 = 늘 정면 + 초록 점 바닥(현장 · 가림 당김 없음).
 *  뒤집기(정면)는 임무 중이어도 시안 u5_4 대로 현장 없이 어두운 바탕(조정 22:03) */
/** 머리줄 시점 단추(팀장 12/02 14:30 A1): null = 기본(위 규칙) · 'front' = 모두 정면 · 'rear' = 모두 뒤 2 m(임무 전 로봇도 · 현장은 임무 중일 때만) */
export type Face = 'front' | 'rear' | null;
/** 모형 판(K-10 지형 코스) 위 로봇은 정면 · 임무 전에도 그 판 위(팀장 12/04 18:43 「작은 칸 · 큰 칸 · 전체 화면 모두 지형 코스 지도 위」 · 옛: 정면 = 파란 점 바닥) */
export const tileView = (f: TileFacts, face: Face, l: Location | null | undefined, boards: Set<string>) => {
  const front = face === 'front' || (face !== 'rear' && !f.onRun);
  return { front, pose: f.onRun && !front ? tilePose(l, boards) ?? modelPose(l) : modelPose(l) };
};
/** 단추 글 = 누르면 될 시점. 기본에서 보이는 타일이 이미 모두 정면이면(임무 중 0 대) 「뒤 보기」 를 내어 누를 때마다 실제로 바뀜(옛: 「전면 보기」 를 눌러도 그대로라 「기능이 안 된다」) */
export const faceNext = (face: Face, anyRun: boolean): 'front' | 'rear' => (face === 'front' || (face === null && !anyRun) ? 'rear' : 'front');
export const FACE_LABEL = { front: '전면 보기', rear: '뒤 보기' } as const;   // 팀장 12/02 14:30 「전면 보기」 · 누르면 「뒤 보기」(FIX-LIST 다듬기 1 · C49). 단추 폭은 u5.css .flipb 고정 폭이 긴 쪽에 맞춰 자리가 그대로 · 로봇 탭 시점 단추도 이 낱말
/** 바닥 표시(시안 pad): 충전 = 가용 state CHARGING(f.charging) · 점검 = 가용 state MAINTENANCE(f.job.kind maint). 시뮬은 없음 */
export const tilePad = (f: Pick<TileFacts, 'charging' | 'job' | 'sim'>): TilePad => (f.sim ? null : f.charging ? 'charge' : f.job?.kind === 'maint' ? 'check' : null);
/** 숨: 임무 전 시뮬 로봇이 서 있을 때만(걷기 · 엎드림 아님). 실기 · 데모는 실제 자세만 */
export const tileBreathe = (f: Pick<TileFacts, 'sim' | 'onRun' | 'walk'>, down: boolean) => f.sim && !f.onRun && !f.walk && !down;
/** 지도에 찍을 위치: floor_id 가 있는 것만(11/30 Go2 X Point-LIO 위치는 floor_id · map_version_id 가 null · 원점 = 켠 자리라 승인 지도와 안 맞음).
 *  없으면 null → 관제 작은 지도 · 로봇 탭 지도 칸 · 작은 지도에 점을 찍지 않는다(엉뚱한 자리보다 뺌) */
export const onMap = <L extends { floor_id?: string | null }>(l: L | null | undefined): L | null => (l && l.floor_id ? l : null);
/** 위치는 오는데 floor_id 가 없을 때 로봇 탭 글(영어 사전 'Not aligned to the map yet') */
export const NOT_ALIGNED = '지도 위치 맞추기 전';
const locOf = (f: TileFacts) => stateOf(f.x)?.location ?? (f.x.unknown === 'summary' ? null : f.x.location);
/** 정면 온도 칩: 관절 온도가 문턱(heatStage · 60 / 70 °C · 보호 동작)을 넘을 때만 경고색 · 관절 이름, 아니면 회색 «최고 관절 온도 N °C»(잠금 등 다른 경고 색을 빌리지 않음) */
function TempOv({ f }: { f: TileFacts }) {
  const lv = f.hot ? heatStage(f.hot.t, lyingNow(f.x), restNow(f.x)) : null, col = lv === 'warn' || lv === 'rest' ? 'var(--u5-amb)' : lv ? 'var(--u5-red)' : undefined;
  if (!f.hot) return null;   // 값 없는 「최고 관절 온도」 빈 칩은 뺌(W133 · 빈 상태 글 금지)
  return <span className="g dk ov" style={{ left: '8px', bottom: '8px', ...(col ? { color: col } : {}) }}>{I(14, IC.temp)}{lv ? heatGroup(f.hots)?.line : `최고 관절 온도 ${Math.round(f.hot.t)} °C`}</span>;
}
function Cv({ f, front, hotMap, boards, lockInFlag, compact = false }: { f: TileFacts; front: Face; hotMap: Record<string, string>; boards: Set<string>; lockInFlag: boolean; /** 작게 16 칸: 칸 높이를 글이 아니라 줄(.cp) 이 정함 · 시점 꼬리표는 CSS 로 숨김(팀장 14:52) */ compact?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null), look = useRef<TileLook>({ pose: null, front: front !== 'rear', cyber: f.sim, walk: false, down: false, hot: {} });
  // 시뮬도 실기 · 데모와 같은 규칙(팀장 20:49 · 21:16). 파란 결은 로봇 재질 · 테두리 · 이름표로만
  const v = tileView(f, front, locOf(f), boards);
  const down = lying(f), pad = tilePad(f);
  look.current = { pose: v.pose, front: v.front, cyber: f.sim, walk: f.walk, down, hot: hotMap, pad, breathe: tileBreathe(f, down), model: v.pose && !tilePose(locOf(f), boards) ? boardModel(locOf(f)) : null };
  const id = f.x.id;
  // 서버 관절은 그릴 때마다 새로 읽어 보간한다(같은 화면 값이면 다시 그리지 않아도 관절은 바뀜 · 1 초 넘게 묵으면 버림).
  // 구독하지 않는 로봇(unknown 'summary')은 state 가 오지 않아 jointsNow 가 null = 걷기 기록. 관절값이 오면 그 갈래와 상관없이 관절이 먼저
  useEffect(() => { if (!ref.current) return undefined; return tileGl().add(ref.current, () => ({ ...look.current, ...poseNow(id) })); }, []);   // 큰 보기와 같은 poseNow(12/03)
  const go2 = JSON.stringify({ walk: f.walk, glow: !f.sim, pin: !f.sim, hot: hotMap, cyber: f.sim, scene: v.pose ? 'site' : 'dots', yaw: v.front ? 0 : 'back', dist: v.front ? FRONT_DIST : REAR_DIST, ...(pad && !v.pose ? { pad } : {}), ...(down ? { pose: 'down' } : {}), floor: 0.5 });
  const showFront = v.front;
  return <div style={compact ? undefined : { height: '222px' }} className={showFront ? 'cv st' : 'cv'} data-face={showFront ? 'front' : 'live'}>
    <canvas ref={ref} className={showFront ? 'front' : 'rear'} data-go2={go2}></canvas>
    {f.lostNow ? <div className="lk">{I(24, IC.wifi, 'var(--u5-amb)')}다시 연결 중<small>마지막 화면 {f.lostAt}</small></div>   /* 끊김은 시점과 상관없이 먼저(임무 전 정면이어도) */
      : (f.sim || (idleNow(f.x) && !f.onRun && !f.charging && !f.job && !(f.hot && tempLevel(f.hot.t)))) && showFront ? <span className="g dk ov" style={{ left: '8px', bottom: '8px' }}>{I(14, IC.temp)}{f.x.status === 'STOP_LATCHED' ? '정면 보기' : `${stText(f.x)} · 정면 보기`}</span>
      : showFront ? <TempOv f={f} />
      : f.x.sim || !f.onRun ? <span className="g dk ov" style={{ left: '8px', top: '8px' }}>{I(14, IC.cam)}{REAR_LABEL}</span>   /* 임무 전 실기를 뒤 보기로 본 것 = 모형 뒤 2 m(카메라 흐름을 새로 열지 않음) */
      : <RealCam id={f.x.id} />}
    {f.stop ? <span className="stb" style={{ color: TONE_COL[f.stop.tone] ?? 'var(--mu2)' }} data-stop-line={f.stop.tone} title={f.stop.text}>{I(14, IC.stop)}{f.stop.text}</span>
      : (() => { const b = tileBadge(f); return b && !(lockInFlag && b.key === 'latched') && <BadgeTag b={b} />; })()}
  </div>;
}

/** 실기 카메라: 받은 영상(drive-media rgb)이 있으면 칸을 덮어 보여 주고, 없으면 2.0 m 뒤 모형(REAR_DIST · 0db6092c)과 이름표만(W172 · 신호 글 없음) */
function RealCam({ id }: { id: string }) {
  const feed = useDriveFeed(id, 'rgb'), [, tick] = useState(0), text = driveFeedText(feed, 'rgb');
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);   // 2 초 넘게 새 판이 없으면 뒤 2 m 모형으로 바뀌게
  if (feed.img && !text) return <><img className="cam" src={feed.img} alt={`${id} 카메라`} data-cam="live" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
    <span className="g dk ov" style={{ left: '8px', top: '8px' }}>{I(14, IC.cam)}카메라</span></>;
  return <span className="g dk ov" style={{ left: '8px', top: '8px' }} data-cam="none">{I(14, IC.cam)}{REAR_LABEL}</span>;   // 받은 그림 없음 = 뒤 2 m 모형 + 이름표만(W172 · 빈 상태 글 금지: 「카메라 신호 없음 · 까닭」 알약 뺌 · 끊김은 위 「다시 연결 중」 한 곳)
}

/** 타일 오른쪽 위 상태 배지(팀장 01:17 · 01:19 · 시안 K-06 «점검 중» 꼴). 시뮬 · 데모 · 실기 · 새 로봇 모두 이 함수 하나, 위에서 먼저 맞는 하나:
 *  1 끊김(다시 붙는 중 = «다시 연결 중», 꺼짐 = «연결 끊김») 2 정지 잠금 3 넘어짐(robot_info.fallen) 4 점검(가용 MAINTENANCE)
 *  5 충전(가용 CHARGING) · 그 둘이 아닐 때 일정 칸 배터리 교체 6 임무(실기 · 데모 · 시뮬 모두 «임무 중», 멈춤 = «임무 멈춤» · 팀장 12/03 03:46) 7 그 밖 «대기 · 임무 전».
 *  «조종 중»은 서버가 조종권 안에 실제 입력 여부를 줄 때까지 내지 않는다(값 없으면 7). 상태를 아직 모르면(요약 · 받는 중) null */
export type Badge = { key: 'relink' | 'lost' | 'pre' | 'latched' | 'fallen' | 'maint' | 'swap' | 'charging' | 'paused' | 'ret' | 'run' | 'scan' | 'driving' | 'idle'; text: string; icon: keyof typeof IC; col: string; pulse: boolean; dim?: boolean; why?: string };
const GREY = 'var(--u5-grey)';   // 어둠 #a9b8c6 · 밝음 on-surface-muted #5E6662(u5.css · 팀장 03:14 밝은 판 전용)
/** «연결 전» 점(팀장 11/29 02:14 「연결 전은? 하얀 색 점 펄스?」): 'pulse' = 하얀 점 펄스(기본 · FIX-LIST 다듬기 9 · C40), 'still' = 하얀 점 멈춤 · 흐리게. 주소 ?preDot=still 로 옛 안을 볼 수 있음 */
export const PRE_DOT: 'still' | 'pulse' = 'pulse';
/** 주소 값 하나(?k=v 또는 해시 주소 #…?k=v). 못 읽으면 null */
export const urlParam = (k: string): string | null => { try { return new URLSearchParams(location.search || location.hash.split('?')[1] || '').get(k); } catch { return null; } };
export const preDot = (): 'still' | 'pulse' => { const v = urlParam('preDot'); return v === 'pulse' || v === 'still' ? v : PRE_DOT; };
/** 타일 아래 네 칸(배터리 · 온도 · 연결 · 담당자)을 빼는 대수 문턱(팀장 02:41): 이보다 많으면 빼고, 고른 로봇 정보 칸에 보인다. ?cells=on|off 로 강제 */
export const CELLS_MAX = 8;
/** 타일 안 글의 실제 크기 바닥(조정 03:00): zoom 으로 이보다 작아지면 글을 키우고(CSS --minpx), 덜 중요한 줄부터 뺀다 */
export const MIN_TEXT_PX = 10;
/** 뺄 줄 수: 타일의 가장 작은 글(11 px)이 zoom 뒤 바닥의 몇 배인가로. 1 = 둘째 줄 위치, 2 = + 진행 막대 · 할 일 수, 3 = + 임무 줄. 이름 · 배지 · 경고 띠는 늘 남김 */
/** 쓰는 바닥: 주소 ?minpx=0 이면 끔(빠지기 전 판 · 팀장이 고를 수 있게), 아니면 MIN_TEXT_PX */
export const minTextPx = () => (urlParam('minpx') === '0' ? 0 : MIN_TEXT_PX);
export const dropLines = (zoom: number, min = minTextPx()) => { if (!min) return 0; const r = (11 * zoom) / min; return r >= 1 ? 0 : r >= 0.9 ? 1 : r >= 0.8 ? 2 : 3; };
export const cellsOn = (n: number) => { const v = urlParam('cells'); return v === 'on' ? true : v === 'off' ? false : n <= CELLS_MAX; };
/** 화면 검토용 가짜 로봇(팀장 02:41 · ?fake=10|20): 서버 로봇에 더해 그 대수를 채운다. 서버에 띄우지 않고, 쓰기 요청 · 로봇 탭 열기를 막는다 */
export const FAKE_PREFIX = 'fake-';
export const isFake = (id: string) => id.startsWith(FAKE_PREFIX);
export const fakeCount = (): number => { const n = Number(urlParam('fake')); return n === 10 || n === 20 ? n : 0; };
export function fakeRobots(n: number, have: Robot[]): Robot[] {
  return Array.from({ length: Math.max(0, n - have.length) }, (_, i) => {
    const k = i + 1, going = k % 3 !== 0;
    return { id: `${FAKE_PREFIX}${k}`, name: `가짜 ${k}`, owner: '', ownerName: '', battery: 40 + ((k * 7) % 55), online: true, seenAt: '00:00:00', status: going ? 'RUNNING' : 'IDLE', sim: true,   // sim = 모형 · 현장 칸(실기 카메라 칸 없음), facts 가 데모로 봄
      mission: going ? `가짜 순찰 ${k % 6}/6` : undefined, run: going ? { run_id: `${FAKE_PREFIX}run-${k}`, status: 'MOVING', scenario_name: '가짜 순찰', step: 0, wait_reason: null, fail_code: null, progress: { done: k % 6, total: 6 } } : null } as unknown as Robot;
  });
}
/** 목록 요약의 끊김(attention OFFLINE)은 실시간 state 가 없을 때만(요약만 받는 로봇 · 첫 state 전). 실시간을 받는 로봇은 rt 의 연결값 하나로 —
 *  주기로 받는 목록이 늦어 「연결 끊김」 배지와 「연결 58 ms」 칸이 한 카드에 함께 뜨던 것(FIX-LIST 6 · C18 · R80) */
export const listOffline = (x: Robot) => (x.unknown === 'summary' || x.unknown === 'wait') && !!x.attention?.includes('OFFLINE');
/** 모든 배지는 같은 틀(아이콘 · 글 · 점). 글 색 = col, 점 색 = badgeDot, 펄스 = pulse(움직임 줄이기면 멈춤) */
export function tileBadge(f: TileFacts): Badge | null {
  const x = f.x;
  if (f.lostNow) return { key: 'relink', text: '다시 연결 중', icon: 'wifi', col: 'var(--u5-amb)', pulse: true };
  // 한 번도 붙은 적 없는 로봇(seenAt 없음)은 끊김 경고가 아니라 «연결 전»(관제 끊김 규칙과 같음)
  if (!x.unknown && !x.online && !x.seenAt) { const a = preDot() === 'pulse'; return { key: 'pre', text: '연결 전', icon: 'wifi', col: GREY, pulse: a, dim: !a }; }
  if (x.unknown === 'link' || (!x.unknown && !x.online) || listOffline(x)) return { key: 'lost', text: '연결 끊김', icon: 'wifi', col: 'var(--u5-amb)', pulse: false };
  if (x.unknown) return null;
  if (x.status === 'STOP_LATCHED') return { key: 'latched', text: '정지 잠금', icon: 'stop', col: 'var(--u5-red)', pulse: false };
  // 시뮬도 같은 robot_info.fallen(시뮬 에이전트 mujoco_bridge/node.py 가 실기와 같은 칸으로 보냄). pickInfo 는 시뮬이면 null(자세 칸 숨김)이라
  // 시뮬이 넘어져도 «대기 · 임무 전» 으로 보였다(12/07 03:13 K-10 · K-18 관제)
  if (x.sim ? x.online && x.robotInfo?.fallen === true : pickInfo(x)?.v?.fallen) return { key: 'fallen', text: '넘어짐', icon: 'warn', col: 'var(--u5-red)', pulse: false };
  // 지금 상태(가용 MAINTENANCE · CHARGING)가 일정 칸(BATTERY_SWAP)보다 먼저(01:31 K-04: 충전 중인데 «배터리 교체»)
  if (f.job?.kind === 'maint') return { key: 'maint', text: '점검 중', icon: 'wrench', col: GREY, pulse: true };
  if (f.charging) return { key: 'charging', text: '충전 중', icon: 'bolt', col: 'var(--u5-on)', pulse: true };   // 글 하양(밝은 판 그라파이트) · 점 초록(팀장 02:14)
  if (f.job) return { key: 'swap', text: '배터리 교체', icon: 'bat', col: GREY, pulse: false };
  if (f.returning) return { key: 'ret', text: '복귀 중', icon: 'home', col: GREY, pulse: true };   // 인계 · 복귀 실행은 임무 중이 아님(조정 12/04 04:30)
  // 실기 = 데모 = 시뮬(팀장 12/03 03:46): 시뮬의 진행 중 run 도 «임무 중» 하나. 시뮬인 것은 이름 옆 «시뮬» 칩이 이미 말함(같은 정보 두 번 금지)
  if (f.onRun) return f.paused ? { key: 'paused', text: '임무 멈춤', icon: 'warn', col: 'var(--u5-amb)', pulse: true, why: f.paused } : { key: 'run', text: '임무 중', icon: 'flag', col: 'var(--u5-ok)', pulse: true };
  // 지도 스캔 화면에서 고른 로봇(팀장 12/03 22:30 · scanbusy.ts · 이 창 안의 표) = 임무 다음 · 조종 중 앞(스캔 중 조종은 스캔의 일부)
  if (scanBusy.has(x.id)) return { key: 'scan', text: SCAN_BADGE, icon: 'map', col: 'var(--u5-ok)', pulse: true };
  // 조종 중: 서버 lease.driving === true 일 때만(팀장 01:4x) · 임무 다음 · 대기 앞. 틀은 임무 중과 같게(글 초록 · 점 빨강 · 펄스)
  if (f.driving) return { key: 'driving', text: '조종 중', icon: 'mode', col: 'var(--u5-ok)', pulse: true };
  return { key: 'idle', text: '대기 · 임무 전', icon: 'home', col: GREY, pulse: false };
}
/** 한 로봇의 상태 낱말(W15 11/30 · 팀장 「같은 로봇은 모든 화면이 같은 말」): 관제 타일 배지(tileBadge)와 같은 판정 · 같은 우선순위.
 *  지도 보기 목록 · 지도 이름표 · 로봇 탭 목록 줄 · 로봇 탭 작은 지도가 이 함수 하나를 쓴다. 배지 «대기 · 임무 전» 은 줄 글에서 «대기».
 *  충전 · 점검 중에 누가 조종권을 쥐고 있어도 낱말은 충전 · 점검(조종은 덧말). 배지를 아직 모르면(요약 · 받는 중) null */
export const stateWord = (f: TileFacts): string | null => { const b = tileBadge(f); return b ? (b.key === 'idle' ? '대기' : b.text) : null; };
/** 임무 중 점 두 안(팀장 03:14 · 주소 ?runDot=1|2, 없으면 1): 1 = 다른 초록 톤(--u5-dot-run) · 같은 깜빡임, 2 = 충전과 같은 초록 · 테 두른 점이 숨쉬듯 커졌다 작아짐 */
/** 밝은 판 배지 후보(팀장 03:31 · 주소 ?lightBadge=a|b|c, 없으면 a): a = 상태색 옅은 채움 + 진한 글, b = 흰 바탕 + 상태색 테두리 + 진한 글, c = b 에 임무 · 충전만 상태색 채움 + 흰 글. 색은 u5.css */
export const lightBadge = (): 'a' | 'b' | 'c' => { const v = urlParam('lightBadge'); return v === 'b' || v === 'c' ? v : 'a'; };
export const runDot = (): 1 | 2 => (urlParam('runDot') === '2' ? 2 : 1);
/** 배지 점 색은 여기 한 곳(팀장 02:14 · 03:14 임무 = 초록): 임무 중 = 빨강(--u5-dot-red) · 충전 = 초록 · 연결 전 = 하양(--u5-on), 나머지 = 배지 글 색 */
export const badgeDot = (b: Badge): string =>
  b.key === 'run' || b.key === 'scan' || b.key === 'driving' ? 'var(--u5-dot-run)' : b.key === 'charging' ? 'var(--u5-dot-ok)' : b.key === 'pre' ? 'var(--u5-on)' : b.col;
/** 머리 줄 수 칸 = 필터 갈래(팀장 02:21 · 조정 02:29). 수와 필터 모두 tileBadge 의 key 에서 센다(배지와 어긋나지 않음).
 *  임무 중 = 임무 중 · 임무 멈춤 배지(실기 · 데모 · 시뮬 · 팀장 12/03 03:46), 시뮬 = 임무 · 충전 · 점검이 아닌 시뮬 로봇, 경고만 배지가 아닌 경고 테두리 축(겹쳐 셈) */
export type Group = '임무 중' | '충전' | '점검' | '연결 중' | '대기' | '시뮬' | '경고' | '주의';
/** 상태 칩: 한 로봇이 꼭 하나에만 듦(합 = 전체 · lead 14:08). 실기 · 데모는 임무 중 · 충전 · 점검 · 연결 중, 그 밖(대기 · 조종 중 · 연결 전 · 잠금 · 넘어짐 · 배터리 교체 · 상태 모름)은 대기 = 로봇 탭 넷째 묶음(railgroup)과 같은 「남는 것은 대기」. 임무 중(실기 · 데모 · 시뮬 같음) · 충전 · 점검이 아닌 시뮬은 시뮬 하나.
 *  경고 · 주의는 테두리 축이라 상태 칩과 겹쳐 셈(칩 줄에서 세로 선으로 나눔) */
export const STATE_GROUPS: readonly Group[] = ['임무 중', '충전', '점검', '연결 중', '대기', '시뮬'];
/** 타일 벽 차례 = 줄 차례(order)와 같은 배열 우선순위(팀장 11/28 16:14 · 11/30 00:47 다시). 11/29 03:14 의 「점검 · 충전 · 연결 전 · 시뮬 중 · 실기 · 데모」 칸 차례와
 *  「경고 · 주의는 차례를 바꾸지 않고」 는 이 규칙을 덮어 되돌림. 값이 작을수록 앞: 단계(위험 0 · 경고 1 · 주의 2 · 끊김 3 · 그 밖 4) × 3 + 종류(실기 0 · 데모 1 · 시뮬 2) · 가짜는 맨 뒤 */
/** 타일 벽 차례 = 줄 차례(order)와 같은 함수(팀장 11/28 16:14 · 11/30 00:47 · 01:15 상태 순). 가짜 로봇은 맨 뒤 */
export const wallOrder = (l: TileFacts[]) => order(l);
/** 차례 자리(시험 · 비교용): wallOrder 안의 자리, 가짜는 99 */
export const wallRank = (f: TileFacts, l: TileFacts[] = [f]) => isFake(f.x.id) ? 99 : wallOrder(l).indexOf(f);
const keyIn = (f: TileFacts, ...k: Badge['key'][]) => { const b = tileBadge(f); return !!b && k.includes(b.key); };
/** 경고 · 주의 테두리인 로봇은 그 칩에만 셈(FIX-LIST 다듬기 3 · C53 「필터 숫자 합 = 보이는 타일 수」): 대기 + 경고처럼 한 로봇을 두 칩에서 두 번 세던 것 */
const warned = (f: TileFacts) => f.level === 'bad' || f.level === 'crit' || f.level === 'warn';
export const GROUP: Record<Group, (f: TileFacts) => boolean> = {
  '임무 중': (f) => !warned(f) && keyIn(f, 'run', 'paused'),
  '충전': (f) => !warned(f) && keyIn(f, 'charging'),
  '점검': (f) => !warned(f) && keyIn(f, 'maint'),
  '연결 중': (f) => !warned(f) && !f.sim && keyIn(f, 'relink', 'lost'),
  '대기': (f) => !warned(f) && !f.sim && !keyIn(f, 'run', 'paused', 'charging', 'maint', 'relink', 'lost'),
  '시뮬': (f) => !warned(f) && f.sim && !keyIn(f, 'run', 'paused', 'charging', 'maint'),   // 임무 · 충전 · 점검 중인 시뮬은 그 칩 하나에(합 = 전체)
  '경고': (f) => f.level === 'bad' || f.level === 'crit',   // 경고 테두리 축: 경고 · 위험 = 「경고」, 주의 = 「주의」(조정 02:30)
  '주의': (f) => f.level === 'warn',
};
/** 고른 갈래 중 하나라도 맞으면 보임(여러 개 고름 = 합). 고른 것이 없으면 모두 */
export const inGroups = (f: TileFacts, pick: readonly Group[]) => !pick.length || pick.some((g) => GROUP[g](f));
function BadgeTag({ b }: { b: Badge }) {
  return <span className={`stb${b.pulse ? ' chk' : ''}`} style={{ color: b.col }} title={b.why} data-badge={b.key} data-pulse={b.pulse ? '1' : '0'} {...{ [`data-${b.key}`]: '' }}>{I(14, IC[b.icon])}{b.text}
    <i className={b.dim ? 'dim' : undefined} style={{ background: badgeDot(b) }}></i></span>;
}

/** 아래 네 칸: 배터리 · 관절 온도 · 연결 · 담당자. 타일(대수가 문턱 이하) 또는 고른 로봇 정보 칸(문턱 넘음)에 */
function Sts({ f, compact = false }: { f: TileFacts; compact?: boolean }) {
  if (compact) {   // 작게 16 칸(시안 A): 아이콘과 값만 한 줄 넷. 연결은 왕복 ms 가 있으면 그 값(「연결」 낱말 대신)
    const link = f.link[0] === '연결' && f.link[1] ? f.link[1] : f.link[0];
    return <div className="sts"><div className={`s${f.bat[2]}`} data-fact="battery" data-tone={f.bat[2].trim() || undefined}>{I(14, f.charging ? IC.bolt : IC.bat)}{f.bat[0]}</div><div className={`s${f.temp[2]}`} data-fact="temp">{I(14, IC.temp)}{f.temp[0]}</div><div className={`s${f.link[2]}`} data-fact="link">{I(14, IC.wifi)}{link}</div><div className="s" data-fact="who">{I(14, IC.user)}<span translate="no">{f.who[0]}</span></div></div>;
  }
  return <div className="sts"><div className={`s${f.bat[2]}`} data-fact="battery" data-tone={f.bat[2].trim() || undefined}>{I(16, f.charging ? IC.bolt : IC.bat)}{f.bat[0]}<small>{f.bat[1]}</small></div><div className={`s${f.temp[2]}`} data-fact="temp">{I(16, IC.temp)}{f.temp[0]}<small>{f.temp[1]}</small></div><div className={`s${f.link[2]}`} data-fact="link">{I(16, IC.wifi)}{f.link[0]}<small>{f.link[1]}</small></div><div className="s" data-fact="who">{I(16, IC.user)}{f.who[0]}<small>{f.who[1]}</small></div></div>;
}
/** label = 「데모」 칩을 보일지(조직 설정 show_demo_label · 끄면 칩만 사라짐 · 로봇은 그대로 W52) */
function Tile({ f, sel, front, open, boards, cells = true, drop = 0, label = true, compact = false }: { f: TileFacts; sel: boolean; front: Face; open: () => void; boards: Set<string>; cells?: boolean; drop?: number; label?: boolean; compact?: boolean }) {
  const q = f.x.online && !f.x.unknown ? f.x.robotInfo?.temperature?.joints : null, qk = q ? q.join(',') : '';
  const hotMap = useMemo(() => Object.fromEntries((q && q.length === 12 ? q : []).flatMap((c, i) => { const lv = tempLevel(c ?? null); return lv ? [[JOINTS[i].replace(/_joint$/, ''), heatName(lv)]] : []; })), [qk]);
  const cls = `tile${f.level ? ` lv-${f.level}` : ''}${f.sim ? ' sim' : ''}${sel ? ' sel' : ''}${f.level ? ' warncell' : ''}`;
  const red = f.level === 'bad' || f.level === 'crit';
  const lockInFlag = !!f.flag && !f.incident && !f.byTemp && f.x.status === 'STOP_LATCHED';
  const flag = lockInFlag && f.stop?.text.startsWith('정지 잠금') ? f.flag?.replace('정지 잠금 · ', '') : f.flag;
  const press = pickPress(f.x.id, sel, open);
  const nm = <div className="nm"><b style={red ? { color: 'var(--u5-red)' } : undefined} translate="no">{f.x.name}</b>{f.sim && <span className="chip sim">시뮬</span>}{f.demo && label && <span className="chip" data-demo>데모</span>}<span className="md">{f.mode && I(15, IC.mode)}{f.mode}</span></div>;
  // 작게 16 칸(팀장 12/02 14:30 A1 · 14:52 수정): 로봇 뷰가 네 칩 바로 위까지. 이름 · 배지 · 경고는 뷰 위쪽, 임무(진행 · n/m) · 위치 줄은 뷰 아래쪽에 겹침 · 시점 꼬리표 없음
  if (compact) return <div className={`${cls} cp`} data-t={f.x.name} data-robot={f.x.id} data-tone={f.level ?? undefined} data-act={f.act} data-sel={sel || undefined} data-live={f.walk ? '1' : undefined} role="button" tabIndex={0} aria-pressed={sel} aria-label={`${f.x.name} 타일`} {...press}>
    {flag && <span className="flag warntag" style={{ background: red ? 'var(--u5-red)' : 'var(--u5-amb)' }} data-warn-flag data-demo-event={f.incident?.id} title={f.say ?? undefined}>{I(13, IC.warn)}{flag}</span>}
    <Cv f={f} front={front} hotMap={hotMap} boards={boards} lockInFlag={lockInFlag} compact />
    {nm}
    <div className="cpln">
      <div className="ln" data-tile-mission>{I(14, IC.flag, undefined, !f.mission)}<span>{f.mission?.name ?? ''}</span>{f.mission && f.mission.total > 0 && <em><i className="pgi"><i style={{ width: `${Math.round((f.mission.done / f.mission.total) * 100)}%` }}></i></i>{f.mission.done}/{f.mission.total}</em>}</div>
      <div className="ln">{I(14, IC.pin, undefined, !f.place)}<span data-tile-place>{f.place}</span></div></div>
    <div className="inf"><Sts f={f} compact /></div>
  </div>;
  // 더블 클릭 = 그 로봇이 골라진 로봇 탭(c35760c6 · 팀장 22:22 되돌림: 지도 보기는 작은 지도 더블 클릭만) · 두 번째 click 이 풀기를 거둠
  return <div className={cls} data-t={f.x.name} data-robot={f.x.id} data-tone={f.level ?? undefined} data-act={f.act} data-sel={sel || undefined} data-live={f.walk ? '1' : undefined} role="button" tabIndex={0} aria-pressed={sel} aria-label={`${f.x.name} 타일`}
    {...press}>
    {flag && <span className="flag warntag" style={{ background: red ? 'var(--u5-red)' : 'var(--u5-amb)' }} data-warn-flag data-demo-event={f.incident?.id} title={f.say ?? undefined}>{I(13, IC.warn)}{flag}</span>}
    <Cv f={f} front={front} hotMap={hotMap} boards={boards} lockInFlag={lockInFlag} />
    <div className="inf">{nm}
      {drop < 3 && <div className="ln">{(() => { // 임무 없는 타일도 늘 상태 줄(팀장 01:08 · 시안 K-08): 데모 · 실기 대기 = «임무 전 · 대기», 시뮬 대기 = «임무 전 · 시뮬 등록»(임무 중 시뮬은 실기 · 데모와 같게 · 12/03)
        const txt = f.mission?.name || (f.returning ? '복귀 중' : f.charging ? '충전 중' : f.job ? f.job.text : f.sim && !f.onRun ? '임무 전 · 시뮬 등록' : idleNow(f.x) ? '임무 전 · 대기' : '');
        return <>{I(16, f.mission ? IC.flag : f.returning ? IC.home : f.charging ? IC.bolt : f.job ? (f.job.kind === 'maint' ? IC.wrench : IC.bat) : f.sim || txt ? IC.home : IC.flag, undefined, !txt)}<span>{txt}</span></>; })()}{drop < 2 && f.mission && f.mission.total > 0 && <em>할 일 {f.mission.done} / {f.mission.total}</em>}</div>}
      {drop < 2 && f.mission && f.mission.total > 0 && <div className="pg"><i style={{ width: `${Math.round((f.mission.done / f.mission.total) * 100)}%` }}></i></div>}
      {drop < 1 && <div className="ln">{I(16, IC.pin, undefined, !f.place)}<span data-tile-place>{f.place}</span></div>}{/* 위치 없음 = 빈 줄(자리 · 높이는 그대로 · 아이콘 숨김 · 빈 상태 글 없음 W133) */}
      {cells && <Sts f={f} />}</div>
  </div>;
}

// ── 오른쪽 칸 ─────────────────────────────────────────────
/** 데모 건물(/sites 의 building.demo === true)의 층마다 승인 판 id. 작은 지도(시안 공장 그림)는 이 판의 위치만 그린다 */
/** 작은 지도 · 현장 그림(factory_kr top · 시안 design.json transform 25 + u·3.5)이 그려진 층 판의 꼴(팀장 00:36: demo 플래그가 아니라 층 대조).
 *  로봇 위치 판(map_version_id)을 서버에서 받아(GET /map-versions/{id} · 판마다 한 번) 크기 · 해상도 · 원점이 이 꼴과 같으면 그 층으로 본다 */
export const SITE_BOARD = { width: 1800, height: 1120, resolution: 0.5, origin: [0, -560] } as const;
export const isSiteBoard = (v: Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>) =>
  factoryFrame(v) || (v.width === SITE_BOARD.width && v.height === SITE_BOARD.height && Math.abs(v.resolution - SITE_BOARD.resolution) < 1e-9
    && Math.abs((v.origin[0] ?? NaN) - SITE_BOARD.origin[0]) < 1e-6 && Math.abs((v.origin[1] ?? NaN) - SITE_BOARD.origin[1]) < 1e-6);
const boardSeen = new Map<string, boolean | null>();   // 판 id → 현장 층인가(null = 묻는 중)
/** 판 id → 그 판의 3D 모형(공장 질감판이 아닌 승인 판 · K-10 지형 코스). 관제 타일 뒤 2 m 가 공장 현장 대신 이 모형 위에(팀장 12/04 03:44 · 로봇 탭 RearCam 과 같은 tileModel) */
const boardModels = new Map<string, TileModel>();
export const boardModel = (l: Location | null | undefined): TileModel | null => (l?.map_version_id && boardModels.get(l.map_version_id)) || null;
/** 모형 판 위치는 그 판 좌표 그대로(boards 에 넣지 않음: 작은 지도 · 3D Top 은 공장 현장 그림이라 다른 세계 좌표를 찍으면 안 됨) */
const modelPose = (l: Location | null | undefined) => (boardModel(l) ? sitePose(l!) : null);
/** 받은 판 하나를 기억: 공장 현장 층인가 · 아니면 그 판 3D 모형 */
export const seeBoard = (id: string, v: MapVersion) => { const site = isSiteBoard(v), m = site ? null : tileModel(v); if (m) boardModels.set(id, m); boardSeen.set(id, site); };
/** 위치 판 가운데 현장 층인 것. 못 받으면(실패) 그 판은 그리지 않고 다음에 다시 묻는다 */
function useSiteBoards(ids: string[]) {
  const [, bump] = useState(0), key = [...new Set(ids)].sort().join(',');
  useEffect(() => {
    let live = true;
    for (const id of key ? key.split(',') : []) {
      if (boardSeen.has(id)) continue;
      boardSeen.set(id, null);
      api.version(id).then((v) => { seeBoard(id, v); if (live) bump((n) => n + 1); }, () => { boardSeen.delete(id); });
    }
    return () => { live = false; };
  }, [key]);
  return key.split(',').filter((id) => boardSeen.get(id) === true);
}
export const resetSiteBoards = () => { boardSeen.clear(); boardModels.clear(); objSeen.clear(); };
const objSeen = new Map<string, MapVersion | null>();   // 판 id → 받은 판(시뮬 물체 · null = 묻는 중)
/** 현장 판(boards)의 시뮬 물체(23): 그 건물 맨 아래 층(관제 현장 그림 = 1 층 땅) 판만 · 같은 물체(id)는 앞 판(승인 판이 먼저) 하나.
 *  위층 물체를 땅에 그리지 않는다. 못 받은 판은 빼고 다음에 다시 묻는다 */
function useSiteObjects(boards: Set<string>, tree: SiteTree | null | undefined): MapSimObject[] {
  const [, bump] = useState(0), ids = [...boards], key = ids.join(',');
  useEffect(() => {
    let live = true;
    for (const id of ids) {
      if (objSeen.has(id)) continue;
      objSeen.set(id, null);
      api.version(id).then((v) => { objSeen.set(id, v); if (live) bump((n) => n + 1); }, () => { objSeen.delete(id); });
    }
    return () => { live = false; };
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 맨 아래 층: 데모 건물 층(demoBoards)과 실기 현장 판(로봇 위치가 가리키는 공장 꼴 판 · useSiteBoards) 모두 그 건물 맨 아래 층만
  const ground = new Set((tree?.items ?? []).flatMap((s) => s.buildings.flatMap((b) => {
    const low = Math.min(...b.floors.map((f) => f.level)); return b.floors.filter((f) => f.level === low).map((f) => f.id); })));
  const seen = new Set<string>();
  return ids.flatMap((id) => { const v = objSeen.get(id); return v && ground.has(v.floor_id) ? v.features.objects ?? [] : []; })
    .filter((o) => !seen.has(o.id) && !!seen.add(o.id));
}
/** 데모 건물(building.demo: 그 세계에 데모 로봇이 있음)만. 현장 demo 는 시뮬 월드 현장 전체에 붙어 지형 코스 같은 다른 세계 층까지 들어가
 *  K-10(지형 코스) 뒤 2 m 3D · 관제 타일이 공장 현장을 지형 좌표에 그렸음(팀장 12/04 03:13) */
export const demoBoards = (tree: SiteTree | null | undefined) => new Set((tree?.items ?? []).filter((s) => (s as MapSite & { demo?: boolean }).demo === true)
  .flatMap((s) => s.buildings.filter((b) => b.demo === true).flatMap((b) => b.floors.map((f) => f.approved_version_id))).filter((v): v is string => !!v));
/** 작은 지도 이름표를 달 로봇 = 지도 보기 mapDots 의 나머지(한 함수 · 팀장 12/03 07:25 「근무조 · 대기조가 바뀌면 작은 지도 · 지도 보기 · 타일 · 로봇 목록이 같이」).
 *  대기조(임무 중 아님 · 경고 · 주의 · 끊김 아님 · 고르거나 올리지 않음) = 이름 없는 점, 그 밖(임무 중 · 근무조 · 경고 · 고른 로봇) = 이름표.
 *  옛 12/03 03:46 규칙은 조를 보지 않고 임무 중만 이름표라 교대해도 작은 지도가 그대로였음(K-10~K-15 세로 쌓임은 대기조 점으로 그대로 막힘) */
export const miniTags = (all: readonly TileFacts[], sel: string, hov: string | null) => {
  const dots = mapDots(all, sel, hov);
  return new Set(all.filter((f) => !dots.has(f.x.id)).map((f) => f.x.id));
};
/** 작은 지도 이름표 자리(01:18 r0118: 가까운 K-02 · K-04 이름표가 겹침 · 서로 덮지 않게).
 *  x · y = 점 자리 px, w = 이름표 폭 추정(글자 7 px + 여백 12), 높이 19 px. 고른 로봇 먼저, 그다음 위쪽 점부터 놓는다.
 *  자리 차례: 점 위 → 점 아래 → 오른쪽 → 왼쪽 → 한 줄 더 위 · 아래 … 앞에 놓인 이름표와 겹치지 않는 첫 자리. dx · dy = 이름표 가운데의 점 기준 위치 */
export type LabelSpot = { dx: number; dy: number; dn: boolean };
/** box = 작은 지도 칸(x 는 가운데 기준 ±w/2 · y 는 0..h). 주면 이름표가 칸 밖으로 나가지 않게 위 · 아래 이름표는 안쪽으로 밀고, 칸 안 자리를 먼저 고름(reviewer 20:22) */
export function labelSpots(items: { id: string; x: number; y: number; w: number; first?: boolean }[], box?: { w: number; h: number }): Map<string, LabelSpot> {
  const H = 19, GAP = 2, EDGE = 3, put: { x: number; y: number; w: number }[] = [], out = new Map<string, LabelSpot>();
  const hit = (b: { x: number; y: number; w: number }) => put.some((o) => Math.abs(o.x - b.x) < (o.w + b.w) / 2 + GAP && Math.abs(o.y - b.y) < H + GAP);
  const order = [...items].sort((a, b) => Number(!!b.first) - Number(!!a.first) || a.y - b.y);
  for (const it of order) {
    const side = it.w / 2 + 10, tries: [number, number][] = [[0, -28], [0, 17], [side, 0], [-side, 0]];
    for (let k = 1; k <= 8; k++) tries.push([0, -28 - k * (H + GAP)], [0, 17 + k * (H + GAP)]);
    // 점이 몰려 위 · 아래 줄이 다 차면 옆 줄(오른쪽 · 왼쪽)로 한 칸씩 위아래(Codex 재검증 06:51 아래 가장자리 K-09 가 칸 밖으로 밀려 잘림)
    for (let k = 1; k <= 8; k++) tries.push([side, -k * (H + GAP)], [side, k * (H + GAP)], [-side, -k * (H + GAP)], [-side, k * (H + GAP)]);
    const lim = box ? box.w / 2 - EDGE - it.w / 2 : Infinity;
    const cand = tries.map(([dx, dy]): [number, number] => (dy !== 0 && box ? [Math.max(-lim, Math.min(lim, it.x + dx)) - it.x, dy] : [dx, dy]));   // 위 · 아래 이름표만 옆으로 밀어 넣음
    const inside = ([dx, dy]: [number, number]) => !box || (Math.abs(it.x + dx) + it.w / 2 <= box.w / 2 - EDGE + 0.5 && it.y + dy - H / 2 >= EDGE && it.y + dy + H / 2 <= box.h - EDGE);
    const free = ([dx, dy]: [number, number]) => !hit({ x: it.x + dx, y: it.y + dy, w: it.w });
    const over = ([dx, dy]: [number, number]) => put.filter((o) => Math.abs(o.x - it.x - dx) < (o.w + it.w) / 2 + GAP && Math.abs(o.y - it.y - dy) < H + GAP).length;
    // 칸 안 빈자리가 없으면: 칸 밖 빈자리보다 칸 안(가장 덜 겹치는 자리)을 고름 = 이름표가 잘리지 않음. 칸을 주지 않으면 옛 차례 그대로
    const inBox = box ? cand.filter(inside) : [];
    // 정해 둔 자리가 다 차면 칸 안을 3 px 간격으로 훑어 점에서 가장 가까운 빈자리(Codex 재검증 07:41 밀집 표본 K-06 · K-09 세로 4.5 · 6 px 겹침).
    // 그래도 없을 때만 가장 덜 겹치는 칸 안 자리
    const scan = (): [number, number] | undefined => {
      if (!box) return undefined;
      let best: [number, number] | undefined, bd = Infinity;
      for (let y = EDGE + H / 2; y <= box.h - EDGE - H / 2; y += 3) for (let x = -lim; x <= lim; x += 3) {
        const c: [number, number] = [x - it.x, y - it.y], d = c[0] * c[0] + c[1] * c[1];
        if (d < bd && free(c)) { best = c; bd = d; }
      }
      return best;
    };
    const [dx, dy] = cand.find((c) => inside(c) && free(c)) ?? scan() ?? (inBox.length ? inBox.reduce((a, c) => (over(c) < over(a) ? c : a)) : cand.find(free) ?? cand[0]);
    put.push({ x: it.x + dx, y: it.y + dy, w: it.w }); out.set(it.id, { dx, dy, dn: dy > 0 });
  }
  return out;
}
/** 옛 이름(시험): 점 아래로 내린 이름표 id */
export const labelsBelow = (items: { id: string; x: number; y: number; w: number }[]) => new Set([...labelSpots(items)].filter(([, s]) => s.dn).map(([id]) => id));
/** 서버 판 그림 어두운 판 색(로봇 탭 지도 칸 · 관제 작은 지도 같은 값): 회색으로 뺀 밝기 0 (벽) → #464e56 · 1 (빈 곳) → --paper #12161d · 미확인 회색은 그 사이 */
export const PLAN_DARK = <><feColorMatrix type="saturate" values="0" /><feComponentTransfer><feFuncR type="table" tableValues="0.2745 0.0706" /><feFuncG type="table" tableValues="0.3059 0.0863" /><feFuncB type="table" tableValues="0.3373 0.1137" /></feComponentTransfer></>;
/** 작은 지도 판(W52 · 팀장 11:21 「등록한 지도는 실제 지도 · 데모도 실제 로봇」): 고른 로봇의 위치 판, 없으면 가장 많은 로봇이 선 판. 실기 · 데모 · 시뮬 같은 규칙 */
export function miniBoard(all: { id: string; v: string | null | undefined }[], sel: string): string | null {
  const mine = all.find((x) => x.id === sel)?.v;
  if (mine) return mine;
  const n = new Map<string, number>(); for (const x of all) if (x.v) n.set(x.v, (n.get(x.v) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}
/** 서버 판 m → 작은 지도 칸 가운데 기준 px: 판 그림(width × height px)을 칸(w × h)에 들어가게 줄임(contain · 가운데) · toPixel 그대로. s = 줄인 비율 */
export function miniPx(v: Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>, w: number, h: number, x: number, y: number) {
  const s = Math.min(w / v.width, h / v.height), [px, py] = toPixel(v, x, y);
  return { dx: (px - v.width / 2) * s, dy: (py - v.height / 2) * s, s };
}
/** 작은 지도 경로선(팀장 11:32 · 지도 보기 routeLines 와 같은 자료 · 같은 끝내기 규칙): 임무 경로 지점 가운데 이 판(map_version_id) 위 것만 이어 그음.
 *  판이 다른 지점에서 끊고 다시 시작 · 두 점이 못 되는 줄은 뺌. 반환 = 칸 가운데 기준 px 줄들 */
export function miniRoute(r: Route | undefined, v: Pick<MapVersion, 'id' | 'width' | 'height' | 'resolution' | 'origin'>, w: number, h: number): { dx: number; dy: number }[][] {
  return routePx(r, (id) => id === v.id, (x, y) => miniPx(v, w, h, x, y));
}
/** 작은 지도 3D Top 그림(top_dark · top_light 400 × 250 · W103 팀장 20:18 「경로만 더하라」) 위 자리: 점과 같은 식(sitePose · toMapPx × 0.125 · 칸 비율 k). 칸 가운데 기준 px */
export const miniTopPx = (x: number, y: number, k: number) => { const [px, py] = toMapPx(x, -y); return { dx: (px * 0.125 - 200) * k, dy: (py * 0.125 - 125) * k }; };
/** 경로 지점 → 칸 px 줄들(on = 그릴 판 id 인가 · px = 판 m → 칸 가운데 기준 px). 판이 다른 지점에서 끊고 다시 시작 · 두 점이 못 되는 줄은 뺌 */
export function routePx(r: Route | undefined, on: (versionId: string) => boolean, px: (x: number, y: number) => { dx: number; dy: number }): { dx: number; dy: number }[][] {
  if (!r || !('wps' in r)) return [];
  const wps = [...r.wps];
  if (r.finish?.mode === 'RETURN_TO_START' && wps.length) wps.push(wps[0]); else if (r.finish?.mode === 'GO_TO' && r.finish.target) wps.push(r.finish.target as typeof wps[number]);
  const out: { dx: number; dy: number }[][] = []; let cur: { dx: number; dy: number }[] | null = null;
  for (const p of wps) {
    if (!on(p.map_version_id) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { cur = null; continue; }
    if (!cur) { cur = []; out.push(cur); }
    const q = px(p.x, p.y); cur.push({ dx: q.dx, dy: q.dy });
  }
  return out.filter((l) => l.length >= 2);
}
const miniSeen = new Map<string, MapVersion | null>();   // 판 id → 받은 판(null = 묻는 중)
function useMiniVersion(id: string | null) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!id || miniSeen.has(id)) return;
    let live = true; miniSeen.set(id, null);
    api.version(id).then((v) => { miniSeen.set(id, v); if (live) bump((n) => n + 1); }, () => { miniSeen.delete(id); });
    return () => { live = false; };
  }, [id]);
  return id ? miniSeen.get(id) ?? null : null;
}
export const resetMiniVersions = () => miniSeen.clear();
function Mini({ all, sel, boards, toMap, routes }: { all: TileFacts[]; sel: string; boards: Set<string>; routes?: Map<string, Route | undefined>; toMap?: (from: DOMRect, focus: string) => void }) {
  // 칸 너비(잰 값 · 못 재면 400). 칸이 400 px 보다 좁으면 바탕 그림(400×250)과 점을 같은 비율 k 로 줄임(조정 20:46 · 358 대 400). 칸만 바뀌어도 다시 잼(ResizeObserver)
  const box = useRef<HTMLDivElement>(null), [bw, setBw] = useState(0);
  // 작은 지도 고름(팀장 11/30 03:25 · 03:37): 한 번 = 로봇 카드처럼 초록 테두리 + 지도 안 오른쪽 아래 태그 · 잡힌 채 한 번 더(또는 더블 클릭) = 지도 보기. 칸 밖을 누르면 풂
  const pane = useRef<HTMLDivElement>(null), [armed, setArmed] = useState(false), [hov, setHov] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const off = (e: PointerEvent) => { if (!pane.current?.contains(e.target as Node)) setArmed(false); };
    document.addEventListener('pointerdown', off, true); return () => document.removeEventListener('pointerdown', off, true);
  }, [armed]);
  useLayoutEffect(() => {
    const m = () => setBw(box.current?.clientWidth ?? 0); m(); addEventListener('resize', m);
    const o = typeof ResizeObserver === 'function' && box.current ? new ResizeObserver(m) : null; if (o && box.current) o.observe(box.current);
    return () => { removeEventListener('resize', m); o?.disconnect(); };
  }, []);
  const W = bw || 400, k = Math.min(1, W / 400);
  // 판 = 등록 판 그림 · 판 좌표 · 축척 그대로(W52 · 데모 현장도 시안 공장 그림 · 시안 변환 없음). 그 판 위 로봇만 점
  // 등록 판 그림(현장 꼴 아닌 판)은 실기 로봇 위치일 때만(mai 20:45 · GATE 3d2468c3). 데모 · 시뮬은 현장 판(boards) 위치만 판 고르기에 넣음 = 그 밖 판이면 3D Top 바탕 · 그 점은 그리지 않음(Top 에 자리가 없음).
  // 단, 고른 시뮬 로봇이 3D 모형 세계 판(지형 코스처럼 점유 그림이 거의 빈 판)에 있으면 그 판의 위에서 본 그림(thumbnail · 판 px 그대로 · 로봇 탭 지도 칸과 같은 그림) 위에 점(12/03 K-10 「작은 지도에 없음」 · 조정 04:39)
  const real = (f: TileFacts) => !f.demo && !f.sim, simSel = all.find((f) => f.sim && f.x.id === sel);
  const vid0 = miniBoard(all.map((f) => { const b = onMap(locOf(f))?.map_version_id; return { id: f.x.id, v: b && (real(f) || boards.has(b) || f === simSel) ? b : null }; }), sel), v0 = useMiniVersion(vid0), [miss, setMiss] = useState('');
  const model = !!v0 && !!v0.model_sha256 && v0.source !== 'SLAM' && !factoryFrame(v0) && !isSiteBoard(v0);
  const simOnly = !!vid0 && !!simSel && !all.some((f) => real(f) && onMap(locOf(f))?.map_version_id === vid0);   // 고른 시뮬 때문에만 고른 판
  const vid = simOnly && !!v0 && !model && !boards.has(vid0!) && !isSiteBoard(v0) ? null : vid0;   // 모형 없는 판의 시뮬은 예전처럼 판 없음(3D Top · 점 · 경로 없음)
  // 작은 지도 판이 현장 판(boards · 공장 꼴)이거나 판이 없으면 원래 3D Top 그림(u5.css .mini 바탕 · 점 · 경로 = 시안 변환 · W103 팀장 20:18). 다른 등록 판만 W52 판 그림. 점 · 경로는 두 쪽 다 그 판 위 것만
  // 3D Top 그림 위에 그릴 판. 데모 현장(시뮬 월드)의 층이어도 3D 모형 세계 판(지형 코스 · 판 꼴이 공장과 다름)은 Top 그림에 자리가 없어 제 그림으로(12/04 실측: K-10 판이 demoBoards 에 들어 점이 칸 밖으로 빠짐)
  const onTop = (id: string | null | undefined) => !!id && !(model && id === v0?.id) && (boards.has(id) || (!!v0 && id === v0.id && isSiteBoard(v0)));
  const top = !vid || onTop(vid), v = top ? null : v0;
  const [, light] = useTheme();
  const photo = useSiteTop(light, top, true);
  const miniStyle = {
    backgroundImage: !photo ? 'none' : photo.endsWith('.webp') ? `url("${photo}")` : undefined,
    ...(top && k < 1 ? { backgroundSize: `${Math.round(400 * k)}px ${Math.round(250 * k)}px` } : {}),
  };
  const BH = 250, fit = v ? Math.min(W / v.width, BH / v.height) : 0, iw = v ? v.width * fit : 0, ih = v ? v.height * fit : 0, dark = !!v && !model && !(typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light');
  const at = (f: TileFacts) => { if (top) { const l = onMap(locOf(f)), p = l && l.map_version_id === vid ? sitePose(l) : null; return p ? miniTopPx(p.x, -p.z, k) : null; } const l = onMap(locOf(f)); if (!v || !l || l.map_version_id !== v.id || l.x == null || l.y == null) return null; const q = miniPx(v, W, BH, l.x, l.y); return { dx: q.dx, dy: q.dy }; };   // 칸 가운데 기준 px
  // 고를 때도 확대 · 이동 없이 그림 한 장 전체 · 고른 점만 강조(팀장 02:03 · 00:33 의 2 배 확대를 뺌)
  const pos = (q: { dx: number; dy: number }) => ({ x: Math.round(q.dx), y: Math.round(125 + q.dy) });
  const kindOf = (f: TileFacts) => (f.sim ? 'sim' : f.level === 'bad' || f.level === 'crit' ? 'r' : f.level === 'warn' || f.lostNow ? 'o' : '');
  const sorted = [...all].sort((a, b) => a.x.name.localeCompare(b.x.name, 'ko', { numeric: true }));
  // 이름표는 miniTags 로봇만(대기 = 점) · 점이나 이름을 누르면 그 로봇을 고름(타일 · 오른쪽 정보 칸과 같은 고름 · 한 번 더 = 풂)
  const seen = (q: { dx: number; dy: number } | null) => { if (!q) return null; const p = pos(q); return top ? (Math.abs(p.x) <= Math.min(W / 2, 200 * k) && Math.abs(p.y - 125) <= 125 * k ? p : null) : Math.abs(p.x) <= iw / 2 + 0.5 && Math.abs(p.y - 125) <= ih / 2 + 0.5 ? p : null; };   // 판 그림(가운데 iw × ih) 밖 점은 점도 이름표도 그리지 않음(Codex P2 · 칸 여백에 그리지 않음)
  const tags = miniTags(all, sel, hov);
  const spots = labelSpots(sorted.flatMap((f) => { const p = tags.has(f.x.id) && seen(at(f)); return p ? [{ id: f.x.id, ...p, w: f.x.name.length * 7 + 12, first: f.x.id === sel }] : []; }), { w: W, h: 250 });
  const dots = sorted.flatMap((f) => {
    // 작은 지도 판(miniBoard)의 위치만: 판 id 가 다르거나 없으면 그리지 않음(엉뚱한 자리보다 뺌). 서버 판 m → 판 그림 px = toPixel × 줄인 비율(miniPx · 실기 · 데모 같음)
    const p = seen(at(f));
    if (!p) return [];
    const left = `calc(50% + ${p.x}px)`, top = `${p.y}px`;
    const kind = kindOf(f), me = f.x.id === sel;
    const press = pickPress(f.x.id, me, () => {});
    const choose = { onClick: (e: { detail: number; stopPropagation: () => void }) => { e.stopPropagation(); press.onClick(e); }, onDoubleClick: (e: { stopPropagation: () => void }) => e.stopPropagation() };   // 두 번 = 고름 그대로(지도 보기로 가지 않음)
    const over = { onPointerEnter: () => setHov(f.x.id), onPointerLeave: () => setHov((h) => (h === f.x.id ? null : h)) }, sp = spots.get(f.x.id);
    return [<i key={f.x.id} className={`dotm ${kind}${sel ? (me ? ' sel' : ' dim') : ''}`} style={{ left, top }} data-walk={f.walk ? '1' : undefined} data-dot={f.x.id} {...choose} {...over}></i>,
      sp && <span key={`${f.x.id}-l`} className={`dotl at${me ? ' sel' : ''}${sp.dn ? ' dn' : ''}`} style={{ left: `calc(50% + ${p.x + sp.dx}px)`, top: `${p.y + sp.dy}px` }} translate="no"
        role="button" tabIndex={0} aria-pressed={me} data-dot-label={f.x.id} {...choose} {...over}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); controlPick.set(me ? '' : f.x.id); } }}>{f.x.name}</span>];
  });
  return <div className={armed ? 'pane minisel' : 'pane'} ref={pane} data-mini-sel={armed || undefined} style={{ padding: '10px' }}><div className="row" style={{ justifyContent: 'space-between', padding: '4px 6px 10px' }}><span className="ttl" style={{ fontSize: '17px' }}>작은 지도</span><span className="mu2" style={{ fontSize: '12.5px' }} data-mini-guide>{toMap ? '두 번 누르면 지도 보기' : sel ? '선택한 로봇 강조' : '점 = 로봇 · 점선 = 시뮬'}</span></div><div className="mini" ref={box} style={miniStyle} data-mini-board={(top ? vid : v?.id) ?? ''} data-mini-top={top || undefined} role={toMap ? 'button' : undefined} tabIndex={toMap ? 0 : undefined} aria-label={toMap ? '작은 지도 · 두 번 누르면 지도 보기' : undefined} data-to-map={toMap ? '' : undefined}
    onClick={toMap && ((e) => { if (e.detail >= 2) return; if (!armed) { setArmed(true); return; } toMap(e.currentTarget.getBoundingClientRect(), sel); })}
    onDoubleClick={toMap && ((e) => toMap(e.currentTarget.getBoundingClientRect(), sel))} onKeyDown={toMap && ((e) => { if (e.key === 'Enter') toMap(e.currentTarget.getBoundingClientRect(), sel); })}>{v && miss !== v.id && <>{dark && <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden><filter id="u5-mini-d" colorInterpolationFilters="sRGB">{PLAN_DARK}</filter></svg>}
      <img src={model && v0?.model_sha256 ? api.mapThumbUrl(v.id, v0.model_sha256) : api.imageUrl(v.id)} alt="" data-mini-img={v.id} data-mini-model={model || undefined} onError={() => setMiss(v.id)} style={{ position: 'absolute', left: `${((W - iw) / 2).toFixed(1)}px`, top: `${((BH - ih) / 2).toFixed(1)}px`, width: `${iw.toFixed(1)}px`, height: `${ih.toFixed(1)}px`, filter: dark ? 'url(#u5-mini-d)' : undefined, pointerEvents: 'none' }} /></>}
    {(top || v) && <svg width={W} height={BH} viewBox={`0 0 ${W} ${BH}`} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} aria-hidden data-mini-routes>
      {sorted.flatMap((f) => (v ? miniRoute(routes?.get(f.x.id), v, W, BH) : routePx(routes?.get(f.x.id), (id) => id === vid, (x, y) => miniTopPx(x, y, k))).map((l, i) => <polyline key={`${f.x.id}-${i}`} points={l.map((p) => `${(W / 2 + p.dx).toFixed(1)},${(BH / 2 + p.dy).toFixed(1)}`).join(' ')}
        fill="none" stroke="#00c389" strokeOpacity={sel && f.x.id !== sel ? 0.35 : 0.85} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" data-mini-route={f.x.id} />))}</svg>}
    {dots}</div></div>;
}

/** 최근 경고 = 주의가 필요한 로봇(기존 관제 needs · 관절 온도 · 끊김)에서 경보 칸에 나온 로봇을 뺀 것. 시각 = 받은 시각(발생 시각 필드 없음) · 모르면 칸을 접음 */
const TONE_COL: Record<string, string> = { ok: 'var(--u5-ok)', warn: 'var(--u5-amb)', bad: 'var(--u5-red)' };
/** 최근 경고 시각(팀장 21:24): 끊김 = 마지막 받은 시각, 정지 잠금 = 서버 status_since(그 잠금에 붙은 값일 때), 아니면 화면을 열 때 이미 경고면 «이어진 상태», 받는 동안 새로 생긴 경고는 그때 시각 */
type Since = Map<string, { alert: boolean; at: string | null }>;
const CARRY = '이어진 상태';
function trackSince(seen: Since, all: TileFacts[]) {
  for (const f of all) {
    if (f.lostNow || f.x.unknown || !stateOf(f.x)) continue;   // 첫 state 전(목록 값만) · 끊긴 동안은 세지 않음 = 처음 받은 state 가 이미 경고면 «이어진 상태»
    const a = f.alert, p = seen.get(f.x.id);
    seen.set(f.x.id, { alert: a, at: !a ? null : !p ? CARRY : p.alert ? p.at : new Date().toTimeString().slice(0, 5) });
  }
}
function alertAt(f: TileFacts, seen: Since): { t: string; title: string } | null {
  const s = f.x.statusSince;
  if (!f.lostNow && f.x.online && f.x.status === 'STOP_LATCHED' && s?.status === 'STOP_LATCHED') { const t = hm(s.at); if (t) return { t, title: `잠금 시작 ${t}` }; }
  const e = !f.lostNow && f.x.online ? seen.get(f.x.id) : undefined;
  if (e?.at) return { t: e.at, title: e.at === CARRY ? CARRY : `받은 시각 ${e.at}` };
  const t = hm(f.x.seenAt); return t ? { t, title: `받은 시각 ${t}` } : null;
}
function Recent({ list, pick, open, seen }: { list: TileFacts[]; pick: (id: string) => void; open: (id: string) => void; seen: Since }) {
  return <div className="pane" style={{ padding: '16px 18px 6px', flex: '1', overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 }} aria-label="최근 경고"><div className="row" style={{ justifyContent: 'space-between', marginBottom: '4px' }}><span className="ttl" style={{ fontSize: '17px' }}>최근 경고</span><a href="#/history" style={{ color: 'inherit', textDecoration: 'none' }}><span className="mu2" style={{ fontSize: '12.5px' }}>기록 탭에서 모두 보기</span></a></div>
    {/* 칸에 다 들어가지 않는 줄은 반쯤 잘려 보이지 않게 옆 칸으로 넘겨 숨김(시안: 온전한 줄만) · 모두는 기록 탭 */}
    <div className="alist">{list.map((f) => { const red = f.level === 'bad' || f.level === 'crit', at = alertAt(f, seen), joint = f.byTemp && !!f.hot;   // 관절 제목은 단계가 온도에서 왔을 때만(정지 잠금 등 다른 경고에 관절 이름을 붙이지 않음)
      if (f.incident) return <a className="al" key={f.x.id} data-alert={f.x.id} data-demo-recent={f.incident.id}
        href={incidentLink(f.incident)} style={{ color: 'inherit' }}>
        <span style={{ color: red ? 'var(--u5-red)' : 'var(--u5-amb)' }}>{I(18, joint ? IC.temp : IC.warn)}</span>
        <div>{incidentText(f.incident)}</div><time data-alert-at>{hm(f.incident.at)}</time>
      </a>;
      const head = joint ? `관절 ${HEAT_WORD[heatStage(f.hot!.t, lyingNow(f.x), restNow(f.x))!]}` : f.lostNow ? '연결 끊김' : f.why;
      const sub = joint ? (f.say ? HEAT_SAY.rest : f.why) : f.lostNow ? `${f.place ? `${f.place.replace(' (마지막 위치)', '')} · ` : ''}다시 연결 중` : f.mission?.name ?? (f.why.startsWith(stText(f.x)) ? '' : stText(f.x));   // 제목이 이미 상태 글이면(정지 잠금) 덧말은 비움 · 시각은 오른쪽 칸만(21:56 · 같은 줄에 «이어진 상태» 두 번 나오던 것)
      return <div className="al" key={f.x.id} data-alert={f.x.id} role="button" tabIndex={0} onClick={() => pick(f.x.id)} onDoubleClick={() => open(f.x.id)}><span style={{ color: red ? 'var(--u5-red)' : 'var(--u5-amb)' }}>{I(18, joint ? IC.temp : f.lostNow ? IC.wifi : IC.warn)}</span><div><span translate="no">{f.x.name}</span> {head}<small>{sub}</small></div>{at && <time data-alert-at title={at.title}>{at.t}</time>}</div>; })}</div>
  </div>;
}
const m1 = (v: number | null) => (v == null ? '' : v.toFixed(1));
const hms = (at: string) => new Date(at).toTimeString().slice(0, 8);
/** 고른 로봇 상세 = GET /robots/{id}(옛 로봇 탭 서랍과 같은 요청). 담당이 바뀌면 다시 받고, 늦게 온 옛 답은 버린다. 404 = 목록을 다시 받음 */
function useDetail(id: string, owner: string, cancel: AbortSignal | undefined, refresh: () => void) {
  const [got, setGot] = useState<RobotSummary | null>(null), [err, setErr] = useState(''), gen = useRef(0);
  useEffect(() => {
    const g = ++gen.current; setErr('');
    if (isFake(id)) return;   // 가짜 로봇은 서버에 묻지 않음
    api.robot(id, cancel).then((r) => { if (g === gen.current) setGot(r); }, (e: ApiFail) => {
      if (g !== gen.current || e.code === 'CANCELED') return;
      if (e.status !== 404) return setErr(`상세를 받지 못했습니다. ${e.message}`);
      setErr('이 로봇을 찾을 수 없습니다. 지워졌을 수 있어 목록을 다시 받습니다.'); refresh();
    });
  }, [id, owner]);
  return { got: got?.id === id ? got : null, err };
}
/** 선택 칸(u5_2): 임무 · 위치 · 모드 · 조종. 상세(GET /robots/{id}) 값, 실시간 state 가 있으면 그것이 앞선다 */
function Picked({ f, open, me, cancel, refresh, cells = false }: { f: TileFacts; open: () => void; me: string; cancel?: AbortSignal; refresh: () => void; cells?: boolean }) {
  useRt();
  const { got, err } = useDetail(f.x.id, f.x.owner, cancel, refresh), hidden = f.x.unknown === 'summary';
  const s = hidden ? null : rt.get(f.x.id).state, loc = s ? s.location : got?.location ?? null;
  const run = got?.current_run, runText = run?.returning ? [run.scenario_name, '복귀 중'].filter(Boolean).join(' · ') : run ? [run.scenario_name, RUN[run.status] ?? run.status, `할 일 ${run.progress.done} / ${run.progress.total}`].filter(Boolean).join(' · ') : f.mission ? `${f.mission.name}${f.mission.total ? ` · 할 일 ${f.mission.done} / ${f.mission.total}` : ''}` : '진행 중인 임무가 없습니다';
  const lease = got?.lease, held = rt.get(f.x.id).holder;
  const who = held ? (held.id === me ? '나' : held.name) : lease ? (lease.holder_type === 'RUN' ? '임무' : lease.user ? (lease.user.id === me ? '나' : lease.user.display_name) : '') : '0 명';   // 아무도 안 쥠 = 개수(팀장 빈 칸 규칙 · 「없음」 금지 · 12/03 검증 t05-mini)
  return <div className="pane" style={{ padding: '18px 18px 18px' }} data-picked><div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl" translate="no" style={{ minWidth: 0, overflowWrap: 'anywhere' }} data-picked-name>{f.x.name}</span></div>
    <div className="kv"><span>임무</span><b data-k="임무" style={{ fontWeight: 'inherit' }}>{hidden ? '확인 안 됨' : runText}</b><span>위치</span><b data-k="위치" style={{ fontWeight: 'inherit' }}>{hidden ? '확인 안 됨' : f.place && !f.place.startsWith('위치 ') ? f.place /* 시안 u5_2: 자리 이름(타일과 같은 값) · 없으면 좌표 */ : loc && loc.x != null && loc.y != null ? `x ${m1(loc.x)} m · y ${m1(loc.y)} m (${hms(loc.updated_at)})` : '위치 없음'}</b><span>모드</span><b data-k="모드" style={{ fontWeight: 'inherit' }}>{f.mode}</b><span>조종</span><b data-k="조종" style={{ fontWeight: 'inherit' }}>{hidden ? '확인 안 됨' : who}</b></div>
    {f.stop ? <p className="mu2" role="status" style={{ fontSize: '12.5px', marginTop: '14px', lineHeight: '1.5', color: TONE_COL[f.stop.tone] }} data-stop-line={f.stop.tone}>{f.stop.text}</p>
      : err ? <p className="mu2" role="alert" style={{ fontSize: '12.5px', marginTop: '14px', lineHeight: '1.5' }} data-detail-err>{err}</p>
      : <p className="mu2" style={{ fontSize: '12.5px', marginTop: '14px', lineHeight: '1.5' }}>두 번 누르면 로봇 탭</p>}
    {cells && <div style={{ marginTop: '14px' }} data-picked-cells><Sts f={f} /></div>}
    {isFake(f.x.id) ? <div className="btns openb" style={{ height: '46px', marginTop: '12px', fontSize: '14px', opacity: 0.45, cursor: 'not-allowed' }} role="button" aria-disabled="true" tabIndex={-1} data-fake-block>{I(17, IC.dog)}가짜 로봇은 열 수 없습니다</div>
      : <div className="btns openb" style={{ height: '46px', marginTop: '12px', fontSize: '14px' }} role="button" tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter') open(); }}>{I(17, IC.dog)}로봇 열기</div>}</div>;
}
function Alarm({ f, stop, open }: { f: TileFacts; stop?: (id: string) => void; open: () => void }) {
  const press = stop ? { 'data-stop-press': '', onPointerDown: (e: { button: number }) => { if (e.button === 0) stop(f.x.id); }, onClick: (e: { detail: number }) => { if (!e.detail) stop(f.x.id); } } : {};
  const st = (f.hot && heatStage(f.hot.t, lyingNow(f.x), restNow(f.x))) || 'crit';   // 경보 칸은 위험 · 보호 동작에만 뜸
  return <div className="pane abox" style={{ padding: '18px' }} data-alarm={f.x.id}><div className="row" style={{ gap: '10px', color: 'var(--u5-red)' }}>{I(22, IC.warn)}<span className="ttl" style={{ fontSize: '18px', color: 'var(--u5-red)' }}>경보 · <span translate="no">{f.x.name}</span> {`관절 ${HEAT_WORD[st]}`}</span></div>
    {/* 옛 글(로봇이 스스로 서지 않는다는 뜻)은 틀림(실기 Go2 X 79 °C 과열 보호로 엎드림 · 팀장 11/30 12:54) → 단계 글(heatStage) */}
    <p style={{ fontSize: '14px', lineHeight: '1.55', marginTop: '10px', color: '#ffffff' }}>{f.hot ? `${heatGroup(f.hots)?.line ?? ''} · ` : ''}{HEAT_SAY[st]}</p>
    <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>{stop && <div className="rstop" style={{ flex: '1' }} role="button" tabIndex={0} aria-label={`${f.x.name} 정지`} {...press}>{I(18, IC.stop)}{f.x.name} 정지</div>}<div className="btns k5open" style={{ flex: '1', height: '52px', fontSize: '14px' }} role="button" tabIndex={0} onClick={open}>{I(17, IC.dog)}로봇 탭에서 보기</div></div></div>;
}

// ── 화면 ──────────────────────────────────────────────────
/** 데모 표시 스위치 기억(서버 조직 설정을 못 받을 때 · 운영자가 이 화면에서만 끌 때). 못 읽으면 켬 */
const DEMO_KEY = 'fh-control-demo';
const demoShown = () => { try { return localStorage.getItem(DEMO_KEY) !== '0'; } catch { return true; } };
const keepDemo = (on: boolean) => { try { localStorage.setItem(DEMO_KEY, on ? '1' : '0'); } catch { /* 저장 불가 */ } };
/** 관제에서 고른 보기(타일 · 지도). 다른 탭에 갔다 돌아와도 그대로(app-lx 14:49 · 이 탭을 연 동안 · 새로 고침이면 타일) */
export const fleetView: { v: 'tiles' | 'map'; who?: string } = { v: 'tiles' };
onAuthEnd(() => { fleetView.v = 'tiles'; fleetView.who = undefined; });   // 로그아웃 · 세션 끝 → 다음 로그인은 타일(reviewer af445168 낮음)
export function Control5(c: Ctx & { stop?: (id: string) => void; mayStop?: (id: string) => boolean }) {
  useRt();
  const incidents = useContext(DemoIncidents);
  const me = c.user.id, admin = c.user.role === 'ORG_ADMIN';
  // 작은 지도 → 지도 보기(팀장 11-28 17:23 · 시안 밖): 작은 지도 칸 자리에서 큰 지도 자리로 자라며 넘어가고, 3D 첫 시점은 위에서 본 틀에서 시안 시점으로 내려앉음
  const [from, setFrom] = useState<DOMRect | null>(null), [focus, setFocus] = useState(''), [home, setHome] = useState(0);
  // 전체 보기: 지도 보기 안이면 지금 카메라에서 전체 시점으로 날아감(컷 없음 · 팀장 03:20), 밖이면 지도 보기를 새로 엶
  const [homeTick, setHomeTick] = useState(0);
  const [turn, setTurn] = useState<{ start: number; from: number | null }>({ start: 0, from: null });
  const [small, setSmall] = useState(false);
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef<number>();
  const wallWindow = useRef<HTMLDivElement>(null);
  const lastWheel = useRef(-Infinity);
  const clearNotice = useCallback(() => { window.clearTimeout(noticeTimer.current); setNotice(''); }, []);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);
  const resetTurn = () => { setTurn({ start: 0, from: null }); clearNotice(); };
  const finishTurn = () => setTurn((t) => t.from === null ? t : { ...t, from: null });
  const toHome = () => { if (view === 'map') { setHomeTick((k) => k + 1); return; } setFrom(null); setFocus(''); setHome((k) => k + 1); setView('map'); };   // 전체 보기 = 지도 보기 첫 시점(무리 가운데) · 지도 보기 안 단추(팀장 02:21)
  const [pick, setPick] = useState<Group[]>([]), flip = (g: Group) => { resetTurn(); setPick((p) => (p.includes(g) ? p.filter((x) => x !== g) : [...p, g])); };
  const [view, setViewNow] = useState<'tiles' | 'map'>(() => fleetView.who === me ? fleetView.v : 'tiles');
  const setView = (v: 'tiles' | 'map') => {
    fleetView.v = v;
    fleetView.who = me;
    setViewNow(v);
    if (v === 'map') { finishTurn(); clearNotice(); }
  };
  const [scope, setScope] = useState<'all' | 'mine'>(admin ? 'all' : 'mine');
  const [front, setFront] = useState<Face>(null), [demo, setDemoNow] = useState(demoShown);
  // 데모 표시 = 조직 설정 show_demo_label(서버 값이 앞섬 · 못 받으면 이 브라우저 기억). 총괄이 바꾸면 PATCH, 실패하면 되돌림
  useEffect(() => { let live = true; api.settings(c.cancel).then((o) => { if (live && typeof o.show_demo_label === 'boolean') setDemoNow(o.show_demo_label); }, () => {}); return () => { live = false; }; }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const setDemo = (on: boolean) => { setDemoNow(on); keepDemo(on); if (admin) api.saveSettings({ show_demo_label: on }, c.cancel).catch(() => { setDemoNow(!on); keepDemo(!on); }); };
  const sel = useControlPick();
  useEffect(() => () => controlPick.set(''), []);
  const t = useTree(c.cancel), av = useAvail(c.cancel);
  const fake = fakeCount(), robots = fake ? [...c.robots, ...fakeRobots(fake, c.robots)] : c.robots;
  const site = useSiteBoards(robots.flatMap((x) => { const v = locOf({ x } as TileFacts)?.map_version_id; return v ? [v] : []; }));
  const boards = useMemo(() => new Set([...demoBoards(t.tree), ...site]), [t.tree, site.join(',')]);   // eslint-disable-line react-hooks/exhaustive-deps
  const objects = useSiteObjects(boards, t.tree);   // 현장 판 시뮬 물체(23): 지도 보기 · 타일 뒤 2 m 현장에 같은 점선 상자
  useEffect(() => { tileGl().setObjects(objects); }, [JSON.stringify(objects)]);   // eslint-disable-line react-hooks/exhaustive-deps
  const places = useMemo(() => new Map(floorsOf(t.tree).map((p) => [p.floor.id, `${p.building.name} ${floorName(p.floor.name)}`])), [t.tree]);
  const list = scope === 'mine' ? robots.filter((x) => x.owner === me) : robots;
  const every = order(list.map((x) => facts(x, me, places, av?.get(x.id), incidents.find((event) => event.robot_id === x.id))));
  const all = every;   // 데모 표시 끔 = 「데모」 칩만 끔 · 데모 로봇은 타일 · 지도 · 수에 실기처럼 그대로(W52 · 팀장 11:21 「데모도 실제 로봇」 · 설정 글 「끄면 표시만 사라지고」)
  const seen = useRef<Since>(new Map()).current; trackSince(seen, all);
  useEffect(() => { if (sel && !all.some((f) => f.x.id === sel)) controlPick.set(''); });
  const see = (s: 'all' | 'mine') => { if (s !== scope) { controlPick.set(''); resetTurn(); setScope(s); } };
  const open = (id: string) => { if (isFake(id)) return; c.pick(id); c.go('fleet'); };   // 가짜 로봇은 로봇 탭(쓰기 단추)으로 보내지 않음
  const shown = all.filter((f) => inGroups(f, pick)), none = pick.length > 0 && !shown.length;   // 필터: 타일 · 작은 지도 · 지도 보기에만(경고 목록은 전체)
  // 지도 보기 동선(u5_3 재검): 보이는 로봇 가운데 지금 임무 중인 로봇의 배정 시나리오 경로 · 타일 보기 작은 지도도 같은 자료(팀장 11:32 · W52). 지도 보기 스위치 = 「동선 겹쳐 보기」
  const [lineOn, setLineOn] = useState(true), runRoutes = useRunRoutes(shown, c.cancel);   // 지도 보기 · 작은 지도 경로선(팀장 11:32) 같은 자료
  const lines = [...runRoutes].flatMap(([id, r]) => routeLines(id, r, boards));   // 지도 보기 현장 판 위 지점만(로봇 점 mapPose 와 같은 판 규칙)
  const wall = wallOrder(shown), pageSize = small ? SMALL_WALL_MAX : WALL_MAX;
  // 장 = 조 묶음(wallBlocks). 크게 = 한 장에 한 묶음, 작게 = 한 장에 두 묶음
  // 교대 · 인수인계 때 받은 로봇은 내준 로봇 자리로, 나머지는 제자리(useSeats · mai 12/04 05:01)
  const shiftOf = new Map(wall.map((f) => [f.x.id, f.x.shiftGroup])), seats = useSeats(wallLines(wall), shiftOf);
  const blocks = splitBlocks(wallBlocks(wall, WALL_MAX, seats), pick.length > 0 && wall.length <= 2 && !small), per = small ? 2 : 1;
  const pageTotal = Math.max(1, Math.ceil(blocks.length / per));
  const hasTiles = view === 'tiles' && wall.length > 0;
  const start = turn.start < pageTotal * pageSize ? turn.start : Math.max(0, (pageTotal - 1) * pageSize);
  const page = Math.floor(start / pageSize);
  const leaving = turn.from !== null && turn.from < pageTotal && turn.from !== page ? turn.from : null;
  const moving = leaving !== null;
  const direction = leaving !== null && leaving > page ? 'up' : 'down';
  // 필터 수 = 지금 쪽(조) 로봇(FIX-LIST 다듬기 3 · C53): 타일 보기는 지금 장의 타일 수와 합이 같게. 필터를 고른 동안은 지금 장의 조 전체(고르지 않은 칩도 수가 남게) · 지도 보기는 모두
  const onPage = blocks.slice(page * per, page * per + per).flatMap((b) => b.robots);
  const whole = wallBlocks(wallOrder(all)), wholePages = Array.from({ length: Math.ceil(whole.length / per) }, (_, i) => whole.slice(i * per, i * per + per).flatMap((b) => b.robots));
  const base = view !== 'tiles' || !wall.length ? all : !pick.length ? onPage
    : wholePages.filter((g) => g.some((f) => onPage.includes(f))).flat();   // 고른 동안: 지금 보이는 타일이 든 (거르기 전) 장의 로봇
  const n = (f: (x: TileFacts) => boolean) => base.filter(f).length;
  // 교대 · 인수인계(서버 shift_group 바뀜) 때 타일이 순간 바뀌지 않고 자리를 옮겨 간다(팀장 12/04 04:23 · wallflip)
  useWallFlip(wallWindow, `${view}|${small ? 1 : 0}|${page}|${scope}|${pick.join(',')}`, shiftOf, !moving);
  useEffect(() => {
    if (turn.start !== start || (turn.from !== null && !moving)) setTurn({ start, from: null });
  }, [turn, start, moving]);
  const turnBy = useCallback((offset: number, showReason: boolean) => {
    if (moving) return;
    const to = page + offset;
    if (to < 0 || to >= pageTotal) {
      if (!showReason) return;
      window.clearTimeout(noticeTimer.current);
      setNotice(pageTotal === 1 ? '로봇이 한 조에 모두 있습니다.' : offset < 0 ? '첫 조입니다.' : '마지막 조입니다.');
      noticeTimer.current = window.setTimeout(clearNotice, 2200);
      return;
    }
    clearNotice();
    setTurn((t) => t.from === null ? { start: to * pageSize, from: page } : t);
  }, [moving, page, pageSize, pageTotal, clearNotice]);
  useEffect(() => {
    const el = wallWindow.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      const fresh = e.timeStamp - lastWheel.current > 180;
      lastWheel.current = e.timeStamp;
      if (fresh) turnBy(Math.sign(e.deltaY), false);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [hasTiles, turnBy]);
  // 크게는 한 조에 보이는 대수로 카드 아래 네 칸을 정한다.
  // 작게(시안 A)는 칸마다 네 칩을 늘 보임(줄인 꼴 · 값만). 크게는 한 조에 보이는 대수로 정함
  const cells = small || cellsOn(Math.min(wall.length, pageSize)), split = pick.length > 0 && wall.length <= 2;
  const largeGrid = wallGridFor(Math.min(wall.length, WALL_MAX), split);
  const drop = 0;
  const picked = all.find((f) => f.x.id === sel), crit = all.find((f) => f.level === 'crit');
  const faceTo = faceNext(front, wall.some((f) => f.onRun));
  // 한 묶음(조 머리 + 칸). 크게 = 한 장에 한 묶음(8 칸), 작게 = 한 장에 두 묶음(시안 A · 근무조 8 + 대기조 8 · 4 열 × 2 줄씩). 머리 이름 = 그 묶음의 조(wallBlocks)
  const block = (group: TileFacts[], shift: 'duty' | 'rest' | 'both', out: boolean) => {
    const g = small ? { cols: SMALL_COLS, rows: 2, units: undefined, span: undefined } : largeGrid;
    const firstRowFlag = group.slice(0, g.cols).some((f) => f.flag);
    return <><div className="identity" data-first-row-flag={firstRowFlag || undefined}><h2>{shift === 'both' ? '근무조 · 대기조' : shift === 'duty' ? '근무조' : '대기조'}</h2><span>{group.length}{' 대'}</span></div>
      <div className={`wall${split && !small ? ' split' : ''}${small ? ' small' : ''}`} data-split={split && !small ? group.length : undefined}
        style={{ gridTemplateColumns: `repeat(${g.units ?? g.cols},${small ? 'minmax(0,1fr)' : '1fr'})`, gridTemplateRows: `repeat(${g.rows},${small ? 'minmax(0,1fr)' : '1fr'})` }}
        aria-label={out ? undefined : '로봇 타일'} data-count={group.length} data-all={all.length}>
        {group.map((f, i) => <ZoomBox key={f.x.id} zoom={1} span={g.span?.[i]}><Tile f={f} sel={f.x.id === sel} front={front}
          open={() => open(f.x.id)} boards={boards} cells={cells} drop={drop} label={demo} compact={small} /></ZoomBox>)}
      </div></>;
  };
  const layer = (index: number) => {
    const out = index === leaving;
    const here = blocks.slice(index * per, (index + 1) * per);
    return <div key={index} className={`wall-layer${out ? ' leaving' : moving ? ' entering' : ''}${small ? ' halves' : ''}`}
      aria-hidden={out || undefined} ref={(el) => { el?.toggleAttribute('inert', moving); }}
      onAnimationEnd={(e) => { if (moving && !out && e.target === e.currentTarget) finishTurn(); }}>
      {small ? here.map((b, k) => <div key={k} className="half">{block(b.robots, b.shift, out)}</div>)
        : here[0] && block(here[0].robots, here[0].shift, out)}
    </div>;
  };
  const seg = (on: boolean, v: string, icon: ReactNode, go: () => void) => <span className={on ? 'on' : ''} data-v={v} role="button" tabIndex={0} aria-pressed={on} onClick={go} onKeyDown={(e) => { if (e.key === 'Enter') go(); }}>{I(16, icon)}{v}</span>;
  // 총괄: 수 칸 = 서버 요약(GET /dashboard · 시뮬 몫은 뺌 · realDash)의 임무 중 · 주의 필요(=경고). 받지 못하면 수를 비우고 까닭(title · 화면 읽기 한 줄). 운영 관리자 = 받은 로봇 상태로 셈
  const d = admin ? realDash(c.dash?.d ?? null, c.robots) : null, dErr = admin ? c.dash?.err ?? '' : '';
  const why = dErr ? `요약을 받지 못했습니다. ${dErr}` : undefined;
  const cnt = (k: Group, icon: ReactNode, v: number | null, col?: string, src?: 'dashboard', none?: string) => { const on = pick.includes(k); return <span className={on ? 'cnt on' : 'cnt'} style={col ? { color: col } : undefined} data-sum={k} data-src={src} title={src ? why : none} data-none={v == null || undefined}
    role="button" tabIndex={0} aria-pressed={on} onClick={() => flip(k)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(k); } }}>{I(16, icon, col)}{`${k} `}<b style={col ? { color: col } : undefined}>{v ?? ''}</b></span>; };
  return <main className="u5" data-view={view} aria-label="관제" data-cells={cells ? 'on' : 'off'} data-drop={drop} data-rundot={runDot()} data-lb={lightBadge()}>
    {fake > 0 && <div className="fakeband" role="status" data-fake={fake}>화면 검토용 가짜 자료 · 로봇 {fake} 대</div>}
    <div className="tb"><div className="seg2" role="group" aria-label="보기">{seg(view === 'tiles', '타일 보기', IC.tiles, () => setView('tiles'))}{seg(view === 'map', '지도 보기', IC.map, () => { setFrom(null); setFocus(''); setView('map'); })}</div>
      <span className="sep"></span>
      {/* 임무 중 = 타일이 «임무 중» 인 로봇(실행 상태 RUNNING · 끊기지 않음, 시뮬 포함). 서버 요약의 robots_running 은 실기만이라 타일과 어긋나서 쓰지 않음 */}
      {cnt('임무 중', IC.flag, n(GROUP['임무 중']))}
      {cnt('충전', IC.bolt, av ? n(GROUP['충전']) : null, undefined, undefined, av ? undefined : '가용(GET /robots/availability)을 받지 못했습니다')}
      {cnt('점검', IC.wrench, av ? n(GROUP['점검']) : null, undefined, undefined, av ? undefined : '가용(GET /robots/availability)을 받지 못했습니다')}
      {/* 시안 칸 줄 그대로 여섯 칸 · 0 이면 0. 서버에 없는 값은 수를 비우고 까닭은 title */}
      {cnt('연결 중', IC.wifi, n(GROUP['연결 중']))}
      {cnt('대기', IC.home, n(GROUP['대기']))}
      {cnt('시뮬', IC.box, n(GROUP['시뮬']))}
      <span className="sep" data-sep="overlap" title="경고 · 주의는 위 상태와 겹쳐 셉니다" aria-hidden="true"></span>
      {/* 경고 = 타일 테두리가 경고인 로봇(시뮬 포함). 서버 요약 robots_attention 은 실기만이라 타일과 어긋나서 쓰지 않음 */}
      {cnt('경고', IC.warn, n(GROUP['경고']), 'var(--u5-red)')}
      {cnt('주의', IC.warn, n(GROUP['주의']), 'var(--u5-amb)')}
      {why && <span className="ap-sr" role="alert" data-dash-err>{why}</span>}
      {hasTiles && <div className="wall-tools">
        <button type="button" className="size-toggle" onClick={() => { finishTurn(); clearNotice(); setSmall((wasSmall) => !wasSmall); }}>
          <span aria-hidden="true">{I(19, small ? IC.tiles : IC.dense)}</span>{small ? '크게' : '작게'}
        </button>
      </div>}
      {/* 오른쪽 묶음(.tbr) = 오른쪽 칸과 같은 열(--u5-side · W25): 첫 칸 「전면 보기」 왼쪽 끝이 작은 지도 왼쪽 선 */}
      <div className="tbr">
        {/* 작게 보기도 같은 자리 · 같은 동작(팀장 12/07 02:27 「작게 보기에서 사라지면 안 됨」 · 옛 C58 가림을 되돌림). 작은 칸 그림도 같은 front 로 정면 · 뒤를 그림 */}
        {view === 'tiles' && <span className="btns flipb" style={{ ...(front === 'front' ? { background: 'var(--u5-ok-bg)', borderColor: 'var(--u5-ok-line)', color: 'var(--u5-ok)' } : {}) }} role="button" tabIndex={0} aria-pressed={front === 'front'} data-face={front ?? 'auto'}
          onClick={() => setFront(faceTo)} onKeyDown={(e) => { if (e.key === 'Enter') setFront(faceTo); }}>{I(16, IC.flip)}{FACE_LABEL[faceTo]}</span>}
        {/* 지도 보기에서 고른 로봇이 있을 때만: 그 로봇의 로봇 탭(정보 · 조종 · 조종권은 로봇 탭 규칙 · 팀장 13:58). 가짜 로봇은 열지 않음 */}
        {/* 팀장 12/02 14:30 A1: 같은 자리(.tbr 첫 칸 = 오른쪽 칸 왼쪽 선). 고른 로봇이 없으면 자리만 두고 숨김(옆 칸이 밀리지 않게).
            꼴 = 타일 보기 오른쪽 칸의 같은 단추(.btns.openb · 46 px · 모서리 14 · 글 14 · 아이콘 17, 12/02 A1 검증 · u5.css .tbr .openb) */}
        {view === 'map' && (picked ? <span className="btns openb" style={isFake(picked.x.id) ? { opacity: 0.45, cursor: 'not-allowed' } : undefined} role="button" tabIndex={0} data-map-open={picked.x.id}
          aria-disabled={isFake(picked.x.id) || undefined} onClick={() => open(picked.x.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(picked.x.id); } }}>{I(17, IC.dog)}로봇 열기</span>
          : <span className="btns openb" style={{ visibility: 'hidden' }} aria-hidden="true" data-map-open-slot>{I(17, IC.dog)}로봇 열기</span>)}
        <span className={demo ? 'tgl on' : 'tgl'} role="switch" aria-checked={demo} tabIndex={0} data-demo-show onClick={() => setDemo(!demo)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDemo(!demo); } }}>데모 표시<i></i></span>
        <div className="seg2 flt" role="group" aria-label="범위"><span className={scope === 'all' ? 'on' : ''} data-f="모두" role="button" tabIndex={0} aria-pressed={scope === 'all'} onClick={() => see('all')}>모두</span><span className={scope === 'mine' ? 'on' : ''} data-f="내 로봇" role="button" tabIndex={0} aria-pressed={scope === 'mine'} onClick={() => see('mine')}>내 로봇</span></div></div></div>
    {none ? <div className="wall mu2" data-filter-empty style={{ placeItems: 'center', fontSize: '14px' }}>고른 상태의 로봇이 없습니다 · 머리 줄 칸을 다시 누르면 풀립니다</div>
      : view === 'tiles' && !wall.length ? <div className="wall" data-wall-empty={scope}><EmptyPane kind="robots" control title={scope === 'mine' ? admin ? '내 로봇이 없습니다' : '담당 로봇이 없습니다' : every.length ? '보이는 로봇이 없습니다' : '등록된 로봇이 없습니다'}
        why={<>{'폰에 뜬 QR 을 로봇 카메라에 보여 주세요'}{scope === 'mine' && robots.length > list.length ? <>{'. '}{'모두를 누르면 다른 로봇도 봅니다.'}</> : null}</>} act={{ label: '로봇 연결', href: '#/fleet' }} /></div>   // 시안 u11_6: 보일 로봇 0 대 = 빈 그림 · 까닭 · 로봇 연결(검은 빈 벽 금지 · W6 1130)
      : view === 'tiles' ? <><div ref={wallWindow} id="control-wall" className="wall-window" data-direction={moving ? direction : undefined}>
        {[...(leaving === null ? [] : [leaving]), page].map(layer)}
      </div>
      {/* 조 넘김 = 칸 아래 가운데(팀장 12/03 22:30 공통 지시 · 다른 목록 쪽 넘김과 같은 자리) */}
      {hasTiles && <div className="wall-turn"><div className="page-controls" role="group" aria-label="조 넘기기">
        <button type="button" aria-label="이전 조" aria-controls="control-wall" aria-disabled={page === 0} onClick={() => turnBy(-1, true)}>{I(18, IC.up)}</button>
        <span aria-live="polite">{page + 1} / {pageTotal}</span>
        <button type="button" aria-label="다음 조" aria-controls="control-wall" aria-disabled={page + 1 >= pageTotal} onClick={() => turnBy(1, true)}>{I(18, IC.down)}</button>
        {notice && <p className="g dk turn-notice" role="status">{notice}</p>}
      </div></div>}
      </>
      : <SiteView key={home} all={shown} sel={sel} open={open} from={from} focus={focus} home={toHome} homeTick={homeTick} lines={lines} show={lineOn} boards={boards} objects={objects} />}
    <div className="side">
      {view === 'tiles' ? <>
        <Mini all={shown} sel={sel} boards={boards} routes={runRoutes} toMap={(r, id) => { setFrom(r); setFocus(id); setView('map'); }} />
        {picked && <Picked key={picked.x.id} f={picked} open={() => open(picked.x.id)} me={me} cancel={c.cancel} refresh={c.refresh} cells={!cells} />}
        {crit && !picked && <Alarm f={crit} stop={!isFake(crit.x.id) && c.mayStop?.(crit.x.id) ? c.stop : undefined} open={() => open(crit.x.id)} />}
        <Recent list={all.filter((f) => (f.alert || f.lostNow) && f.x.id !== crit?.x.id)} pick={(id) => controlPick.set(id)} open={open} seen={seen} /></>
        : <MapSide all={shown} sel={sel} open={open} lines={lines} on={lineOn} flip={() => setLineOn(!lineOn)} />}
    </div>
  </main>;
}
/** 같은 칸의 카메라를 다시 열지 않고 크기만 바꾼다. --minpx는 화면에서 보이는 글의 최소 크기를 지킨다. */
const ZoomBox = ({ zoom, span, children }: { zoom: number; span?: number; children: ReactNode }) => {
  const min = minTextPx();
  return <div data-tz={zoom < 1 ? zoom.toFixed(3) : undefined}
    style={zoom < 1 ? { display: 'grid', minWidth: 0, minHeight: 0, zoom, gridColumn: span ? `span ${span}` : undefined, ...(min ? { ['--minpx' as string]: `${(min / zoom).toFixed(2)}px` } : {}) } : { display: 'contents' }}>
    {children}
  </div>;
};

function MapSide({ all, sel, open, lines, on, flip }: { all: TileFacts[]; sel: string; open: (id: string) => void; lines: RouteLine[]; on: boolean; flip: () => void }) {
  // 「임무 중 N 대」 = 3D 에 기존 동선을 그린 로봇 수(같은 lines). 걷는 로봇 수(f.walk)를 세던 것은 그린 선과 어긋났음
  const moving = new Set(lines.map((l) => l.id)).size;
  const [fold, setFoldNow] = useState<Shift>('duty'), [chosen, setChosen] = useState(false), sh = shiftBuckets(all, (f) => railGroup(tileBadge(f)), (f) => f.x.shiftGroup, (f) => !f.sim && !f.demo);
  // 한 화면 맞춤(팀장 「한 화면을 넘어가지 않는다」 · Codex 16:06 임무 중 4 대에서 88 px 넘침 · 조정 16:07): 그린 뒤 목록이 칸을 넘으면 한 단계씩 줄임.
  //  1 = 펼친 칸(근무조 · 대기조)도 접힌 한 줄(경고 · 주의 · 끊김 · 고른 로봇은 밖) · 2 = 임무 중 줄도 한 줄 꼴. 스크롤로 풀지 않음.
  //  로봇 수 · 칸 수 · 펼친 칸 · 고른 로봇 · 창 크기가 바뀌면 0 부터 다시 잼(같은 판에서는 줄이기만 해 오락가락 없음)
  const list = useRef<HTMLDivElement>(null), [win, setWin] = useState(0);
  useEffect(() => { const re = () => setWin((n) => n + 1); addEventListener('resize', re); return () => removeEventListener('resize', re); }, []);
  // 사용자가 머리 줄을 눌러 펼친 칸은 지킴(조정 16:16): 그때는 1 = 임무 중 줄 한 줄 꼴 · 2 부터 = 펼친 칸 안에서 남는 로봇을 한 대씩 「외 N」 한 줄로 묶음
  const setFold = (k: Shift) => { setFoldNow(k); setChosen(true); };
  const fitKey = [all.map((f) => `${f.x.id}:${railGroup(tileBadge(f))}:${tileUrgent(f) ?? ''}`).join(','), fold, chosen, sel, win].join('|');
  const [fit, setFit] = useState({ key: '', lv: 0 }), lv = fit.key === fitKey ? fit.lv : 0, lvMax = chosen ? 2 + all.length : 2;
  useLayoutEffect(() => { const el = list.current; if (el && lv < lvMax && el.scrollHeight > el.clientHeight + 1) setFit({ key: fitKey, lv: lv + 1 }); });
  const tight = chosen ? lv >= 1 : lv >= 2, cut = chosen ? Math.max(0, lv - 1) : 0;   // cut = 펼친 칸에서 「외 N」 으로 묶은 대수
  const row = (f: TileFacts) => <div key={f.x.id} className="rrow" data-r={f.x.name} role="button" tabIndex={0} aria-pressed={f.x.id === sel} {...pickPress(f.x.id, f.x.id === sel, () => open(f.x.id))}>
      <span style={{ color: GROUP['경고'](f) ? 'var(--u5-red)' : 'var(--mu2)' }}>{I(18, IC.dog)}</span><div style={{ minWidth: '0' }}><span translate="no">{f.x.name}</span><small style={{ display: 'block', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} data-row-place>{f.mission?.name && f.place ? <><span>{f.mission.name}</span> · <span>{f.place}</span></> : f.mission?.name || f.place}</small></div>
      {/* 상태 낱말 = 관제 타일 배지와 같은 함수(stateWord · W15). 임무 이름은 위치 줄 앞으로 */}
      <small style={{ marginLeft: 'auto', width: '92px', flexShrink: 0, textAlign: 'right', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} data-state-word>{stateWord(f) ?? stText(f.x)}</small><em>{f.x.battery != null ? `${batPct(f.x.battery)} %` : ''}</em></div>;
  return <><div className="pane" style={{ padding: '16px 18px' }}><div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl" style={{ fontSize: '17px' }}>동선 겹쳐 보기</span>
    <span className={on ? 'tgl on' : 'tgl'} role="switch" aria-checked={on} aria-label="동선 겹쳐 보기" tabIndex={0} data-lines-switch onClick={flip} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); flip(); } }}>{/* Space 는 STOP 만(App 한 자리 규칙 · Codex 11-29) · 스위치는 누름 · Enter */}<i></i></span></div>
    <div className="lg" style={{ marginTop: '6px' }}><svg width="40" height="8"><line x1="2" y1="4" x2="38" y2="4" stroke="#00c389" strokeWidth="2" strokeLinecap="round" /></svg>기존 동선<span className="mu2" style={{ marginLeft: 'auto', fontSize: '12.5px' }} data-run-lines={moving}>임무 중 {moving} 대</span></div>
    <div className="lg"><svg width="40" height="8"><line x1="2" y1="4" x2="38" y2="4" style={{ stroke: 'var(--u5-on)' }} strokeWidth="2" strokeDasharray="6 4" strokeLinecap="round" /></svg>새 동선<span className="mu2" style={{ marginLeft: 'auto', fontSize: '12.5px' }}></span></div>
    <div className="lg" style={{ color: 'var(--u5-amb)' }}><svg width="40" height="18"><circle cx="20" cy="9" r="7" fill="none" stroke="#f2b705" strokeWidth="1.5" /></svg>겹치는 곳<span className="mu2" style={{ marginLeft: 'auto', fontSize: '12.5px' }}></span></div></div>
    {/* 목록 세 칸(팀장 12/02 15:20 · 로봇 탭 왼쪽 목록과 같은 묶음 railgroup): 임무 중 늘 펼침 · 근무조 · 대기조는 머리 줄을 눌러 하나만 펼침 · 접혀도 경고 · 주의 · 끊김 · 고른 로봇은 밖 */}
    <div className="pane mlist" ref={list} data-fit={lv} style={{ padding: '8px 14px', flex: '1' }}>{SHIFTS.filter((k) => sh[k].length).map((k) => {
      const can = k !== 'run', keep = (f: TileFacts) => f.x.id === sel || tileUrgent(f) != null, open = !can || (fold === k && (chosen || lv < 1)), f2 = foldShift(sh[k], open, keep);
      if (can && open && cut > 0) {   // 펼친 칸에서 뒤에서부터 cut 대(경고 · 고른 로봇 빼고)를 「외 N」 줄로
        const drop = new Set(f2.show.filter((f) => !keep(f)).slice(-cut).map((f) => f.x.id));
        f2.hid = f2.show.filter((f) => drop.has(f.x.id)); f2.show = f2.show.filter((f) => !drop.has(f.x.id));
      }
      const head = <><span>{SHIFT_HEAD[k]}</span>{' '}<b>{sh[k].length}</b>{can && <span className="rchev">{I(14, IC.down)}</span>}</>;
      return <div key={k} className={`mgrp${k === 'run' && tight ? ' tight' : ''}`} data-map-shift={k} data-open={open || undefined}>
        {can ? <div className="mhead mfold" role="button" tabIndex={0} aria-expanded={open} onClick={() => setFold(k)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setFold(k); } }}>{head}</div> : <div className="mhead">{head}</div>}
        {f2.show.map(row)}
        {f2.hid.length > 0 && <div className="mpeek" role="button" tabIndex={0} data-map-peek={k} onClick={() => setFold(k)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setFold(k); } }}>{(([who, more]) => <span><span translate="no">{who}</span>{more}</span>)(foldPeekParts(f2.hid.map((f) => f.x.name)))}</div>}</div>;
    })}</div></>;
}

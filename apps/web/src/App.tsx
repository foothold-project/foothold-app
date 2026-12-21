// 화면 틀(03 UX §3, 09 ADR-002 §3·§4): PC(총괄 웹) = 머리줄 + 상태 띠 + 왼쪽 세로 메뉴 + 본문(실기 조종 탭 없음 — 시뮬은 «시뮬» 탭),
// 폰(768px 미만) = 머리줄 + 본문 — 로봇 연결(#/drive) → 조종(#/drive/<로봇 id>) → 끝내기, 기록은 머리줄 ⋯ 에서. 아래 탭 줄은 없다.
// 머리줄 오른쪽 묶음(연결 점 · 알림 · 사용자 · STOP)은 모든 화면에서 같다. 사용자·로봇 목록은 받은 값(session.tsx 가 서버에서),
// 로봇 연결·상태·조종권·STOP 은 실시간 연결(rt.ts), 알림 종은 GET /notifications(screens/history.tsx), 지도는 /sites·/map-versions(screens/maps.tsx),
// 결재는 /approvals(screens/approvals.tsx — 탭 배지는 /dashboard approvals_pending), 나머지는 가짜.
import './appcss';   // 글 맵시는 한 묶음이던 때 차례 그대로 맨 먼저(appcss.ts)
import { en, useLang } from './lang';
import { setRobotNames } from './lang.en';
import { createPortal } from 'react-dom';
import { Component, Suspense, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { User as ApiUser } from '../../contracts/ts';
import { BrandLogo } from './BrandLogo';
import { api } from './api';
import { ROBOTS, ROLE_NAME, RUN_END, USERS, idleSim, lost, lostText, myRobots, robotsFor, runOn, eunNeun, setBatteryLevels, type Robot, type User } from './fake';
import { ScanIsle } from './scanisle';
import { RehearseIsle, openReport } from './rehearseisle';
import { PC_BOTTOM, PC_TABS, PHONE_HOME, PHONE_SCAN, PHONE_V4, isTopTab, labelOf, leaveAsk, oldScenario, tabTop, scanFloorOf, tabFromHash, tabsFor, type Tab, type TabId } from './menu';
import { linkInvite, onLinkInvite } from './linkinvite';
import { ANSWER_FAIL, ANSWER_LOST, HIDDEN_RUN_WHY, HIDDEN_STOP, HIDDEN_WHY, holderOf, inUse, leaseNow, leaseParty, now, rt, useRt, withLive, type Live } from './rt';
import { TAB_NOTE, isReal, resumeAll, resumePlan, type FleetNote } from './fleetunlock';
import { BODY, EmptyFleet, inApp, useDash, type Ctx } from './screens';
import { BarChip, chipCut } from './screens/u4/barchip';
import { pcBoard } from './pcboard';
import { BorrowRequest, Connect, NO_ROBOT, endDrive, v4Back, stopHold, stopText, stopLatched, stopWaiting, useBandSlot, useCheckOpen, useDepthCtl, useStopSwap, CHECK_MENU } from './drive';
import { latchLine } from './stopcopy';
import { refusedText } from './serverdrive';
/** 머리줄 조종 칩 로봇(W133 · mai 03:56 · 「조종 중」 은 서버 lease.driving 인 것만 · 나머지는 「조종권」 · Codex UI3 2): 내 조종권 + 서버 끊김으로 화면에서 비운 조종권(cutWhy link · 끊긴 동안만). 끊김은 서 있기만 · 같은 사람이 다시 붙으면 계속이라 칩은 회색으로 남김 */
const chipPool = <R extends { id: string }>(pool: R[]) => pool.filter((r) => { const l = rt.get(r.id); return !!l.lease || (l.cutWhy === 'link' && rt.link().at !== 'open'); });
import { sim, simStopHold, useSim } from './phone';
import { appDown } from './chunkreload';
import { SimDrive, SimPip, short, stopText as simStopText, type Cam } from './simdrive';
import { StopNote } from './stopcard';   // 「멈춤 확인 안 됨」 정지 줄은 카드로(W59 · 팀장 12:01)
import { SimWindow } from './simwin';
import { media } from './media';
import { Bell, History } from './screens/history';
import { kept, keptMission } from './screens/keep';
import { EmptyControl, useControlPick } from './screens/control';
import { ScanOver, ScanPanel, ScanStart, scanAfterOpen, takeScanAfter } from './screens/scanentry';
import { ThemeNav, ThemePick, useTheme } from './theme';
import { BellFace, PcBar, stopAria, stopFace, stopLabel } from './proto/bar';
import { PHONE_Q, STAGE_H, STAGE_W, setStage, stageFit, usePhone, useStage, watchQ } from './stage';
import { DemoChrome } from './demo';
// 무대 · 폰 판정은 stage.ts(로그인 첫 묶음이 App 없이 쓰게 · 11-29) · 옛 자리에서 가져오던 곳을 위해 다시 내보냄
export { PHONE_Q, STAGE_H, STAGE_W, stageFit, usePhone, useStage };
import { Control5 } from './proto/u5';
import { DurationWin, EmptyRobots, GiveWin, HOT_LABEL, HandoverWin, HotSteps, PcAsk, SERVER_DENIED_STOP, SERVER_OFF, SERVER_OFF_STOP, STOP_TRIED_DOWN, STOP_UNSURE_UP, serverDenied } from './proto/u11';
import { Toasts, bellNote, useIslandFeed, useIslandRobots } from './proto/toasts';
import { DemoIncidents, incidentLink, incidentText, useDemoIncidents } from './demoIncidents';
import { later, preloadLater, slowNet, wantTab, watchTabs } from './later';
// 폰 로그인은 session.tsx 가 앱 틀과 함께 받는다(가져오기 맨 끝: 그 css 차례는 앞 화면들이 정한 그대로)
export { PhoneLogin } from './screens/phonelogin';
import { RotateHint } from './screens/rotatehint';
import { PhoneHome, PhonePre, PhoneRobots } from './screens/phonev4';
import { PhoneMap } from './screens/phonev5map';
import { AddRobot } from './pairing';

// 탭 화면은 길별로 나중에 받는다(11-29 가볍게 · later.tsx). 관제 첫 묶음 = 머리줄 · 관제 · 조종 · 시뮬 창. 로그인 때 비우는 편집 상태는 각 화면이 loginResets 에 넣는다
const RobotTab = later(() => import('./screens/u4/robotu4').then((m) => m?.RobotTab), ['fleet']);
const RealDrive = later(() => import('./realdrive').then((m) => m?.RealDrive), ['drive']);
const Approvals = later(() => import('./screens/approvals').then((m) => m?.Approvals), ['approval']);
const Maps = later(() => import('./screens/maps').then((m) => m?.Maps), ['map']);
const MissionTab = later(() => import('./screens/missiontab').then((m) => m?.MissionTab), ['missions']);
const MissionsU6 = later(() => import('./screens/missionsu6').then((m) => m?.MissionsU6), ['missions']);
const Settings = later(() => import('./screens/settings').then((m) => m?.Settings), ['settings']);
const SettingsU9 = later(() => import('./screens/settingsu9').then((m) => m?.SettingsU9), ['settings']);
const SimTab = later(() => import('./screens/sim').then((m) => m?.SimTab), ['sim']);
const Terrain = later(() => import('./screens/terrain').then((m) => m?.Terrain), ['terrain']);
const Trash = later(() => import('./screens/trash').then((m) => m?.Trash), ['trash']);

/** 폰 조종 화면 알림 종의 갈 곳(F-COM-03): 서버 주소(#/drive?robot_id= · #/approvals?approval_id= · #/history?event_id=)를 폰 경로로.
 *  조종권을 쥔 동안은 화면을 옮기지 않는다(옮기면 조종권을 놓음) — 남고 까닭 한 줄. 지금 조종 화면 로봇의 STOP 알림은 그 자리 그대로 */
export const BELL_HELD = '조종 중이라 화면을 옮기지 않습니다 · 조종을 끝내면 이 알림으로 갈 수 있습니다';
/** 조종을 끝낸 뒤(내 로봇 화면 · 로봇 연결 화면) 한 줄(미뤄 둔 알림 하나 · 마지막에 고른 것) */
export const BELL_LATER = '조종 중 고른 알림이 있습니다';
export const BELL_NO_APPROVAL = '결재는 PC 에서 엽니다 · 폰에는 결재 화면이 없습니다';
export const BELL_GONE = '이 알림의 로봇 조종 화면을 열 수 없습니다 · 지워졌거나 담당이 바뀌었을 수 있습니다';
/** can = 그 로봇 폰 조종 화면을 열 수 있음(실기 · 데모) · known = 내 목록에 있음(데모 아닌 시뮬은 목록에서 직결) */
export function phoneBellRoute(link: string, here: string | undefined, holding: boolean, can: (id: string) => boolean, known: (id: string) => boolean = can): { go?: string; why?: string } {
  const [path, q = ''] = link.replace(/^#\/?/, '').split('?'), p = new URLSearchParams(q), id = p.get('robot_id') ?? '';
  if (path === 'drive' && id && id === here) return {};
  if (path === 'approvals') return { why: BELL_NO_APPROVAL };
  if (holding) return { why: BELL_HELD };
  if (path === 'drive') return !id ? { go: '#/drive' } : can(id) ? { go: `#/drive/${encodeURIComponent(id)}` } : known(id) ? { go: '#/drive' } : { why: BELL_GONE };
  return link.startsWith('#/') ? { go: link } : {};
}

/** 그 단계가 된 뒤 지난 초(1 초마다 다시 그림 · rt 단조 시계) */
function Ago({ at }: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return <>{Math.max(0, Math.floor((now() - at) / 1000))}</>;
}


/** 서버 끊김 폰 STOP(d2) 결과를 같은 결과끼리 한 줄로(로봇 이름만 나열 · 폰 말풍선 줄이기). 사유가 같으면 한 번, 다르면 로봇별로 짧게 뒤에.
 *  대체 경로로 접수됐지만 보낼 때 끊겨 있던 로봇(off)은 관제와 같은 «아직 닿지 않음 · 상태 모름» 줄. 로봇이 정지 뒤 상태를 알린 로봇은 기존 한 줄(stopText) */
function groupStops(rs: Robot[], live: (id: string) => Live, off: string[], now: (r: Robot) => Robot, lang: 'ko' | 'en' = 'ko') {
  const of = (p: string) => rs.filter((r) => live(r.id).stop?.phase === p);
  const names = (l: Robot[]) => l.map((r) => r.name).join(' · ');
  // 영어판: 사유만 사전으로 옮기고 이름은 그대로 끼운다(이름에 빈칸 · 「 · 」 · 사전 글이 들어도 · 02 F-COM-02). 줄은 translate=no 로 다시 옮기지 않음
  const tr = (x: string) => (lang === 'en' ? en(x) ?? x : x), lead = lang === 'en' ? ' Reason: ' : ' 사유: ';
  const why = (l: Robot[]) => { const w = l.map((r) => (live(r.id).stop?.why ?? '').trim());
    if (w.every((x) => !x)) return ''; if (w.every((x) => x === w[0])) return `${lead}${tr(w[0])}`;
    return `${lead}${l.map((r, i) => (w[i] ? `${r.name} ${tr(w[i])}` : '')).filter(Boolean).join(' · ')}`; };
  const line = (k: string, t: string, fixed = false, hold = false) => <span key={`stop-g-${k}`} data-stop-band data-stop-group={k} data-persist={hold || undefined} translate={fixed ? 'no' : undefined}>{t}</span>;
  const sending = of('sending'), failed = of('failed'), unsure = of('unsure');
  // 대체 경로 접수인데 로봇 확인 전: 보낼 때 끊겨 있었으면 «아직 닿지 않음», 아니면 «정지 요청됨(대체 경로)»
  const fb = of('fallback').filter((r) => { const l = live(r.id); return !(l.state && l.stateAt > (l.stop?.at ?? 0)); });
  const away = fb.filter((r) => off.includes(r.id) && !now(r).online), lostOnes = away.filter((r) => lost(now(r))), unknown = away.filter((r) => !lost(now(r)));
  const fbOk = fb.filter((r) => !away.includes(r));
  const done = new Set([...sending, ...failed, ...unsure, ...fb].map((r) => r.id));
  return [
    sending.length && line('sending', `■ ${names(sending)} 정지 요청을 보내는 중입니다.`),
    failed.length && (lang === 'en' ? line('failed', `▲ Could not send stop to ${names(failed)}. Stop it on site directly.${why(failed)}`, true, true) : line('failed', `▲ ${names(failed)} 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요.${why(failed)}`, false, true)),
    // 접수 확인 못 함 = 한 줄 한 뜻(W173): 서버 일반 오류 글(「요청을 처리하지 못했습니다…」)은 같은 뜻이라 덧붙이지 않음 · 현장 정지 안내는 남김
    unsure.length && (lang === 'en' ? line('unsure', `▲ Stop sent to ${names(unsure)} but the server did not confirm it. Stop it on site directly.`, true, true) : line('unsure', `▲ ${names(unsure)} ${STOP_UNSURE_UP}`, false, true)),
    lostOnes.length && <span key="stop-g-lost" data-stop-band data-persist data-stop-group="lost" data-stop-lost={lostOnes.map((r) => r.id).join(' ')}>▲ {lostSent({ ...lostOnes[0], name: names(lostOnes) })}</span>,
    unknown.length && <span key="stop-g-unknown" data-stop-band data-persist data-stop-group="unknown" data-stop-unsure={unknown.map((r) => r.id).join(' ')}>▲ {names(unknown)} 서버 접수 · 로봇 상태 모름 · 정지가 닿지 않을 수 있음 · 현장에서 확인하세요.</span>,
    fbOk.length && line('fallback', `■ ${names(fbOk)} 정지 요청됨(대체 경로) · 다시 연결됨 · 로봇의 정지 확인을 기다리는 중. 현장을 확인하세요.`),
    ...rs.filter((r) => !done.has(r.id)).map((r) => <span key={`stop-${r.id}`} data-stop-band data-persist={stopHold(r, live(r.id)) || undefined}><StopNote>{stopText(r, live(r.id))}</StopNote></span>),
  ].filter(Boolean);
}

// 폭 768px 미만 = 폰(02 §1.3). 예외: 손가락 입력이고 가로이며 높이 480px 이하면 눕힌 폰 — 폰 조종 탭은 가로 화면(03 §5.7·§7).
// 마우스 쓰는 낮은 PC 창(1440×400 등)은 PC 틀 유지(10-19 조정 결정 R1)
/** 알림 링크가 여는 항목(주소 매개변수 이름) */
const FOCUS: Partial<Record<TabId, string>> = { history: 'event_id', approval: 'approval_id', terrain: 'add' };
/** 임무 탭 주소(옛 #/mission·#/mission/<id>·?scenario_id= 포함)면 임무 탭이 그 임무를 고르게. 북마크·알림 링크가 깨지지 않게(W2). 임무 탭 주소였으면 true */
const toMission = (h: string) => { const id = oldScenario(h); if (id == null) return false; if (id) keptMission.sel = id; return true; };

/** 머리줄 접는 메뉴(알림 종 · ⋯ 설정)는 한 번에 하나만 열고, 폰 조종 화면(u1)에서는 Escape 가 초점이 어디 있든 열린 것을 닫고 초점은 그 단추로(W1 폰 u1 점검 문제 4 · 6).
 *  창 밖 누름으로 닫는 것(Bell)은 pointerdown 만 보므로, 키보드 · 보조기기 누름에도 겹치지 않게 열리는 순간(toggle)에 다른 것을 닫는다 */
/** 세로 화면(u1.app.css 의 @media (orientation:portrait) 와 같은 식) */
const PORTRAIT = '(orientation: portrait)';
function usePortrait() {
  return useSyncExternalStore((f) => { const m = window.matchMedia?.(PORTRAIT); m?.addEventListener?.('change', f); return () => m?.removeEventListener?.('change', f); },
    () => !!window.matchMedia?.(PORTRAIT).matches);
}
const MENU = 'details[data-bell], details.fh-more';
function useOneMenu() {
  useEffect(() => {
    const menus = () => [...document.querySelectorAll<HTMLDetailsElement>(MENU)];
    const opened = (e: Event) => {
      const d = e.target;
      if (!(d instanceof HTMLDetailsElement) || !d.open || !d.matches(MENU)) return;
      for (const x of menus()) if (x !== d && x.open && !x.contains(d) && !d.contains(x)) x.open = false;
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const open = menus().filter((x) => x.open && x.closest('.fh-head[data-u1]'));   // 폰 조종 화면(u1) 머리 메뉴만 · PC 창(이름 바꾸기 등)의 Escape 는 그 창 몫(Codex 715442e0 P3)
      if (!open.length) return;
      open.forEach((x) => { x.open = false; });
      open[0].querySelector('summary')?.focus();
    };
    document.addEventListener('toggle', opened, true); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('toggle', opened, true); document.removeEventListener('keydown', esc); };
  }, []);
}

const COARSE = '(pointer: coarse)', watchCoarse = watchQ(COARSE);
const useCoarse = () => useSyncExternalStore(watchCoarse, () => matchMedia(COARSE).matches);   // 손가락 입력 — 마우스 총괄의 PC 틀 판정(11-11). 키보드 떼는 2-in-1 처럼 중간에 바뀌어도 따라감
// 전체화면(⋯ 메뉴): Fullscreen API 가 되는 브라우저(Android Chrome 등)만 단추. 아이폰은 웹 요소 전체화면을 막아 «홈 화면에 추가» 안내만.
// Android 앱(inApp)은 껍데기가 늘 전체화면이라 둘 다 없음. 루트 data-drive = 조종 화면(폰 조종·시뮬 조종) — 앱이 읽어 그때만 가로로 고정
// 화면 전환일 뿐이라 조종권·입력·STOP 경로는 건드리지 않는다
const watchFull = (f: () => void) => { document.addEventListener('fullscreenchange', f); return () => document.removeEventListener('fullscreenchange', f); };
const useFull = () => useSyncExternalStore(watchFull, () => !!document.fullscreenElement);
const canFull = () => !!document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === 'function';
const installed = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true;
const toggleFull = () => { (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}); };

// 글 입력칸 = 띄어쓰기를 받는 곳(10-20 사용자 결정). readonly·disabled 는 글을 넣지 못하니 아님
const TYPED = new Set(['text', 'search', 'password', 'email', 'url', 'tel', 'number']);
export function typing(t: EventTarget | null) {
  if (t instanceof HTMLTextAreaElement) return !t.readOnly && !t.disabled;
  if (t instanceof HTMLInputElement) return TYPED.has(t.type) && !t.readOnly && !t.disabled;   // type 없음 = 'text'
  // contenteditable 은 브라우저 규칙대로(jsdom 은 isContentEditable 없음): 대소문자 무시, true·빈 값·plaintext-only = 편집,
  // false = 편집 아님, 잘못된 값·없음 = 상위를 따름
  for (let e = t instanceof Element ? t : null; e; e = e.parentElement) {
    const v = e.getAttribute('contenteditable')?.toLowerCase();
    if (v === '' || v === 'true' || v === 'plaintext-only') return true;
    if (v === 'false') return false;
  }
  return false;
}

/** 정지 단추 누름(RV-456 1) = pointerdown 즉시 — 스틱을 쥔 채 누른 두 번째 손가락엔 click 이 생기지 않는다. 주 단추(왼쪽·손가락)만.
 *  click 은 바로 그 누름(같은 pointerId 가 이 단추에서 눌러 이 단추에서 뗀 지 0.3초 안)일 때만 넘긴다(한 누름 = 한 번 — 고르기 창이 열린 뒤 click 이 곧바로 정지하지 않게).
 *  취소·뗌 없음(단추가 사라짐)·다른 손가락·늦은 click 은 다시 정지 — 두 번 나가도 0건은 없게(RV-457 1). 키보드 Enter(detail 0)는 늘 정지.
 *  data-stop-press = 초점이 이 단추에 있으면 Space 도 이 단추의 정지(App 전역 Space, RV-457 3) */
export function useStopPress(f: () => void) {
  const p = useRef<{ id: number; up: number | null } | null>(null);
  return {
    'data-stop-press': '',
    onPointerDown: (e: { button: number; pointerId: number }) => { if (e.button !== 0) return; p.current = { id: e.pointerId, up: null }; f(); },
    onPointerUp: (e: { pointerId: number }) => { if (p.current?.id === e.pointerId) p.current.up = performance.now(); },
    onPointerCancel: () => { p.current = null; },
    onClick: (e: { detail: number; nativeEvent: Event }) => {
      const q = p.current, id = (e.nativeEvent as { pointerId?: number }).pointerId; p.current = null;
      if (!(e.detail && q?.up != null && (id == null || id === q.id) && performance.now() - q.up < 300)) f();
    },
  };
}

/** STOP — 모든 탭·두 틀에 늘 보임(총괄은 정지할 시뮬 로봇이 있을 때만 — 실기 STOP 은 운영자 폰. 폰 홈은 멈출 것이 없다고 확인될 때만 숨김 — App calm). 폰 64px, PC 44px 이상(U7). 누르면 서버에 정지 요청(로봇이 0 + 잠금) */
/** STOP 고르기의 «모두 정지» 값(로봇 id 와 겹치지 않음) */
const ALL = '\u0000all';
const LINE = { flexBasis: '100%' };   // 고르기 창 안 한 줄(줄바꿈 칸)
/** 끊긴 로봇 정지: 서버는 받아 두지만 로봇에는 아직 닿지 않음(R1) · 붙은 로봇의 «정지 요청됨»과 같게 보이지 않게 */
/** 실시간 링크 끊김 · 첫 state 전 로봇 정지(A1): 닿았는지 화면이 모른다 */
const unsureStop = (r: Robot) => `${r.name} 상태 모름 · 정지가 닿지 않을 수 있음 · 현장에서 확인하세요`;
// #529 H2: 서버는 에이전트가 없으면 STOP 을 받아 두지 않는다. 나중에 전달된다고 약속하지 않는다. 다시 붙으면 로봇은 잠긴 채 시작(연결 STOP · SF-02)
const LOST_TAIL = '다시 연결되면 로봇은 잠긴 상태로 시작합니다. 지금 멈춰야 하면 리모컨이나 현장에서 멈추세요.';
const lostStop = (r: Robot) => `${r.name} 연결 끊김 · 정지를 보낼 수 없습니다. ${LOST_TAIL}`;
/** 폰 조종 화면 STOP 실패 띠의 사유(서버 경유 정지가 꺼진 실기) · 끝 줄(지금 할 일). 이 폰이 곧 현장 폰이라 「현장 폰에서」 를 쓰지 않음 */
export const PHONE_DIRECT_PHONE = '이 로봇은 서버를 거친 정지가 꺼져 있습니다.';
export const PHONE_STOP_NOW = '지금 리모컨이나 현장에서 멈추세요.';   // 로봇을 손으로 잡으라는 뜻이 없게 이미 쓰는 글 그대로(Codex 715442e0 P2)
const lostSent = (r: Robot) => `${r.name} 연결이 끊겨 정지를 보내지 못했습니다. ${LOST_TAIL}`;
/** #529 H1: 서버 경유 조종이 꺼진 실기. 서버는 이 로봇의 stop 을 에이전트로 보내지 않는다(realtime blocked_agent_control). 목록 값 server_drive_allowed 로 가름(보수적) */
// r2 H1: server_drive_allowed 는 조종 허용이라 STOP 판정에 쓰지 않는다(인증 갱신 지연에도 false · 서버는 STOP 을 전달). 빼지 않고 보내며 안내 한 줄만
/** 폰 서버 경유 조종 화면(u1)을 여는 로봇: 실기 · 데모 · 내가 띄운 시뮬(시뮬 = 실기 · 남이 띄운 시뮬은 아님) */
const serverDrive = (r: Robot, me: string) => !r.sim || r.demo === true || r.owner === me;
const noServerStop = (r: Robot) => !r.sim && r.serverDrive !== true;
/** 서버가 받은 정지(WS 접수 · 대체 경로). 거절 · 불확실 · 보내는 중이면 그 결과 글이 앞선다(r2 M2) */
const taken = (l: Live) => l.stop?.phase === 'sent' || l.stop?.phase === 'fallback';

/** place = 'screen': 폰 실기 조종 화면(시안 u1)의 화면 안 오른쪽 아래 정지(u1.app.css). 누름 · 대상 · 결과는 같고 자리 · 글만 다르다 */
/** swap = 폰 조종 화면이 정지 자리를 Damping · 다시 시작으로 쓰는 동안(시안 u1_3 · u1_5) 숨김 · 누름 길과 Space 는 그대로.
 *  서버 끊김 동안에도 꼴은 그대로(회색 아님 · 안전 정지는 늘 활성 · W168) · 누르면 대체 경로 · 결과 띠 */
export function Stop({ phone, onStop, place, again, swap }: { phone: boolean; onStop: () => void; place?: 'screen'; again?: boolean; swap?: boolean }) {
  return <button type="button" className="fh-stop" aria-label="비상 정지" data-stop data-a23="stop" data-place={place} data-again={again ? '' : undefined} data-swap={swap ? '' : undefined} style={{ minHeight: place ? 68 : phone ? 64 : 44, minWidth: phone ? 92 : 120 }} {...useStopPress(onStop)}>
    <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 2h8l6 6v8l-6 6H8l-6-6V8z" fill="none" stroke="#FFFFFF" strokeWidth="2" /><rect x="8" y="8" width="8" height="8" fill="#FFFFFF" /></svg>
    <span className="fh-stop-t"><span>{place ? '정지' : 'STOP'}</span>{!phone && <small>정지 요청</small>}{place && again && <small>다시 누르기</small>}</span>
  </button>;
}

/** 화면 일부의 렌더 예외가 머리줄·STOP 까지 내리지 않게 가둔다(SF-01). STOP 은 늘 이 경계 밖. quiet = 아무것도 그리지 않음(머리줄 알림 종) */
/** exit = 이 칸이 조종 화면일 때 빠져나가기(폰 직결 · 조종 화면 조각을 못 받으면 그 화면의 나가기도 없다 · Codex 재검토). STOP 은 머리줄 그대로 */
export class Guard extends Component<{ children: ReactNode; quiet?: boolean; exit?: () => Promise<boolean> }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() {
    if (!this.state.broken) return <Suspense fallback={null}>{this.props.children}</Suspense>;   // 나중에 받는 화면(later)은 받는 동안 빈 칸
    return this.props.quiet ? null : <section className="lv-card" role="alert" aria-label="화면 오류"><h2>이 화면을 그리지 못했습니다</h2>
      <p className="lv-note">다른 탭으로 옮겼다가 돌아오거나 새로고침하세요. STOP 은 그대로 쓸 수 있습니다.</p>{this.props.exit && <GuardExit exit={this.props.exit} />}</section>;
  }
}
function GuardExit({ exit }: { exit: () => Promise<boolean> }) {
  const [st, setSt] = useState<'' | 'wait' | 'fail'>('');
  return <>{st === 'fail' && <p className="lv-note" role="status">조종권 반납을 확인하지 못했습니다 · 입력은 0 입니다. 다시 반납하거나 STOP 을 누르세요.</p>}
    <button type="button" className="btn" data-guard-exit disabled={st === 'wait'} onClick={() => { setSt('wait'); void exit().then((ok) => { if (!ok) setSt('fail'); }); }}>나가기</button></>;
}

/** user·robots = 서버 /me·/robots?scope=<listScope> 값(시험은 가짜 자료) — 운영 관리자도 남의 로봇까지(D11 · 구독은 담당 로봇만). 남의 로봇은 보는 중(조종 비활성 + 이유, STOP 은 됨). fresh = 그 목록을 요청한 시각(rt.now()).
 *  logout 이 있으면 머리줄에 로그아웃. setMe = 내 정보가 서버에서 바뀌었을 때(설정 탭). refresh = 로봇 목록 다시 받기. cancel = 이 로그인 세션의 취소 신호(화면 요청용).
 *  note = 띠에 올릴 한 줄(로그아웃 실패 등). */
/** 서버 거부를 종에 남긴 차례(거부될 때마다 한 번 · W128) */
let deniedSeq = 0;
export function App({ user = USERS[0], robots: listed = ROBOTS, fresh = 0, refresh = () => {}, stale = false, logout, setMe = () => {}, cancel, note }: { user?: User; robots?: Robot[]; fresh?: number; refresh?: () => void; stale?: boolean; logout?: () => void; setMe?: (u: ApiUser) => void; cancel?: AbortSignal; note?: string }) {
  const stage = useStage(), lang = useLang();
  const incidents = useDemoIncidents(listed.some((r) => r.demo === true), user.id, cancel);
  useEffect(() => { setRobotNames(listed.map((r) => r.name)); }, [listed]);
  // 배터리 주의 · 경고 문턱 = 서버 조직 설정(mai 11/30). 못 받으면 서버 기본(20 · 10) 그대로
  useEffect(() => { let live = true; api.settings(cancel).then((s) => { if (live) setBatteryLevels(s); }, () => {}); return () => { live = false; }; }, [user.id]);   // eslint-disable-line react-hooks/exhaustive-deps   // 영어판 정지 띠 사유에서 이름을 가르는 목록
  // 마우스 쓰는 총괄은 좁은 창(PC 200% 확대·반쪽 창)에서도 PC 틀 — 지도·시뮬·설정은 폰 틀에 없다(11-11 현민님, WCAG 1.4.4)
  const coarse = useCoarse(), phone = usePhone() && !(user.role === 'ORG_ADMIN' && !coarse), full = useFull();
  useRt();
  useOneMenu();
  const bandSlot = useBandSlot(), tall = usePortrait(), stopSwap = useStopSwap(), depth = useDepthCtl(), checkOpen = useCheckOpen();
  // 관제가 뜬 뒤 쉴 때 다른 탭 화면을 미리 받아 둔다(탭을 처음 열 때 빈 칸 없이 · later.tsx). 탭에 마우스를 올리거나 누르면 그 탭 화면을 먼저,
  // 데이터 절약 · 느린 망이면 시간 맞춘 미리 받기 없이 그때만(11-29 빈 칸 측정 뒤)
  useEffect(() => {
    const tabOf = (h: string) => tabFromHash(h, false), off = watchTabs(tabOf), nav = () => wantTab(tabOf(location.hash));
    addEventListener('hashchange', nav);
    const t = slowNet() ? null : setTimeout(() => { void preloadLater(); }, 1500);
    return () => { off(); removeEventListener('hashchange', nav); if (t) clearTimeout(t); };
  }, []);
  const robots = listed.map(withLive), net = rt.link();
  // 상태 구독은 볼 수 있는 로봇만: 총괄 전체, 운영 관리자는 담당 로봇(남의 로봇은 목록 요약만 — 구독하면 서버가 연결을 닫는다)
  const mine = listed.filter((r) => user.role === 'ORG_ADMIN' || r.owner === user.id || r.leaseSupervisor).map((r) => r.id).join();
  useEffect(() => { rt.connect(mine ? mine.split(',') : []); return () => { if (!appDown.on) rt.disconnect(); }; }, []);   // 앱이 깨졌으면 안내 화면의 STOP · 나가기가 이 연결을 씀(닫기는 그 화면이 내려갈 때 · Codex gate-dialog P1)
  useEffect(() => rt.follow(mine ? mine.split(',') : [], fresh), [mine, fresh]);   // 목록 갱신으로 담당이 바뀌면 구독도(소켓은 그대로)
  // 원하는 탭(주소)과 보이는 탭을 나눈다: 보이는 탭은 렌더마다 지금 틀(PC/폰)에서 도출 — 폭이 바뀌어 틀에 없는 탭이면 첫 탭(B1)
  const [want, setWant] = useState(() => (toMission(location.hash), location.hash)), tab = tabFromHash(want, phone), sub = want.split('/')[2];
  // 알림 링크 #/history?event_id=<id> — 기록 탭이면 그 사건을 위에 보인다, #/approvals?approval_id=<id> — 결재 탭이면 그 결재를 연다(주소에도 남김)
  const fk = FOCUS[tab], focus = fk ? new URLSearchParams(want.split('?')[1] ?? '').get(fk) ?? undefined : undefined;
  // 기본 목록은 폰에서 내 로봇(총괄은 전체). 남의 로봇은 요청 경로에서만 연다.
  const liveOf = (r: Robot) => (r.unknown === 'summary' ? null : rt.get(r.id).state);   // 임무 판정용 state(요약만 받는 로봇은 목록 current_run)
  // 조정 14:48 B(팀장 14:33:57 모두 정지에서 K-01 빠짐): 조종권 holder 가 있거나 움직이는(speed > 0.05) 로봇은 끝낸 슬롯 · 남의 시뮬 조건으로 빼지 않는다
  const pool = (phone ? myRobots(user, robots) : robotsFor(user, robots)).filter((r) => inUse(r) || !idleSim(r, liveOf(r)));
  // 기록 탭 로봇 거르기·배정 해제는 끝낸 시뮬 슬롯도 찾아야 한다(지난 시뮬 기록·슬롯에 남은 배정) — PC 의 그 두 탭만 슬롯을 남긴 목록(새 배정·임무 로봇 고르기는 그 화면이 뺀다)
  // 로봇 탭도 슬롯을 남긴 목록 — 화면은 시뮬을 모두 빼고, 요약(서버 /dashboard 는 슬롯도 셈)에서 그 몫을 뺀다(REVIEW-315 2)
  const withSlots = phone ? pool : robotsFor(user, robots);
  // 폰 #/drive/<로봇 id> = 그 로봇 조종 화면(서버 경유 · 실기 · 데모 · 내 시뮬 · 시뮬 = 실기, lead 09:01), #/drive = 로봇 연결(ADR-002 §3.1). PC 에는 조종 화면이 없다
  const borrowable = phone && user.role === 'OPERATOR' ? robots.filter((r) =>
    r.owner !== user.id && (leaseParty(r.id) || (leaseNow(r) === 'request' && !idleSim(r, liveOf(r))))) : [];
  const borrow = tab === 'drive' ? borrowable.find((r) => r.id === sub) : undefined;
  const borrowed = !!borrow && !!rt.get(borrow.id).lease;
  // 앱 열기 QR 초대가 남아 있는 동안은 로봇 조종 화면 대신 로봇 추가(짝 맺기)를 연다(폰 브라우저가 그 주소로 새로 열려 옛 주소가 되살아나도)
  const [invited, setInvited] = useState(() => !!linkInvite());
  useEffect(() => onLinkInvite((v) => setInvited(!!v)), []);
  const open = phone && tab === 'drive' && !invited && (borrowed || pool.some((r) => r.id === sub && serverDrive(r, user.id)));
  // 요청 화면과 발급 후 조종 화면이 같은 로봇을 계속 지킨다. 이 주소를 떠나면 늦은 발급은 rt가 반납한다.
  const watchedDrive = open || borrow ? sub : undefined;
  useEffect(() => {
    if (!watchedDrive) return;
    const unwatch = rt.watch(watchedDrive);
    return () => {
      if (rt.get(watchedDrive).durAsk) rt.closeDuration(watchedDrive);
      unwatch();
    };
  }, [watchedDrive]);
  // 시뮬 직결 조종 화면(#/drive 그대로 — 시뮬 로봇은 서버 경유 조종 화면을 쓰지 않는다). 로그아웃·화면 내림이면 직결을 닫고 비운다
  // 작은 창(RB-SIM-PIP): 시뮬 조종 화면 나가기(반납 확인) 뒤 연결·영상은 그대로 구석에 — small = 그때 보던 영상. 시뮬 직결이 끝나면(끝내기·닫기·끊고 처음으로) 거둔다
  const sv = useSim(), simUp = phone && sv.step === 'drive' && !sv.real, [small, setSmall] = useState<Cam | null>(null);
  const simOpen = phone && tab === 'drive' && !open && !borrow && sv.step === 'drive' && !(simUp && small);
  useEffect(() => { if (!simUp) setSmall(null); }, [simUp]);
  // 폰 첫 화면 = 시안 u1_1 「내 로봇」(W78): #/drive 는 내 로봇 화면(#/drive/<id>)으로 바로. 내가 조종권을 쥔 로봇이 먼저, 없으면 목록 첫 로봇.
  // 로봇 목록(옛 「로봇 연결」 · 다른 로봇 · 새 로봇 연결 · 조종권 요청)은 메뉴 「로봇 연결」 로만(list). 로봇 화면이 열리면 list 는 풀려 끝내기 뒤 다시 내 로봇으로
  const [list, setList] = useState(false);
  useEffect(() => { if (open) setList(false); }, [open]);
  // 앱 열기 QR 초대(wifilink-1202): 어느 화면에 있든 로봇 연결(list) → 로봇 추가 화면으로(「로봇 연결」 메뉴와 같은 길)
  useEffect(() => { const on = (v: unknown) => { if (v && phone) { if (PHONE_V4.on) go('fleet', 'add'); else { setList(true); go('drive'); } } }; on(linkInvite()); return onLinkInvite(on); }, [phone]);   // eslint-disable-line react-hooks/exhaustive-deps
  const v4 = phone && PHONE_V4.on;   // 폰 흐름 4 판(menu PHONE_V4): 첫 화면 = 홈 · #/drive(로봇 없음) 는 홈으로 · 내 로봇 화면 바로 열기(W78) 없음
  const homeBot = phone && !list && PHONE_HOME.on && !v4 ? pool.find((r) => !!rt.get(r.id).lease && serverDrive(r, user.id)) ?? pool.find((r) => serverDrive(r, user.id)) : undefined;
  const home = !!homeBot && tab === 'drive' && !simOpen;   // open · borrow 이면 path 가 그 주소를 먼저 고른다
  const v4Home = v4 && tab === 'drive' && !open && !borrow && !simOpen && !list && !invited;
  const path = open || borrow ? `#/drive/${sub}` : home ? `#/drive/${homeBot.id}` : v4Home ? '#/home' : v4 && (tab === 'fleet' || tab === 'check') && sub ? `#/${tab}/${sub}` : `#/${tab}${focus ? `?${fk}=${encodeURIComponent(focus)}` : ''}`;
  // 두 영상 채널은 조종 화면·작은 창이 바뀌는 사이에도 받는다(일회 토큰 — 받는 칸이 0 이 되면 닫혀 부모 연결을 다시 열어야 함). 구독은 안 함(App 다시 그림 0)
  useEffect(() => { if (!simUp) return; media.want('external', 1); media.want('rgb', 1); return () => { media.want('external', -1); media.want('rgb', -1); }; }, [simUp]);
  useEffect(() => () => { if (!appDown.on) sim.clear(); }, []);   // 앱 전체 오류(AppGuard)로 내려가면 연결을 남김 · 안내 화면의 STOP · 나가기가 씀(Codex P1)
  useEffect(() => sim.as(user.name), [user.name]);   // 폰 · 시뮬 탭 hello.display_name(#537) · 받는 쪽 LEASE_HELD 안내의 «OO 님»
  const [rid, setRid] = useState(''), robot: Robot | undefined = (borrowed ? borrow : undefined) ?? pool.find((r) => r.id === (open ? sub : rid)) ?? pool[0];   // 0대면 undefined — 본문은 «로봇 없음»
  useEffect(() => { if (robot) setRid(robot.id); }, [robot?.id]);
  // 시뮬 = 실기(lead 09:01): 띄웠거나 고른 내 시뮬은 서버 경유 조종 화면으로: 폰 u1(#/drive/<id>), PC 로봇 탭(robotu4 · 그 로봇을 고름).
  // 로봇 목록에 아직 없으면(방금 띄움) 목록을 다시 받고 들어오면 옮긴다. 받기가 실패하면(stale) 표시를 거둬 다시 받을 수 있게, 넘기기 칸의 「다시 확인」은 driveTry (Codex c5c42222 P2)
  // 넘기는 사이 사람이 다른 화면으로 가면 옮기지 않는다(편집 중 화면을 말없이 내리지 않게 · go 는 바뀐 주소 지킴을 거치지 않음 · Codex c5c42222 P2)
  const simAsked = useRef(''), simFrom = useRef<{ id: string; want: string } | null>(null);
  useEffect(() => { if (stale) simAsked.current = ''; }, [stale]);   // 목록 받기 실패 = 다시 받을 수 있게(성공인데 아직 없으면 「다시 확인」으로 · 받기 되풀이 없음)
  useEffect(() => {
    const id = sv.drive;
    if (!id) { simFrom.current = null; simAsked.current = ''; return; }   // 넘기기가 거둬지면 같은 슬롯을 다시 띄울 때 바로 목록을 받게(Codex 788d28ed P2)
    if (simFrom.current?.id !== id) simFrom.current = { id, want };
    const stay = simFrom.current.want !== want;
    if (!pool.some((r) => r.id === id)) { const k = `${id}:${sv.driveTry}`; if (simAsked.current !== k) { simAsked.current = k; refresh(); } return; }
    simAsked.current = ''; simFrom.current = null; sim.opened();
    if (stay) return;
    if (phone) go('drive', id); else { setRid(id); go('fleet'); }
  });
  // 목록에 아직 없는 실시간 임무(예약 칸 · 다른 화면 · 총괄은 목록 주기 받기가 없음 · 12/03 K-10 「임무 이름 받는 중」 · 「임무 전」):
  // 새 run 을 보면 목록을 한 번 다시 받아 임무 이름 · 할 일을 채운다. 받았는데도 아직 없으면 5 초마다 한 번만 다시
  const runAsked = useRef({ ids: '', at: 0 });
  useEffect(() => {
    const ids = pool.map((r) => { const run = rt.get(r.id).state?.run; return run && !RUN_END.has(run.status) && run.run_id !== r.run?.id ? run.run_id : ''; })
      .filter(Boolean).sort().join(',');
    if (!ids) { runAsked.current.ids = ''; return; }
    if (ids === runAsked.current.ids && now() - runAsked.current.at < 5000) return;
    runAsked.current = { ids, at: now() };
    refresh();
  });
  const dash = useDash(cancel);   // 관제 칸과 결재 탭 배지가 같은 값(한 곳에서 받음)
  const [later, setLater] = useState<string | null>(null), [laterWhy, setLaterWhy] = useState('');   // laterWhy = 미룬 곳을 열 수 없게 된 까닭   // 조종 중 알림 종에서 골랐지만 못 연 곳(폰)
  const [stopped, setStopped] = useState<Robot[]>([]), [ctlOff, setCtlOff] = useState<string[]>([]), [relatch, setRelatch] = useState<string[]>([]), [simStop, setSimStop] = useState(false), [, light] = useTheme();   // stopped = 마지막으로 STOP 한 로봇(관제 «모두 정지»면 여러 대)
  // STOP 대상(F-COM-01) = 지금 화면이 가리키는 로봇: 폰은 조종 화면의 로봇(내 로봇이 한 대뿐이면 어느 화면이든 그 로봇), PC 는 로봇 탭에서 고른 로봇.
  // 그 밖(로봇 연결·시나리오·기록 등)은 대상이 없어 STOP 이 «로봇 고르기»를 펼친다 — 내 조종권 로봇이 기본, 다시 누르면 그 로봇 정지
  // 총괄도 실기 STOP(11/28 · 서버 #544 · #547): 실기는 운영 관리자처럼 후보. 사용자 시뮬은 내가 띄운 것만(IDLE 슬롯은 담당을 비운 채 남는다)
  // 데모(목록 demo)는 실기처럼 총괄 정지 대상 · 남이 띄운 사용자 시뮬(demo false 로 확실)이고 임무 중이 아닐 때만 뺀다. demo 를 모르면(undefined) 정지 쪽으로(reviewer · app-lx 22:04 · 22:06)
  const mayOne = (r: Robot) => inUse(r) || (!idleSim(r, liveOf(r)) && !(user.role === 'ORG_ADMIN' && r.sim && r.demo === false && r.owner !== user.id && !runOn(r, liveOf(r))));
  // 결정 76(조정 16:53 · 16:54): 「모두 정지」 범위 = 권한 범위. 총괄 = 시뮬 · 데모 · 실기 전부(남의 시뮬도 · 22:04 규칙은 「모두」 에서 걷음), 운영자 = 내 담당 + 지금 내가 조종권을 쥔 로봇.
  // 끝낸 빈 슬롯(idleSim)은 로봇이 아니라 빼되 쥔 사람 · 움직임이 있으면 듦(14:48 B). 한 대 STOP(mayStop)은 그대로(STOP 을 없애는 쪽이 위험)
  const mayAll = (r: Robot) => (user.role === 'ORG_ADMIN' || r.owner === user.id || !!rt.get(r.id).lease || (holderOf(r)?.type === 'USER' && holderOf(r)?.id === user.id)) && (inUse(r) || !idleSim(r, liveOf(r)));
  // 한 대 STOP = 지금 규칙 또는 「모두」 범위(조정 17:18 · 멈추는 쪽이 안전 · lead 17:13 같은 차례): 총괄은 어느 로봇이든 한 대로도 멈춤 · 운영자 범위는 그대로
  const mayStop = (r: Robot) => mayOne(r) || mayAll(r);
  // 관제 탭(D1 · app-design-lx 05:12): 타일에서 고른 로봇(관제 안 고름 — 로봇 탭의 rid 가 아님)이 정지 가능하면 그 로봇이 대상(한 번 누름).
  // 고른 것이 없으면 대상 없음 → 첫 누름 = 고르기, 맨 위 «모두 정지(N 대)» = 정지 가능한 연결된 로봇 전부(같은 자리 두 번째 누름·Enter 로 보냄)
  const ctl = !phone && tab === 'control', ctlSel = useControlPick(), ctlPick = ctl ? pool.find((r) => r.id === ctlSel && mayStop(r)) : undefined;
  const [choose, setChoose] = useState<string | null>(null);   // 펼침: 고른 로봇 id('' = 아직), null = 닫힘
  // 머리 STOP 글의 이름도 이 target 에서(누르면 할 일과 같음 · Codex 44df44ae P1)
  // 고르기 창이 열린 동안은 창의 대상이 이김: 연 뒤 고른 타일이 lease · 움직임으로 정지 가능해져도 두 번째 누름이 그 한 대로 바뀌지 않음(Codex ae6b4573 P1)
  const [preflightRobot, setPreflightRobot] = useState<string | null>(null);   // 임무 탭 미리 점검 창의 로봇 = 머리 STOP 대상(3fa827d9f)
  const preflightTarget = !phone && tab === 'missions' && !simOpen ? pool.find((r) => r.id === preflightRobot) : undefined;
  const target = open || (!phone && tab === 'fleet') ? robot : choose != null ? null : preflightTarget ?? ctlPick ?? (phone && pool.length === 1 ? pool[0] : null);
  // 결정 78: 관제 「모두 정지」 가 멈춘 로봇(allIds) 중 재개할 것이 있으면 머리줄 STOP 옆 따로 「모두 재개 (N 대)」(STOP 자리 · 모양은 그대로 · 조정 17:20 · Space 는 늘 STOP)
  // 시뮬 · 데모는 바로, 실기가 한 대라도 있으면 그 실기만 「실기 N 대를 일으키고 재개합니다」 창 한 번 뒤 같은 차례(한 대 robotu4 noAsk 와 같은 규칙)
  // allSent = 이 「모두 정지」 가 보낸 STOP(로봇 → rt stop 차례 n). 그 STOP 이 건 잠금만 재개 대상(이미 잠김 · 남의 STOP 은 빠짐 · Codex c856e6f4 P1)
  const [allSent, setAllSent] = useState<Record<string, number | null>>({}), [resNotes, setResNotes] = useState<FleetNote[]>([]), [realAsk, setRealAsk] = useState<{ ids: string[]; sent: Record<string, number | null> } | null>(null);
  const allIds = Object.keys(allSent);
  // held = 모두 재개 뒤 조종권을 쥔 로봇과 그때의 lease(「돌려주기」 는 결과 알림과 따로 · 그 lease 가 끝나면 사라짐 · Codex 88f4c870 P2)
  const [resKept, setResKept] = useState<{ robot: string; name: string; lease: string }[]>([]);
  const resNote = (n: FleetNote) => { setResNotes((x) => [...x.filter((y) => y.robot !== n.robot), n]); const ls = rt.get(n.robot).lease; if (n.held && ls) setResKept((x) => [...x.filter((y) => y.robot !== n.robot), { robot: n.robot, name: n.name, lease: ls }]); };
  const heldNow = resKept.filter((h) => rt.get(h.robot).lease === h.lease);
  useEffect(() => { if (heldNow.length !== resKept.length) setResKept(heldNow); });
  const resGo = ctl && !ctlPick && allIds.length ? resumePlan(user, pool.filter((r) => allIds.includes(r.id)), allSent).go.length : 0;
  const resumeNow = () => {
    const p = resumePlan(user, pool.filter((r) => allIds.includes(r.id)), allSent), sent = allSent;   // 누르는 순간 최신 프레임으로 다시 판정
    setAllSent({}); setResNotes(p.no.map(({ r, why }) => ({ robot: r.id, name: r.name, text: why, tone: 'warn' })));
    const reals = p.go.filter(({ r }) => isReal(r));
    resumeAll(p.go.filter(({ r }) => !isReal(r)), resNote);
    setRealAsk(reals.length ? { ids: reals.map(({ r }) => r.id), sent } : null);
  };
  const realGo = () => {   // 창에서 확인: 그 실기만 최신 프레임으로 다시 판정해 같은 차례 · 빠지면 까닭 줄
    const p = resumePlan(user, pool.filter((r) => realAsk?.ids.includes(r.id)), realAsk?.sent ?? {});
    setRealAsk(null); p.no.forEach(({ r, why }) => resNote({ robot: r.id, name: r.name, text: why, tone: 'warn' })); resumeAll(p.go, resNote);
  };
  // 「모두」 후보(allPool)는 stops 와 같은 집합 → 모두 정지 후보만 있어도 STOP · Space 가 열림(Codex c856e6f4 P2: 따로 세면 막혔음)
  const stops = (borrowed && borrow ? [...pool, borrow] : pool).filter(mayStop), canStop = target ? mayStop(target) : user.role !== 'ORG_ADMIN' || !!stops.length;
  // r2 H1: 관제 고르기 · 모두 정지 후보에서 서버 경유 여부로 빼지 않는다. 꺼져 있을 수 있는 실기는 안내 한 줄(보냄 · 결과는 정지 띠)
  const here = stops;
  const noSrv = ctl ? stops.filter((r) => noServerStop(r) && (r.online || lost(r) || r.unknown === 'link' || r.unknown === 'wait')) : [];
  // 모두 정지 = 정지 가능한 로봇 중 붙어 있거나 실시간으로 끊김이 확인된 로봇(lost · 연결 전과 구독 밖 요약 로봇은 뺌, R1 · app-lx: 서버는 끊긴 로봇 정지를 받아 두고 다시 붙으면 먼저 멈춤).
  // 끊긴 로봇은 고르기 창 · 정지띠에서 «아직 닿지 않음»으로 따로 보인다(서버 delivered 값 전까지 화면 online 으로 가름). 연결 전(상태 0)은 뺀다
  // A1: 실시간 링크 끊김 · 거부(unknown 'link')와 첫 state 전('wait')도 넣는다. 그 줄은 «상태 모름»으로 따로
  // 「모두」 에 드는가 = 한 함수(inAll). 모두 정지 수와 「모두 정지에서 빠짐」 줄이 같은 판정에서 나옴(reviewer 17:46 낮음 3)
  const shownR = (r: Robot) => r.online || lost(r) || r.unknown === 'link' || r.unknown === 'wait', inAll = mayStop;
  const allPool = ctl ? pool.filter(inAll) : [];   // 「모두」 = 한 대 범위(옛 mayStop) ∪ 권한 범위 · 줄이지 않음(조정 17:20)
  // bundle5e 7b5a89eb: SWITCH_OFF 실기도 서버가 STOP 을 넘김 = 모두 정지 · 한 대 정지에 듦(조종 · 해제는 그대로 막힘)
  const every = ctl ? allPool.filter(shownR) : [], cut = every.filter((r) => lost(r)), unsure = every.filter((r) => !r.online && !lost(r));
  // 관제에서 떠 있는 내 시뮬(Sonnet 3)은 모두 정지에 든다. 목록에 아직 없으면(띄우는 중) 한 대로 더 센다
  const mySim = ctl ? sim.live() : null, simX = !!mySim && !every.some((r) => r.id === mySim.robot_id), allN = every.length + (simX ? 1 : 0);
  // 후속 1: 화면의 실기 중 이 계정이 못 세우는 것(총괄 = 실기 STOP 없음, 10-25). 있으면 라벨을 실제 대상대로 · 그 수를 한 줄로. 0 대면 줄 없음
  const realOff = ctl ? pool.filter((r) => !r.sim && !inAll(r) && shownR(r)) : [];
  // t21 · 07:09: 연결 전 로봇(상태 보고 0 · 마지막 상태 없음, 구독 밖 요약 로봇은 아님)은 모두 정지 수에 넣지 않고 그 수만 한 줄로. 총괄도 같음
  const pre = ctl ? pool.filter((r) => !r.online && !r.unknown && !lost(r)) : [];
  const off = realOff.length;
  // 이름 = 「모두 정지 (N 대)」(결정 76 · 이름에 범위를 지어 붙이지 않음). 든 것의 종류는 고르기 창의 한 줄(data-stop-kinds)에 실제 수대로
  const kindN = { 시뮬: every.filter((r) => r.sim && r.demo !== true).length + (simX ? 1 : 0), 데모: every.filter((r) => r.demo === true).length, 실기: every.filter((r) => !r.sim && r.demo !== true).length };
  const kinds = (Object.entries(kindN) as [string, number][]).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(' · ');
  // 떠 있거나 띄우는 중인 내 시뮬(sim.live())이 있으면 STOP·Space 는 그 슬롯으로 — 폰 조종 화면, PC 로봇 탭에서 고른 정지 가능한 로봇은 예외(그 로봇)
  // 넘기는 중(handoff)인 시뮬은 그 넘기기를 시작한 화면에서만 STOP 을 가져간다. 다른 화면에서는 보통 대상 고르기(고른 실기가 있으면 그 로봇 · Codex 788d28ed P1)
  const handoffAway = sv.step === 'handoff' && !!simFrom.current && simFrom.current.want !== want;
  const toSim = !open && !!sim.live() && (ctl ? !target && !stops.length : handoffAway ? !target || !canStop : phone || !target || !canStop);   // 관제는 고르기(D1) · 정지 가능 로봇이 하나도 없을 때만 시뮬로 바로
  // 머리 STOP 글의 로봇 이름 = stop() 이 halt([target]) 로 멈출 한 대(관제 고른 타일 · 로봇 탭 로봇). 시뮬로 가거나 고르기면 이름 없음(「모두 정지」 · reviewer 16:05)
  // 창이 열려 한 대를 골랐으면 그 한 대(stop() 의 here.find(choose) 와 같음 · Codex 62a9b905 P2)
  const stopGoes = toSim || !canStop ? null : target ?? (choose && choose !== ALL ? here.find((x) => x.id === choose) ?? null : null);
  // 시뮬로 가면 stop() 은 그 한 슬롯만 멈춤(sim.stop · PC) → 글 = 그 슬롯 이름(「모두 정지」 아님 · 조정 16:16). 목록에 아직 없으면(띄우는 중) 시뮬 번호 이름
  const simGoes = toSim ? sim.live() : null, simListed = simGoes ? robots.find((r) => r.id === simGoes.robot_id) : undefined,
    simLabel = simGoes ? simListed?.name || short(simGoes.robot_id) : null, stopWho = stopGoes?.name ?? simLabel,
    stopAuto = stopGoes ? !!stopGoes.autoName : !!simGoes && (!simListed?.name || !!simListed.autoName);   // 앱이 붙인 이름인지(영어판에서만 옮김 · Codex 31e82e66 P3)   // 머리 STOP 글 · title · 접근 이름이 모두 이 값
  // 폰 홈(로봇 연결) 머리의 STOP 은 멈출 것이 하나도 없다고 확인될 때만 숨긴다(10-28 사용자). 멈출 것 = 연결된 로봇·조종권자가 있는 로봇(내 조종권·반납 확인 중·실행 포함)·끝나지 않은 실행·
  // 떠 있는 내 시뮬(띄우는 중·끝내는 중·정리 대상). 모르면 보인다 — 실시간 끊김·첫 상태 전·로봇 목록 다시 받기 실패(stale)·시뮬 목록 전(처음으로 뒤 포함)·관리자 오류(설정 없음은 시뮬이 없다는 뜻이라 예외)
  const calm = phone && tab === 'drive' && !open && !simOpen && !toSim && net.at === 'open' && !stale
    && pool.every((r) => !r.unknown && !r.online && !r.mission && !rt.get(r.id).holder && !rt.get(r.id).releasing)
    && sv.listed && (!sv.managerError || sv.managerError === 'SIM_DISABLED') && !sv.mine.length && !sv.cleanup.length;
  // 고른 로봇이 후보에서 빠지면(지움·실기로 바뀜) 고르기 전으로, 총괄에게 정지할 시뮬이 없어지면 고르기를 닫는다(STOP 경로 0). 운영 관리자 STOP 은 그대로
  useEffect(() => { if (choose != null && !canStop) setChoose(null); else if (choose === ALL ? !allN : choose && !here.some((r) => r.id === choose)) setChoose(''); });
  // 서버가 구독을 거둠(담당 바뀜·로봇 지움): 그 로봇 조종 화면을 닫고 이유를 띠에, 목록은 다시 받는다. STOP 은 그대로 둔다
  const rv = rt.revoked(), [gone, setGone] = useState('');
  useEffect(() => {
    if (!rv) return;
    const hit = listed.find((r) => r.id === rv.robot), name = hit?.name ?? '로봇', closing = open && sub === rv.robot;
    if (hit?.sim) { refresh(); return; }   // 시뮬 슬롯은 끝내기·다시 띄우기마다 담당이 비었다 채워진다 — 띠 없이 목록만
    if (closing) go('drive');
    setGone(rv.reason === 'ROBOT_DELETED' ? `${name} 로봇이 지워져 목록에서 뺍니다.${closing ? ' 조종 화면을 닫았습니다.' : ''}`
      : `${name} 로봇의 담당이 바뀌어 이제 조종할 수 없습니다.${closing ? ' 조종 화면을 닫았습니다.' : ''} 필요하면 총괄 운영 관리자에게 문의하세요.`);
    refresh();
  }, [rv?.n]);
  // 서버가 sub 를 거절(404 — 목록의 어떤 로봇을 실시간으로 모름): 다른 구독은 그대로, 그 로봇은 «확인 안 됨». 처음이면 목록을 다시 받는다
  const ms = rt.missed(), [missed, setMissed] = useState('');
  useEffect(() => {
    if (!ms) return;
    setMissed(`목록의 로봇 중 실시간 상태를 받을 수 없는 로봇이 있습니다(지워졌거나 담당이 바뀌었을 수 있음).${ms.again ? ' 다음 목록 갱신 때 다시 확인합니다.' : ' 목록을 다시 받습니다.'}`);
    if (!ms.again) refresh();
  }, [ms?.n]);

  // 지도 편집을 저장하지 않았으면 다른 탭으로 가는 주소 바꿈(메뉴·뒤로 가기)을 되돌리고 그 화면에 묻는다
  useEffect(() => {
    const f = (e: HashChangeEvent) => {
      const h = location.hash, ask = leaveAsk();
      // 편집 중인 탭 = 떠나는 주소의 탭(시뮬 탭도 지도·시나리오 편집 — SIM-REAL-SPLIT). 이전 주소를 모르면 지도 탭
      const back = (e.oldURL && new URL(e.oldURL).hash) || '#/map';
      // 옛 시나리오 주소도 지도 탭을 다시 그리고 층을 옮기므로 같은 확인을 거친다(REVIEW-260 B1) — 취소하면 지금 편집·선택 그대로
      if (ask && (tabFromHash(h, false) !== tabFromHash(back, false) || oldScenario(h) != null)) { history.replaceState(null, '', back); ask(() => { location.hash = h; }); return; }
      // 임무 탭 주소면 임무 탭을 다시 그려 그 임무를 고른다. 다른 탭에서 맨 「#/missions」 로 오면 이미 새로 그리므로 다시 그리지 않는다
      // (TABFIX-1132 · 12/06: 다시 그려 첫 요청 묶음 · 시나리오 735 KB · 일정 454 KB · 지도 판 17 건이 두 번 나가 첫 로딩 10~23 s)
      const from = e.oldURL ? new URL(e.oldURL).hash : null;   // 이전 주소를 모르면(만든 사건) 예전처럼 다시 그림
      if (toMission(h) && (oldScenario(h) || from == null || oldScenario(from) != null)) setMapN((x) => x + 1);
      away.current = null; setWant(h);
    };
    addEventListener('hashchange', f); return () => removeEventListener('hashchange', f);
  }, []);
  const [mapN, setMapN] = useState(0);
  // 폰에서 담당 밖이며 요청할 수도 없는 주소는 로봇 연결로 돌리며 한 줄 알린다.
  const [foreign, setForeign] = useState(false);
  const [hot, setHot] = useState(false);   // 서버 끊김 줄 「핫스팟으로 바꾸기」 안내 펼침(W126 · 로봇 탭 섬과 같은 동작)
  useEffect(() => { if (phone && tab === 'drive' && sub && !borrow && !pool.some((r) => r.id === sub)) setForeign(true); }, [want]);
  // 폭이 바뀌어(창 줄이기·태블릿 돌리기) 고른 탭이 새 배치에 없으면 첫 탭을 보이되 그 주소를 기억해 두고, 그 탭이 있는 배치로 돌아오면 되돌린다.
  // 그 사이 사용자가 탭을 직접 고르면(주소 바꿈·메뉴·go) 기억을 지운다 — 고름이 이김
  const away = useRef<{ h: string; phone: boolean } | null>(null), was = useRef(phone);
  useEffect(() => {
    const flip = was.current !== phone; was.current = phone;
    const k = away.current;
    if (flip && k && tabFromHash(k.h, phone) === tabFromHash(k.h, k.phone)) { away.current = null; history.replaceState(null, '', k.h); setWant(k.h); return; }
    if (want === path || (path === '#/map' && scanFloorOf(want)) || (open && want === `${path}/scan`)) return;   // 지도 탭 · 폰 조종 화면 스캔 주소는 그대로(W139 · W148 · 새로고침 뒤 같은 스캔 화면)
    if (flip && !k && tabFromHash(want, !phone) !== tabFromHash(want, phone)) away.current = { h: want, phone: !phone };
    history.replaceState(null, '', path); setWant(path);   // 주소·원하는 탭도 보이는 탭으로 맞춤
  }, [path, want, phone]);
  const go = (t: TabId, id?: string) => { const h = `#/${t}${id ? `/${id}` : ''}`; away.current = null; setWant(h); location.hash = h; };
  useEffect(() => { if (!phone && kept.d) go('map'); }, [phone]);   // 폰 틀에서 PC 로 돌아오면 남겨 둔 지도 편집으로
  // 끝내기(drive.tsx endDrive) = 입력 0 → 조종권 반납 → 서버가 반납을 확인하면(rt releasing 이 지워지면) 로봇 연결로.
  // 거절·무응답이면 이 화면에 머물러 [다시 시도]·[연결 화면]. 연결 화면으로 가도 반납 확인 중은 그 로봇 카드에 남는다
  const driveRobot = borrow ?? robot;
  const rel = driveRobot ? rt.get(driveRobot.id).releasing : null, done = driveRobot ? rt.get(driveRobot.id).released : 0, seen = useRef<[string, number] | null>(null);
  useEffect(() => {
    if ((open || borrow) && driveRobot && seen.current?.[0] === driveRobot.id && seen.current[1] < done) { if (PHONE_V4.on && phone && v4Back.id === driveRobot.id) { v4Back.id = ''; go('home'); } else go('drive', phone && open ? driveRobot.id : undefined); }   // 폰 끝내기 뒤에도 고른 로봇 그대로(첫 화면 = 첫 내 로봇으로 바뀌던 것 · W187)
    seen.current = driveRobot ? [driveRobot.id, done] : null;
  });
  // t21-1: 끊긴 채 보낸 정지는 그 로봇이 다시 붙으면(서버가 받아 둔 정지를 먼저 전함) 확인된 것. 다음 STOP 전까지 «아직 닿지 않음»을 다시 띄우지 않는다
  // #529 H2: 다시 붙음(ONLINE)만으로는 지우지 않는다. 이 STOP 뒤 같은 소켓에서 끊기기 전보다 새 세대의 잠김(rt stop.latched)을 받아야 «다시 연결 · 잠긴 채 시작»
  // r2 M2: 기준 세대(g0)가 없으면 원래 잠김과 가를 수 없어 확인으로 치지 않음 · 거절 · 불확실이면 그 결과 글이 앞선다
  useEffect(() => { const ok = ctlOff.filter((id) => { const l = rt.get(id); return !!l.stop?.latched && l.stop.g0 >= 0 && taken(l); }); if (ok.length) { setCtlOff(ctlOff.filter((id) => !ok.includes(id))); setRelatch([...relatch, ...ok]); } });
  const halt = (rs: Robot[], all = false) => { for (const r of rs) rt.stop(r.id); if (all && mySim) sim.stop(); setStopped(rs); setAllSent(all ? Object.fromEntries(rs.map((r) => [r.id, rt.get(r.id).stop?.n ?? null])) : {}); setResNotes([]); setRealAsk(null); setCtlOff(ctl ? rs.filter((r) => !r.online).map((r) => r.id) : []); setRelatch([]); setSimStop(all && !!mySim); setChoose(null); setNoWay(''); setGrouped(false); };   // 로봇마다 기존 정지(rt.stop) 그대로 · 시뮬은 기존 sim.stop
  // 서버 실시간이 끊긴 STOP(d2 11-28 · B1~B3): 대상이 정해지지 않았으면 고르기 창 대신 정지할 수 있는 로봇 모두에 기존 정지(rt.stop · HTTP 대체 경로 포함)를 보내고
  // 결과는 로봇마다 한 줄(stopText). 보낼 로봇이 하나도 없을 때만 «로봇에 닿을 길 없음» 한 줄(via none) · 서버가 다시 붙으면 «보내지 못했음» 으로 바꿔 닫을 때까지 둔다
  // grouped = 서버 끊김 폰 STOP 결과를 같은 결과끼리 한 줄로(로봇 이름만 나열 · 폰 말풍선 줄이기)
  const [grouped, setGrouped] = useState(false), [offAt, setOffAt] = useState<string[]>([]);   // offAt = 보낼 때 끊겨 있던 로봇
  /** 서버 끊김 폰 STOP: 정지 가능한 로봇 모두에 기존 정지(rt.stop · HTTP 대체 포함), 결과는 묶음 줄 */
  const haltDown = (rs: Robot[]) => { halt(rs); setGrouped(true); setOffAt(rs.filter((r) => !r.online).map((r) => r.id)); };
  const [noWay, setNoWay] = useState<'' | 'down' | 'back'>(''), down = net.at !== 'open' && net.at !== 'connecting' && net.at !== 'idle';
  // 대상 없음 · 고르기 닫힘 = 누르면 고르기만 엶 → 접근 이름 · title 도 그 동작(Codex 00a68908 P2 · 보이는 글 「모두 정지 (N 대)」 는 결정 76 그대로)
  const stopOpens = !stopGoes && !toSim && canStop && !(phone && down) && !(choose === ALL && allN), tr = (k: string) => (lang === 'en' ? en(k) ?? k : k);
  useEffect(() => { if (!down && noWay === 'down') setNoWay('back'); }, [down]);
  const stop = () => {
    if (realAsk) setRealAsk(null);   // 실기 확인 창이 열린 채 STOP · Space = 재개 취소 · 바로 STOP 흐름(고르기 · Codex 2bf41b7d P2)
    // Q1(11-28): 폰 · 서버 끊김 · 대상 없음 · 시뮬 화면 밖에서 내 시뮬이 떠 있으면 내 시뮬(sim.stop · 직결이면 직결 먼저)과 정지 가능한 실기(B1) 둘 다
    const real = stops.filter((r) => !r.sim);
    if (toSim && phone && down && !open && !simOpen && real.length) { try { haltDown(real); } finally { setSimStop(true); sim.stop(); } return; }   // 실기 먼저 · 한쪽이 던져도 다른 쪽은 나간다
    if (toSim) { setNoWay(''); return sim.stop(); }   // 시뮬이 고르기 밖이면 그 슬롯만(직결이면 에이전트, 연결 전·끊김이면 정리). 다른 로봇으로 새지 않음
    if (!canStop) return;
    if (phone && down && !target) {   // 관제 탭(PC)은 W1 의 «모두 정지» 고르기 그대로
      if (stops.length) { haltDown(stops); return; } setStopped([]); setChoose(null); setNoWay('down'); return; }
    if (!target && choose === ALL && allN) return halt(every, true);
    const r = target ?? here.find((x) => x.id === choose); if (r) halt([r]); else setChoose(allN ? ALL : here.find((x) => rt.get(x.id).lease || rt.get(x.id).releasing)?.id ?? ''); };
  // Space = STOP, 모든 화면(F-COM-01) — 단, 초점이 글 입력칸이면 띄어쓰기로 둔다(10-20 사용자 결정, 화면 STOP 단추는 그대로).
  // 수정키·다른 키 처리보다 먼저, 초점 있는 단추가 눌리지 않게 막는다
  const stopKey = useRef(stop); stopKey.current = stop;
  const pickPress = useStopPress(stop), barStop = useStopPress(stop);
  // Sonnet 5: Enter 를 누른 채 두면 키 반복 keydown · 그 click(detail 0)이 고르기를 연 뒤 곧바로 모두 정지로 가지 않게. 반복은 새 누름이 아니다
  const held = useRef(false), pickBtn = useRef<HTMLButtonElement>(null), bySpace = useRef(false);   // bySpace = 전역 Space 가 지금 누르는 click(#529 M3)
  // A4: 고르기가 «모두 정지»가 되면(처음 열림 · 다른 로봇에서 되돌림) 정지 단추에 초점. Enter 반복이 머리 STOP 으로 가지 않게
  const opened = useRef(false);
  useEffect(() => { if (choose === ALL && !opened.current) pickBtn.current?.focus(); opened.current = choose != null; }, [choose]);
  const pickKeys = { onKeyDown: (e: { key: string; repeat: boolean; preventDefault: () => void }) => { if (e.key !== 'Enter') return; held.current = e.repeat; if (e.repeat) e.preventDefault(); },
    onKeyUp: (e: { key: string }) => { if (e.key === 'Enter') held.current = false; }, onBlur: () => { held.current = false; },
    onClick: (e: { detail: number; nativeEvent: Event }) => { if (!e.detail && held.current && !bySpace.current) return; pickPress.onClick(e); } };
  useEffect(() => {
    // 초점이 정지 단추(useStopPress)면 그 단추의 정지(시뮬 정지·서버 경유 STOP — 고르기 창·뒤의 다른 로봇으로 새지 않게, RV-457 3)
    const own = (t: EventTarget | null) => (t instanceof HTMLElement && t.closest<HTMLElement>('[data-stop-press]')) || null;
    // 한 자리 규칙(Codex 재검토 11-29): Space 는 STOP 만. 기본 동작(단추 누름)을 막고 초점 요소까지 내려가지 않게 한다(칩 · 토글의 Space 처리도 안 받음).
    // 같은 window 의 다른 처리기(조종 화면 입력 0 · drive · serverdrive)는 그대로 받는다. 글 입력칸은 위에서 빠져 띄어쓰기
    const down = (e: KeyboardEvent) => { if (e.code !== 'Space' || typing(e.target)) return; e.preventDefault(); e.stopPropagation(); if (!e.repeat) { const b = own(e.target); if (b) { bySpace.current = true; try { b.click(); } finally { bySpace.current = false; } } else stopKey.current(); } };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space' && !typing(e.target)) { e.preventDefault(); e.stopPropagation(); } };
    addEventListener('keydown', down, true); addEventListener('keyup', up, true);
    return () => { removeEventListener('keydown', down, true); removeEventListener('keyup', up, true); };
  }, []);

  const cur = tabsFor(phone).find((t) => t.id === tab)!, title = !phone || tab !== 'drive' ? labelOf(cur, user.role) : open || simOpen ? '조종' : '로봇 연결';
  // ⋯ 지도 스캔: 로봇 연결 화면이면 스캔 칸, 실기 조종 화면이면 영상 칸 위 겹(u14_2). 겹: 'pick' = 로봇 고르기부터(열린 세션이면 건너뜀) · 'go' = 이미 고름(몰며 스캔 · 다른 로봇 고름)
  // 겹이 열린 동안 주소 = #/drive/<로봇>/scan(PC #/map/scan/<층> 과 같은 길 · 새로고침 · 다시 로그인 뒤 같은 스캔 화면 · W148 S2-4)
  const scanAt = open ? `#/drive/${sub}/scan` : '';
  const [scan, setScan] = useState<false | 'pick' | 'go'>(() => (!!scanAt && want === scanAt ? 'pick' : false)), more = useRef<HTMLDetailsElement>(null);
  const checkBot = v4 && tab === 'check' ? pool.find((r) => r.id === sub) : undefined;   // 폰 4 판: 출발 전 점검 로봇
  useEffect(() => setScan(!open ? false : takeScanAfter(robot?.id) ? 'go' : location.hash === scanAt ? 'pick' : false), [open, open && robot?.id]);   // 스캔 칸 「조종하며 스캔」 으로 연 조종 화면이면 스캔 겹을 바로(W70)   // 조종 화면을 열거나 닫으면 스캔 칸 · 겹은 내려간다(서버 스캔은 그대로 · 다시 열면 진행이 보임)
  useEffect(() => { if (!open) return; const h = scan ? scanAt : `#/drive/${sub}`, at = location.hash;
    // 겹 안 단추가 다른 탭으로 옮겼으면(스캔 저장 「지도 보기」 → #/map · Codex 12/06 17:17 막음 1) 조종 주소로 되쓰지 않는다
    if (at !== scanAt && at !== `#/drive/${sub}`) return;
    if (want !== h && (want === scanAt || want === `#/drive/${sub}`)) { history.replaceState(null, '', h); setWant(h); } }, [scan, open, sub]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [bye, setBye] = useState(false);   // 폰 ⋯ 로그아웃 확인 창(W182)
  const shut = (e: { currentTarget: Element }, f: () => void) => { e.currentTarget.closest('details')?.removeAttribute('open'); f(); };
  // 알림 한 자리(W118 · 팀장 21:52): 로봇 조종 화면(PC 로봇 탭 · 큰 보기)이 그 로봇 섬을 그리는 동안 그 로봇의 알림(화면을 떠나 세움 · 요청 답 처리 안 됨 · 연결 끊김)은 머리줄 상자 대신 섬에.
  //  섬이 없는 화면(관제 · 설정 · 폰 등)은 그대로 머리줄 · 띠
  const isleRobots = useIslandRobots(), inIsle = (id: string) => !phone && isleRobots.includes(id);
  const problems = pool.filter((r) => lost(r) && !inIsle(r.id));
  const ctx: Ctx | null = robot ? { user, robot, robots: tab === 'history' || tab === 'map' || tab === 'fleet' ? withSlots : pool, pick: setRid, go, open, phone, setMe, refresh, cancel, focus, dash,
    scan: phone && open && scan ? <ScanOver key={robot.id} user={user} robot={robot} robots={robotsFor(user, robots)} picked={scan === 'go'} close={() => setScan(false)} toList={() => { setScan(false); setList(true); }} cancel={cancel} /> : undefined } : null;
  const Body = BODY[tab];
  const none = <section className="lv-card" aria-label="로봇 없음"><h2>로봇이 없습니다</h2><p className="lv-note">{user.role === 'ORG_ADMIN' ? '등록된 로봇이 없습니다. 운영 관리자가 실기 로봇을 연결하거나 시뮬 탭에서 띄우면 여기에 보입니다.' : NO_ROBOT}</p></section>;

  const navTab = tab === 'terrain' ? 'map' : tab;   // 지형 만들기는 지도 탭 안 화면(11-19)
  const link = (t: Tab, cls: string) => {
    const badge = t.id === 'approval' ? dash.d?.approvals_pending ?? 0 : 0;   // 서버 수 그대로: 총괄 = 조직 전체 대기, 운영 관리자 = 내 대기 요청
    return <a key={t.id} className={`${cls}${t.id === navTab ? ' cur' : ''}`} href={`#/${t.id}`} aria-current={t.id === navTab ? 'page' : undefined}
      aria-label={badge ? `${labelOf(t, user.role)} ${badge}건` : undefined} onClick={(e) => { const tt = t.id; if (isTopTab(tt)) { const top = () => { tabTop[tt] = true; if (tab === tt) setMapN((x) => x + 1); }; if (tab === tt && leaveAsk()) { e.preventDefault(); leaveAsk()!(() => { top(); location.hash = `#/${tt}`; }); return; } top(); } if (!leaveAsk()) { away.current = null; setWant(`#/${t.id}`); } }}>
      {t.icon}{labelOf(t, user.role)}{badge > 0 && <span className="fh-badge" aria-hidden="true">{badge}</span>}</a>;
  };

  const p4page = v4 && !open && !simOpen && !borrow && !(scan && tab === 'fleet') && (['home', 'fleet', 'check', 'history', 'settings', 'map'] as TabId[]).includes(tab);
  const u1 = phone && open;   // 폰 실기 조종 화면 = 시안 u1 틀(머리줄 없음 · 정지는 화면 안)
  const dotEl = (() => {   // 좁은 폰은 점만 보이고 글은 화면 읽기용으로 남는다(frame.css .fh-dot-t)
        const [cls, dot, t] = net.at === 'open' ? ['ok', '●', '연결'] : net.at === 'connecting' || net.at === 'idle' ? ['', '○', '연결 중'] : ['bad', '■', net.at === 'denied' ? '연결 거부' : '연결 끊김'];
        // 폰 실기 조종(u1)에서 끊기면 점 대신 빗금 그은 구름(시안 u1_8 · 빨강)
        // 폰 실기 조종(u1)은 시안 u1_2 의 구름 칸 = 서버 연결(PC 머리줄 서버 글과 같은 출처 net)
        const mark = u1 && cls !== 'bad' ? <svg data-u1-cloud width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={cls ? undefined : { opacity: .5 }}><path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9z" /></svg>
          : u1 && cls === 'bad' ? <svg data-cloud-off width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#e5484d" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z" /><path d="M3 3l18 18" /></svg> : <i aria-hidden="true">{dot}</i>;
        return <span className={`fh-dot${cls ? ` ${cls}` : ''}`} data-link={cls === 'bad' ? net.at : undefined} title={t}>{mark}<span className="fh-dot-t">{t}</span></span>;
      })();
  // 폰 u1 상태 줄 Wi-Fi 칸 = 로봇 연결(robot.online · 서버가 끊겨 모르면 흐리게). 글은 화면 읽기용
  const robotLinkEl = (() => {
    const [cls, t] = !robot || robot.unknown ? ['', '로봇 연결 모름'] : robot.online ? ['ok', '로봇 연결'] : ['bad', '로봇 연결 끊김'];
    return <span className={`u1-link${cls ? ` ${cls}` : ''}`} data-u1-robot-link title={t}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0" /><circle cx="12" cy="19.5" r="1" />{cls === 'bad' && <path d="M3 3l18 18" />}</svg><span className="fh-dot-t">{t}</span></span>;
  })();
  // Escape 는 메뉴 안에서도 닫는다(로봇 연결 · 기록 머리에는 data-u1 이 없어 문서 Escape 가 닿지 않음 · Codex 3e9de32d P3)
  const moreEl = <details className="fh-more" ref={more} onKeyDown={(e) => { const d = more.current; if (e.key === 'Escape' && d?.open) { d.open = false; d.querySelector('summary')?.focus(); } }}>{u1   // 시안 u1_2 셋째 칸(설정) = 이 ⋯ 메뉴
        ? <summary aria-label="설정 · 더 보기"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" /></svg></summary>
        : <summary aria-label="더 보기">메뉴</summary>}   {/* mai 12:28 · MOB 14:20 사진: 「⋯」 단추 대신 글 (옛: ⋯) */}
        <div className="card">{u1 && robot && (!!rt.get(robot.id).lease || !!rel) && <button type="button" className="btn" disabled={!!rel} onClick={(e) => shut(e, () => endDrive(robot.id, go))}>끝내기</button>}   {/* 조종권이 없으면 끝낼 것이 없다(내 로봇 화면이 곧 첫 화면 · W78) · 「조종 끝내기」 는 이 하나(mai 17:22 결정 7) */}
          {u1 && depth && <button type="button" className="btn" aria-pressed={depth.on} data-menu-depth onClick={(e) => shut(e, depth.flip)}>{depth.on ? '카메라 보기' : '깊이 보기'}</button>}{/* 깊이 보기는 오른쪽 줄이 아니라 ⋯ 안(mai 17:22 결정 7 · 조종 중 큰 보기만 바꿈) */}
          {u1 && checkOpen && <button type="button" className="btn" data-menu-check onClick={(e) => shut(e, checkOpen)}>{CHECK_MENU}</button>}{/* 시안 u2_4 순서 점검(W90 PhoneCheck) · 끊김 띠 단추가 PC 와 같은 「다시 연결」 이 되어 입구를 ⋯ 로(W150 · 팀장 02:55 잘된 부분 유지) */}{inApp() ? null : canFull() ? <button type="button" className="btn" aria-pressed={full} data-full onClick={(e) => shut(e, toggleFull)}>{full ? '전체화면 끄기' : '전체화면'}</button>
          : !installed() && <p className="lbl" data-full-tip>공유 → 홈 화면에 추가를 누른 뒤 그 아이콘으로 열면 주소창 없이 넓게 보입니다.</p>}
          {tab === 'drive' && !simOpen && <ScanStart user={user} robots={open && robot ? [robot] : pool} label={PHONE_SCAN} start={() => { more.current?.removeAttribute('open'); setScan('pick'); }} />}
          {/* 시안 u1 에 입구가 없는 것(W78 · 시안에 없음 · 남김): 로봇 목록(다른 로봇 · 새 로봇 연결 · 조종권 요청) · 기록 · 설정 · 로그아웃 */}
          {phone && !(tab === 'drive' && !open && !simOpen) && <button type="button" className="btn" data-menu-robots onClick={(e) => shut(e, () => { setList(true); go('drive'); })}>로봇 연결</button>}
          {tab !== 'history' && <button type="button" className="btn" onClick={(e) => shut(e, () => go('history'))}>기록</button>}
          {phone && tab !== 'settings' && <button type="button" className="btn" onClick={(e) => shut(e, () => go('settings'))}>설정</button>}
          <ThemePick />
          {logout && <button type="button" className="btn" data-menu-logout onClick={(e) => shut(e, () => setBye(true))}>로그아웃</button>}</div></details>;   // 폰 로그아웃 = ⋯ 맨 아래 한 줄 · 확인 창 하나(W182 · 폰 시안에 로그아웃 자리 없음)
  const byeEl = bye && logout && <div className="fh-pick" role="alertdialog" aria-label="로그아웃 확인" data-logout-ask>
      <span>로그아웃할까요?</span>
      <button type="button" className="btn pri" data-logout-go onClick={() => { setBye(false); logout(); }}>로그아웃</button>
      <button type="button" className="btn" onClick={() => setBye(false)}>취소</button></div>;
  const pickMark = (k: 'lease' | 'releasing') => (lang === 'en' ? { lease: 'I am driving', releasing: 'confirming release' } : { lease: '내가 조종 중', releasing: '반납 확인 중' })[k];   // 정지 고르기 줄은 로봇 이름을 옮기지 않으므로(translate=no) 꼬리만 여기서
  const realEl = realAsk && <div className="fh-pick" role="dialog" aria-label="실기 일으키기 확인" data-real-ask>
      <span style={LINE}>{`실기 ${realAsk.ids.length} 대를 일으키고 재개합니다 · 주변에 사람이 없는지 보세요`}</span>{/* 한 글 조각(영어판 규칙 · lang.en) */}
      <span style={LINE} data-real-ask-tab>{TAB_NOTE}</span>
      <button type="button" className="btn pri" data-real-ask-go onClick={realGo}>일으키고 재개</button>
      <button type="button" className="btn" data-real-ask-cancel onClick={() => setRealAsk(null)}>닫기</button></div>;
  const pickEl = realEl || choose != null && !target && canStop && (here.length || allN ? <div className="fh-pick" role="dialog" aria-label="정지할 로봇 고르기" data-stop-pick>
      <span>어느 로봇을 정지할까요?</span>
      <select className="fh-user" aria-label="정지할 로봇" value={choose} onChange={(e) => setChoose(e.target.value)}>
        {!!allN && <option value={ALL} data-a23="stop-all">{`모두 정지 (${allN} 대${cut.length ? ` · 끊김 ${cut.length}` : ''}${unsure.length ? ` · 상태 모름 ${unsure.length}` : ''})`}</option>}
        {!choose && <option value="">로봇 고르기</option>}
        {here.map((r) => <option key={r.id} value={r.id} translate="no">{r.name}{rt.get(r.id).lease ? ` (${pickMark('lease')})` : rt.get(r.id).releasing ? ` (${pickMark('releasing')})` : ''}</option>)}</select>
      <button type="button" className="fh-stop" disabled={!choose} ref={pickBtn} {...pickPress} {...pickKeys}>정지</button>
      <button type="button" className="btn" onClick={() => setChoose(null)}>닫기</button>
      {noSrv.map((r) => <span key={r.id} style={LINE} data-stop-noserver={r.id}>실기 <span translate="no">{r.name}</span> 는 서버 경유 조종이 꺼져 있을 수 있습니다 · 정지는 보내고 결과는 아래 띠에 보입니다. 닿지 않으면 현장 폰이나 현장에서 멈추세요</span>)}
      {!!realOff.length && <span style={LINE} data-cant-real>실기 로봇 {realOff.length} 대는 모두 정지에서 빠짐 · 운영자 폰이나 현장에서 멈추세요</span>}
      {choose === ALL && !!kinds && <span style={LINE} data-stop-kinds>{kinds}</span>}
      {choose === ALL && !!pre.length && <span style={LINE} data-stop-pre>연결 전 로봇 {pre.length} 대 · 정지를 보낼 수 없음</span>}
      {choose === ALL && cut.map((r) => <span key={r.id} style={LINE} data-stop-lost={r.id}>▲ {lostStop(r)}</span>)}
      {choose === ALL && unsure.map((r) => <span key={r.id} style={LINE} data-stop-unsure={r.id}>▲ {unsureStop(r)}</span>)}
    </div> : <div className="fh-pick" role="alertdialog" aria-label="멈출 로봇 없음" data-no-stop>
      <span>▲ 이 앱으로 멈출 로봇이 없습니다 · 현장에서 로봇을 직접 멈추세요.</span>
      <button type="button" className="btn" onClick={() => setChoose(null)}>닫기</button>
    </div>);
  // 머리줄 STOP · 모두 정지 결과(W118 · mai 00:56): 로봇 탭(섬이 열림)이면 따로 카드 없이 섬 한 줄(useIslandFeed). 섬 로봇 자신의 줄은 섬 정지 줄(d.stopLine)이 말하므로 뺌. 섬 없는 화면은 지금 카드 그대로
  const isleOn = !phone && isleRobots.length > 0, stopX0 = isleOn ? stopped.filter((r) => !inIsle(r.id)) : stopped;
  // 폰 서버 끊김 중 정지(보내는 중 · 접수 확인 못 함) 결과는 끊김 띠 한 곳(STOP_TRIED_DOWN)이 말함: 따로 띠가 「다시 연결」 을 덮고 「서버에 연결하지 못했습니다」 를 되풀이하지 않게(W168 · GATE bef5d815).
  // 조종 화면(u1)은 그 로봇 띠(drive.tsx data-u1-down)가 말하므로 그 로봇만. 서버가 답한 결과(거절 · 대체 경로 접수)와 다시 연결된 뒤는 지금 그대로
  const linkDown = net.at === 'lost' || net.at === 'denied';
  const tried = (r: Robot) => { const p = rt.get(r.id).stop?.phase; return phone && linkDown && (!u1 || r.id === robot?.id) && (p === 'sending' || p === 'unsure'); };
  const stopTried = stopX0.some(tried), stopX = stopTried ? stopX0.filter((r) => !tried(r)) : stopX0;
  const stopEls = ([
      ...(grouped ? groupStops(stopX, (id) => rt.get(id), offAt, (r) => pool.find((x) => x.id === r.id) ?? r, lang) : []),
      ...(grouped ? [] : stopX).map((r) => { const s = rt.get(r.id).stop, now = pool.find((x) => x.id === r.id) ?? r;
        // 폰 정지 접수 확인 못 함(끊긴 동안 누른 정지 · 복귀 뒤 포함): 끊김 띠와 같은 결의 한 줄 한 뜻 · 서버 일반 오류 글 없음 · 현장 정지 안내(W173 · run17)
        if (phone && s?.phase === 'unsure') return <span key={`stop-${r.id}`} data-stop-band data-persist data-stop-group="unsure"><span>▲ <span translate="no">{r.name}</span> {STOP_UNSURE_UP}</span></span>;
        if (relatch.includes(r.id) && now.online) return <span key={`stop-${r.id}`} data-stop-band data-stop-relatched={r.id}>■ <span translate="no">{r.name}</span> 다시 연결 · 잠긴 채 시작</span>;
        return ctlOff.includes(r.id) && s?.phase === 'sent' ? lost(now) || now.online ? <span key={`stop-${r.id}`} data-stop-band data-persist data-stop-lost={r.id}>▲ {lostSent(r)}</span>
          : <span key={`stop-${r.id}`} data-stop-band data-persist data-stop-unsure={r.id}>▲ {unsureStop(r)}.</span>
          : u1 && s?.phase === 'failed' ? <span key={`stop-${r.id}`} data-stop-band data-persist data-stop-failed-phone>▲ <span translate="no">{r.name}</span> 정지 요청을 보내지 못했습니다.{' '}
            {s.code === 'PHONE_DIRECT_REQUIRED' ? PHONE_DIRECT_PHONE : s.why}{' '}{PHONE_STOP_NOW}</span>   // 폰 조종 화면: 실패는 그대로, 서버 「현장 폰에서 직접」 대신 지금 할 일(W1 점검 문제 5)
          : u1 && stopWaiting(r, rt.get(r.id)) ? <span key={`stop-${r.id}`} data-stop-band data-persist data-stop-wait><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4M12 17h.01" /></svg>명령이 닿지 않았습니다<small><Ago at={s!.at} /> 초 지남</small></span>   // 시안 u1_7: 경고 아이콘 + 굵은 글 + 옅은 「2 초 지남」
          : u1 && stopLatched(r, rt.get(r.id)) ? r.id !== robot?.id || PHONE_V4.on ? null :   // 4 판은 조종 화면 섬(drive p4-isle)이 단추와 함께 그림
            <span key={`stop-${r.id}`} data-stop-band data-u1-latch={r.name}>{latchLine({ why: refusedText(rt.get(r.id).state?.unlock_refused) })}</span>   // 폰 정지 잠금 = PC 섬 · 관제 타일과 같은 함수 · 같은 서버 값(W181 · W133 mai 03:56) · 이름 없는 줄이라 지금 고른 로봇 것만(다른 로봇은 이름 붙은 알림 섬 · 종 · W187)
          : !phone && stopLatched(r, rt.get(r.id)) ? null   // W181: PC 의 확인된 정지 잠금은 그 로봇 화면(섬 · 관제 타일)에서만 · 다른 로봇 화면 섬 · 지도 탭 알림으로 따라오지 않음
          : !stopText(r, rt.get(r.id)) ? null   // W190: 풀린 뒤 글 없는 정지 기록은 띠를 그리지 않음(C5 폰 빈 분홍 띠 G-40b · G-42)
          : <span key={`stop-${r.id}`} data-stop-band data-persist={stopHold(r, rt.get(r.id)) || undefined}><StopNote>{stopText(r, rt.get(r.id))}</StopNote></span>; }),
      // A3: 모두 정지에 센 내 시뮬의 결과(직결 · 정리 · 보낼 길 없음)
      simStop && !!simStopText(sim.get()) && <span key="sim-stop" data-stop-band data-sim-stop-band data-persist={simStopHold(sim.get()) || undefined}><StopNote>{simStopText(sim.get())}</StopNote></span>
  ] as unknown[]).filter((x): x is JSX.Element => !!x && typeof x === 'object');
  const leftName = (robot: string) => (listed.find((r) => r.id === robot) ?? pool.find((r) => r.id === robot))?.name ?? '로봇';
  const isleNames = isleOn ? isleRobots.map(leftName) : [];
  useEffect(() => { if (net.at !== 'lost' && net.at !== 'denied') setHot(false); }, [net.at]);
  const bandItems = [   // PC = proto/toasts(머리줄 가운데 한 자리 · 위에서 내려와 몇 초 뒤 올라가 사라짐 · 차례로 한 장 · data-persist(정지 실패 · 닿지 않음 · 상태 모름 · 서버 연결 끊김 · 닿을 길 없음 · 로봇 연결 끊김 · 폰에서만 멈춤 · 조종권 회수)는 풀릴 때까지 남김 · 정지 결과는 한 장에 로봇마다 한 줄), 폰 = 예전 띠
      note && <span key="note">▲ {note}</span>,
      gone && <span key="revoked" data-revoked data-persist>▲ {gone} <button type="button" className="btn" onClick={() => setGone('')}>닫기</button></span>,
      foreign && <span key="foreign" data-foreign>▲ {user.role === 'ORG_ADMIN' ? '목록에 없는 로봇입니다. 로봇 목록을 다시 받은 뒤 고르세요.' : '담당 로봇이 아닙니다. 내 로봇만 열 수 있습니다.'} <button type="button" className="btn" onClick={() => setForeign(false)}>닫기</button></span>,
      missed && <span key="missed" data-missed>▲ {missed} <button type="button" className="btn" onClick={() => setMissed('')}>닫기</button></span>,
      // 서버 끊김(W126 · R35): 로봇 탭 섬 「서버 연결 끊김 · 다시 연결 중」 과 같은 한 줄 · 다시 연결 · 핫스팟 안내는 줄 끝 단추. 로봇 탭(섬)이면 섬 줄이 말하므로 여기 없음
      // 폰 = 조종 화면 띠와 같은 글(정지 길 「… · 정지는 리모컨으로」 · W153 · W159) · 끊긴 동안 누른 정지 결과도 이 줄 글(STOP_TRIED_DOWN · W168)
      !u1 && !isleOn && (net.at === 'lost' || net.at === 'denied') && <span key="link" data-link-band data-persist>▲ {phone ? (stopTried ? STOP_TRIED_DOWN : net.at === 'denied' ? SERVER_DENIED_STOP : SERVER_OFF_STOP) : net.at === 'denied' ? serverDenied(net.short) : SERVER_OFF}
        {hot && <span className="ihot" data-hotspot-guide><HotSteps /></span>}
        {' '}<button type="button" className="btn" data-reconnect onClick={() => rt.reconnect()}>다시 연결</button>
        {!phone && <button type="button" className="btn" aria-expanded={hot} data-hot onClick={() => setHot(!hot)}>{HOT_LABEL}</button>}</span>,
      noWay === 'down' && <span key="none" data-stop-none data-persist>▲ 로봇에 닿을 길 없음 · 현장에서 멈추세요. 서버 연결이 끊겼고 이 폰은 로봇과 직결되어 있지 않아 정지 명령을 보내지 못했습니다.</span>,
      noWay === 'back' && <span key="none" data-stop-none data-stop-none-back data-persist>▲ 서버 다시 연결됨 · 앞선 정지는 보내지 못했음 · 로봇 상태를 확인하세요. <button type="button" className="btn" onClick={() => setNoWay('')}>닫기</button></span>,
      // A2: 관제에서 보낸 정지(한 대 · 모두)가 보낼 때 붙지 않은 로봇이고 서버가 받았으면(sent) «아직 닿지 않음 · 상태 모름». 보내는 중 · 대체 경로 · 실패 · 불확실, 정지 뒤 끊김은 기존 글 그대로
      ...stopEls,
      // 모두 재개 결과 · 뺀 로봇과 까닭: 로봇마다 한 줄(모두 정지 결과와 같은 꼴)
      ...resNotes.map((n) => <span key={`res-${n.robot}`} data-stop-band data-resume-res={n.robot} data-tone={n.tone}>{n.tone === 'ok' ? '■' : '▲'} <span translate="no">{n.name}</span> · {n.text}</span>),
      // A3 (팀장 11/29 19:10): 직접 조종 중 화면을 떠나 그 자리에 세운 로봇(임무 중인 로봇은 계속 가서 여기 없음). 다시 조종권을 받거나 닫기까지
      // 다른 로봇의 화면 벗어남은 종에서 확인한다. 지금 보는 로봇의 띠에는 그 로봇의 안내만 표시한다.
      ...rt.left().filter(({ robot: id }) => !inIsle(id) && (!u1 || id === robot?.id)).map(({ robot, run }) => <span key={`left-${robot}`} data-stop-band data-persist data-tone="warn" data-hidden-stop={robot} data-hidden-run={run || undefined}>▲ {HIDDEN_STOP(leftName(robot), run)}{' '}
        <button type="button" className="btn" onClick={() => rt.dismissLeft(robot)}>닫기</button></span>),   // 한 줄 「K 세움 · 화면 벗어남」(임무 쪽 「 · 재개로 이어 가기」) · 긴 까닭은 종에만(W128 · 손가락 · 폰은 title 이 안 보임)
      // 요청 창 수락 · 거절이 서버에서 처리되지 않음(조정 22:21 · 창은 이미 닫혀 조종 화면 밖이면 말이 없었음). 어느 화면이든 닫기까지
      ...pool.filter((r) => rt.get(r.id).answerFail && !inIsle(r.id)).map((r) => { const a = rt.get(r.id).answerFail!;
        return <span key={`answer-${r.id}`} role="alert" data-tone="warn" data-persist data-answer-fail={r.id} data-answer-code={a.code}>▲ <span translate="no">{r.name}</span> <span>{(a.code === 'TIMEOUT' || a.code === 'NO_GRANT' ? ANSWER_LOST : ANSWER_FAIL)[a.accept ? 'accept' : 'reject']}</span>{' '}
          <button type="button" className="btn" onClick={() => rt.dismissAnswer(r.id)}>닫기</button></span>; }),
      // 실기 17 (P3 · P64): 폰은 띠가 화면 위에 쌓여 스캔 준비 창 · 층 고르기 · 시작 단추를 덮었다(끊긴 로봇마다 세 줄).
      // 폰은 지금 고른 로봇만 긴 글, 나머지 끊긴 로봇은 한 줄로 묶음(이름 · 대 수). 낱 로봇 까닭은 종과 로봇 목록에서 본다. PC 는 그대로
      ...lostLines(phone, problems, robot?.id),
      ...incidents.fresh.slice().reverse().map((event) =>
        <span key={`demo-${event.id}`} data-tone="warn" data-demo-toast={event.id}>
          <a style={{ color: 'inherit' }} href={incidentLink(event)}>{incidentText(event)}</a>{' '}
          <button type="button" className="btn" onClick={() => incidents.close(event.id)}>닫기</button>
        </span>),
  ].filter((x): x is JSX.Element => !!x && typeof x === 'object');
  // 이미 정지 잠금인 로봇은 화면 벗어남 세움을 종에 다시 남기지 않음(W185 흐름 · 주관 19:52)
  // 긴 까닭은 종에만(W128 · mai 02:43): 화면 벗어나 세움 · 서버 거부. 섬 줄은 짧은 까닭까지. 같은 일은 한 번(열쇠 · 로봇 탭 섬이 먼저 남겼으면 건너뜀)
  useEffect(() => { for (const { robot, run, n } of rt.left()) if (!inIsle(robot) && rt.get(robot).state?.latched !== true) bellNote(robot, HIDDEN_STOP(leftName(robot), run), run ? HIDDEN_RUN_WHY : HIDDEN_WHY, `left-${robot}-${n}`); });
  const wasDenied = useRef(false);
  useEffect(() => { const d = net.at === 'denied'; if (d && !wasDenied.current) bellNote('', serverDenied(net.short), net.why ?? '', `denied-${++deniedSeq}`); wasDenied.current = d; }, [net.at]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 알림 한 자리(W126 · mai 01:48 R35): 로봇 탭(섬이 열림) = 로봇 화면 섬에 줄로(useIslandFeed) · 다른 탭 = 머리줄 아래 가운데 작은 섬(Toasts) · 폰 = 예전 띠
  useIslandFeed('stops', isleOn ? bandItems : null);
  const bandBody = <Toasts pc={!phone}>{isleOn ? [] : bandItems}</Toasts>;
  // 폰 u1 세로: 띠는 조종 화면 위 띠 줄(.u1-says) 맨 위 칸에 · 끊김 「다시 연결」과 한 줄로 쌓여 덮지 않음(Codex 715442e0 P2). 가로(시안 u1_7) · 다른 화면은 그대로
  const bandEl = u1 && tall && bandSlot ? createPortal(bandBody, bandSlot) : bandBody;
  // PC 설정(시안 u9) = 무대(.proto) 바로 아래 1920 × 1080 화면. 옛 틀(.fh-main 여백 16 · 스크롤 · 머리줄 아래로 밀림)에 넣지 않는다
  const bare = !phone && tab === 'settings' && !simOpen;
  const mainEl = <main className="fh-main" aria-label={title} style={bare ? { display: 'contents' } : undefined}><Guard key={`${tab}${simOpen ? '-sim' : ''}`} exit={simOpen ? sim.leave : undefined}>{simOpen ? sv.real ? <RealDrive /> : <SimDrive shrink={setSmall} />
        : v4 && tab === 'home' ? <PhoneHome user={user} roleName={user.leaseSite ? '현장 책임자' : ROLE_NAME[user.role]} robots={pool} robot={robot} go={go} logout={logout} cancel={cancel} light={light} />   // 폰 4 판 홈(로그인 뒤 첫 화면)
        : v4 && tab === 'fleet' && sub === 'add' ? <AddRobot user={user} mine={pool.map((r) => r.id)} names={pool.map((r) => r.name)} close={() => go('fleet')} refresh={refresh} cancel={cancel} />   // 「+ 로봇 등록」 = 기존 QR 등록 흐름
        : v4 && tab === 'fleet' ? <PhoneRobots user={user} robots={pool} picked={robot?.id} pick={setRid} go={go} refresh={refresh} scan={(r) => { setRid(r.id); scanAfterOpen(r.id); }} light={light} canAdd />
        : v4 && tab === 'map' ? <PhoneMap robots={pool} go={go} scan={() => go('fleet')} cancel={cancel} light={light} />   // 폰 5 판 지도 탭(컬러 렌더)
        : v4 && tab === 'check' ? (checkBot ? <PhonePre key={checkBot.id} robot={checkBot} server={net.at === 'open'} go={go} again={refresh} light={light} /> : none)   // 출발 전 점검 → 조종
        : phone && scan && tab === 'drive' && !open ? <ScanPanel key={user.id} user={user} robots={robotsFor(user, robots)} close={() => setScan(false)} cancel={cancel} />   // ⋯ 지도 스캔(u14_2) · 스캔은 담당 무관 실기 전부(서버 2348eab9)
        : borrow && !open ? <BorrowRequest robot={borrow} back={() => go('drive')} />
        : phone && tab === 'drive' && !open ? <Connect user={user} robots={pool} borrowable={borrowable} go={go} refresh={refresh} cancel={cancel} phone={phone} logout={logout} />
        : tab === 'settings' ? phone ? <Settings key={user.id} user={user} setMe={setMe} refresh={refresh} cancel={cancel} v4={v4 ? { home: () => go('home'), light } : undefined} />
          : <SettingsU9 key={user.id} user={user} setMe={setMe} refresh={refresh} cancel={cancel} logout={logout} initial={sub === 'crowd' ? 'crowd' : undefined} online={pool.filter((r) => r.online).length} total={pool.length} />   // PC = 시안 u9   // 로봇 목록이 바뀌어도 다시 그리지 않음(한 번만 보이는 토큰 칸 유지)
        : tab === 'terrain' ? <Terrain />   // 로봇과 무관 — 로봇 0대여도, 로봇을 바꿔도 다시 그리지 않음
        : tab === 'fleet' && !phone && !pcBoard.on ? <RobotTab key={user.id} c={ctx} user={user} refresh={refresh} cancel={cancel} />   // 목록이 비거나 채워져도 로봇 추가 창을 유지
        : ctx ? tab === 'history' ? <History key={`history-${ctx.robot.id}-${user.id}`} {...ctx} down={phone && (net.at === 'lost' || net.at === 'denied')} />   // 로봇 있는 기록도 끊김을 넘김(폰만 씀 · W163 · 로봇 0대 줄과 같은 조건)
          : <Body key={`${tab}-${tab === 'control' || tab === 'fleet' || tab === 'approval' || tab === 'trash' ? '' : tab === 'map' || tab === 'missions' ? mapN : ctx.robot.id}-${user.id}`} {...ctx} />   // 관제·지도·결재는 로봇을 골라도 다시 그리지 않음(층·지도 그림·고른 결재 유지 — 상세 서랍은 자기 key)
        : tab === 'drive' ? <Connect user={user} robots={pool} go={go} refresh={refresh} cancel={cancel} phone={phone} logout={logout} />   // 로봇 0대여도 시뮬 로봇 띄우기 자리
        : tab === 'control' ? <EmptyControl />   // 로봇 0대 관제 = 한 줄 + 로봇 탭 링크
        : tab === 'fleet' ? <EmptyFleet user={user} cancel={cancel} dash={dash} robots={withSlots} refresh={refresh} />   // 옛 관제 요약·운영 관리자 표
        : tab === 'history' ? <History key={`history-${user.id}`} user={user} robots={withSlots} go={go} phone={phone} cancel={cancel} focus={focus} down={phone && (net.at === 'lost' || net.at === 'denied')} />   // 로봇 0대여도 계정·내 행동 기록과 알림 링크
        : tab === 'missions' ? <MissionTab key={`missions-${mapN}-${user.id}`} user={user} robots={pool} cancel={cancel} />   // 로봇 0대여도 임무 목록·짜기
        : tab === 'map' ? <Maps key={`map-${mapN}-${user.id}`} user={user} cancel={cancel} dash={dash} robots={withSlots} />   // 로봇 0대여도 장소·지도·시나리오
        : tab === 'approval' ? <Approvals key={`approval-${user.id}`} user={user} cancel={cancel} focus={focus} dash={dash} />   // 로봇 0대여도 결재
        : tab === 'sim' ? <SimTab user={user} robots={robots} refresh={refresh} />   // 로봇 0대여도 시뮬 띄우기
        : tab === 'trash' ? <Trash key={`trash-${user.id}`} cancel={cancel} refresh={refresh} />   // 로봇 0대여도 휴지통
        : none}</Guard>
        {!bare && <p id="fh-soon" className="lv-note" style={{ flexBasis: '100%' }}>흐린 단추는 아직 준비 중인 기능입니다(권한 때문인 비활성은 단추 옆에 이유가 따로 나옵니다).</p>}</main>;
  if (!phone) {
    // PC = 시안 틀(.proto · proto/bar): 머리줄 .bar 그대로, 그 아래 STOP 결과 띠 · 정지 고르기는 모든 화면 위. 시안으로 옮긴 탭은 .proto 바로 아래 화면, 아직이면 옛 본문
    // 시안으로 옮긴 탭: 관제(u5). 로봇 0 대 · 시뮬 창 · 상세 서랍이면 옛 본문
    const proto5 = tab === 'control' && !!ctx && !simOpen && !open;
    /** 경보 칸 «K-05 정지» = 그 로봇 한 대에 기존 정지(halt · rt.stop), STOP 단추가 대상 로봇에 하는 것과 같은 길 */
    const stopOne = (id: string) => { const r = stops.find((x) => x.id === id); if (r) halt([r]); };
    // 위쪽 탭 「지도」 · 「임무」 = 언제나 그 탭 맨 위 화면(팀장 12/03 20:32). 이미 지도 탭이면 주소가 같아 바뀜 알림이 없으므로 다시 그린다 · 저장 안 한 편집은 먼저 묻는다
    const goTab = (id: string) => { const h = `#/${id}`; if (isTopTab(id)) { const top = () => { tabTop[id] = true; if (tab === id) setMapN((x) => x + 1); }; if (tab === id && leaveAsk()) { leaveAsk()!(() => { top(); location.hash = h; }); return; } top(); } if (!leaveAsk()) { away.current = null; setWant(h); } location.hash = h; };
    const u6 = tab === 'missions' && !simOpen;   // 임무 = 시안 u6
    const barTabs = [...PC_TABS.filter((t) => !t.hidden), PC_BOTTOM].map((t) => ({ id: t.id, label: labelOf(t, user.role) }));
    const u8 = tab === 'history' && !simOpen;   // 기록 = 시안 u8 화면을 .proto 바로 아래(screens/historyu8.tsx), 폰은 옛 판
    setStage(stage);   // 끌기 좌표 도우미(stage.ts)가 이 무대 배율을 쓴다
    return <DemoIncidents.Provider value={incidents.items}><div className="fit" data-fit style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: light ? '#F6F7F6' : '#000000' }}>
      <div className={`proto${light ? ' light' : ''}`} data-layout="pc" data-scale={stage.s.toFixed(4)} data-stage-h={stage.h} style={{ position: 'absolute', left: 0, top: 0, width: STAGE_W, height: stage.h, ['--stage-h' as string]: `${stage.h}px`, ['--stage-s' as string]: stage.s.toFixed(4), transform: `translate(${stage.x}px,${stage.y}px) scale(${stage.s})`, transformOrigin: '0 0' }}>
      <PcBar light={light} tabs={barTabs} cur={navTab} go={goTab} role={user.role} name={user.name} roleName={user.leaseSite ? '현장 책임자' : ROLE_NAME[user.role]} online={pool.filter((r) => r.online).length} net={net.at}
        bell={<Guard quiet><Bell cancel={cancel} isleNames={isleNames} face={(n) => <BellFace unread={n} />} pop={`fh${light ? ' light' : ''}`} down={net.at === 'lost' || net.at === 'denied'} /></Guard>}   /* 시안 머리줄 종도 끊긴 동안 모두 읽음 · 낱 알림 비활성 · 칸 안 오류 없음(섬 한 곳 · W173) */
        stop={<>{/* 모두 재개는 STOP 왼쪽 · 틈을 두고(STOP 은 늘 오른쪽 끝 그 자리 · Codex 2bf41b7d P1) */}
          {/* 재개 뒤 쥔 로봇 「돌려주기」: 알림(사라짐)과 따로 늘 · 그때 받은 lease 일 때만(Codex 88f4c870 P2) · 탭을 떠나면 hidden 으로 돌려줌 = 멈춤(app-lx 18:13) */}
          {(!!resGo || !!heldNow.length) && <span className="mu2" style={{ fontSize: 12, marginRight: 8 }} data-resume-tab-note>{TAB_NOTE}</span>}
          {heldNow.length === 1 ? heldNow.map((h) => <button key={`held-${h.robot}`} type="button" className="btn" style={{ minHeight: 36, marginRight: 8 }} data-held-give={h.robot}
            onClick={() => { if (rt.get(h.robot).lease === h.lease) rt.release(h.robot); setResKept((x) => x.filter((y) => y.robot !== h.robot)); }}><span translate="no">{h.name}</span> 돌려주기</button>)
            : heldNow.length > 1 && <button type="button" className="btn" style={{ minHeight: 36, marginRight: 8 }} data-held-give-all={heldNow.length} title={heldNow.map((h) => h.name).join(' · ')}
              onClick={() => { const now = heldNow; now.forEach((h) => { if (rt.get(h.robot).lease === h.lease) rt.release(h.robot); }); setResKept((x) => x.filter((y) => !now.some((h) => h.robot === y.robot))); }}>{`돌려주기 (${heldNow.length} 대)`}</button>}   {/* 두 대 이상은 한 단추(왼쪽으로 늘지 않게 · reviewer c2b00e99) */}
          {!!resGo && <button type="button" className="btn" data-resume-all data-a23="resume-all" style={{ minHeight: 36, marginRight: 12 }} onClick={resumeNow}>{`모두 재개 (${resGo} 대)`}</button>}{(canStop || toSim) && <button type="button" className="allstop" translate="no" aria-label={stopAria(stopWho, lang, stopAuto)} title={stopOpens ? tr('누르면 정지할 로봇 고르기') : stopLabel(stopWho, lang, stopAuto)} data-stop data-a23="stop" style={{ minHeight: 44 }} {...barStop}>{stopFace(stopWho, lang, stopAuto)}</button>}</>}
        approvals={user.role === 'ORG_ADMIN' || user.leaseSite ? { n: dash.d ? dash.d.approvals_pending : null, why: dash.err ? `요약을 받지 못했습니다. ${dash.err}` : undefined } : undefined}
        driving={pool.filter((r) => !!rt.get(r.id).lease).map((r) => r.name)}
        chip={<BarChip robot={tab === 'fleet' ? robot ?? null : null} me={user.id} driving={chipPool(pool).filter((r) => r.holder?.driving === true).map((r) => r.name)} held={chipPool(pool).filter((r) => r.holder?.driving !== true).map((r) => r.name)}
          cut={chipCut(chipPool(pool).map((r) => rt.get(r.id).state?.connection ?? null), rt.link().at)} />}
        menu={<>{logout && <button type="button" className="btn" onClick={logout}>로그아웃</button>}<ThemeNav /></>} />
      {/* 채용 데모 서버만 (features.demo) · 운영은 그리지 않음. 주석을 같은 줄에 두면 사이 공백이 글자 마디로 남는다 */}
      <Guard quiet><DemoChrome phone={false} /></Guard>
      {/* 정지 고르기: 제 겹(.ap-pick)만 알림 위로. 화면 겹(.ap-in · 옛 탭 .old 는 불투명 본문)은 올리지 않음(Codex a58b14f9 P2) · 머리줄 바로 뒤(본문보다 앞 · 읽는 차례 · Codex P2) */}
      {pickEl && <div className={`fh ap-in ap-pick${light ? ' light' : ''}`}>{pickEl}</div>}
      {proto5 ? <><Guard key="u5"><Control5 {...ctx!} stop={stopOne} mayStop={(id) => stops.some((r) => r.id === id)} /></Guard>
        <div className={`fh ap-in${light ? ' light' : ''}`}><h1 className="ap-sr">{title}</h1></div></>
        : u6 ? <>
        <main className="fh-main" aria-label={title} style={{ display: 'contents' }}><Guard key={tab}><MissionsU6 key={`missions-${mapN}-${user.id}`} user={user} robots={pool} cancel={cancel} setStopTarget={setPreflightRobot} stopRobot={stopOne} /></Guard></main>
        <div className={`fh ap-in${light ? ' light' : ''}`}><h1 className="ap-sr">{title}</h1></div></>
        : u8 ? <>
        <main className="fh-main" aria-label={title} style={{ display: 'contents' }}><Guard key={tab}><History key={`history-${user.id}`} user={user} robots={withSlots} robot={robot} pick={setRid} go={go} phone={false} cancel={cancel} focus={focus} /></Guard></main>
        <div className={`fh ap-in${light ? ' light' : ''}`}><h1 className="ap-sr">{title}</h1></div></>
        : bare ? <>{mainEl}
        <div className={`fh ap-in${light ? ' light' : ''}`}><h1 className="ap-sr">{title}</h1></div></>
        : tab === 'control' && !ctx && !simOpen ? <><EmptyRobots control />   {/* 시안 u11_6: 로봇 0 대 관제 = 시안 빈 화면 */}
        <div className={`fh ap-in${light ? ' light' : ''}`}><h1 className="ap-sr">{title}</h1></div></>
        : <div className={`fh ap-in old${light ? ' light' : ''}`}>
        <h1 className="ap-sr">{title}</h1>
        <div className="fh-body">{mainEl}</div>
      </div>}
      {/* 알림 자리: 머리줄과 같은 층(.proto 바로 아래) · 머리줄 위에 보이고 눌림(Codex P1) */}
      <div className={`fh ap-top${light ? ' light' : ''}`}>{bandEl}</div>
      {/* 시안 u11_1: 내가 조종 중인 로봇에 조종권 요청이 오면 어느 탭에서나 창(머리줄 STOP 은 창 위에 그대로) */}
      {/* 스캔 둔 채 다른 탭: 위쪽 가운데 알림(팀장 12/04 18:21 · scanisle.tsx) */}
      <Guard quiet><ScanIsle away={navTab !== 'map'} /></Guard>
      {/* 하루 모의 실행 둔 채 다른 탭: 같은 자리 · 같은 틀(조정 20:25 · rehearseisle.tsx) */}
      <Guard quiet><RehearseIsle away={navTab !== 'missions'} open={openReport} /></Guard>
      <Guard quiet><PcAsk robots={pool} admin={user.role === 'ORG_ADMIN'} /></Guard>
      <Guard quiet><HandoverWin robots={pool} me={user.id} /></Guard>
      <Guard quiet><GiveWin robots={robots} /></Guard>
      <div className={`fh${light ? ' light' : ''}`}><Guard quiet><DurationWin robots={pool} /></Guard></div>
      {!inApp() && <Guard quiet><SimWindow /></Guard>}
    </div></div></DemoIncidents.Provider>;
  }
  setStage(null);
  const canOpen = (id: string) => pool.some((r) => r.id === id && serverDrive(r, user.id)), inPool = (id: string) => pool.some((r) => r.id === id);   // 폰 알림 종이 열 수 있는 조종 화면(실기 · 데모)
  /** 폰 조종 화면 종: 조종 중이라 못 연 알림은 기억해 두었다가(조종권은 그대로) 조종을 끝낸 로봇 연결 화면에서 한 줄로 연다(F-COM-03 · 폰 머리줄에는 종 없음 03 §3.2) */
  const bellRoute = (link: string) => { const to = phoneBellRoute(link, robot?.id, !!robot && !!rt.get(robot.id).lease, canOpen, inPool); if (to.why === BELL_HELD) { setLater(link); setLaterWhy(''); } else if (to.go && link === later) setLater(null); return to; };   // 미룬 것을 종에서 직접 열면 비움
  return <DemoIncidents.Provider value={incidents.items}><div className={`fh${light ? ' light' : ''}${phone ? ' phone' : ''}`} data-layout={phone ? 'phone' : 'pc'} data-drive={open || simOpen ? '' : undefined}>
    {phone && <RotateHint />}   {/* W45 세로 = 「가로로 돌려 주세요」 덮개 · 정지 단추만 그 위(screens/rotatehint) */}
    {/* 시뮬 조종 화면(10-26): 머리줄은 STOP 만 — 영상 위 오른쪽 위에 뜬다(drive.css .fh-head[data-bare]). 시뮬 끝내기·연결 표시는 조종 화면 메뉴·알약으로 */}
    {/* 폰 4 판 한 페이지(홈 · 로봇 · 등록 · 점검 · 기록 · 설정): 머리줄은 화면이 그림 · 정지 단추 없음(팀장 12/03 07:48 · 로봇이 움직이는 조종 · 스캔 화면에만) */}
    {!p4page && <header className="fh-head" data-bare={simOpen || undefined} data-u1={u1 || undefined}>{simOpen ? (canStop || toSim) && <Stop phone onStop={stop} />
      : u1 ? <>{/* 시안 u1: 머리줄 없이 오른쪽 위 상태 줄(연결 · ⋯) · 오른쪽 아래 정지. 끝내기는 ⋯ 맨 위 */}
        {/* 시안 u1_2: 알림 종(PC 머리줄과 같은 Bell · 안 읽은 수) · 상태 줄 Wi-Fi(로봇 연결) · 구름(서버 연결) · 설정(⋯ 메뉴) */}
        <div className="u1-bell"><Guard quiet><Bell cancel={cancel} face={(n) => <BellFace unread={n} round />} pop={`fh${light ? ' light' : ''}`}
          route={bellRoute} down={net.at === 'lost' || net.at === 'denied'} /></Guard></div>
        <div className="u1-top">{robotLinkEl}{dotEl}{moreEl}</div>
        {(canStop || toSim) && <Stop phone place="screen" onStop={stop} again={!!robot && stopWaiting(robot, rt.get(robot.id))} swap={stopSwap} />}</> : <>
      {phone
        ? <>{open ? <button type="button" className="btn" disabled={!!rel} onClick={() => robot && endDrive(robot.id, go)}>끝내기</button>
          : (tab !== 'drive' || (list && pool.some((r) => serverDrive(r, user.id)))) && <button type="button" className="btn" data-home onClick={() => { setList(false); go('drive'); }}>내 로봇</button>}<h1>{title}</h1></>
        : <><BrandLogo h={24} lit /><div className="fh-sep" /><h1>{title}</h1></>}
      <span className="fh-grow" />
      {dotEl}
      {!phone && <Guard quiet><Bell cancel={cancel} isleNames={isleNames} down={net.at === 'lost' || net.at === 'denied'} /></Guard>}   {/* PC 종도 끊긴 동안 칸 안 오류 · 다시 시도 없음(섬 한 곳) · 모두 읽음 · 낱 알림 비활성(W169) */}
      {!phone && <span className="fh-me">{user.name}({ROLE_NAME[user.role]})</span>}
      {!phone && logout && <button type="button" className="btn" onClick={logout}>로그아웃</button>}
      {phone && moreEl}
      {(canStop || toSim) && !calm && <Stop phone={phone} onStop={stop} />}
    </>}</header>}
    {open && robot && rel && (rel.why
      ? <div className="fh-pick" role="alertdialog" aria-label="조종권 반납 확인 못함" data-end-fail>
          <span>조종권 반납을 확인하지 못했습니다. {rel.why} 확인되면 내 로봇 화면으로 돌아갑니다.</span>
          <button type="button" className="btn pri" onClick={() => rt.release(robot.id)}>다시 시도</button>
          {/* 폰 첫 화면(W78)에서 go('drive') 만으로는 내 로봇 화면으로 되돌아온다 · 메뉴 「로봇 연결」 처럼 목록을 연다(반납 확인 중 카드가 거기 남음 · W91) */}
          <button type="button" className="btn" onClick={() => { setList(true); go('drive'); }}>연결 화면</button></div>
      : <div className="fh-pick" role="status" data-ending>조종권을 반납하는 중입니다…</div>)}
    {/* 후보 0(운영 관리자 로봇 0대 등 — 모르면 STOP 은 보인다)이면 빈 고르기 대신 이 앱으로 멈출 것이 없다고 바로 알린다 */}
    {pickEl}
    {byeEl}
    {bandEl}
    {/* 미룬 알림 줄: 조종권을 쥐었거나 반납 중인 조종 화면에서는 없음 · 끝낸 뒤 내 로봇 화면(W78)과 로봇 연결 화면에서. 내 로봇 화면(u1)에서는 위 가운데 칸이라 정지 고르기 · 정지 결과가 뜨면 비킨다(STOP 단추 · 손잡이는 아래 · W91) */}
    {phone && !simOpen && !((open || borrow) && driveRobot && (!!rt.get(driveRobot.id).lease || !!rel)) && !(u1 && (pickEl || stopped.length)) && (later || laterWhy) && <div className="fh-pick" role="status" data-bell-later><span>{laterWhy || BELL_LATER}</span>
      {later && <button type="button" className="btn pri" onClick={() => { const to = phoneBellRoute(later, undefined, false, canOpen, inPool); setLater(null); setLaterWhy(to.why ?? ''); if (to.go) location.hash = to.go; }}>알림에서 고른 곳으로 가기</button>}
      <button type="button" className="btn" onClick={() => { setLater(null); setLaterWhy(''); }}>닫기</button></div>}
    <div className="fh-body">
      {!phone && <nav className="fh-nav" aria-label="주 메뉴">{PC_TABS.filter((t) => !t.hidden).map((t) => link(t, 'nav'))}<span className="fh-grow" /><ThemeNav />{link(PC_BOTTOM, 'nav')}</nav>}
      {mainEl}
    </div>
    {/* 서버 경유 실기 조종 중(open)이면 크게 보기는 막는다 — 실기 조종권을 반납하지 않은 채 화면을 바꾸지 않게. STOP·Space 대상은 위 규칙 그대로(실기 조종 화면 = 그 로봇) */}
    {simUp && small && <Guard quiet><SimPip cam={small} held={open} big={() => { setSmall(null); go('drive'); }} /></Guard>}
    {/* 브라우저 시뮬 창(RB-WEBSIM-PIP): PC 웹만 — 폰 틀·앱 안은 옛 그대로 페이지 이동(simwin.tsx) */}
    {/* 담당자 · 총괄 경로 허가 요청(D11 Codex P2): 폰도 어느 화면에서나 창. 그 로봇 조종 화면이 열려 있으면 그 화면 창(askShown)이 그린다 */}
    <Guard quiet><PcAsk robots={[...pool, ...robots.filter((r) => rt.get(r.id).incoming?.route === 'SITE')]} phone={phone} admin={user.role === 'ORG_ADMIN'} /></Guard>
    <Guard quiet><HandoverWin robots={pool} me={user.id} /></Guard>
    <Guard quiet><GiveWin robots={robots} /></Guard>
    <Guard quiet><DurationWin robots={borrow ? [borrow] : pool} /></Guard>
    {!phone && !inApp() && <Guard quiet><SimWindow /></Guard>}
    {/* 채용 데모 서버만 (features.demo) */}
    {phone && <Guard quiet><DemoChrome phone /></Guard>}
  </div></DemoIncidents.Provider>;
}

/** 실기 17: 끊긴 로봇 띠. PC = 로봇마다 한 줄. 폰 = 고른 로봇 긴 글 하나 + 나머지는 「K-08 외 N 대 연결 끊김」 한 줄 */
export function lostLines(phone: boolean, problems: Robot[], picked?: string) {
  const one = (r: Robot) => <span key={r.id} data-tone="warn" data-persist data-lost={r.id}>▲ {lostText(r)} 현장에서 로봇 전원과 통신을 확인하세요.</span>;
  if (!phone || !problems.length) return problems.map(one);
  // 폰 = 조종 중(고른) 로봇만 긴 줄, 다른 끊긴 로봇은 한 대여도 한 줄(통합 1204b: fix/sec-map-1204 0fc89c512 의 뜻을 이 함수로 합침)
  const cur = problems.find((r) => r.id === picked), rest = problems.filter((r) => r !== cur);
  const many = rest.length ? <span key="lost-many" data-tone="warn" data-persist data-lost-many={rest.length}>▲ <span translate="no">{rest[0].name}</span> {rest.length === 1 ? LOST_ONE : LOST_MANY(rest.length - 1)}</span> : null;
  return [cur && one(cur), many].filter(Boolean);
}
export const LOST_ONE = '연결 끊김 · 현장에서 전원과 통신을 확인하세요.';
export const LOST_MANY = (n: number) => `외 ${n} 대 연결 끊김 · 현장에서 전원과 통신을 확인하세요.`;

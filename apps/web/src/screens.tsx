// 탭 본문 — 03 UX §5 배치 뼈대 수준. 관제 요약·로봇 목록·상세는 서버 값(설정 탭은 screens/settings.tsx, 기록 탭은 screens/history.tsx, 지도 탭·관제 지도 칸은 screens/maps.tsx, 결재 탭은 screens/approvals.tsx, 임무 탭은 screens/missions.tsx), 폰 시나리오 시트는 이 층 시나리오 고르기(screens/missions.tsx ScenarioPick).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ADMIN_LATER, driveBlock, ownerName, robotStatus, toRobot, type Robot, type Tone, type User, batPct } from './fake';
import type { Dashboard, Device, RobotSummary, User as ApiUser } from '../../contracts/ts';
import { api, type ApiFail } from './api';
import { Drive, holderText } from './drive';
import { rt, useRt, withLive } from './rt';
import { History, RecentEvents } from './screens/history';
import { Guard } from './App';
import type { TabId } from './menu';
import { PhoneRelay, useRelayExpiry } from './phoneRelay';
import { RobotInfo, pickInfo } from './go2status';
import { Empty } from './empty';
import { realDash } from './fleetorder';
import { AddRobot, AssignOwner, ManageRobot } from './pairing';
import { Control } from './screens/control';
import { later } from './later';
// 탭 화면은 길별로 나중에 받는다(11-29 가볍게 · later.tsx). App 의 같은 화면과 같은 조각
const Approvals = later(() => import('./screens/approvals').then((m) => m?.Approvals), ['approval']);
const Maps = later(() => import('./screens/maps').then((m) => m?.Maps), ['map']);
const FloorMap = later(() => import('./screens/maps').then((m) => m?.FloorMap), ['map']);
const MissionTab = later(() => import('./screens/missiontab').then((m) => m?.MissionTab), ['missions']);
const Settings = later(() => import('./screens/settings').then((m) => m?.Settings), ['settings']);
const ScenarioPick = later(() => import('./screens/missions').then((m) => m?.ScenarioPick), ['drive']);
const Trash = later(() => import('./screens/trash').then((m) => m?.Trash), ['trash']);
const SimTab = later(() => import('./screens/sim').then((m) => m?.SimTab), ['sim']);
const Terrain = later(() => import('./screens/terrain').then((m) => m?.Terrain), ['terrain']);
const AdminFleet = later(() => import('./screens/fleet').then((m) => m?.AdminFleet), ['fleet']);
const OperatorRobot = later(() => import('./screens/fleet').then((m) => m?.OperatorRobot), ['fleet']);

/** go(t, id): id 를 주면 그 로봇 화면을 바로 연다(#/drive/<id>). open = PC 조종 탭에서 로봇 화면이 열림. robots = 서버가 준 로봇 목록 그대로 */
export type Ctx = { user: User; robot: Robot; robots: Robot[]; pick: (id: string) => void; go: (t: TabId, id?: string) => void; open: boolean; phone: boolean;
  /** 내 정보가 서버에서 바뀜(설정 탭 — 이름) */
  setMe: (u: ApiUser) => void;
  /** 로봇 목록을 서버에서 다시 받음(등록·바꿈·지움·구독 회수 뒤) */
  refresh: () => void;
  /** 이 로그인 세션의 취소 신호 — 서버 요청에 넘겨 세션이 끝난 뒤의 답을 버린다(시험 렌더에는 없음) */
  cancel?: AbortSignal;
  /** 기록 탭에서 바로 보일 사건 id(알림 링크 #/history?event_id=…), 결재 탭에서 바로 열 결재 id(#/approvals?approval_id=…) */
  focus?: string;
  /** 관제 요약(App 이 한 곳에서 받음 — 결재 탭 배지도 이 값) */
  dash: Dash;
  /** 폰 조종 화면 영상 칸 위에 얹는 지도 스캔 겹(시안 u14_2 · ⋯ «지도 스캔»). 조종 화면은 이것을 그리기만 한다 */
  scan?: ReactNode };

const ICON: Record<Tone, string> = { off: '○', ok: '●', warn: '▲', bad: '■' };
/** 상태 표시 하나: 모양 + 짧은 글(색만으로 구분 0). 원본 ui/src/app/chip.tsx 의 Chip 모양 */
export const Chip = ({ tone, text }: { tone: Tone; text: string }) => <span className={`lv-chip ${tone}`} data-tone={tone}><span aria-hidden="true">{ICON[tone]}</span><span>{text}</span></span>;
/** 아직 동작이 없는 단추: 비활성 + 본문 아래 «준비 중» 글에 이음(권한 때문인 비활성과 구분 — 권한은 DriveButton 처럼 자기 이유) */
// FOOTHOLD Android 앱(mobile/ 껍데기)의 WebView 는 UA 끝에 FootholdApp/<판> 을 붙인다 — 앱에선 전체화면 단추·홈 화면 안내·파일 내려받기가 맞지 않음
export const inApp = () => /\bFootholdApp\//.test(navigator.userAgent);
export const soon = { disabled: true, 'aria-describedby': 'fh-soon' } as const;
export const pct = (b: number | null) => (b == null ? '없음' : `${batPct(b)}%`);

/** 조종 단추: 못 하면 비활성 + 이유를 글로 함께(title 에만 두지 않음). wait = 권한은 있지만 지금 기다려야 하는 이유 */
export function DriveButton({ c, r, label, onClick, wait }: { c: Pick<Ctx, 'user'>; r: Robot; label: string; onClick: () => void; wait?: string }) {
  const why = driveBlock(c.user, r) ?? (wait || null), id = `why-${r.id}`;
  return <div className="fh-row">
    <button type="button" className="btn pri" disabled={!!why} aria-describedby={why ? id : undefined} onClick={onClick}>{label}</button>
    {why && <span id={id} className="fh-why" data-why>{why}</span>}
  </div>;
}

/** 관제 요약을 다시 받는 간격(05 §4 — 화면 WS 에 요약 메시지가 없다) */
export const DASH_MS = 10_000;
type Count = Exclude<keyof Dashboard, 'operators'>;
const COUNTS: Count[] = ['robots_total', 'robots_online', 'robots_running', 'robots_attention', 'approvals_pending'];
const isDash = (x: Dashboard | null) => !!x && Array.isArray(x.operators) && COUNTS.every((k) => Number.isInteger(x[k]) && x[k] >= 0);

/** 관제 요약. again = 지금 한 번 더 받기(결재 처리·요청 뒤 배지) */
export type Dash = { d: Dashboard | null; err: string; again: () => void };
/** 관제 요약(GET /dashboard, DASH_MS 마다) — 로봇 0대여도 보인다. 수치는 서버 값 그대로(운영 관리자는 서버가 담당 범위로 셈).
 *  못 받으면 «—» + 이유, 받은 뒤 실패하면 이전 값 그대로. App 이 한 번만 부른다(관제 칸·결재 탭 배지가 같은 값) */
export function useDash(cancel?: AbortSignal): Dash {
  const [d, setD] = useState<Dashboard | null>(null), [err, setErr] = useState(''), get = useRef(() => {}), gen = useRef(0);
  useEffect(() => {
    // 주기 조회와 처리 뒤 조회가 겹치면 마지막에 보낸 것만 쓴다 — 늦게 온 옛 요약이 새 배지를 덮지 않게
    get.current = () => { const g = ++gen.current; api.dashboard(cancel).then((x) => { if (g !== gen.current) return; if (!isDash(x)) return setErr('요약 형식이 맞지 않습니다.'); setD(x); setErr(''); }, (e: ApiFail) => { if (g === gen.current && e.code !== 'CANCELED') setErr(e.message); }); };
    get.current();
    const i = setInterval(get.current, DASH_MS);
    return () => clearInterval(i);
  }, []);
  return { d, err, again: () => get.current() };
}

/** 로봇 0대의 관제. 총괄: 요약·빈 목록 안내(children)·지도·운영 관리자 표. 운영 관리자: 등록·담당 요청·시뮬 띄우기 입구(요약 숫자 없이 — 한 대 집중 화면과 같게).
 *  robots = 끝낸 시뮬 슬롯까지 든 목록 — 요약은 로봇 탭처럼 실기만 센다(realDash) */
/** 로봇 0대(U11-04 빈 화면): 아이콘 · 한 줄 까닭 · 칠한 다음 할 일 하나. 운영자 = «+ 새 로봇 추가» + 칠하지 않은 «시뮬 탭 열기»(시뮬 탭은 메뉴에 없음 · 08:27), 총괄 = «시뮬 탭 열기»(총괄은 실기를 연결하지 않음) */
export function EmptyFleet({ user, cancel, dash, robots, refresh }: { user: User; cancel?: AbortSignal; dash: Dash; robots: Robot[]; refresh: () => void }) {
  const d = realDash(dash.d, robots), { err } = dash;
  if (user.role !== 'ORG_ADMIN') return <Pair user={user} mine={[]} refresh={refresh} cancel={cancel}>
    {(add) => <Empty kind="robots" title="담당 로봇이 없습니다" why="연결 코드로 실기를 등록하거나 총괄에게 담당 지정을 요청하세요. 시뮬 로봇은 «시뮬 탭 열기»에서 띄웁니다.">{add}<a className="btn" href="#/sim">시뮬 탭 열기</a></Empty>}</Pair>;
  return <><Kpi user={user} d={d} err={err} />
    <Empty kind="robots" title="등록된 로봇이 없습니다" why="운영 관리자가 실기 로봇을 연결하거나 «시뮬 탭 열기»에서 띄우면 여기에 보입니다."><a className="btn pri" href="#/sim">시뮬 탭 열기</a></Empty>
    <MapCard cancel={cancel} /><Operators user={user} d={d} /></>;
}

/** PC 웹 «새 로봇 추가»(폰과 같은 화면 · pairing.tsx). 펼치면 children(목록 칸) 자리에. 총괄도 붙인다(11/28 · 서버 #544)
 *  children 이 함수면 «+ 새 로봇 추가» 단추를 받아 그 칸 안에 둔다(빈 화면의 다음 할 일 하나) */
export function Pair({ user, mine, refresh, cancel, children }: { user: User; mine: string[]; refresh: () => void; cancel?: AbortSignal; children: ReactNode | ((add: ReactNode) => ReactNode) }) {
  const [on, setOn] = useState(false), fn = typeof children === 'function';
  const add = <button type="button" className={fn ? 'btn pri' : 'btn'} onClick={() => setOn(true)} data-pair-start>+ 새 로봇 추가</button>;
  if (on) return <AddRobot user={user} mine={mine} close={() => setOn(false)} refresh={refresh} cancel={cancel} />;
  return fn ? <>{children(add)}</> : <>{children}<div className="fh-row" style={{ flexBasis: '100%' }}>{add}</div></>;
}

/** 서버 주의 코드(05 §4 attention, 목록 값) → 짧은 글 */
const ATTN: Record<string, string> = { OFFLINE: '연결 끊김', STATE_STALE: '상태 늦음', BATTERY_LOW: '배터리 낮음', ERROR: '오류', STOP_LATCHED: '정지 잠금', DEVICE_ERROR: '장치 오류' };
/** status 없음은 «받은 적 없음»의 근거가 아니다(다시 로그인하면 서버 목록 status=null) — 끊김 경보는 지우지 않는다(11-11 #327 검토) */
export const attn = (x: Robot, skip: string[] = []) => (x.attention ?? []).filter((a) => !skip.includes(a)).map((a) => ATTN[a] ?? a).join(' · ');
/** 상세 «주의»: 연결·잠금은 바로 위 칸(상태 한 줄·연결·잠금 칩)이 이미 보여 뺀다 — «연결 전» 로봇이 «연결 끊김»으로 읽히지 않게(11-11 fleet polish) */
export const SHOWN = ['OFFLINE', 'STOP_LATCHED'];
export const linkText = (x: Robot) => (x.unknown ? '연결 확인 중' : x.online ? '연결됨' : x.status ? '끊김' : '연결 전');

/** 관제 지도 칸 — 로봇 수와 상관없이. 칸 안 렌더 예외는 Guard 가 가둔다(STOP 은 머리줄) */
const MapCard = ({ cancel }: { cancel?: AbortSignal }) => <section className="lv-card fl-map" aria-label="지도"><h2>지도</h2><Guard><FloorMap cancel={cancel} /></Guard></section>;

/** 마지막 수신 = 그 로봇의 ONLINE 상태를 받은 시각(다시 그린 시각이 아님). OFFLINE 이면 마지막 ONLINE 을 받은 시각(seenAt),
 *  받은 상태가 없으면 목록을 받은 시각. rt 는 받은 시각을 단조 시계로 두므로 벽시계로 한 번 바꿔 받은 시각마다 기억한다(다시 그려도 초가 흔들리지 않게) */
const heard = new Map<string, [number, string]>();
function received(x: Robot) {
  const l = rt.get(x.id), at = l.stateAt;
  if (x.unknown === 'summary' || x.unknown === 'wait' || !l.state) return x.listedAt || x.seenAt || '없음';
  if (l.state.connection !== 'ONLINE') return x.seenAt || x.listedAt || '없음';
  const m = heard.get(x.id);
  if (m?.[0] === at) return m[1];
  const t = new Date(Date.now() - (rt.now() - at)).toTimeString().slice(0, 8);
  heard.set(x.id, [at, t]);
  return t;
}

/** 같은 값의 state 는 rt 가 다시 그리지 않으므로(10 Hz) 받은 시각 칸만 1 s 마다 다시 그린다 */
export function Seen({ x }: { x: Robot }) {
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(i); }, []);
  return <span className="lbl mono" data-seen>마지막 수신 {received(x)}</span>;
}

/** 로봇 탭(03 §5.1, ROBOT-TAB 11-02 역할별): 운영 관리자 = 내 로봇 한 대 집중, 총괄 = 지도·경보·표 + 서랍 상세(screens/fleet.tsx) */
const Fleet = (c: Ctx) => (c.user.role === 'ORG_ADMIN' ? <AdminFleet {...c} /> : <OperatorRobot {...c} />);

export function Kpi({ user, d, err }: { user: User; d: Dashboard | null; err: string }) {
  const admin = user.role === 'ORG_ADMIN', n = (k: Count) => (d ? d[k] : '없음');
  return <section className="card fh-kpi" aria-label="요약">
    <div><span>{admin ? '전체' : '내 로봇'}</span><b>{n('robots_total')}</b></div>
    <div><span>연결</span><b>{n('robots_online')}</b></div>
    <div><span>임무 중</span><b>{n('robots_running')}</b></div>
    <div className={d?.robots_attention ? 'bad' : ''}><span>주의 필요</span><b>{n('robots_attention')}</b></div>
    <div><span>{admin ? '결재 대기' : '내 요청'}</span><b>{n('approvals_pending')}</b></div>
    {err && <p className="fh-msg" role="alert">요약을 받지 못했습니다. {err}</p>}
  </section>;
}

export function Operators({ user, d }: { user: User; d: Dashboard | null }) {
  if (user.role !== 'ORG_ADMIN') return null;
  return <section className="lv-card" aria-label="운영 관리자">
    <h2>운영 관리자{d ? ` ${d.operators.length}명` : ''}</h2>
    {d && !d.operators.length && <p className="lv-note">운영 관리자 계정이 없습니다.</p>}
    {d && !!d.operators.length && <ul className="fh-list">{d.operators.map((o) => <li key={o.user_id} className="fh-row">
      <span className="fh-grow">{o.display_name}</span><span className="mono">로봇 {o.robot_count}대</span></li>)}</ul>}
  </section>;
}

export const KIND: Record<Device['kind'], string> = { CAMERA_RGB: '카메라', CAMERA_DEPTH: '뎁스 카메라', LIDAR: '라이다', BATTERY: '배터리', OTHER: '기타' };
/** 장치 상태 코드(contracts DeviceStatusCode, #213): OK 는 숨김, 명시 허용(ACCEPTED)은 «허용된 상태 코드 n», 그 밖(ERROR·모르는 level)은 오류로 원시 코드 */
export const codeText = ({ status_code: c }: Device) => {
  if (c?.raw == null || c.level === 'OK') return null;
  const ok = c.level === 'ACCEPTED';
  return <span className="lbl" data-status-code={ok ? 'ACCEPTED' : 'ERROR'}>{ok ? `허용된 상태 코드 ${c.raw}${c.reason === 'EXPLICIT_SERVER_ALLOWLIST' ? '(서버 명시 허용)' : c.reason === 'REMOTE_MOTION_STATE' ? '(리모컨 순정 모드)' : ''}` : `상태 코드 ${c.raw}`}</span>;
};
export const DEVICE: Record<Device['state'], { tone: Tone; text: string }> = { OK: { tone: 'ok', text: '정상' }, MISSING: { tone: 'warn', text: '연결 끊겨 확인 안 됨' }, ERROR: { tone: 'bad', text: '오류' } };
const m = (v: number | null) => (v == null ? '없음' : `${v.toFixed(1)} m`);
const hms = (at: string) => new Date(at).toTimeString().slice(0, 8);
export const Line = ({ k, children }: { k: string; children: ReactNode }) => <div className="fh-row fh-line"><span className="lbl">{k}</span>{children}</div>;

export const LINK: Record<string, { tone: Tone; text: string }> = { open: { tone: 'ok', text: '연결' }, lost: { tone: 'bad', text: '끊김' }, denied: { tone: 'bad', text: '거부' } };
/** 상세 서랍(02 F-FL-04) — 고를 때 GET /robots/{id}. 구독 로봇의 상태·위치·장치는 실시간 state 가 덮는다.
 *  요약 먼저(이름·실기/시뮬·서버/로봇 연결·잠금·조종권자·배터리·장치 문제·최근 문제), 장치·위치·사건 전체는 접는다 — 장치 문제·최근 문제·정지 단계는 접힌 밖에 늘 보인다.
 *  남의 로봇(운영 관리자)은 서버가 값을 감춰 «확인 안 됨», 값이 없으면 없다고 쓴다(지어내지 않음). 최근 사건은 /events(남의 로봇이면 요청 안 함). close = 총괄 서랍 닫기 */
export function Detail({ close, solo, ...c }: Ctx & { close?: () => void; solo?: boolean }) {
  useRt();
  const [got, setGot] = useState<RobotSummary | null>(null), [err, setErr] = useState('');
  useEffect(() => {
    api.robot(c.robot.id, c.cancel).then(setGot, (e: ApiFail) => {
      if (e.code === 'CANCELED') return;
      if (e.status !== 404) return setErr(`상세를 받지 못했습니다. ${e.message}`);
      setErr('이 로봇을 찾을 수 없습니다. 지워졌을 수 있어 목록을 다시 받습니다.');
      c.refresh();
    });
  }, []);
  const r = got ? withLive(toRobot(got)) : c.robot, hidden = r.unknown === 'summary';
  const s = r.unknown ? null : rt.get(r.id).state, loc = s ? s.location : r.location ?? null, devices = s ? s.devices : r.devices ?? [];
  const broken = hidden ? [] : devices.filter((v) => v.state !== 'OK');
  // 서버 연결·로봇 연결·잠금은 서로 다른 값 — 한 줄에 따로 보인다(합치지 않음). 집중 화면(solo)은 위 상태 한 줄에 있어 여기선 뺀다
  const server = LINK[rt.link().at] ?? { tone: 'off' as const, text: '연결 중' };
  // 한 번도 상태를 받지 못한 로봇(r.status 없음)의 OFFLINE 은 «연결 전» — 머리 칩(robotStatus)과 같은 판정(11-11, fleet 상태 한 줄과 같음)
  const robot = hidden ? { tone: 'off' as const, text: '확인 안 됨' } : !s ? { tone: 'off' as const, text: '모름' } : s.connection === 'ONLINE' ? { tone: 'ok' as const, text: '연결' }
    : r.status ? { tone: 'bad' as const, text: '끊김' } : { tone: 'off' as const, text: '연결 전' };
  const lock = s?.latched == null ? { tone: 'off' as const, text: '모름' } : s.latched ? { tone: 'bad' as const, text: '잠김' } : { tone: 'ok' as const, text: '풀림' };
  const run = got?.current_run ? RUN[got.current_run.status] ?? got.current_run.status : '';
  const manage = <>
    <Line k="담당"><span>{ownerName(r)}</span></Line>
    {!r.sim && r.serial && <Line k="기체번호"><span className="mono">{r.serial}</span></Line>}
    {!hidden && attn(c.robot, SHOWN) && <Line k="주의"><span>{attn(c.robot, SHOWN)}</span></Line>}
    {/* 총괄: 담당 없는 실기에 담당 지정, 내가 담당인 실기는 관리(11/28). 남 담당 실기의 이름 · 지우기 · 끊기 · 담당 바꾸기는 서버 2 차 전이라 까닭 한 줄 */}
    {c.user.role === 'ORG_ADMIN' && !r.sim && !c.robot.owner && <AssignOwner r={c.robot} refresh={c.refresh} cancel={c.cancel} />}
    {c.user.role === 'ORG_ADMIN' && !r.sim && c.robot.owner === c.user.id && <ManageRobot key={`${r.id}-${r.owner}`} r={c.robot} refresh={c.refresh} cancel={c.cancel} />}
    {c.user.role === 'ORG_ADMIN' && !r.sim && !!c.robot.owner && c.robot.owner !== c.user.id && <p className="lbl" data-admin-later>{ADMIN_LATER}</p>}
  </>;
  useRelayExpiry(r.phoneRelay, r.phoneRelayAt);   // 폰 경유 값이 새 state 없이 낡아도 아래 묶음을 다시 고른다
  const info = pickInfo(r);   // 실기 Go2 자세·상태 번호·넘어짐 추정(표시만) — 배터리 옆, 시뮬은 숨김
  const battery = <><Line k="배터리"><span className="mono">{hidden ? '확인 안 됨' : r.battery == null ? '측정 안 됨' : `${batPct(r.battery)}%`}</span></Line>{info && <RobotInfo {...info} />}</>;
  const mission = solo ? <Line k="임무"><span data-mission className="fh-grow">{r.mission ? `${r.mission}${run ? ` · ${run}` : ''}` : '진행 중인 임무가 없습니다'}</span></Line>
    : r.mission && <Line k="임무"><span>{r.mission}</span></Line>;
  const events = (c.user.role === 'ORG_ADMIN' || c.robot.owner === c.user.id) && <RecentEvents robot={r.id} cancel={c.cancel} />;
  const more = <details className="fh-fold" data-detail-more><summary>장치·위치{hidden ? '' : ` · 장치 ${devices.length}개`}</summary>
    {!hidden && <PhoneRelay key={r.id} report={r.phoneRelay} receivedAt={r.phoneRelayAt} />}
    <Line k="위치"><span>{hidden ? '확인 안 됨' : loc ? <><span className="mono">x {m(loc.x)} · y {m(loc.y)}</span> <span className="lbl">({hms(loc.updated_at)})</span></> : '위치 없음'}</span></Line>
    <Line k="장치">{hidden ? <span>확인 안 됨</span> : !devices.length ? <span>장치 정보 없음</span>
      : <ul className="fh-list" style={{ flex: 1 }} aria-label="장치">{devices.map((v) => <li key={v.key} className="fh-row">
          <span>{v.label}</span><span className="lbl fh-grow">{KIND[v.kind] ?? KIND.OTHER}</span><Chip {...(DEVICE[v.state] ?? DEVICE.ERROR)} />{codeText(v)}</li>)}</ul>}</Line>
  </details>;
  // 집중(solo)은 위 머리에 이름·상태가 있어 제목만 «현재 임무»(남의 로봇 요약은 이름·상태 그대로)
  return <section className="lv-card fl-detail" aria-label="로봇 상세">
    <div className="fh-row">{solo && !hidden ? <h2>현재 임무</h2> : <><h2>{r.name}</h2><Chip {...robotStatus(r)} /><span className="lbl">{r.sim ? '시뮬' : '실기'}</span></>}
      {close && <><span className="fh-grow" /><button type="button" className="btn" data-detail-close onClick={close}>닫기</button></>}</div>
    {!solo && <div className="fh-row" aria-label="연결·잠금" data-detail-links>
      <span className="lbl">서버</span><Chip {...server} /><span className="lbl">로봇</span><Chip {...robot} /><span className="lbl">잠금</span><Chip {...lock} /></div>}
    {broken.length > 0 && <p className="fh-msg" role="status" data-detail-alert>▲ 장치 문제: {broken.map((v) => `${v.label} ${(DEVICE[v.state] ?? DEVICE.ERROR).text}`).join(', ')}</p>}
    {/* 서랍(총괄): 담당·관리 → 조종권자 → 임무·배터리 → 사건 → 장치(접힘) */}
    {/* 집중(solo, 운영 관리자 PC): 이름·담당은 머리, 배터리·자세·위치는 «로봇 상태», 이름·담당 넘기기·연결 끊기·지우기는 «로봇 설정» 창(screens/fleet.tsx) — 여기는 임무·주의·장치·사건 */}
    {solo ? <>{mission}{!hidden && attn(c.robot, SHOWN) && <Line k="주의"><span>{attn(c.robot, SHOWN)}</span></Line>}{hidden && <>{manage}{battery}</>}{events}{more}</>
      : <>{manage}<Line k="조종"><span>{holderText(rt.get(r.id), c.user.id, r)}</span></Line>{mission}{battery}{events}{more}</>}
    {err && <p className="fh-msg" role="alert">{err}</p>}
  </section>;
}

/** 실행 단계(contracts CurrentRun.status) → 짧은 글. 일시정지 까닭은 서버 요약에 없어 쓰지 않는다 */
export const RUN: Record<string, string> = { QUEUED: '대기열', PREPARING: '준비 중', MOVING: '이동 중', AT_WAYPOINT: '지점 도착', PERFORMING: '작업 중', WAIT_CONFIRM: '확인 기다림', PAUSED: '일시정지' };

/** 폰 조종 화면의 시나리오 시트 — 이 로봇이 있는 층의 실기 시나리오에서 고른다(배정 없음, RB-MAP-NO-SCEN 11-18) */
export const Scenario = (c: Ctx) => <ScenarioPick robot={c.robot} cancel={c.cancel} user={c.user} />;

export const BODY: Record<TabId, (c: Ctx) => JSX.Element> = { control: Control, fleet: Fleet, missions: MissionTab, drive: Drive, approval: Approvals, history: History, map: Maps, trash: Trash, sim: SimTab, terrain: Terrain, settings: Settings };

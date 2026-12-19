/** 임무 탭 B4(시안 /home/jay/data/foothold/pcapp-1430/B4-mission/mock s1 ~ s6 · 팀장 12/02 16:38 「이대로만 진행하면 perfect」).
 *  s1 왼쪽 지도 카드 · 임무 줄 표지 / s2 지도 고르기(컬러 위에서 본 3D) / s3 렌트식 10 분 칸 / s5 시작 전 점검(오른쪽 칸 · 창 없음) / s6 하루 모의 실행.
 *  꼴은 기존 임무 탭(.u6) 칸 · 단추 · 칩을 그대로 쓴다(.pane · .fld · .rob · .mseg · .btns · .btnp · .g · .ck · .chk · .bk). */
import { jobTitle, plainName } from './missionkinds';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MapVersion, Scenario, ScenarioWaypoint, ScheduleSlot } from '../../../contracts/ts';
import { inPolygon } from './zoneroute';
import type { Mission } from '../../../contracts/ts';
import type { Robot, User } from '../fake';
import { floorName, type Place } from './maps';
import { useLang } from '../lang';
import { mapName } from './u7/map-names';
import { factoryDemo } from './mapbase';
import { factoryFrame } from './u4/simcam';
import { Map3D, modelOf } from './map3d';
import { Thumb } from './mapthumb';
import { useRender } from './u7/renders';
import { GAIT_TABLE, assignTargets, confirmDay, sameDraft, hm, hourOf, taskSeconds, toConfirm, two, useOpsDay, type Gait, type Plan, type Route } from './missiontab';
import { IC, Ic, RouteStage, Why } from './missionsu6';
import { DupAsk, useRunGate } from './missionsu6pre';
import { useRouteView } from './missionsu6map3d';
import { runPts } from '../screenline';
import { LOW_BAT, fleetAt, idleSpans, opsDate, rehearseDay, rehearseOpsDay, type DayResult, type FleetState } from './dayrehearse';
import { Pager } from './pageturn';
import { rehearsalReport, storeReport, type MissionReport, type SavedAt } from './rehearsereport';
import { RehearsalWin, openInHistory } from './missionreport';
import { api, type ApiFail } from '../api';
import type { Assignment, RobotAvailability } from '../../../contracts/ts';
import { useToast } from '../proto/toasts';
import { dayRun } from '../rehearseisle';

export { codeOf, placeOf, nameIn, tailOf } from './missionname';
import { codeOf, nameIn, tailOf } from './missionname';
/** 왼쪽 목록에서 같은 화면 이름(같은 지도 · 같은 자리 · 같은 꼬리)인 임무를 한 줄로 묶음. 자료는 그대로 두고 보임만.
 *  운영 8830: 같은 임무를 씨앗으로 네 번(11/28 · 11/29) 넣고 12/02 새 지도로 통째 복사해 이름마다 판이 넷씩.
 *  대표 = 고른 임무 › 오늘 일정이 있는 판 › 목록 앞(새것). ids = 묶인 판 전부(목록 차례) */
export function groupSame<T extends { id: string }>(list: T[], name: (y: T) => string, prefer: (id: string) => number = () => 0) {
  const by = new Map<string, T[]>();
  for (const y of list) { const k = name(y), g = by.get(k); if (g) g.push(y); else by.set(k, [y]); }
  return [...by.values()].map((g) => ({ rep: g.reduce((a, b) => (prefer(b.id) > prefer(a.id) ? b : a)), ids: g.map((y) => y.id) }));
}
/** 일정 막대 글 폭 어림(13 px · 굵게): 한글 · 넓은 글 13 · 숫자 · 영문 7.6 · 빈칸 · 가운뎃점 4 */
export const textPx = (t: string) => [...t].reduce((n, ch) => n + (/[\s·]/.test(ch) ? 4 : /[\x20-\x7e]/.test(ch) ? 7.6 : 13), 0);
/** 줄임 규칙(일정 · 지도 이름표 공통): 긴 것부터 후보를 보고 room(px) 에 들어가는 첫 글. 하나도 안 들어가면 빈 글(말줄임 · 잘린 글 금지). size = 글자 크기(px, textPx 는 13 px 기준) */
export const fitText = (cands: string[], room: number, size = 13) => cands.find((t) => (textPx(t) * size) / 13 <= room) ?? '';
/** 이름표 비키기: 차례대로 놓으며 앞에 놓은 것과 겹치면 다음 dy 후보로. 다 겹치면 마지막 후보. 돌려줌 = 이름표마다 고른 dy */
/** drop = 어느 자리도 비지 않으면 NaN(그 이름표는 그리지 않음 · 겹쳐 그리지 않음 · FIX-LIST 19). 기본은 마지막 자리 */
/** fixed = 처음부터 차 있는 자리(로봇 점 등 · 이름표가 그 위에 놓이지 않음) */
export function unstack(boxes: { x: number; y: number; w: number; h: number }[], dys: number[], drop = false, fixed: { x: number; y: number; w: number; h: number }[] = []) {
  const put: { x: number; y: number; w: number; h: number }[] = [...fixed];
  return boxes.map((b) => {
    const dy = dys.find((d) => !put.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y + d < o.y + o.h && o.y < b.y + d + b.h)) ?? (drop ? NaN : dys[dys.length - 1]);
    if (!Number.isNaN(dy)) put.push({ ...b, y: b.y + dy });
    return dy;
  });
}
/** 이름에 자리가 없는 임무(운영 「가스 점검」)의 자리: 할 일 지점을 가장 많이 품은 구역(AREA) 이름 · 없으면 할 일 지점의 지도 노드 이름(waypoint_ref).
 *  못 찾으면 '' (이름 그대로). 임무 이름 데이터는 바꾸지 않고 화면에서만 붙인다 */
export function spotOf(stops: Pick<ScenarioWaypoint, 'x' | 'y' | 'waypoint_ref'>[], v: MapVersion | null | undefined) {
  if (!v || !stops.length) return '';
  let best = '', n = 0;
  for (const z of v.features?.zones ?? []) {
    if (z.type !== 'AREA' || !z.name) continue;
    const k = stops.filter((w) => inPolygon(z.polygon, w.x, w.y)).length;
    if (k > n) { best = z.name; n = k; }
  }
  if (best) return best;
  for (const w of stops) { const p = w.waypoint_ref ? v.features?.waypoints?.find((q) => q.id === w.waypoint_ref) : undefined; if (p?.name) return p.name; }
  return '';
}
/** 화면 이름: 이름에 자리 칸이 없을 때만 찾은 자리를 붙임(「가스 점검」 → 「가스 점검 · 탱크 마당 1 동쪽」 · nameIn 이 같은 제목끼리 자리로 구별) */
export const withSpot = (name: string, spot: string) => { const { base, tail } = tailOf(name);
  return spot && !codeOf(base).area ? `${base} · ${spot}${tail ? ` · ${tail}` : ''}` : name; };
/** 표지 칩(시안 s1 「F-A」): 기존 .u6-kind 와 같은 칩 꼴 · 테두리만 */
export const Code = ({ c }: { c: string | null }) => (c ? <span className="u6-code" translate="no" data-code>{c}</span> : null);

/** 임무 한 번 걸리는 «약» 분: 길이 ÷ 걷기 모드 속도(시뮬에서 잰 값) + 할 일 초. 할 일을 모르면 걷기만 */
export function roughMin(x: Scenario, jobs: Record<string, Mission>, gait: Gait = 'start') {
  if (!(x.est_distance_m > 0)) return null;
  return Math.round((x.est_distance_m / GAIT_TABLE[gait].speed_mps + (taskSeconds(x.waypoints, jobs) ?? 0)) / 60);
}

/** s1 왼쪽 위 지도 카드: 컬러 썸네일 · 층 이름 · 현장 · 임무 수 · 로봇 수. 누르면 지도 칸이 지도 고르기로(s2) */
/** 수를 그리는 글: 아직 못 받았으면(none) 「불러오는 중」, 실패 · 다시 받는 중(stale)이면 앞 값 + 「다시 불러오는 중」 (감사 23:14 36 줄 · 가짜 0 금지) */
export const countText = (n: { stale?: boolean; none?: boolean }, text: string) => n.none ? '불러오는 중…' : n.stale ? `${text} · 다시 불러오는 중` : text;
export function MapCard({ place, v, missions, robots, stale, none, open, onClick }: { place?: Place; v?: MapVersion | null; missions: number; robots: number; stale?: boolean; none?: boolean; open: boolean; onClick: () => void }) {
  const lang = useLang();
  return <button type="button" className={`u6-mapsel${open ? ' on' : ''}`} aria-expanded={open} onClick={onClick} data-map-card={place?.floor.id ?? ''}>
    <span className="u6-mapsel-img"><Shot place={place} v={v} small /></span>
    <span className="u6-mapsel-t"><b translate="no" data-floor-tag>{place ? mapName(floorName(place.floor.name), lang) : '지도 고르기'}</b>
      <small className="num">{place ? `${place.site.name} · ${countText({ stale, none }, `임무 ${missions} · 로봇 ${robots}`)}` : '지도 탭에서 지도를 올리고 승인'}</small></span>
    <span className="u6-mapsel-k" aria-hidden="true"><Ic d={open ? <path d="m9 18 6-6-6-6" /> : <path d="m6 9 6 6 6-6" />} s={18} /></span>
  </button>;
}

/** 컬러 위에서 본 지도(새 임무 지도 카드와 같은 Map3D still top bright · 팀장 「3D Top 뷰 컬러」). 모형이 없거나 못 그리면 썸네일 */
/** 지도 카드 그림: 지도 탭 컬러 탑뷰 렌더가 있는 판은 그 그림(팀장 12/07 5 번 「임무 추가 → 3D 모형을 불러오는 중… 에서 멈춤」:
 *  카드마다 큰 3D 모형(지하 공동구 A 등)을 한꺼번에 읽다 끝나지 않음). 렌더 목록 확인 중(null)에는 3D 를 시작하지 않는다.
 *  렌더가 없거나 그림이 깨지면 children(지금처럼 3D · 썸네일) */
export function RenderFirst({ v, children, tag = 'card' }: { v?: MapVersion | null; children: ReactNode; tag?: string }) {
  const [bad, setBad] = useState('');
  const render = useRender(v?.id ?? undefined, 'top'), full = render ? render.replace('.top.mini.', '.top.') : render;
  if (full && full !== bad) return <span className="u6-shot" data-shot-render={tag}><img src={full} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={() => setBad(full)} /></span>;
  if (v && render === null) return <span className="u6-shot" data-shot-wait />;
  return <>{children}</>;
}

function Shot({ place, v, small }: { place?: Place; v?: MapVersion | null; small?: boolean }) {
  return <RenderFirst v={v} tag={small ? 'small' : 'card'}><Shot3D place={place} v={v} small={small} /></RenderFirst>;
}
function Shot3D({ place, v, small }: { place?: Place; v?: MapVersion | null; small?: boolean }) {
  const [bad, setBad] = useState(false);
  const factory = !!place && (factoryDemo(place) || (!!v && factoryFrame(v)));
  if (v && modelOf(v) && !bad) return <span className="u6-shot" data-shot3d={small ? 'small' : 'card'}><Map3D key={v.id} v={v} still top bright robots={[]} factory={factory} missing={() => setBad(true)} /></span>;
  return <Thumb id={place?.floor.approved_version_id} v={v ?? undefined} className="u6-mapimg" overview />;
}

export type MapCount = { missions: number; today: number; robots: number; stale?: boolean; none?: boolean };
/** s2 지도 고르기: 지도 칸 자리에서 7 지도 카드(4 칸 × 2 줄) + 지도 탭에서 새 현장 등록 */
export function MapPick({ maps, cur, vers, count, pick, close }: { maps: Place[]; cur: string; vers: Record<string, MapVersion | null>; count: (floor: string) => MapCount; pick: (floor: string) => void; close: () => void }) {
  // 현장 단위 순서 그대로(siteOrdered · 팀장 12/03 22:30 「섞여 나오지 않게」) · 지금 지도는 「지금」 표시. 일곱 칸 밖이면 마지막 칸 대신 넣어 안 보이는 일이 없게
  const seven = maps.slice(0, 7), shown = seven.some((p) => p.floor.id === cur) ? seven : [...seven.slice(0, 6), ...maps.filter((p) => p.floor.id === cur)];
  const lang = useLang();
  return <div className="u6-pick" aria-label="지도 고르기" data-map-pick>
    <div className="row" style={{ gap: '12px', marginBottom: '14px' }}><span className="ttl">지도 고르기</span>
      <span className="lab">고르면 이 칸이 그 지도 3D 로 바뀌고, 왼쪽 목록이 그 지도 임무로 바뀝니다</span>
      <button type="button" className="btns" style={{ marginLeft: 'auto', height: '36px', padding: '0 16px' }} onClick={close} data-map-pick-close>닫기</button></div>
    <div className="u6-pick-grid">
      {shown.map((p) => { const on = p.floor.id === cur, n = count(p.floor.id), v = vers[p.floor.approved_version_id!];
        return <button key={p.floor.id} type="button" className={`u6-pick-card${on ? ' on' : ''}`} aria-pressed={on} onClick={() => pick(p.floor.id)} data-pick-map={p.floor.id}>
          <span className="u6-pick-img"><Shot place={p} v={v} />{on && <span className="g u6-now"><Ic d={IC.check} s={14} />지금</span>}</span>
          <span className="u6-pick-t"><small translate="no">{mapName(p.site.name, lang)}</small><b translate="no">{mapName(floorName(p.floor.name), lang)}</b>
            <small className="num" data-count-stale={n.stale ? '' : undefined}>{countText(n, `임무 ${n.missions} · 오늘 ${n.today} 번 · 로봇 ${n.robots}`)}</small></span></button>; })}
      <a className="u6-pick-card u6-pick-add" href="#/maps" data-pick-add><Ic d={IC.map} s={20} /><span>지도 탭에서 새 현장 등록</span></a>
    </div>
  </div>;
}

const M = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const T = (m: number) => `${two(Math.floor(m / 60) % 24)}:${two(m % 60)}`;
/** s3 렌트식 시간 고르기: 10 분 칸 16 개(4 × 4). 처음 누른 칸 = 시작, 다음 칸 = 마감. 줄 그은 칸 = 고른 로봇이 바쁜 시간(오늘 일정) · 지난 시각 */
export function TimeGrid({ p, robotName, busy, close }: { p: Plan; robotName?: string; busy: ScheduleSlot[]; close: () => void }) {
  const [from, setFrom] = useState(() => Math.max(0, Math.min(24 * 60 - 160, Math.floor(M(p.nowM) / 10) * 10)));
  const [first, setFirst] = useState<number | null>(null);
  const cells = Array.from({ length: 16 }, (_, i) => from + i * 10);
  const now = M(p.nowM), s = M(p.start), e = M(p.end);
  const taken = (m: number) => busy.some((x) => { const a = hourOf(x.start) * 60, b = hourOf(x.end) * 60; return m + 10 > a && m < b; });
  const click = (m: number) => {
    if (first == null || m <= first) { setFirst(m); p.setStart(T(m)); if (m + 10 > e || e - m > 240) p.setEnd(T(m + 30)); return; }
    p.setEnd(T(m + 10)); setFirst(null); close();
  };
  const day = new Date(), date = `${two(day.getMonth() + 1)}/${two(day.getDate())}`;
  return <div data-time-grid>
    <div className="row" style={{ justifyContent: 'space-between', margin: '14px 0 8px' }}><span className="lab">{`오늘 ${date} · 10 분 칸`}</span>
      <span className="row u6-pager" style={{ gap: '6px' }}><button type="button" className="btns" aria-label="앞 시간" disabled={from <= 0} onClick={() => setFrom((f) => Math.max(0, f - 160))}>‹</button>
        <span className="lab num">{T(from)} ~ {T(from + 160)}</span>
        <button type="button" className="btns" aria-label="다음 시간" disabled={from >= 24 * 60 - 160} onClick={() => setFrom((f) => Math.min(24 * 60 - 160, f + 160))}>›</button></span></div>
    <div className="u6-tgrid">{cells.map((m) => { const off = m < now - 9 || taken(m), on = m >= s && m < e, edge = m === s || m === e - 10;
      return <button key={m} type="button" className={`u6-tc${on ? (edge ? ' on' : ' in') : ''}${off ? ' off' : ''}`} disabled={off} aria-pressed={on} onClick={() => click(m)} data-tc={T(m)}>{T(m)}</button>; })}</div>
    <p className="lab" style={{ marginTop: '8px', lineHeight: '1.5' }}>{first != null ? `시작 ${T(first)} · 마감 칸을 누르세요.` : '처음 누른 칸이 시작, 다음 칸이 마감.'}{robotName ? ` 줄 그은 칸은 ${robotName} 가 바쁜 시간.` : ' 줄 그은 칸은 지난 시각.'}</p>
  </div>;
}

/** s5 시작 전 점검(오른쪽 칸 · 시뮬 · 데모 · 실기 같음). 창을 띄우지 않아 「팝업이 뒤에 뜨는」 일이 없다(R-05).
 *  줄: 연결 · 배정 · 지도 판 · 로봇 상태 · 시작 자리 · 조종권(useRunGate 실제 값). 「지금 시작」 = 막힌 관문(배정 · 조종권 · 잠금)을 차례로 풀고 실행(R-04) */
export function PreSide({ robot, scen, slot, user, cancel, close, place, all = [], name = scen.name, showMap, onHanded }: { robot: Robot; scen: Scenario; slot: ScheduleSlot; user: User; cancel?: AbortSignal; close: () => void; place?: Place; /** 같은 지도 임무 이름(제목 겹침 구별) */ all?: string[]; /** 화면 이름(자리 붙임 · 없으면 임무 이름) */ name?: string;
  /** 경로 구역 실패 줄의 「지도에서 보기」: 임무 지도에 경로 · 구역을 켜고 겹친 구간(빨간 점선)을 보임 */ showMap?: () => void;
  /** 임무를 다른 로봇에게 넘긴 뒤 알림 글(X9 · 머리줄 넘김 알림) */ onHanded?: (text: string) => void }) {
  const g = useRunGate(robot, scen, user, cancel);
  const [want, setWant] = useState(false), tried = useRef(''), [giving, setGiving] = useState(false);
  useEffect(() => { setWant(false); tried.current = ''; }, [robot.id, scen.id, slot.id]);
  // 누른 뒤: 실행할 수 있으면 실행 · 막힌 관문의 단추가 있으면 한 번씩 누름 · 단추 없는 까닭이면 멈추고 까닭을 보임
  useEffect(() => {
    if (!want) return;
    if (g.say) { setWant(false); return; }   // 관문 실패(배정 거절 · 조종권 실패 · 실행 거절)는 멈추고 그 글을 보임 · 다시 누르면 다시 시도
    if (g.can) { setWant(false); g.go(); return; }
    if (g.act && !g.act.busy && tried.current !== g.act.label) { tried.current = g.act.label; g.act.run(); return; }
    if (!g.act && !g.sending && g.why && !/확인하는 중/.test(g.why)) setWant(false);
  }, [want, g.can, g.act?.label, g.act?.busy, g.why, g.sending, g.say]);   // eslint-disable-line react-hooks/exhaustive-deps
  const { code, title } = nameIn(name, all), started = g.accepted;   // 실기 = 로봇이 받았다고 답한 뒤(5c84aec71) · 시뮬 · 데모 = 내 run 이 생긴 뒤
  const rows: { key: string; ok: boolean | null; label: string; text: string }[] = [
    ...g.rows.filter((r) => r.key === 'link'),
    { key: 'assign', ok: g.assigned && g.mapReady && !g.mapMismatch, label: '배정 · 지도 판', text: g.assigned ? `${robot.name} 에 배정됨${place ? ` · ${floorName(place.floor.name)}` : ''}` : g.why.includes('배정') ? '시작을 누르면 배정' : '배정을 확인하는 중' },
    ...g.rows.filter((r) => r.key === 'state' || r.key === 'start'),
    // 실기 실행 전 점검(서버 precheck 넷 · 5c84aec71): 위 줄과 다른 key 는 서버 점검 항목 그대로
    ...g.rows.filter((r) => !['link', 'state', 'start', 'lease'].includes(r.key)),
    ...(g.zone ? [{ key: 'route', ok: g.zone.ok, label: '경로 구역', text: g.zone.text }] : []),
    { key: 'lease', ok: g.lease ? true : null, label: '조종권', text: g.lease ? '나만 조종' : `${(g.rows.find((r) => r.key === 'lease')?.text ?? '').replace(' · 잡아야 시작', '')} · 시작을 누르면 이 실행이 잡음` },
  ];
  return <><div className="pane u6-schedule-side" style={{ left: '1524px', top: '80px', width: '372px', height: '608px', padding: '20px' }} aria-label="시작 전 점검" data-preflight-box>
    {/* 오른쪽 위 작은 「‹」 닫기는 뺌(팀장 12/06 img2 「오류처럼 보임」) · 닫기는 아래 「닫기」 단추 하나. 그 자리는 「다른 로봇에게 넘기기」(X9) */}
    <div className="row" style={{ justifyContent: 'space-between' }}><div className="lab">{giving ? '임무 넘기기' : '시작 전 점검 · 시뮬 · 데모 · 실기 같음'}</div>
      {!started && !g.on && Date.parse(slot.end) > Date.now() && <button type="button" className="lab u6-link" onClick={() => setGiving((v) => !v)} data-handover-open>{giving ? '‹ 점검으로' : '다른 로봇에게 넘기기 ›'}</button>}</div>
    {giving ? <Handover robot={robot} scen={scen} slot={slot} cancel={cancel} done={(to) => { setGiving(false); onHanded?.(`${robot.name} 의 「${name}」 ${hm(slot.start)}~${hm(slot.end)} 을 ${to} 에게 넘겼습니다.`); close(); }} /> : <>
    <div className="ttl u6-schedule-name row" style={{ marginTop: '4px', gap: '8px' }}><Code c={code} /><span>{title} · <span translate="no" data-scheduled-robot={robot.id}>{robot.name}</span></span></div>
    <div className="lab num" style={{ marginTop: '4px' }}>{hm(slot.start)} ~ {hm(slot.end)}{slot.gait ? ` · ${({ classic: 'Classic', sport: 'Sports', start: 'START', ame2: 'AME-2' } as Record<string, string>)[slot.gait]}` : ''}</div>
    <div style={{ marginTop: '10px' }}>{rows.map((r, i) => <div key={r.key} className="ck u6-ck2" data-ck={r.key} data-ok={r.ok ?? 'wait'}>
      <span className={`o${r.ok ? '' : ' w'}${r.ok == null ? ' n' : ''}`}>{r.ok ? <Ic d={IC.check} /> : r.ok == null ? <b className="num">{i + 1}</b> : '!'}</span>
      <span className="u6-ck2-t" style={r.key === 'route' ? { flex: '1' } : undefined}>
        {/* 경로 구역 실패: 「지도에서 보기」 는 이름 줄 오른쪽(좁은 칸에서 까닭 글이 한 줄을 다 쓰게) */}
        {r.key === 'route' && r.ok === false && showMap ? <span className="row" style={{ justifyContent: 'space-between' }}><b>{r.label}</b>
          <button type="button" className="lab u6-link" onClick={showMap} data-preflight-map>지도에서 보기 ›</button></span> : <b>{r.label}</b>}
        <em className={r.ok === false ? 'up' : undefined} style={r.key === 'route' ? { whiteSpace: 'nowrap' } : undefined}>{r.text}</em></span></div>)}</div>
    <div className="u6-whyslot"><p className={`lab u6-why${g.say ? ' bad' : ''}`} role={g.say ? 'alert' : 'status'} data-preflight-why>{g.say || (started ? `${robot.name} 임무를 시작했습니다. 오늘 일정에서 진행을 봅니다.` : want ? '시작하는 중…' : g.delivery || (g.can ? '' : g.why))}</p></div>
    <div className="row u6-schedule-actions">
      <button type="button" className="btns" style={{ flex: 'none', width: '118px', height: '52px', fontSize: '14.5px' }} onClick={close} data-preflight-cancel>닫기</button>
      {/* 실기: 넘긴 실행을 이어 가지 않고 첫 지점부터(cf76d580e) */}
      {!robot.sim && g.can && !started && !want && <button type="button" className="btns" style={{ flex: 'none', height: '52px', padding: '0 14px', fontSize: '14px' }} onClick={g.goFromBeginning} data-preflight-begin>처음부터</button>}
      <button type="button" className="btnp" style={{ flex: '1', height: '52px', fontSize: '15.5px' }} disabled={started || want || g.sending || (!g.can && !g.act)} onClick={() => { tried.current = '';
        // 지난 실패 글(g.say)이 남아 있으면 효과가 바로 멈추므로, 막힌 관문 단추를 여기서 한 번 누름(같은 시도면 같은 key 로 다시 보냄)
        if (g.say && g.act && !g.act.busy) { tried.current = g.act.label; g.act.run(); }
        setWant(true); }} data-preflight-go><Ic d={IC.play} />{started ? '시작함' : g.sending || want ? '시작하는 중…' : '지금 시작'}</button></div></>}
  </div>
    {/* 중복 점검 거절(RUN_DUPLICATE_INSPECTION)은 다른 시작 자리(Preflight · 모의 실행)와 같은 확인 창을 맨 앞에(검증 3857a1f8) */}{/* giving 끝 */}
    {g.dup && <DupAsk dup={g.dup} cancel={g.dupCancel} go={g.dupGo} />}</>;
}

/** 임무 넘기기(장부 X9 · 팀장 12/06 18:47): 이 칸의 시간에 비어 있고 이 임무 지도를 돌릴 수 있는 다른 로봇(서버 floor_id)을 골라
 *  그 로봇의 ACTIVE 배정(없으면 새로)으로 같은 시간 새 칸을 넣고 옛 칸을 뺀다. 이미 시작한 임무는 넘기지 않는다(멈춤은 사람이 · 앱이 스스로 STOP 하지 않음) */
export function Handover({ robot, scen, slot, cancel, done }: { robot: Robot; scen: Scenario; slot: ScheduleSlot; cancel?: AbortSignal; done: (to: string) => void }) {
  const [free, setFree] = useState<RobotAvailability[] | null>(null), [to, setTo] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [pg, setPg] = useState(0);
  useEffect(() => { let live = true;
    api.availability(slot.start, slot.end, cancel, scen.floor_ids[0]).then((r) => { if (!live) return; const l = r.items.filter((a) => a.robot_id !== robot.id && (a.state === 'FREE' || a.state === 'CHARGING')); setFree(l); setTo(l[0]?.robot_id ?? ''); },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') setErr(`비어 있는 로봇을 받지 못했습니다. ${e.message}`); });
    return () => { live = false; }; }, [slot.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const give = async () => {
    const a = free?.find((x) => x.robot_id === to); if (!a || slot.scenario_version == null) return;
    setBusy(true); setErr('');
    const same = (x: Assignment) => x.status === 'ACTIVE' && x.robot_id === to && x.scenario_id === scen.id && x.scenario_version === slot.scenario_version;
    try {
      const found = (await api.assignments(to, cancel)).find(same);
      const made = found ?? await api.assign({ scenario_id: scen.id, scenario_version: slot.scenario_version, robot_id: to }, crypto.randomUUID(), cancel);
      if (!same(made)) throw Object.assign(new Error('받을 로봇의 배정이 결재를 기다립니다. 결재가 끝난 뒤 넘기세요.'), { code: 'ASSIGNMENT_PENDING' });
      // 한 번의 PATCH 로 칸을 받는 로봇에게 옮김(서버 한 거래): 옛 칸 · 새 칸이 둘 다 남는 일이 없음 · 메모 · 고르지 않은 걷기(null)는 그대로(Codex 2차 X9)
      try { await api.moveSlot(slot.id, { robot_id: to, assignment_id: made.id }, cancel); }
      catch (e) {
        const f = e as ApiFail;
        if (f.code === 'CANCELED') throw e;
        // 서버가 거절 본문으로 답함(said) = 옮기지 않음 → 새로 만든 배정만 풂. 답이 없음(status 0 · 응답 유실) = 옮겼을 수 있음:
        //  서버 일정을 다시 읽어 맞추고, 모르면 배정을 풀지 않음(풀면 옮긴 칸이 ASSIGNMENT_INVALID 로 건너뜀 · Codex 3차 X9)
        if (f.said) { if (!found) await api.unassign(made.id).catch(() => {}); throw e; }
        const d = new Date(slot.start), day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
        const now = await api.schedule(day, Intl.DateTimeFormat().resolvedOptions().timeZone).then((r) => r.slots.find((x) => x.id === slot.id), () => undefined);
        const moved = now?.robot_id === to && now.assignment_id === made.id;
        if (!moved) {
          if (now) throw e;   // 다시 읽음 · 안 옮겨짐 = 같은 PATCH 를 다시 눌러도 됨(서버는 같은 값이면 그대로 · 배정 남김)
          throw Object.assign(new Error('넘김 결과를 확인하지 못했습니다. 오늘 일정에서 확인한 뒤 다시 누르세요.'), { code: f.code });
        }
      }
      setBusy(false); done(a.robot_name);
    } catch (e) { setBusy(false); if ((e as ApiFail).code !== 'CANCELED') setErr(`넘기지 못했습니다. ${(e as Error).message}`); }
  };
  const per = 4, list = free ?? [];
  return <div data-handover>
    <div className="lab" style={{ marginTop: '8px', lineHeight: '1.5' }}>{`${hm(slot.start)} ~ ${hm(slot.end)} 에 비어 있고 이 지도에서 돌 수 있는 로봇에게 넘깁니다.`}</div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', marginTop: '10px' }} aria-label="받을 로봇">
      {list.slice(pg * per, pg * per + per).map((a) => { const on = a.robot_id === to;
        return <button key={a.robot_id} type="button" className={`rob${on ? ' on' : ''}`} aria-pressed={on} onClick={() => setTo(a.robot_id)} data-handover-to={a.robot_id}>
          <i style={{ width: '8px', height: '8px', borderRadius: '50%', background: on ? '#00c389' : '#5e6662' }} /><span translate="no">{a.robot_name}</span>
          <small>{a.sim ? (a.demo ? '데모' : '시뮬') : '실기'}{a.location_label ? ` · ${a.location_label}` : ''}</small>
          <span className="r num">{a.battery_pct == null ? '받는 중' : `${Math.round(a.battery_pct)} %`}</span></button>; })}
      <Pager n={list.length} per={per} at={pg} go={setPg} label="받을 로봇" box />
      {free && !list.length && <Why>이 시간에 비어 있고 이 지도에서 돌 수 있는 다른 로봇이 없습니다.</Why>}
      {!free && !err && <Why>비어 있는 로봇을 찾는 중…</Why>}
    </div>
    <div className="u6-whyslot"><p className={`lab u6-why${err ? ' bad' : ''}`} role={err ? 'alert' : 'status'} data-handover-why>{err}</p></div>
    <div className="row u6-schedule-actions">
      <button type="button" className="btnp" style={{ flex: '1', height: '52px', fontSize: '15.5px' }} disabled={!to || busy} onClick={() => void give()} data-handover-go>
        {busy ? '넘기는 중…' : to ? `${list.find((a) => a.robot_id === to)?.robot_name ?? '로봇'} 에게 넘기기` : '넘길 로봇을 고르세요'}</button></div>
  </div>;
}

/** s6 하루 모의 실행: 오늘 이 지도 일정 전체(로봇 n 대)를 배속으로 재생 · 지금까지 점검 · 로봇마다 맡은 양 · 아래 시각 줄.
 *  계산은 dayrehearse(서버 일정 · 임무 지점 · 걷기 모드 속도). 끝나면 예행 보고서(rehearsereport 형식)를 이 브라우저에 쌓는다. 보고서 화면은 팀장 시안 논의 뒤 */
export const DAY_SPEEDS = [1, 10, 60] as const;
/** 오른쪽 「로봇마다 맡은 양」 한 쪽 줄 수: 칸 안에 다 들어가게(스크롤 없음) · 넘치면 아래 가운데 쪽 넘김(앱 한 가지 Pager) */
export const LOAD_PER = 5;
const STATE_NAME: Record<FleetState, string> = { on: '임무 중', wait: '대기', done: '끝남' };
/** 지도 위 로봇 흐림: 임무 중(이동 · 작업) = 또렷 · 다음 칸 대기 = 반 · 오늘 칸 끝남 = 옅게 */
export const STATE_OP: Record<FleetState, number> = { on: 1, wait: 0.55, done: 0.28 };
/** 남은 실제 시간(배속 반영) 글 */
export const leftText = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return s >= 60 ? `${Math.floor(s / 60)} 분${s % 60 ? ` ${s % 60} 초` : ''}` : `${s} 초`; };
export function DayRehearse({ scens, robots, route, floor, mapName, draft, close, assigned: told }: { scens: Scenario[]; robots: Robot[]; route: Route; floor: string; mapName: string;
  /** 오른쪽 칸에서 고르던 칸(아직 넣지 않음)도 함께 돌림 */ draft?: ScheduleSlot | null; close: () => void;
  /** 「이대로 배정」 뒤: 임무 목록 일정표(usePlan)도 다시 받게(Codex VERIFY-UIOWNER 막음 2) */ assigned?: () => void }) {
  // 승인 운영일 07:00 → 다음 07:00 한 축(자정 양쪽 일정을 함께 받음) · 받는 중 · 실패를 빈 일정과 따로
  // 다른 탭에 갔다 온 같은 지도 모의 실행 = 그 자리에서 이어 감(재생 시계는 rehearseisle 의 dayRun 이 쥠 · 조정 20:25)
  //  「새로 예행」 은 이어 온 재생을 놓음(옛 보고서를 다시 그리지 않음 · 새 입력의 운영일로)
  const [back0, setBack0] = useState(() => { const r = dayRun.get(); return r && r.floor === floor ? r : null; });
  // 운영일 = 이어 온 재생 · 시작한 예행이면 그 날(pin) · 아니면 지금 오른쪽 입력 시작이 든 서울 운영일(Codex 검증 3 막음) · 없으면 지금.
  //  「새로 예행」 은 pin 을 풀어 바뀐 입력 시작의 운영일로 일정을 다시 받음(Codex 검증 4 막음: 일시정지 · 이어 온 예행 뒤 22:30 UTC 입력이 12/07 에 저장)
  const [pin, setPin] = useState<number | null>(() => back0?.t0 ?? null);
  const [day0, day1] = useMemo(() => rehearseOpsDay(draft?.start, pin), [draft?.start, pin]);
  const ops = useOpsDay(day0, day1), ready = ops.slots != null && !ops.err;
  const byId = useMemo(() => new Map(scens.map((x) => [x.id, x])), [scens]);
  const mine = useMemo(() => [...(ops.slots ?? []), ...(draft ? [draft] : [])].filter((s) => s.scenario_id && byId.get(s.scenario_id)?.floor_ids[0] === floor), [ops.slots, draft, byId, floor]);
  const res = useMemo(() => rehearseDay(mine, (id) => byId.get(id)), [mine, byId]);
  const name = (id: string) => robots.find((r) => r.id === id)?.name ?? '로봇';
  /** 이름은 그대로(translate=no) · 목록에 없는 로봇의 대신 글 「로봇」 은 화면 언어로(Codex 재검증 05:02 · 격리 영어 화면 실측) */
  const nameNo = (id: string) => (robots.some((r) => r.id === id) ? 'no' : undefined);
  const can = ready && res.runs.length > 0;

  // 재생은 첫 출동 5 분 전부터 마지막 칸 끝까지(빈 새벽 · 빈 밤을 돌리지 않음) · 시각 줄은 운영일 그대로
  const t0 = res.from ? Math.max(day0, res.from - 5 * 60_000) : day0, end = res.to ? Math.min(day1, res.to) : day1;
  // 「이대로 배정」 범위 = 저장한 보고서의 칸(scope.slot_ids)과 그때의 오른쪽 입력 칸. 다른 탭에서 돌아와 같은 id 로 다시 그려도,
  //  확정 뒤 가용성 갱신으로 오른쪽 입력이 비어도 이 값으로(Codex VERIFY-UIOWNER2 막음 1 · 2)
  const [keep, setKeep] = useState<{ scope: string[]; draft: ScheduleSlot | null } | null>(() => (back0?.scope ? { scope: back0.scope, draft: back0.draft ?? null } : null));
  // 이 보고서로 확정한 칸 id · 다른 탭에서 돌아와도 이어 받음(오른쪽 입력 draft 를 다시 POST 해 409 나지 않게 · Codex 06:50 막음)
  const [assigned, setAssigned] = useState<string[]>(() => back0?.done ?? []);
  const [t, setT] = useState(t0), tAt = useRef(t0), [speed, setSpeed] = useState<number>(back0?.speed ?? 60), [run, setRun] = useState(!!back0 && back0.running), [pg, setPg] = useState(0);
  // 시작 전 = 재생 · 저장 없음. 「시작」 · 배속 · 「끝까지」 · 「결과 바로 보기」 를 누른 순간 시작(그때 예행 보고서 저장)
  const [started, setStarted] = useState(!!back0);
  const put = (y: number) => { tAt.current = y; setT(y); };
  // 끝나면 예행 보고서(r1): 이 브라우저 · 서버(POST /mission-reports)에 저장하고 창으로 보임. saved = 저장된 곳
  const [report, setReport] = useState<MissionReport | null>(null), [saved, setSaved] = useState<SavedAt | null>(null), [win, setWin] = useState(false);
  useEffect(() => { put(back0 ? Math.max(t0, Math.min(end, dayRun.now(back0))) : t0); }, [t0]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!can || !run || tAt.current >= end) return;
    // 벽시계로 셈: 프레임이 늦거나 탭이 가려져도 실제 1 초 = 모의 speed 초(예전 한 프레임 0.25 초 상한은 느린 화면에서 60 배를 늦췄음)
    const w0 = performance.now(), s0 = tAt.current; let raf = 0;
    const step = (now: number) => { const y = Math.min(end, s0 + (now - w0) * speed); put(y); if (y < end) raf = requestAnimationFrame(step); else setRun(false); };
    raf = requestAnimationFrame(step); return () => cancelAnimationFrame(raf);
  }, [can, run, speed, end, t0]);
  const done = can && t >= end;
  useToast('day-rehearse-saved', saved && saved !== 'none' && !win ? <span data-tone="ok" data-report-saved><Ic d={IC.doc} s={18} />{`예행 보고서 저장 · 운영일 일정 ${res.runs.length} 회`}
    <button type="button" className="btn" onClick={() => setWin(true)} data-report-open>보고서 보기</button></span> : null);
  // 계산(rehearseDay)은 일정을 받는 순간 끝난다 · 재생은 화면 보기일 뿐. 그래서 보고서는 재생 100 % 를 기다리지 않고 사용자가 시작한 순간 저장한다
  // (팀장 12/05 19:46 · 조정 20:25: 창을 열기만 해서는 저장하지 않음 · 다른 탭으로 가도 결과가 기록 탭에 남음). 창은 재생이 끝나거나 「결과 바로 보기」 때 연다
  const dayKey = opsDate(day0);   // 운영일 시작(서울 07:00) 날 · 하루 실제 보고서 조회(opsWindow)와 같은 날
  useEffect(() => {   // 이어 온 모의 실행: 같은 id 의 보고서(같은 계산)를 다시 그림 · 다시 저장하지 않음
    // 저장본이 있으면 지금 일정으로 돌릴 수 없어도(오른쪽 입력만 예행 · 복귀 때 입력 없음) 그 보고서를 씀(재검수 막음 2)
    if (report || !back0?.reportId || (!can && !back0.report)) return;
    // 저장한 보고서 그대로(본문 · 위험 수치 · 배정 범위가 한 곳 · 재검수 막음 2). 옛 진행 기록(본문 없음)만 다시 계산
    setReport(back0.report ?? rehearsalReport(res, { id: back0.reportId, day: dayKey, floor, speed: back0.speed, names: name })); setSaved('server');
  }, [can]);   // eslint-disable-line react-hooks/exhaustive-deps
  const begin = () => {
    if (!can || started) return;
    setStarted(true); setPin(day0);   // 시작한 예행은 그 운영일에 묶음(확정 뒤 입력이 비어도 날이 바뀌지 않게)
    const r = rehearsalReport(res, { id: `reh-${floor}-${dayKey}-${Date.now()}`, day: dayKey, floor, speed, names: name });
    setReport(r); setKeep({ scope: r.scope.slot_ids, draft: draft ?? null });
    void storeReport(r, (w) => api.saveMissionReport(w as Parameters<typeof api.saveMissionReport>[0])).then(setSaved);
  };
  // 재생 상태를 모듈 시계에 둠: 탭을 떠나도 진행 · 다른 탭 위쪽 가운데 알림(RehearseIsle)이 읽음
  useEffect(() => {
    if (!started || !can) return;
    dayRun.set({ floor, map: mapName, t0, end, t: tAt.current, w0: Date.now(), speed, running: run && tAt.current < end, reportId: report?.id ?? null, scope: keep?.scope, draft: keep?.draft, report: report ?? undefined, done: assigned });
  }, [started, can, run, speed, report, end, keep, assigned]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (done && started) { setWin(true); dayRun.set(null); } }, [done]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 「이대로 배정」 할 칸(팀장 12/07 01:52): 이 예행 보고서에 든 칸(scope.slot_ids)만 · 그중 아직 확정 · 배정 안 된 것.
  //  보고서를 연 뒤 다시 받은 일정에 새로 생긴 칸은 예행하지 않았으므로 넣지 않음(Codex VERIFY-UIOWNER 막음 1).
  //  확정한 칸 id 는 기억(오른쪽 칸 draft 는 확정 뒤에도 남아 다시 세지 않게)
  const pending = report ? assignTargets(mine, keep ?? { scope: report.scope.slot_ids, draft: null }, assigned) : [];
  // 지금 오른쪽 입력이 예행 때 입력과 다르면 이 보고서로 배정하지 않음 → 「새로 예행」(새 id · 재검수 막음 1). 입력이 비면(가용성 갱신) 예행 때 입력으로 재시도
  const stale = !!report && !!draft && !sameDraft(draft, keep?.draft ?? null);
  const again = () => { dayRun.set(null); setBack0(null); setPin(null); setStarted(false); setReport(null); setKeep(null); setSaved(null); setWin(false); setAssigned([]); setRun(false); put(t0); };
  const seen = <X extends { t: number }>(l: X[]) => l.filter((c) => c.t <= t);
  const conf = seen(res.conflicts), dock = seen(res.dock), lowNow = res.runs.filter((r) => r.end <= t && r.endBattery < LOW_BAT).length;
  const rows = [...new Set(res.runs.map((r) => r.robot))].sort((a, b) => name(a).localeCompare(name(b))), max = Math.max(1, ...res.loads.map((l) => l.hours));
  const fleet = useMemo(() => fleetAt(res, t), [res, t]), stOf = (id: string) => fleet.find((f) => f.robot === id)?.state ?? 'wait';
  const count = (s: FleetState) => fleet.filter((f) => f.state === s).length;
  const last = conf[conf.length - 1], clock = (ms: number) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
  const fx = (ms: number) => Math.min(1, Math.max(0, (ms - day0) / (day1 - day0)));
  const loadRange = res.loads.length ? `많게 ${Math.max(...res.loads.map((l) => l.hours))} · 적게 ${Math.min(...res.loads.map((l) => l.hours))} 시간` : '';
  // 진행: 재생 구간(첫 출동 5 분 전 → 마지막 칸 끝) 비율 · 끝난 칸 / 전체 · 지금 도는 칸 · 남은 실제 시간
  const total = res.runs.length, runsDone = res.runs.filter((r) => r.end <= t).length, runsNow = res.runs.filter((r) => r.start <= t && r.end > t).length;
  const pct = !can ? 0 : done ? 100 : Math.floor(Math.min(1, Math.max(0, (t - t0) / Math.max(1, end - t0))) * 100), remain = leftText((end - t) / speed);
  const state = ops.err ? 'fail' : !ready ? 'load' : !total ? 'empty' : done ? 'done' : !started ? 'ready' : run ? 'run' : 'pause';
  const bar = <span className="u6-dayprog" role="progressbar" aria-label="모의 실행 진행" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></span>;
  const mid = (() => { const d = new Date(day0); d.setHours(24, 0, 0, 0); return d; })(), idle = can ? idleSpans(res, day0, day1) : [];
  const days = `${clock(day0)} ~ 다음 날 ${clock(day1)}`;
  // 로봇 줄 글 크기: 줄 높이(시각 칸 약 122 px ÷ 대 수)에 맞춰 이름이 서로 겹치지 않게(15 대 ≈ 8 px)
  const rowFont = Math.min(13, Math.max(7.5, Math.floor((122 / Math.max(1, rows.length)) * 10) / 10 - 0.5));
  return <>
    <div className="band" data-band={state}>{
      state === 'load' ? <><Ic d={IC.clock} />{`운영일 일정을 불러오는 중 · ${days}`}</>
      : state === 'fail' ? <><Ic d={IC.warn} />운영일 일정을 받지 못했습니다<span className="u6-bandsub">{ops.err}</span><button type="button" className="btn" onClick={ops.again} data-day-again>다시 시도</button></>
      : state === 'empty' ? <><Ic d={IC.map} />{`이 지도 운영일 일정이 없습니다 · ${days}`}<span className="u6-bandsub">일정을 넣으면 하루를 돌려 봅니다</span></>
      : state === 'ready' ? <><Ic d={IC.play} />{`시작 전 · 시뮬 · ${speed} 배 · 운영일 일정 ${total} 회`}<span className="u6-bandsub">「시작」 을 누르면 하루를 돌리고 예행 보고서를 저장합니다 · 다른 탭으로 가도 이어 갑니다</span></>
      : state === 'done' ? <><Ic d={IC.check} />{`모의 실행 끝 · 시뮬 · ${total}/${total} 회 · ${days}`}<span className="u6-bandsub">실제 로봇은 움직이지 않았습니다</span></>
      : <><Ic d={state === 'run' ? IC.play : IC.pause} />{`${state === 'run' ? '모의 실행 중' : '일시정지됨'} · 시뮬 · ${speed} 배`}{bar}<b className="num" data-day-pct>{pct} %</b>
        <span className="num" data-day-runs>{`${runsDone}/${total} 회 끝 · ${state === 'run' ? '남은' : '이어 가면 남은'} ${remain}`}</span><span className="u6-bandsub">실제 로봇은 움직이지 않습니다</span></>}</div>
    <div className="map" style={{ left: '24px', top: '124px', width: '1486px', height: '700px', border: '1.5px dashed rgba(159,182,255,.5)' }} aria-label="하루 모의 실행 지도" data-day-map>
      <div className="stage" style={{ inset: 0 }}><RouteStage x={scens.find((s) => s.floor_ids[0] === floor)} route={route} rehearse bare cam3={{ view: 'tilt', pts: res.legs.flatMap((l) => l.pts) }}>
        <DayLayer res={res} fleet={fleet} name={name} last={last && t - last.t < 20 * 60_000 ? last : null} clock={clock} route={route} /></RouteStage></div>
      <div className="chips"><span className="g dk" style={{ gap: '8px' }}><Ic d={IC.map} /><span translate="no">{mapName}</span>{` · 로봇 ${rows.length} 대 · ${total} 회`}</span>
        <span className="g dk" style={{ gap: '10px' }}><i style={{ width: '22px', borderTop: '3px dashed #4c9bff' }} />모의 실행</span>
        {can && <span className="g dk u6-daystates" data-day-states>{(['on', 'wait', 'done'] as const).map((s) => <span key={s} data-day-count={s}><i style={{ opacity: STATE_OP[s] }} />{`${STATE_NAME[s]} ${count(s)}`}</span>)}</span>}</div>
    </div>
    <div className="pane" style={{ left: '1534px', top: '124px', right: '24px', height: '700px', padding: '22px', display: 'flex', flexDirection: 'column' }} aria-label="하루 모의 실행" data-day-side>
      <div className="lab">모의 실행 · 운영일 일정 전체</div>
      <div className="ttl num" style={{ marginTop: '4px' }}>{`${clock(day0)} ~ 다음 날 ${clock(day1)} · ${rows.length} 대`}</div>
      <div className="u6-dayside-prog" data-day-progress>
        <div className="row" style={{ justifyContent: 'space-between' }}><span className="lab">진행</span><b className="num">{pct} %</b></div>
        <span className="u6-dayprog wide"><i style={{ width: `${pct}%` }} /></span>
        <div className="lab num">{`${runsDone}/${total} 회 끝 · 지금 ${runsNow} 대 · ${done ? '다 돌았습니다' : `남은 ${can ? remain : '0 초'}`}`}</div></div>
      <div className="lab" style={{ margin: '12px 0 8px' }}>배속</div>
      <div className="mseg" role="group" aria-label="배속">{DAY_SPEEDS.map((k) => <button key={k} type="button" className={speed === k && !done ? 'on' : ''} aria-pressed={speed === k} disabled={!can} onClick={() => { begin(); setSpeed(k); setRun(true); }} data-speed={k}>{k} 배</button>)}
        <button type="button" className={done ? 'on' : ''} aria-pressed={done} disabled={!can} onClick={() => { begin(); put(end); setRun(false); }} data-speed="end">끝까지</button></div>
      <div className="lab" style={{ margin: '14px 0 2px' }}>지금까지 점검</div>
      <Chk tone={conf.length ? 'bad' : 'ok'} k="overlap" t={`겹침 ${conf.length} 곳`} s={conf.length ? `${['FOLLOW', 'HEAD_ON', 'CROSS'].map((k) => [k, conf.filter((c) => c.kind === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${({ FOLLOW: '따라붙음', HEAD_ON: '마주침', CROSS: '엇갈림' } as Record<string, string>)[k]} ${n}`).join(' · ')}` : '같은 길 같은 시각 2 m 안 0 곳'} />
      <Chk tone={dock.length ? 'wn' : 'ok'} k="dock" t={`충전소 입구 몰림 ${dock.length} 번`} s={dock.length ? '같은 출발 자리 1 분 안 · 1 분씩 엇갈리기' : '1 분 안 같은 입구 0 번'} />
      <Chk tone={lowNow ? 'bad' : 'ok'} k="battery" t={`끝 배터리 ${LOW_BAT} % 아래 ${lowNow}`} s={`걷기 모드 분당 소모로 셈${res.skipped.length ? ` · 못 그린 칸 ${res.skipped.length}` : ''}`} />
      <div className="row" style={{ justifyContent: 'space-between', margin: '12px 0 6px' }}><span className="lab">로봇마다 맡은 양</span><span className="lab num" style={{ color: '#f2b705' }}>{loadRange}</span></div>
      <div className="turn-box u6-loadbox" data-day-loads>
        <div className="u6-loads">{rows.slice(pg * LOAD_PER, pg * LOAD_PER + LOAD_PER).map((id) => { const l = res.loads.find((x) => x.robot === id)!, st = stOf(id);
          return <div key={id} className="row" data-load={id} data-load-state={st}><i className="u6-loaddot" style={{ opacity: STATE_OP[st] }} title={STATE_NAME[st]} /><b translate={nameNo(id)}>{name(id)}</b><span className="u6-loadbar"><i style={{ width: `${(l.hours / max) * 100}%` }} /></span><span className="lab num">{`${l.runs} 회 · ${l.hours} 시간`}</span></div>; })}</div>
        <Pager n={rows.length} per={LOAD_PER} at={pg} go={setPg} label="로봇마다 맡은 양" box /></div>
      <div className="row" style={{ gap: '8px', marginTop: 'auto' }}>
        <button type="button" className="btns" style={{ width: '120px', height: '52px', fontSize: '14.5px' }} disabled={!can || done} onClick={() => { if (!started) { begin(); setRun(true); } else setRun((r) => !r); }} aria-pressed={started && !run} data-day-pause><Ic d={run ? IC.pause : IC.play} />{!started ? '시작' : run ? '일시정지' : '이어 가기'}</button>
        <button type="button" className="btns" style={{ flex: '1', height: '52px', fontSize: '14.5px' }} disabled={!can && !report} onClick={() => { if (!can) { setWin(true); return; } begin(); put(end); setRun(false); }} data-day-result>결과 바로 보기</button></div>
    </div>
    <div className="pane" style={{ left: '24px', top: '848px', right: '24px', bottom: '24px', padding: '16px 22px' }} aria-label="모의 실행 시각" data-day-time>
      <div className="row" style={{ gap: '18px' }}><span className="ttl" style={{ fontSize: '18px' }}>모의 실행 시각</span><b className="num" style={{ fontSize: '24px', color: '#4c9bff' }} data-day-clock>{clock(t)}</b>
        <span className="row lab u6-dtl-key"><span><i className="u6-dbk past" />끝난 칸</span><span><i className="u6-dbk now" />도는 칸</span><span><i className="u6-dbk" />남은 칸</span><span><i className="u6-didle" />빈 시간</span></span>
        <span className="row lab" style={{ marginLeft: 'auto', gap: '6px' }}><Ic d={IC.cube} />물리 점검 MuJoCo · 이 재생 밖 (일정 · 경로 · 걷기 속도로 셈)</span></div>
      <div className="u6-dtl">
        {idle.map(([a, b]) => <i key={a} className="u6-didle" style={{ left: `calc(64px + (100% - 64px) * ${fx(a)})`, width: `calc((100% - 64px) * ${fx(b) - fx(a)})` }} data-day-idle>{fx(b) - fx(a) > 0.05 ? '빈 시간' : ''}</i>)}
        {Array.from({ length: 13 }, (_, i) => <span key={i} className={`u6-dtl-h num${i === 12 ? ' end' : ''}`} style={{ left: `calc(64px + (100% - 64px) * ${i / 12})` }}>{clock(day0 + i * 2 * 3600_000)}</span>)}
        <span className="u6-dtl-mid num" style={{ left: `calc(64px + (100% - 64px) * ${fx(mid.getTime())})` }} data-day-midnight>{`${mid.getMonth() + 1}/${mid.getDate()} 0시`}</span>
        {rows.map((id, k) => <div key={id} className="u6-dtl-row" style={{ top: `calc(22px + (100% - 22px) * ${k / Math.max(1, rows.length)})`, height: `calc((100% - 22px) / ${Math.max(1, rows.length)} - 1px)`, fontSize: `${rowFont}px` }}>
          <b translate={nameNo(id)}>{name(id)}</b>
          {res.runs.filter((r) => r.robot === id).map((r) => { const bad = res.conflicts.some((c) => c.t >= r.start && c.t <= r.end && (c.a === id || c.b === id)), sc = byId.get(r.scenario);
            const ph = r.end <= t ? 'past' : r.start <= t ? 'now' : 'next';
            return <i key={r.slot} className={`u6-dbk ${ph}${bad ? ' bad' : ''}${draft && r.slot === draft.id ? ' draft' : ''}`} style={{ left: `calc(64px + (100% - 64px) * ${fx(r.start)})`, width: `calc((100% - 64px) * ${Math.max(0.004, fx(r.end) - fx(r.start))})` }}
              title={`${sc?.name ?? ''} · ${clock(r.start)}~${clock(r.end)}`} data-dbk={r.slot} data-dbk-phase={ph}>{codeOf(sc?.name ?? '').code ?? ''}</i>; })}</div>)}
        {can && <span className="u6-dtl-now" style={{ left: `calc(64px + (100% - 64px) * ${fx(t)})` }} data-day-now />}
      </div>
      {state === 'empty' && <Why>이 지도 운영일 일정을 넣으면 하루를 돌려 봅니다.</Why>}
      {state === 'load' && <Why>운영일 일정을 불러오는 중…</Why>}
      {state === 'fail' && <Why>운영일 일정을 받지 못해 돌릴 수 없습니다. 위 「다시 시도」 를 누르세요.</Why>}
    </div>
    <button type="button" className="u6-close lab u6-link" onClick={close} data-day-close>‹ 임무 목록</button>
    {report && win && <RehearsalWin report={report} mapName={mapName} saved={saved} draft={report.scope.slot_ids.filter((x) => x === draft?.id).length}
      scen={(id) => byId.get(id)?.name ?? '임무'} robot={name} close={() => setWin(false)} toHistory={() => openInHistory(report.id)}
      assign={{ n: pending.length, stale, again, go: async () => { const l = await confirmDay(pending, keep?.draft?.id ?? draft?.id ?? null); setAssigned((a) => [...a, ...l.filter((x) => x.ok).map((x) => x.id)]); ops.again(); told?.(); return { ok: l.filter((x) => x.ok).length, fail: l.filter((x) => !x.ok).map((x) => x.why ?? '') }; } }} />}
  </>;
}

function Chk({ tone, k, t, s }: { tone: 'ok' | 'wn' | 'bad'; k: string; t: string; s: string }) {
  return <div className="chk u6-chk2" data-day-chk={k}><span className={tone}><Ic d={tone === 'ok' ? IC.check : IC.warn} /></span><div><div>{t}</div><div className="lab" style={{ marginTop: '2px' }}>{s}</div></div></div>;
}

/** 하루 모의 실행 지도 겹: 오늘 임무 길(파란 점선) · 모든 로봇(임무 중 = 또렷 · 대기 = 반 · 끝남 = 옅게) · 가장 최근 겹침 안내.
 *  임무 중 로봇은 이름표 하나씩, 대기 · 끝남은 가까운 로봇끼리 「K-03 외 4」 한 이름표(같은 충전소 자리에 15 대가 겹쳐 글이 뭉개지지 않게) */
function DayLayer({ res, fleet, name, last, clock, route }: { res: DayResult; fleet: ReturnType<typeof fleetAt>; name: (id: string) => string; last: DayResult['conflicts'][number] | null; clock: (ms: number) => string; route: Route }) {
  const rv = useRouteView(route);
  if (!rv.v) return null;
  const seenPath = new Set<string>();
  const paths = res.legs.filter((l) => { const k = l.scenario; if (seenPath.has(k) || l.floor !== rv.floor) return false; seenPath.add(k); return true; });
  const here = fleet.filter((x) => x.floor === rv.floor), r = rv.r;
  // 그리는 차례: 끝남 → 대기 → 임무 중(또렷한 것이 위)
  const order: FleetState[] = ['done', 'wait', 'on'];
  const groups: { xy: [number, number]; st: FleetState; ids: string[] }[] = [];
  for (const st of order) for (const x of here.filter((y) => y.state === st)) { const p = rv.px(x.at);
    const g = st === 'on' ? undefined : groups.find((y) => y.st === st && Math.hypot(y.xy[0] - p[0], y.xy[1] - p[1]) < r * 3);
    if (g) g.ids.push(x.robot); else groups.push({ xy: p, st, ids: [x.robot] }); }
  const fs = r * 1.0, h = r * 1.9, put: Box[] = [];
  const placed = [...groups].reverse().map((g) => { const nm = g.ids.map(name).sort(), t = nm.length > 1 ? `${nm[0]} 외 ${nm.length - 1}` : nm[0], w = textPx(t) * fs / 13 + r * 1.6, [gx, gy] = g.xy;
    const spots: [number, number][] = [[gx - w / 2, gy - r * 3.6], [gx - w / 2, gy + r * 1.6], [gx + r * 1.4, gy - h / 2], [gx - r * 1.4 - w, gy - h / 2], [gx - w / 2, gy - r * 5.8], [gx - w / 2, gy + r * 3.8],
      [gx + r * 1.4, gy + r * 1.6], [gx - r * 1.4 - w, gy + r * 1.6], [gx + r * 1.4, gy - r * 3.6], [gx - r * 1.4 - w, gy - r * 3.6], [gx - w / 2, gy + r * 6]];
    const [x, y] = spots.find(([x, y]) => !put.some((o) => meet({ x, y, w, h }, o))) ?? spots[0]; put.push({ x, y, w, h });
    return { g, t, w, x, y }; }).reverse();
  return <g data-day-layer>
    {/* 3D 겹이면 카메라 뒤 · 칸 밖에서 자른 토막(rv.runs · screenline): 점마다 px 로 이으면 줌 · 돌리기 때 대각선으로 튐(팀장 12/05 19:46) */}
    {paths.map((l) => <g key={l.scenario} data-day-path>{rv.runs(l.pts).map((r, k) => <polyline key={k} points={runPts(r)} style={{ fill: 'none', stroke: '#4c9bff', strokeWidth: 2.5, strokeDasharray: '7 6', opacity: 0.85 }} vectorEffect="non-scaling-stroke" />)}</g>)}
    {placed.map(({ g, t, w, x, y }) => { const [a, b] = g.xy;
      return <g key={g.ids.join()} data-day-robot={g.ids[0]} data-day-robots={g.ids.join(' ')} data-day-state={g.st} style={{ opacity: STATE_OP[g.st] }}>
        {g.st === 'on' && <circle cx={a} cy={b} r={r * 1.5} style={{ fill: 'rgba(76,155,255,.25)' }} />}
        <circle cx={a} cy={b} r={r * 0.75} style={{ fill: '#1d3b7a', stroke: '#4c9bff', strokeWidth: 2.5 }} vectorEffect="non-scaling-stroke" />
        <rect x={x} y={y} width={w} height={h} rx={r * 0.5} style={{ fill: 'rgba(14,18,24,.82)', stroke: 'rgba(159,182,255,.6)' }} />
        <text x={x + w / 2} y={y + r * 1.32} fontSize={fs} fontWeight={700} textAnchor="middle" style={{ fill: '#fff' }}>{t}</text></g>; })}
    {last && (() => { const [a, b] = rv.px(last.at);
      return <foreignObject x={a - 110} y={b + r * 1.5} width={220} height={64} data-day-conflict><div className="u6-callout"><b><Ic d={IC.warn} s={13} />{` 겹침 · ${name(last.a)} 과 ${name(last.b)}`}</b><span>{clock(last.t)} · {({ FOLLOW: '따라붙음', HEAD_ON: '마주침', CROSS: '엇갈림' } as Record<string, string>)[last.kind]} · 간격 {last.gap_m} m</span></div></foreignObject>; })()}
  </g>;
}
type Box = { x: number; y: number; w: number; h: number };
/** 지금 그린 지점 이름표 상자(RouteStage 가 넣음 · 같은 화면 px). 로봇 이름표는 이 자리를 비켜 놓음 */
export const ChipBoxes = createContext<Box[]>([]);
const meet = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** 로봇 이름표 묶음 글: 하나면 이름 · 여럿이면 관제 지도 보기와 같은 「K-16 외 1」(임무 중이 앞, 그다음 이름 차례) */
export const tagText = (g: { names: string[]; on: string[] }) => { const l = [...g.on.sort(), ...g.names.filter((n) => !g.on.includes(n)).sort()];
  return l.length > 1 ? `${l[0]} 외 ${l.length - 1}` : l[0] ?? ''; };

/** 로봇 점 자리(RobotTags 와 같은 r · 같은 층 · 지금 위치): 지점 이름표가 이 위에 놓이지 않게(RouteStage keep) */
export const dotBoxes = (robots: Robot[], rv: Route): Box[] => robots.flatMap((x) => { const l = x.location;
  if (!l || l.floor_id !== rv.floor || l.x == null || l.y == null) return []; const [a, b] = rv.px({ x: l.x, y: l.y }), d = rv.r * 1.1;
  return [{ x: a - d, y: b - d, w: d * 2, h: d * 2 }]; });

/** 시안 s1 지도 위 로봇 이름표: 같은 층 로봇의 지금 자리(실시간 state.location) · 가까운 로봇은 한 이름표 「K-16 외 1」.
 *  지점 이름표 · 앞에 놓은 로봇 이름표와 겹치면 위 → 점 아래 → 오른쪽 → 왼쪽 → 더 위 · 더 아래로 비킴(통합 1204b 임무 탭 반려) */
export function RobotTags({ robots, route }: { robots: Robot[]; route: Route }) {
  const rv = useRouteView(route), chips = useContext(ChipBoxes);
  const at = robots.map((r) => ({ r, l: r.location })).filter((x): x is { r: Robot; l: NonNullable<Robot['location']> } => !!x.l && x.l.floor_id === rv.floor && x.l.x != null && x.l.y != null);
  if (!rv.v || !at.length) return null;
  const groups: { xy: [number, number]; names: string[]; on: string[] }[] = [];
  for (const { r, l } of at) { const p = rv.px({ x: l.x!, y: l.y! }), g = groups.find((y) => Math.hypot(y.xy[0] - p[0], y.xy[1] - p[1]) < rv.r * 3);
    const run = r.status === 'RUNNING';
    if (g) { g.names.push(r.name); if (run) g.on.push(r.name); } else groups.push({ xy: p, names: [r.name], on: run ? [r.name] : [] }); }
  const r = rv.r, fs = r * 0.95, h = r * 2, put: Box[] = [...chips];
  return <g data-robot-tags style={{ pointerEvents: 'none' }}>{groups.map((g) => { const t = tagText(g), w = textPx(t) * fs / 13 + r * 2.4, [gx, gy] = g.xy;
    const spots: [number, number][] = [[gx - w / 2, gy - r * 3.6], [gx - w / 2, gy + r * 1.6], [gx + r * 1.4, gy - h / 2], [gx - r * 1.4 - w, gy - h / 2], [gx - w / 2, gy - r * 5.8], [gx - w / 2, gy + r * 3.8]];
    const [x, y] = spots.find(([x, y]) => !put.some((o) => meet({ x, y, w, h }, o))) ?? spots[0];
    put.push({ x, y, w, h });
    return <g key={g.names.join()} data-robot-tag={t} data-robot-tag-all={g.names.slice().sort().join(' · ')} data-robot-tag-moved={x !== spots[0][0] || y !== spots[0][1] || undefined}>
      <circle cx={gx} cy={gy} r={r * 0.9} style={{ fill: '#fff', stroke: '#1f2421', strokeWidth: 2.5 }} vectorEffect="non-scaling-stroke" />
      <rect x={x} y={y} width={w} height={h} rx={h * 0.3} style={{ fill: 'rgba(14,18,24,.82)', stroke: 'rgba(255,255,255,.35)' }} />
      <circle cx={x + r * 0.9} cy={y + h / 2} r={r * 0.28} style={{ fill: g.on.length ? '#00c389' : '#9aa19d' }} />
      <text x={x + r * 1.5} y={y + h / 2 + fs * 0.36} fontSize={fs} fontWeight={700} style={{ fill: '#fff' }}>{t}</text></g>; })}</g>;
}

/** 시안 s3 지도 아래 따라가기 칩: 「3/6 공정 F 서쪽 · 가스 측정 1 분 ●●▬●●● 끌면 멈춤」 · 누르면 그 지점으로 */
export function FollowChip({ ws, jobs, i, go, stopped }: { /** 따라가는 지점(할 일 지점) */ ws: Scenario['waypoints']; jobs: Record<string, Mission>; i: number; go: (i: number) => void; stopped: boolean }) {
  const w = ws[i], job = w ? jobs[w.mission_id] : undefined, n = ws.length;
  if (!w) return null;
  return <div className="g dk u6-follow" data-follow={i + 1}><Ic d={IC.pin} s={16} /><b className="num">{i + 1}/{n}</b><span translate="no">{plainName(w.name) || `지점 ${i + 1}`}{job ? ` · ${jobTitle(job)}` : ''}</span>
    <span className="u6-dots" role="group" aria-label="지점 차례">{ws.slice(0, 12).map((_, k) => <button key={k} type="button" className={k === i ? 'on' : ''} aria-label={`지점 ${k + 1}`} aria-pressed={k === i} onClick={() => go(k)} />)}</span>
    <span className="lab">{stopped ? '멈춤 · 점을 누르면 그 지점' : '끌면 멈춤'}</span></div>;
}

/** 오늘 일정 한 로봇 줄의 빈 시간(누른 시각을 품은 칸 사이) */
export function gapAt(slots: ScheduleSlot[], robot: string, atMin: number): [number, number] {
  const mine = slots.filter((s) => s.robot_id === robot).map((s) => [hourOf(s.start) * 60, hourOf(s.end) * 60] as const).sort((a, b) => a[0] - b[0]);
  let a = 0, b = 24 * 60;
  for (const [s, e] of mine) { if (e <= atMin) a = Math.max(a, e); else if (s >= atMin) { b = Math.min(b, s); break; } else return [atMin, atMin]; }
  return [Math.ceil(a / 10) * 10, Math.floor(b / 10) * 10];
}
export const minText = T, minOf = M;

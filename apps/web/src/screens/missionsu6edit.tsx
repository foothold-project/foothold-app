/** 시안 u6_3 목록 · u6_4 노드 · u6_5 지도 편집 칸(만들기 가운데 · 왼쪽). 마크업은 시안 body 그대로, 상태 · 저장 · 저장 확인 · 충돌은 지도 탭 편집 칸과 같은 훅(missions.tsx usePlanEdit).
 *  지점 = 지도 좌표(m) + 할 일(임무 GET /missions). 지도 누름 · 우클릭 = 그 자리에 할 일 고르는 둥근 차림(u6_5). 경로 검사 = POST /scenarios/preview(저장 전 · 초안 내용).
 *  단계별 이동 시간은 서버에서 받는 값이 없어 비워 둔다. */
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import type { Mission, Scenario, ScenarioWaypoint, ScenarioWrite } from '../../../contracts/ts';
import type { Robot } from '../fake';
import { ACT, FINISH } from './missions';
import { hm, useRoute, type Plan, type Route } from './missiontab';
import { IC, Ic, Pager, RobotPill, RouteStage, Why } from './missionsu6';
import { floorName, type Place } from './maps';
import type { Rehearse as AtMap } from './keep';
import { Pick as FieldPick } from './u4/pick';
import { TOAST_MS, useToast } from '../proto/toasts';

export type Look = 'list' | 'node' | 'map';
type Edit = { body: ScenarioWrite; put: (b: ScenarioWrite) => void; ro: boolean; jobs: Record<string, Mission> };

/** 초안을 경로 지도(useRoute)에 넣을 모양으로. 층 = 첫 지점의 층, 지점이 없으면 새 임무에서 고른 층 */
export function useDraftRoute(body: ScenarioWrite | null, id: string, floor: string, places: Place[], cancel?: AbortSignal, at?: AtMap | null) {
  const fl = body?.waypoints[0]?.floor_id ?? floor, place = places.find((p) => p.floor.id === fl);
  const raw = body ? JSON.stringify([body.waypoints, body.finish]) : '', [key, setKey] = useState(raw);
  useEffect(() => { const t = setTimeout(() => setKey(raw), 400); return () => clearTimeout(t); }, [raw]);   // 미리 확인은 손을 멈춘 뒤 한 번
  const x = useMemo(() => (body ? { id: id || 'new', version: 0, name: body.name, waypoints: body.waypoints, finish: body.finish ?? { mode: 'STAY', target: null }, notes: body.notes ?? '',
    floor_ids: [fl], map_version_ids: place?.floor.approved_version_id ? [place.floor.approved_version_id] : [] } as unknown as Scenario : undefined), [body, id, fl, place?.floor.approved_version_id]);
  const route = useRoute(x, places, cancel, `draft:${key}`, at);
  return { x, route, checking: raw !== key };
}

export const WAYPOINTS_REQUIRED = '지도를 눌러 지점을 하나 이상 찍으세요.';

/** 저장을 막는 까닭(지점 없음 · 미리 확인 전 · 못 감 · 확인 실패 · 접근 금지 구역) */
export function blockOf(body: ScenarioWrite | null, route: Route, checking: boolean) {
  if (!body) return null;
  if (!body.waypoints.length) return WAYPOINTS_REQUIRED;
  if (checking || !route.pr) return '경로를 확인하는 중입니다.';
  if (route.pr.err) return `경로를 확인하지 못했습니다. ${route.pr.err}`;
  if (route.pr.r && !route.pr.r.reachable) return '갈 수 없는 지점이 있습니다. 표시한 지점을 옮기세요.';
  if (route.hits > 0) return `접근 금지 구역을 지납니다(${route.hits} 곳). 지점을 옮기세요.`;
  return null;
}

const place = (w: ScenarioWaypoint, route: Route) => w.name || (w.waypoint_ref && route.v?.features.waypoints.find((p) => p.id === w.waypoint_ref)?.name) || `(${w.x.toFixed(1)}, ${w.y.toFixed(1)}) m`;
const jobName = (e: Edit, w: ScenarioWaypoint) => e.jobs[w.mission_id]?.name ?? '할 일';
/** 할 일 그림(시안 노드 고르기 그림): 임무 첫 단계로 고른다. 단계 없음 = 이동 */
const JOB_IC = {
  PHOTO: <><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" /><rect x="2" y="6" width="14" height="12" rx="2" /></>,
  WAIT: <><path d="M5 22h14" /><path d="M5 2h14" /><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" /><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" /></>,
  SENSOR_LOG: <><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></>,
  OPERATOR_CONFIRM: <><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" /></>,
} as const;
const jobIc = (m?: Mission) => {
  const action = m?.steps[0]?.action;
  return action ? JOB_IC[action] ?? kindIc(kindForAction(action)) : IC.arrow;
};
/** 시안 끝 줄 이름: 돌아오기 = 「돌아옴」 */
const endName = (m?: string | null) => (m === 'RETURN_TO_START' ? '돌아옴' : FINISH[(m ?? 'STAY') as keyof typeof FINISH]);
const leave = (m?: Mission) => (m ? (m.steps.length ? m.steps.map((s) => ACT[s.action] ?? kindLabel(kindForAction(s.action))).join(' · ') : '머무르기만') : '임무 정보를 받지 못함');
const badge = (n: number, dashed = false) => <b style={{ width: '22px', height: '22px', borderRadius: '50%', ...(dashed ? { border: '2px dashed #00c389', color: '#fff' } : { background: '#00c389', color: '#06231a' }),
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '11.5px' }}>{n}</b>;
const move = (e: Edit, from: number, to: number) => { if (e.ro || from === to || to < 0 || to >= e.body.waypoints.length) return; const l = [...e.body.waypoints], [w] = l.splice(from, 1); l.splice(to, 0, w); e.put({ ...e.body, waypoints: l }); };
/** k 자리에 지점 하나 끼우기(k = 길이면 끝) */
export const insert = (e: Edit, k: number, w: ScenarioWaypoint) => { if (e.ro) return; const l = [...e.body.waypoints]; l.splice(Math.max(0, Math.min(k, l.length)), 0, w); e.put({ ...e.body, waypoints: l }); };
const drop1 = (e: Edit, i: number) => { if (!e.ro) e.put({ ...e.body, waypoints: e.body.waypoints.filter((_, k) => k !== i) }); };
/** 끄는 것(지점 i 또는 후보). jsdom · 일부 브라우저는 dataTransfer 를 못 읽어 화면이 기억한다 */
let dragging: { i: number } | { c: Cand } | null = null;
const drag = (e: Edit, i: number) => ({ draggable: !e.ro, onDragStart: (ev: DragEvent) => { dragging = { i }; ev.dataTransfer?.setData('text/plain', String(i)); }, onDragEnd: () => { dragging = null; },
  onDragOver: (ev: DragEvent) => ev.preventDefault(), onDrop: (ev: DragEvent) => { ev.preventDefault(); const d = dragging; dragging = null; if (d && 'i' in d) move(e, d.i, i); } });
/** 사이 자리(k = 끼울 자리): 후보를 놓으면 끼우고, 지점을 놓으면 그 자리로 옮긴다 */
const gapDrop = (e: Edit, k: number, put: (c: Cand, k: number) => void) => ({ onDragOver: (ev: DragEvent) => ev.preventDefault(),
  onDrop: (ev: DragEvent) => { ev.preventDefault(); const d = dragging; dragging = null; if (!d) return; if ('c' in d) put(d.c, k); else move(e, d.i, k > d.i ? k - 1 : k); } });

/** 할 일 후보(W131): 이 지도(층)에 저장된 임무들의 지점 = 그 지도의 점검 자리 + 할 일. 할 일(GET /missions)은 조직 전체라 지도와 이어 주는 값이 서버에 없어(app-lx 요청)
 *  같은 층 임무 지점에서 모은다. 같은 할 일 · 같은 자리는 하나 */
export type Cand = { key: string; m: Mission; x: number; y: number; name: string | null; at: string; wait_s?: number | null };
export function candsOf(scens: Scenario[] | null | undefined, floor: string, jobs: Record<string, Mission>, route: Route): Cand[] {
  const out = new Map<string, Cand>();
  for (const s of scens ?? []) {
    if (s.archived_at || !s.floor_ids.includes(floor)) continue;
    for (const w of s.waypoints) {
      const m = jobs[w.mission_id];
      if (w.floor_id !== floor || !m || m.archived_at) continue;
      const key = `${m.id}@${w.x.toFixed(1)},${w.y.toFixed(1)}`;
      if (!out.has(key)) out.set(key, { key, m, x: w.x, y: w.y, name: w.name ?? null, at: place(w, route), wait_s: w.wait_s });
    }
  }
  return [...out.values()];
}
/** 후보 → 새 지점(그 층 승인 판 · 그 임무 최신 판) */
export const candPoint = (route: Route, c: Cand): ScenarioWaypoint | null =>
  route.v ? { floor_id: route.floor, map_version_id: route.v.id, x: c.x, y: c.y, mission_id: c.m.id, mission_version: c.m.version, name: c.name, wait_s: c.wait_s } : null;
const startCandDrag = (ev: DragEvent, c: Cand) => { dragging = { c }; ev.dataTransfer?.setData('text/plain', c.key); };
const endCandDrag = () => { dragging = null; };
/** 후보 단추(노드 고르기 · 목록 새 할 일 같은 모양): 누름 = 고름(on) · 끌기 = 사이 자리에 놓기 */
function CandButton({ c, on, ro, pick }: { c: Cand; on: boolean; ro: boolean; pick: (c: Cand) => void }) {
  return <button type="button" className="row" disabled={ro} data-cand={c.key} data-node-job={c.m.id} aria-pressed={on} draggable={!ro} title={`${c.m.name} · ${c.at}`}
    onDragStart={(ev) => startCandDrag(ev, c)} onDragEnd={endCandDrag} onClick={() => pick(c)}
    style={{ width: '100%', minHeight: '46px', gap: '10px', padding: '6px 12px', borderRadius: '12px', marginBottom: '6px', fontSize: '14px', fontWeight: '700', cursor: ro ? undefined : 'grab',
      ...(on ? { border: '1px solid rgba(0,195,137,.7)', background: 'rgba(0,195,137,.12)' } : { border: '1px solid var(--line)', background: 'rgba(255,255,255,.03)' }) }}>
    {/* 긴 이름은 두 줄까지 감고(그 뒤는 …) 온 이름은 title */}
    <span className="mu2" style={{ flex: 'none' }}><Ic d={jobIc(c.m)} /></span>
    <span style={{ minWidth: 0, textAlign: 'left', lineHeight: '1.3' }}><span style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', overflowWrap: 'anywhere' }} title={c.m.name} data-node-job-name data-cand-name>{c.m.name}</span>
      <span className="u6-at" style={{ display: 'block', fontSize: '12px', fontWeight: '600', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.at}</span></span></button>;
}
export function CandList({ cands, on, ro, pick, per }: { cands: Cand[]; on: string | null; ro: boolean; pick: (c: Cand) => void; per: number }) {
  const [page, setPage] = useState(0), at = Math.min(page, Math.max(0, Math.ceil(cands.length / per) - 1));
  if (!cands.length) return <Why data-cand-none>이 지도에 정해 둔 점검 자리가 없습니다. 지도를 눌러 자리를 찍으세요.</Why>;
  return <div data-cands>{cands.slice(at * per, at * per + per).map((c) => <CandButton key={c.key} c={c} on={on === c.key} ro={ro} pick={pick} />)}
    <Pager n={cands.length} per={per} at={at} go={setPage} label="후보" /></div>;
}

/** 할 일 종류 대응표 (한 곳): 지점 → mission_id → Mission.steps[0].action, 지점 wait_s.
 *  이동 = 단계 없음 · 대기 = WAIT 또는 지점 wait_s · 기록 = SENSOR_LOG(params.device). 온도 · 게이지 · 가스는 현재 계약에서 새로 넣을 수 없는 종류 */
export const KINDS = [
  { k: 'MOVE', label: '여기로 가기' },
  { k: 'GAUGE_READ', label: '게이지 읽기', soon: true },
  { k: 'TEMP_READ', label: '온도 측정', soon: true },
  { k: 'GAS_READ', label: '가스 점검', soon: true },
  { k: 'PHOTO', label: '사진' },
  { k: 'WAIT', label: '기다리기' },
  { k: 'OPERATOR_CONFIRM', label: '사람 확인' },
  { k: 'SENSOR_LOG', label: '기록' },
] as const;
export type Kind = (typeof KINDS)[number]['k'] | 'UNKNOWN';
const SOON = '이 할 일은 아직 넣을 수 없습니다.';
export const UNKNOWN_KIND = '알 수 없는 일';
/** 종류 그림 (IC 는 missionsu6 과 서로 부르는 모듈이라 쓸 때 읽는다) */
const kindIc = (k: Kind): ReactNode => ({
  MOVE: IC.arrow, PHOTO: JOB_IC.PHOTO, WAIT: JOB_IC.WAIT, OPERATOR_CONFIRM: JOB_IC.OPERATOR_CONFIRM, SENSOR_LOG: IC.doc, GAUGE_READ: JOB_IC.SENSOR_LOG,
  TEMP_READ: <path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z" />,
  GAS_READ: <><path d="M12.8 19.6A2 2 0 1 0 14 16H2" /><path d="M17.5 8a2.5 2.5 0 1 1 2 4H2" /><path d="M9.8 4.4A2 2 0 1 1 11 8H2" /></>,
  UNKNOWN: IC.warn,
} as Record<Kind, ReactNode>)[k];
const kindForAction = (action: string): Kind => KINDS.find((x) => x.k === action)?.k ?? 'UNKNOWN';
/** 둥근 차림에서 고를 수 있는 임무 종류. 추가를 막은 종류는 이 대응에서도 뺀다. */
export const missionKind = (m?: Mission | null): Kind => {
  if (!m) return 'UNKNOWN';
  const action = m.steps[0]?.action;
  return action ? KINDS.find((x) => !('soon' in x) && x.k === action)?.k ?? 'UNKNOWN' : 'MOVE';
};
/** 지점 하나의 종류: 임무 첫 단계가 먼저, 단계가 없고 wait_s 가 있으면 대기 */
export const kindOf = (w: Pick<ScenarioWaypoint, 'mission_id' | 'wait_s'>, jobs: Record<string, Mission>): Kind => {
  const k = missionKind(jobs[w.mission_id]);
  return k === 'MOVE' && w.wait_s ? 'WAIT' : k;
};
export const kindLabel = (k: Kind) => (k === 'UNKNOWN' ? UNKNOWN_KIND : KINDS.find((x) => x.k === k)!.label);

const NODE_KINDS = ['MOVE', 'WAIT', 'GAUGE_READ', 'PHOTO', 'OPERATOR_CONFIRM'] as const satisfies readonly Kind[];
const candidateKind = (c: Cand): Kind => {
  const action = c.m.steps[0]?.action;
  return action ? kindForAction(action) : c.wait_s ? 'WAIT' : 'MOVE';
};
const dwellTime = (w: ScenarioWaypoint, m?: Mission) => {
  const seconds = w.wait_s ?? m?.steps.find((s) => s.action === 'WAIT')?.params?.seconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds % 60 === 0 ? <>{seconds / 60} 분</> : <>{seconds} 초</>;
};

/** 둥근 할 일 차림(시안 u6_5): 누른 자리(빈 곳이면 새 지점 · 지점이면 그 지점) 가운데 · 둘레에 종류 여덟.
 *  종류를 고르면 그 종류의 임무(이름 순 첫째)로. 못 고르는 종류를 누르면 섬에서 까닭을 말한다. */
export function Radial({ at, jobs, cur, pick, close }: { at: [number, number]; jobs: Mission[]; cur?: Kind; pick: (m: Mission) => void; close: () => void }) {
  const R = 132, C = 180, W = 92, H = 80;
  const [note, setNote] = useState<{ text: string } | null>(null);
  useEffect(() => { if (note) { const t = setTimeout(() => setNote(null), TOAST_MS); return () => clearTimeout(t); } }, [note]);
  useToast('mission-action-unavailable', note ? <span data-tone="info">{note.text}</span> : null);
  // ESC 는 초점이 어디든 닫음(W130 · 3D 칸에 초점이 있어도)
  useEffect(() => { const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape') close(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [close]);
  const of = (k: Kind) => jobs.filter((m) => missionKind(m) === k).sort((a, b) => a.name.localeCompare(b.name, 'ko'))[0];
  return <div style={{ position: 'absolute', left: `${at[0] - C}px`, top: `${at[1] - C}px`, width: `${C * 2}px`, height: `${C * 2}px`, zIndex: 5 }} data-radial role="menu" aria-label={cur ? '이 지점의 할 일' : '이 자리에 할 일'}>
    <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', background: 'radial-gradient(circle,rgba(12,15,20,.55),rgba(12,15,20,.25) 60%,rgba(12,15,20,0) 72%)' }} onClick={close} />
    <div style={{ position: 'absolute', left: `${C - 9}px`, top: `${C - 9}px`, width: '18px', height: '18px', borderRadius: '50%', background: '#fff', border: '3px solid #00c389', boxShadow: '0 0 0 6px rgba(0,195,137,.3)' }} />
    {cur === 'UNKNOWN' && <span className="g dk pill" style={{ left: `${C - 60}px`, top: `${C + 18}px`, height: '26px', fontSize: '12px' }} data-radial-cur>{UNKNOWN_KIND}</span>}
    {KINDS.map((x, n) => {
      const t = (n / KINDS.length) * 2 * Math.PI, m = 'soon' in x ? undefined : of(x.k), on = cur === x.k;
      const why = 'soon' in x ? SOON : !m ? '이 종류의 임무가 아직 없습니다' : undefined;
      return <button key={x.k} type="button" role="menuitem" className={`g u6-radial-k${on ? ' wsel' : ''}`} data-radial-kind={x.k} data-soon={'soon' in x || undefined} aria-disabled={why ? 'true' : undefined} aria-pressed={cur ? on : undefined} title={why ?? m!.name}
        onClick={() => { if (m) pick(m); else if (why) setNote({ text: why }); }}
        style={{ left: `${Math.round(C + R * Math.sin(t) - W / 2)}px`, top: `${Math.round(C - R * Math.cos(t) - H / 2)}px`, width: `${W}px`, height: `${H}px`, borderRadius: '18px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '5px', fontSize: '12.5px', fontWeight: '800', textAlign: 'center', padding: '0 6px',
          ...(on && { background: 'linear-gradient(180deg,#00c389,#00c389)', color: '#fff', borderColor: 'rgba(0,195,137,.9)', boxShadow: '0 10px 24px rgba(0,195,137,.4)' }) }}>
        <Ic d={kindIc(x.k)} /><span>{x.label}</span></button>;
    })}
  </div>;
}

/** 새 지점(그 층 승인 판 · 고른 임무 최신 판) */
const point = (route: Route, [x, y]: [number, number], m: Mission): ScenarioWaypoint | null =>
  route.v ? { floor_id: route.floor, map_version_id: route.v.id, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, mission_id: m.id, mission_version: m.version, name: null } : null;

/** 지도 칸 공통: 누름 · 우클릭 → 둥근 차림(고르는 임무가 정해져 있으면 바로 그 자리) · 지점 누름 → 고름 */
export function EditMap({ e, x, route, sel, setSel, pending, setPending, robot, children, at: ins, top }: { e: Edit; x?: Scenario; route: Route; sel: number | null; setSel: (i: number | null) => void;
  pending: Mission | null; setPending: (m: Mission | null) => void; robot?: Robot; children?: ReactNode;
  /** 새 지점을 끼울 자리(목록 «이 뒤에 넣기») · 없으면 끝 */ at?: number | null; /** 목록에서 지점 추가 시 위에서 본 2D */ top?: boolean }) {
  const [menu, setMenu] = useState<{ m: [number, number]; at: [number, number]; i?: number } | null>(null);
  const add = (m: Mission, at: [number, number]) => { const w = point(route, at, m); if (!w || e.ro) return; const k = ins ?? e.body.waypoints.length; insert(e, k, w); setSel(k); setPending(null); setMenu(null); };
  // 지점의 종류 바꾸기 = 그 종류 임무로 바꿈(자리 · 머무는 시간은 그대로)
  const swap = (i: number, m: Mission) => { if (e.ro) return; e.put({ ...e.body, waypoints: e.body.waypoints.map((y, k) => (k === i ? { ...y, mission_id: m.id, mission_version: m.version } : y)) }); setMenu(null); };
  return <>
    <div className="stage" style={{ inset: 0 }}>
      <RouteStage x={x} route={route} sel={sel} top={top} viewControls={top === false} pickAt={(i, at) => { setSel(i); setMenu(e.ro ? null : { m: [0, 0], at, i }); }}
        pick={e.ro ? undefined : (m, at, ctx, s) => {
          // 3D(W130): 우클릭만 차림을 띄움 · 좌클릭 = 닫기(고르는 임무가 정해져 있으면 그 자리에 바로). 2D 는 누름 · 우클릭 그대로
          const ok = Number.isFinite(m[0]) && Number.isFinite(m[1]);
          if (pending) { if (ok) add(pending, m); } else if (ok && (ctx || !s?.d3)) setMenu({ m, at }); else setMenu(null);
        }}>{robot && <RobotPill robot={robot} route={route} label={`${robot.name} ${robot.sim ? '시뮬' : '실제'} · 지금 자리`} />}</RouteStage></div>
    {menu && <Radial at={menu.at} jobs={Object.values(e.jobs).filter((j) => !j.archived_at)} cur={menu.i != null && e.body.waypoints[menu.i] ? kindOf(e.body.waypoints[menu.i], e.jobs) : undefined}
      pick={(m) => (menu.i != null ? swap(menu.i, m) : add(m, menu.m))} close={() => setMenu(null)} />}
    {children}
  </>;
}

/** u6_3 왼쪽 «할 일 순서»: 지점마다 이동 · 할 일 두 줄 + 끝 동작 · 끌어서 순서 · 고른 줄 자세히 */
export function ListPane({ e, route, sel, setSel, adding, setAdding, at: ins, cands, putCand }: { e: Edit; route: Route; sel: number | 'end' | null; setSel: (i: number | 'end' | null) => void; adding: boolean;
  /** 새 할 일 고르기 켜고 끄기(k = 끼울 자리 · 없으면 끝) */ setAdding: (b: boolean, k?: number) => void; at: number | null;
  /** 이 지도 할 일 후보(W131) · 고르면 끼울 자리(at 또는 끝)에 */ cands: Cand[]; putCand: (c: Cand, k: number) => void }) {
  const needsPoint = !e.ro && !e.body.waypoints.length;
  const rows: ({ k: 'move' | 'task'; i: number } | { k: 'end' })[] = [...e.body.waypoints.flatMap((_, i) => [{ k: 'move' as const, i }, { k: 'task' as const, i }]), { k: 'end' as const }];
  // 지점의 이동과 할 일은 같은 쪽에 두고 마지막 쪽은 끝 동작까지 보인다.
  const PER = 6, routeRows = rows.length - 1, [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(routeRows / PER)), at = Math.min(page, pages - 1);
  const shown = rows.slice(at * PER, at === pages - 1 ? undefined : (at + 1) * PER);
  const fin = e.body.finish ?? { mode: 'STAY' as const, target: null };
  const row = (r: (typeof rows)[number], n: number) => {
    const on = r.k === 'end' ? sel === 'end' : r.k === 'task' && sel === r.i, w = r.k === 'end' ? null : e.body.waypoints[r.i];
    const ic = r.k === 'move' ? IC.arrow : r.k === 'end' ? IC.flag : jobIc(e.jobs[e.body.waypoints[r.i].mission_id]), color = r.k === 'task' ? '#00c389' : '#9aa19d';
    return <div key={n} role="button" tabIndex={0} className="row" data-row={r.k} data-row-i={r.k === 'end' ? undefined : r.i} aria-pressed={on} {...(r.k === 'task' ? drag(e, r.i) : {})}
      onClick={() => setSel(r.k === 'end' ? 'end' : r.i)} onKeyDown={(ev) => { if (ev.key === 'Enter') setSel(r.k === 'end' ? 'end' : r.i);
        // 키보드 순서: Alt + 위 · 아래 (고른 줄도 따라감)
        if (r.k !== 'end' && ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) { ev.preventDefault(); const to = r.i + (ev.key === 'ArrowUp' ? -1 : 1); if (to >= 0 && to < e.body.waypoints.length) { move(e, r.i, to); setSel(to); } } }}
      style={{ height: '62px', gap: '12px', padding: '0 14px', borderRadius: '14px', cursor: 'pointer', ...(on ? { background: 'rgba(0,195,137,.08)', border: '1px solid rgba(0,195,137,.5)' } : { border: '1px solid var(--line)', background: 'rgba(255,255,255,.03)' }) }}>
      <span className="mu2"><Ic d={IC.grip} /></span><span style={{ color }}><Ic d={ic} /></span>
      <div style={{ flex: '1', minWidth: 0 }}><div style={{ fontSize: '15px', fontWeight: '700', gap: '5px' }} className="row">{r.k === 'move' ? '이동' : r.k === 'end' ? endName(fin.mode) : <span className="u6-list-name" title={jobName(e, w!)} translate={e.jobs[w!.mission_id] ? 'no' : undefined} data-row-name>{jobName(e, w!)}</span>}{r.k === 'task' && badge(r.i + 1)}</div>
        <div className="lab" style={{ marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.k === 'end' ? (fin.mode === 'RETURN_TO_START' && e.body.waypoints[0] ? place(e.body.waypoints[0], route) : '') : place(w!, route)}</div></div>
      <span className="num" style={{ fontSize: '14px', fontWeight: '700', whiteSpace: 'nowrap' }} data-leg-min>{r.k === 'task' && dwellTime(w!, e.jobs[w!.mission_id])}</span>
    </div>;
  };
  const w = typeof sel === 'number' ? e.body.waypoints[sel] : undefined, job = w ? e.jobs[w.mission_id] : undefined;
  const set = (p: Partial<ScenarioWaypoint>) => typeof sel === 'number' && e.put({ ...e.body, waypoints: e.body.waypoints.map((y, k) => (k === sel ? { ...y, ...p } : y)) });
  return <div className="pane u6-plan-pane u6-list-pane" style={{ left: '24px', top: '156px', width: '500px', bottom: '24px', padding: '22px' }} aria-label="할 일 순서">
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: '14px' }}><span className="ttl">할 일 순서</span>
      <span className="row" style={{ gap: '10px' }}><span className="lab" title="줄을 끌거나 Alt + 위 · 아래">끌어서 순서 바꾸기</span><Pager n={routeRows} per={PER} at={at} go={setPage} label="할 일" /></span></div>
    <div className="u6-list-content">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>{shown.map((r, k) => row(r, at * PER + k))}</div>
      <button type="button" className="btns" style={{ marginTop: '12px', height: '52px', fontSize: '14.5px', borderStyle: 'dashed', width: '100%', borderColor: needsPoint ? 'var(--bad)' : undefined }} disabled={e.ro} aria-pressed={adding}
        aria-describedby={needsPoint ? 'plan-waypoints-required' : undefined} onClick={() => setAdding(!adding)} data-add-step>
        <Ic d={IC.plus} />{adding ? (ins != null ? `${ins}번 뒤에 넣을 할 일 고르기 · 다시 누르면 그만` : '할 일 고르기 · 다시 누르면 그만') : '할 일 추가'}</button>
      {needsPoint && <p className="lab u6-why bad" id="plan-waypoints-required" role="alert" data-waypoints-required>{WAYPOINTS_REQUIRED}</p>}
      {adding && <div style={{ marginTop: '14px', maxHeight: '240px', overflow: 'auto' }} data-add-cands>
        <div className="lab" style={{ marginBottom: '8px' }}>이 지도 점검 자리 · 또는 오른쪽 지도를 누르세요</div>
        <CandList cands={cands} on={null} ro={e.ro} per={4} pick={(c) => putCand(c, ins ?? e.body.waypoints.length)} /></div>}
      {!adding && w && <div style={{ marginTop: '22px', padding: '18px', borderRadius: '16px', background: 'rgba(255,255,255,.04)', border: '1px solid var(--line)' }} data-step-detail={sel}>
        <div className="row" style={{ gap: '10px' }}><span style={{ color: '#00c389' }}><Ic d={jobIc(job)} /></span><b className="u6-list-name" title={`${jobName(e, w)} · ${place(w, route)}`} style={{ fontSize: '15.5px' }}>{jobName(e, w)} · {place(w, route)}</b>
          <span className="row" style={{ marginLeft: 'auto', gap: '6px', flexShrink: 0 }}>
            <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0 }} aria-label="앞으로" data-step-up disabled={e.ro || sel === 0} onClick={() => { move(e, sel as number, (sel as number) - 1); setSel((sel as number) - 1); }}>↑</button>
            <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0 }} aria-label="뒤로" data-step-down disabled={e.ro || sel === e.body.waypoints.length - 1} onClick={() => { move(e, sel as number, (sel as number) + 1); setSel((sel as number) + 1); }}>↓</button>
            <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0 }} aria-label="이 뒤에 넣기" title="이 할 일 뒤에 새 할 일 넣기" disabled={e.ro} data-step-insert-after
              onClick={() => setAdding(true, (sel as number) + 1)}><Ic d={IC.plus} /></button>
            <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0, color: '#ff4d4f' }} aria-label="이 지점 지우기" disabled={e.ro} data-step-drop
              onClick={() => { drop1(e, sel as number); setSel(null); }}><Ic d={IC.x} /></button></span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '96px minmax(0, 1fr)', rowGap: '12px', marginTop: '14px', fontSize: '14px', fontWeight: '600', alignItems: 'center' }}>
          <span className="lab" style={{ fontSize: '13.5px' }}>할 일</span>
          <FieldPick label="할 일" value={w.mission_id} disabled={e.ro} style={{ width: '100%', minWidth: 0 }}
            attrs={{ 'data-step-job': '' }} onChange={(value) => { const m = e.jobs[value]; if (m) set({ mission_id: m.id, mission_version: m.version }); }}
            items={[...(!job ? [{ value: w.mission_id, label: '받지 못한 임무' }] : []),
              ...Object.values(e.jobs).filter((j) => !j.archived_at || j.id === w.mission_id).map((j) => ({ value: j.id, label: <span translate="no">{j.name}</span> }))]} />
          <span className="lab" style={{ fontSize: '13.5px' }}>머무는 시간</span>
          <span className="row" style={{ gap: '6px' }}><input className="u6-select num" style={{ width: '90px' }} type="number" min={0} max={3600} aria-label="머무는 시간(초)" value={w.wait_s ?? ''} disabled={e.ro} data-step-wait
            onChange={(ev) => set({ wait_s: ev.target.value === '' ? null : Math.max(0, Math.min(3600, Math.round(Number(ev.target.value)))) })} /><span className="lab">초</span></span>
          <span className="lab" style={{ fontSize: '13.5px' }}>남길 것</span><span>{leave(job)}</span>
        </div></div>}
      {!adding && sel === 'end' && <div style={{ marginTop: '22px', padding: '18px', borderRadius: '16px', background: 'rgba(255,255,255,.04)', border: '1px solid var(--line)' }} data-finish-detail>
        <div className="row" style={{ gap: '10px' }}><span style={{ color: '#9aa19d' }}><Ic d={IC.flag} /></span><b style={{ fontSize: '15.5px' }}>끝나면</b></div>
        <div className="mseg" role="group" aria-label="끝나면" style={{ marginTop: '12px' }}>{(['STAY', 'RETURN_TO_START'] as const).map((k) =>
          <button key={k} type="button" className={fin.mode === k ? 'on' : ''} aria-pressed={fin.mode === k} disabled={e.ro} data-finish={k} onClick={() => e.put({ ...e.body, finish: { mode: k, target: null } })}>{FINISH[k]}</button>)}</div>
        {fin.mode === 'GO_TO' && <Why>지정 지점으로 이동은 지도 탭 편집 칸에서 고칩니다.</Why>}</div>}
    </div>
    {!adding && <div className="row lab u6-list-note" style={{ gap: '8px', fontSize: '13px', lineHeight: '1.5' }}><Ic d={IC.node} />목록 · 노드 · 지도는 같은 임무를 다르게 보여 줍니다. 한 곳에서 고치면 모두 바뀝니다.</div>}
  </div>;
}

/** u6_4 노드: 왼쪽 «노드 고르기»(이 지도 할 일 후보) · 가운데 흐름(출발 → 지점 → 끝, 선으로 이음). 후보를 선 위 + 자리에 끌어 놓거나 눌러 고른 뒤 + 를 누르면 그 사이에 낀다(W131).
 *  노드를 + 자리 · 다른 노드에 끌어 놓으면 순서, 고른 노드 ‹ › × = 앞 · 뒤 · 빼기(키보드: Alt + ← → · Delete). 목록 보기와 같은 초안(waypoints) */
export function NodePane({ e, x, route, p, sel, setSel, cands, putCand, mini }: { e: Edit; x?: Scenario; route: Route; p: Plan; sel: number | null; setSel: (i: number | null) => void;
  cands: Cand[]; putCand: (c: Cand, k: number) => void; mini: ReactNode }) {
  const PER = 6, [page, setPage] = useState(0), n = e.body.waypoints.length;
  const [palette, setPalette] = useState<Kind | null>(null), [picked, setPicked] = useState<string | null>(null);
  const [why, setWhy] = useState<{ text: string } | null>(null);
  useEffect(() => { if (why) { const t = setTimeout(() => setWhy(null), TOAST_MS); return () => clearTimeout(t); } }, [why]);
  useToast('mission-node-unavailable', why ? <span data-tone="info">{why.text}</span> : null);
  const matches = (k: Kind) => cands.filter((c) => candidateKind(c) === k);
  const choices = palette ? matches(palette) : [];
  const armed = choices.length === 1 ? choices[0] : choices.find((c) => c.key === picked);
  const items: { k: 'start' | 'pt' | 'end'; i: number; t: string; s: string; dwell?: ReactNode }[] = [
    { k: 'start', i: -1, t: '출발', s: `${e.body.waypoints[0] ? place(e.body.waypoints[0], route) : '첫 지점'} · ${p.start}` },
    ...e.body.waypoints.map((w, i) => ({ k: 'pt' as const, i, t: jobName(e, w), s: place(w, route), dwell: dwellTime(w, e.jobs[w.mission_id]) })),
    { k: 'end', i: -2, t: endName(e.body.finish?.mode), s: [e.body.finish?.mode === 'RETURN_TO_START' && e.body.waypoints[0] ? place(e.body.waypoints[0], route) : '', p.est ? hm(p.est.eta) : ''].filter(Boolean).join(' · ') }];
  // 새 쪽에 앞 쪽의 마지막 노드를 다시 보여 사이에 넣는 자리를 유지한다.
  const pages = Math.max(1, Math.ceil((items.length - 1) / PER)), at = Math.min(page, pages - 1), shown = items.slice(at * PER, at * PER + PER + 1);
  // 시안 자리: 윗줄 왼→오 셋, 다음 줄 오→왼 셋 … (뱀 모양)
  const pos = (k: number): [number, number] => { const row = Math.floor(k / 3), c = k % 3, col = row % 2 ? 2 - c : c; return [60 + col * 280, [180, 420, 610][row]]; };
  /** 선 k(shown[k] → shown[k+1]): 그리는 길 · 가운데(+ 자리) · 끼울 자리(다음 노드의 차례, 다음이 끝이면 맨 끝) */
  const links = shown.slice(1).map((b, k) => { const [ax, ay] = pos(k), [bx, by] = pos(k + 1), flat = ay === by;
    const d = flat ? `M${ax < bx ? ax + 210 : ax} ${ay + 38} H${ax < bx ? bx : bx + 210}` : `M${ax + 105} ${ay + 76} V${by}`;
    const mid: [number, number] = flat ? [ax < bx ? (ax + 210 + bx) / 2 : (ax + bx + 210) / 2, ay + 38] : [ax + 105, (ay + 76 + by) / 2];
    return { d, mid, to: b.k === 'pt' ? b.i : n };
  });
  const put = (c: Cand, k: number) => { putCand(c, k); setPalette(null); setPicked(null); };
  const shift = (i: number, d: number) => { const to = i + d; if (to < 0 || to >= n) return; move(e, i, to); setSel(to); };
  const drop = (i: number) => { drop1(e, i); setSel(null); };
  return <div className="pane u6-plan-pane u6-node-pane" style={{ left: '24px', top: '156px', width: '1500px', bottom: '24px', overflow: 'hidden' }} aria-label="노드">
    <div style={{ position: 'absolute', left: '280px', top: '60px', right: '0', bottom: '0' }} data-nodes>
      <svg style={{ position: 'absolute', inset: '0', width: '100%', height: '100%' }} fill="none" stroke="rgba(0,195,137,.7)" strokeWidth="2.4">
        {links.map((l, k) => <path key={k} d={l.d} data-link={k} />)}</svg>
      {shown.map((it, k) => { const [l, t] = pos(k), pt = it.k === 'pt', on = pt && sel === it.i;
        return <div key={`${it.k}${it.i}`} role={pt ? 'button' : undefined} tabIndex={pt ? 0 : undefined} className="g dk" data-node={pt ? it.i + 1 : it.k} aria-pressed={pt ? on : undefined}
          aria-label={pt ? `${it.i + 1}번 ${it.t} · 끌어서 옮기기 · Alt + 화살표로 순서 · Delete 로 빼기` : undefined}
          {...(pt ? { ...drag(e, it.i), onClick: () => setSel(on ? null : it.i), onKeyDown: (ev: React.KeyboardEvent) => {
            if (ev.key === 'Enter') { setSel(it.i); return; }
            if (e.ro) return;
            if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); drop(it.i); }
            else if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp')) { ev.preventDefault(); shift(it.i, -1); }
            else if (ev.altKey && (ev.key === 'ArrowRight' || ev.key === 'ArrowDown')) { ev.preventDefault(); shift(it.i, 1); }
          } } : {})}
          style={{ left: `${l}px`, top: `${t}px`, width: '210px', height: '76px', padding: '0 14px', display: 'flex', alignItems: 'center', gap: '12px', borderRadius: '16px', cursor: pt ? 'grab' : undefined,
            ...(on ? { borderColor: 'rgba(0,195,137,.7)', boxShadow: '0 0 0 4px rgba(0,195,137,.14), 0 10px 28px rgba(0,0,0,.28)' } : {}) }}>
          <span style={{ width: '40px', height: '40px', borderRadius: '12px', background: 'rgba(0,195,137,.18)', color: '#00c389', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
            <Ic d={it.k === 'start' ? IC.play : it.k === 'end' ? IC.flag : jobIc(e.jobs[e.body.waypoints[it.i].mission_id])} /></span>
          <div style={{ minWidth: 0 }}><div className="u6-node-name" title={it.t} translate={pt && e.jobs[e.body.waypoints[it.i].mission_id] ? 'no' : undefined} data-node-name={pt || undefined}>{it.t}</div>
            <div className="u6-at row" style={{ fontSize: '12.5px', fontWeight: '600', marginTop: '2px' }}><span className="u6-list-name" title={it.s}>{it.s}</span>
              {it.dwell && <span style={{ flex: 'none', whiteSpace: 'nowrap' }}>&nbsp;· {it.dwell}</span>}</div></div>
          {on && !e.ro && <div className="row" style={{ position: 'absolute', left: '0', right: '0', top: '84px', justifyContent: 'center', gap: '6px' }} onClick={(ev) => ev.stopPropagation()}>
            <button type="button" className="btns" style={{ width: '34px', height: '30px', padding: 0 }} aria-label="앞으로" title="앞으로" disabled={it.i === 0} data-node-sooner={it.i + 1} onClick={() => shift(it.i, -1)}>‹</button>
            <button type="button" className="btns" style={{ width: '34px', height: '30px', padding: 0 }} aria-label="뒤로" title="뒤로" disabled={it.i === n - 1} data-node-later={it.i + 1} onClick={() => shift(it.i, 1)}>›</button>
            <button type="button" className="btns" style={{ height: '30px', padding: '0 10px', color: '#ff4d4f' }} aria-label="이 노드 빼기" data-node-drop={it.i + 1} onClick={() => drop(it.i)}><Ic d={IC.x} />빼기</button></div>}
        </div>; })}
      {/* 선 위 + 자리: 고른 후보를 누름으로, 후보 · 노드를 끌어 놓기로 그 사이에 */}
      {!e.ro && links.map((l) => <button key={`gap${l.to}`} type="button" className="g dk" data-gap={l.to} aria-label={`${l.to}번 뒤에 넣기`} aria-disabled={armed ? undefined : 'true'}
        title={armed ? `「${armed.m.name}」 을 여기 넣기` : '왼쪽에서 노드를 고르거나 끌어 오세요'} {...gapDrop(e, l.to, put)}
        onClick={() => { if (armed) put(armed, l.to); else setWhy({ text: '왼쪽에서 노드를 고르거나 끌어 오세요' }); }}
        style={{ left: `${l.mid[0] - 14}px`, top: `${l.mid[1] - 14}px`, width: '28px', height: '28px', padding: 0, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2,
          ...(armed ? { background: '#00c389', color: '#06231a', borderColor: 'rgba(0,195,137,.9)' } : { opacity: 0.85 }) }}><Ic d={IC.plus} s={14} /></button>)}
      {pages > 1 && <div style={{ position: 'absolute', left: '60px', top: '20px' }}><Pager n={items.length - 1} per={PER} at={at} go={setPage} label="노드" /></div>}
    </div>
    <div className="u6-node-palette" style={{ position: 'absolute', left: '22px', top: '22px', width: '230px' }}>
      <div className="ttl" style={{ fontSize: '17px', marginBottom: '12px' }}>노드 고르기</div>
      {NODE_KINDS.map((kind) => {
        const options = matches(kind), candidate = options.length === 1 ? options[0] : undefined;
        const unavailable = !options.length || e.ro;
        return <button key={kind} type="button" className="row u6-node-kind" data-node-kind={kind} aria-pressed={palette === kind} aria-disabled={unavailable || undefined}
          draggable={!!candidate && !unavailable} onDragStart={candidate && !unavailable ? (ev) => startCandDrag(ev, candidate) : undefined} onDragEnd={endCandDrag}
          onClick={() => {
            if (unavailable) { setWhy({ text: e.ro ? '이 임무는 보기만 할 수 있습니다.' : '이 지도에 이 종류의 점검 자리가 없습니다. 지도에서 지점을 찍으세요.' }); return; }
            setPalette(palette === kind ? null : kind); setPicked(null);
          }}>
          <span className="mu2"><Ic d={kindIc(kind)} /></span>{kindLabel(kind)}
        </button>;
      })}
      {choices.length > 0 && <CandList key={palette} cands={choices} on={armed?.key ?? null} ro={e.ro} per={5} pick={(c) => setPicked(picked === c.key ? null : c.key)} />}
    </div>
    <div className="g dk" style={{ position: 'absolute', left: '300px', bottom: '22px', maxWidth: 'calc(100% - 724px)', height: '46px', padding: '0 16px', borderRadius: '13px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13.5px', fontWeight: '600' }} data-node-hint>
      <Ic d={IC.node} /><span className="u6-list-name">{armed ? `「${armed.m.name}」 고름 · 선 위 + 를 누르면 그 사이에 들어갑니다` : '노드를 선 위 + 에 끌어 놓거나, 골라서 + 를 누르세요 · 목록과 같은 순서'}</span></div>
    <div className="g dk" style={{ position: 'absolute', right: '22px', bottom: '22px', width: '380px', height: '220px', borderRadius: '16px', overflow: 'hidden', padding: '0' }} aria-label="작은 지도">{x ? mini : null}</div>
  </div>;
}

/** u6_5 지도 위 «할 일 순서» 상자(고르는 중인 할 일은 점선 번호) */
export function MapSteps({ e, route, pending }: { e: Edit; route: Route; pending: Mission | null }) {
  const PER = 8, [page, setPage] = useState(0), n = e.body.waypoints.length, at = Math.min(page, Math.max(0, Math.ceil(n / PER) - 1));
  return <div className="g dk" style={{ left: '20px', top: '20px', width: '320px', padding: '18px', borderRadius: '18px', zIndex: 3 }} data-map-steps>
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: '10px' }}><span style={{ fontSize: '15px', fontWeight: '800' }}>할 일 순서</span><Pager n={n} per={PER} at={at} go={setPage} label="할 일" /></div>
    {e.body.waypoints.slice(at * PER, at * PER + PER).map((w, k) => <div key={at * PER + k} className="row" style={{ height: '38px', gap: '10px', fontSize: '14px', fontWeight: '700' }}>{badge(at * PER + k + 1)}<span style={{ minWidth: 0, flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={jobName(e, w)}>{jobName(e, w)}</span>
      <span className="u6-at" style={{ flex: 'none', fontSize: '12.5px', maxWidth: '96px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{place(w, route)}</span></div>)}
    {pending && <div className="row u6-pend" style={{ height: '42px', gap: '10px', fontSize: '14px', fontWeight: '800', marginTop: '6px' }} data-pending>{badge(n + 1, true)}{pending.name} 고르는 중</div>}
  </div>;
}

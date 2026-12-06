/** 시안 u6_3 목록 · u6_4 노드 · u6_5 지도 편집 칸(만들기 가운데 · 왼쪽). 마크업은 시안 body 그대로, 상태 · 저장 · 저장 확인 · 충돌은 지도 탭 편집 칸과 같은 훅(missions.tsx usePlanEdit).
 *  지점 = 지도 좌표(m) + 할 일(임무 GET /missions). 지도 누름 · 우클릭 = 그 자리에 할 일 고르는 둥근 차림(u6_5). 경로 검사 = POST /scenarios/preview(저장 전 · 초안 내용).
 *  단계별 분은 서버 Estimate.legs 가 오면 채운다(서버에 요청함) · 그 전엔 빈칸 */
import { KIND_NAME, robotKind } from '../fleetorder';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { Mission, Scenario, ScenarioWaypoint, ScenarioWrite } from '../../../contracts/ts';
import type { Robot } from '../fake';
import { ACT, FINISH } from './missions';
import { hm, useRoute, type Plan, type Route } from './missiontab';
import { IC, Ic, Pager, RobotPill, RouteStage, Why } from './missionsu6';
import { floorName, type Place } from './maps';
import type { Rehearse as AtMap } from './keep';
import type { Cam3 } from './missionsu6map3d';
import { TOAST_MS, useToast } from '../proto/toasts';
import { ensureRoads, onRoads, roadVia, roadsLoading } from './roadgrid';
import { KINDS, UNKNOWN_KIND, UPPER_TAG, isUpper, jobTitle, kindForAction, kindLabel, kindOf, missionKind, plainName, type Kind } from './missionkinds';

export { KINDS, UNKNOWN_KIND, kindLabel, kindOf, missionKind, type Kind } from './missionkinds';

export type Look = 'list' | 'node' | 'map';
type Edit = { body: ScenarioWrite; put: (b: ScenarioWrite) => void; ro: boolean; jobs: Record<string, Mission>; /** 저장된 판(「새로」 표시) */ base?: { waypoints: ScenarioWaypoint[] } | null };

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

export const WAYPOINTS_REQUIRED = '지도에서 우클릭해 지점을 하나 이상 찍으세요.';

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

/** 자리 이름(사용자 말): 지점 이름 → 지도 지점 이름 → 「지점 n」(좌표 · 기계 이름은 보이지 않음 · 팀장 12/03 12:07) */
const place = (w: ScenarioWaypoint, route: Route, i?: number) => plainName(w.name) || plainName(w.waypoint_ref ? route.v?.features.waypoints.find((p) => p.id === w.waypoint_ref)?.name : null) || (i != null ? `지점 ${i + 1}` : '이 지도 지점');
const jobName = (e: Edit, w: ScenarioWaypoint) => jobTitle(e.jobs[w.mission_id]);
/** 그 종류의 고를 수 있는 임무(이름 순 첫째) · 부채 · 종류 단추 · 노드 고르기가 같은 것 */
export const ofKind = (jobs: Mission[], k: Kind) => jobs.filter((m) => canPickMission(m) && missionKind(m) === k).sort((a, b) => a.name.localeCompare(b.name, 'ko'))[0];
/** 고를 수 있는 할 일 종류만(MS9 「할 수 없는 임무는 목록에 아예 넣지 않는다」 · FIX-LIST 다듬기 18): 그 종류 임무가 없으면 잠가 두지 않고 뺌.
 *  지금 지점의 종류(cur)는 임무가 없어도 남겨 무엇이 골라져 있는지 보이게 */
export const usableKinds = (jobs: Mission[], cur?: Kind | null) => KINDS.filter((x) => x.k === cur || !!ofKind(jobs, x.k));
/** 저장된 판에 없던 지점(v3k 「새로」 줄) */
export const isFresh = (w: ScenarioWaypoint, base?: { waypoints: ScenarioWaypoint[] } | null) => !base || !base.waypoints.some((b) => b.mission_id === w.mission_id && Math.abs(b.x - w.x) < 0.01 && Math.abs(b.y - w.y) < 0.01);
const canPickMission = (m: Mission) => !m.archived_at && m.steps.every((s) => kindForAction(s.action) !== 'UNKNOWN');
/** 할 일 그림(시안 노드 고르기 그림): 임무 첫 단계로 고른다. 단계 없음 = 이동 */
const JOB_IC = {
  PHOTO: <><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" /><rect x="2" y="6" width="14" height="12" rx="2" /></>,
  WAIT: <><path d="M5 22h14" /><path d="M5 2h14" /><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" /><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" /></>,
  SENSOR_LOG: <><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></>,
  OPERATOR_CONFIRM: <><path d="M10.268 21a2 2 0 0 0 3.464 0" /><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" /></>,
  /** 걷기 모드 바꾸기(임무 설계 3 차): 발자국 둘 */
  GAIT_SWITCH: <><path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z" /><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z" /></>,
  /** 가스 측정(상위 · 가상 값): 시안 「가스 점검」 자리 그림 그대로 */
  GAS_MEASURE: <><path d="M12.8 19.6A2 2 0 1 0 14 16H2" /><path d="M17.5 8a2.5 2.5 0 1 1 2 4H2" /><path d="M9.8 4.4A2 2 0 1 1 11 8H2" /></>,
} as const;
const jobIc = (m?: Mission) => {
  const k = missionKind(m), action = m?.steps.find((s) => kindForAction(s.action) === k)?.action;
  return action ? (JOB_IC as Partial<Record<string, ReactNode>>)[action] ?? kindIc(k) : IC.arrow;   // 가스 측정 · 걷기 모드 바꾸기는 종류 그림
};
/** 상위 장비 할 일 표지(가스 측정 · 팀장 12/02 14:52 「'상위' 로 체크」): 임무 표지 칩(.u6-code) 꼴 그대로 */
export const UpperTag = ({ k }: { k: Kind }) => (isUpper(k) ? <span className="u6-code" data-upper={k}>{UPPER_TAG}</span> : null);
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
let dragging: { i: number } | { c: Cand } | { k: Kind; m: Mission } | null = null;
const drag = (e: Edit, i: number) => ({ draggable: !e.ro, onDragStart: (ev: DragEvent) => { dragging = { i }; ev.dataTransfer?.setData('text/plain', String(i)); }, onDragEnd: () => { dragging = null; },
  onDragOver: (ev: DragEvent) => ev.preventDefault(), onDrop: (ev: DragEvent) => { ev.preventDefault(); const d = dragging; dragging = null; if (d && 'i' in d) move(e, d.i, i); } });
/** 사이 자리(k = 끼울 자리): 후보를 놓으면 끼우고, 지점을 놓으면 그 자리로 옮긴다 */
const gapDrop = (e: Edit, k: number, put: (m: Mission, k: number) => void) => ({ onDragOver: (ev: DragEvent) => ev.preventDefault(),
  onDrop: (ev: DragEvent) => { ev.preventDefault(); const d = dragging; dragging = null; if (!d) return; if ('m' in d) put(d.m, k); else if ('c' in d) put(d.c.m, k); else move(e, d.i, k > d.i ? k - 1 : k); } });

/** 할 일 후보(W131): 이 지도(층)에 저장된 임무들의 지점 = 그 지도의 점검 자리 + 할 일. 할 일(GET /missions)은 조직 전체라 지도와 이어 주는 값이 서버에 없어(app-lx 요청)
 *  같은 층 임무 지점에서 모은다. 같은 할 일 · 같은 자리는 하나 */
export type Cand = { key: string; m: Mission; x: number; y: number; name: string | null; at: string };
export function candsOf(scens: Scenario[] | null | undefined, floor: string, jobs: Record<string, Mission>, route: Route): Cand[] {
  const out = new Map<string, Cand>();
  for (const s of scens ?? []) {
    if (s.archived_at || !s.floor_ids.includes(floor)) continue;
    for (const w of s.waypoints) {
      const m = jobs[w.mission_id];
      // 이름 있는 자리의 할 일만(지나가는 꺾는 점 · 이름 없는 지점 수천 개는 후보가 아님 · 팀장 12/03 12:07 「엄청 긴 목록」)
      if (w.floor_id !== floor || !m || !canPickMission(m) || missionKind(m) === 'MOVE' || !plainName(w.name)) continue;
      const key = `${m.id}@${w.x.toFixed(1)},${w.y.toFixed(1)}`;
      if (!out.has(key)) out.set(key, { key, m, x: w.x, y: w.y, name: w.name ?? null, at: place(w, route) });
    }
  }
  return [...out.values()];
}
/** 후보 → 새 지점(그 층 승인 판 · 그 임무 최신 판) */
export const candPoint = (route: Route, c: Cand): ScenarioWaypoint | null =>
  route.v ? { floor_id: route.floor, map_version_id: route.v.id, x: c.x, y: c.y, mission_id: c.m.id, mission_version: c.m.version, name: c.name } : null;
/** 후보 단추(노드 고르기 · 목록 새 할 일 같은 모양): 누름 = 고름(on) · 끌기 = 사이 자리에 놓기 */
function CandButton({ c, on, ro, pick }: { c: Cand; on: boolean; ro: boolean; pick: (c: Cand) => void }) {
  return <button type="button" className="row" disabled={ro} data-cand={c.key} data-node-job={c.m.id} aria-pressed={on} draggable={!ro} title={`${jobTitle(c.m)} · ${c.at}`}
    onDragStart={(ev) => { dragging = { c }; ev.dataTransfer?.setData('text/plain', c.key); }} onDragEnd={() => { dragging = null; }} onClick={() => pick(c)}
    style={{ width: '100%', minHeight: '46px', gap: '10px', padding: '6px 12px', borderRadius: '12px', marginBottom: '6px', fontSize: '14px', fontWeight: '700', cursor: ro ? undefined : 'grab',
      ...(on ? { border: '1px solid rgba(0,195,137,.7)', background: 'rgba(0,195,137,.12)' } : { border: '1px solid var(--line)', background: 'rgba(255,255,255,.03)' }) }}>
    {/* 긴 이름은 두 줄까지 감고(그 뒤는 …) 온 이름은 title */}
    <span className="mu2" style={{ flex: 'none' }}><Ic d={jobIc(c.m)} /></span>
    <span style={{ minWidth: 0, textAlign: 'left', lineHeight: '1.3' }}><span style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', overflowWrap: 'anywhere' }} title={jobTitle(c.m)} data-node-job-name data-cand-name>{jobTitle(c.m)}</span>
      <span className="u6-at" style={{ display: 'block', fontSize: '12px', fontWeight: '600', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.at}</span></span></button>;
}
export function CandList({ cands, on, ro, pick, per }: { cands: Cand[]; on: string | null; ro: boolean; pick: (c: Cand) => void; per: number }) {
  const [page, setPage] = useState(0), at = Math.min(page, Math.max(0, Math.ceil(cands.length / per) - 1));
  if (!cands.length) return <Why data-cand-none>지도를 눌러 점검 자리를 찍으세요.</Why>;
  // 넘길 것이 있으면 상자 높이를 한 쪽 줄 수(두 줄 이름 줄 72 px) + 맨 아래 쪽 넘김(52 px)으로 정해 둠: 마지막 쪽 줄이 적어도 단추가 그 자리
  const paged = cands.length > per;
  return <div data-cands className={paged ? 'turn-box' : undefined} style={paged ? { minHeight: `${per * 72 + 52}px`, paddingBottom: '52px' } : undefined}>
    {cands.slice(at * per, at * per + per).map((c) => <CandButton key={c.key} c={c} on={on === c.key} ro={ro} pick={pick} />)}
    <Pager n={cands.length} per={per} at={at} go={setPage} label="후보" box /></div>;
}

/** 할 일 종류 단추(시안 u6_4 「노드 고르기」 · 우클릭 부채와 같은 다섯 · 같은 그림). 그 종류 임무가 없으면 잠그고 까닭은 title */
export function KindPick({ jobs, on, ro, pick }: { jobs: Record<string, Mission>; on: Kind | null; ro: boolean; pick: (k: Kind, m: Mission) => void }) {
  const all = Object.values(jobs);
  const ks = usableKinds(all, on);
  if (!ks.length) return <Why data-kinds-none>이 지도에서 고를 수 있는 할 일이 없습니다.</Why>;
  return <div data-kinds>{ks.map((x) => { const m = ofKind(all, x.k), sel = on === x.k;
    return <button key={x.k} type="button" className="row" disabled={ro || !m} data-kind={x.k} aria-pressed={sel} title={m ? undefined : '이 종류의 임무가 아직 없습니다'}
      draggable={!ro && !!m} onDragStart={(ev) => { if (m) { dragging = { k: x.k, m }; ev.dataTransfer?.setData('text/plain', x.k); } }} onDragEnd={() => { dragging = null; }} onClick={() => m && pick(x.k, m)}
      style={{ width: '100%', height: '46px', gap: '10px', padding: '0 14px', borderRadius: '12px', marginBottom: '8px', fontSize: '14.5px', fontWeight: '700', cursor: ro || !m ? undefined : 'grab',
        ...(sel ? { border: '1px solid rgba(0,195,137,.7)', background: 'rgba(0,195,137,.12)' } : { border: '1px solid var(--line)', background: 'rgba(255,255,255,.03)' }) }}>
      <span className="mu2" style={{ flex: 'none' }}><Ic d={kindIc(x.k)} /></span><span>{x.label}</span><UpperTag k={x.k} /></button>; })}</div>;
}

/** 종류 그림 (IC 는 missionsu6 과 서로 부르는 모듈이라 쓸 때 읽는다) */
const kindIc = (k: Kind): ReactNode => ({
  MOVE: IC.arrow, PHOTO: JOB_IC.PHOTO, WAIT: JOB_IC.WAIT, OPERATOR_CONFIRM: JOB_IC.OPERATOR_CONFIRM, SENSOR_LOG: IC.doc, GAUGE_READ: JOB_IC.SENSOR_LOG,
  // 가스 측정(f546cbe22 의 그림 그대로 · 시안 「가스 점검」 자리 그림) · 걷기 모드 바꾸기 = 발자국 둘
  GAS_MEASURE: <><path d="M12.8 19.6A2 2 0 1 0 14 16H2" /><path d="M17.5 8a2.5 2.5 0 1 1 2 4H2" /><path d="M9.8 4.4A2 2 0 1 1 11 8H2" /></>,
  GAIT_SWITCH: <><path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z" /><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z" /></>,
  UNKNOWN: IC.warn,
} as Record<Kind, ReactNode>)[k];

/** 둥근 할 일 차림(시안 u6_5): 누른 자리(빈 곳이면 새 지점 · 지점이면 그 지점) 가운데 · 둘레에 종류 다섯.
 *  종류를 고르면 그 종류의 임무(이름 순 첫째)로. 못 고르는 종류를 누르면 섬에서 까닭을 말한다. */
export function Radial({ at, jobs, cur, pick, close, again, drop }: { at: [number, number]; jobs: Mission[]; cur?: Kind; pick: (m: Mission) => void; close: () => void;
  /** 이미 찍은 지점: 그 자리를 한 번 더 지나기(끝에 같은 자리 · 팀장 12/03 22:30 「6 근처를 다시」) · 이 지점 빼기 */ again?: () => void; drop?: () => void }) {
  const R = 132, C = 180, W = 92, H = 80;
  const [note, setNote] = useState<{ text: string } | null>(null);
  useEffect(() => { if (note) { const t = setTimeout(() => setNote(null), TOAST_MS); return () => clearTimeout(t); } }, [note]);
  useToast('mission-action-unavailable', note ? <span data-tone="info">{note.text}</span> : null);
  // ESC 는 초점이 어디든 닫음(W130 · 3D 칸에 초점이 있어도)
  // Esc = 차림만 닫음(preventDefault 로 표시 · 지도 보기 Esc = 임무 목록 이 같은 키에 함께 돌지 않게, mai 13:11 측정)
  useEffect(() => { const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [close]);
  // 빈 곳 왼쪽 누름 = 닫힘(지도 밖 칸 · 머리줄을 눌러도 · 팀장 12/03 22:30 공통 지적)
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const d = (ev: PointerEvent) => { if (ev.button === 0 && box.current && !box.current.contains(ev.target as Node)) close(); }; addEventListener('pointerdown', d, true); return () => removeEventListener('pointerdown', d, true); }, [close]);
  const of = (k: Kind) => ofKind(jobs, k), ks = usableKinds(jobs, cur);
  return <div ref={box} style={{ position: 'absolute', left: `${at[0] - C}px`, top: `${at[1] - C}px`, width: `${C * 2}px`, height: `${C * 2}px`, zIndex: 5 }} data-radial role="menu" aria-label={cur ? '이 지점의 할 일' : '이 자리에 할 일'}>
    <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', background: 'radial-gradient(circle,rgba(12,15,20,.55),rgba(12,15,20,.25) 60%,rgba(12,15,20,0) 72%)' }} onClick={close} />
    <div style={{ position: 'absolute', left: `${C - 9}px`, top: `${C - 9}px`, width: '18px', height: '18px', borderRadius: '50%', background: '#fff', border: '3px solid #00c389', boxShadow: '0 0 0 6px rgba(0,195,137,.3)' }} />
    {(again || drop) && <div className="row" style={{ position: 'absolute', left: 0, right: 0, top: `${C + 22}px`, justifyContent: 'center', gap: '6px', zIndex: 1 }}>
      {again && <button type="button" role="menuitem" className="btns" style={{ height: '30px', padding: '0 10px', fontSize: '12.5px' }} onClick={again} data-radial-again>다시 지나기</button>}
      {drop && <button type="button" role="menuitem" className="btns" style={{ height: '30px', padding: '0 10px', fontSize: '12.5px', color: '#ff4d4f' }} onClick={drop} data-radial-drop><Ic d={IC.x} s={13} />빼기</button>}</div>}
    {cur === 'UNKNOWN' && <span className="g dk pill" style={{ left: `${C - 60}px`, top: `${C + 18}px`, height: '26px', fontSize: '12px' }} data-radial-cur>{UNKNOWN_KIND}</span>}
    {!ks.length && <span className="g dk pill" style={{ left: `${C - 110}px`, top: `${C - 52}px`, width: '220px', height: '30px', fontSize: '12.5px', justifyContent: 'center' }} data-radial-none>고를 수 있는 할 일이 없습니다</span>}
    {ks.map((x, n) => {
      const t = (n / ks.length) * 2 * Math.PI, m = of(x.k), on = cur === x.k;
      const why = !m ? '이 종류의 임무가 아직 없습니다' : undefined;
      return <button key={x.k} type="button" role="menuitem" className={`g u6-radial-k${on ? ' wsel' : ''}`} data-radial-kind={x.k} aria-disabled={why ? 'true' : undefined} aria-pressed={cur ? on : undefined} title={why ?? m!.name}
        onClick={() => { if (m) pick(m); else if (why) setNote({ text: why }); }}
        style={{ left: `${Math.round(C + R * Math.sin(t) - W / 2)}px`, top: `${Math.round(C - R * Math.cos(t) - H / 2)}px`, width: `${W}px`, height: `${H}px`, borderRadius: '18px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '5px', fontSize: '12.5px', fontWeight: '800', textAlign: 'center', padding: '0 6px',
          ...(on && { background: 'linear-gradient(180deg,#00c389,#00c389)', color: '#fff', borderColor: 'rgba(0,195,137,.9)', boxShadow: '0 10px 24px rgba(0,195,137,.4)' }) }}>
        <Ic d={kindIc(x.k)} /><span>{x.label}</span><UpperTag k={x.k} /></button>;
    })}
  </div>;
}

/** 새 지점(그 층 승인 판 · 고른 임무 최신 판) */
const point = (route: Route, [x, y]: [number, number], m: Mission): ScenarioWaypoint | null =>
  route.v ? { floor_id: route.floor, map_version_id: route.v.id, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, mission_id: m.id, mission_version: m.version, name: null } : null;
/** 두 지점 사이 직각 꺾는 「이동」 지점(동선은 꺾은선 · 사선 금지 · 팀장 12/03 12:07 · v3b 직각 경로). 이미 가로 · 세로로 놓였으면 없음.
 *  두 모서리 중 접근 금지 구역 밖인 쪽 · 둘 다 밖이면 먼저 가로로 */
export function elbow(route: Route, a: ScenarioWaypoint | undefined, b: ScenarioWaypoint | undefined, mv: Mission | undefined): ScenarioWaypoint[] {
  if (!a || !b || !mv) return [];
  // 도로 칸이 있는 판: 도로 · 통로를 따라 꺾는 점들(팀장 12/03 22:30 그림 248 · 건물 위 동선 금지)
  const via = route.v ? roadVia(route.v, a, b) : null;
  if (via) return via.map((q) => point(route, q, mv)).filter((q): q is ScenarioWaypoint => !!q);
  if (Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01) return [];   // 조금이라도 비스듬하면 모서리(대각선 0)
  const c = ([[b.x, a.y], [a.x, b.y]] as [number, number][]).map((q) => point(route, q, mv)).filter((q): q is ScenarioWaypoint => !!q);
  const ok = c.find((q) => !route.inNoGo(q)) ?? c[0];
  return ok ? [ok] : [];
}
/** k 자리에 새 지점 w 를 끼우며 앞 · 뒤 지점과 직각으로 잇는다. 새 지점의 차례를 돌려줌 */
export function insertSquare(e: Edit, route: Route, k: number, w: ScenarioWaypoint, auto?: Set<ScenarioWaypoint>, base?: ScenarioWaypoint[]) {
  const l = base ?? e.body.waypoints, mv = ofKind(Object.values(e.jobs), 'MOVE');
  const before = elbow(route, l[k - 1], w, mv), after = elbow(route, w, l[k], mv), pts = [...before, w, ...after];
  [...before, ...after].forEach((q) => auto?.add(q));
  const nl = [...l]; nl.splice(Math.max(0, Math.min(k, l.length)), 0, ...pts); e.put({ ...e.body, waypoints: nl });
  return k + before.length;
}
/** 지도 그림(도로 칸)이 늦게 오면: 그 전에 넣은 지점 w 의 앞 · 뒤 모서리 점(auto)을 빼고 도로 길로 다시 잇는다(Codex 23:14 감사 38 줄). w 가 지워졌으면 아무것도 안 함 */
export function reroute(e: Edit, route: Route, w: ScenarioWaypoint, auto: Set<ScenarioWaypoint>) {
  const l = e.body.waypoints.filter((q) => !auto.has(q)), k = l.indexOf(w);
  if (k < 0) return -1;
  l.splice(k, 1); auto.clear();
  return insertSquare(e, route, k, w, auto, l);
}

/** 지도 칸 공통: 누름 · 우클릭 → 둥근 차림(고르는 임무가 정해져 있으면 바로 그 자리) · 지점 누름 → 고름 */
export function EditMap({ e, x, route, sel, setSel, pending, setPending, robot, children, at: ins, top, cam, guide }: { /** 카메라만(v3k 뒤 2m) */ cam?: Cam3; /** 2D 에도 아래 안내(v3k 큰 2D) */ guide?: boolean; e: Edit; x?: Scenario; route: Route; sel: number | null; setSel: (i: number | null) => void;
  pending: Mission | null; setPending: (m: Mission | null) => void; robot?: Robot; children?: ReactNode;
  /** 새 지점을 끼울 자리(목록 «이 뒤에 넣기») · 없으면 끝 */ at?: number | null; /** 위에서 본 2D 로만(목록 보기) */ top?: boolean }) {
  const [menu, setMenu] = useState<{ m: [number, number]; at: [number, number]; i?: number } | null>(null);
  useEffect(() => { if (route.v) ensureRoads(route.v); }, [route.v?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 지도 그림(도로 칸)을 읽는 중에 찍은 지점은 줄에 두었다가 다 읽으면 그때 동선(도로 · 꺾은선)을 계산해 넣음
  // 그림을 읽는 중에 찍은 지점은 우선 직각 모서리로 넣고, 다 읽으면 그 지점 앞 · 뒤 동선을 도로 길로 다시 계산
  const wait = useRef<{ w: ScenarioWaypoint; auto: Set<ScenarioWaypoint> }[]>([]), [, setTick] = useState(0);
  useEffect(() => onRoads(() => setTick((t) => t + 1)), []);
  useEffect(() => { if (!wait.current.length || !route.v || roadsLoading(route.v.id)) return;
    const x = wait.current.shift()!; const k = reroute(e, route, x.w, x.auto); if (k >= 0) setSel(k); });   // 하나씩(다시 잇고 새 초안으로 그린 뒤 다음)
  const place1 = (w: ScenarioWaypoint) => { const late = !!route.v && roadsLoading(route.v.id), auto = new Set<ScenarioWaypoint>();
    setSel(insertSquare(e, route, ins ?? e.body.waypoints.length, w, auto)); if (late) wait.current = [...wait.current.slice(-19), { w, auto }]; };
  const add = (m: Mission, at: [number, number]) => { const w = point(route, at, m); if (!w || e.ro) return; place1(w); setPending(null); setMenu(null); };
  // 지점의 종류 바꾸기 = 그 종류 임무로 바꿈(자리 · 머무는 시간은 그대로)
  const swap = (i: number, m: Mission) => { if (e.ro) return; e.put({ ...e.body, waypoints: e.body.waypoints.map((y, k) => (k === i ? { ...y, mission_id: m.id, mission_version: m.version } : y)) }); setMenu(null); };
  return <>
    <div className="stage" style={{ inset: 0 }}>
      <RouteStage x={x} route={route} sel={sel} top={top} cam={cam} viewControls={top === false || !!guide} pickAt={(i, at) => { setSel(i); setMenu(e.ro ? null : { m: [0, 0], at, i }); }}
        pick={e.ro ? undefined : (m, at, ctx) => {
          // 2D · 3D 모두 우클릭만 차림 · 고른 할 일 넣기. 왼쪽 누름 · 끌기 = 지도 옮기기(팀장 12/03 12:07 지적 5)
          const ok = Number.isFinite(m[0]) && Number.isFinite(m[1]);
          if (ok && ctx) { if (pending) add(pending, m); else setMenu({ m, at }); } else setMenu(null);
        }}>{robot && <RobotPill robot={robot} route={route} label={`${robot.name} ${KIND_NAME[robotKind(robot)]} · 지금 자리`} />}</RouteStage></div>
    {menu && <Radial at={menu.at} jobs={Object.values(e.jobs)} cur={menu.i != null && e.body.waypoints[menu.i] ? kindOf(e.body.waypoints[menu.i], e.jobs) : undefined}
      pick={(m) => (menu.i != null ? swap(menu.i, m) : add(m, menu.m))} close={() => setMenu(null)}
      again={menu.i != null && !e.ro ? () => { const w0 = e.body.waypoints[menu.i!]; if (w0) place1({ ...w0 }); setMenu(null); } : undefined}
      drop={menu.i != null && !e.ro ? () => { drop1(e, menu.i!); setSel(null); setMenu(null); } : undefined} />}
    {children}
  </>;
}

/** u6_3 왼쪽 «할 일 순서»: 지점마다 이동 · 할 일 두 줄 + 끝 동작 · 끌어서 순서 · 고른 줄 자세히.
 *  할 일 추가 = 종류 단추 다섯(u6_4 · v3k) → 지도 우클릭한 자리에 넣음, 또는 이 지도 점검 자리(찾기) */
// 후보 한 쪽 줄 수(1 ~ 4 · 줄 72 + 쪽 넘김 52). top 은 화면 좌표(축소 반영), clientH · offsetH 는 칸 좌표라 배율 rectH/offsetH 로 나눠 같은 단위로 맞춘다
export const candPer = (clientH: number, offsetH: number, rectH: number, topOnScreen: number) => {
  const k = offsetH > 0 && rectH > 0 ? rectH / offsetH : 1;
  return Math.max(1, Math.min(4, Math.floor((clientH - topOnScreen / k - 52) / 72)));
};
export function ListPane({ e, route, sel, setSel, adding, setAdding, at: ins, cands, putCand, pending = null, setPending = () => {} }: { e: Edit; route: Route; sel: number | 'end' | null; setSel: (i: number | 'end' | null) => void; adding: boolean;
  /** 새 할 일 고르기 켜고 끄기(k = 끼울 자리 · 없으면 끝) */ setAdding: (b: boolean, k?: number) => void; at: number | null;
  /** 이 지도 할 일 후보(W131) · 고르면 끼울 자리(at 또는 끝)에 */ cands: Cand[]; putCand: (c: Cand, k: number) => void;
  /** 고른 종류의 임무(지도 우클릭으로 놓을 것) */ pending?: Mission | null; setPending?: (m: Mission | null) => void }) {
  const needsPoint = !e.ro && !e.body.waypoints.length;
  const rows: ({ k: 'move' | 'task'; i: number } | { k: 'end' })[] = [...e.body.waypoints.flatMap((_, i) => [{ k: 'move' as const, i }, { k: 'task' as const, i }]), { k: 'end' as const }];
  // 지점의 이동과 할 일은 같은 쪽에 두고 마지막 쪽은 끝 동작까지 보인다.
  const PER = 6, routeRows = rows.length - 1, [page, setPage] = useState(0), [q, setQ] = useState('');
  const pages = Math.max(1, Math.ceil(routeRows / PER)), at = Math.min(page, pages - 1);
  const shown = rows.slice(at * PER, at === pages - 1 ? undefined : (at + 1) * PER);
  const fin = e.body.finish ?? { mode: 'STAY' as const, target: null };
  const all = Object.values(e.jobs);
  const row = (r: (typeof rows)[number], n: number) => {
    const on = r.k === 'end' ? sel === 'end' : r.k === 'task' && sel === r.i, w = r.k === 'end' ? null : e.body.waypoints[r.i];
    const ic = r.k === 'move' ? IC.arrow : r.k === 'end' ? IC.flag : jobIc(e.jobs[e.body.waypoints[r.i].mission_id]), color = r.k === 'task' ? '#00c389' : '#9aa19d';
    const fresh = r.k === 'task' && !!e.base && isFresh(w!, e.base);
    return <div key={n} role="button" tabIndex={0} className="row" data-row={r.k} data-row-i={r.k === 'end' ? undefined : r.i} aria-pressed={on} {...(r.k === 'task' ? drag(e, r.i) : {})}
      onClick={() => setSel(r.k === 'end' ? 'end' : r.i)} onKeyDown={(ev) => { if (ev.key === 'Enter') setSel(r.k === 'end' ? 'end' : r.i);
        // 키보드 순서: Alt + 위 · 아래 (고른 줄도 따라감)
        if (r.k !== 'end' && ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) { ev.preventDefault(); const to = r.i + (ev.key === 'ArrowUp' ? -1 : 1); if (to >= 0 && to < e.body.waypoints.length) { move(e, r.i, to); setSel(to); } } }}
      style={{ height: '62px', gap: '12px', padding: '0 14px', borderRadius: '14px', cursor: 'pointer', ...(on ? { background: 'rgba(0,195,137,.08)', border: '1px solid rgba(0,195,137,.5)' } : { border: '1px solid var(--line)', background: 'rgba(255,255,255,.03)' }) }}>
      <span className="mu2"><Ic d={IC.grip} /></span><span style={{ color }}><Ic d={ic} /></span>
      <div style={{ flex: '1', minWidth: 0 }}><div style={{ fontSize: '15px', fontWeight: '700' }} className="row">{r.k === 'move' ? '이동' : r.k === 'end' ? endName(fin.mode) : <span data-row-name className="u6-ellip">{jobName(e, w!)}</span>}{r.k === 'task' && <>&nbsp;<UpperTag k={kindOf(w!, e.jobs)} /></>}&nbsp;{r.k === 'task' && badge(r.i + 1, fresh)}</div>
        <div className="lab" style={{ marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.k === 'end' ? (fin.mode === 'RETURN_TO_START' && e.body.waypoints[0] ? place(e.body.waypoints[0], route, 0) : '') : place(w!, route, r.i)}</div></div>
      {fresh ? <span className="lab" data-row-fresh>새로</span> : /* 단계별 분: 서버 Estimate.legs(요청 중) */<span className="num" style={{ fontSize: '14px', fontWeight: '700' }} data-leg-min />}
    </div>;
  };
  const w = typeof sel === 'number' ? e.body.waypoints[sel] : undefined, job = w ? e.jobs[w.mission_id] : undefined, curK = w ? kindOf(w, e.jobs) : null;
  const set = (p: Partial<ScenarioWaypoint>) => typeof sel === 'number' && e.put({ ...e.body, waypoints: e.body.waypoints.map((y, k) => (k === sel ? { ...y, ...p } : y)) });
  // 점검 자리 후보 한 쪽 줄 수 = 칸에 남는 높이에 맞춤(1 ~ 4 줄 · 줄 72 + 쪽 넘김 52). 칸 밖으로 잘리던 마지막 줄 · 숨은 스크롤 대신 쪽 넘김(장부 N1 · 22:30 스크롤바 금지)
  const addBox = useRef<HTMLDivElement>(null), [per, setPer] = useState(4);
  useLayoutEffect(() => { const c = addBox.current, l = c?.querySelector<HTMLElement>('[data-cands]'); if (!c || !l) return;
    const cb = c.getBoundingClientRect(), n = candPer(c.clientHeight, c.offsetHeight, cb.height, l.getBoundingClientRect().top - cb.top); if (n !== per) setPer(n); });
  const ql = q.trim().toLowerCase(), found = !ql ? cands : cands.filter((c) => `${jobTitle(c.m)} ${c.at} ${kindLabel(missionKind(c.m))}`.toLowerCase().includes(ql));
  // 칸은 세로 흐름: 후보 상자가 위 할 일 목록 · 단추 뒤 남은 높이만 쓴다(기존 경로 8 지점에서 후보가 1080 밖으로 밀리던 것 · Codex 12/06 18:21)
  return <div className="pane u6-plan-pane" style={{ left: '24px', top: '156px', width: '500px', bottom: '24px', padding: '22px', display: 'flex', flexDirection: 'column' }} aria-label="할 일 순서">
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: '14px' }}><span className="ttl">할 일 순서</span>
      <span className="row" style={{ gap: '10px' }}><span className="lab" title="줄을 끌거나 Alt + 위 · 아래">끌어서 순서 바꾸기</span></span></div>
    {/* 넘길 것이 있으면 줄 상자 높이 = 한 쪽(줄 62 + 8) + 맨 아래 쪽 넘김: 마지막 쪽에서도 쪽 넘김 · 「할 일 추가」 가 그 자리 */}
    {/* 할 일 고르는 동안은 위 목록을 접어 그 높이를 종류 · 후보에 준다(기존 경로 8 지점에서 후보 · 쪽 넘김이 1080 밖 · Codex 12/06 18:21). 넣을 자리는 안내 글이 말함 */}
    {!adding && <div className={routeRows > PER ? 'turn-box' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: '8px', height: routeRows > PER ? `${PER * 70 - 8 + 52}px` : undefined }} data-route-rows>{shown.map((r, k) => row(r, at * PER + k))}
      <Pager n={routeRows} per={PER} at={at} go={setPage} label="할 일" box /></div>}
    <button type="button" className="btns" style={{ marginTop: '12px', height: '52px', fontSize: '14.5px', borderStyle: 'dashed', width: '100%', borderColor: needsPoint ? 'var(--bad)' : undefined }} disabled={e.ro} aria-pressed={adding}
      aria-describedby={needsPoint ? 'plan-waypoints-required' : undefined} onClick={() => { setAdding(!adding); setPending(null); }} data-add-step>
      <Ic d={IC.plus} />{adding ? '할 일 고르기 그만' : '할 일 추가'}</button>
    {(adding || needsPoint) && <div ref={addBox} className="u6-nobar" style={{ marginTop: '14px', overflow: 'hidden', flex: '1 1 0', minHeight: 0 }} data-add-cands>
      {/* 빈 칸에 경고 글 대신 할 일 단추(팀장 12/02 · 12/03 12:07) */}
      <div className="lab" style={{ marginBottom: '8px', textAlign: 'center' }} id="plan-waypoints-required" data-waypoints-required={needsPoint || undefined}>{ins != null ? `${ins}번 뒤에 넣을 할 일을 고르고 지도에서 우클릭하세요` : needsPoint ? WAYPOINTS_REQUIRED : '할 일을 고르고 지도에서 우클릭한 자리에 넣습니다'}</div>
      <KindPick jobs={e.jobs} on={pending ? missionKind(pending) : null} ro={e.ro} pick={(_, m) => { setPending(m); if (!adding) setAdding(true); }} />
      {cands.length > 0 && <>
        <div className="row" style={{ justifyContent: 'space-between', margin: '14px 0 8px' }}><span className="lab">이 지도 점검 자리 {cands.length}</span></div>
        <label className="u6-find" style={{ marginBottom: '8px' }}><Ic d={<><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>} /><input type="search" value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="자리 · 할 일 찾기" aria-label="점검 자리 찾기" data-cand-find /></label>
        <CandList cands={found} on={null} ro={e.ro} per={per} pick={(c) => putCand(c, ins ?? e.body.waypoints.length)} /></>}</div>}
    {!adding && w && <div style={{ marginTop: '22px', padding: '18px', borderRadius: '16px', background: 'rgba(255,255,255,.04)', border: '1px solid var(--line)' }} data-step-detail={sel}>
      <div className="row" style={{ gap: '10px' }}><span style={{ color: '#00c389' }}><Ic d={jobIc(job)} /></span><b style={{ fontSize: '15.5px' }} className="u6-ellip">{jobName(e, w)} · {place(w, route, sel as number)}</b>
        <span className="row" style={{ marginLeft: 'auto', gap: '6px' }}>
          <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0 }} aria-label="앞으로" data-step-up disabled={e.ro || sel === 0} onClick={() => { move(e, sel as number, (sel as number) - 1); setSel((sel as number) - 1); }}>↑</button>
          <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0 }} aria-label="뒤로" data-step-down disabled={e.ro || sel === e.body.waypoints.length - 1} onClick={() => { move(e, sel as number, (sel as number) + 1); setSel((sel as number) + 1); }}>↓</button>
          <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0 }} aria-label="이 뒤에 넣기" title="이 할 일 뒤에 새 할 일 넣기" disabled={e.ro} data-step-insert-after
            onClick={() => setAdding(true, (sel as number) + 1)}><Ic d={IC.plus} /></button>
          <button type="button" className="btns" style={{ width: '30px', height: '30px', padding: 0, color: '#ff4d4f' }} aria-label="이 지점 지우기" disabled={e.ro} data-step-drop
            onClick={() => { drop1(e, sel as number); setSel(null); }}><Ic d={IC.x} /></button></span></div>
      <div style={{ display: 'grid', gridTemplateColumns: '96px minmax(0, 1fr)', rowGap: '12px', marginTop: '14px', fontSize: '14px', fontWeight: '600', alignItems: 'center' }}>
        <span className="lab" style={{ fontSize: '13.5px' }}>할 일</span>
        {/* 임무 수백 개 드롭다운 대신 종류 다섯(우클릭 부채와 같음 · 팀장 12/03 12:07 지적 3) */}
        <span className="row" style={{ gap: '6px', flexWrap: 'wrap' }} role="group" aria-label="할 일 종류" data-step-job>{usableKinds(all, curK).map((x) => { const m = ofKind(all, x.k), on = curK === x.k;
          return <button key={x.k} type="button" className="btns" aria-pressed={on} disabled={e.ro || !m} title={m ? undefined : '이 종류의 임무가 아직 없습니다'} data-step-kind={x.k}
            onClick={() => { if (m && !on) set({ mission_id: m.id, mission_version: m.version }); }}
            style={{ height: '34px', padding: '0 10px', fontSize: '13px', gap: '5px', ...(on ? { borderColor: 'rgba(0,195,137,.8)', background: 'rgba(0,195,137,.14)', color: '#00c389' } : {}) }}><Ic d={kindIc(x.k)} s={14} />{x.label}<UpperTag k={x.k} /></button>; })}</span>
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
    {!adding && !needsPoint && !w && sel !== 'end' && <div className="row lab" style={{ position: 'absolute', left: '22px', right: '22px', bottom: '22px', gap: '8px', fontSize: '13px', lineHeight: '1.5' }}><Ic d={IC.node} />목록 · 노드 · 지도는 같은 임무를 다르게 보여 줍니다. 한 곳에서 고치면 모두 바뀝니다.</div>}
  </div>;
}

/** u6_4 노드: 왼쪽 «노드 고르기»(이 지도 할 일 후보) · 가운데 흐름(출발 → 지점 → 끝, 선으로 이음). 후보를 선 위 + 자리에 끌어 놓거나 눌러 고른 뒤 + 를 누르면 그 사이에 낀다(W131).
 *  노드를 + 자리 · 다른 노드에 끌어 놓으면 순서, 고른 노드 ‹ › × = 앞 · 뒤 · 빼기(키보드: Alt + ← → · Delete). 목록 보기와 같은 초안(waypoints) */
export function NodePane({ e, x, route, p, sel, setSel, mini, big, setPending }: { e: Edit; x?: Scenario; route: Route; p: Plan; sel: number | null; setSel: (i: number | null) => void; mini: ReactNode;
  /** 큰 지도(목록 보기와 같은 편집 지도) · 고른 노드를 우클릭한 자리에 넣을 것(팀장 12/03 22:30 그림 247) */ big: () => ReactNode; setPending: (m: Mission | null) => void }) {
  const PER = 7, [page, setPage] = useState(0), [armed, setArmed] = useState<Mission | null>(null), [why, setWhy] = useState<string | null>(null), n = e.body.waypoints.length;
  // 작은 지도를 누르거나 지점 없이 + 를 누르면 노드 판 위로 큰 지도: 우클릭으로 찍으면 닫히고 노드로 돌아옴
  const [wide, setWide] = useState(false), n0 = useRef(n);
  const openBig = (m: Mission | null) => { n0.current = n; setPending(m); setWide(true); };
  const shut = () => { setWide(false); setPending(null); };
  useEffect(() => { if (wide && n > n0.current) { setWide(false); setArmed(null); setWhy(null); setPending(null); } }, [n]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!wide) return; const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && !ev.defaultPrevented && !document.querySelector('[data-radial]')) { ev.preventDefault(); shut(); } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); });   // eslint-disable-line react-hooks/exhaustive-deps
  const items: { k: 'start' | 'pt' | 'end'; i: number; t: string; s: string }[] = [
    { k: 'start', i: -1, t: '출발', s: `${e.body.waypoints[0] ? place(e.body.waypoints[0], route, 0) : '첫 지점'} · ${p.start}` },
    ...e.body.waypoints.map((w, i) => ({ k: 'pt' as const, i, t: jobName(e, w), s: place(w, route, i) })),
    { k: 'end', i: -2, t: endName(e.body.finish?.mode), s: [e.body.finish?.mode === 'RETURN_TO_START' && e.body.waypoints[0] ? place(e.body.waypoints[0], route, 0) : '', p.est ? hm(p.est.eta) : ''].filter(Boolean).join(' · ') }];
  const pages = Math.max(1, Math.ceil(items.length / PER)), at = Math.min(page, pages - 1), shown = items.slice(at * PER, at * PER + PER);
  // 시안 자리: 윗줄 왼→오 셋, 다음 줄 오→왼 셋 … (뱀 모양)
  const pos = (k: number): [number, number] => { const row = Math.floor(k / 3), c = k % 3, col = row % 2 ? 2 - c : c; return [60 + col * 280, [180, 420, 610][row]]; };
  /** 선 k(shown[k] → shown[k+1]): 그리는 길 · 가운데(+ 자리) · 끼울 자리(다음 노드의 차례, 다음이 끝이면 맨 끝) */
  const links = shown.slice(1).map((b, k) => { const [ax, ay] = pos(k), [bx, by] = pos(k + 1), flat = ay === by;
    const d = flat ? `M${ax < bx ? ax + 210 : ax} ${ay + 38} H${ax < bx ? bx : bx + 210}` : `M${ax + 105} ${ay + 76} V${by}`;
    const mid: [number, number] = flat ? [ax < bx ? (ax + 210 + bx) / 2 : (ax + bx + 210) / 2, ay + 38] : [ax + 105, (ay + 76 + by) / 2];
    return { d, mid, to: b.k === 'pt' ? b.i : n };
  });
  // 노드는 자리가 없다: 끼운 자리 앞 지점(맨 앞이면 다음 지점) 자리에서 그 일을 한다 · 자리 옮기기는 지도 보기 우클릭(시안 u6_4)
  const put = (m: Mission, k: number) => { const near = e.body.waypoints[k - 1] ?? e.body.waypoints[k];
    if (!near || !route.v) { if (route.v) { openBig(m); return; } setWhy('지점이 아직 없습니다. 지도 보기에서 우클릭해 첫 자리를 찍으세요.'); return; }
    insert(e, k, { floor_id: near.floor_id, map_version_id: near.map_version_id, x: near.x, y: near.y, mission_id: m.id, mission_version: m.version, name: near.name ?? null }); setSel(k); setArmed(null); setWhy(null); };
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
            if (e.ro) return;
            if (ev.key === 'Enter') setSel(it.i);
            else if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); drop(it.i); }
            else if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp')) { ev.preventDefault(); shift(it.i, -1); }
            else if (ev.altKey && (ev.key === 'ArrowRight' || ev.key === 'ArrowDown')) { ev.preventDefault(); shift(it.i, 1); }
          } } : {})}
          style={{ left: `${l}px`, top: `${t}px`, width: '210px', height: '76px', padding: '0 14px', display: 'flex', alignItems: 'center', gap: '12px', borderRadius: '16px', cursor: pt ? 'grab' : undefined,
            ...(on ? { borderColor: 'rgba(0,195,137,.9)', boxShadow: '0 0 0 2px rgba(0,195,137,.45)' } : {}) }}>
          <span style={{ width: '40px', height: '40px', borderRadius: '12px', background: 'rgba(0,195,137,.18)', color: '#00c389', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none', position: 'relative' }}>
            <Ic d={it.k === 'start' ? IC.play : it.k === 'end' ? IC.flag : jobIc(e.jobs[e.body.waypoints[it.i].mission_id])} />
            {pt && <b style={{ position: 'absolute', right: '-6px', top: '-6px' }}>{badge(it.i + 1)}</b>}</span>
          <div style={{ minWidth: 0 }}><div style={{ fontSize: '15px', fontWeight: '800', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} data-node-name={pt || undefined}>{it.t}</div>
            <div className="u6-at" style={{ fontSize: '12.5px', fontWeight: '600', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.s}</div></div>
          {on && !e.ro && <div className="row" style={{ position: 'absolute', left: '0', right: '0', top: '84px', justifyContent: 'center', gap: '6px' }} onClick={(ev) => ev.stopPropagation()}>
            <button type="button" className="btns" style={{ width: '34px', height: '30px', padding: 0 }} aria-label="앞으로" title="앞으로" disabled={it.i === 0} data-node-sooner={it.i + 1} onClick={() => shift(it.i, -1)}>‹</button>
            <button type="button" className="btns" style={{ width: '34px', height: '30px', padding: 0 }} aria-label="뒤로" title="뒤로" disabled={it.i === n - 1} data-node-later={it.i + 1} onClick={() => shift(it.i, 1)}>›</button>
            <button type="button" className="btns" style={{ height: '30px', padding: '0 10px', color: '#ff4d4f' }} aria-label="이 노드 빼기" data-node-drop={it.i + 1} onClick={() => drop(it.i)}><Ic d={IC.x} />빼기</button></div>}
        </div>; })}
      {/* 선 위 + 자리: 고른 후보를 누름으로, 후보 · 노드를 끌어 놓기로 그 사이에 */}
      {!e.ro && links.map((l) => <button key={`gap${l.to}`} type="button" className="g dk" data-gap={l.to} aria-label={`${l.to}번 뒤에 넣기`} aria-disabled={armed ? undefined : 'true'}
        title={armed ? `「${jobTitle(armed)}」 을 여기 넣기` : '왼쪽에서 노드를 고르거나 끌어 오세요'} {...gapDrop(e, l.to, put)} onClick={() => { if (armed) put(armed, l.to); }}
        style={{ left: `${l.mid[0] - 14}px`, top: `${l.mid[1] - 14}px`, width: '28px', height: '28px', padding: 0, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2,
          ...(armed ? { background: '#00c389', color: '#06231a', borderColor: 'rgba(0,195,137,.9)' } : { opacity: 0.85 }) }}><Ic d={IC.plus} s={14} /></button>)}
      {/* 쪽 넘김: 노드 셋째 줄(610 + 76) 아래 한 자리(아래 안내 · 작은 지도와 겹치지 않게) */}
      {pages > 1 && <div className="turn-box" style={{ position: 'absolute', left: 0, right: 0, top: '700px', height: '52px' }}><Pager n={items.length} per={PER} at={at} go={setPage} label="노드" box /></div>}
    </div>
    <div style={{ position: 'absolute', left: '22px', top: '22px', width: '230px' }}><div className="ttl" style={{ fontSize: '17px', marginBottom: '4px' }}>노드 고르기</div>
      <KindPick jobs={e.jobs} on={armed ? missionKind(armed) : null} ro={e.ro} pick={(_, m) => setArmed(armed?.id === m.id ? null : m)} /></div>
    <div className="g dk" style={{ position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: '22px', height: '46px', padding: '0 16px', borderRadius: '13px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13.5px', fontWeight: '600', whiteSpace: 'nowrap' }} data-node-hint>
      <Ic d={IC.node} />{why ?? (armed ? `「${jobTitle(armed)}」 고름 · 선 위 + 를 누르면 그 사이에 들어갑니다` : '노드를 선 위 + 에 끌어 놓거나, 골라서 + 를 누르세요 · 목록과 같은 순서')}</div>
    <div className="g dk" style={{ position: 'absolute', right: '22px', bottom: '22px', width: '380px', height: '220px', borderRadius: '16px', overflow: 'hidden', padding: '0' }} aria-label="작은 지도">{x ? mini : null}
      {route.v && <button type="button" aria-label="작은 지도 · 누르면 크게 · 우클릭으로 지점 찍기" onClick={() => openBig(armed)} data-node-mini-open style={{ position: 'absolute', inset: 0, background: 'none', border: 0, cursor: 'zoom-in', zIndex: 2 }} />}
      {route.v && <span className="g dk pill" style={{ left: '12px', bottom: '12px', height: '28px', fontSize: '12.5px', zIndex: 3, pointerEvents: 'none' }}><Ic d={IC.pin} s={14} />눌러서 크게 · 우클릭으로 지점</span>}</div>
    {wide && <div className="map" style={{ position: 'absolute', inset: 0, zIndex: 6, borderRadius: 'inherit' }} aria-label="노드 · 큰 지도" data-node-big>{big()}
      <button type="button" className="btns" style={{ position: 'absolute', left: '22px', top: '22px', zIndex: 7, height: '44px', padding: '0 16px', fontSize: '14.5px', background: 'rgba(16,20,19,.92)', color: '#f3f5f4', border: '1px solid rgba(255,255,255,.22)', boxShadow: '0 4px 14px rgba(0,0,0,.35)' }} onClick={shut} data-node-big-back>‹ 노드로<small className="lab" style={{ marginLeft: '6px', fontSize: '11px' }}>Esc</small></button>
      <div className="g dk" role="status" style={{ position: 'absolute', left: '50%', bottom: '22px', transform: 'translateX(-50%)', zIndex: 7, height: '44px', padding: '0 16px', borderRadius: '13px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13.5px', fontWeight: '700', whiteSpace: 'nowrap' }} data-node-big-hint>
        <Ic d={IC.pin} />{armed ? `「${jobTitle(armed)}」 을 넣을 자리에서 우클릭 · 찍으면 노드로 돌아갑니다` : '지점을 넣을 자리에서 우클릭해 할 일을 고르세요 · 찍으면 노드로 돌아갑니다'}</div></div>}
  </div>;
}

/** u6_5 · v3k 지도 위 «할 일 순서» 상자: 「n 곳」 · 줄 = 번호 · 할 일 · 자리 · 저장 전 새 지점은 점선 번호 · 「새로」 · 고르는 중인 할 일도 점선 */
export function MapSteps({ e, route, pending, sel, setSel, style }: { e: Edit; route: Route; pending: Mission | null; sel?: number | null; setSel?: (i: number) => void; style?: React.CSSProperties }) {
  const PER = 8, [page, setPage] = useState(0), n = e.body.waypoints.length, at = Math.min(page, Math.max(0, Math.ceil(n / PER) - 1));
  return <div className="g dk" style={{ left: '20px', top: '20px', width: '320px', padding: '18px', borderRadius: '18px', zIndex: 3, ...style }} data-map-steps>
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: '10px' }}><span className="lab" style={{ fontSize: '13.5px', fontWeight: '700' }}>할 일 순서</span>
      <span className="lab num" data-steps-n>{n} 곳</span></div>
    {/* 넘길 것이 있으면 상자 높이 = 한 쪽 줄(40) + 맨 아래 쪽 넘김(52): 마지막 쪽에서도 쪽 넘김 자리 그대로 (단위 5) */}
    <div className={n > PER ? 'turn-box' : undefined} style={n > PER ? { height: `${PER * 40 + 52}px` } : undefined}>
    {e.body.waypoints.slice(at * PER, at * PER + PER).map((w, k) => { const i = at * PER + k, fresh = !!e.base && isFresh(w, e.base), on = sel === i;
      return <div key={i} role={setSel ? 'button' : undefined} tabIndex={setSel ? 0 : undefined} className="row" data-map-step={i + 1} data-fresh={fresh || undefined} aria-pressed={setSel ? on : undefined} onClick={setSel ? () => setSel(i) : undefined}
        style={{ height: '40px', gap: '10px', fontSize: '14px', fontWeight: '700', padding: '0 8px', margin: '0 -8px', borderRadius: '10px', cursor: setSel ? 'pointer' : undefined, ...(on ? { background: 'rgba(0,195,137,.12)' } : {}) }}>
        {badge(i + 1, fresh)}{fresh && <span style={{ color: '#f2b705', flex: 'none' }}><Ic d={jobIc(e.jobs[w.mission_id])} s={16} /></span>}
        <span style={{ minWidth: 0, flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={`${place(w, route, i)} · ${jobName(e, w)}`}>{place(w, route, i)} · {jobName(e, w)}</span>
        {fresh && <span className="lab" style={{ flex: 'none', fontSize: '12px' }}>새로</span>}
        {/* 찍은 지점 취소: 고른 줄의 × (팀장 12/03 22:30 그림 248 · 되돌리기는 머리줄) */}
        {on && setSel && !e.ro && <button type="button" className="btns" style={{ width: '28px', height: '28px', padding: 0, flex: 'none', color: '#ff4d4f' }} aria-label={`${i + 1}번 지점 빼기`} data-map-step-drop={i + 1}
          onClick={(ev) => { ev.stopPropagation(); drop1(e, i); }}><Ic d={IC.x} s={14} /></button>}</div>; })}
    <Pager n={n} per={PER} at={at} go={setPage} label="할 일" box /></div>
    {pending && <div className="row u6-pend" style={{ height: '42px', gap: '10px', fontSize: '14px', fontWeight: '800', marginTop: '6px' }} data-pending>{badge(n + 1, true)}{`${jobTitle(pending)} · 지도에서 우클릭`}</div>}
  </div>;
}

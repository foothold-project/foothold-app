/** 임무 탭 PC = 시안 u6 (proto/screens/u6_1 ~ u6_9). 화면 마크업은 시안 body 를 기계적으로 옮긴 것(태그 · class · 순서 · 글 그대로),
 *  시안 머리줄(.bar)은 앱 머리줄 몫이라 뺐다. 고정 글 자리만 서버 값으로 바꾸고, 서버에 값이 없는 자리는 비우거나 잠그고 까닭 한 줄.
 *  일정 · 가용 · 예상은 폰 판(missiontab.tsx)과 같은 훅(usePlan · useRoute · useMissionList), 배정 · 실행은 시안 u15_2 창(missionsu6pre.tsx).
 *  탭 안의 모든 단추는 시안 화면 흐름(u6_1 ~ u6_9 · u15_1 · u15_2)으로만 간다 */
import { UPPER_TAG, isUpper, jobTitle, missionKind, plainName } from './missionkinds';
import { fieldScan, useDarkBg, useRender } from './u7/renders';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { tabTop } from '../menu';
import { dayBack, dayBackFloor } from '../rehearseisle';
import { EmptyArt } from '../emptyart';
import '../proto/ui.pv.css';
import '../proto/pc.pv.css';
import '../proto/dark.pv.css';
import '../proto/light.pv.css';
import './missionsu6.css';
import './missionsu6.app.css';
import type { Assignment, BusyHour, Estimate, MapSite, MapVersion, Mission, RobotAvailability, Scenario, ScheduleSlot } from '../../../contracts/ts';
import { dateOf, tagOf } from './u7/pick';
import { api, type ApiFail } from '../api';
import { robotStatus, runOn, type Robot, batPct } from '../fake';
import type { Ctx } from '../screens';
import { MapFrame, MapImage, toView } from '../mapframe';
import { useLive } from '../rt';
import { toMap } from './mapedit';
import { floorName, floorsOf, useTree, type Place } from './maps';
import { approvedMapPlaces, factoryDemo, isFactorySimulator, purposeOf } from './mapbase';
import { factoryFrame } from './u4/simcam';
import { Thumb } from './mapthumb';
import { Map3D, modelOf } from './map3d';
import { regionKey } from './u7/pick';
import { FINISH } from './missions';
import { GAIT_MEASURED, GAIT_TABLE, Guess, SimMeasured, busyOverlaps, roughEst, taskSeconds, KIND, MODES, STATE, slotLabel, hm, hourOf, isoAt, keptMission, mins, two, useMissionList, usePlan, useRoute, routeCheck, segPts, type Gait, type Plan, type Route } from './missiontab';
import type { Rehearse as AtMap } from './keep';
import { MissionPlan } from './missionsu6plan';
import { Rehearse, Result, rehearsalSims } from './missionsu6run';
import { ChipBoxes, Code, DayRehearse, dotBoxes, FollowChip, MapCard, MapPick, PreSide, RobotTags, TimeGrid, codeOf, gapAt, groupSame, nameIn, minOf, minText, roughMin, spotOf, tailOf, textPx, fitText, unstack, withSpot, type MapCount } from './missionsu6b4';
import { runPts } from '../screenline';
import { has3D, MissionMap3D, route3, RouteView, useRouteView, viewPx, type Cam3, type Proj } from './missionsu6map3d';
import { useTheme } from '../theme';
import { en as toEnglish, useLang } from '../lang';
import { mapName } from './u7/map-names';
import { useToast } from '../proto/toasts';
import { DAY_KEYS, busyTags, busyText, useOrgBusy } from '../orgbusy';
import { KIND_NAME, robotKind } from '../fleetorder';
import { Pick as FieldPick } from './u4/pick';
import { Hint, KeyLine } from './u4/robotu4';
import './mission-history-pick.css';
import { Pager } from './pageturn';

function usesMap(scenario: Scenario, { floor, version }: AtMap) {
  return scenario.floor_ids[0] === floor && (!version || scenario.map_version_ids?.[0] === version);
}

function canUpdateToMap(scenario: Scenario, { floor, version }: AtMap) {
  return !!version && scenario.floor_ids.length === 1 && scenario.floor_ids[0] === floor
    && scenario.map_update?.status === 'AUTO_APPLICABLE' && scenario.map_update.map_version_ids.includes(version);
}
/** 칸에 사람이 걷기를 골랐나(계약 gait_chosen). 옛 서버는 칸 없이 늘 칸에 값을 박았으니 고른 것으로 본다 */
export const chosenGait = (s: Pick<ScheduleSlot, 'gait'> & { gait_chosen?: boolean }) => !!s.gait && s.gait_chosen !== false;
const newest = (a: Scenario, b: Scenario) => Date.parse(b.created_at) - Date.parse(a.created_at);

/** 화면(시안 장): 목록 · 일정(u6_1 · u6_8 · u6_9) / 새 임무 고르기(u6_2) / 만들기(u6_3 · 4 · 5) / 모의 실행(u6_6) / 보고서(u6_7) */
export type View = { at: 'main' } | { at: 'setup'; robot?: string } | { at: 'plan'; id: string; floor: string; robot: string; gait: string } | { at: 'rehearse' } | { at: 'result'; run: string; robot: string } | { at: 'day' };

/** 임무 목록 앞 칸 현장: 실기(REAL) · 데모 현장(서버 sites demo)이 같은 칸(W52 · 팀장 11:21 「등록한 지도는 실제 지도」) · 사용자 시뮬 현장만 뒤 */
export const frontSite = (site: MapSite) => purposeOf(site) === 'REAL' || (site as { demo?: boolean }).demo === true;
/** 리얼투심 점검 자리(팀장 12/02 12:42 · 임무 배정 공간이 아님): 시험 현장(region TEST · 장애물 경기장)과 학습 지형 시뮬 세계(장애물 경기장 · 옛 지형 코스 자리, 팀장 12/06 05:25).
 *  둘 다 임무 지도 고르기 · 배정에서 빼고, 그 층에 이미 걸린 옛 임무도 목록 · 일정 · 지도 탭에서 넘어오는 모의 실행에서 뺀다(검증 b0db0ef9 · DB 의 링크는 지우지 않음). 시뮬 로봇 만들기에는 남음 */
const courseWorld = (b: Place['building']) => b.sim_world_id === 'obstacle_arena';
const provingGround = ({ site, building }: Pick<Place, 'site' | 'building'>) => regionKey(site) === 'TEST' || courseWorld(building);
/** 지도 고르기 순서(팀장 12/03 22:30 「현장 단위로 묶어」): 실제 현장 먼저 · 현장은 SITE_ORDER(큰 공장 → 지하 공동구 → …) 다음 처음 나온 차례 ·
 *  한 현장 안은 건물 차례 → 층 높이(1 층 · 2 층 · 지붕 배관층). 섞여 나오지 않게 */
export const SITE_ORDER = ['큰 공장', '지하 공동구', '해외 플랜트'];
export function siteOrdered<P extends Pick<Place, 'site' | 'building' | 'floor'>>(maps: P[]): P[] {
  const first = new Map<string, number>(), bFirst = new Map<string, number>();
  maps.forEach((p, i) => { if (!first.has(p.site.id)) first.set(p.site.id, i); if (!bFirst.has(p.building.id)) bFirst.set(p.building.id, i); });
  const rank = (p: P) => { const k = SITE_ORDER.indexOf(p.site.name.trim()); return k < 0 ? SITE_ORDER.length : k; };
  const real = (p: P) => (frontSite(p.site) ? 0 : 1);
  return [...maps].sort((a, b) => real(a) - real(b) || rank(a) - rank(b) || first.get(a.site.id)! - first.get(b.site.id)!
    || bFirst.get(a.building.id)! - bFirst.get(b.building.id)! || (a.floor.level ?? 0) - (b.floor.level ?? 0));
}
/** 실기 시작 전 점검이 열린 로봇을 머리줄 STOP · Space 대상으로(App) · stopRobot = 그 로봇 STOP(3fa827d9f) */
type MissionProps = Pick<Ctx, 'user' | 'robots' | 'cancel'> & {
  setStopTarget?: (id: string | null) => void;
  stopRobot?: (id: string) => void;
};

export function MissionsU6(c: MissionProps & { initial?: View }) {
  const lang = useLang();   // 하루 모의 띠 · 예행 보고서의 층 이름도 폰 홈 · 지도 고르기와 같은 mapName 길로(Codex 재검증 07:41 M17)
  const light = useTheme()[1];
  const tree = useTree(c.cancel), catalogPlaces = useMemo(() => floorsOf(tree.tree), [tree.tree]);
  const places = useMemo(() => catalogPlaces.filter(({ site, building }) => !isFactorySimulator(site, building)), [catalogPlaces]);
  const maps = useMemo(() => approvedMapPlaces(places), [places]);
  // 임무 지도 고르기(u6_2)에는 점검 자리(시험 현장 · 지형 코스 = real2sim 확인용, 팀장 12/02 12:42)를 뺀다. 시뮬 로봇 만들기에는 남음
  const missionMaps = useMemo(() => siteOrdered(maps.filter((p) => !provingGround(p))), [maps]);
  // 새 임무 지도 고르기(u6_2): 지도는 하나(팀장 12/06 18:47 img5). 시뮬 세계 건물(sim_world_id · 「지하 공동구 · 구간 A」 같은 시뮬 전용 판)은 빼고
  //  지도 탭에 등록된 지도만. 시뮬 예행은 서버가 등록 지도 ↔ 시뮬 판 짝(ui1_factory)으로 돌린다
  const setupMaps = useMemo(() => missionMaps.filter((p) => !p.building.sim_world_id), [missionMaps]);
  // D16: 지도 탭이 넘긴 층 · 판(at)으로 모의 실행 지도를 그린다 · 목록으로 돌아가면 다시 승인 판
  const [at, setAt] = useState<AtMap | null>(null);
  const missions = useMissionList(c.cancel);
  const listed = useMemo(() => {
    if (!tree.tree) return [];
    const catalog = new Map(maps.filter((p) => !provingGround(p)).map((p) => [p.floor.id, p]));
    const hidden = new Set(catalogPlaces.filter(({ site, building }) =>
      isFactorySimulator(site, building) || provingGround({ site, building })).map((p) => p.floor.id));
    const current = missions.list.filter((s) => s.floor_ids.length && s.floor_ids.every((id) => catalog.has(id)));
    const real = (s: Scenario) => s.floor_ids.every((id) => frontSite(catalog.get(id)!.site));
    const selected = missions.sel ? missions.cur : undefined;
    return [...(selected && !selected.floor_ids.some((id) => hidden.has(id))
      && !current.some((s) => s.id === selected.id) ? [selected] : []),
      ...current.sort((a, b) => Number(real(b)) - Number(real(a)) || newest(a, b))];
  }, [maps, catalogPlaces, missions.list, missions.cur, missions.sel, tree.tree]);
  // B4 s1 · s2: 고른 지도(층). 기본 = 큰 공장 1층 마당과 배관(관제 질감판 좌표 판 · 데모 공장 1층, 팀장 12/02 14:30 A2) · 없으면 고른 임무의 층 · 첫 지도
  // 다른 탭 알림 「돌아가기」(rehearseisle dayBack): 그 모의 실행의 층 · 재생 화면으로 바로 연다(막음 B)
  const [back] = useState(dayBackFloor);
  const [mapFloor, setMapFloor] = useState(back ?? '');
  const vers = useVers(missionMaps, c.cancel);
  const factoryOf = (x: Place) => { const v = vers[x.floor.approved_version_id!]; return factoryDemo(x) || (!!v && factoryFrame(v)); };
  const pickedScen = listed.find((s) => s.id === missions.sel);
  const floor0 = mapFloor || pickedScen?.floor_ids[0] || (missionMaps.find(factoryOf) ?? missionMaps.find((p) => listed.some((s) => s.floor_ids[0] === p.floor.id)) ?? missionMaps[0])?.floor.id || listed[0]?.floor_ids[0] || '';
  const onMap = listed.filter((s) => s.floor_ids[0] === floor0);
  // 이름에 자리가 없는 임무(운영 「가스 점검」)는 지도 구역 · 노드에서 찾은 자리를 화면 이름에만 붙임(검증 3857a1f8 · 못 찾으면 이름 그대로)
  const shownName = useMemo(() => { const o = new Map<string, string>();
    for (const s of missions.all ?? []) { const pl = missionMaps.find((p) => p.floor.id === s.floor_ids[0]), v = pl ? vers[pl.floor.approved_version_id!] : null;
      o.set(s.id, withSpot(s.name, codeOf(tailOf(s.name).base).area ? '' : spotOf(stopsOf(s.waypoints, missions.jobs), v))); }
    return o; }, [missions.all, missions.jobs, missionMaps, vers]);
  const nm = (y: Pick<Scenario, 'id' | 'name'>) => shownName.get(y.id) ?? y.name;
  const assigned = useAssigned(c.cancel);
  const m = { ...missions, nm, assigned, list: onMap, cur: onMap.find((s) => s.id === missions.sel) ?? onMap[0],
    ready: !!tree.tree && !!missions.all, err: tree.err || missions.err,
    retry: () => { if (tree.err) tree.again(); if (missions.err) missions.again(); } };
  const plan = usePlan(m.cur, c.cancel), route = useRoute(m.cur, places, c.cancel, undefined, at);
  // 감사 23:14 36 줄: 받기 전 · 503 같은 실패에는 「임무 0 · 로봇 0」 을 만들지 않는다. 앞에 받은 값을 들고 「다시 불러오는 중」 표시
  const lastCount = useRef(new Map<string, MapCount>()), countReady = !!m.all && plan.slots != null && !m.err;
  const count = (floor: string): MapCount => {
    if (!countReady) { const old = lastCount.current.get(floor); return old ? { ...old, stale: true } : { missions: 0, today: 0, robots: 0, stale: true, none: true }; }
    const ids = new Set((m.all ?? []).filter((s) => s.floor_ids[0] === floor).map((s) => s.id)), sl = (plan.slots ?? []).filter((s) => s.scenario_id && ids.has(s.scenario_id));
    const got = { missions: groupSame(listed.filter((s) => s.floor_ids[0] === floor), nm).length, today: sl.length, robots: new Set(sl.map((s) => s.robot_id)).size };
    lastCount.current.set(floor, got);
    return got; };
  const mi = { floor: floor0, place: missionMaps.find((p) => p.floor.id === floor0) ?? places.find((p) => p.floor.id === floor0), maps: missionMaps, vers, count,
    pick: (f: string) => { setMapFloor(f); const first = listed.find((s) => s.floor_ids[0] === f); m.setSel(first?.id ?? ''); } };
  const [view, setView] = useState<View>(() => {
    const pick = tabTop.missions ? null : keptMission.setupRobot;   // 위쪽 탭 「임무」 로 들어옴 = 첫 화면(남은 준비 화면 열지 않음 · 팀장 12/03 20:32)
    // X14(팀장 12/06 18:47): 로봇 탭 「임무 추가」 = 새 임무가 아니라 첫 화면에서 그 로봇이 돌 수 있는 지도의 임무를 골라 배정(로봇은 골라 둔 채)
    return c.initial ?? (back ? { at: 'day' } : { at: 'main' });
  });
  const [forRobot] = useState(() => (!tabTop.missions && keptMission.setupRobot?.user === c.user.id ? keptMission.setupRobot.id : ''));
  const [forNote, setForNote] = useState(''), forDone = useRef(false), forAlive = useRef(true);
  useEffect(() => () => { forAlive.current = false; }, []);
  useEffect(() => {
    // 지도 목록 · 임무 목록을 다 받은 뒤 한 번만 정함(Codex 2차 X14: 임무 목록이 늦으면 먼저 새 임무 준비로 가 버림)
    if (!forRobot || forDone.current || !m.ready) return;
    forDone.current = true;
    if (!setupMaps.length) { setView({ at: 'setup', robot: forRobot }); return; }   // 승인 지도 0 = 예전처럼 그 로봇을 고른 준비 화면(mapnav1203)
    const now = new Date(), t1 = new Date(now.getTime() + 60_000).toISOString(), name = c.robots.find((r) => r.id === forRobot)?.name ?? '로봇';
    // 그 로봇을 후보로 주는 첫 등록 지도(서버 floor_id 거름 = 그 세계 · 짝 지도)
    (async () => { for (const p of setupMaps) {
      const ok = await api.availability(now.toISOString(), t1, c.cancel, p.floor.id).then((r) => r.items.some((a) => a.robot_id === forRobot), () => false);
      if (!forAlive.current) return;
      if (!ok) continue;
      const first = listed.find((y) => y.floor_ids[0] === p.floor.id);
      if (!first) continue;   // 그 지도에 임무가 없으면 다음 지도
      setMapFloor(p.floor.id); m.setSel(first.id); plan.setRid(forRobot);   // 일정 칸도 그 로봇(Codex 2차 X14: 같은 층 다른 빈 로봇이 골라지던 것)
      setForNote(`${name} 이 돌 수 있는 ${floorName(p.floor.name)} 임무 · 골라서 일정에 추가`); return;
    } setView({ at: 'setup', robot: forRobot }); })();   // 돌 수 있는 지도에 임무가 없음 = 예전처럼 그 로봇을 고른 새 임무 준비(W5 12/01)
  }, [forRobot, m.ready]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!forNote) return; const t = setTimeout(() => setForNote(''), 30_000); return () => clearTimeout(t); }, [forNote]);
  useToast('mission-for-robot', forNote && view.at === 'main' ? <span data-tone="info" data-for-robot>{forNote}</span> : null);
  useEffect(() => { dayBack.want = false; if (tabTop.missions) { tabTop.missions = false; keptMission.setupRobot = null; } }, []);
  const main = () => { keptMission.setupRobot = null; setView({ at: 'main' }); setAt(null); m.again(); };
  const rehearse = (id: string) => { m.setSel(id); setView({ at: 'rehearse' }); };
  // 고장 재배정(u6_9): «이 배정으로 모의 실행» → u6_6 → u6_7 에서 통과하면 «이 배정으로 일정 바꾸기»(→ u6_8). 화면을 옮겨도 안이 남게 여기서 든다
  const fix = useReassign(c.robots, plan, c.cancel), [fixOff, setFixOff] = useState(false), [pend, setPend] = useState(false);
  // 지도 탭에서 고른 판의 임무로 바로 이동한다. 층에 임무가 없으면 선택한 판으로 새 임무를 연다.
  const [noScen, setNoScen] = useState('');
  useEffect(() => {
    const req = keptMission.rehearse; if (!req || !m.all || !tree.tree) return;
    keptMission.rehearse = null;
    if (catalogPlaces.some(({ site, building, floor }) =>
      floor.id === req.floor && (isFactorySimulator(site, building) || provingGround({ site, building })))) return;
    const fl = req.floor, selected = m.all.find((y) => y.id === m.sel);
    const ordered = [...m.all].sort(newest);
    const x = selected && usesMap(selected, req) ? selected : ordered.find((y) => usesMap(y, req))
      ?? ordered.find((y) => canUpdateToMap(y, req)) ?? ordered.find((y) => y.floor_ids.includes(fl));
    setAt(req); setMapFloor(fl);
    // 그 층에 임무가 없으면 그 층 빈 지도 위 새 임무 만들기(D16 · 목록에 남으면 고른 임무의 다른 지도가 떠 「창고 1층」 처럼 보였음)
    if (x) rehearse(x.id);
    else { setNoScen(fl); setView({ at: 'plan', id: '', floor: fl, robot: '', gait: '' }); }   // 층 id · 이름은 그릴 때(층 목록이 임무 목록보다 늦게 올 수 있음)
  }, [m.all, tree.tree]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 알림은 머리줄 가운데 한 자리(proto/toasts · 팀장 14:33)
  // D16: 임무 없는 층이면 그 층 새 임무 만들기 칸으로 넘어가므로, 안내도 지금 칸에 맞게(app-lx 14:39)
  // 첫 임무를 저장해 그 층에 임무가 생기면 안내를 내림(Codex P3)
  const noneYet = !!noScen && !m.all?.some((y) => y.floor_ids.includes(noScen));
  const making = view.at === 'plan' && !view.id && view.floor === noScen, noScenFloor = floorName(places.find((p) => p.floor.id === noScen)?.floor.name ?? '그 층');
  useToast('mission-no-scen', noneYet && (view.at === 'main' || making) ? <span data-no-scen data-tone="info">{making ? `${noScenFloor} 첫 임무 · 할 일을 넣고 저장하면 모의 실행할 수 있습니다` : `${noScenFloor} 첫 임무를 만든 뒤 모의 실행하세요`}</span> : null);
  return <div className={`proto u6${light ? ' light' : ''}`} data-u6={view.at}>
    {view.at === 'day' && <DayRehearse scens={m.all ?? []} robots={c.robots} route={route} floor={floor0} mapName={mi.place ? mapName(floorName(mi.place.floor.name), lang) : '지도'} close={main} assigned={plan.again}
      draft={m.cur && plan.rid && plan.ok && plan.gait ? { id: 'draft', robot_id: plan.rid, scenario_id: m.cur.id, scenario_version: m.cur.number, gait: plan.gait, gait_chosen: true, start: isoAt(plan.start), end: isoAt(plan.end), kind: 'DRAFT', assignment_id: null, memo: '', created_by: c.user.id, created_at: new Date().toISOString(), run_state: null, run_id: null, run_code: null, confirmed_by: null } : null} />}
    {view.at === 'main' && <Main c={c} m={m} mi={mi} plan={plan} route={route} go={setView} fix={fix} fixOff={fixOff} setFixOff={setFixOff}
      rehearseFix={(sid) => { m.setSel(sid); setPend(true); setView({ at: 'rehearse' }); }} />}
    {view.at === 'setup' && <Setup robots={c.robots} maps={setupMaps} cancel={c.cancel} p={plan} initialRobot={view.robot ?? plan.rid} close={main}
      make={(floor, robot, gait) => {
        keptMission.setupRobot = null;
        plan.setRid(robot);
        setView({ at: 'plan', id: '', floor, robot, gait });
      }} />}
    {view.at === 'plan' && <MissionPlan id={view.id} floor={view.floor} robot={view.robot} gait={view.gait} user={c.user} robots={c.robots} cancel={c.cancel} places={places}
      p={plan} jobs={m.jobs} scens={m.all} at={at} names={(id) => m.all?.find((y) => y.id === id)?.name} close={main} saved={(id) => { m.setSel(id); m.again(); }} rehearse={rehearse} />}
    {view.at === 'rehearse' && m.cur && <Rehearse x={m.cur} route={route} chosenMap={at} savedMapMismatch={!!at && !usesMap(m.cur, at) && !canUpdateToMap(m.cur, at)} robots={c.robots} user={c.user} cancel={c.cancel} p={plan} close={main}
      result={(run, robot) => setView({ at: 'result', run, robot })} />}
    {view.at === 'result' && m.cur && <Result x={m.cur} route={route} run={view.run} robot={c.robots.find((r) => r.id === view.robot)} user={c.user} cancel={c.cancel} close={main}
      again={() => setView({ at: 'rehearse' })} edit={() => setView({ at: 'plan', id: m.cur!.id, floor: route.floor, robot: '', gait: '' })}
      fix={pend && fix.items.length ? fix : null} applyFix={async () => { if (await fix.apply()) { setPend(false); main(); } }} />}
  </div>;
}

type List = ReturnType<typeof useMissionList> & { ready: boolean; retry: () => void; /** 화면 이름(자리 붙임) */ nm: (y: Pick<Scenario, 'id' | 'name'>) => string;
  /** 임무 → 배정된 로봇(ACTIVE · PENDING · GET /assignments) */ assigned: Record<string, string[]> };
/** 임무마다 배정된 로봇(목록 묶음 줄 「로봇 n」). 못 받으면 빈 표(오늘 일정 로봇만 셈) */
function useAssigned(cancel?: AbortSignal) {
  const [o, setO] = useState<Record<string, string[]>>({});
  useEffect(() => {
    let live = true;
    api.assignments(null, cancel).then((l) => { if (!live) return; const r: Record<string, string[]> = {};
      for (const a of l) if (a.scenario_id && (a.status === 'ACTIVE' || a.status === 'PENDING')) (r[a.scenario_id] ??= []).push(a.robot_id);
      setO(r); }, () => {});
    return () => { live = false; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return o;
}
/** 지도 카드 · 지도 고르기에 쓰는 승인 판(새 임무 Setup 과 같은 GET /map-versions/{id}). 받기 전 null */
function useVers(maps: Place[], cancel?: AbortSignal) {
  const [vers, setVers] = useState<Record<string, MapVersion | null>>({});
  const ids = maps.map((x) => x.floor.approved_version_id!).filter(Boolean);
  // 하나씩 차례로 받는다(TABFIX-1132 · 12/06): 17 판을 한꺼번에 보내면 서버 DB 자리(기본 15)를 임무 목록 · 오늘 일정과 다퉈 첫 화면이 10~23 s 늦었다
  useEffect(() => {
    let live = true;
    const todo = ids.filter((id) => !(id in vers));
    setVers((v) => ({ ...v, ...Object.fromEntries(todo.map((id) => [id, null])) }));
    void (async () => { for (const id of todo) { if (!live) return; await api.version(id, cancel).then((x) => setVers((v) => ({ ...v, [id]: x })), () => {}); } })();
    return () => { live = false; };
  }, [ids.join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  return vers;
}
/** 할 일 지점(시안 s1 목록 · 지도 번호 칩): 이름이 있고 할 일 단계가 있는 지점. 하나도 없으면 모든 지점 */
export const isStop = (w: { name?: string | null; mission_id: string }, jobs: Record<string, Mission>) => !!w.name && (jobs[w.mission_id]?.steps.length ?? 1) > 0;
/** 이 사람이 풀 수 없는 배정(남의 로봇 · 서버 403). 하나라도 있으면 「배정 풀고 삭제」 는 아무것도 풀지 않음 (img14 Codex) */
export const othersHeld = <A extends { robot_id: string }>(all: A[], mayFree: (robot: string) => boolean) => all.filter((a) => !mayFree(a.robot_id));
export function stopsOf<W extends { name?: string | null; mission_id: string }>(ws: W[], jobs: Record<string, Mission>) { const st = ws.filter((w) => isStop(w, jobs)); return st.length ? st : ws; }
/** 시안 아이콘(lucide 그대로) */
export const IC = {
  plus: <><path d="M5 12h14" /><path d="M12 5v14" /></>,
  flag: <path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528" />,
  check: <path d="M20 6 9 17l-5-5" />,
  warn: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4" /><path d="M12 17h.01" /></>,
  clock: <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>,
  play: <path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z" />,
  map: <><path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" /><path d="M15 5.764v15" /><path d="M9 3.236v15" /></>,
  robot: <><path d="M4 13h11l3-3h2v4l-2 1H5z" /><path d="M6 15l-1 4M10 15v4M14 15v4M17 15l1 4" /></>,
  bolt: <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />,
  mount: <path d="m8 3 4 8 5-5 5 15H2L8 3z" />,
  cube: <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>,
  arrow: <><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></>,
  list: <><path d="M3 5h.01" /><path d="M3 12h.01" /><path d="M3 19h.01" /><path d="M8 5h13" /><path d="M8 12h13" /><path d="M8 19h13" /></>,
  node: <><rect width="8" height="8" x="3" y="3" rx="2" /><path d="M7 11v4a2 2 0 0 0 2 2h4" /><rect width="8" height="8" x="13" y="13" rx="2" /></>,
  pin: <><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" /><circle cx="12" cy="10" r="3" /></>,
  grip: <><circle cx="9" cy="12" r="1" /><circle cx="9" cy="5" r="1" /><circle cx="9" cy="19" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="15" cy="5" r="1" /><circle cx="15" cy="19" r="1" /></>,
  wrench: <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z" />,
  doc: <><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /><path d="M14 2v5a1 1 0 0 0 1 1h5" /><path d="M10 9H8" /><path d="M16 13H8" /><path d="M16 17H8" /></>,
  x: <><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>,
  pause: <><rect x="14" y="3" width="5" height="18" rx="1" /><rect x="5" y="3" width="5" height="18" rx="1" /></>,
  battery: <><path d="M10 14v-4" /><path d="M22 14v-4" /><path d="M6 14v-4" /><rect x="2" y="6" width="16" height="12" rx="2" /></>,
};
export const Ic = ({ d, s = 16, style }: { d: ReactNode; s?: number; style?: React.CSSProperties }) => <svg className="ic" viewBox="0 0 24 24" style={{ width: `${s}px`, height: `${s}px`, ...style }} aria-hidden="true">{d}</svg>;
/** 칸 안 한 줄 안내(서버 값 없음 까닭 · 오류 · 빈 목록) */
export const Why = ({ children, alert, ...rest }: { children: ReactNode; alert?: boolean } & Record<`data-${string}`, unknown>) => <p className="lab u6-why" role={alert ? 'alert' : undefined} {...rest}>{children}</p>;
/** 쪽 넘김은 앱 한 가지(pageturn.tsx · 칸 맨 아래 가운데) */
export { Pager };
/** 0.1 km 단위(1 km 넘으면) · m */
export const dist = (m: number) => (m >= 1000 ? [(m / 1000).toFixed(2), 'km'] : [String(Math.round(m)), 'm']);

/** 경로 지도(시안 .map 의 .stage 자리): 서버 승인 판 위에 경로 · 지점 번호 · 접근 금지 구역 · 겹침. 사진 그림 자리에 실제 지도를 그린다 */
export function RouteStage({ x, route, rehearse, children, pick, pickAt, sel, still, hide, top, viewControls, tags, cam3, cam, bare, jobs, keep }: { /** 지점 이름표가 피할 자리(로봇 점 · 같은 화면 px) */ keep?: (rv: Route) => { x: number; y: number; w: number; h: number }[]; /** 카메라만(편집 지도 보기 v3k 뒤 2m · 로봇 시야): 지점 그림은 편집 그대로 */ cam?: Cam3; /** 할 일 이름 · 단계(지도 번호 칩: 할 일 지점만) */ jobs?: Record<string, Mission>; x?: Scenario; route: Route; rehearse?: boolean; children?: ReactNode;
  /** B4 임무 탭 첫 화면 카메라(위에서 본 · 기운 · 따라가기) */ cam3?: Cam3; /** 고른 임무 경로 · 번호를 그리지 않음(하루 모의 실행: 겹이 오늘 임무 길을 모두 그림) */ bare?: boolean;
  /** 칸 오른쪽 위에 층 칩이 있음(임무 탭 첫 화면): 3D 「전체 보기」 칩을 그 밑으로 */ tags?: boolean;
  /** 만들기 지도 보기의 조작 안내(시안 u6_5 아래 안내 줄 · W191: 시안에 없는 2D/3D 전환 · 처음 시점 단추는 뺌) */ viewControls?: boolean;
  /** 위에서 본 2D(TOP) 로만(W131 · 만들기 목록 보기 오른쪽): 3D 모형이 있어도 판 그림 · 썸네일 위에 번호 · 순서 선 */ top?: boolean;
  /** 작은 지도(u6_4 노드 오른쪽 아래): 시안처럼 그림만 · 확대 · 보기 · 축척 단추 없음 */ still?: boolean;
  /** 지도 칩으로 끈 층(u6_1 경로 · 구역) · 경로를 끄면 잇는 선만 숨기고 지점 번호는 둠 */ hide?: { route?: boolean; zone?: boolean };
  /** 지도 누름 → 지도 좌표(m) · 그 자리 화면 좌표(칸 안 px) · 우클릭인가 · 3D 면 그 표면 높이 z · 법선 위 성분(서버에 보내지 않고 들고만 있음). 편집기(u6_3 · u6_5)만 */
  pick?: (m: [number, number], at: [number, number], ctx: boolean, s?: { d3: boolean; z?: number; up?: number }) => void;
  /** 지점 누름(번호 · 그 자리 화면 좌표(칸 안 px)) */ pickAt?: (i: number, at: [number, number]) => void; sel?: number | null }) {
  const { v, vid, look, mapErr, retry, inNoGo, place, floor } = route;
  const svg = useRef<SVGSVGElement | null>(null);
  // 판에 3D 모형이 있으면 3D(missionsu6map3d) 위 겹에 같은 경로 · 지점 · 로봇. 못 그리면(404 · WebGL 없음) 그 판은 2D 로
  const [p3, setP3] = useState<Proj | null>(null);
  const [off3, setOff3] = useState<MapVersion | null>(null);
  // 임무 탭 첫 화면 「2D」 = 팀장이 정한 컬러 3D 탑뷰 렌더(지도 탭 층 그림과 같은 /map-renders · 팀장 12/03 22:30). 렌더가 없는 판만 3D 모형을 위에서 본 시점
  const topUrl = useRender(v?.id, 'top'), [topBig, setTopBig] = useState(true), topHref = topUrl ? (topBig ? topUrl.replace('.top.mini.', '.top.') : topUrl) : null;
  const flat = cam3?.view === 'top' && !!topHref;
  const can3 = !still && !top && has3D(v), failed3 = v != null && off3 === v;
  const use3 = can3 && !failed3;
  // 칸 안 css px(둥근 차림 자리): 무대가 scale 로 줄어 있으면 client px 를 그 칸의 css 크기로 되돌림(W130 · missionsu6map3d viewPx)
  const rel = (e: React.MouseEvent) => { const el = (e.currentTarget as Element).closest<HTMLElement>('.map, .stage, .pane'), b = el?.getBoundingClientRect();
    return (b && el ? viewPx(e.clientX, e.clientY, b, el.offsetWidth || b.width, el.offsetHeight || b.height) : [0, 0]) as [number, number]; };
  const [why3, setWhy3] = useState<{ t: string; n: number } | null>(null);
  // 2D 바탕 = 지도 컬러 탑뷰 렌더(/map-renders · 판 사각 가운데에 짧은 쪽을 맞춘 그림 · 렌더 README 틀). 목록에는 작은 판만 있어 큰 판을 먼저, 없으면 작은 판(팀장 12/03 12:07 「선 그림 말고 컬러 탑뷰」)
  useEffect(() => { if (!why3) return; const t = setTimeout(() => setWhy3(null), 3000); return () => clearTimeout(t); }, [why3]);
  useToast('mission-3d-pick', why3 ? <span data-pick-why data-tone="info">{why3.t}</span> : null);
  const hit = (e: React.MouseEvent, ctx: boolean) => {
    if (!pick || !v || !svg.current) return;
    if ((e.target as Element).closest('[data-pt]')) return;
    if (ctx) e.preventDefault();
    // 3D: 우클릭 = 그 픽셀 아래 표면(계단 윗면 · 지붕 거절 · goalpick 한 곳) · 모형 밖이면 바닥면. 좌클릭은 창을 띄우지 않음(받는 쪽이 ctx 로 가름)
    if (use3) {
      if (!p3) return;
      const s = viewPx(e.clientX, e.clientY, svg.current.getBoundingClientRect(), p3.w, p3.h), got = p3.pick?.(s);
      if (got && 'why' in got) { if (ctx) setWhy3((o) => ({ t: got.why, n: (o?.n ?? 0) + 1 })); else pick([NaN, NaN], rel(e), false, { d3: true }); return; }
      const m: [number, number] | null = got ? [got.x, got.y] : p3.from(s);
      if (m) pick(m, rel(e), ctx, { d3: true, z: got?.z, up: got?.up });
      return;
    }
    const [qx, qy] = toView(svg.current, e.clientX, e.clientY);
    pick(toMap(v, qx, qy), rel(e), ctx);
  };
  const line = rehearse ? '#4c9bff' : '#00c389';
  if (!x) return <Why>임무를 고르면 지도에 경로가 보입니다.</Why>;
  if (!vid) return <Why>{floor ? '이 임무의 층 지도를 지도 탭에서 승인하면 여기 그립니다.' : '만들기에서 지도에 지점을 찍으세요.'}</Why>;
  if (!v) return mapErr ? <p className="lab u6-why" role="alert">지도를 받지 못했습니다. {mapErr} <button type="button" className="btns" onClick={retry}>다시 시도</button></p>
    : <Why>지도를 불러오는 중…</Why>;
  /** 경로 · 지점(2D = 판 그림 px, 3D = 칸 화면 px) */
  // 이름표 칩 상자(점 위 가운데) · 겹치면 아래 → 한 칸 더 위 → 더 아래로 비킴(12/03 「주차장 앞」 · 「출하장 옆 (마지막 위치)」 겹침)
  const chipW = (t: string, r: number) => t.length * r * 0.92 + r * 2.6;
  // 좁은 구간(FIX-LIST 19 · MS17): 같은 자리를 다시 들르는 지점은 이름표 하나에 번호를 모음(「1·4」), 비킬 자리가 다 차면 그 이름표는 그리지 않음(점 · 번호 고리는 남음) — 이름표끼리 겹치지 않는다
  const chipDy = (rv: Route) => { const r = rv.r, named = rv.on.filter(({ w }) => isStop(w, jobs ?? {})), at = named.map(({ w }) => rv.px(w));
    const host = named.map((_, k) => { const j = at.findIndex((q, m) => m < k && Math.hypot(q[0] - at[k][0], q[1] - at[k][1]) < r * 0.8); return j; });
    const heads = named.map((_, k) => k).filter((k) => host[k] < 0), nos = new Map(heads.map((k) => [k, named.map((_, m) => m).filter((m) => m === k || host[m] === k).map((m) => m + 1)]));
    const base = heads.map((k) => { const [a, b] = at[k], cw = chipW(plainName(named[k].w.name) || '지점 00', r) + (nos.get(k)!.length - 1) * r * 1.1; return { x: a - cw / 2, y: b - r * 3.1, w: cw, h: r * 1.9 }; });
    const dys = unstack(base, [0, r * 4.3, -r * 2.2, r * 6.5, -r * 4.4, r * 8.7, -r * 6.6], true, keep?.(rv) ?? []);
    const out = new Map<number, { dy: number; nos: number[] } | null>(named.map(({ i }) => [i, null]));
    const boxes: typeof base = [];   // 그린 지점 이름표 자리: 로봇 이름표(RobotTags)가 비켜 놓음
    heads.forEach((k, h) => { if (!Number.isNaN(dys[h])) { out.set(named[k].i, { dy: dys[h], nos: nos.get(k)! }); boxes.push({ ...base[h], y: base[h].y + dys[h] }); } });
    return Object.assign(out, { boxes }); };
  const chipOn = (rv: Route) => !!cam3 && !(cam3.view === 'tilt' && cam3.follow != null && rv !== route);
  const boxesOf = (rv: Route) => (!bare && chipOn(rv) ? chipDy(rv).boxes : []);
  // 이름표는 모든 점 · 선 위 한 겹(뒤 지점의 점이 앞 이름표 글을 덮지 않게)
  const marks = (rv: Route) => { const dyOf = chipOn(rv) ? chipDy(rv) : null, chips: ReactNode[] = []; return bare ? null : <>
    {/* 금지 구역을 가로지르는 선은 그리지 않는다(돌아가는 길이 있으면 그 꺾은선 · 없으면 선 없이 「겹침」 안내만 · FIX-LIST 18) */}
    {!hide?.route && rv.segs.map((s, i) => !s.hit && <g key={i}><polyline points={segPts(s)} style={{ fill: 'none', stroke: 'rgba(255,255,255,.85)', strokeWidth: 7, strokeLinecap: 'round', strokeLinejoin: 'round' }} vectorEffect="non-scaling-stroke" />
      <polyline data-seg={i} data-detour={s.path ? '' : undefined} points={segPts(s)}
        style={{ fill: 'none', strokeLinejoin: 'round', stroke: line, strokeWidth: 4, strokeLinecap: 'round', strokeDasharray: rehearse ? '6 5' : undefined }} vectorEffect="non-scaling-stroke" /></g>)}
    {rv.on.map(({ w, i }) => { const [a, b] = rv.px(w), bad = inNoGo(w), r = rv.r;
      // 임무 탭 첫 화면(시안 s1 · s3): 할 일이 붙은(이름 있는) 지점만 번호 · 이름 칩, 꺾는 자리는 작은 점, 따라가는 지점은 점선 고리
      if (cam3) { const stop = (o: typeof w) => isStop(o, jobs ?? {}), named = stop(w), no = named ? rv.on.filter((o) => o.i <= i && stop(o.w)).length : 0, chip = named ? plainName(w.name) || `지점 ${no}` : '';
        const put = dyOf?.get(i), nos = put?.nos ?? [no], dy = put?.dy ?? 0, nw = r * 1.9 + (nos.length - 1) * r * 1.1, cw = chipW(chip, r) + nw - r * 1.9, gone = !!dyOf && !put;
        // 3D 따라가기(땅 높이 시점): 지금 지점 이름표만 · 먼 지점 이름표가 지평선에 겹쳐 쌓이지 않게(팀장 12/03 22:30 「좁은 곳에 여러 번호가 겹침」)
        const lone = cam3.view === 'tilt' && cam3.follow != null && rv !== route, mine = cam3.follow != null && cam3.pts?.[cam3.follow] === w;
        if (named && (lone ? mine : !gone)) chips.push(<g key={i} className="u6-ptchip" transform={`translate(${a - cw / 2} ${b - r * 3.1 + dy})`} data-chip-pt={i + 1} data-chip-dy={dy ? Math.round(dy) : undefined} data-chip-nos={nos.length > 1 ? nos.join('·') : undefined}>
            <rect width={cw} height={r * 1.9} rx={r * 0.95} style={{ fill: 'rgba(15,18,17,.86)', stroke: 'rgba(255,255,255,.18)', strokeWidth: 1 }} vectorEffect="non-scaling-stroke" />
            <rect x={r * 0.33} y={r * 0.33} width={nw - r * 0.66} height={r * 1.24} rx={r * 0.62} style={{ fill: '#00c389' }} />
            <text x={nw / 2} y={r * 1.27} fontSize={r * 0.85} fontWeight={800} textAnchor="middle" style={{ fill: '#0f1211', pointerEvents: 'none' }}>{lone ? no : nos.join('·')}</text>
            <text x={nw - r * 0.05} y={r * 1.3} fontSize={r * 0.95} fontWeight={700} style={{ fill: '#fff', pointerEvents: 'none' }}>{chip}</text></g>);
        return <g key={i} data-pt={i + 1} data-hit={bad || undefined} data-named={named || undefined}>
          {cam3.follow != null && cam3.pts?.[cam3.follow] === w && <circle cx={a} cy={b} r={r * 2} style={{ fill: 'none', stroke: '#fff', strokeWidth: 2, strokeDasharray: '4 4' }} vectorEffect="non-scaling-stroke" data-follow-ring />}
          <circle cx={a} cy={b} r={named ? r * 0.85 : r * 0.42} style={{ fill: '#fff', stroke: bad ? '#ff4d4f' : line, strokeWidth: named ? 3 : 2 }} vectorEffect="non-scaling-stroke" />
        </g>; }
      return <g key={i} data-pt={i + 1} data-hit={bad || undefined} aria-pressed={pickAt ? sel === i : undefined} onClick={pickAt ? (ev) => pickAt(i, rel(ev)) : undefined} style={pickAt ? { cursor: 'pointer' } : undefined}>
        {sel === i && <circle cx={a} cy={b} r={r * 1.9} style={{ fill: 'rgba(0,195,137,.22)', stroke: '#00c389', strokeWidth: 2.5 }} vectorEffect="non-scaling-stroke" />}
        <circle cx={a} cy={b} r={r} style={{ fill: '#fff', stroke: bad ? '#ff4d4f' : line, strokeWidth: 3 }} vectorEffect="non-scaling-stroke" />
        <text x={a} y={b + r * 0.38} fontSize={r * 1.05} fontWeight={800} textAnchor="middle" style={{ fill: '#1f2421', pointerEvents: 'none' }}>{i + 1}</text></g>; })}
    {chips.length > 0 && <g data-chips>{chips}</g>}
  </>; };
  /** 접근 금지 구역(지도 판 features.zones). 2D = 판 그림 px 그대로 다각형, 3D = 닫힌 테두리를 잘게 나눠 잘린 화면 토막(route.runs · screenline)으로 · 칠은 3D 장면의 빗금 면이 하므로 테두리만(B4.4) */
  const zones = (rz: Route, d3?: boolean) => !hide?.zone && v.features.zones.filter((z) => z.type === 'NO_GO').map((z, i) => {
    const st = { fill: '#e04a2f', fillOpacity: d3 ? 0 : 0.16, stroke: '#e04a2f', strokeWidth: 1.5, strokeDasharray: '4 3' }, title = <title>{`접근 금지 구역 ${z.name}`}</title>;
    if (!d3) return z.polygon.length >= 3 && <polygon key={i} data-nogo points={z.polygon.map((q) => rz.px({ x: q[0], y: q[1] }).join(',')).join(' ')} style={st} vectorEffect="non-scaling-stroke">{title}</polygon>;
    const ring = z.polygon.flatMap(([a, b], k) => { const [c, d] = z.polygon[(k + 1) % z.polygon.length]; return Array.from({ length: 12 }, (_, t) => ({ x: a + ((c - a) * t) / 12, y: b + ((d - b) * t) / 12 })); });
    const runs = z.polygon.length >= 3 ? rz.runs([...ring, ring[0]]) : [];
    return runs.length > 0 && <g key={i} data-nogo>{runs.map((r, k) => <polyline key={k} points={runPts(r)} style={st} vectorEffect="non-scaling-stroke" />)}{title}</g>; });
  const label = `${x.name || '임무'} 경로 · ${place ? floorName(place.floor.name) : '지도'}`;
  const camNow = cam3 ?? cam;
  const controls = viewControls && <>
    {/* 시뮬 보기(drive)는 아래 키 안내 줄을 시뮬 화면이 하나만 그림(조종 뷰와 같은 꼴 · mai 16:0x) */}
    {pick && (!use3 || p3) && !camNow?.drive && <div className="g dk u6-map-guide">
      {/* 키 안내 = 실제 키(walkKey · eyeKey 같은 표): W S 앞뒤 · A D 돌기 · ← → 옆(팀장 12/02 04:11 「A, D 는 좌회전 우회전, 우리 키보드 조작과 동일」). 뒤 2m 는 로봇을 따라만 가서 키 안내 없음 */}
      {use3 && !(camNow?.bot && camNow.view === 'rear') && <span data-walk-hint><kbd className="u6-kbd">W S</kbd> 이동 <kbd className="u6-kbd">A D</kbd> 돌기 <kbd className="u6-kbd">← →</kbd> 옆{camNow?.bot && camNow.view === 'eye' && <> · <span>끌어서 둘러보기</span></>}</span>}
      <span><kbd className="u6-kbd">우클릭</kbd> 이 자리에 할 일</span>
    </div>}
  </>;
  const frame2d = () => <MapFrame ref={svg} {...look} still={still} photo={v} at={{ right: 10, bottom: 10 }} role={pick ? 'application' : 'img'} aria-label={label} data-map data-mission-map data-top={top || undefined} className={`u6-stage${rehearse ? ' u6-reh' : ''}`}
    onClick={pick ? (e) => hit(e, false) : undefined} onContextMenu={pick ? (e) => hit(e, true) : undefined}>
    {topHref ? <image href={topHref} width={v.width} height={v.height} preserveAspectRatio="xMidYMid slice" onError={() => setTopBig(false)} data-top-render style={{ pointerEvents: 'none' }} />
      : <MapImage id={v.id} width={v.width} height={v.height} tint="#8d9590" />}
    {zones(route)}
    {marks(route)}
    <RouteView.Provider value={route}><ChipBoxes.Provider value={boxesOf(route)}>{children}</ChipBoxes.Provider></RouteView.Provider>
  </MapFrame>;
  if (use3) {
    const rv = p3 && route3(route, p3);
    // 반려 23:13 「빈 검은 칸 금지」: 3D 는 2D 컬러 탑뷰 아래에 늘 미리 띄워 둠(숨김) · 3D 를 눌러도 모형이 다 그려질 때까지 컬러 탑뷰를 그대로 보임
    const show2d = flat || (!!topHref && !!cam3 && !p3);
    return <><div style={{ position: 'absolute', inset: 0, visibility: show2d ? 'hidden' : undefined }} className={`u6-stage${rehearse ? ' u6-reh' : ''}`} data-map3d-pre={show2d || undefined}>
      <MissionMap3D v={v} nogo={!hide?.zone} factory={factoryFrame(v) || factoryDemo(place)} label={label} menu={!!pick} tags={tags} cam3={cam3 ?? cam} ready={setP3} off={() => { setOff3(v); setP3(null); }}>
      {rv && p3 && <svg ref={show2d ? undefined : svg} viewBox={`0 0 ${p3.w} ${p3.h}`} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} role={pick ? 'application' : 'img'} aria-label={label}
        data-map data-mission-map data-map3d onClick={pick ? (e) => hit(e, false) : undefined} onContextMenu={(e) => { e.preventDefault(); if (pick) hit(e, true); }}>
        {zones(rv, true)}{marks(rv)}{!show2d && <RouteView.Provider value={rv}><ChipBoxes.Provider value={boxesOf(rv)}>{children}</ChipBoxes.Provider></RouteView.Provider>}</svg>}</MissionMap3D>
    </div>{show2d && <div style={{ position: 'absolute', inset: 0 }} data-top-over>{frame2d()}</div>}{controls}</>;
  }
  return <>{frame2d()}{controls}</>;
}

/** 지도 칸 카메라 상태(B4): 처음 = 위에서 본 컬러 지도(2D 단추) · 임무를 누르면 기울어 경로로(3D) · 잠시 뒤 지점을 차례로 따라감 · 끌면 멈춤.
 *  rear · eye = 임무 지도 v3j(팀장 12/02 04:39 승인) 로봇 뒤 2m · 로봇 시야(mai 12/03 04:07: 임무를 고르지 않은 3D 는 뒤 2m 시작 · 고른 임무는 B4 경로 그대로 · 알약으로 뒤 2m → 로봇 시야) */
type CamState = { view: 'top' | 'tilt' | 'rear' | 'eye'; follow: number | null; stopped: boolean };
/** 3D 따라가기 한 지점에 머무는 시간(비행 1.6 ~ 3.4 초 + 그 자리 보기) */
export const FOLLOW_MS = 5200;
/** 할 일 지점마다 다가오는 방향(rad): 경로에서 그 지점 바로 앞 점(꺾는 자리 포함 · 같은 자리는 건너뜀) → 그 지점. 첫 지점은 다음 점 쪽을 봄 */
export function stopHeads(all: { x: number; y: number }[], stops: { x: number; y: number }[]): number[] {
  return stops.map((q) => {
    const k = all.indexOf(q);
    for (let j = k - 1; j >= 0; j--) { const a = all[j]; if (Math.hypot(q.x - a.x, q.y - a.y) > 0.5) return Math.atan2(q.y - a.y, q.x - a.x); }
    for (let j = k + 1; j < all.length && k >= 0; j++) { const b = all[j]; if (Math.hypot(b.x - q.x, b.y - q.y) > 0.5) return Math.atan2(b.y - q.y, b.x - q.x); }
    return 0;
  });
}
/** 시점 알약 글 = 지금 보는 쪽(로봇 탭 「앞 보기 · 뒤 보기」 단추와 같은 규칙) */
export const CAM_LABEL: Record<Exclude<CamState['view'], 'top'>, string> = { tilt: '경로', rear: '뒤 2m', eye: '로봇 시야' };
/** 알약을 누르면 갈 시점: 경로 · 로봇 시야 → 뒤 2m · 뒤 2m → 로봇 시야 */
export const camNext = (v: Exclude<CamState['view'], 'top'>) => (v === 'rear' ? 'eye' : 'rear');
/** 로봇 시야 키 안내(v3j 띠 · 로봇 탭 KEY_HINT 꼴) */
export const EYE_HINT: [string, string][] = [['방향키 W S', '이동'], ['A D', '돌기']];
/** 뒤 2m · 로봇 시야로 따라 볼 로봇: 고른 임무를 맡은 로봇(이 층에 있으면) → 이 층 첫 로봇. 이 층 자리가 없으면 null(알약 없음 · 3D 는 경로 시점) */
export function camBot(robots: Robot[], mine: Robot | undefined, floor: string) {
  const here = (r?: Robot): r is Robot => !!r && r.location?.floor_id === floor && r.location.x != null && r.location.y != null && Number.isFinite(r.location.x) && Number.isFinite(r.location.y);
  const r = here(mine) ? mine : robots.find(here);
  return r ? { id: r.id, name: r.name, floor, x: r.location!.x!, y: r.location!.y!, yaw: r.location!.yaw ?? 0 } : null;
}
export const SWAP_IC = <svg className="ic" viewBox="0 0 24 24" style={{ width: '14px', height: '14px' }} aria-hidden="true"><path d="m16 3 4 4-4 4" /><path d="M20 7H4" /><path d="m8 21-4-4 4-4" /><path d="M4 17h16" /></svg>;
/** 오른쪽 칸 새로 넣기(s4): 일정 빈 곳을 누르거나 임무를 끌어 놓은 로봇 · 빈 시간(분) */
type Ins = { robot: string; from: number; to: number; at: number };
export type MapInfo = { floor: string; place?: Place; maps: Place[]; vers: Record<string, MapVersion | null>; count: (floor: string) => MapCount; pick: (floor: string) => void };

/** u6_1 · u6_8 · u6_9 · B4 s1 ~ s5: 왼쪽 임무 목록(화면 높이 전체) · 가운데 지도(또는 지도 고르기) · 오른쪽 일정에 추가 · 새로 넣기 · 시작 전 점검 · 고장 재배정 · 아래 오늘 일정 */
function Main({ c, m, plan: p, route, go, fix, fixOff, setFixOff, rehearseFix, mi }: { c: MissionProps; m: List; plan: Plan; route: Route; go: (v: View) => void;
  fix: Fix; fixOff: boolean; setFixOff: (v: boolean) => void; rehearseFix: (scenario: string) => void; mi: MapInfo }) {
  const x = m.cur, [pick, setPick] = useState<string | null>(null), [hide, setHide] = useState<Hide>({});
  // 임무 넘김 알림(X9): 넘긴 뒤 머리줄 알림 섬에 한 장 · 10 초 뒤 내림
  const [handed, setHanded] = useState('');
  useEffect(() => { if (!handed) return; const t = setTimeout(() => setHanded(''), 10_000); return () => clearTimeout(t); }, [handed]);
  useToast('mission-handover', handed ? <span data-tone="ok" data-handover-note>{handed}</span> : null);
  const [dismissed, setDismissed] = useState<string | null>(null), [picking, setPicking] = useState(false), [ins, setIns] = useState<Ins | null>(null);
  const [cam, setCam] = useState<CamState>({ view: 'top', follow: null, stopped: false });
  const org = useOrgBusy(c.cancel);
  const showFix = !fixOff && fix.items.length > 0;
  // 방금 넣은 칸, 또는 오늘 일정에서 누른 칸 → 오른쪽 칸이 시작 전 점검(B4 s5 · 창 없음)
  const made = pick ?? (p.msg?.ok && p.made !== dismissed ? p.made : null);
  const slot = made ? p.slots?.find((y) => y.id === made) : undefined;
  const sx = slot?.scenario_id ? m.all?.find((y) => y.id === slot.scenario_id) : undefined, sr = slot ? c.robots.find((r) => r.id === slot.robot_id) : undefined;
  const rob = slot ? sr : c.robots.find((r) => r.id === p.rid);
  const unpick = () => { setPick(null); setDismissed(p.made); };
  const preWhy = !slot ? null : !sr ? PRE_NO_ROBOT : !sx ? PRE_NO_SCEN : null;
  useToast('mission-add', p.msg?.ok && x ? <span data-add-msg data-tone="ok"><Ic d={IC.check} s={20} style={{ color: '#00c389' }} />{p.msg.text}</span> : null);
  // 따라가기: 기운 뒤 2.6 초 · 지점마다 3.2 초 · 끝 지점 뒤 경로 전체로 돌아와 멈춤
  // 따라가는 차례는 할 일 지점만(시안 s3 「3/6 공정 F 서쪽 · 가스 측정」) · 꺾는 자리는 건너뜀
  const pts = stopsOf(route.on.map((o) => o.w), m.jobs), n = pts.length;
  useEffect(() => {
    if (cam.view !== 'tilt' || cam.stopped || !n) return;
    const t = setTimeout(() => setCam((k) => (k.follow == null ? { ...k, follow: 0 } : k.follow + 1 < n ? { ...k, follow: k.follow + 1 } : { ...k, stopped: true })), cam.follow == null ? 0 : FOLLOW_MS);
    return () => clearTimeout(t);
  }, [cam, n, x?.id]);
  // 임무를 고르면 자동으로 3D 로 넘어가 지점마다 그 자리를 봄(팀장 12/03 22:30 「자동으로 3D 로 넘어가서 … 좋거든」 · MS16 · FIX-LIST 10). 전체 경로는 「2D」
  const pick3 = { view: 'tilt', follow: null, stopped: false } as const;
  const select = (id: string) => { if (id !== x?.id) unpick(); setIns(null); m.setSel(id); setPicking(false); setCam(pick3); };
  const bot = has3D(route.v) ? camBot(c.robots, rob, route.floor) : null, near = !!bot && (cam.view === 'rear' || cam.view === 'eye');
  const heads = stopHeads(route.on.map((o) => o.w), pts);
  const cam3: Cam3 = { view: cam.view, pts, heads, follow: cam.view === 'tilt' ? cam.follow : null, stop: () => setCam((k) => ({ ...k, stopped: true })), bot: near ? bot : null };
  // 로봇 시점에서 그 로봇이 이 층을 떠나면 경로 시점으로(빈 3D 를 남기지 않음)
  useEffect(() => { if (!bot && (cam.view === 'rear' || cam.view === 'eye')) setCam({ view: 'tilt', follow: null, stopped: true }); }, [!!bot, cam.view]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 새로 넣기(s4): 빈 곳 누름 = 그 로봇 · 그 빈 시간. 끌어 놓은 임무가 있으면 그 임무를 바로 고름
  const insert = (robot: string, atMin: number, scen?: string) => {
    // 빈 시간은 지금(10 분 올림)부터: 지난 빈 곳을 누르면 아무 일도 없음(지난 시각에 넣지 않음)
    const now = Math.ceil(minOf(p.nowM) / 10) * 10, [a0, b] = gapAt(p.slots ?? [], robot, atMin), a = Math.max(a0, now); if (b - a < 10) return;
    unpick(); setIns({ robot, from: a, to: b, at: Math.max(a, Math.floor(atMin / 10) * 10) }); p.setRid(robot); if (!p.gait) p.setGait('start');
    const st = Math.max(a, Math.floor(atMin / 10) * 10);
    p.setStart(minText(st)); p.setEnd(minText(Math.min(b, st + 30)));
    if (scen) { m.setSel(scen); setCam({ view: 'top', follow: null, stopped: true }); }
  };
  useEffect(() => {   // 넣을 임무를 고르면 마감 = 시작 + 그 임무 «약» 분(10 분 칸 올림 · 빈 시간 안)
    if (!ins || !x) return; const d = roughMin(x, m.jobs, (p.gait || 'start') as Gait); if (d == null) return;
    const st = minOf(p.start); p.setEnd(minText(Math.min(ins.to, st + Math.ceil(d / 10) * 10)));
  }, [ins?.robot, ins?.at, x?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const insRobot = ins ? c.robots.find((r) => r.id === ins.robot) : undefined;
  // 팀장 12/02: 빈 칸에 「없음」 글 금지 · 기본 운행 모드 START → 쓸 수 있는 첫 로봇과 START 를 미리 골라 예상 끝 · 여유 · 끝 배터리가 바로 나오게
  // 임무를 고르면 마감 = 시작 + 그 임무 «약» 분(10 분 올림): 기본 마감 그대로면 「마감 넘음」 빨간 줄이 먼저 보였음
  useEffect(() => {
    if (slot || ins || !x) return; const d = roughMin(x, m.jobs, (p.gait || 'start') as Gait); if (d == null) return;
    p.setEnd(minText(Math.min(23 * 60 + 50, minOf(p.start) + Math.ceil((d + 1) / 10) * 10)));
  }, [x?.id, !!slot, !!ins]);   // eslint-disable-line react-hooks/exhaustive-deps
  const free0 = p.avail?.find((a) => a.state === 'FREE' || a.state === 'CHARGING')?.robot_id;
  useEffect(() => { if (slot) return; if (!p.gait) p.setGait('start'); if (!p.rid && free0) p.setRid(free0); }, [free0, p.rid, p.gait, !!slot]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 시작 전 점검(PreSide)이 열린 로봇을 머리줄 STOP · Space 대상으로(3fa827d9f 실기 정지 관문 · 예전 Preflight 창 자리)
  const preflightTarget = !showFix && slot && sr && sx ? sr.id : null;
  const setStopTarget = c.setStopTarget;
  useLayoutEffect(() => {
    if (!preflightTarget) return;
    setStopTarget?.(preflightTarget);
    return () => setStopTarget?.(null);
  }, [preflightTarget, setStopTarget]);
  return <>
    <List x={x} m={m} p={p} mi={mi} picking={picking} togglePick={() => setPicking((k) => !k)} select={select}
      mayFree={(rid) => c.user.role === 'ORG_ADMIN' || c.robots.find((r) => r.id === rid)?.owner === c.user.id} botName={(rid) => c.robots.find((r) => r.id === rid)?.name ?? '로봇'}
      edit={(id) => go({ at: 'plan', id, floor: route.floor, robot: p.rid, gait: p.gait })} add={() => go({ at: 'setup' })} />
    <div className="map" style={{ left: '388px', top: '80px', width: '1112px', height: '608px' }} aria-label="임무 지도">
      {picking ? <MapPick maps={mi.maps} cur={mi.floor} vers={mi.vers} count={mi.count} pick={(f) => { mi.pick(f); setPicking(false); setCam(pick3); }} close={() => setPicking(false)} /> : <>
      <div className="stage" style={{ inset: 0 }}><RouteStage x={x} route={route} hide={hide} cam3={cam3} tags={!!(route.v && (x || has3D(route.v)))} jobs={m.jobs} keep={(rv) => dotBoxes(near ? c.robots.filter((r) => r.id !== bot!.id) : c.robots, rv)}>
        <RobotTags robots={near ? c.robots.filter((r) => r.id !== bot!.id) : c.robots} route={route} />
        {rob && !(near && rob.id === bot!.id) && <RobotPill robot={rob} route={route} label={rob.name} />}
        {showFix && c.robots.filter((r) => r.status === 'ERROR' && r.id !== rob?.id).map((r) => <RobotPill key={r.id} robot={r} route={route} bad label={`${r.name} 정지 · 오류`} />)}</RouteStage></div>
      <Chips hide={hide} flip={(k) => setHide((h) => ({ ...h, [k]: !h[k] }))} busy={org.busy} />
      {route.v && (x || has3D(route.v)) && <div className="u6-tags">
        {/* 3D: 고른 임무가 있으면 B4 경로(따라가기) · 없으면 로봇 뒤 2m(이 층 로봇이 없으면 경로 시점) */}
        {has3D(route.v) && <span className="g seg2 u6-dim" role="group" aria-label="2D · 3D">{(['top', 'tilt'] as const).map((k) => { const on = k === 'top' ? cam.view === 'top' : cam.view !== 'top';
          return <button key={k} type="button" className={on ? 'on' : ''} aria-pressed={on} data-view={k === 'top' ? '2d' : '3d'}
            onClick={() => setCam({ view: k === 'top' ? 'top' : x || !bot ? 'tilt' : 'rear', follow: k === 'top' || !(x || !bot) || !n ? null : 0, stopped: k === 'top' })}>{k === 'top' ? '2D' : '3D'}</button>; })}</span>}
        {x && <FleetPill robots={c.robots} floor={route.floor} />}</div>}
      {/* 시점 알약(v3j · 로봇 탭 「앞 보기」 단추 꼴): 지금 보는 쪽 글 · 누르면 그 로봇 뒤 2m → 로봇 시야 → 뒤 2m */}
      {bot && cam.view !== 'top' && <button type="button" className="g dk u6-cam" data-cam-view={cam.view} aria-pressed={cam.view !== 'tilt'}
        aria-label={`${bot.name} · 지금 ${CAM_LABEL[cam.view]} · 누르면 ${CAM_LABEL[camNext(cam.view)]}`}
        onClick={(e) => { setCam({ view: camNext(cam.view as Exclude<CamState['view'], 'top'>), follow: null, stopped: true }); e.currentTarget.blur(); }}>
        {SWAP_IC}{near ? <><span translate="no">{bot.name}</span><i aria-hidden="true">·</i></> : null}{CAM_LABEL[cam.view]}</button>}
      {near && cam.view === 'eye' && <div className="g u6-khint" data-eye-hint><KeyLine><Hint h={EYE_HINT} /><span>끌어서 돌려 보기</span></KeyLine></div>}
      {fix.running && <div className="g dk rrun u6-rrun" data-live-run><Ic d={IC.robot} s={16} />실제 로봇 실행 중 <span className="lab">{fix.running}</span></div>}
      {x && <Stat x={x} route={route} est={p.est} jobs={m.jobs} gait={p.gait} />}
      {x && cam.view === 'tilt' && cam.follow != null && <FollowChip ws={pts} jobs={m.jobs} i={cam.follow} stopped={cam.stopped} go={(i) => setCam({ view: 'tilt', follow: i, stopped: true })} />}
      </>}
    </div>
    {showFix ? <Fix f={fix} close={() => setFixOff(true)} names={(id) => m.all?.find((y) => y.id === id)?.name} rehearse={rehearseFix} />
      : slot && sr && sx ? <PreSide key={slot.id} robot={sr} scen={sx} slot={slot} name={m.nm(sx)} all={(m.all ?? []).filter((y) => y.floor_ids[0] === sx.floor_ids[0]).map(m.nm)} user={c.user} cancel={c.cancel} close={unpick} place={route.place && sx.floor_ids[0] === route.place.floor.id ? route.place : undefined}
        showMap={() => { setHide((h) => ({ ...h, route: false, zone: false })); setCam({ view: 'top', follow: null, stopped: true }); }} onHanded={(t) => { setHanded(t); p.again(); }} />
      : <Side x={slot ? sx : x} robots={c.robots} p={p} slot={slot} ins={ins} insRobot={insRobot} m={m} pickScen={(id) => { m.setSel(id); setCam(pick3); }}
        cancelIns={() => setIns(null)} rehearse={() => go({ at: 'day' })} preWhy={preWhy} unpick={unpick} />}
    <Day robots={c.robots} p={p} names={(id) => { const y = m.all?.find((z) => z.id === id); return y && m.nm(y); }} fix={showFix ? fix : null} made={made} ins={ins} busy={hide.busy ? undefined : org.busy} floor={mi.floor} scens={m.all ?? []}
      insert={insert} blank={() => { unpick(); setIns(null); }} pick={(id) => {
        const scenario = p.slots?.find((entry) => entry.id === id)?.scenario_id;
        if (scenario) m.setSel(scenario);
        setIns(null); setPick(id);
      }} />
  </>;
}

/** s1 지도 오른쪽 위 「임무 중 2 · 대기 6」: 이 층 로봇의 지금 상태 수(관제 배지와 같은 판정 robotStatus 글) */
function FleetPill({ robots, floor }: { robots: Robot[]; floor: string }) {
  const here = robots.filter((r) => r.location?.floor_id === floor);
  if (!here.length) return null;
  const by = new Map<string, number>(); for (const r of here) { const t = robotStatus(r).text; by.set(t, (by.get(t) ?? 0) + 1); }
  return <span className="g pill" data-fleet-pill><i style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#00c389' }} />{[...by].map(([t, k], i) => <span key={t}>{i ? ' · ' : ''}<span>{t}</span> {k}</span>)}</span>;   // 상태 낱말은 제 글 마디(영어판 사전이 낱말을 바꿈 · 「대기 7」 이 한글로 남았음 · LIST 56)
}

/** 지도 칩으로 끈 층: 경로 · 구역(지도) · 혼잡 시간(아래 오늘 일정의 빗금 · 범례) */
type Hide = { route?: boolean; zone?: boolean; busy?: boolean };
/** 지도 위 칩(시안 경로 · 구역 · 혼잡 시간). 눌러 켜고 끔(켬 = .g · 끔 = .g.dk, 시안 u6_1 과 같은 꼴).
 *  혼잡 시간 = 조직 설정 busy_hours 의 오늘 요일 것(시각은 title · 누르면 오늘 일정 빗금을 켜고 끔 B4.4). 서버가 값을 주지 않으면(옛 서버) 잠근다 */
function Chips({ hide, flip, busy }: { hide: Hide; flip: (k: keyof Hide) => void; busy?: BusyHour[] }) {
  const today = busy?.filter((b) => b.day === DAY_KEYS[new Date().getDay()]);
  const chip = (k: keyof Hide, t: string, extra?: Record<string, string | boolean>) => <span className={`g${hide[k] ? ' dk' : ''}`} role="button" tabIndex={0} aria-pressed={!hide[k]} data-chip={k} {...extra}
    onClick={() => flip(k)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(k); } }}>{t}</span>;
  return <div className="chips" aria-label="지도 보기">
    {chip('route', '경로')}{chip('zone', '구역')}
    {/* 오늘 혼잡 시간이 0 이면 「없음」 대신 회색 칩 · 누르면 설정 › 현장 혼잡 시간(추가 단추) 으로(검증 3857a1f8 · 팀장 빈 칸 규칙) */}
    {today?.length ? chip('busy', `혼잡 시간 · 오늘 ${today.length} 번`, { title: today.map(busyText).join(' · '), 'data-busy': true })
      : today ? <a className="g dk" href="#/settings/crowd" title="설정 › 현장 혼잡 시간에서 추가" data-busy="0">혼잡 시간</a>
      : <span className="g dk" aria-disabled="true" title="혼잡 시간은 서버에 값이 없습니다" data-locked>혼잡 시간</span>}</div>;
}

/** 지도 아래 요약(길이 · 걷기 + 할 일 · 미리 확인) */
function Stat({ x, route, est, jobs, gait }: { x: Scenario; route: Route; est: Estimate | null; jobs: Record<string, Mission>; gait: string }) {
  const [n, u] = dist(x.est_distance_m), pr = route.pr, task = taskSeconds(x.waypoints, jobs), ck = routeCheck(x, route);
  // 서버 예상 전에는 같은 표(걷기 모드 속도 · 할 일 초)로 낸 «약» 값(「없음」 글 대신 · 팀장 12/02)
  const rough = !est && x.est_distance_m > 0 && task != null ? roughEst(x.est_distance_m, task, (gait || 'start') as Gait, '00:00') : null;
  return <div className="g dk stat" aria-label="경로 요약">
    <div><div className="lab">길이</div><span data-length>{x.est_distance_m > 0 ? <><b className="num">{n}</b> <small>{u}</small></> : <b className="num">계산 전</b>}</span></div>
    <div><div className="lab">걷기 + 할 일</div><span data-walk-task>{est ? <><b className="num">{mins(est.walk_s)} + {mins(est.task_s)}</b> <small>분</small><Guess e={est} /></> : rough ? <><small>약 </small><b className="num">{mins(rough.walk_s)} + {mins(rough.task_s)}</b> <small>분</small><SimMeasured /></> : <b className="num" style={{ fontSize: '15px' }}>계산 중</b>}</span></div>
    <div><div className="lab">미리 확인</div><b style={{ fontSize: '16px' }} className="row u6-check" data-check data-overlap={route.hits > 0 || undefined}>{!x.waypoints.length ? ck.text
      : ck.tone === 'wait' ? <span role="status">{ck.text}</span>
      : ck.tone === 'fail' ? <span className="bad" title={pr?.err}>{ck.text}</span>
      : <><span style={{ color: ck.tone === 'ok' ? '#00c389' : '#ff4d4f', display: 'flex' }}><Ic d={ck.tone === 'ok' ? IC.check : IC.warn} s={17} /></span>{` ${ck.text}`}</>}</b></div>
  </div>;
}

/** 할 일 이름이 자리 이름 그대로거나 그것으로 끝나면(「K-07 출하장 옆」 · 「출하장 옆」) 같은 정보: 지점 줄에 자리 이름을 다시 쓰지 않음 */
export const sameSpot = (job: string, spot?: string | null) => !!spot && (job === spot || job.endsWith(` ${spot}`));
/** 왼쪽 임무 목록(B4 s1 · 화면 높이 전체 열): 지도 카드(누르면 지도 고르기) · 임무 · 지점 찾기 · 고른 임무는 .mcard(할 일 번호 · 끝 동작 · 편집), 나머지는 .mrow(표지 · 자리 · 약 분 · 오늘 번).
 *  줄은 끌어서 오늘 일정 로봇 줄에 놓을 수 있다(s4 새로 넣기). 칸에 다 안 들어가면 쪽으로 넘김(스크롤 없음) */
function List({ x, m, p, mi, picking, togglePick, select, edit, add, mayFree, botName }: { botName: (robot: string) => string; /** 이 사람이 풀 수 있는 배정의 로봇(서버 규칙: 총괄 또는 그 로봇 담당 · 아니면 403) */ mayFree: (robot: string) => boolean; x?: Scenario; m: List; p: Plan; mi: MapInfo; picking: boolean; togglePick: () => void; select: (id: string) => void; edit: (id: string) => void; add: () => void }) {
  const [page, setPage] = useState(0), [q, setQ] = useState(''), box = useRef<HTMLDivElement>(null), [h, setH] = useState(1096);
  useEffect(() => { const el = box.current; if (!el || typeof ResizeObserver === 'undefined') return; const ro = new ResizeObserver(() => setH(el.clientHeight || 1096)); ro.observe(el); return () => ro.disconnect(); }, []);
  const ql = q.trim().toLowerCase();
  const found = !ql ? m.list : m.list.filter((y) => [m.nm(y), ...y.waypoints.map((w) => w.name ?? ''), ...y.waypoints.map((w) => m.jobs[w.mission_id]?.name ?? '')].some((t) => t.toLowerCase().includes(ql)));
  const today = (id: string) => (p.slots ?? []).filter((s) => s.scenario_id === id).length;
  // 같은 화면 이름(같은 지도 · 자리 · 꼬리) = 한 줄. 고른 판이 있으면 그 판이 줄의 얼굴 · 묶인 판 · 로봇 수는 줄 안 작은 글(자료는 그대로)
  const groups = groupSame(found, m.nm, (id) => (id === x?.id ? 2 : today(id) ? 1 : 0)), list = groups.map((g) => g.rep), idsOf = new Map(groups.map((g) => [g.rep.id, g.ids]));
  const bundle = (id: string) => { const ids = idsOf.get(id) ?? [id], rb = new Set(ids.flatMap((k) => [...(m.assigned[k] ?? []), ...(p.slots ?? []).filter((s) => s.scenario_id === k).map((s) => s.robot_id)]));
    return [ids.length > 1 ? `판 ${ids.length}` : '', rb.size ? `로봇 ${rb.size}` : ''].filter(Boolean).join(' · '); };
  const steps = x ? Math.min(x.waypoints.length, 5) : 0;
  // 칸 높이 - 머리(52) · 지도 카드(84) · 찾기(56) · 여백 = 줄 자리. 고른 카드(116 + 할 일 30 · 「그 밖 지점」 30) · 줄 69(12/03 화면에서 잼 · 옛 58 은 마지막 줄이 칸 밖으로 잘렸음)
  const room = h - 40 - 52 - 84 - 56 - (ql ? 36 : 0) - 52;   // 맨 아래 쪽 넘김(40 + 12) 자리
  const per = Math.max(1, Math.floor((room - (x && list.some((y) => y.id === x.id) ? 116 + steps * 30 + (x.waypoints.length > 5 ? 30 : 0) : 0)) / 69)) + (x ? 1 : 0);
  const shown = list.slice(page * per, page * per + per);
  const selectedIndex = list.findIndex((y) => y.id === x?.id);
  useEffect(() => { if (selectedIndex >= 0) setPage(Math.floor(selectedIndex / per)); }, [x?.id, per, selectedIndex]);
  useEffect(() => setPage(0), [ql, mi.floor]);
  const drag = (id: string) => (e: React.DragEvent) => { e.dataTransfer.setData('text/x-fh-scenario', id); e.dataTransfer.effectAllowed = 'copy'; };
  // 임무 삭제(팀장 12/06 img14 「삭제를 못 함」): 고른 카드의 「삭제」 → 한 줄 확인 → 휴지통으로(DELETE /scenarios/{id}) · 알림 줄 「되돌리기」 로 복원
  const [ask, setAsk] = useState(''), [gone, setGone] = useState<{ id: string; text: string; ok: boolean; held?: number } | null>(null), [dropping, setDropping] = useState(false);
  const drop = (id: string) => { setDropping(true);
    api.archivePlan('scenarios', id).then(() => { setDropping(false); setAsk(''); setGone({ id, text: '휴지통으로 옮겼습니다.', ok: true }); m.again(); },
      async (e: ApiFail) => { setDropping(false); setAsk(''); if (e.code === 'CANCELED') return;
        // 로봇 배정이 남아 서버가 거절(격리 DB 임무 123 중 45): 몇 개인지 세어 「배정 풀고 삭제」 를 같은 줄에 둠(실행 중 임무가 있으면 그대로 거절)
        const all = /배정/.test(e.message) ? (await api.assignments(null).catch(() => [] as Assignment[])).filter((a) => a.scenario_id === id && (a.status === 'ACTIVE' || a.status === 'PENDING')) : [];
        setGone({ id, text: all.length ? `이 임무에 로봇 배정 ${all.length} 개가 있어 바로 지울 수 없습니다.${heldBy(all)}` : `삭제하지 못했습니다. ${e.message}`, ok: false, held: othersHeld(all, mayFree).length ? 0 : all.length }); }); };
  // 남의 로봇 배정은 풀 수 없음(서버 403): 하나라도 있으면 아무것도 풀지 않고 까닭만(Codex 20:25 img14 · 일부만 풀리고 삭제는 실패하던 것)
  const heldBy = (all: Assignment[]) => { const other = othersHeld(all, mayFree); return other.length ? ` 그중 ${other.length} 개는 다른 담당 로봇(${[...new Set(other.map((a) => botName(a.robot_id)))].join(' · ')})이라 그 담당이나 총괄만 풀 수 있습니다.` : ''; };
  // 배정 풀고 삭제: 서버 한 거래(DELETE ?release_assignments=true). 도중에 담당이 바뀌어도 일부만 풀리지 않음(Codex 2차 img14)
  const freeDrop = async (id: string) => { setDropping(true);
    try { const mine = (await api.assignments(null)).filter((a) => a.scenario_id === id && (a.status === 'ACTIVE' || a.status === 'PENDING'));
      if (othersHeld(mine, mayFree).length) { setDropping(false); setGone({ id, text: `풀지 않았습니다.${heldBy(mine)}`, ok: false }); return; }
      await api.archivePlan('scenarios', id, undefined, true);
      setDropping(false); setAsk(''); setGone({ id, text: `휴지통으로 옮겼습니다. 배정 ${mine.length} 개도 함께 풀었습니다.`, ok: true }); m.again();
    } catch (e) { setDropping(false); const f = e as ApiFail; if (f.code === 'CANCELED') return;
      setGone({ id, text: f.code === 'FORBIDDEN' ? '다른 담당 로봇의 배정이 있어 아무것도 풀지 않았습니다. 그 담당이나 총괄만 풀 수 있습니다.' : `배정을 풀지 못했습니다. 아무것도 바뀌지 않았습니다. ${f.message}`, ok: false }); } };
  // 되돌리기: 서버가 함께 푼 배정도 되살림(담당이 바뀐 로봇 것은 남김) · 되살린 수를 다시 세어 보임
  const undrop = (id: string) => api.restore('scenario', id).then(async () => {
    const back = (await api.assignments(null).catch(() => [] as Assignment[])).filter((a) => a.scenario_id === id && a.status === 'ACTIVE').length;
    setGone({ id, text: back ? `임무와 배정 ${back} 개를 되돌렸습니다.` : '임무를 되돌렸습니다.', ok: true }); m.again(); },
    (e: ApiFail) => setGone({ id, text: `되돌리지 못했습니다. ${e.message}`, ok: false }));
  const n = mi.count(mi.floor);
  return <div ref={box} className="pane" style={{ left: '24px', top: '80px', width: '340px', bottom: '24px', padding: '20px 18px' }} aria-label="임무 목록">
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: '14px' }}><span className="ttl">임무</span>
      <span className="row" style={{ gap: '8px' }}>
        {/* 시안 png u6_1: 칠한 단추 (시안 html 의 .newm 은 테두리만이라 빼고 기본 .btnp) */}<button type="button" className="btnp" style={{ height: '38px', padding: '0 14px', fontSize: '14px' }} data-new-mission onClick={add}><Ic d={IC.plus} />새 임무</button></span></div>
    <MapCard place={mi.place} v={mi.place ? mi.vers[mi.place.floor.approved_version_id!] : null} missions={n.missions} robots={n.robots} stale={n.stale} none={n.none} open={picking} onClick={togglePick} />
    <label className="u6-find"><Ic d={<><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="임무 · 지점 찾기" aria-label="임무 · 지점 찾기" data-find /></label>
    {m.lost && <Why alert data-lost>주소의 임무를 찾을 수 없습니다. 지워졌을 수 있습니다 · 목록에서 고르세요.</Why>}
    {shown.map((y) => { const on = y.id === x?.id, k = (idsOf.get(y.id) ?? [y.id]).reduce((n, id) => n + today(id), 0), [d, u] = dist(y.est_distance_m), cd = nameIn(m.nm(y), m.list.map(m.nm)), dm = roughMin(y, m.jobs), bd = bundle(y.id);
      return on ? <div key={y.id} className="mcard" style={{ margin: '4px 0 8px' }} draggable onDragStart={drag(y.id)}>
        <button type="button" className="row" style={{ justifyContent: 'space-between', marginBottom: '4px', width: '100%', gap: '8px' }} aria-pressed data-mission={y.id} onClick={() => select(y.id)}>
          <span className="row" style={{ gap: '8px', minWidth: 0 }}><Code c={cd.code} /><b style={{ fontSize: '16px' }} className="u6-ellip">{cd.title}</b></span>{y.archived_at && <span className="lab" data-trash>휴지통</span>}
          <span className="mu2 num" style={{ fontSize: '13px' }} data-dur>{p.est ? `${mins(p.est.walk_s + p.est.task_s)} 분` : ''}</span></button>
        <div className="mmeta num" style={{ margin: '0 0 6px' }}>{[cd.tail, y.est_distance_m > 0 ? `${d} ${u}` : '', dm != null ? `${dm} 분` : '', k ? `오늘 ${k} 번` : ''].filter(Boolean).join(' · ')}{bd && <span className="u6-bundle" data-bundle>{bd}</span>}</div>
        {(() => { const st = stopsOf(y.waypoints, m.jobs);   // 할 일 지점만(지도 번호 칩과 같은 번호) · 없으면 모든 지점
          return <><ol aria-label={`${y.name} 할 일`}>{st.slice(0, 5).map((w, i) => { const job = jobTitle(m.jobs[w.mission_id]), wn = plainName(w.name), spot = sameSpot(job, wn) ? '' : wn;
            return <li key={i} className="step" data-step-no={i + 1}><b className={i === 0 ? 'on' : ''}>{i + 1}</b><span className="u6-ellip" title={spot ? `${job} · ${spot}` : job}>{job}</span>
            {isUpper(missionKind(m.jobs[w.mission_id])) && <span className="u6-code" data-upper style={{ marginLeft: '6px' }}>{UPPER_TAG}</span>}
            {spot && <span className="mu2 u6-ellip" style={{ marginLeft: 'auto', fontSize: '13px', flexShrink: 0, maxWidth: '45%' }}>{spot}</span>}</li>; })}</ol>
          {st.length > 5 && <div className="step mu2">그 밖 지점 {st.length - 5}</div>}</>; })()}
        <div className="step mu2" style={{ fontWeight: '600' }}><Ic d={IC.flag} /><span data-finish-mode={y.finish?.mode ?? 'STAY'}>{FINISH[y.finish?.mode ?? 'STAY']}</span>
          {!y.archived_at && <button type="button" className="btns u6-edit" style={{ marginLeft: 'auto' }} data-drop-mission onClick={() => setAsk(y.id)}>삭제</button>}
          <button type="button" className="btns u6-edit" style={y.archived_at ? undefined : { marginLeft: '6px' }} data-edit-mission onClick={() => edit(y.id)}>{y.archived_at ? '열기' : '편집'}</button></div>
        {ask === y.id && <div className="row" role="group" aria-label="삭제 확인" style={{ gap: '6px', marginTop: '6px', justifyContent: 'flex-end' }} data-drop-ask>
          <span className="lab" style={{ marginRight: 'auto' }}>휴지통으로 옮길까요?</span>
          <button type="button" className="btns u6-edit" onClick={() => setAsk('')} data-drop-no>취소</button>
          <button type="button" className="btnp u6-edit" disabled={dropping} onClick={() => drop(y.id)} data-drop-yes>{dropping ? '옮기는 중…' : '휴지통으로'}</button></div>}
      </div>
        : <button key={y.id} type="button" className="mrow u6-mrow2" aria-pressed={false} data-mission={y.id} onClick={() => select(y.id)} draggable onDragStart={drag(y.id)}>
          <div style={{ minWidth: 0 }}><div className="row" style={{ gap: '8px' }}><Code c={cd.code} /><span className="u6-ellip">{cd.title}</span>{y.archived_at && <span className="lab" data-trash> 휴지통</span>}</div>
            <div className="mmeta num row" style={{ gap: '8px' }}><span className="u6-mtxt">{[cd.tail, cd.area || `${y.waypoints.length} 지점${y.est_distance_m > 0 ? ` · ${d} ${u}` : ''}`].filter(Boolean).join(' · ')}</span>{bd && <span className="u6-bundle" data-bundle>{bd}</span>}</div></div>
          <span className="mu2 num u6-mrow-r" data-dur>{dm != null && <span>{dm} 분</span>}{k > 0 && <span>오늘 {k}</span>}</span></button>; })}
    {gone && <p className={`lab u6-why${gone.ok ? '' : ' bad'}`} role={gone.ok ? 'status' : 'alert'} data-drop-note>{gone.text}
      {gone.ok && gone.text.startsWith('휴지통') && <button type="button" className="btns" style={{ marginLeft: '8px', height: '30px', padding: '0 10px' }} onClick={() => undrop(gone.id)} data-drop-undo>되돌리기</button>}
      {!gone.ok && !!gone.held && <button type="button" className="btns" style={{ marginLeft: '8px', height: '30px', padding: '0 10px' }} disabled={dropping} onClick={() => freeDrop(gone.id)} data-drop-free>{dropping ? '푸는 중…' : '배정 풀고 삭제'}</button>}</p>}
    {ql && <Why data-find-why>{list.length ? `「${q.trim()}」 이 있는 임무 ${list.length} · 지점 이름 · 할 일로도 찾습니다` : `「${q.trim()}」 이 있는 임무 0 · 다른 말로 찾기`}</Why>}
    {m.ready && !m.list.length && !m.err && <div className="u6-empty" data-empty="mission"><EmptyArt kind="mission" w={240} /><b>{mi.place ? `${floorName(mi.place.floor.name)} 첫 임무 만들기` : '첫 임무 만들기'}</b><Why>새 임무를 눌러 만드세요</Why></div>}
    {!m.ready && !m.err && <Why>임무 목록을 불러오는 중…</Why>}
    {m.err && <p className="lab u6-why" role="alert">임무 목록을 받지 못했습니다. {m.err} <button type="button" className="btns" onClick={m.retry}>다시 시도</button></p>}
    <Pager n={list.length} per={per} at={page} go={setPage} label="임무 목록" />
  </div>;
}

/** 가용 한 줄 글: 바쁨 = 까닭 · 언제까지, 연결 전 · 끊김 = 관제 칩과 같은 판정(robotStatus) */
/** 일정에 고를 수 있는 로봇: 비었거나 충전 중 · 연결 전도 고름(일정은 앞으로의 일 · 시작 때 끊겨 있으면 서버가 MISSED ROBOT_OFFLINE 으로 남김, 팀장 15:54 「어떤 로봇이든 끝까지」) */
export const pickable = (a: RobotAvailability) => a.state === 'FREE' || a.state === 'CHARGING' || a.state === 'OFFLINE';
/** 로봇 줄 이름: 일정 응답의 robot_name · 비면 로봇 목록(GET /robots) 이름 (12/03 검증 A2.1: 이름 칸이 비어 상태 글만 보임) */
export const availName = (a: RobotAvailability, robots: Robot[]) => a.robot_name || robots.find((y) => y.id === a.robot_id)?.name || '';
export function stateText(a: RobotAvailability, robots: Robot[]) {
  // 바쁨 까닭이 임무 이름이면 표지만(「F-F 임무」 · 긴 자리 이름이 로봇 줄에서 잘리던 것 · 온 이름은 title)
  if (a.state === 'BUSY') { const c = a.busy_label ? codeOf(a.busy_label) : null; return `${c?.code ? `${c.code} 임무` : a.busy_label ?? STATE.BUSY}${a.busy_until ? ` · ${hm(a.busy_until)}까지` : ''}`; }
  if (a.state !== 'OFFLINE') return STATE[a.state] ?? a.state;   // MAINTENANCE 「점검」 · 모르는 state 는 값 그대로
  const r = robots.find((y) => y.id === a.robot_id);
  return r && !r.online ? robotStatus(r).text : STATE.OFFLINE;
}
const ROBOTS_PER = 2;   // MS43(11/29 05:24): 쓸 수 있는 로봇 칸은 최대 두 대 · 나머지는 맨 아래 쪽 넘김(Pager box)
/** 일정에 추가 로봇 목록(MS42 「그 시간에 쓸 수 있는 로봇만」 · FIX-LIST 다듬기 19 「연결 끊긴 K-07 이 나옴」): 연결이 끊긴 로봇(관제 칩 「끊김」)은 뺌.
 *  연결 전(한 번도 안 붙은 시뮬 · 시작 때 띄움)은 남김(팀장 15:54 「어떤 로봇이든 끝까지」) · 바쁜 · 점검 로봇은 시간표처럼 잠근 채 둠.
 *  이미 고른 로봇(로봇 탭 「임무 추가」 로 온 로봇 · MS50)은 상태와 상관없이 남김 */
export const shown = (avail: RobotAvailability[], robots: Robot[], rid?: string | null) => avail.filter((a) => {
  if (a.robot_id === rid || a.state !== 'OFFLINE') return true;
  const r = robots.find((y) => y.id === a.robot_id);
  return !(r && !r.online && r.status);
}).map((a, i) => ({ a, i, k: a.state === 'FREE' || a.state === 'CHARGING' ? 0 : a.state === 'OFFLINE' ? 2 : 1 })).sort((p, q) => p.k - q.k || p.i - q.i).map((o) => o.a);   // 고를 수 있게 붙은 로봇 먼저 · 연결 전은 뒤(MISSIONTAB-0608)

/** 오른쪽 일정에 추가(u6_1 · B4 s1 · s3 · s4): 시작 · 마감(누르면 10 분 칸) · 쓸 수 있는 로봇 · 걷기 모드 · 예상 끝 · 여유 · 끝 배터리 · 모의 실행 · 일정에 추가.
 *  새로 넣기(ins)면 그 로봇 · 빈 시간에 들어가는 임무 목록과 「K-02 일정에 넣기」 */
export const PRE_NO_ROBOT = '이 칸의 로봇이 로봇 목록에 없어 시작 전 점검을 열 수 없습니다. 볼 권한이 없거나 지워진 로봇일 수 있습니다.';
export const PRE_NO_SCEN = '이 칸의 임무를 임무 목록에서 찾지 못해 시작 전 점검을 열 수 없습니다.';
function Side({ x, robots, p, slot, ins, insRobot, m, pickScen, cancelIns, rehearse, preWhy, unpick }: { x?: Scenario; robots: Robot[]; p: Plan; slot?: ScheduleSlot; ins: Ins | null; insRobot?: Robot; m: List;
  pickScen: (id: string) => void; cancelIns: () => void; rehearse: () => void; preWhy?: string | null; unpick: () => void }) {
  const [page, setPage] = useState(0), [grid, setGrid] = useState(false);
  const english = useLang() === 'en';
  const can = !!x && !x.archived_at && !!p.rid && !!p.gait && p.ok && !!p.est && !p.late && !p.busy;
  const rid = slot ? slot.robot_id : p.rid, gait = slot ? slot.gait ?? '' : p.gait;
  const e = slot ? null : p.est, avail = shown(p.avail ?? [], robots, rid), sims = rehearsalSims(robots);
  const scheduledRobot = slot ? robots.find((r) => r.id === slot.robot_id) : undefined;
  const selectedIndex = avail.findIndex((a) => a.robot_id === p.rid);
  // 두 대 칸(MS43 「최대 2 대, 나머지는 옆으로 넘겨」): 넘길 것이 있으면 맨 아래 쪽 넘김(칸 높이 그대로 · 단추가 움직이지 않음)
  const robotsPer = ROBOTS_PER;
  useEffect(() => { if (selectedIndex >= 0) setPage(Math.floor(selectedIndex / robotsPer)); }, [selectedIndex, robotsPer]);
  useEffect(() => setGrid(false), [ins?.robot, ins?.at, slot?.id]);
  const availabilityPage = Math.min(page, Math.max(0, Math.ceil(avail.length / robotsPer) - 1));
  const cd = x ? nameIn(m.nm(x), m.list.map(m.nm)) : null;
  const heading = ins ? '새로 넣기 · 빈 곳을 누르거나 임무를 끌어 놓음' : slot ? (english ? 'Scheduled mission' : '등록된 일정') : '일정에 추가';
  const crowd = e ? busyOverlaps(e) : [];
  const busyLine = `혼잡 시간과 겹침 · ${crowd.map((b) => `${b.label} ${hm(b.start)}~${hm(b.end)}`).join(' · ')} · 그래도 넣을 수 있습니다`;
  // 예상 전 자리 글(「없음」 대신 · 팀장 12/02): 받는 중 · 못 받음 · 고를 것
  const wait = p.estErr ? '받지 못함' : !x ? '임무 고르기' : p.rid && p.gait ? '계산 중' : '로봇 고르기';
  const time = (k: 'start' | 'end') => (slot ? <span data-slot-time={k}>{hm(slot[k])}</span> : <TimeBox k={k} value={k === 'start' ? p.start : p.end} set={k === 'start' ? p.setStart : p.setEnd} />);
  // 새로 넣기: 그 빈 시간에 들어가는 임무(약 분 ≤ 빈 시간 · 이 지도 · 휴지통 뺌), 짧은 순
  const fit = ins ? m.list.filter((y) => !y.archived_at).map((y) => ({ y, d: roughMin(y, m.jobs, (p.gait || 'start') as Gait) })).filter((o) => o.d != null && o.d <= ins.to - Math.max(ins.at, minOf(p.start))).slice(0, 4) : [];
  const why = slot ? (preWhy ? <Why data-pre-why>{preWhy}</Why> : null)
    : p.past ? <Why alert data-past>지난 시각은 고를 수 없습니다. 지금({p.nowM}) 뒤로 시작을 고르세요.</Why>
    : !p.ok ? <Why alert>마감은 시작보다 뒤여야 합니다.</Why>
    : p.late && e ? <p className="lab u6-why bad mt-bad" role="alert" data-late>마감 넘음 · 예상 끝 {hm(e.eta)}</p>
    : p.msg && !p.msg.ok ? <Why alert data-add-msg>{p.msg.text}</Why>
    : !e ? (x && p.rid && p.gait && !p.estErr ? <Why data-add-why>예상을 받은 뒤에 넣을 수 있습니다.</Why>
      : <Why data-est-why>{p.estErr ? `예상을 받지 못했습니다. ${p.estErr}` : x ? '로봇과 걷기 모드를 고르면 예상이 나옵니다.' : '임무를 고르세요.'}</Why>)
    : !can && !p.busy ? <Why data-add-why>임무 · 시각 · 로봇 · 걷기 모드를 고르면 일정에 넣을 수 있습니다.</Why>
    // 까닭은 한 줄만(칸 높이 고정 · 스크롤바 금지 MISSIONTAB-0608): 혼잡 겹침이 있으면 그것, 없으면 배터리 안내
    : crowd.length > 0 ? <p className="lab u6-why" role="status" style={{ color: '#f2b705', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={busyLine} data-busy-overlap>{busyLine}</p>
    : e.end_battery_pct == null ? <Why data-bat-why>종료 시 배터리: 로봇 배터리 값을 받으면 계산</Why> : null;
  const flds = <div className="row" style={{ gap: '8px', marginTop: '14px' }}>
    <label className={`fld${grid ? ' u6-fld-on' : ''}`} onClick={() => !slot && !ins && setGrid(true)} data-fld="start"><div className="lab">시작</div><b className="num">{time('start')}</b></label>
    {ins ? <div className="fld" data-ins-gap><div className="lab">빈 시간</div><b className="num">{minText(ins.from)} ~ {minText(ins.to)}</b></div>
      : <label className={`fld${grid ? ' u6-fld-on' : ''}`} onClick={() => !slot && setGrid(true)} data-fld="end"><div className="lab">마감</div><b className="num">{time('end')}</b></label>}</div>;
  return <div className="pane u6-schedule-side" style={{ left: '1524px', top: '80px', width: '372px', height: '608px', padding: '20px' }} aria-label={heading} data-ins={ins ? ins.robot : undefined}>
    <div className="row" style={{ justifyContent: 'space-between' }}><div className="lab">{heading}</div>
      {slot && <button type="button" className="lab u6-link" data-unpick onClick={unpick}>새로 넣기 ›</button>}</div>
    <div className="ttl u6-schedule-name row" style={{ marginTop: '4px', gap: '8px' }} title={x?.name} data-side-name>{ins ? <span className="num"><span translate={insRobot ? 'no' : undefined}>{insRobot?.name ?? '로봇'}</span>{` · ${minText(Math.max(ins.at, minOf(p.start)))} 부터`}</span>
      : x ? <><Code c={cd!.code} /><span translate="no" className="u6-ellip">{cd!.title}</span></> : slot ? (english ? 'Mission unavailable' : '임무 확인 불가') : '임무를 고르세요'}</div>
    {flds}
    {ins ? <>
      <div className="lab" style={{ margin: '14px 0 8px' }}>이 빈 시간에 들어가는 임무</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }} aria-label="들어가는 임무">{fit.map(({ y, d }) => { const c2 = nameIn(m.nm(y), m.list.map(m.nm)), on = y.id === x?.id;
        return <button key={y.id} type="button" className={`rob${on ? ' on' : ''}`} aria-pressed={on} onClick={() => pickScen(y.id)} data-fit={y.id}><Code c={c2.code} /><span translate="no" className="u6-ellip">{c2.title}{c2.area && !c2.title.includes(' · ') ? ` · ${c2.area.split(' · ')[0]}` : ''}</span><span className="r num">{d} 분</span></button>; })}
        {!fit.length && <Why>더 긴 빈 곳을 누르면 들어가는 임무가 보입니다.</Why>}</div>
      {m.list.length > fit.length && fit.length > 0 && <div className="lab" style={{ marginTop: '6px' }}>{`더 긴 임무 ${m.list.length - fit.length} 개는 목록에서 끌어 놓으면 들어가는지 봅니다`}</div>}
    </> : grid && !slot ? <TimeGrid p={p} robotName={robots.find((r) => r.id === p.rid)?.name} busy={(p.slots ?? []).filter((y) => y.robot_id === p.rid)} close={() => setGrid(false)} /> : <>
      {/* 걷기 모드는 로봇 칸 위(MS43 「걷기 모드를 위로 올리고」) */}
      <div className="lab" style={{ margin: '10px 0 6px' }}>걷기 모드</div>
      {/* AME-2 도 고른다(lead 16:10 · W87). 모델 준비 전이면 서버가 확정 일정을 GAIT_NOT_READY 로 거절하고 그 글이 「일정에 넣지 못했습니다. …」 로 보인다 */}
      <div className="mseg" role="group" aria-label="걷기 모드">{MODES.map(([t, g]) => <button key={g} type="button" className={gait === g ? 'on' : ''} aria-pressed={gait === g} disabled={!!slot} data-mode={t} onClick={() => p.setGait(g)}>{t}</button>)}</div>
      <div className="row" style={{ margin: '10px 0 6px', justifyContent: 'space-between' }}><div className="lab">{slot ? (english ? 'Scheduled robot' : '일정의 로봇') : '이 시간에 쓸 수 있는 로봇'}</div>
</div>
      {slot ? <div className="rob on" data-scheduled-robot={slot.robot_id}><Ic d={IC.robot} /><span translate={scheduledRobot ? 'no' : undefined}>{scheduledRobot?.name ?? (english ? 'Unavailable' : '확인 불가')}</span>
        {scheduledRobot && <small>{KIND_NAME[robotKind(scheduledRobot)]}</small>}</div> :
      <div className={avail.length > ROBOTS_PER ? 'turn-box' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: '5px', height: avail.length > ROBOTS_PER ? `${(ROBOTS_PER + 1) * 44 + ROBOTS_PER * 5}px` : undefined }} aria-label="로봇">
        {avail.slice(availabilityPage * robotsPer, availabilityPage * robotsPer + robotsPer).map((a) => { const free = pickable(a), on = rid === a.robot_id;
          return <button key={a.robot_id} type="button" className={`rob ${on ? 'on' : free ? '' : 'off'}`} aria-pressed={on} data-robot={a.robot_id} data-state={a.state} disabled={!free || !!slot}
            title={a.state === 'BUSY' && a.busy_label ? a.busy_label : undefined} onClick={() => p.setRid(a.robot_id)}>
            <i style={{ width: '8px', height: '8px', borderRadius: '50%', background: on ? '#00c389' : '#5e6662' }} /><span translate="no">{availName(a, robots)}</span>
            <small>{KIND_NAME[robotKind(a)]} · {stateText(a, robots)}</small>
            {free ? <span className="r num">{a.battery_pct == null ? '받는 중' : `${Math.round(a.battery_pct)} %`}</span>
              : <span className="r mu2"><Ic d={IC.clock} /></span>}</button>; })}
        <Pager n={avail.length} per={robotsPer} at={availabilityPage} go={setPage} label="로봇" box />
        {p.avail && !avail.length && <Why>{p.avail.length ? '이 시간에 쓸 수 있는 로봇이 없습니다. 시간을 바꿔 보세요.' : '이 조직에 보이는 로봇이 없습니다.'}</Why>}
        {!p.avail && !p.availErr && p.ok && <Why>로봇 일정을 불러오는 중…</Why>}
        {p.availErr && <p className="lab u6-why" role="alert">로봇 일정을 받지 못했습니다. {p.availErr} <button type="button" className="btns" onClick={p.again}>다시 시도</button></p>}
      </div>}
    </>}
    {!slot &&
    <div className={`row u6-est${e ? '' : ' none'}`} style={{ marginTop: '8px', padding: '8px 4px', gap: '12px', justifyContent: 'space-between', borderTop: '1px solid var(--line)', whiteSpace: 'nowrap' }} aria-label="예상">
      <div><div className="lab">예상 끝</div><b className="num" style={{ fontSize: e ? '22px' : '15px' }} data-est="eta">{e ? hm(e.eta) : wait}</b></div>
      <div><div className="lab" title="다음 일정까지 여유">여유</div><b className={`num${e?.margin_s != null && e.margin_s < 0 ? ' bad mt-bad' : ''}`} style={{ fontSize: !e || e.margin_s == null || e.margin_s < 0 ? '15px' : '22px' }} data-est="margin">
        {!e ? wait : e.margin_s == null ? '하루 끝까지 여유' : e.margin_s < 0 ? '겹침' : <>{mins(e.margin_s)}<small className="mu2"> 분</small></>}</b></div>
      <div><div className="lab">종료 시 배터리</div><b className="num" style={{ fontSize: e && e.end_battery_pct != null ? '22px' : '15px' }} data-est="battery">{e && e.end_battery_pct != null ? <>{Math.round(e.end_battery_pct)}<small className="mu2"> %</small></> : e ? '모름' : wait}</b></div>
    </div>}
    {/* 세 값의 «추정 · 시뮬에서 잰 값» 은 한 줄로(값마다 붙이면 좁은 칸에서 줄이 꺾였음) */}
    {!slot && e && <div className="lab u6-est-src" style={{ margin: '-6px 0 0', padding: '0 4px' }}><Guess e={e} /></div>}
    <div className="u6-whyslot">{why}</div>
    <div className="row u6-schedule-actions">
      {slot ? <button type="button" className="btnp preflight" style={{ flex: '1', height: '52px', fontSize: '15.5px' }} data-preflight disabled><Ic d={IC.check} s={17} />시작 전 점검</button> : ins ? <>
        <button type="button" className="btns" style={{ flex: 'none', width: '118px', height: '52px', fontSize: '14.5px' }} onClick={cancelIns} data-ins-cancel>취소</button>
        <button type="button" className="btnp put" style={{ flex: '1', height: '52px', fontSize: '15.5px' }} disabled={!can} data-schedule-add onClick={p.add}>{p.busy ? '넣는 중…' : `${insRobot?.name ?? '로봇'} 일정에 넣기`}</button></> : <>
        <button type="button" className="btns" style={{ flex: 'none', width: '140px', height: '52px', fontSize: '14.5px' }} data-rehearse disabled={!x || !sims.length}
          title={!sims.length ? '모의 실행은 시뮬 로봇으로 돌립니다. 이 조직에 시뮬 로봇이 없습니다.' : undefined} onClick={rehearse} data-day-rehearse-open><Ic d={IC.play} />하루 모의 실행</button>
        <button type="button" className="btnp put" style={{ flex: '1', height: '52px', fontSize: '15.5px' }} disabled={!can} data-schedule-add onClick={p.add}>{p.busy ? '넣는 중…' : '일정에 추가'}</button></>}
    </div>
  </div>;
}

/** 시각 칸(HH:MM 24 시간). 시안 글꼴 그대로 보이게 브라우저 시각 고르개 대신 글 칸 · 다 쓴 값(00:00 ~ 23:59)만 넘긴다 */
function TimeBox({ k, value, set }: { k: 'start' | 'end'; value: string; set: (v: string) => void }) {
  const [d, setD] = useState(value);
  useEffect(() => setD(value), [value]);
  return <input className="num" type="text" inputMode="numeric" maxLength={5} pattern="[0-2][0-9]:[0-5][0-9]" {...{ [`data-${k}`]: '' }} aria-label={k === 'start' ? '시작(시:분)' : '마감(시:분)'}
    value={d} onChange={(ev) => { const v = ev.target.value; setD(v); if (/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) set(v); }} onBlur={() => setD(value)} />;
}

/** 일정 칸 막대 모양: 끝남 kd · 진행 중 kr · 예정(기본) · 작성 중 k2 · 배터리 교체 k3 · 점검 k5 · 겹침 kx · 재배정안 k4 */
//  실행이 끝난 칸(DONE · FAILED · SKIPPED · MISSED)은 칸 끝 시각이 지금 뒤여도 「끝남」 (MISSIONTAB-0608: 실패 칸이 진행 중 초록으로 보였음)
const SETTLED = new Set(['DONE', 'FAILED', 'SKIPPED', 'MISSED']);
const look = (s: ScheduleSlot, now: number) => (s.kind === 'DRAFT' ? 'k2' : s.kind === 'BATTERY_SWAP' ? 'k3' : (s.kind as string) === 'MAINTENANCE' ? 'k5' : Date.parse(s.end) <= now || (s.run_state && SETTLED.has(s.run_state)) ? 'kd' : Date.parse(s.start) <= now ? 'kr' : 'kp');
/** 한 로봇 · 한 임무에서 실패한 칸이 겹쳐 쌓이면(당번 채우기가 몇 초마다 다시 넣은 칸 · 운영 12/06 K-03 412 개) 반투명 막대가 수백 겹 포개져 하얗게 보였다.
 *  겹친 실패 칸은 한 막대(처음 시작 ~ 마지막 끝)로 묶고 몇 번인지는 title 에 둔다. 다른 칸은 그대로 */
export function stackFailed(slots: ScheduleSlot[]): (ScheduleSlot & { tries?: number })[] {
  const out: (ScheduleSlot & { tries?: number })[] = [], open = new Map<string, ScheduleSlot & { tries?: number }>();
  for (const s of [...slots].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    if (s.run_state !== 'FAILED') { out.push(s); continue; }
    const k = `${s.robot_id}:${s.scenario_id ?? ''}`, o = open.get(k);
    if (o && Date.parse(s.start) < Date.parse(o.end)) { o.tries = (o.tries ?? 1) + 1; if (Date.parse(s.end) > Date.parse(o.end)) o.end = s.end; continue; }
    const c = { ...s }; open.set(k, c); out.push(c);
  }
  return out;
}
const LEGEND: [string, React.CSSProperties][] = [['끝남', { border: '1px solid rgba(255,255,255,.14)' }], ['진행 중', { background: 'rgba(18,184,134,.42)', border: '1px solid #12b886' }],
  ['예정', { border: '1px solid rgba(255,255,255,.3)' }], ['작성 중', { border: '1px dashed #12b886' }], ['배터리 교체', { border: '1px solid rgba(255,255,255,.12)', background: 'rgba(255,255,255,.06)' }], ['점검', {}]];   // 점검 표지는 css k5 와 같은 규칙(data-leg)

/** 아래 오늘 일정(GET /schedule): B4 s1 · 이 지도 로봇 줄(일정이 없으면 모든 로봇) · 8 시간 / 하루 · 지금 선 · 혼잡 시간 빗금 · 막대 · 빈 곳 누름 = 새로 넣기 · 임무를 끌어 놓기 */
function Day({ robots, p, names, fix, made, pick, ins, insert, blank, busy, floor, scens }: { robots: Robot[]; p: Plan; names: (id: string) => string | undefined; fix: Fix | null; made: string | null; pick: (id: string) => void;
  /** 로봇 줄 밖 빈 곳(막대 아래) 누름 = 오른쪽을 「일정에 추가」 로(MS46 · FIX-LIST 다듬기 22) */ blank: () => void;
  ins: Ins | null; insert: (robot: string, atMin: number, scen?: string) => void; busy?: BusyHour[]; floor: string; scens: Scenario[] }) {
  const [now, setNow] = useState(() => new Date()), [page, setPage] = useState(0), [span8, setSpan8] = useState(true);
  const box = useRef<HTMLDivElement>(null), grid = useRef<HTMLDivElement>(null), [h, setH] = useState(464), [gw, setGw] = useState(1500);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  useEffect(() => { const el = box.current; if (!el || typeof ResizeObserver === 'undefined') return; const ro = new ResizeObserver(() => setH(el.clientHeight || 464)); ro.observe(el); return () => ro.disconnect(); }, []);
  useEffect(() => { const el = grid.current; if (!el || typeof ResizeObserver === 'undefined') return; const ro = new ResizeObserver(() => setGw(el.clientWidth || 1500)); ro.observe(el); return () => ro.disconnect(); }, []);
  const slots = p.slots ?? [];
  // 이 지도 일정만. 임무를 못 찾는 칸(지워짐 · 목록 밖)은 어느 지도인지 모르므로 숨기지 않고 보임(누르면 까닭 한 줄)
  // 지도 카드 「오늘 N 번 · 로봇 N」 과 같은 셈(MS45 · FIX-LIST 다듬기 21): 이 지도 임무 칸만 센다. 임무가 없는 칸(배터리 교체 · 점검)과 임무를 못 찾는 칸은
  // 어느 지도인지 모르므로 세지 않고, 이 지도 일정이 있는 로봇 줄에서만 그 로봇의 칸으로 보인다(누르면 까닭 한 줄)
  const scenOf = (id?: string | null) => (id ? scens.find((y) => y.id === id) : undefined);
  const onMap = (s: ScheduleSlot) => scenOf(s.scenario_id)?.floor_ids[0] === floor;
  // 진행 중 임무(u6_1): 일정 칸 없이 도는 실행(데모 하루 일과 · 바로 실행)은 로봇 목록 current_run 으로 알고, 시작 시각은 GET /runs/{id}/history.started_at.
  // 다른 지도 임무를 도는 실행은 이 지도 일정에 넣지 않음(임무를 못 찾는 실행은 그대로)
  const runHere = (r: Robot) => { const x = scenOf(r.run?.scenario_id); return !r.run?.scenario_id || !x || x.floor_ids[0] === floor; };
  const going = !p.slots ? [] : robots.filter((r) => r.run && runOn(r) && runHere(r) && !slots.some((x) => x.run_id === r.run!.id)), goKey = going.map((r) => r.run!.id).join(',');
  const [starts, setStarts] = useState<Record<string, string | null>>({});
  useEffect(() => {
    for (const r of going) { const id = r.run!.id; if (id in starts) continue;
      setStarts((o) => ({ ...o, [id]: null }));
      api.runHistory(id).then((hh) => setStarts((o) => ({ ...o, [id]: hh.started_at })), () => {}); }
  }, [goKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const runs = going.flatMap((r) => { const run = r.run!, st = starts[run.id]; if (!st) return [];
    const t0 = Date.parse(st), t = now.getTime(), { done, total } = run.progress, end = done > 0 && total > 0 && t > t0 ? Math.max(t, t0 + ((t - t0) * total) / done) : t;
    return [{ id: run.id, robot_id: r.id, name: run.scenario_name, start: st, end: new Date(end).toISOString(), done, total }]; });
  // 시각 눈금: 8 시간 = 지금 앞 6 시간 · 뒤 2 시간(시안 09 ~ 17 · 지금 15:30) · 하루 = 00 ~ 24
  const nh = hourOf(now.toISOString()), lo = span8 ? Math.max(0, Math.min(16, Math.floor(nh) - 6)) : 0, hi = span8 ? lo + 8 : 24;
  const HOURS = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i), span = hi - lo;
  const f = (iso: string) => (hourOf(iso) - lo) / span, at = f(now.toISOString());
  const X = (k: number) => `calc(78px + (100% - 112px) * ${k})`, W = (k: number) => `calc((100% - 112px) * ${k})`;
  const here = slots.filter(onMap), ids = new Set([...here.map((x) => x.robot_id), ...runs.map((x) => x.robot_id)]);
  const mapSlots = stackFailed(slots.filter((x) => onMap(x) || (ids.has(x.robot_id) && !scenOf(x.scenario_id))));
  const all = [...robots.filter((r) => !ids.size || ids.has(r.id)).map((r) => ({ id: r.id, name: r.name, bad: r.status === 'ERROR' })), ...[...ids].filter((id) => !robots.some((r) => r.id === id))
    .map((id) => ({ id, name: p.avail?.find((a) => a.robot_id === id)?.robot_name ?? '다른 로봇', bad: false }))].sort((a, b) => a.name.localeCompare(b.name));
  // 줄 높이 = 칸 높이에 맞춤(줄 32 ~ 46 px) · 다 안 들어가면 쪽으로
  // 다 안 들어가면 맨 아래 쪽 넘김(40 + 12) 자리를 비우고 쪽으로
  const fit = (room: number) => Math.max(3, Math.floor(room / 32)), body = h - 36 - 58 - 24, turn = all.length > fit(body) ? 52 : 0;
  const rowsPer = fit(body - turn), ROWS = Math.min(rowsPer, Math.max(1, all.length)), pitch = Math.min(46, Math.max(32, Math.floor((body - turn) / ROWS)));
  const rows = all.slice(page * ROWS, page * ROWS + ROWS), bh = Math.min(28, pitch - 6);
  const shown = (x: { start: string; end: string }) => f(x.end) > 0 && f(x.start) < 1;
  const clip = (a: number, b: number) => [Math.max(0, a), Math.min(1, b)] as const;
  const mapNames = scens.filter((y) => y.floor_ids[0] === floor).map((y) => names(y.id) ?? y.name);
  const px = (k: number) => k * Math.max(1, gw - 112);
  // 같은 줄 다른 막대(일정 · 진행 · 재배정안) 자리: 좁은 막대 글을 막대 밖 빈 곳에 둘 때 겹치지 않게
  const spans = (robot: string, self: string) => [...mapSlots.filter((y) => y.robot_id === robot && y.id !== self), ...runs.filter((y) => y.robot_id === robot)].map((y) => [f(y.start), f(y.end)] as const);
  const bar = (x: ScheduleSlot, top: number) => { const [a, b] = clip(f(x.start), Math.max(f(x.start), f(x.end))), clash = p.clash.includes(x.id) || !!fix?.items.some((i) => i.slot.id === x.id);
    // 막대 글 = 목록과 같은 제목(자리 붙임 · 첫 낱말로 줄이지 않음 · 12/02 b96284f3 「가스」 「게...」). 표지가 있으면 앞에
    const nm = x.scenario_id ? names(x.scenario_id) : undefined, ni = nm ? nameIn(nm, mapNames) : null;
    const label = slotLabel(x, () => (ni ? `${ni.code ? `${ni.code} ` : ''}${ni.title}` : undefined));
    // 글이 막대에 다 안 들어가면(지금 뒤 짧은 예정 칸) 막대 밖 같은 줄 빈 곳에 다 보임: 오른쪽 › 왼쪽 › 줄임표 › 표지만 › 없음(온 이름은 title)
    // 같은 줄 다음 막대가 이 막대 안에서 시작하면(겹친 칸 · 대신 맡기) 글 자리는 그 시작까지: 글끼리 겹쳐 그리지 않음(통합 1204b 임무 탭 반려 K-09 줄)
    const need = textPx(label) + 22, w = px(b - a), sp = spans(x.robot_id, x.id), gap = 8;
    const room = px(Math.min(b, ...sp.filter(([s]) => s > a && s < b).map(([s]) => s)) - a);
    const right = Math.min(1, ...sp.filter(([s]) => s >= b).map(([s]) => s)), left = Math.max(0, ...sp.filter(([, e]) => e <= a).map(([, e]) => e));
    const quiet = x.kind === 'BATTERY_SWAP' || (x.kind as string) === 'MAINTENANCE';
    const out: 'in' | 'r' | 'l' | 'cut' | 'code' | '' = quiet || w < 6 ? '' : need <= room ? 'in' : room < w ? (room >= 48 ? 'cut' : '')
      : px(right - b) >= need - 20 + gap ? 'r' : px(a - left) >= need - 20 + gap ? 'l' : room >= 48 ? 'cut' : ni?.code && textPx(ni.code) + 22 <= w ? 'code' : '';
    const text = out === 'in' ? label : out === 'cut' ? <span className="u6-bkcut" data-bk-cut style={{ maxWidth: `${Math.max(0, room - 12)}px` }}>{label}</span> : out === 'code' ? ni!.code! : out ? <span className="u6-bkout" data-bk-out={out} style={out === 'r' ? { left: `calc(100% + ${gap}px)` } : { right: `calc(100% + ${gap}px)` }}>{label}</span> : '';
    return <div key={x.id} className={`bk ${clash ? 'kx' : look(x, now.getTime())}${made === x.id ? ' u6-made' : ''}${out === 'r' || out === 'l' ? ' u6-bk-out' : ''}`} data-slot={x.id} data-kind={x.kind} data-conflict={clash || undefined} data-x={a} data-w={b - a}
      style={{ left: X(a), width: W(b - a), top: `${top}px`, height: `${bh}px`, lineHeight: `${bh - 2}px`, ...(x.scenario_id ? { cursor: 'pointer' } : {}) }} title={`${slotLabel(x, names)} · ${hm(x.start)}~${hm(x.end)} · ${KIND[x.kind]}${(x as { tries?: number }).tries ? ` · 실패 ${(x as { tries?: number }).tries} 번` : ''}`}
      {...(x.scenario_id ? { role: 'button', tabIndex: 0, onClick: (e: React.MouseEvent) => { e.stopPropagation(); pick(x.id); }, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(x.id); } } } : {})} aria-label={label}>{text}</div>; };
  const plans = fix?.items.flatMap((i) => (i.to ? [{ ...i.slot, id: `fix-${i.slot.id}`, robot_id: i.to }] : [])) ?? [];
  const loading = !p.slots && !p.dayErr, empty = !!p.slots && !mapSlots.length && !runs.length;
  // 누른 자리(그 줄 · 그 시각 분). 막대 · 칸 밖은 무시
  const minAt = (e: { clientX: number }) => { const g = grid.current!.getBoundingClientRect(), cw = grid.current!.clientWidth || g.width, k = g.width ? cw / g.width : 1, xx = (e.clientX - g.left) * k;
    return Math.round(((xx - 78) / (cw - 112)) * span * 60 + lo * 60); };
  const today = (busy?.filter((b) => b.day === DAY_KEYS[now.getDay()]) ?? []).slice().sort((a, b) => a.start.localeCompare(b.start));
  // 혼잡 이름표(눈금 줄 · 11.5 px): 빗금 왼쪽 + 6 px 부터 다음 혼잡 이름표(또는 칸 끝)까지 · 줄임 규칙 fitText(이름 + 시각 → 시각만 → 없음) · 이름표 밑 시각 눈금은 비움
  const bandL = today.map((b) => { const a = (minOf(b.start) / 60 - lo) / span, z = (minOf(b.end) / 60 - lo) / span; return z <= 0 || a >= 1 ? null : 78 + px(Math.max(0, a)) + 6; });
  const tags = today.map((b, k) => { const l = bandL[k]; if (l == null) return null; const nx = bandL.slice(k + 1).find((y) => y != null) ?? gw, t = fitText(busyTags(b), nx - l - 6 - 14, 11.5);
    return t ? { t, l, r: l + (textPx(t) * 11.5) / 13 + 14 } : null; });
  const underTag = (i: number) => { const hx = 78 + px(i / span) + 5; return tags.some((g) => g && hx < g.r && g.l < hx + 16); };
  const insBox = ins ? (() => { const r = rows.findIndex((y) => y.id === ins.robot); if (r < 0) return null; const a = (minOf(p.start) / 60 - lo) / span, b = (minOf(p.end) / 60 - lo) / span;
    return <div className="bk k2" data-ins-bar style={{ left: X(Math.max(0, a)), width: W(Math.max(0.01, Math.min(1, b) - Math.max(0, a))), top: `${30 + r * pitch}px`, height: `${bh}px`, lineHeight: `${bh - 2}px` }}>새로 넣기</div>; })() : null;
  return <div ref={box} className="pane tl" style={{ left: '388px' }} aria-label="오늘 일정">
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <span className="row" style={{ gap: '12px' }}><span className="ttl" style={{ fontSize: '18px' }}>오늘 일정</span>
        <span className="lab"><span data-day-robots>로봇 {ids.size} 대</span> · <span data-day-count>임무 {here.length + runs.length} 건</span></span></span>
      <span className="row lab" style={{ gap: '16px' }} data-legend>{LEGEND.map(([t, s]) => <span key={t} className="leg"><i style={s} data-leg={t === '점검' ? 'k5' : undefined} />{t}</span>)}
        {today.length > 0 && <span className="leg"><i className="u6-busyleg" />혼잡 시간</span>}
        {plans.length > 0 && <span className="leg"><i style={{ border: '1.5px dashed #4c9bff' }} />재배정안</span>}
        <span className="mseg u6-span" role="group" aria-label="일정 폭">{([[true, '8 시간'], [false, '하루']] as const).map(([k, t]) => <button key={t} type="button" className={span8 === k ? 'on' : ''} aria-pressed={span8 === k} onClick={() => setSpan8(k)} data-span={k ? '8h' : 'day'}>{t}</button>)}</span></span>
    </div>
    <div className="tlg" ref={grid} onClick={(e) => { if (!grid.current || (e.target as Element).closest('[data-slot],[data-run],[data-fix-plan]')) return;
        const yy = (e.clientY - grid.current.getBoundingClientRect().top) * ((grid.current.clientHeight || 1) / (grid.current.getBoundingClientRect().height || grid.current.clientHeight || 1));
        const r = rows[Math.floor((yy - 26) / pitch)]; if (r) insert(r.id, minAt(e)); else blank(); }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('text/x-fh-scenario')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={(e) => { const id = e.dataTransfer.getData('text/x-fh-scenario'); if (!id || !grid.current) return; e.preventDefault();
        const yy = (e.clientY - grid.current.getBoundingClientRect().top) * ((grid.current.clientHeight || 1) / (grid.current.getBoundingClientRect().height || grid.current.clientHeight || 1));
        const r = rows[Math.floor((yy - 26) / pitch)]; if (r) insert(r.id, minAt(e), id); }} data-day-grid>
      {today.map((b, k) => { const a = (minOf(b.start) / 60 - lo) / span, z = (minOf(b.end) / 60 - lo) / span; if (z <= 0 || a >= 1) return null; const [l, r] = clip(a, z), t = tags[k]?.t;
        return <div key={b.label + b.start} className="u6-busy" style={{ left: X(l), width: W(r - l) }} data-busy-band={b.label} data-busy-at={b.start}>{t && <span className="num">{t}</span>}</div>; })}
      {HOURS.map((hh, i) => <div key={hh} style={{ position: 'absolute', left: X(i / span), top: '0', bottom: '0', borderLeft: '1px solid rgba(255,255,255,.06)', fontSize: '12px', color: '#9aa19d', paddingLeft: '5px', pointerEvents: 'none' }} className="num u6-hour">{Math.abs(i / span - at) * span < (span8 ? 0.45 : 1.2) || underTag(i) ? '' : two(hh)}</div>)}
      {rows.map((r, k) => <div key={r.id} data-day-robot={r.id} style={{ display: 'contents' }}>
        <div style={{ position: 'absolute', left: '0', top: `${30 + k * pitch + (bh - 20) / 2}px`, fontSize: '14px', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '6px', ...(r.bad ? { color: '#ff4d4f' } : {}) }}><span translate="no">{r.name}</span>{r.bad && <Ic d={IC.warn} s={15} />}</div>
        {mapSlots.filter((x) => x.robot_id === r.id && shown(x)).map((x) => bar(x, 30 + k * pitch))}
        {runs.filter((x) => x.robot_id === r.id && shown(x)).map((x) => { const [a, b] = clip(f(x.start), f(x.end)), w = Math.max(0, b - a);
          return <div key={x.id} className="bk kr" data-run={x.id} data-x={a} data-w={w} style={{ left: X(a), width: W(w), top: `${30 + k * pitch}px`, height: `${bh}px`, lineHeight: `${bh - 2}px` }}
            title={`${x.name} · ${hm(x.start)}~${hm(x.end)} · 진행 중`} aria-label={`${x.name} ${x.done}/${x.total}`}>{w * 1500 < 40 ? '' : x.name}</div>; })}
        {plans.filter((x) => x.robot_id === r.id).map((x) => <div key={x.id} className="bk k4" data-fix-plan={x.id} style={{ left: X(f(x.start)), width: W(Math.max(0, f(x.end) - f(x.start))), top: `${30 + k * pitch}px`, height: `${bh}px` }}>{(x.scenario_id && names(x.scenario_id)) || '임무'}</div>)}
      </div>)}
      {insBox}
      {at >= 0 && at <= 1 && <>
        <div style={{ position: 'absolute', left: X(at), top: '22px', bottom: '0', width: '2px', background: '#12b886', pointerEvents: 'none' }} data-now />
        <div className="num" style={{ position: 'absolute', left: `calc(${X(at)} - 24px)`, top: '-2px', width: '50px', height: '22px', borderRadius: '7px', background: 'rgba(18,184,134,.18)', border: '1px solid #12b886', color: '#5ef0bf', fontSize: '12px', fontWeight: '700', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{hm(now.toISOString())}</div></>}
    </div>
    {loading || empty ? <div className="u6-dayempty" role={loading ? 'status' : undefined} data-empty={empty ? 'schedule' : undefined} style={{ left: at >= 0 && at < 0.5 ? '60%' : '22%' }}>
      <EmptyArt kind="schedule" w={132} />
      {loading ? <span>오늘 일정을 불러오는 중…</span> : <span>빈 곳을 누르거나 임무를 끌어 놓아 일정 넣기{!all.length && <small>로봇 탭에서 로봇을 등록하면 줄이 생깁니다.</small>}</span>}
    </div>
      : !all.length && <Why>로봇 탭에서 로봇을 등록하면 줄이 생깁니다.</Why>}
    {p.dayErr && <p className="lab u6-why" role="alert">오늘 일정을 받지 못했습니다. {p.dayErr} <button type="button" className="btns" onClick={p.again}>다시 시도</button></p>}
    <Pager n={all.length} per={ROWS} at={page} go={setPage} label="로봇 줄" />
  </div>;
}


/** 고장 로봇의 남은 일 다시 배정(u6_9). 고장 = 서버 상태 ERROR 인 로봇. 남은 일 = 오늘 일정에서 아직 끝나지 않은 그 로봇 칸(배터리 교체 · 실행 중 칸 뺌).
 *  받을 로봇 = 그 칸 시간에 GET /robots/availability 가 FREE 로 준 다른 로봇(처음 것, 직접 고르기로 바꿈). 바꾸기 = 새 칸 POST /schedule/slots 뒤 옛 칸 DELETE */
type FixItem = { slot: ScheduleSlot; free: RobotAvailability[]; to: string; battery: number | null };
export type Fix = ReturnType<typeof useReassign>;
function useReassign(robots: Robot[], p: Plan, cancel?: AbortSignal) {
  const bad = robots.filter((r) => r.status === 'ERROR'), badIds = bad.map((r) => r.id).join(',');
  const left = (p.slots ?? []).filter((s) => bad.some((r) => r.id === s.robot_id) && Date.parse(s.end) > Date.now() && s.kind !== 'BATTERY_SWAP' && s.scenario_id && !s.run_id);
  const key = left.map((s) => s.id).join(',');
  const [items, setItems] = useState<FixItem[]>([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!left.length) { setItems([]); return; }
    let live = true;
    Promise.all(left.map(async (slot) => {
      const free = (await api.availability(slot.start, slot.end, cancel).then((r) => r.items, () => [] as RobotAvailability[])).filter((a) => a.state === 'FREE' && !bad.some((r) => r.id === a.robot_id));
      return { slot, free, to: free[0]?.robot_id ?? '', battery: null } as FixItem;
    })).then((l) => live && setItems(l));
    return () => { live = false; };
  }, [key, badIds]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 받을 로봇의 끝 배터리 = 그 칸을 그 로봇 · 그 걷기 모드로 낸 예상(걷기 모드가 없는 칸은 예상을 못 낸다)
  const toKey = items.map((i) => `${i.slot.id}:${i.to}`).join(',');
  useEffect(() => {
    let live = true;
    items.forEach((i, k) => {
      if (!i.to || !i.slot.gait || !i.slot.scenario_id || i.slot.scenario_version == null) return;
      // 칸에 고르지 않은 걷기(gait_chosen 거짓)는 옮길 로봇의 기본 걷기로 예상 · 옮긴 칸도 그 로봇 설정을 따른다(팀장 12/04 04:23). 옛 서버(칸 없음)는 고른 것으로
      api.estimate({ scenario_id: i.slot.scenario_id, scenario_version: i.slot.scenario_version, robot_id: i.to, ...(chosenGait(i.slot) ? { gait: i.slot.gait } : {}), start: i.slot.start }, cancel)
        .then((e) => live && setItems((l) => l.map((y, j) => (j === k && y.to === i.to ? { ...y, battery: e.end_battery_pct } : y))), () => {});
    });
    return () => { live = false; };
  }, [toKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (id: string, to: string) => setItems((l) => l.map((y) => (y.slot.id === id ? { ...y, to, battery: null } : y)));
  const apply = async () => {
    setBusy(true); setMsg(null);
    let done = 0;
    for (const i of items.filter((y) => y.to)) {
      const s = i.slot;
      try {
        await api.addSlot({ robot_id: i.to, scenario_id: s.scenario_id, scenario_version: s.scenario_version, ...(chosenGait(s) ? { gait: s.gait } : {}), start: s.start, end: s.end, kind: s.kind }, crypto.randomUUID(), cancel);
        await api.dropSlot(s.id, cancel); done += 1;
      } catch (e) { setMsg({ ok: false, text: `${done ? `${done} 건은 바꿨고, ` : ''}${hm(s.start)} 칸을 바꾸지 못했습니다. ${(e as ApiFail).message}` }); setBusy(false); p.again(); return false; }
    }
    setBusy(false); setMsg({ ok: true, text: `남은 일 ${done} 건을 다시 배정했습니다.` }); p.again(); return true;
  };
  const running = robots.find((r) => !r.sim && r.status === 'RUNNING')?.name ?? '';
  return { bad, items, pick, apply, busy, msg, running };
}

/** 오른쪽 고장 칸(u6_9): 고장 로봇 · 남은 일 · 받을 로봇 · 끝 배터리 · 직접 고르기 · 바꾸기 */
export function Fix({ f, close, names, rehearse }: { f: Fix; close: () => void; names: (id: string) => string | undefined; rehearse: (scenario: string) => void }) {
  const [hand, setHand] = useState(false);
  const r = f.bad.find((b) => f.items.some((i) => i.slot.robot_id === b.id)) ?? f.bad[0];
  return <div className="pane" style={{ left: '1524px', top: '88px', width: '372px', height: '600px', padding: '20px' }} aria-label="남은 일 다시 배정" data-fix>
    <div className="row" style={{ gap: '8px', color: '#ff4d4f', fontSize: '13.5px', fontWeight: '800' }}><Ic d={IC.wrench} s={17} /><span translate="no">{r.name}</span> 고장{r.seenAt ? ` · ${r.seenAt.slice(0, 5)}` : ''}</div>
    <div className="ttl" style={{ marginTop: '6px' }}>남은 일 {f.items.length} 건 다시 배정</div>
    <div className="lab" style={{ marginTop: '6px', lineHeight: '1.5' }}>{robotStatus(r).text} 상태로 멈췄습니다. 오늘 남은 일을 그 시간에 비어 있는 로봇에게 나눠 맡깁니다.</div>
    {f.items.slice(0, 3).map((i) => { const to = i.free.find((a) => a.robot_id === i.to);
      return <div key={i.slot.id} style={{ marginTop: '12px', padding: '14px', borderRadius: '14px', border: '1.5px dashed rgba(159,182,255,.5)', background: 'rgba(159,182,255,.05)' }} data-fix-item={i.slot.id}>
        <div className="row" style={{ justifyContent: 'space-between' }}><b style={{ fontSize: '15px' }}>{(i.slot.scenario_id && names(i.slot.scenario_id)) || '임무'}</b><span className="num lab">{hm(i.slot.start)} ~ {hm(i.slot.end)}</span></div>
        <div className="row" style={{ gap: '8px', marginTop: '8px', fontSize: '14px', fontWeight: '700' }}><span className="mu2" style={{ textDecoration: 'line-through' }} translate="no">{r.name}</span><Ic d={IC.arrow} />
          {hand ? <FieldPick label="받을 로봇" value={i.to} onChange={(value) => f.pick(i.slot.id, value)}
            attrs={{ 'data-fix-picker': '' }} items={[{ value: '', label: '고르지 않음' },
              ...i.free.map((a) => ({ value: a.robot_id, label: <span translate="no">{a.robot_name}</span> }))]} />
            : <span style={{ color: '#4c9bff' }} data-fix-to>{to ? <span translate="no">{to.robot_name}</span> : '모든 로봇이 바쁨'}</span>}
          <span className="lab" style={{ marginLeft: 'auto' }}>{i.battery != null ? `끝에 배터리 ${batPct(i.battery)} %` : i.slot.gait ? '' : '걷기 모드를 고르면 예상'}</span></div></div>; })}
    {f.items.length > 3 && <Why>그 밖 {f.items.length - 3} 건은 바꾸기를 누르면 같은 방식으로 함께 바뀝니다.</Why>}
    {f.msg && <Why alert={!f.msg.ok} data-fix-msg>{f.msg.text}</Why>}
    <div className="row" style={{ position: 'absolute', left: '20px', right: '20px', bottom: '20px', gap: '8px' }}>
      <button type="button" className="btns" style={{ width: '118px', height: '52px', fontSize: '14.5px' }} aria-pressed={hand} onClick={() => setHand((h) => !h)} data-fix-hand>직접 고르기</button>
      <button type="button" className="btnp" style={{ flex: '1', height: '52px', fontSize: '15px' }} disabled={f.busy || !f.items.some((i) => i.to)} onClick={() => rehearse(f.items.find((i) => i.to)!.slot.scenario_id!)} data-fix-apply><Ic d={IC.play} />이 배정으로 모의 실행</button>
    </div>
    <div className="lab" style={{ position: 'absolute', left: '20px', right: '20px', bottom: '80px' }}>모의 실행이 통과해야 일정에 들어갑니다.</div>
    <button type="button" className="lab u6-link" style={{ position: 'absolute', right: '20px', top: '20px' }} onClick={close} data-fix-later>나중에</button>
  </div>;
}

/** 선택한 지도 판의 날짜·출처·접근 금지 구역 수 */
export const cardMeta = (v: MapVersion | null | undefined, english = false) => {
  if (!v) return null;
  const n = v.features?.zones?.filter((z) => z.type === 'NO_GO').length ?? 0;
  const source = tagOf(v)[1];
  return [dateOf(v), english ? (toEnglish(source) ?? source) : source, english ? `v${v.number}` : `판 ${v.number}`,
    ...(n ? [english ? `No-go zones: ${n}` : `출입 금지 ${n} 곳`] : [])].join(' · ');
};
/** u6_2 새 임무: 지도(승인 판이 있는 층) · 로봇(고른 시간 가용) · 걷기 모드를 고르고 «임무 만들기» */
function Setup({ robots, maps, cancel, p, initialRobot, close, make }: { robots: Robot[]; maps: Place[]; cancel?: AbortSignal; p: Plan; initialRobot: string; close: () => void; make: (floor: string, robot: string, gait: string) => void }) {
  const english = useLang() === 'en';
  const [floor, setFloor] = useState(''), [robot, setRobot] = useState(initialRobot), [gait, setGait] = useState<string>('start'), [mp, setMp] = useState(0), [rp, setRp] = useState(0);
  // 시안 u6_2 카드 작은 글 「11/24 스캔 · 판 3 · 출입 금지 1 곳」 · 기본 지도 판정에 쓰는 승인 판(모든 카드). 받기 전 · 못 받으면 옛 글(장소 · 건물)
  const [vers, setVers] = useState<Record<string, MapVersion | null>>({});
  // 기본 지도(팀장 12/02 14:30 A2): 큰 공장 1층 마당과 배관 = 관제 질감판과 좌표가 같은 판(factoryFrame) 또는 데모 공장 1층. 이름으로 고르지 않음. 없으면 첫 지도
  const factoryOf = (x: Place) => { const v = vers[x.floor.approved_version_id!]; return factoryDemo(x) || (!!v && factoryFrame(v)); };
  const f = floor || (maps.find(factoryOf) ?? maps[0])?.floor.id || '', avail = p.avail ?? [];
  useEffect(() => { p.setFloor(f); return () => p.setFloor(''); }, [f]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [no3, setNo3] = useState<string[]>([]);
  const isFree = pickable;
  // 로봇 탭에서 고른 로봇(initialRobot)은 지금 시간에 비어 있지 않아도 고른 채로 둔다 · 바쁘면 usePlan 이 비는 시간으로 옮긴다(12/02 A2 검증)
  const kept = (a: RobotAvailability) => !!initialRobot && a.robot_id === initialRobot;
  const r = avail.find((a) => a.robot_id === robot && (isFree(a) || kept(a)));
  const per = 6, selectedIndex = avail.findIndex((a) => a.robot_id === robot);
  const robotPage = Math.min(rp, Math.max(0, Math.ceil(avail.length / per) - 1));
  useEffect(() => { if (selectedIndex >= 0) setRp(Math.floor(selectedIndex / per)); }, [selectedIndex]);
  const shownIds = maps.map((x) => x.floor.approved_version_id!);
  useEffect(() => {
    for (const id of shownIds) if (!(id in vers)) {
      setVers((v) => ({ ...v, [id]: null }));
      api.version(id, cancel).then((x) => setVers((v) => ({ ...v, [id]: x })), () => {});
    }
  }, [shownIds.join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const MODE: Record<string, [string, string]> = { classic: ['Classic Mode', '기본 걷기. 평평한 바닥에서 가장 조용하고 매끄럽습니다.'], sport: ['Sports Mode', '빠른 걷기. 넓은 통로에서 걸리는 시간을 줄입니다.'], start: ['START Mode', '험지 걷기 (Foothold). 계단 · 경사 · 틈이 있는 길을 그대로 지납니다.'],
    ame2: ['AME-2 Mode', '학습한 정책으로 걷습니다.'] };
  const card = (x: Place, big: boolean) => { const on = x.floor.id === f, v = vers[x.floor.approved_version_id!];
    return <button key={x.floor.id} type="button" aria-pressed={on} data-setup-map={x.floor.id} onClick={() => setFloor(x.floor.id)} className="u6-mapcard"
      style={{ position: 'relative', borderRadius: '18px', overflow: 'hidden', ...(on ? { border: '1.5px solid rgba(0,195,137,.7)', boxShadow: '0 0 0 4px rgba(0,195,137,.12)' } : { border: '1px solid var(--line)' }), background: 'rgba(255,255,255,.03)' }}>
      <div style={{ height: big ? '356px' : '150px', position: 'relative', overflow: 'hidden' }}>{/* 큰 카드 370 → 356: 칸 맨 아래 쪽 넘김(52 px) 자리 */}
        {/* 지도 카드 = 위에서 내려다본 3D(Map3D still top · 공장은 관제 질감판 factory_kr, 팀장 12/02 「3D Top 뷰 컬러」). 모형이 없거나 못 그리면 썸네일 */}
        <SetupTop id={v?.id} big={big} field={!!v && fieldScan(v)}>{modelOf(v) && !no3.includes(v!.id) ? <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }} data-setup-3d><Map3D key={v!.id} v={v!} still top bright robots={[]} factory={factoryOf(x)} missing={() => setNo3((o) => [...o, v!.id])} /></div>
          : <Thumb id={x.floor.approved_version_id} v={v ?? undefined} className="u6-mapimg" overview={big} />}</SetupTop>
      </div>
      {on && <span style={{ position: 'absolute', right: '14px', top: '14px', color: '#00c389', width: '34px', height: '34px', borderRadius: '50%', background: 'rgba(12,15,20,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Ic d={IC.check} s={22} /></span>}
      <div style={{ padding: '14px 16px', textAlign: 'left' }}>
        <b className="u6-map-title" style={{ fontSize: '16px' }}><span translate="no">{x.site.name}{x.building.name !== x.site.name ? ` · ${x.building.name}` : ''}</span> · <span>{floorName(x.floor.name)}</span></b>
        <div className="lab" style={{ marginTop: '4px' }} data-setup-meta>{cardMeta(vers[x.floor.approved_version_id!], english) ?? (english ? 'Approved map' : '승인된 지도')}</div>
      </div></button>; };
  const first = maps.find((x) => x.floor.id === f), rest = maps.filter((x) => x.floor.id !== f).slice(mp * 2, mp * 2 + 2);
  const t0 = Math.floor(hm2h(p.start)) - 2;   // 시안: 고른 시각 앞뒤 2 시간(150px = 4 시간)
  return <>
    <div className="hdr"><span className="ttl" style={{ fontSize: '26px' }}>새 임무</span><span className="lab" style={{ marginLeft: '8px', fontSize: '14px' }}>{english ? 'Choose a map, robot and walking mode to create a mission.' : '지도 · 로봇 · 걷기 모드를 고르면 임무를 만들 수 있습니다'}</span>
      <span className="g dk chip" style={{ marginLeft: 'auto' }}><Ic d={IC.clock} s={17} />{p.start} ~ {p.end}<small data-setup-moved={p.moved || undefined}>{p.moved ? (english ? `Nearest free time for ${p.moved}` : <><span translate="no">{p.moved}</span> · 비는 가장 가까운 시간</>) : '이 시간에 맞춰 고릅니다'}</small></span></div>
    <div className="pane" style={{ left: '24px', top: '156px', width: '620px', bottom: '120px', padding: '22px' }} aria-label="지도">
      <div className="row" style={{ gap: '10px', marginBottom: '16px' }}><span style={{ color: '#00c389' }}><Ic d={IC.map} s={20} /></span><span className="ttl">지도</span></div>
      {first && card(first, true)}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginTop: '14px' }}>{rest.map((x) => card(x, false))}</div>
      {!maps.length && <Why>지도 탭에서 지도를 올리고 승인하면 여기서 고릅니다.</Why>}
      <Pager n={Math.max(0, maps.length - 1)} per={2} at={mp} go={setMp} label="지도" />
    </div>
    <div className="pane" style={{ left: '668px', top: '156px', width: '600px', bottom: '120px', padding: '22px' }} aria-label="로봇">
      <div className="row" style={{ gap: '10px', marginBottom: '6px' }}><span style={{ color: '#00c389' }}><Ic d={IC.robot} s={20} /></span><span className="ttl">로봇</span></div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: '14px' }}><span className="lab">{p.start} ~ {p.end} 에 비어 있는 로봇만 고를 수 있습니다</span></div>
      <div className="row lab num" style={{ margin: '-6px 0 6px' }}><span style={{ width: '304px' }} /><span style={{ width: '150px', display: 'flex', justifyContent: 'space-between' }}>{[0, 2, 4].map((k) => <span key={k}>{two((t0 + k + 24) % 24)}</span>)}</span></div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {avail.slice(robotPage * per, robotPage * per + per).map((a) => { const free = isFree(a), on = r?.robot_id === a.robot_id;
          return <button key={a.robot_id} type="button" className={`rob ${on ? 'on' : free ? '' : 'off'}`} style={{ height: '76px' }} disabled={!free && !on} aria-pressed={on} data-setup-robot={a.robot_id} onClick={() => setRobot(on ? '' : a.robot_id)}>
            <Ic d={IC.robot} s={20} /><div style={{ width: '250px', textAlign: 'left' }}><span translate="no">{availName(a, robots)}</span><small style={{ display: 'block', marginTop: '2px' }}>{robotKind(a) === 'sim' ? '실제 로봇 없이 화면 속에서만' : `${stateText(a, robots)}${a.battery_pct == null ? '' : ` · ${Math.round(a.battery_pct)} %`}`}</small></div>
            <Mini t0={t0} a={hm2h(p.start)} b={hm2h(p.end)} slots={(p.slots ?? []).filter((x) => x.robot_id === a.robot_id)} />
            <span className="r"><span className="u6-kind" data-kind={robotKind(a)}>{KIND_NAME[robotKind(a)]}</span></span></button>; })}
        {p.avail && !avail.length && <Why>이 조직에 보이는 로봇이 없습니다.</Why>}
        {!p.avail && <Why>{p.availErr ? `로봇 일정을 받지 못했습니다. ${p.availErr}` : '로봇 일정을 불러오는 중…'}</Why>}
      </div>
      <div className="row lab" style={{ gap: '10px', marginTop: '18px', lineHeight: '1.55', fontSize: '13.5px', padding: '14px 16px', borderRadius: '14px', background: 'rgba(255,255,255,.03)', border: '1px solid var(--line)' }}>
        <Ic d={IC.bolt} s={18} /><span>실제 · 데모 로봇을 고르면 임무를 만드는 동안 조종하는 대로 그 로봇이 움직입니다. 시뮬은 화면 속에서만 움직입니다 (모의 실행).</span></div>
      <Pager n={avail.length} per={per} at={robotPage} go={setRp} label="로봇" />
    </div>
    <div className="pane" style={{ left: '1292px', top: '156px', right: '24px', bottom: '120px', padding: '22px' }} aria-label="걷기 모드">
      <div className="row" style={{ gap: '10px', marginBottom: '16px' }}><span style={{ color: '#00c389' }}><Ic d={IC.mount} s={20} /></span><span className="ttl">걷기 모드</span></div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {(['classic', 'sport', 'start', 'ame2'] as const).map((g) => { const on = gait === g;
          return <button key={g} type="button" className="rob" aria-pressed={on} data-setup-gait={g} onClick={() => setGait(g)}
            style={{ height: 'auto', padding: '22px 20px', alignItems: 'flex-start', ...(on ? { borderColor: 'rgba(0,195,137,.55)', background: 'rgba(0,195,137,.09)' } : {}) }}>
            <span style={{ marginTop: '1px', color: on ? '#00c389' : '#9aa19d' }}><Ic d={IC.mount} s={19} /></span>
            <div style={{ flex: '1', textAlign: 'left' }}><b style={{ fontSize: '15.5px' }}>{MODE[g][0]}</b><div className="lab" style={{ marginTop: '5px', lineHeight: '1.5', fontSize: '13.5px' }}>{MODE[g][1]}</div>
              {GAIT_MEASURED && <div className="row" style={{ gap: '8px', marginTop: '12px', paddingTop: '12px', borderTop: '1px solid var(--line)' }}><span className="lab">예상 시간</span>
                {/* 새 임무라 경로가 없다 · 1 km 를 이 모드 표 속도(GAIT_TABLE · 시뮬 실측)로 걸은 «약» 시간. 로봇별 상한(시뮬 0.57)은 서버 예상 몫 */}
                <b style={{ fontSize: '15px' }} data-setup-est><span>1 km 에 약</span> <span className="num">{mins(1000 / GAIT_TABLE[g].speed_mps)}</span> <span>분</span></b><SimMeasured />
                <span className="lab" style={{ marginLeft: 'auto' }} data-setup-why>경로가 아직 없어 1 km 기준</span></div>}</div></button>; })}
      </div>
      <div className="row lab" style={{ position: 'absolute', left: '22px', right: '22px', bottom: '22px', gap: '10px', lineHeight: '1.55', fontSize: '13.5px', padding: '14px 16px', borderRadius: '14px', background: 'rgba(255,255,255,.03)', border: '1px solid var(--line)' }}>
        <Ic d={IC.clock} s={18} /><span>모드는 로봇이 서 있을 때만 바뀝니다. 임무 중에는 고른 모드로 끝까지 걷습니다.</span></div>
    </div>
    <div className="pane" style={{ left: '24px', right: '24px', bottom: '24px', height: '80px', display: 'flex', alignItems: 'center', gap: '18px', padding: '0 24px' }} aria-label="고른 것">
      <span className="row" style={{ gap: '10px', fontSize: '15px', fontWeight: '700' }}><Ic d={IC.map} s={18} />{first ? floorName(first.floor.name) : '지도 고르기'}<span className="mu2">·</span>
        <Ic d={IC.robot} s={18} />{r ? <><span translate="no">{availName(r, robots)}</span> {KIND_NAME[robotKind(r)]}</> : '로봇 고르지 않음'}<span className="mu2">·</span><Ic d={IC.mount} s={18} />{MODE[gait][0]}</span>
      <span className="lab row" style={{ gap: '6px' }}><Ic d={IC.cube} />물리 계산 MuJoCo</span>
      <button type="button" className="btns" style={{ marginLeft: 'auto', width: '120px', height: '50px', fontSize: '14.5px' }} onClick={close} data-setup-close>닫기</button>
      <button type="button" className="btnp start" style={{ width: '220px', height: '50px', fontSize: '15.5px' }} disabled={!first} data-setup-make onClick={() => make(f, r?.robot_id ?? '', gait)}>임무 만들기<Ic d={IC.arrow} s={17} /></button>
    </div>
  </>;
}

const hm2h = (t: string) => { const [h, m] = t.split(':').map(Number); return h + m / 60; };
/** 시안 u6_2 로봇 줄의 작은 시간표: 고른 시간대(초록 테두리)와 그 로봇의 오늘 일정 칸(GET /schedule) · 150px = 4 시간 */
function Mini({ t0, a, b, slots }: { t0: number; a: number; b: number; slots: ScheduleSlot[] }) {
  const K = 37.5, x = (h: number) => Math.max(0, Math.min(150, (h - t0) * K));
  return <span style={{ position: 'relative', width: '150px', height: '20px', borderRadius: '5px', background: 'rgba(255,255,255,.05)', flex: 'none' }} aria-hidden="true" data-mini>
    <i style={{ position: 'absolute', left: `${x(a)}px`, width: `${Math.max(2, x(b) - x(a))}px`, top: 0, bottom: 0, border: '1.5px solid #00c389', borderRadius: '4px', zIndex: 1 }} />
    {slots.map((y) => { const l = x(hourOf(y.start)), w = x(hourOf(y.end)) - l; return w > 0 ? <i key={y.id} style={{ position: 'absolute', left: `${l}px`, width: `${w}px`, top: '4px', bottom: '4px', borderRadius: '3px', background: '#5e6662' }} /> : null; })}
  </span>;
}

/** 시안 u6_1 지도 위 「● K-01 관제실 대기」: 일정 칸에서 고른 로봇의 지금 자리(실시간 state.location, 그 층일 때만) */
export function RobotPill({ robot, route, label, bad }: { robot: Robot; route: Route; label: string; /** 시안 u6_9 고장 로봇: 빨간 점 · 빨간 글 */ bad?: boolean }) {
  const tone = bad ? '#e04a2f' : '#00c389';
  const l = useLive(robot.id), at = l.state?.location, rv = useRouteView(route);   // 3D 겹이면 화면 투영 자리
  // 이름 뒤 상태 글(「 비어 있음」 · 「 정지 · 오류」)은 따로 한 마디라 영어판 사전이 바꾼다(GATE 6dfb9a64 · 이름은 그대로) · 너비도 보이는 글로
  const rest = label.startsWith(robot.name) ? label.slice(robot.name.length) : null, english = useLang() === 'en';
  if (!rv.v || !at || at.x == null || at.y == null || at.floor_id !== rv.floor) return null;
  const shown = rest != null && english ? robot.name + (toEnglish(rest) ?? rest) : label;
  const [a, b] = rv.px({ x: at.x, y: at.y }), r = rv.r, fs = r * 1.05, w = shown.length * fs * 0.95 + r * 2.6, h = r * 2.2;
  return <g data-robot-pill={robot.id} style={{ pointerEvents: 'none' }}>
    <circle cx={a} cy={b} r={r} style={{ fill: bad ? tone : '#fff', stroke: bad ? '#fff' : tone, strokeWidth: 3 }} vectorEffect="non-scaling-stroke" />
    <rect x={a - w / 2} y={b - r * 4.2} width={w} height={h} rx={h * 0.3} style={{ fill: 'rgba(255,255,255,.85)', stroke: 'rgba(255,255,255,.95)' }} />
    <circle cx={a - w / 2 + r * 1.1} cy={b - r * 4.2 + h / 2} r={r * 0.32} style={{ fill: tone }} />
    <text x={a - w / 2 + r * 1.8} y={b - r * 4.2 + h / 2 + fs * 0.36} fontSize={fs} fontWeight={700} style={{ fill: bad ? tone : '#1f2421' }}>{rest == null ? label : <>{robot.name}<tspan>{rest}</tspan></>}</text></g>;
}

/** 새 임무 지도 카드 바탕 = /map-renders 컬러 탑뷰(팀장 12/02 14:30 「3D Top 뷰로 찍힌 컬러 지도」 · 12/03 12:07). 렌더 없는 판만 지금 그림(children) */
// img6(팀장 12/06): 지도 탭 층 줄과 같은 보정 Top 렌더를 자르지 않고 통째로(cover 는 2층 · 지붕 · 공동구를 잘라 다른 그림처럼 보였음)
// 실측 판(현장 스캔)은 그림 둘레 흰 바탕만 카드 톤으로(useDarkBg · 조정 12/07 00:49 공개 final9e 「흰 바탕」) · 크기 · contain 그대로
export function SetupTop({ id, big, field = false, children }: { id?: string; big: boolean; field?: boolean; children: ReactNode }) {
  // 카드는 그림만(시작점 · 경로를 얹지 않음) = 층 줄과 같은 목록 전용 thumb(실측 = 후처리 보정 점 Top · 팀장 12/06 「새 임무 지도 썸네일은 보정해 얻은 깔끔한 Top」)을 먼저, 없으면 top. 임무 2D 바탕은 top 그대로
  const cut = useRender(id, 'thumb'), top1 = useRender(id, 'top'), top0 = cut === null ? null : cut ?? top1, [bad, setBad] = useState(false);
  const top = useDarkBg(top0 && big ? top0.replace(/\.(top|thumb)\.mini\./, '.$1.') : top0, field);
  if (top0 === null || (top0 && top === null)) return null;
  return top && !bad ? <img className="u6-mapimg" src={top} alt="" data-render="top" data-render-bg={field ? 'dark' : undefined} style={{ objectFit: 'contain', background: cut ? '#111' : 'rgba(255,255,255,.04)' }} onError={() => setBad(true)} /> : <>{children}</>;
}

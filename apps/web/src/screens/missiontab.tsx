// 임무 탭(W2 · U6-01 · U6-03 · U6-05 · 시연 판 u6_1): 왼쪽 임무 목록 · 가운데 지도 경로 · 오른쪽 일정 칸 · 아래 오늘 일정.
// 임무 = 서버 «시나리오»(지점 + 지점마다 할 일 + 끝 동작). 목록·할 일·경로·금지 구역 겹침·미리 확인·로봇은 이미 있는 자료로 채운다.
// 일정 · 가용 · 예상은 서버 계약(#531: GET /schedule · /robots/availability · POST /estimates · /schedule/slots)을 그대로 쓴다. 출처(estimate_source)가 시뮬 실측(SIM_MEASURED)이면 값 옆 「시뮬에서 잰 값」.
// 걷기 모드는 예상 · 일정 본문에만 들어가고 로봇에 보내지 않는다(#525 전). 모의 실행(예행)은 다음 단계라 회색.
// 지금 실행(오른쪽 칸 위): 이 임무가 배정된 로봇마다 실행 · 일시정지 · 이어 가기 · 취소(missionrun.tsx · 05 §6.5 서버 길).
// 짜기(새 임무 · 편집)는 시뮬 탭과 같은 ScenarioEdit(목록 ↔ 노드)를 이 탭 안에서 연다. STOP 은 App 머리줄 그대로 · 이 화면은 키·조종을 잡지 않는다.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Assignment, Estimate, MapVersion, Mission, RobotAvailability, Scenario, ScenarioPreview, ScenarioWaypoint, ScenarioWrite, ScheduleSlot } from '../../../contracts/ts';
import { api, type ApiFail } from '../api';
import { robotStatus, type Robot } from '../fake';
import { pct, type Ctx } from '../screens';
import { MapFrame, MapImage } from '../mapframe';
import { Note, floorName, floorsOf, isVersion, shape, toPixel, useFit, useTree, type Msg, type Place } from './maps';
import { mapTabSite } from './mapbase';
import { FINISH, ScenarioEdit, bodyOf, isPlan, keptPlan } from './missions';
import { crosses, inPolygon, loadNoGo, noGoAt, routeSoon, type Cells } from './zoneroute';
import { RunCtl } from './missionrun';
import './missiontab.css';

/** 고른 임무 id · 옛 주소(#/mission/<id> · ?scenario_id=)면 App 이 넣고, 목록에서 고르면 탭이 넣는다(다른 탭에 갔다 와도 그대로) */
/** sel = 고른 임무 · rehearse = 지도 탭 「이 지도로 모의 실행」 이 넘긴 층(임무 탭이 열리면 그 층 임무로 바로 모의 실행 · 한 번 쓰고 비움, 시안 u7_3 → u6_6) */
import { keptMission } from './keep';
import { oldScenario } from '../menu';   // 11-29 keep.ts 로(App 이 이 화면 없이 쓰게)
import { KIND_NAME, robotKind } from '../fleetorder';
import { RELOAD_MS, transient } from './field-settings';
import { OPS_TZ, opsDate } from './rehearsereport';
/** 목록 한 쪽을 기다리는 한도(ms): 넘으면 TIMEOUT 으로 끊고 위 간격으로 다시 받는다 */
const LIST_MS = 20_000;
export { keptMission };
/** 걷기 모드 넷(화면 이름 → 계약 값). 예상 · 일정 본문에만 쓰고 로봇에는 보내지 않는다(#525 전) */
export const MODES = [['Classic', 'classic'], ['Sports', 'sport'], ['START', 'start'], ['AME-2', 'ame2']] as const;
export type Gait = (typeof MODES)[number][1];
export const KIND: Record<ScheduleSlot['kind'] | 'MAINTENANCE', string> = { CONFIRMED: '확정', DRAFT: '작성 중', BATTERY_SWAP: '배터리 교체', MAINTENANCE: '점검' };
/** 일정 칸 글: 배터리 교체 · 점검은 그 이름, 임무 칸은 임무 이름(없으면 「임무」) */
export const slotLabel = (x: ScheduleSlot, names: (id: string) => string | undefined) => {
  const k = x.kind as keyof typeof KIND;
  return k === 'BATTERY_SWAP' || k === 'MAINTENANCE' ? KIND[k] : (x.scenario_id && names(x.scenario_id)) || '임무';
};
// MAINTENANCE: 다시 띄울 서버 계약(lead 08:22)이 더함 · 생성물이 오기 전에도 뒤에도 같은 표(관제 타일 「점검」 과 같은 말)
export const STATE: Record<RobotAvailability['state'] | 'MAINTENANCE', string> = { FREE: '비어 있음', BUSY: '다른 일정', CHARGING: '충전 중', OFFLINE: '연결 끊김', MAINTENANCE: '점검' };
export const two = (n: number) => String(n).padStart(2, '0');
/** 오늘(이 브라우저 시간대) YYYY-MM-DD · 시간대 이름 */
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** 오늘 HH:MM → ISO */
export const isoAt = (hm: string) => { const [h, m] = hm.split(':').map(Number), d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
export const hm = (iso: string) => { const d = new Date(iso); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
/** 처음 시작 = 다음 30분 칸, 마감 = 30분 뒤(사용자가 바꾸는 입력의 처음 값). 오늘 안에 칸이 없으면 23:30~23:59(지난 시각 한 줄이 막는다) */
const firstTimes = () => { const n = new Date(), d = new Date(n); d.setSeconds(0, 0); d.setMinutes(Math.floor(n.getMinutes() / 30) * 30 + 30);
  if (d.getDate() !== n.getDate()) return ['23:30', '23:59'];
  const e = new Date(d.getTime() + 30 * 60_000); return [hm(d.toISOString()), e.getDate() !== d.getDate() ? '23:59' : hm(e.toISOString())]; };
export const mins = (s: number) => Math.round(s / 60);
/** 오늘 일정 기본 눈금 08~20시. 그 밖 일정이 있으면 그 일정까지 넓힌다 */
export const DAY_FROM = 8, DAY_TO = 20;
/** 오늘 0시부터 잰 시(0~24로 자름 · 어제 시작 · 내일 끝인 칸도 오늘 안에 그린다) */
export const hourOf = (iso: string) => { const d = new Date(iso), m = new Date(); m.setHours(0, 0, 0, 0); return Math.min(24, Math.max(0, (d.getTime() - m.getTime()) / 3_600_000)); };

type P = [number, number];
const I = (d: ReactNode) => <svg className="mt-i" viewBox="0 0 24 24" aria-hidden="true">{d}</svg>;
const ICON = {
  plus: I(<path d="M12 5v14M5 12h14" />),
  flag: I(<><path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" /></>),
  play: I(<path d="M7 5l12 7-12 7z" />),
  clock: I(<><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>),
  warn: I(<><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17v.5" /></>),
};

/** 임무 목록(GET /scenarios · 휴지통 · 보관 뺌) · 할 일 이름(GET /missions) · 고른 임무(옛 주소 · 목록). 폰 판과 시안 u6 판이 같이 쓴다 */
export function useMissionList(cancel?: AbortSignal) {
  const [all, setAll] = useState<Scenario[] | null>(null), [err, setErr] = useState(''), [n, setN] = useState(0);
  const [jobs, setJobs] = useState<Record<string, Mission>>({});
  const [sel, setSel0] = useState<string>(keptMission.sel), setSel = (id: string) => { keptMission.sel = id; setSel0(id); }, [extra, setExtra] = useState<Scenario | null>(null), [lost, setLost] = useState(false);
  useEffect(() => {
    // 서버가 바빠 (503 SERVER_BUSY · 시간 초과 · 끊김) 못 받으면 안내를 띄운 채 1·2·4·8·10 s 뒤 저절로 다시 받고, 받으면 안내를 지운다
    // (앱 공통 field-settings useLoad 와 같은 방식 · 12/06 06:10 팀장 「임무 목록을 받지 못한다」 = 8830 DB 자리 8 s 초과 503)
    let live = true, jobsOn = false, k = 0, j = 0, timer: ReturnType<typeof setTimeout> | undefined, jobTimer: ReturnType<typeof setTimeout> | undefined;
    setErr('');
    // 할 일 이름(missions 6 쪽)은 임무 목록을 받은 뒤에 받는다(TABFIX-1132 · 첫 화면의 목록 · 일정과 서버 자리를 다투지 않게)
    const plans = () => api.allPlans('scenarios', cancel, LIST_MS).then((l) => { if (live) { setErr(''); setAll((l as Scenario[]).filter((x) => isPlan(x) && !x.archived_at)); if (!jobsOn) { jobsOn = true; void jobsOf(); } } },
      (e: ApiFail) => { if (!live || e.code === 'CANCELED') return; setErr(e.message); if (!jobsOn) { jobsOn = true; void jobsOf(); } if (transient(e)) timer = setTimeout(plans, RELOAD_MS[Math.min(k++, RELOAD_MS.length - 1)]); });
    const jobsOf = () => api.allPlans('missions', cancel, LIST_MS).then((l) => { if (live) setJobs(Object.fromEntries((l as Mission[]).filter((x) => isPlan(x) && 'steps' in x).map((x) => [x.id, x]))); },
      (e: ApiFail) => { if (live && transient(e)) jobTimer = setTimeout(jobsOf, RELOAD_MS[Math.min(j++, RELOAD_MS.length - 1)]); });
    void plans();
    return () => { live = false; clearTimeout(timer); clearTimeout(jobTimer); };
  }, [n]);
  // 목록에 없는 임무(휴지통 · 다른 사람 것)를 옛 주소가 골랐으면 그 하나를 따로 받는다
  useEffect(() => {
    if (!all || !sel || all.some((x) => x.id === sel) || extra?.id === sel) return;
    let live = true;
    api.plan('scenarios', sel, null, cancel).then((x) => { if (live) { if (isPlan(x)) setExtra(x as Scenario); else setLost(true); } },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') { setLost(true); setSel(''); } });
    return () => { live = false; };
  }, [all, sel]);
  const list = useMemo(() => (all ? [...(extra && !all.some((x) => x.id === extra.id) ? [extra] : []), ...all] : []), [all, extra]);
  const cur = list.find((x) => x.id === sel) ?? (sel ? undefined : list[0]);
  return { all, err, again: () => setN((x) => x + 1), n, jobs, sel, setSel, list, cur, lost };
}
/** 임무 탭. user·robots·cancel 은 App 이 준 값(로봇 0대여도 열린다) */
export function MissionTab(c: Pick<Ctx, 'user' | 'robots' | 'cancel'>) {
  const tree = useTree(c.cancel), catalog = useMemo(() => floorsOf(tree.tree), [tree.tree]);
  const places = catalog.filter(({ site, building }) => !site.purpose
    || mapTabSite(site)?.buildings.some((b) => b.id === building.id));
  const visible = new Set(places.map(({ floor }) => floor.id));
  const hidden = new Set(catalog.filter(({ floor }) => !visible.has(floor.id)).map(({ floor }) => floor.id));
  const { all, err, again, jobs, sel, setSel, list: raw, lost } = useMissionList(c.cancel);
  const list = tree.tree ? raw.filter((s) => !s.floor_ids.some((id) => hidden.has(id))) : [];
  const cur = list.find((s) => s.id === sel) ?? list[0];
  const [edit, setEdit] = useState<string | null>(null), [en, setEn] = useState(0), [msg, setMsg] = useState<Msg>(null), [slot, setSlot] = useState<HTMLElement | null>(null);
  const floorOf = (x?: Scenario) => x?.floor_ids?.[0] ?? x?.waypoints[0]?.floor_id ?? '';
  const plan = usePlan(cur, c.cancel);

  if (edit != null) {
    const close = () => { setEdit(null); again(); };
    return <section className="mx mt-edit" aria-label="임무 편집">
      <div className="mx-bar"><button type="button" className="btn" data-back-list onClick={close}>‹ 임무 목록</button><span ref={setSlot} style={{ display: 'contents' }} /></div>
      <ScenarioEdit id={edit} n={en} user={c.user} robots={c.robots} cancel={c.cancel} places={places} treeAgain={tree.again} floor={edit ? floorOf(list.find((x) => x.id === edit)) : floorOf(cur)}
        slot={slot} side={<b>임무</b>} close={close} top={msg && <Note m={msg} />}
        done={(x, m) => { setMsg(m); again(); if (x && x.id !== edit) { setEdit(x.id); setSel(x.id); } }} />
    </section>;
  }
  const open = (id: string) => { setMsg(null); if (!id) setEn((x) => x + 1); setEdit(id); };
  return <section className="mt" aria-label="임무">
    <div className="mt-top">
      <aside className="mt-card mt-list" aria-label="임무 목록">
        <div className="mt-head"><h2>임무</h2><button type="button" className="btn pri mt-new" data-new-mission onClick={() => open('')}>{ICON.plus}새 임무</button></div>
        {msg && <Note m={msg} />}
        {lost && <p className="fh-msg" role="alert" data-lost>주소의 임무를 찾을 수 없습니다. 지워졌을 수 있습니다 · 목록에서 고르세요.</p>}
        <ul className="mt-rows">{list.map((x) => { const on = x.id === cur?.id;
          return <li key={x.id} className="mt-row" data-on={on || undefined}>
            <button type="button" className="mt-pick" aria-pressed={on} data-mission={x.id} onClick={() => { setSel(x.id); setMsg(null); }}>
              <b>{x.name}</b>
              {x.archived_at && <span className="lbl" data-trash>휴지통</span>}
              {keptPlan.drafts[`scenarios:${x.id}`] && <span className="lbl">저장 안 한 편집</span>}
              {/* 걸리는 시간 합계(고른 임무 · 예상 받은 뒤만). 걷기 + 할 일로 나눈 값은 지도 아래 */}
              <span className="mt-dur" data-dur>{on && plan.est ? `${mins(plan.est.walk_s + plan.est.task_s)}분` : '계산 전'}</span>
            </button>
            {on && <Steps x={x} jobs={jobs} edit={() => open(x.id)} />}
          </li>; })}</ul>
        {all && !list.length && !err && <p className="lv-note">임무가 없습니다. 새 임무로 지도에 지점을 찍고 지점마다 할 일을 고르세요.</p>}
        {!all && !err && <p className="lv-note" role="status">임무 목록을 불러오는 중…</p>}
        {err && <div className="fh-row"><p className="fh-msg" role="alert">임무 목록을 받지 못했습니다. {err}</p><button type="button" className="btn" onClick={again}>다시 시도</button></div>}
      </aside>
      <RouteMap x={cur} places={places} cancel={c.cancel} est={plan.est} />
      <Side x={cur} robots={c.robots} p={plan} run={<Runs x={cur} robots={c.robots} user={c.user} cancel={c.cancel} />} />
    </div>
    <Day robots={c.robots} p={plan} names={(id) => list.find((x) => x.id === id)?.name} />
  </section>;
}

/** 고른 임무의 할 일 번호 목록(지점 순서) + 끝 동작 + 편집 */
function Steps({ x, jobs, edit }: { x: Scenario; jobs: Record<string, Mission>; edit: () => void }) {
  const f = x.finish?.mode ?? 'STAY';
  return <div className="mt-steps">
    <ol aria-label={`${x.name} 할 일`}>{x.waypoints.map((w, i) => { const m = jobs[w.mission_id];
      return <li key={i} data-step-no={i + 1}><span className="mt-no">{i + 1}</span><span className="mt-job">{m ? m.name : '할 일'}</span>
        {w.name && <span className="lbl">{w.name}</span>}</li>; })}</ol>
    <p className="mt-end" data-finish-mode={f}>{ICON.flag}{FINISH[f]}</p>
    <div className="fh-row"><button type="button" className="btn" data-edit-mission onClick={edit}>{x.archived_at ? '열기' : '편집'}</button>
      <span className="lv-note">목록 · 노드로 고칩니다.</span></div>
  </div>;
}

/** 가운데 지도: 고른 임무의 첫 층 · 지금 승인 판 위에 경로 · 지점 번호 · 접근 금지 겹침, 아래 줄 = 길이 · 걷기 + 할 일 · 미리 확인 */
function RouteMap({ x, places, cancel, est }: { x?: Scenario; places: Place[]; cancel?: AbortSignal; est: Estimate | null }) {
  const { floor, place, vid, v, look, mapErr, retry, pr, on, segs, hits, inNoGo, px, runs, r, more } = useRoute(x, places, cancel);
  return <RouteView x={x} est={est} floor={floor} place={place} vid={vid} v={v} look={look} mapErr={mapErr} retry={retry} pr={pr} on={on} segs={segs} hits={hits} inNoGo={inNoGo} px={px} runs={runs} r={r} more={more} />;
}

/** 고른 임무의 첫 층 · 지금 승인 판 · 접근 금지 칸 · 미리 확인(POST /scenarios/preview) · 경로 조각과 겹침 판정. 폰 판(RouteMap)과 시안 u6 판이 같이 쓴다 */
/** key = 미리 확인을 다시 낼 때(기본: 저장된 판 id:version · 시안 편집기는 초안 내용) */
/** over = 지도 탭에서 넘긴 층 · 판(D16): 임무가 그 층을 지나면 그 층 · 그 판으로 그린다(승인 판이 아니어도) */
export function useRoute(x: Scenario | undefined, places: Place[], cancel?: AbortSignal, key?: string, over?: { floor: string; version: string | null } | null) {
  const pk = key ?? `${x?.id}:${x?.version}`;
  const mine = !!over && !!x?.floor_ids?.includes(over.floor);
  const floor = mine ? over!.floor : x?.floor_ids?.[0] ?? x?.waypoints[0]?.floor_id ?? '', place = places.find((p) => p.floor.id === floor), vid = (mine && over!.version) || (place?.floor.approved_version_id ?? null);
  const [maps, setMaps] = useState<Record<string, MapVersion>>({}), [mapErr, setMapErr] = useState(''), [mn, setMn] = useState(0);
  useEffect(() => {
    if (!vid || maps[vid]) return;
    let live = true;
    setMapErr('');
    api.version(vid, cancel).then(shape(isVersion)).then((v) => { if (live) setMaps((o) => ({ ...o, [vid]: v })); }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setMapErr(e.message); });
    return () => { live = false; };
  }, [vid, mn]);
  const v = vid ? maps[vid] : undefined, look = useFit(v);
  // 접근 금지 칸(시나리오 편집 지도와 같은 판정 · 서버 구역 칸, 못 받으면 구역 모양으로 지점만)
  const hasNoGo = !!v?.features.zones.some((z) => z.type === 'NO_GO');
  const [zg, setZg] = useState<{ id: string; no: Uint8Array | null } | null>(null);
  useEffect(() => {
    if (!v || !hasNoGo || zg?.id === v.id) return;
    let live = true;
    loadNoGo(v, cancel).then((no) => { if (live) setZg({ id: v.id, no }); }, () => { if (live) setZg({ id: v.id, no: null }); });
    return () => { live = false; };
  }, [v?.id, hasNoGo]);
  // 돌아가는 길은 금지 칸만으로 찾는다(wall null). 임무 지도 판 그림은 컬러 탑뷰라 「254 아닌 칸 = 막힘」 이 거의 모든 칸을 막아 길이 없어짐(격리 1층 판 2 확인)
  const cells = useMemo<Cells | null>(() => (v && zg?.id === v.id && zg.no ? { w: v.width, h: v.height, res: v.resolution, no: zg.no, wall: null } : null), [v, zg]);
  // 미리 확인(저장 없이 POST /scenarios/preview · 편집 칸 «✓ 모두 갈 수 있음» 과 같은 판정)
  // 이름 없는 새 임무도 경로는 잰다(missions.tsx 편집 칸과 같게 이름 자리에 '-'). 이름은 저장 때만 묻는다
  const [pv, setPv] = useState<{ id: string; r: ScenarioPreview | null; err: string } | null>(null);
  useEffect(() => {
    if (!x || !x.waypoints.length) return;
    let live = true;
    api.preview(previewBody(bodyOf(x) as ScenarioWrite), cancel).then((r) => { if (live) setPv({ id: pk, r, err: '' }); },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') setPv({ id: pk, r: null, err: e.message }); });
    return () => { live = false; };
  }, [pk]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pr = pv && x && pv.id === pk ? pv : null;

  const on = v && x ? x.waypoints.map((w, i) => ({ w, i })).filter(({ w }) => w.floor_id === floor) : [];
  const px = (w: { x: number; y: number }): P => toPixel(v!, w.x, w.y);
  const inNoGo = (w: ScenarioWaypoint) => !!v && (cells ? noGoAt(cells, px(w)) : v.features.zones.some((z) => z.type === 'NO_GO' && inPolygon(z.polygon, w.x, w.y)));
  // 동선 = 지점 사이 곧은 선분 하나(기울어도 됨 · 통로를 따라감). 직각 모서리 · 작은 계단 없음(팀장 12/03 20:32 「지그재그 없이 직선 · 꺾은선」 · 조정 20:57)
  // 곧은 선분이 접근 금지 칸을 지나면 돌아가는 꺾은선(zoneroute A* · 보이는 구간끼리 줄임 · 금지 칸을 몸체 여유만큼 부풀려 피함). 금지 구역을 가로지르는 선은 그리지 않는다(FIX-LIST 18 · MS24)
  // path = 그림 픽셀 꺾은선(양 끝 포함) · hit = 돌아가는 길도 없음(또는 아직 계산 중) → 선 없이 겹침으로만 센다
  const ends = on.slice(1).flatMap((b, k) => { const a = on[k]; return b.i !== a.i + 1 ? [] : [[px(a.w), px(b.w)] as [P, P]]; });
  const segKey = ([a, b]: [P, P]) => `${a}|${b}`, endsKey = ends.map(segKey).join(';');
  const detours = useRef<{ of: Cells | null; m: Map<string, P[] | null> }>({ of: null, m: new Map() }), [, setDetourN] = useState(0);
  if (detours.current.of !== cells) detours.current = { of: cells, m: new Map() };
  useEffect(() => {
    if (!cells) return;
    const m = detours.current.m, todo = ends.filter((e) => !m.has(segKey(e)) && crosses(cells, e[0], e[1]));
    if (!todo.length) return;
    const stop = new AbortController();
    (async () => {
      for (const e of todo) {
        const r = await routeSoon(cells, e[0], e[1], stop.signal);
        if (stop.signal.aborted) return;
        m.set(segKey(e), Array.isArray(r) ? r : null);
        setDetourN((n) => n + 1);
      }
    })();
    return () => stop.abort();
  }, [cells, endsKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const segs = ends.map(([pa, pb]) => { const cut = !!cells && crosses(cells, pa, pb), way = cut ? detours.current.m.get(segKey([pa, pb])) : undefined;
    return { a: pa, b: pb, c: undefined as P | undefined, path: way ?? undefined, hit: cut && !way }; });
  const hits = segs.filter((s) => s.hit).length + on.filter(({ w }) => inNoGo(w)).length;
  const r = v ? Math.max(v.width, v.height) / 70 : 1;
  const more = x ? x.waypoints.length - on.length : 0;
  /** 지도 좌표 꺾은선 → 화면 토막들. 2D = 한 토막 그대로, 3D 겹(route3) = 카메라 뒤 · 칸 밖에서 자른 토막(screenline) */
  const runs = (pts: { x: number; y: number }[]): P[][] => [pts.map(px)];
  return { floor, place, vid, v, look, mapErr, retry: () => setMn((k) => k + 1), pr, on, segs, hits, inNoGo, px, runs, r, more };
}
export type Route = ReturnType<typeof useRoute>;
/** 구간을 그릴 점들(a → 모서리 → b) · svg points 글 */
export const segPts = (s: { a: P; b: P; c?: P; path?: P[] }) => (s.path ?? (s.c ? [s.a, s.c, s.b] : [s.a, s.b])).map((q) => q.join(',')).join(' ');
/** 그림 픽셀 → 지도 좌표(m) · toPixel 의 역(3D 겹에서 돌아가는 길을 다시 투영할 때) */
export function pixelM(v: Pick<MapVersion, 'origin' | 'resolution' | 'height'>, [px, py]: P) {
  const [ox, oy, yaw] = v.origin, c = Math.cos(yaw), s = Math.sin(yaw), u = px * v.resolution, w = (v.height - py) * v.resolution;
  return { x: ox + c * u - s * w, y: oy + s * u + c * w };
}
/** 미리 확인 판정 한 곳(12/03): 서버 미리 확인(갈 수 있는가) + 지도 판의 접근 금지 구역 겹침(route.hits). 겹치면 서버가 「갈 수 있음」 이어도 겹침을 알림 · 같은 정보를 지도 위에 따로 두지 않음 */
export function routeCheck(x: Scenario, route: Pick<Route, 'pr' | 'hits'>): { tone: 'ok' | 'bad' | 'wait' | 'fail'; text: string } {
  const pr = route.pr;
  if (!x.waypoints.length) return { tone: 'ok', text: '지점 0' };
  if (route.hits > 0) return { tone: 'bad', text: `${pr?.r && !pr.r.reachable ? '갈 수 없는 지점 · ' : ''}접근 금지 구역과 겹침 ${route.hits} 곳` };
  if (!pr) return { tone: 'wait', text: '확인하는 중…' };
  if (!pr.r) return { tone: 'fail', text: '확인하지 못했습니다' };
  return pr.r.reachable ? { tone: 'ok', text: '모두 갈 수 있음' } : { tone: 'bad', text: '갈 수 없는 지점이 있음' };
}

function RouteView({ x, est, floor, place, vid, v, look, mapErr, retry, pr, on, segs, hits, inNoGo, px, r, more }: Route & { x?: Scenario; est: Estimate | null }) {
  return <div className="mt-card mt-map" aria-label="임무 지도">
    {!x ? <div className="mt-empty"><p className="lv-note">임무를 고르면 지도에 경로가 보입니다.</p></div>
      : !vid ? <div className="mt-empty"><p className="lv-note">{floor ? '이 임무의 층에 승인된 지도가 없습니다.' : '이 임무에는 지점이 없습니다. 편집에서 지도에 지점을 찍으세요.'}</p></div>
      : !v ? <div className="mt-empty">{mapErr ? <div className="fh-row"><p className="fh-msg" role="alert">지도를 받지 못했습니다. {mapErr}</p><button type="button" className="btn" onClick={retry}>다시 시도</button></div>
          : <p className="lv-note" role="status">지도를 불러오는 중…</p>}</div>
      : <MapFrame {...look} photo={v} at={{ right: 10, top: 10 }} role="img" aria-label={`${x.name} 경로 · ${floorName(place!.floor.name)}`} data-map data-mission-map style={{ display: 'block', width: '100%', height: '100%' }}>
          <MapImage id={v.id} width={v.width} height={v.height} tint="var(--muted)" />
          {v.features.zones.filter((z) => z.type === 'NO_GO').map((z, i) => <polygon key={i} data-nogo points={z.polygon.map(([a, b]) => toPixel(v, a, b).join(',')).join(' ')}
            style={{ fill: 'var(--bad)', fillOpacity: 0.18, stroke: 'var(--bad)', strokeWidth: 2 }} vectorEffect="non-scaling-stroke"><title>{`접근 금지 구역 ${z.name}`}</title></polygon>)}
          {segs.map((s, i) => !s.hit && <polyline key={i} data-seg={i} data-detour={s.path ? '' : undefined} points={segPts(s)}
            style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 4, strokeLinecap: 'round', strokeLinejoin: 'round' }} vectorEffect="non-scaling-stroke" />)}
          {on.map(({ w, i }) => { const [a, b] = px(w), bad = inNoGo(w);
            return <g key={i} data-pt={i + 1} data-hit={bad || undefined}><circle cx={a} cy={b} r={r} style={{ fill: 'var(--panel)', stroke: bad ? 'var(--bad)' : 'var(--accent)', strokeWidth: 3 }} vectorEffect="non-scaling-stroke" />
              <text x={a} y={b + r * 0.42} fontSize={r * 1.15} fontWeight={700} textAnchor="middle" style={{ fill: bad ? 'var(--bad)' : 'var(--text)', pointerEvents: 'none' }}>{i + 1}</text></g>; })}
        </MapFrame>}
    {/* 지도 위 글자는 둘까지(이름표 규칙): 층 이름 · 금지 구역 겹침 */}
    {x && v && <div className="mt-tags">
      <span className="mt-tag">{floorName(place!.floor.name)}{more > 0 ? ` · 다른 층 지점 ${more}` : ''}</span></div>}
    {x && <dl className="mt-facts" aria-label="경로 요약">
      <div><dt>길이</dt><dd data-length>{x.est_distance_m > 0 ? <>{x.est_distance_m >= 1000 ? (x.est_distance_m / 1000).toFixed(2) : Math.round(x.est_distance_m)}<small>{x.est_distance_m >= 1000 ? 'km' : 'm'}</small></> : '계산 전'}</dd></div>
      <div><dt>걷기 + 할 일</dt><dd data-walk-task>{est ? <>{mins(est.walk_s)} + {mins(est.task_s)}<small>분</small><Guess e={est} /></> : '계산 전'}</dd></div>
      <div><dt>미리 확인</dt><dd data-check data-overlap={hits > 0 || undefined}>{(() => { const ck = routeCheck(x, { pr, hits });   // 판정 한 곳(u6 지도 아래 요약과 같은 말)
        return !x.waypoints.length ? '지점 0 곳' : ck.tone === 'wait' ? <span role="status">{ck.text}</span>
          : ck.tone === 'fail' ? <span className="mt-bad" title={pr?.err}>{ck.text}</span>
          : <span className={ck.tone === 'ok' ? 'mt-ok' : 'mt-bad'}>{`${ck.tone === 'ok' ? '✓' : '⚠'} ${ck.text}`}</span>; })()}</dd></div>
    </dl>}
  </div>;
}

/** 서버 계약(integration/server-1204b): EstimateSource = MEASURED | TABLE_UNMEASURED. b62e6e17 의 SIM_MEASURED · REAL_MEASURED 는 서버 통합에 없어
 *  「시뮬에서 잰 값」 을 가를 출처가 없다 → 표시하지 않음(SimMeasured 는 출처가 다시 생길 때 쓰려고 둠) */
export const SimMeasured = () => <small className="mu2" data-sim-measured style={{ marginLeft: '6px', fontSize: '11px', fontWeight: 700 }}>시뮬에서 잰 값</small>;
/** app-lx 13:04 (reviewer 조건): 잰 값(MEASURED)이 아니면 늘 «추정» (서버 표 TABLE_UNMEASURED) */
export const Guess = ({ e }: { e: Estimate }) => (e.estimate_source === 'MEASURED' ? null
  : <small className="mt-guess" data-guess title="실기에서 잰 값이 아닌 예상">추정</small>);

/** 로봇을 아직 고르지 않아 서버 예상(POST /estimates · robot_id 필수)이 없을 때 화면이 같은 표로 내는 «약» 예상(u6_2 ~ u6_5).
 *  로봇을 고른 뒤에는 서버 예상을 그대로 쓴다(시뮬 로봇 min(표, 0.57) 상한도 서버 몫 · 웹은 따로 셈하지 않음).
 *  값은 서버 apps/server/fh_server/schedule.py 의 GAIT_TABLE_SIM_MEASURED(걷기 속도 · b62e6e17) · TASK_TABLE_UNMEASURED(사진 5 초 · 운영자 확인 30 초),
 *  대기 · 기록 기본 초는 계약 WaitParams.seconds(30) · SensorLogParams.seconds(10). 서버 estimate 와 같은 셈(걷기 = 길이 ÷ 속도) */
/** 팀장 11/30 11:43 「걷기 모드별 예상 시간은 app-lx 가 다시 잰 값이 오면 표시 · 그 전엔 숨김」 → W65 · mai 12:31 시뮬 실측 값이 와서 다시 표시.
 *  근거 /home/jay/data/foothold/gait-speed-1130/REPORT.md (K-06 직선 정속 · 3 회 평균). ame2 는 시뮬이 거절해 못 잼(옛 값 0.5).
 *  battery_pct_per_min 은 같은 실측의 시뮬 SoC 감소(ame2 는 못 잼 · 서버와 같은 옛 값 0.9). 화면은 시작 배터리를 모르는 «약» 예상에만 표를 쓰므로 셈에 안 씀.
 *  실기 Go2 X 값은 lead 시험 C 뒤에 */
export const GAIT_MEASURED = true;
export const GAIT_TABLE: Record<Gait, { speed_mps: number; battery_pct_per_min: number }> = {
  classic: { speed_mps: 0.38, battery_pct_per_min: 0.53 }, sport: { speed_mps: 0.76, battery_pct_per_min: 0.83 },
  start: { speed_mps: 0.47, battery_pct_per_min: 0.6 }, ame2: { speed_mps: 0.5, battery_pct_per_min: 0.9 } };
const TASK_S: Record<string, number> = { PHOTO: 5, OPERATOR_CONFIRM: 30, GAIT_SWITCH: 18 },   // 걷기 모드 바꾸기 = 서버 schedule.py 와 같은 0.3 분(f546cbe22)
  WAIT_S = 30, LOG_S = 10;
/** 할 일 초(서버 task_seconds 와 같은 규칙: 지점 wait_s 가 WAIT 초를 덮음). 할 일(임무)을 못 받았거나 모르는 동작이면 null.
 *  ponytail: 서버는 지점에 고정된 임무 판의 단계로 세고, 화면은 받은 임무(최신 판) 단계로 센다 */
export function taskSeconds(waypoints: ScenarioWaypoint[], jobs: Record<string, Mission>): number | null {
  let t = 0;
  for (const w of waypoints) {
    const m = jobs[w.mission_id];
    if (!m) return null;
    for (const s of m.steps) {
      const sec = (s.params as { seconds?: number } | undefined)?.seconds;
      if (s.action === 'WAIT') t += w.wait_s || sec || WAIT_S;
      else if (s.action === 'SENSOR_LOG') t += sec ?? LOG_S;
      else if (TASK_S[s.action] != null) t += TASK_S[s.action];
      else return null;
    }
  }
  return t;
}
/** 길이(m) · 할 일 초 · 걷기 모드 · 시작(HH:MM) → 걷기 초 · 끝 시각. 끝 배터리는 로봇의 지금 배터리가 있어야 해 서버 예상(로봇을 고른 뒤)에만 */
export function roughEst(length_m: number, task_s: number, gait: Gait, start: string) {
  const walk_s = length_m / GAIT_TABLE[gait].speed_mps;
  return { walk_s, task_s, eta: new Date(Date.parse(isoAt(start)) + (walk_s + task_s) * 1000).toISOString() };
}

/** 일정 칸 상태: 시작 · 마감(오늘) · 로봇 · 걷기 모드 → 가용 · 예상 · 일정 추가 · 오늘 일정(겹침 표시) */
/** 예상 응답의 혼잡 시간 겹침(서버 local/robot-admin-1129 새 칸 · 계약 ts 에 아직 없음). 옛 서버 · 모양이 다르면 빈 목록 */
export type BusyOverlap = { label: string; start: string; end: string };
export const busyOverlaps = (e: Estimate): BusyOverlap[] => {
  const l = (e as { busy_overlaps?: unknown }).busy_overlaps;
  return Array.isArray(l) ? l.filter((b): b is BusyOverlap => !!b && typeof b.label === 'string' && typeof b.start === 'string' && typeof b.end === 'string') : [];
};
const toM = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromM = (m: number) => `${two(Math.floor(m / 60))}:${two(m % 60)}`;
/** 고른 시간(start · end)과 같은 길이로, 바쁜 칸(분 [시작, 끝]) 어느 것과도 겹치지 않는 가장 가까운 시작(오늘 · 지금 뒤 · 10 분 칸).
 *  후보 = 고른 시작 · 지금 · 바쁜 칸 끝 바로 뒤 · 바쁜 칸 시작 직전. 같은 거리면 뒤 쪽. 없으면 null (12/02 A2 검증: 로봇 탭 → 임무 추가) */
export function nearestFree(start: string, end: string, nowM: string, busy: [number, number][]): [string, string] | null {
  const s = toM(start), d = Math.max(10, toM(end) - s), up = (m: number) => Math.ceil(m / 10) * 10, down = (m: number) => Math.floor(m / 10) * 10;
  const lo = up(toM(nowM)), cands = [s, lo, ...busy.map(([, e]) => up(e)), ...busy.map(([b]) => down(b - d))];
  const ok = (c: number) => c >= lo && c >= toM(nowM) && c + d <= 23 * 60 + 59 && busy.every(([b, e]) => c >= e || c + d <= b);
  const best = cands.filter(ok).sort((a, b) => Math.abs(a - s) - Math.abs(b - s) || b - a)[0];
  return best == null ? null : [fromM(best), fromM(best + d)];
}
export function usePlan(x: Scenario | undefined, cancel?: AbortSignal) {
  // 지금 시각은 분마다 다시 잰다(폼을 열어 둔 채 시각이 지나도 «지난 시각»이 걸리게)
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const nowM = hm(now.toISOString());
  const [[start, end], setTimes] = useState(firstTimes), past = start < nowM, ok = start < end && !past;
  // 로봇 탭에서 넘긴 로봇이 골라진 채로(mai 20:19). 고른 로봇은 keptMission.robot 에 두고 임무 탭을 떠날 때만 비움(GATE 3d2468c3):
  //  로봇 탭 go('missions') 뒤 hashchange 가 임무 탭을 한 번 더 그려(App mapN) 처음 그리기에서 비우면 두 번째 그리기는 빈 값이었음
  const [rid, setRid0] = useState(() => keptMission.robot), [gait, setGait] = useState<Gait | ''>('');
  const setRid = (id: string) => { keptMission.robot = id; setRid0(id); };
  useEffect(() => () => {
    if (oldScenario(location.hash) == null) {
      keptMission.robot = '';
      keptMission.setupRobot = null;
    }
  }, []);   // 다른 탭으로 감 = 비움 · 임무 탭 안 다시 그리기 = 남김
  const [avail, setAvail] = useState<RobotAvailability[] | null>(null), [availErr, setAvailErr] = useState('');
  // 로봇 후보는 임무 층(새 임무 고르기는 고른 지도)을 돌릴 수 있는 로봇만(서버 floor_id · 팀장 12/06 img3)
  const [pickFloor, setFloor] = useState(''), availFloor = pickFloor || x?.floor_ids?.[0] || x?.waypoints[0]?.floor_id || '';
  // 로봇 탭 «임무 추가» 로 고른 로봇은 그대로 둔다. 그 로봇이 고른 시간에 바쁘면 비는 가장 가까운 시간으로 옮긴다(안 됨을 보이지 않음 · 12/02 A2 검증).
  //  처음 들어올 때 한 번만(사용자가 시각을 바꾼 뒤에는 옛 규칙: 바쁜 로봇이면 고름을 푼다). 서버가 또 바쁘다고 하면 그 칸을 배워 다시 찾는다(6 번까지)
  const seek = useRef({ on: !!keptMission.robot, n: 0, learned: [] as [number, number][] }), [moved, setMoved] = useState('');
  const slotsRef = useRef<ScheduleSlot[] | null>(null);
  const [estAt, setEstAt] = useState<{ key: string; e: Estimate | null; err: string } | null>(null);
  const [slots, setSlots] = useState<ScheduleSlot[] | null>(null), [dayErr, setDayErr] = useState(''), [dn, setDn] = useState(0);
  const [clash, setClash] = useState<string[]>([]), [msg, setMsg] = useState<Msg>(null), [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ key: string; id: string } | null>(null);   // 방금 넣은 칸 · 넣은 뒤 예상은 이 칸을 빼고 다시 받는다(exclude_slot_id)
  useEffect(() => {
    if (!ok) return;
    let live = true;
    setAvailErr('');
    api.availability(isoAt(start), isoAt(end), cancel, availFloor || undefined).then((r) => { if (!live) return; setAvail(r.items);
      const me = r.items.find((a) => a.robot_id === rid), sk = seek.current;
      if (sk.on && rid) {
        if (me?.state === 'BUSY' && sk.n < 6) {
          sk.n += 1;
          const until = me.busy_until ? new Date(me.busy_until) : null, sameDay = !!until && until.toDateString() === new Date(isoAt(start)).toDateString();
          if (until) sk.learned.push([toM(start), sameDay ? toM(hm(me.busy_until!)) : 24 * 60]);
          const mine = (slotsRef.current ?? []).filter((y) => y.robot_id === rid).map((y) => [Math.round(hourOf(y.start) * 60), Math.round(hourOf(y.end) * 60)] as [number, number]);
          const next = nearestFree(start, end, nowM, [...mine, ...sk.learned]);
          if (next && next[0] !== start) { setTimes(next); setMoved(me.robot_name); return; }
        }
        sk.on = false;   // 비었거나 · 시간으로 풀 수 없음(연결 전 · 점검) · 더 찾을 수 없음 = 고름은 그대로 둔다
        return;
      }
      if (rid && (!me || !(me.state === 'FREE' || me.state === 'CHARGING'))) setRid(''); },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') setAvailErr(e.message); });
    return () => { live = false; };
  }, [start, end, dn, availFloor]);
  useEffect(() => {
    let live = true;
    setDayErr('');
    api.schedule(today(), zone(), cancel).then((r) => { if (live) { slotsRef.current = r.slots; setSlots(r.slots); } }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setDayErr(e.message); });
    return () => { live = false; };
  }, [dn, now]);
  const base = x && rid && gait && ok ? `${x.id}:${x.number}:${rid}:${gait}:${start}:${end}` : '';
  const skip = made && made.key === base ? made.id : null, key = base && `${base}:${skip ?? ''}`;
  useEffect(() => {
    if (!key || !x || !gait) return;
    let live = true;
    api.estimate({ scenario_id: x.id, scenario_version: x.number, robot_id: rid, gait, start: isoAt(start), ...(skip && { exclude_slot_id: skip }) }, cancel)
      .then((e) => { if (live) setEstAt({ key, e, err: '' }); }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setEstAt({ key, e: null, err: e.message }); });
    return () => { live = false; };
  }, [key]);
  const est = estAt && estAt.key === key ? estAt.e : null, estErr = estAt && estAt.key === key ? estAt.err : '';
  // 예상 끝이 고른 마감보다 늦으면 넣지 않는다(일정 칸이 실제보다 짧아짐).
  const late = !!est && hourOf(est.eta) * 60 > Number(end.slice(0, 2)) * 60 + Number(end.slice(3));
  const add = () => {
    if (!x || !rid || !gait || !ok || late) return;
    setBusy(true); setMsg(null);
    const at = base;
    // 단추 전수 F7(12/06 17:33): 배정 없는 칸은 서버가 그 시각에 NO_ASSIGNMENT 로 건너뜀(scheduler.py). 이 로봇 · 이 판의 ACTIVE 배정을 찾고, 없으면 만들어 칸에 붙인다
    const assignment = () => activeAssignment(rid, x.id, x.number, cancel);
    assignment().then((assignment_id) => api.addSlot({ robot_id: rid, scenario_id: x.id, scenario_version: x.number, gait, start: isoAt(start), end: isoAt(end), kind: 'CONFIRMED', assignment_id }, crypto.randomUUID(), cancel))
      .then((r) => { setBusy(false); setClash([]); setMade({ key: at, id: r.id }); setMsg({ text: `일정에 넣었습니다 (${start}~${end}).`, ok: true }); setDn((k) => k + 1); },
        (e: ApiFail) => { if (e.code === 'CANCELED') return; setBusy(false);
          if (e.code === 'SCHEDULE_CONFLICT') { const ids = Array.isArray(e.detail?.slot_ids) ? (e.detail!.slot_ids as unknown[]).filter((v): v is string => typeof v === 'string') : [];
            setClash(ids); setMsg({ text: '같은 로봇의 다른 일정과 겹칩니다. 오늘 일정에 표시한 막대를 피해 시각이나 로봇을 바꾸세요.' }); setDn((k) => k + 1); }
          else setMsg({ text: `일정에 넣지 못했습니다. ${e.message}` }); });
  };
  // 손으로 바꾼 시각은 자리 찾기를 끈다(A2) · 앞 값을 함수로 받아 연달아 바꿔도 덮지 않는다(B4)
  const byHand = (f: (t: string[]) => string[]) => { seek.current.on = false; setMoved(''); setTimes(f); };
  return { start, end, ok, past, nowM, late, setStart: (v: string) => byHand(([, e]) => [v, e]), setEnd: (v: string) => byHand(([st]) => [st, v]), rid, setRid, gait, setGait, moved,
    avail, availErr, est, estErr, slots, dayErr, clash, msg, busy, add, again: () => setDn((k) => k + 1), made: made?.id ?? null, setFloor };
}
export type Plan = ReturnType<typeof usePlan>;
/** 이 로봇 · 이 임무 판의 ACTIVE 배정 id. 없으면 만든다(일정에 추가 · 예행 「이대로 배정」 같은 길 · 단추 전수 F7). 결재 대기면 ASSIGNMENT_PENDING */
export async function activeAssignment(rid: string, scen: string, ver: number, cancel?: AbortSignal) {
  const same = (a: Assignment) => a.status === 'ACTIVE' && a.robot_id === rid && a.scenario_id === scen && a.scenario_version === ver;
  const found = (await api.assignments(rid, cancel)).find(same);
  if (found) return found.id;
  const made = await api.assign({ scenario_id: scen, scenario_version: ver, robot_id: rid }, crypto.randomUUID(), cancel)
    .catch(async (e: ApiFail) => { if (e.code !== 'ASSIGNMENT_EXISTS') throw e; const again = (await api.assignments(rid, cancel)).find(same); if (!again) throw e; return again; });
  if (!same(made)) throw Object.assign(new Error('배정이 결재를 기다립니다. 결재가 끝난 뒤 일정에 넣으세요.'), { code: 'ASSIGNMENT_PENDING' });
  return made.id;
}
/** 예행 「이대로 배정」 할 칸: 아직 확정 · 배정이 안 된 것(DRAFT · 배정 없는 칸 · 오른쪽 칸에서 고르던 칸) · 시작 전 · 실행 전 */
/** only = 예행 보고서에 든 칸 id(scope.slot_ids): 보고서를 연 뒤 새로 생긴 칸은 예행하지 않았으므로 뺌(Codex VERIFY-UIOWNER 막음 1) · skip = 이미 확정한 칸 */
export const toConfirm = (slots: ScheduleSlot[], now = Date.now(), only?: readonly string[], skip: readonly string[] = []) => slots.filter((s) => s.scenario_id && s.scenario_version != null && !s.run_state && Date.parse(s.start) > now
  && (s.kind === 'DRAFT' || !s.assignment_id) && (!only || only.includes(s.id)) && !skip.includes(s.id));
/** 예행 결과대로 그날 일정을 실제 배정으로 확정(임무 탭 「일정에 추가」 와 같은 API: 배정 찾기 · 만들기 → 칸 확정).
 *  draft = 서버에 없는 칸(오른쪽 칸 고르던 것)은 POST /schedule/slots · 서버 칸은 PATCH kind CONFIRMED + assignment_id. 칸마다 결과(하나가 실패해도 나머지는 감) */
/** 「이대로 배정」 대상: 저장한 보고서 칸(keep.scope)만 · 그때의 오른쪽 입력 칸(keep.draft)은 지금 입력이 비어도 다시 넣음
 *  (다른 탭 복귀 · 겹침 실패 뒤 가용성 갱신에도 같은 범위 · Codex VERIFY-UIOWNER2 막음 1 · 2) */
export const assignTargets = (mine: ScheduleSlot[], keep: { scope: readonly string[]; draft: ScheduleSlot | null }, done: readonly string[], now = Date.now()) => {
  const d = keep.draft;
  // 예행 때 입력이 이미 확정돼 일정에 있으면(같은 로봇 · 임무 판 · 시각 · 배정 붙음) 다시 넣지 않음: 돌아와 다시 POST 하면 409(Codex 06:50 막음)
  const made = !!d && mine.some((x) => x.id !== d.id && x.kind === 'CONFIRMED' && !!x.assignment_id && x.robot_id === d.robot_id && x.scenario_id === d.scenario_id
    && x.scenario_version === d.scenario_version && Date.parse(x.start) === Date.parse(d.start) && Date.parse(x.end) === Date.parse(d.end));
  // 같은 임시 id(draft)라도 지금 입력이 아닌 예행 때 입력을 씀(재검수 막음 1)
  const rest = d ? mine.filter((x) => x.id !== d.id) : mine;
  return toConfirm(d && !made ? [...rest, d] : rest, now, keep.scope, done);
};
/** 오른쪽 입력 두 칸이 같은 일정인가(로봇 · 임무 판 · 시각 · 걷기 모드) */
export const sameDraft = (a: ScheduleSlot | null, b: ScheduleSlot | null) => !!a && !!b && a.robot_id === b.robot_id && a.scenario_id === b.scenario_id
  && a.scenario_version === b.scenario_version && a.start === b.start && a.end === b.end && a.gait === b.gait;
/** 예행 「이대로 배정」 겹침 까닭(SCHEDULE_CONFLICT) */
export const CONFLICT_WHY = '같은 로봇의 다른 일정과 겹칩니다.';
export async function confirmDay(slots: ScheduleSlot[], draftId: string | null, cancel?: AbortSignal) {
  const out: { id: string; ok: boolean; why?: string }[] = [];
  for (const s of slots) {
    try {
      const assignment_id = await activeAssignment(s.robot_id, s.scenario_id!, s.scenario_version!, cancel);
      if (s.id === draftId) await api.addSlot({ robot_id: s.robot_id, scenario_id: s.scenario_id, scenario_version: s.scenario_version, gait: s.gait ?? undefined, start: s.start, end: s.end, kind: 'CONFIRMED', assignment_id }, crypto.randomUUID(), cancel);
      else await api.moveSlot(s.id, { kind: 'CONFIRMED', assignment_id }, cancel);
      out.push({ id: s.id, ok: true });
    } catch (e) { const f = e as ApiFail; if (f.code === 'CANCELED') throw e;
      // 겹침은 코드로 정한 글(영어판 사전에 있음 · 서버 글은 번역이 없을 수 있음 · Codex VERIFY-UIOWNER2 막음 3)
      out.push({ id: s.id, ok: false, why: f.code === 'SCHEDULE_CONFLICT' ? CONFLICT_WHY : f.message }); }
  }
  return out;
}

/** 오른쪽 칸: 고른 임무 · 시작/마감 · 이 시간에 쓸 수 있는 로봇 · 걷기 모드 · 예상 끝 · 여유 · 끝 배터리 · 모의 실행(회색) · 일정에 추가 */
function Side({ x, robots, p, run }: { x?: Scenario; robots: Robot[]; p: Plan; run?: ReactNode }) {
  const state = (a: RobotAvailability) => {
    if (a.state === 'BUSY') return `${a.busy_label ?? STATE.BUSY}${a.busy_until ? ` · ${hm(a.busy_until)}까지` : ''}`;
    if (a.state !== 'OFFLINE') return STATE[a.state] ?? a.state;   // 모르는 state 는 값 그대로(빈 칸 아님)
    const r = robots.find((y) => y.id === a.robot_id);   // 연결 전 / 끊김은 관제 칩과 같은 판정(robotStatus)
    return r && !r.online ? robotStatus(r).text : STATE.OFFLINE;
  };
  // 예상이 있어야 마감 넘음을 볼 수 있다 · 예상 전 · 오류면 넣지 않는다
  const can = !!x && !x.archived_at && !!p.rid && !!p.gait && p.ok && !!p.est && !p.late && !p.busy;
  const e = p.est;
  return <aside className="mt-card mt-side" aria-label="일정에 추가">
    {run}
    <p className="lbl">일정에 추가</p>
    <h2 data-side-name>{x ? x.name : '임무를 고르세요'}</h2>
    <div className="mt-pair">
      <label className="mt-box"><span className="lbl">시작</span><input className="mt-time" type="time" step={600} data-start value={p.start} onChange={(ev) => ev.target.value && p.setStart(ev.target.value)} /></label>
      <label className="mt-box"><span className="lbl">마감</span><input className="mt-time" type="time" step={600} data-end value={p.end} onChange={(ev) => ev.target.value && p.setEnd(ev.target.value)} /></label>
    </div>
    {p.past ? <p className="fh-msg" role="alert" data-past>지난 시각은 고를 수 없습니다. 지금({p.nowM}) 뒤로 시작을 고르세요.</p>
      : !p.ok && <p className="fh-msg" role="alert">마감은 시작보다 뒤여야 합니다.</p>}
    <h3>이 시간에 쓸 수 있는 로봇</h3>
    {p.avail && !!p.avail.length && <ul className="mt-robots" aria-label="로봇">{p.avail.map((a) => { const free = a.state === 'FREE' || a.state === 'CHARGING';
      return <li key={a.robot_id}><button type="button" aria-pressed={p.rid === a.robot_id} data-robot={a.robot_id} data-state={a.state} disabled={!free} onClick={() => p.setRid(p.rid === a.robot_id ? '' : a.robot_id)}>
        <i className="mt-dot" data-state={a.state} aria-hidden="true" /><b>{a.robot_name}</b>
        <span className="lbl">{KIND_NAME[robotKind(a)]} · {state(a)}</span><span className="fh-grow" /><span className="mono">{pct(a.battery_pct == null ? null : Math.round(a.battery_pct))}</span></button></li>; })}</ul>}
    {p.avail && !p.avail.length && <p className="lv-note">이 조직에 보이는 로봇이 없습니다.</p>}
    {!p.avail && !p.availErr && p.ok && <p className="lv-note" role="status">로봇 일정을 불러오는 중…</p>}
    {p.availErr && <div className="fh-row"><p className="fh-msg" role="alert">로봇 일정을 받지 못했습니다. {p.availErr}</p><button type="button" className="btn" onClick={p.again}>다시 시도</button></div>}
    <h3>걷기 모드</h3>
    {/* AME-2 도 고른다(lead 16:10 · W87). 모델 준비 전이면 서버가 확정 일정을 GAIT_NOT_READY 로 거절하고 그 글을 그대로 보인다 */}
    <div className="mt-seg" role="group" aria-label="걷기 모드">{MODES.map(([t, g]) => <button key={g} type="button" aria-pressed={p.gait === g} data-mode={t} onClick={() => p.setGait(p.gait === g ? '' : g)}>{t}</button>)}</div>
    <p className="lv-note">예상과 일정에만 씁니다. 로봇에 보내지 않습니다.</p>
    <dl className="mt-est" aria-label="예상">
      <div><dt>예상 끝</dt><dd><b data-est="eta">{e ? hm(e.eta) : '계산 전'}</b>{e && <Guess e={e} />}</dd></div>
      <div><dt>다음 일정까지 여유</dt><dd><b data-est="margin" className={e?.margin_s != null && e.margin_s < 0 ? 'mt-bad' : undefined}>{!e ? '계산 전' : e.margin_s == null ? '다음 일정 0 건' : e.margin_s < 0 ? '겹침' : `${mins(e.margin_s)}분`}</b>{e && e.margin_s != null && e.margin_s >= 0 && <Guess e={e} />}</dd></div>
      <div><dt>종료 시 배터리</dt><dd><b data-est="battery">{e && e.end_battery_pct != null ? `${Math.round(e.end_battery_pct)}%` : '계산 전'}</b>{e && e.end_battery_pct != null && <Guess e={e} />}</dd></div>
    </dl>
    {p.late && e && <p className="fh-msg mt-bad" role="alert" data-late>마감 넘음 · 예상 끝 {hm(e.eta)}</p>}
    {!e && <p className="lv-note" data-est-why>{p.estErr ? `예상을 받지 못했습니다. ${p.estErr}` : x ? '로봇과 걷기 모드를 고르면 예상이 나옵니다.' : '임무를 고르세요.'}</p>}
    <div className="mt-acts">
      <button type="button" className="btn" disabled aria-describedby="mt-why-run" data-rehearse>{ICON.play}모의 실행</button>
      <button type="button" className="btn pri" disabled={!can} aria-describedby={can ? undefined : 'mt-why'} data-schedule-add onClick={p.add}>{p.busy ? '넣는 중…' : '일정에 추가'}</button>
    </div>
    {p.msg && <p className={`fh-msg${p.msg.ok ? ' ok' : ''}`} role={p.msg.ok ? 'status' : 'alert'} data-add-msg>{p.msg.text}</p>}
    {!can && !p.busy && <p id="mt-why" className="lv-note" data-add-why>{x && p.rid && p.gait && p.ok && !p.est
      ? '예상을 받은 뒤에 넣을 수 있습니다(마감 넘음을 확인해야 함).' : '임무 · 시각 · 로봇 · 걷기 모드를 고르면 일정에 넣을 수 있습니다.'}</p>}
    <p id="mt-why-run" className="lv-note">모의 실행은 다음 단계에서 붙습니다.</p>
  </aside>;
}

/** 지금 실행: 이 임무가 ACTIVE 로 배정된 내 로봇마다 실행 칸(05 §6.5 서버 길). 실행 칸이 그 로봇의 조종권을 쥐고 있다(탭을 떠나면 돌려줌).
 *  위에 «로봇에 배정»(POST /assignments · 멱등 key): 담당 로봇(총괄은 조직 로봇)만. 성공은 서버 답 뒤에만, 생기면 그 로봇 실행 칸이 바로 나온다 */
export function Runs({ x, robots, user, cancel }: { x?: Scenario; robots: Robot[]; user: Ctx['user']; cancel?: AbortSignal }) {
  const [all, setAll] = useState<Assignment[] | null>(null), [err, setErr] = useState(''), [n, setN] = useState(0);
  const [pick, setPick] = useState(''), [key, setKey] = useState(''), [busy, setBusy] = useState(false), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let live = true; setErr('');
    api.assignments(null, cancel).then((l) => { if (live) setAll(l.filter((a) => a.status === 'ACTIVE' || a.status === 'PENDING')); }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setErr(e.message); });
    return () => { live = false; };
  }, [n]);
  useEffect(() => { setMsg(null); setKey(''); }, [x?.id]);
  if (!x) return null;
  const here = all?.filter((a) => a.scenario_id === x.id && robots.some((r) => r.id === a.robot_id)) ?? [];
  const mine = here.filter((a) => a.status === 'ACTIVE'), waiting = here.filter((a) => a.status === 'PENDING');
  const may = (r: Robot) => user.role === 'ORG_ADMIN' || r.owner === user.id;
  const free = all ? robots.filter((r) => may(r) && !here.some((a) => a.robot_id === r.id)) : [];
  const rid = free.some((r) => r.id === pick) ? pick : free[0]?.id ?? '';
  const assign = () => {
    const r = robots.find((y) => y.id === rid);
    if (!r || busy) return;
    const k = key || crypto.randomUUID();   // 답을 못 받은 시도를 다시 보내면 같은 key(서버가 첫 결과를 돌려줌 · 두 번 배정 안 됨)
    setKey(k); setBusy(true); setMsg(null);
    api.assign({ scenario_id: x.id, scenario_version: x.version, robot_id: r.id }, k, cancel).then((a) => {
      setBusy(false); setKey('');
      setAll((l) => [...(l ?? []).filter((y) => y.id !== a.id), a]);
      setMsg({ ok: true, text: a.status === 'PENDING' ? `${r.name} 배정을 요청했습니다. 결재를 기다립니다.` : `${r.name} 에 배정했습니다.` });
    }, (e: ApiFail) => {
      setBusy(false);
      if (e.code === 'CANCELED') return;
      if (e.said) setKey('');   // 서버가 답한 거절 = 이 시도 끝. 답을 못 받았으면 key 를 그대로 둔다
      setMsg({ ok: false, text: e.said ? `배정하지 못했습니다. ${e.message} (${e.code})` : `배정 요청의 답을 받지 못했습니다. ${e.message} 다시 누르면 같은 요청으로 보냅니다.` });
    });
  };
  return <section className="mt-run" aria-label="지금 실행" data-run-list>
    <div className="mr" data-assign>
      <p className="lbl">로봇에 배정</p>
      {all && (free.length
        ? <div className="mr-row"><select className="fh-user" aria-label="배정할 로봇" value={rid} disabled={busy} onChange={(e) => { setPick(e.target.value); setKey(''); setMsg(null); }}>
          {free.map((r) => <option key={r.id} value={r.id}>{r.name}{r.sim ? ' (시뮬)' : ''}</option>)}</select>
          <button type="button" className="btn" disabled={busy} onClick={assign}>{busy ? '배정하는 중…' : '배정'}</button></div>
        : <p className="mr-gate"><span>{robots.some(may) ? '이 임무는 배정할 수 있는 로봇에 모두 배정되어 있습니다.' : '배정은 담당 로봇에만 할 수 있습니다. 이 계정이 맡은 로봇이 없습니다.'}</span></p>)}
      {msg && <p className={`fh-msg${msg.ok ? ' ok' : ''}`} role={msg.ok ? 'status' : 'alert'} data-assign-msg>{msg.text}</p>}
    </div>
    <p className="lbl">지금 실행</p>
    {mine.map((a) => <RunCtl key={a.id} robot={robots.find((r) => r.id === a.robot_id)!} scen={x} assign={a} watch user={user} />)}
    {waiting.map((a) => <p key={a.id} className="lv-note" data-assign-wait>{robots.find((r) => r.id === a.robot_id)?.name} · 배정 결재를 기다립니다.</p>)}
    {all && !mine.length && !waiting.length && <p className="lv-note">이 임무가 배정된 로봇이 없습니다. 위에서 로봇에 배정하면 여기서 실행합니다.</p>}
    {!all && !err && <p className="lv-note" role="status">배정을 불러오는 중…</p>}
    {err && <div className="fh-row"><p className="fh-msg" role="alert">배정을 받지 못했습니다. {err}</p><button type="button" className="btn" onClick={() => setN((k) => k + 1)}>다시 시도</button></div>}
  </section>;
}

/** 아래 오늘 일정(GET /schedule): 로봇별 줄 · 시각 눈금 · 지금 선 · kind 별 막대(확정 = 채움, 작성 중 = 테두리, 배터리 교체 = 회색) · 일정 추가가 겹친 막대 표시 */
function Day({ robots, p, names }: { robots: Robot[]; p: Plan; names: (id: string) => string | undefined }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const slots = p.slots ?? [];
  // 눈금 = 08~20, 그 밖 일정이 있으면 그 일정까지(«일정 N건» = 그린 막대 수)
  const lo = Math.floor(Math.min(DAY_FROM, ...slots.map((x) => hourOf(x.start)))), hi = Math.ceil(Math.max(DAY_TO, ...slots.map((x) => hourOf(x.end))));
  const HOURS = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i), span = hi - lo;
  const pos = (iso: string) => (hourOf(iso) - lo) / span, at = pos(now.toISOString());
  // 줄 = 받은 로봇 + 일정에만 있는 로봇(가용 목록의 이름)
  const rows = [...robots.map((r) => ({ id: r.id, name: r.name })), ...[...new Set(slots.map((x) => x.robot_id))].filter((id) => !robots.some((r) => r.id === id))
    .map((id) => ({ id, name: p.avail?.find((a) => a.robot_id === id)?.robot_name ?? '다른 로봇' }))];
  const bar = (x: ScheduleSlot) => { const a = pos(x.start), b = Math.max(a, pos(x.end));
    const label = slotLabel(x, names);
    return <span key={x.id} className={`mt-bar${(x.kind as string) === 'MAINTENANCE' ? ' mt-maint' : ''}`} data-slot={x.id} data-kind={x.kind} data-conflict={p.clash.includes(x.id) || undefined}
      style={{ left: `${a * 100}%`, width: `${(b - a) * 100}%` }} title={`${label} · ${hm(x.start)}~${hm(x.end)} · ${KIND[x.kind]}`}>{label}</span>; };
  return <section className="mt-card mt-day" aria-label="오늘 일정">
    <div className="mt-head"><h2>오늘 일정</h2><span className="lbl">로봇 {rows.length}대 · <span data-day-count>일정 {slots.length}건</span></span><span className="fh-grow" />
      <span className="mt-legend" data-legend>{(['CONFIRMED', 'DRAFT', 'BATTERY_SWAP', 'MAINTENANCE'] as const).map((k) => <span key={k}><i data-kind={k} aria-hidden="true" />{KIND[k]}</span>)}</span></div>
    <div className="mt-grid">
      <div className="mt-axis" aria-hidden="true"><span /><div className="mt-track">{HOURS.map((x, i) => <span key={x} style={{ left: `${(i / (HOURS.length - 1)) * 100}%` }}>{two(x)}</span>)}</div></div>
      {rows.map((r) => <div key={r.id} className="mt-line" data-day-robot={r.id}><b>{r.name}</b><div className="mt-track">{HOURS.map((x, i) => <i key={x} style={{ left: `${(i / (HOURS.length - 1)) * 100}%` }} />)}
        {slots.filter((x) => x.robot_id === r.id).map(bar)}</div></div>)}
      {at >= 0 && at <= 1 && <div className="mt-now-wrap" aria-hidden="true"><span /><div className="mt-track"><i className="mt-now" data-now style={{ left: `${at * 100}%` }} /></div></div>}
    </div>
    {!rows.length && <p className="lv-note">로봇이 없습니다.</p>}
    {!p.slots && !p.dayErr && <p className="lv-note" role="status">오늘 일정을 불러오는 중…</p>}
    {p.dayErr && <div className="fh-row"><p className="fh-msg" role="alert">오늘 일정을 받지 못했습니다. {p.dayErr}</p><button type="button" className="btn" onClick={p.again}>다시 시도</button></div>}
  </section>;
}

/** 미리 확인 본문: 이름이 비면 '-' (서버는 이름 필수 · 경로 판정과 무관) */
export const previewBody = (b: ScenarioWrite): ScenarioWrite => (b.name.trim() ? b : { ...b, name: '-' });

/** 하루 모의 실행용 운영일 일정(07:00 → 다음 07:00). 서버 GET /schedule 은 하루(자정 → 자정)라 운영일이 걸친 두 날을 받아 합침(같은 칸 한 번).
 *  slots = null 이면 받는 중 · err 가 있으면 받지 못함(빈 일정과 구별) */
export function useOpsDay(from: number, to: number) {
  const [slots, setSlots] = useState<ScheduleSlot[] | null>(null), [err, setErr] = useState(''), [n, setN] = useState(0);
  useEffect(() => {
    const ab = new AbortController();
    setSlots(null); setErr('');
    // 운영일은 서울 기준(opsDay) → 걸친 날도 서울 날짜 · 서울 시간대로 받음(단말 시간대와 무관 · Codex 검증 2)
    const days = [...new Set([opsDate(from), opsDate(to - 1)])];
    Promise.all(days.map((d) => api.schedule(d, OPS_TZ, ab.signal))).then((rs) => {
      const seen = new Set<string>();
      setSlots(rs.flatMap((r) => r.slots).filter((s) => { if (seen.has(s.id)) return false; seen.add(s.id); return Date.parse(s.end) > from && Date.parse(s.start) < to; }));
    }, (e: ApiFail) => { if (e.code !== 'CANCELED') setErr(e.message || '연결 실패'); });
    return () => ab.abort();
  }, [from, to, n]);
  return { slots, err, again: () => setN((k) => k + 1) };
}

// 지도 탭(01 MP-01·02·04·06, 02 F-MP-01·02·04, 03 §5.6, 05 §5 — S3a /sites·/map-versions·/uploads)과 관제 지도 칸의 층 고르기(FL-03).
// 나무·판·그림·요소는 서버 값 그대로 그린다. 편집 도구는 screens/mapedit.tsx(W4b), 판 비교·되돌리기는 screens/mapdiff.tsx(W4c), 로봇 점은 위치-판 묶기(D5) 뒤.
// 편집 저장·되돌리기·올리기는 누구나 바로 새 승인 판(10-27 결재 없음). 옛 PENDING 판은 «저장 기록»에 «적용 안 됨»으로 보인다. 화면 글에는 «판»을 쓰지 않는다(11-04 — 저장 시각·만든 사람으로 부름).
// 큰 그림은 <image> 가 쿠키로 따로 받는다 — 불러오기·실패는 이 칸 안 글로만, 머리줄·STOP 은 경계(App Guard) 밖.
import { useLang, type Lang } from '../lang';
import { mapName, placeLabel } from './u7/map-names';
import { keptMission } from './missiontab';
import { Map3D, modelOf } from './map3d';
import { DemoSite3D } from './u7/site3d';
import { factoryFrame } from './u4/simcam';
import { Thumb } from './mapthumb';
import { Empty } from '../empty';
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { MapBuilding, MapFeatures, MapFloor, MapSimObject, MapSite, MapTrail, MapUpload, MapVersion, MapZone, Scenario, SiteTree } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import type { Robot, Tone, User } from '../fake';
import { MapFrame, MapImage } from '../mapframe';
import { leaving, tabTop, scanFloorOf, scanHash } from '../menu';
import { Chip, inApp, type Ctx, type Dash } from '../screens';
import { Compare, Rollback } from './mapdiff';
import { History } from './u7/history';
import { Editor, Glyph, SAVE_W, featKeys, featName, featSub, kept } from './mapedit';
import { Hint, Locked, Menu, Pane, Pop, SideTitle, shut } from './mapscen';
import { MissionAdmin, ScenList, ScenarioEdit, SimOpen, keptPlan, useScenarios } from './missions';
import { simAt, twinOf } from '../simstart';
import { TrashLink, trashFail, type TrashKind } from './trash';
import { TerrainLink, VoxelView, voxelOf } from './voxelmap';
import { makers } from './mapmake';
import { UploadScreen } from './u7/upload';
import { FloorPost, FloorScan, ScanScreen } from './u7/scan';
import { SCAN } from './u7/floorflow';
import { CUBE, EDIT as PEN, HIST, LAYERS, FloorPick, PickU7, framesText, ic, light, pointsText, tagOf } from './u7/pick';
import { SlamSavedView } from './slammap';
import { MapSplat, splatKey } from './u4/mapsplat';
import { EDIT, KIND, Shapes, ZONE, aim, featPx, fillOf, floorName, floorsOf, isUpload, isVersion, pixelTo, reasonBad, shape, str, toPixel, useFit, useTree, keptVersion, keepVersion, versionFresh, type Place, purposeOf, demoOf, inMapTab, mapTabSite, mapRailSite, demoBoard, factoryDemo, Note, canon, type Purpose, type Msg } from './mapbase';
export { EDIT, KIND, Shapes, ZONE, aim, featPx, fillOf, zoneTone, floorName, floorsOf, isVersion, pixelTo, reasonBad, shape, toPixel, useFit, useTree, type Place, purposeOf, demoOf, inMapTab, mapTabSite, demoBoard, Note, canon, type Purpose, type Msg } from './mapbase';

/** 시뮬 탭 «짝 없는 층»(SIM-PAIR 11-09): 지도가 없거나 시뮬 세계·지형과 이어지지 않은 층(simAt 실패). v = 승인 판(못 받았으면 undefined → 모름 = false) */
const lone = (f: MapFloor, v?: MapVersion) => !f.approved_version_id || (!!v && typeof simAt(f, v) === 'string');
/** 짝 없는 층 안내 — 시뮬 지도는 지도 탭 «지형 만들기» 저장으로만 만든다(11-19 입구를 지도 탭으로) */
const LONE = <p className="fh-msg" role="status" data-lone>지형이 없는 층입니다 · 삭제하거나 지도 탭의 <a href="#/terrain" style={{ color: 'inherit', fontWeight: 700 }}>지형 만들기</a>로 다시 만드세요.</p>;
/** 어디서 도는지(RB-SCEN-SIMTAB 11-11) — 서버 값만: 장소 종류(purpose) + 승인 판 voxel_map(3D 지도 파일로 만든 실기 지도 = 시뮬 지형 있음). 판을 아직 못 받았으면 null(표시 안 함) */
export type Run = 'both' | 'real' | 'sim';
export const RUN: Record<Run, string> = { both: '실기·시뮬', real: '실기만', sim: '시뮬만' };
export const runOf = (p?: Place, vers: Record<string, MapVersion> = {}): Run | null => { const id = p?.floor.approved_version_id;
  return !p ? null : purposeOf(p.site) === 'SIM' ? 'sim' : !id ? 'real' : !vers[id] ? null : twinOf(vers[id]) ? 'both' : 'real'; };
/** 시나리오 = 그 층들로(시뮬은 한 층만 돈다 — 여러 층 실기 시나리오는 «실기만»). 실기·시뮬 장소를 섞은 시나리오는 서버가 막는다(SCENARIO_MIXED_PURPOSE) */
const scenRun = (x: Scenario, places: Place[], vers: Record<string, MapVersion>): Run | null => {
  const l = x.floor_ids.map((id) => runOf(places.find((p) => p.floor.id === id), vers));
  return !l.length || l.includes(null) ? null : l.includes('sim') ? 'sim' : l.length === 1 && l[0] === 'both' ? 'both' : 'real';
};
/** 판 그림 + 저장된 요소(구역·지점·연결점·지우개·벽 선). 그림을 못 받으면 칸 안 글 + 다시 불러오기 */
export type Layers = Record<'zones' | 'waypoints' | 'connectors' | 'edits', boolean>;
export function MapView({ v, fill, terrain, show, children }: { v: MapVersion; fill?: boolean; terrain?: boolean; show?: Layers; children?: ReactNode }) {
  const framing = useFit(v), f = show ? { zones: show.zones ? v.features.zones : [], waypoints: show.waypoints ? v.features.waypoints : [], connectors: show.connectors ? v.features.connectors : [], edits: show.edits ? v.features.edits : [], objects: v.features.objects } : v.features;   // 시뮬 물체(23)는 이 판에 있으면 늘(보이기 줄 없음 · 승인 화면 그대로)
  // 지형은 바닥 전체가 작업 공간이다. 물체 하나의 벽 범위로 잘라 시작하지 않는다.
  if (terrain) framing.fit = framing.full;
  const [at, setAt] = useState<'wait' | 'ok' | 'bad'>('wait'), [n, setN] = useState(0);
  // fill = 지도·시나리오 틀(.mx-map)을 꽉 채움 — 확대 단추는 지도 오른쪽 아래 겹침, 불러오기·실패 글은 지도 아래쪽 띠
  if (fill) return <>
    <MapFrame {...framing} photo={v} at={{ right: 8, bottom: 8, alignItems: 'flex-end' }} role="img" aria-label="지도" data-map style={{ display: 'block', width: '100%', height: '100%' }}>
      <MapImage key={n} id={v.id} width={v.width} height={v.height} onLoad={() => setAt('ok')} onError={() => setAt('bad')} />
      <Shapes v={v} f={f} />{children}
    </MapFrame>
    {at !== 'ok' && <div className="mx-over" style={{ top: 'auto', bottom: 48 }}>
      {at === 'wait' && <p className="lv-note" role="status">지도 그림을 불러오는 중</p>}
      {at === 'bad' && <div className="fh-row"><p className="fh-msg" role="alert">지도 그림을 불러오지 못했습니다. 네트워크를 확인한 뒤 다시 불러오세요.</p>
        <button type="button" className="btn" onClick={() => { setAt('wait'); setN(n + 1); }}>다시 불러오기</button></div>}</div>}
  </>;
  return <div>
      <MapFrame {...framing} photo={v} role="img" aria-label="지도" data-map style={{ display: 'block', width: '100%', maxHeight: '60vh', borderRadius: 8 }}>
        <MapImage key={n} id={v.id} width={v.width} height={v.height} onLoad={() => setAt('ok')} onError={() => setAt('bad')} />
        <Shapes v={v} f={v.features} />
      </MapFrame>
    {at === 'wait' && <p className="lv-note" role="status">지도 그림을 불러오는 중</p>}
    {at === 'bad' && <div className="fh-row"><p className="fh-msg" role="alert">지도 그림을 불러오지 못했습니다. 네트워크를 확인한 뒤 다시 불러오세요.</p>
      <button type="button" className="btn" onClick={() => { setAt('wait'); setN(n + 1); }}>다시 불러오기</button></div>}
  </div>;
}

const day = (at: string) => new Date(at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
/** 저장 기록 상태 이름. 옛 PENDING 판이 기준 판 이후 승인 판이 바뀌었으면 적용할 수 없다(서버 판정과 같은 규칙 — DB 에는 PENDING 으로 남음) */
/** 승인된 지도가 없는 층: 임무 편집기를 쓸 수 없어 「이 지도로 모의 실행」 을 막고 까닭 한 줄(Codex P2) */
export const NO_APPROVED_SIM = '이 층은 승인된 지도가 없어 모의 실행할 수 없습니다 · 지도를 승인한 뒤 누르세요';
export const stateOf = (v: MapVersion, approved: string | null): { tone: Tone; text: string } => v.id === approved ? { tone: 'ok', text: '지금 지도' }
  : v.status === 'PENDING' ? (v.base_version_id === approved ? { tone: 'warn', text: '적용 안 됨' } : { tone: 'bad', text: '적용 불가(지도가 바뀜)' })
  : v.status === 'REJECTED' ? { tone: 'bad', text: '반려됨' } : v.status === 'CANCELED' ? { tone: 'off', text: '취소됨' } : { tone: 'off', text: '지난 저장' };
/** 서버가 아직 PENDING(201)으로 받은 경우(결재 없는 서버 전) — 승인 판을 그대로 보인다 */
const asked: Msg = { text: '저장했지만 서버가 아직 적용하지 않았습니다. 적용되기 전에는 지금 지도를 그대로 씁니다.', ok: true };
const SAVED: Msg = { text: '저장했습니다. 다음 실행부터 이 지도를 씁니다.', ok: true };
/** 건물을 열 때 층: 층 번호 1, 없으면 가장 낮은 층 */
export const byLevel = (l: MapFloor[]) => [...l].sort((a, b) => a.level - b.level);
const firstFloor = (b: MapBuilding) => b.floors.find((f) => f.level === 1) ?? byLevel(b.floors)[0];

export type Kind = 'sites' | 'buildings' | 'floors';
/** 층을 열 때 바로 띄울 창: robot = 로봇으로 지도 만들기, file = 새 지도 올리기 */
export type Intent = 'robot' | 'file' | 'voxel' | 'history' | null;
type Make = '' | 'robot' | 'file' | 'fix';
const WHAT: Record<Kind, string> = { sites: '장소', buildings: '건물', floors: '층' };
const OBJ: Record<Kind, string> = { sites: '장소를', buildings: '건물을', floors: '층을' };
const TRASH: Record<Kind, TrashKind> = { sites: 'site', buildings: 'building', floors: 'floor' };
/** 휴지통으로 옮기기 409(§5.1) — 장소·건물은 휴지통 밖 하위가 남음, 층은 로봇·시뮬·실행·배정이 씀(서버 문구로 무엇인지) */
const IN_USE: Partial<Record<Kind, string>> = {
  sites: '안에 건물이 남은 장소는 삭제할 수 없습니다. 안의 건물을 먼저 삭제하세요.',
  buildings: '안에 층이 남은 건물은 삭제할 수 없습니다. 안의 층을 먼저 삭제하세요.',
};
/** 장소 바꾸기 실패 = 무엇이 + 어떻게(U8). 403 은 서버 문구 그대로 */
/** 데모(SIM) 현장의 지도 · 장소 저장은 서버가 409 SIM_PLACE_BY_TERRAIN 로 막는다 · 날것 대신 이 한 줄 */
/** 「지나온 경로」 켰을 때 한 줄(받는 중 · 줄 수 · 없음 · 실패) */
export const trailNote = (t: { list: MapTrail[] | null; bad?: boolean }, lang: Lang = 'ko') => t.bad ? '지나온 경로를 받지 못했습니다.' : !t.list ? '지나온 경로를 받는 중' : t.list.length ? (lang === 'en' ? `${t.list.length} runs in the last 24 hours` : `최근 24 시간 실행 ${t.list.length} 건`) : '최근 24 시간 이 지도에서 돈 실행이 없습니다.';
export const SIM_SAVE = '데모 현장 지도 판은 서버에서 아직 바꿀 수 없습니다. 판 편집 · 올리기 · 되돌리기는 실제 현장만 됩니다.';
/** 같은 층 번호가 이미 있음(현장 층 추가 409 · A1) */
export const FLOOR_EXISTS = '이 현장에 같은 층 번호가 이미 있습니다. 다른 층 번호를 넣으세요.';
/** 409 뒤 다시 받은 현장에 같은 번호 새 층이 다른 이름으로 생김(다른 사람이 만듦) · 그 층으로 잇지 않음(A1 낮음 A7) */
export const floorTaken = (name: string) => `이 층 번호에 방금 다른 이름의 층 「${name}」 이 만들어졌습니다. 그 층을 쓰려면 목록에서 고르고, 아니면 다른 층 번호를 넣으세요.`;
export const placeFail = (e: ApiFail, k: Kind) => (e.code === 'SIM_PLACE_BY_TERRAIN' ? e.message || SIM_SAVE : e.code === 'FLOOR_LEVEL_EXISTS' ? FLOOR_EXISTS : e.code === 'RESOURCE_IN_USE' && IN_USE[k] ? IN_USE[k] : e.status === 404 ? `이 ${OBJ[k]} 찾을 수 없습니다. 지워졌을 수 있어 목록을 다시 받습니다.` : trashFail(e));

/** 고치기 칸: 새로 만들기(parent) 또는 이름 바꾸기(id). 층은 층 번호(지하 1층 = -1)도 */
type Form = { kind: Kind; id?: string; parent?: string; title: string; at?: string; name: string; level: string };


/** 지도 탭(03 §5.6): ① 지도 고르기(건물 카드) → ② 그 건물 1층(가운데 지도 + 오른쪽 지도 요소, 위 줄 층 단추) → ⑤ 지도 편집. 시나리오는 없다(RB-MAP-NO-SCEN 11-18 — 시뮬 탭만).
 *  시뮬 탭(purpose SIM)은 같은 화면에 오른쪽 창 = ③ 시나리오 목록 → ④ 시나리오 열림(MAP-TAB-MERGE 11-03, 지도 요소 창은 지도 탭만 — RB-SIM-NO-MAPEL 11-18).
 *  장소 고치기는 총괄·운영 관리자 모두(서버 'O', PLACE-EDIT-OPEN 11-02) — ① 화면의 창에서. dash = PENDING 으로 받힌 뒤 배지 다시 받기 */
export function Maps(c: Pick<Ctx, 'user' | 'cancel'> & { robots?: Robot[]; dash?: Dash; purpose?: Purpose }) {
  const lang = useLang();
  const purpose = c.purpose ?? 'REAL', sim = purpose === 'SIM', t0 = useTree(c.cancel, true);   // 지도 탭 = 받아 둔 장소 나무를 첫 그림부터(팀장 12/03 06:44)
  // 지도 탭 = 실기 장소 + 데모 현장(mapTabSite · 등록 지도는 실제 지도와 같은 규칙 · 팀장 11/30 11:21), 시뮬 탭 = 시뮬 + 실기 장소(RB-SCEN-SIMTAB 11-11). 이름으로 거르지 않음 · 서버 purpose.
  // 장소 고치기(이름·삭제·만들기)는 그 탭 쓰임의 장소만(own · 데모 SIM 현장은 서버가 409 SIM_PLACE_BY_TERRAIN 으로 막아 지도 탭 관리에 넣지 않음)
  const own = (s: MapSite) => purposeOf(s) === purpose;
  const t = useMemo(() => ({ ...t0, tree: t0.tree && { ...t0.tree, items: sim ? t0.tree.items : t0.tree.items.flatMap((s) => mapRailSite(s) ?? []) } }), [t0.tree, t0.err, t0.down]);   // down = 서버 끊김 동안 오류 칸 숨김(W152)
  const admin = c.user.role === 'ORG_ADMIN', places = useMemo(() => floorsOf(t.tree), [t.tree]), robots = c.robots ?? [];
  const scan0 = sim ? '' : scanFloorOf(location.hash);   // #/map/scan/<층> = 새로고침 · 다시 로그인 전 열려 있던 스캔 화면(W139)
  // 위쪽 탭 「지도」 로 들어옴 = 고르기 화면(tabTop · 팀장 12/03 20:32). 폰 틀에서 이어 쓰는 편집(kept.d) · 스캔 주소는 그대로 그 층
  const [pick, setPick] = useState(() => scan0 || (kept.d?.floor ?? (!sim && tabTop.map ? '' : keptPlan.floor))), cur = places.find((p) => p.floor.id === pick);
  useEffect(() => { if (!sim) tabTop.map = false; }, []);   // 첫 그림에서 읽은 뒤 끔(StrictMode 두 번 부름에도 같은 값)
  const [sel, setSel0] = useState<string | null>(() => (keptPlan.kind === 'scenarios' && !kept.d ? keptPlan.sel : null)), setSel = (x: string | null) => { keptPlan.sel = x; setSel0(x); };
  const [madmin, setMadmin] = useState(() => keptPlan.kind === 'missions');
  const [manage, setManage] = useState(false);
  const [flow, setFlow] = useState('');
  const multi = !!cur && cur.building.floors.length >= 2;
  const [form, setForm] = useState<Form | null>(null), [ask, setAsk] = useState<{ kind: Kind; id: string; name: string } | null>(null);
  // make = 열린 장소 창('' = 닫힘): robot·file = «어느 층에?»(지도 만들기·파일 올리기 — 층을 고르거나 새로 만들면 그 층에서 그 창을 연다), fix = 고치기(지도 탭은 고른 층의 장소·건물·층, 시뮬 탭은 옛 «장소 고치기»)
  const [msg, setMsg] = useState<Msg>(null), [busy, setBusy] = useState(false), [make, setMake] = useState<Make>(''), [found, setFound] = useState<Msg>(null);
  const [intent, setIntent] = useState<Intent>(scan0 ? 'robot' : null), maker = !sim;   // intent = 층을 열 때 바로 띄울 창 · 스캔 권한은 ScanScreen 안에서(W70)
  const names = useNames(c.user, admin, c.cancel), [vers, putVer] = useVers(places, c.cancel);
  const run = async (k: Kind, f: () => Promise<unknown>, ok: string, act?: NonNullable<Msg>['act']) => {
    setBusy(true); setMsg(null);
    try { await f(); setForm(null); setAsk(null); setMsg({ text: ok, ok: true, act }); t.again(); return true; }
    catch (e) { const x = e as ApiFail; if (x.code === 'CANCELED') return false; setMsg({ text: placeFail(x, k) }); if (x.status === 404) t.again(); return false; }
    finally { setBusy(false); }
  };
  useEffect(() => { const f = scanFloorOf(location.hash); if (f && f !== pick) history.replaceState(null, '', '#/map'); }, [pick]);
  // 같은 탭 안 주소 바뀜(뒤로 · 앞으로 · 링크 붙여넣기 · 서버 끊김 중 · W156): 스캔 주소가 되면 그 층 스캔 화면, 스캔 주소에서 목록 주소로 바뀌면 목록.
  // App 의 want 는 스캔 화면이 주소를 replaceState 로 바꾼 뒤 같은 값이 다시 오면 바뀌지 않아(1e) 주소 바뀜 알림을 직접 받는다.
  // 층 목록을 못 받은 동안(서버 끊김)은 층 · 열 창(robot)만 정해 두고, 복귀 때 W151 다시 받기로 층이 오면 그 층 화면이 스캔으로 열림(run11: 기억한 층 = 스캔 층이면 층 화면 카드만 뜨고 주소가 #/map 으로 덮이던 것)
  const [scanN, setScanN] = useState(0), onHash = useRef<(e: HashChangeEvent) => void>(() => {});
  onHash.current = (e) => {
    const now = location.hash, was = e.oldURL ? new URL(e.oldURL).hash : '', f = scanFloorOf(now);
    if (f) { if (f === pick) { setIntent('robot'); setScanN((x) => x + 1); } else choose(f, 'robot'); }
    else if (scanFloorOf(was) && /^#\/?map\/?$/.test(now)) choose('');
  };
  useEffect(() => { if (sim) return undefined; const f = (e: HashChangeEvent) => onHash.current(e); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, [sim]);
  /** 층 고르기 · 시나리오가 열려 있으면 위 줄이 잠겨 여기로 오지 않는다. 저장 안 한 지도 편집은 leaving.ask 가 먼저 묻는다. '' = 지도 고르기 화면 */
  const choose = (id: string, then: Intent = null) => {
    const go = () => {
      setPick(id); setFlow(''); keptPlan.floor = id; setSel(null);
      setMsg(null); setFound(null); setMake(''); setIntent(then);
    };
    if (leaving.ask && id !== cur?.floor.id) leaving.ask(go); else go();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const name = form.name.trim(), level = Number(form.level), k = form.kind;
    if (!name) return setMsg({ text: '이름을 입력하세요.' });
    if (/[\p{Cc}\p{Cf}]/u.test(form.name)) return setMsg({ text: '이름에 줄바꿈·탭 같은 보이지 않는 글자는 쓸 수 없습니다.' });   // 서버도 422
    if (k === 'floors' && !(/^\s*-?\d+\s*$/.test(form.level) && Math.abs(level) <= 1000)) return setMsg({ text: '층 번호는 -1000~1000 사이 정수로 입력하세요(지하 1층 = -1).' });
    const p = k === 'floors' ? { name, level } : { name };
    run(k, async () => {
      if (form.id) return api.savePlace(k, form.id, p, c.cancel);
      if (k === 'sites') return api.createSite(name, purpose, c.cancel);
      if (k === 'buildings') return api.createBuilding(form.parent!, name, c.cancel);
      choose((await api.createFloor(form.parent!, { name, level }, c.cancel)).id, make === 'robot' || make === 'file' ? make : null);
    },form.id ? '이름을 바꿨습니다.' : `${OBJ[k]} 만들었습니다.`);
  };
  const open = (f: Omit<Form, 'name' | 'level'> & { name?: string; level?: number }) => { setForm({ ...f, name: f.name ?? '', level: String(f.level ?? 1) }); setAsk(null); setMsg(null); };
  // 휴지통으로(DELETE, §5.1) + 안내의 «되돌리기» = 복원
  // 지금 연 층(또는 그 건물·장소)을 지우면 고르기 화면으로 — 안내·«되돌리기»가 남게 창은 열어 둔다
  const remove = async ({ kind, id, name }: { kind: Kind; id: string; name: string }) => {
    const ok = await run(kind, () => api.deletePlace(kind, id, c.cancel), `${name} ${OBJ[kind]} 휴지통으로 옮겼습니다.`,
      { label: '되돌리기', run: () => run(kind, () => api.restore(TRASH[kind], id, c.cancel), `${name} ${OBJ[kind]} 되돌렸습니다.`) });
    if (ok && cur && [cur.floor.id, cur.building.id, cur.site.id].includes(id)) { setPick(''); keptPlan.floor = ''; setSel(null); setIntent(null); }
  };
  /** 관리 줄 휴지통(W60 · 팀장 12:28 「테스트가 안 지워짐」): 서버는 안에 건물 · 층이 남은 장소를 409 RESOURCE_IN_USE 로 거절하고,
   *  옛 화면은 그 까닭과 확인 칸을 목록 맨 아래에 그려 보이지 않았다. 이제 안쪽(층 → 건물 → 장소) 순서로 지우고, 거절되면 까닭을 그 줄에 돌려준다.
   *  「되돌리기」 = 지운 순서의 반대(장소 → 건물 → 층)로 복원 */
  const trashAll = async (kind: Kind, x: { id: string; name: string; buildings?: MapBuilding[]; floors?: MapFloor[] }) => {
    const bs = kind === 'sites' ? x.buildings ?? [] : [], fs = kind === 'sites' ? bs.flatMap((b) => b.floors) : kind === 'buildings' ? x.floors ?? [] : [];
    const order: [Kind, string][] = [...fs.map((f) => ['floors', f.id] as [Kind, string]), ...bs.map((b) => ['buildings', b.id] as [Kind, string]), [kind, x.id]];
    const gone: [Kind, string][] = [];
    setBusy(true);
    try {
      for (const [k, id] of order) { await api.deletePlace(k, id, c.cancel); gone.push([k, id]); }
      setFound({ text: `${mapName(x.name, lang)} 휴지통으로 옮김`, ok: true, act: { label: '되돌리기', run: async () => {
        setFound(null);
        try { for (const [k, id] of [...gone].reverse()) await api.restore(TRASH[k], id, c.cancel); setFound({ text: `${mapName(x.name, lang)} 되돌림`, ok: true }); }
        catch (e) { const f = e as ApiFail; if (f.code !== 'CANCELED') setFound({ text: `되돌리지 못했습니다. ${f.message}` }); }
        t.again(); } } });
      if (cur && gone.some(([, id]) => [cur.floor.id, cur.building.id, cur.site.id].includes(id))) { setPick(''); keptPlan.floor = ''; }
      return '';
    } catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return '';
      const k = order[gone.length]?.[0] ?? kind;
      return placeFail(f, k) + (gone.length ? ' 안에서 먼저 옮긴 것은 휴지통에 있습니다.' : '');
    } finally { setBusy(false); t.again(); }
  };
  // 장소 창(총괄·운영 관리자): 이름 바꾸기·삭제(휴지통으로)
  const tools = (kind: Kind, x: { id: string; name: string; level?: number }) => <span className="fh-row mx-acts">
    <button type="button" className={sim ? 'btn' : 'btns'} disabled={busy} onClick={() => open({ kind, id: x.id, title: `${WHAT[kind]} 이름 바꾸기`, at: x.name, name: x.name, level: x.level })}>이름 바꾸기</button>
    <button type="button" className={sim ? 'btn' : 'btns'} disabled={busy} onClick={() => { setAsk({ kind, id: x.id, name: x.name }); setForm(null); setMsg(null); }}>삭제</button></span>;

  const [q, setQ] = useState(''), hit = (...s: string[]) => s.join(' ').toLowerCase().includes(q.trim().toLowerCase());
  const label = cur ? (lang === 'en' && !sim ? placeLabel(cur, lang) : `${cur.site.name} › ${cur.building.name} › ${cur.floor.name}`) : '';
  // 장소 창 — 지도 탭 «어느 층에?»는 층 고르기 + 장소·건물·층 만들기, 시뮬 탭 «장소 고치기»는 이름 바꾸기·삭제만(SIM-PAIR 11-09 — 시뮬 지도는 지도 탭 «+ 지형 만들기» 하나로만 생긴다)
  // 장소 창 아래칸(만들기·이름 바꾸기 칸, 삭제 확인, 안내) — 장소 창(placeBody)과 층 고치기 창(fixBody)이 같이 쓴다
  const edits = <div className="mx-dlg-foot">
    {form && <form className={sim ? 'fh-form' : 'fh-form u7-edit'} onSubmit={submit} noValidate aria-label={form.at ? `${form.title} · ${form.at}` : form.title} data-place-form={form.kind}>
      <b>{form.title}{form.at && <span className="mu2" translate="no"> · {mapName(form.at, lang)}</span>}</b>
      <label className={sim ? 'fh-field' : 'fh-field u7-register-field'}><span>이름</span><input className="inp" maxLength={128} value={form.name} autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      {form.kind === 'floors' && <label className={sim ? 'fh-field' : 'fh-field u7-register-field'}><span>층 번호(지하 1층 = -1)</span><input className="inp" inputMode="numeric" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })} /></label>}
      <div className="fh-row"><button type="submit" className={sim ? 'btn pri' : 'btnp'} disabled={busy}>저장</button><button type="button" className={sim ? 'btn' : 'btns'} onClick={() => setForm(null)}>취소</button></div>
    </form>}
    {ask && <div className={sim ? 'mx-ask' : 'mx-ask u7-edit'} role="group" aria-label="확인" data-place-ask>
      <p><b><span translate="no">{mapName(ask.name, lang)}</span> {OBJ[ask.kind]} 휴지통으로 옮길까요?</b> 휴지통에서 복원하거나 완전 삭제할 수 있습니다.</p>
      <div className="fh-row"><button type="button" className={sim ? 'btn' : 'btns'} onClick={() => setAsk(null)}>취소</button>
        <button type="button" className={sim ? 'btn bad' : 'btns u7-bad'} disabled={busy} onClick={() => remove(ask)}>삭제</button></div>
    </div>}
    <Note m={msg} />
    {t.err && !t.down && <div className="fh-row"><p className="fh-msg" role="alert">장소 목록을 받지 못했습니다. {t.err}</p><button type="button" className="btn" onClick={t.again}>다시 시도</button></div>}
    {!t.tree && !t.err && !t.down && <p className="lv-note" role="status">장소 목록을 불러오는 중</p>}
  </div>;
  // where(지도 탭 «어느 층에?»)는 층 고르기·만들기만 — 고치기는 층 화면 «이름 바꾸기 · 삭제»(fixBody).
  // 단, 층이 하나도 없는 장소·건물은 들어갈 층 화면이 없으니 그 줄에 이름 바꾸기·삭제를 둔다(REVIEW-341)
  const where = make === 'robot' || make === 'file', fixing = (k: Kind, x: { id: string; name: string; level?: number }, empty = false) => (where && !empty ? null : tools(k, x));
  const placeBody = <div role="group" aria-label="장소" className="fh-form">
    {places.length > 4 && <input className="inp" type="search" aria-label="장소 거르기" placeholder="장소·건물·층 이름으로 거르기" value={q} onChange={(e) => setQ(e.target.value)} />}
    <div className="mx-tree">{t.tree?.items.filter((s) => own(s) && (!q.trim() || s.buildings.some((b) => hit(s.name, b.name) || b.floors.some((f) => hit(s.name, b.name, f.name))) || hit(s.name))).map((s) => <div key={s.id} aria-label={`장소 ${s.name}`} className="mx-tsite">
      <div className="fh-row"><b className="fh-grow">{mapName(s.name, lang)}</b>{fixing('sites', s, s.buildings.every((b) => !b.floors.length))}
        {!sim && <button type="button" className="btn mx-add" disabled={busy} onClick={() => open({ kind: 'buildings', parent: s.id, title: '새 건물', at: s.name })}>+ 건물</button>}</div>
      {s.buildings.filter((b) => !q.trim() || hit(s.name) || hit(s.name, b.name) || b.floors.some((f) => hit(s.name, b.name, f.name))).map((b) => <div key={b.id} className="mx-tbld">
        <div className="fh-row"><span className="fh-grow">{mapName(b.name, lang)}</span>{fixing('buildings', b, !b.floors.length)}
          {!sim && <button type="button" className="btn mx-add" disabled={busy} onClick={() => open({ kind: 'floors', parent: b.id, title: '새 층', at: b.name })}>+ 층</button>}</div>
        <ul className="fh-list" aria-label={`${b.name} 층`}>{b.floors.filter((f) => !q.trim() || hit(s.name, b.name, f.name)).map((f) => <li key={f.id} className="fh-row">
          <button type="button" onClick={() => choose(f.id, where ? make as Intent : null)}><span className="fh-grow">{mapName(f.name, lang)}</span>
            {f.approved_version_id && <span className="lv-chip ok">지도 있음</span>}</button>{fixing('floors', f)}</li>)}</ul>
        {!b.floors.length && <p className="lv-note">아직 층이 없습니다.</p>}
      </div>)}
      {!s.buildings.length && <p className="lv-note">아직 건물이 없습니다.</p>}
    </div>)}</div>
    {t.tree && !t.tree.items.some(own) && <p className="lv-note">{sim ? '등록된 시뮬 장소가 없습니다. 시뮬 지도는 지도 탭의 + 지형 만들기로 만듭니다.' : '등록된 장소가 없습니다. + 장소로 만드세요.'}</p>}
    {!sim && <button type="button" className="btn mx-new" disabled={busy} onClick={() => open({ kind: 'sites', title: '새 장소' })}>+ 장소</button>}
    <div className="fh-row mx-dlg-util"><span className="lv-note fh-grow">지운 장소·건물·층은 휴지통에서 되돌립니다.</span><TrashLink /></div>
    {edits}
  </div>;
  // 고른 층 화면의 고치기 창(지도 탭): 이 장소·건물·층의 이름 바꾸기·삭제(휴지통) — 권한은 서버 'O'(총괄·운영 관리자 모두)
  const fixBody = <div role="group" aria-label="고치기" className="fh-form">
    {cur && <div aria-label="이 지도의 장소" className="mx-fix">{([['sites', cur.site], ['buildings', cur.building], ['floors', cur.floor]] as const).map(([k, x]) =>
      <div key={k} className="fh-row" aria-label={`${WHAT[k]} ${x.name}`} data-fix={k}><span className="lbl">{WHAT[k]}</span><b className="fh-grow">{mapName(x.name, lang)}</b>{tools(k, x)}</div>)}</div>}
    <div className="fh-row mx-dlg-util"><span className="lv-note fh-grow">지운 장소·건물·층은 휴지통에서 되돌립니다.</span><TrashLink /></div>
    {edits}
  </div>;
  // 왼쪽 위 = «‹ 모든 지도 보기» + 2층 이상 건물은 층 단추·«전체 층 겹쳐 보기»(보기만, 층 레이어 10-30)
  const back = cur && <button type="button" className="btn" data-to-chooser onClick={() => choose('')}>‹ 모든 지도 보기</button>;
  const side = cur && multi && <span className="mx-seg" role="group" aria-label="층" data-floors>{[...byLevel(cur.building.floors)].reverse().map((f) =>
      <button key={f.id} type="button" className="btn" aria-pressed={f.id === cur.floor.id} data-floor={f.id} onClick={() => choose(f.id)}>{mapName(f.name, lang)}</button>)}</span>;
  const top = cur && <>{back}{side}</>;

  if (madmin && sim) return <MissionAdmin user={c.user} robots={robots} cancel={c.cancel} back={() => setMadmin(false)} />;
  const shut0 = () => { setMake(''); setForm(null); setAsk(null); };
  const title = make === 'file' ? '파일 올리기 · 어느 층에?' : sim ? '장소 고치기' : '이름 바꾸기·삭제';
  const pop = <Pop open={!!make} close={shut0} label={make ? title : '장소'}>
    {make === 'fix' && !sim ? <><p className="lv-note mx-lead">이 지도의 장소·건물·층 이름을 바꾸거나 휴지통으로 옮깁니다.</p>{fixBody}</>
      : make && <><p className="lv-note mx-lead">{sim ? '시뮬 장소의 이름을 바꾸거나 지웁니다. 새 시뮬 지도는 지도 탭의 + 지형 만들기로 만듭니다.'
        : `지도 파일을 올릴 층을 고르세요. 없으면 + 장소, + 건물, + 층 단추로 만듭니다.`}</p>{placeBody}</>}
  </Pop>;
  // 층 화면 «··· › 이름 바꾸기 · 삭제» = 시안 u7 틀 화면 안 칸(옛 창 없음) · 지운 것은 휴지통 · 확인은 같은 칸 안
  if (!sim && cur && make === 'fix') return <UploadScreen label="고치기" place={cur} back={() => { shut0(); setMsg(null); setIntent(null); }} lock={busy} head={`이름 바꾸기 · 삭제 · ${cur.building.name} ${cur.floor.name}`}
    side={{ ttl: '이름 바꾸기 · 삭제', text: '이 지도의 장소 · 건물 · 층 이름을 바꾸거나 휴지통으로 옮깁니다.', foot: '지운 장소 · 건물 · 층은 휴지통에서 되돌립니다.' }}>
    {fixBody}
  </UploadScreen>;
  if (cur) return <>{sim ? <Floor key={cur.floor.id} p={cur} admin={admin} names={names} cancel={c.cancel} again={t.again} told={() => c.dash?.again()} top={top} name={label} user={c.user} robots={robots} open0={intent}
      places={places} sel={sel} setSel={setSel} toAdmin={() => setMadmin(true)} run={(x) => scenRun(x, places, vers)} />
    : <FloorView key={cur.floor.id} scanN={scanN} pickFloor={choose} p={cur} admin={admin} names={names} cancel={c.cancel} again={t.again} told={() => c.dash?.again()} top={back} toPick={() => choose('')} side={side} name={label} user={c.user} robots={robots} places={places} open0={intent}
      fix={() => { setForm(null); setAsk(null); setMsg(null); setMake('fix'); }} toFlow={() => { const f = cur.floor.id; const go = () => { setFlow(f); setPick(''); keptPlan.floor = ''; setIntent(null); }; if (leaving.ask) leaving.ask(go); else go(); }} toScen={(id) => { keptPlan.floor = cur.floor.id; location.hash = id ? `#/mission/${encodeURIComponent(id)}` : '#/missions'; }} />}   {/* 겹침 «예» = 임무 탭에서 그 임무 · u7_3 «이 지도로 모의 실행» = 시안 u6_6 (임무 탭, 그 층) */}
    {pop}</>;
  const mk = (k: Make) => { setForm(null); setAsk(null); setMsg(null); setMake(k); };
  // W60: 파일은 고르기의 오른쪽 칸에 올리고, 스캔은 층의 u7_6 화면에서 한다.
  if (!sim) return <PickU7 key={flow} admin={admin} cancel={c.cancel} t={t} places={places} vers={vers} choose={choose} note={found} manage={manage} setManage={setManage} onMeta={putVer}
    user={c.user} robots={robots} start={flow} onRestore={() => setFound(null)}
    ed={{ own, busy, edits: !make && edits,
      save: async (kind, id, raw, lv) => {
        const name = raw.trim(), level = Number(lv);
        if (!name) return '이름을 입력하세요.';
        if (/[\p{Cc}\p{Cf}]/u.test(raw)) return '이름에 줄바꿈이나 탭은 쓸 수 없습니다.';
        if (kind === 'floors' && !(/^\s*-?\d+\s*$/.test(lv ?? '') && Math.abs(level) <= 1000)) return '층 번호는 -1000부터 1000 사이 정수입니다. 지하 1층은 -1.';
        try { await api.savePlace(kind, id, kind === 'floors' ? { name, level } : { name }, c.cancel); t.again(); return ''; }
        catch (e) { const x = e as ApiFail; if (x.code === 'CANCELED') return ''; if (x.status === 404) t.again(); return placeFail(x, kind); }
      },
      trash: (kind, x) => trashAll(kind, x),
      add: (kind, parent) => open(kind === 'sites' ? { kind, title: '새 장소' } : { kind, parent: parent!.id, title: `새 ${WHAT[kind]}`, at: parent!.name }) }}>
    {pop}
  </PickU7>;
  return <Chooser sim={sim} maker={maker} t={t} places={places} vers={vers} choose={choose} make={mk} note={found} cancel={c.cancel}>
    {pop}
  </Chooser>;
}

/** 시뮬 탭 아래 칸(SIM-REAL-SPLIT 11-09): SIM 장소의 지도·시나리오 — 지도 탭과 같은 화면(Maps purpose SIM), 배정·결재 대신 «시뮬에서 실행». 앱 안(폰)은 숨김 */
export function SimPlaces({ user, robots }: { user: User; robots: Robot[] }) {
  if (inApp()) return null;
  return <section className="lv-card" aria-label="시뮬 지도·시나리오" data-sim-places style={{ flexBasis: '100%', height: '80vh', minHeight: 480, padding: 0, overflow: 'hidden', display: 'flex' }}>
    <Maps user={user} robots={robots} purpose="SIM" /></section>;
}

/** 카드 그림 층: 1층, 그 층에 지도가 없으면 지도 있는 가장 낮은 층 */
export const picFloor = (b: MapBuilding) => [firstFloor(b), ...byLevel(b.floors)].find((x) => x?.approved_version_id);

/** 판 크기(m) · 넓이(m²) · 날짜 · 판 번호 — 시안 u7 의 「50 만 m² (900 × 560 m) · 11/20 · v3」 를 받은 값으로만 */
export const meters = (v: MapVersion) => { const w = v.width * v.resolution, h = v.height * v.resolution, r = (x: number) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10);
  return { wh: `${r(w)} × ${r(h)} m`, area: areaText(w * h) }; };
/** 넓이 글(시안 u7 꼴): 1 만 m² 부터 「50 만 m²」 「4.2 만 m²」(10 만 이상은 정수, 그 아래는 소수 한 자리), 그 아래는 「8,400 m²」 */
export const areaText = (a: number) => { if (a < 10000) return `${(a >= 10 ? Math.round(a) : Math.round(a * 10) / 10).toLocaleString('ko-KR')} m²`;
  const m = a / 10000; return `${m >= 10 ? Math.round(m) : Math.round(m * 10) / 10} 만 m²`; };
export const md = (at: string) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()}`; };
/** 만든 방법(판 source · 3D 파일 · 시뮬 지형) */
export const howMade = (v: MapVersion) => (v.provenance === 'SIMULATION' ? '시뮬 지형' : voxelOf(v) ? '3D 지도 파일' : v.source === 'SLAM' ? '로봇으로 그림' : v.source === 'EDIT' ? '지도 고침' : v.source === 'ROLLBACK' ? '되돌림' : '파일 올림');
export const nogo = (v: MapVersion) => v.features.zones.filter((z) => z.type === 'NO_GO').length;

/** ① 지도 고르기(첫 화면): «어느 지도에서 일할까요?» + 장소별 건물 카드(11-11 «마지막에 본 지도» 카드 뺌·그림 크게)(카드 전체가 단추 — 그 건물 1층을 연다) + 찾기·휴지통.
 *  지도 탭 = «+ 지도 만들기»(로봇, 담당 운영자만)·«+ 파일 올리기» — 둘 다 «어느 층에?»(11-12 현민님), 장소 고치기는 층 화면 + «+ 지형 만들기»(11-19 시뮬 탭에서 옮김). 시뮬 탭 = «장소 고치기» */
function Chooser({ sim, maker, t, places, vers, choose, make, note, cancel, children }: { sim: boolean; maker: boolean; t: ReturnType<typeof useTree>; places: Place[]; vers: Record<string, MapVersion>; choose: (id: string) => void; make: (k: Make) => void; note: Msg; cancel?: AbortSignal;
  children: ReactNode }) {
  const [q, setQ] = useState(''), counts = useCounts(sim, cancel);
  const hit = (p: Place) => `${p.site.name} ${p.building.name} ${p.floor.name}`.toLowerCase().includes(q.trim().toLowerCase());
  /** 카드 아래 줄: 층 수(2층 이상만)·시나리오 수(시뮬 탭만, 여러 층 시나리오는 한 번만)·지형 없음(시뮬 탭은 모든 층이 짝 없으면 «지형 없음» — 서버 정리 전 옛 층) */
  // + 어디서 도는지(RB-SCEN-SIMTAB 11-11 — 카드 그림 층 기준, 판을 받기 전엔 없음)
  const facts = (s: MapSite, b: MapBuilding) => { const r = runOf({ site: s, building: b, floor: picFloor(b) ?? firstFloor(b) }, vers);
    return <small className="fh-row">{b.floors.length >= 2 && <span>층 {b.floors.length}</span>}
    {sim && <span>{counts ? `시나리오 ${new Set(b.floors.flatMap((f) => counts[f.id] ?? [])).size}` : counts === null ? '시나리오 ?' : ''}</span>}
    {r && <span className={`lv-chip ${r === 'both' ? 'ok' : 'off'}`} data-run={r}>{RUN[r]}</span>}
    {sim && purposeOf(s) === 'SIM' && b.floors.every((f) => lone(f, f.approved_version_id ? vers[f.approved_version_id] : undefined)) && <span className="lv-chip off" data-lone>지형 만들기 전</span>}{/* 「지도 없음」 칩 없음(팀장 21:32 · W109) */}
    {!sim && b.floors.some((f) => f.approved_version_id && voxelOf(vers[f.approved_version_id])) && <span className="lv-chip" data-voxel-chip title="3D 지도 파일에서 만든 지도 · 시뮬 지형 연결됨">3D</span>}</small>; };
  const thumb = (b: MapBuilding) => { const id = picFloor(b)?.approved_version_id; return <Thumb key={id ?? ''} id={id} v={id ? vers[id] : undefined} />; };
  const shown = places.filter(hit), sites = t.tree?.items.filter((s) => shown.some((p) => p.site.id === s.id)) ?? [];
  const none = !!t.tree && !sim && !places.length;   // 지도 0 개(U11-04 빈 화면)
  return <section className="mx" aria-label="지도 고르기">
    <div className="mx-scroll"><div className="mx-choose">
      <h2>{sim ? '어느 지도로 시뮬할까요?' : '어느 지도에서 일할까요?'}</h2>
      <p className="lv-note">{sim ? '지도를 고르면 위쪽 시뮬 열기로 시뮬을 열고, 그 지도의 시나리오를 만들고 고쳐 시뮬에서 실행합니다. 실기 지도의 시나리오도 여기서 고칩니다(실기 로봇은 조종 화면에서 시나리오를 고릅니다).'
        : <>지도를 고르면 그 지도의 구역·벽을 보고 고칩니다. <a href="#/missions" data-mission-link>임무(경로·할 일)는 임무 탭에서 만들고 고칩니다</a></>}</p>
      <Note m={note} />
      <div className="fh-row"><input className="inp fh-grow" type="search" aria-label="지도 찾기" placeholder="장소·건물·층 이름으로 찾기" value={q} onChange={(e) => setQ(e.target.value)} />
        {sim ? <button type="button" className="btn" onClick={() => make('fix')}>장소 고치기</button>
          // 지도 0 개면 빈 칸(아래)의 단추와 같은 위 단추는 숨긴다. 칠한 단추는 STOP 말고 하나(U11-04 검수)
          : <>{maker && !none && <button type="button" className="btn pri" data-make-robot onClick={() => make('robot')}>+ 지도 만들기</button>}
            {(maker || !none) && <button type="button" className={`btn${maker ? '' : ' pri'}`} data-make-file onClick={() => make('file')}>+ 파일 올리기</button>}
            {!inApp() && <a className="btn" href="#/terrain" style={{ textDecoration: 'none' }} data-terrain-enter>+ 지형 만들기</a>}</>}</div>
      {sites.map((s) => <section key={s.id} className="mx-site" aria-label={`장소 ${s.name}`}><h3 className="lbl">{s.name}</h3>
        <div className="mx-cards">{s.buildings.filter((b) => shown.some((p) => p.building.id === b.id)).map((b) =>
          <button key={b.id} type="button" className="card mx-bld" data-building={b.id} onClick={() => choose(firstFloor(b).id)}>{thumb(b)}<b>{b.name}</b>{facts(s, b)}</button>)}</div></section>)}
      {/* 시뮬 탭: 실기 카드는 보이되 시뮬로 쓸 지도(시뮬 장소·3D 실기)가 하나도 없으면 안내 — 판을 아직 못 받은 층(null)은 모름이라 안내 안 함 */}
      {t.tree && sim && places.every((p) => runOf(p, vers) === 'real') && <p className="lv-note" data-empty>서버 시뮬 지도가 없습니다. 지도 탭의 + 지형 만들기로 지형을 저장하면 여기에 보입니다.</p>}
      {/* 지도 0 개(U11-04 빈 화면 · u11_7): 아이콘 · 한 줄 까닭 · 다음 할 일 하나(담당 실기가 있으면 로봇으로 그리기, 없으면 파일 올리기) */}
      {none && <Empty kind="map" title="아직 지도가 없습니다" card={false}
        why={maker ? '담당 실기 로봇이 돌아다니며 그리거나 지도 파일을 올리면 여기에 보입니다.' : '지도 파일(그림 · yaml)을 올리면 여기에 보입니다.'}>
        {maker ? <button type="button" className="btn pri" onClick={() => make('robot')}>+ 지도 만들기</button>
          : <button type="button" className="btn pri" onClick={() => make('file')}>+ 파일 올리기</button>}</Empty>}
      {t.tree && !!places.length && !shown.length && <p className="lv-note">{q.trim()}에 맞는 지도가 없습니다.</p>}
      {t.err && <div className="fh-row"><p className="fh-msg" role="alert">장소 목록을 받지 못했습니다. {t.err}</p><button type="button" className="btn" onClick={t.again}>다시 시도</button></div>}
      {!t.tree && !t.err && <p className="lv-note" role="status">장소 목록을 불러오는 중</p>}
      <div className="fh-row"><TrashLink /><span className="lv-note">{sim ? '지운 장소·층·시나리오는 휴지통에서 되돌립니다.' : '지운 장소·층은 휴지통에서 되돌립니다.'}</span></div>
    </div></div>
    {children}
  </section>;
}

/** 층마다 시나리오 id(휴지통 제외) — 시뮬 탭 지도 고르기 카드의 시나리오 수(지도 탭은 받지 않음). 받는 중 undefined, 못 받으면 null */
function useCounts(on: boolean, cancel?: AbortSignal) {
  const [m, setM] = useState<Record<string, string[]> | null>();
  useEffect(() => {
    if (!on) return;
    let live = true;
    api.allPlans('scenarios', cancel).then((l) => { const o: Record<string, string[]> = {};
      for (const x of l as Scenario[]) if (x && !x.archived_at && Array.isArray(x.floor_ids)) for (const f of x.floor_ids) (o[f] ??= []).push(x.id);
      if (live) setM(o); }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setM(null); });
    return () => { live = false; };
  }, []);
  return m;
}

/** 시뮬 탭의 고른 층 하나: 이 층 시나리오 목록·마우스 올린 시나리오(지도에 경로)를 들고 ② 지도 보기(FloorView) ↔ ④ 시나리오 열림을 가른다 */
function Floor({ p, sel, setSel, toAdmin, run, user, robots, places, cancel, top, name, ...v }: { p: Place; admin: boolean; open0: Intent; names: (id: string) => string | undefined; cancel?: AbortSignal; again: () => void; told: () => void;
  top: ReactNode; name: string; user: User; robots: Robot[]; places: Place[]; sel: string | null; setSel: (x: string | null) => void; toAdmin: () => void; run: (x: Scenario) => Run | null }) {
  const [mine, setMine] = useState(false), l = useScenarios(p.floor.id, mine, cancel), [hov, setHov] = useState<Scenario | null>(null), [n, setN] = useState(0), [msg, setMsg] = useState<Msg>(null), [slot, setSlot] = useState<HTMLElement | null>(null);
  const scenN = l.busy && !l.items.length ? '' : `${l.items.length}${l.next ? '+' : ''}`, title = <SideTitle scen n={scenN} />;   // 오른쪽 창 = 시나리오만(RB-SIM-NO-MAPEL 11-18)
  const openScen = (id: string) => { setMsg(null); if (!id) setN((x) => x + 1); setSel(id); };
  if (sel != null) return <section className="mx" aria-label="시나리오 편집">
    <div className="mx-bar"><Locked text={name} why="시나리오를 닫으면 지도를 바꿀 수 있습니다" /><span className="mx-tag mx-why">시나리오를 닫으면 지도를 바꿀 수 있습니다</span><span ref={setSlot} style={{ display: 'contents' }} /></div>
    <ScenarioEdit id={sel} n={n} user={user} robots={robots} cancel={cancel} places={places} treeAgain={v.again} floor={p.floor.id} slot={slot} side={title}
      close={() => setSel(null)} top={msg && <Note m={msg} />} done={(x, m) => { l.again(); setMsg(m); if (x && x.id !== sel) setSel(x.id); }} />
  </section>;
  return <FloorView {...v} p={p} sim user={user} robots={robots} places={places} toScen={openScen} cancel={cancel} top={top} name={name} scenN={scenN} head={title} hov={hov}
    scenList={<ScenList run={run} l={l} mine={mine} setMine={setMine} floor={p.floor.id} approved={p.floor.approved_version_id} open={openScen} hover={setHov} admin={toAdmin} top={msg && <Note m={msg} />} />} />;
}

/** 지도 위 시나리오 경로 미리보기(목록에서 마우스를 올린 시나리오 — 이 층 지점만, 번호 + 점선) */
/** 지나온 경로 겹(LIST 24 · 시안 u7_3 「보이기 · 지나온 경로」): 실행마다 한 줄, 최근 것이 진하게. 5 m 넘게 건너뛴 자세(다시 띄움 · 순간 이동)는
 *  줄을 끊는다. 로봇 이름은 로봇마다 가장 최근 실행 끝 한 번만 */
export const trailRuns = (pts: readonly (readonly [number, number])[], gap = 5) => {
  const out: [number, number][][] = [];
  pts.forEach(([x, y], i) => { const q = pts[i - 1]; if (!q || Math.hypot(x - q[0], y - q[1]) > gap) out.push([]); out[out.length - 1].push([x, y]); });
  return out.filter((r) => r.length > 1);
};
function Trails({ v, list }: { v: Pick<MapVersion, 'origin' | 'resolution' | 'height' | 'width'>; list: MapTrail[] }) {
  const rr = Math.max(v.width, v.height) / 160, named = new Set<string>();
  return <g data-trails style={{ pointerEvents: 'none' }}>{list.map((t, i) => {
    const runs = trailRuns(t.points), last = runs[runs.length - 1]?.[runs[runs.length - 1].length - 1], first = !named.has(t.robot_id);
    named.add(t.robot_id);
    const [ex, ey] = last ? toPixel(v, last[0], last[1]) : [0, 0];
    return <g key={t.run_id} data-trail={t.run_id} style={{ opacity: Math.max(0.35, 1 - i * 0.1) }}>
      {runs.map((r, k) => <polyline key={k} points={r.map(([x, y]) => toPixel(v, x, y).join(',')).join(' ')} style={{ fill: 'none', stroke: 'var(--pr)', strokeWidth: 2, strokeLinejoin: 'round' }} vectorEffect="non-scaling-stroke" />)}
      {last && first && <><circle cx={ex} cy={ey} r={rr * 0.5} style={{ fill: 'var(--pr)' }} />
        <text x={ex + rr * 0.8} y={ey - rr * 0.6} fontSize={rr * 1.6} style={{ fill: 'var(--pr)', fontWeight: 700, paintOrder: 'stroke', stroke: 'var(--bg)', strokeWidth: rr * 0.3 }}>{t.robot_name}</text></>}</g>; })}</g>;
}

function Route({ v, x, floor }: { v: Pick<MapVersion, 'origin' | 'resolution' | 'height' | 'width'>; x: Scenario; floor: string }) {
  const on = x.waypoints.filter((w) => w.floor_id === floor), rr = Math.max(v.width, v.height) / 60;
  return <g data-route={x.id} style={{ pointerEvents: 'none' }}>
    {on.length > 1 && <polyline points={on.map((w) => toPixel(v, w.x, w.y).join(',')).join(' ')} style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 3, strokeDasharray: '6 4' }} vectorEffect="non-scaling-stroke" />}
    {on.map((w, i) => { const [a, b] = toPixel(v, w.x, w.y); return <g key={i}><circle cx={a} cy={b} r={rr} style={{ fill: 'var(--accent)', stroke: 'var(--on-accent)', strokeWidth: 2 }} vectorEffect="non-scaling-stroke" />
      <text x={a} y={b + rr * 0.45} fontSize={rr * 1.3} textAnchor="middle" style={{ fill: 'var(--on-accent)' }}>{i + 1}</text></g>; })}
  </g>;
}

/** 층마다 승인 판(요소 수·시뮬 짝 판정) — /sites 층에는 판 id 만 있어 판 정보(GET /map-versions/{id})를 한 번씩 받는다. 못 받으면 없음 */
function useVers(places: Place[], cancel?: AbortSignal) {
  const ids = places.map((p) => p.floor.approved_version_id).filter((x): x is string => !!x);
  // 받아 둔 판(mapbase memo)은 처음 그림부터 · 열 때 한 번 뒤에서 다시 받아 바뀐 판만 바꿈(팀장 12/03 06:44 · 지도 탭을 다시 열어도 「불러오는 중」 없음)
  const [feats, setFeats] = useState<Record<string, MapVersion>>(() => Object.fromEntries(ids.flatMap((id) => { const v = keptVersion(id); return v ? [[id, v]] : []; })));
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const id of ids) if (!asked.current.has(id)) { asked.current.add(id); versionFresh(id, cancel).then((v) => setFeats((o) => (o[id] === v ? o : { ...o, [id]: v })), () => { asked.current.delete(id); }); }
  }, [ids.join()]);
  /** 판 이름을 고친 뒤 서버가 돌려준 판으로 바로 바꾼다(받아 둔 판만) */
  const put = (v: MapVersion) => { if (keptVersion(v.id)) keepVersion(v); setFeats((o) => (o[v.id] ? { ...o, [v.id]: v } : o)); };
  return [feats, put] as const;
}

/** 만든 사람: 나는 내 이름, 총괄은 계정 목록(GET /users)에서. 모르면 줄을 숨긴다(U9) — 판 응답에는 사람 id 만 있다 */
function useNames(me: User, admin: boolean, cancel?: AbortSignal) {
  const [all, setAll] = useState<Record<string, string>>({});
  useEffect(() => { if (admin) api.users(cancel).then((l) => setAll(Object.fromEntries(l.map((u) => [u.id, u.display_name]))), () => {}); }, []);
  return (id: string) => all[id] ?? (id === me.id ? me.name : undefined);
}

/** 고른 층: 판 목록(GET /floors/{id}/map-versions) → 승인 판(또는 고른 옛 판) 그림, 보기/편집 토글(승인 판이 있을 때), 아래 접힌 «저장 기록»(옛 판 보기·비교·한때 승인된 판 되돌리기), 새 지도 올리기.
 *  저장·되돌리기는 누구나 바로 새 승인 판 — 서버가 아직 PENDING 으로 받으면 고르지 않고 승인 판을 그대로 보인다. told = 그때 배지 다시 받기 */
function FloorView({ scanN = 0, pickFloor, p, sim, admin, names, cancel, again, told, top, toPick, side, name, scenN, head, hov, scenList, toScen, user, robots, places, open0, fix, toFlow }: { /** 같은 층 스캔 주소로 다시 옴(Maps 주소 바뀜) · 바뀔 때마다 스캔 화면 */ scanN?: number; pickFloor?: (id: string) => void; toFlow?: () => void; p: Place; sim?: boolean; side?: ReactNode; user: User; robots: Robot[]; places: Place[]; open0: Intent; fix?: () => void; toPick?: () => void; toScen?: (scenario: string) => void; admin: boolean; names: (id: string) => string | undefined; cancel?: AbortSignal; again: () => void; told: () => void; top?: ReactNode; name: string;
  /** 시뮬 탭만 — 오른쪽 창 = 시나리오(지도 탭은 지도 요소만) */ scenN?: string; head?: ReactNode; hov?: Scenario | null; scenList?: ReactNode }) {
  const lang = useLang();
  const approved = p.floor.approved_version_id;
  const [got, setGot] = useState<{ key: string; list: MapVersion[] } | null>(null), [err, setErr] = useState(''), [n, setN] = useState(0), [sel, setSel] = useState('');
  const [back] = useState(() => (kept.d?.floor === p.floor.id ? kept.d.base : null));   // 폰 틀에서 돌아와 이어 쓰는 편집의 기준 판
  const [editing, setEditing] = useState<MapVersion | null>(back), [done, setDone] = useState<Msg>(null);   // editing = 편집 시작 때 승인 판(저장 기준)
  // 비교 보기, 되돌리기 칸(연 때의 옛 판·승인 판 — 답이 끊겨 목록을 다시 받는 동안에도 칸과 안내가 남게 목록 밖에 둔다)
  const [cmp, setCmp] = useState(false), [undo, setUndo] = useState<{ v: MapVersion; now: MapVersion } | null>(null);
  const [h9, setH9] = useState(open0 === 'history');   // 시안 u7_9 버전 기록 화면(지도 탭)
  // 목록은 받을 때의 기준(몇 번째 받기 + 승인 판 id)과 묶어 둔다 — 기준이 바뀌면 새 목록이 올 때까지 없음으로(늦게 온 옛 목록이 덮지 않게)
  const key = `${n}:${approved}`;
  useEffect(() => {
    let live = true;
    setErr('');
    api.versions(p.floor.id, cancel).then(shape((l: MapVersion[]) => l.every(isVersion))).then((l) => { if (live) setGot({ key, list: l }); }, (e: ApiFail) => {
      if (!live || e.code === 'CANCELED') return;
      setErr(e.status === 404 ? '이 층을 찾을 수 없습니다. 지워졌을 수 있어 장소 목록을 다시 받습니다.' : `저장 기록을 받지 못했습니다. ${e.message}`);
      if (e.status === 404) again();
    });
    return () => { live = false; };
  }, [key]);
  const list = got?.key === key ? got.list : null;
  const lastList = useRef<MapVersion[] | null>(null); if (list) lastList.current = list;   // u7_9 는 목록을 다시 받는 동안에도 그대로(되돌리기 칸 · 안내가 사라지지 않게)
  const hlist = list ?? lastList.current;
  const now = list?.find((v) => v.id === approved) ?? null, v = list?.find((x) => x.id === sel) ?? now;
  const lastNow = useRef<MapVersion | null>(null); if (now) lastNow.current = now;
  const hnow = now ?? lastNow.current;   // 다시 받는 동안(또는 승인 판이 아직 목록에 없을 때) u7_9 의 지금 판은 받은 마지막 값
  const title = placeLabel(p, lang, lang === 'en' ? ' · ' : ' ');
  const reload = () => { setN(n + 1); again(); };
  /** 판 번호 대신 부르는 이름: 저장 시각 · 만든 사람(모르면 시각만, U9) */
  const savedAs = ({ id }: { id: string }) => { const x = list?.find((y) => y.id === id), who = x && names(x.created_by); return x ? `${day(x.created_at)}${who ? ` · ${who}` : ''}` : '이전 저장'; };
  const [pane, setPane] = useState(true), [slot, setSlot] = useState<HTMLElement | null>(null);   // 올리기 창·오른쪽 창·편집 저장 단추 자리
  const canUp = !!list && (!approved || !!now);   // 승인 판이 있으면 그 판의 요소를 받은 뒤에만 올리기(못 받은 채 올리면 접근 금지·감속 구역이 빈 채로 새 승인 판이 된다)
  const upBtn = (e?: { currentTarget: Element }) => { if (e) shut(e as never); toFlow?.(); };   // W60: 올리기 = 고르기 화면 오른쪽 칸 흐름
  const keys = v ? featKeys(v.features) : [];
  // 다른 층에 남겨 둔 저장 안 한 편집(kept.d)이 있으면 새 편집이 그것을 비우기 전에 묻는다 — 취소하면 그 층을 열어 이어 쓸 수 있다
  const [drop, setDrop] = useState(false);
  const begin = () => { if (now && !vbusy) { setEditing(now); setSel(''); setDone(null); setCmp(false); setUndo(null); } };
  const start = () => { if (editing || !now) return; if (kept.d && kept.d.floor !== p.floor.id) setDrop(true); else begin(); };
  const fz = v?.features;
  // 3D 지도(RB-VOXEL-VIEW): 3D 파일에서 만든 판이면 «3D 로 보기»·«시뮬 지형 수정하기». vu = 올리기 창에서 3D 파일 고름(총괄만 — 서버 권한)
  // 로봇으로 만든 지도(RB-SLAM-WEB2): 저장 묶음(slam_bundle)이 있고 내가 그 로봇의 담당 운영자면 «3D 로 보기» = 저장된 3D 칸·2D 격자(서버 묶음 — 담당 운영자만 받음)
  const sb = v?.slam_bundle && user.role === 'OPERATOR' && robots.some((r) => r.id === v.slam_bundle!.robot_id && r.owner === user.id && !r.sim) ? v.slam_bundle : null;   // 묶음 읽기는 담당 운영자(서버 변경 확인 전 그대로)
  // 실내 3D 모형(W3 MAP3D): 판에 model_sha256 이 있으면 «2D / 3D»(null = 없음 · 거절 → 2D 만). 404 면 2D 로 + 서버 까닭 한 줄
  // 데모 현장의 지도 탭은 시안 공장 모형을, 실제 현장은 등록한 모형을 연다.
  const demo3 = !sim && demoBoard(p.site, p.building);
  const model = modelOf(v), has3D = !!v && (demo3 || !!model);
  const [m3, setM3] = useState(false), show3 = m3 && has3D && !editing && !cmp;
  const splat = splatKey(v);
  const vox = voxelOf(v), [d3, setD3] = useState(false), vbusy = false, on3d = d3 && (!!vox || !!sb) && !editing && !cmp;
  // 시뮬 탭(SIM-PAIR 11-09): 편집·새 지도 올리기·되돌리기 없음(지형 판은 «지형 만들기» 저장만 바꾼다), 짝 없는 시뮬 층은 안내.
  // 실기 장소 층(RB-SCEN-SIMTAB 11-11)은 지도 편집·올리기가 지도 탭 — 짝 없음 안내 대신 «시뮬 열기» 이유(«실기만»)
  const real = purposeOf(p.site) === 'REAL', bad = sim && !real && !!list && !err && lone(p.floor, now ?? undefined);
  // 지도 탭의 실제 · 데모 층에서 u7_6을 연다. 로봇 고르기와 조종권은 스캔 화면 안에 있다.
  const own = !sim && (demoOf(p.site) || (real && p.floor.provenance !== 'SIMULATION')),   // 데모 층 = 데모 로봇 스캔 재생(W132 · demoscan)
    [mk, setMk] = useState(open0 === 'robot' && own), canMake = own, [posted, setPosted] = useState('');   // posted = 이 화면에서 스캔을 저장한 층(그 층만 후처리 안내 조회 · 스캔 화면이 이미 한 조회를 겹쳐 하지 않음)   // 팀장 13:15: 누르면 바로 스캔 화면(고르기 · 넘겨받기는 그 안 · W70)
  const scanN0 = useRef(scanN);
  useEffect(() => { if (scanN === scanN0.current) return; scanN0.current = scanN; if (own) setMk(true); }, [scanN, own]);   // 같은 층 화면이 열린 채 같은 층 스캔 주소(W156)
  // 스캔 화면이 열려 있는 동안 주소 = #/map/scan/<층>(새로고침 · 다시 로그인 뒤 같은 화면) · 닫으면 #/map. 화면이 내려가는 것(로그아웃)으로는 지우지 않음
  useEffect(() => { if (sim) return; const h = scanHash(p.floor.id);
    if (mk && own) { if (/^#\/?map(\/|$|\?)/.test(location.hash) && location.hash !== h) history.replaceState(null, '', h); }
    else if (location.hash === h) history.replaceState(null, '', '#/map'); }, [mk, own, sim, p.floor.id]);
  const mkBtn = (e?: { currentTarget: Element }) => { if (e) shut(e as never); setMk(true); };
  // 모의 스캔 입구(팀장 12/05 14:4x): 지도 있는 시뮬 층(이 층에 시뮬 월드가 있는 층) 지도 보기의 머리 단추 줄에 「모의 스캔」.
  // 누르면 u7_6 을 시뮬 로봇만 고르는 모의 스캔으로(데모 재생 길 demo:true 가 아님 · e4366dab4 는 그 길로 가서 모의 스캔이 안 됐다).
  // 판정은 서버 시뮬 월드 목록(GET /simulation/worlds 의 floors) 하나: 실측 지도와 이어진 월드(큰 공장 · 공동구)는 그 실측 층이,
  // 지형 코스 같은 시뮬 현장 층은 시뮬 탭 층 화면에서 보인다(12/05 검수 REMAINING 3: 실측 층 조건 탓에 운영 복제 승인 지도 8 장에서 0 개).
  // 월드 없는 실기 층의 D13 흐름 · 「새 지도 만들기」 머리 단추는 그대로(다시 넣지 않음)
  const [simFloor, setSimFloor] = useState<{ floor: string; has: boolean } | null>(null), [mockOn, setMockOn] = useState(false);
  useEffect(() => {
    if (!approved || mk) return undefined;   // 스캔 화면이 열려 있으면 묻지 않음(스캔 화면이 제 월드 조회를 한다 · 단추도 안 보임)
    let live = true;
    api.simWorlds(cancel).then((c) => { if (live) setSimFloor({ floor: p.floor.id, has: c.worlds.some((w) => w.floors?.some((f) => f.floor_id === p.floor.id)) }); }, () => {});
    return () => { live = false; };
  }, [approved, p.floor.id, mk]);   // eslint-disable-line react-hooks/exhaustive-deps
  const canMock = !!approved && simFloor?.floor === p.floor.id && simFloor.has;
  useEffect(() => { setMockOn(false); }, [p.floor.id]);
  // 지도 탭 층 화면 왼쪽 칸(시안 u7_3 · u7_4): 층 단추 · 보이기 · 이 지도 · 저장 기록. 받은 값만(보정 · 충전소 · 지나온 경로는 값 없음 · 점 · 카메라는 서버 값이 있을 때)
  const [lay, setLay] = useState<Layers>({ zones: true, waypoints: true, connectors: true, edits: true }), left = !sim && !editing;
  const [trail, setTrail] = useState(false), [trails, setTrails] = useState<{ id: string; list: MapTrail[] | null; bad?: boolean } | null>(null);   // 지나온 경로(LIST 24)
  useEffect(() => {
    if (!trail || !v) return;
    let live = true;
    setTrails({ id: v.id, list: null });
    api.trails(v.id, cancel).then((r) => { if (live) setTrails({ id: v.id, list: r.items }); }, () => { if (live) setTrails({ id: v.id, list: [], bad: true }); });
    return () => { live = false; };
  }, [trail, v?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const bar = <div className="mx-bar">
      {top}{editing && side}
      {left && <b className="mp-ftitle">{mapName(p.building.name, lang)} · {mapName(p.floor.name, lang)}{now && <span className="lv-chip ok">{howMade(now)} · v{now.number}</span>}</b>}{/* 편집 중 층 바꾸기·나가기는 기존 «저장 안 한 편집» 확인으로(잠그지 않음) */}
      {sim && !editing && <SimOpen key={p.floor.id} f={p.floor} v={now} wait={!list && !err} real={real} cancel={cancel} />}
      {!sim && !real && !editing && <span className="lv-note" data-demo-ro>{SIM_SAVE}</span>}{/* 데모 현장(SIM): 편집 · 올리기 · 고치기 · 되돌리기 단추 없음 = 서버 409 를 부르지 않음 */}
      {now && !sim && real && <span className="mx-seg" role="group" aria-label="보기·편집">
        <button type="button" className="btn" aria-pressed={!editing} onClick={() => { if (!editing) return; if (leaving.ask) leaving.ask(() => setEditing(null)); else setEditing(null); }}>보기</button>
        <button type="button" className="btn" aria-pressed={!!editing} onClick={start}>편집</button></span>}
      {drop && !editing && <div className="fh-row" role="group" aria-label="확인" data-drop><span>다른 층에 저장하지 않은 지도 편집이 남아 있습니다. 이 지도를 편집하면 그 편집을 잃습니다(그 층을 열면 이어 씁니다).</span>
        <button type="button" className="btn pri" onClick={() => { kept.d = null; setDrop(false); begin(); }}>버리고 편집</button>
        <button type="button" className="btn" onClick={() => setDrop(false)}>취소</button></div>}
      {has3D && !editing && !on3d && <span className="mx-seg" role="group" aria-label="2D·3D" data-dim-seg>
        <button type="button" className="btn" aria-pressed={!show3} data-model-toggle="2D" onClick={() => setM3(false)}>2D 보기</button>
        <button type="button" className="btn" aria-pressed={show3} data-model-toggle="3D" onClick={() => { setM3(true); setCmp(false); setDone(null); }}>3D 보기</button></span>}
      {(vox || sb) && !editing && <button type="button" className="btn" aria-pressed={on3d} data-voxel-toggle onClick={() => { setD3(!on3d); setCmp(false); setM3(false); }}>{on3d ? '지도 보기' : '3D 로 보기'}</button>}
      {sim && canMock && now && !editing && !on3d && <button type="button" className="btn" data-mock-scan={p.floor.id} onClick={() => setMockOn(true)}>모의 스캔</button>}{/* 시뮬 탭 층(지형 코스 등) · 지도 탭은 uhead */}
      {editing && <span className="mx-tag mx-edit" data-editing>편집 중</span>}
      <span className="fh-grow" />
      {!editing && <Menu label="더 보기" title="더 보기" end className="more">
        {!sim && real && <button type="button" className="btn" onClick={upBtn}>새 지도 올리기</button>}
        {canMake && <button type="button" className="btn" data-make-open onClick={mkBtn}>지도 만들기</button>}
        {fix && (sim || real) && <button type="button" className="btn" data-fix-open onClick={(e) => { shut(e); fix(); }}>이름 바꾸기 · 삭제</button>}
        <TrashLink />
      </Menu>}
      <span ref={setSlot} style={{ display: 'contents' }} />
    </div>;
  // 편집 머리줄 3D 보기 = 보기 화면 3D 와 같은 모형(보기만) · 보기 머리줄의 «3D 로 보기» 자리도 같이 넘겨 2D·3D 가 같은 x 에 선다
  const edit3 = editing && has3D ? (objects: MapSimObject[]) => (demo3 ? <DemoSite3D key={`e${editing.id}`} nogo robots={robots} floor={p.floor.id} vid={editing.id} objects={objects} />
    : <Map3D key={`e${editing.id}`} v={editing} robots={robots} bright factory={factoryDemo(p) || factoryFrame(editing)} missing={() => undefined} objects={objects} />) : undefined;
  const voxBtn = (vox || sb) ? <button type="button" className="btns" tabIndex={-1} style={{ height: '46px', padding: '0 18px', fontSize: '14px' }}>{ic(16, CUBE)}3D 로 보기</button> : undefined;
  const main = editing ? <Editor v={editing} p={p} next={list?.length ? Math.max(...list.map((x) => x.number)) + 1 : undefined} cancel={cancel} slot={slot} pick={(m) => <SideTitle n={m} />} name={name} view3={edit3} extra={left ? voxBtn : undefined} toScen={toScen} quit={() => setEditing(null)} recheck={reload} moved={!!back && editing === back && !!list && now?.id !== back.id}
        saved={(x) => { setEditing(null); if (x.status === 'PENDING') { setSel(''); setDone(asked); told(); }
          else { setSel(x.id); setDone({ ...SAVED, text: `v${x.number} 로 저장됨 · ${SAVED!.text}` }); } reload(); }} />
    : <div className="mx-body">
      <div className="mx-map">
        {v && cmp ? <div className="mx-scroll"><Compare key={v.id} v={v} list={list!} name={savedAs} cancel={cancel} gone={() => { setCmp(false); setDone({ text: '비교할 기록을 찾을 수 없습니다. 지워졌을 수 있어 저장 기록을 다시 받았습니다.' }); reload(); }} />
            <div className="fh-row"><button type="button" className="btn" onClick={() => setCmp(false)}>비교 닫기</button></div></div>
          : v && show3 && !on3d && demo3 ? <DemoSite3D key={v.id} nogo={lay.zones} robots={robots} floor={p.floor.id} vid={v.id} objects={v.features.objects} />
          : v && show3 && !on3d ? <Map3D key={v.id} v={v} robots={robots} bright factory={factoryDemo(p) || factoryFrame(v)} missing={(why) => { setM3(false); setDone({ text: `${why || '이 층은 3D 모형이 없습니다.'} 2D 지도로 봅니다.` }); }} />
          : v && on3d ? (vox ? <VoxelView key={v.id} v={v} cancel={cancel} /> : <SlamSavedView key={v.id} robot={sb!.robot_id} session={sb!.session_id} cancel={cancel} />)
          : v ? <>
            <MapView key={v.id} v={v} fill terrain={!!p.floor.terrain_id} show={left ? lay : undefined}>{left && trail && trails?.id === v.id && trails.list && <Trails v={v} list={trails.list} />}{hov && <Route v={v} x={hov} floor={p.floor.id} />}</MapView>
            {left && splat && <MapSplat key={splat} version={v.id} />}
            {left && !sim && !mk && posted === p.floor.id && <FloorPost floor={p.floor.id} user={user} robots={robots} demo={demoOf(p.site)} />}
          </>
          : list && !err && left && !sim ? <FloorScan floor={p.floor.id} user={user} robots={robots} demo={demoOf(p.site)} scan={own ? () => mkBtn() : null}
            upload={real && toFlow ? () => toFlow() : null} open={(id) => { setSel(id); reload(); }} />   /* 지도 없는 층 = 그 층 스캔 세션 상태(W132) · 빈 상태 글 없음 */
          : list && !err && (sim ? <div className="mx-center">{real ? <p className="lv-note">아직 지도가 없습니다. 실기 지도는 지도 탭에서 올립니다.</p> : LONE}</div> : <div className="mx-center">
            {/* 층에 지도 0 개(U11-04 빈 화면): 다음 할 일 하나 = 올리기. «지도 만들기»는 ··· 메뉴에 그대로 */}
            <Empty kind="floor" title="이 층에 아직 지도가 없습니다" why="지도 파일(그림 · yaml)을 올리면 이 층 지도가 됩니다." card={false}>
              <button type="button" className="btn pri" disabled={!canUp} onClick={() => upBtn()}>새 지도 올리기</button></Empty></div>)}
        <div className="mx-over">
          {done && <Note m={done} />}
          {bad && v && LONE}
          {v && v.id !== approved && <div className="fh-row" data-old-save><p className="lv-note fh-grow" role="status">{v.status === 'PENDING' ? '적용되지 않은 저장 기록을 보는 중입니다. 실행에는 이 기록을 쓰지 않습니다.' : '지난 저장 기록을 보는 중입니다.'}</p>
            {now && <button type="button" className="btn" onClick={() => { setSel(''); setUndo(null); }}>지금 지도 보기</button>}</div>}
          {err && <div className="fh-row"><p className="fh-msg" role="alert">{err}</p><button type="button" className="btn" onClick={() => setN(n + 1)}>다시 시도</button></div>}
          {!list && !err && <p className="lv-note" role="status">지도를 불러오는 중</p>}
        </div>
        {v && !cmp && !on3d && !show3 && !left && <Hint text={now && !sim && real ? '보기만. 편집을 누르면 도구가 나옵니다' : '보기만'} more={`휠·두 손가락으로 확대, 끌어서 옮깁니다.${sim ? (real ? ' 구역·벽은 지도 탭에서 고칩니다.' : '') : real ? ' 구역·벽은 편집에서 고칩니다.' : ''}`} />}
      </div>
      {/* 오른쪽 창: 지도 탭 = 지도 요소 N, 시뮬 탭 = 시나리오 N(RB-SIM-NO-MAPEL 11-18 — 지도 요소는 지도 탭) */}
      {/* 지도 탭 보기(left)에는 「지도 요소」 칸 없음(B1 확정 · 편집 때만 = Editor 안 칸) · 시뮬 탭 시나리오 칸은 그대로 */}
      {!cmp && !left && (v || sim) && <Pane open={pane} setOpen={setPane} bar={sim ? `시나리오 ${scenN}` : `요소 ${keys.length}`} label={sim ? '시나리오 창' : '요소 창'} pick={sim ? head : <SideTitle n={keys.length} />} name={name}>
        {sim ? scenList : <>
          {!v ? <p className="lv-note mx-in">{list ? '이 층에는 아직 지도가 없습니다.' : '지도를 불러오는 중'}</p> : <>
            <div className="mx-in" aria-label="지도 요약" data-summary>{/* 창 머리 「지도 요소 N」 바로 아래라 「지도 요약」 제목 줄은 뺌(R-01 · TABS 11/30) */}
              <div className="mx-sum"><span><b>{fz!.zones.length}</b>구역</span><span><b>{fz!.waypoints.length}</b>지점</span><span><b>{fz!.connectors.length}</b>연결점</span><span><b>{fz!.edits.length}</b>고친 선</span></div></div>
            {keys.length ? <ul className="mx-list" aria-label="요소 목록">{keys.map((k) => <li key={k} className="mx-row" data-el={k}><span className="mx-name"><Glyph f={v.features} k={k} /><b>{featName(v.features, k)}</b><small>{featSub(v.features, k, p.building.floors)}</small></span></li>)}</ul>
              : <div className="mx-in"><div className="mx-empty"><p className="lv-note">이 지도에는 구역·벽이 없습니다.</p>{now && v.id === now.id && <button type="button" className="btn pri" onClick={start}>편집 시작</button>}</div></div>}
            {now && real && !!keys.length && <p className="lv-note mx-in">구역·벽은 편집에서 고칩니다.</p>}
            {vox && <div className="mx-in" data-voxel-summary><b>3D 지도 <span className="lv-chip">3D</span></b>
              <p className="lv-note">3D 지도 파일에서 만든 지도입니다. 연결된 시뮬 지형이 함께 만들어졌습니다.</p>
              <div className="fh-row">{!editing && <button type="button" className="btn" onClick={() => { setD3(!on3d); setCmp(false); }}>{on3d ? '지도 보기' : '3D 로 보기'}</button>}<TerrainLink id={vox.terrain_id} /></div></div>}</>}
        </>}
      </Pane>}
    </div>;
  // 저장 기록(11-04, 기본 닫힘 · 고르기 화면 «버전 기록»으로 열면 펼침): 줄을 누르면 그 기록을 지도에 — 판 번호 대신 저장 시각·만든 사람
  // 되돌리기 확인 = 시안 u7_9 안 칸(옛 «이 기록으로 되돌리기» 창 없음)
  const rollForm = undo && <Rollback key={undo.v.id} v={undo.v} name={savedAs(undo.v)} cancel={cancel} now={undo.now} close={() => setUndo(null)} reload={reload}
        done={(x) => { setUndo(null); setCmp(false); setH9(false); if (x.status === 'PENDING') { setSel(''); setDone(asked); told(); }
          else { setSel(x.id); setDone({ text: `${savedAs(undo.v)} 기록으로 되돌렸습니다. 다음 실행부터 이 지도를 씁니다.`, ok: true }); } reload(); }} />;
  const hist = !editing && !!list?.length && <details className="fh-fold mx-hist" data-history open={open0 === 'history' || undefined}><summary>저장 기록 {list.length}</summary>
      <ul className="mx-list" aria-label="저장 기록 목록">{list.map((x) => <li key={x.id} className="mx-row" data-save={x.id}>
        <button type="button" className="mx-name" aria-pressed={x.id === v?.id} onClick={() => { setSel(x.id); setUndo(null); }}><b>{savedAs(x)}</b><small>{x.reason}</small>{voxelOf(x) && <span className="lv-chip">3D</span>}{x.source === 'SLAM' && <span className="lv-chip" data-slam-chip>로봇으로 만든 지도</span>}<Chip {...stateOf(x, approved)} /></button></li>)}</ul>
      {v && <div className="fh-row" role="group" aria-label="저장 기록 관리">
        <button type="button" className="btn" aria-pressed={cmp} onClick={() => setCmp(!cmp)}>비교</button>
        {/* 한때 승인된 판(SUPERSEDED)만. 저장하지 않은 편집이 남아 있으면 그 확인부터 */}
        {now && !sim && real && v.status === 'SUPERSEDED' && <button type="button" className="btn" aria-pressed={!!undo} onClick={() => { const go = () => { setUndo({ v, now }); setDone(null); setCmp(false); setH9(true); }; if (leaving.ask) leaving.ask(go); else go(); }}>이 기록으로 되돌리기</button>}
      </div>}
    </details>;
  const LAY: [keyof Layers, string, string][] = [['zones', '구역 (접근 금지 · 감속)', 'var(--bad)'], ['waypoints', '지점', 'var(--accent)'], ['connectors', '연결점 (계단 · 엘리베이터)', 'var(--warn)'], ['edits', '벽 · 지운 선', 'var(--muted)']];
  const who = now && names(now.created_by);
  // 시안 u7_3 (2D) · u7_4 (3D) 층 화면 DOM 그대로. 받은 값만: 점 = point_count, 카메라 = 3DGS 컬러 프레임 수(splat_frames). 서버가 주지 않는 칸(보정 · 값 없는 판)은 「확인 안 됨」
  const NA = '확인 안 됨', kv: [string, ReactNode][] = v ? [...(v.label ? [['이름', <span key="l" translate="no" data-ver-label>{v.label}</span>] as [string, ReactNode]] : []), ['찍은 날', `${md(v.created_at)} · v${v.number}`], ['만든 방법', howMade(v)], ['넓이', `${meters(v).area} · ${meters(v).wh}`], ['해상도', `${+v.resolution.toFixed(2)} m / 칸`],
    ['점', pointsText(v) || NA], ['보정', NA], ['3D 모형', has3D ? '있음' : '만들기 전'], ...(splat ? [['실사 표면', '있음'] as [string, ReactNode]] : []),
    ['카메라', framesText(v) || NA], ...(who ? [['만든 사람', who] as [string, ReactNode]] : [])] : [];
  const flz = byLevel(p.building.floors), lays = v && (!show3 || demo3) && !on3d && !cmp;
  // D14 글 잘림: 본문(층 · 보이기 · 이 지도)만 굴러가고 아래 한 줄 · 버전 기록 단추는 칸 아래에 그대로(옛 absolute 겹침 없음)
  const panel = left && <div className="pane side" aria-label="지도 정보" data-map-side><div data-side-body>
    {/* 층 단추 = 건물 층처럼 위층이 위로 쌓임(지붕 → 2층 → 1층 · D14 11/29 · 팀장 12/03 19:55 「가로 탭으로 되돌리지 않음」).
        칸은 모두 같은 크기(M8 「층 박스 삐딱함 → 크기 통일」 · 옛 한 칸씩 안쪽 들여쓰기 뺌). 「전체 층 겹쳐 보기」 는 뺌(팀장 11/29) */}
    {flz.length >= 2 && pickFloor && <div className="u7-floor-stack" role="group" aria-label="층" aria-orientation="vertical" data-floors>{[...flz].reverse().map((f) =>
      <button key={f.id} type="button" className={f.id === p.floor.id ? 'on' : ''} aria-pressed={f.id === p.floor.id} data-floor={f.id} title={mapName(f.name, lang)} onClick={() => pickFloor(f.id)}>{mapName(f.name, lang).split(' · ')[0]}</button>)}</div>}
    {lays && <div role="group" aria-label="보이기" data-map-layers><div className="h3">보이기</div>
      {LAY.filter(([k]) => !show3 || k === 'zones').map(([k, t, c]) => <label key={k} className="lay" data-map-layer={k}><i className="sw2" style={{ background: c }} aria-hidden="true" />{show3 ? '금지 구역' : t}
        <input type="checkbox" role="switch" className="u7-hide" checked={lay[k]} onChange={() => setLay({ ...lay, [k]: !lay[k] })} /><span className={`sw${lay[k] ? ' on' : ''}`} aria-hidden="true" /></label>)}
      {/* 「지나온 경로」(LIST 24): 서버 GET /map-versions/{id}/trails · 최근 24 시간 실행 자취 */}
      {!show3 && <label className="lay" data-map-layer="trail"><i className="sw2" style={{ background: 'var(--pr)' }} aria-hidden="true" />지나온 경로
        <input type="checkbox" role="switch" className="u7-hide" checked={trail} onChange={() => setTrail(!trail)} aria-describedby="mp-trail-why" /><span className={`sw${trail ? ' on' : ''}`} aria-hidden="true" /></label>}
      {trail && !show3 && v && trails?.id === v.id && <p className="mu2" id="mp-trail-why" style={{ fontSize: '11.5px', margin: '2px 8px 0' }} data-trail-why>{trailNote(trails, lang)}</p>}</div>}
    {v && <div aria-label="이 지도"><div className="h3" style={{ marginTop: '22px' }}>이 지도</div><div className="kv">{kv.map(([k, x]) => <Fragment key={k}><span>{k}</span><b className={x === NA ? 'mu2' : undefined}>{x}</b></Fragment>)}</div></div>}
    {/* 3D 지도 파일 판: 지도 요소 칸(편집 때만 · B1)에 있던 「시뮬 지형 수정하기」 길을 이 칸으로 */}
    {v && vox && <div data-voxel-summary style={{ marginTop: '16px', fontSize: '12.5px', lineHeight: '1.55' }}><p className="mu2" style={{ margin: 0 }}>3D 지도 파일에서 만든 지도입니다. 연결된 시뮬 지형이 함께 만들어졌습니다.</p>
      <TerrainLink id={vox.terrain_id} /></div>}
    </div><div data-side-foot>
    {v && <div style={{ fontSize: '12.5px', lineHeight: '1.55', color: 'var(--mu2)' }}>{md(v.created_at)} · {howMade(v)} 지도입니다. {real ? (toScen ? '모의 실행도 이 지도 위에서 합니다.' : '') : <span data-demo-ro>{SIM_SAVE}</span>}</div>}
    {!!list?.length && now && <button type="button" className="btns" style={{ width: '100%', height: '46px', fontSize: '13.5px', marginTop: '12px' }} data-open-u79 onClick={() => { setCmp(false); setH9(true); }}>{ic(17, HIST)}버전 기록 · 비교 · 되돌리기</button>}
  </div></div>;
  const tg = now && tagOf(now);
  const sideOn = !!v || (flz.length >= 2 && !!pickFloor);   // 왼쪽 칸은 보일 것이 있을 때만(지도 없는 1 층 층 화면 = 칸 없음 · 머리줄 · 칸을 왼쪽 끝부터 · W132)
  const uhead = left && <div className="head" style={sideOn ? undefined : { left: '24px' }}>
    <button type="button" className="g dk" style={{ position: 'relative', width: '44px', height: '44px', borderRadius: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center' }} aria-label="모든 지도 보기" data-to-chooser onClick={() => toPick?.()}>{ic(20, <path d="m15 18-6-6 6-6" />)}</button>
    <span className="ttl" style={{ fontSize: '26px' }} translate="no">{mapName(p.building.name, lang)} · {mapName(p.floor.name, lang)}</span>
    {tg && now && <span className={tg[0]} style={{ height: '30px', fontSize: '13px' }}>{tg[1]} · v{now.number}</span>}
    <span style={{ marginLeft: 'auto' }} />
    {has3D && !on3d && <div className="seg2" role="group" aria-label="2D·3D" data-dim-seg>
      <button type="button" className={show3 ? '' : 'on'} aria-pressed={!show3} data-model-toggle="2D" onClick={() => setM3(false)}>2D 보기</button>
      <button type="button" className={show3 ? 'on' : ''} aria-pressed={show3} data-model-toggle="3D" onClick={() => { setM3(true); setCmp(false); setDone(null); }}>3D 보기</button></div>}
    {/* 시안 밖 · 새로 그림: 3D 지도 파일 · 로봇 저장 묶음 보기(기능 있음) */}
    {(vox || sb) && <button type="button" className="btns" style={{ height: '46px', padding: '0 18px', fontSize: '14px' }} aria-pressed={on3d} data-voxel-toggle data-off-proto onClick={() => { setD3(!on3d); setCmp(false); setM3(false); }}>{ic(16, CUBE)}{on3d ? '지도 보기' : '3D 로 보기'}</button>}
    {canMock && now && !on3d && <button type="button" className="btns" style={{ height: '46px', padding: '0 18px', fontSize: '14px', flex: 'none' }} data-mock-scan={p.floor.id} onClick={() => setMockOn(true)}>{ic(16, SCAN)}모의 스캔</button>}
    {now && real && <div role="group" aria-label="보기·편집" style={{ display: 'contents' }}><button type="button" className="btns" style={{ height: '46px', width: SAVE_W, padding: 0, fontSize: '14px', flex: 'none' }} onClick={start}>{ic(16, PEN)}편집</button></div>}
    {/* 「더 보기」 뺌(팀장 12/03 01:24 B1 확정): 올리기는 「현장 추가」 · 지도 없는 층 두 곳, 스캔은 지도 없는 층, 휴지통은 관리. 「이름 · 메모」 는 뺌(팀장 OWNER-PCAPP-1430 B1 「이름 메모 필요 없음」) */}
    </div>;
  const lnote = left && (drop ? <div className="g dk u7-note" role="group" aria-label="확인" data-drop>다른 층에 저장하지 않은 지도 편집이 남아 있습니다. 이 지도를 편집하면 그 편집을 잃습니다(그 층을 열면 이어 씁니다).
      <button type="button" className="u7-link" onClick={() => { kept.d = null; setDrop(false); begin(); }}>버리고 편집</button><button type="button" className="u7-link" onClick={() => setDrop(false)}>취소</button></div>
    : null);
  const vlabel = left && v && !cmp && <div className="g dk tl" style={{ left: '20px', top: '20px', height: '38px', padding: '0 14px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700 }} data-view-label>
    {show3 || on3d ? <>{ic(16, CUBE)}3D 보기 · 현장 모형</> : <>{ic(16, LAYERS)}위에서 본 지도 · {meters(v).wh}</>}</div>;
  return <section className="mx" aria-label="지도 보기">
    <h2 className="mx-sr">{title}{editing ? ' · 편집 중' : ''}</h2>
    {/* 지도 만들기 = 시안 u7_6 · u7_7 · u7_8 (옛 창 없음). 뒤로 = 지도 탭 처음(그 층을 고른 채 · 팀장 12/07 img19 · B1 3 절과 같은 규칙) */}
    {canMock && mockOn && !mk && !editing ? <ScanScreen place={p} back={() => setMockOn(false)} toList={() => { setMockOn(false); toPick?.(); }}
      a={{ floor: p.floor.id, approved, list, user, robots, places, cancel, demo: false, mock: true, made: (id, text) => { setMockOn(false); setSel(id); setDone({ text, ok: true }); setN(n + 1); again(); } }} />
    : left && own && mk ? <ScanScreen place={p} back={(session) => { setMk(false); if (!session && !v) (toFlow ?? toPick)?.(); }} toList={() => { setMk(false); toPick?.(); }}
      a={{ floor: p.floor.id, approved, list, user, robots, places, cancel, demo: demoOf(p.site), made: (id, text) => { setMk(false); setPosted(p.floor.id); setSel(id); setCmp(false); setD3(false); setDone({ text, ok: true }); setN(n + 1); again(); } }} />
      : left && h9 && hlist && hnow ? <History p={p} list={hlist} now={hnow} names={names} real={real} cancel={cancel} back={() => { setH9(false); setUndo(null); toPick?.(); }} gone={reload} form={rollForm}
        restore={(x) => { const go = () => { setUndo({ v: x, now: hnow! }); setDone(null); setH9(true); }; if (leaving.ask) leaving.ask(go); else go(); }} />
      : editing ? main   /* 편집 = 시안 u7_5 화면(머리줄 · 저장은 Editor 안) */
      : left ? <div className={`proto${light() ? ' light' : ''} u7`} data-u7={show3 || on3d ? 'u7_4_open3d' : 'u7_3_open2d'}>{sideOn && panel}{uhead}{lnote}<div className="view" style={sideOn ? undefined : { left: '24px' }}>{main}{vlabel}</div><span ref={setSlot} style={{ display: 'contents' }} /></div>
      : <>{bar}{main}{hist}</>}
  </section>;
}

export const IMAGE_MAX = 8 * 1024 * 1024, YAML_MAX = 16 * 1024;   // 서버 상한(apps/server README S3a) — 넘으면 보내기 전에 알린다
export const TOO_BIG = '파일이 너무 큽니다. 지도 그림은 8 MB, 지도 설정(yaml)은 16 KB 까지 올릴 수 있습니다.';
const STALE = '다른 사람이 먼저 이 층의 지도를 바꿨습니다. 새로 불러온 뒤 다시 올리세요.';
export const imageType = (f: File) => (/\.pgm$/i.test(f.name) ? 'image/x-portable-graymap' : /\.png$/i.test(f.name) ? 'image/png' : '');
/** 올리기 실패 = 어느 단계에서 + 어떻게. 서버의 형식 오류 문구(파일 내부 용어)는 쉬운 말로 바꾸고, 403 등은 서버 문구 그대로 */
export function upFail(e: ApiFail, step: number) {
  if (e.code === 'UPLOAD_TOO_LARGE') return TOO_BIG;
  if (e.code === 'STALE') return STALE;
  if (e.code === 'INVALID_FEATURES') return '지금 지도의 구역·지점·연결점 중 새 지도 범위 밖에 있는 것이 있습니다. 지금 지도의 구역·지점·연결점 그대로 두기를 끄고 다시 올리세요.';
  if (e.code === 'INVALID_UPLOAD') return step === 0 ? '지도 그림 파일을 읽을 수 없습니다. 지도를 만들 때 저장한 pgm·png 파일인지, 가로·세로 4096 픽셀 이하인지 확인하세요.'
    : step === 1 ? '지도 설정 파일을 읽을 수 없습니다. 그림과 함께 저장된 yaml 파일인지 확인하세요.' : '올린 파일을 지도로 쓸 수 없습니다. 두 파일을 다시 골라 올리세요.';
  if (e.status === 404) return '이 층을 찾을 수 없습니다. 지워졌을 수 있어 새로 불러오세요.';
  if (e.status === 408 || e.code === 'TIMEOUT') return '파일을 보내는 데 시간이 너무 오래 걸렸습니다. 네트워크를 확인한 뒤 다시 올리세요.';
  if (e.code === 'SERVER_BUSY') return '서버가 지금 다른 지도를 처리하고 있습니다. 잠시 뒤 다시 올리세요.';   // 변환 칸이 차면 대기 없이 503(05 §1.4)
  return e.message;   // 다른 503(FILE_STORAGE_FULL·FILE_STORAGE_ERROR 등)은 서버의 원인 문구 그대로
}

/** 관제 지도 칸(FL-03): 층 단추 + 그 층 승인 판 그림. 로봇 점은 위치에 판이 묶이면(D5) — 지금은 그리지 않는다(지어내지 않음) */
export function FloorMap({ cancel }: { cancel?: AbortSignal }) {
  const t = useTree(cancel), places = floorsOf(t.tree), [pick, setPick] = useState('');
  const cur = places.find((p) => p.floor.id === pick) ?? places.find((p) => p.floor.approved_version_id) ?? places[0];
  const many = new Set(places.map((p) => p.building.id)).size > 1;
  return <>
    {places.length > 0 && <div className="fh-row" role="group" aria-label="층">{places.map((p) => <button key={p.floor.id} type="button" className="btn" aria-pressed={p === cur} onClick={() => setPick(p.floor.id)}>
      {many ? `${p.building.name} ${p.floor.name}` : p.floor.name}</button>)}</div>}
    {cur?.floor.approved_version_id ? <Approved key={cur.floor.approved_version_id} id={cur.floor.approved_version_id} cancel={cancel} />
      : cur ? <p className="lv-note">아직 지도가 없습니다.</p>
      : t.tree && <p className="lv-note">등록된 층이 없습니다. 지도 탭에서 장소·층을 만들면 여기에 보입니다.</p>}
    {t.err && <div className="fh-row"><p className="fh-msg" role="alert">층 목록을 받지 못했습니다. {t.err}</p><button type="button" className="btn" onClick={t.again}>다시 시도</button></div>}
    {!t.tree && !t.err && <p className="lv-note" role="status">층 목록을 불러오는 중</p>}
  </>;
}

function Approved({ id, cancel }: { id: string; cancel?: AbortSignal }) {
  const [v, setV] = useState<MapVersion | null>(() => keptVersion(id) ?? null), [err, setErr] = useState(''), [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    versionFresh(id, cancel).then((x) => { if (live) { setV(x); setErr(''); } }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setErr(e.message); });
    return () => { live = false; };
  }, [n]);
  if (v) return <MapView v={v} />;
  return err ? <div className="fh-row"><p className="fh-msg" role="alert">지도를 받지 못했습니다. {err}</p><button type="button" className="btn" onClick={() => setN(n + 1)}>다시 시도</button></div>
    : <p className="lv-note" role="status">지도를 불러오는 중</p>;
}

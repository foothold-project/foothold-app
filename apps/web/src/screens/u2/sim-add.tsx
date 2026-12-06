import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { MapVersion, SimCatalog, SimRobotList, SimStartPoint, SimStartRequest, SimWorld } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import { en, useLang } from '../../lang';
import { AddModal } from './pairflow';
import { ADD_FAIL, START_400 } from '../../pairing';
import { FactoryImage, MapFrame, MapImage, topOf } from '../../mapframe';
import { useSiteTop } from '../../proto/site-top';
import { SITE_PX_H, SITE_PX_W } from '../../proto/site';
import { useTheme } from '../../theme';
import { floorName, floorsOf, toPixel, useFit, useTree } from '../mapbase';
import { fromScreen } from '../mapedit';
import { siteBoard } from '../u1site3d';
import { Pick } from '../u4/pick';
import { KindIcon } from '../u4/kindicon';
import { mapName, placeLabel } from '../u7/map-names';
import { renderList, useRender } from '../u7/renders';
import { LidarMap } from '../../lidarmap';
import { Turn } from '../pageturn';
import type { DriveFeed } from '../../drivemedia';

type Catalogue = { catalog: SimCatalog; robots: SimRobotList };
/** 지도 카드 한 쪽 = 3 열 한 줄(칸 높이에 온전히 들어가는 수 · 1920×1080 실측 172 px 칸에 카드 한 줄 + 쪽 넘김) */
const MAP_PER = 3;
type Spawn = NonNullable<SimStartRequest['spawn_floor_id']>;
/** 출발점(서버 단위 1 · 3a320b07): 기본(start 를 보내지 않음) · 띄울 층 승인 지도의 지점 · 지도에서 찍은 x · y(그 층 지도 좌표 m) */
export type StartChoice = { kind: 'default' } | { kind: 'waypoint'; id: string } | { kind: 'xy'; x: string; y: string };
/** 환경(W101 · 팀장 11/30 18:59 · 20:50 승인): 빈 공간 · 장애물. 서버로 따로 보내는 칸은 없고, 고르면 그 환경 세계의 world_id(+ spawn_floor_id)를 보낸다.
 *  잇는 규칙(app-lx 21:03): GET /simulation/worlds 각 세계의 env = site · empty · obstacles, 없으면 site. 칩 두 개는 늘 보이고, 그 env 세계가 목록에 없는 칩은 꺼짐 + 칩 아래 까닭 한 줄(하나든 둘이든 한 줄) */
export type SimEnv = 'empty' | 'obstacles';
export const ENVS: { value: SimEnv; label: string }[] = [{ value: 'empty', label: '빈 공간' }, { value: 'obstacles', label: '장애물' }];
export const NO_MAPS = '선택할 수 있는 시뮬 지도가 없습니다.';
const ENV_MISSING = {
  empty: '빈 공간 환경은 아직 제공되지 않습니다.',
  obstacles: '장애물 환경은 아직 제공되지 않습니다.',
  both: '빈 공간 · 장애물 환경은 아직 제공되지 않습니다.',
  site: '지도 환경은 아직 제공되지 않습니다.',
  siteAndEmpty: '지도 · 빈 공간 환경은 아직 제공되지 않습니다.',
  siteAndObstacles: '지도 · 장애물 환경은 아직 제공되지 않습니다.',
};
const LOADING_MAPS = '시뮬 지도를 받는 중…';
const CHECK_ROBOTS = '시뮬 로봇이 만들어졌는지 확인하지 못했습니다. 로봇 목록을 확인하세요.';
/** 상한에 걸림(팀장 12/07 「만들기를 눌러도 단추 색만 바뀜」 = 까닭 없이 꺼지던 단추): 까닭 한 줄 + 할 일 단추. 담당자 상한 = 사용자가 만든 시뮬만(데모 제외 · mai 12/07) */
export const LIMIT_WHY: Record<string, string> = {
  SIM_OWNER_LIMIT: '내가 만든 시뮬 로봇이 상한(4 대)에 닿아 더 만들 수 없습니다.',
  SIM_ROBOT_LIMIT: '시뮬 서버 자리가 모두 차 지금은 더 만들 수 없습니다.',
  SIM_NATIVE_SINGLE_ONLY: '시뮬 서버 자리가 모두 차 지금은 더 만들 수 없습니다.',
};
export const LIMIT_ACTION = '내 시뮬 로봇 정리';
/** 상한인데 정리할 내 담당 시뮬이 없음 = 단추는 회색 잠금으로 남김(승인 시안 · 숨기지 않음) */
export const TIDY_NONE = '정리할 내 담당 시뮬 로봇이 없습니다.';
/** 빈 공간 미리 보기(근거 없음 · 제안 12/07): 로봇 탭 점 바닥 결 위 우리 Go2 그림. 출발점은 바닥 가운데 */
/** 빈 공간 「지도」 칸(팀장 12/03 13:30): 지도 스캔 오른쪽 아래 라이다 칸의 빈 화면 그대로 = 점 없는 라이다 3D 격자(같은 LidarMap) */
const NO_POINTS: DriveFeed = { state: 'off', why: '', at: 0, seq: 0, img: '', xyz: new Float32Array(0), n: 0, frame: '', truncated: false, ver: 0, range: null, pose: null };
const GO2_ART = `${import.meta.env.BASE_URL ?? '/'}art/pair/go2_app.webp`;
function EmptyFloor() {
  return <div className="addf-empty" data-sim-empty-art aria-hidden="true"><i /><img src={GO2_ART} alt="" /></div>;
}
// 공개 MuJoCo 세계 054a309b:mobile/sim/assets/factory-site/map.json 의 spawn_xyyaw.
const FACTORY_START = { x: 350, y: -260 };
/** 시뮬 관리자는 한 번에 세계 하나만 돌림: 다른 세계 로봇이 떠 있으면 409 SIM_WORLD_BUSY(app-lx 21:01) */
export const WORLD_BUSY = '다른 세계의 시뮬 로봇이 돌고 있어 지금은 띄울 수 없습니다.';
/** 세계의 환경(계약 생성물에 env 칸이 오기 전이라 선택 칸으로 읽음 · 없으면 site) */
export const worldEnv = (w: SimWorld): SimEnv | 'site' => { const e = (w as { env?: unknown }).env; return e === 'empty' || e === 'obstacles' ? e : 'site'; };
/** 그 환경의 세계. 같은 환경이 둘이면 지도 탭 렌더가 있는 우리 세계 먼저(장애물 = 장애물 경기장 · 팀장 12/03 12:07) */
/** 장애물 = 우리 장애물 경기장만(팀장 12/04 00:23 「우리가 새로 만든 장애물 지도가 아님」): 옛 sim_obstacles(흰 상자 「장애물 · 바닥」)로 넘어가지 않고, 경기장이 목록에 없으면 칩이 꺼지고 까닭 한 줄 */
export const envWorld = (env: SimEnv, worlds: SimWorld[]) => { const all = worlds.filter((w) => worldEnv(w) === env); const ours = all.find((w) => SIM_RENDER[w.id.split('/')[0]]); return env === 'obstacles' ? ours : ours ?? all[0]; };
/** 장애물 칩의 지도들: 경기장 먼저, 그다음 무너진 집(팀장 12/05 18:11 「무너진 집은 장애물 환경에 등록」). 옛 sim_obstacles 는 넣지 않음(12/04 00:23) */
export const OBSTACLE_MAPS = ['obstacle_arena', 'collapsed_house_v2'];
export const envWorlds = (env: SimEnv, worlds: SimWorld[]): SimWorld[] => {
  if (env !== 'obstacles') { const first = envWorld(env, worlds); return first ? [first] : []; }
  return OBSTACLE_MAPS.map((id) => worlds.find((w) => worldEnv(w) === 'obstacles' && w.id.split('/')[0] === id)).filter((w): w is SimWorld => !!w);
};
/** 지도 칩에 안 보일 세계: 환경 칩 세계(빈 공간 · 장애물 · 경기장) */
const ENV_WORLDS = new Set(['sim_empty', 'sim_obstacles', 'obstacle_arena', 'collapsed_house_v2']);
export const NAME_MAX = 128;
/** 이름을 비우면 붙는 이름(팀장 11/30 20:50 · 12/02 14:30 A2): 서버 auto_name(조직의 다음 K-번호). 칸의 흐린 글은 지금 보이는 이름으로 짐작한 다음 번호 */
export const nextK = (names: string[]) => `K-${String(Math.max(0, ...names.map((n) => /^K-(\d+)$/.exec(n.trim())?.[1]).filter(Boolean).map(Number)) + 1).padStart(2, '0')}`;
/** 서버 시뮬 목록에 없는 등록 지도(회색 잠금 카드) 아래 까닭 한 줄 */
/** 회색 지도 카드 안 까닭(LIST 28 · 카드 밖 한 줄은 고정 높이 칸에서 「이름」 에 겹쳤다 · 긴 글은 읽기 도구용으로 남김) */
export const LOCKED_TAG = '아직 못 띄움';
export const MAP_LOCKED = '회색 지도는 서버 시뮬 목록에 아직 없어 띄울 수 없습니다.';
export const XY_WHY = '지도를 눌러 자리를 찍거나 x · y 를 숫자(m)로 넣으세요.';
/** 고른 출발점 → 요청에 더할 칸(꼴 하나만: 지점이면 waypoint_id 만, 좌표면 x · y 만) 또는 까닭 글. 기본은 빈 칸(start 키 없음) */
export function startOf(c: StartChoice): { start?: SimStartPoint } | string {
  if (c.kind === 'default') return {};
  if (c.kind === 'waypoint') return c.id ? { start: { waypoint_id: c.id } } : XY_WHY;
  const x = Number(c.x), y = Number(c.y);
  return c.x.trim() && c.y.trim() && Number.isFinite(x) && Number.isFinite(y) ? { start: { x, y } } : XY_WHY;
}
const choiceOf = (v: string, x: string, y: string): StartChoice => v === 'xy' ? { kind: 'xy', x, y } : v.startsWith('wp:') ? { kind: 'waypoint', id: v.slice(3) } : { kind: 'default' };

function previewFloor(w?: SimWorld, from = w?.spawn_floor_ids?.[0]) {
  const floors = w?.floors ?? [];
  const floor = from ?? w?.id.split('/')[1];
  return floors.find((f) => f.ros_floor_id === floor) ?? (floors.length === 1 ? floors[0] : undefined);
}

/** SIM 세계 → 지도 탭 컬러 렌더(팀장 12/03 12:07 「장애물 = 우리 경기장 지도」). SIM 판 id 는 DB 마다 새로 나와(sync_worlds)
 *  렌더 목록(id 열쇠)에 없다 → 세계 id 로 그 렌더 파일 이름을 잇는다. 경기장 SIM 판은 지도 탭 「경기장 전체」 판과 같은 사각(0.1 m · origin [0, -90]) */
export const SIM_RENDER: Record<string, string> = { obstacle_arena: 'obstacle_arena__all' };
/** 그 세계의 렌더 탑 그림(mini · 큰 그림) · undefined = 없음 · null = 목록 확인 중 */
function useSimRender(worldId?: string): { mini: string; full: string } | null | undefined {
  const stem = worldId ? SIM_RENDER[worldId.split('/')[0]] : undefined;
  const [got, setGot] = useState<{ stem?: string; url?: string } | null>(null);
  useEffect(() => {
    let live = true;
    void renderList().then((m) => { const f = stem ? Object.values(m).map((r) => r.top).find((t) => !!t && t.startsWith(`${stem}.top`)) : undefined;
      if (live) setGot({ stem, url: f ? `${import.meta.env.BASE_URL ?? '/'}map-renders/${f}` : undefined }); });
    return () => { live = false; };
  }, [stem]);
  if (!stem) return undefined;
  if (!got || got.stem !== stem) return null;
  return got.url ? { mini: got.url, full: got.url.replace('.top.mini.', '.top.') } : undefined;
}
/** 렌더 탑 그림(큰 공장 1층 틀 SITE_PX_W × SITE_PX_H) 속 판 자리: 판 사각을 가운데 두고 짧은 쪽을 꽉(owner-0124 renders README 「틀」).
 *  판 px 좌표로 그림 전체가 놓일 상자를 돌려준다 */
export const RENDER_W = SITE_PX_W, RENDER_H = SITE_PX_H;
export function renderBox(v: Pick<MapVersion, 'width' | 'height'>) {
  if (v.width / v.height <= RENDER_W / RENDER_H) { const w = RENDER_W * v.height / RENDER_H; return { x: (v.width - w) / 2, y: 0, width: w, height: v.height }; }
  const h = RENDER_H * v.width / RENDER_W; return { x: 0, y: (v.height - h) / 2, width: v.width, height: h };
}

function SimMapThumb({ id, load, world }: { id?: string; load: (id: string) => Promise<MapVersion>; /** SIM 세계(렌더 잇기) */ world?: string }) {
  const [version, setVersion] = useState<MapVersion>();
  const [failed, setFailed] = useState('');
  useEffect(() => {
    if (!id) return;
    let live = true;
    load(id).then((v) => { if (live) setVersion(v); }, () => {});
    return () => { live = false; };
  }, [id, load]);
  const v = version?.id === id ? version : undefined;
  const factory = !!v && siteBoard(v);
  // 카드 썸네일 = 지도 탭 컬러 렌더(팀장 12/02 「흑백 격자가 아니라 우리 지도 3D 탑뷰」 · 12/07 「지금 지도」) · 없으면 밝은 공장 탑뷰 · 시뮬 사진
  const own = useRender(id, 'top'), sim = useSimRender(world), render = own === null || sim === null ? null : own ?? sim?.mini;
  const factoryTop = useSiteTop(true, factory && render === undefined, true);
  const top = render ?? (factory ? factoryTop : topOf(v)?.href);
  return <svg viewBox="0 0 100 62" aria-hidden="true">
    {top && top !== failed ? <image key={top} href={top} width={100} height={62} preserveAspectRatio="xMidYMid slice" onError={() => setFailed(top)} />
      : id && (!factory || factoryTop) && <MapImage id={id} width={100} height={62} preserveAspectRatio="xMidYMid slice" />}
  </svg>;
}

export function SimAdd({ close, done, cancel, names = [], tidy }: {
  close: () => void; done: (id: string) => void; cancel?: AbortSignal; /** 지금 보이는 로봇 이름(빈 이름 칸의 흐린 K-## 글) */ names?: string[];
  /** 상한에 걸렸을 때 할 일: 내 담당 시뮬의 로봇 설정으로. 없으면 넘기지 않음 = 단추 회색 잠금(다른 담당 시뮬은 고르지 않음) */ tidy?: () => void;
}) {
  const [name, setName] = useState('');
  // 빈 이름 칸의 제안 K-## 는 서버가 실제로 붙일 번호와 같아야 한다(FIX-LIST 23 · RB42): 서버는 보관(지운) 로봇 이름까지 세므로 그 이름도 함께 센다. 못 읽으면 보이는 이름만
  const [gone, setGone] = useState<string[]>([]);
  useEffect(() => { let live = true; api.archivedRobots(cancel).then((r) => { if (live) setGone(r.items.map((x) => x.name)); }, () => {}); return () => { live = false; }; }, [cancel]);
  const [data, setData] = useState<Catalogue | null>(null), [read, setRead] = useState(0);
  const [siteId, setSiteId] = useState(''), [spawn, setSpawn] = useState<Spawn | ''>('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [uncertain, setUncertain] = useState(false), [excluded, setExcluded] = useState<string[]>([]);
  const [limited, setLimited] = useState('');
  const [startPick, setStartPick] = useState(''), [xs, setXs] = useState(''), [ys, setYs] = useState('');
  const [env, setEnv] = useState<SimEnv | ''>(''), [envMap, setEnvMap] = useState('');
  const [mapPage, setMapPage] = useState(0);   // 지도 카드 쪽(한 쪽 = 칸에 온전히 들어가는 한 줄 MAP_PER 장)
  const envWhy = useId(), makeWhy = useId(), mapLockedWhy = useId();
  const [board, setBoard] = useState<{ id: string; v?: MapVersion; why?: string } | null>(null);
  const [image, setImage] = useState<{ id: string; loaded: boolean } | null>(null);
  const working = useRef(false), mapSvg = useRef<SVGSVGElement | null>(null);
  const lang = useLang();
  const places = floorsOf(useTree(cancel).tree);
  const shown = (label: string) => lang === 'en' ? en(label) ?? label : label;
  // 관리자가 실행할 수 있는 세계와 지도 탭 표시는 서로 다른 목록에서 온다.
  const titleOf = (w: SimWorld, f = previewFloor(w)) => {
    const place = places.find(({ building, floor }) => building.id === w.map_id && floor.id === f?.floor_id);
    if (place) return placeLabel(place.site.name === '시뮬 월드' ? { ...place, site: place.building } : place, lang);
    if (f && w.name.startsWith(w.id)) return mapName(floorName(f.name), lang);
    return shown(w.name);
  };
  // 지도 카드와 출발점 미리보기는 같은 판 요청을 공유한다.
  const loadVersion = useMemo(() => {
    const requests = new Map<string, Promise<MapVersion>>();
    return (id: string) => {
      let request = requests.get(id);
      if (!request) {
        request = api.version(id, cancel);
        requests.set(id, request);
        void request.catch(() => requests.delete(id));
      }
      return request;
    };
  }, [cancel, read]);

  useEffect(() => {
    let live = true;
    setData(null);
    setMessage('');
    Promise.all([api.simWorlds(cancel), api.simRobots(cancel)]).then(([catalog, robots]) => {
      if (live) setData({ catalog, robots });
    }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setMessage(e.message); });
    return () => { live = false; };
  }, [read, cancel]);

  const worlds = data?.catalog.worlds ?? [];
  // 지도 칩 = 휴지통 밖 지도 탭 세계만(팀장 12/04 00:23 「예전 지도들 휴지통에」): 지도 나무를 받은 뒤, 살아 있는 시뮬 건물이 있는 세계만
  const live = new Set(places.flatMap(({ building }) => [building.id, building.sim_world_id ?? '']).filter(Boolean));
  const sites = worlds.filter((w) => worldEnv(w) === 'site' && !ENV_WORLDS.has(w.id.split('/')[0])
    && (!places.length || live.has(w.id.split('/')[0]) || live.has(w.map_id ?? '')));
  const obstacleMaps = envWorlds('obstacles', worlds);
  const environments = { empty: envWorld('empty', worlds), obstacles: obstacleMaps.find((w) => w.id === envMap) ?? obstacleMaps[0] };
  const site = sites.find((w) => w.id === siteId) ?? sites[0];
  // 지도 탭에 등록된 시뮬 세계(빈 공간 · 장애물은 위 칩) 가운데 서버 목록(sites)에 없는 것 = 회색 잠금 카드(기존 .addf-map:disabled)
  const served = new Set(sites.flatMap((w) => [w.id.split('/')[0], w.map_id ?? '']));
  const lockedMaps = data ? places.filter(({ site: s, building: b, floor: f }) => (s as { purpose?: string }).purpose !== 'REAL' && b.sim_world_id
    && !ENV_WORLDS.has(b.sim_world_id) && f.approved_version_id && !served.has(b.sim_world_id) && !served.has(b.id))
    .filter((p, i, all) => all.findIndex((q) => q.building.id === p.building.id) === i) : [];   // 세계(건물)마다 카드 하나 · 그림은 첫 층
  const world = env ? environments[env] : site;
  const spawns = world?.spawn_floor_ids ?? [];
  const from = spawns.includes(spawn as Spawn) ? spawn as Spawn : spawns[0];
  // 띄울 층(서버 start_pose 와 같은 고르기: 시작 층 ros_floor_id, 없으면 층이 하나일 때 그 층) · 그 층 판(승인 판만 지점 · 찍기)
  const floor = previewFloor(world, from);
  const vid = floor?.map_version_id ?? '';
  useEffect(() => {
    setStartPick(''); setXs(''); setYs('');
  }, [world?.id, from, vid]);
  useEffect(() => {
    if (!vid) { setBoard(null); return; }
    let live = true;
    setBoard({ id: vid });
    loadVersion(vid).then((v) => { if (live) setBoard(v.status === 'APPROVED' ? { id: vid, v } : { id: vid, why: '이 층 지도가 승인 판이 아니라 기본 출발점만 쓸 수 있습니다.' }); },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') setBoard({ id: vid, why: '이 층 지도를 받지 못해 기본 출발점만 쓸 수 있습니다.' }); });
    return () => { live = false; };
  }, [vid, loadVersion]);
  const ver = board?.id === vid ? board.v : undefined, waypoints = ver?.features.waypoints ?? [];
  const factory = !!ver && siteBoard(ver), top = factory ? null : topOf(ver);
  // 지금 지도(팀장 12/07 「예전 지도 → 컬러 탑뷰」): 지도 탭 컬러 렌더(같은 3200×2000 틀) · 없으면 밝은 공장 탑뷰. 테마와 상관없이 밝은 판(임무 지도 카드와 같은 규칙)
  const ownTop = useRender(vid || undefined, 'top'), simTop = useSimRender(world?.id);
  const renderTop = ownTop === null || simTop === null ? null : ownTop ?? simTop?.mini, renderFull = renderTop ? renderTop.replace('.top.mini.', '.top.') : renderTop;
  const brightTop = useSiteTop(true, factory && renderFull === undefined);
  const imageReady = image?.id === vid && image.loaded;
  const imageFailed = image?.id === vid && !image.loaded;
  const fit = useFit(ver);
  const mapRatio = fit.fit[2] / fit.fit[3];
  const choice = choiceOf(startPick, xs, ys), picked = choice.kind === 'xy' ? startOf(choice) : null;
  const dot = picked && typeof picked !== 'string' && picked.start && ver ? toPixel(ver, picked.start.x!, picked.start.y!) : null;
  const candidates = data?.catalog.available_slots ?? data?.catalog.slots.filter((id) =>
    !data.robots.items.some((r) => r.robot_id === id) && !data.robots.cleanup?.some((r) => r.robot_id === id));
  const available = candidates?.filter((id) => !excluded.includes(id)) ?? [];
  const dynamic = data?.catalog.dynamic_slots === true;
  const canCreate = dynamic || available.length > 0;
  const blocked = !data ? message || LOADING_MAPS
    : data.robots.manager_error ? '시뮬 관리자에 연결하지 못했습니다.'
    : !worlds.length ? NO_MAPS
    : !world ? '시뮬 환경을 고르세요.' : '';
  const limitWhy = limited ? LIMIT_WHY[limited] ?? LIMIT_WHY.SIM_ROBOT_LIMIT : '';
  const reason = busy ? '' : uncertain ? CHECK_ROBOTS : blocked || limitWhy;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (working.current || reason || !world || !canCreate) return;
    const start = startOf(choice);
    if (typeof start === 'string') { setMessage(start); return; }
    working.current = true;
    setBusy(true);
    setMessage('');
    try {
      for (const robot_id of dynamic ? [undefined] : available) {
        try {
          const robot = await api.simStart({ world_id: world.id, ...(robot_id === undefined ? {} : { robot_id }), ...(name.trim() ? { name: name.trim() } : { auto_name: true }), ...(from ? { spawn_floor_id: from } : {}), ...start }, cancel);
          done(robot.robot_id);
          return;
        } catch (e) {
          if (robot_id === undefined || (e as ApiFail).code !== 'SIM_SLOT_BUSY') throw e;
          setExcluded((ids) => [...ids, robot_id]);
        }
      }
    } catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return;
      if (f.code === 'SIM_WORLD_BUSY') {
        setMessage(WORLD_BUSY);
      } else if (f.code === 'SIM_OWNER_LIMIT' || f.code === 'SIM_ROBOT_LIMIT' || f.code === 'SIM_NATIVE_SINGLE_ONLY') {
        setLimited(f.code);
      } else if (!f.status || f.status >= 500) {
        setUncertain(true);
      } else {
        setMessage(f.status === 400 && f.code === 'VALIDATION' && 'start' in start ? START_400 : ADD_FAIL[f.code] ?? f.message);
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const exit = () => { if (!working.current) close(); };
  const locked = busy || uncertain;
  const pickSite = (id: string) => { setSiteId(id); setEnv(''); setSpawn(''); setMessage(''); };
  const factoryDefault = world?.id === 'factory_site/f1' && floor?.ros_floor_id === 'f1'
    && data?.catalog.launcher === 'mujoco-local' && factory ? FACTORY_START : undefined;
  const point = choice.kind === 'default' ? factoryDefault
    : choice.kind === 'waypoint' ? waypoints.find((w) => w.id === choice.id) : undefined;
  const pin = dot ?? (point && ver ? toPixel(ver, point.x, point.y) : null), k = Math.max(fit.fit[2], fit.fit[3]) / 100;
  const { empty, obstacles } = environments;
  const missing = !worlds.length ? '' : site
    ? empty ? (obstacles ? '' : ENV_MISSING.obstacles) : (obstacles ? ENV_MISSING.empty : ENV_MISSING.both)
    : empty ? (obstacles ? ENV_MISSING.site : ENV_MISSING.siteAndObstacles) : ENV_MISSING.siteAndEmpty;
  const unavailableDescription = missing ? envWhy : reason ? makeWhy : undefined;
  const startWhy = board?.id === vid && board.why;
  const showCoordinates = choice.kind === 'xy' && !!ver;
  return <form className="addf-form" noValidate onSubmit={(e) => void create(e)}><AddModal at="sim_start" title="시뮬 로봇 만들기" close={exit} back={exit} cls="addf-sim">
      <section className="addf-card addf-board" data-sim-board data-start-xy={choice.kind === 'xy' && ver ? '' : undefined}>
        <div className="addf-board-preview">
          {env === 'empty' ? <EmptyFloor /> : ver && !imageFailed ? <div className="addf-board-canvas" style={{ aspectRatio: mapRatio, width: `min(100%, ${mapRatio * 100}cqh)` }}>
              <MapFrame key={`${vid}:${imageReady}`} ref={mapSvg} {...fit} edit still={!imageReady} noScale at={{ right: 20, top: 8, gap: 4 }} role="application" aria-label="시작 자리 찍기" className="addf-board-map"
                onClick={(e) => { if (!mapSvg.current || locked || !imageReady) return; const [x, y] = fromScreen(mapSvg.current, ver, e.clientX, e.clientY); setStartPick('xy'); setXs(x.toFixed(2)); setYs(y.toFixed(2)); setMessage(''); }}
                // 좌클릭 = 찍기 · 빈 곳 우클릭 = 찍은 점 지움(팀장 12/05 18:11 · 임무 지도 hit 와 같은 꼴: 브라우저 차림 막고, 지점 위면 그냥 둠)
                onContextMenu={(e) => { e.preventDefault(); if (locked || (e.target as Element).closest('[data-sim-wp]')) return; setStartPick(''); setXs(''); setYs(''); setMessage(''); }}>
                <MapImage id={ver.id} width={ver.width} height={ver.height} onLoad={() => setImage({ id: vid, loaded: true })} onError={() => setImage({ id: vid, loaded: false })} />
                {factory ? (renderFull !== null && <FactoryImage v={ver} href={renderFull ?? brightTop} />) : renderFull ? <image href={renderFull} {...renderBox(ver)} preserveAspectRatio="none" style={{ pointerEvents: 'none' }} data-sim-render /> : top && <image href={top.href} x={top.x} y={top.y} width={top.width} height={top.height} preserveAspectRatio="none" style={{ pointerEvents: 'none' }} />}
                {waypoints.filter((w) => choice.kind !== 'waypoint' || w.id !== choice.id).map((w) => {
                  const [x, y] = toPixel(ver, w.x, w.y);
                  const left = x > ver.width * .75, label = w.name || w.id;
                  return <g key={w.id} transform={`translate(${x} ${y})`} className="addf-wp" data-sim-wp={w.id} {...{ translate: 'no' }}
                    onClick={(e) => { e.stopPropagation(); if (!locked) { setStartPick(`wp:${w.id}`); setMessage(''); } }}>
                    <title>{label}</title>
                    <circle r={k * 1.1} />
                    <text x={k * (left ? -2 : 2)} textAnchor={left ? 'end' : 'start'} dominantBaseline="central"
                      fontSize={k * 2.4} strokeWidth={k * .65}>{label}</text>
                  </g>;
                })}
                {pin && <g data-sim-pin transform={`translate(${pin[0]} ${pin[1]})`} style={{ pointerEvents: 'none' }}>
                  <line y1={0} y2={-k * 3.6} style={{ stroke: '#fff', strokeWidth: k * 0.35 }} />
                  <rect x={-k * 5.2} y={-k * 7.8} width={k * 10.4} height={k * 4.2} rx={k * 2.1} style={{ fill: '#12161c', stroke: 'rgba(255,255,255,.25)', strokeWidth: k * 0.2 }} />
                  <text y={-k * 5.7} fontSize={k * 2.4} textAnchor="middle" dominantBaseline="central" style={{ fill: '#fff', fontWeight: 750 }}>출발점</text>
                  <circle r={k * 1.7} style={{ fill: '#fff', stroke: '#12b886', strokeWidth: k * 0.8 }} />
                </g>}
              </MapFrame></div>
            : vid && !imageFailed ? <svg className="addf-board-map" viewBox="0 0 100 100" aria-hidden="true"><MapImage id={vid} width={100} height={100} preserveAspectRatio="xMidYMid meet" onError={() => setImage({ id: vid, loaded: false })} /></svg>
            : <div className="addf-board-none" aria-hidden="true"><KindIcon kind="sim" size={30} /></div>}
        </div>
        {world && <div className="addf-board-bar">
          <div className="addf-board-row">
            {spawns.length > 1 && <Pick label="시작 층" value={from ?? ''} disabled={locked}
              items={spawns.map((id) => ({ value: id, label: mapName(floorName(world.floors?.find((f) => f.ros_floor_id === id)?.name ?? `${id[1]}층`), lang) }))}
              onChange={(id) => setSpawn(id as Spawn)} />}
            <Pick label="출발점" value={startPick} disabled={locked || !ver}
              items={[{ value: '', label: '기본 출발점' }, ...waypoints.map((w) => ({ value: `wp:${w.id}`, label: <span translate="no">{w.name || w.id}</span>, text: w.name || w.id })), ...(imageReady ? [{ value: 'xy', label: '지도에서 찍기' }] : [])]}
              onChange={(v) => { setStartPick(v); setMessage(''); }} />
            {showCoordinates && [
              { axis: 'x', value: xs, setValue: setXs },
              { axis: 'y', value: ys, setValue: setYs },
            ].map(({ axis, value, setValue }) => <label key={axis} className="addf-xy addf-inp">
              <span>{axis}</span><input inputMode="decimal" name={`start_${axis}`} value={value} disabled={locked} onChange={(e) => setValue(e.target.value)} /><span>m</span>
            </label>)}
          </div>
          {startWhy && <small data-start-why>{startWhy}</small>}
          {imageFailed && !startWhy && <small data-start-why>지도 그림을 불러오지 못했습니다.</small>}
          {world && !vid && <small data-start-why>이 지도는 층 지도가 없어 기본 출발점만 쓸 수 있습니다.</small>}
          {!startWhy && !imageFailed && vid && <div className="addf-board-how">
            <small data-sim-how={showCoordinates ? '' : undefined} aria-hidden={!showCoordinates}>
              그 층 지도 좌표입니다. 막힌 칸 · 진입 금지 구역이면 서버가 거절하고 옮겨 맞추지 않습니다.
            </small>
            <small data-sim-how={!showCoordinates ? '' : undefined} aria-hidden={showCoordinates}>
              {choice.kind === 'waypoint' ? '고른 지점에서 시작합니다.' : '출발점을 고르지 않으면 그 층 기본 자리에서 시작합니다.'}
            </small>
          </div>}
        </div>}
      </section>
      <section className="addf-card">
        <div className="addf-field" data-sim-env><span className="addf-lab">환경</span>
          {/* 칩 셋(시안 .fl): 빈 공간 · 장애물 = 그 env 세계 · 지도 = 현장 지도 세계(아래 카드). 그 세계가 서버에 없는 칩은 꺼짐 + 까닭 한 줄(칩 아래 하나) */}
          <div className="addf-fl" role="group" aria-label="환경">{ENVS.map((e) => {
            const w = environments[e.value];
            return <button key={e.value} type="button" className="addf-chip" aria-pressed={env === e.value} aria-describedby={!w ? unavailableDescription : undefined} disabled={locked || !w} data-sim-env-chip={e.value}
              onClick={() => { setEnv(e.value); setEnvMap(''); setSpawn(''); setMessage(''); }}>{e.label}</button>;
          })}
            <button type="button" className="addf-chip" aria-pressed={!env && !!sites.length} aria-describedby={!sites.length ? unavailableDescription : undefined} disabled={locked || !sites.length} data-sim-site-chip
              onClick={() => pickSite(site?.id ?? '')}>지도</button></div>
          {missing && <small id={envWhy} data-sim-env-why>{missing}</small>}
        </div>
        {env && world && <div className="addf-field" data-sim-maps data-sim-env-map={env}><span className="addf-lab">지도</span>
          {/* 환경을 골라도 지도 칸 자리 그대로(팀장 12/07 「레이아웃 변경 없음」): 그 환경 세계 카드 하나(고른 상태) */}
          {/* 장애물은 지도 카드가 여럿일 수 있음(경기장 · 무너진 집): 같은 카드 줄에 나란히, 고른 것만 눌림 */}
          <div className="addf-maps-pg"><div className="addf-maps" role="group" aria-label="지도">{(env === 'obstacles' ? obstacleMaps : [world]).map((w) => {
            const on = w.id === world.id, f = on ? floor : previewFloor(w);
            return <button key={w.id} type="button" className="addf-map" aria-pressed={on} disabled={locked} data-sim-map={w.id} onClick={() => { if (!on) { setEnvMap(w.id); setSpawn(''); setMessage(''); } }}>
              {env === 'empty' ? <span className="addf-map-lidar" aria-hidden="true" data-sim-empty-lidar><LidarMap feed={NO_POINTS} empty="" small /></span> : <SimMapThumb id={f?.map_version_id} load={loadVersion} world={w.id} />}
              <span>{env === 'empty' ? ENVS[0].label : titleOf(w, f)}</span></button>; })}</div></div></div>}
        {!env && (sites.length > 0 || lockedMaps.length > 0) && <div className="addf-field" data-sim-maps><span className="addf-lab">지도</span>
          {(() => { const cards = [...sites.map((w) => {
            const thumb = previewFloor(w)?.map_version_id;
            const label = titleOf(w, site?.id === w.id ? floor : undefined);
            return <button key={w.id} type="button" className="addf-map" title={label} aria-pressed={site?.id === w.id} disabled={locked} data-sim-map={w.id} onClick={() => pickSite(w.id)}>
              <SimMapThumb id={thumb} load={loadVersion} />
              <span>{label}</span></button>;
          }), ...lockedMaps.map((p) => { const label = shown(p.building.name);
            return <button key={p.building.id} type="button" className="addf-map" title={label} aria-pressed={false} disabled aria-describedby={mapLockedWhy} data-sim-map-locked={p.building.sim_world_id ?? ''}>
              <SimMapThumb id={p.floor.approved_version_id ?? undefined} load={loadVersion} />
              <span>{label}<small data-sim-map-locked-tag>{shown(LOCKED_TAG)}</small></span></button>; })];
            // 스크롤바 금지(22:30 공통 지시): 한 쪽에 한 줄(MAP_PER 장)만, 넘김은 목록 아래 가운데 · 앱 공통 쪽 넘김(Turn)
            const pages = Math.max(1, Math.ceil(cards.length / MAP_PER)), at = Math.min(mapPage, pages - 1);
            return <div className={pages > 1 ? 'addf-maps-pg turn-box' : 'addf-maps-pg'} data-sim-map-pages={pages}>
              <div className="addf-maps" role="group" aria-label="지도">{cards.slice(at * MAP_PER, at * MAP_PER + MAP_PER)}</div>
              {pages > 1 && <Turn at={at} pages={pages} go={setMapPage} label="지도 목록" box />}</div>; })()}
          {lockedMaps.length > 0 && <small id={mapLockedWhy} data-sim-map-locked-why>{MAP_LOCKED}</small>}</div>}
        {/* 이름 칸은 만들기 단추 위 같은 자리(팀장 18:47 R18 img18 「빈 공간 · 장애물 · 지도를 바꿔도 이름 칸 위치 그대로」): 위 지도 칸 높이와 상관없이 빈 칸(fill)을 이름 앞에 둠 */}
        <span className="addf-fill" />
        <label className="addf-field" data-sim-name><span className="addf-lab">이름</span>
          <input className="addf-inp addf-name" name="name" maxLength={NAME_MAX} value={name} placeholder={nextK([...names, ...gone])} autoComplete="off" disabled={locked} onChange={(e) => { setName(e.target.value); setMessage(''); }} />
        </label>
        {/* 까닭 한 줄 자리는 늘 잡아 둠(글이 생겨도 이름 칸이 밀리지 않게) */}
        {!(message && !reason && !busy) && !reason && <span className="addf-why-slot" aria-hidden="true" />}
        {message && !reason && !busy && <p className="addf-msg" role="alert">{message}</p>}
        {reason && <div className="addf-make-why" data-sim-make-why>
          <small id={makeWhy} role={uncertain || limitWhy || (!data && message) ? 'alert' : 'status'} data-sim-map-why={reason === NO_MAPS ? '' : undefined}>{reason}</small>
          {!data && message && <button type="button" className="addf-link" onClick={() => setRead((i) => i + 1)}>다시 불러오기</button>}
          {limitWhy && reason === limitWhy && <button type="button" className="addf-link" data-sim-tidy disabled={!tidy} title={tidy ? undefined : TIDY_NONE} onClick={tidy}>{LIMIT_ACTION}</button>}
        </div>}
        <button type="submit" className="addf-big" data-sim-make disabled={locked || !!reason || !canCreate}
          aria-busy={busy} aria-describedby={reason ? makeWhy : undefined}>{'만들기'}</button>
      </section>
  </AddModal></form>;
}

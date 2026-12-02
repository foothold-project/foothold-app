import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { MapVersion, SimCatalog, SimRobot, SimRobotList, SimStartPoint, SimStartRequest, SimWorld } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import type { User } from '../../fake';
import { en, useLang } from '../../lang';
import { AddModal } from './pairflow';
import { ADD_FAIL, START_400 } from '../../pairing';
import { FactoryImage, MapFrame, MapImage, topOf } from '../../mapframe';
import { useSiteTop } from '../../proto/site-top';
import { useTheme } from '../../theme';
import { floorName, floorsOf, toPixel, useFit, useTree } from '../mapbase';
import { fromScreen } from '../mapedit';
import { siteBoard } from '../u1site3d';
import { Pick } from '../u4/pick';
import { KindIcon } from '../u4/kindicon';
import { mapName, placeLabel } from '../u7/map-names';

type Catalogue = { catalog: SimCatalog; robots: SimRobotList };
type Spawn = NonNullable<SimStartRequest['spawn_floor_id']>;
/** 출발점(서버 단위 1 · 3a320b07): 기본(start 를 보내지 않음) · 띄울 층 승인 지도의 지점 · 지도에서 찍은 x · y(그 층 지도 좌표 m) */
export type StartChoice = { kind: 'default' } | { kind: 'waypoint'; id: string } | { kind: 'xy'; x: string; y: string };
export const NAME_MAX = 128;
export const NAME_WHY = '로봇 이름은 1 ~ 128 자로 넣으세요.';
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
const OWNER_LIMIT = '이 계정에서 만들 수 있는 시뮬 로봇 수에 도달했습니다.';
const NO_SLOTS = '사용할 수 있는 시뮬 자리가 없습니다.';
const slotsFull = (count?: number) => (count && count > 0
  ? `시뮬 자리 ${count}개가 모두 쓰이고 있어 새로 만들 수 없습니다.`
  : '모든 시뮬 자리가 사용 중입니다.') + ' 안 쓰는 시뮬 로봇을 지우면 만들 수 있습니다.';
const LOADING_MAPS = '시뮬 지도를 받는 중…';
const CHECK_ROBOTS = '시뮬 로봇이 만들어졌는지 확인하지 못했습니다. 로봇 목록을 확인하세요.';
// 공개 MuJoCo 세계 054a309b:mobile/sim/assets/factory-site/map.json 의 spawn_xyyaw.
const FACTORY_START = { x: 350, y: -260 };
/** 시뮬 관리자는 한 번에 세계 하나만 돌림: 다른 세계 로봇이 떠 있으면 409 SIM_WORLD_BUSY(app-lx 21:01) */
export const WORLD_BUSY = '다른 세계의 시뮬 로봇이 돌고 있어 지금은 띄울 수 없습니다.';
/** 세계의 환경(계약 생성물에 env 칸이 오기 전이라 선택 칸으로 읽음 · 없으면 site) */
export const worldEnv = (w: SimWorld): SimEnv | 'site' => { const e = (w as { env?: unknown }).env; return e === 'empty' || e === 'obstacles' ? e : 'site'; };
export const envWorld = (env: SimEnv, worlds: SimWorld[]) => worlds.find((w) => worldEnv(w) === env);
/** 이름을 비우면 붙는 이름(팀장 11/30 20:50 · OWNER-2050): 지금 로봇 이름 K-숫자 가운데 가장 큰 수 + 1, 두 자리(K-07 다음 K-08 · 없으면 K-01).
 *  서버 계약에는 이름을 정해 주는 길이 없음(SimStartRequest.name 없으면 서버는 「시뮬 xxxx」) · 화면이 정해 저장 */
export const nextK = (names: string[]) => `K-${String(Math.max(0, ...names.map((n) => /^K-(\d+)$/.exec(n.trim())?.[1]).filter(Boolean).map(Number)) + 1).padStart(2, '0')}`;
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

function SimMapThumb({ id, load }: { id?: string; load: (id: string) => Promise<MapVersion> }) {
  const [, light] = useTheme();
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
  const factoryTop = useSiteTop(light, factory, true);
  const top = factory ? factoryTop : topOf(v)?.href;
  return <svg viewBox="0 0 100 62" aria-hidden="true">
    {top && top !== failed ? <image key={top} href={top} width={100} height={62} preserveAspectRatio="xMidYMid slice" onError={() => setFailed(top)} />
      : id && (!factory || factoryTop) && <MapImage id={id} width={100} height={62} preserveAspectRatio="xMidYMid slice" />}
  </svg>;
}

export function SimAdd({ user, close, done, cancel, names = [] }: {
  user: User; close: () => void; done: (id: string) => void; cancel?: AbortSignal; /** 지금 보이는 로봇 이름(빈 이름의 K-## 번호) */ names?: string[];
}) {
  const [data, setData] = useState<Catalogue | null>(null), [read, setRead] = useState(0);
  const [siteId, setSiteId] = useState(''), [spawn, setSpawn] = useState<Spawn | ''>('');
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [created, setCreated] = useState<SimRobot | null>(null), [saved, setSaved] = useState(false);
  const [uncertain, setUncertain] = useState(false), [excluded, setExcluded] = useState<string[]>([]);
  const [limit, setLimit] = useState<'owner' | 'runtime' | null>(null);
  const [startPick, setStartPick] = useState(''), [xs, setXs] = useState(''), [ys, setYs] = useState('');
  const [env, setEnv] = useState<SimEnv | ''>('');
  const envWhy = useId(), makeWhy = useId();
  const [board, setBoard] = useState<{ id: string; v?: MapVersion; why?: string } | null>(null);
  const [image, setImage] = useState<{ id: string; loaded: boolean } | null>(null);
  const working = useRef(false), mapSvg = useRef<SVGSVGElement | null>(null);
  const lang = useLang();
  const places = floorsOf(useTree(cancel).tree);
  const auto = nextK(names), finalName = name.trim() || auto;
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
  const sites = worlds.filter((w) => worldEnv(w) === 'site');
  const environments = { empty: envWorld('empty', worlds), obstacles: envWorld('obstacles', worlds) };
  const site = sites.find((w) => w.id === siteId) ?? sites[0];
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
  const imageReady = image?.id === vid && image.loaded;
  const imageFailed = image?.id === vid && !image.loaded;
  const fit = useFit(ver);
  const mapRatio = fit.fit[2] / fit.fit[3];
  const choice = choiceOf(startPick, xs, ys), picked = choice.kind === 'xy' ? startOf(choice) : null;
  const dot = picked && typeof picked !== 'string' && picked.start && ver ? toPixel(ver, picked.start.x!, picked.start.y!) : null;
  const myPrevious = data?.robots.items.find((r) => r.owner_id === user.id);
  const recovery = data?.robots.cleanup?.some((r) => r.owner_id === user.id);
  const candidates = data?.catalog.available_slots ?? data?.catalog.slots.filter((id) =>
    !data.robots.items.some((r) => r.robot_id === id) && !data.robots.cleanup?.some((r) => r.robot_id === id));
  const available = candidates?.find((id) => !excluded.includes(id));
  const allInUse = !!data?.catalog.slots.length && data.catalog.slots.every((id) =>
    excluded.includes(id) || data.robots.items.some((r) => r.robot_id === id));
  const fullReason = limit === 'runtime' ? slotsFull(data?.catalog.max_robots)
    : allInUse ? slotsFull(data?.catalog.slots.length) : '';
  const blocked = !data ? message || LOADING_MAPS
    : limit === 'owner' ? OWNER_LIMIT
    : limit ? fullReason
    : recovery && !available ? '먼저 시뮬 탭에서 이전 로봇을 정리하세요.'
    : data.robots.manager_error ? '시뮬 관리자에 연결하지 못했습니다.'
    : !worlds.length ? NO_MAPS
    : !world ? '시뮬 환경을 고르세요.'
    : !available ? fullReason || NO_SLOTS : '';
  const reason = busy ? '저장하는 중…' : uncertain ? CHECK_ROBOTS : created ? '' : blocked;
  const full = !!reason && reason === fullReason;
  const viewRobots = reason === OWNER_LIMIT || full || (reason === NO_SLOTS && !!myPrevious);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (working.current || reason) return;
    if (finalName.length > NAME_MAX) { setMessage(NAME_WHY); return; }
    const start = created ? {} : startOf(choice);
    if (typeof start === 'string') { setMessage(start); return; }
    working.current = true;
    setBusy(true);
    setMessage('');
    let robot = created;
    try {
      if (!robot && world && available) {
        robot = await api.simStart({ world_id: world.id, robot_id: available, ...(from ? { spawn_floor_id: from } : {}), ...start }, cancel);
        setCreated(robot);
      }
      if (!robot) return;
      await api.saveRobot(robot.robot_id, { name: finalName }, cancel);
      setSaved(true);
    } catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return;
      if (robot) {
        setMessage(`시뮬 로봇을 만들었습니다. 이름을 저장하지 못했습니다. ${ADD_FAIL[f.code] ?? f.message}`);
      } else if (f.code === 'SIM_WORLD_BUSY') {
        setMessage(WORLD_BUSY);
      } else if (f.code === 'SIM_OWNER_LIMIT' || f.code === 'SIM_ROBOT_LIMIT' || f.code === 'SIM_NATIVE_SINGLE_ONLY') {
        setLimit(f.code === 'SIM_OWNER_LIMIT' ? 'owner' : 'runtime');
        if (!myPrevious) {
          void api.simRobots(cancel).then((robots) => setData((current) => current && { ...current, robots }), () => {});
        }
      } else if (f.code === 'SIM_SLOT_BUSY' && available) {
        setExcluded((ids) => [...ids, available]);
        setMessage('다른 사람이 이 자리를 사용 중입니다. 다시 누르면 다른 자리를 확인합니다.');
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

  const exit = () => {
    if (working.current) return;
    if (created) done(created.robot_id); else close();
  };
  // 시안 #9 (proposal-1130 s3 「시뮬 로봇 만들기」 · W26): 실기 추가와 같은 큰 어두운 유리 창(.addf-r) · 머리 = 뒤로 · 제목 · 닫기.
  // 왼쪽 520 = 고른 지도 큰 그림 + 출발점 핀(누르면 그 자리) · 아래 띠에 출발점 고르기 · 오른쪽 = 환경 칩 셋 · 지도 그림 카드 · 이름 · 「만들기」 큰 단추. 아래 단추 줄 없음
  if (saved && created) return <AddModal at="sim_done" title="시뮬 로봇 만들기" close={exit} back={exit} cls="addf-sim">
    <section className="addf-card" role="status">
      <span className="addf-ok" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><path d="M6 12.5l4 4L18 8" /></svg></span>
      <h3>시뮬 로봇 등록 완료</h3>
      <p translate="no">{finalName}</p>
    </section>
    <section className="addf-card">
      <dl className="addf-kv">
        <div><dt>지도</dt><dd>{world ? titleOf(world, floor) : ''}</dd></div>
        {env && <div><dt>환경</dt><dd>{ENVS.find((x) => x.value === env)?.label}</dd></div>}
      </dl>
      <span className="addf-fill" />
      <button type="button" className="addf-big" onClick={exit}>로봇 보기</button>
    </section>
  </AddModal>;

  const locked = busy || !!created || uncertain;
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
          {ver && !imageFailed ? <div className="addf-board-canvas" style={{ aspectRatio: mapRatio, width: `min(100%, ${mapRatio * 100}cqh)` }}>
              <MapFrame key={`${vid}:${imageReady}`} ref={mapSvg} {...fit} edit still={!imageReady} noScale at={{ right: 20, top: 8, gap: 4 }} role="application" aria-label="시작 자리 찍기" className="addf-board-map"
                onClick={(e) => { if (!mapSvg.current || locked || !imageReady) return; const [x, y] = fromScreen(mapSvg.current, ver, e.clientX, e.clientY); setStartPick('xy'); setXs(x.toFixed(2)); setYs(y.toFixed(2)); setMessage(''); }}>
                <MapImage id={ver.id} width={ver.width} height={ver.height} onLoad={() => setImage({ id: vid, loaded: true })} onError={() => setImage({ id: vid, loaded: false })} />
                {factory ? <FactoryImage v={ver} /> : top && <image href={top.href} x={top.x} y={top.y} width={top.width} height={top.height} preserveAspectRatio="none" style={{ pointerEvents: 'none' }} />}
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
              onClick={() => { setEnv(e.value); setSpawn(''); setMessage(''); }}>{e.label}</button>;
          })}
            <button type="button" className="addf-chip" aria-pressed={!env && !!sites.length} aria-describedby={!sites.length ? unavailableDescription : undefined} disabled={locked || !sites.length} data-sim-site-chip
              onClick={() => pickSite(site?.id ?? '')}>지도</button></div>
          {missing && <small id={envWhy} data-sim-env-why>{missing}</small>}
        </div>
        {!env && sites.length > 0 && <div className="addf-field" data-sim-maps><span className="addf-lab">지도</span>
          <div className="addf-maps" role="group" aria-label="지도">{sites.map((w) => {
            const thumb = previewFloor(w)?.map_version_id;
            const label = titleOf(w, site?.id === w.id ? floor : undefined);
            return <button key={w.id} type="button" className="addf-map" title={label} aria-pressed={site?.id === w.id} disabled={locked} data-sim-map={w.id} onClick={() => pickSite(w.id)}>
              <SimMapThumb id={thumb} load={loadVersion} />
              <span>{label}</span></button>;
          })}</div></div>}
        <label className="addf-field" data-sim-name><span className="addf-lab">이름</span>
          <input className="addf-inp addf-name" name="name" maxLength={NAME_MAX} value={name} placeholder={auto} disabled={busy || uncertain} onChange={(e) => setName(e.target.value)} />
        </label>
        <span className="addf-fill" />
        {message && !reason && <p className="addf-msg" role="alert">{message}</p>}
        {created && <button type="button" className="addf-link" disabled={busy} onClick={exit}>로봇 보기</button>}
        {reason && <div className="addf-make-why" data-sim-make-why>
          <small id={makeWhy} role={uncertain || (!data && message) ? 'alert' : 'status'} data-sim-map-why={reason === NO_MAPS ? '' : undefined}>{reason}</small>
          {!data && message && <button type="button" className="addf-link" onClick={() => setRead((i) => i + 1)}>다시 불러오기</button>}
        </div>}
        {viewRobots
          ? (myPrevious
            ? <button type="button" className="addf-big" aria-describedby={makeWhy} onClick={() => done(myPrevious.robot_id)}>내 시뮬 로봇 보기</button>
            : <a className="addf-big" href="#/sim" aria-describedby={makeWhy} onClick={close}>{full ? '내 시뮬 로봇 보기' : '시뮬 탭 열기'}</a>)
          : <button type="submit" className="addf-big" data-sim-make disabled={!!reason} aria-describedby={reason ? makeWhy : undefined}>
            {created ? '이름 저장' : '만들기'}
          </button>}
      </section>
  </AddModal></form>;
}

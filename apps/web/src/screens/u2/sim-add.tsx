import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { MapVersion, SimCatalog, SimRobot, SimRobotList, SimStartPoint, SimStartRequest } from '../../../../contracts/ts';
import { api, notBuilt, type ApiFail, type SimEnv } from '../../api';
import type { User } from '../../fake';
import { en, useLang } from '../../lang';
import { AddModal } from './pairflow';
import { ADD_FAIL, START_400 } from '../../pairing';
import { MapFrame, MapImage } from '../../mapframe';
import { toPixel, useFit } from '../mapbase';
import { fromScreen } from '../mapedit';
import { Pick } from '../u4/pick';
import { KindIcon } from '../u4/kindicon';

type Catalogue = { catalog: SimCatalog; robots: SimRobotList };
type Spawn = NonNullable<SimStartRequest['spawn_floor_id']>;
/** 출발점(서버 단위 1 · 3a320b07): 기본(start 를 보내지 않음) · 띄울 층 승인 지도의 지점 · 지도에서 찍은 x · y(그 층 지도 좌표 m) */
export type StartChoice = { kind: 'default' } | { kind: 'waypoint'; id: string } | { kind: 'xy'; x: string; y: string };
export const NAME_MAX = 128;
export const NAME_WHY = '로봇 이름은 1 ~ 128 자로 넣으세요.';
/** 환경(W101 · 팀장 11/30 18:59): 빈 공간 · 장애물. 서버 env 칸은 계약 전(임시 이름) · 지금 서버가 거절하면 장애물을 끄고 까닭 한 줄 */
export const ENV_OFF = '장애물 환경은 아직 만들 수 없습니다. 빈 공간으로 다시 누르세요.';
export const ENVS: { value: SimEnv; label: string }[] = [{ value: 'empty', label: '빈 공간' }, { value: 'obstacles', label: '장애물' }];
export const XY_WHY = '지도를 눌러 자리를 찍거나 x · y 를 숫자(m)로 넣으세요.';
/** 고른 출발점 → 요청에 더할 칸(꼴 하나만: 지점이면 waypoint_id 만, 좌표면 x · y 만) 또는 까닭 글. 기본은 빈 칸(start 키 없음) */
export function startOf(c: StartChoice): { start?: SimStartPoint } | string {
  if (c.kind === 'default') return {};
  if (c.kind === 'waypoint') return c.id ? { start: { waypoint_id: c.id } } : XY_WHY;
  const x = Number(c.x), y = Number(c.y);
  return c.x.trim() && c.y.trim() && Number.isFinite(x) && Number.isFinite(y) ? { start: { x, y } } : XY_WHY;
}
const choiceOf = (v: string, x: string, y: string): StartChoice => v === 'xy' ? { kind: 'xy', x, y } : v.startsWith('wp:') ? { kind: 'waypoint', id: v.slice(3) } : { kind: 'default' };

export function SimAdd({ user, close, done, cancel }: {
  user: User; close: () => void; done: (id: string) => void; cancel?: AbortSignal;
}) {
  const [data, setData] = useState<Catalogue | null>(null), [read, setRead] = useState(0);
  const [worldId, setWorldId] = useState(''), [spawn, setSpawn] = useState<Spawn | ''>('');
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [created, setCreated] = useState<SimRobot | null>(null), [saved, setSaved] = useState(false);
  const [uncertain, setUncertain] = useState(false), [excluded, setExcluded] = useState<string[]>([]);
  const [startPick, setStartPick] = useState(''), [xs, setXs] = useState(''), [ys, setYs] = useState('');
  const [env, setEnv] = useState<SimEnv>('empty'), [envOff, setEnvOff] = useState(false);
  const [board, setBoard] = useState<{ id: string; v?: MapVersion; why?: string } | null>(null);
  const working = useRef(false), mapSvg = useRef<SVGSVGElement | null>(null);
  const english = useLang() === 'en';
  const shown = (label: string) => english ? en(label) ?? label : label;

  useEffect(() => {
    let live = true;
    setData(null);
    setMessage('');
    Promise.all([api.simWorlds(cancel), api.simRobots(cancel)]).then(([catalog, robots]) => {
      if (live) setData({ catalog, robots });
    }, (e: ApiFail) => { if (live && e.code !== 'CANCELED') setMessage(e.message); });
    return () => { live = false; };
  }, [read, cancel]);

  const worlds = data?.catalog.worlds ?? [], world = worlds.find((w) => w.id === worldId);
  const spawns = world?.spawn_floor_ids ?? [];
  const from = spawns.includes(spawn as Spawn) ? spawn as Spawn : spawns[0];
  // 띄울 층(서버 start_pose 와 같은 고르기: 시작 층 ros_floor_id, 없으면 층이 하나일 때 그 층) · 그 층 판(승인 판만 지점 · 찍기)
  const floor = world?.floors?.find((f) => f.ros_floor_id === from) ?? (world?.floors?.length === 1 ? world.floors[0] : undefined);
  const vid = floor?.map_version_id ?? '';
  useEffect(() => {
    setStartPick(''); setXs(''); setYs('');
    if (!vid) { setBoard(null); return; }
    let live = true;
    setBoard({ id: vid });
    api.version(vid, cancel).then((v) => { if (live) setBoard(v.status === 'APPROVED' ? { id: vid, v } : { id: vid, why: '이 층 지도가 승인 판이 아니라 기본 출발점만 쓸 수 있습니다.' }); },
      (e: ApiFail) => { if (live && e.code !== 'CANCELED') setBoard({ id: vid, why: '이 층 지도를 받지 못해 기본 출발점만 쓸 수 있습니다.' }); });
    return () => { live = false; };
  }, [vid, cancel]);
  const ver = board?.id === vid ? board.v : undefined, waypoints = ver?.features.waypoints ?? [];
  const fit = useFit(ver);
  const choice = choiceOf(startPick, xs, ys), picked = choice.kind === 'xy' ? startOf(choice) : null;
  const dot = picked && typeof picked !== 'string' && picked.start && ver ? toPixel(ver, picked.start.x!, picked.start.y!) : null;
  const myPrevious = data?.robots.items.find((r) => r.owner_id === user.id);
  const recovery = data?.robots.cleanup?.some((r) => r.owner_id === user.id);
  const available = data?.catalog.slots.find((id) =>
    !excluded.includes(id) && !data.robots.items.some((r) => r.robot_id === id)
    && !data.robots.cleanup?.some((r) => r.robot_id === id));

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (working.current || !name.trim() || uncertain || (!created && (!world || !available || myPrevious || recovery))) return;
    if (name.trim().length > NAME_MAX) { setMessage(NAME_WHY); return; }
    const start = created ? {} : startOf(choice);
    if (typeof start === 'string') { setMessage(start); return; }
    working.current = true;
    setBusy(true);
    setMessage('');
    let robot = created;
    try {
      if (!robot && world && available) {
        robot = await api.simStart({ world_id: world.id, robot_id: available, ...(from ? { spawn_floor_id: from } : {}), ...start, ...(env !== 'empty' ? { env } : {}) }, cancel);
        setCreated(robot);
      }
      if (!robot) return;
      await api.saveRobot(robot.robot_id, { name: name.trim() }, cancel);
      setSaved(true);
    } catch (e) {
      const f = e as ApiFail;
      if (f.code === 'CANCELED') return;
      if (robot) {
        setMessage(`시뮬 로봇을 만들었습니다. 이름을 저장하지 못했습니다. ${ADD_FAIL[f.code] ?? f.message}`);
      } else if (env !== 'empty' && (notBuilt(f) || ((f.status === 400 || f.status === 422) && f.code === 'VALIDATION'))) {
        setEnvOff(true); setEnv('empty'); setMessage(ENV_OFF);
      } else if (f.code === 'SIM_SLOT_BUSY' && available) {
        setExcluded((ids) => [...ids, available]);
        setMessage('다른 사람이 이 자리를 사용 중입니다. 다시 누르면 다른 자리를 확인합니다.');
      } else if (!f.status || f.status >= 500) {
        setUncertain(true);
        setMessage('시뮬 로봇이 만들어졌는지 확인하지 못했습니다. 로봇 목록을 확인하세요.');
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
    if (created || myPrevious) done((created ?? myPrevious)!.robot_id); else close();
  };
  // 판 결(mai 20:04 · GUARD-cc2e06e9 4): 실기 추가 창과 같은 밝은 유리 창 · 머리 줄 · 닫기 X · 아래 넓은 단추. 칸 구성은 그대로
  if (saved && created) return <AddModal at="sim_done" title="시뮬 로봇 추가" close={exit}
    foot={<><span /><button type="button" className="btnp" onClick={exit}>로봇 보기</button></>}>
    <section className="addf-card" role="status">
      <span className="addf-ok" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><path d="M6 12.5l4 4L18 8" /></svg></span>
      <h3>시뮬 로봇 등록 완료</h3>
      <p translate="no">{name.trim()}</p>
    </section>
    <section className="addf-card">
      <dl className="addf-kv">
        <div><dt>지도</dt><dd>{world ? shown(world.name) : ''}</dd></div>
        <div><dt>환경</dt><dd>{ENVS.find((x) => x.value === env)?.label}</dd></div>
      </dl>
    </section>
  </AddModal>;

  const note = data?.robots.manager_error ? '시뮬 관리자에 연결하지 못했습니다.'
    : recovery ? '먼저 시뮬 탭에서 이전 로봇을 정리하세요.'
    : myPrevious ? '이미 사용 중인 시뮬 로봇이 있습니다.'
    : data && !worlds.length ? '선택할 수 있는 시뮬 지도가 없습니다.'
    : data && !available ? '사용할 수 있는 시뮬 자리가 없습니다.' : '';
  return <form className="addf-form" noValidate onSubmit={(e) => void create(e)}><AddModal at="sim_start" title="시뮬 로봇 추가" close={exit} tall
    foot={<>
      <button type="button" className="btns" disabled={busy} onClick={exit}>{created ? '로봇 보기' : '취소'}</button>
      <button type="submit" className="btnp" data-sim-make disabled={busy || uncertain || !name.trim() || (!created && (!world || !!note))}>
        {busy ? '저장하는 중' : created ? '이름 저장' : '만들기'}
      </button></>}>
      <section className="addf-card">
        <KindIcon kind="sim" size={30} />
        <h3>지도와 출발점</h3>
        <p>지도와 시작 층을 선택하면 시뮬 로봇은 해당 층의 기본 출발점에서 시작합니다.</p>
        <p>출발점은 승인 지도의 지점이나 지도에서 찍은 자리로 바꿀 수 있습니다.</p>
        {world?.description && <p>{shown(world.description)}</p>}
        {note && <p role="status">{note}</p>}
        {myPrevious && !created && <button type="button" className="addf-link" onClick={exit}>로봇 보기</button>}
        {!data && !message && <p role="status">시뮬 지도를 받는 중…</p>}
        {!data && message && <button type="button" className="addf-link" onClick={() => setRead((i) => i + 1)}>다시 불러오기</button>}
      </section>
      <section className="addf-card">
        <div className="addf-field"><span>지도</span>
          <Pick label="지도" value={worldId} disabled={busy || !!created || uncertain || !worlds.length}
            items={[{ value: '', label: '시뮬 지도 고르기' }, ...worlds.map((w) => ({ value: w.id, label: shown(w.name) }))]}
            onChange={(id) => { setWorldId(id); setSpawn(''); setMessage(''); }} />
        </div>
        <div className="addf-field" data-sim-env><span>환경</span>
          <Pick label="환경" value={env} disabled={busy || !!created || uncertain || envOff}
            items={ENVS} onChange={(v) => { setEnv(v as SimEnv); setMessage(''); }} />
        </div>
        <div className="addf-field"><span>시작 층</span>
          <Pick label="시작 층" value={from ?? ''} disabled={busy || !!created || uncertain || spawns.length < 2}
            items={from ? spawns.map((id) => ({ value: id, label: shown(world?.floors?.find((f) => f.ros_floor_id === id)?.name ?? `${id[1]}층`) }))
              : [{ value: '', label: world ? '지도의 기본 층' : '지도를 먼저 고르세요' }]}
            onChange={(id) => setSpawn(id as Spawn)} />
        </div>
        <div className="addf-field"><span>출발점</span>
          <Pick label="출발점" value={startPick} disabled={busy || !!created || uncertain || !ver}
            items={[{ value: '', label: '기본 출발점' }, ...waypoints.map((w) => ({ value: `wp:${w.id}`, label: <span translate="no">{w.name || w.id}</span>, text: w.name || w.id })), ...(ver ? [{ value: 'xy', label: '지도에서 찍기' }] : [])]}
            onChange={(v) => { setStartPick(v); setMessage(''); }} />
          {board?.why && <small data-start-why>{board.why}</small>}
          {world && !vid && <small data-start-why>이 지도는 층 지도가 없어 기본 출발점만 쓸 수 있습니다.</small>}
        </div>
        {choice.kind === 'xy' && ver && <div className="addf-field" data-start-xy>
          <div style={{ height: 220, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--line2)' }}>
            <MapFrame ref={mapSvg} full={fit.full} fit={fit.fit} res={fit.res} edit role="application" aria-label="시작 자리 찍기" style={{ width: '100%', height: '100%' }}
              onClick={(e) => { if (!mapSvg.current || busy) return; const [x, y] = fromScreen(mapSvg.current, ver, e.clientX, e.clientY); setXs(x.toFixed(2)); setYs(y.toFixed(2)); setMessage(''); }}>
              <MapImage id={ver.id} width={ver.width} height={ver.height} />
              {dot && <circle cx={dot[0]} cy={dot[1]} r={6} style={{ fill: 'var(--accent)', stroke: '#fff', strokeWidth: 2 }} vectorEffect="non-scaling-stroke" data-start-dot />}
            </MapFrame></div>
          <div style={{ display: 'flex', gap: 8 }}>
            <label className="addf-field" style={{ flex: 1 }}><span>x (m)</span><input className="addf-inp" inputMode="decimal" name="start_x" value={xs} disabled={busy} onChange={(e) => setXs(e.target.value)} /></label>
            <label className="addf-field" style={{ flex: 1 }}><span>y (m)</span><input className="addf-inp" inputMode="decimal" name="start_y" value={ys} disabled={busy} onChange={(e) => setYs(e.target.value)} /></label>
          </div>
          <small>그 층 지도 좌표입니다. 막힌 칸 · 진입 금지 구역이면 서버가 거절하고 옮겨 맞추지 않습니다.</small>
        </div>}
        <label className="addf-field"><span>로봇 이름</span>
          <input className="addf-inp" required name="name" maxLength={NAME_MAX} value={name} disabled={busy || uncertain} onChange={(e) => setName(e.target.value)} />
        </label>
        {message && <p className="addf-msg" role="alert">{message}</p>}
      </section>
  </AddModal></form>;
}

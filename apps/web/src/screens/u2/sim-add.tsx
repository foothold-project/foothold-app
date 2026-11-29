import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SimCatalog, SimRobot, SimRobotList, SimStartRequest } from '../../../../contracts/ts';
import { api, type ApiFail } from '../../api';
import type { User } from '../../fake';
import { en, useLang } from '../../lang';
import { AddFrame } from './pairflow';
import { ADD_FAIL } from '../../pairing';
import { Pick } from '../u4/pick';
import { KindIcon } from '../u4/kindicon';

type Catalogue = { catalog: SimCatalog; robots: SimRobotList };
type Spawn = NonNullable<SimStartRequest['spawn_floor_id']>;

export function SimAdd({ user, close, done, cancel }: {
  user: User; close: () => void; done: (id: string) => void; cancel?: AbortSignal;
}) {
  const [data, setData] = useState<Catalogue | null>(null), [read, setRead] = useState(0);
  const [worldId, setWorldId] = useState(''), [spawn, setSpawn] = useState<Spawn | ''>('');
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [created, setCreated] = useState<SimRobot | null>(null), [saved, setSaved] = useState(false);
  const [uncertain, setUncertain] = useState(false), [excluded, setExcluded] = useState<string[]>([]);
  const working = useRef(false);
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
  const myPrevious = data?.robots.items.find((r) => r.owner_id === user.id);
  const recovery = data?.robots.cleanup?.some((r) => r.owner_id === user.id);
  const available = data?.catalog.slots.find((id) =>
    !excluded.includes(id) && !data.robots.items.some((r) => r.robot_id === id)
    && !data.robots.cleanup?.some((r) => r.robot_id === id));

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (working.current || !name.trim() || uncertain || (!created && (!world || !available || myPrevious || recovery))) return;
    working.current = true;
    setBusy(true);
    setMessage('');
    let robot = created;
    try {
      if (!robot && world && available) {
        robot = await api.simStart({ world_id: world.id, robot_id: available, ...(from ? { spawn_floor_id: from } : {}) }, cancel);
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
      } else if (f.code === 'SIM_SLOT_BUSY' && available) {
        setExcluded((ids) => [...ids, available]);
        setMessage('다른 사람이 이 자리를 사용 중입니다. 다시 누르면 다른 자리를 확인합니다.');
      } else if (!f.status || f.status >= 500) {
        setUncertain(true);
        setMessage('시뮬 로봇이 만들어졌는지 확인하지 못했습니다. 로봇 목록을 확인하세요.');
      } else {
        setMessage(ADD_FAIL[f.code] ?? f.message);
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
  if (saved && created) return <AddFrame at="sim_done" title="시뮬 로봇 추가" close={exit}>
    <section className="robot-add-pane">
      <KindIcon kind="sim" size={34} />
      <h3>시뮬 로봇 등록 완료</h3>
      <p translate="no">{name.trim()}</p>
      <footer className="robot-add-actions"><button type="button" className="btn pri" onClick={exit}>로봇 보기</button></footer>
    </section>
  </AddFrame>;

  const note = data?.robots.manager_error ? '시뮬 관리자에 연결하지 못했습니다.'
    : recovery ? '먼저 시뮬 탭에서 이전 로봇을 정리하세요.'
    : myPrevious ? '이미 사용 중인 시뮬 로봇이 있습니다.'
    : data && !worlds.length ? '선택할 수 있는 시뮬 지도가 없습니다.'
    : data && !available ? '사용할 수 있는 시뮬 자리가 없습니다.' : '';
  return <AddFrame at="sim_start" title="시뮬 로봇 추가" close={exit}>
    <div className="robot-add-columns">
      <section className="robot-add-pane">
        <KindIcon kind="sim" size={34} />
        <h3>지도와 출발점</h3>
        <p>지도와 시작 층을 선택하면 시뮬 로봇은 해당 층의 기본 출발점에서 시작합니다.</p>
        {world?.description && <p>{shown(world.description)}</p>}
        {note && <p role="status">{note}</p>}
        {myPrevious && !created && <button type="button" className="btn" onClick={exit}>로봇 보기</button>}
        {!data && !message && <p role="status">시뮬 지도를 받는 중…</p>}
        {!data && message && <button type="button" className="btn" onClick={() => setRead((i) => i + 1)}>다시 불러오기</button>}
      </section>
      <form className="robot-add-pane fh-form" onSubmit={(e) => void create(e)}>
        <div className="fh-field"><span>지도</span>
          <Pick label="지도" value={worldId} disabled={busy || !!created || uncertain || !worlds.length}
            items={[{ value: '', label: '시뮬 지도 고르기' }, ...worlds.map((w) => ({ value: w.id, label: shown(w.name) }))]}
            onChange={(id) => { setWorldId(id); setSpawn(''); setMessage(''); }} />
        </div>
        <div className="fh-field"><span>시작 층</span>
          <Pick label="시작 층" value={from ?? ''} disabled={busy || !!created || uncertain || spawns.length < 2}
            items={from ? spawns.map((id) => ({ value: id, label: shown(world?.floors?.find((f) => f.ros_floor_id === id)?.name ?? `${id[1]}층`) }))
              : [{ value: '', label: world ? '지도의 기본 층' : '지도를 먼저 고르세요' }]}
            onChange={(id) => setSpawn(id as Spawn)} />
        </div>
        <div className="fh-field"><span>출발점</span>
          <Pick label="출발점" value="" disabled items={[{ value: '', label: '기본 출발점' }]} onChange={() => {}} />
        </div>
        <label className="fh-field"><span>로봇 이름</span>
          <input className="inp" required name="name" maxLength={128} value={name} disabled={busy || uncertain} onChange={(e) => setName(e.target.value)} />
        </label>
        {message && <p className="fh-msg" role="alert">{message}</p>}
        <footer className="robot-add-actions">
          <button type="button" className="btn" disabled={busy} onClick={exit}>{created ? '로봇 보기' : '취소'}</button>
          <button type="submit" className="btn pri" disabled={busy || uncertain || !name.trim() || (!created && (!world || !!note))}>
            {busy ? '저장 중…' : created ? '이름 저장' : '만들기'}
          </button>
        </footer>
      </form>
    </div>
  </AddFrame>;
}

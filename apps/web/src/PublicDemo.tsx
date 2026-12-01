import { useEffect, useRef, useState } from 'react';
import type { MapFloor } from '../../contracts/ts';
import type { User } from './fake';
import { PC_TABS, labelOf } from './menu';
import { PcBar } from './proto/bar';
import { EmptyPane } from './proto/u11';
import { useRt, rt } from './rt';
import { STAGE_W, usePhone, useStage } from './stage';
import { ThemeNav, useTheme } from './theme';
import { useLang } from './lang';
import { floorsOf, useTree } from './screens/mapbase';
import { mapName } from './screens/u7/map-names';
import { PickU7 } from './screens/u7/pick';
import { NoRobot } from './screens/norobot';
import { RotateHint } from './screens/rotatehint';
import { demoRoute } from './public-mode';
import research from '../../../mobile/sim/assets/element-course/top.png';
import training from '../../../mobile/sim/assets/ame2-train-terrain/top.png';
import './appcss';
import './public-demo.css';

const images = new Map([['element-course', research], ['ame2-train-terrain', training]]);
const hasMap = (floor: MapFloor) => !!floor.terrain_id && images.has(floor.terrain_id);
const tabs = PC_TABS.filter((t) => t.id === 'control' || t.id === 'map');

function Preview({ floor }: { floor: MapFloor }) {
  const lang = useLang(), dialog = useRef<HTMLDialogElement>(null);
  const image = floor.terrain_id && images.get(floor.terrain_id);
  const name = mapName(floor.name, lang);
  if (!image) return <p role="status">이 층의 미리 보기가 없습니다</p>;
  return <>
    <img className="demo-map-picture" src={image} alt="" />
    <button type="button" className="btnp demo-map-open" data-open-map onClick={() => dialog.current?.showModal()}>지도 열기</button>
    <dialog ref={dialog} aria-label="지도" className="demo-map-dialog">
      <header><h2>{name}</h2><button type="button" className="btn" onClick={() => dialog.current?.close()}>닫기</button></header>
      <img src={image} alt={name} />
    </dialog>
  </>;
}

export function PublicDemo({ user, cancel, logout, note }: { user: User; cancel: AbortSignal; logout: () => void; note?: string }) {
  const [route, setRoute] = useState(() => demoRoute(location.hash));
  const phone = usePhone(), stage = useStage(), [, light] = useTheme(), lang = useLang();
  useRt();
  useEffect(() => {
    const onHash = () => {
      const next = demoRoute(location.hash);
      if (next === 'overview' && location.hash !== '#/control') history.replaceState(null, '', '#/control');
      setRoute(next);
    };
    onHash();
    window.addEventListener('hashchange', onHash);
    rt.connect([]);
    return () => { window.removeEventListener('hashchange', onHash); rt.disconnect(); };
  }, []);
  const nav = (id: string) => { if (id === 'control' || id === 'map') location.hash = '#/' + id; };
  if (phone) return <div className={`fh phone public-demo${light ? ' light' : ''}`} data-layout="phone" data-public-demo>
    <RotateHint />
    {note && <p role="alert">{note}</p>}
    {route === 'map' ? <DemoMaps cancel={cancel} user={user} phone back={() => nav('control')} /> :
      <NoRobot role={user.role} light={light} logout={logout} demoMap={() => nav('map')} />}
  </div>;

  return <div className={`fit fh public-demo${light ? ' light' : ''}`} data-fit data-public-demo style={{ position:'fixed', inset:0, overflow:'hidden', background:light?'#F6F7F6':'#000' }}>
    <div className={`proto${light ? ' light' : ''}`} data-layout="pc" data-scale={stage.s.toFixed(4)} data-stage-h={stage.h}
      style={{ position:'absolute', left:0, top:0, width:STAGE_W, height:stage.h, ['--stage-h' as string]: `${stage.h}px`, ['--stage-s' as string]: stage.s.toFixed(4),
        transform:`translate(${stage.x}px,${stage.y}px) scale(${stage.s})`, transformOrigin:'0 0' }}>
      <PcBar light={light} tabs={tabs.map((t) => ({ id:t.id, label:labelOf(t,user.role) }))}
        cur={route==='map'?'map':'control'} go={nav} role={user.role} name={user.name}
        roleName={lang==='en'?'Read-only demo':'읽기 전용 데모'} online={0} net={rt.link().at}
        bell={null} stop={null} menu={<><button type="button" className="btn" onClick={logout}>로그아웃</button><ThemeNav /></>} />
      {note && <p role="alert" className="demo-note">{note}</p>}
      {route === 'map' ? <DemoMaps cancel={cancel} user={user} /> :
        <EmptyPane control kind="robots" title="등록된 로봇이 없습니다"
          why="공개 데모에서 로봇 연결과 조종은 제공하지 않습니다."
          act={{label:'지도 보기',href:'#/map'}} />}
    </div>
  </div>;
}

function DemoMaps({ cancel, user, phone, back }: { cancel: AbortSignal; user: User; phone?: boolean; back?: () => void }) {
  const tree = useTree(cancel), lang = useLang();
  const places = floorsOf(tree.tree);
  if (phone) return <main className="demo-phone-map" aria-label="지도">
    <header className="fh-head"><button type="button" className="btn" onClick={back}>뒤로</button><h1>지도</h1></header>
    {tree.err ? <p role="alert">{tree.err} <button type="button" className="btn" onClick={tree.again}>다시 받기</button></p>
      : !tree.tree ? <p role="status">장소 목록을 불러오는 중</p> :
      places.map(({ site, building, floor }) => <section className="lv-card" key={floor.id} data-demo-floor>
        <h2>{mapName(site.name,lang)}</h2><p>{mapName(building.name,lang)} · {mapName(floor.name,lang)}</p><Preview floor={floor} />
      </section>)}
  </main>;
  return <PickU7 admin={false} cancel={cancel} t={tree} places={places} vers={{}} choose={() => {}} note={null} manage={false}
    setManage={() => {}} user={user} robots={[]} previewFloor={{ hasMap, render: (floor) => <Preview key={floor.id} floor={floor} /> }}>{null}</PickU7>;
}

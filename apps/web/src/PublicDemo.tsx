import { useEffect, useState } from 'react';
import type { SiteTree } from '../../contracts/ts';
import { api, type ApiFail } from './api';
import { BrandLogo } from './BrandLogo';
import { EmptyArt } from './emptyart';
import { useLang } from './lang';
import { demoRoute } from './public-mode';
import { rt } from './rt';
import { mapName } from './screens/u7/map-names';
import { useTheme } from './theme';
import research from '../../../mobile/sim/assets/element-course/top.png';
import training from '../../../mobile/sim/assets/ame2-train-terrain/top.png';
import './public-demo.css';

const terrainImages = new Map([['element-course', research], ['ame2-train-terrain', training]]);

export function PublicDemo({ cancel, logout, note }: { cancel: AbortSignal; logout: () => void; note?: string }) {
  const [route, setRoute] = useState(() => demoRoute(location.hash));
  const [tree, setTree] = useState<SiteTree | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lang = useLang();
  const [, light] = useTheme();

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

  useEffect(() => {
    if (route !== 'map') return;
    let live = true;
    setError(false);
    api.sites(cancel).then((data) => {
      if (live) setTree(data);
    }, (fault: ApiFail) => {
      if (live && fault.code !== 'CANCELED') setError(true);
    });
    return () => { live = false; };
  }, [route, cancel, attempt]);

  return <div className={light ? 'fh light public-demo' : 'fh public-demo'} data-public-demo>
    <header>
      <BrandLogo kind="primary" h={30} />
      <nav aria-label="공개 데모 메뉴">
        <a href="#/control" aria-current={route === 'overview' ? 'page' : undefined}>관제</a>
        <a href="#/map" aria-current={route === 'map' ? 'page' : undefined}>지도</a>
      </nav>
      <button type="button" className="btn" onClick={logout}>로그아웃</button>
    </header>
    <main>
      {note && <p role="alert">{note}</p>}
      {route === 'overview' ? <>
        <h1>공개 데모</h1>
        <p>합성 지도와 관제 화면을 둘러보세요.</p>
        <section className="public-empty" aria-label="로봇">
          <EmptyArt kind="robot" w={160} />
          <h2>연결된 로봇이 없습니다</h2>
        </section>
      </> : <>
        <h1>지도</h1>
        <p>공개 시뮬 지형으로 만든 데모 장소입니다.</p>
        {error ? <div role="alert"><p>장소 목록을 받지 못했습니다</p>
          <button type="button" className="btn" onClick={() => setAttempt((value) => value + 1)}>다시 받기</button></div>
          : tree ? <ul className="public-sites">
            {tree.items.map((site) => <li key={site.id}>
              <h2>{mapName(site.name, lang)}</h2>
              {site.buildings.map((building) => <section key={building.id}>
                <h3>{mapName(building.name, lang)}</h3>
                {building.floors.map((floor) => {
                  const image = floor.terrain_id && terrainImages.get(floor.terrain_id);
                  return <figure key={floor.id} data-demo-floor>
                    {image && <img src={image} alt="" loading="lazy" />}
                    <figcaption>{mapName(floor.name, lang)}</figcaption>
                  </figure>;
                })}
              </section>)}
            </li>)}
          </ul> : <p role="status">불러오는 중</p>}
      </>}
    </main>
  </div>;
}

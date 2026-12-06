/** 폰 5 판 지도 탭(팀장 12/03 12:07 3번 「지도 탭이 무엇을 보이는지 모르겠다 · 실제 지도(컬러 탑뷰)를 보인다」 · 시안 phone-flow-v5 map · map3d).
 *  왼쪽 = 현장 · 층 목록(서버 GET /sites 의 승인 판이 있는 층), 오른쪽 = 고른 층의 컬러 렌더(public/map-renders · renders.ts) 평면 · 3D.
 *  렌더가 없는 층은 빈 칸 글 대신 「지도 스캔」 단추(빈 칸 규칙). 로봇 수 = 목록의 위치 층이 같은 로봇. 새 API 없음 */
import { useEffect, useState } from 'react';
import type { MapVersion } from '../../../contracts/ts';
import { api } from '../api';
import type { Robot } from '../fake';
import type { TabId } from '../menu';
import { useTree, type Place } from './mapbase';
import { Thumb } from './mapthumb';
import { ClayMap } from './u7/clay';
import { useRender } from './u7/renders';
import { P4Head, P4I, P4Icon as Ic, floorOf, mapPlaces } from './phonev4';

/** 렌더 목록에 없는 판(방금 스캔해 승인된 판 · Codex 12/06 17:0x 막음 3)의 서버 판. 렌더가 있으면 받지 않는다 */
function useServerVersion(vid: string, need: boolean) {
  const [got, setGot] = useState<MapVersion | null>(null);
  useEffect(() => {
    if (!need) return;
    const ac = new AbortController();
    api.version(vid, ac.signal).then((v) => setGot(v), () => setGot(null));
    return () => ac.abort();
  }, [vid, need]);
  return need && got?.id === vid ? got : null;
}
function Shot({ vid, mode, light }: { vid: string; mode: 'top' | 'persp'; light: boolean }) {
  const url = useRender(vid, mode);
  const v = useServerVersion(vid, url === undefined);
  if (url) return <img className="p5-mapimg" src={url} alt="" data-p5-render={mode} />;
  if (!v) return null;
  // 렌더 그림이 없으면 PC 지도 탭과 같은 서버 판 그림: 평면 = 점유 그림 썸네일, 3D = 점토 모형
  return <div className="p5-mapimg" data-p5-server={mode}>{mode === 'top' ? <Thumb id={vid} v={v} overview /> : <ClayMap v={v} light={light} />}</div>;
}
/** 목록 줄 작은 그림(고른 줄만 · 시안) */
function Mini({ vid }: { vid: string }) {
  const url = useRender(vid, 'top');
  const v = useServerVersion(vid, url === undefined);
  return url ? <img className="p5-mini" src={url} alt="" /> : v ? <span className="p5-mini" data-p5-server="mini"><Thumb id={vid} v={v} overview /></span> : null;
}

/** 스캔 저장 「지도 보기」 가 지도 탭에 넘기는 층 id(한 번 쓰고 지움) */
export const mapPick = { floor: '' };

export function PhoneMap({ robots, go, scan, cancel, light }: { robots: Robot[]; go: (t: TabId, id?: string) => void; scan: () => void; cancel?: AbortSignal; light: boolean }) {
  const { tree } = useTree(cancel, true);
  const places = mapPlaces(tree);
  // 처음 고른 층 = 스캔 저장 「지도 보기」 가 넘긴 층(Codex 12/06 17:17), 없으면 아래 차례
  const [pick, setPick] = useState(() => { const f = mapPick.floor; mapPick.floor = ''; return f; }), [mode, setMode] = useState<'top' | 'persp'>('top');
  // 처음 고른 층 = 내 로봇이 선 층(없으면 첫 층)
  const cur: Place | undefined = places.find((p) => p.floor.id === pick) ?? places.find((p) => robots.some((r) => floorOf(r) === p.floor.id)) ?? places[0];
  const sites = [...new Map(places.map((p) => [p.site.id, p.site])).values()];
  const here = cur ? robots.filter((r) => floorOf(r) === cur.floor.id) : [];
  return <section className={`p4 p4-map${light ? ' L' : ' D'}`} aria-label="지도" data-p4="map">
    <P4Head back={() => go('home')} title={<><h1>지도</h1>{places.length > 0 && <span className="p4-mu p4-cnt">현장 {sites.length} · 층 {places.length}</span>}</>}
      right={<button type="button" className="p4-hb" onClick={scan} data-p5-scan><Ic s={15}>{P4I.scan}</Ic>지도 스캔 (실기)</button>} />
    <div className="p4-body p5-mapbody">
      <div className="p5-floors" role="listbox" aria-label="층">
        {sites.map((s) => <div key={s.id}>
          <div className="p4-mu p5-site">{s.name}</div>
          {places.filter((p) => p.site.id === s.id).map((p) => {
            const on = p.floor.id === cur?.floor.id, n = robots.filter((r) => floorOf(r) === p.floor.id).length;
            const name = p.building.name && p.building.name !== s.name ? `${p.building.name} · ${p.floor.name}` : p.floor.name;
            return <button key={p.floor.id} type="button" role="option" aria-selected={on} className={`p5-floor${on ? ' on' : ''}`} onClick={() => setPick(p.floor.id)} data-p5-floor={p.floor.id}>
              {on && <Mini vid={p.floor.approved_version_id!} />}
              <span className="p5-fn"><b>{name}</b>{n > 0 && <span className="p5-fr">로봇 {n} 대</span>}</span></button>;
          })}
        </div>)}
        {!places.length && tree && <div className="p5-none"><button type="button" className="p4-btnp" onClick={scan} data-p5-scan-empty><Ic s={15}>{P4I.scan}</Ic>지도 스캔 (실기)</button></div>}
      </div>
      <div className="p5-view">
        {cur && <Shot key={`${cur.floor.approved_version_id}-${mode}`} vid={cur.floor.approved_version_id!} mode={mode} light={light} />}
        {cur && <span className="p5-gl p5-name" translate="no">{cur.site.name} · {cur.floor.name}</span>}
        {cur && <span className="p5-gl p5-seg" role="group" aria-label="보기">
          <button type="button" aria-pressed={mode === 'top'} onClick={() => setMode('top')} data-p5-mode="top">평면</button>
          <button type="button" aria-pressed={mode === 'persp'} onClick={() => setMode('persp')} data-p5-mode="persp">3D</button></span>}
        {cur && <div className="p5-foot">
          <span className="p5-gl p5-here"><span className={`p4-dot${here.length ? '' : ' off'}`} />{here.length ? `이 층 로봇 ${here.length} 대 · ${here.map((r) => r.name).join(' · ')}` : '이 층 로봇 0 대'}</span>
          <span className="p4-sp" />
          <button type="button" className="p4-btnp p5-drive" onClick={() => go('fleet')} data-p5-drive><Ic s={15}>{P4I.drive}</Ic>이 층에서 조종</button></div>}
      </div>
    </div>
  </section>;
}

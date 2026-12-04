// 3D 지도(RB-VOXEL-VIEW 11-11): 실기 로봇이 만든 3D 지도 파일(.pcd·.ply) 하나 → 서버가 실기 지도 판 + 시뮬 지형을 같이 만든다(apps/server/VOXEL-MAPS.md).
// 여기는 «3D 로 보기»(칸 자료를 묶음으로 받아 높이색 칸으로). 그리기(three)는 voxel3d.tsx 를 동적 import 로만.
// 화면 글은 «3D 지도»·«시뮬 지형»·«지형 수정하기» — 개발자 용어는 쓰지 않는다(파일 형식 이름 .pcd·.ply 만 보인다).
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { MapVersion, VoxelCells, VoxelMapSummary } from '../../../contracts/ts';
import { ApiFail, api } from '../api';
import { LEGEND_BG, TOP_M } from '../heightcolor';
import { terrainAsk } from './terrain';
import './voxel3d.css';

const Voxel3D = lazy(() => import('./voxel3d'));   // three 는 3D 를 열 때만 받는다

/** 지도 판의 3D 요약(서버 선택 필드 voxel_map). 모양이 어긋나면 없음으로 */
export const voxelOf = (v?: MapVersion | null): VoxelMapSummary | null => {
  const x = v?.voxel_map;
  return x && typeof x.terrain_id === 'string' && Number.isInteger(x.voxel_count) && Array.isArray(x.origin) && x.origin.length === 3 ? x : null;
};

/** «시뮬 지형 수정하기» — 지형 화면을 열고 그 지형을 고른다 */
export const TerrainLink = ({ id }: { id: string }) =>
  <a className="btn" href="#/terrain" data-voxel-terrain={id} style={{ textDecoration: 'none' }} onClick={() => { terrainAsk.id = id; }}>시뮬 지형 수정하기</a>;

/** 묶음 받기 — 칸 자료를 끝까지(묶음마다 그린다). 실패하면 받은 데까지 두고 «다시 시도»는 이어서 */
function useCells(id: string, cancel?: AbortSignal) {
  const pages = useRef<VoxelCells['cells'][]>([]), at = useRef<number | null>(0);
  const [, tick] = useState(0), [info, setInfo] = useState<{ total: number; got: number; err: string; none: boolean }>({ total: 0, got: 0, err: '', none: false }), [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const stop = new AbortController(), off = () => stop.abort();   // 3D 보기를 닫으면(내려가면) 받던 묶음도 끊는다
    cancel?.addEventListener('abort', off); if (cancel?.aborted) stop.abort();
    (async () => {
      setInfo((o) => ({ ...o, err: '' }));
      try {
        while (live && at.current != null) {
          const r = await api.voxels(id, at.current, stop.signal);
          if (!live) return;
          if (!r || !Array.isArray(r.cells) || !(r.next_cursor === null || Number.isInteger(r.next_cursor)) || !Number.isInteger(r.summary?.voxel_count)) throw new ApiFail(0, 'BAD_SHAPE', '받은 3D 지도 형식이 맞지 않습니다.');
          pages.current.push(r.cells); at.current = r.next_cursor;
          setInfo((o) => ({ ...o, total: r.summary.voxel_count, got: o.got + r.cells.length }));
          tick((x) => x + 1);
        }
      } catch (e) {
        const f = e as ApiFail;
        if (!live || f.code === 'CANCELED') return;
        if (f.status === 404) { at.current = null; setInfo((o) => ({ ...o, none: true })); return; }
        setInfo((o) => ({ ...o, err: f.message }));
      }
    })();
    return () => { live = false; stop.abort(); cancel?.removeEventListener('abort', off); };
  }, [n]);
  return { pages: pages.current, ...info, more: at.current != null, again: () => setN((x) => x + 1) };
}

/** «3D 로 보기»: 높이색 칸 + 받는 중 진행 + 높이 범례 한 줄 */
export function VoxelView({ v, cancel }: { v: MapVersion; cancel?: AbortSignal }) {
  const c = useCells(v.id, cancel), empty = !c.more && !c.err && (c.none || !c.got);
  return <div className="vx" data-voxel-view>
    {empty ? <div className="mx-center"><p className="lv-note" data-voxel-empty>이 지도에는 3D 자료가 없습니다.</p></div>
      : <Suspense fallback={<p className="lv-note mx-center" role="status">3D 화면을 여는 중…</p>}><Voxel3D v={v} pages={c.pages} n={c.pages.length} /></Suspense>}
    <div className="vx-over">
      {c.more && !c.err && <p className="lv-note" role="status" data-voxel-loading>3D 지도를 받는 중… {c.got.toLocaleString('ko-KR')}{c.total ? ` / ${c.total.toLocaleString('ko-KR')}` : ''}칸
        {!!c.total && <progress max={c.total} value={c.got} aria-label="3D 지도 받기" />}</p>}
      {c.err && <div className="fh-row"><p className="fh-msg" role="alert">3D 지도를 다 받지 못했습니다({c.got.toLocaleString('ko-KR')}칸까지). {c.err}</p><button type="button" className="btn" onClick={c.again}>이어 받기</button></div>}
    </div>
    {!empty && <div className="vx-legend" aria-label="높이 범례" data-voxel-legend><b>높이</b><span>바닥 0 m</span><span className="vx-band" style={{ background: LEGEND_BG }} aria-hidden="true" /><span>{TOP_M} m 이상</span><span aria-hidden="true">· 끌어서 돌리기 · 휠로 확대</span></div>}
  </div>;
}

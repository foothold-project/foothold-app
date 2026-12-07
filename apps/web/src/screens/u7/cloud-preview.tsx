import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { useTheme } from '../../theme';

export type CloudFile = { file: File; format: 'pcd' | 'ply'; points: Float32Array; count: number };

export async function readCloud(file: File, signal: AbortSignal): Promise<CloudFile> {
  const format = /\.ply$/i.test(file.name) ? 'ply' : 'pcd';
  if (!/\.(pcd|ply)$/i.test(file.name)) throw new Error('PCD 또는 PLY 파일을 고르세요.');
  if (!file.size || file.size > 50 * 1024 * 1024) throw new Error('3D 지도 파일은 50 MB 까지 올립니다.');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try { worker = new Worker(new URL('./cloud-preview-worker.ts', import.meta.url), { type: 'module' }); }
    catch { reject(new Error('점 지도를 읽을 수 없습니다.')); return; }
    const finish = () => { worker.terminate(); signal.removeEventListener('abort', abort); };
    const abort = () => { finish(); reject(signal.reason); };
    const bad = () => { finish(); reject(new Error('점 지도를 읽을 수 없습니다. 압축하지 않은 PCD 나 XYZ 점만 있는 PLY 를 고르세요.')); };
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.error) return bad();
      finish();
      resolve({ file, format, points: data.points, count: data.count });
    };
    worker.onerror = bad;
    try { worker.postMessage({ file, format }); } catch { bad(); }
  });
}


/** 점 그리기(높이 4 색 · 2d = 위에서 · 3d = 비스듬). 등록 미리 보기 · 등록한 판 미리 보기 · 층 줄 썸네일이 같은 그림(지도 다듬기 28 · 29) */
export function paintCloud(surface: HTMLCanvasElement, ctx: CanvasRenderingContext2D, cloud: Pick<CloudFile, 'points' | 'count'>, view: '2d' | '3d', angle: number, light: boolean) {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(1, surface.clientWidth), h = Math.max(1, surface.clientHeight);
  surface.width = w * ratio;
  surface.height = h * ratio;
  ctx.scale(ratio, ratio);
  const projected = new Float32Array(cloud.points.length);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let i = 0; i < cloud.points.length; i += 3) {
    const x = cloud.points[i], y = cloud.points[i + 1], z = cloud.points[i + 2];
    const px = view === '2d' ? x : x * c + y * s;
    const py = view === '2d' ? y : (y * c - x * s) * .55 + z * .83;
    projected[i] = px; projected[i + 1] = py; projected[i + 2] = z;
    x0 = Math.min(x0, px); x1 = Math.max(x1, px);
    y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const scale = .86 * Math.min(w / Math.max(.01, x1 - x0), h / Math.max(.01, y1 - y0));
  const palette = light ? ['#37617d', '#008460', '#a35913', '#b2354f'] : ['#5089bb', '#44d5a6', '#f1ac58', '#fb7892'];
  const dot = cloud.count < 1000 ? 3 : 1.8;
  for (let i = 0; i < projected.length; i += 3) {
    const tone = Math.min(3, Math.floor(4 * (projected[i + 2] - z0) / Math.max(.001, z1 - z0)));
    ctx.fillStyle = palette[tone];
    ctx.fillRect(w / 2 + (projected[i] - (x0 + x1) / 2) * scale, h / 2 - (projected[i + 1] - (y0 + y1) / 2) * scale, dot, dot);
  }
}

/** Raw XYZ preview. In 3D, drag to change the angle of the orthographic view. */
/** bare = 지도 탭 오른쪽 큰 칸 안(떠 있는 칸 자리 없이 · W60 흐름) */
export function CloudPreview({ cloud, bare }: { cloud: CloudFile; bare?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<'2d' | '3d'>('3d');
  const [angle, setAngle] = useState(Math.PI / 5);
  const drag = useRef<number | null>(null);
  const [, light] = useTheme();

  useEffect(() => {
    const surface = canvas.current!, ctx = surface.getContext('2d');
    if (!ctx) return;
    const draw = () => paintCloud(surface, ctx, cloud, view, angle, light);
    const observer = new ResizeObserver(draw);
    observer.observe(surface);
    return () => observer.disconnect();
    draw();
  }, [angle, view, cloud, light]);

  return <section className={bare ? 'u7-cloud u7-cloud-bare' : 'pane u7-register-preview u7-cloud'} aria-label="지도 파일 미리 보기">
    <header className="row">
      <div><h2 className="ttl">지도 파일 미리 보기</h2><p className="mu2" translate="no">{cloud.file.name}</p></div>
      <div className="seg2" role="group" aria-label="보기" data-dim-seg>
        {(['2d', '3d'] as const).map((item) => <button key={item} type="button" className={view === item ? 'on' : ''} aria-pressed={view === item}
          onClick={() => setView(item)}>{item.toUpperCase()}</button>)}
      </div>
    </header>
    <div className="u7-cloud-board" data-cloud-view={view}>
      <canvas ref={canvas} role="img" aria-label={view === '2d' ? '점 지도 평면도' : '점 지도 입체도'} tabIndex={view === '3d' ? 0 : undefined}
        onKeyDown={(e) => { if (view === '3d' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); setAngle((a) => a + (e.key === 'ArrowLeft' ? -.16 : .16)); } }}
        onPointerDown={(e) => { if (view === '3d') { drag.current = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); } }}
        onPointerMove={(e) => { if (drag.current !== null) { const delta = e.clientX - drag.current; drag.current = e.clientX; setAngle((a) => a + delta * .008); } }}
        onLostPointerCapture={() => { drag.current = null; }} />
      <div className="u7-cloud-note mu2">{view === '3d' ? '끌어 돌리기 · 방향키 ← →' : '위에서 본 점 지도'}</div>
    </div>
    <footer className="row mu2"><span>{cloud.count.toLocaleString()} pts</span>{!bare && <span>저장하면 이 파일을 서버에 올립니다.</span>}</footer>
  </section>;
}

/** 등록한 3D 지도 판(서버 voxel_map)의 점 = 서버 10 cm 칸(GET /map-versions/{id}/voxels)을 끝까지 받아 칸 가운데 점으로.
 *  원본 파일은 서버만 가짐(읽기 길 없음) · 미리 보기 색은 원래도 높이 4 색이라 칸으로 같은 그림(지도 다듬기 28 · 29: 등록 뒤 회색 지형 · 평면 썸네일 대신)
 *  판마다 한 번 받음(미리 보기 칸과 층 줄 썸네일이 같이 씀) · 실패하면 지워 다음에 다시 */
const cellClouds = new Map<string, Promise<Pick<CloudFile, 'points' | 'count'>>>();
export function voxelCloud(id: string): Promise<Pick<CloudFile, 'points' | 'count'>> {
  let p = cellClouds.get(id);
  if (!p) {
    p = (async () => {
      const pages: [number, number, number][][] = []; let at: number | null = 0, n = 0;
      while (at != null) {
        const r = await api.voxels(id, at);
        if (!r || !Array.isArray(r.cells)) throw new Error('받은 3D 지도 형식이 맞지 않습니다.');
        pages.push(r.cells); n += r.cells.length; at = r.next_cursor;
      }
      const points = new Float32Array(n * 3); let i = 0;
      for (const page of pages) for (const [x, y, z] of page) { points[i++] = (x + .5) * .1; points[i++] = (y + .5) * .1; points[i++] = (z + .5) * .1; }
      return { points, count: n };
    })();
    cellClouds.set(id, p);
    p.catch(() => { cellClouds.delete(id); });
  }
  return p;
}
export function useVoxelCloud(id: string | undefined) {
  const [got, setGot] = useState<{ id: string; cloud: Pick<CloudFile, 'points' | 'count'> | null } | null>(null);
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    voxelCloud(id).then((cloud) => { if (live) setGot({ id, cloud }); }, () => { if (live) setGot({ id, cloud: null }); });
    return () => { live = false; };
  }, [id]);
  return got && got.id === id ? got.cloud : undefined;   // undefined = 받는 중 · null = 실패
}
/** 층 줄 썸네일 = 위에서 본 높이색 점(조작 없음) */
export function CloudTop({ cloud }: { cloud: Pick<CloudFile, 'points' | 'count'> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [, light] = useTheme();
  useEffect(() => {
    const surface = canvas.current!, ctx = surface.getContext('2d');
    if (!ctx) return undefined;
    const draw = () => paintCloud(surface, ctx, cloud, '2d', 0, light);
    const observer = new ResizeObserver(draw);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [cloud, light]);
  return <canvas ref={canvas} className="u7-render" role="img" aria-label="위에서 본 3D 지도 점" data-render="cloud-top" style={{ width: '100%', height: '100%', display: 'block' }} />;
}

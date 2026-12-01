import { useEffect, useRef, useState } from 'react';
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
    const draw = () => {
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
    };
    const observer = new ResizeObserver(draw);
    observer.observe(surface);
    return () => observer.disconnect();
    draw();
  }, [angle, view, cloud, light]);

  return <section className={bare ? 'u7-cloud u7-cloud-bare' : 'pane u7-register-preview u7-cloud'} aria-label="지도 파일 미리 보기">
    <header className="row">
      <div><h2 className="ttl">지도 파일 미리 보기</h2><p className="mu2" translate="no">{cloud.file.name}</p></div>
      <div className="seg2" role="group" aria-label="보기">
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

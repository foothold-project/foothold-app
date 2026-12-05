/** 앞 카메라 박스 (팀장 12/05 22:10 · detect-2216): 서버가 실기 앞 카메라 그림마다 찾은 물체 (channel detect, 계약 MediaDetectFrame)
 *  를 카메라 칸 위에 겹친다. 그림과 같은 칸 · 같은 맞춤 (contain = meet, cover = slice) 의 SVG. 맞춤은 옆 그림(img · video .dv-video)이
 *  화면에 실제로 쓰는 object-fit 을 읽는다 (큰 칸 u4.css cover · Codex final5 막음 3: 박스만 meet 로 놓여 가방을 놓쳤음).
 *  서버에 탐지 일꾼이 없으면 4404 로 닫히고 다시 붙지 않는다 (박스 없이 카메라만). 박스는 BOX_TTL_MS 안의 것만 그린다. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RETRY_MS, driveMediaUrl, type DriveCh } from './drivemedia';

export type DetectBox = { label: string; score: number; x0: number; y0: number; x1: number; y1: number; m?: number };
export type Detect = { w: number; h: number; boxes: DetectBox[]; at: number; ms: number };
export const DETECT_CH = 'detect';
export const BOX_TTL_MS = 700;   // 서버 15 Hz · 이보다 오래된 박스는 지운다 (물체가 지나간 자리에 남지 않게)

const unit = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
/** 받은 글 → Detect, 약속과 다르면 null (그 판만 버림) */
export function detectOf(m: Record<string, unknown>, robot: string, at = performance.now()): Detect | null {
  if (m.t !== 'media.detect' || m.channel !== DETECT_CH || m.robot !== robot || !Array.isArray(m.boxes)) return null;
  const w = m.width, h = m.height;
  if (typeof w !== 'number' || typeof h !== 'number' || w <= 0 || h <= 0) return null;
  const boxes = (m.boxes as Record<string, unknown>[]).filter((b) => b && typeof b.label === 'string' && unit(b.score)
    && unit(b.x0) && unit(b.y0) && unit(b.x1) && unit(b.y1) && (b.x1 as number) > (b.x0 as number) && (b.y1 as number) > (b.y0 as number))
    .slice(0, 32).map((b) => ({ label: (b.label as string).slice(0, 32), score: b.score as number, x0: b.x0 as number, y0: b.y0 as number,
      x1: b.x1 as number, y1: b.y1 as number, ...(typeof b.m === 'number' && b.m > 0 ? { m: b.m } : {}) }));
  return { w, h, boxes, at, ms: typeof m.ms === 'number' ? m.ms : 0 };
}

/** on = 실기 앞 카메라 칸이 보일 때만. 시뮬 · 데모는 열지 않는다 (서버가 4404). */
export function useDetect(robot: string, on: boolean): Detect | null {
  const [d, setD] = useState<Detect | null>(null);
  useEffect(() => {
    if (!on || !robot) return;
    let ws: WebSocket | null = null, retry: ReturnType<typeof setTimeout> | undefined, stale: ReturnType<typeof setTimeout> | undefined, alive = true;
    const open = () => {
      if (!alive || ws || document.visibilityState === 'hidden') return;
      const w = ws = new WebSocket(driveMediaUrl(robot, DETECT_CH as unknown as DriveCh));
      w.onmessage = (e: { data?: unknown }) => {
        if (ws !== w || typeof e.data !== 'string') return;
        let m: Record<string, unknown>;
        try { m = JSON.parse(e.data); } catch { return; }
        const got = detectOf(m, robot);
        clearTimeout(stale);
        if (got) { setD(got); stale = setTimeout(() => setD(null), BOX_TTL_MS); } else if (m.t === 'media.status') setD(null);
      };
      w.onclose = (e?: { code?: number }) => {
        if (ws !== w) return;
        ws = null; setD(null);
        if (alive && e?.code !== 4404 && e?.code !== 4403 && e?.code !== 4401 && e?.code !== 1008) retry = setTimeout(open, RETRY_MS);   // 꺼짐 · 거절은 다시 붙지 않음
      };
    };
    const vis = () => { if (document.visibilityState === 'hidden') { if (ws) { ws.onclose = null; ws.close(1000); ws = null; } setD(null); } else open(); };
    document.addEventListener('visibilitychange', vis);
    open();
    return () => { alive = false; clearTimeout(retry); clearTimeout(stale); document.removeEventListener('visibilitychange', vis); if (ws) { ws.onclose = null; ws.close(1000); ws = null; } setD(null); };
  }, [robot, on]);
  return d;
}

/** 박스 이름표: 「가방 · 2.1 m」 (거리가 있으면). 점수는 보이지 않는다 (읽기 도구에만). */
export const boxText = (b: DetectBox) => (b.m != null ? `${b.label} · ${b.m.toFixed(1)} m` : b.label);

/** 글 폭 어림 (한글 1 em · 그 밖 0.6 em) */
const textEm = (t: string) => [...t].reduce((s, c) => s + (c.charCodeAt(0) > 0x2000 ? 1 : 0.6), 0);
/** 카메라 그림 위 박스. fit = 그 그림의 object-fit (contain · cover). 늦은 박스는 useDetect 가 BOX_TTL_MS 뒤 지운다 */
/** 그림의 object-fit → SVG 맞춤. cover = 칸을 덮고 넘치는 쪽 잘림(slice), 그 밖(contain · 없음) = 칸 안에 다 보임(meet) */
export const aspectOf = (fit: string) => (fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet');
/** 같은 칸에서 박스 앞에 그린 카메라 그림(DriveView img · WebRTC video) */
const mediaOf = (svg: SVGSVGElement) => svg.parentElement?.querySelector<HTMLElement>(':scope > :is(img, video).dv-video') ?? null;
/** 카메라 그림 위 박스. fit = 그림을 못 찾을 때의 맞춤(기본 contain). 그림이 있으면 그 그림이 실제로 쓰는 object-fit 을 따른다 */
export function DetectOverlay({ d, fit = 'contain' }: { d: Detect | null; fit?: 'contain' | 'cover' }) {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {   // 그릴 때마다(15 Hz) 옆 그림의 계산된 맞춤 · 칸 크기가 바뀌어도 CSS 가 정한 object-fit 은 그대로라 다시 재지 않는다
    const svg = ref.current; if (!svg) return;
    const m = mediaOf(svg), a = aspectOf(m ? getComputedStyle(m).objectFit || m.style.objectFit : fit);
    if (svg.getAttribute('preserveAspectRatio') !== a) svg.setAttribute('preserveAspectRatio', a);
    svg.dataset.detectFit = a.endsWith('slice') ? 'cover' : 'contain';
  });
  if (!d || !d.boxes.length) return null;
  const { w, h } = d, fs = Math.max(11, h * 0.045);
  return <svg ref={ref} className="dv-detect" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio={aspectOf(fit)}
    role="img" aria-label={`찾은 물체 ${d.boxes.length}개: ${d.boxes.map(boxText).join(', ')}`} data-detect={d.boxes.length}>
    {d.boxes.map((b, i) => {
      const x = b.x0 * w, y = b.y0 * h, bw = (b.x1 - b.x0) * w, bh = (b.y1 - b.y0) * h, t = boxText(b), tw = (textEm(t) + 0.8) * fs;
      const ty = y - fs * 1.5 >= 0 ? y - fs * 1.5 : y;   // 이름표는 박스 위, 칸 위 끝이면 박스 안 위
      return <g key={i} data-detect-box={b.label} data-detect-score={b.score.toFixed(2)}>
        <rect x={x} y={y} width={bw} height={bh} rx={fs * 0.3} className="dv-detect-box" vectorEffect="non-scaling-stroke" />
        <rect x={x} y={ty} width={tw} height={fs * 1.5} rx={fs * 0.35} className="dv-detect-tag" />
        <text x={x + fs * 0.4} y={ty + fs * 1.08} fontSize={fs} className="dv-detect-text">{t}</text>
      </g>;
    })}
  </svg>;
}

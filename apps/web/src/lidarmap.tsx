// 조종 화면 라이다 칸(11-13 RB-MAP-VIEW-WEB): drivemedia.ts 가 준 한 판의 점을 위에서 본 그림으로(11-25 RB-SLAM-WEB3: 판을 쌓지 않음)(x 오른쪽·y 위 — 지도 만들기 창 그림과 같은 방향).
// 11-19 RB-LIDAR-3D: 기본은 3D(lidar3d.tsx), «위에서» 단추로 이 그림. WebGL 이 없으면 이 그림만.
// 색 = 바닥부터 높이(3D 와 같은 색표 — lidar3d.tsx, 같은 자리에 겹치면 높은 점이 위 — 벽이 바닥에 묻히지 않게), 로봇 화살표. 바뀐 때만 0.5초에 한 번 다시 그림(끌기·확대는 화면 한 장에 한 번). 그림만 — 명령 0.
// 11-20 RB-UNITREE-LOOK-WEB: 3D 는 높은 점도 그리고, 이 그림만 로봇보다 CEIL_M 넘게 높은 점(천장)을 숨긴다 — 천장이 바닥 그림을 덮지 않게.
import { useEffect, useRef, useState } from 'react';
import { CEIL_M, CELL_M, feedTip, feedTone, hasPicture, useFeedClock, type DriveCh, type DriveFeed } from './drivemedia';
import { N, levelOf } from './heightcolor';
import { FLOOR_DZ, HeightLegend, Lidar3D, rgbOf, ringOf, type Look, type SplatAt } from './lidar3d';
import { inBase } from './lidarmount';
import type { Pose } from './go2model';
import { QEmpty } from './quad';
import { sx, sy } from './stage';

/** 처음 보이는 범위(로봇 둘레 ±m) · 확대 한계(화면 px / m) */
const SPAN_M = 6, K_MIN = 4, K_MAX = 400;
/** 층 전체(fit) 위에서 본 그림에서 숨길 바닥 쪽 높이(바닥 위 m): 바닥 판 · 낮은 턱 점이 방을 덮어 벽 윤곽이 안 읽혔음(모의 스캔 2 차) */
const FIT_LOW = 0.3;
/** 높이 색표(3D 와 같음 → 화소 ABGR) — 점마다 글자 색을 만들지 않게 */
const LUT = Uint32Array.from({ length: N }, (_, i) => { const [r, g, b] = rgbOf(i); return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0; });

/** small = 작은 칸(단추·범례 없이 보기만), start = 처음 보기(지도 칸은 위에서), tag = false 면 «마지막 그림» 표시를 칸 머리줄이 대신 띄움(PC 4칸 큰 칸).
 *  look = 3D 를 점(라이다)·상자(«상자» 보기)로, pick = «보기» 줄에 «상자»도(PC 4칸 — 같은 3D 그림에서 모양만 바꿈), go2 = 3D 속 Go2 관절각·기울기(lidar3d.tsx — 11-20 RB-UNITREE-LOOK-FIX).
 *  bare = «보기» 줄(3D · 상자 · 위에서) 없이 처음 보기만(로봇 탭 보기 칸 · 칸 왼쪽 위 보기 고르기 줄 뒤에 가려졌던 단추, 팀장 11/28 «뺀다»)
 *  compact = 로봇 탭 작은 칸: 점만(센서 잔상 · 자세 정보 없음 · 높이 범례 · 3D 안내 없음, 조정 23:39)
 *  ppm = 위에서 본 그림 축척(화면 px / m) 고정 · 현장 판 위에 겹칠 때 판과 같은 축척(폰 작은 지도 · onBoard · W31)
 *  fit = 위에서 본 그림을 로봇 둘레 대신 이 범위(지도 m) 전체에 맞춤(모의 스캔 쌓은 점 칸 · 층 벽 윤곽이 한눈에) */
export function LidarMap({ feed, empty, small = false, start = '3d', tag = true, look = 'points', pick = false, go2 = null, bare = false, compact = false, ppm, real = false, rear = true, wide = false, fit, like, goal, front, splat, splatAt, wire }: { feed: DriveFeed; empty: string; small?: boolean; start?: '3d' | 'top'; tag?: boolean; look?: Look; pick?: boolean; go2?: Pose; bare?: boolean; compact?: boolean; ppm?: number; /** 실기 = 3D 자세 떨림 거르기(W71 steady · W73) */ real?: boolean; /** 3D 「뒤 2 m」 단추(로봇 탭 false · W180) */ rear?: boolean; /** 3D 넓게 보기(lidar3d wide · A3 로봇 탭 큰 칸) */ wide?: boolean; fit?: Fit; /** 작은 칸 크기(lidar3d likeView) */ like?: readonly [number, number]; /** 3D 우클릭 목표점(lidar3d goal) */ goal?: (p: { fwd: number; left: number } | null) => void; /** 3D 앞 보기(lidar3d front) */ front?: boolean; /** 3D 배경 카메라 3DGS(lidar3d splat · 지도 없는 실기 지도 칸) */ splat?: ArrayBuffer | null; /** 그 3DGS 틀의 자리(lidar3d splatAt · 스캔 지도 판 3DGS) */ splatAt?: SplatAt | null; /** 3D 실시간 메시 선틀(lidar3d wire) */ wire?: ArrayBuffer | null }) {
  const [mode, setMode] = useState<'3d' | 'box' | 'top'>(start), [no3d, setNo3d] = useState(false), is3d = mode !== 'top' && !no3d;
  return <div style={{ position: 'absolute', inset: 0, opacity: feed.n && feedTone(feed) !== 'live' ? 0.55 : undefined }} data-lidar-map={feed.n} data-lidar-frame={feed.body ? 'body' : feed.frame} data-lm-mode={is3d ? '3d' : 'top'}>
    {is3d ? <Lidar3D feed={feed} small={small} compact={compact} look={mode === 'box' ? 'boxes' : look} go2={go2} real={real} views={false} rear={rear} wide={wide} like={like} goal={goal} front={front} splat={splat} splatAt={splatAt} wire={wire} onFail={() => setNo3d(true)} /> : <TopView feed={feed} small={small} ppm={ppm} fit={fit} />}
    {!small && !bare && <div className="fh-row" style={{ position: 'absolute', left: 8, top: 8, flexWrap: 'wrap' }}>
      {!no3d && <div className="fh-row" role="group" aria-label="보기">{(pick ? ['3d', 'box', 'top'] as const : ['3d', 'top'] as const).map((m) =>
        <button key={m} type="button" className="btn" aria-pressed={mode === m} data-lm-view={m} onClick={() => setMode(m)}>{m === '3d' ? '3D' : m === 'box' ? '상자' : '위에서'}</button>)}</div>}
    </div>}
    {no3d && !small && !compact && <div className="qd-legend" role="status" style={{ right: 'auto', left: 8, top: 52, bottom: 'auto' }} data-lm-no3d>이 브라우저는 3D 를 그릴 수 없어 위에서 본 그림으로 보입니다</div>}
    {empty && !feed.n && <QEmpty text={empty} />}
    {!small && !compact && !is3d && <HeightLegend edge={!!feed.edge} />}
  </div>;
}

/** 영상 보기 단추 옆 작은 점(팀장 11/30 13:02): 초록 받는 중 · 노랑 늦음 · 회색 끊김, 단추에 마우스를 올리면 아래 작은 말풍선 한 줄(«3초 전 그림» · data-tip · drive.css). 그림 위에는 멈춤 글을 띄우지 않는다(옛 HeldTag).
 *  매초 바뀌므로 읽어 주는 영역(role=status)으로 두지 않는다 */
/** quiet = 받는 중(초록)이거나 그림이 없으면(W174) 말풍선 없음(로봇 탭 보기 단추 · 팀장 11/30 17:24 2-3 · W95 · 점 하나로 충분). 다른 화면은 옛 그대로 */
export function FeedDot({ f, ch, quiet = false }: { f: DriveFeed; ch: DriveCh; quiet?: boolean }) {
  useFeedClock();
  const tip = feedTip(f, ch);
  const tone = feedTone(f);
  // quiet 은 그림이 없을 때도 말풍선 없음(W174 · R-17 빈 상태 글 금지: 「… 신호 없음」 · 깊이 까닭이 마우스 올림 글로 남던 것) · 읽기 도구 aria-label 만
  return <i className="fd-dot" data-feed-dot={tone} data-tip={quiet && (tone === 'live' || !hasPicture(f)) ? undefined : tip} aria-label={tip} />;
}

/** 현장 판 위에 겹칠 라이다(폰 작은 지도 · 시안 u1_2 .mm · W31): 점을 로봇 기준(몸 좌표)으로 옮긴 뒤 판 그림 방향으로 rot 만큼 돌림(rot = 판 위 로봇 방향 - 판 원점 회전).
 *  odom 판은 그 판 pose 를 빼고 돌리고, 몸 좌표 판(시뮬 · raw → inBase)은 그대로 돌림. 결과 원점 = 로봇 → TopView 가 칸 가운데에 둠 · pose 없음 = 화살표 없음(판 그림의 내 위치 점이 대신). 판마다 1 회 */
const boarded = new WeakMap<Float32Array, { rot: number; xyz: Float32Array }>();
export function onBoard(f: DriveFeed, rot: number): DriveFeed {
  const b = inBase(f), p = b.frame === 'odom' ? b.pose : null, m = Math.min(b.n, Math.floor(b.xyz.length / 3));
  let hit = boarded.get(b.xyz);
  if (!hit || hit.rot !== rot) {
    const a = rot - (p?.yaw ?? 0), c = Math.cos(a), s = Math.sin(a), xyz = new Float32Array(m * 3);
    for (let i = 0; i < m; i++) {
      const x = b.xyz[i * 3] - (p?.x ?? 0), y = b.xyz[i * 3 + 1] - (p?.y ?? 0);
      xyz[i * 3] = c * x - s * y; xyz[i * 3 + 1] = s * x + c * y; xyz[i * 3 + 2] = b.xyz[i * 3 + 2] - (p?.z ?? 0);
    }
    boarded.set(b.xyz, hit = { rot, xyz });
  }
  return { ...b, xyz: hit.xyz, n: m, frame: '', pose: null, body: false };
}

/** 위에서 본 그림(11-13 그대로) — 끌어서 옮기고 휠로 확대 */
export type Fit = { x0: number; y0: number; x1: number; y1: number };
function TopView({ feed, small, ppm, fit }: { feed: DriveFeed; small: boolean; ppm?: number; fit?: Fit }) {
  const cv = useRef<HTMLCanvasElement>(null), cur = useRef(feed), sm = useRef(small), kk = useRef(ppm), ft = useRef(fit), [free, setFree] = useState(false);
  const view = useRef({ x: 0, y: 0, k: 0, follow: true, ver: -1, w: 0, h: 0, frame: feed.frame }), redraw = useRef(() => {});
  cur.current = inBase(feed); sm.current = small; kk.current = ppm; ft.current = fit;   // raw(lidar_link) 판만 몸 좌표로(3D 와 같은 inBase·같은 캐시 — 판마다 1회, 11-26 RB-LIDAR-RAW-MOUNT-2D) · 칸 크기가 바뀌면 끌기·휠도 새 값으로
  useEffect(() => {
    const el = cv.current!, v = view.current;
    let img: ImageData | null = null, top = new Uint8Array(0);   // top = 그 화소에 이미 그린 높이 단계 + 1
    const draw = redraw.current = () => {
      const dpr = window.devicePixelRatio || 1, W = Math.round(el.clientWidth * dpr), H = Math.round(el.clientHeight * dpr), c = cur.current;
      v.ver = c.ver; v.w = el.clientWidth; v.h = el.clientHeight;
      const g = W && H ? el.getContext('2d') : null;
      if (!g) return;
      if (el.width !== W || el.height !== H) { el.width = W; el.height = H; }
      if (!img || img.width !== W || img.height !== H) { img = g.createImageData(W, H); top = new Uint8Array(W * H); }
      if (c.frame !== v.frame) { v.frame = c.frame; v.x = v.y = 0; if (!v.follow) { v.follow = true; setFree(false); } }   // 기준이 바뀌면 옛 중심은 뜻이 없다 — 원점·따라가기로
      const fb = ft.current;
      if (v.follow && fb) { v.x = (fb.x0 + fb.x1) / 2; v.y = (fb.y0 + fb.y1) / 2; v.k = 0.96 * Math.min(el.clientWidth / Math.max(1, fb.x1 - fb.x0), el.clientHeight / Math.max(1, fb.y1 - fb.y0)); }
      else if (v.follow && c.pose) { v.x = c.pose.x; v.y = c.pose.y; }
      const k = (kk.current || (v.k ||= Math.min(el.clientWidth, el.clientHeight) / (SPAN_M * 2))) * dpr, px = new Uint32Array(img.data.buffer), z0 = c.pose?.z ?? 0, ceil = z0 + CEIL_M;
      const r = Math.max(1, Math.min(8, Math.ceil(CELL_M * k))), X = (x: number) => W / 2 + (x - v.x) * k, Y = (y: number) => H / 2 - (y - v.y) * k;
      px.fill(0); top.fill(0);
      for (let i = 0; i < c.n; i++) {
        const u = Math.floor(X(c.xyz[i * 3])), w = Math.floor(Y(c.xyz[i * 3 + 1])), z = c.xyz[i * 3 + 2];
        if (u < 0 || w < 0 || u + r > W || w + r > H || z > ceil || (fb && z < z0 + FLOOR_DZ + FIT_LOW)) continue;   // 천장 숨김 — 지금 로봇 높이 기준 · 층 전체(fit)는 바닥 점도 숨겨 벽 · 물건 윤곽만
        const zi = levelOf(z, z0 + FLOOR_DZ), col = LUT[zi];
        for (let b = 0; b < r; b++) for (let a = 0; a < r; a++) { const q = (w + b) * W + u + a; if (zi >= top[q]) { top[q] = zi + 1; px[q] = col; } }
      }
      // 모서리 점(feed.edge 양수, RB-LIDAR-EDGEWEB): 높이와 관계없이 맨 위에 — 테두리 색(3D 와 같음) 큰 네모를 먼저 다 깔고, 가운데에 그 높이 색(벽이 바닥 이음매를 덮지 않게)
      const e = c.edge, R = Math.round(dpr) + 1;
      if (e) {
        const h = ringOf(el).getHex(), ring = (0xff000000 | ((h & 0xff) << 16) | (h & 0xff00) | ((h >>> 16) & 0xff)) >>> 0;   // sRGB → 화소 ABGR
        for (const pass of [0, 1]) for (let i = 0; i < Math.min(c.n, e.length); i++) {
          const z = c.xyz[i * 3 + 2];
          if (!e[i] || z > ceil) continue;
          const d = pass ? 0 : R, u = Math.floor(X(c.xyz[i * 3])) - d, w = Math.floor(Y(c.xyz[i * 3 + 1])) - d, col = pass ? LUT[levelOf(z, z0 + FLOOR_DZ)] : ring;
          for (let b = 0; b < r + 2 * d; b++) for (let a = 0; a < r + 2 * d; a++) { const x = u + a, y = w + b; if (x >= 0 && y >= 0 && x < W && y < H) px[y * W + x] = col; }
        }
      }
      g.setTransform(1, 0, 0, 1, 0, 0); g.putImageData(img, 0, 0);
      if (c.pose) {   // 로봇: 앞을 가리키는 화살표
        const s = 9 * dpr, t = -c.pose.yaw;   // 화면 y 는 아래로
        g.save(); g.translate(X(c.pose.x), Y(c.pose.y)); g.rotate(t);
        g.fillStyle = getComputedStyle(el).getPropertyValue('--warn').trim() || '#e90'; g.strokeStyle = '#fff'; g.lineWidth = dpr;
        g.beginPath(); g.moveTo(s * 1.6, 0); g.lineTo(-s, s * 0.9); g.lineTo(-s * 0.4, 0); g.lineTo(-s, -s * 0.9); g.closePath(); g.fill(); g.stroke(); g.restore();
      }
    };
    const t = setInterval(() => { if (cur.current.ver !== v.ver || el.clientWidth !== v.w || el.clientHeight !== v.h) draw(); }, 500);
    let d: null | { id: number; x: number; y: number; vx: number; vy: number } = null, raf = 0;
    const soon = () => { raf ||= requestAnimationFrame(() => { raf = 0; draw(); }); };
    const down = (e: PointerEvent) => { if (sm.current || d || !v.k) return; d = { id: e.pointerId, x: sx(e), y: sy(e), vx: v.x, vy: v.y }; try { el.setPointerCapture(e.pointerId); } catch { /* 없음 */ } };
    const move = (e: PointerEvent) => {
      if (!d || e.pointerId !== d.id) return;
      v.x = d.vx - (sx(e) - d.x) / v.k; v.y = d.vy + (sy(e) - d.y) / v.k;   // 무대 px(stage.ts) = 칸 css px
      if (v.follow) { v.follow = false; setFree(true); }
      soon();
    };
    const end = (e?: PointerEvent) => { if (d && (!e || e.pointerId === d.id)) d = null; };
    const wheel = (e: WheelEvent) => { if (sm.current || !v.k) return; e.preventDefault(); if (ft.current && v.follow) { v.follow = false; setFree(true); } v.k = Math.max(K_MIN, Math.min(K_MAX, v.k * Math.exp(-e.deltaY * 0.0015))); soon(); };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); el.addEventListener('lostpointercapture', end);
    draw();
    return () => {
      clearInterval(t); cancelAnimationFrame(raf); el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('wheel', wheel);
      el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end); el.removeEventListener('lostpointercapture', end);
    };
  }, []);
  const back = () => { view.current.follow = true; setFree(false); redraw.current(); };
  return <>
    <canvas ref={cv} style={{ width: '100%', height: '100%', display: 'block', touchAction: small ? 'auto' : 'none', cursor: small ? undefined : 'grab' }} aria-label={`라이다로 그린 지도 · 위에서 본 그림${small ? '' : '(끌어서 옮기고 휠로 확대)'}`} />
    {free && !small && <button type="button" className="btn" data-lm-back style={{ position: 'absolute', left: 8, bottom: 8 }} onClick={back}>{fit ? '전체 보기' : '로봇 위치로'}</button>}
  </>;
}

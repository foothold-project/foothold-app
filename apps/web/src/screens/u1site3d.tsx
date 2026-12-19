// 폰 임무 바탕 3D(시안 u1_1 로봇 · u1_12 3D · W22 1130): 관제 지도 보기 · 로봇 탭 · 지도 탭과 같은 공장 질감판(proto/site.ts loadSite · 금지 구역 빨강 그물 포함)
// 위에 로봇 표지(시안 .robot) · 경로(시안 svg .rt) · 다음 지점 이름표(시안 .lbl.nx). 시점 셋(로봇 · 평면 · 3D)은 지금 시점에서 날아감(u5map flight · 컷 없음).
// 손(팀장 12/03 13:30 3번 「가우시안 뷰어 앱처럼」): 3D = 한 손가락 끌기로 돌리기 · 두 손가락 = 벌려 확대 + 옮기기. 평면 = 한 손가락 옮기기(위에서 본 판이 기울지 않게). 마우스 = 끌어 돌리기 · 휠 확대.
// 현장 판 판정 = 관제 지도 보기(isSiteBoard · 데모 승인 판) · 로봇 탭(factoryFrame)과 같은 규칙. WebGL · 모형이 없으면 fail() → 부르는 쪽이 2D 지도로.
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { runsD, screenRuns } from '../screenline';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Location, MapVersion, ScenarioWaypoint } from '../../../contracts/ts';
import { bindGoalPress, shownGoal, trimFrom, useGoalClock } from './u4/goalview';
import { drawMarks, useGoal } from '../goal';
import { siteFloorAt } from '../proto/tileview';
import { TEX_LOOK, lightNow, loadSite, sitePose, toneSite } from '../proto/site';
import { follow, type Held } from '../proto/tileview';
import { flight, shotOf, type SiteShot } from '../proto/u5map';
import { isSiteBoard } from '../proto/u5';
import { factoryFrame } from './u4/simcam';

/** 이 판이 공장 현장 좌표인가(관제 지도 보기 판 꼴 · 로봇 탭 시안 공장 판 · 데모 현장 승인 판) */
export const siteBoard = (v: MapVersion, demo: ReadonlySet<string> = new Set()) => isSiteBoard(v) || factoryFrame(v) || demo.has(v.id);

export type Sight = 'follow' | 'top' | '3d';
/** 시점 높이각(도): 로봇 = 시안 phone_plan(비스듬히 위) · 3D = 시안 phone_3d(낮게) · 평면 = 바로 위(OrbitControls 극 바로 앞) */
export const SIGHT_EL: Record<Sight, number> = { follow: 50, '3d': 24, top: 89 };
export const FOV = 40, D_MIN = 60, D_MAX = 520;
/** 로봇 둘레 거리: 남은 지점 가운데 가장 먼 것이 들어오게(없으면 D_MIN) · 세로 화면(aspect < 1)은 가로가 좁아 그만큼 멀리. 방위(az)는 지금 그대로 */
/** 이름표가 같은 조종 틀의 위 띠(.u1-says 의 띠 하나라도)와 겹치는지 */
export function underSays(el: HTMLElement): boolean {
  const bans = el.closest('.u1d')?.querySelectorAll('.u1-says .ban');
  if (!bans?.length) return false;
  const a = el.getBoundingClientRect();
  return [...bans].some((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top; });
}

export function sightShot(s: Sight, at: { x: number; z: number }, az: number, far: number, aspect = 2): SiteShot {
  return { tgt: new THREE.Vector3(at.x, 0, at.z), el: (SIGHT_EL[s] * Math.PI) / 180, az, d: Math.min(D_MAX, Math.max(D_MIN, (far * 1.6) / Math.min(1, aspect))) };
}

/** 지점 → 현장 좌표(sitePose 와 같은 식) */
const wpAt = (w: Pick<ScenarioWaypoint, 'x' | 'y'>) => sitePose({ x: w.x, y: w.y } as Location)!;

/** 목표점 길게 누름(W119): ray = 누른 자리 광선(지도 좌표 · goalpick judgePick 의 ray 칸) */
export type PhoneGoalRay = { hits: { x: number; y: number; z: number; up: number; distance: number; key: unknown }[]; floorAt: (x: number, y: number) => number; top: boolean; front: { distance: number; up: number } | null; dirZ: number };
type Props = { v: MapVersion; wps: ScenarioWaypoint[]; step: number; blocked?: boolean; pose?: Location | null; sight: Sight; fail: () => void;
  /** 목표점(W119): 이 로봇의 목표 · 경로를 그리고, 길게 누름을 pick 으로 */ goalRobot?: string; pick?: (ray: PhoneGoalRay | null) => void };
export function MissionSite3D({ v, wps, step, blocked, pose, sight, fail, goalRobot, pick }: Props) {
  const goal = shownGoal(useGoal(goalRobot ?? '')), goalNow = useRef(goal), pickR = useRef(pick), gRt = useRef<SVGPathElement>(null), gMarks = useRef<(SVGGElement | null)[]>([]);
  goalNow.current = goal && goal.frame === 'map' && goal.map_version_id === v.id ? goal : null; pickR.current = pick;
  useGoalClock(goal);
  const host = useRef<HTMLDivElement>(null), rt = useRef<SVGPathElement>(null), rtDone = useRef<SVGPathElement>(null);
  const bot = useRef<HTMLDivElement>(null), lbl = useRef<HTMLSpanElement>(null), cone = useRef<HTMLDivElement>(null), dots = useRef<(SVGCircleElement | null)[]>([]);
  const now = useRef({ wps, step, pose, sight, v }); now.current = { wps, step, pose, sight, v };
  const goSight = useRef<((s: Sight) => void) | null>(null);
  useEffect(() => { goSight.current?.(sight); }, [sight]);
  useEffect(() => {
    let live = true, raf = 0, stop = () => {};
    loadSite().then((site) => {
      if (!live) return;
      const el = host.current; if (!site || !el) { fail(); return; }
      let gl: THREE.WebGLRenderer;
      try { gl = new THREE.WebGLRenderer({ antialias: true }); } catch { fail(); return; }
      const canvas = gl.domElement; el.prepend(canvas);
      gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); gl.outputColorSpace = THREE.SRGBColorSpace; gl.toneMapping = THREE.ACESFilmicToneMapping;
      const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(FOV, 1, 1, 8000);
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardMaterial({ roughness: 1 }));
      ground.rotation.x = -Math.PI / 2; ground.position.set(450, -0.05, 280);
      const hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight(0xffffff, 1);
      sun.position.set(-300, 500, 400); scene.fog = new THREE.Fog(0, 1500, 4000);
      scene.add(site, ground, hemi, sun);
      let lit: boolean | null = null;
      const tone = () => { const l = lightNow(); if (l === lit) return; lit = l; const k = TEX_LOOK[l ? 'light' : 'dark']; toneSite(site, l);
        scene.background = new THREE.Color(k.bg); (scene.fog as THREE.Fog).color.setHex(k.bg); (ground.material as THREE.MeshStandardMaterial).color.setHex(k.bg);
        hemi.color.setHex(k.hemi[0]); hemi.groundColor.setHex(k.hemi[1]); hemi.intensity = k.hemi[2]; sun.intensity = k.sun; gl.toneMappingExposure = k.exp; };
      const ctl = new OrbitControls(cam, canvas);
      ctl.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }; ctl.screenSpacePanning = false;
      ctl.minDistance = 20; ctl.maxDistance = 1500; ctl.maxPolarAngle = 1.45; ctl.enableDamping = true; ctl.dampingFactor = 0.1;
      const aim = (s: SiteShot) => { const t = s.tgt; cam.position.set(t.x + Math.sin(s.az) * Math.cos(s.el) * s.d, Math.sin(s.el) * s.d, t.z + Math.cos(s.az) * Math.cos(s.el) * s.d); ctl.target.copy(t); cam.lookAt(t); };
      let at: Held | null = null, trip: ReturnType<typeof flight> | null = null;
      const me = () => { const n = now.current, p = n.pose && n.pose.map_version_id === n.v.id ? sitePose(n.pose) : null; return p; };
      const ptsOf = (l: ScenarioWaypoint[]) => l.filter((w) => w.map_version_id === now.current.v.id).map(wpAt);
      const far = (c: { x: number; z: number }) => Math.max(0, ...ptsOf(now.current.wps.slice(now.current.step)).map((p) => Math.hypot(p.x - c.x, p.z - c.z)));
      const centre = () => at ?? me() ?? ptsOf(now.current.wps)[0] ?? { x: 450, z: 280 };
      const asp = () => (el.clientWidth && el.clientHeight ? el.clientWidth / el.clientHeight : 2);
      const shot = (s: Sight) => { const c = centre(), cur = shotOf(cam.position, ctl.target); return sightShot(s, c, s === 'top' ? 0 : cur.az, far(c), asp()); };
      goSight.current = (s) => { trip = flight(shotOf(cam.position, ctl.target), shot(s)); ctl.enabled = false; };
      const grab = () => { if (!trip) return; trip.stop(); trip = null; ctl.enabled = true; };
      canvas.addEventListener('pointerdown', grab, true); canvas.addEventListener('wheel', grab, { capture: true, passive: true });
      // 목표점 길게 누름(W119): 그린 시점 그대로 광선 · 현장 면(지도 좌표: x · y = -z · 높이 = y). 평면(바로 위) 시점은 위에서 보기(실내 허용)
      const caster = new THREE.Raycaster();
      const unpick = bindGoalPress(canvas, (x, y, cw, ch) => {
        if (!cw || !ch) return pickR.current?.(null);
        caster.setFromCamera(new THREE.Vector2((x / cw) * 2 - 1, 1 - (y / ch) * 2), cam); caster.far = 8000;
        const hits = caster.intersectObject(site, true).filter((h) => h.face && !((h.object as THREE.Mesh).material as THREE.Material | undefined)?.transparent)
          .map((h) => ({ x: h.point.x, y: -h.point.z, z: h.point.y, up: h.face!.normal.clone().transformDirection(h.object.matrixWorld).y, distance: h.distance, key: h.object as unknown }));
        pickR.current?.({ hits, floorAt: (fx, fy) => siteFloorAt(site, fx, fy), top: now.current.sight === 'top', front: hits[0] ? { distance: hits[0].distance, up: hits[0].up } : null, dirZ: caster.ray.direction.y });
      });
      const p0 = centre(); aim(sightShot(now.current.sight, p0, 0, far(p0), asp()));
      const v3 = new THREE.Vector3(), clock = new THREE.Clock();
      let w = 0, h = 0;
      const scr = (x: number, z: number, y = 0.4) => { v3.set(x, y, z).project(cam); return v3.z < 1 ? [((v3.x + 1) / 2) * w, ((1 - v3.y) / 2) * h] as const : null; };
      // 선은 점마다 투영해 잇지 않음: 카메라 뒤 점을 빼고 이으면 줌 · 돌리기 때 대각선으로 튐(팀장 12/05 19:46) → 클립 공간에서 자른 토막(screenline · 임무 3D 칸과 같은 곳)
      const line = (ps: { x: number; z: number }[]) => runsD(screenRuns(cam, ps.map((p) => new THREE.Vector3(p.x, 0.4, p.z)), w, h));
      const frame = () => {
        const dt = Math.min(0.05, clock.getDelta());
        const cw = el.clientWidth, ch = el.clientHeight;
        if (cw && ch && (cw !== w || ch !== h)) { w = cw; h = ch; gl.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); }
        tone();
        ctl.touches.ONE = now.current.sight === 'top' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;   // 시점이 바뀌면 한 손가락 몫도 바뀜
        const p = me();
        if (p) { const was = at; at = follow(at, p, dt); if (was && !trip) { const dx = at.x - was.x, dz = at.z - was.z; cam.position.x += dx; cam.position.z += dz; ctl.target.x += dx; ctl.target.z += dz; } }
        if (trip) { const s = trip.step(dt); if (s) aim(s); if (trip.done) { trip = null; ctl.enabled = true; } } else ctl.update();
        gl.render(scene, cam);
        // 겹: 경로(지난 길 흐리게) · 로봇 표지 · 다음 지점 이름표(시안 u1_1 .lbl.nx)
        const n = now.current, all = n.wps.map((x, i) => [x, i] as const).filter(([x]) => x.map_version_id === n.v.id), pt = wpAt;
        const past = all.filter(([, i]) => i < n.step).map(([x]) => pt(x)), left = all.filter(([, i]) => i >= n.step).map(([x]) => pt(x));
        rtDone.current?.setAttribute('d', line(at ? [...past, at] : past));
        rt.current?.setAttribute('d', line(at ? [at, ...left] : left));
        const bs = at && scr(at.x, at.z, 0);
        if (bot.current) { bot.current.style.display = bs ? '' : 'none'; if (bs) bot.current.style.transform = `translate(${bs[0].toFixed(1)}px,${bs[1].toFixed(1)}px) translate(-50%,-50%)`; }
        if (at && cone.current) { const a = scr(at.x + Math.sin(at.rot) * 5, at.z + Math.cos(at.rot) * 5, 0); if (bs && a) cone.current.style.transform = `translate(-50%,-100%) rotate(${(Math.atan2(a[0] - bs[0], bs[1] - a[1]) * 180 / Math.PI).toFixed(1)}deg)`; }
        all.forEach(([x, i]) => { const c = dots.current[i], q = c && scr(pt(x).x, pt(x).z); if (!c) return; c.style.display = q ? '' : 'none'; if (q) { c.setAttribute('cx', q[0].toFixed(1)); c.setAttribute('cy', q[1].toFixed(1)); } });
        // 목표점(W119): 받은 경로 · 고리(지도 칸과 같은 꼴 · 화면 px)
        const g = goalNow.current, gp = g?.path && g.state !== 'arrived' ? g.path.map(([x, y]) => ({ x, z: -y })) : [];
        const gq = trimFrom(gp.map((q) => [q.x, q.z] as const), at ? [at.x, at.z] : null).map(([x, z]) => ({ x, z }));   // 경로 = 로봇 자리에서 시작(mai 01:13)
        gRt.current?.setAttribute('d', gq.length > 1 ? line(gq) : '');
        gMarks.current.forEach((el, i) => { const m = g?.marks[i], q = m && scr(m.x, -m.y, 0); if (!el) return; el.style.display = q ? '' : 'none';
          if (q) el.setAttribute('transform', `translate(${q[0].toFixed(1)},${q[1].toFixed(1)}) scale(${m!.state === 'pending' ? 0.62 : 1})`); });
        const nx = all.find(([, i]) => i === n.step), ls = nx && scr(pt(nx[0]).x, pt(nx[0]).z);
        if (lbl.current) { lbl.current.style.display = ls ? '' : 'none'; if (ls) lbl.current.style.transform = `translate(${ls[0].toFixed(1)}px,${(ls[1] - 9).toFixed(1)}px) translate(-50%,-100%)`;
          // 위 띠 줄(.u1-says · 반투명) 뒤로 이름표가 비치면 숨김(장부 P9 · 「시나리오 … STOP」 뒤 「5 다음」 겹침)
          if (ls) lbl.current.style.visibility = underSays(lbl.current) ? 'hidden' : ''; }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
      el.dataset.ready = '';
      stop = () => { cancelAnimationFrame(raf); unpick(); canvas.removeEventListener('pointerdown', grab, true); canvas.removeEventListener('wheel', grab, true); ctl.dispose();
        site.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) (m.material as THREE.Material).dispose(); });
        ground.geometry.dispose(); (ground.material as THREE.Material).dispose(); gl.dispose(); gl.forceContextLoss(); canvas.remove(); goSight.current = null; };
    });
    return () => { live = false; stop(); };
  }, [v.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const nx = wps[step];
  return <div ref={host} className="u1-m3" data-site3d-phone={sight} role="application" aria-label={sight === 'top' ? '현장 평면 · 한 손가락 옮기기 · 벌려 확대' : '현장 3D · 한 손가락 돌리기 · 두 손가락 옮기기 · 벌려 확대'}>
    <svg className="rt" aria-hidden="true"><path ref={rtDone} className="done" /><path ref={rt} />
      {wps.map((x, i) => x.map_version_id === v.id && <circle key={i} ref={(c) => { dots.current[i] = c; }} className={i < step ? 'done' : undefined} r={i < step ? 5 : 5.5} style={{ display: 'none' }} />)}
</svg>
    <svg aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' }} data-u1-goal-layer>
      <path ref={gRt} fill="none" stroke="#00c389" strokeWidth="4" strokeDasharray="2 12" strokeLinecap="round" data-u1-goal-path />
      {goal && drawMarks(goal).map((m, i) => <g key={i} ref={(el) => { gMarks.current[i] = el; }} style={{ display: 'none' }} opacity={m.state === 'passed' ? 0.4 : 1} data-u1-goal={m.state}>
        <circle r="21" fill="none" stroke="#4c9bff" strokeWidth="2" /><circle r="15" fill="rgba(0,195,137,.16)" stroke="#00c389" strokeWidth="5" />
        {m.state === 'arrived' ? <path d="M-6 0l4 4 8-8" fill="none" stroke="#00c389" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /> : <circle r="4" fill="#00c389" />}</g>)}
    </svg>
    {nx && nx.map_version_id === v.id && <span ref={lbl} className="g lbl nx" data-wp-now data-wp-blocked={blocked ? '' : undefined} style={{ display: 'none' }}><b>{step + 1}</b>{nx.name ?? ''}{!blocked && <em className="up">다음</em>}</span>}
    <div ref={bot} className="robot" style={{ display: 'none' }}><div className="halo" /><div ref={cone} className="cone" /><div className="core" /></div>
    {sight === '3d' && <div className="g toast" data-two-finger><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></svg>한 손가락으로 돌리기</div>}
  </div>;
}

// @vitest-environment node
// D5 매치무브: 지도 자세로 로봇을 세계에서 옮기고 돌림 · 카메라는 뒤 2 · 높이 0.55 · 보는 높이 0.35 · 바닥 점은 세계에 붙음
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CHASE, GRID_STEP, POSE_STALE_MS, STAGE_ANG, UNIT, camAngStep, chase, gridLock, gridPoint, mapPose, poseClock, stageCam } from '../screens/u4/go2view';
import viewSrc from '../screens/u4/go2view.ts?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';

const fwd = (rot: number) => new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot);
describe('로봇 탭 무대 기본 시점 = 앞(팀장 14:33)', () => {
  const P = { x: 3, y: 1, yaw: 0.7 };
  it('기본(앞) 카메라는 로봇 몸 앞 축 쪽 · 따라가기(고를 때)는 뒤 · 높이 · 거리 · 보는 곳은 같음', () => {
    const f = stageCam(P, STAGE_ANG.front), b = stageCam(P, STAGE_ANG.follow), c = chase(P), ax = fwd(f.rot);
    expect(f.cam.clone().sub(f.at).dot(ax)).toBeCloseTo(CHASE.back);    // 몸 앞으로 2
    expect(b.cam.clone().sub(b.at).dot(ax)).toBeCloseTo(-CHASE.back);   // 뒤 2
    expect(b.cam.distanceTo(c.cam)).toBeCloseTo(0);                     // 따라가기 = 옛 chase 그대로
    expect(f.cam.y).toBe(CHASE.height); expect(f.look.equals(c.look)).toBe(true);
  });
  it('앞 ↔ 따라가기 옮김은 한 틀에 건너뛰지 않고 로봇 둘레를 돌며 다가감(컷 없음 · 짧은 쪽)', () => {
    let a = STAGE_ANG.front; const seen: number[] = [];
    for (let i = 0; i < 30; i++) { a = camAngStep(a, STAGE_ANG.follow, 1 / 60); seen.push(a); }
    const gap = (x: number) => Math.abs(Math.atan2(Math.sin(x - STAGE_ANG.follow), Math.cos(x - STAGE_ANG.follow)));
    expect(Math.abs(seen[0] - STAGE_ANG.front)).toBeGreaterThan(0); expect(Math.abs(seen[0] - STAGE_ANG.front)).toBeLessThan(0.25);      // 첫 틀은 조금만(60 fps 한 틀 약 12°)
    expect(gap(seen[29])).toBeLessThan(gap(seen[0]) / 2);   // 반 초 뒤 절반 넘게 다가감
    for (let i = 1; i < 30; i++) expect(Math.abs(seen[i] - seen[i - 1])).toBeLessThan(0.25);   // 틀마다 작게
    for (let i = 0; i < 400; i++) a = camAngStep(a, STAGE_ANG.follow, 1 / 60);
    expect(Math.abs(Math.sin(a - STAGE_ANG.follow))).toBeLessThan(1e-3); expect(Math.cos(a - STAGE_ANG.follow)).toBeGreaterThan(0.999);
  });
  it('무대 기본 시점 = 앞(팀장 11/30 17:24 · W95 · 옛 lead 13:40 뒤 2 m) · 로봇 탭이 고르개를 넘김', () => {
    expect(viewSrc).toMatch(/view: 'front'/);
    expect(u4src).toMatch(/useState<StageView>\('front'\)/);
    expect(viewSrc).toMatch(/stageCam\(/);
    expect(viewSrc).toMatch(/camAng = seen \? camAngStep\(camAng, STAGE_ANG\[api\.view\], dt\)/);   // 옮김은 틀마다(처음 자세만 바로)
    expect(u4src).toMatch(/g\.current\.view = view/);
  });
});

describe('매치무브(D5)', () => {
  it('mapPose: x · y · yaw 다 있어야 자세, 아니면 바닥 흐름', () => {
    expect(mapPose({ x: 1, y: 2, yaw: 0.5 })).toEqual({ x: 1, y: 2, yaw: 0.5 });
    expect(mapPose({ x: 1, y: 2, yaw: null })).toBeNull();
    expect(mapPose(null)).toBeNull();
  });
  it('chase: 지도 +x(yaw 0) 를 보면 모형 앞(+z)이 세계 +x · 카메라는 그 반대쪽 2 뒤, 높이 0.55, 보는 곳 높이 0.35', () => {
    const c = chase({ x: 3, y: 1, yaw: 0 });
    expect(c.at.x).toBeCloseTo(3 * UNIT); expect(c.at.z).toBeCloseTo(-1 * UNIT);
    const f = fwd(c.rot); expect(f.x).toBeCloseTo(1); expect(f.z).toBeCloseTo(0);
    expect(c.cam.x).toBeCloseTo(c.at.x - CHASE.back); expect(c.cam.z).toBeCloseTo(c.at.z); expect(c.cam.y).toBe(0.55);
    expect(c.look.y).toBe(0.35); expect(CHASE.fov).toBe(30);
    const n = chase({ x: 0, y: 0, yaw: Math.PI / 2 }), g = fwd(n.rot);   // 북(+y 지도) = 세계 -z
    expect(g.z).toBeCloseTo(-1); expect(n.cam.z).toBeCloseTo(CHASE.back);
  });
  it('gridLock: 로봇이 어디로 가도 바닥 점의 세계 자리는 같은 격자(발과 바닥이 같은 좌표)', () => {
    const p0 = 3 * GRID_STEP;
    const onLattice = (w: number) => Math.abs(w / GRID_STEP - Math.round(w / GRID_STEP)) < 1e-6;
    for (const x of [0, 0.37, 5.11, -12.4]) {
      const gl = gridLock(new THREE.Vector3(x, 0, 0)), w = gridPoint(p0, gl.off[0], gl.x);
      expect(onLattice(w)).toBe(true);
      expect(Math.abs(w - x)).toBeLessThanOrEqual(44 * GRID_STEP / 2 + 1e-9);   // 점 무리는 로봇 둘레
    }
  });
  it('자세가 있으면 바닥 흐름을 쓰지 않고 끌어 돌리기를 쉼 · 로봇 탭은 서버 location 을 넘김', () => {
    expect(viewSrc).toMatch(/const P = R \? R\.pose : pt \? \{ x: pt\[0\], y: pt\[1\], yaw: pt\[2\] \} : null;[\s\S]{0,400}\n\s+if \(P\) \{/);   // W71: 실기는 거른 한 자세(realPose) · 시뮬 · 데모는 잇기(tween · 12/02)
    expect(viewSrc).toMatch(/\} else \{[\s\S]{0,1400}if \(d\) \{ gpos = flow\(gpos, d, dt\)/);   // W61: 그 사이에 오돔 바닥(odomStep)이 먼저
    expect(viewSrc).toMatch(/orbitCam\(stageCam\(/);   // W71: 자세가 있어도 끌어 돌린 만큼을 stageCam 위에(옛: 끌어 돌리기 끔 · ctl?.update)
    expect(u4src).toMatch(/at=\{mapPose\(online && !stale \? onMap\(s\?\.location\) : null\)\}/);   // W61: floor_id 없는 위치는 지도 자세 아님 · W68: 지금 승인 판이 아닌 판 위치도
  });
  // reviewer 낮음(11-29): 자세가 묵으면(updated_at 이 2 s 동안 안 바뀜 · 가정 값) 마지막 자리에 두고 걸음을 멈춤
  it('poseClock: updated_at 이 바뀐 화면 시각부터 잼 · 같은 값이면 나이가 늚 · 없으면 0', () => {
    const c = poseClock();
    expect(c('2026-11-29T06:00:00Z', 1000)).toBe(0);
    expect(c('2026-11-29T06:00:00Z', 1000 + POSE_STALE_MS + 1)).toBe(POSE_STALE_MS + 1);
    expect(c('2026-11-29T06:00:01Z', 5000)).toBe(0);   // 새 값 = 다시 0
    expect(c(null, 9000)).toBe(0);
    expect(POSE_STALE_MS).toBe(2000);
  });
  it('자세가 묵으면 걸음 꼴을 쓰지 않음(서기) · 로봇 탭은 updated_at 을 넘김', () => {
    expect(viewSrc).toMatch(/const frozen = !!api\.pose && poseAge\(api\.poseAt, performance\.now\(\)\) > POSE_STALE_MS;/);   // 실제 시계(Codex 재검토): 틀 시계 t 는 한 틀 50 ms 까지만 늘어 느린 화면에서 덜 셈
    expect(viewSrc).toMatch(/legMode\(q, api\.down, api\.walk && !frozen\) === 'walk'/);
    expect(u4src).toMatch(/g\.current\.poseAt = atAt \?\? null;/);
    expect(u4src).toMatch(/atAt=\{online \? s\?\.location\?\.updated_at \?\? null : null\}/);
  });
});

// @vitest-environment node
// D5 매치무브: 지도 자세로 로봇을 세계에서 옮기고 돌림 · 카메라는 뒤 2 · 높이 0.55 · 보는 높이 0.35 · 바닥 점은 세계에 붙음
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CHASE, GRID_STEP, POSE_STALE_MS, UNIT, chase, gridLock, gridPoint, mapPose, poseClock } from '../screens/u4/go2view';
import viewSrc from '../screens/u4/go2view.ts?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';

const fwd = (rot: number) => new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), rot);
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
    expect(viewSrc).toMatch(/const P = api\.pose;\n\s+if \(P\) \{/);
    expect(viewSrc).toMatch(/\} else \{[\s\S]{0,600}if \(d\) \{ gpos = flow\(gpos, d, dt\)/);
    expect(viewSrc).toMatch(/if \(!seen\) ctl\?\.update\(\);/);
    expect(u4src).toMatch(/at=\{mapPose\(online \? s\?\.location : null\)\}/);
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
    expect(viewSrc).not.toMatch(/poseAge\(api\.poseAt, t/);
    expect(viewSrc).toMatch(/legMode\(q, api\.down, api\.walk && !frozen\) === 'walk'/);
    expect(u4src).toMatch(/g\.current\.poseAt = atAt \?\? null;/);
    expect(u4src).toMatch(/atAt=\{online \? s\?\.location\?\.updated_at \?\? null : null\}/);
  });
});

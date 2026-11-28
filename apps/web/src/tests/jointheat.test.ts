import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { HEAT_HEX, heatCss, heatPaint, jointHeat } from '../screens/u4/jointheat';
import { spot, under } from '../screens/u4/go2view';
import u4src from '../screens/u4/robotu4.tsx?raw';
import viewSrc from '../screens/u4/go2view.ts?raw';

describe('관절 열 색 · 따라가는 라벨(D4)', () => {
  it('단계: 50 주의 노랑 · 60 경고 주황 · 70 위험 빨강 · 50 아래와 값 없음은 칠하지 않음', () => {
    const t = Array<number | null>(12).fill(40); t[0] = 49.9; t[1] = 50; t[2] = 61; t[5] = 70; t[7] = null;
    expect(jointHeat(t)).toEqual({ FR_thigh: 'warn', FR_calf: 'bad', FL_calf: 'crit' });
    expect(jointHeat(null)).toEqual({});
    expect([heatCss('warn'), heatCss('crit')]).toEqual(['#f2b705', '#ff4d4f']);
    const o = new THREE.Color(HEAT_HEX.bad);   // 주황 = 노랑 · 빨강 가운데(붉은 기가 노랑보다 많고 빨강보다 적음)
    expect(o.r).toBeGreaterThan(0.9); expect(o.g).toBeLessThan(new THREE.Color(HEAT_HEX.warn).g); expect(o.g).toBeGreaterThan(new THREE.Color(HEAT_HEX.crit).g);
  });
  it('spot: 관절 세계 좌표를 캔버스 px 로 · 카메라가 보는 가운데는 칸 가운데', () => {
    const cam = new THREE.PerspectiveCamera(30, 2, 0.05, 50); cam.position.set(0, 0, 2); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    const a = spot(new THREE.Vector3(0, 0, 0), cam, 800, 400);
    expect(a.front).toBe(true); expect(a.x).toBeCloseTo(400); expect(a.y).toBeCloseTo(200);
    const b = spot(new THREE.Vector3(0.2, 0.1, 0), cam, 800, 400);
    expect(b.x).toBeGreaterThan(400); expect(b.y).toBeLessThan(200);
    expect(spot(new THREE.Vector3(0, 0, 3), cam, 800, 400).front).toBe(false);   // 카메라 뒤
  });
  it('under: 자기 마디 아래 물체면 가려진 것이 아님', () => {
    const leg = new THREE.Object3D(), calf = new THREE.Mesh(), body = new THREE.Mesh(); leg.add(calf);
    expect(under(calf, leg)).toBe(true); expect(under(body, leg)).toBe(false);
  });
  it('시뮬 · 데모 · 실기 같은 함수: 로봇 탭은 jointHeat 하나, go2view 는 시뮬(cyber)도 칠함 · 라벨은 매 틀 track', () => {
    expect(u4src).toMatch(/const hot: Record<string, string> = heatPaint\(jointHeat\(temps\?\.joints\)\);/);
    expect(heatPaint({ FR_calf: 'crit' })).toEqual({ FR_calf: String(0xff4d4f) });
    expect(viewSrc).not.toMatch(/if \(!root \|\| opt\.cyber\) return;/);
    expect(viewSrc).toMatch(/if \(api\.tags\.size && root\) track\(\);/);
  });
});

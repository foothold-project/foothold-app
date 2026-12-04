import * as THREE from 'three';
import { HOT, heatName } from '../proto/tileview';
import u5src from '../proto/u5.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';
import { describe, expect, it } from 'vitest';
import { HEAT_HEX, heatCss, heatPaint, jointHeat } from '../screens/u4/jointheat';
import { spot, under } from '../screens/u4/go2view';
import u4src from '../screens/u4/robotu4.tsx?raw';
import viewSrc from '../screens/u4/go2view.ts?raw';

describe('관절 열 색 · 따라가는 라벨(D4)', () => {
  // 팀장 11/30 12:54: 60 주의 노랑 · 70 위험 빨강(옛: 50 주의 · 60 경고 · 70 위험 · 기대 { FR_thigh: 'warn', FR_calf: 'bad', FL_calf: 'crit' })
  it('단계: 60 주의 노랑 · 70 위험 빨강 · 60 아래와 값 없음은 칠하지 않음', () => {
    const t = Array<number | null>(12).fill(40); t[0] = 59.9; t[1] = 50; t[2] = 61; t[5] = 70; t[7] = null;
    expect(jointHeat(t)).toEqual({ FR_calf: 'warn', FL_calf: 'crit' });
    expect(jointHeat(null)).toEqual({});
    expect([heatCss('warn'), heatCss('crit')]).toEqual(['#f2b705', '#ff4d4f']);
  });
  it('재검 u4_2: 경고(60 °C)도 관제 타일과 같은 빨강 · 색은 tileview HOT 하나에서', () => {
    expect(heatCss('bad')).toBe('#ff4d4f');
    expect(HEAT_HEX).toEqual({ warn: HOT.warn, bad: HOT.hot, crit: HOT.hot });
    expect([heatName('warn'), heatName('bad'), heatName('crit')]).toEqual(['warn', 'hot', 'hot']);
    expect(heatPaint({ RL_hip: 'bad' })).toEqual({ RL_hip: String(0xff4d4f) });
    expect(u5src).toMatch(/heatName\(lv\)/);   // 관제 타일도 같은 함수
    expect(viewSrc).not.toMatch(/const HOT: Record/);   // go2view 에 색 사본 없음
  });
  it('재검 u4_2: 관절 라벨은 몸 뒤여도 흐리게 하지 않음(선만 점선)', () => {
    expect(u4css).not.toMatch(/\.jpin\[data-behind\] \.tag\{[^}]*opacity/);
    expect(u4css).toMatch(/\.jpin\[data-behind\] \.jline\{stroke-dasharray/);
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

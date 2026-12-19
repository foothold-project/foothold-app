// 지도 탭 3D 첫 시점 = 관제 지도 보기 「전체 보기」 와 같은 정북 위 · 같은 높이각(팀장 12/03 22:30 256)
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { northShot } from '../screens/map3d';
import { FULL_EL } from '../proto/u5map';

describe('지도 탭 3D 첫 시점(northShot)', () => {
  it('카메라는 모형 남쪽 · 같은 동서 자리 · 높이각 FULL_EL · 바라볼 점은 바닥 높이', () => {
    const box = new THREE.Box3(new THREE.Vector3(-100, -50, 2), new THREE.Vector3(500, 300, 40));
    const { position: p, target: t } = northShot(box, 2, 16 / 9);
    expect(p.x).toBeCloseTo(t.x, 6);
    expect(t.x).toBeCloseTo(200, 6);   // 동서 가운데
    expect(p.y).toBeLessThan(t.y);     // 남쪽에서 북쪽을 봄 = 화면 위가 북
    expect(t.z).toBe(2);
    const o = p.clone().sub(t), el = Math.atan2(o.z, Math.hypot(o.x, o.y)) * 180 / Math.PI;
    expect(el).toBeCloseTo(FULL_EL, 4);
  });
  it('넓은 칸일수록 더 가까이(칸 꽉)', () => {
    const box = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(900, 570, 30));
    const d = (a: number) => { const s = northShot(box, 0, a); return s.position.distanceTo(s.target); };
    expect(d(2.2)).toBeLessThan(d(1.2));
  });
  it('작은 스캔 판(11 m 미로)은 칸을 채운다: 거리 50 m 하한 · 25 m 건물 높이 가정을 쓰지 않음 (팀장 12/05)', () => {
    const box = new THREE.Box3(new THREE.Vector3(-7, -4, -1), new THREE.Vector3(4.4, 7, 1.9));
    const s = northShot(box, -1, 16 / 9), cam = new THREE.PerspectiveCamera(32, 16 / 9, 0.1, 1e4);
    cam.up.set(0, 0, 1); cam.position.copy(s.position); cam.lookAt(s.target); cam.updateMatrixWorld();
    const ys = [box.min, box.max].flatMap((a) => [box.min, box.max].map((b) => new THREE.Vector3(a.x, b.y, -1).project(cam).y));
    expect(s.position.distanceTo(s.target)).toBeLessThan(40);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.8);   // 바닥 둘레가 화면 높이의 40 % 넘게
  });
});

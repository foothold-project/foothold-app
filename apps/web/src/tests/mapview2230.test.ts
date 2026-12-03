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
});

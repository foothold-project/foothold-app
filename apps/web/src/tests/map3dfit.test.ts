// 팀장 02:55 지도 탭 「3D 보기 · 미리 보기」 가 칸 위쪽 반에만 그려지던 것: 미리 보기 칸(data-u7-preview)이 flex 가 아니라
// Map3D(.vx flex:1 · .vx-3d flex:1) 가 높이를 받지 못하고, canvas 가 제 비율(2:1)로 너비의 반 높이(902 × 451)만 차지했다.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { clayCam, claySpan } from '../clay3d';
import { framePreview } from '../maplook';
import pickSrc from '../screens/u7/pick.tsx?raw';
import vxCss from '../screens/voxel3d.css?raw';
import { farFor } from '../screens/map3d';

describe('지도 탭 3D 미리 보기 칸을 가득 채움', () => {
  it('미리 보기 칸 = 세로 flex · Map3D 는 flex:1 로 칸 높이를 받음', () => {
    expect(pickSrc).toContain("<div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }} data-u7-preview>");
    expect(vxCss).toMatch(/\.vx\{flex:1;min-height:0/); expect(vxCss).toMatch(/\.vx-3d\{flex:1;min-height:0/);
    expect(vxCss).toMatch(/\.vx-3d>canvas\{display:block;width:100%;height:100%/);
  });
  it('먼 평면은 카메라 거리 + 모형 대각선보다 멀리(큰 공장 1 층 914 × 571 m · 카메라 약 626 m 에서 먼 쪽이 잘리지 않게) · 작은 판은 500', () => {
    const diag = Math.hypot(914, 571);
    expect(farFor(626, diag)).toBeGreaterThan(626 + diag); expect(farFor(10, 20)).toBe(500);
  });
  it('큰 공장 1층은 기존 원근 구도이고 다른 층은 같은 투영 폭을 채운다', () => {
    const factory = new THREE.Box3(new THREE.Vector3(-50, -300, 0), new THREE.Vector3(950, -300 + 4000 / 7, 70));
    const shot = framePreview(factory, 0), old = clayCam(shot.target, claySpan(factory.getSize(new THREE.Vector3())));
    expect(shot.position.distanceTo(new THREE.Vector3(old.x, old.y, old.z))).toBeLessThan(1e-5);
    const width = (box: THREE.Box3, z: number) => {
      const { target, position } = framePreview(box, z);
      const camera = new THREE.PerspectiveCamera(40, 0.89, 0.1, 5000);
      camera.up.set(0, 0, 1); camera.position.copy(position); camera.lookAt(target); camera.updateMatrixWorld();
      const xs = [box.min.x, box.max.x].flatMap((x) => [box.min.y, box.max.y].flatMap((y) =>
        [box.min.z, box.max.z].map((h) => new THREE.Vector3(x, y, h).project(camera).x)));
      return (Math.max(...xs) - Math.min(...xs)) / 2;
    };
    const plant = new THREE.Box3(new THREE.Vector3(10, 20, 30), new THREE.Vector3(255, 138, 52));
    expect(width(plant, 31)).toBeCloseTo(width(factory, 0), 6);
    expect(width(factory, 0)).toBeGreaterThan(1);
  });
});

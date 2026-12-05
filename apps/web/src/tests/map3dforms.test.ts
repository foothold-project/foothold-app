import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { slamForms } from '../screens/map3d';

describe('slamForms (서버 다듬기 판 glb = 점 + 메시 · 12/05)', () => {
  it('finds the points and the mesh only when both are there', () => {
    const root = new THREE.Group();
    const pts = new THREE.Points(); pts.name = 'slam_points'; root.add(pts);
    expect(slamForms(root)).toBeNull();
    const mesh = new THREE.Mesh(); mesh.name = 'slam_mesh'; root.add(mesh);
    const f = slamForms(root)!;
    expect(f.points).toBe(pts);
    expect(f.mesh).toBe(mesh);
  });
});

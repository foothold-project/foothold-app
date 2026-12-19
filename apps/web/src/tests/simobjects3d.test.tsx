// 23 시뮬 물체: 지도 편집 2D 점선 상자 · 보기 2D(Shapes) · 3D(simBoxes, z 위 지도 · y 위 현장)가 같은 꼴 · 같은 자리
import { renderToStaticMarkup } from 'react-dom/server';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { simBoxes } from '../clay3d';
import { Shapes, boxCorners } from '../screens/mapbase';
import { withObjects } from '../screens/zoneroute';

const O = { id: 'o1', name: '새 펌프', x: 10, y: 4, yaw: Math.PI / 6, sx: 14, sy: 9, h: 1.6 };
const near = (a: THREE.Vector3, b: [number, number, number]) => expect(a.toArray().map((x) => +x.toFixed(4))).toEqual(b.map((x) => +x.toFixed(4)));

describe('시뮬 물체 3D · 2D', () => {
  it('z 위 지도: 상자 가운데 = (x, y, 바닥 + h/2) · 돌림 = yaw · 네 바닥 모서리 = 2D 모서리', () => {
    const g = simBoxes([O], 2, '#38C6D9');
    expect(g.children).toHaveLength(1);
    const box = g.children[0]; g.updateMatrixWorld(true);
    near(box.getWorldPosition(new THREE.Vector3()), [10, 4, 2.8]);
    expect(box.rotation.z).toBeCloseTo(O.yaw);
    const fill = box.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    fill.geometry.computeBoundingBox();
    const bb = fill.geometry.boundingBox!;
    const bottom = [[bb.max.x, bb.max.y], [bb.min.x, bb.max.y], [bb.min.x, bb.min.y], [bb.max.x, bb.min.y]]
      .map(([x, y]) => fill.localToWorld(new THREE.Vector3(x, y, bb.min.z)));
    boxCorners(O).forEach(([x, y], i) => near(bottom[i], [x, y, 2]));
    // 비치는 면(바닥 재기 · 찍기 광선이 불투명만 봄) + 점선 모서리
    expect((fill.material as THREE.Material).transparent).toBe(true);
    expect(box.children.some((c) => ((c as THREE.LineSegments).material as THREE.Material).type === 'LineDashedMaterial')).toBe(true);
  });

  it('y 위 현장(관제 · 타일 · 데모 현장): 지도 (x, y) → three (x, 바닥, -y) = sitePose 와 같은 자리', () => {
    const g = simBoxes([O], 0, '#38C6D9', 'y'); g.updateMatrixWorld(true);
    near(g.children[0].getWorldPosition(new THREE.Vector3()), [10, 0.8, -4]);
  });

  it('물체 없음 = 빈 무리', () => {
    expect(simBoxes(undefined, 0, '#fff').children).toHaveLength(0);
    expect(simBoxes(null, 0, '#fff').children).toHaveLength(0);
  });

  it('보기 2D(Shapes) = 편집기와 같은 점선 상자 · 같은 모서리', () => {
    const v = { origin: [0, 0, 0] as number[], resolution: 0.5, width: 100, height: 100 };
    const html = renderToStaticMarkup(<svg><Shapes v={v as never} f={{ zones: [], waypoints: [], connectors: [], edits: [], objects: [O] }} /></svg>);
    const m = /<polygon[^>]*data-object="새 펌프"[^>]*>/.exec(html);
    expect(m).not.toBeNull();
    expect(m![0]).toContain('stroke-dasharray:6 4');
    const pts = /points="([^"]+)"/.exec(m![0])![1].split(' ').map((p) => p.split(',').map(Number));
    const want = boxCorners(O).map(([x, y]) => [x / 0.5, 100 - y / 0.5]);
    pts.forEach((p, i) => { expect(p[0]).toBeCloseTo(want[i][0], 3); expect(p[1]).toBeCloseTo(want[i][1], 3); });
    // 물체 없는 판은 그대로(승인 화면 기준선)
    expect(renderToStaticMarkup(<svg><Shapes v={v as never} f={{ zones: [], waypoints: [], connectors: [], edits: [] }} /></svg>)).not.toContain('data-object');
  });

  it('우클릭 막힌 칸: 물체 상자 안 칸 = 1 · 밖은 그림 그대로 · 그림 못 읽으면 물체 칸만', () => {
    const wall = new Uint8Array(10 * 10); wall[0] = 1;
    const box: [number, number][] = [[2, 2], [5, 2], [5, 4], [2, 4]];
    const out = withObjects(wall, 10, 10, [box])!;
    expect(out[3 * 10 + 3]).toBe(1); expect(out[2 * 10 + 2]).toBe(1); expect(out[5 * 10 + 5]).toBe(0); expect(out[0]).toBe(1);
    expect(wall[3 * 10 + 3]).toBe(0);   // 받은 그림은 고치지 않음
    expect(withObjects(null, 10, 10, [box])![3 * 10 + 4]).toBe(1);
    expect(withObjects(wall, 10, 10, [])).toBe(wall);
  });
});

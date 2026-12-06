// 지도 탭 2 차 Codex 막음 둘(12/07 00:48): ① 편집 저장 판(L2 v6)이 부모 판 렌더 줄의 glb · top 을 이어 씀 ② 지형 추가 계단 · 경사는 3D 에서도 MuJoCo(apps/simagent/objects.mjs)와 같은 단 · 기운 판
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderList, renderOf, renderRoot, resetRenders } from '../screens/u7/renders';
import { BORROWED, colorModel, modelOf } from '../screens/map3d';
import { simBoxes, simKind, STAIR_RISE } from '../clay3d';
import { STAIR_RUN, terrainCuts, terrainProfile } from '../screens/mapbase';
import { api } from '../api';
import type { MapVersion } from '../../../contracts/ts';

afterEach(() => { resetRenders(); vi.unstubAllGlobals(); });
const LIST = { v5: { top: 'maze.top.webp', glb: 'maze.glb' }, f2: { persp: 'f.persp.webp', top: 'f.top.webp', glb: 'f.glb' }, f3: { top: 'own.top.webp' } };
const serve = () => { const f = vi.fn(async (u: string) => (String(u).endsWith('index.json')
  ? { ok: true, headers: new Headers({ 'content-type': 'application/json' }), json: async () => LIST }
  : { ok: false, status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) })); vi.stubGlobal('fetch', f); return f; };
const ver = (o: Partial<MapVersion>) => ({ id: 'x', model_sha256: null, copied_from_id: null, base_version_id: null, ...o }) as MapVersion;

describe('편집 저장 판 = 부모 판 렌더', () => {
  it('L2 v6(렌더 줄 없음 · 부모 v5 = top · glb 만): modelOf = 부모 glb · renderOf = 부모 줄', async () => {
    serve(); await renderList();
    const v6 = ver({ id: 'v6', base_version_id: 'v5' });
    expect(renderOf(v6)).toEqual(LIST.v5);
    expect(modelOf(v6)).toBe(`${BORROWED}maze.glb`);
    expect(modelOf(ver({ id: 'v6', base_version_id: 'v5', model_sha256: 'abc' }))).toBe('abc');   // 서버 모형 sha 가 있으면 그대로(받기 · 3D 지도 받기)
  });
  it('colorModel 은 새 판 id 가 아니라 렌더가 있는 앞 판의 glb 를 받음(회색 스캔 모형으로 바뀌던 것)', async () => {
    const f = serve();
    expect(await colorModel(ver({ id: 'v6', base_version_id: 'v5' }), new AbortController().signal)).toBeNull();   // 404 = 점토 그대로
    expect(f.mock.calls.map((c) => String(c[0])).some((u) => u.endsWith('map-renders/maze.glb'))).toBe(true);
  });
  it('여러 번 저장한 판(v7 → v6 → v5)도 renderRoot 를 찾은 뒤 바로 답함 · 자기 줄이 있으면 자기 것', async () => {
    serve(); await renderList();
    expect(renderOf(ver({ id: 'f3', base_version_id: 'f2' }))).toEqual(LIST.f3);
    const v7 = ver({ id: 'v7', base_version_id: 'v6' });
    expect(renderOf(v7)).toBeUndefined();
    const spy = vi.spyOn(api, 'version').mockResolvedValue(ver({ id: 'v6', base_version_id: 'v5' }) as never);
    expect(await renderRoot(v7)).toBe('v5'); spy.mockRestore();
    expect(renderOf(v7)).toEqual(LIST.v5);
  });
});

describe('지형 추가 계단 · 경사 3D = MuJoCo 치수', () => {
  const at = (o: THREE.Object3D, p: [number, number, number]) => o.localToWorld(new THREE.Vector3(...p));
  it('이름으로 모양: 「계단 n」 · 「경사 n」 · 그 밖은 상자', () => {
    expect([simKind('계단 1'), simKind('경사 2'), simKind('새 펌프'), simKind('계단통')]).toEqual(['stairs', 'ramp', 'box', 'box']);
  });
  const verts = (fill: THREE.Mesh) => { const pos = fill.geometry.getAttribute('position'), pts = new Set<string>();
    for (let i = 0; i < pos.count; i++) pts.add(`${pos.getX(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`); return pts; };
  it('계단 4.0 × 1.2 × 0.6 m (새로 놓는 크기) = 오르는 5 단(0.12 × 0.3) → 위 평판 1 m → 내리는 5 단 · 양 끝이 바닥 높이 첫 단 (낭떠러지 없음)', () => {
    const o = { id: 's', name: '계단 1', x: 10, y: 4, yaw: 0, sx: 4, sy: 1.2, h: 0.6 };
    const g = simBoxes([o], 2, '#38C6D9'); g.updateMatrixWorld(true);
    const box = g.children[0], fill = box.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    expect(box.userData.simKind).toBe('stairs');
    expect(fill.geometry.userData.steps).toBe(Math.round(0.6 / STAIR_RISE)); expect(fill.geometry.userData.top).toBeCloseTo(1);
    fill.geometry.computeBoundingBox(); const bb = fill.geometry.boundingBox!;
    expect([bb.min.x, bb.max.x, bb.min.y, bb.max.y, bb.min.z, bb.max.z].map((n) => +n.toFixed(4))).toEqual([-2, 2, -0.6, 0.6, 0, 0.6]);
    // objects.mjs 단 k: 오름 = -sx/2 + 0.3k ~ +0.3 · 내림 = 거울 · 윗면 0.12(k+1)
    const pts = verts(fill);
    for (let k = 0; k < 5; k++) { const x0 = -2 + 0.3 * k, hk = 0.12 * (k + 1);
      for (const x of [x0, x0 + 0.3, -x0, -(x0 + 0.3)]) expect(pts.has(`${x.toFixed(3)},${hk.toFixed(3)}`)).toBe(true); }
    expect(pts.has('-0.500,0.600') && pts.has('0.500,0.600')).toBe(true);   // 위 평판 1 m
    expect(pts.has('2.000,0.120') && pts.has('2.000,0.000')).toBe(true);    // +x 끝 = 첫 단 0.12 → 바닥(옛 0.6 m 낭떠러지 아님)
    expect(at(box, [0, 0, 0]).toArray().map((n) => +n.toFixed(4))).toEqual([10, 4, 2]);
  });
  it('이미 저장된 옛 계단 2.5 m 도 자료 그대로 새 꼴: 같은 발자국 안에 오름 · 평판 · 내림', () => {
    const p = terrainProfile('stairs', 2.5, 0.6);
    expect(p.n).toBe(5); expect(2 * p.n * p.run + p.top).toBeCloseTo(2.5); expect(p.top).toBeGreaterThan(0); expect(p.run).toBeLessThanOrEqual(STAIR_RUN);
    const fill = simBoxes([{ id: 's', name: '계단 3', x: 0, y: 0, yaw: 0, sx: 2.5, sy: 1.2, h: 0.6 }], 0, '#fff').children[0].children[0] as THREE.Mesh;
    expect(verts(fill).has(`${(1.25).toFixed(3)},${(0.12).toFixed(3)}`)).toBe(true);
  });
  it('경사 5 × 1.2 × 0.3 m (새로 놓는 크기) = 오르막 2 m (atan(0.3/2) ≈ 8.53°) → 평판 1 m → 내리막 2 m · objects.mjs 와 같은 식', () => {
    const o = { id: 'r', name: '경사 1', x: 0, y: 0, yaw: 0, sx: 5, sy: 1.2, h: 0.3 };
    const g = simBoxes([o], 0, '#38C6D9'); g.updateMatrixWorld(true);
    const box = g.children[0], fill = box.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    expect(box.userData.simKind).toBe('ramp');
    const pts = verts(fill);
    for (const v of ['-2.500,0.000', '-0.500,0.300', '0.500,0.300', '2.500,0.000']) expect(pts.has(v)).toBe(true);
    const p = terrainProfile('ramp', 5, 0.3); expect([p.slope, p.top]).toEqual([2, 1]);
    expect((Math.atan2(0.3, p.slope) * 180) / Math.PI).toBeCloseTo(8.53, 2);
    expect(terrainProfile('ramp', 2, 0.3)).toEqual({ n: 1, run: 0.8, top: 0.4, slope: 0.8 });   // 옛 2 m 경사도 같은 발자국 안에
  });
  it('2D 발자국 칸 줄 = 같은 꼴 경계: 계단 10 줄(오름 5 · 내림 5) · 경사 6 줄', () => {
    expect(terrainCuts('stairs', 4, 0.6).map((u) => +(u * 4).toFixed(3))).toEqual([0.3, 0.6, 0.9, 1.2, 1.5, 2.5, 2.8, 3.1, 3.4, 3.7]);
    expect(terrainCuts('ramp', 5, 0.3).map((u) => +(u * 5).toFixed(3))).toEqual([0.667, 1.333, 2, 3, 3.667, 4.333]);
  });
  it('다른 물체는 그대로 상자', () => {
    const g = simBoxes([{ id: 'b', name: '새 펌프', x: 1, y: 2, yaw: 0, sx: 3, sy: 2, h: 1 }], 0, '#fff'); g.updateMatrixWorld(true);
    const fill = g.children[0].children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    expect(fill.geometry.type).toBe('BoxGeometry'); expect(g.children[0].position.z).toBeCloseTo(0.5);
  });
});

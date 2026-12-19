// K-10(지형 코스) 뒤 2 m 3D · 관제 타일이 공장 현장 위에 그려지던 것(팀장 12/04 03:13): 서버 /sites 의 현장 demo 는 시뮬 월드 현장 전체에 붙는다.
// 공장 현장 glb 를 깔 판은 데모 건물(building.demo) 층의 승인 판만(운영 12/04: 큰 공장 factory_site 만 데모 로봇 세계 · 지형 코스는 아님)
import { describe, expect, it } from 'vitest';
import type { LineSegments, Mesh, MeshStandardMaterial } from 'three';   // 형만(동적 import 의 THREE 는 값이라 형 자리에 못 씀 · tsc)
import type { SiteTree } from '../../../contracts/ts';
import { demoBoards } from '../proto/u5';
import robotu4Src from '../screens/u4/robotu4.tsx?raw';

const floor = (id: string, v: string | null) => ({ id, name: id, approved_version_id: v });
const tree = {
  items: [
    { id: 'sim', name: '시뮬 월드', purpose: 'SIM', demo: true, buildings: [
      { id: 'b1', site_id: 'sim', name: '큰 공장', sim_world_id: 'factory_site', demo: true, floors: [floor('f1', 'v-factory')] },
      { id: 'b2', site_id: 'sim', name: '지형 코스', sim_world_id: 'terrain_course', demo: false, floors: [floor('f2', 'v-terrain')] },
    ] },
    { id: 'real', name: '큰 공장', purpose: 'REAL', demo: false, buildings: [
      { id: 'b3', site_id: 'real', name: '큰 공장', demo: false, floors: [floor('f3', 'v-real')] },
    ] },
  ],
} as unknown as SiteTree;

describe('K-10 지형 코스 판은 공장 현장 판이 아님', () => {
  it('데모 현장 안이라도 데모 건물이 아닌 층(지형 코스)은 빠진다', () => {
    expect([...demoBoards(tree)]).toEqual(['v-factory']);
  });
  it('로봇 탭 뒤 2 m 현장 판정도 같은 함수', () => {
    expect(robotu4Src).toContain('demoBoards(t.tree).has(b.v.id)');
  });
});

describe('K-10 뒤 2 m 3D 는 지형 코스 판 모형 위', () => {
  const base = { id: 'v-terrain', width: 672, height: 572, resolution: 0.1, origin: [-0.1, -0.1, 0], model_sha256: 'abc', model_floor_z: 0 };
  it('공장 판이 아니고 모형이 있으면 판 모형(tileModel) · 공장 판 · 모형 없음은 null', async () => {
    const { tileModel } = await import('../screens/u4/simcam');
    expect(tileModel(base as never)?.key).toBe('m:v-terrain:abc');
    expect(tileModel({ ...base, model_sha256: null } as never)).toBeNull();
    expect(tileModel({ ...base, width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0], image_sha256: '7b1fba00a0feca74888da6235553b331bef6f95024d5e6cdde2ff93b3a90f79f' } as never)).toBeNull();
  });
  it('RearCam 은 데모 · 공장 판이 아니면 판 모형을 tileview 에 넘김', () => {
    expect(robotu4Src).toContain('tileModel(b.v)');
    expect(robotu4Src).toMatch(/driveLight: true, model \}/);
  });
});

describe('관제 타일 뒤 2 m 도 지형 코스 판 모형 위(팀장 12/04 03:44)', () => {
  it('모형 판 위치면 임무 중 · 정면 · 임무 전 모두 pose(boards 밖) · 모르는 판은 null', async () => {
    const u5 = await import('../proto/u5');
    const v = { id: 'v-terrain', width: 672, height: 572, resolution: 0.1, origin: [-0.1, -0.1, 0], model_sha256: 'abc', model_floor_z: 0 };
    const loc = { map_version_id: 'v-terrain', floor_id: 'f2', x: 48.5, y: 8, yaw: 0 } as never;
    const f = { onRun: true } as never;
    u5.resetSiteBoards();
    expect(u5.tileView(f, null, loc, new Set()).pose).toBeNull();   // 아직 판을 모름
    u5.seeBoard('v-terrain', v as never);
    expect(u5.boardModel(loc)?.key).toBe('m:v-terrain:abc');
    expect(u5.tileView(f, null, loc, new Set()).pose).toEqual({ x: 48.5, z: -8, rot: Math.PI / 2 });
    // 팀장 12/04 18:43: 정면 · 임무 전도 지형 코스 판 위(작은 칸 · 큰 칸 · 전체 화면 모두)
    expect(u5.tileView(f, 'front', loc, new Set())).toEqual({ front: true, pose: { x: 48.5, z: -8, rot: Math.PI / 2 } });
    expect(u5.tileView({ onRun: false } as never, null, loc, new Set())).toEqual({ front: true, pose: { x: 48.5, z: -8, rot: Math.PI / 2 } });
    expect(u5.tileView({ onRun: false } as never, null, { ...(loc as object), map_version_id: 'v-factory' } as never, new Set(['v-factory'])).pose).toBeNull();   // 공장 현장 판 정면은 예전대로 점 바닥
    u5.resetSiteBoards();
    expect(u5.boardModel(loc)).toBeNull();
  });
  it('모형 판 타일 look 에 model 을 넘기고 · 판을 받으면 seeBoard', async () => {
    const src = (await import('../proto/u5.tsx?raw')).default;
    expect(src).toContain('model: v.pose && !tilePose(locOf(f), boards) ? boardModel(locOf(f)) : null');
    expect(src).toContain('seeBoard(id, v)');
  });
});

describe('뒤 2 m · 관제 타일 로봇 조각 빠짐(mai 12/04 03:44 반려)', () => {
  it('2D 칸으로 옮기기 전에 GL flush', async () => {
    const src = (await import('../proto/tileview.ts?raw')).default;
    expect(src).toMatch(/r\.getContext\(\)\.flush\(\);\s*\n\s*ctx\.clearRect\(0, 0, v\.c\.width, v\.c\.height\); ctx\.drawImage\(r\.domElement/);
  });
});

// 지형 코스 판 모형 색(12/04 05:21 「바닥이 흰 회색」): 공장 현장과 같은 판 색 · 어둠 = 공장 길 색 바닥, 밝음 = 밝음 1 바닥
describe('판 모형 재질(dressModel · toneSite)', () => {
  it('tc_floor 는 공장 길 색, 계단은 설비 색 + 가는 테두리(가림 광선에 안 걸림) · 밝은 판으로 바뀜', async () => {
    const THREE = await import('three');
    const { dressModel, toneSite } = await import('../proto/site');
    const mk = (name: string, color: number) => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), Object.assign(new THREE.MeshStandardMaterial({ color }), { name }));
    const g = new THREE.Group(), fl = mk('tc_floor', 0xd8dad3), st = mk('tc_stairs', 0x6f8aa8); g.add(fl, st);
    dressModel(g);
    const col = (m: Mesh) => (m.material as MeshStandardMaterial).color.getHex();
    expect(col(fl)).toBe(0x161b21); expect(col(st)).toBe(0x222a33);
    const edge = st.children[0] as LineSegments;
    expect(edge.userData.edge).toBe(true);
    const hits: unknown[] = []; edge.raycast(new THREE.Raycaster(), hits as never); expect(hits).toHaveLength(0);
    toneSite(g, true); expect(col(fl)).toBe(0xe3e7e4);
  });
  // TABFIX-1132: 경기장 높이장처럼 촘촘한 면의 EdgesGeometry 가 화면 스레드를 18 s 붙잡아 임무 탭 첫 로딩을 막았다
  it('삼각형이 EDGE_MAX_TRIS 를 넘는 촘촘한 면은 테두리 선 없이 판 색만', async () => {
    const THREE = await import('three');
    const { dressModel, EDGE_MAX_TRIS } = await import('../proto/site');
    const mat = () => Object.assign(new THREE.MeshStandardMaterial(), { name: 'tc_stairs' });
    const dense = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 120, 120), mat()), small = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat());
    expect(120 * 120 * 2).toBeGreaterThan(EDGE_MAX_TRIS);
    dressModel(new THREE.Group().add(dense, small));
    expect(dense.children).toHaveLength(0);
    expect((small.children[0] as LineSegments).userData.edge).toBe(true);
  });
});

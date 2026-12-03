// K-10(지형 코스) 뒤 2 m 3D · 관제 타일이 공장 현장 위에 그려지던 것(팀장 12/04 03:13): 서버 /sites 의 현장 demo 는 시뮬 월드 현장 전체에 붙는다.
// 공장 현장 glb 를 깔 판은 데모 건물(building.demo) 층의 승인 판만(운영 12/04: 큰 공장 factory_site 만 데모 로봇 세계 · 지형 코스는 아님)
import { describe, expect, it } from 'vitest';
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

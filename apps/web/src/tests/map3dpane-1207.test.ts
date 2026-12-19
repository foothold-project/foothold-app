// 팀장 12/07 04:26 「테스트 현장 각 층 3D 지형이 오른쪽 퍼스펙 뷰와 같아야」: 실측 판 + 렌더 목록 컬러 glb(미로 층)는 지도 열기 3D 보기도 오른쪽 칸과 같은 첫 시점(pvShot)
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapVersion } from '../../../contracts/ts';
import { paneView } from '../screens/map3d';
import { renderList, resetRenders } from '../screens/u7/renders';

const ver = (id: string, extra: Record<string, unknown> = {}) => ({ id, source: 'SLAM', provenance: 'FIELD', ...extra }) as unknown as MapVersion;
afterEach(() => { resetRenders(); vi.unstubAllGlobals(); });

describe('지도 열기 3D 보기 첫 시점 = 오른쪽 칸', () => {
  it('실측 판 + 목록 glb 만 · 미리 보기 · persp 카메라 판 · 위에서 보기 · glb 없는 실측 판은 그대로', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ maze: { glb: 'scan_go2x_l2.maze.glb' }, fac: { glb: 'f.glb', persp: 'f.webp' } }), { headers: { 'content-type': 'application/json' } })));
    await renderList();
    const maze = ver('maze', { origin_kind: 'FIELD_SCAN' });
    expect(paneView(maze, {})).toBe(true);
    expect(paneView(maze, { still: true })).toBe(false);
    expect(paneView(maze, { top: true })).toBe(false);
    expect(paneView(maze, { shot: { pane: 'pick', pos: [0, 0, 1], at: [0, 0, 0], hfov: 30, w: 1, h: 1 } })).toBe(false);
    expect(paneView(ver('chosun6', { origin_kind: 'FIELD_SCAN' }), {})).toBe(false);   // 조선대 6 층 = 목록 glb 없음 → 정북 시점 그대로
    expect(paneView(ver('fac', { source: 'IMPORT', provenance: 'SIMULATION' }), {})).toBe(false);   // 가져온 지도 · 시뮬 판은 그대로
  });
});

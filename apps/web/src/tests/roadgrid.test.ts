import { describe, expect, it } from 'vitest';
import { roadVia, roadsFrom, setRoads } from '../screens/roadgrid';

// 팀장 12/03 22:30 그림 248: 동선은 건물 위가 아니라 도로 · 통로로, 가로 · 세로 꺾은선
describe('도로 따라 동선(roadgrid)', () => {
  // 20 × 20 칸 · 한 칸 1 픽셀 · 바깥 둘레와 가운데 세로 길만 도로, 그 사이는 건물 블록
  const w = 20, h = 20, road = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || x === 10) road[y * w + x] = 1;
  const v = { id: 'rg', origin: [0, 0, 0] as [number, number, number], resolution: 1, width: w, height: h };
  setRoads('rg', { w, h, k: 1, road });
  const onRoad = (x: number, y: number) => road[Math.floor(h - y) * w + Math.floor(x)] === 1;
  it('블록 안 두 지점: 가장 가까운 도로로 곧게 나가 도로로만 가고 모든 조각이 가로 · 세로', () => {
    const a = { x: 4.5, y: 15.5 }, b = { x: 15.5, y: 4.5 };   // 왼쪽 위 블록 → 오른쪽 아래 블록
    const via = roadVia(v, a, b)!;
    expect(via.length).toBeGreaterThan(1);
    const all = [[a.x, a.y], ...via, [b.x, b.y]];
    for (let i = 1; i < all.length; i++) expect(Math.min(Math.abs(all[i][0] - all[i - 1][0]), Math.abs(all[i][1] - all[i - 1][1]))).toBeLessThan(0.01);
    // 처음 · 끝 나가는 점을 뺀 사이 점은 도로 위
    for (const [x, y] of via.slice(1, -1)) expect(onRoad(x, y)).toBe(true);
  });
  it('도로 칸이 없는 판은 null(예전 직각 모서리 한 점으로 돌아감)', () => {
    expect(roadVia({ ...v, id: 'none' }, { x: 1, y: 1 }, { x: 5, y: 5 })).toBeNull();
    expect(roadsFrom(new Uint8ClampedArray(8 * 8 * 4).fill(255), 8, 8)).toBeNull();
  });
});

// 우클릭 목표점 · 임무 편집 우회선의 막힌 칸 = 서버 판정(Codex 재검증 02:34 20).
// 표본(occsamples.fixture.json): 운영 복제의 큰 공장 v3 · 지하 공동구 A v3 · B v2 · 지형 코스 v1 승인 판에서 저장 지점(지도 지점 · 최신 시나리오 지점)이 든 칸.
//   열 = [같은 칸 지점 수, 종류, x, y, 현장 칸 RGB, PIL L, 짝 시뮬 칸 번호(파이썬이 따로 계산), 그 칸 회색 값]
// 서버 판정: 짝 시뮬 점유판(registered_yards)의 회색 값이 .196 문턱(206 이상) = 빈 칸. 짝이 없으면 판 그림 .196(map_files.cell_free).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { BLOCKED_MIN_PX, nearBox, seenBox } from '../screens/u4/robotu4';
import { FIELD_WORLD, FREE_MIN, fixedBlobs, loadOccParts, luma, pairWalls, wallsOf } from '../screens/zoneroute';
import S from './occsamples.fixture.json';

type Row = [number, string, number, number, [number, number, number], number, number | null, number | null];
type Geo = { width: number; height: number; resolution: number; origin: number[] };
type Board = { sha: string; field: Geo; sim: Geo | null; points: number; rows: Row[] };
const B = S as unknown as Record<'factory' | 'tunnelA' | 'tunnelB' | 'terrain', Board>;
const sum = (rows: Row[], f: (r: Row) => boolean) => rows.reduce((n, r) => n + (f(r) ? r[0] : 0), 0);
const oldWall = (r: Row) => r[4][0] < 250;   // 고치기 전 웹 규칙(R ≥ 250 만 빈 칸)

/** 짝 시뮬 판을 표본 칸만 채워(나머지는 막힘) 현장 칸으로 옮겨 본 막힌 칸 */
function viaPair(b: Board) {
  const sim = b.sim!, sw = new Uint8Array(sim.width * sim.height).fill(1);
  for (const r of b.rows) sw[r[6]!] = r[7]! >= FREE_MIN ? 0 : 1;
  return pairWalls(b.field as never, sim as never, sw);
}
/** 지점이 든 현장 칸(서버 칸 고르기: 아래에서 센 줄 = floor(m / 칸) · 소수 7 자리 반올림) */
const fl7 = (v: number) => Math.floor(Math.round(v * 1e7) / 1e7);
const fieldCell = (b: Board, r: Row) => { const g = b.field, c = fl7((r[2] - g.origin[0]) / g.resolution), up = fl7((r[3] - g.origin[1]) / g.resolution); return (g.height - 1 - up) * g.width + c; };

describe('막힌 칸 = 서버 판정', () => {
  it('밝기 문턱: 회색 값 206 이상 = 빈 칸(.196) · 컬러는 PIL L · 회색은 값 그대로', () => {
    expect(FREE_MIN).toBe(206);
    expect([205, 206, 249, 250, 254].map((g) => luma(g, g, g))).toEqual([205, 206, 249, 250, 254]);
    expect([...wallsOf([205, 205, 205, 255, 206, 206, 206, 255, 216, 219, 218, 255], 3)]).toEqual([1, 0, 0]);
    // 표본 칸 RGB 의 밝기 = 파이썬 PIL convert('L')
    for (const b of Object.values(B)) for (const r of b.rows) expect(luma(...r[4])).toBe(r[5]);
  });

  it('현장 등록 판 셋은 서버 짝 표에 있음(그림 sha256 → 시뮬 월드)', () => {
    expect([B.factory, B.tunnelA, B.tunnelB].map((b) => FIELD_WORLD[b.sha])).toEqual(['factory_site', 'site_tunnel_a', 'site_tunnel_b']);
    expect(FIELD_WORLD[B.terrain.sha]).toBeUndefined();
  });

  it('큰 공장 v3: 저장 지점 1,087 · 옛 규칙은 1,083 거절, 짝 시뮬 판으로는 1,087 모두 빈 칸(서버와 같음)', () => {
    const b = B.factory, w = viaPair(b);
    expect(b.points).toBe(1087); expect(sum(b.rows, () => true)).toBe(1087);
    expect(sum(b.rows, oldWall)).toBe(1083);                       // Codex: 834 + 249
    expect(sum(b.rows, (r) => r[5] < FREE_MIN)).toBe(249);         // 컬러 밝기만 쓰면 남는 거절 → 짝 판이 필요한 까닭
    expect(sum(b.rows, (r) => r[7]! >= FREE_MIN)).toBe(1087);      // 서버 판정(짝 시뮬 판)
    for (const r of b.rows) expect([r[2], r[3], w[fieldCell(b, r)]]).toEqual([r[2], r[3], 0]);
  });

  it('정비동 아래 주도로 (454.86, −280.00) RGB (216,219,218): 옛 규칙 거절 · 지금 빈 칸', () => {
    expect(luma(216, 219, 218)).toBe(218);
    expect(wallsOf([216, 219, 218, 255], 1)[0]).toBe(0);
  });

  it('지하 공동구 A v3 · B v2: 지도 지점 19 · 23, 시나리오 지점 65 · 18 모두 짝 시뮬 판에서 빈 칸 = 웹도 빈 칸', () => {
    for (const [b, wp, sc] of [[B.tunnelA, 19, 65], [B.tunnelB, 23, 18]] as const) {
      const w = viaPair(b);
      expect(sum(b.rows, (r) => r[1] === 'waypoint')).toBe(wp); expect(sum(b.rows, (r) => r[1] === 'scenario')).toBe(sc);
      expect(sum(b.rows, oldWall)).toBe(wp + sc);                    // 고치기 전: 전부 웹만 거절
      for (const r of b.rows) { expect(r[7]).toBeGreaterThanOrEqual(FREE_MIN); expect([r[2], r[3], w[fieldCell(b, r)]]).toEqual([r[2], r[3], 0]); }
    }
  });

  it('짝 판 밖 · 짝 판 막힌 칸 = 막힘', () => {
    const f = { width: 4, height: 2, resolution: 1, origin: [0, 0, 0] }, s = { width: 2, height: 2, resolution: 1, origin: [0, 0, 0] };
    expect([...pairWalls(f as never, s as never, new Uint8Array([0, 1, 0, 0]))]).toEqual([0, 1, 1, 1, 0, 0, 1, 1]);
  });

  it('지형 코스(회색 시뮬 판 · 짝 없음): 저장 지점 7 모두 빈 칸, 옛 규칙과 같음(목표 도착 그대로)', () => {
    const b = B.terrain;
    expect(b.points).toBe(7);
    for (const r of b.rows) { expect(wallsOf([...r[4], 255], 1)[0]).toBe(0); expect(oldWall(r)).toBe(false); }
  });
});

describe('실기 · 시뮬 고정물 (Codex 재검증 05:02 23)', () => {
  const field = { id: 'f', provenance: 'HUMAN', image_sha256: B.factory.sha, width: 4, height: 4, resolution: 1, origin: [0, 0, 0], floor_id: 'fl', base_version_id: null } as never;
  const simFloor = { building: { sim_world_id: 'factory_site', archived_at: null }, floor: { provenance: 'SIMULATION', approved_version_id: 's', archived_at: null, level: 1 } } as never;
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => { vi.stubGlobal('Image', class { onerror: (() => void) | null = null; onload: (() => void) | null = null; set src(_: string) { setTimeout(() => this.onerror?.()); } }); });

  it('실기(places 없음)는 짝 시뮬 판을 받지 않는다 · 시뮬은 받는다', async () => {
    const ver = vi.spyOn(api, 'version').mockResolvedValue({ ...(field as object), id: 's', provenance: 'SIMULATION' } as never);
    expect((await loadOccParts(field, [])).fixed).toEqual([]);
    expect(ver).not.toHaveBeenCalled();
    await loadOccParts(field, [simFloor]);
    expect(ver).toHaveBeenCalledWith('s', undefined);
  });

  it('실기 허용 범위: 이 가지 전 웹이 빈 칸으로 본 칸(R ≥ 250)은 서버 규칙(.196)에서도 빈 칸 · 실기 회색 지도(0 · 205 · 254)는 두 규칙이 같다', () => {
    for (const b of Object.values(B)) for (const r of b.rows) if (!oldWall(r)) expect(r[5]).toBeGreaterThanOrEqual(FREE_MIN);
    for (const g of [0, 205, 254]) expect(wallsOf([g, g, g, 255], 1)[0]).toBe(g >= 250 ? 0 : 1);
  });

  it('fixedBlobs: 떨어진 작은 덩어리만 상자(지도 m) · 큰 벽은 빼고 같은 덩어리는 한 번', () => {
    // 10 x 4 칸 · 0.5 m · 원점 (0, 0): 기둥 2 x 2 칸(c 1..2, r 1..2) · 오른쪽 끝 세로 벽 4 칸(최대 1 m 보다 긺)
    const W = 10, H = 4, wall = new Uint8Array(W * H);
    for (const [c, r] of [[1, 1], [2, 1], [1, 2], [2, 2]]) wall[r * W + c] = 1;
    for (let r = 0; r < H; r++) wall[r * W + 9] = 1;
    expect(fixedBlobs({ width: W, height: H, resolution: 0.5, origin: [0, 0, 0] }, wall, 1)).toEqual([[[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]]]);
  });

  it('큰 공장 주도로 기둥 (442 · 450 · 458, −276.5): 짝 시뮬 칸 값 0 의 1 m 덩어리 = 고정물 상자 셋', () => {
    // 짝 시뮬 판 기하(0.5 m · 원점 (0, −560) · 1800 × 1120) 위 기둥 셋만 칠한 판
    const sim = { width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] as [number, number, number] }, wall = new Uint8Array(1800 * 1120);
    for (const x of [442, 450, 458]) for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) {
      const c = Math.floor((x + dx) / 0.5), r = 1120 - 1 - Math.floor((-276.5 + dy + 560) / 0.5); wall[r * 1800 + c] = 1;
    }
    const got = fixedBlobs(sim, wall).map((q) => [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[2][1]) / 2]).sort((a, b) => a[0] - b[0]);
    expect(got).toEqual([[442, -276.5], [450, -276.5], [458, -276.5]]);
  });
});

describe('막혀서 멈춘 자리 가리키기 (nearBox)', () => {
  const box = (x: number, y: number): [number, number][] => [[x - 0.5, y - 0.5], [x + 0.5, y - 0.5], [x + 0.5, y + 0.5], [x - 0.5, y + 0.5]];
  it('몸에서 2 m 안의 가장 가까운 상자 · 없으면 -1', () => {
    const boxes = [box(442, -276.5), box(450, -276.5), box(458, -276.5)];
    expect(nearBox(boxes, { x: 449.049, y: -276.51 }, 2)).toBe(1);   // Codex 05:02 가운데 기둥 앞에서 멈춘 자리
    expect(nearBox(boxes, { x: 454, y: -276.5 }, 2)).toBe(-1);
    expect(nearBox(boxes, null, 2)).toBe(-1);
  });
});

describe('막힌 자리 상자가 로봇 점에 가리지 않게 (seenBox)', () => {
  it('4 px 상자는 가운데 그대로 한 변 44 px · 큰 상자는 그대로', () => {
    const small = seenBox([[1488, 486], [1492, 486], [1492, 490], [1488, 490]], BLOCKED_MIN_PX);   // 격리 07:06 실측 칸
    expect(small).toEqual([[1468, 466], [1512, 466], [1512, 510], [1468, 510]]);
    expect(BLOCKED_MIN_PX).toBeGreaterThan(36);   // 로봇 점 바깥 고리(r 13 + 선 5) 지름보다 커야 보임
    const big: [number, number][] = [[0, 0], [100, 0], [100, 60], [0, 60]];
    expect(seenBox(big, BLOCKED_MIN_PX)).toEqual(big);
  });
});

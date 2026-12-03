// 관제 지도 보기가 다른 지도 판 로봇을 공장 판에 그리던 것(12/04 06:28 · 격리 18995 fleet-map.png: 공동구 A 로봇이 공장 (10.8, 13.0) 에)
// 지도 보기 = 현장(공장) 판. 작은 지도 · 타일(tilePose)과 같은 규칙: 현장 판(boards) 위 위치만 그리고, 다른 판 · 판 없는 위치는 그리지 않는다
import { describe, expect, it } from 'vitest';
import { mapPose } from '../proto/u5map';
import { tilePose, type TileFacts } from '../proto/u5';
import type { Robot } from '../fake';

const at = (v: string | null, x: number, y: number) => ({ floor_id: 'f1', map_version_id: v, x, y, yaw: 0, confidence: 1, updated_at: '' });
const tf = (id: string, location: ReturnType<typeof at>) => ({ x: { id, name: id, status: 'IDLE', location } as unknown as Robot, demo: true, sim: false } as unknown as TileFacts);
const boards = new Set(['fac']);

describe('지도 보기 로봇 자리 (mapPose)', () => {
  it('공장 판 로봇은 그 자리 · 공동구 판 로봇은 그리지 않음', () => {
    const fac = tf('K-01', at('fac', 10.8, 13.0)), ug = tf('U-01', at('utility-a', 10.8, 13.0));
    expect(mapPose(fac, boards)).not.toBeNull();
    expect(mapPose(ug, boards)).toBeNull();
  });
  it('판 id 없는 위치도 그리지 않음 · 작은 지도 · 타일 tilePose 와 같은 답', () => {
    for (const l of [at('fac', 3, -4), at('utility-a', 3, -4), at(null, 3, -4)]) expect(mapPose(tf('r', l), boards)).toEqual(tilePose(l as never, boards));
  });
});

// 동선도 같은 판 규칙(12/04 06:48 조정): 공장 판 지점만 줄로 · 다른 현장(공동구) 임무 동선은 공장 판에 안 나옴
import { routeLines } from '../proto/u5map';
const wp = (v: string, x: number, y: number) => ({ floor_id: 'f1', map_version_id: v, x, y }) as never;
describe('지도 보기 동선 (routeLines)', () => {
  it('공동구 판 동선은 없음 · 공장 판 동선은 그대로 · 판이 바뀌는 곳에서 끊음', () => {
    expect(routeLines('U-01', { wps: [wp('utility-a', 1, 1), wp('utility-a', 5, 1), wp('utility-a', 5, 9)] }, boards)).toEqual([]);
    expect(routeLines('K-01', { wps: [wp('fac', 1, 1), wp('fac', 5, 1)] }, boards)).toEqual([{ id: 'K-01', floor: 'f1', pts: [{ x: 1, z: -1 }, { x: 5, z: -1 }] }]);
    expect(routeLines('K-02', { wps: [wp('fac', 1, 1), wp('fac', 2, 1), wp('utility-a', 3, 1), wp('fac', 4, 1), wp('fac', 6, 1)] }, boards).map((l) => l.pts.length)).toEqual([2, 2]);
  });
});

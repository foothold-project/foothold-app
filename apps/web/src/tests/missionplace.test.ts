import { describe, expect, it } from 'vitest';
import { missionPlace, type Place } from '../screens/mapbase';

const place = (purpose: string, region: string | null, world: string | null) => ({
  site: { id: 's', name: 's', purpose, region, buildings: [] },
  building: { id: 'b', site_id: 's', name: 'b', sim_world_id: world, floors: [] },
  floor: { id: 'f', building_id: 'b', name: 'f', level: 1, approved_version_id: 'v' },
}) as unknown as Place;

describe('missionPlace (팀장 12/02 11:24 · 12/02 12:42 · 12/03 03:50)', () => {
  it('keeps real place floors and the terrain course', () => {
    expect(missionPlace(place('REAL', 'DOMESTIC', null))).toBe(true);
    expect(missionPlace(place('REAL', 'OVERSEAS', null))).toBe(true);
    expect(missionPlace(place('SIM', null, 'terrain_course'))).toBe(true);
  });
  it('hides the obstacle arena and old sim world floors', () => {
    expect(missionPlace(place('REAL', 'TEST', null))).toBe(false);
    const arena = place('REAL', null, null); (arena.site as { name: string }).name = '장애물 경기장';
    expect(missionPlace(arena)).toBe(false);   // 서버 region 이 아직 없는 운영 값 (u7/pick PROTO_SITES)
    for (const w of ['plant_a', 'sim_empty', 'sim_obstacles', 'obstacle_arena', 'factory_site', 'site_tunnel_a']) {
      expect(missionPlace(place('SIM', null, w))).toBe(false);
    }
  });
});

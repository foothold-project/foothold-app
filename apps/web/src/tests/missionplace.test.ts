import { describe, expect, it } from 'vitest';
import { approvedMapPlaces, mapTabSite, type Place } from '../screens/mapbase';
import { provingGround } from '../screens/missionsu6';

const site = (id: string, purpose: string, region: string | null, worlds: (string | null)[], demo = false) => ({
  id, name: id, purpose, region, demo,
  buildings: worlds.map((w, i) => ({ id: `${id}-b${i}`, site_id: id, name: `b${i}`, sim_world_id: w,
    floors: [{ id: `${id}-f${i}`, building_id: `${id}-b${i}`, name: 'f', level: 1, approved_version_id: `${id}-v${i}` }] })),
});
const placesOf = (sites: ReturnType<typeof site>[]) => sites.flatMap((s) => s.buildings.map((b) => (
  { site: s, building: b, floor: b.floors[0] }))) as unknown as Place[];

describe('지도 트리 · 임무 지도 (팀장 12/02 11:24 · 12/02 12:42 · 12/03 03:50)', () => {
  const real = site('real', 'REAL', 'DOMESTIC', [null]);
  const arena = site('arena', 'REAL', 'TEST', [null]);
  const terrain = site('terrain', 'SIM', null, ['terrain_course', 'plant_a']);
  const factory = site('factory', 'SIM', null, ['factory_site'], true);
  it('map tab tree keeps real places, the test arena and the terrain course; not other sim worlds', () => {
    expect(mapTabSite(real as never)).toBe(real);
    expect(mapTabSite(arena as never)).toBe(arena);
    expect(mapTabSite(terrain as never)?.buildings.map((b) => b.sim_world_id)).toEqual(['terrain_course']);
    expect(mapTabSite(factory as never)).toBeNull();  // the factory simulator board is the field map's pair
  });
  it('mission picker: approved maps without the proving ground (arena); the terrain course stays', () => {
    const picked = approvedMapPlaces(placesOf([real, arena, terrain, factory])).filter((p) => !provingGround(p));
    expect(picked.map((p) => p.floor.id)).toEqual(['real-f0', 'terrain-f0']);
    expect(provingGround({ site: { ...arena, region: null, name: '장애물 경기장' } as never })).toBe(true);
  });
});

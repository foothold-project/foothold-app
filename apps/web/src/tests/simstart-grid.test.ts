// 시뮬 장애물 지도(simstart GRID): 화면이 읽는 층 파일은 모두 실리고, 여러 층 세계의 옛 map.json 사본은 빌드에 싣지 않는다
import { describe, expect, it } from 'vitest';
import SIM_MAPS from '../../../../mobile/sim/maps.json';
import { floorsOf, gridKeys } from '../simstart';

const key = (id: string, f: string) => `../../../mobile/sim/assets/${id}/${f}`;
describe('시뮬 장애물 지도 한 벌', () => {
  it('세계마다 고를 수 있는 층의 map_file 이 실림', () => {
    const keys = new Set(gridKeys());
    for (const m of SIM_MAPS as { id: string }[]) for (const f of floorsOf(m.id)) expect(keys.has(key(m.id, f.map_file)), `${m.id}/${f.map_file}`).toBe(true);
  });
  it('여러 층 세계의 map.json(첫 층 사본)은 싣지 않음', () => {
    const keys = new Set(gridKeys());
    for (const m of SIM_MAPS as { id: string }[]) {
      const fl = floorsOf(m.id);
      if (fl.length > 1 || fl[0].map_file !== 'map.json') expect(keys.has(key(m.id, 'map.json')), `${m.id}/map.json`).toBe(false);
    }
  });
});

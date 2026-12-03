// 만든 지형 (fh_custom_terrain/1) → 시뮬 자식이 읽는 지도 폴더 (world.mjs mapSource 의 FH_SIM_MAPS_DIR 꼴).
// 사용: node terrain-world.mjs <폴더> <지도 id>  (spec JSON 은 stdin). simmgr mujoco_launcher 가 세계를 열기 전에 부른다.
// 만드는 것: <폴더>/maps.json, <폴더>/<id>/map.json, <폴더>/<id>/<id>.xml. 브라우저와 같은 buildTerrain (validateTerrain 포함).
// 실패 = 종료 코드 1 (이유는 stderr). 폴더는 부른 쪽이 정리한다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildTerrain } from '../../mobile/sim/terrain/index.js';

export function writeTerrainWorld(folder, mapId, spec) {
  if (!/^terrain-[0-9a-f]{32}$/.test(mapId)) throw new TypeError(`지도 id: ${mapId}`);
  const { xml, map } = buildTerrain(spec);
  mkdirSync(join(folder, mapId), { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, mapId, 'map.json'), JSON.stringify(map));
  writeFileSync(join(folder, mapId, `${mapId}.xml`), xml);
  writeFileSync(join(folder, 'maps.json'), JSON.stringify([{ id: mapId, name: String(spec.name).slice(0, 40) }]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder, mapId] = process.argv.slice(2);
  try {
    writeTerrainWorld(folder, mapId, JSON.parse(readFileSync(0, 'utf8')));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

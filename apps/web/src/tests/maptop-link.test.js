// 시뮬 «실제 모습» 연결 대조(파일 읽기라 .js — 앱 tsconfig 에 node 타입 없음): mapframe SIM_TOP 의 sha256 = 서버가 등록하는 월드 그림(apps/simmgr/worlds), 사진 범위 = make-top.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SIM_TOP, VIEW_TOP, topOf } from '../mapframe';

const repo = process.cwd() + '/../../', read = (p) => readFileSync(repo + p);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const pngSize = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
const worlds = JSON.parse(read('apps/simmgr/worlds/worlds.json').toString()).worlds;

describe('연결 대조', () => {
  it('SIM_TOP 의 sha256 = 서버가 등록하는 월드 그림, 사진의 지도 판(origin·해상도·크기)·사진 크기 = 그 그림·make-top 범위', () => {
    const found = new Map();
    for (const [key, w] of Object.entries(worlds)) {
      const dir = 'apps/simmgr/worlds/' + w.gt_map.replace(/[^/]+$/, ''), yaml = read('apps/simmgr/worlds/' + w.gt_map).toString();
      const png = read(dir + (yaml.match(/^image:\s*(\S+)/m)[1])), id = SIM_TOP.get(sha(png));
      if (!id) continue;
      found.set(key, id);
      const top = JSON.parse(read(`mobile/sim/assets/${id}/top.json`).toString());
      const floor = top.floors?.find((f) => f.image_sha256 === sha(png));
      if (key.startsWith('factory_zone/') || key.startsWith('plant_a/')) expect(floor?.id).toBe(key.split('/')[1]);
      const map = JSON.parse(read(`mobile/sim/assets/${id}/${floor ? floor.map_file : 'map.json'}`).toString());
      const plate = floor ? floor.map : top.map;
      expect(topOf({ provenance: 'SIMULATION', image_sha256: sha(png), origin: map.origin, resolution: map.res, width: map.w, height: map.h })?.href).toContain(`/mobile/sim/assets/${id}/${floor ? floor.top : 'top.png'}`);
      expect(plate).toEqual({ origin: map.origin, res: map.res, w: map.w, h: map.h });
      expect([map.w, map.h]).toEqual(pngSize(png));
      expect(JSON.parse(yaml.match(/^origin:\s*(.+)$/m)[1])).toEqual(map.origin);
      expect(+yaml.match(/^resolution:\s*(\S+)/m)[1]).toBe(map.res);
      const [x0, y0, x1, y1] = top.bounds;
      expect(pngSize(read(`mobile/sim/assets/${id}/${floor ? floor.top : 'top.png'}`))).toEqual([Math.round((x1 - x0) * 24), Math.round((y1 - y0) * 24)]);
    }
    expect(Object.fromEntries(found)).toEqual({ 'warehouse/f1': 'warehouse', 'factory_inspection/f1': 'factory-inspection', 'factory_inspection_alt1/f1': 'factory-inspection-alt1',
      'factory_zone/f1': 'factory-zone', 'factory_zone/f2': 'factory-zone', 'element_course/f1': 'element-course', 'collapsed_house_v2/f1': 'collapsed-house-v2',
      'plant_a/l1': 'plant-a', 'plant_a/l2': 'plant-a', 'plant_a/l3': 'plant-a' });

  });
  it('지형 코스 사진(VIEW_TOP): 판 좌표 = 서버 f1.png 판 · 사진 크기 = make-top 범위 · 브라우저 시뮬 세계(SIM_TOP)에는 넣지 않음', () => {
    const sha1 = '8e1a3891a40b361407c869bb321c9d1dc2741ffb9e96d4f484ac5401f0bce349';
    expect(VIEW_TOP.get(sha1)).toBe('terrain-course');
    expect(SIM_TOP.has(sha1)).toBe(false);
    const top = JSON.parse(read('mobile/sim/assets/terrain-course/top.json').toString());
    expect(top.map).toEqual({ origin: [-0.1, -0.1, 0], res: 0.1, w: 672, h: 572 });   // 서버 terrain_course/maps/f1.yaml · f1.png 672×572
    const v = { provenance: 'SIMULATION', image_sha256: sha1, origin: [-0.1, -0.1, 0], resolution: 0.1, width: 672, height: 572 };
    expect(topOf(v)?.href).toContain('/mobile/sim/assets/terrain-course/top.png');
    expect(topOf({ ...v, provenance: 'HUMAN' })).toBeNull();
    expect(topOf({ ...v, width: 671 })).toBeNull();
    const [x0, y0, x1, y1] = top.bounds;
    expect(pngSize(read('mobile/sim/assets/terrain-course/top.png'))).toEqual([Math.round((x1 - x0) * 24), Math.round((y1 - y0) * 24)]);
  });
  it('공장은 한 지도이며 층별 판·사진·시나리오를 보존한다', () => {
    const maps = JSON.parse(read('mobile/sim/maps.json').toString());
    expect(maps.filter((m) => m.id.startsWith('factory-zone'))).toEqual([{ id: 'factory-zone', name: '2층 공장 · 초안' }]);
    for (const old of ['factory-zone-f1', 'factory-zone-f2']) expect(existsSync(repo + `mobile/sim/assets/${old}`)).toBe(false);
    const dir = 'mobile/sim/assets/factory-zone/', top = JSON.parse(read(dir + 'top.json').toString());
    expect(top.floors.map((f) => [f.id, f.name, f.z, f.top])).toEqual([
      ['f1', '1층', [-1, 2], 'top-f1.png'], ['f2', '2층', [2, 8], 'top-f2.png']]);
    const defaults = JSON.parse(read(dir + 'scenarios.json').toString());
    expect(defaults).toEqual(JSON.parse(read(dir + 'scenarios-f1.json').toString()));
    expect(defaults.length).toBeGreaterThan(0);
    expect(defaults.every((s) => s.floor_id === 'f1')).toBe(true);
    for (const f of top.floors) {
      const map = JSON.parse(read(dir + f.map_file).toString()), scenarios = JSON.parse(read(dir + f.scenarios_file).toString());
      expect(map.floor_id).toBe(f.id); expect(map.floor_z).toBe(f.floor_z);
      expect(map.spawn_xyyaw).toEqual(f.spawn_xyyaw);
      expect(Buffer.from(map.px, 'base64').length).toBe(f.map.w * f.map.h);
      expect(scenarios.every((s) => s.floor_id === f.id)).toBe(true);
      expect(scenarios.length).toBeGreaterThan(0);
      if (f.id === 'f2') expect(scenarios.every((s) => !defaults.some((d) => d.id === s.id))).toBe(true);
      expect(pngSize(read(dir + f.top))).toEqual(top.px);
    }
    expect(pngSize(read(dir + 'top.png'))).toEqual(top.px);
    for (const { id } of maps.filter((m) => m.id !== 'factory-zone' && m.id !== 'plant-a')) {
      expect(JSON.parse(read(`mobile/sim/assets/${id}/top.json`).toString()).floors).toBeUndefined();
    }
  });
  it('공정동 A 는 한 지도이며 세 층(l1~l3) 판·사진·시나리오를 층마다 잇는다', () => {
    const maps = JSON.parse(read('mobile/sim/maps.json').toString());
    expect(maps.filter((m) => m.id.startsWith('plant-a')).map((m) => m.id)).toEqual(['plant-a']);
    const dir = 'mobile/sim/assets/plant-a/', top = JSON.parse(read(dir + 'top.json').toString());
    expect(top.floors.map((f) => [f.id, f.name, f.top])).toEqual([['l1', '1층', 'top-l1.png'], ['l2', '2층', 'top-l2.png'], ['l3', '3층', 'top-l3.png']]);
    const meta = JSON.parse(read('apps/simmgr/worlds/plant_a/maps/metadata.json').toString());
    for (const f of top.floors) {
      const png = read(`apps/simmgr/worlds/plant_a/maps/${f.id}.png`), map = JSON.parse(read(dir + f.map_file).toString());
      expect(sha(png)).toBe(f.image_sha256);
      expect(SIM_TOP.get(f.image_sha256)).toBe('plant-a');
      expect(JSON.stringify(meta)).toContain(f.image_sha256);
      expect(topOf({ provenance: 'SIMULATION', image_sha256: f.image_sha256, origin: map.origin, resolution: map.res, width: map.w, height: map.h })?.href).toContain(`/mobile/sim/assets/plant-a/${f.top}`);
      expect(map.floor_id).toBe(f.id); expect(map.floor_z).toBe(f.floor_z);
      expect(Buffer.from(map.px, 'base64').length).toBe(f.map.w * f.map.h);
      const scenarios = JSON.parse(read(dir + f.scenarios_file).toString());
      expect(scenarios.length).toBeGreaterThan(0);
      expect(scenarios.every((s) => s.floor_id === f.id)).toBe(true);
      expect(pngSize(read(dir + f.top))).toEqual(top.px);
    }
  });

});


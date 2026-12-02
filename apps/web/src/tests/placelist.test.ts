// 실패 47: 충전 자리 층 목록에 「큰 공장 1층 · 마당과 배관」 두 번. 실기(REAL) 현장과 데모 현장에 같은 이름 건물 · 층이 있으면 이름이 겹친다.
// 같은 승인 판(approved_version_id)을 가리키는 층은 한 번만(운영 현장 먼저) · 판이 다르면 둘 다 두되 이름 앞에 현장 이름을 붙여 가름
import { describe, expect, it } from 'vitest';
import { approvedMapPlaces, placeLabels, type Place } from '../screens/mapbase';

const site = (id: string, name: string, purpose: 'REAL' | 'SIM', demo: boolean, floors: [string, string | null][]) => ({ id, name, purpose, demo,
  buildings: [{ id: `${id}-b`, name: '큰 공장', floors: floors.map(([fid, v]) => ({ id: fid, name: '1층 · 마당과 배관', approved_version_id: v })) }] });
const places = (sites: ReturnType<typeof site>[]): Place[] => sites.flatMap((s) => s.buildings.flatMap((b) => b.floors.map((f) => ({ site: s, building: b, floor: f })))) as never;

describe('[47] 승인 층 목록 · 이름 겹침', () => {
  it('같은 승인 판을 가리키는 두 층 = 한 번만(서버 목록에서 먼저 나온 층 · 데모 현장도 실제 현장과 같은 규칙 · 팀장 11/30 11:21 · A10)', () => {
    const l = approvedMapPlaces(places([site('demo', '데모 현장', 'SIM', true, [['f-d', 'mv1']]), site('real', '조선대', 'REAL', false, [['f-r', 'mv1']])]));
    expect(l.map((p) => p.floor.id)).toEqual(['f-d']);
    const m = approvedMapPlaces(places([site('demo', '데모 현장', 'SIM', true, [['f-d', 'mv2']]), site('real', '조선대', 'REAL', false, [['f-r', 'mv1']])]));
    expect(m.map((p) => p.floor.id)).toEqual(['f-d', 'f-r']);   // 데모를 뒤로 미루지 않음
  });
  it('판이 다르면 둘 다 · 이름이 겹치면 현장 이름을 앞에', () => {
    const l = approvedMapPlaces(places([site('real', '조선대', 'REAL', false, [['f-r', 'mv1']]), site('demo', '데모 현장', 'SIM', true, [['f-d', 'mv2']])]));
    expect(placeLabels(l, (p) => `${p.building.name} ${p.floor.name}`)).toEqual(['조선대 · 큰 공장 1층 · 마당과 배관', '데모 현장 · 큰 공장 1층 · 마당과 배관']);
    expect(placeLabels(l.slice(0, 1), (p) => `${p.building.name} ${p.floor.name}`)).toEqual(['큰 공장 1층 · 마당과 배관']);
  });
  it('[GAP 56 · 팀장 20:03 16] 출발 · 충전 자리 후보 = 지금 승인 판이 있는 층만 · 승인 판 없는 층과 지도 탭 밖 현장(옛 시뮬 월드 등)은 빠짐', () => {
    const l = approvedMapPlaces(places([site('real', '조선대', 'REAL', false, [['f-new', 'mv3'], ['f-none', null]]), site('old', '옛 시뮬 월드', 'SIM', false, [['f-old', 'mv0']])]));
    expect(l.map((p) => p.floor.id)).toEqual(['f-new']);
  });
  it('큰 공장 시뮬 세계의 충돌 격자가 승인돼 있어도 작업에는 현장 지도만 쓴다', () => {
    const field = site('field', '실제 현장', 'REAL', false, [['f-real', 'mv-real']]);
    const demo = site('demo', '시뮬 월드', 'SIM', true, [['f-demo', 'mv-demo']]);
    const factory = { ...demo.buildings[0], demo: true, sim_world_id: 'factory_site' };
    const catalog = places([{ ...demo, buildings: [factory] }, field]);
    expect(approvedMapPlaces(catalog).map(({ floor }) => floor.id)).toEqual(['f-real']);
  });
});

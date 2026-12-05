// @vitest-environment node
// 12/03 검증: 공개 후보 dist 에 proto-assets 가 빠져 관제 지도가 빈 격자 → 빌드 뒤 자산 매니페스트 대조(scripts/public-assets.mjs)
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, fillAssets, fillRenders, readManifest, readPicks } from '../../scripts/public-assets.mjs';

const dirs = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'fh-pub-')); dirs.push(d); return d; };
const put = (d, p, s) => { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), s); };
const h = (s) => createHash('sha256').update(s).digest('hex');
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

describe('공개 자산 매니페스트', () => {
  it('저장소 매니페스트는 관제 지도 · 로봇 모형 10 개', () => {
    const l = readManifest();
    expect(l).toHaveLength(10);
    for (const p of ['proto-assets/assets/maps_v2/factory_kr/factory_kr.glb', 'proto-assets/assets/maps_large/3d/factory_site.glb', 'proto-assets/shared/go2_isaac.glb'])
      expect(l.map((x) => x.path)).toContain(p);
  });
  it('빠진 자산 · 다른 해시 · 지도 그림 목록 없음을 잡고, 채우면 통과', () => {
    const list = [{ hash: h('a'), path: 'proto-assets/x.glb' }, { hash: h('b'), path: 'proto-assets/y/z.json' }];
    const dist = tmp(), from = tmp(), renders = tmp();
    put(dist, 'proto-assets/y/z.json', 'B?');
    expect(check(dist, list)).toEqual(['없음 proto-assets/x.glb', '해시 다름 proto-assets/y/z.json', '없음 map-renders/index.json']);
    put(from, 'proto-assets/x.glb', 'a'); put(from, 'proto-assets/y/z.json', 'b');
    put(renders, 'index.json', JSON.stringify({ v1: { persp: 'p.webp', top: 't.webp' } })); put(renders, 'p.webp', '1');
    fillAssets(dist, from, list); fillRenders(dist, renders);
    expect(check(dist, list)).toEqual(['없음 map-renders/t.webp']);
    put(renders, 't.webp', '2'); fillRenders(dist, renders);
    expect(check(dist, list)).toEqual([]);
  });
  it('렌더 목록이 가리키는 컬러 모형(glb · 12/04 2 층 · 지붕)도 옮기고, 빠지면 잡음', () => {
    const dist = tmp(), renders = tmp();
    put(renders, 'index.json', JSON.stringify({ v1: { top: 't.webp', glb: 'm.color.glb' } })); put(renders, 't.webp', '1');
    fillRenders(dist, renders);
    expect(check(dist, [])).toEqual(['없음 map-renders/m.color.glb']);
    put(renders, 'm.color.glb', 'glTF'); fillRenders(dist, renders);
    expect(check(dist, [])).toEqual([]);
  });
  it('큰 칸 각도 그림(pick)은 팀장이 정한 해시와 같아야 함 · 옛 각도 그림으로 바뀌면 잡음 (12/05 16:10)', () => {
    const l = readPicks();
    expect(l).toHaveLength(8);
    expect(l.find((x) => x.vid === 'd0ec24f0-a2b9-4ba5-80e2-ce557196e03a')?.file).toBe('factory_kr__l1.pick.webp');
    const dist = tmp(), renders = tmp(), picks = [{ hash: h('new'), vid: 'v1', file: 'p.pick.webp' }];
    put(renders, 'index.json', JSON.stringify({ v1: { top: 't.webp', pick: 'p.pick.webp' }, v9: { top: 't.webp' } })); put(renders, 't.webp', '1');
    fillRenders(dist, renders);
    expect(check(dist, [], picks)).toEqual(['없음 map-renders/p.pick.webp']);
    put(renders, 'p.pick.webp', 'old'); fillRenders(dist, renders);
    expect(check(dist, [], picks)).toEqual(['큰 칸 각도 다름 map-renders/p.pick.webp (팀장 12/04 05:06 정한 각도)']);
    put(renders, 'p.pick.webp', 'new'); fillRenders(dist, renders);
    expect(check(dist, [], picks)).toEqual([]);
    put(renders, 'index.json', JSON.stringify({ v1: { top: 't.webp' } })); fillRenders(dist, renders);
    expect(check(dist, [], picks)).toEqual(['큰 칸 그림 다름 v1 (없음 · 정한 것 p.pick.webp)']);
  });
});

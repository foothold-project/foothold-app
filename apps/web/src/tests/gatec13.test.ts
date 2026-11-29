// GATE 813aa26a C13 · mai 04:04: 영어판 현장 이름은 한 이름. 전역 사전(관제 타일 등)과 지도 탭(u7/map-names)이 같은 영어 이름을 쓴다.
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import { mapName } from '../screens/u7/map-names';
import mapNamesSrc from '../screens/u7/map-names.ts?raw';

describe('현장 이름 영어 한 이름(GATE C13)', () => {
  it('큰 공장 = Large Factory(전역 사전 · 지도 탭 같음)', () => {
    expect(en('큰 공장')).toBe('Large Factory'); expect(mapName('큰 공장', 'en')).toBe('Large Factory');
  });
  it('지도 탭 이름표와 전역 사전이 둘 다 가진 이름은 영어가 같음', () => {
    for (const [, k, v] of mapNamesSrc.matchAll(/\['([^']+)', '([^']+)'\]/g)) { const e = en(k); if (e && e !== k) expect(e, k).toBe(v); }
  });
});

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

// GATE bcbaccf7 C14: 연결 끊긴 타일 「큰 공장 (마지막 위치)」 가 영어판에서 「큰 공장 (last known)」 으로 남음 · 규칙이 현장 이름을 part() 로 넘기지 않음
describe('마지막 위치 줄의 현장 이름(GATE C14)', () => {
  it('큰 공장 (마지막 위치) = Large Factory (last known) · 사전에 없는 이름은 그대로', () => {
    expect(en('큰 공장 (마지막 위치)')).toBe('Large Factory (last known)');
    expect(en('가나다 현장 (마지막 위치)')).toBe('가나다 현장 (last known)');
  });
});

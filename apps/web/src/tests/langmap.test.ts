// 영어 설정에서 지도 이름이 한글로 남지 않게(팀장 11/30 02:43 · 장부 M17): 지도 탭 mapName 과 화면 글 사전이 같은 지도 이름 사전(EN_MAP)을 씀
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import { EN_MAP } from '../lang.en';
import { mapName } from '../screens/u7/map-names';

describe('지도 이름 영어', () => {
  it('관제 · 로봇 탭의 「현장 · 층」 글은 조각마다 지도 사전으로', () => {
    expect(en('큰 공장 · 1층 · 마당과 배관')).toBe('Large Factory · Floor 1 · Yard and Piping');
    expect(en('큰 공장 · 1층 · 마당과 배관 (마지막 위치)')).toBe('Large Factory · Floor 1 · Yard and Piping (last known)');
    expect(en('지형 코스 · 코스 전체 · 다시 연결 중')).toBe('Terrain Course · Entire Course · Reconnecting');
    expect(en('큰 공장 · 임무 31 · 로봇 14')).toBe('Large Factory · Missions 31 · Robots 14');
    // 관제 타일은 「건물 층」 을 빈칸으로 이음(proto/u5 places)
    expect(en('큰 공장 1층 · 마당과 배관 (마지막 위치)')).toBe('Large Factory Floor 1 · Yard and Piping (last known)');
    expect(en('지형 코스 코스 전체 · 다시 연결 중')).toBe('Terrain Course Entire Course · Reconnecting');
    expect(en('큰 공장 1층 · 마당과 배관')).toBe('Large Factory Floor 1 · Yard and Piping');
  });
  it('[Codex 재검증 07:41] 하루 모의 띠 층 이름 · 경로 접근성 이름의 층 조각도 폰 홈과 같은 영어', () => {
    expect(mapName('1층 · 마당과 배관', 'en')).toBe('Floor 1 · Yard and Piping');
    expect(en('F-H 가스 측정 · 공정 E · 변전소 둘레 경로 · 1층 · 마당과 배관 · 3D')).toBe('F-H Gas measurement · Process E · Substation perimeter route · Floor 1 · Yard and Piping · 3D');   // 임무 이름도 영어(장부 v2 N8 · 12/07)
    expect(en('F-H 가스 측정 · 공정 E · 변전소 둘레 경로 · 1층 · 마당과 배관')).toBe('F-H Gas measurement · Process E · Substation perimeter route · Floor 1 · Yard and Piping');
  });
  it('모르는 자리 이름(사용자가 지은 이름)은 그대로', () => {
    expect(en('출하장 옆 (마지막 위치)')).toBe('출하장 옆 (last known)');
    expect(en('큰 공장 새 구역')).toBeNull();
  });
  it('지도 탭 mapName 은 같은 사전', () => {
    for (const [k, v] of Object.entries(EN_MAP)) expect(mapName(k, 'en')).toBe(v);
    expect(mapName('큰 공장', 'ko')).toBe('큰 공장');
  });
  it('이은 이름은 조각마다 · 앞 「N층 」 은 Floor N (LIST 25 · 8830 사본 시뮬 월드 건물 이름)', () => {
    expect(mapName('큰 공장 · 지붕 배관층', 'en')).toBe('Large Factory · Roof Piping Level');
    expect(mapName('해외 플랜트 · 1층 공정 구역', 'en')).toBe('Overseas Plant · Floor 1 · Process Area');
    expect(mapName('큰 공장 · 2층 공정동 안', 'en')).toBe('Large Factory · Floor 2 · Process Building Interior');
    expect(mapName('2층 공정동 안', 'en')).toBe('Floor 2 · Process Building Interior');
    expect(mapName('지하 공동구 · 구간 A', 'en')).toBe('Utility Tunnel · Section A');
    expect(mapName('출하장 옆', 'en')).toBe('출하장 옆');   // 사용자가 지은 이름은 그대로
  });
});

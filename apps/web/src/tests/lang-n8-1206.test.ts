// 영어 설정 전수 (N8 · 12/06 공개 판 크롤): 한글로 남던 앱 글 · 지도 이름
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import { mapName, placeLabel } from '../screens/u7/map-names';
import { DEV_LOADING, DEV_ZERO, USERS_LOG_ZERO } from '../screens/settingsu9';
import { LOG_LOADING } from '../screens/field-settings';

describe('N8 영어 설정 남은 한글', () => {
  it('설정 칸 빈 상태 · 받는 중 글', () => {
    for (const s of [DEV_LOADING, DEV_ZERO, USERS_LOG_ZERO, LOG_LOADING, '3D 모형 파일을 찾을 수 없습니다.']) expect(en(s), s).toMatch(/^[^가-힣]+$/);
  });
  it('지도 이름: 무너진 집 · 스캔 테스트 층', () => {
    expect(en('무너진 집 · 1층')).toBe('Collapsed House · Floor 1');
    expect(en('Floor 1 · Floor 2 · 스캔 테스트')).toBe('Floor 1 · Floor 2 · Scan Test');
    expect(mapName('무너진 집', 'en')).toBe('Collapsed House');
    expect(placeLabel({ site: { name: '무너진 집' }, building: { name: '무너진 집' }, floor: { name: '1층' } }, 'en')).toBe('Collapsed House · Floor 1');
  });
  it('혼잡 시간 title · 임무 일정 칸 실패 꼬리 · 타일 읽기 이름', () => {
    expect(en('아침 교대 06:30~07:00 · 저녁 교대 18:30~19:00')).toBe('Morning shift change 06:30~07:00 · Evening shift change 18:30~19:00');
    expect(en('F-A 교대 순찰 · 공정 C · D · 08:50~12:14 · 확정 · 실패 5 번')).toBe('F-A 교대 순찰 · 공정 C · D · 08:50~12:14 · Confirmed · failed 5 times');
    expect(en('K-02 타일')).toBe('K-02 tile');
    expect(en('로봇 타일')).toBe('Robot tiles');
  });
});

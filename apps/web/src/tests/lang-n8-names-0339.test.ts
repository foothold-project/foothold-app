// 장부 v2 N8 · Codex 검수 03:38: 영어 설정에서 씨앗 임무 이름이 쓰이는 자리마다 한글 0 (사용자가 지은 이름 · 사람 · 로봇 이름은 빼고)
import { describe, expect, it } from 'vitest';
import { en } from '../lang';

/** 12/07 공개 /scenarios 의 씨앗 시나리오 이름(큰 공장 · 경기장 · 지하 · 실험 현장) */
const SEED = [
  'F-A 교대 순찰 · 공정 C · D', 'F-B 탱크 마당 1 · 출하장 순찰', 'F-C 서편 순찰 · 공정 A · B 철골 계단 · 냉각탑', 'F-D 야간 순찰 · 주도로 · 창고',
  'F-E 가스 측정 · 공정 F 가스 설비 둘레', 'F-F 가스 측정 · 서편 탱크 마당 2 · 구형 저장 · 폐수', 'F-G 남측 창고 · 사무동 · 소방서 출입', 'F-H 가스 측정 · 공정 E · 변전소 둘레',
  'H-A 교대 순찰 · 가운데 두 통로', 'H-B 북쪽 설비 계기 점검', 'H-C 반응기 작업대 2 오르내림 · 남쪽 통로', 'H-D 야간 순찰 · 서쪽 벽 통로',
  'R-A 지붕 배관 한 바퀴', 'R-B 남 배관 건너 계단 앞 · 냉각탑', 'R-C 야간 순찰 · 계단실과 서쪽 길', 'A-1 전력 · 통신실 교대 순찰', 'A-2 상수 · 난방실 누수 순찰',
  'A-3 야간 순찰 · 출입구와 칸막이 문', 'B-1 E-2 구간 교대 순찰', 'B-2 야간 순찰 · 방화문 F-05', 'P-A 서측 공정 교대 순찰', 'P-B 남측 창고 · 정비 출입구 확인',
  'P-C 야간 순찰 · 서문 둘레', 'P-D 동측 탱크 · 발전 · 변전 순찰', 'P-E 가스 측정 · 서측 공장 1 · 5 · 6 · 9 · 11', 'P-F 가스 측정 · 동측 공장 8 · 13 · 3 · 4',
  'L-A 배관대 01 · 02 · 03 교대 순찰', 'L-B 배관대 01 계기 · 점군', 'L-C 야간 순찰 · 배관대 01 조명 구간', 'R-A/우회 저녁 교대 직전 · 북쪽 길 (18:35 경로 막힘)',
  'H-A/우회 점심 · 동서 통로 1 (11:55 경로 막힘)', '입구 → 시계 방향 세 방', '학습 지형 차례 넘기', '공정 순찰 A', '가스 점검', '게이지 읽기', '야간 순찰', '빈 공간 한 바퀴', '장애물 한 바퀴',
];
const HANGUL = /[가-힣]/;
/** 화면이 이름을 쓰는 꼴: 목록 제목 · 둘째 줄(앞 조각 빼고) · 후보 단추(제목 · 첫 위치) · 할 일 목록 aria · 경로 지도 aria */
const uses = (name: string) => {
  const body = name.replace(/^[A-Z]-[A-Z0-9]+(?:\/우회)? /, ''), ps = body.split(' · ');
  return [name, body, ps.slice(1).join(' · '), ps.slice(0, 2).join(' · '), `${name} 할 일`, `${body} 경로 · 1층 · 마당과 배관`, `${body} 경로 · 1층 · 마당과 배관 · 3D`]
    .filter((s) => HANGUL.test(s));
};

describe('영어 설정 씨앗 임무 이름 한글 0 (N8 · 03:39)', () => {
  it.each(SEED)('%s', (name) => {
    for (const s of uses(name)) { const out = en(s); expect(out, s).not.toBeNull(); expect(out!, s).not.toMatch(HANGUL); }
  });
  it('Codex 가 본 자리 그대로', () => {
    expect(en('Gas measurement · 공정 E')).toBe('Gas measurement · Process E');   // 후보 단추가 한 글로 그려지기 전 꼴도
    expect(en('가스 측정 · 공정 E')).toBe('Gas measurement · Process E');
    expect(en('F-H 가스 측정 · 공정 E · 변전소 둘레 할 일')).toBe('F-H Gas measurement · Process E · Substation perimeter tasks');
    expect(en('가스 측정 · 공정 E · 변전소 둘레 경로 · 1층 · 마당과 배관')).toBe('Gas measurement · Process E · Substation perimeter route · Floor 1 · Yard and Piping');
  });
});

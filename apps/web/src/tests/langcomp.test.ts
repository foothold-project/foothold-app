// 영어판 컴포넌트 글(11/29): 로봇 탭 · 지도 보기 · 지도 탭 · 기록 탭 · 폰 조종의 칩 · 띠 · 단추가 사전(lang.en.ts)을 탄다
import { describe, expect, it } from 'vitest';
import { en } from '../lang';

describe('컴포넌트 글 사전', () => {
  it('로봇 탭 칩 · 자세 글 · 단추', () => {
    const want: Record<string, string> = {
      '연결됨': 'Connected', '넘어짐 의심': 'Possible fall', '자세 모름': 'Pose unknown', '움직일 수 있음': 'Ready to move', '로봇 상세': 'Robot details',
      '연결 끊기': 'Disconnect', '로봇 삭제': 'Delete robot', '시뮬 탭 열기': 'Open Sim tab', '+ 새 로봇 추가': '+ Add new robot', '일어서는 중…': 'Standing up…',
      '조종 화면 열기 — 카메라·라이다·조작부': 'Open drive screen · camera · LiDAR · controls',
    };
    for (const [k, v] of Object.entries(want)) expect(en(k), k).toBe(v);
  });
  it('값이 섞인 글(규칙)', () => {
    expect(en('K-04 연결을 끊을까요? 연결 키가 폐기되고 진행 중인 조종은 정지·잠금됩니다. 다시 쓰려면 «새 로봇 추가»로 다시 연결합니다.')).toMatch(/^Disconnect K-04\?/);
    expect(en('K-04 로봇을 지울까요? 연결 키가 폐기되고 되돌릴 수 없습니다. 기록은 남습니다.')).toMatch(/^Delete robot K-04\?/);
    expect(en('큰 공장 · 초안')).toBe('큰 공장 · draft');   // 지도 이름은 그대로
    expect(en('창고 위에서 본 모습 · 눌러 시작 위치 고르기')).toBe('창고 top view · tap to pick a start point');
    expect(en('박OO(운영 관리자)')).toBe('박OO (Operator)');
  });
  it('새 영어 글에 긴 줄표 없음', () => {
    for (const k of ['조종 화면 열기 — 카메라·라이다·조작부', '— 가까움 빨강, 멀리 파랑, 검정은 거리 모름']) expect(en(k), k).not.toContain('—');
  });
});

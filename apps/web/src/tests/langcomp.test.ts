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
    expect(en('큰 공장 1층 · 마당과 배관 · 지도 2026-11-28')).toBe('큰 공장 1층 · 마당과 배관 · map 2026-11-28');
    expect(en('할 일 43 / 50 · 이동 중')).toBe('Task 43 / 50 · Moving');
    expect(en('할 일 2 / 4 · 3 번 지점으로 가는 중 · 남은 직선 약 330 m')).toBe('Task 2 / 4 · Heading to Point 3 · About 330 m straight-line left');
    expect(en('K-02 · 가스 점검 11/30 중')).toBe('K-02 · 가스 점검 11/30 running');
    expect(en('시뮬 · 공정 순찰 A 46/50 중')).toBe('Sim · 공정 순찰 A 46/50 running');
    expect(en('시뮬 · 큰 공장 1층')).toBe('Sim · 큰 공장 1층');
    expect(en('핫스팟으로 바꾸기')).toBe('Switch to hotspot');
    expect(en('시뮬 로봇 5')).toBe('Sim robot 5');
    expect(en('로봇 연결 모름')).toBe('Robot link unknown');
    expect(en('충전소 1 (정비동 옆) (마지막 위치)')).toBe('충전소 1 (정비동 옆) (last known)');
    expect(en('정비동 점검대 2 · 다시 연결 중')).toBe('정비동 점검대 2 · Reconnecting');
    expect(en('위치 12.5, -3.0 m (마지막 위치)')).toBe('Location 12.5, -3.0 m (last known)');
  });
  it('새 영어 글에 긴 줄표 없음', () => {
    for (const k of ['조종 화면 열기 — 카메라·라이다·조작부', '— 가까움 빨강, 멀리 파랑, 검정은 거리 모름']) expect(en(k), k).not.toContain('—');
  });
});

describe('안전 글 사전(정지 · 조종권 · 임무 제어)', () => {
  it('reviewer 낱말(05:13): 다시 시작 = Resume · 힘 빼기 = Damp · 수평 속도 = horizontal speed', () => {
    expect(en('다시 시작')).toBe('Resume');
    expect(en('다시 시작 확인')).toBe('Confirm resume');
    expect(en('힘 빼기')).toBe('Damp · go limp');
    expect(en('한 번 더 누르면 엎드려 힘을 뺍니다')).toBe('Press again to lie down and damp (go limp)');
    expect(en('수평 속도')).toBe('Horizontal speed');
    expect(en('먼저 «다시 시작»을 누르세요.')).toBe('Press «Resume» first.');
    expect(en('조종 → 다시 시작 뒤 키보드로 움직입니다')).not.toMatch(/Restart/);
  });
  it('정지 · 조종권 글은 뜻 그대로 영어로 · 긴 줄표 없음', () => {
    const want: Record<string, string> = {
      '조종권을 받았습니다. 잠금 해제 후 조종하세요.': 'You have control. Release the latch, then drive.',
      '정지 요청 실패 — 현장 확인': 'Stop request failed · check on site',
      '로봇 정지 확인 — 잠금·출력 0·수평 속도 0': 'Robot stop confirmed · latched · output 0 · horizontal speed 0',
      '현장에서 로봇을 직접 멈추세요.': 'Stop the robot directly on site.',
      '조종하는 사람 없음': 'No one driving', '조종 중(나)': 'Driving (me)', '엎드려 힘 빼기': 'Lie down · damp (go limp)',
      '일시정지하고 조종': 'Pause and drive',
    };
    for (const [k, v] of Object.entries(want)) expect(en(k), k).toBe(v);
    expect(en('박OO님 조종 중')).toBe('박OO is driving');
    expect(en('■ K-09 정지 요청됨 — 서버가 받았습니다. 로봇 확인을 기다립니다.')).toBe('■ Stop requested for K-09 · the server received it. Waiting for robot confirmation.');
    expect(en('해제 대기 · 로봇이 정지를 확인하면 풀립니다.')).toBe('Waiting to release · unlocks once the robot confirms stop.');
  });
});

// 영어판 컴포넌트 글(11/29): 로봇 탭 · 지도 보기 · 지도 탭 · 기록 탭 · 폰 조종의 칩 · 띠 · 단추가 사전(lang.en.ts)을 탄다
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import { setRobotNames } from '../lang.en';

describe('컴포넌트 글 사전', () => {
  it('로봇 탭 칩 · 자세 글 · 단추', () => {
    const want: Record<string, string> = {
      '연결됨': 'Connected', '넘어짐 의심': 'Possible fall', '자세 모름': 'Pose unknown', '움직일 수 있음': 'Ready to move', '로봇 상세': 'Robot details',
      '연결 끊기': 'Disconnect', '로봇 삭제': 'Delete robot', '시뮬 탭 열기': 'Open Sim tab', '+ 새 로봇 추가': '+ Add new robot', '일어서는 중…': 'Standing up…',
      '조종 화면 열기 · 카메라·라이다·조작부': 'Open drive screen · camera · LiDAR · controls',
    };
    for (const [k, v] of Object.entries(want)) expect(en(k), k).toBe(v);
  });
  it('값이 섞인 글(규칙)', () => {
    expect(en('K-04 연결을 끊을까요? 연결 키가 폐기되고 진행 중인 조종은 정지·잠금됩니다. 다시 쓰려면 새 로봇 추가로 다시 연결합니다.')).toMatch(/^Disconnect K-04\?/);
    expect(en('K-04 로봇을 지울까요? 연결 키가 폐기되고 되돌릴 수 없습니다. 기록은 남습니다.')).toMatch(/^Delete robot K-04\?/);
    expect(en('큰 공장 · 초안')).toBe('Large Factory · Draft');   // 내장 지도 이름
    expect(en('샘플 현장 · 초안')).toBe('샘플 현장 · draft');
    expect(en('창고 위에서 본 모습 · 눌러 시작 위치 고르기')).toBe('창고 top view · tap to pick a start point');
    expect(en('박OO(운영 관리자)')).toBe('박OO (Operator)');
    expect(en('큰 공장 1층 · 마당과 배관 · 지도 2026-11-28')).toBe('큰 공장 1층 · 마당과 배관 · map 2026-11-28');
    expect(en('할 일 43 / 50 · 이동 중')).toBe('Tasks 43 / 50 · Moving');
    expect(en('할 일 2 / 4 · 3 번 지점으로 가는 중 · 남은 직선 약 330 m')).toBe('Tasks 2 / 4 · Heading to Point 3 · About 330 m straight-line left');
    expect(en('K-02 · 가스 점검 11/30 중')).toBe('K-02 · 가스 점검 11/30 running');
    expect(en('시뮬 · 공정 순찰 A 46/50 중')).toBe('Sim · 공정 순찰 A 46/50 running');
    expect(en('시뮬 · 큰 공장 1층')).toBe('Sim · 큰 공장 1층');
    expect(en('핫스팟으로 바꾸기')).toBe('Switch to hotspot');
    expect(en('1 / 4 지점 가기 전에 서 있음')).toBe('Stopped before waypoint 1 / 4');
    expect(en('할 일 2 / 4 · 3 번 지점으로 가는 중 · 남은 직선 약 330 m · 다른 층 지점 더')).toBe('Tasks 2 / 4 · Heading to Point 3 · About 330 m straight-line left · more points on other floors');   // Codex P2 여러 층
    expect(en('시뮬 로봇 5')).toBe('Sim robot 5');
    expect(en('로봇 연결 모름')).toBe('Robot link unknown');
    expect(en('충전소 1 (정비동 옆) (마지막 위치)')).toBe('Charging station 1 (next to maintenance building) (last known)');   // 장부 v2 N8(12/07): 씨앗 자리 이름도 영어
    expect(en('정비동 점검대 2 · 다시 연결 중')).toBe('정비동 점검대 2 · Reconnecting');
    expect(en('위치 12.5, -3.0 m (마지막 위치)')).toBe('Location 12.5, -3.0 m (last known)');
  });
  it('새 영어 글에 긴 줄표 없음', () => {
    for (const k of ['조종 화면 열기 · 카메라·라이다·조작부', '깊이 카메라 · 가까움 빨강, 멀리 파랑, 검정은 거리 모름']) { expect(en(k), k).not.toBeNull(); expect(en(k), k).not.toContain('—'); }
  });
});

describe('안전 글 사전(정지 · 조종권 · 임무 제어)', () => {
  it('reviewer 낱말(05:13): 다시 시작 = Resume · 힘 빼기 = Damp · 수평 속도 = horizontal speed', () => {
    expect(en('다시 시작')).toBe('Resume');
    expect(en('다시 시작 확인')).toBe('Confirm resume');
    expect(en('힘 빼기')).toBe('Damp · go limp');
    expect(en('한 번 더 누르면 엎드려 힘을 뺍니다')).toBe('Press again to lie down and damp (go limp)');
    expect(en('수평 속도')).toBe('Horizontal speed');
    expect(en('먼저 다시 시작을 누르세요.')).toBe('Press Resume first.');
    expect(en('조종 → 다시 시작 뒤 키보드로 움직입니다')).not.toMatch(/Restart/);
  });
  it('정지 줄 완성 문장(stopLine · 사유 · 대체 경로)과 잠금 풀기 시간 초과 꼬리 둘(Codex P1 · P2)', () => {
    expect(en('정지 요청 실패 · 현장 확인 (서버 오류 503)')).toBe('Stop request failed · check on site (서버 오류 503)');
    expect(en('정지 접수 확인 못함 · 현장 확인 (시간 초과)')).toBe('Stop acceptance not confirmed · check on site (timed out)');
    expect(en('정지 요청 접수 · 로봇 정지 확인 대기')).toBe('Stop request accepted by server · waiting for robot stop confirmation');
    expect(en('정지 요청 접수(대체 경로) · 로봇 정지 확인 대기')).toBe('Stop request accepted by server (fallback path) · waiting for robot stop confirmation');
    // W59 · 팀장 12:01: 관문 닫힘 글을 정지 잠김 카드 글로 바꿈(이은 글 · 마디 모두 영어)
    expect(en('현장 승인이 꺼져 있어 앱 정지가 로봇에 닿지 않습니다. 멈출 때는 리모컨을 쓰세요.')).toBe('Site approval is off, so the app stop can\'t reach the robot. Use the remote to stop it.');
    expect(en('지금 로봇으로 보낼 길이 없습니다. 리모컨이나 현장에서 멈추세요.')).toBe('No way to reach the robot right now. Stop it with the remote or on site.');
    expect(en('연결이 끊겨 정지를 보내지 못했습니다. 다시 연결되면 로봇은 잠긴 상태로 시작합니다. 지금 멈춰야 하면 리모컨이나 현장에서 멈추세요.')).toBe('Disconnected, so the stop was not sent. When it reconnects the robot starts latched. If it must stop now, stop it with the remote or on site.');
    expect(en('미확인 · 로봇이 정지 확인을 못 해 잠금이 그대로입니다. 로봇이 완전히 멈췄는지(수직 흔들림 포함) 현장에서 확인한 뒤 다시 누르세요.')).toBe('Unconfirmed · the robot could not confirm the stop, so the latch stays. Check on site that the robot has fully stopped (including vertical sway), then press again.');
    expect(en('미확인 · 로봇이 정지 확인을 못 해 잠금이 그대로입니다. 로봇이 아직 움직임 · vx 0.2 m/s > 기준 0.05 m/s')).toBe('Unconfirmed · the robot could not confirm the stop, so the latch stays. Robot still moving · vx 0.2 m/s > limit 0.05 m/s');
    expect(en('해제 대기 · 로봇이 정지를 확인하면 풀립니다. 로봇이 아직 움직임')).toBe('Waiting to release · unlocks once the robot confirms stop. Robot still moving');
    expect(en('해제 대기 · 로봇이 정지를 확인하면 풀립니다. 정지 잠금 · 조종 시작으로 풀기')).toBe('Waiting to release · unlocks once the robot confirms stop. Stop lock · start driving to release');
    expect(en('미확인 · 로봇이 정지 확인을 못 해 잠금이 그대로입니다. 로봇이 잠금을 풀지 않음 · 현장에서 로봇 확인')).toBe('Unconfirmed · the robot could not confirm the stop, so the latch stays. Robot did not release the latch · check the robot on site');
  });
  it('정지 띠의 알려진 사유를 옮기고 이름 · 모르는 서버 글은 그대로 · 요청 뒤 끊김은 「stop request」(Codex 2 차)', () => {
    expect(en('▲ K-01 정지 요청을 보내지 못했습니다. 서버가 제시간에 답하지 않았습니다. 현장에서 직접 멈추세요.')).toBe('▲ Could not send stop to K-01. The server did not respond in time. Stop it on site directly.');
    setRobotNames(['K-01', 'K-02']);
    expect(en('▲ K-01 · K-02 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요. 사유: K-01 권한이 없습니다. 총괄 운영 관리자에게 문의하세요. · K-02 이 로봇을 조종할 권한이 없습니다. 총괄 운영 관리자에게 문의하세요.'))
      .toBe('▲ Could not send stop to K-01 · K-02. Stop it on site directly. Reason: K-01 No permission. Ask an admin. · K-02 You do not have permission to drive this robot. Ask an admin.');
    expect(en('▲ K-01 정지 요청을 보냈지만 서버 접수를 확인하지 못했습니다. 현장에서 직접 멈추세요. 사유: 알 수 없는 서버 글')).toBe('▲ Stop sent to K-01 but the server did not confirm it. Stop it on site directly. Reason: 알 수 없는 서버 글');
    expect(en('▲ K-01 정지 요청 뒤 로봇 연결이 끊겼습니다. 지금 상태는 알 수 없습니다. 현장을 확인하세요.')).toBe('▲ K-01 disconnected after the stop request. Current status unknown. Check on site.');
    setRobotNames([]);
  });
  it('정지 띠 사유: 알려진 로봇 이름일 때만 이름으로 두고, 모르는 첫 낱말은 이름으로 보지 않음(reviewer 05:34)', () => {
    setRobotNames(['K-01', 'Go2 X']);
    expect(en('▲ K-01 · Go2 X 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요. 사유: K-01 서버가 바쁩니다. 잠시 뒤 다시 누르세요. · Go2 X 서버가 제시간에 답하지 않았습니다.'))
      .toBe('▲ Could not send stop to K-01 · Go2 X. Stop it on site directly. Reason: K-01 The server is busy. Try again shortly. · Go2 X The server did not respond in time.');
    expect(en('▲ K-01 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요. 사유: 알수없는 서버가 바쁩니다. 잠시 뒤 다시 누르세요.'))
      .toBe('▲ Could not send stop to K-01. Stop it on site directly. Reason: 알수없는 서버가 바쁩니다. 잠시 뒤 다시 누르세요.');   // 이름이 아닌 첫 낱말을 떼어 반만 옮기지 않음
    setRobotNames([]);
  });
  it('묶음 정지 사유: 빈칸 든 이름(Site Robot)도 이름은 그대로 · 알려진 사유는 영어로(Codex 3 차 P2)', () => {
    setRobotNames(['Site Robot', 'K-01']);
    expect(en('▲ Site Robot · K-01 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요. 사유: Site Robot 이 로봇을 조종할 권한이 없습니다. 총괄 운영 관리자에게 문의하세요. · K-01 서버가 바쁩니다. 잠시 뒤 다시 누르세요.'))
      .toBe('▲ Could not send stop to Site Robot · K-01. Stop it on site directly. Reason: Site Robot You do not have permission to drive this robot. Ask an admin. · K-01 The server is busy. Try again shortly.');
    setRobotNames([]);
  });
  it('조종권 넘김 글: 구체 규칙이 먼저 · 영어 문장 그대로(Codex 3 차 P2)', () => {
    expect(en('총괄 Kim 님이 K-04 조종권을 요청했습니다')).toBe('Admin Kim requested control of K-04');
    expect(en('운영 관리자 Lee 님이 K-04 조종권을 요청했습니다')).toBe('Operator Lee requested control of K-04');
    expect(en('다른 사람 님이 K-04 조종권을 요청했습니다')).toBe('Someone requested control of K-04');
    expect(en('조종하는 사람님에게 요청했습니다. (12초)')).toBe('Requested from the driver. (12 s)');
    expect(en('박OO님에게 요청했습니다. (12초)')).toBe('Requested from 박OO. (12 s)');
    expect(en('박OO 님이 K-04 조종권을 요청했습니다')).toBe('박OO requested control of K-04');
  });
  it('시뮬 지도 옆칸 「시나리오 n」 은 수 · 이름 붙은 시나리오는 그대로(Codex 3 차 P3)', () => {
    expect(en('시나리오 3')).toBe('3 scenarios');
    expect(en('시나리오 1')).toBe('1 scenario');
  });
  it('정지 띠 사유: 「 · 」 가 든 알려진 사유는 쪼개지 않고 통째로(— → · 뒤 · reviewer 06:00)', () => {
    expect(en('▲ K-01 정지 요청을 보내지 못했습니다. 현장에서 직접 멈추세요. 사유: 로봇 연결 정보 변경 · 이동 잠김'))
      .toBe('▲ Could not send stop to K-01. Stop it on site directly. Reason: Robot link info changed · motion latched');
  });
  it('지도 가지 새 틀 글(차이 목록 단추 · 지하 층 이름 · 지도 탭 → 임무 없음 안내)', () => {
    expect(en('차이 목록 보기 (4)')).toBe('Show changes (4)');
    expect(en('지하 1층')).toBe('Basement 1'); expect(en('지하 12층')).toBe('Basement 12');
    expect(en('1층 첫 임무를 만든 뒤 모의 실행하세요')).toBe('Floor 1: make the first mission, then simulate');
    expect(en('지하 2층 첫 임무를 만든 뒤 모의 실행하세요')).toBe('Basement 2: make the first mission, then simulate');
  });
  it('지도 탭 D13 · D15 틀 글(지도 가지 합치기 전 · 규칙만)', () => {
    expect(en('본동 에 층')).toBe('Floor in 본동');
    expect(en('새 공장 1층 를 추가했습니다. 「지도 스캔」 으로 지도를 만듭니다.')).toBe('Added 새 공장 1층. Press Map scan to make its map.');
    expect(en('격자 맞춤 (0.25 m)')).toBe('Snap to grid (0.25 m)'); expect(en('격자 0.1 m')).toBe('Grid 0.1 m');
    expect(en('넓이 1,234 m² · 둘레 3.4 m')).toBe('Area 1,234 m² · Perimeter 3.4 m'); expect(en('길이 2.0 m')).toBe('Length 2.0 m');
    expect(en('편집한 내용을 모두 버리고 원본(v2)으로 되돌릴까요? 되돌린 뒤에도 Ctrl+Z 로 돌아옵니다.')).toBe('Discard all edits and revert to the original (v2)? You can still undo it with Ctrl+Z.');
    expect(en('앞 카메라 · 멈춤')).toBe('Front camera · Paused');
  });
  it('조종 칸 D8 글(W2 9806f48c 합친 뒤)', () => {
    expect(en('작은 칸 바꾸기 · 1 카메라 · 2 라이다 · 3 깊이 · 4 지도 · 작은 칸을 누르면 큰 칸과 맞바꿈')).toBe('Switch the small view · 1 Camera · 2 LiDAR · 3 Depth · 4 Map · click the small view to swap it with the main view');   // W114 지도 맨 끝
    expect(en('Shift + 1 ~ 4 걷기 모드')).toBe('Shift + 1 ~ 4 walking mode');
    expect(en('W ↑ 앞 · S ↓ 뒤 · ← → 옆걸음 · 앞과 A 또는 D 를 같이 누르면 앞으로 가며 돕니다')).toBe('W ↑ forward · S ↓ back · ← → strafe · hold forward with A or D to turn while moving forward');
    expect(en('W S 위 아래 좌 우 이동 · A D 돌기 · Space 정지 · 1~4 작은 칸 · Shift 1~4 모드')).toBe('W S Up Down Left Right move · A D turn · Space stop · 1~4 small view · Shift 1~4 mode');   // W95 GUARD 5: 두 곳 같은 글
    expect(en('그 자리에서 조종과 동작이 다시 켜집니다. 주변에 사람이 없는지 보세요.')).toBe('Driving and actions turn back on where it stands. Check that no one is nearby.');
    expect(en('Go2-7 정지 잠금을 풀고 조종을 시작할까요?')).toBe('Release the stop lock on Go2-7 and start driving?');
    expect(en('풀고 조종 시작')).toBe('Release and drive');
    for (const k of ['이동', '회전', '앞 카메라', '제자리 돌기']) expect(en(k), k).not.toBeNull();
  });
  it('규칙 겹침 정리(reviewer · Codex 4 차): 구체 규칙 먼저 · 같은 뜻 한 낱말 · 이름 대소문자 그대로', () => {
    expect(en('3번 지점: 옛 판 임무 · 할 일을 다시 고른 뒤 저장하세요.')).toBe('Point 3: old mission version · pick the tasks again and save.');
    expect(en('3번 지점 지우기')).toBe('Remove point 3');
    expect(en('2번 지점 편집')).toBe('Edit point 2');
    expect(en('장소 고치기')).toBe('Edit places');
    expect(en('감속 구역 A → 접근 금지 구역 A')).toBe('Slow zone A → No-go zone A');
    expect(en('판 3')).toBe('v3');
    expect(en('본관 2층 · 판 2 → 판 3')).toBe('본관 2층 · v2 → v3');
    expect(en('되돌리지 못했습니다. 서버가 바쁩니다. 잠시 뒤 다시 누르세요.')).toBe('Could not revert. The server is busy. Try again shortly.');
    expect(en('출입증 12초 남음 · 만료되면 로봇이 멈추고 조종권이 비워집니다. 새 출입증으로 다시 연결하세요.')).toBe('Pass expires in 12 s · when it expires the robot stops and control is cleared. Reconnect with a new pass.');
    expect(en('미확인 · 로봇이 정지 확인을 못 해 잠금이 그대로입니다. 로봇이 완전히 멈췄는지(수직 흔들림 포함) 현장에서 확인한 뒤 다시 누르세요.')).toMatch(/^Unconfirmed · the robot could not confirm the stop, so the latch stays\. [^가-힣]+$/);
    expect(en('남은 시간 12초')).toBe('Time left 12 s');
    expect(en('순서도 바뀜 (1번째 → 3번째)')).toBe('order changed too (#1 → #3)');
    expect(en('K-01 외 2 대 조종 중')).toBe('Driving K-01 +2');
    expect(en('할 일 3 / 5')).toBe('Tasks 3 / 5');
    expect(en('Go2-A을 받지 못했습니다 · 서버 연결을 확인한 뒤 다시 여세요.')).toBe('Could not load Go2-A · check the server connection and reopen.');
  });
  it('정지 · 조종권 글은 뜻 그대로 영어로 · 긴 줄표 없음', () => {
    const want: Record<string, string> = {
      '조종권을 받았습니다. 잠금 해제 후 조종하세요.': 'You have control. Release the latch, then drive.',
      '정지 요청 실패 · 현장 확인': 'Stop request failed · check on site',
      '로봇 정지 확인 · 잠금·출력 0·수평 속도 0': 'Robot stop confirmed · latched · output 0 · horizontal speed 0',
      '현장에서 로봇을 직접 멈추세요.': 'Stop the robot directly on site.',
      '조종하는 사람 없음': 'No one driving', '조종 중(나)': 'Driving (me)', '엎드려 힘 빼기': 'Lie down · damp (go limp)',
      '일시정지하고 조종': 'Pause and drive',
    };
    for (const [k, v] of Object.entries(want)) expect(en(k), k).toBe(v);
    expect(en('박OO님 조종 중')).toBe('박OO is driving');
    expect(en('■ K-09 정지 요청됨 · 서버가 받았습니다. 로봇 확인을 기다립니다.')).toBe('■ Stop requested for K-09 · the server received it. Waiting for robot confirmation.');
    expect(en('해제 대기 · 로봇이 정지를 확인하면 풀립니다.')).toBe('Waiting to release · unlocks once the robot confirms stop.');
  });
});

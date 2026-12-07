"""12/06 19:49 ~ 19:58 실기 순정 행동 명령 결함 재현 (GO2X-INPLACE-1922 8 절 · 8-2). 가짜 표본 · 가짜 시계만, 로봇 없음."""
from test_voice_gait_cues import rig as cue_rig, said
from foothold_agent.go2_direct.actions import finished, settled
from foothold_agent.voice.runner import POSE_NO_WAIT_S

STANDING = dict(state='STANDING', still=False, settled=True, sequence=10, motion_state=100)


def test_standing_body_still_is_enough_to_start():
    # 결함 1 · 3: Sports 로 서 있는 몸은 관절 떨림으로 still 이 늘 거짓 → 앉기 · 엎드리기 MOVING, 일어서기 확인 시간 초과
    assert settled(STANDING)
    assert not settled(dict(STANDING, settled=False))
    assert settled(dict(state='LYING', still=True))


def test_gesture_is_done_when_factory_returns_to_walking_state():
    # 결함 2 · 1: 기지개 · 악수 · 하트 뒤 60 초 BUSY (act-sit-no · act-greet-no). 걸음 상태 (100 · 2010) 로 돌아와 멈추면 끝
    assert finished(STANDING, 5)
    assert finished(dict(STANDING, motion_state=2010), 5)
    assert not finished(dict(STANDING, motion_state=1013), 5)          # 동작 뒤 다시 서는 중
    assert not finished(STANDING, 10)                                  # 접수 뒤 새 표본이 아님
    assert not finished(dict(STANDING, settled=False), 5)              # 아직 움직임
    assert finished(dict(state='SITTING', still=True, sequence=11, motion_state=1007), 5)


def test_pose_failure_is_not_spoken_when_body_reached_the_pose(tmp_path):
    # 결함 3: 엎드리기 성공 (height 0.07) 인데 act-lie-no · 일어서기 성공인데 act-stand-no
    r, played, run = cue_rig(tmp_path)
    run(1, 'sport', stand='up')
    run(0.3, 'sport', posture=('p1', 'stand_down', 'RUNNING', 'STARTED'), stand='up')
    run(0.3, 'sport', posture=('p1', 'stand_down', 'FAILED', 'TIMEOUT'), stand='up')
    run(1.0, 'sport', posture=('p1', 'stand_down', 'FAILED', 'TIMEOUT'), stand='down')
    run(POSE_NO_WAIT_S + 1, 'sport', posture=('p1', 'stand_down', 'FAILED', 'TIMEOUT'), stand='down')
    assert 'act-no' not in said(played)
    # 이미 서 있는데 일어서기 (WRONG_POSTURE): 못 함 말 없음
    run(0.3, 'sport', posture=('p2', 'stand_up', 'REJECTED', 'WRONG_POSTURE'), stand='up')
    run(POSE_NO_WAIT_S + 1, 'sport', posture=('p2', 'stand_up', 'REJECTED', 'WRONG_POSTURE'), stand='up')
    assert 'act-no' not in said(played)


def test_pose_failure_is_spoken_when_body_did_not_move(tmp_path):
    r, played, run = cue_rig(tmp_path)
    run(1, 'sport', stand='up')
    run(0.3, 'sport', posture=('p1', 'stand_down', 'REJECTED', 'MOVING'), stand='up')
    run(POSE_NO_WAIT_S + 1, 'sport', posture=('p1', 'stand_down', 'REJECTED', 'MOVING'), stand='up')
    assert said(played) == ['act-no']


def test_lie_failure_is_spoken_when_body_stays_sitting(tmp_path):
    # Codex ROBOT3: 1007 앉은 채 엎드리기 FAILED/TIMEOUT (3104) 에 음성 0 건. 'down' 은 앉음도 포함하므로 앉음이면 못 함 말을 낸다
    r, played, run = cue_rig(tmp_path)
    run(1, 'sport', stand='down', sitting=True)
    run(0.3, 'sport', posture=('p1', 'stand_down', 'FAILED', 'TIMEOUT'), stand='down', sitting=True)
    run(POSE_NO_WAIT_S + 1, 'sport', posture=('p1', 'stand_down', 'FAILED', 'TIMEOUT'), stand='down', sitting=True)
    assert said(played) == ['act-no']


def test_gesture_timeout_is_not_spoken_when_body_acted(tmp_path):
    # 12/07 21:03 ~ 21:05 실기 (owner-test-2101 CAUSE 1): 악수 · 하트 · 인사 몸은 했는데 SDK 회신 3104 (TIMEOUT) 로
    # 「지금은 동작을 할 수 없습니다. 로봇이 수신할 수 없습니다」. 순정 동작 코드 (1006 · 1013) 가 보이면 못 함 말 없음
    r, played, run = cue_rig(tmp_path)
    run(1, 'sport', stand='up', motion=100)
    run(0.3, 'sport', action=('a1', 'Hello', 'RUNNING', 'STARTED'), stand='up', motion=1006)
    run(0.3, 'sport', action=('a1', 'Hello', 'FAILED', 'TIMEOUT'), stand='up', motion=1013)
    run(POSE_NO_WAIT_S + 1, 'sport', action=('a1', 'Hello', 'FAILED', 'TIMEOUT'), stand='up', motion=100)
    assert 'act-no' not in said(played)
    # 몸이 그대로 (걸음 상태 100 만) 면 시간 초과도 못 함 말 (기다린 뒤)
    run(5, 'sport', action=('a1', 'Hello', 'FAILED', 'TIMEOUT'), stand='up', motion=100)
    run(0.3, 'sport', action=('a2', 'Heart', 'FAILED', 'TIMEOUT'), stand='up', motion=100)
    assert 'act-no' not in said(played)   # 아직 기다리는 중
    run(POSE_NO_WAIT_S + 1, 'sport', action=('a2', 'Heart', 'FAILED', 'TIMEOUT'), stand='up', motion=100)
    assert said(played) == ['act-no']


def test_gesture_timeout_after_previous_gesture_motion_is_still_spoken(tmp_path):
    # Codex VERIFY-2101: 앞 악수의 동작 (1006 → 1013) 이 끝난 뒤 인사가 TIMEOUT 이고 몸은 100 그대로면 못 함 1 번 (r3 와 같음).
    # 이 요청 결과를 본 뒤 동작 코드로 **바뀐** 것만 몸이 한 것으로 본다.
    from test_voice_gait_cues import rig, said
    from foothold_agent.voice.runner import POSE_NO_WAIT_S
    r, played, run = rig(tmp_path)
    run(1.0, 'sport', stand='up', motion=100)
    run(0.3, 'sport', action=('prev', 'Hello', 'RUNNING', 'STARTED'), stand='up', motion=1006)
    run(0.2, 'sport', action=('prev', 'Hello', 'SUCCEEDED', 'DONE'), stand='up', motion=1013)
    run(0.3, 'sport', action=('target', 'Greet', 'FAILED', 'TIMEOUT'), stand='up', motion=100)
    run(POSE_NO_WAIT_S + 0.5, 'sport', action=('target', 'Greet', 'FAILED', 'TIMEOUT'), stand='up', motion=100)
    assert said(played).count('act-no') == 1
    r.close()

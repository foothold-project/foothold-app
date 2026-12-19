"""12/03 20:36 Go2 X 「조종 시작」 STOP_CONFIRM_FAILED: 정지 확인은 자세 · 순정 상태값을 보지 않는다.

앱 움직임 명령 0 · 몸 정지 · 리모컨 손 안 씀이면 서 있든 (1002 · 2006 포함) 엎드려 있든 확인이고, 서버 stop_ref 를
그대로 돌려준다. 리모컨 막대 · 키가 지금 쓰이는 중일 때만 미루고 까닭 (remote_active) 을 돌려준다.
합성 표본만, SDK · DDS · 로봇 없음.
"""
import logging

import pytest

from test_go2_feedback import low, sport
from test_go2_posture import rig
from test_go2_remote_priority import packet


def handset(session, tick, data, **values):
    message = low(tick)
    message.wireless_remote = data
    session.feedback.lowstate(message)
    session.feedback.sportmodestate(sport(tick, **values))


@pytest.mark.parametrize('motion_state', [1002, 2006])
def test_remote_raised_standing_confirms_and_unlocks(motion_state):
    # 리모컨으로 세운 뒤 남은 상태값: 막대 · 키를 안 잡으면 걷기 (walkable) 도 열리고 (팀장 12/04 13:08), 정지 확인 · 풀기는 된다.
    clock, sink, _, _, session, client, measured, frame = rig(0)
    frame('stop', stop_ref=42)
    assert session._state()['stop_ref'] == 0  # 새 STOP 뒤 새 표본 전
    measured(0, body_height=.32, error_code=motion_state)
    posture = session.feedback.posture_snapshot()
    assert posture['state'] == 'STANDING' and posture['walkable']
    assert session.core.st['stop_requested'] is True
    state = session._state()
    assert state['stop_ref'] == 42
    assert state['stop_confirm']['confirmed'] is True and state['stop_confirm']['reason'] == 'none'
    assert state['stop_confirm']['motion_state'] == motion_state
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured(0, body_height=.32, error_code=motion_state)
    assert not session.core.latch and not sink.latched
    # 풀린 뒤 손 뗌 한 번이면 앱 걸음이 열린다 (선 자세 · 리모컨 막대 · 키 활동 없음, 팀장 12/04 13:08)
    frame('cmd', lease_id='fake-lease', seq=1, axes=[0., 0., 0.])
    frame('cmd', lease_id='fake-lease', seq=2, axes=[1.5, 0., 0.])
    assert session.core.intent == (1.5, 0., 0.)


def test_lying_1001_confirms_and_returns_server_stop_ref():
    clock, sink, _, _, session, _, measured, frame = rig(0)
    frame('stop', stop_ref=7)
    for _ in range(8):   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
        clock.value += .05
        measured(0, body_height=.08, error_code=1001)
    assert session.feedback.posture_snapshot()['state'] == 'LYING'
    assert session.core.st['stop_requested'] is True
    assert session._state()['stop_ref'] == 7
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured(0, body_height=.08, error_code=1001)
    assert not session.core.latch and not sink.latched


def test_handset_in_use_defers_then_confirms(caplog):
    caplog.set_level(logging.WARNING)
    clock, sink, _, _, session, client, _, frame = rig(0)
    frame('stop', stop_ref=42)
    handset(session, 100, packet(lx=.5), body_height=.32, error_code=2006)
    session.feedback.consume(client)
    state = session._state()
    assert session.core.st['stop_requested'] is False
    assert state['stop_ref'] == 0
    assert state['stop_confirm']['reason'] == 'remote_active' and state['stop_confirm']['remote'] is True
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    assert session.core.latch and sink.latched  # 리모컨이 이긴다: 앱 풀기는 미룸
    # 손을 뗀 뒤 hold (0.5 s) 가 지나면 같은 자세 · 상태값에서 확인된다
    for tick in range(101, 113):
        clock.value += .05
        handset(session, tick, packet(), body_height=.32, error_code=2006)
        session.feedback.consume(client)
        sink.drain()
    state = session._state()
    assert state['stop_confirm']['confirmed'] is True and state['stop_ref'] == 42
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_STOP_CONFIRM')]
    assert any('reason=remote_active' in line and 'remote=True' in line and 'server_stop_ref=42' in line
               for line in lines)
    assert any('confirmed=True' in line and 'posture=STANDING' in line and 'motion_state=2006' in line
               and 'stop_ref=42' in line for line in lines)


def test_moving_body_defers_with_reason():
    _, _, _, _, session, _, measured, frame = rig(0)
    frame('stop', stop_ref=42)
    measured(0, body_height=.32, error_code=2006, velocity=(.3, 0., 0.))
    state = session._state()
    assert session.core.st['stop_requested'] is False
    assert state['stop_ref'] == 0 and state['stop_confirm']['reason'] == 'body_moving'


def test_server_stop_ref_round_trip_needs_new_sample_per_stop():
    clock, _, _, _, session, _, measured, frame = rig(0)
    frame('stop', stop_ref=42)
    measured(0, body_height=.32, error_code=1002)
    assert session._state()['stop_ref'] == 42
    frame('stop', stop_ref=43)  # 「조종 시작」 이 새 STOP 을 보냄
    assert session._state()['stop_ref'] == 0
    assert session._state()['stop_confirm']['reason'] == 'awaiting_sample'
    measured(0, body_height=.32, error_code=1002)
    assert session._state()['stop_ref'] == 43
    clock.value += 1.001  # 지난 표본은 지금 정지가 아니다
    assert session._state()['stop_ref'] == 0

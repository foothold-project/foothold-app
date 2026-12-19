"""Codex 12/06 05:51 막음 고침 시험: 낮은 자세 떨림의 정지 확인 · 기동 잠금 위 사람 STOP 원인 이름."""
from foothold_agent.safety.core import Core
from test_go2_feedback import low, sport
from test_go2_server_drive import rig
from test_go2x_sitting import SIT_Q, SIT_RPY


def _replay(now, sink, session, client, frame, seq, *, sitting, jitter=.155):
    now.value += .05
    msg = low(seq, q=SIT_Q, rpy=SIT_RPY) if sitting else low(seq)
    for joint in (4, 6, 10):
        msg.motor_state[joint].dq = jitter
    session.feedback.lowstate(msg)
    session.feedback.sportmodestate(sport(seq, body_height=.33, error_code=1007 if sitting else 0))
    session.feedback.consume(client)
    frame('ping')
    sink.check_watchdog()
    sink.drain()


def test_sitting_joint_jitter_confirms_stop_and_internal_latch_releases():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    for seq in range(200, 230):
        _replay(now, sink, session, client, frame, seq, sitting=True)
    assert session.feedback.posture_snapshot()['state'] == 'SITTING'
    assert not session.feedback._low['still'], '관절 떨림은 그대로'
    session.core.stop('local feedback unavailable', cause='identity_unavailable')
    for seq in range(230, 330):
        _replay(now, sink, session, client, frame, seq, sitting=True)
    assert not session.core.latch and not sink.latched and session._state()['latched'] is False
    assert not any(name == 'StopMove' for name, _ in normal.calls + emergency.calls)


def test_standing_joint_jitter_still_blocks_stop_confirm():
    # 서 있는 몸: 12/09 부터 균형 흔들림 (관절 평균 STAND_SWAY_DQ_MAX 0.20 안 · 0.155 포함) 은 정지 확인
    # (test_go2_stop_confirm_standing_sway_1209). 그 위 관절 속도 (0.25) 는 그대로 정지 확인이 서지 않고 잠금이 남는다.
    now, sink, normal, emergency, session, client, measured, frame = rig()
    for seq in range(200, 230):
        _replay(now, sink, session, client, frame, seq, sitting=False, jitter=.25)
    assert session.feedback.posture_snapshot()['state'] == 'STANDING'
    session.core.stop('local feedback unavailable', cause='identity_unavailable')
    for seq in range(230, 280):
        _replay(now, sink, session, client, frame, seq, sitting=False, jitter=.25)
    assert session.core.latch
    assert not session.feedback.stop_confirmed_now()
    assert session._state()['stop_confirm']['reason'] in ('body_moving', 'body_settling')


def test_human_stop_over_startup_latch_reports_user_stop():
    core = Core()
    core.stop('startup', cause='startup')
    assert core.latch_cause == 'startup'
    core.stop('user', cause='user_stop')
    assert core.latch_cause == 'user_stop' and core.human_latch
    core.stop('later', cause='connection_changed')
    assert core.latch_cause == 'user_stop', '사람 STOP 원인은 뒤 안쪽 잠금으로 덮지 않는다'

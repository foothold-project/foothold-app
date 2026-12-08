"""Go2 X seated posture from synthetic receipts only (no SDK, DDS or robot).

Seated sample measured on the real Go2 X 2026-11-30 12:19 (8830 state socket,
stock remote sit): sport mode 0, body height .33 m, pitch -.88 rad, rear thigh
about 2.04 rad, rear calf about -2.81 rad. Front leg values were not recorded;
the stand values below are an assumption that does not affect the rule.
"""
import pytest

from foothold_agent.go2_direct.feedback import Feedback
from test_go2_actions import send
from test_go2_feedback import STAND_Q, fixture, low, sport
from test_go2_gait import gait, rig as gait_rig
from test_go2_posture import request, rig

FRONT = (0., .67, -1.3)
SIT_Q = FRONT * 2 + (0., 2.04, -2.81) * 2
LIE_Q = (0., 1.36, -2.65) * 4  # Unitree go2_stand_example stand-down target
SIT_RPY = (0., -.88, 0.)


def seat(feedback, tick, q=SIT_Q, rpy=SIT_RPY, **values):
    feedback.lowstate(low(tick, q=q, rpy=rpy))
    feedback.sportmodestate(sport(tick, **dict(dict(mode=0, body_height=.33), **values)))


def test_measured_seated_sample_is_sitting_never_walkable():
    now, _, feedback, hub, states = fixture()
    for tick in range(1, 9):   # 앉음 · 엎드림 정지 확인은 Sport 몸 정지 0.3 s 유지 뒤 (12/06 Codex CTLMATRIX2)
        now.value += .05
        seat(feedback, tick)
        posture = feedback.posture_snapshot()
        assert posture['state'] == 'SITTING' and not posture['walkable']
        assert posture['sitting_settled']
        assert not feedback.consume(hub) and not states[-1]['policy_running']
    assert states[-1]['stop_requested'] is True  # 앉아 멈춘 몸은 정지 확인 (12/03 20:45)
    assert 'legs' in feedback.lock_evidence['feedback_failed'].split(',')
    assert not feedback.healthy()


def test_normal_stand_stays_standing_and_walkable():
    _, _, feedback, hub, _ = fixture()
    feedback.lowstate(low(1))
    feedback.sportmodestate(sport(1, mode=1, body_height=.32))
    posture = feedback.posture_snapshot()
    assert posture['state'] == 'STANDING' and posture['walkable']
    assert feedback.consume(hub) and feedback.healthy()


def test_lying_stays_lying():
    _, _, feedback, _, _ = fixture()
    seat(feedback, 1, q=LIE_Q, rpy=(0., 0., 0.), body_height=.07, error_code=1002)
    posture = feedback.posture_snapshot()
    assert posture['state'] == 'LYING' and not posture['walkable']


@pytest.mark.parametrize('pitch', [-.349, 0., .349])
def test_folded_rear_without_seated_pitch_is_not_standing(pitch):
    _, _, feedback, hub, _ = fixture()
    seat(feedback, 1, rpy=(0., pitch, 0.))
    posture = feedback.posture_snapshot()
    assert posture['state'] == 'UNKNOWN' and not posture['walkable']
    assert not feedback.consume(hub)


@pytest.mark.parametrize('leg', [8, 11])
def test_one_rear_calf_folded_blocks_standing(leg):
    q = list(STAND_Q)
    q[leg] = -2.30
    _, _, feedback, hub, _ = fixture()
    seat(feedback, 1, q=q, rpy=(0., 0., 0.), body_height=.30)
    assert feedback.posture_snapshot()['state'] != 'STANDING'
    assert not feedback.consume(hub)


def test_missing_joint_angles_never_standing():
    _, _, feedback, hub, _ = fixture()
    message = low(1)
    message.motor_state[7].q = float('nan')
    feedback.lowstate(message)
    feedback.sportmodestate(sport(1, mode=1, body_height=.32))
    assert feedback.posture_snapshot()['state'] == 'UNKNOWN'
    assert not feedback.consume(hub)


def test_seated_pitch_threshold_is_both_signs():
    _, _, feedback, _, _ = fixture()
    seat(feedback, 1, rpy=(0., .35, 0.))
    assert feedback.posture_snapshot()['state'] == 'SITTING'


@pytest.mark.parametrize('values', [dict(progress=1.), dict(mode=8), dict(mode=6), dict(mode=5)])
def test_seated_pose_during_transition_or_other_modes_is_not_sitting(values):
    _, _, feedback, _, _ = fixture()
    seat(feedback, 1, **values)
    posture = feedback.posture_snapshot()
    assert posture['state'] != 'SITTING' and not posture['walkable']


def test_journal_readiness_names_folded_legs():
    _, _, feedback, hub, _ = fixture()
    seat(feedback, 1)
    feedback.consume(hub)
    assert Feedback.journal_readiness(feedback.now(), feedback.lock_evidence) == 'legs'


def seated_rig(make=rig):
    r = make(0)
    session = r[4]
    seat(session.feedback, 500)
    session.feedback.consume(r[5])
    assert session.feedback.posture_snapshot()['state'] == 'SITTING'
    return r


def test_seated_gait_rises_first_never_classic_walk_while_seated():
    # 12/08 결함 5: 앉음에서 걸음 바꾸기는 거절하지 않고 RiseSit 를 먼저. 앉은 채 ClassicWalk 는 부르지 않는다
    _, sink, normal, _, _, _, _, frame = seated_rig(gait_rig)
    normal.RiseSit = lambda: normal.calls.append(('RiseSit', ())) or 0
    normal.ClassicWalk = lambda value: pytest.fail('must not invoke while seated')
    gait(frame, 'classic')
    sink.drain(); sink.drain()
    assert [name for name, _ in normal.calls if name not in ('Move', 'StopMove')] == ['RiseSit']
    assert sink.gait_result['status'] != 'REJECTED'


def test_seated_stand_down_action_rises_first_like_the_posture_request():
    # Codex 12/08 막음 2: 앱 동작 「StandDown」 이 앉음에서 RiseSit 없이 바로 StandDown SDK 를 불렀다 (posture stand_down 은 PREPARING)
    _, sink, normal, _, _, _, _, frame = seated_rig()
    normal.RiseSit = lambda: normal.calls.append(('RiseSit', ())) or 0
    normal.StandDown = lambda: pytest.fail('must not invoke while seated')
    send(frame, 'StandDown')
    sink.drain(); sink.drain()
    assert [name for name, _ in normal.calls if name not in ('Move', 'StopMove')] == ['RiseSit']
    r = sink.actions.result
    assert not (r['request_id'] == 'request' and r['status'] == 'SUCCEEDED')   # 사용자 StandDown 은 일어선 뒤 차례


# Hello 등 앱 보여 주는 동작은 RiseSit 뒤에 한다 (팀장 12/01 00:09 · test_go2_chain). 위험 동작 · 앉기는 그대로 막는다.
@pytest.mark.parametrize('action', ['FrontFlip', 'Sit'])
def test_seated_blocks_motion_actions(action):
    _, sink, normal, _, _, _, _, frame = seated_rig()
    setattr(normal, action, lambda *a: pytest.fail('must not invoke'))
    send(frame, action)
    assert sink.actions.result['code'] == 'STANDING_REQUIRED'


def test_seated_allows_rise_sit_like_stock_sit():
    _, sink, normal, _, _, _, _, frame = seated_rig()
    calls = []
    normal.RiseSit = lambda: calls.append('RiseSit') or 0
    send(frame, 'RiseSit')
    sink.drain(); sink.drain()
    assert calls == ['RiseSit']


@pytest.mark.parametrize('action', ['stand_up', 'stand_down'])
def test_seated_posture_requests_rise_sit_first_never_posture_rpc_while_seated(action):
    # 팀장 12/01 00:09: 거절 대신 RiseSit 를 먼저 (test_go2_chain). 앉은 채로 StandUp · StandDown 은 부르지 않는다.
    _, sink, normal, _, _, _, _, frame = seated_rig()
    normal.RiseSit = lambda: normal.calls.append(('RiseSit', ())) or 0
    request(frame, action)
    assert sink.posture_result['code'] == 'PREPARING'
    sink.drain(); sink.drain()
    assert [name for name, _ in normal.calls if name not in ('Move', 'StopMove')] == ['RiseSit']


def test_seated_drive_command_never_moves():
    _, sink, normal, emergency, session, client, _, frame = seated_rig()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    seat(session.feedback, 501)
    assert not session.feedback.consume(client)
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.])
    sink.drain()
    assert all(name != 'Move' or args == (0., 0., 0.) for name, args in normal.calls + emergency.calls)


def test_seated_still_stop_is_confirmed_like_stock_sit():
    clock, sink, _, _, session, client, _, frame = rig(0)
    frame('stop', stop_ref=42)
    for tick in range(600, 608):   # 앉음 · 엎드림 정지 확인은 Sport 몸 정지 0.3 s 유지 뒤 (12/06 Codex CTLMATRIX2)
        clock.value += .05
        seat(session.feedback, tick)
        assert not session.feedback.consume(client)
    assert session.core.st['stop_requested'] is True
    assert session._state()['stop_ref'] == 42
    assert sink.latched and session.core.latch


def test_seated_stand_down_waits_for_the_body_to_stand_after_rise_sit():
    # Codex 12/08 15:08 막음 2: RiseSit 이 0 을 돌려줘도 몸이 계속 앉아 있으면 StandDown 을 내지 않고, 시한 뒤 실패 (거짓 성공 없음)
    from foothold_agent.go2_direct.chain import STEP_S
    clock, sink, normal, _, session, client, _, frame = seated_rig()
    normal.RiseSit = lambda: normal.calls.append(('RiseSit', ())) or 0
    normal.StandDown = lambda: normal.calls.append(('StandDown', ())) or 0
    send(frame, 'StandDown')
    n = 600
    for _ in range(int(STEP_S * 10) + 30):
        clock.value += .1
        n += 1
        seat(session.feedback, n)
        session.feedback.consume(client)
        frame('ping'); sink.drain()
    assert [name for name, _ in normal.calls if name not in ('Move', 'StopMove')] == ['RiseSit']
    r = sink.actions.result
    assert r['request_id'] == 'request' and r['status'] == 'FAILED' and r['code'] == 'PREP_TIMEOUT', r

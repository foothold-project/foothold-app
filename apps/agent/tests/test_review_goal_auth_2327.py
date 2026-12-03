import pytest

from test_go2_feedback import low, sport
from test_go2_goal import GID, g, goal
from test_go2_remote_priority import packet
from test_go2_remote_quiet import rig
from test_go2_server_drive import rig as drive_rig


def test_ping_only_does_not_keep_manual_motion_alive_past_deadman():
    now, sink, normal, _, session, client, measured, frame = drive_rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0, 0])
    for k in range(55):
        now.value += .02
        if k % 10 == 0:
            frame('ping')
        measured()
        client._emit(session.tick())
        sink.drain()
        if k == 4:
            assert session.core.out[0] > 0
    assert not session.link_lost and session.lease_confirmed
    assert tuple(session.core.out) == (0, 0, 0)
    assert normal.calls[-1] == ('Move', (0, 0, 0))


def test_ping_only_keeps_active_goal_moving_until_lease_null(g):
    goal(g, 5., 0.)
    for i in range(145):
        g.now.value += .02
        if i in (0, 50, 100):
            g.frame('ping')
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
    assert g.session.goal.active and not g.session.link_lost
    assert g.session.core.out[0] == pytest.approx(.4)
    g.frame('lease', lease_id=None, holder_type=None, cause='screen_policy_stale')
    g.frame('stop', stop_ref=5, cause='screen_policy_stale')
    assert not g.session.goal.active and tuple(g.session.core.out) == (0, 0, 0)


def test_wireless_stick_controls_display_and_beats_app_motion_while_lying():
    now, sink, normal, _, session, client, _, frame = rig()

    def sample(seq, data):
        now.value += .05
        msg = low(seq)
        msg.wireless_remote = data
        session.feedback.lowstate(msg)
        session.feedback.sportmodestate(sport(seq, error_code=1001, mode=0, body_height=.07))
        session.feedback.consume(client)

    def label():
        return next(row['label'] for row in session._state()['devices_changed'] if row['key'] == 'go2-drive-input')

    for seq in range(100, 110):
        sample(seq, packet())
    assert label().startswith('엎드린 자세라')
    for seq in range(110, 118):
        sample(seq, packet(ly=.55))
    assert label().startswith('리모컨')
    assert session.remote_held and session.remote_control
    normal.calls.clear()
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0, 0])
    sink.drain()
    assert sink.pending == (0, 0, 0)
    assert not any(name == 'Move' and any(axes) for name, axes in normal.calls)
    for seq in range(118, 133):
        sample(seq, packet())
    assert label().startswith('리모컨')
    for seq in range(133, 181):
        sample(seq, packet())
    assert label().startswith('엎드린 자세라')



def test_goal_holds_at_zero_when_goal_auth_stops_and_resumes_when_it_returns(g):
    """Codex 12/03 23:59 반려 (2): 서버가 목표 주행 맥박 goal.auth 를 보내다 멈추면 (인증 0.5 초 넘김) ping 이 와도
    0.5 초 뒤 0 속도로 붙잡는다. 목표 · 조종권은 그대로이고, 맥박이 다시 오면 이어 간다."""
    goal(g, 5., 0.)
    for i in range(40):                       # 맥박이 오는 동안 (0.8 초) 은 간다
        g.now.value += .02
        if i % 10 == 0:
            g.frame('goal.auth', goal_id=GID)
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
    assert g.session.core.out[0] > 0
    for i in range(105):                      # 맥박 끊김 · ping 만 (2.1 초)
        g.now.value += .02
        if i in (0, 50, 100):
            g.frame('ping')
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
    assert g.session.goal.active and g.session.lease_confirmed and not g.session.link_lost
    assert tuple(g.session.core.out) == (0, 0, 0)
    for i in range(30):                       # 맥박이 돌아오면 이어 간다
        g.now.value += .02
        if i % 10 == 0:
            g.frame('goal.auth', goal_id=GID)
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
    assert g.session.goal.active and g.session.core.out[0] > 0

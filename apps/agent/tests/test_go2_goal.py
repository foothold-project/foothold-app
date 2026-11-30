"""찍은 목표점 (약속 판 1.1) 실기 Go2 에이전트: DriveSession + RealGoal, 가짜 SDK · 가짜 odom 만 (로봇 · DDS 없음).

odom 목표를 지금 자리에서 직선으로 예전 runner 식으로 따라가되, 출력은 실기 서버 조종 명령표 안 값만 나간다."""
import json
import math
import socket

import pytest

from foothold_agent.go2_direct.goal import RealGoal, quantize, odom_pose
from foothold_agent.go2_direct.sink import SERVER_ALLOWED
from test_go2_server_drive import rig
from test_go2_start_input import FakeRunner, runner  # noqa: F401 (fixture)

GID = '22222222-2222-4222-8222-222222222222'


class Odom:
    def __init__(self, x=0., y=0., yaw=0.):
        self.x, self.y, self.yaw, self.fresh = x, y, yaw, True

    def __call__(self):
        topic = {'fresh': self.fresh, 'age_s': 0.}
        return {'sources': {'sportmodestate': topic, 'lowstate': topic}, 'position': [self.x, self.y, .3],
                'quaternion': [math.cos(self.yaw / 2), 0., 0., math.sin(self.yaw / 2)]}


@pytest.fixture
def g():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    odom = Odom()
    policy = ['factory']
    session.goal = RealGoal(session, telemetry=odom, policy=lambda: policy[0], now=now)
    sent = []
    emit = client._emit

    def capture(effects):
        sent.extend(m for m in effects.messages if m.get('t') == 'goal.state')
        return emit(effects)
    client._emit = capture

    class G:
        pass
    g = G()
    g.now, g.sink, g.session, g.client, g.measured, g.frame, g.odom, g.sent, g.policy = (
        now, sink, session, client, measured, frame, odom, sent, policy)
    return g


def goal(g, x, y, **over):
    body = dict(request_id=GID, lease_id='fake-lease', goal_id=GID, frame='odom', map_version_id=None,
                floor_id=None, x=x, y=y, yaw=None)
    g.frame('goal', **{**body, **over})


def step(g, n, until=None):
    outs = []
    for k in range(n):
        g.now.value += .02
        if k % 10 == 0:
            g.frame('ping')  # 서버 연결이 살아 있음
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
        v = tuple(g.session.core.out)  # Core 가 낸 명령 (SDK 쪽 램프 전)
        outs.append(v)
        g.odom.x += math.cos(g.odom.yaw) * v[0] * .02
        g.odom.y += math.sin(g.odom.yaw) * v[0] * .02
        g.odom.yaw += v[2] * .02
        if until and until():
            break
    return outs


def test_quantize_stays_inside_the_server_alphabet():
    for vx in (0, .1, .3, .8, 1.2):
        for wz in (-.6, -.3, -.1, 0, .1, .3, .6):
            assert quantize((vx, 0, wz)) in SERVER_ALLOWED


def test_odom_pose_needs_both_fresh_topics():
    odom = Odom(1, 2, .5)
    assert odom_pose(odom()) == pytest.approx((1, 2, .5))
    odom.fresh = False
    assert odom_pose(odom()) is None


def test_straight_goal_turns_then_drives_and_arrives(g):
    goal(g, -2., 0.)  # 바로 뒤
    outs = step(g, 2000, until=lambda: not g.session.goal.active)
    states = [(m['state'], m['reason']) for m in g.sent]
    assert states[0] == ('planning', None) and states[1][0] == 'moving' and states[-1] == ('arrived', None)
    assert g.sent[0]['path'] == [[0., 0.], [-2., 0.]] and g.sent[0]['policy'] == 'factory'
    moving = [o for o in outs if any(o)]
    assert moving[0][0] == 0 and abs(moving[0][2]) == pytest.approx(.5)  # 큰 방향 오차: 제자리 회전 먼저
    assert all(tuple(round(v, 6) for v in o) in SERVER_ALLOWED for o in outs)
    assert math.hypot(g.odom.x + 2, g.odom.y) <= .3 + 1.5 * .02
    assert not g.session.core.latch


def test_hand_cancels_without_latch_and_zero_heartbeat_is_ignored(g):
    goal(g, 3., 0.)
    step(g, 30)
    assert g.session.goal.active and g.session.core.out[0] == pytest.approx(1.5)
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])
    assert g.session.goal.active
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, .5])
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('cancelled', 'HAND')
    assert not g.session.goal.active and not g.session.core.latch


def test_stop_cancels_and_latches(g):
    goal(g, 3., 0.)
    step(g, 20)
    g.frame('stop', stop_ref=1, cause='user_stop')
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('cancelled', 'STOP')
    assert g.session.core.latch


def test_server_cancel_and_lease_change(g):
    goal(g, 3., 0.)
    g.frame('goal.cancel', goal_id=GID, reason='CANCELLED')
    assert g.sent[-1]['reason'] == 'CANCELLED'
    goal(g, 3., 0.)
    g.frame('lease', lease_id='other-lease', holder_type='USER')
    assert g.sent[-1]['reason'] == 'LEASE_LOST' and not g.session.goal.active


@pytest.mark.parametrize('case, reason', [('map', 'MAP_MISMATCH'), ('ame2', 'UNSUPPORTED'), ('pose', 'NO_POSE'),
                                          ('lease', 'LEASE_LOST'), ('latched', 'LATCHED')])
def test_refusals(g, case, reason):
    over = {}
    if case == 'map':
        over = dict(frame='map', map_version_id=GID, floor_id=GID)
    if case == 'ame2':
        g.policy[0] = 'ame2'
    if case == 'pose':
        g.odom.fresh = False
    if case == 'lease':
        over = dict(lease_id='wrong')
    if case == 'latched':
        g.frame('stop', stop_ref=1, cause='user_stop')
    goal(g, 3., 0., **over)
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', reason)
    assert not g.session.goal.active


def test_lost_odom_fails_no_pose_after_a_second(g):
    goal(g, 3., 0.)
    step(g, 10)
    g.odom.fresh = False
    step(g, 60)
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'NO_POSE')


def test_ame2_runner_goal_request_shape(runner):  # noqa: F811
    from foothold_agent.go2_direct.runner_link import RunnerLink
    link = RunnerLink(runner.port)
    try:
        link.goal(1.5, -2, .25)
        raw, _ = runner.sock.recvfrom(1024)
        msg = json.loads(raw)
        assert msg.pop('token') == FakeRunner.TOKEN and type(msg.pop('seq')) is int
        assert msg == {'t': 'goal', 'x': 1.5, 'y': -2.0, 'yaw': .25}
        for bad in ((math.nan, 0, 0), (0, 0, 7.), (20000, 0, 0)):
            with pytest.raises(ValueError):
                link.goal(*bad)
        runner.sock.settimeout(.05)
        with pytest.raises(socket.timeout):
            runner.sock.recvfrom(1024)  # 거절된 값은 보내지 않는다
    finally:
        link.sock.close()

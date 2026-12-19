"""찍은 목표점 (약속 판 1.2) 실기 Go2 에이전트: DriveSession + RealGoal, 가짜 SDK · 가짜 odom 만 (로봇 · DDS 없음).

odom 목표를 지금 자리에서 직선으로 예전 runner 식으로 따라가되, 출력은 실기 서버 조종 명령표 안 값만 나간다."""
import json
import math
import socket

import pytest

from foothold_agent.go2_direct.goal import RealGoal, odom_pose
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


def test_odom_pose_needs_both_fresh_topics():
    odom = Odom(1, 2, .5)
    assert odom_pose(odom()) == pytest.approx((1, 2, .5))
    odom.fresh = False
    assert odom_pose(odom()) is None


def test_follow_capture_is_scoped_to_the_current_unlocked_lease(g):
    from uuid import uuid4

    token = str(uuid4())
    assert g.session.follow_rgb_fence() is None
    g.frame('follow.capture', lease_id='previous-lease', fence=token)
    assert g.session.follow_rgb_fence() is None
    g.frame('follow.capture', lease_id='fake-lease', fence=token)
    assert g.session.follow_rgb_fence() == token
    g.frame('stop', stop_ref=99, by_user_id=None)
    assert g.session.follow_rgb_fence() is None
    g.frame('follow.capture', lease_id='fake-lease', fence=str(uuid4()))
    assert g.session.follow_rgb_fence() is None


def test_legacy_follow_goal_without_capture_proof_never_moves(g):
    from uuid import uuid4

    generation = g.session.core.stop_gen
    goal(g, 2.39, .08, frame='body', request_id='follow-old-server', speed_max=.9,
         goal_id=str(uuid4()))
    assert not any(any(axes) for axes in step(g, 20))
    assert not g.session.goal.active
    assert not g.session.core.latch and not g.session.operator_stop
    assert g.session.core.stop_gen == generation


def arm_follow_goal(g):
    from uuid import uuid4

    fence = str(uuid4())
    g.frame('follow.capture', lease_id=g.session.lease_id, fence=fence)
    return fence


def test_follow_goal_must_match_live_fence_throughout_execution(g):
    from uuid import uuid4

    fence = arm_follow_goal(g)
    generation = g.session.core.stop_gen
    goal(g, 2., 0., frame='body', request_id='follow-mismatch', speed_max=.9, follow_fence=str(uuid4()))
    assert not any(any(axes) for axes in step(g, 3))
    assert not g.session.goal.active
    goal(g, 2., 0., frame='body', request_id='follow-current', speed_max=.9, follow_fence=fence)
    assert any(axes[0] > 0 for axes in step(g, 20))
    new_fence = arm_follow_goal(g)
    assert new_fence != fence
    assert not any(any(axes) for axes in step(g, 5))
    assert not g.session.goal.active
    assert not g.session.core.latch and not g.session.operator_stop
    assert g.session.core.stop_gen == generation


def test_remote_release_does_not_rearm_an_old_follow_capture(g, monkeypatch):
    from types import SimpleNamespace
    from uuid import uuid4

    token = str(uuid4())
    g.frame('follow.capture', lease_id='fake-lease', fence=token)
    assert g.session.follow_rgb_fence() == token
    held = [True]
    remote = SimpleNamespace(snapshot=lambda: (held[0],), hand_recent=lambda _: held[0])
    monkeypatch.setattr(g.session.feedback, 'remote', remote, raising=False)
    g.session._finish()
    held[0] = False
    g.session._finish()
    g.frame('follow.capture', lease_id='fake-lease', fence=token)
    assert g.session.follow_rgb_fence() is None


@pytest.mark.parametrize('policy', ['factory', 'start', 'ame2'])
def test_straight_goal_turns_then_drives_and_arrives(g, policy):
    g.policy[0] = policy
    goal(g, -2., 0.)  # 바로 뒤
    outs = step(g, 2000, until=lambda: not g.session.goal.active)
    states = [(m['state'], m['reason']) for m in g.sent]
    assert states[0] == ('planning', None) and states[1][0] == 'moving' and states[-1] == ('arrived', None)
    assert g.sent[0]['path'] == [[0., 0.], [-2., 0.]] and g.sent[0]['policy'] == policy
    moving = [o for o in outs if any(o)]
    assert moving[0][0] == 0 and 0 < abs(moving[0][2]) <= .5  # 저수준은 회전도 램프를 거친다.
    assert all(0 <= o[0] <= 1.5 and o[1] == 0 and -.5 <= o[2] <= .5 for o in outs)  # 목표점 칸 상자 (mai 01:31)
    assert math.hypot(g.odom.x + 2, g.odom.y) <= .3 + 1.5 * .02
    assert not g.session.core.latch


def test_hand_cancels_without_latch_and_zero_heartbeat_is_ignored(g):
    goal(g, 3., 0.)
    step(g, 30)
    assert g.session.goal.active and g.session.core.out[0] == pytest.approx(.4)  # 순정 찍은 목표 vx (GOAL_MODES factory)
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


@pytest.mark.parametrize('case, reason', [('map', 'NO_POSE'), ('pose', 'NO_POSE'),
                                          ('lease', 'LEASE_LOST'), ('latched', 'LATCHED')])
def test_refusals(g, case, reason):
    over = {}
    if case == 'map':  # 위치 맞추기가 없는 에이전트: 지도 위 자리를 모른다
        over = dict(frame='map', map_version_id=GID, floor_id=GID)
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


# ---- 판 1.2: 도착은 잠금 아님 · 여러 점 · 지도 위 목표 (위치 맞추기) ----

def screen_zero(g):
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])


@pytest.mark.parametrize('when', ['at_arrival', 'later'])
def test_arrival_is_not_a_latch_and_the_stick_moves_at_once(g, when):
    """팀장 01:06: 도착 = 서기만, 조종권 그대로. 도착 뒤 막대 cmd 가 바로 Core 출력이 된다."""
    goal(g, 1., 0.)
    step(g, 1000, until=lambda: not g.session.goal.active)
    assert g.sent[-1]['state'] == 'arrived'
    if when == 'later':
        for _ in range(20):  # 화면은 조종권을 쥔 동안 0 을 끊김 없이 (apps/web robotu4 시험)
            screen_zero(g)
            step(g, 2)
    assert not g.session.core.latch and g.session.lease_id == 'fake-lease'
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[1.5, 0, 0])
    g.measured()
    assert tuple(g.session.core.out) == (1.5, 0., 0.)


def test_appended_points_pass_in_order_and_the_last_stops(g):
    goal(g, 1., 0.)
    step(g, 3)
    goal(g, 1., 1., goal_id='33333333-3333-4333-8333-333333333333', append=True)
    goal(g, 0., 1., goal_id='44444444-4444-4444-8444-444444444444', append=True)
    step(g, 3000, until=lambda: not g.session.goal.active)
    assert {m['goal_id'] for m in g.sent} == {GID}
    moving = [m for m in g.sent if m['state'] == 'moving']
    assert [b['index'] for a, b in zip(moving, moving[1:]) if b['index'] != a['index']] == [1, 2]
    assert [m['state'] for m in g.sent].count('arrived') == 1 and g.sent[-1]['state'] == 'arrived'
    assert [k['state'] for k in g.sent[-1]['marks']] == ['passed'] * 3
    assert math.hypot(g.odom.x, g.odom.y - 1) <= .3 + 1.5 * .02
    assert not g.session.core.latch



def test_delete_drops_the_last_point_then_the_one_before_and_stops_at_what_is_left(g):
    """팀장 12/05 19:46: 화면 Delete (goal.cancel last) 는 실기 에이전트에서도 같은 길: 마지막 점부터 하나씩, 하나 남으면 목록째."""
    goal(g, 1., 0.)
    step(g, 3)
    goal(g, 1., 1., goal_id='33333333-3333-4333-8333-333333333333', append=True)
    goal(g, 0., 1., goal_id='44444444-4444-4444-8444-444444444444', append=True)
    step(g, 3)
    assert len(g.session.goal.goal['marks']) == 3
    g.frame('goal.cancel', goal_id=GID, reason='CANCELLED', last=True)
    assert [p[:2] for p in g.session.goal.goal['marks']] == [(1., 0.), (1., 1.)]
    assert [k['state'] for k in g.sent[-1]['marks']] == ['current', 'pending']
    g.frame('goal.cancel', goal_id=GID, reason='CANCELLED', last=True)
    step(g, 3000, until=lambda: not g.session.goal.active)
    assert g.sent[-1]['state'] == 'arrived' and len(g.sent[-1]['marks']) == 1
    assert math.hypot(g.odom.x - 1, g.odom.y) <= .3 + 1.5 * .02
    goal(g, 0., 0.)
    step(g, 3)
    g.frame('goal.cancel', goal_id=GID, reason='CANCELLED', last=True)
    assert not g.session.goal.active and g.sent[-1]['state'] == 'cancelled' and g.sent[-1]['reason'] == 'CANCELLED'
    assert not g.session.core.latch


def test_goal_z_comes_back_in_marks_and_does_not_steer(g):
    """판 1.4 (mai 03:06): 받은 z 는 goal.state marks 로 되돌리기만 한다. 길 · 속도는 x · y 그대로."""
    goal(g, 1., 0.)
    flat = step(g, 600, until=lambda: not g.session.goal.active)
    flat_sent, g.sent[:] = list(g.sent), []
    assert all('z' not in m for s in flat_sent for m in s.get('marks') or [])  # z 없는 목표: 판 1.3 모양 그대로
    g.odom.x = g.odom.y = g.odom.yaw = 0.
    goal(g, 1., 0., z=1.25)
    high = step(g, 600, until=lambda: not g.session.goal.active)
    assert [m['path'] for m in g.sent] == [m['path'] for m in flat_sent] and high == flat
    assert g.sent[-1]['state'] == 'arrived' and [m['z'] for m in g.sent[-1]['marks']] == [1.25]
    g.sent[:] = []
    g.odom.x = g.odom.y = g.odom.yaw = 0.
    goal(g, 1., 0., z=1.25)
    step(g, 3)
    goal(g, 2., 0., goal_id='33333333-3333-4333-8333-333333333333', append=True)  # 이어 붙인 점은 z 없음
    step(g, 3)
    assert [m.get('z', 'none') for m in g.sent[-1]['marks']] == [1.25, 'none']


@pytest.mark.parametrize('z', [float('nan'), float('inf'), '1.0', True])
def test_bad_goal_z_is_dropped_like_bad_xy(g, z):
    """z 가 수가 아니거나 NaN · inf 면 x · y 와 같은 규칙: 받지 않고 움직이지 않는다."""
    goal(g, 1., 0., z=z)
    step(g, 20)
    assert not g.session.goal.active and g.sent == [] and not any(g.session.core.out)

T = (math.pi / 2, 10., -5.)   # 위치 맞추기 변환 (dyaw, tx, ty): odom -> 지도 (mapping/reloc.apply)
MAP = '55555555-5555-4555-8555-555555555555'


def to_map(x, y, yaw):  # reloc.apply 와 같은 식 (시험 쪽 사본)
    c, s = math.cos(T[0]), math.sin(T[0])
    return c * x - s * y + T[1], s * x + c * y + T[2], math.atan2(math.sin(yaw + T[0]), math.cos(yaw + T[0]))


class Locator:
    """OnboardLocator 자리: Point-LIO odom (여기서는 가짜 odom) 을 지금 변환으로 지도에."""
    def __init__(self, odom):
        self.odom, self.confidence, self.version, self.aligned, self.raster = odom, None, MAP, True, None

    def map_pose(self):
        if not self.aligned:
            return None
        x, y, yaw = to_map(self.odom.x, self.odom.y, self.odom.yaw)
        return dict(x=x, y=y, yaw=yaw, floor_id=GID, map_version_id=self.version, confidence=self.confidence)

    def transform(self):
        return T if self.aligned else None

    def grid(self, version):
        return self.raster if version == self.version else None


def map_goal(g, x, y, **over):
    goal(g, x, y, frame='map', map_version_id=MAP, floor_id=GID, **over)


def test_map_goal_follows_through_the_alignment(g):
    """스캔 → 승인 → 위치 맞추기 뒤 지도 위 목표: odom 앞으로 2 m 인 지도 점 (to_map(2, 0)) 으로 가서 선다."""
    from foothold_agent.go2_direct.goal import to_odom
    g.session.goal.locator = Locator(g.odom)
    tx, ty, _ = to_map(2., 0., 0.)
    assert to_odom(T, tx, ty, None)[:2] == pytest.approx((2., 0.))
    assert to_odom(T, *to_map(.3, -.7, .2)) == pytest.approx((.3, -.7, .2))
    map_goal(g, tx, ty)
    step(g, 1000, until=lambda: not g.session.goal.active)
    assert g.sent[-1]['state'] == 'arrived' and g.sent[0]['path'][0] == pytest.approx(list(to_map(0, 0, 0)[:2]))
    assert math.hypot(g.odom.x - 2, g.odom.y) <= .3 + 1.5 * .02


@pytest.mark.parametrize('case, reason', [('low', 'NO_POSE'), ('none', 'NO_POSE'), ('other', 'MAP_MISMATCH')])
def test_map_goal_needs_a_confident_alignment_of_that_version(g, case, reason):
    loc = g.session.goal.locator = Locator(g.odom)
    if case == 'low':
        loc.confidence = .3  # 다듬기 MIN_CONFIDENCE .5 아래
    if case == 'none':
        loc.aligned = False
    if case == 'other':
        loc.version = GID
    map_goal(g, *to_map(2., 0., 0.)[:2])
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', reason)


def test_confidence_drop_while_moving_ends_no_pose(g):
    loc = g.session.goal.locator = Locator(g.odom)
    loc.confidence = .9
    map_goal(g, *to_map(3., 0., 0.)[:2])
    step(g, 10)
    loc.confidence = .2
    step(g, 60)
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'NO_POSE')
    assert not g.session.core.latch


def test_map_goal_uses_the_approved_grid_astar(g):
    """승인 지도 격자 (reloc_raster) 가 있으면 예전 식 A*: 벽을 돌아가는 경유점."""
    from foothold_agent.go2_direct.goal import occupancy_from_raster

    class Raster:  # reloc_scan.MapRaster 꼴: row 0 위, gray 254 빈칸 · 0 벽
        width = height = 60
        resolution, origin_x, origin_y, origin_yaw = .1, 7., -8., 0.
        pixels = [[0 if (c in (0, 59) or r in (0, 59) or (c == 40 and not 35 <= r <= 52)) else 254
                   for c in range(60)] for r in range(60)]
    loc = g.session.goal.locator = Locator(g.odom)
    loc.raster = occupancy_from_raster(Raster)
    g.session.goal.planner = None
    start = to_map(0, 0, 0)[:2]   # (10, -5): 지도 x 7..13 · y -8..-2, 벽 x 11.0..11.1, 문 y 약 -7.3..-5.6
    assert loc.raster.idx(*start) >= 0
    target = (12., -5.5)
    map_goal(g, *target)
    step(g, 3000, until=lambda: not g.session.goal.active)
    path = next(m['path'] for m in g.sent if m['path'])
    assert len(path) > 2  # 직선이 아니라 문으로 돌아감
    for a, b in zip(path, path[1:]):  # 벽 (x 11.05) 을 넘는 구간은 문 높이에서만
        if (a[0] - 11.05) * (b[0] - 11.05) < 0:
            y = a[1] + (b[1] - a[1]) * (11.05 - a[0]) / (b[0] - a[0])
            assert -7.3 <= y <= -5.6, path
    assert g.sent[-1]['state'] == 'arrived' and math.hypot(*(a - b for a, b in zip(to_map(g.odom.x, g.odom.y, 0)[:2], target))) <= .35

    class Yawed(Raster):
        origin_yaw = .1
    assert occupancy_from_raster(Yawed) is None  # 돌아 있는 지도 원점은 직선으로 (A* 칸이 맞지 않음)


def test_ame2_runner_request_is_in_odom(g, runner):  # noqa: F811
    """AME-2 실행기로 가는 goal 은 odom 좌표: 지도 점을 지금 변환의 역으로."""
    from foothold_agent.go2_direct.runner_link import RunnerLink
    g.session.goal.locator = Locator(g.odom)
    mx, my, myaw = to_map(1.5, -2., .25)
    target = g.session.goal.runner_target('map', mx, my, myaw)
    assert target == pytest.approx((1.5, -2., .25))
    assert g.session.goal.runner_target('odom', 1., 2., None) == (1., 2., None)
    link = RunnerLink(runner.port)
    try:
        link.goal(*target)
        msg = json.loads(runner.sock.recvfrom(1024)[0])
        assert (msg['x'], msg['y'], msg['yaw']) == pytest.approx(target)
    finally:
        link.sock.close()
    g.session.goal.locator.aligned = False
    assert g.session.goal.runner_target('map', mx, my, myaw) is None


# ---- 실제 위치 맞추기 (mapping/reloc.py Relocalizer · onboard.live_pose) 위의 지도 목표 ----

class Onboard:
    """OnboardRuntime 의 위치 맞추기 부분만: 진짜 Relocalizer 와 진짜 live_pose (가짜 odom 이 Point-LIO 자리)."""
    from foothold_agent.mapping.onboard import OnboardRuntime
    live_pose = OnboardRuntime.live_pose

    def __init__(self, now, odom):
        from foothold_agent.mapping.reloc import Relocalizer
        self.now, self.odom = now, odom
        self.reloc = Relocalizer(now)
        self.live_sample = None
        self.reloc_raster = None

    def observe(self):
        self.live_sample = (self.now(), self.odom.x, self.odom.y, self.odom.yaw)
        self.reloc.observe(*self.live_sample)


def anchored(g, placed=(4., 6., math.pi / 2)):
    """운영자가 지금 몸 자리를 승인 판 지도의 placed 로 찍음 (server t='map.align', anchor=true)."""
    from foothold_agent.go2_direct.goal import OnboardLocator
    onboard = Onboard(g.now, g.odom)
    g.session.mapping = type('Mapping', (), {'onboard': onboard})()
    g.session.goal.locator = OnboardLocator(g.session)
    onboard.observe()
    assert onboard.reloc.align({'anchor': True, 'alignment': {
        'alignment_id': GID, 'floor_id': GID, 'map_version_id': MAP,
        'x': placed[0], 'y': placed[1], 'yaw': placed[2]}}, onboard.live_sample) is None
    measured = g.measured

    def both():
        measured()
        onboard.observe()  # Point-LIO 표본도 같은 걸음으로
    g.measured = both
    return onboard


def test_real_relocalizer_map_goal_goes_to_the_map_point(g):
    """odom (0, 0, 0) 을 지도 (4, 6, 90°) 에 맞춘 뒤 지도 (4, 8) 를 찍으면 odom 앞 2 m 로 가서 선다."""
    from foothold_agent.go2_direct.goal import to_odom
    from foothold_agent.mapping.reloc import apply
    onboard = anchored(g)
    transform = onboard.reloc.active.transform
    assert to_odom(transform, 4., 8.)[:2] == pytest.approx((2., 0.), abs=1e-9)
    assert apply(transform, *to_odom(transform, 1.2, -3.4, .7)) == pytest.approx((1.2, -3.4, .7))
    map_goal(g, 4., 8.)
    step(g, 1000, until=lambda: not g.session.goal.active)
    assert g.sent[-1]['state'] == 'arrived', g.sent[-1]
    assert g.sent[0]['path'][0] == pytest.approx([4., 6.])
    assert math.hypot(g.odom.x - 2, g.odom.y) <= .3 + 1.5 * .02
    assert g.session.goal.runner_target('map', 4., 8., math.pi / 2) == pytest.approx((2., 0., 0.), abs=1e-9)


def test_real_relocalizer_low_confidence_and_clear_end_no_pose(g):
    from foothold_agent.mapping.reloc_scan import MIN_CONFIDENCE
    from foothold_agent.go2_direct.goal import MIN_CONFIDENCE as GOAL_MIN
    assert GOAL_MIN == MIN_CONFIDENCE  # 다듬기가 받아들이는 아래 끝과 같은 값
    onboard = anchored(g)
    active = onboard.reloc.active
    onboard.reloc.correct(active, active.transform, .2)  # 다듬기가 잰 confidence .2 (변환은 그대로)
    map_goal(g, 4., 8.)
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'NO_POSE')
    onboard.reloc.correct(onboard.reloc.active, active.transform, .9)
    map_goal(g, 4., 9.)
    step(g, 10)
    assert g.session.goal.active
    onboard.reloc.clear('SERVER_CLEARED')  # 맞춤이 풀림
    step(g, 80)
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'NO_POSE')
    assert not g.session.core.latch


def test_real_relocalizer_other_version_is_map_mismatch(g):
    anchored(g)
    goal(g, 4., 8., frame='map', map_version_id=GID, floor_id=GID)
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'MAP_MISMATCH')


# ---- mai 01:27 (1) 후보: 예전 비례 식 그대로 · 한도로 자르기만 (출력에는 아직 잇지 않음) ----

def old_runner_velocity(mode, error, dist_vx):
    """scenario.js runner 의 찍은 목표 한 걸음 (시험 쪽 사본, mobile/sim/scenario.js 77~130 줄 식):
    |err| < .4 면 앞으로 max_vx, wz = clamp(1.5 * err, max_wz). START 는 걸으며 돌기 ±1 · 속도 .3..8."""
    forward = abs(error) < .4
    vx = dist_vx if forward else 0
    wz = max(-.6, min(.6, 1.5 * error))
    if mode == 'start' and vx:
        wz = max(-1, min(1, wz))
        vx = vx if abs(wz) < .2 else min(dist_vx, max(.3, min(.8, vx)))
    return [vx, 0, wz]


@pytest.mark.parametrize('mode', ['factory', 'start'])
def test_clip_keeps_the_old_proportional_formula_inside_the_limits(mode):
    from foothold_agent.go2_direct.goal import clip
    from foothold_agent.mujoco_bridge.route import GoalFollower
    rows = inside = 0
    for k in range(-60, 61):
        error = k * math.pi / 60  # 목표 방향 오차 -pi..pi
        f = GoalFollower(mode)
        f.start([(math.cos(error) * 5, math.sin(error) * 5)], (0., 0.))
        out = f._tick((0., 0., 0.), math.inf, POLICY_DT_)  # 예전 runner 한 걸음 (slew 앞 값)
        assert out[0] == 'velocity'
        old = old_runner_velocity(mode, error, f.max_vx)
        assert out[1] == pytest.approx(old)  # GoalFollower 가 예전 식 그대로
        got = clip(out[1])
        assert got == pytest.approx((min(1.5, old[0]), 0, max(-.5, min(.5, old[2]))))
        rows += 1
        if abs(old[2]) <= .5 and old[0] <= 1.5:
            inside += 1
            assert got == pytest.approx(tuple(old))  # 한도 안이면 예전 값 그대로 (반올림 없음)
    assert rows == 121 and inside > 0


POLICY_DT_ = .02


# ---- mai 01:31 결정 (가): 목표점 출력만 받는 칸 (상자 한도 vx 0..1.5 · wz ±.5), 손 조종 표는 그대로 ----

HAND_TABLE = frozenset({(0., 0., 0.), (1.5, 0., 0.), (-1.5, 0., 0.), (0., 1., 0.), (0., -1., 0.)}
                       | {(vx, 0., wz) for vx in (0., 1.5) for wz in (-2.5, -.5, .5, 2.5)}
                       | {(vx, vy, 0.) for vx in (1.5, -1.5) for vy in (1., -1.)})   # 대각선 (팀장 12/05 19:46)


def test_hand_table_is_unchanged_and_still_refuses_proportional_values(g):
    from foothold_agent.go2_direct.sink import SERVER_ALLOWED, server_velocity
    assert SERVER_ALLOWED == HAND_TABLE
    with pytest.raises(ValueError):
        server_velocity((1.2, 0., .3))
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[1.2, 0, .3])  # 손 조종 칸으로 오면
    assert g.session.core.latch  # 예전처럼 표 밖 = 정지 잠금


@pytest.mark.parametrize('value, ok', [((1.2, 0., .3), True), ((1.5, 0., -.5), True), ((0., 0., 0.), True),
                                       ((1.51, 0., 0.), False), ((0., 0., .51), False), ((-.1, 0., 0.), False),
                                       ((0., .1, 0.), False), ((math.nan, 0., 0.), False),
                                       ((0., 0., math.inf), False)])
def test_goal_box(value, ok, monkeypatch):
    from foothold_agent.go2_direct.sink import goal_velocity
    monkeypatch.setenv('FH_HIPAN_REAL_BOX', '0')   # 닫힌 목표점 칸 (HiPAN 상자를 끈 때 · mai 01:31 (가))
    if ok:
        assert goal_velocity(value) == value
    else:
        with pytest.raises(ValueError):
            goal_velocity(value)


def test_goal_output_is_the_old_proportional_formula_clipped(g):
    """출력 = 예전 runner 비례 식을 한도로 자른 값 (반올림 없음), Core 와 sink 를 그대로 지난다."""
    from foothold_agent.go2_direct.goal import clip
    goal(g, 2., 1.)
    outs = step(g, 400, until=lambda: not g.session.goal.active)
    moving = [o for o in outs if any(o)]
    assert moving and any(o not in HAND_TABLE for o in moving)  # 표 값이 아닌 비례 값
    assert all(0 <= o[0] <= 1.5 and o[1] == 0 and -.5 <= o[2] <= .5 for o in outs)
    assert all(clip(o) == o for o in outs)
    assert g.sent[-1]['state'] == 'arrived' and not g.session.core.latch and not g.sink.latched
    assert math.hypot(g.odom.x - 2, g.odom.y - 1) <= .3 + 1.5 * .02


@pytest.mark.parametrize('bad', [(math.nan, 0., 0.), (1.6, 0., 0.), (0., 0., 1.3)])  # 회전은 열린 HiPAN 상자 (±1.2) 밖
def test_bad_goal_output_drops_only_that_goal_and_stands(g, bad):
    """mai 01:36: 상자 밖 · NaN 목표 출력은 잠금이 아니다. 그 목표만 failed BAD_GOAL_OUTPUT 로 버리고 선다.
    값은 Core · sink 에 닿지 않고 0, 조종권은 그대로, 다음 막대 입력을 바로 먹는다."""
    goal(g, 3., 0.)
    step(g, 30)
    assert g.session.core.out[0] > 0
    g.session.goal.spin = lambda: bad
    g.client._emit(g.session.goal_tick())
    g.sink.drain()
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'BAD_GOAL_OUTPUT')
    assert not g.session.goal.active and g.session.goal.goal is None
    assert g.session.core.out == (0., 0., 0.) and g.sink.pending == (0., 0., 0.)
    assert not g.session.core.latch and not g.sink.latched
    assert g.session.lease_confirmed and g.session.lease_id == 'fake-lease'
    del g.session.goal.spin
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[1.5, 0, 0])
    g.measured()
    assert tuple(g.session.core.out) == (1.5, 0., 0.)


def test_stop_during_goal_outputs_zero(g):
    goal(g, 3., 0.)
    step(g, 30)
    assert any(g.session.core.out)
    g.frame('stop', stop_ref=1, cause='user_stop')
    g.client._emit(g.session.goal_tick())
    g.sink.drain()
    assert g.session.core.out == (0., 0., 0.) and g.sink.pending == (0., 0., 0.)


def test_remote_takes_precedence_over_goal_output(g):
    goal(g, 3., 0.)
    step(g, 30)
    g.sink.drain()
    assert g.sink.pending != (0., 0., 0.)
    g.sink._remote_active = lambda: True  # 리모컨이 잡음 (sink 가 보는 그대로)
    g.sink.pending = (0., 0., 0.)
    step(g, 10)
    assert g.sink.pending == (0., 0., 0.)  # 목표 출력은 버려진다 (손 조종과 같은 길)


def test_goal_input_gap_ends_the_goal_and_never_resumes(g):
    """mai 01:59 (C2): 목표 입력이 0.3 초 끊기면 (Core deadman) 그 목표를 failed LINK_LOST 로 끝내고 선다.
    잠그지 않고, 루프가 돌아와도 스스로 다시 가지 않는다."""
    goal(g, 5., 0.)
    step(g, 30)
    assert g.session.core.out[0] > 0
    active = g.session.goal
    g.session.goal = None  # 루프가 목표 입력을 못 넣음
    for _ in range(20):
        g.now.value += .02
        g.measured()
        g.client._emit(g.session.tick())
        g.sink.drain()
    assert g.session.core.out == (0., 0., 0.) and not g.session.core.latch and not g.sink.latched
    g.session.goal = active
    outs = step(g, 30)
    assert all(o == (0., 0., 0.) for o in outs)  # 다시 출발하지 않음
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'LINK_LOST') and not active.active
    assert g.sent[-1]['marks'] is not None
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[1.5, 0, 0])
    g.measured()
    assert tuple(g.session.core.out) == (1.5, 0., 0.)


def test_server_link_loss_ends_the_goal_stands_and_waits_for_a_person(g):
    """mai 01:59 (C2) 장면: 서버가 조용해짐 (LINK_TIMEOUT) → 그 목표 failed LINK_LOST · 서기 →
    다시 이어져도 움직임 0 (남은 점은 모두 지움) → 막대 입력은 바로 먹는다.
    잠금: 이 묶음은 서버 연결을 잃으면 손 조종만 쓸 때도 sink 가 잡고 (automatic_stop_allowed · _hold) 몸 정지 보고로
    Core 가 다시 잠근다 (목표와 무관한 기존 규칙, 손 조종만으로 같은 결과를 확인함). 목표 쪽은 잠금을 더하지 않는다.
    그래서 재연결 뒤 막대는 기존 풀기 (unlock) 다음에 바로 먹는지를 본다."""
    from foothold_agent.link.session import LINK_TIMEOUT
    goal(g, 1., 0.)
    goal(g, 1., 5., goal_id='33333333-3333-4333-8333-333333333333', append=True)
    step(g, 20)
    assert g.session.core.out[0] > 0
    lost_at, ended_at, heard, gen = g.now.value, None, g.session.last_server, g.session.core.stop_gen
    while g.now.value - lost_at < LINK_TIMEOUT + .2:  # 서버 frame 없음 (ping 도 없음)
        g.now.value += .02
        g.measured()
        before = len(g.sent)
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
        if ended_at is None and not g.session.goal.active:
            ended_at = g.now.value
            # 끝난 그 순간 목표 쪽이 직접 낸 끝: failed LINK_LOST · 남은 점 지움 (잠금 · STOP 결과로 끝난 것이 아님)
            assert not g.session.core.latch and g.session.core.stop_gen == gen
            assert [(m['state'], m['reason']) for m in g.sent[before:]] == [('failed', 'LINK_LOST')]
            assert g.session.goal.goal is None  # 이어 붙인 둘째 점 (계획 중 포함) 까지 그 tick 에 지움
        if ended_at is None:
            assert g.now.value - heard < LINK_TIMEOUT + .02  # 서버 침묵 3 초가 차기 전에는 걷는 중
    assert ended_at is not None and ended_at - heard < LINK_TIMEOUT + .02  # 3 초 그 tick 에서 끝남
    assert g.session.core.out == (0., 0., 0.) and g.sink.pending == (0., 0., 0.)
    g.frame('ping')  # 다시 이어짐 (Session.connect: hello)
    g.frame('lease', lease_id='fake-lease', holder_type='USER')
    outs = step(g, 50)
    assert all(o == (0., 0., 0.) for o in outs) and not g.session.goal.active  # 스스로 다시 가지 않음
    last = [m for m in g.sent if m['t'] == 'goal.state'][-1]
    assert (last['state'], last['reason']) == ('failed', 'LINK_LOST')
    assert g.session.goal.goal is None  # 남은 점 (이어 붙인 둘째 점) 까지 모두 지움
    if g.session.core.latch:  # 기존 연결 끊김 잠금 (위 설명): 사람이 푼다
        g.frame('unlock', lease_id='fake-lease', stop_gen=g.session.core.stop_gen)
        g.measured()
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[1.5, 0, 0])
    g.measured()
    assert tuple(g.session.core.out) == (1.5, 0., 0.) and not g.session.goal.active



def test_server_silence_during_goal_ends_goal_and_stands_without_any_latch(g):
    """J1 묶음 관문 (mai 02:06 · 02:07): 3 초 잠금을 서기로 바꾼 뒤 서버 끊김의 방어는 목표 끝 하나다.
    걷는 중 서버 3 초 침묵 -> failed LINK_LOST · 0 · 그 뒤 몸 정지 보고가 와도 잠금 없음 -> 다시 이어지면
    풀기 없이 막대가 바로 먹는다."""
    from foothold_agent.link.session import LINK_TIMEOUT
    goal(g, 1., 0.)
    step(g, 20)
    assert g.session.core.out[0] > 0
    lost_at = g.now.value
    while g.now.value - lost_at < LINK_TIMEOUT + 1.:  # 3 초를 넘겨 1 초 더 (조용한 정지 · 몸 정지 보고까지)
        g.now.value += .02
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
    assert not g.session.goal.active and g.session.goal.goal is None
    assert [(m['state'], m['reason']) for m in g.sent if m['t'] == 'goal.state'][-1] == ('failed', 'LINK_LOST')
    assert g.session.core.out == (0., 0., 0.) and g.sink.pending == (0., 0., 0.)
    # 화면 · 서버에 알리는 잠금은 없다. 안쪽 잠금은 같은 조종권 재연결의 풀기 관문 (정지 실측 · sink 풀기) 을
    # 다시 지나기 위한 것으로, 같은 lease 가 오면 사람 없이 풀린다 (link.session._reported_latch).
    assert not g.session._reported_latch() and g.session._state()['latched'] is False
    g.frame('ping')
    g.frame('lease', lease_id='fake-lease', holder_type='USER')
    outs = step(g, 50)
    assert all(o == (0., 0., 0.) for o in outs) and not g.session.goal.active
    assert not g.session.core.latch
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[1.5, 0, 0])
    g.measured()
    assert tuple(g.session.core.out) == (1.5, 0., 0.)
    # 서버로 간 hello · state 에 latched=true 가 한 번도 없음 (app-design 12/01 01:35)
    assert not [m for m in g.sent if m.get('t') in ('hello', 'state') and m.get('latched') is True]

@pytest.mark.parametrize('where', ['point_nan', 'point_inf', 'pose_nan', 'pose_inf_yaw'])
def test_non_finite_goal_input_ends_bad_goal_output_without_latch(g, where):
    """리뷰 C1: NaN · inf 가 min · max 자르기로 상자 안 값이 되지 않게. 실제 길 (경유점 · 위치 -> runner -> clip ->
    goal_tick) 로 넣고, 그 목표만 failed BAD_GOAL_OUTPUT · 0 · 잠금 없음 · 다음 막대 입력을 바로 먹는다."""
    goal(g, 3., 0.)
    step(g, 10)
    real = g.session.goal
    if where == 'point_nan':
        real.goal['follower'].points[real.goal['follower'].index] = (math.nan, 0.)
    if where == 'point_inf':
        real.goal['follower'].points[real.goal['follower'].index] = (1., math.inf)
    if where in ('pose_nan', 'pose_inf_yaw'):
        bad = (math.nan, 0., 0.) if where == 'pose_nan' else (0., 0., math.inf)
        real.pose = lambda goal, bad=bad: bad  # 위치 거르개가 놓친 값 (거르개 고장을 흉내)
    g.client._emit(g.session.goal_tick())
    g.sink.drain()
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'BAD_GOAL_OUTPUT')
    assert g.session.core.out == (0., 0., 0.) and g.sink.pending == (0., 0., 0.)
    assert not g.session.core.latch and not g.sink.latched
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[1.5, 0, 0])
    g.measured()
    assert tuple(g.session.core.out) == (1.5, 0., 0.)


@pytest.mark.parametrize('follow', [False, True])
def test_goal_output_follows_the_configured_limits(g, follow):
    """리뷰 하: 설정으로 좁힌 Limits (vx · wz) 를 손 조종 서버 길과 같은 값으로 목표 칸도 따른다."""
    from foothold_agent.go2_direct.sink import Limits
    narrow = Limits(vx=(0., .3), wz=(-.2, .2))
    g.sink.limits = narrow
    g.session.goal.limits = lambda: narrow
    if follow:
        goal(g, 3., 2., frame='body', request_id='follow-clip', speed_max=1., follow_fence=arm_follow_goal(g))
    else:
        g.policy[0] = 'start'
        goal(g, 3., 2.)
    outs = step(g, 300)
    assert any(o[0] for o in outs) and any(o[2] for o in outs)
    assert all(o[0] <= .3 + 1e-9 and abs(o[2]) <= .2 + 1e-9 for o in outs)
    assert not g.session.core.latch and not g.sink.latched


def test_sink_refuses_goal_output_over_the_limits():
    from foothold_agent.go2_direct.sink import Limits, goal_velocity
    narrow = Limits(vx=(0., .3), wz=(-.2, .2))
    assert goal_velocity((.3, 0., .2), narrow) == (.3, 0., .2)
    for bad in ((.4, 0., 0.), (0., 0., -.3)):
        with pytest.raises(ValueError):
            goal_velocity(bad, narrow)


def test_cancel_by_screen_stops_the_goal_output_at_once(g):
    goal(g, 5., 0.)
    step(g, 30)
    assert g.session.core.out[0] > 0
    g.frame('goal.cancel', goal_id=GID, reason='CANCELLED')
    assert g.session.core.out == (0., 0., 0.)  # 0.3 초 기다리지 않고 바로 0
    assert not g.session.core.latch


def test_sink_discards_goal_output_while_the_remote_holds(g):
    """sink 층만: 리모컨이 잡은 동안 목표점 칸 출력도 버린다 (손 조종과 같은 줄)."""
    from foothold_agent.link.session import MotionCommand
    g.sink._remote_active = lambda: True
    g.sink.pending = (0., 0., 0.)
    g.sink.apply(MotionCommand(velocity=(1.2, 0., .3)), source='server', goal=True,
                 input_received_at=g.now(), operator_stop=False)
    assert g.sink.pending == (0., 0., 0.)


def test_hand_input_after_a_goal_uses_the_hand_table_again(g):
    """목표가 HAND 로 끊긴 뒤 손 조종 표 값 (회전 2.5 처럼 목표 상자 밖) 이 그대로 움직인다."""
    goal(g, 5., 0.)
    step(g, 30)
    assert g.session.goal_intent
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 2.5])
    assert not g.session.goal.active and not g.session.goal_intent
    assert g.session.core.out[2] > .5 and not g.session.core.latch


def test_goal_output_goes_through_the_posture_gate(g):
    """목표점 칸도 손 조종과 같은 자세 관문: 걷지 못하는 자세면 0 (DriveSession._command_input)."""
    goal(g, 5., 0.)
    step(g, 30)
    assert g.session.core.out[0] > 0
    snap = g.session.feedback.posture_snapshot
    g.session.feedback.posture_snapshot = lambda: {**snap(), 'walkable': False}
    g.client._emit(g.session.goal_tick())
    assert g.session.core.out == (0., 0., 0.)


def test_latch_from_elsewhere_holds_and_ends_the_goal(g):
    """화면 STOP 이 아닌 다른 길 (sink 감시 · 내부 정지) 로 잠겨도 목표 칸은 잠금을 풀지 못하고 목표는 LATCHED 로 끝."""
    goal(g, 3., 0.)
    step(g, 30)
    g.session.core.stop('watchdog')
    g.client._emit(g.session.goal_tick())
    g.sink.drain()
    assert g.session.core.latch and g.session.core.out == (0., 0., 0.) and g.sink.pending == (0., 0., 0.)
    assert (g.sent[-1]['state'], g.sent[-1]['reason']) == ('failed', 'LATCHED')


def test_clip_refuses_non_finite_instead_of_boxing_it():
    """리뷰 C1 예: clip((0.5, 0, nan)) 은 (0.5, 0, 0.5) 가 아니라 거절."""
    from foothold_agent.go2_direct.goal import clip
    for bad in ((.5, 0., math.nan), (math.inf, 0., 0.), (math.nan, 0., .1)):
        with pytest.raises(ValueError):
            clip(bad)


def test_socket_close_during_goal_reports_link_lost_after_reconnect(g):
    """mai 01:59 (C2): 소켓이 닫혀도 (DriveSession.disconnect) 그 목표는 LINK_LOST 로 끝나고, 다시 이어진 뒤 그 상태가
    화면으로 간다. 스스로 다시 가지 않는다."""
    goal(g, 3., 0.)
    step(g, 20)
    g.client._emit(g.session.disconnect())
    assert not g.session.goal.active
    g.client._emit(g.session.connect())
    g.frame('lease', lease_id='fake-lease', holder_type='USER')
    states = [m for m in g.sent if m['t'] == 'goal.state']
    assert (states[-1]['state'], states[-1]['reason']) == ('failed', 'LINK_LOST')
    assert all(o == (0., 0., 0.) for o in step(g, 30))


def test_remote_stick_beats_the_goal_while_the_server_is_silent(g):
    """mai 02:06 (1): 목표가 걷는 중 서버 frame 이 끊긴 뒤 3 초 안 (LINK_TIMEOUT 전) 에 리모컨 막대가 들어오면
    리모컨이 먼저 먹는다: 그 tick 부터 SDK 로 목표 출력이 나가지 않고 목표는 끝나며, 손을 놓아도 다시 가지 않는다."""
    from foothold_agent.link.session import LINK_TIMEOUT
    from test_go2_remote_priority import packet, sample
    goal(g, 5., 0.)
    step(g, 30)
    normal, heard = g.sink.client, g.session.last_server
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0  # 목표가 SDK 로 걷는 중
    sent, moves, seq = len(normal.calls), [], 1000
    for k in range(60):  # 1.2 초 · 서버 frame 없음
        g.now.value += .02
        seq += 1
        assert g.now.value - heard < LINK_TIMEOUT
        held = 5 <= k < 30  # 리모컨 막대 0.5 초 뒤 놓음
        sample(g.session.feedback, seq, packet(ly=.8) if held else packet(), moving=True)
        assert g.session.feedback.consume(g.client)
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
        g.sink.check_watchdog()
        moves.append(len(normal.calls))
        if k >= 5:
            assert not g.session.goal.active and g.session.goal.goal is None
            assert g.session.core.out == (0., 0., 0.) and g.sink.pending == (0., 0., 0.)
    assert moves[4] > sent  # 리모컨 전에는 목표 출력이 나감
    assert all(n == moves[4] for n in moves[5:])  # 리모컨 뒤로는 SDK 호출 없음 (리모컨 몫), 놓은 뒤에도 다시 가지 않음
    ends = [(m['state'], m['reason']) for m in g.sent if m['state'] in ('failed', 'cancelled')]
    assert ends == [('cancelled', 'REMOTE')]  # 「연결 끊김」 이 아니라 리모컨 (계약 GoalCancelReason REMOTE)
    assert g.session.core.controller == 'fake-lease' and not g.session.core.latch
    assert not g.session.goal_intent  # 다른 끝과 같게 목표 입력을 0 으로 놓고 목표 칸을 푼다
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])
    g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 2.5])  # 손 조종 표 값
    sample(g.session.feedback, seq + 1, packet(), moving=True)
    assert g.session.feedback.consume(g.client)
    assert g.session.core.out == (0., 0., 2.5)  # 리모컨을 놓은 뒤 손 막대가 바로 먹음


def test_server_close_during_goal_ends_link_lost_not_lease_lost(g):
    """서버가 소켓을 닫음 (Client 가 transport_closed 를 부름): 조종권 확인이 풀리지만 목표 끝 이유는 연결 끊김
    LINK_LOST (mai 01:59 C2). goal_tick 의 `not self.connected` 갈래가 이것을 가른다 (빠지면 LEASE_LOST)."""
    goal(g, 3., 0.)
    step(g, 20)
    g.client._emit(g.session.transport_closed(1001, retry=True))
    g.client._emit(g.session.goal_tick())
    assert not g.session.goal.active and g.session.goal.goal is None
    g.client._emit(g.session.connect())  # 끝난 상태는 다시 이어진 뒤 화면으로 간다
    g.frame('lease', lease_id='fake-lease', holder_type='USER')
    assert [(m['state'], m['reason']) for m in g.sent if m['state'] in ('failed', 'cancelled')] == [('failed', 'LINK_LOST')]


# ---- HiPAN (실기 지도 목표 · 임무 · 음성 목표): 실행기 obs45 + 승인 지도, 끊기면 격자 ----
class SteerVy:
    """가짜 HiPAN 망: 부목표 (관측 54:56) 쪽으로 돌며 앞 .5 · 옆 .3 (상자가 옆걸음을 자르는지 보려고)."""
    kind = 'fake'

    def __init__(self, _folder):
        pass

    def __call__(self, obs):
        import numpy as np
        dx, dy = obs[0, 54:56]
        a = math.atan2(dy, dx)
        return np.array([[.5 if abs(a) < .5 else 0., .3, 1.2 * a]], np.float32)


def open_raster():
    class Raster:  # 지도 x 7..13 · y -8..-2, 벽은 테두리만
        width = height = 60
        resolution, origin_x, origin_y, origin_yaw = .1, 7., -8., 0.
        pixels = [[0 if (c in (0, 59) or r in (0, 59)) else 254 for c in range(60)] for r in range(60)]
    from foothold_agent.go2_direct.goal import occupancy_from_raster
    return occupancy_from_raster(Raster)


@pytest.fixture
def hipan_on(monkeypatch):
    pytest.importorskip('numpy')
    from foothold_agent.policy import hipan
    monkeypatch.setattr(hipan, 'loaded', lambda env=None: (True, 'ok'))
    monkeypatch.setattr(hipan, 'Actor', SteerVy)
    monkeypatch.setenv('FH_HIPAN_MODEL', '/nonexistent')
    monkeypatch.setenv('FH_HIPAN_REAL_BOX', '0')   # 끈 상태가 기본 시험 (켬은 아래에서 따로)
    return hipan


def hipan_rig(g, obs=True):
    rg = g.session.goal
    loc = rg.locator = Locator(g.odom)
    loc.raster = open_raster()
    rg.planner = None
    g.policy[0] = 'start'
    want = []
    rg.hipan_obs = lambda: ((0.,) * 45, g.now.value) if obs is True or (callable(obs) and obs()) else None
    rg.hipan_want = want.append
    return want


def test_real_map_goal_with_box_off_rides_hipan_inside_the_goal_box(g, hipan_on, caplog):
    import logging
    want = hipan_rig(g)
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        map_goal(g, 11.5, -4.)
        outs = step(g, 3000, until=lambda: not g.session.goal.active)
    assert 'source=goal' in caplog.text and 'nav=hipan why=ok' in caplog.text
    assert g.sent[-1]['state'] == 'arrived'
    assert want == [True, False]          # HiPAN 동안만 실행기 관측을 묻는다
    moving = [o for o in outs if o != (0., 0., 0.)]
    assert moving and all(o[1] == 0. and 0. <= o[0] <= 1.5 and abs(o[2]) <= .5 for o in moving)  # 기본: 지금 목표점 칸 상자


def test_real_hipan_obs_loss_falls_back_to_grid_with_reason(g, hipan_on, caplog):
    import logging
    live = [True]
    want = hipan_rig(g, obs=lambda: live[0])
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        map_goal(g, 11.5, -4.)
        step(g, 40)
        live[0] = False                    # 실행기 관측이 끊김
        step(g, 3000, until=lambda: not g.session.goal.active)
    assert 'nav=grid why=hipan_obs' in caplog.text
    assert g.sent[-1]['state'] == 'arrived' and want == [True, False] and not g.session.core.latch


@pytest.mark.parametrize('flag', [None, '1'])
def test_real_hipan_box_is_open_by_default_and_lets_side_steps_through(g, hipan_on, monkeypatch, flag):
    if flag is None:
        monkeypatch.delenv('FH_HIPAN_REAL_BOX', raising=False)   # 팀장 12/05 21:18: 기본 켬
    else:
        monkeypatch.setenv('FH_HIPAN_REAL_BOX', flag)
    hipan_rig(g)
    map_goal(g, 11.5, -4.)
    outs = step(g, 200)
    assert any(o[1] == pytest.approx(.3) for o in outs)   # 연 상자: 옆 ±.5 안 값이 그대로
    assert all(-.5 <= o[0] <= 1. and abs(o[1]) <= .5 and abs(o[2]) <= 1.2 for o in outs)


def test_sink_goal_box_is_open_unless_the_flag_is_0(monkeypatch):
    from foothold_agent.go2_direct.sink import goal_velocity
    monkeypatch.setenv('FH_HIPAN_REAL_BOX', '0')
    with pytest.raises(ValueError):
        goal_velocity((-.3, .4, 1.))
    monkeypatch.delenv('FH_HIPAN_REAL_BOX', raising=False)
    assert goal_velocity((-.3, .4, 1.)) == (-.3, .4, 1.)
    assert goal_velocity((1.2, 0., .2)) == (1.2, 0., .2)      # 격자 출력 (앞 1.5 까지) 은 그대로 받는다
    for bad in ((-.6, 0., 0.), (.5, .6, 0.), (.5, 0., 1.3)):
        with pytest.raises(ValueError):
            goal_velocity(bad)


@pytest.mark.parametrize('case, why', [('odom', 'hipan_no_map'), ('factory', 'hipan_gait_factory'), ('unwired', 'hipan_obs_unwired_real')])
def test_real_hipan_needs_map_start_and_runner_obs(g, hipan_on, caplog, case, why):
    import logging
    hipan_rig(g)
    if case == 'factory':
        g.policy[0] = 'factory'
    if case == 'unwired':
        g.session.goal.hipan_obs = None
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        if case == 'odom':
            goal(g, 1., 0., source='voice_goal')
        else:
            map_goal(g, 11.5, -4.)
    assert 'nav=grid why=' + why in caplog.text
    if case == 'odom':
        assert 'source=voice_goal' in caplog.text


def test_factory_follow_keeps_gap_without_changing_ordinary_goals(g):
    from uuid import uuid4

    from apps.server.fh_server.agent_voice import FOLLOW_MOVE_M, follow_goal, follow_speed
    from apps.server.fh_server.detect import CAMERA_X_M

    person = 1. + CAMERA_X_M
    fence = arm_follow_goal(g)
    previous_target = None
    gaps, speeds = [], []
    for _ in range(34):
        gap = person - g.odom.x
        target = follow_goal((gap, 0.))
        if target:
            absolute = g.odom.x + target[0]
            if previous_target is None or abs(previous_target - absolute) > FOLLOW_MOVE_M:
                uid = uuid4()
                goal(g, target[0], 0., frame='body', goal_id=str(uid), request_id=f'follow-{uid.hex[:8]}',
                         speed_max=follow_speed((gap, 0.)), follow_fence=fence)
                previous_target = absolute
        speeds.extend(out[0] for out in step(g, 30))
        person += .6 * .60
        gaps.append(person - g.odom.x - CAMERA_X_M)
    assert max(gaps) < 1.65 and gaps[-1] < 1.55, gaps
    assert .6 < max(speeds) <= 1.0
    goal(g, 4., 0., frame='body', goal_id=str(uuid4()))
    assert max(v[0] for v in step(g, 40)) == pytest.approx(.4)


def next_seq(g):
    g.seq = getattr(g, 'seq', 6000) + 1
    return g.seq


def voice_turns(g, n=14, voice_user=True, **mark):
    """6 차 서버가 따라가기 제자리 돌기로 보낸 cmd 모양 (시뮬 틀은 음성 주인 ID, 실기 틀은 주인 · 표시 없음)."""
    from foothold_agent.link.session import VOICE_USER_ID

    before = len(g.sink.client.calls)
    owner = {'user_id': VOICE_USER_ID, 'display_name': '음성'} if voice_user else {}
    for i in range(n):
        g.now.value += .05
        g.measured()
        g.client._emit(g.session.receive({'t': 'cmd', 'lease_id': g.session.lease_id, 'seq': next_seq(g),
                                          'axes': [0, 0, -.5], 't_server': '2026-12-06T01:16:25.284262Z',
                                          **owner, **mark}))
        g.sink.drain()
    return [args for name, args in g.sink.client.calls[before:] if name == 'Move' and abs(args[2]) > 0]


def neutral(g):
    g.client._emit(g.session.receive({'t': 'cmd', 'lease_id': g.session.lease_id, 'seq': next_seq(g), 'axes': [0, 0, 0],
                                      't_server': '2026-12-06T01:16:25.284262Z'}))


def asked_follow(g, before='lease-held-before-follow'):
    """에이전트가 「따라와」 를 서버로 보냈고, 음성이 새 조종권을 받은 뒤 (시험 세션의 조종권이 그 새 것)."""
    from foothold_agent.link.session import voice_follow_request

    voice_follow_request(g.session, 'follow')
    g.session.voice_follow['before'] = before


@pytest.mark.parametrize('voice_user', [True, False])
def test_old_server_follow_turn_after_agent_follow_never_moves(g, voice_user):
    # 9 차 막음 1: 6 차 서버의 시뮬 틀 (음성 주인 ID) · 실기 틀 (주인 · 표시 없음) 모두 −0.50 rad/s 로 돌았다
    asked_follow(g)
    assert voice_turns(g, voice_user=voice_user) == []
    assert g.session.core.out == (0., 0., 0.)


@pytest.mark.parametrize('voice_user', [True, False])
def test_unmarked_voice_drive_and_app_teleop_still_move(g, voice_user):
    # 표시 없는 「돌아」 (옛 서버) · 앱 조종: 에이전트가 「따라와」 를 보내지 않았으면 그대로 움직인다
    assert voice_turns(g, voice_user=voice_user)


def test_other_voice_command_or_new_holder_closes_the_follow_window(g):
    from foothold_agent.link import session as link

    asked_follow(g)
    link.voice_follow_request(g.session, 'turn_left')            # 다음 말 「돌아」 가 따라가기를 바꿈
    assert voice_turns(g, voice_user=False)
    asked_follow(g, before=g.session.lease_id)                    # 「따라와」 전부터 쥔 사람의 조종은 그대로
    neutral(g)
    assert voice_turns(g, voice_user=False)


@pytest.mark.parametrize('reply', [{'delivered': False, 'reason': 'refused'}, RuntimeError('link down')])
@pytest.mark.parametrize('voice_user', [True, False])
def test_refused_next_voice_command_keeps_the_follow_window(g, voice_user, reply):
    # 따라와 10 차 막음 1: 6 차 서버가 「따라와」 뒤 「돌아」 를 refused 로 거절하고 따라가기를 이어 가자
    # −0.50 rad/s 틀 12 건이 다시 돌았다 (창이 응답 전에 닫히고 거절 뒤 되살아나지 않음)
    from foothold_agent.voice.actor import follow_aware

    def server(command, transcript, **_):
        if command == 'follow':
            return {'delivered': True, 'reason': 'voice'}
        if isinstance(reply, Exception):
            raise reply
        return reply

    forward = follow_aware(g.session, server)
    forward('follow', '따라와')
    g.session.voice_follow['before'] = 'lease-held-before-follow'
    try:
        forward('turn_left', '돌아')
    except RuntimeError:
        pass
    neutral(g)
    assert voice_turns(g, voice_user=voice_user) == []
    assert g.session.core.out == (0., 0., 0.)


@pytest.mark.parametrize('voice_user', [True, False])
def test_old_follow_turn_while_next_command_awaits_refusal_never_moves(g, voice_user):
    # 따라와 11 차 막음 1: 「돌아」 의 거절 응답 (240 ms 늦음) 을 기다리는 동안 들어온 옛 회전 틀 7 개 중 6 개가 −0.50 rad/s
    from foothold_agent.voice.actor import follow_aware

    moved = []

    def server(command, transcript, **_):
        if command == 'follow':
            return {'delivered': True, 'reason': 'voice'}
        neutral(g)
        moved.extend(voice_turns(g, n=7, voice_user=voice_user))   # 응답 전 (스레드에서 HTTP 를 기다리는 동안)
        return {'delivered': False, 'reason': 'refused'}

    forward = follow_aware(g.session, server)
    forward('follow', '따라와')
    g.session.voice_follow['before'] = 'lease-held-before-follow'
    forward('turn_left', '돌아')
    assert moved == []
    assert voice_turns(g, voice_user=voice_user) == []   # 거절 뒤에도 그대로
    assert g.session.core.out == (0., 0., 0.)


def test_accepted_next_command_moves_right_after_the_reply(g):
    # 11 차: 응답 대기 중 버린 「돌아」 첫 틀이 손 뗌을 다시 요구하지 않아, 받아들여진 뒤 바로 돈다
    from foothold_agent.voice.actor import follow_aware

    early = []

    def server(command, transcript, **_):
        if command != 'follow':
            neutral(g)
            early.extend(voice_turns(g, n=3, voice_user=False))
        return {'delivered': True, 'reason': 'voice'}

    forward = follow_aware(g.session, server)
    forward('follow', '따라와')
    g.session.voice_follow['before'] = 'lease-held-before-follow'
    forward('turn_left', '돌아')
    assert early == [] and g.session.voice_follow is None
    assert voice_turns(g, voice_user=False)


def test_follow_window_outlives_the_old_server_follow_limit(g):
    # 10 차: 창 600 s 가 지나면 6 차 서버의 따라가기 (상한 900 s) 회전이 다시 돌았다
    from foothold_agent.link.session import VOICE_FOLLOW_MAX_S

    assert VOICE_FOLLOW_MAX_S > 900
    asked_follow(g)
    g.session.voice_follow['at'] -= 899
    neutral(g)
    assert voice_turns(g, voice_user=False) == []


def test_voice_follow_turn_needs_the_live_fence(g):
    from uuid import uuid4

    assert voice_turns(g, voice='follow', follow_fence=str(uuid4())) == []
    fence = arm_follow_goal(g)
    assert voice_turns(g, voice='follow') == []
    # 버린 뒤 다음 비영은 새 손 뗌(0) 뒤에만 (서버 따라가기도 0 cmd 로 시작한다)
    neutral(g)
    assert voice_turns(g, voice='follow', follow_fence=fence)


def test_spoken_voice_drive_still_turns(g):
    assert voice_turns(g, voice='drive')

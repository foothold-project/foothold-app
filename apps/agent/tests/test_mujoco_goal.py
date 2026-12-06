"""찍은 목표점 (약속 판 1.2) 시뮬 에이전트: Observer + Hub 의 서버 손 조종 길 위에서 mujoco_bridge.goal.SimGoal.

가짜 몸 (Hub Core 출력을 적분한 외바퀴) 과 합성 층 지도만. MuJoCo · 서버 · 로봇 없음.
"""
import math
from pathlib import Path
from concurrent.futures import Future

import pytest

from test_server_teleop_relay import rig, close, server_lease, server_cmd, uid
from foothold_agent.mujoco_bridge.goal import SimGoal, AME2_CARRIER
from foothold_agent.mujoco_bridge.route import OccupancyMap
from foothold_agent.safety.core import Z

MAP_VERSION = '11111111-1111-4111-8111-111111111111'


def room():
    """10 m x 10 m (res .1, 원점 (-5, -5)), x=0 에 벽, y 3..4 m 에 문."""
    w = h = 100
    px = bytearray([254]) * (w * h)
    for r in range(h):
        for c in range(w):
            y = -5 + (h - 1 - r + .5) * .1
            if c in (0, w - 1) or r in (0, h - 1) or (c == 50 and not 3 <= y <= 4):
                px[r * w + c] = 0
    return OccupancyMap(w, h, .1, (-5., -5.), px)


class Now:
    def __init__(self, clock):
        self.clock = clock

    def submit(self, fn, *args):
        future = Future()
        future.set_result(fn(*args))
        return future

    def shutdown(self, **_):
        pass


class Body:
    def __init__(self, h, x=-3., y=0., yaw=0.):
        self.h, self.x, self.y, self.yaw = h, x, y, yaw

    def __call__(self):
        return (0, self.x, self.y, self.yaw, self.h.clock.t)

    def step(self, dt=.02):
        vx, _, wz = self.h.hub.session.core.out
        self.x += math.cos(self.yaw) * vx * dt
        self.y += math.sin(self.yaw) * vx * dt
        self.yaw += wz * dt


@pytest.fixture
def h():
    fixture = rig()
    server_lease(fixture)
    assert server_cmd(fixture, Z) == list(Z)  # 사람이 서버로 잡은 Hub (relay)
    fixture.body = Body(fixture)
    fixture.mode = 'start'
    fixture.child = []
    fixture.goal = SimGoal(fixture.observer, pose=fixture.body, occupancy=room(), map_version=MAP_VERSION,
                           gait=lambda: fixture.mode, child_goal=fixture.child.append, now=fixture.clock,
                           planner=Now(fixture.clock))
    fixture.observer.goal = fixture.goal
    fixture.sent = []
    receive = fixture.observer.receive

    def collect(frame):  # Observer 는 받을 때마다 goal.state 를 서버로 내보낸다 (_finish)
        effects = receive(frame)
        fixture.sent += [m for m in effects.messages if m.get('t') == 'goal.state']
        return effects
    fixture.observer.receive = collect
    yield fixture
    close(fixture)


def goal(h, x=3., y=0., **over):
    gid = uid()
    h.observer.receive({'t': 'goal', 'request_id': gid, 'lease_id': h.lease, 'goal_id': gid, 'frame': 'map',
                        'map_version_id': MAP_VERSION, 'floor_id': uid(), 'x': x, 'y': y, 'yaw': None, **over})
    return gid


def run(h, ticks, until=None, screen=False):
    """screen=True: 조종권을 쥔 화면처럼 50 ms 마다 cmd 0 (apps/web robotu4 시험: 입력이 없어도 0 을 끊김 없이)."""
    outs = []
    for k in range(ticks):
        if k % 25 == 0:
            h.observer.receive({'t': 'ping'})  # 서버 ping 이 relay 를 살려 둔다 (실제 1 s 마다)
        if screen and k % 3 == 0:
            server_cmd(h, Z)
        h.goal.spin()
        outs.append(tuple(h.hub.session.core.out))
        h.body.step()
        h.clock.t += .02
        h.state(False)
        if until and until():
            break
    return outs


def states(h):
    out, h.sent, h.goal.outgoing = h.sent + h.goal.outgoing, [], []
    return out


def test_start_goal_plans_through_the_door_ramps_and_arrives(h):
    gid = goal(h)
    outs = run(h, 4000, until=lambda: not h.goal.active)
    got = states(h)
    assert [s['state'] for s in got[:2]] == ['planning', 'moving'] and got[-1]['state'] == 'arrived'
    assert all(s['goal_id'] == gid and s['policy'] == 'start' for s in got)
    path = got[0]['path']
    assert path[0] == [-3., 0.] and path[-1] == [3., 0.] and any(3 <= p[1] <= 4 for p in path)  # 문으로
    moving = [o for o in outs if any(o)]
    first = next(o for o in moving if o[0])
    assert round(first[0], 6) == .03  # 찍은 목표 시작 .03 (command-slew-selftest)
    assert max(o[0] for o in outs) == pytest.approx(1.2)  # 찍은 목표 1.2 (model-settings-selftest)
    assert math.hypot(h.body.x - 3, h.body.y) <= .3
    assert any(s['state'] == 'moving' and s['remaining_m'] is not None for s in got)
    assert not h.hub.session.core.latch
    run(h, 40)
    assert h.hub.session.core.out == Z  # 끝난 뒤 가감속으로 0


def test_hand_cancels_without_latch_and_the_hand_input_goes_through(h):
    goal(h)
    run(h, 200)
    assert h.goal.active and any(h.hub.session.core.out)
    assert server_cmd(h, Z) and h.goal.active  # 화면의 0 (심장 박동) 은 목표를 덮지 않는다
    assert server_cmd(h, [0, 0, .5]) == [0, 0, .5]
    last = states(h)[-1]
    assert (last['state'], last['reason']) == ('cancelled', 'HAND')
    assert not h.goal.active and not h.hub.session.core.latch


def test_stop_cancels_and_latches(h):
    goal(h)
    run(h, 100)
    h.observer.receive({'t': 'stop', 'cause': 'user_stop', 'stop_ref': 1})
    last = states(h)[-1]
    assert (last['state'], last['reason']) == ('cancelled', 'STOP')
    assert h.hub.session.core.latch and h.hub.session.core.out == Z


def test_lease_change_cancels_lease_lost(h):
    goal(h)
    run(h, 50)
    server_lease(h, uid())
    assert states(h)[-1]['reason'] == 'LEASE_LOST' and not h.goal.active


def test_screen_cancel_and_replace(h):
    first = goal(h)
    run(h, 20)
    second = goal(h, x=-3., y=3.)
    got = states(h)
    assert {'goal_id': first, 'state': 'cancelled', 'reason': 'REPLACED'}.items() <= next(
        s for s in got if s['goal_id'] == first and s['state'] == 'cancelled').items()
    h.observer.receive({'t': 'goal.cancel', 'goal_id': first, 'reason': 'CANCELLED'})
    assert h.goal.active  # 지난 목표 id 는 지금 목표를 끊지 않는다
    h.observer.receive({'t': 'goal.cancel', 'goal_id': second, 'reason': 'CANCELLED'})
    assert states(h)[-1]['reason'] == 'CANCELLED' and not h.goal.active


@pytest.mark.parametrize('case, reason', [('map', 'MAP_MISMATCH'), ('wall', 'NO_PATH'), ('lease', 'LEASE_LOST'),
                                          ('latched', 'LATCHED'), ('pose', 'NO_POSE'), ('no_board', 'NO_MAP')])
def test_refusals(h, case, reason):
    over = {}
    if case == 'map':
        over['map_version_id'] = uid()
    if case == 'no_board':
        h.goal.occupancy = None  # 판은 맞고 이 층 점유판만 못 읽음 (Codex 05:02: 예전엔 MAP_MISMATCH)
    if case == 'wall':
        over.update(x=0.05, y=0.)  # 벽 칸
    if case == 'lease':
        over['lease_id'] = uid()
    if case == 'latched':
        h.observer.receive({'t': 'stop', 'cause': 'user_stop', 'stop_ref': 1})
    if case == 'pose':
        h.goal.pose = lambda: None
    goal(h, **over)
    run(h, 2)
    last = states(h)[-1]
    assert (last['state'], last['reason']) == ('failed', reason)
    assert not h.goal.active


def test_blocked_retries_once_then_fails(h):
    goal(h, x=-3., y=3.)
    h.goal.occupancy.front = lambda x, y, yaw, **_: (.5, [])  # 앞 0.5 m 막힘 (예전 BLOCK_RANGE .6)
    run(h, 400, until=lambda: not h.goal.active)
    got = states(h)
    assert [s['state'] for s in got].count('planning') == 2  # 처음 · 다시 찾기 한 번 (예전 finish retried)
    assert (got[-1]['state'], got[-1]['reason']) == ('failed', 'BLOCKED')
    assert not h.hub.session.core.latch


def test_ame2_sends_world_goal_lines_with_a_carrier_command(h):
    h.mode = 'ame2'
    goal(h, x=-1., y=2., yaw=1.0)
    outs = run(h, 30)
    assert AME2_CARRIER in outs
    points = [p for p in h.child if p is not None]
    assert points and all(len(p) == 3 for p in points)
    assert points[-1][:2] == (-1., 2.) and points[-1][2] == 1.0  # 하나뿐인 경유점 = 찍은 점, 찍은 방향
    assert states(h)[0]['policy'] == 'ame2'
    h.observer.receive({'t': 'stop', 'cause': 'user_stop', 'stop_ref': 1})
    assert h.child[-1] is None  # STOP 이 자식 목표를 지운다


def test_hand_during_the_post_arrival_ramp_takes_over_at_once(h):
    goal(h, x=-1.5, y=0.)
    run(h, 2000, until=lambda: not h.goal.active)
    assert h.goal.braking is not None  # START: 끝난 뒤 가감속으로 0 까지
    assert server_cmd(h, [0, 0, .5]) == [0, 0, .5]
    assert h.goal.braking is None
    run(h, 3)
    assert h.hub.session.core.out[2] == .5 or h.hub.session.core.out == Z  # 가감속이 손 입력을 덮지 않는다


# ---- 판 1.2: 여러 점 · 이어 붙이기 · 도착은 잠금 아님 ----

@pytest.mark.parametrize('mode', ['start', 'classic'])
@pytest.mark.parametrize('when', ['at_arrival', 'later'])
def test_arrival_is_not_a_latch_and_the_stick_moves_at_once(h, mode, when):
    """팀장 01:06: 도착 = 서기만, 조종권 그대로. 도착 뒤 막대 cmd 는 바로 움직인다 (도착 바로 그 틱에도,
    화면이 0 을 보내며 서 있은 뒤에도). 화면의 0 은 목표가 도는 동안 무시되고 (목표를 덮지 않음), 끝나면 다시 들어간다."""
    h.mode = mode
    goal(h, x=-1.5, y=0.)
    run(h, 2000, until=lambda: not h.goal.active, screen=True)
    assert states(h)[-1]['state'] == 'arrived'
    if when == 'later':
        run(h, 60, screen=True)
        assert h.hub.session.core.out == Z and h.goal.braking is None
    assert not h.hub.session.core.latch and h.observer.server_lease == h.lease
    assert server_cmd(h, [.5, 0, 0]) == [.5, 0, 0]
    assert server_cmd(h, [.5, 0, .5]) == [.5, 0, .5]  # 이어지는 손 입력도 그대로
    assert states(h) == []  # 끝난 목록에 손 입력이 또 상태를 내지 않는다


def test_failure_ends_without_latch(h):
    """STOP 잠금은 사람 STOP 일 때만: 막힘 · 길 없음은 잠그지 않고 손 조종이 바로 이어진다."""
    goal(h, x=-3., y=3.)
    h.goal.occupancy.front = lambda x, y, yaw, **_: (.5, [])
    run(h, 400, until=lambda: not h.goal.active)
    assert states(h)[-1]['reason'] == 'BLOCKED'
    run(h, 60, screen=True)
    assert not h.hub.session.core.latch
    assert server_cmd(h, [0, 0, .5]) == [0, 0, .5]


def marks_of(s):
    return [(m['x'], m['y'], m['state']) for m in s['marks']]


def test_appended_points_are_passed_in_order_and_the_last_stops(h):
    """예전 addMark (main.js 890~905): 가는 중이면 마지막 점에서 이어 길을 찾아 같은 실행기 끝에 붙인다.
    중간 점은 지나가기만 하고 (도착 없음 · 0 으로 서지 않음), 점을 지날 때마다 moving 이 한 번, 마지막 점에서 선다."""
    gid = goal(h, x=-1.5, y=0.)
    run(h, 30)
    follower = h.goal.goal['follower']
    second = goal(h, x=-1.5, y=2., append=True)
    third = goal(h, x=-3.5, y=2., append=True)
    outs = run(h, 6000, until=lambda: not h.goal.active)
    got = states(h)
    assert {s['goal_id'] for s in got} == {gid}  # 목록 하나에 goal_id 하나 (이어 붙인 요청 id 는 쓰지 않음)
    assert second not in str(got) and third not in str(got)
    assert [s['state'] for s in got].count('arrived') == 1 and got[-1]['state'] == 'arrived'
    moving = [s for s in got if s['state'] == 'moving']
    passes = [s for a, s in zip(moving, moving[1:]) if s['index'] != a['index']]
    assert [s['index'] for s in passes] == [1, 2]  # 첫째 · 둘째 점을 지날 때 한 번씩
    assert marks_of(passes[0]) == [(-1.5, 0., 'passed'), (-1.5, 2., 'current'), (-3.5, 2., 'pending')]
    assert marks_of(got[-1]) == [(-1.5, 0., 'passed'), (-1.5, 2., 'passed'), (-3.5, 2., 'passed')]
    assert got[-1]['index'] == 2
    assert h.goal.goal is None and follower.max_vx == pytest.approx(1.2)
    assert math.hypot(h.body.x + 3.5, h.body.y - 2.) <= .3
    # 중간 점 근처에서 0 으로 서지 않는다 (지나가기만): 처음 출발 뒤 끝 가감속 전까지 vx · wz 가 함께 0 인 틱이 없다
    begun = next(k for k, o in enumerate(outs) if o[0])
    assert all(any(o) for o in outs[begun:-5])


def test_delete_drops_the_last_point_first_then_the_one_before(h):
    """팀장 12/05 19:46: 화면 Delete = goal.cancel last. 한 번에 가장 늦게 찍은 점 하나, 또 누르면 그 앞 점.
    지금 가는 점 하나만 남으면 목록째 취소. 남은 점까지 가서 선다."""
    gid = goal(h, x=-1.5, y=0.)
    run(h, 30)
    goal(h, x=-1.5, y=2., append=True)
    goal(h, x=-3.5, y=2., append=True)
    run(h, 30)
    assert len(h.goal.goal['marks']) == 3
    h.observer.receive({'t': 'goal.cancel', 'goal_id': gid, 'reason': 'CANCELLED', 'last': True})
    assert [p[:2] for p in h.goal.goal['marks']] == [(-1.5, 0.), (-1.5, 2.)]
    assert max(h.goal.goal['owner']) == 1
    assert marks_of(states(h)[-1]) == [(-1.5, 0., 'current'), (-1.5, 2., 'pending')]
    h.observer.receive({'t': 'goal.cancel', 'goal_id': gid, 'reason': 'CANCELLED', 'last': True})
    assert [p[:2] for p in h.goal.goal['marks']] == [(-1.5, 0.)]
    run(h, 6000, until=lambda: not h.goal.active)
    assert states(h)[-1]['state'] == 'arrived'
    assert math.hypot(h.body.x + 1.5, h.body.y) <= .3
    # 하나만 남은 목록에서 Delete = 목록째 취소
    gid = goal(h, x=-3.5, y=0.)
    run(h, 30)
    h.observer.receive({'t': 'goal.cancel', 'goal_id': gid, 'reason': 'CANCELLED', 'last': True})
    end = states(h)[-1]
    assert h.goal.goal is None and end['state'] == 'cancelled' and end['reason'] == 'CANCELLED'


def test_delete_drops_an_appended_point_still_being_planned(h):
    """길을 찾는 중인 이어 붙인 점이 먼저 빠진다 (찾기는 버림, 실행기 경유점은 그대로)."""
    gid = goal(h, x=-1.5, y=0.)
    run(h, 30)
    points = list(h.goal.goal['follower'].points)
    goal(h, x=-1.5, y=2., append=True)
    h.observer.receive({'t': 'goal.cancel', 'goal_id': gid, 'reason': 'CANCELLED', 'last': True})
    assert h.goal.goal['adding'] == [] and h.goal.goal['pending'] == []
    run(h, 6000, until=lambda: not h.goal.active)
    end = states(h)[-1]
    assert end['state'] == 'arrived' and len(end['marks']) == 1
    assert h.goal.goal is None and points


def test_append_keeps_the_same_run_settings(h):
    """예전 appendedGoal (sim-time-settings-selftest 164 줄): 이어 붙인 점은 이번 출발의 설정 그대로.
    같은 실행기에 붙으므로 시작 .03 램프를 다시 하지 않고 1.2 를 그대로 잇는다."""
    goal(h, x=-1.5, y=0.)
    run(h, 30)
    follower = h.goal.goal['follower']
    h.mode = 'ame2'  # 가는 중 모드가 바뀌어도 이어 붙인 점은 이번 출발 설정
    goal(h, x=-3.5, y=0., append=True)
    assert h.goal.goal['follower'] is follower and h.goal.goal['policy'] == 'start'
    before = h.hub.session.core.out[0]
    run(h, 1)
    assert h.hub.session.core.out[0] >= before - .1


def test_append_without_a_list_starts_one_and_plain_goal_replaces(h):
    gid = goal(h, x=-1.5, y=0., append=True)
    run(h, 2)
    got = states(h)
    assert got[0]['goal_id'] == gid and 'REPLACED' not in str(got)
    run(h, 10)
    other = goal(h, x=-3.5, y=0.)
    run(h, 2)
    got = states(h)
    assert next(s for s in got if s['goal_id'] == gid)['reason'] == 'REPLACED'
    assert got[-1]['goal_id'] == other and marks_of(got[-1]) == [(-3.5, 0., 'current')]


def test_append_without_a_path_keeps_the_list(h):
    gid = goal(h, x=-1.5, y=0.)
    run(h, 10)
    goal(h, x=0.05, y=0., append=True)  # 벽 칸
    run(h, 2)
    got = states(h)
    refused = [s for s in got if s['reason'] == 'NO_PATH']
    assert refused and refused[-1]['state'] == 'moving' and refused[-1]['goal_id'] == gid
    assert h.goal.active and len(h.goal.goal['marks']) == 1


def test_blocked_retry_replans_the_remaining_points(h):
    """예전 finish: 막히면 지금 자리에서 남은 목적지들로 한 번 다시 찾는다."""
    goal(h, x=-1.5, y=0.)
    goal(h, x=-1.5, y=2., append=True)
    run(h, 5)
    plans = []
    find = h.goal.occupancy.find_path
    h.goal.occupancy.find_path = lambda a, b, extra=(): plans.append(b) or find(a, b, extra)
    h.goal.occupancy.front = lambda x, y, yaw, **_: (.5, [])
    run(h, 400, until=lambda: not h.goal.active)
    assert plans[:2] == [(-1.5, 0.), (-1.5, 2.)]


# goal_map: 시뮬 자식 (apps/simagent/world.mjs mapSource) 과 같은 자리에서 점유판을 읽는다 (Codex 재검증 05:02 20).
import json as _json
from pathlib import Path as _Path
from foothold_agent.mujoco_bridge.__main__ import goal_map

SITE_MAPS = ['site-factory-f2', 'site-factory-roof', 'site-tunnel-a', 'site-tunnel-b', 'site-overseas-ground',
             'site-overseas-pipes']


def tiny_board(folder, name='map.json'):
    import base64
    folder.mkdir(parents=True)
    (folder / name).write_text(_json.dumps(dict(origin=[0, 0, 0], res=.5, w=2, h=2, floor_id='f1', floor_z=0.,
                                                px=base64.b64encode(bytes([254, 254, 0, 254])).decode())))


def test_goal_map_reads_an_outside_listed_world(tmp_path):
    tiny_board(tmp_path / 'site-tunnel-a')
    (tmp_path / 'maps.json').write_text(_json.dumps([{'id': 'site-tunnel-a', 'name': 'A'}]))
    env = {'FH_SIM_MAP': 'site-tunnel-a', 'FH_SIM_MAPS_DIR': str(tmp_path)}
    board = goal_map(env, 'f1')
    assert board is not None and (board.w, board.h) == (2, 2)
    assert goal_map({'FH_SIM_MAP': 'site-tunnel-a'}, 'f1') is None              # 밖 폴더 없음
    (tmp_path / 'maps.json').write_text(_json.dumps([{'id': 'other', 'name': 'B'}]))
    assert goal_map(env, 'f1') is None                                          # 밖 목록에 없음 (world.mjs 와 같이)


def test_goal_map_packaged_world_wins_over_outside_folder(tmp_path):
    tiny_board(tmp_path / 'factory-site')
    (tmp_path / 'maps.json').write_text(_json.dumps([{'id': 'factory-site', 'name': 'x'}]))
    board = goal_map({'FH_SIM_MAP': 'factory-site', 'FH_SIM_MAPS_DIR': str(tmp_path)}, 'f1')
    assert board is not None and board.w > 2                                    # 저장소 판 (밖 2 x 2 가 아님)


@pytest.mark.parametrize('map_id', ['factory-site', 'terrain-course'])
def test_goal_map_packaged_field_worlds(map_id):
    assert goal_map({'FH_SIM_MAP': map_id}, 'f1') is not None


import os as _os
OUTSIDE = _Path(_os.environ.get('FH_SIM_MAPS_DIR') or '/nonexistent')   # 시뮬 관리자에 넘기는 그 폴더


@pytest.mark.skipif(not (OUTSIDE / 'maps.json').is_file(), reason='FH_SIM_MAPS_DIR (Git 밖 현장 지도 월드 폴더) 가 없는 기기')
@pytest.mark.parametrize('map_id', SITE_MAPS)
def test_goal_map_outside_field_worlds(map_id):
    """현장 시뮬 월드 6 곳 (큰 공장 1층 factory-site 는 저장소) 의 실제 점유판: 시뮬 자식이 읽는 그 폴더."""
    board = goal_map({'FH_SIM_MAP': map_id, 'FH_SIM_MAPS_DIR': str(OUTSIDE)}, 'f1')
    assert board is not None


class Steer:
    """가짜 HiPAN 망: 몸 틀 부목표 (관측 54:56) 쪽으로 돌며 0.5 m/s."""
    kind = 'fake'

    def __init__(self, _folder):
        pass

    def __call__(self, obs):
        import numpy as np
        dx, dy = obs[0, 54:56]
        return np.array([[.5 if abs(math.atan2(dy, dx)) < .5 else 0., 0., 1.2 * math.atan2(dy, dx)]], np.float32)


NAV = dict(obs45=[0.] * 45, lin_b=[0., 0., 0.], base_height=.3)


def hipan_on(h, monkeypatch, tmp_path, nav=True):
    import logging
    from foothold_agent.policy import hipan
    from foothold_agent.mujoco_bridge import goal as goal_mod
    monkeypatch.setattr(hipan, 'loaded', lambda env=None: (True, 'ok'))
    monkeypatch.setattr(hipan, 'Actor', Steer)
    monkeypatch.setenv('FH_HIPAN_MODEL', str(tmp_path))
    if nav:   # mujoco_bridge.__main__.Pose.nav 와 같은 꼴 (재료, 받은 시각)
        monkeypatch.setattr(Body, 'nav', property(lambda b: (NAV, b.h.clock.t)), raising=False)
    else:
        h.body.nav = None
    return goal_mod, logging


def test_hipan_drives_the_goal_when_bundle_and_observation_are_there(h, monkeypatch, tmp_path, caplog):
    _, logging = hipan_on(h, monkeypatch, tmp_path)
    from foothold_agent.policy import hipan
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        goal(h)
        run(h, 4000, until=lambda: not h.goal.active)
    assert isinstance(h.goal._hipan[1], hipan.HeightGrid)
    assert states(h)[-1]['state'] == 'arrived' and math.hypot(h.body.x - 3, h.body.y) <= .3
    lines = [r.getMessage() for r in caplog.records]
    assert any('nav=hipan why=ok' in m for m in lines) and not any('nav=grid' in m for m in lines)


def test_hipan_without_child_observation_falls_back_to_grid_and_says_why(h, monkeypatch, tmp_path, caplog):
    _, logging = hipan_on(h, monkeypatch, tmp_path, nav=False)
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        goal(h)
        run(h, 4000, until=lambda: not h.goal.active)
    assert states(h)[-1]['state'] == 'arrived'
    assert any('nav=grid why=hipan_obs_missing' in r.getMessage() for r in caplog.records)


# ---- 12/05 Codex final4 막음 1: 실제 정본 묶음 · 모델 없음의 까닭이 화면까지 ----
CANON_DIR = '/home/jay/data/foothold/hipan-e5750-onnx'   # apps/simmgr/mujoco_launcher.HIPAN_DEFAULT (12/06 정본 E m5750)
BACK_DIR = '/home/jay/data/foothold/hipan-m3200-onnx'    # 되돌리기 (앞 정본 ctrl m3200)


def goal_nav_pings(h):
    """서버가 ping features 에 goal_nav 를 알린 연결 (판 1.5 서버)."""
    receive = h.observer.receive
    h.observer.receive = lambda f: receive({**f, 'features': ['metrics', 'gait_message', 'goal_nav']} if f.get('t') == 'ping' else f)


@pytest.mark.parametrize('folder, onnx, canon, width', [
    (CANON_DIR, 'hipan-e-m5750.onnx', 'hipan-e-m5750@547dc9aa1ee5', 2402),
    (BACK_DIR, 'hipan-ctrl-m3200.onnx', 'hipan-ctrl-m3200@d6c96853195e', 2401)])
def test_real_canon_bundle_is_chosen_for_a_start_goal_not_a_stand_in(h, monkeypatch, caplog, folder, onnx, canon, width):
    """대역 없이: 정본 폴더 (sha 대조) 로 START 목표가 nav=hipan, 실제 망 (Actor) 이 속도를 낸다. 화면 프레임에 nav=hipan.
    되돌리기: FH_HIPAN_MODEL 하나를 m3200 폴더로 주면 그 판 (2,401 칸) 으로 돈다."""
    import logging
    from foothold_agent.policy import hipan
    if not (Path(folder) / onnx).is_file():
        pytest.skip('HiPAN 정본 묶음이 없는 기기')
    monkeypatch.setattr(hipan, '_loaded', None)
    monkeypatch.setattr(hipan, '_active', hipan.CANONS[0])
    monkeypatch.setenv('FH_HIPAN_MODEL', folder)
    monkeypatch.setattr(Body, 'nav', property(lambda b: (NAV, b.h.clock.t)), raising=False)
    goal_nav_pings(h)
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        goal(h)
        outs = run(h, 100)
    actor = h.goal._hipan[0]
    assert type(actor) is hipan.Actor and actor.kind in ('onnx', 'numpy') and actor.width == width
    assert isinstance(h.goal.goal['follower'], hipan.HipanFollower) and h.goal.goal['follower'].ticks > 0
    assert any(abs(o[0]) + abs(o[2]) > 0 for o in outs)   # 실제 망 출력이 걸음 명령으로
    lines = [r.getMessage() for r in caplog.records]
    assert any('nav=hipan why=ok canon=' + canon in m for m in lines)
    assert not any('nav=grid' in m for m in lines)
    moving = [s for s in h.sent if s['state'] == 'moving']
    assert moving and all(s['nav'] == 'hipan' and s['nav_why'] == 'ok' for s in moving)


def test_missing_bundle_goes_grid_and_the_screen_gets_why(h, monkeypatch, caplog):
    """모델이 없으면 지금처럼 격자 길로 도착하고, NAV_SELECT 와 goal.state nav_why 로 까닭을 남긴다."""
    import logging
    from foothold_agent.policy import hipan
    monkeypatch.setattr(hipan, '_loaded', None)
    monkeypatch.setenv('FH_HIPAN_MODEL', '/nonexistent/hipan')
    goal_nav_pings(h)
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        goal(h)
        run(h, 4000, until=lambda: not h.goal.active)
    got = states(h)
    assert got[-1]['state'] == 'arrived'
    assert all(s['nav'] == 'grid' and s['nav_why'] == 'hipan_not_installed' for s in got)
    assert any('nav=grid why=hipan_not_installed' in r.getMessage() for r in caplog.records)


def test_old_server_never_gets_the_nav_fields(h, monkeypatch):
    """ping features 에 goal_nav 가 없는 (옛) 서버로는 nav · nav_why 를 빼고 보낸다 (extra=forbid 로 거절되지 않게)."""
    from foothold_agent.policy import hipan
    monkeypatch.setattr(hipan, '_loaded', None)
    monkeypatch.setenv('FH_HIPAN_MODEL', '/nonexistent/hipan')
    goal(h)
    run(h, 4000, until=lambda: not h.goal.active)
    h.observer.receive({'t': 'ping'})   # 남은 goal.state 를 서버 쪽으로 내보낸다 (Observer._finish)
    sent = h.sent
    assert sent and sent[-1]['state'] == 'arrived'
    assert not any('nav' in s or 'nav_why' in s for s in sent)


def test_follow_goals_stay_under_the_cap_and_keep_speed_when_replaced(h):
    # 「따라와」 (12/06): 서버가 몸 기준 목표를 speed_max 0.5 로 자주 바꿔 냄. 격자 A* · 0.5 m/s 까지만, 바꿀 때 0 으로 서지 않음
    from foothold_agent import voice
    voice.GOAL_FAILS.clear()
    def follow(x, y=0.):
        gid = uid()
        h.observer.receive({'t': 'goal', 'request_id': gid, 'lease_id': h.lease, 'goal_id': gid, 'frame': 'body',
                            'x': x, 'y': y, 'yaw': None, 'speed_max': .5})
        return gid
    follow(1.5)
    assert h.goal.navigator == 'grid'
    outs = run(h, 60)
    assert max(o[0] for o in outs) == pytest.approx(.5, abs=1e-6)
    before = h.hub.session.core.out[0]
    assert before > .4
    last = follow(1.5)
    after = run(h, 3)
    assert min(o[0] for o in after) > .3          # 바꾼 뒤에도 0 으로 떨어지지 않음 (톱니 없음)
    assert max(o[0] for o in run(h, 60)) <= .5 + 1e-6
    h.observer.receive({'t': 'goal.cancel', 'goal_id': last, 'reason': 'PERSON_LOST'})
    assert not h.goal.active and list(voice.GOAL_FAILS) == ['PERSON_LOST']
    voice.GOAL_FAILS.clear()

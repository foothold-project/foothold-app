"""경로 구역 (12/03): 실측 지도 한 판 위 실행 경로의 접근 금지 · 감속 판정 (실기 · 시뮬 같은 규칙)."""
from types import SimpleNamespace as NS
from uuid import uuid4

import pytest

from apps.server.fh_server.zones import SLOW_DEFAULT_MPS, first_contact, route_zones

FLOOR, MAP = str(uuid4()), str(uuid4())
BOX = [[2., -1.], [4., -1.], [4., 1.], [2., 1.]]


def point(x, y, name=None):
    return dict(x=x, y=y, yaw=0., floor_id=FLOOR, map_version_id=MAP, mission_id=str(uuid4()), mission_version=1,
                **({'name': name} if name else {}))


def scenario(*points, finish='STAY'):
    return NS(waypoints=list(points), finish={'mode': finish}, map_version_ids=[MAP])


def zones(*items):
    return {MAP: {'zones': list(items), 'connectors': []}}


@pytest.mark.parametrize('a,b,hit', [((0, 0), (6, 0), (2., 0.)), ((6, 0), (0, 0), (4., 0.)),
                                     ((3, 0), (6, 0), (3., 0.)), ((0, 2), (6, 2), None),
                                     ((0, 1), (6, 1), (2., 1.))])  # boundary touch counts (closed polygon)
def test_first_contact_is_the_first_touching_point_along_the_leg(a, b, hit):
    assert first_contact(a, b, BOX) == (pytest.approx(hit) if hit else None)


def test_no_go_crossed_by_a_straight_leg_refuses_with_zone_leg_and_point():
    found = route_zones(scenario(point(0, 0, '입구'), point(6, 0)), zones(dict(id='n', type='NO_GO', name='변전소', polygon=BOX)))
    assert [(where, zone['id'], hit) for where, zone, hit in found.no_go] == [('지점 1 → 지점 2', 'n', (2., 0.))]
    # 팀장 12/03: one line, zone and leg only; the point stays in detail (map), not in the text
    assert found.message() == '변전소 를 지나갑니다 · 지점 1 → 지점 2'
    assert found.detail()['hits'][0] == dict(where='지점 1 → 지점 2', zone_id='n', zone_name='변전소', x=2., y=0.)


@pytest.mark.parametrize('name,said', [('금지 구역 2', '금지 구역 2 를'), ('금지 구역 3', '금지 구역 3 을'),
                                       ('변전실', '변전실 을'), ('탱크', '탱크 를'), ('Zone A', 'Zone A을(를)')])
def test_object_particle_follows_the_last_sound(name, said):
    from apps.server.fh_server.zones import object_particle
    assert object_particle(name) == said


def test_no_go_beside_the_route_and_area_zones_do_not_refuse():
    found = route_zones(scenario(point(0, 0), point(6, 0)), zones(
        dict(id='n', type='NO_GO', name='변전소', polygon=[[2., 3.], [4., 3.], [4., 5.], [2., 5.]]),
        dict(id='a', type='AREA', name='마당', polygon=BOX)))
    assert found.no_go == [] and found.max_speed_mps is None


def test_return_leg_and_waypoint_inside_are_checked():
    back = route_zones(scenario(point(0, 0), point(0, 3), finish='RETURN_TO_START'),
                       zones(dict(id='n', type='NO_GO', name='벽 앞', polygon=[[-1., 1.], [1., 1.], [1., 2.], [-1., 2.]])))
    assert {where for where, _, _ in back.no_go} == {'지점 1 → 지점 2', '지점 2 → 지점 1'}
    inside = route_zones(scenario(point(3, 0)), zones(dict(id='n', type='NO_GO', name='변전소', polygon=BOX)))
    assert [(where, hit) for where, _, hit in inside.no_go] == [('지점 1', (3., 0.))]


def test_slow_zones_cap_at_the_lowest_speed_on_the_route():
    slow = lambda i, polygon, speed=None: dict(id=i, type='SLOW', name=i, polygon=polygon,
                                               **({'max_speed_mps': speed} if speed else {}))
    found = route_zones(scenario(point(0, 0), point(6, 0)), zones(slow('a', BOX, .8),
        slow('b', [[5., -1.], [7., -1.], [7., 1.], [5., 1.]], .5), slow('off', [[0., 5.], [1., 5.], [1., 6.]], .3)))
    assert found.no_go == [] and found.max_speed_mps == .5
    legacy = route_zones(scenario(point(0, 0), point(6, 0)), zones(slow('a', BOX)))
    assert legacy.max_speed_mps == SLOW_DEFAULT_MPS


def test_simulation_run_speed_cap_lasts_from_start_to_its_terminal_report():
    from apps.server.fh_server.realtime import Realtime
    sent = []
    rt = NS(agents={}, runs={}, put=lambda peer, body: sent.append(body['max_speed_mps']))
    for name in ('put_limits', 'set_zone_cap', 'zone_cap_ended'):
        setattr(rt, name, getattr(Realtime, name).__get__(rt))
    peer = NS(simulation=True, closing=False, robot_speed_cap=1.)
    rt.agents['r'] = peer
    rt.set_zone_cap('r', peer, 'run-1', .4)
    rt.zone_cap_ended('r')                       # no report yet: the cap stays
    rt.runs['r'] = {'run_id': 'run-1', 'status': 'MOVING'}
    rt.zone_cap_ended('r')
    rt.runs['r']['status'] = 'COMPLETED'
    rt.zone_cap_ended('r')                       # terminal: back to the robot's own cap
    assert sent == [.4, 1.]
    peer.robot_speed_cap = None
    rt.set_zone_cap('r', peer, 'run-2', .5)
    rt.zone_cap_ended('r', 'other-run')          # a different run's refusal does not release it
    rt.zone_cap_ended('r', 'run-2')              # this run was not delivered
    rt.set_zone_cap('r', peer, 'run-3', None)    # no zone and nothing held: nothing sent
    assert sent == [.4, 1., .5, None]

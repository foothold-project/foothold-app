from datetime import date
from uuid import UUID

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from apps.contracts.models import OrgSettings
from apps.server.fh_server.demo_org import COMPANY
from apps.server.fh_server.models import Organization, Robot, User
from apps.server.tools import sim_daily_history as daily
from apps.server.tools.sim_ui1_history import FACTORY_YARD, fleet_history_links, select_clips, validate_fleet_roster
from apps.server.tools.sim_history_batch import BatchError
from foothold_agent.mujoco_bridge.route import Grid


def test_demo_roster_resolves_same_tenant_and_active_assignees(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine)
    org = seeded['org']
    morning, afternoon = [seeded['robots'][key] for key in ('mine', 'theirs')]
    try:
        with Session(engine) as db, db.begin():
            db.get(Organization, org).name = COMPANY
            for rid, name, operator in ((morning, 'K-03', '운영자 A'), (afternoon, 'K-05', '운영자 C')):
                robot = db.get(Robot, rid)
                robot.name, robot.simulation = name, True
                db.get(User, robot.owner_user_id).display_name = operator
        assert daily.roster_robots(factory, org) == [morning, afternoon]
        with Session(engine) as db, db.begin():
            db.get(User, seeded['users']['two']).locked = True
        with pytest.raises(BatchError, match='K-05'):
            daily.roster_robots(factory, org)
    finally:
        engine.dispose()


def test_calendar_reproducible_and_reads_the_same_busy_hours_as_the_schedule():
    robots = [UUID(int=1), UUID(int=2)]
    busy = [
        dict(day='mon', start='08:00', end='09:30', label='morning deliveries'),
        dict(day='mon', start='09:35', end='09:50', label='forklift convoy'),
    ]
    settings = OrgSettings(busy_hours=busy)
    end = date(2026, 11, 28)
    result = list(daily.calendar(1129, end, robots, settings))
    assert list(daily.calendar(1129, end, robots, settings)) == result
    assert list(daily.calendar(1130, end, robots, settings)) != result
    assert len(result) == 30 and result[0][1][0][-1] == 'demo'
    assert sum(len(shifts) for _, shifts in result) == 59
    no_busy = list(daily.calendar(1129, end, robots, OrgSettings()))
    assert result != no_busy
    for day, shifts in result:
        for _, start, label, drill in shifts:
            if label == 'morning deliveries':
                assert day.weekday() == 0 and (start.hour, start.minute) > (9, 50)
        if shifts[0][-1] == 'opposing':
            assert len(shifts) == 2
            assert shifts[0][1] == shifts[1][1]


def test_conflict_uses_sim_positions_at_the_same_time():
    def episode(points):
        return dict(frames=dict(items=[[at, [], [x, y, .4], []] for at, x, y in points]),
                    end=dict(t=1.), alerts=[])

    left = episode([(0., 0., 0.), (.1, 1., 0.)])
    right = episode([(0., 2., 0.), (.1, 1.6, 0.)])
    a = dict(start='2026-11-07T10:00:00+09:00', robot='left')
    b = dict(start='2026-11-07T10:00:01+09:00', robot='right')
    with pytest.raises(BatchError, match='did not produce'):
        daily.record_conflict(left, right, a, b)
    assert not left['alerts'] and not right['alerts']
    daily.record_conflict(left, right, a, dict(b, start=a['start']))
    assert left['alerts'][0]['t'] == right['alerts'][0]['t'] == .1
    assert left['alerts'][0]['distance_m'] == .6
    assert left['alerts'][0]['peer_robot_id'] == 'right'
    assert right['alerts'][0]['peer_robot_id'] == 'left'


def test_new_map_opposing_route_is_in_the_approved_coordinate_frame():
    grid = Grid([[0] * 40 for _ in range(40)], .25, (315., -740.), inflate_m=0.)
    terminals, checkpoints = daily.approved_routes(grid, (320., -735., 0.))
    assert len(checkpoints) >= 3
    assert all(grid.free(*grid.cell(*point[:2])) for point in terminals)
    assert grid.line_free(*(grid.cell(*point[:2]) for point in terminals))


def test_live_demo_fleet_ids_and_names_are_excluded(tmp_path):
    other = UUID(int=9)
    live = tmp_path / 'fleet.json'
    live.write_text(f'[{{"robot_id":"{other}","name":"K-02"}}]')
    assert daily.fleet_exclusions(live) == {other}
    assert daily.is_live_demo(UUID(int=1), 'K-08 시뮬', {other})
    assert daily.is_live_demo(other, 'renamed', {other})
    assert not daily.is_live_demo(UUID(int=1), 'S30 오전', {other})


@pytest.mark.parametrize('robot_count', [2, 3, 4, 6, 9])
def test_full_roster_has_one_slot_each_day_and_defined_site_incidents(robot_count):
    robots = list(range(robot_count))
    conditions = ['forklift', 'shift handoff', 'person']
    # 혼잡 시간 없음이 이 시험의 전제. 2d74c59a 뒤 OrgSettings() 는 혼잡 기본값을 담는다.
    schedule = list(daily.roster_calendar(1129, date(2026, 11, 28), robots, OrgSettings(busy_hours=[]), conditions, demo=True))
    assert len(schedule) == 30
    for day, shifts in schedule:
        assert [shift[0] for shift in shifts] == robots
        assert all(shift[1].date() == day for shift in shifts)
        assert len({shift[1] for shift in shifts}) == robot_count - int(shifts[0][-1] == 'opposing')
    assert schedule[0][1][0][-1] == 'demo'
    assert sum(shift[-1] == 'battery' for _, shifts in schedule for shift in shifts) == len(robots)
    assert sum(shift[-1] == 'opposing' for _, shifts in schedule for shift in shifts) == 2
    assert all(sum(shift[-1] == condition for _, shifts in schedule for shift in shifts) == 1
               for condition in conditions)


def test_one_clipped_incident_per_robot_and_keep_the_other_events():
    specs = [dict(robot='a', drill='battery', condition=None),
             dict(robot='b', drill='battery', condition=None),
             dict(robot='a', drill='flood', condition='flood')]
    episodes = [dict(alerts=[dict(code='BATTERY_LOW', t=.2)],
                     end=dict(status='COMPLETED', t=2.), frames=dict(items=[[.2]])) for _ in range(2)]
    episodes.append(dict(alerts=[], end=dict(status='FAILED', t=.6), frames=dict(items=[[.6]])))
    select_clips(specs, episodes)
    assert [episode['clip_keys'] for episode in episodes] == [[], ['BATTERY_LOW-0'], ['RUN_FAILED']]
    assert episodes[0]['alerts']


def test_ui1_history_uses_original_visible_simulator_uuids(tmp_path):
    import json

    fleet = tmp_path / 'fleet8.json'
    fleet.write_text(json.dumps([dict(name=f'K-{i:02}', robot_id=str(UUID(int=i))) for i in range(1, 9)]))
    links, excluded = fleet_history_links(fleet)
    assert excluded == {UUID(int=1)}
    assert {links[UUID(int=i)] for i in (2, 3, 5, 6, 8)} == {FACTORY_YARD}
    assert daily.PLANT_ENTRY not in links.values()
    rosters = {}
    for robot, world in links.items():
        rosters.setdefault(world, []).append(robot)
    validate_fleet_roster(rosters, links, excluded, s8_only=True)
    with pytest.raises(BatchError, match='exactly the seven'):
        validate_fleet_roster({**rosters, 'extra/f1': [UUID(int=9)]}, links, excluded, s8_only=True)
    with pytest.raises(BatchError, match='exactly the seven'):
        validate_fleet_roster({**rosters, 'extra/f1': []}, links, excluded, s8_only=True)
    with pytest.raises(BatchError, match='assigned history maps'):
        validate_fleet_roster({daily.PLANT_ENTRY: list(links)}, links, excluded)
    with pytest.raises(BatchError, match='off-screen'):
        validate_fleet_roster({**rosters, 'extra/f1': list(excluded)}, links, excluded)


def test_drill_patrol_walks_past_the_drill_time():
    """A short corridor is walked back and forth so the drill (DRILL_AT_S) happens while walking."""
    import math
    start, far = (0., 0., 0.), (1.25, 0., math.pi)
    points = daily.patrol(start, far)
    walked = sum(math.dist(a[:2], b[:2]) for a, b in zip([start, *points], points))
    assert walked >= daily.PATROL_M and points[0][:2] == far[:2] and points[1][:2] == start[:2]
    assert daily.patrol(start, (20., 0., 0.)) == [(20., 0., 0.)]
    assert daily.DRILL_AT_S >= 10  # CLIP_PRE_S of walking before the incident

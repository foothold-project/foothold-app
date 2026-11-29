from datetime import date
from uuid import UUID

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from apps.contracts.models import OrgSettings
from apps.server.fh_server.demo_org import COMPANY
from apps.server.fh_server.models import Organization, Robot, User
from apps.server.tools import sim_daily_history as daily
from apps.server.tools.sim_history_batch import BatchError


def test_demo_roster_resolves_same_tenant_and_active_assignees(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine)
    org = seeded['org']
    morning, afternoon = [seeded['robots'][key] for key in ('mine', 'theirs')]
    try:
        with Session(engine) as db, db.begin():
            db.get(Organization, org).name = COMPANY
            for rid, name, operator in ((morning, 'K-03', '김도윤'), (afternoon, 'K-05', '박지훈')):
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

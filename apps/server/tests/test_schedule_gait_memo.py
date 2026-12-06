"""PERF-8830-1447 (12/06): GET /schedule 이 하루 892 칸마다 조직 설정을 다시 풀던 것. 한 응답 안에서는 로봇마다 한 번만 읽는다."""
from types import SimpleNamespace
from uuid import uuid4

from apps.server.fh_server import schedule
from apps.server.fh_server.models import Organization, Robot


class CountingDB:
    def __init__(self, robot, org):
        self.objects = {Robot: robot, Organization: org}
        self.calls = []

    def get(self, model, key):
        self.calls.append(model)
        return self.objects[model]


def test_robot_default_gait_read_once_per_robot():
    org = SimpleNamespace(settings={})
    robot = SimpleNamespace(id=uuid4(), org_id=uuid4(), default_gait=None, simulation=True)
    db = CountingDB(robot, org)
    slots = [SimpleNamespace(gait=None, scenario_id=uuid4(), robot_id=robot.id) for _ in range(5)]
    robots = {}
    got = [schedule.slot_gait(db, row, robots) for row in slots]
    expected = schedule.robot_gait(CountingDB(robot, org), robot)
    assert got == [(expected, False)] * 5
    assert db.calls == [Robot, Organization]


def test_slot_own_gait_and_no_scenario_unchanged():
    db = CountingDB(None, None)
    assert schedule.slot_gait(db, SimpleNamespace(gait='sport', scenario_id=None, robot_id=uuid4()), {}) == ('sport', True)
    assert schedule.slot_gait(db, SimpleNamespace(gait=None, scenario_id=None, robot_id=uuid4()), {}) == (None, False)
    missing = SimpleNamespace(gait=None, scenario_id=uuid4(), robot_id=uuid4())
    assert schedule.slot_gait(db, missing, None) == (schedule.DEFAULT_GAIT, False)
    assert db.calls == [Robot]

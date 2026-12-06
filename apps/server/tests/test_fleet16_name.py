"""fleet16.house_name: 무너진 집 시뮬 로봇은 K-nn 이름을 받는다 (팀장 12/06 15:52 「로봇 이름이 '무너진 집' 이냐?」)."""
from apps.server.tools import fleet16 as F


class Cur:
    def __init__(self, rows):
        self.rows = rows

    def execute(self, sql, args):
        pass

    def fetchall(self):
        return self.rows


def robot(name, world=None, archived=False):
    return dict(name=name, sim_world_id=world, archived_at='2026-12-05' if archived else None)


def test_house_robot_gets_next_unused_k_number_over_archived_ones():
    rows = [robot('K-02'), robot('K-15'), robot('K-17', archived=True), robot('Go2 X'), robot('시뮬 e40902e8', archived=True),
            robot('무너진 집', F.HOUSE_WORLD)]
    assert F.house_name(Cur(rows), F.ORG) == 'K-18'


def test_house_robot_already_k_named_keeps_its_name():
    rows = [robot('K-02'), robot('K-18', F.HOUSE_WORLD), robot('K-19', archived=True)]
    assert F.house_name(Cur(rows), F.ORG) == 'K-18'

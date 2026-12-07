"""go2x_charge_seed (PUBLIC-GAP 12/07 A8): Go2 X 충전 자리 = 큰 공장 1 층 승인 판의 「충전소 A」 좌표 · 짓지 않음 · 모호하면 멈춤."""
from apps.server.tools import go2x_charge_seed as S

F1 = dict(id='f-1', name='1층', level=1, approved_version_id='mv-7')
ROBOT = dict(id='r-x', name='Go2 X', charge_pose=None)


class Cur:
    def __init__(self, *answers):
        self.answers, self.sql = list(answers), []

    def execute(self, sql, args):
        self.sql.append((sql, args))

    def fetchall(self):
        return self.answers.pop(0)


def test_plan_puts_charge_point_a_of_approved_first_floor():
    p = S.plan(Cur([ROBOT], [dict(F1), dict(id='f-2', name='2층', level=2, approved_version_id='mv-9')],
                   [dict(x=12.5, y=-3.0), dict(x=12.5, y=-3.0)]), S.ORG)
    assert p['new'] == dict(floor_id='f-1', map_version_id='mv-7', x=12.5, y=-3.0, yaw=0.0, label='충전소 A')
    assert p['old'] is None and p['robot'] == 'r-x'


def test_plan_same_value_writes_nothing():
    pose = S.want_pose(F1, dict(x=1.0, y=2.0))
    assert S.plan(Cur([dict(ROBOT, charge_pose=pose)], [F1], [dict(x=1.0, y=2.0)]), S.ORG)['new'] is None


def test_plan_stops_when_ambiguous_or_missing():
    assert 'warn' in S.plan(Cur([]), S.ORG)                                                  # Go2 X 없음
    assert 'warn' in S.plan(Cur([ROBOT, ROBOT]), S.ORG)                                      # 이름 겹침
    assert 'warn' in S.plan(Cur([ROBOT], [dict(F1, approved_version_id=None)]), S.ORG)       # 승인 판 없음
    assert 'warn' in S.plan(Cur([ROBOT], [F1, dict(F1, id='f-9')]), S.ORG)                   # 1 층 둘
    assert 'warn' in S.plan(Cur([ROBOT], [F1], []), S.ORG)                                   # 충전소 A 없음
    assert 'warn' in S.plan(Cur([ROBOT], [F1], [dict(x=1, y=2), dict(x=5, y=2)]), S.ORG)     # 좌표 다름
    assert 'warn' in S.plan(Cur([ROBOT], [F1], [dict(x='1', y=2)]), S.ORG)                   # 수가 아님


def test_floor_name_first_then_level():
    assert S.pick_floor([dict(F1, name='1F', level=0)])[0]['name'] == '1F'
    assert S.pick_floor([dict(F1, name='지상', level=1)])[0]['name'] == '지상'


def test_sql_runs_on_migrated_schema(seeded):
    """세 SQL 이 지금 스키마에서 돈다 (열 이름 · 형). 쓰지 않음."""
    import psycopg
    from psycopg.rows import dict_row
    with psycopg.connect(seeded['urls']['migrate'].replace('postgresql+psycopg://', 'postgresql://'), row_factory=dict_row) as conn, conn.cursor() as cur:
        org = str(seeded['org'])
        cur.execute(S.ROBOT_SQL, (org, S.ROBOT)); cur.fetchall()
        cur.execute(S.FLOORS_SQL, (org, S.BUILDING)); assert cur.fetchall() == []
        cur.execute(S.POINTS_SQL, (org, '00000000-0000-4000-8000-000000000009', S.POINT)); assert cur.fetchall() == []
        conn.rollback()

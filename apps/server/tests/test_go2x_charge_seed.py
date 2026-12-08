"""go2x_charge_seed (PUBLIC-GAP 12/07 A8): Go2 X 충전 자리 = 큰 공장 1 층 승인 판의 「충전소 A」 좌표 · 짓지 않음 · 모호하면 멈춤."""
import json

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


def test_plan_any_existing_pose_writes_nothing():
    """비어 있을 때만 넣는다: 같은 값 · 사람이 정한 다른 값 모두 그대로 (Codex VERIFY-PUBLIC-GAP A8 1)."""
    pose = S.want_pose(F1, dict(x=1.0, y=2.0))
    assert S.plan(Cur([dict(ROBOT, charge_pose=pose)], [F1], [dict(x=1.0, y=2.0)]), S.ORG)['new'] is None
    other = dict(pose, x=40.0, label='충전소 3')
    assert S.plan(Cur([dict(ROBOT, charge_pose=other)], [F1], [dict(x=1.0, y=2.0)]), S.ORG)['new'] is None


def test_plan_stops_when_ambiguous_or_missing():
    assert 'warn' in S.plan(Cur([]), S.ORG)                                                  # Go2 X 없음
    assert 'warn' in S.plan(Cur([ROBOT, ROBOT]), S.ORG)                                      # 이름 겹침
    assert 'warn' in S.plan(Cur([ROBOT], [dict(F1, approved_version_id=None)]), S.ORG)       # 승인 판 없음
    assert 'warn' in S.plan(Cur([ROBOT], [F1, dict(F1, id='f-9')]), S.ORG)                   # 1 층 둘
    assert 'warn' in S.plan(Cur([ROBOT], [F1], []), S.ORG)                                   # 충전소 A 없음
    assert 'warn' in S.plan(Cur([ROBOT], [F1], [dict(x=1, y=2), dict(x=5, y=2)]), S.ORG)     # 좌표 다름
    assert 'warn' in S.plan(Cur([ROBOT], [F1], [dict(x='1', y=2)]), S.ORG)                   # 수가 아님
    assert 'warn' in S.plan(Cur([ROBOT], [F1], [dict(x=1.0, y=2.0), dict(x='1', y=2)]), S.ORG)  # 맞는 것 하나 + 틀린 것 섞임 (Codex A8 3)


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


def test_codex_repro_apply_and_revert_never_overwrite_later_saved_pose(seeded):
    """Codex VERIFY-PUBLIC-GAP A8 1 · 2 재현 (임시 Postgres · 시드 실기 로봇 하나):
    계획 뒤 사람이 저장하면 적용은 0 행 · 적용 뒤 사람이 다시 저장하면 되돌리기는 0 행 · 그대로면 되돌리기가 비움."""
    import psycopg
    from psycopg.rows import dict_row
    url = seeded['urls']['migrate'].replace('postgresql+psycopg://', 'postgresql://')
    org, rid = str(seeded['org']), str(seeded['robots']['mine'])
    with psycopg.connect(url, row_factory=dict_row) as conn, conn.cursor() as cur:
        mv = '00000000-0000-4000-8000-0000000000aa'
        seed = dict(floor_id=mv, map_version_id=mv, x=12.5, y=-3.0, yaw=0.0, label='충전소 A')
        human = dict(seed, x=40.0, label='충전소 3')
        now = lambda: (cur.execute('select charge_pose from robots where id = %s', (rid,)), cur.fetchone()['charge_pose'])[1]
        put = lambda v: cur.execute('update robots set charge_pose = %s::jsonb where id = %s', (None if v is None else json.dumps(v), rid))
        p = dict(robot=rid, old=None, new=seed)
        # 1) 계획 (비어 있음) 뒤 사람이 저장 → 적용은 아무것도 안 바꿈
        put(None); put(human)
        assert S.apply(cur, org, p) is None and now() == human
        # 2) 비어 있을 때 적용 → 들어감 · 그 뒤 사람이 다시 저장 → 옛 되돌리기 파일은 아무것도 안 바꿈
        put(None)
        undo = S.apply(cur, org, p)
        assert undo == dict(robot=rid, old=None, new=seed) and now() == seed
        put(human)
        assert S.revert(cur, org, undo) is False and now() == human
        # 3) 넣은 값 그대로면 되돌리기가 비움
        put(seed)
        assert S.revert(cur, org, undo) is True and now() is None
        conn.rollback()

"""승인 표 혼잡 우회를 DB 시나리오로: 지점 임무 고르기 · 측정 도구의 우회 판 연결이 틀 사건과 맞는지."""
import pytest

from .test_runs import scenario  # noqa: F401 (fixture)
from .test_maps import P, auth, maps  # noqa: F401 (fixture)
from .test_realtime import rt  # noqa: F401 (fixture)

from apps.server.tools import detour_scenarios_1203 as D
from apps.server.tools import s30_dayframe as F
from apps.server.tools import s30_field_history as T


def base_point(x, y, mission):
    return dict(floor_id='f', map_version_id='m', x=x, y=y, yaw=0., mission_id=mission, mission_version=1)


def test_waypoints_take_base_missions_photo_and_end():
    base = [base_point(12., -101., 'stairs'), base_point(4.7, -59., 'gas'), base_point(12., -101., 'battery')]
    refs = dict(photo=('photo', 2), move=('move', 3))
    out = D.waypoints([(12., -101., 'a', 'base'), (75., -4.7, 'b', 'photo'), (4.7, -59., None, 'move'),
                       (12., -101., 'a', 'end')], base, refs)
    assert [(p['mission_id'], p['mission_version']) for p in out] == [('stairs', 1), ('photo', 2), ('move', 3),
                                                                      ('battery', 1)]
    with pytest.raises(D.Stop):
        D.waypoints([(1., 1., None, 'base')], base, refs)


def test_detours_follow_the_frame_incidents_and_their_waypoints():
    """측정 도구의 우회 판 = 틀의 「경로 막힘 → 우회」 사건 (경기장은 임무 공간 아님). 우회 시나리오는 틀의 대기점 · 경유점을 그 순서로 지난다."""
    frame = {(row[0], row[5]): row for row in F.CONGESTION if row[0] != 'arena' and '우회' in row[5]}
    assert set(T.DETOURS) == set(frame)
    for (key, kind), detour in T.DETOURS.items():
        name, _, _, points = next(d for d in D.DETOURS if d[0].startswith(detour['prefix']))
        xy = [(x, y) for x, y, *_ in points]
        wait_at, moves = frame[key, kind][7], frame[key, kind][9]
        i = xy.index(tuple(map(float, wait_at)))
        assert xy[i + 1:i + 1 + len(moves)] == [tuple(map(float, m)) for m in moves]
        if detour['hold_at']:
            assert detour['hold_at'] == moves[-1]


def test_back_keeps_a_same_name_scenario_it_did_not_make(scenario):
    """Codex pipefish-5 재현: 다른 지도에 같은 이름 시나리오가 먼저 있으면, 옛 판은 「이미 있음」 으로 건너뛰고 back 이
    그 남의 행 · 판을 지웠다. 이제 apply 는 지도까지 맞춰 찾아 자기 것을 새로 만들고, back 은 기록한 id · 판만 지운다."""
    from uuid import UUID, uuid4
    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import sessionmaker
    from apps.server.fh_server.models import Scenario, ScenarioVersion
    s = scenario
    org, user = s['seeded']['org'], s['seeded']['users']['one']
    engine = create_engine(s['seeded']['urls']['migrate'])
    factory = sessionmaker(engine, expire_on_commit=False)
    base = s['body']
    name = 'R-A/우회 시험'
    points = [(w['x'], w['y'], None, 'base') for w in base['waypoints'][:-1]] + [
        (base['waypoints'][-1]['x'], base['waypoints'][-1]['y'], None, 'end')]
    detours = ((name, base['name'][:4], '시험', points),)
    try:
        with factory.begin() as db:   # someone else's scenario of the same name on another map
            other = Scenario(org_id=org, name=name, created_by=user, version=1, latest_version=1)
            db.add(other)
            db.flush()
            db.add(ScenarioVersion(org_id=org, scenario_id=other.id, name=name, number=1, created_by=user, waypoints=[],
                finish=dict(mode='STAY', target=None), notes='남의 것', floor_ids=[], map_version_ids=[uuid4()],
                required_devices=[], est_distance_m=0.))
        record = {}
        made = D.apply(factory, org, user, record, detours)
        assert made[0]['id'] != str(other.id) and record[name]['id'] == made[0]['id']
        assert D.apply(factory, org, user, record, detours)[0]['result'] == '이미 있음'
        assert D.back(factory, org, record) == [dict(name=name, removed=made[0]['id'])] and record == {}
        with factory() as db:
            assert db.get(Scenario, other.id) is not None
            assert db.scalar(select(ScenarioVersion).where(ScenarioVersion.scenario_id == other.id)).notes == '남의 것'
            assert db.get(Scenario, UUID(made[0]['id'])) is None
        assert D.back(factory, org, record) == []   # nothing recorded: nothing removed
        D.apply(factory, org, user, record, detours)
        with pytest.raises(D.Stop):   # same map, same name, not in this record: stop, never adopt
            D.apply(factory, org, user, {}, detours)
    finally:
        engine.dispose()

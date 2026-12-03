"""승인 표 혼잡 우회를 DB 시나리오로: 지점 임무 고르기 · 측정 도구의 우회 판 연결이 틀 사건과 맞는지."""
import pytest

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

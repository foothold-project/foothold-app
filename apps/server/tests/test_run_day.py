"""하루 실제 보고서 (GET /runs/day-report · run_day.py · 팀장 12/08 02:41)."""
from datetime import timedelta
import json
from uuid import UUID, uuid4

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Run
from apps.server.fh_server.run_day import at_time, dock_crowds, overlaps
from .test_maps import P, auth, maps  # noqa: F401
from .test_runs import scenario, save, update  # noqa: F401
from .test_photos import start


def line(t0, x0, x1, n, y=0., mv='m'):
    """1 초 간격 n 표본, x0 → x1 곧게"""
    return [(t0 + i, x0 + (x1 - x0) * i / (n - 1), y, mv) for i in range(n)]


def test_position_between_samples_and_gaps():
    track = line(0., 0., 10., 11)
    times = [p[0] for p in track]
    (x, y), d, moving, mv = at_time(track, times, 2.5)
    assert (round(x, 2), y, d, moving, mv) == (2.5, 0., (1., 0.), True, 'm')
    assert at_time(track, times, -1) is None and at_time(track, times, 10.5) is None
    assert at_time(track, times, 10.)[0] == (10., 0.)
    gap = [(0., 0., 0., 'm'), (40., 1., 0., 'm')]   # 30 초 넘게 벌어진 사이는 모름
    assert at_time(gap, [0., 40.], 20.) is None
    other = [(0., 0., 0., 'm'), (1., 1., 0., 'n')]   # 지도 판이 바뀌는 사이도 모름
    assert at_time(other, [0., 1.], .5) is None


def test_overlap_same_rule_as_rehearsal():
    # A 는 0 → 60 m 동쪽으로, B 는 60 → 0 m 서쪽으로: 30 초 근처에서 마주침 한 번 (같은 두 로봇은 300 초 안에 다시 세지 않음)
    a, b = line(0., 0., 60., 61), line(0., 60., 0., 61)
    hits = overlaps([('A', a), ('B', b)])
    assert len(hits) == 1 and hits[0][3] == 'HEAD_ON' and {hits[0][1], hits[0][2]} == {'A', 'B'}
    # 같은 로봇의 두 실행끼리는 세지 않음 · 둘 다 서 있으면 세지 않음 · 다른 지도 판은 세지 않음
    assert overlaps([('A', a), ('A', b)]) == []
    still = [(float(i), 5., 0., 'm') for i in range(20)]
    assert overlaps([('A', still), ('B', [(float(i), 5.5, 0., 'm') for i in range(20)])]) == []
    assert overlaps([('A', a), ('B', line(0., 60., 0., 61, mv='n'))]) == []
    # 한 쪽만 움직여도 셈 (따라붙음 · 엇갈림은 걷는 쪽으로)
    assert len(overlaps([('A', line(0., 0., 20., 21)), ('B', still)])) == 1
    follow = overlaps([('A', line(0., 0., 30., 31)), ('B', line(0., 1., 31., 31))])
    assert [h[3] for h in follow] == ['FOLLOW'] and follow[0][6] == 1.


def test_dock_crowd_groups_once():
    # A 첫 자리 0 초 · B 첫 자리 20 초 같은 입구(3 m 안) = 한 번 · C 는 100 m 떨어짐 · A 혼자 두 번은 안 셈
    ends = [(0., 'A', 0., 0., 'm'), (20., 'B', 3., 0., 'm'), (30., 'C', 100., 0., 'm'), (500., 'A', 0., 0., 'm'), (530., 'A', 1., 0., 'm')]
    got = dock_crowds(ends)
    assert [(g[1], g[2]) for g in got] == [('A', 'B')]
    assert dock_crowds([(0., 'A', 0., 0., 'm'), (61., 'B', 0., 0., 'm')]) == []
    assert dock_crowds([(0., 'A', 0., 0., 'm'), (10., 'B', 0., 0., 'n')]) == []


def test_day_report_endpoint(scenario):
    s = scenario; http = s['client']; headers = auth(http)
    start(s)
    assert save(s, update(s, seq=3, status='CANCELED'))['t'] == 'run.recorded'
    rid = UUID(s['started']['run_id'])
    engine = create_engine(s['seeded']['urls']['migrate'])
    with Session(engine) as db:
        run = db.get(Run, rid)
        mv, t0, floor = s['started']['map_version_id'], run.started_at, run.floor_id
        point = lambda dt, x: {'at': (t0 + timedelta(seconds=dt)).isoformat(), 'x': x, 'y': 0., 'map_version_id': mv}
        run.path_actual = [point(i, float(i)) for i in range(11)] + [{'at': (t0 + timedelta(seconds=10)).isoformat(), 'soc': 58.0, 'end': True}]
        run.ended_at = t0 + timedelta(seconds=10)
        run.fail_code = 'OPERATOR_ABORT'
        db.flush()
        # 다른 로봇이 같은 때 서쪽으로 마주 걸어옴 (같은 자리에서 끝남 = 입구 몰림도 한 번)
        cols = [c[0] for c in db.execute(text("SELECT column_name FROM information_schema.columns WHERE table_name='runs'"))]
        keep = [c for c in cols if c not in ('id', 'robot_id', 'path_actual', 'assignment_id', 'status')]
        db.execute(text(f"INSERT INTO runs (id, robot_id, path_actual, assignment_id, status, {', '.join(keep)}) "
                        f"SELECT :id, :robot, CAST(:path AS jsonb), NULL, 'COMPLETED', {', '.join(keep)} FROM runs WHERE id = :rid"),
                   {'id': (other := uuid4()), 'robot': s['seeded']['robots']['theirs'], 'rid': rid,
                    'path': json.dumps([point(i, 10. - i) for i in range(11)])})
        db.commit()
    engine.dispose()
    q = {'floor_id': str(floor), 'from': (t0 - timedelta(hours=1)).isoformat(), 'to': (t0 + timedelta(hours=23)).isoformat()}
    got = http.get(P + '/runs/day-report', headers=auth(http, 'admin'), params=q)
    assert got.status_code == 200, got.text
    body = got.json()
    assert len(body['runs']) == 2 and body['trail_runs'] == 2
    mine = next(r for r in body['runs'] if r['id'] == str(rid))
    assert mine['status'] == 'CANCELED' and mine['fail_code'] == 'OPERATOR_ABORT' and mine['end_battery_pct'] == 58.0
    assert mine['walk_m'] == 10.0 and mine['path_samples'] == 11 and mine['scenario_id'] and mine['robot_name']
    assert body['overlap']['count'] == 1 and '마주침' in body['overlap']['items'][0]['text']
    assert body['dock']['count'] >= 1 and body['near_m'] == 2.0
    # 총괄 아닌 사람은 내 로봇 · 내가 시작한 실행만 (실행 기록과 같은 권한): two 는 자기 로봇 실행 하나만 · 남의 자취와 겹침은 셈하지 않음
    own = http.get(P + '/runs/day-report', headers=auth(http, 'two'), params=q).json()
    assert [r['id'] for r in own['runs']] == [str(other)] and own['overlap']['count'] == 0
    # 기간 밖 · 잘못된 기간 · 없는 층
    later = {**q, 'from': (t0 + timedelta(hours=1)).isoformat(), 'to': (t0 + timedelta(hours=2)).isoformat()}
    empty = http.get(P + '/runs/day-report', headers=headers, params=later).json()
    assert empty['runs'] == [] and empty['overlap'] is None and empty['dock'] is None
    assert http.get(P + '/runs/day-report', headers=headers, params={**q, 'to': q['from']}).status_code == 400
    assert http.get(P + '/runs/day-report', headers=headers, params={**q, 'to': (t0 + timedelta(hours=72)).isoformat()}).status_code == 400
    assert http.get(P + '/runs/day-report', headers=headers, params={**q, 'floor_id': str(uuid4())}).status_code == 404
    assert http.get(P + '/runs/day-report', params=q).status_code == 401

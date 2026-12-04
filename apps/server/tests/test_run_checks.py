"""모의 실행 보고서 점검 값 (RunHistory.checks · run_checks.py · 팀장 12/03 18:28)."""
from datetime import timedelta
from uuid import UUID, uuid4

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Run
from apps.server.fh_server.run_checks import blocked, nearest, samples, walked
from .test_maps import P, auth, maps  # noqa: F401
from .test_runs import scenario, save, update  # noqa: F401
from .test_photos import start


def test_nearest_and_blocked_grid():
    track = samples([{'at': '2026-12-03T09:00:00+00:00', 'x': 1, 'y': 2, 'map_version_id': 'm'},
                     {'at': '2026-12-03T09:00:02+00:00', 'x': 3, 'y': 2, 'map_version_id': 'm'}, {'x': 'bad'}])
    assert [p[1] for p in track] == [1., 3.]
    times = [p[0] for p in track]
    assert nearest(track, times, times[0] + .4)[1] == 1. and nearest(track, times, times[0] + 1.5)[1] == 3.
    assert nearest(track, times, times[1] + 1.5) is None
    # 2 x 2 map, 1 m cells, origin 0: image row 0 = top. Bottom-left free (254), top-right occupied (0).
    g = (2, 2, bytes([254, 0, 254, 254]), 0, .196, (0., 0., 0.), 1.)
    assert not blocked(g, .5, .5) and blocked(g, 1.5, 1.5) and blocked(g, -1, 0)


def test_walked_distance_and_battery():
    at = lambda s: f'2026-12-04T09:00:{s:02d}+00:00'
    path = [{'at': at(0), 'x': 0, 'y': 0, 'map_version_id': 'm', 'soc': 80},
            {'at': at(2), 'x': 3, 'y': 4, 'map_version_id': 'm', 'soc': 79.96},
            {'at': at(1), 'x': 0, 'y': 1, 'map_version_id': 'm'},          # 시각 순으로 다시 놓임 · soc 없는 표본
            {'at': at(3), 'x': 30, 'y': 4, 'map_version_id': 'm', 'soc': 79},  # 26 m 뜀 = 위치 다시 잡기, 빼기
            {'at': at(4), 'x': 30, 'y': 5, 'map_version_id': 'other'},        # 다른 지도 판 사이는 빼기
            {'x': 'bad'}]
    walk, socs = walked(path)
    assert walk == round(1 + (3 ** 2 + 3 ** 2) ** .5, 1) and socs == [80., 80., 79.]
    assert walked([]) == (None, []) and walked([{'at': at(0), 'x': 0, 'y': 0, 'soc': True}]) == (None, [])


def test_history_checks_overlap_contact_dup_and_falls(scenario):
    s = scenario; http = s['client']; headers = auth(http)
    start(s)
    assert save(s, update(s, seq=3, status='CANCELED'))['t'] == 'run.recorded'
    rid = UUID(s['started']['run_id'])
    engine = create_engine(s['seeded']['urls']['migrate'])
    with Session(engine) as db:
        run = db.get(Run, rid)
        mv = s['started']['map_version_id']
        t0 = run.started_at
        point = lambda dt, x, **k: {'at': (t0 + timedelta(seconds=dt)).isoformat(), 'x': x, 'y': 0., 'map_version_id': mv, **k}
        run.path_actual = [point(0, 0., soc=81.0), point(1, 1.), point(2, 2., soc=80.5)]
        run.ended_at = t0 + timedelta(seconds=3)
        db.flush()
        other = uuid4()
        # Another robot's run at the same time passing 0.3 m away at t=1.
        cols = [c[0] for c in db.execute(text("SELECT column_name FROM information_schema.columns WHERE table_name='runs'"))]
        keep = [c for c in cols if c not in ('id', 'robot_id', 'path_actual', 'assignment_id')]
        db.execute(text(f"INSERT INTO runs (id, robot_id, path_actual, assignment_id, {', '.join(keep)}) "
                        f"SELECT :id, :robot, CAST(:path AS jsonb), NULL, {', '.join(keep)} FROM runs WHERE id = :rid"),
                   {'id': other, 'robot': s['seeded']['robots']['theirs'], 'rid': rid,
                    'path': __import__('json').dumps([point(1, 1.3), point(2, 9.)])})
        db.execute(text("INSERT INTO events (org_id, at, category, code, severity, message, robot_id, data) "
                        "VALUES (:org, :at, 'SAFETY', 'ROBOT_FALL_OBSERVED', 'ERROR', 'fall', :robot, '{}'::jsonb)"),
                   {'org': s['seeded']['org'], 'at': t0 + timedelta(seconds=1), 'robot': s['seeded']['robots']['mine']})
        # 인계 감사 사건은 run_id 칸이 비고 data.from_run_id 에 실행 id (handover.finish). 다른 실행 것은 세지 않음
        for data in ({'from_run_id': str(rid)}, {'from_run_id': str(other)}):
            db.execute(text("INSERT INTO events (org_id, at, category, code, severity, message, robot_id, data) "
                            "VALUES (:org, :at, 'RUN', 'RUN_HANDOVER', 'INFO', 'handover', :robot, CAST(:data AS jsonb))"),
                       {'org': s['seeded']['org'], 'at': t0 + timedelta(seconds=2), 'robot': s['seeded']['robots']['mine'],
                        'data': __import__('json').dumps(data)})
        db.commit()
    engine.dispose()
    body = http.get(P + f'/runs/{rid}/history', headers=headers).json()
    c = body['checks']
    assert c['path_samples'] == 3 and c['peers_checked'] == 1
    assert c['closest_m'] == 0.3 and c['closest_robot'] == 'theirs' and c['overlaps'] == 1 and c['contacts'] == 1
    assert c['falls'] == 1 and c['dup_last_ended_at'] is None and c['dup_inspect_min'] == 240
    assert c['wall_hits'] is None or isinstance(c['wall_hits'], int)
    assert c['walk_m'] == 2.0 and c['start_battery_pct'] == 81.0 and c['end_battery_pct'] == 80.5
    assert c['handovers'] == 1
    assert c['end_battery_from'] == 'PATH'
    # 자취에 soc 가 없으면 이 실행의 마지막 배터리 기록 표본 (다른 실행 것은 안 읽음)
    engine = create_engine(s['seeded']['urls']['migrate'])
    with Session(engine) as db:
        run = db.get(Run, rid)
        run.path_actual = [{k: v for k, v in p.items() if k != 'soc'} for p in run.path_actual]
        for at, who, soc in ((1, rid, 64.04), (2, rid, 63.96), (2.5, other, 10.)):
            db.execute(text("INSERT INTO events (org_id, at, category, code, severity, message, robot_id, run_id, data) "
                            "VALUES (:org, :at, 'RUN', 'RUN_SENSOR_LOG_RECORDED', 'INFO', 'log', :robot, :run, CAST(:data AS jsonb))"),
                       {'org': s['seeded']['org'], 'at': t0 + timedelta(seconds=at), 'robot': s['seeded']['robots']['mine'], 'run': who,
                        'data': __import__('json').dumps({'samples': [{'soc': 70.0, 'elapsed_s': 0.0}, {'soc': soc, 'elapsed_s': 1.0}]})})
        db.commit()
    engine.dispose()
    c = http.get(P + f'/runs/{rid}/history', headers=headers).json()['checks']
    assert c['end_battery_pct'] == 64.0 and c['end_battery_from'] == 'SENSOR_LOG' and 'start_battery_pct' not in c
    assert c['scenario_floor_id'] == s['started']['floor_id']   # 임무 판의 층 (시뮬 짝 층이 아니라)


def test_rehearsal_run_events_only_in_its_report(scenario):
    """예행 로봇 실행 기록은 run_id 로 묻는 보고서에만 (시작한 사람 · 총괄) · 기록 목록 · 다른 사람에게는 숨김 (조정 12/03 19:41)."""
    s = scenario; http = s['client']
    start(s)
    assert save(s, update(s, seq=3, status='CANCELED'))['t'] == 'run.recorded'
    rid = s['started']['run_id']
    engine = create_engine(s['seeded']['urls']['migrate'])
    with engine.begin() as conn:   # 지운 예행 몸과 같은 꼴: 시뮬 · 예행 표지 · 담당 비움 · 보관
        conn.execute(text('UPDATE robots SET simulation = true, sim_rehearsal_at = now(), owner_user_id = NULL, archived_at = now() '
                          'WHERE id = :id'), {'id': s['seeded']['robots']['mine']})
    engine.dispose()
    for who in ('one', 'admin'):
        got = http.get(P + '/events', headers=auth(http, who), params={'run_id': rid, 'limit': 100})
        assert got.status_code == 200, got.text
        assert got.json()['items'] and all(e['run_id'] == rid for e in got.json()['items'])
        listed = http.get(P + '/events', headers=auth(http, who), params={'limit': 100}).json()['items']
        assert all(e.get('run_id') != rid for e in listed)
    assert http.get(P + '/events', headers=auth(http, 'two'), params={'run_id': rid}).status_code == 404

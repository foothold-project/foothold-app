"""지나온 경로 (LIST 24 · GET /map-versions/{id}/trails): runs.path_actual 을 이 지도 판 좌표만 솎아 돌려준다."""
from uuid import UUID

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.server.fh_server.maps import trail_points
from apps.server.fh_server.models import Run
from .test_maps import P, auth, maps  # noqa: F401
from .test_runs import scenario, save, update  # noqa: F401
from .test_photos import start


def test_trail_points_keeps_this_version_and_thins():
    pts = [{'x': 1, 'y': 2, 'map_version_id': 'm'}, {'x': 9, 'y': 9, 'map_version_id': 'other'},
           {'x': 'bad', 'y': 0}, {'x': float('nan'), 'y': 0}, {'x': 3.5, 'y': 4}]
    assert trail_points(pts, 'm') == [(1., 2.), (3.5, 4.)]
    many = [{'x': i, 'y': 0} for i in range(1000)]
    thin = trail_points(many, 'm', most=10)
    assert len(thin) == 10 and thin[0] == (0., 0.) and thin[-1] == (999., 0.)


def test_trails_api_returns_recent_run_path(scenario):
    s = scenario; http = s['client']; headers = auth(http)
    start(s)
    assert save(s, update(s, seq=3, status='CANCELED'))['t'] == 'run.recorded'
    rid, mv = UUID(s['started']['run_id']), s['started']['map_version_id']
    engine = create_engine(s['seeded']['urls']['migrate'])
    with Session(engine) as db:
        db.get(Run, rid).path_actual = [{'x': 0., 'y': 0., 'map_version_id': mv}, {'x': 1., 'y': .5, 'map_version_id': mv}]
        db.commit()
    engine.dispose()
    got = http.get(P + f'/map-versions/{mv}/trails', headers=headers)
    assert got.status_code == 200, got.text
    items = got.json()['items']
    assert [i['run_id'] for i in items] == [str(rid)] and items[0]['points'] == [[0., 0.], [1., .5]]
    assert items[0]['robot_name']
    assert http.get(P + f'/map-versions/{mv}/trails', headers=headers, params={'limit': 0}).status_code in (400, 422)

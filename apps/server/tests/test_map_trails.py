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
           {'x': 'bad', 'y': 0, 'map_version_id': 'm'}, {'x': float('nan'), 'y': 0, 'map_version_id': 'm'},
           {'x': 3.5, 'y': 4, 'map_version_id': 'm'}, {'x': 7, 'y': 7}]   # 판 없는 점 = 어느 좌표인지 몰라 뺌 (Codex 24)
    assert trail_points(pts, 'm') == [(1., 2.), (3.5, 4.)]
    many = [{'x': i, 'y': 0, 'map_version_id': 'm'} for i in range(1000)]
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


def test_trails_only_from_this_version_not_same_floor_other_version(scenario):
    """Codex 검증 23:56 24: 층 · 이름이 같아도 다른 지도 판(원점이 바뀐 판)의 실행은 섞지 않는다. 되돌리면(층 기준) 실패."""
    from sqlalchemy import text
    from uuid import uuid4
    s = scenario; http = s['client']; headers = auth(http)
    start(s)
    assert save(s, update(s, seq=3, status='CANCELED'))['t'] == 'run.recorded'
    rid, mv = UUID(s['started']['run_id']), s['started']['map_version_id']
    other = uuid4()
    engine = create_engine(s['seeded']['urls']['migrate'])
    with Session(engine) as db:
        db.get(Run, rid).path_actual = [{'x': 0., 'y': 0., 'map_version_id': mv}, {'x': 1., 'y': .5, 'map_version_id': mv}]
        cols = [c[0] for c in db.execute(text("SELECT column_name FROM information_schema.columns WHERE table_name='map_versions'"))]
        keep = [c for c in cols if c not in ('id', 'status', 'number', 'image_sha256')]
        extra = {c: v for c, v in (('number', 'number + 1000'), ('status', "'SUPERSEDED'"), ('image_sha256', "sha256(image_sha256)")) if c in cols}
        db.execute(text(f"INSERT INTO map_versions (id, {', '.join([*extra, *keep])}) SELECT :id, {', '.join([*extra.values(), *keep])} "
                        "FROM map_versions WHERE id = :mv"), {'id': other, 'mv': mv})
        db.commit()
    engine.dispose()
    got = http.get(P + f'/map-versions/{other}/trails', headers=headers)
    assert got.status_code == 200, got.text
    assert got.json()['items'] == []
    assert [i['run_id'] for i in http.get(P + f'/map-versions/{mv}/trails', headers=headers).json()['items']] == [str(rid)]


def test_trails_of_cleaned_version_inherit_source_runs(scenario):
    """23 점 정리 (조정 12/05 00:27): 같은 틀로 고친 새 판 (base_version_id = 원본) 은 원본 판의 실행 경로를 이어받는다. 되돌리면 실패."""
    from sqlalchemy import text
    from uuid import uuid4
    s = scenario; http = s['client']; headers = auth(http)
    start(s)
    assert save(s, update(s, seq=3, status='CANCELED'))['t'] == 'run.recorded'
    rid, mv = UUID(s['started']['run_id']), s['started']['map_version_id']
    cleaned, moved = uuid4(), uuid4()
    engine = create_engine(s['seeded']['urls']['migrate'])
    with Session(engine) as db:
        db.get(Run, rid).path_actual = [{'x': 0., 'y': 0., 'map_version_id': mv}, {'x': 1., 'y': .5, 'map_version_id': mv}]
        cols = [c[0] for c in db.execute(text("SELECT column_name FROM information_schema.columns WHERE table_name='map_versions'"))]
        keep = [c for c in cols if c not in ('id', 'number', 'status', 'image_sha256', 'base_version_id', 'source', 'origin_x')]
        for vid, n, dx in ((cleaned, 1000, 0.), (moved, 1001, 3.)):
            db.execute(text(f"INSERT INTO map_versions (id, number, status, image_sha256, base_version_id, source, origin_x, {', '.join(keep)}) "
                            f"SELECT :id, number + {n}, 'SUPERSEDED', sha256(image_sha256), id, 'EDIT', origin_x + {dx}, {', '.join(keep)} "
                            "FROM map_versions WHERE id = :mv"), {'id': vid, 'mv': mv})
        db.commit()
    engine.dispose()
    got = http.get(P + f'/map-versions/{cleaned}/trails', headers=headers).json()['items']
    assert [i['run_id'] for i in got] == [str(rid)] and got[0]['points'] == [[0., 0.], [1., .5]]
    assert http.get(P + f'/map-versions/{moved}/trails', headers=headers).json()['items'] == []   # 원점이 바뀐 판 = 섞지 않음

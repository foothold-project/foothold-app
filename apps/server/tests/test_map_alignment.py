"""지도 위치 맞추기 (재위치 추정 1 단계): PUT/GET/DELETE /robots/{id}/map-alignment, 실기 에이전트 t='map.align',
에이전트 pose 의 floor_id · map_version_id 는 저장된 맞추기와 같을 때만 location 에 남는다."""
import time
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Event, Robot
from apps.server.fh_server.security import digest
from .test_maps import auth, save, tree, upload
from .test_realtime import hello, receive, state


def posed(pose):
    value = state()
    value['pose'] = pose
    return value

P = '/api/v1'


@pytest.fixture
def world(seeded, tmp_path):
    app = create_app(Settings(seeded['urls']['app'], seeded['org'], files_root=str(tmp_path / 'files')))
    with TestClient(app, base_url='https://testserver') as http:
        with DBSession(app.state.engine) as db:
            for rid in seeded['robots'].values():
                db.get(Robot, rid).agent_token_hash = digest('fake-test-' + str(rid))
            db.commit()
        admin = auth(http)
        _, _, floor = tree(http, admin)
        image = upload(http, admin)
        first = save(http, admin, floor, image).json()
        yield http, floor, first['id'], image
    app.state.engine.dispose()


def body(floor, version, **kw):
    return {'floor_id': floor, 'map_version_id': version, 'x': 1.5, 'y': -2.0, 'yaw': 0.5, **kw}


def test_owner_or_admin_sets_reads_and_clears(world, seeded):
    http, floor, version, _ = world
    mine, theirs = seeded['robots']['mine'], seeded['robots']['theirs']
    one, two, admin = auth(http, 'one'), auth(http, 'two'), auth(http)
    assert http.get(f'{P}/robots/{mine}/map-alignment', headers=one).json() is None
    done = http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version))
    assert done.status_code == 200, done.text
    got = done.json()
    assert (got['floor_id'], got['map_version_id'], got['x'], got['y'], got['yaw']) == (floor, version, 1.5, -2.0, 0.5)
    assert got['set_by'] == str(seeded['users']['one'])
    again = http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version)).json()
    assert again['alignment_id'] != got['alignment_id']  # each placement is a new anchor
    # Everyone in the org who sees the robot can read it; only owner or admin can change it.
    assert http.get(f'{P}/robots/{mine}/map-alignment', headers=two).json()['alignment_id'] == again['alignment_id']
    denied = http.put(f'{P}/robots/{mine}/map-alignment', headers=two, json=body(floor, version))
    assert denied.status_code == 403
    assert http.delete(f'{P}/robots/{mine}/map-alignment', headers=two).status_code == 403
    assert http.put(f'{P}/robots/{theirs}/map-alignment', headers=admin, json=body(floor, version)).status_code == 200
    assert http.put(f'{P}/robots/{seeded["robots"]["foreign"]}/map-alignment', headers=admin,
                    json=body(floor, version)).status_code == 404
    assert http.delete(f'{P}/robots/{mine}/map-alignment', headers=one).status_code == 204
    assert http.get(f'{P}/robots/{mine}/map-alignment', headers=one).json() is None
    with DBSession(http.app.state.engine) as db:
        codes = [e.data.get('map_alignment', '-') for e in db.query(Event).filter(Event.robot_id == mine,
                 Event.code == 'ROBOT_UPDATED').order_by(Event.id)]
    assert len(codes) == 3 and codes[-1] is None


def test_only_the_floor_approved_version_and_real_robots(world, seeded):
    http, floor, version, image = world
    mine = seeded['robots']['mine']
    one, admin = auth(http, 'one'), auth(http)
    for bad, code in ((body(floor, str(uuid4())), 'MAP_VERSION_NOT_APPROVED'),
                      (body(str(uuid4()), version), 'MAP_VERSION_NOT_APPROVED')):
        response = http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=bad)
        assert response.status_code == 409 and response.json()['error']['code'] == code, response.text
    for bad in (body(floor, version, x='1.0'), body(floor, version, yaw=4.0), body(floor, version, x=20000.0), {'x': 1.0}):
        assert http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=bad).status_code == 400, bad
    raw = '{"floor_id": "%s", "map_version_id": "%s", "x": Infinity, "y": 0, "yaw": 0}' % (floor, version)
    assert http.put(f'{P}/robots/{mine}/map-alignment', headers={**one, 'content-type': 'application/json'},
                    content=raw).status_code == 400
    assert http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version)).status_code == 200
    # A newer approved version supersedes it: the stored alignment reads as none and a new placement is needed.
    second = save(http, admin, floor, image, base=version).json()['id']
    assert http.get(f'{P}/robots/{mine}/map-alignment', headers=one).json() is None
    stale = http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version))
    assert stale.status_code == 409 and stale.json()['error']['code'] == 'MAP_VERSION_NOT_APPROVED'
    assert http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, second)).status_code == 200
    with DBSession(http.app.state.engine) as db:
        db.get(Robot, mine).simulation = True
        db.commit()
    sim = http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, second))
    assert sim.status_code == 409 and sim.json()['error']['code'] == 'MAP_ALIGNMENT_REAL_ONLY'


def agent_ws(http, rid):
    return http.websocket_connect('wss://testserver/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)})


def location(http, rid, headers, predicate):
    deadline = time.monotonic() + 2
    while True:
        value = http.get(f'{P}/robots/{rid}', headers=headers).json().get('location')
        if predicate(value):
            return value
        assert time.monotonic() < deadline, value
        time.sleep(.02)


def test_agent_gets_anchor_replay_clear_and_location_keeps_matching_ids(world, seeded):
    http, floor, version, _ = world
    mine = seeded['robots']['mine']
    one = auth(http, 'one')
    with agent_ws(http, mine) as ag:
        ag.send_json(hello())
        receive(ag, 'ping')
        placed = http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version)).json()
        frame = receive(ag, 'map.align')
        assert frame['anchor'] is True and frame['alignment']['alignment_id'] == placed['alignment_id']
        assert (frame['alignment']['x'], frame['alignment']['map_version_id']) == (1.5, version)
        aligned = {'floor_id': floor, 'map_version_id': version, 'x': 3.0, 'y': 4.0, 'yaw': 0.1, 'confidence': None}
        ag.send_json(posed(aligned))
        got = location(http, mine, one, lambda v: v is not None and v['x'] == 3.0)
        assert (got['floor_id'], got['map_version_id']) == (floor, version)
        # A pose claiming another map version than the stored alignment never paints on a map.
        ag.send_json(posed({**aligned, 'map_version_id': str(uuid4()), 'x': 5.0}))
        got = location(http, mine, one, lambda v: v is None or v['x'] != 3.0)
        assert got is None or (got['floor_id'], got['map_version_id'], got['x']) == (None, None, None)
    with agent_ws(http, mine) as ag:
        ag.send_json(hello())
        replay = receive(ag, 'map.align')
        assert replay['anchor'] is False and replay['alignment']['alignment_id'] == placed['alignment_id']
        assert http.delete(f'{P}/robots/{mine}/map-alignment', headers=one).status_code == 204
        cleared = receive(ag, 'map.align')
        assert cleared == {'t': 'map.align', 'anchor': False, 'alignment': None}
        ag.send_json(posed({'floor_id': floor, 'map_version_id': version, 'x': 3.0, 'y': 4.0, 'yaw': 0.1, 'confidence': None}))
        got = location(http, mine, one, lambda v: v is None or v['floor_id'] is None)
        assert got is None or got['map_version_id'] is None
    with agent_ws(http, mine) as ag:
        ag.send_json(hello())
        assert receive(ag, 'map.align') == {'t': 'map.align', 'anchor': False, 'alignment': None}


def test_anchor_carries_raster_identity_and_agent_reads_only_the_aligned_image(world, seeded):
    import hashlib
    http, floor, version, _ = world
    mine, theirs = seeded['robots']['mine'], seeded['robots']['theirs']
    one = auth(http, 'one')
    agent = {'authorization': 'Bearer fake-test-' + str(mine)}
    url = f'{P}/agent/map-alignment/image?map_version_id={version}'
    assert http.get(url, headers=agent).status_code == 403  # nothing aligned yet
    meta = http.get(f'{P}/map-versions/{version}', headers=one).json()
    with agent_ws(http, mine) as ag:
        ag.send_json(hello())
        receive(ag, 'ping')
        http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version))
        raster = receive(ag, 'map.align')['alignment']['raster']
    assert raster == {'image_sha256': meta['image_sha256'], 'resolution': meta['resolution'],
                      'origin_x': meta['origin'][0], 'origin_y': meta['origin'][1], 'origin_yaw': meta['origin'][2],
                      'width': meta['width'], 'height': meta['height']}
    image = http.get(url, headers=agent)
    assert image.status_code == 200 and hashlib.sha256(image.content).hexdigest() == meta['image_sha256']
    assert http.get(f'{P}/agent/map-alignment/image?map_version_id={uuid4()}', headers=agent).status_code == 403
    other = {'authorization': 'Bearer fake-test-' + str(theirs)}
    assert http.get(url, headers=other).status_code == 403  # another robot's alignment is not its grant
    assert http.get(url).status_code in (401, 403)


def test_new_approved_version_while_connected_clears_alignment(world, seeded):
    http, floor, version, image = world
    mine = seeded['robots']['mine']
    one, admin = auth(http, 'one'), auth(http)
    with agent_ws(http, mine) as ag:
        ag.send_json(hello())
        receive(ag, 'ping')
        http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version))
        assert receive(ag, 'map.align')['anchor'] is True
        aligned = {'floor_id': floor, 'map_version_id': version, 'x': 3.0, 'y': 4.0, 'yaw': 0.1, 'confidence': None}
        ag.send_json(posed(aligned))
        location(http, mine, one, lambda v: v is not None and v['map_version_id'] == version)
        # Another version of that floor is approved while the robot stays connected.
        second = save(http, admin, floor, image, base=version)
        assert second.status_code == 201, second.text
        assert receive(ag, 'map.align') == {'t': 'map.align', 'anchor': False, 'alignment': None}
        # The agent may still send old-version ids before it applies the clear: they never reach location.
        ag.send_json(posed({**aligned, 'x': 6.0}))
        got = location(http, mine, one, lambda v: v is None or v['x'] != 3.0)
        assert got is None or (got['floor_id'], got['map_version_id'], got['x']) == (None, None, None), got
        # A placement on the new version works again on the same connection.
        placed = http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, second.json()['id']))
        assert placed.status_code == 200 and receive(ag, 'map.align')['alignment']['map_version_id'] == second.json()['id']


def test_approval_on_another_floor_keeps_alignment(world, seeded):
    http, floor, version, image = world
    mine = seeded['robots']['mine']
    one, admin = auth(http, 'one'), auth(http)
    _, _, other = tree(http, admin)
    with agent_ws(http, mine) as ag:
        ag.send_json(hello())
        receive(ag, 'ping')
        http.put(f'{P}/robots/{mine}/map-alignment', headers=one, json=body(floor, version))
        receive(ag, 'map.align')
        assert save(http, admin, other, upload(http, admin)).status_code == 201
        aligned = {'floor_id': floor, 'map_version_id': version, 'x': 7.0, 'y': 4.0, 'yaw': 0.1, 'confidence': None}
        ag.send_json(posed(aligned))
        got = location(http, mine, one, lambda v: v is not None and v['x'] == 7.0)
        assert got['map_version_id'] == version


MIGRATIONS = Path(__file__).resolve().parents[1] / 'migrations'


def migration_heads(versions=MIGRATIONS / 'versions'):
    """(heads, revisions sharing reloc_map_alignment's down_revision) for a versions folder."""
    from alembic.script import ScriptDirectory
    script = ScriptDirectory(str(MIGRATIONS), version_locations=[str(versions)])
    reloc = script.get_revision('reloc_map_alignment')
    siblings = [r.revision for r in script.walk_revisions() if r.down_revision == reloc.down_revision and r is not reloc]
    return script.get_heads(), siblings


def test_reloc_migration_is_on_the_single_head():
    # On a lineage past 0048 (8830: 0049 ... 0052) down_revision must name that lineage's head, or
    # `alembic upgrade head` stops on two heads. Moving this branch: set down_revision to the head there.
    heads, siblings = migration_heads()
    assert len(heads) == 1, heads
    assert siblings == [], siblings

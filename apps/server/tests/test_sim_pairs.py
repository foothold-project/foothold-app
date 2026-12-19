"""Simulation pairs: public mutation guards, reversible trash, data repair."""
import json
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
import pytest
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from apps.contracts.tests.test_terrain import SPEC
from apps.server.fh_server.models import (Assignment, Building, Event, Floor, MapVersion,
    Scenario, Site, Terrain, now)
from apps.server.fh_server.terrains import identifier
from .conftest import CONFIG
from .legacy_approvals import pending_assignment
from .test_assignments import assignment, scenario
from .test_maps import P, auth, maps, save, tree, upload  # noqa: F401
from .test_terrains import put


def test_sim_creation_and_map_mutations_rejected_real_paths_remain(maps, seeded):
    http, headers, _ = maps
    sim = put(http, headers).json()
    sites = http.get(P + '/sites', headers=headers).json()['items']
    site, building = sites[0], sites[0]['buildings'][0]
    # SIM site, building, floor and map can still be produced internally.
    assert site['purpose'] == 'SIM'
    image = upload(http, headers)
    for response in (
        http.post(P + '/sites', headers=headers, json={'name': '직접 시뮬', 'purpose': 'SIM'}),
        http.post(P + '/sites/' + site['id'] + '/buildings', headers=headers, json={'name': '직접 건물'}),
        http.post(P + '/buildings/' + building['id'] + '/floors', headers=headers, json={'name': '직접 층', 'level': 2}),
        save(http, headers, sim['floor_id'], image, base=sim['map_version_id']),
        http.post(P + '/map-versions/' + sim['map_version_id'] + '/rollback', headers=headers,
            json={'base_version_id': sim['map_version_id'], 'reason': '직접 되돌림'}),
    ):
        assert response.status_code == 409, response.text
        assert response.json()['error']['code'] == 'SIM_PLACE_BY_TERRAIN'
    _, _, real_floor = tree(http, headers)
    first = save(http, headers, real_floor, image).json()
    second = save(http, headers, real_floor, image, base=first['id']).json()
    rollback = http.post(P + '/map-versions/' + first['id'] + '/rollback', headers=headers,
        json={'base_version_id': second['id'], 'reason': '실기 되돌림'})
    assert rollback.status_code == 201, rollback.text
    assert put(http, headers, version=1).status_code == 200


@pytest.mark.parametrize('archive_by', ['terrain', 'floor'])
@pytest.mark.parametrize('restore_by', ['terrain', 'floor'])
def test_trash_pair_both_directions_and_parent_guard(maps, archive_by, restore_by):
    http, headers, _ = maps
    pair = put(http, headers).json()
    floor_path = P + '/floors/' + pair['floor_id']
    terrain_path = P + '/terrains/' + SPEC['id']
    archived = http.delete(terrain_path if archive_by == 'terrain' else floor_path, headers=headers)
    assert archived.status_code == 204, archived.text
    assert http.get(terrain_path, headers=headers).json()['archived_at']
    trash = http.get(P + '/trash', headers=headers).json()['items']
    assert any(item['id'] == pair['floor_id'] for item in trash)
    hierarchy = http.get(P + '/sites?archived=true', headers=headers).json()['items'][0]
    building_id = hierarchy['buildings'][0]['id']
    assert http.delete(P + '/buildings/' + building_id, headers=headers).status_code == 204
    restore_path = terrain_path + '/restore' if restore_by == 'terrain' else P + '/trash/floor/' + pair['floor_id'] + '/restore'
    denied = http.post(restore_path, headers=headers)
    assert denied.status_code == 409 and denied.json()['error']['code'] == 'PARENT_ARCHIVED'
    assert http.get(terrain_path, headers=headers).json()['archived_at']
    assert http.post(P + '/trash/building/' + building_id + '/restore', headers=headers).status_code == 204
    assert http.post(restore_path, headers=headers).status_code in (200, 204)
    assert http.get(terrain_path, headers=headers).json()['archived_at'] is None
    assert http.get(P + '/trash', headers=headers).json()['items'] == []


@pytest.mark.parametrize('archive_by', ['terrain', 'floor'])
def test_used_terrain_pair_cannot_archive(maps, seeded, archive_by):
    http, headers, _ = maps
    pair = put(http, headers).json()
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with engine.begin() as conn:
            conn.execute(text("UPDATE robots SET last_floor_id=:floor, last_floor_source='HUMAN' WHERE id=:robot"),
                dict(floor=pair['floor_id'], robot=seeded['robots']['mine']))
        path = '/terrains/' + SPEC['id'] if archive_by == 'terrain' else '/floors/' + pair['floor_id']
        denied = http.delete(P + path, headers=headers)
        assert denied.status_code == 409 and denied.json()['error']['code'] == 'RESOURCE_IN_USE'
        assert http.get(P + '/terrains/' + SPEC['id'], headers=headers).json()['archived_at'] is None
        assert http.get(P + '/trash', headers=headers).json()['items'] == []
        with engine.begin() as conn:
            conn.execute(text('UPDATE robots SET last_floor_id=NULL, last_floor_source=NULL WHERE id=:robot'),
                {'robot': seeded['robots']['mine']})
        assert http.delete(P + path, headers=headers).status_code == 204
        with engine.begin() as conn:
            conn.execute(text("UPDATE robots SET last_floor_id=:floor, last_floor_source='HUMAN' WHERE id=:robot"),
                dict(floor=pair['floor_id'], robot=seeded['robots']['mine']))
        for restore_path in ('/terrains/' + SPEC['id'] + '/restore', '/trash/floor/' + pair['floor_id'] + '/restore'):
            denied = http.post(P + restore_path, headers=headers)
            assert denied.status_code == 409 and denied.json()['error']['code'] == 'RESOURCE_IN_USE'
        assert http.get(P + '/terrains/' + SPEC['id'], headers=headers).json()['archived_at']
    finally:
        engine.dispose()


def one(conn, statement, **values):
    """SQL only: the schema here is an old revision that the current ORM does not match."""
    return conn.execute(text(statement), values).scalar()


def place(conn, org, label, *, purpose='SIM', world=None, provenance='HUMAN', site=None):
    site = site or one(conn, 'INSERT INTO sites (org_id, name, purpose) VALUES (:org, :name, :purpose) RETURNING id',
        org=org, name=label, purpose=purpose)
    building = one(conn, 'INSERT INTO buildings (org_id, site_id, name, sim_world_id) '
        'VALUES (:org, :site, :name, :world) RETURNING id', org=org, site=site, name=label, world=world)
    floor = one(conn, 'INSERT INTO floors (org_id, building_id, name, level, provenance) '
        'VALUES (:org, :building, :name, 1, :provenance) RETURNING id',
        org=org, building=building, name=label, provenance=provenance)
    return site, building, floor


def sim_site_of(conn, floor):
    conn.execute(text("UPDATE sites SET purpose='SIM' WHERE id = (SELECT b.site_id FROM buildings b "
        'JOIN floors f ON f.building_id = b.id WHERE f.id = :floor)'), {'floor': floor})


def add_terrain(conn, org, terrain_id, spec):
    conn.execute(text('INSERT INTO terrains (org_id, id, spec, version) VALUES (:org, :id, CAST(:spec AS jsonb), 1)'),
        dict(org=org, id=terrain_id, spec=json.dumps(spec)))


def test_0027_pairs_repair_archive_preserve_and_audit(maps, seeded, monkeypatch, capsys):
    http, headers, root = maps
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_FILES_ROOT', str(root))
    config = Config(str(CONFIG))
    # Map and scenario rows come from the current API, then the schema goes back to 0026
    # and the 0026-shaped cases are written with SQL. 0027 then runs on the 0026 schema.
    # C: an uploaded/replaced map with no terrain or world.
    c_site, c_building, c_floor = tree(http, headers)
    c_image = upload(http, headers)
    c_first = save(http, headers, c_floor, c_image).json()
    assert save(http, headers, c_floor, c_image, base=c_first['id']).status_code == 201
    # Scenario rows are preserved even when their unpaired floor is archived.
    plain_scenario, scenario_floor, _, _ = scenario(http, headers)
    active_scenario, active_floor, _, _ = scenario(http, headers)
    assert assignment(http, headers, active_scenario, seeded['robots']['mine']).status_code == 201
    pending_scenario, pending_floor, _, _ = scenario(http, headers)
    pending_assignment(http, auth(http, 'two'), pending_scenario, seeded['robots']['theirs'])
    d1 = put(http, headers, {**SPEC, 'id': 't-d'}).json()
    d2 = put(http, headers, {**SPEC, 'id': 't-d'}, 1).json()
    e = put(http, headers, {**SPEC, 'id': 't-e'}).json()
    f = put(http, headers, {**SPEC, 'id': 't-f'}).json()
    paired = put(http, headers, {**SPEC, 'id': 't-paired'}).json()
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0026')
        with engine.begin() as conn:
            org = seeded['org']
            fixtures = {'C': tuple(UUID(k) for k in (c_site, c_building, c_floor))}
            conn.execute(text("UPDATE sites SET purpose='SIM' WHERE id=:id"), {'id': c_site})
            for label in ('A', 'B', 'H', 'I', 'robot', 'run', 'session', 'REAL'):
                fixtures[label] = place(conn, org, label, purpose='REAL' if label == 'REAL' else 'SIM',
                    world='v5_building' if label == 'H' else 'unpaired-world' if label == 'I'
                    else 'active-world' if label == 'session' else None,
                    provenance='SIMULATION' if label == 'H' else 'HUMAN')
            for fid in (scenario_floor, active_floor, pending_floor):
                sim_site_of(conn, fid)
            conn.execute(text('UPDATE floors SET approved_version_id=:v WHERE id=:f'),
                dict(v=d1['map_version_id'], f=d1['floor_id']))
            conn.execute(text("UPDATE terrains SET archived_at=now() WHERE id='t-e' AND org_id=:org"), {'org': org})
            conn.execute(text('UPDATE floors SET archived_at=now() WHERE id=:f'), {'f': f['floor_id']})
            conn.execute(text('UPDATE buildings SET archived_at=now() WHERE id=(SELECT building_id FROM floors WHERE id=:f)'),
                {'f': f['floor_id']})
            add_terrain(conn, org, 't-missing', {**SPEC, 'id': 't-missing'})
            add_terrain(conn, org, 't-invalid', {})
            conn.execute(text("UPDATE robots SET last_floor_id=:f, last_floor_source='HUMAN' WHERE id=:r"),
                dict(f=fixtures['robot'][2], r=seeded['robots']['mine']))
            conn.execute(text("INSERT INTO robots (org_id, name, model, agent_token_hash, simulation, sim_state, "
                "sim_world_id) VALUES (:org, 'synthetic session', 'unitree_go2', 'fake', true, 'RUNNING', 'active-world')"),
                {'org': org})
            conn.execute(text("INSERT INTO runs (id, org_id, robot_id, simulation, floor_id, started_by, device_id, "
                "surface, screen_id, agent_instance_id, status, plan) VALUES (:id, :org, :robot, true, :floor, :by, "
                ":device, 'pc', :screen, :agent, 'PAUSED', '{}')"), dict(id=uuid4(), org=org,
                robot=seeded['robots']['theirs'], floor=fixtures['run'][2], by=seeded['users']['one'],
                device=uuid4(), screen=uuid4(), agent=uuid4()))
            scenario_ids = set(conn.execute(text('SELECT id FROM scenarios')).scalars())
            map_ids = set(conn.execute(text('SELECT id FROM map_versions')).scalars())
        capsys.readouterr()
        command.upgrade(config, 'head')
        with Session(engine) as db:
            for label in ('A', 'B', 'C', 'I'):
                assert all(db.get(model, key).archived_at for model, key in zip((Site, Building, Floor), fixtures[label]))
            for label in ('H', 'robot', 'run', 'session', 'REAL'):
                assert all(db.get(model, key).archived_at is None for model, key in zip((Site, Building, Floor), fixtures[label]))
            assert db.get(Floor, UUID(scenario_floor)).archived_at
            assert db.get(Floor, UUID(active_floor)).archived_at is None
            assert db.get(Floor, UUID(pending_floor)).archived_at is None
            assert str(db.get(Floor, UUID(d1['floor_id'])).approved_version_id) == d2['map_version_id']
            assert db.get(Floor, UUID(e['floor_id'])).archived_at
            assert db.get(Floor, UUID(f['floor_id'])).archived_at is None
            assert db.get(Floor, UUID(f['floor_id'])).approved_version_id != UUID(f['map_version_id'])
            assert db.get(Floor, UUID(paired['floor_id'])).approved_version_id == UUID(paired['map_version_id'])
            recovered = db.scalar(select(Floor).where(Floor.org_id == seeded['org'], Floor.terrain_id == 't-missing'))
            assert recovered.archived_at is None and recovered.approved_version_id
            assert (root / db.get(MapVersion, recovered.approved_version_id).image_path).is_file()
            assert db.get(Terrain, ('t-invalid', seeded['org'])).archived_at
            assert set(db.scalars(select(Scenario.id))) == scenario_ids
            assert set(db.scalars(select(MapVersion.id))) >= map_ids
            journal = list(db.scalars(select(Event).where(Event.code == 'SIM_PAIR_REPAIRED')))
            assert {e.data['kind'] for e in journal} == {'sites', 'buildings', 'floors', 'terrains'}
            assert all(e.data['migration'] == '0027' and 'before' in e.data and 'after' in e.data for e in journal)
            assert not any(e.data['id'] in {str(k) for k in fixtures['REAL']} for e in journal)
            count = len(journal)
        output = capsys.readouterr().out
        assert 'in_use_floors_preserved=5' in output
        assert 'terrain_map_revision_repair' in output and 'terrain_only_unrecoverable' in output
        # Data-only downgrade keeps the durable recovery journal and is repeatable.
        command.downgrade(config, '0026')
        command.upgrade(config, 'head')
        with Session(engine) as db:
            assert len(list(db.scalars(select(Event).where(Event.code == 'SIM_PAIR_REPAIRED')))) == count
        # Recovery through the existing trash flow, parent first, retains scenarios.
        with Session(engine) as db:
            archived = db.get(Floor, UUID(scenario_floor))
            building = db.get(Building, archived.building_id)
            restore_ids = [('site', building.site_id), ('building', building.id), ('floor', archived.id)]
        for kind, key in restore_ids:
            assert http.post(P + f'/trash/{kind}/{key}/restore', headers=headers).status_code == 204
        assert http.get(P + '/scenarios/' + plain_scenario['id'], headers=headers).status_code == 200
    finally:
        command.upgrade(config, 'head')
        engine.dispose()


def test_0027_failed_rebuild_archives_terrain_without_partial_hierarchy(maps, seeded, monkeypatch, tmp_path):
    # A real storage failure: the files root is a regular file, so the map folder cannot be made.
    blocked = tmp_path / 'not-a-directory'
    blocked.write_text('')
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_FILES_ROOT', str(blocked))
    config = Config(str(CONFIG))
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0026')
        with engine.begin() as conn:
            add_terrain(conn, seeded['org'], SPEC['id'], SPEC)
        command.upgrade(config, 'head')
        with Session(engine) as db:
            assert db.get(Terrain, (SPEC['id'], seeded['org'])).archived_at
            assert list(db.scalars(select(Site.id))) == []
            assert list(db.scalars(select(Building.id))) == []
            assert list(db.scalars(select(Floor.id))) == []
            assert list(db.scalars(select(MapVersion.id))) == []
            journal = list(db.scalars(select(Event).where(Event.code == 'SIM_PAIR_REPAIRED')))
            assert len(journal) == 1 and journal[0].data['kind'] == 'terrains'
    finally:
        command.upgrade(config, 'head')
        engine.dispose()


def test_0026_database_with_terrain_data_upgrades_to_head(maps, seeded, monkeypatch, capsys):
    """S12 real impact: a 0026 database with terrain data must reach head. Before the freeze,
    0027 used the current ORM and failed on 0042 sites.region."""
    _, _, root = maps
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_FILES_ROOT', str(root))
    config = Config(str(CONFIG))
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0026')
        with engine.begin() as conn:
            org = seeded['org']
            add_terrain(conn, org, SPEC['id'], SPEC)  # terrain only: 0027 rebuilds site, building, floor, map
            place(conn, org, 'old sim map')  # an unpaired SIM map: archived
            place(conn, org, 'gone world', world='rubble-gone', provenance='SIMULATION')  # 0028 archives
        capsys.readouterr()
        command.upgrade(config, 'head')
        with engine.connect() as conn:
            assert one(conn, 'SELECT version_num FROM alembic_version') == ScriptDirectory.from_config(config).get_current_head()
        with Session(engine) as db:
            floor = db.scalar(select(Floor).where(Floor.org_id == seeded['org'], Floor.terrain_id == SPEC['id']))
            assert floor.archived_at is None and floor.id == identifier(seeded['org'], SPEC['id'] + '/floor')
            version = db.get(MapVersion, floor.approved_version_id)
            assert (root / version.image_path).is_file() and version.provenance == 'SIMULATION'
            site = db.get(Site, db.get(Building, floor.building_id).site_id)
            assert site.id == identifier(seeded['org'], 'site') and site.archived_at is None
            names = {f.name: f.archived_at for f in db.scalars(select(Floor))}
            assert names['old sim map'] and names['gone world']
            reasons = {(e.data['migration'], e.data['reason']) for e in
                db.scalars(select(Event).where(Event.code == 'SIM_PAIR_REPAIRED'))}
            assert ('0027', 'terrain_only_rebuild') in reasons and ('0027', 'map_only_no_live_pair') in reasons
            assert ('0028', 'removed_world_no_live_pair') in reasons
        output = capsys.readouterr().out
        assert 'SIM_PAIR_0027 in_use_floors_preserved=0' in output
        assert 'SIM_PAIR_0028 in_use_floors_preserved=0' in output
    finally:
        command.upgrade(config, 'head')
        engine.dispose()


@pytest.mark.parametrize('archive_shared_site', [False, True])
def test_0027_empty_terrain_building_archived_and_new_save_restores_parents(maps, seeded, monkeypatch, archive_shared_site):
    http, headers, root = maps
    old = put(http, headers).json()
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_FILES_ROOT', str(root))
    config = Config(str(CONFIG))
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0026')
        with engine.begin() as conn:
            # E: archive the last live floor and its empty building, while
            # preserving the shared terrain site for the next save.
            conn.execute(text('UPDATE terrains SET archived_at=now() WHERE id=:id AND org_id=:org'),
                dict(id=SPEC['id'], org=seeded['org']))
        command.upgrade(config, 'head')
        with Session(engine) as db:
            floor = db.get(Floor, UUID(old['floor_id']))
            building = db.get(Building, floor.building_id)
            site = db.get(Site, building.site_id)
            assert floor.archived_at
            assert site.id == identifier(seeded['org'], 'site')
            assert site.archived_at is None and building.archived_at
            site_id, building_id = site.id, building.id
        sites = http.get(P + '/sites', headers=headers).json()['items']
        assert len(sites) == 1 and sites[0]['id'] == str(site_id)
        assert sites[0]['buildings'] == []
        if archive_shared_site:
            assert http.delete(P + f'/sites/{site_id}', headers=headers).status_code == 204
        new_spec = {**SPEC, 'id': 't-new'}
        # Reuse an empty archived terrain building as well as the shared site.
        with Session(engine) as db, db.begin():
            db.add(Building(id=identifier(seeded['org'], 't-new/building'), org_id=seeded['org'],
                site_id=site_id, name='old name', archived_at=now()))
        saved = put(http, headers, new_spec)
        assert saved.status_code == 200, saved.text
        with Session(engine) as db:
            floor = db.get(Floor, UUID(saved.json()['floor_id']))
            building = db.get(Building, floor.building_id)
            assert db.get(Site, site_id).archived_at is None
            assert building.archived_at is None and building.name == SPEC['name']
            assert floor.archived_at is None and floor.approved_version_id
            assert db.get(Building, building_id).archived_at
            assert db.get(Floor, UUID(old['floor_id'])).archived_at
            assert db.get(Terrain, (SPEC['id'], seeded['org'])).archived_at
    finally:
        command.upgrade(config, 'head')
        engine.dispose()


@pytest.mark.parametrize('uid_delta,gid_delta', [(0, 0), (1, 0), (0, 1)])
def test_0027_generated_files_and_directories_match_root_owner(tmp_path, monkeypatch, uid_delta, gid_delta):
    migration = import_module('apps.server.migrations.versions.0027_sim_pairs')
    root = tmp_path / 'files'
    folder = root / 'maps' / 'floor'
    folder.mkdir(parents=True)
    created = [folder / 'map.png', folder / 'map.yaml']
    for path in created:
        path.touch()
    owner = root.stat()
    original_stat = Path.stat
    def fake_stat(path, *args, **kwargs):
        if path != root and root in path.parents:
            return SimpleNamespace(st_uid=owner.st_uid + uid_delta, st_gid=owner.st_gid + gid_delta)
        return original_stat(path, *args, **kwargs)
    monkeypatch.setattr(Path, 'stat', fake_stat)
    changed = []
    monkeypatch.setattr(migration.os, 'chown', lambda *args: changed.append(args))
    migration.match_files_owner(root, created)
    expected = {root / 'maps', folder, *created} if uid_delta or gid_delta else set()
    assert set(changed) == {(path, owner.st_uid, owner.st_gid) for path in expected}


def test_0027_ownership_errors_print_and_continue(tmp_path, monkeypatch, capsys):
    migration = import_module('apps.server.migrations.versions.0027_sim_pairs')
    root = tmp_path / 'files'
    folder = root / 'maps' / 'floor'
    folder.mkdir(parents=True)
    png, yaml = folder / 'map.png', folder / 'map.yaml'
    owner = root.stat()
    original_stat = Path.stat
    def fake_stat(path, *args, **kwargs):
        if path == png:
            raise OSError('synthetic stat failure')
        if path != root and root in path.parents:
            return SimpleNamespace(st_uid=owner.st_uid + 1, st_gid=owner.st_gid + 1)
        return original_stat(path, *args, **kwargs)
    monkeypatch.setattr(Path, 'stat', fake_stat)
    changed = []
    def chown(path, uid, gid):
        changed.append(path)
        if path == folder:
            raise PermissionError('synthetic chown failure')
    monkeypatch.setattr(migration.os, 'chown', chown)
    migration.match_files_owner(root, [png, yaml])
    assert changed == [root / 'maps', folder, yaml]
    output = capsys.readouterr().out
    assert 'synthetic stat failure' in output and 'synthetic chown failure' in output
    def root_failure(*args, **kwargs):
        raise OSError('synthetic root failure')
    monkeypatch.setattr(Path, 'stat', root_failure)
    migration.match_files_owner(root, [png])
    assert 'synthetic root failure' in capsys.readouterr().out


# --- reviewer 11/29 (07144548): mutations that survived ---

# Old ORM 0027 (terrains.publish_terrain_map) on SPEC, measured in the one-off old/new comparison.
SPEC_MAP_SHA256 = '8527df2ff9def66b9db3ef690e499cd09f25afa370b2f48c7211d649eb593228'


def test_0027_rebuilt_terrain_map_is_pinned_to_old_bytes(maps, seeded, monkeypatch):
    _, _, root = maps
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_FILES_ROOT', str(root))
    config = Config(str(CONFIG))
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0026')
        with engine.begin() as conn:
            add_terrain(conn, seeded['org'], SPEC['id'], SPEC)
        command.upgrade(config, 'head')
        with Session(engine) as db:
            floor = db.scalar(select(Floor).where(Floor.terrain_id == SPEC['id']))
            version = db.get(MapVersion, floor.approved_version_id)
            assert (version.resolution, version.width, version.height) == (.05, 160, 120)
            assert (version.origin_x, version.origin_y, version.origin_yaw) == (-4, -3, 0)
            assert version.image_sha256.hex() == SPEC_MAP_SHA256
            assert __import__('hashlib').sha256((root / version.image_path).read_bytes()).hexdigest() == SPEC_MAP_SHA256
    finally:
        command.upgrade(config, 'head')
        engine.dispose()


def test_0027_connector_projection_keeps_mixed_active(maps, seeded, monkeypatch):
    """Archiving a floor re-projects its building's connectors: matched pair active, kind mismatch inactive."""
    http, headers, root = maps
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_FILES_ROOT', str(root))
    config = Config(str(CONFIG))
    site, building, f1 = tree(http, headers)
    v1 = save(http, headers, f1, upload(http, headers)).json()['id']
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0026')
        with engine.begin() as conn:
            org = seeded['org']
            conn.execute(text("UPDATE sites SET purpose='SIM' WHERE id=:id"), {'id': site})
            f2, f3 = (one(conn, 'INSERT INTO floors (org_id, building_id, name, level) VALUES (:o, :b, :n, :l) RETURNING id',
                o=org, b=building, n=n, l=l) for n, l in (('F2', 2), ('F3', 3)))
            def link(cid, pair, kind, x):
                return {'id': cid, 'kind': kind, 'pair_floor_id': str(pair), 'x': x, 'y': 2.0, 'yaw': .5}
            for floor, connectors in ((f1, [link('c1', f2, 'STAIRS', 1.0), link('c2', f2, 'STAIRS', 1.5),
                                            link('c3', f3, 'STAIRS', 2.0)]),
                                      (f2, [link('c1', f1, 'STAIRS', 3.0), link('c2', f1, 'ELEVATOR', 3.5)])):
                version = one(conn, 'INSERT INTO map_versions (org_id, floor_id, number, upload_id, status, image_path, '
                    'image_sha256, width, height, resolution, origin_x, origin_y, origin_yaw, features, reason, source, '
                    'created_by) SELECT org_id, :f, 50, upload_id, status, image_path, image_sha256, width, height, '
                    'resolution, origin_x, origin_y, origin_yaw, CAST(:features AS jsonb), reason, source, created_by '
                    'FROM map_versions WHERE id=:v RETURNING id', f=floor, v=v1, features=json.dumps(
                    {'zones': [], 'waypoints': [], 'connectors': connectors, 'edits': []}))
                conn.execute(text('UPDATE floors SET approved_version_id=:v WHERE id=:f'), dict(v=version, f=floor))
            # F1 and F2 are in use (robots stand there) and stay; F3 is unused and gets archived.
            for robot, floor in (('mine', f1), ('theirs', f2)):
                conn.execute(text("UPDATE robots SET last_floor_id=:f, last_floor_source='HUMAN' WHERE id=:r"),
                    dict(f=floor, r=seeded['robots'][robot]))
        command.upgrade(config, 'head')
        with engine.connect() as conn:
            assert one(conn, 'SELECT archived_at IS NOT NULL FROM floors WHERE id=:f', f=f3)
            rows = list(conn.execute(text('SELECT kind, floor_a_id, floor_b_id, a_pose, b_pose, active '
                'FROM floor_connectors WHERE building_id=:b ORDER BY active'), {'b': building}))
        assert [r.active for r in rows] == [False, True]
        inactive, active = rows
        assert {active.floor_a_id, active.floor_b_id} == {UUID(f1), f2} and active.kind == 'STAIRS'
        assert {active.a_pose['x'], active.b_pose['x']} == {1.0, 3.0}
        assert inactive.b_pose is None and f3 not in (inactive.floor_a_id, inactive.floor_b_id)
    finally:
        command.upgrade(config, 'head')
        engine.dispose()

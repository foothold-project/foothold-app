"""Orphan-world repair against private PostgreSQL and synthetic registrations."""
import json
from pathlib import Path
from importlib import import_module
from uuid import UUID, uuid4

from alembic import command
from alembic.config import Config
import pytest
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from apps.contracts.tests.test_terrain import SPEC
from apps.server.fh_server.models import (Building, Event, Floor,
    Site, Terrain)
from apps.server.fh_server.sim_maps import supported_world_ids, sync_worlds
from apps.server.fh_server.terrains import identifier
from .conftest import CONFIG
from .legacy_approvals import pending_assignment
from .test_assignments import assignment, scenario
from .test_floor_auto import connected_folder  # noqa: F401
from .test_maps import P, auth, maps  # noqa: F401
from .test_sim_maps import sync, world_folder  # noqa: F401
from .test_sim_pairs import one, place, sim_site_of
from .test_terrains import put


@pytest.mark.parametrize('repair', ['migration', 'sync'])
def test_removed_world_archive_preserves_pairs_usage_history_and_is_repeatable(
        maps, seeded, world_folder, monkeypatch, repair):
    http, headers, files = maps
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    config = Config(str(CONFIG))
    # Scenario and terrain rows come from the current API; the 0027-shaped cases are SQL.
    ordinary, ordinary_floor, _, _ = scenario(http, headers)
    active, active_floor, _, _ = scenario(http, headers)
    assert assignment(http, headers, active, seeded['robots']['mine']).status_code == 201
    pending, pending_floor, _, _ = scenario(http, headers)
    pending_assignment(http, auth(http, 'two'), pending, seeded['robots']['theirs'])
    terrain_pair = put(http, headers).json()
    engine = create_engine(seeded['urls']['migrate'])
    try:
        if repair == 'migration':
            command.downgrade(config, '0027')
        with engine.begin() as conn:
            org = seeded['org']
            shared = identifier(org, 'site')
            # Leave the shared site with only an orphan floor: its retention
            # must not accidentally depend on another live terrain floor.
            terrain_site = one(conn, "INSERT INTO sites (org_id, name, purpose) VALUES (:org, 'paired terrain', 'SIM') "
                'RETURNING id', org=org)
            conn.execute(text('UPDATE buildings SET site_id=:site WHERE id=(SELECT building_id FROM floors WHERE id=:f)'),
                dict(site=terrain_site, f=terrain_pair['floor_id']))
            fixtures = {}
            for label in ('removed', 'factory', 'v5', 'human', 'REAL', 'robot', 'run', 'session', 'shared'):
                fixtures[label] = place(conn, org, label, purpose='REAL' if label == 'REAL' else 'SIM',
                    site=shared if label == 'shared' else None,
                    world='factory_zone' if label == 'factory' else 'v5_building' if label == 'v5' else
                    'removed-session' if label == 'session' else 'rubble-' + label,
                    provenance='HUMAN' if label == 'human' else 'SIMULATION')
            for fid in (ordinary_floor, active_floor, pending_floor, terrain_pair['floor_id']):
                conn.execute(text("UPDATE floors SET provenance='SIMULATION' WHERE id=:f"), {'f': fid})
                conn.execute(text("UPDATE buildings SET sim_world_id='rubble-' || :f "
                    'WHERE id=(SELECT building_id FROM floors WHERE id=:f)'), {'f': str(fid)})
                sim_site_of(conn, fid)
            conn.execute(text('UPDATE robots SET last_floor_id=:f WHERE id=:r'),
                dict(f=fixtures['robot'][2], r=seeded['robots']['mine']))
            conn.execute(text("INSERT INTO robots (org_id, name, model, agent_token_hash, simulation, sim_state, "
                "sim_world_id) VALUES (:org, 'synthetic active slot', 'unitree_go2', 'fake', true, 'RUNNING', "
                "'removed-session')"), {'org': org})
            conn.execute(text("INSERT INTO runs (id, org_id, robot_id, simulation, floor_id, started_by, device_id, "
                "surface, screen_id, agent_instance_id, status, plan) VALUES (:id, :org, :robot, true, :floor, :by, "
                ":device, 'pc', :screen, :agent, 'PAUSED', '{}')"), dict(id=uuid4(), org=org,
                robot=seeded['robots']['theirs'], floor=fixtures['run'][2], by=seeded['users']['one'],
                device=uuid4(), screen=uuid4(), agent=uuid4()))
            # These empty containers belong to another feature; repair is scoped
            # to removed-world buildings and their parents.
            unrelated_id = one(conn, "INSERT INTO sites (org_id, name, purpose) VALUES (:org, 'unrelated empty SIM', "
                "'SIM') RETURNING id", org=org)
            history = {table: set(conn.execute(text(f'SELECT id FROM {table}')).scalars()) for table in
                ('sites', 'buildings', 'floors', 'scenarios', 'scenario_versions', 'map_versions')}
            original_pair = one(conn, 'SELECT approved_version_id FROM floors WHERE id=:f', f=terrain_pair['floor_id'])

        def run_repair():
            if repair == 'migration':
                command.upgrade(config, 'head')
            else:
                sync(http, seeded, world_folder, files)

        run_repair()
        with Session(engine) as db:
            for label in ('removed', 'shared'):
                site_id, building_id, floor_id = fixtures[label]
                assert db.get(Floor, floor_id).archived_at
                assert db.get(Building, building_id).archived_at
                assert bool(db.get(Site, site_id).archived_at) == (label != 'shared')
            for label in ('factory', 'v5', 'human', 'REAL', 'robot', 'run', 'session'):
                assert all(db.get(model, key).archived_at is None for model, key in
                    zip((Site, Building, Floor), fixtures[label]))
            assert db.get(Floor, UUID(ordinary_floor)).archived_at
            for fid in (active_floor, pending_floor, terrain_pair['floor_id']):
                assert db.get(Floor, UUID(fid)).archived_at is None
            assert db.get(Floor, UUID(terrain_pair['floor_id'])).approved_version_id == original_pair
            assert db.get(Terrain, (SPEC['id'], org)).archived_at is None
            assert db.get(Site, unrelated_id).archived_at is None
            for table, ids in history.items():
                assert set(db.execute(text(f'SELECT id FROM {table}')).scalars()) >= ids  # Hard deletes: zero.
            journal = list(db.scalars(select(Event).where(Event.code == 'SIM_PAIR_REPAIRED')))
            assert journal and all('before' in e.data and 'after' in e.data for e in journal)
            assert all(e.data.get('migration') == '0028' if repair == 'migration' else
                e.data.get('origin') == 'sync_worlds' for e in journal)
            before = {model: list(db.execute(select(model.id, model.archived_at).order_by(model.id)))
                for model in (Site, Building, Floor)}
            event_ids = {e.id for e in journal}
        if repair == 'migration':
            command.downgrade(config, '0027')  # Keeps repaired data and journal.
        run_repair()
        with Session(engine) as db:
            for model, rows in before.items():
                assert list(db.execute(select(model.id, model.archived_at).order_by(model.id))) == rows
            assert set(db.scalars(select(Event.id).where(Event.code == 'SIM_PAIR_REPAIRED'))) == event_ids
        # Parent-first trash recovery still exposes the immutable scenario.
        with Session(engine) as db:
            floor = db.get(Floor, UUID(ordinary_floor))
            building = db.get(Building, floor.building_id)
            restore = [('site', building.site_id), ('building', building.id), ('floor', floor.id)]
        for kind, key in restore:
            assert http.post(P + f'/trash/{kind}/{key}/restore', headers=headers).status_code == 204
        assert http.get(P + '/scenarios/' + ordinary['id'], headers=headers).status_code == 200
    finally:
        command.upgrade(config, 'head')
        engine.dispose()


def test_world_identity_includes_packaged_and_connected_gazebo_only_worlds():
    worlds = supported_world_ids()
    assert {'warehouse', 'factory_zone', 'collapsed_house_v2', 'v5_building'} <= worlds
    assert 'rubble' not in worlds


def test_migration_0028_world_identity_matches_server_catalogue(tmp_path):
    """0028 reads the packaged catalogue itself (no sim_maps import): same IDs as the server."""
    migration = import_module('apps.server.migrations.versions.0028_sim_orphan_worlds')
    assert migration.supported_world_ids() == supported_world_ids()
    empty = tmp_path / 'empty'
    empty.mkdir()
    (empty / 'worlds.json').write_text(json.dumps({'schema': 'simmgr_static_worlds/1', 'worlds': {}}))
    with pytest.raises(ValueError, match='Static world catalogue must not be empty'):
        migration.supported_world_ids(empty)


def test_empty_world_identity_rejects_connected_world_fallback():
    with pytest.raises(ValueError, match='Static world catalogue must not be empty'):
        supported_world_ids([])


@pytest.mark.parametrize('repair', ['migration', 'sync_empty', 'sync_partial', 'sync_connected'])
def test_empty_packaged_catalogue_stops_before_archives_or_events(
        seeded, world_folder, connected_folder, tmp_path, monkeypatch, repair):
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    config = Config(str(CONFIG))
    engine = create_engine(seeded['urls']['migrate'])
    try:
        if repair == 'migration':
            command.downgrade(config, '0027')
        with engine.begin() as conn:
            for world in ('warehouse', 'factory_zone', 'collapsed_house_v2', 'v5_building', 'removed'):
                place(conn, seeded['org'], world, world=world, provenance='SIMULATION')
        with Session(engine) as db:
            before = {model: list(db.execute(select(model.id, model.archived_at).order_by(model.id)))
                for model in (Site, Building, Floor)}
            event_ids = set(db.scalars(select(Event.id)))
            assert not list(db.scalars(select(Event.id).where(Event.code == 'SIM_PAIR_REPAIRED')))
        empty = tmp_path / 'empty-worlds'
        empty.mkdir()
        (empty / 'worlds.json').write_text(json.dumps({'schema': 'simmgr_static_worlds/1', 'worlds': {}}))
        with monkeypatch.context() as patch:
            patch.setattr('apps.server.fh_server.sim_maps.WORLD_FOLDER', empty)
            patch.setenv('FH_SIM_WORLDS_FOLDER', str(empty))  # migration 0028 reads the catalogue itself
            if repair == 'migration':
                with pytest.raises(ValueError, match='Static world catalogue must not be empty'):
                    command.upgrade(config, 'head')
            else:
                folder = {'sync_empty': empty, 'sync_partial': world_folder,
                    'sync_connected': connected_folder}[repair]
                with Session(engine) as db, db.begin():
                    # Catch inside the transaction: a rollback must not hide any writes.
                    with pytest.raises(ValueError, match='Static world catalogue must not be empty'):
                        sync_worlds(db, seeded['org'], seeded['users']['admin'], folder, tmp_path / 'files')
                    assert not db.new and not db.dirty and not db.deleted
        with Session(engine) as db:
            for model, rows in before.items():
                assert list(db.execute(select(model.id, model.archived_at).order_by(model.id))) == rows
            assert set(db.scalars(select(Event.id))) == event_ids
            if repair == 'migration':
                assert db.scalar(text('SELECT version_num FROM alembic_version')) == '0027'
    finally:
        command.upgrade(config, 'head')
        engine.dispose()


def test_connected_catalogue_supplements_static_and_sync_is_tenant_scoped(
        maps, seeded, world_folder, connected_folder):
    http, _, files = maps
    sync(http, seeded, world_folder, files)
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with Session(engine) as db, db.begin():
            from apps.server.fh_server.models import User
            foreign_org = db.get(User, seeded['users']['foreign']).org_id
            site = Site(org_id=foreign_org, name='foreign orphan', purpose='SIM')
            db.add(site); db.flush()
            building = Building(org_id=foreign_org, site_id=site.id, name='foreign', sim_world_id='rubble')
            db.add(building); db.flush()
            floor = Floor(org_id=foreign_org, building_id=building.id, name='foreign', level=1,
                provenance='SIMULATION')
            db.add(floor); db.flush()
            foreign_floor = floor.id
        assert len(sync(http, seeded, connected_folder, files)) == 2
        with Session(engine) as db:
            floors = list(db.scalars(select(Floor).where(Floor.org_id == seeded['org'])))
            assert len(floors) == 3 and all(f.archived_at is None for f in floors)
            assert db.get(Floor, foreign_floor).archived_at is None
    finally:
        engine.dispose()


def packaged_copy(tmp_path):
    """The packaged catalogue with only the files 0028 reads (no meshes or SDF)."""
    import shutil
    source = Path(__file__).resolve().parents[2] / 'simmgr/worlds'
    root = tmp_path / 'packaged-worlds'
    catalog = json.loads((source / 'worlds.json').read_text())
    needed = {'worlds.json'}
    for entry in catalog['worlds'].values():
        image = Path(entry['gt_map']).parent / next(line.split(':', 1)[1].strip() for line in
            (source / entry['gt_map']).read_text().splitlines() if line.startswith('image:'))
        needed |= {entry['gt_map'], str(image), entry['map_metadata']}
        needed |= {entry[key] for key in ('scenarios', 'zones') if entry.get(key)}
    for relative in needed:
        (root / relative).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / relative, root / relative)
    return root, catalog


def damage(root, catalog, how):
    entry = catalog['worlds']['factory_zone/f2']
    image = root / Path(entry['gt_map']).parent / next(line.split(':', 1)[1].strip() for line in
        (root / entry['gt_map']).read_text().splitlines() if line.startswith('image:'))
    if how == 'missing_asset':
        image.unlink()
    elif how == 'bad_hash':
        image.write_bytes(image.read_bytes() + b'\0')
    elif how == 'duplicate':  # reviewer 11/29 ③: the same world floor listed twice
        catalog['worlds']['factory_zone/f2-again'] = dict(entry)
        (root / 'worlds.json').write_text(json.dumps(catalog))
    elif how == 'thresholds':  # a valid YAML whose occupancy threshold is not collision-map's
        yaml_path = root / entry['gt_map']
        yaml_path.write_text(yaml_path.read_text().replace('occupied_thresh: 0.65', 'occupied_thresh: 0.7'))
    elif how == 'duplicate_scenario':  # the same preset scenario listed twice
        scenarios = root / entry['scenarios']
        listed = json.loads(scenarios.read_text())
        scenarios.write_text(json.dumps(listed + listed[:1]))


@pytest.mark.parametrize('how', ['missing_asset', 'bad_hash', 'duplicate', 'thresholds', 'duplicate_scenario'])
def test_intact_list_with_damaged_assets_refused_like_old_load_worlds(seeded, monkeypatch, tmp_path, how):
    """(a) worlds.json intact, map assets damaged (or a floor listed twice): refused before any archive,
    as the old ORM 0028 (sim_maps.load_worlds) refused. d26c27d9 did not refuse here, but with every
    entry still listed it archived nothing either."""
    migration = import_module('apps.server.migrations.versions.0028_sim_orphan_worlds')
    root, catalog = packaged_copy(tmp_path)
    assert migration.supported_world_ids(root) == supported_world_ids()  # the intact copy is accepted
    damage(root, catalog, how)
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_SIM_WORLDS_FOLDER', str(root))
    config = Config(str(CONFIG))
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0027')
        with engine.begin() as conn:
            for world in ('factory_zone', 'warehouse', 'rubble-gone'):
                place(conn, seeded['org'], world, world=world, provenance='SIMULATION')
        expected = {'missing_asset': (FileNotFoundError, ''), 'bad_hash': (ValueError, 'does not match'),
            'duplicate': (ValueError, 'Duplicate world floor'),
            'thresholds': (ValueError, 'occupancy thresholds differ'),
            'duplicate_scenario': (ValueError, 'Duplicate preset scenario')}[how]
        with pytest.raises(expected[0], match=expected[1]):
            command.upgrade(config, 'head')
        with engine.connect() as conn:
            assert one(conn, 'SELECT version_num FROM alembic_version') == '0027'
            assert one(conn, 'SELECT count(*) FROM floors WHERE archived_at IS NOT NULL') == 0
            assert one(conn, "SELECT count(*) FROM events WHERE code='SIM_PAIR_REPAIRED'") == 0
    finally:
        monkeypatch.delenv('FH_SIM_WORLDS_FOLDER')
        command.upgrade(config, 'head')
        engine.dispose()


def test_partial_list_archives_unlisted_worlds_same_as_old_version(seeded, monkeypatch, tmp_path):
    """(b) a valid list with whole entries missing: 0028 treats those worlds as removed and archives
    their unused floors. Same as the old ORM 0028 (same IDs as sim_maps.load_worlds), not better and
    not worse: the asset checks do not see what was left out. No extra guard added."""
    from apps.server.fh_server.sim_maps import load_worlds
    migration = import_module('apps.server.migrations.versions.0028_sim_orphan_worlds')
    root, catalog = packaged_copy(tmp_path)
    catalog['worlds'] = {k: v for k, v in catalog['worlds'].items() if not k.startswith('factory_zone/')}
    (root / 'worlds.json').write_text(json.dumps(catalog))
    ids = migration.supported_world_ids(root)
    assert ids == supported_world_ids(load_worlds(root)) and 'factory_zone' not in ids
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seeded['urls']['migrate'])
    monkeypatch.setenv('FH_SIM_WORLDS_FOLDER', str(root))
    config = Config(str(CONFIG))
    engine = create_engine(seeded['urls']['migrate'])
    try:
        command.downgrade(config, '0027')
        with engine.begin() as conn:
            floors = {world: place(conn, seeded['org'], world, world=world, provenance='SIMULATION')[2]
                for world in ('factory_zone', 'warehouse')}
        command.upgrade(config, 'head')
        with engine.connect() as conn:
            archived = {world: one(conn, 'SELECT archived_at IS NOT NULL FROM floors WHERE id=:f', f=floor)
                for world, floor in floors.items()}
        assert archived == {'factory_zone': True, 'warehouse': False}
    finally:
        monkeypatch.delenv('FH_SIM_WORLDS_FOLDER')
        command.upgrade(config, 'head')
        engine.dispose()

"""Realtime.map_authority (12/03 8830): the agent batch reuses the map-derived authority until a row
it reads changes, instead of re-reading the maps ~10 times a second."""
from types import SimpleNamespace

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.server.fh_server import realtime
from apps.server.fh_server.models import Building, Floor, Site


def test_map_authority_recomputed_only_when_rows_change(seeded, monkeypatch):
    calls = []
    monkeypatch.setattr(realtime, 'registered_yards', lambda db, org, world: calls.append('yards'))
    monkeypatch.setattr(realtime, 'approved_bindings', lambda db, org, world: calls.append(world) or [world])
    rt = SimpleNamespace(settings=SimpleNamespace(org_id=seeded['org']), map_authority_cache=None)
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with Session(engine) as db:
            site = Site(org_id=seeded['org'], name='probe site')
            db.add(site)
            db.flush()
            building = Building(org_id=seeded['org'], site_id=site.id, name='probe', sim_world_id='plant_a')
            db.add(building)
            db.flush()
            db.add(Floor(org_id=seeded['org'], building_id=building.id, name='L1', level=1, sim_floor_id='l1'))
            building_id = building.id
            db.commit()
        read = lambda: realtime.Realtime.map_authority(rt, db)  # noqa: E731
        with Session(engine) as db:
            first = read()
            assert read() == first and read() == first
            yards = ['yards'] * len(realtime.FIELD)  # one pairing read per field-map world
            assert calls == [*yards, 'v5_building', 'plant_a', 'warehouse']  # one computation for three reads
            floor = db.query(Floor).filter_by(building_id=building_id).one()
            floor.name = 'L1 renamed'  # any committed write to a read row changes the key
            db.commit()
            assert read() == first
            assert len(calls) == 2 * (len(yards) + 3)
            building = db.get(Building, building_id)
            building.sim_world_id = 'warehouse'
            db.commit()
            read()
            assert len(calls) == 3 * (len(yards) + 3)
    finally:
        engine.dispose()

"""Simulation history on the approved HUMAN field map itself (history_fields, no simulation copy map)."""
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.server.fh_server import history_fields, sim_history as H
from apps.server.fh_server.models import Building, Floor, MapVersion, Robot, Run, Upload, now
from apps.server.fh_server.runs import ReportRejected, map_proof, record, reject
from apps.server.tools import sim_history as tools
from .test_runs import scenario, event, save, stored  # noqa: F401 (fixture)
from .test_maps import P, auth, maps  # noqa: F401 (fixture)
from .test_realtime import rt  # noqa: F401 (fixture)
from .test_sim_history import episode


@pytest.fixture
def field(scenario, monkeypatch):
    """The fixture map turned back into an approved HUMAN field map listed in FIELD_WORLDS."""
    s = scenario
    engine = create_engine(s['seeded']['urls']['migrate'])
    with Session(engine) as db:
        version = db.get(MapVersion, UUID(s['started']['map_version_id']))
        floor = db.get(Floor, version.floor_id)
        upload = db.get(Upload, version.upload_id)
        floor.provenance, floor.sim_floor_id, floor.approved_version_id = 'HUMAN', None, version.id
        db.get(Building, floor.building_id).sim_world_id = None
        version.provenance, version.status = 'HUMAN', 'APPROVED'
        upload.provenance = 'HUMAN'
        upload.metadata_json = {k: v for k, v in upload.metadata_json.items() if k != 'connected_gt'}
        sha = version.image_sha256
        geometry = (version.origin_x, version.origin_y, version.resolution, version.width, version.height)
        db.commit()
    engine.dispose()
    monkeypatch.setitem(history_fields.FIELD_WORLDS, sha, ('ui1_patrol_tunnel_a', 'f1', geometry))
    return s, sha


def proof(s, **kw):
    with Session(s['client'].app.state.engine) as db:
        return map_proof(db, db.get(Robot, s['seeded']['robots']['mine']), UUID(s['started']['floor_id']),
                         UUID(s['started']['map_version_id']), reject, **kw)


def test_map_proof_gives_history_a_human_proof_only_for_listed_field_maps(field, monkeypatch):
    s, sha = field
    got = proof(s, offline_static=True)
    assert (got.source, got.world_id, got.ros_floor_id) == ('SIMULATION', 'ui1_patrol_tunnel_a', 'f1')
    assert str(got.map_version_id) == s['started']['map_version_id'] and got.source_pgm_sha256 == got.image_sha256
    with pytest.raises(ReportRejected):
        proof(s)  # live path unchanged: a simulator cannot run on a HUMAN map
    world, key, (ox, oy, res, width, height) = history_fields.FIELD_WORLDS[sha]
    monkeypatch.setitem(history_fields.FIELD_WORLDS, sha, (world, key, (ox + 1., oy, res, width, height)))
    with pytest.raises(ReportRejected):
        proof(s, offline_static=True)  # the same picture with other metres (origin) is not this world
    monkeypatch.delitem(history_fields.FIELD_WORLDS, sha)
    with pytest.raises(ReportRejected):
        proof(s, offline_static=True)  # an unlisted HUMAN map stays refused


def test_history_run_is_written_on_the_field_map_without_a_twin(field):
    s, _ = field
    rid = s['seeded']['robots']['mine']
    plan = H.scenario_plan(s['factory'], s['seeded']['org'], rid, UUID(s['started']['scenario_id']), 1)
    assert plan['map_version_id'] == s['started']['map_version_id']  # the field map, no twin
    assert tools.mujoco_map(plan['map_proof']['world_id']) == 'ui1-patrol-tunnel-a'
    result = H.write_run(s['factory'], s['seeded']['org'], rid, plan, episode(), now() - timedelta(days=2),
                         batch='field', files_root=s['client'].app.state.realtime.settings.files_root)
    assert result['status'] == 'WRITTEN', result
    with s['factory']() as db:
        run = db.get(Run, UUID(result['run_id']))
    assert str(run.map_version_id) == s['started']['map_version_id'] and run.device_id == H.HISTORY_DEVICE


def test_human_field_proof_needs_the_history_device(field):
    s, _ = field
    s['started'] = {**s['started'], 'run_id': str(uuid4()),
                    'map_proof': proof(s, offline_static=True).model_dump(mode='json')}
    at = now() - timedelta(days=1)
    rid = str(s['seeded']['robots']['mine'])
    # History receive time but an ordinary device: refused before anything is stored.
    assert record(s['factory'], s['seeded']['org'], rid, event(s), history_at=at)['code'] == 'RUN_REPORT_PROVENANCE'
    assert save(s, event(s))['code'] in ('RUN_REPORT_MAP', 'RUN_REPORT_PROVENANCE')  # live link: refused
    assert not stored(s)
    # Only the device differs (a fresh report stream, as the quarantined one stays refused).
    s['started'] = {**s['started'], 'run_id': str(uuid4()), 'device_id': str(H.HISTORY_DEVICE)}
    s['instance'] = str(uuid4())
    assert record(s['factory'], s['seeded']['org'], rid, event(s), history_at=at)['t'] == 'run.recorded'


def test_field_tool_runs_the_db_scenario_and_undoes_the_whole_batch(field, monkeypatch, tmp_path):
    """s30 (12/03 반려): the frame run executes the map's approved DB scenario itself (no new scenario or
    mission), keeps the frame slot end, adds a battery swap slot after a return, takes a new checked dump
    before writing and rolls the whole batch back from its manifest."""
    import pgserver
    from apps.server.fh_server.models import Assignment, Event, Scenario, ScheduleSlot
    from apps.server.tools import s30_field_history as T
    s, _ = field
    org, rid = s['seeded']['org'], s['seeded']['robots']['mine']
    with s['factory']() as db:
        name = db.get(Scenario, UUID(s['started']['scenario_id'])).name
        scenarios = db.query(Scenario).count()
    monkeypatch.setattr(T, 'SCENARIOS', {'tunnel-a': (name, name)})
    start = (now() - timedelta(days=2)).replace(microsecond=0)
    frame = dict(seed=1, busy=[], handovers=[], roster={'DAY': {'tunnel-a': 'K-T'}}, runs=[dict(
        id=f'{start.date()}:tunnel-a:DAY:patrol', day=str(start.date()), map='tunnel-a', crew='DAY', robot='K-T',
        kind='patrol', drill='battery', start=start.isoformat(), end=(start + timedelta(minutes=29)).isoformat(),
        scenario='순찰', busy_label=None, waypoints=[])])
    with s['factory']() as db:
        [spec] = T.specs_for(s['factory'], db, org, frame, {'K-T': rid}, 'field-test', (20, 2.), keys={'tunnel-a'})
    assert spec['plan']['scenario_id'] == s['started']['scenario_id'] and spec['mission'] is None
    assert spec['faults'] and spec['return_to'] is not None
    T._OWNERS['K-T'] = UUID(spec['owner'])
    ep = episode(waypoints=[dict(idx=0, t=10., pose=[.1, .1, 0.])],
                 end=dict(status='CANCELED', t=40., step=1, fail_code='OPERATOR_RETURN', cut='battery', cut_t=20.,
                          first_unfinished=1, done=2))
    spec['after'] = T.after_slot(spec, ep)
    monkeypatch.setenv('FH_PG_BIN', str(Path(pgserver.__file__).parent / 'pginstall' / 'bin'))
    owner = create_engine(s['seeded']['urls']['migrate'])
    record = T.backup(owner, tmp_path)
    assert record['tables'] > 10 and Path(record['path']).name.startswith('backup-')
    assert T.backup(owner, tmp_path)['path'] != record['path']  # never an older file
    files = s['client'].app.state.realtime.settings.files_root
    manifest = tmp_path / 'manifest.jsonl'
    [result] = T.write(s['factory'], org, files, 'field-test', [spec], [ep], None, manifest)
    assert result['status'] == 'WRITTEN', result
    with s['factory']() as db:
        slots = {slot.kind: slot for slot in db.scalars(select(ScheduleSlot).where(ScheduleSlot.memo == '모의 예행 · field-test'))}
        assert db.query(Scenario).count() == scenarios  # nothing new: the DB scenario ran as stored
    assert slots['CONFIRMED'].end_at == start + timedelta(minutes=29)
    assert slots['BATTERY_SWAP'].start_at == start + timedelta(seconds=40)
    from sqlalchemy.orm import sessionmaker
    assert T.rollback(sessionmaker(owner), org, files, manifest)['runs'] == 1  # the owner role undoes (as pg_dump)
    owner.dispose()
    with s['factory']() as db:
        assert db.get(Run, UUID(result['run_id'])) is None
        assert not db.scalars(select(Event).where(Event.run_id == UUID(result['run_id']))).all()
        assert not db.scalars(select(ScheduleSlot).where(ScheduleSlot.memo == '모의 예행 · field-test')).all()
        assert not db.scalars(select(Assignment).where(Assignment.memo == '모의 예행 · field-test')).all()

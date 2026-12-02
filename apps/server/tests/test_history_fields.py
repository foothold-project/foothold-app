"""Simulation history on the approved HUMAN field map itself (history_fields, no simulation copy map)."""
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine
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
        db.commit()
    engine.dispose()
    monkeypatch.setitem(history_fields.FIELD_WORLDS, sha, ('ui1_patrol_tunnel_a', 'f1'))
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

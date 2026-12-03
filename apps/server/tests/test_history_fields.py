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
from .test_sim_history import episode, frames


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
    assert record['tables'] > 10 and record['read_back'] and Path(record['path']).name.startswith('backup-')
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


def s30_batch(field, monkeypatch, starts):
    """Frame runs of the fixture robot at `starts` (days before today), each a measured CANCELED battery run."""
    from apps.server.fh_server.models import Scenario
    from apps.server.tools import s30_field_history as T
    s, _ = field
    org, rid = s['seeded']['org'], s['seeded']['robots']['mine']
    with s['factory']() as db:
        name = db.get(Scenario, UUID(s['started']['scenario_id'])).name
    monkeypatch.setattr(T, 'SCENARIOS', {'tunnel-a': (name, name)})
    runs = []
    for back in starts:
        start = (now() - timedelta(days=back)).replace(microsecond=0)
        runs.append(dict(id=f'{start.date()}:tunnel-a:DAY:patrol', day=str(start.date()), map='tunnel-a', crew='DAY',
                         robot='K-T', kind='patrol', drill='battery', start=start.isoformat(),
                         end=(start + timedelta(minutes=29)).isoformat(), scenario='순찰', busy_label=None, waypoints=[]))
    frame = dict(seed=1, busy=[], handovers=[], roster={'DAY': {'tunnel-a': 'K-T'}}, runs=runs)
    with s['factory']() as db:
        specs = T.specs_for(s['factory'], db, org, frame, {'K-T': rid}, 'field-test', (20, 2.), keys={'tunnel-a'})
    T._OWNERS['K-T'] = UUID(specs[0]['owner'])
    eps = []
    for spec in specs:
        ep = episode(waypoints=[dict(idx=0, t=10., pose=[.1, .1, 0.])],
                     end=dict(status='CANCELED', t=40., step=1, fail_code='OPERATOR_RETURN', cut='battery', cut_t=20.,
                              first_unfinished=1, done=2))
        spec['after'] = T.after_slot(spec, ep)
        eps.append(ep)
    from sqlalchemy.orm import sessionmaker
    owner = create_engine(s['seeded']['urls']['migrate'])
    s['undo'] = sessionmaker(owner)
    return T, s, org, specs, eps, s['client'].app.state.realtime.settings.files_root


def held(s, run_id):
    from apps.server.fh_server.models import Assignment, ScheduleSlot
    with s['factory']() as db:
        return (db.get(Run, UUID(run_id)) is not None,
                len(db.scalars(select(ScheduleSlot).where(ScheduleSlot.memo == '모의 예행 · field-test')).all()),
                len(db.scalars(select(Assignment).where(Assignment.memo == '모의 예행 · field-test')).all()))


def test_reapply_refusal_undoes_only_this_attempt(field, monkeypatch, tmp_path):
    """Codex 반려 2 차 (2): a re-apply that meets an EXISTS run then a BUSY robot must not delete the earlier run."""
    T, s, org, specs, eps, files = s30_batch(field, monkeypatch, [3, 2])
    manifest = tmp_path / 'manifest.jsonl'
    [first] = T.write(s['factory'], org, files, 'field-test', specs[:1], eps[:1], None, manifest, undo=s['undo'])
    assert first['status'] == 'WRITTEN' and held(s, first['run_id']) == (True, 2, 1)
    real = H.write_run
    monkeypatch.setattr(H, 'write_run', lambda *a, **kw: {'status': 'BUSY', 'run_id': 'x'})
    with pytest.raises(T.B.BatchError, match='this attempt was undone'):
        T.write(s['factory'], org, files, 'field-test', specs, eps, None, manifest, undo=s['undo'])
    monkeypatch.setattr(H, 'write_run', real)
    assert held(s, first['run_id']) == (True, 2, 1)  # the earlier attempt's run, slots and assignment stay
    assert T.verify(s['factory'], org, manifest)['runs'] == {'CANCELED': 1}
    # the next attempt writes the second run; the whole-batch rollback then removes both
    results = T.write(s['factory'], org, files, 'field-test', specs, eps, None, manifest, undo=s['undo'])
    assert [r['status'] for r in results] == ['EXISTS', 'WRITTEN']
    assert T.verify(s['factory'], org, manifest)['runs'] == {'CANCELED': 2}
    assert T.rollback(s['undo'], org, files, manifest)['runs'] == 2
    assert held(s, first['run_id'])[0] is False and held(s, results[1]['run_id']) == (False, 0, 0)


def test_exception_mid_attempt_leaves_nothing_of_it(field, monkeypatch, tmp_path):
    """Codex 반려 2 차 (3): an exception after the first run committed undoes that run, its slots and assignment."""
    T, s, org, specs, eps, files = s30_batch(field, monkeypatch, [3, 2])
    manifest = tmp_path / 'manifest.jsonl'
    real, calls = H.write_run, []

    def flaky(*a, **kw):
        calls.append(1)
        if len(calls) == 2:
            raise H.HistoryRefused('history requires an active or history-only simulation robot')
        return real(*a, **kw)
    monkeypatch.setattr(H, 'write_run', flaky)
    with pytest.raises(H.HistoryRefused):
        T.write(s['factory'], org, files, 'field-test', specs, eps, None, manifest, undo=s['undo'])
    run_id = str(H.history_identity('field-test', UUID(specs[0]['robot']), T.stamp(specs[0]['start']))[1])
    assert held(s, run_id) == (False, 0, 0)
    assert T.verify(s['factory'], org, manifest)['listed'] == 0


def test_rollback_checks_everything_before_deleting(field, monkeypatch, tmp_path):
    """Codex 반려 2 차 (4): a bad file path or a manifest of another org/database stops rollback before any delete."""
    import json
    T, s, org, specs, eps, files = s30_batch(field, monkeypatch, [3])
    manifest = tmp_path / 'manifest.jsonl'
    [first] = T.write(s['factory'], org, files, 'field-test', specs, eps, None, manifest, undo=s['undo'])
    lines = manifest.read_text().splitlines()
    bad = tmp_path / 'bad.jsonl'
    entry = json.loads(next(l for l in lines if '"PENDING"' in l))
    bad.write_text('\n'.join([lines[0], json.dumps(dict(entry, files=['../../outside.json']))]) + '\n')
    with pytest.raises(T.B.BatchError, match='outside'):
        T.rollback(s['factory'], org, files, bad)
    other = tmp_path / 'other.jsonl'
    head = json.loads(lines[0])
    other.write_text('\n'.join([json.dumps(dict(header=dict(head['header'], org=str(uuid4())))), *lines[1:]]) + '\n')
    with pytest.raises(T.B.BatchError, match='belongs to'):
        T.rollback(s['factory'], org, files, other)
    with pytest.raises(T.B.BatchError, match='belongs to'):
        T.write(s['factory'], uuid4(), files, 'field-test', specs, eps, None, manifest, undo=s['undo'])
    assert held(s, first['run_id']) == (True, 2, 1)


def test_cache_key_follows_shift_deadline_and_sim_source(monkeypatch, tmp_path):
    """Codex 반려 2 차 (4): the shift deadline and the robot model / policy files under FH_SIM_SRC change the key."""
    from apps.server.tools import s30_field_history as T
    sim = tmp_path / 'sim'
    (sim / 'assets' / 'unitree_go2').mkdir(parents=True)
    (sim / 'assets' / 'unitree_go2' / 'go2.xml').write_text('<mujoco/>')
    (sim / 'policy.onnx').write_bytes(b'a')
    monkeypatch.setenv('FH_SIM_SRC', str(sim))
    monkeypatch.delenv('FH_SIM_POLICY_DIR', raising=False)
    spec = dict(frame_run='r', robot='x', start='2026-12-01T18:35:00+09:00', seed=1, spawn=[0, 0, 0], battery_start=60.,
                waits={1: 60}, faults={}, start_from=0, return_to=[0, 0], scenario={}, drill=None, floor_z=0.,
                hold=dict(idx=1, change_at='2026-12-01T19:00:00+09:00', incoming='NIGHT'), plan={})
    key = lambda: T.cache_key(dict(digest='f'), 'o', {}, [spec], (20, 2.), [])
    base = key()
    spec['hold'] = dict(spec['hold'], change_at='2026-12-01T18:36:00+09:00')
    assert key() != base
    moved = key()
    (sim / 'assets' / 'unitree_go2' / 'go2.xml').write_text('<mujoco model="b"/>')
    assert key() != moved
    moved = key()
    (sim / 'policy.onnx').write_bytes(b'b')
    assert key() != moved


def test_mission_steps_run_through_the_executor_step_runner_on_sim_time():
    """Codex 반려 2 차 (1): the approved scenario's mission steps are executed (executor StepRunner on the sim
    clock): battery log samples the measured charge, gas uses the executor's virtual source with the fixed step
    index, the owner's confirmation lands after CONFIRM_S."""
    from apps.server.tools import s30_field_history as T
    state = dict(sim_t=100., battery_soc=70.)
    spec = dict(robot='r', run_id='00000000-0000-4000-8000-0000000000aa')

    def run(step, k=0):
        runner, alerts = T.step_runner(spec, 3, k, step, lambda: state)
        began = state['sim_t']
        while not (runner.tick(), runner.done)[1]:
            state['sim_t'] = round(state['sim_t'] + .1, 3)
            state['battery_soc'] -= .001
        return runner.results[k], state['sim_t'] - began, alerts
    result, took, _ = run(dict(action='SENSOR_LOG', params=dict(device='battery', seconds=30)))
    assert result['status'] == 'SUCCEEDED' and 29.9 <= took <= 30.2 and result['step_idx'] == 0
    assert result['sensor_log'][0]['soc'] <= 70 and result['sensor_log'][-1]['soc'] < result['sensor_log'][0]['soc']
    result, took, _ = run(dict(action='OPERATOR_CONFIRM', params=dict(prompt='확인')), k=2)
    assert result['status'] == 'SUCCEEDED' and result['step_idx'] == 2 and T.CONFIRM_S <= took < T.CONFIRM_S + 1
    result, took, _ = run(dict(action='GAS_MEASURE', params=dict(spot='normal', seconds=60, alert_rate=0.)), k=1)
    assert result['status'] == 'SUCCEEDED' and result['gas']['window_s'] == 60 and 59 <= took <= 61
    result, took, _ = run(dict(action='WAIT', params=dict(seconds=5)))
    assert result['status'] == 'SUCCEEDED' and 4.9 <= took <= 5.2


def executed_episode(plan, run_id, photo_sha, *, decline_at=None):
    """Both waypoints with their fixed steps executed (StepRunner on a fake sim clock), photos pending a render."""
    from apps.server.tools import s30_field_history as T
    state, arrivals = dict(sim_t=10., battery_soc=80.), []
    spec = dict(robot='r', run_id=str(run_id))
    for goal in plan['waypoints']:
        idx, records = goal['idx'], []
        arrivals.append(dict(idx=idx, t=state['sim_t'], pose=[.1 + idx, .1, 0.], steps=records))
        for k, step in enumerate(goal['mission_steps']):
            began = state['sim_t']
            if step['action'] == 'PHOTO':
                records.append(dict(step_idx=k, action='PHOTO', t=began, until=began, pending=True,
                                    pose=[.1, .1, 0.], z=0., photo=dict(sha256=photo_sha, byte_length=4)))
                continue
            if step['action'] == 'GAIT_SWITCH':
                records.append(dict(step_idx=k, action='GAIT_SWITCH', t=began, until=began, result=dict(
                    step_idx=k, action='GAIT_SWITCH', source=None, status='SUCCEEDED', failure_code=None,
                    failure_reason=None, photo=None, gait=step['params']['gait'])))
                continue
            if step['action'] == 'SENSOR_LOG' and step['params']['device'] == 'lidar':
                import base64
                import struct
                points = base64.b64encode(struct.pack('<fff', 1., 0., 0.)).decode()
                records.append(dict(step_idx=k, action='SENSOR_LOG', device='lidar', t=began, until=began + 1,
                                    pending=True, lidar=[dict(sim_t=began + i * .5, elapsed_s=i * .5, count=1,
                                                              points=points) for i in range(3)]))
                state['sim_t'] = began + 1
                continue
            runner, alerts = T.step_runner(spec, idx, k, step, lambda: state)
            while not (runner.tick(), runner.done)[1]:
                state['sim_t'] = round(state['sim_t'] + .1, 3)
            records.append(dict(step_idx=k, action=step['action'], t=began, until=state['sim_t'],
                                result=runner.results[k], gas_alerts=alerts))
        arrivals[-1]['done_t'] = state['sim_t']
        state['sim_t'] += 20
    return episode(executed=True, waypoints=arrivals, battery_end=79.,
                   end=dict(status='COMPLETED', t=state['sim_t'], step=len(arrivals), fail_code=None),
                   frames=frames(state['sim_t']))


def test_history_run_executes_the_fixed_mission_steps(scenario, tmp_path):
    """Codex 반려 2 차 (1): the run is a scenario/2 run; every waypoint is RECORDED with EXECUTED step results that
    the server checks like an agent's (photo row, confirmation request and owner answer), never DISPLAY_ONLY."""
    from apps.server.fh_server.models import Photo, RunStep
    from .test_sim_history import plan_of, frames  # noqa: F401
    from apps.server.fh_server.models import MissionVersion, ScenarioVersion
    s = scenario
    every = [dict(action='PHOTO', params=dict(camera='rgb')), dict(action='OPERATOR_CONFIRM', params=dict(prompt='밸브 확인')),
             dict(action='GAS_MEASURE', params=dict(spot='normal', seconds=30, alert_rate=0.)),
             dict(action='SENSOR_LOG', params=dict(device='battery', seconds=10)),
             dict(action='SENSOR_LOG', params=dict(device='lidar', seconds=1)),
             dict(action='GAIT_SWITCH', params=dict(gait='start')), dict(action='WAIT', params=dict(seconds=2))]
    owner = create_engine(s['seeded']['urls']['migrate'])
    with Session(owner) as db:  # every action kind the 14 approved scenarios use, on the fixture's missions
        version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.scenario_id == UUID(s['started']['scenario_id'])))
        for point in version.waypoints:
            db.scalar(select(MissionVersion).where(MissionVersion.mission_id == UUID(point['mission_id']),
                MissionVersion.number == point['mission_version'])).steps = every
        db.commit()
    owner.dispose()
    plan = plan_of(s)
    assert [step['action'] for step in plan['waypoints'][0]['mission_steps']] == [step['action'] for step in every]
    body = b'\xff\xd8\xff\xd9'
    digest = __import__('hashlib').sha256(body).hexdigest()
    (tmp_path / f'{digest}.jpg').write_bytes(body)
    start = (now() - timedelta(days=1)).replace(microsecond=0)
    rid = s['seeded']['robots']['mine']
    run_id = H.history_identity('exec', rid, start)[1]
    ep = executed_episode(plan, run_id, digest)
    files = s['client'].app.state.realtime.settings.files_root
    result = H.write_run(s['factory'], s['seeded']['org'], rid, plan, ep, start, batch='exec', files_root=files,
                         photo_cache=tmp_path)
    assert result['status'] == 'WRITTEN', result
    with s['factory']() as db:
        run = db.get(Run, run_id)
        assert run.status == 'COMPLETED' and run.plan['run_contract'] == 'scenario/2'
        steps = db.scalars(select(RunStep).where(RunStep.run_id == run_id).order_by(RunStep.idx)).all()
        assert [st.status for st in steps] == ['DONE', 'DONE']
        assert all(st.results['mode'] == 'EXECUTED' for st in steps)
        assert all(r['status'] == 'SUCCEEDED' for st in steps for r in st.results['steps'])
        photos = db.scalars(select(Photo).where(Photo.run_id == run_id)).all()
    wanted = sum(step['action'] == 'PHOTO' for goal in plan['waypoints'] for step in goal['mission_steps'])
    assert len(photos) == wanted and all((Path(files) / p.path).read_bytes() == body for p in photos)
    from .test_sim_history import events_of
    codes = [e.code for e in events_of(s, run_id)]
    confirms = sum(step['action'] == 'OPERATOR_CONFIRM' for goal in plan['waypoints'] for step in goal['mission_steps'])
    assert codes.count('RUN_CONFIRMATION_REQUESTED') == codes.count('RUN_CONFIRMATION_ANSWERED') == confirms
    assert codes.count('PHOTO_STORED') == wanted and codes.count('SENSOR_LOG_STORED') == len(plan['waypoints'])
    gas = [r for st in steps for r in st.results['steps'] if r['action'] == 'GAS_MEASURE']
    battery = [r for st in steps for r in st.results['steps'] if r['source'] == 'battery']
    assert all(r['gas']['window_s'] == 30 for r in gas) and all(r['sensor_log'] for r in battery)


def test_unrendered_photo_step_writes_nothing(scenario, tmp_path):
    from .test_sim_history import plan_of
    s = scenario
    plan = plan_of(s)
    if not any(step['action'] == 'PHOTO' for goal in plan['waypoints'] for step in goal['mission_steps']):
        pytest.skip('fixture mission has no PHOTO step')
    start = (now() - timedelta(days=1)).replace(microsecond=0)
    rid = s['seeded']['robots']['mine']
    ep = executed_episode(plan, H.history_identity('exec', rid, start)[1], 'a' * 64)
    for arrival in ep['waypoints']:
        for rec in arrival['steps']:
            rec.pop('photo', None)
    with pytest.raises(H.HistoryRefused, match='not rendered'):
        H.write_run(s['factory'], s['seeded']['org'], rid, plan, ep, start, batch='exec',
                    files_root=s['client'].app.state.realtime.settings.files_root, photo_cache=tmp_path)
    with s['factory']() as db:
        assert db.get(Run, H.history_identity('exec', rid, start)[1]) is None


def test_rollback_removes_photos_and_sensor_logs_of_executed_runs(scenario, tmp_path):
    import json
    from sqlalchemy.orm import sessionmaker
    from apps.server.fh_server.models import Photo
    from apps.server.tools import s30_field_history as T
    test_history_run_executes_the_fixed_mission_steps(scenario, tmp_path)
    s = scenario
    org, rid = s['seeded']['org'], s['seeded']['robots']['mine']
    with s['factory']() as db:
        run = db.scalars(select(Run).where(Run.device_id == H.HISTORY_DEVICE)).one()
        photos = [p.path for p in db.scalars(select(Photo).where(Photo.run_id == run.id))]
    from .test_sim_history import plan_of
    plan = plan_of(s)
    ep = dict(waypoints=[dict(idx=g['idx'], steps=[dict(step_idx=k, action=st['action'], device=st['params'].get('device'))
                                                   for k, st in enumerate(g['mission_steps'])]) for g in plan['waypoints']])
    files = T.media_files(org, rid, run.id, ep)
    root = Path(s['client'].app.state.realtime.settings.files_root)
    assert set(photos) <= set(files) and all((root / f).is_file() for f in files)
    owner = create_engine(s['seeded']['urls']['migrate'])
    undo = sessionmaker(owner)
    manifest = tmp_path / 'm.jsonl'
    T.manifest_add(manifest, dict(header=T.target(undo, org, 'exec')))
    T.manifest_add(manifest, dict(run_id=str(run.id), robot=str(rid), instance=str(run.agent_instance_id), slots=[],
                                  assignment=str(uuid4()), files=files, attempt='a', state='PENDING'))
    assert T.rollback(undo, org, root, manifest) == dict(runs=1, files=len(files))
    owner.dispose()
    with s['factory']() as db:
        assert db.get(Run, run.id) is None and not db.scalars(select(Photo).where(Photo.run_id == run.id)).all()
    assert not any((root / f).exists() for f in files)
    assert json.loads(manifest.read_text().splitlines()[-1]) == dict(undone='a')

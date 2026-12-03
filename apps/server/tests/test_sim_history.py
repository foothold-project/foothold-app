"""S4 · D19 sim history: MuJoCo-measured episodes written as past runs through runs.record.

Episodes here are hand-written fixtures (no simulator); the real ones come from
apps/server/tools/sim_history.py. Only the write path, its guards and the read
endpoints are tested here."""
import hashlib
import json
import os
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server import sim_history as H
from apps.server.fh_server.models import Event, Mission, Notification, Robot, Run, RunStep, Scenario, ScheduleSlot, now
from apps.server.fh_server.security import digest
from apps.server.tools import sim_daily_history as daily
from .test_runs import scenario, event, save, stored  # noqa: F401 (fixture)
from .test_maps import P, auth, maps  # noqa: F401 (fixture)
from .test_realtime import rt  # noqa: F401 (fixture)


def frames(until, rate=10):
    q = [0., .8, -1.5] * 4
    return dict(rate_hz=rate, items=[[round(k / rate, 3), q, [.1 + k / 1000, .1, .32], [1., 0., 0., 0.]]
                                     for k in range(int(until * rate) + 1)])


def episode(**kw):
    value = dict(source=H.SOURCE, map='synthetic', seed=1, battery_start=80.,
                 waypoints=[dict(idx=0, t=20., pose=[.1, .1, 0.]), dict(idx=1, t=50., pose=[.5, .1, 0.])],
                 end=dict(status='COMPLETED', t=60., step=2, fail_code=None), battery_end=77.5,
                 alerts=[], frames=frames(60))
    value.update(kw)
    return value


def plan_of(s):
    rid = s['seeded']['robots']['mine']
    return H.scenario_plan(s['factory'], s['seeded']['org'], rid, UUID(s['started']['scenario_id']), 1)


def write(s, ep, start, **kw):
    kw.setdefault('files_root', s['client'].app.state.realtime.settings.files_root)
    return H.write_run(s['factory'], s['seeded']['org'], s['seeded']['robots']['mine'], plan_of(s), ep, start,
                       batch=kw.pop('batch', 'test-batch'), **kw)


def events_of(s, run_id):
    with s['factory']() as db:
        return list(db.scalars(select(Event).where(Event.run_id == run_id).order_by(Event.at, Event.id)))


def test_completed_run_is_backdated_through_the_report_path(scenario):
    s = scenario
    start = now() - timedelta(days=3)
    result = write(s, episode(), start)
    assert result['status'] == 'WRITTEN', result
    run_id = UUID(result['run_id'])
    with s['factory']() as db:
        run = db.get(Run, run_id)
        steps = list(db.scalars(select(RunStep).where(RunStep.run_id == run_id).order_by(RunStep.idx)))
        notices = db.scalar(select(Notification.id).limit(1))
    assert run.status == 'COMPLETED' and run.simulation and run.device_id == H.HISTORY_DEVICE
    assert run.started_at == start and run.ended_at == start + timedelta(seconds=60)
    assert [x.status for x in steps] == ['DONE', 'DONE']
    assert steps[0].arrived_at == start + timedelta(seconds=20)
    rows = events_of(s, run_id)
    assert [e.code for e in rows] == ['RUN_STARTED', 'RUN_WAYPOINT_ARRIVED', 'RUN_WAYPOINT_RECORDED',
                                      'RUN_WAYPOINT_ARRIVED', 'RUN_WAYPOINT_RECORDED', 'RUN_COMPLETED']
    assert all(start <= e.at <= start + timedelta(seconds=60) for e in rows)
    done = rows[-1]
    assert done.severity == 'INFO' and done.message_code == 'RUN_COMPLETED'
    assert done.message_params['points'] == 2 and done.message_params['minutes'] == 1.0
    assert done.data['sim_history']['source'] == H.SOURCE and done.data['sim_history']['batch'] == 'test-batch'
    assert done.data['clip'] is False
    assert notices is None  # 30 days of past runs never ring today's bell


def test_s30_resources_stay_in_history_and_out_of_operational_lists(scenario):
    s = scenario
    org = s['seeded']['org']
    robot, owner = s['seeded']['robots']['mine'], s['seeded']['users']['one']
    start = (now().astimezone(H.ZONE) - timedelta(days=3)).replace(hour=9, minute=0)
    standard_scenario = UUID(s['started']['scenario_id'])
    batch = 's30-test'
    day = start.date().isoformat()
    history_scenario = daily.resource_id(org, batch, day, robot, 'scenario')
    history_mission = daily.resource_id(org, batch, day, robot, 'mission')
    plan = plan_of(s)
    plan.update(scenario_id=str(history_scenario), name='S30 history')
    for point in plan['waypoints']:
        point.update(mission_id=str(history_mission), mission_version=1, mission_name='S30 history')
    spec = dict(plan=plan, robot=str(robot), owner=str(owner), day=day, start=start.isoformat(),
                mission=dict(name='S30 history', steps=[]), spawn=(.1, .1), busy_label=None)
    measured = episode()
    result = H.write_run(s['factory'], org, robot, plan, measured, start, batch=batch,
                         files_root=s['client'].app.state.realtime.settings.files_root,
                         prepare=lambda db, run_id: daily.persist(db, org, batch, spec, measured, run_id))
    assert result['status'] == 'WRITTEN', result
    with s['factory'].begin() as db:
        slot = db.scalar(select(ScheduleSlot).where(ScheduleSlot.run_id == UUID(result['run_id'])))
        assert slot.sim_history and db.get(Scenario, history_scenario).sim_history
        assert db.get(Mission, history_mission).sim_history
        ordinary = ScheduleSlot(org_id=org, robot_id=robot, scenario_id=standard_scenario, scenario_version=1,
            start_at=start + timedelta(hours=1), end_at=start + timedelta(hours=2), kind='DRAFT',
            memo='', created_by=owner)
        db.add(ordinary)
        db.flush()
        ordinary_id = str(ordinary.id)
    client, headers = s['client'], auth(s['client'])
    for path, hidden in [('missions', history_mission), ('scenarios', history_scenario)]:
        listed = client.get(P + '/' + path, headers=headers)
        assert listed.status_code == 200 and listed.json()['items']
        assert str(hidden) not in {row['id'] for row in listed.json()['items']}
        assert client.get(P + f'/{path}/{hidden}', headers=headers).status_code == 200
    schedule = client.get(P + '/schedule', params={'day': day}, headers=headers)
    assert schedule.status_code == 200, schedule.text
    assert [slot['id'] for slot in schedule.json()['slots']] == [ordinary_id]
    records = client.get(P + '/events', params={'source': 'sim_history', 'robot_id': str(robot)}, headers=headers)
    assert records.status_code == 200
    assert {event['run_id'] for event in records.json()['items']} == {result['run_id']}


def test_history_only_robot_is_record_readable_and_hidden_from_live_fleet(scenario):
    s = scenario
    client, admin = s['client'], auth(s['client'])
    owner, other = auth(client, 'one'), auth(client, 'two')
    org, owner_id = s['seeded']['org'], s['seeded']['users']['one']
    baseline = client.get(P + '/dashboard', headers=admin).json()['robots_total']
    with s['factory'].begin() as db:
        robot = Robot(org_id=org, name='history only', model='unitree_go2', owner_user_id=owner_id,
                      agent_token_hash=digest('fake-unusable-history'), simulation=True,
                      history_only=True, archived_at=now())
        db.add(robot)
        db.flush()
        rid = robot.id
    start = now() - timedelta(days=3)
    plan = H.scenario_plan(s['factory'], org, rid, UUID(s['started']['scenario_id']), 1)
    written = H.write_run(s['factory'], org, rid, plan, episode(), start, batch='record-only',
                          files_root=client.app.state.realtime.settings.files_root)
    assert written['status'] == 'WRITTEN', written
    for path in ['/robots', '/robots/archived', '/robots/availability', '/simulation/robots']:
        params = {'start': start.isoformat(), 'end': (start + timedelta(hours=1)).isoformat()}
        response = client.get(P + path, headers=admin, params=params if path.endswith('/availability') else None)
        assert response.status_code == 200, (path, response.text)
        assert str(rid) not in response.text
    assert client.get(P + '/dashboard', headers=admin).json()['robots_total'] == baseline
    assert client.get(P + f'/robots/{rid}', headers=admin).status_code == 404
    assert client.post(P + f'/robots/{rid}/restore', headers=admin).status_code == 404
    assert client.post(P + f'/robots/{rid}/records/mark-now', headers=admin, json={'note': 'live'}).status_code == 404
    for reader in (admin, owner):
        history = client.get(P + '/robots/history', params={'floor_id': plan['floor_id']}, headers=reader)
        assert history.status_code == 200
        assert {r['id'] for r in history.json()['items']} == {str(rid)}
        records = client.get(P + '/events', params={'source': 'sim_history', 'robot_id': str(rid)}, headers=reader)
        assert records.status_code == 200 and records.json()['items']
        clips = client.get(P + f'/robots/{rid}/records/clips', headers=reader,
                           params={'event_id': records.json()['items'][0]['id']})
        assert clips.status_code == 200
    assert client.get(P + '/robots/history', headers=other).json()['items'] == []
    assert client.get(P + f'/robots/{rid}/records/clips', headers=other).status_code == 404
    assert client.get(P + '/events', params={'source': 'sim_history', 'robot_id': str(rid)}, headers=other).status_code == 404


def test_alerts_and_fall_carry_codes_severity_and_joint_logs(scenario):
    s = scenario
    start = now() - timedelta(days=2)
    ep = episode(waypoints=[dict(idx=0, t=20., pose=[.1, .1, 0.])],
                 alerts=[dict(code='ROUTE_DEVIATION', t=12., distance_m=1.8),
                         dict(code='BATTERY_LOW', t=30., soc=19.4)],
                 end=dict(status='FAILED', t=40., step=1, fail_code='ROBOT_FALLEN'), frames=frames(40))
    ep['frames']['items'][-1][3] = [0., 1., 0., 0.]
    result = write(s, ep, start)
    run_id = UUID(result['run_id'])
    with s['factory']() as db:
        run = db.get(Run, run_id)
        steps = list(db.scalars(select(RunStep).where(RunStep.run_id == run_id).order_by(RunStep.idx)))
    assert run.status == 'FAILED' and run.fail_code == 'ROBOT_FALLEN'
    assert [x.status for x in steps] == ['DONE', 'PENDING']
    rows = {e.code: e for e in events_of(s, run_id)}
    assert rows['ROUTE_DEVIATION'].severity == 'WARN' and rows['ROUTE_DEVIATION'].message_params['distance'] == 1.8
    assert rows['BATTERY_LOW'].severity == 'WARN' and rows['BATTERY_LOW'].message_params['battery'] == 19.4
    failed = rows['RUN_FAILED']
    assert failed.severity == 'ERROR' and failed.data['fail_code'] == 'ROBOT_FALLEN'
    assert failed.at == start + timedelta(seconds=40)
    headers = auth(s['client'], 'one')
    detail = s['client'].get(f'{P}/events/{failed.id}', headers=headers)
    assert detail.status_code == 200
    fall = detail.json()['data']['fall']
    assert fall['floor_name']
    assert fall['position_m'] == pytest.approx([.5, .1])
    assert fall['peak_tilt_deg'] == 180
    assert fall['prior_speed_mps'] == pytest.approx(.01)
    assert fall['notification_recipients'] == []
    root = Path(s['client'].app.state.realtime.settings.files_root)
    for code in ('ROUTE_DEVIATION', 'BATTERY_LOW', 'RUN_FAILED'):
        e = rows[code]
        assert e.data['clip'] is True
        log = e.data['joint_log']
        body = (root / log['path']).read_bytes()
        assert hashlib.sha256(body).hexdigest() == log['sha256']
        replay = json.loads(body)
        # 10 s before to 5 s after the event, clipped to what the episode measured
        assert replay['frames'][0]['t'] == 0 and len(replay['frames']) == log['frames']
        assert datetime.fromisoformat(replay['start_at']) == e.at - timedelta(seconds=min(10, (e.at - start).total_seconds()))


def test_joint_log_endpoint_serves_only_verified_history_logs(scenario):
    s = scenario
    client = s['client']
    result = write(s, episode(alerts=[dict(code='ROUTE_DEVIATION', t=30., distance_m=2.0)]), now() - timedelta(days=1))
    rows = {e.code: e for e in events_of(s, UUID(result['run_id']))}
    rid = s['seeded']['robots']['mine']
    url = lambda e: f'{P}/robots/{rid}/records/events/{e.id}/joint-log'
    owner = auth(client, 'one')
    reply = client.get(url(rows['ROUTE_DEVIATION']), headers=owner)
    assert reply.status_code == 200, reply.text
    replay = C.JointLogReplay.model_validate(reply.json())
    assert replay.event_id == str(rows['ROUTE_DEVIATION'].id) and replay.rate_hz == 10
    assert len(replay.joint_names) == 12 and 140 <= len(replay.frames) <= 151
    assert client.get(url(rows['RUN_STARTED']), headers=owner).status_code == 501
    assert client.get(url(rows['ROUTE_DEVIATION']), headers=auth(client, 'two')).status_code in (403, 404)
    root = Path(client.app.state.realtime.settings.files_root)
    # a stored path outside sim-history/ is never read, even with the right digest
    outside = root / 'outside.json'
    outside.write_bytes((root / rows['ROUTE_DEVIATION'].data['joint_log']['path']).read_bytes())
    owner_db = sessionmaker(create_engine(s['seeded']['urls']['migrate']))  # events are append-only for the app
    with owner_db.begin() as db:
        row = db.get(Event, rows['ROUTE_DEVIATION'].id)
        row.data = {**row.data, 'joint_log': {**row.data['joint_log'], 'path': 'sim-history/../outside.json'}}
    assert client.get(url(rows['ROUTE_DEVIATION']), headers=owner).status_code == 503
    other = root / 'sim-history' / str(uuid4()) / 'other.json'  # another robot's log, right digest
    other.parent.mkdir(parents=True)
    other.write_bytes(outside.read_bytes())
    with owner_db.begin() as db:
        row = db.get(Event, rows['ROUTE_DEVIATION'].id)
        row.data = {**row.data, 'joint_log': {**row.data['joint_log'], 'path': str(other.relative_to(root))}}
    assert client.get(url(rows['ROUTE_DEVIATION']), headers=owner).status_code == 503
    with owner_db.begin() as db:
        db.get(Event, rows['ROUTE_DEVIATION'].id).data = rows['ROUTE_DEVIATION'].data
    owner_db.kw['bind'].dispose()
    assert client.get(url(rows['ROUTE_DEVIATION']), headers=owner).status_code == 200
    stored_log = root / rows['ROUTE_DEVIATION'].data['joint_log']['path']
    changed = json.loads(stored_log.read_bytes())
    changed['frames'] = changed['frames'][:1]  # still a valid replay, but not the bytes the event names
    stored_log.write_text(json.dumps(changed))
    assert client.get(url(rows['ROUTE_DEVIATION']), headers=owner).status_code == 503


def test_mark_now_saves_exact_clip_from_reviewed_sim_history(scenario, tmp_path):
    ffmpeg = shutil.which(os.environ.get('FH_FFMPEG', 'ffmpeg'))
    if ffmpeg is None:
        pytest.skip('FFmpeg executable unavailable')
    s = scenario
    movie = tmp_path / 'source.mp4'
    subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=64x64:rate=10',
                    '-t', '20', '-c:v', 'libx264', str(movie)], check=True, timeout=15)
    digest = hashlib.sha256(movie.read_bytes()).hexdigest()
    movie.rename(tmp_path / f'{digest}.mp4')
    start = now() - timedelta(days=1)
    ep = episode(alerts=[dict(code='ROUTE_DEVIATION', t=30., distance_m=2.0)],
                 videos={'ROUTE_DEVIATION-0': dict(sha256=digest, first=18., length=20.)})
    run = write(s, ep, start, video_cache=tmp_path)
    assert run['status'] == 'WRITTEN'
    source = next(row for row in events_of(s, UUID(run['run_id'])) if row.code == 'ROUTE_DEVIATION')
    rid = s['seeded']['robots']['mine']
    url = f'{P}/robots/{rid}/records'
    client, owner = s['client'], auth(s['client'], 'one')
    response = client.post(f'{url}/mark-now', headers=owner, json={'note': '관측 장면'})
    assert response.status_code == 201
    saved = C.RecordMarkResult.model_validate(response.json())
    assert saved.clip.status == 'READY'
    assert saved.event.category == 'ACCOUNT' and saved.event.at > source.at
    assert saved.event.run_id is None  # can survive rollback of the archive batch
    assert int(saved.event.data['mark_source']['event_id']) == source.id
    assert saved.clip.start_at == source.at - timedelta(seconds=10)
    assert saved.clip.end_at == source.at + timedelta(seconds=5)
    listed = client.get(f'{url}/clips', params={'event_id': saved.event.id}, headers=owner)
    assert listed.json()['items'] == [response.json()['clip']]
    events = client.get(f'{P}/events', params={'category': 'ACCOUNT', 'has_clip': 'true', 'source': 'sim_history'},
                        headers=owner).json()['items']
    assert [item['id'] for item in events] == [saved.event.id]
    replay = C.JointLogReplay.model_validate(client.get(
        f'{url}/events/{saved.event.id}/joint-log', headers=owner).json())
    assert replay.event_id == saved.event.id and replay.start_at == saved.clip.start_at
    assert (replay.frames[0].t, replay.frames[-1].t) == (0, 15)
    assert client.get(saved.clip.url, headers=auth(client, 'two')).status_code == 404
    payload = client.get(saved.clip.url, headers=owner)
    assert payload.status_code == 200 and payload.headers['content-type'] == 'video/mp4'
    output = tmp_path / 'marked.mp4'
    output.write_bytes(payload.content)
    decoded = subprocess.run([ffmpeg, '-v', 'error', '-i', str(output), '-map', '0:v:0',
                              '-f', 'framemd5', '-'], check=True, text=True, capture_output=True, timeout=15)
    assert len([line for line in decoded.stdout.splitlines() if not line.startswith('#')]) == 150

    with s['factory'].begin() as db:
        robot = db.get(Robot, rid)
        robot.archived_at, robot.history_only = now(), True
    assert client.post(f'{url}/mark-now', headers=auth(client, 'two'), json={}).status_code == 404
    archived_result = client.post(f'{url}/mark-now', headers=owner, json={})
    assert archived_result.status_code == 201
    assert archived_result.json()['clip']['status'] == 'READY'
    assert archived_result.json()['clip']['clip_id'] != str(saved.clip.clip_id)


def test_clip_poster_is_written_with_the_video_and_listed(scenario, tmp_path):
    """u8_1 list thumbnail: first frame next to the clip, its URL in the event list, same access as the video."""
    ffmpeg = shutil.which(os.environ.get('FH_FFMPEG', 'ffmpeg'))
    if ffmpeg is None:
        pytest.skip('FFmpeg executable unavailable')
    s = scenario
    movie = tmp_path / 'source.mp4'
    subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=64x64:rate=10',
                    '-t', '20', '-c:v', 'libx264', str(movie)], check=True, timeout=15)
    digest = hashlib.sha256(movie.read_bytes()).hexdigest()
    movie.rename(tmp_path / f'{digest}.mp4')
    ep = episode(alerts=[dict(code='ROUTE_DEVIATION', t=30., distance_m=2.0)],
                 videos={'ROUTE_DEVIATION-0': dict(sha256=digest, first=18., length=20.)})
    run = write(s, ep, now() - timedelta(days=1), video_cache=tmp_path)
    assert run['status'] == 'WRITTEN'
    row = next(r for r in events_of(s, UUID(run['run_id'])) if r.code == 'ROUTE_DEVIATION')
    root = Path(s['client'].app.state.realtime.settings.files_root)
    poster = (root / row.data['joint_log']['path']).with_suffix('.jpg')
    assert poster.read_bytes()[:2] == b'\xff\xd8'
    rid, clip = s['seeded']['robots']['mine'], row.data['joint_log']['video']['id']
    client, owner = s['client'], auth(s['client'], 'one')
    listed = client.get(f'{P}/events', params={'has_clip': 'true', 'source': 'sim_history'}, headers=owner).json()['items']
    item = next(i for i in listed if i['id'] == str(row.id))
    assert item['data']['poster_url'] == f'/api/v1/robots/{rid}/records/clips/{clip}/poster'
    got = client.get(item['data']['poster_url'], headers=owner)
    assert got.status_code == 200 and got.headers['content-type'] == 'image/jpeg' and got.content == poster.read_bytes()
    assert client.get(item['data']['poster_url'], headers=auth(client, 'two')).status_code == 404
    poster.unlink()  # no thumbnail: no URL, and the address answers 404 (the list falls back to the play mark)
    listed = client.get(f'{P}/events', params={'has_clip': 'true', 'source': 'sim_history'}, headers=owner).json()['items']
    assert 'poster_url' not in next(i for i in listed if i['id'] == str(row.id))['data']
    assert client.get(f'/api/v1/robots/{rid}/records/clips/{clip}/poster', headers=owner).status_code == 404
    from apps.server.tools.sim_history_posters import main as backfill
    assert backfill([str(root)]) == 0 and poster.is_file()


def test_guards_real_robot_future_rerun_and_busy(scenario):
    s = scenario
    start = now() - timedelta(days=4)
    plan = plan_of(s)
    with s['factory'].begin() as db:
        db.get(Robot, s['seeded']['robots']['mine']).simulation = False
    with pytest.raises(H.HistoryRefused, match='simulation'):
        H.write_run(s['factory'], s['seeded']['org'], s['seeded']['robots']['mine'], plan, episode(), start,
                    batch='b', files_root=s['client'].app.state.realtime.settings.files_root)
    assert not stored(s)
    with s['factory'].begin() as db:
        db.get(Robot, s['seeded']['robots']['mine']).simulation = True
    with pytest.raises(H.HistoryRefused, match='future'):
        write(s, episode(), now() - timedelta(seconds=30))  # ends 30 s after now
    assert not stored(s)
    first = write(s, episode(), start)
    count = len(stored(s, Event))
    assert write(s, episode(), start) == {**first, 'status': 'EXISTS'}
    assert len(stored(s, Event)) == count and len(stored(s)) == 1
    save(s, event(s))  # a live run is active on this robot
    assert write(s, episode(), start + timedelta(hours=1))['status'] == 'BUSY'
    assert len(stored(s)) == 2


def test_rejected_report_keeps_nothing_so_the_live_robot_is_not_blocked(scenario):
    s = scenario
    plan = plan_of(s)
    plan['waypoints'][1] = {**plan['waypoints'][1], 'mission_name': 'not the fixed plan'}
    result = H.write_run(s['factory'], s['seeded']['org'], s['seeded']['robots']['mine'], plan, episode(),
                         now() - timedelta(days=1), batch='b', files_root=s['client'].app.state.realtime.settings.files_root)
    assert result['status'] == 'REJECTED' and result['code'] == 'RUN_REPORT_PLAN'
    assert not stored(s) and not events_of(s, UUID(result['run_id']))  # one transaction: no partial run
    assert save(s, event(s))['t'] == 'run.recorded'  # the live robot can still start


def test_interrupted_write_keeps_nothing_and_a_rerun_writes_it(scenario, monkeypatch):
    s = scenario
    start = now() - timedelta(days=1)
    real, calls = H.record_in, []

    def dies_on_third(*args, **kw):
        calls.append(1)
        if len(calls) == 3:
            raise RuntimeError('database went away')
        return real(*args, **kw)
    monkeypatch.setattr(H, 'record_in', dies_on_third)
    before = len(stored(s, Event))
    with pytest.raises(RuntimeError):
        write(s, episode(), start)
    assert not stored(s) and len(stored(s, Event)) == before  # no open history run in the one_active_run slot
    monkeypatch.setattr(H, 'record_in', real)
    assert write(s, episode(), start)['status'] == 'WRITTEN'  # not EXISTS: nothing half-written to skip
    with s['factory']() as db:
        assert db.scalar(select(Run.status)) == 'COMPLETED'


def test_history_write_never_blocks_a_concurrent_event_of_the_robot(scenario, monkeypatch):
    from sqlalchemy import text
    s = scenario
    real, inserted = H.record_in, []

    def with_audit_insert(*args, **kw):
        if len(inserted) == 0 and kw.get('history_at') is not None and args[3].get('t') == 'run.update':
            # the realtime auditor's insert, on its own connection, while the history transaction is open
            with s['factory'].begin() as other:
                other.execute(text("SET LOCAL lock_timeout = '500ms'"))
                other.add(Event(org_id=s['seeded']['org'], robot_id=s['seeded']['robots']['mine'], at=now(),
                                code='FAKE_AUDIT', severity='INFO', category='LINK', message='audit', data={}))
            inserted.append(1)
        return real(*args, **kw)
    monkeypatch.setattr(H, 'record_in', with_audit_insert)
    assert write(s, episode(), now() - timedelta(days=1))['status'] == 'WRITTEN'
    assert inserted == [1]


def test_rolled_back_write_removes_only_its_staged_joint_logs(scenario):
    s = scenario
    root = Path(s['client'].app.state.realtime.settings.files_root)
    kept = write(s, episode(alerts=[dict(code='BATTERY_LOW', t=30., soc=19.)]), now() - timedelta(days=2))
    kept_log = next(e for e in events_of(s, UUID(kept['run_id'])) if e.code == 'BATTERY_LOW').data['joint_log']
    plan = plan_of(s)
    plan['waypoints'][1] = {**plan['waypoints'][1], 'mission_name': 'not the fixed plan'}
    failed = H.write_run(s['factory'], s['seeded']['org'], s['seeded']['robots']['mine'], plan,
                         episode(alerts=[dict(code='BATTERY_LOW', t=30., soc=19.)]), now() - timedelta(days=1),
                         batch='test-batch', files_root=str(root))
    assert failed['status'] == 'REJECTED'
    folder = root / H.HISTORY_DIR / str(s['seeded']['robots']['mine'])
    assert not list(folder.glob(failed['run_id'] + '-*'))  # nothing staged by the rolled-back attempt
    assert (root / kept_log['path']).exists()  # the committed run's log stays


def test_failed_finish_leg_keeps_every_recorded_waypoint(scenario):
    s = scenario
    ep = episode(end=dict(status='FAILED', t=60., step=1, done=2, fail_code='NAV_TIMEOUT'))
    result = write(s, ep, now() - timedelta(days=1))
    with s['factory']() as db:
        run = db.get(Run, UUID(result['run_id']))
        steps = list(db.scalars(select(RunStep).where(RunStep.run_id == run.id).order_by(RunStep.idx)))
    assert run.status == 'FAILED' and run.fail_code == 'NAV_TIMEOUT'
    assert run.progress == {'done': 2, 'total': 2} and [x.status for x in steps] == ['DONE', 'DONE']


def test_joint_log_needs_history_provenance_and_a_history_run(scenario):
    s = scenario
    client = s['client']
    result = write(s, episode(alerts=[dict(code='BATTERY_LOW', t=30., soc=19.)]), now() - timedelta(days=1))
    row = next(e for e in events_of(s, UUID(result['run_id'])) if e.code == 'BATTERY_LOW')
    url = f"{P}/robots/{s['seeded']['robots']['mine']}/records/events/{row.id}/joint-log"
    owner = auth(client, 'one')
    assert client.get(url, headers=owner).status_code == 200
    owner_db = sessionmaker(create_engine(s['seeded']['urls']['migrate']))
    try:
        # a valid same-robot file and digest, but no history provenance on the event
        with owner_db.begin() as db:
            db.get(Event, row.id).data = {k: v for k, v in row.data.items() if k != 'sim_history'}
        assert client.get(url, headers=owner).status_code == 501
        # provenance claimed, but the run was not created by the history writer
        with owner_db.begin() as db:
            db.get(Event, row.id).data = row.data
            db.get(Run, row.run_id).device_id = uuid4()
        assert client.get(url, headers=owner).status_code == 501
        with owner_db.begin() as db:
            db.get(Run, row.run_id).device_id = H.HISTORY_DEVICE
        assert client.get(url, headers=owner).status_code == 200
    finally:
        owner_db.kw['bind'].dispose()


def test_legacy_agent_event_cannot_store_history_keys(client, seeded, rt):
    from .test_realtime import agent, drain_audit
    with agent(client, seeded) as ag:
        ag.send_json({'t': 'event', 'code': 'FAKE_WARN', 'severity': 'warn', 'robot_at': None,
                      'data': {'note': 1, 'sim_history': {'source': H.SOURCE},
                               'joint_log': {'path': 'sim-history/x.json', 'sha256': '0' * 64}}})
    drain_audit(client, rt)
    from sqlalchemy.orm import Session
    with Session(client.app.state.engine) as db:
        row = db.scalar(select(Event).where(Event.code == 'FAKE_WARN'))
    assert row is not None and row.data.get('note') == 1
    assert 'sim_history' not in row.data and 'joint_log' not in row.data


def test_agent_cannot_forge_history_provenance_or_logs(scenario):
    s = scenario
    save(s, event(s))
    forged = C.AgentEvent(t='event', code='ROUTE_DEVIATION', severity='WARN', robot_at=None,
        data={'run_id': s['started']['run_id'], 'distance_m': 2.0, 'clip': True,
              'sim_history': {'source': H.SOURCE}, 'joint_log': {'path': 'x', 'sha256': '0' * 64}},
        agent_instance_id=s['instance'], report_seq=2, monotonic_s=2.)
    save(s, forged)
    row = next(e for e in stored(s, Event) if e.code == 'ROUTE_DEVIATION')
    assert 'sim_history' not in row.data and 'joint_log' not in row.data and row.data['clip'] is True


def test_history_at_cannot_be_in_the_future(scenario):
    from apps.server.fh_server.runs import record
    s = scenario
    with pytest.raises(ValueError):
        record(s['factory'], s['seeded']['org'], str(s['seeded']['robots']['mine']), event(s),
               history_at=now() + timedelta(minutes=1))
    assert not stored(s)


def test_events_filter_7_14_30_days(scenario):
    s = scenario
    client = s['client']
    for days in (3, 10, 20):
        write(s, episode(), now() - timedelta(days=days))
    headers = auth(client, 'one')
    def count(days):
        start = (now() - timedelta(days=days)).isoformat()
        reply = client.get(P + '/events', headers=headers, params={'from': start, 'code': None, 'limit': 100})
        assert reply.status_code == 200, reply.text
        return len({e['run_id'] for e in reply.json()['items'] if e['run_id']})
    assert (count(7), count(14), count(30)) == (1, 2, 3)


def test_calendar_repeats_slot_times_on_past_days_only():
    today = datetime(2026, 11, 29, 14, 30, tzinfo=ZoneInfo('Asia/Seoul'))
    sid = uuid4()
    entries = H.calendar([(9, 0, sid, 2), (15, 30, sid, 2)], days=30, now=today)
    assert len(entries) == 60
    assert all(e[0] < today.replace(hour=0, minute=0) for e in entries)
    assert entries[0][0] == datetime(2026, 10, 30, 9, 0, tzinfo=ZoneInfo('Asia/Seoul'))
    assert entries[-1][0] == datetime(2026, 11, 28, 15, 30, tzinfo=ZoneInfo('Asia/Seoul'))
    assert {e[1:] for e in entries} == {(sid, 2)}


def test_return_and_handover_runs_are_written_as_the_executor_reports(scenario):
    """s30 (12/03): a congestion wait is recorded when it ends, an operator return skips the rest and ends
    CANCELED · OPERATOR_RETURN, the continuation skips what the first robot did (HANDOVER), and the server's
    own handover row is written in the same transaction (after)."""
    s = scenario
    start = now() - timedelta(days=3)
    cut = episode(waypoints=[dict(idx=0, t=20., pose=[.1, .1, 0.])], waits=[dict(idx=0, t=20., until=50.)],
                  end=dict(status='CANCELED', t=70., step=1, fail_code='OPERATOR_RETURN', cut='heat', cut_t=55.,
                           first_unfinished=1, done=2))
    seen = []

    def after(db, run_id):
        seen.append(run_id)
        db.add(Event(org_id=s['seeded']['org'], robot_id=s['seeded']['robots']['mine'], run_id=run_id,
                     category='RUN', code='RUN_HANDOVER', message='넘김', data={}))
    first = write(s, cut, start, after=after)
    assert first['status'] == 'WRITTEN', first
    rest = episode(waypoints=[dict(idx=1, t=30., pose=[.5, .1, 0.])], start_from=1,
                   end=dict(status='COMPLETED', t=40., step=2, fail_code=None))
    second = write(s, rest, start + timedelta(minutes=5))
    assert second['status'] == 'WRITTEN', second
    with s['factory']() as db:
        a, b = db.get(Run, UUID(first['run_id'])), db.get(Run, UUID(second['run_id']))
        steps = {run.id: {st.idx: (st.status, (st.results or {}).get('reason'), st.done_at)
                          for st in db.scalars(select(RunStep).where(RunStep.run_id == run.id))} for run in (a, b)}
    assert (a.status, a.fail_code, b.status) == ('CANCELED', 'OPERATOR_RETURN', 'COMPLETED')
    assert steps[a.id][0][:2] == ('DONE', None) and steps[a.id][0][2] == start + timedelta(seconds=50)
    assert steps[a.id][1][:2] == ('SKIPPED', 'OPERATOR_RETURN')
    assert steps[b.id][0][:2] == ('SKIPPED', 'HANDOVER') and steps[b.id][1][:2] == ('DONE', None)
    assert seen == [a.id] and [e.code for e in events_of(s, a.id)].count('RUN_HANDOVER') == 1

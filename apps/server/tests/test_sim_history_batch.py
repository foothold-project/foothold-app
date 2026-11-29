"""Offline backfill command against an isolated, migrated PostgreSQL cluster."""
from hashlib import sha256
from pathlib import Path
from uuid import UUID

import pgserver
import pytest
from sqlalchemy import select

from apps.server.fh_server import sim_history as H
from apps.server.fh_server.models import Event, Run, RunReport, RunStep, ScheduleSlot, now
from apps.server.tools import sim_history as T
from .test_sim_history import auth, episode, maps, rt, scenario  # noqa: F401


def test_dry_run_backup_apply_retry_and_rollback(scenario, tmp_path, monkeypatch):
    from datetime import timedelta
    import subprocess

    seed = scenario['seeded']
    files = scenario['client'].app.state.realtime.settings.files_root
    pg_bin = Path(pgserver.__file__).parent / 'pginstall' / 'bin'
    monkeypatch.setenv('FH_PG_DUMP', str(pg_bin / 'pg_dump'))
    monkeypatch.setenv('FH_DATABASE_URL', seed['urls']['app'])
    monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', seed['urls']['migrate'])
    monkeypatch.setenv('FH_ORG_ID', str(seed['org']))
    monkeypatch.setenv('FH_FILES_ROOT', str(files))
    monkeypatch.setattr(T, 'load_grid', lambda *args: None)
    monkeypatch.setattr(T, 'run_episode', lambda *args: episode(
        alerts=[dict(code='BATTERY_LOW', t=30., soc=19.4)], wall_s=0.1))
    renderer = tmp_path / 'render-fixture'
    renderer.write_text("#!/usr/bin/env python3\nfrom pathlib import Path\nfrom sys import argv\n"
                        "Path(argv[2]).write_bytes(b'fixture video')\n")
    renderer.chmod(0o700)
    monkeypatch.setenv('FH_VIDEO_PYTHON', str(renderer))
    with scenario['factory'].begin() as db:
        start = now() + timedelta(days=1)
        db.add(ScheduleSlot(org_id=seed['org'], robot_id=seed['robots']['mine'],
                            scenario_id=UUID(scenario['started']['scenario_id']), scenario_version=1,
                            start_at=start, end_at=start + timedelta(minutes=10), kind='CONFIRMED', memo='',
                            created_by=seed['users']['one']))

    def snapshot():
        with scenario['factory']() as db:
            return tuple(db.scalars(select(key)).all() for key in
                         (Run.id, Event.id, RunStep.run_id, RunReport.agent_instance_id))

    headers = auth(scenario['client'], 'one')
    initial = snapshot()
    args = ['--batch', 'test-batch', '--out', str(tmp_path), '--episodes', '1', '--video']
    batch = tmp_path / 'test-batch'
    with pytest.raises(SystemExit):
        T.main([*args, '--apply'])
    assert snapshot() == initial
    assert T.main(args) == 0  # dry run is the default
    assert snapshot() == initial
    assert not list(Path(files).glob('sim-history/**/*'))
    monkeypatch.setenv('FH_VIDEO_PYTHON', str(tmp_path / 'offline-encoder-absent'))

    with pytest.raises(SystemExit):  # a changed date range needs its own review
        T.main([*args, '--apply', '--days', '7'])
    monkeypatch.setenv('FH_PG_DUMP', str(tmp_path / 'missing-pg-dump'))
    with pytest.raises(SystemExit):
        T.main([*args, '--apply'])
    assert snapshot() == initial and not list(batch.glob('*.pgdump'))
    monkeypatch.setenv('FH_PG_DUMP', str(pg_bin / 'pg_dump'))
    assert T.main([*args, '--apply']) == 0
    imported = snapshot()
    assert len(imported[0]) == len(initial[0]) + 30
    assert len(list(Path(files).glob('sim-history/**/*.json'))) == 30
    assert len(list(Path(files).glob('sim-history/**/*.mp4'))) == 30
    (backup,) = batch.glob('*.pgdump')
    assert backup.stat().st_mode & 0o777 == 0o600
    check = subprocess.run([str(pg_bin / 'pg_restore'), '--list', str(backup)],
                           check=True, capture_output=True, text=True)
    assert 'TABLE DATA public runs' in check.stdout
    assert T.main([*args, '--apply']) == 0
    assert snapshot() == imported
    with scenario['factory']() as db:
        event = db.scalar(select(Event).where(Event.code == 'BATTERY_LOW', Event.run_id.in_(imported[0])).limit(1))
    past = scenario['client'].get('/api/v1/events?source=sim_history&limit=100', headers=headers)
    assert past.status_code == 200 and past.json()['items']
    assert all(item['run_id'] in {str(r) for r in imported[0]} for item in past.json()['items'])
    assert scenario['client'].get('/api/v1/events?source=sim_history&from=2100-01-01T00:00:00Z',
                                  headers=headers).json()['items'] == []
    log = scenario['client'].get(f'/api/v1/robots/{event.robot_id}/records/events/{event.id}/joint-log',
                                 headers=headers)
    assert log.status_code == 200 and log.json()['frames']
    with pytest.raises(SystemExit):  # append-only app role cannot delete
        T.main([*args, '--rollback'])
    assert snapshot() == imported
    monkeypatch.setenv('FH_DATABASE_URL', seed['urls']['migrate'])
    assert T.main([*args, '--rollback']) == 0
    assert T.main([*args, '--rollback']) == 0
    assert snapshot() == initial
    assert not list(Path(files).glob('sim-history/**/*.json'))
    assert not list(Path(files).glob('sim-history/**/*.mp4'))


def test_simulated_video_is_private_and_addressable_by_event(scenario, tmp_path):
    from datetime import timedelta
    from .test_sim_history import events_of, plan_of

    seed = scenario['seeded']
    client = scenario['client']
    robot = seed['robots']['mine']
    video = b'private video test fixture'
    checksum = sha256(video).hexdigest()
    (tmp_path / f'{checksum}.mp4').write_bytes(video)
    ep = episode(alerts=[dict(code='BATTERY_LOW', t=30., soc=19.4)],
                 videos={'BATTERY_LOW-0': dict(sha256=checksum, first=20., length=15.1)})
    result = H.write_run(scenario['factory'], seed['org'], robot, plan_of(scenario), ep,
                         now() - timedelta(days=1), batch='video-test',
                         files_root=client.app.state.realtime.settings.files_root, video_cache=tmp_path)
    event = next(row for row in events_of(scenario, UUID(result['run_id'])) if row.code == 'BATTERY_LOW')
    headers = auth(client, 'one')
    path = f'/api/v1/robots/{robot}/records/clips'
    listing = client.get(f'{path}?event_id={event.id}', headers=headers)
    assert listing.status_code == 200, listing.text
    (clip,) = listing.json()['items']
    assert clip['status'] == 'READY' and clip['event_id'] == str(event.id)
    filtered = client.get('/api/v1/events', headers=headers,
                          params={'source': 'sim_history', 'simulation': True, 'has_clip': True,
                                  'q': 'battery_low'})
    assert filtered.status_code == 200, filtered.text
    assert [r['id'] for r in filtered.json()['items']] == [str(event.id)]
    without = client.get('/api/v1/events', headers=headers, params={'has_clip': False})
    assert without.status_code == 200, without.text
    assert str(event.id) not in {r['id'] for r in without.json()['items']}
    assert client.get(f"{path}/{clip['clip_id']}", headers=headers).json() == clip
    partial = client.get(clip['url'], headers={**headers, 'Range': 'bytes=0-6'})
    assert partial.status_code == 206 and partial.content == video[:7]
    assert client.get(clip['url'], headers=auth(client, 'two')).status_code in (403, 404)
    media = next(Path(client.app.state.realtime.settings.files_root).glob('sim-history/**/*.mp4'))
    media.write_bytes(video + b'altered')
    assert client.get(clip['url'], headers=headers).status_code == 503

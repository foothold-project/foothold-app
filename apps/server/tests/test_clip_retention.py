"""Unit 6: org clip_retention_days expires sim history event videos (media only; the event stays)."""
import os
from datetime import timedelta
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from apps.server.fh_server import clip_retention as R
from apps.server.fh_server import sim_history as H
from apps.server.fh_server.models import Event, Organization, Run, User, now
from .test_sim_history import auth, episode, events_of, maps, plan_of, rt, scenario  # noqa: F401


@pytest.fixture(autouse=True)
def delete_files(request, monkeypatch):
    """Most tests below cover the kept delete path (DELETE_FILES True); test_hide_* run with the shipped False."""
    monkeypatch.setattr(R, 'DELETE_FILES', not request.node.name.startswith('test_hide_'))


def clip(s, tmp_path, days_ago, batch='keep'):
    """One history run whose BATTERY_LOW event carries a video, `days_ago` days in the past."""
    video = b'retention test video ' + batch.encode()
    digest = sha256(video).hexdigest()
    (tmp_path / f'{digest}.mp4').write_bytes(video)
    ep = episode(alerts=[dict(code='BATTERY_LOW', t=30., soc=19.4)],
                 videos={'BATTERY_LOW-0': dict(sha256=digest, first=20., length=15.1)})
    result = H.write_run(s['factory'], s['seeded']['org'], s['seeded']['robots']['mine'], plan_of(s), ep,
                         now() - timedelta(days=days_ago), batch=batch, video_cache=tmp_path,
                         files_root=s['client'].app.state.realtime.settings.files_root)
    event = next(r for r in events_of(s, UUID(result['run_id'])) if r.code == 'BATTERY_LOW')
    root = Path(s['client'].app.state.realtime.settings.files_root)
    return event, (root / event.data['joint_log']['path']).with_suffix('.mp4')


def retain(s, days, org=None):
    with s['factory']() as db:
        row = db.get(Organization, org or s['seeded']['org'])
        row.settings = {**row.settings, **({} if days is None else {'clip_retention_days': days})}
        if days is None:
            row.settings = {k: v for k, v in row.settings.items() if k != 'clip_retention_days'}
        db.commit()


def sweep(s, org=None, **kw):
    return R.sweep(s['factory'], s['client'].app.state.realtime.settings.files_root,
                   org or s['seeded']['org'], **kw)


def urls(s, event):
    rid = s['seeded']['robots']['mine']
    cid = event.data['joint_log']['video']['id']
    base = f'/api/v1/robots/{rid}/records/clips'
    return base, f'{base}/{cid}', f'{base}/{cid}/media'


def test_old_clip_expires_young_clip_stays_and_the_event_is_kept(scenario, tmp_path):
    s = scenario
    old, old_mp4 = clip(s, tmp_path, 5, 'old')
    young, young_mp4 = clip(s, tmp_path, 1, 'young')
    retain(s, 3)
    assert sweep(s) == 1
    assert not old_mp4.exists() and young_mp4.exists()
    assert old_mp4.with_suffix('.json').exists()  # joint log replay stays with the record
    with s['factory']() as db:
        assert db.get(Event, old.id) is not None  # history row untouched
        (mark,) = db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRED')).all()
        assert mark.data['clip_ids'] == [old.data['joint_log']['video']['id']]
        assert mark.data['event_ids'] == [str(old.id)] and mark.user_id is None
    assert sweep(s) == 0  # idempotent: nothing new, no second marker
    with s['factory']() as db:
        assert len(db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRED')).all()) == 1


def test_expired_clip_answers_410_and_lists_as_expired(scenario, tmp_path):
    s = scenario
    old, _ = clip(s, tmp_path, 5, 'old')
    young, _ = clip(s, tmp_path, 1, 'young')
    retain(s, 3)
    sweep(s)
    headers = auth(s['client'], 'one')
    base, one, media = urls(s, old)
    for url in (one, media):
        response = s['client'].get(url, headers=headers)
        assert response.status_code == 410, response.text
        assert response.json()['error']['code'] == 'CLIP_EXPIRED'
    items = {c['event_id']: c for c in s['client'].get(base, headers=headers).json()['items']}
    assert items[str(old.id)]['status'] == 'FAILED' and items[str(old.id)]['reason'] == 'CLIP_EXPIRED'
    assert items[str(old.id)]['url'] is None
    assert items[str(young.id)]['status'] == 'READY'
    assert s['client'].get(urls(s, young)[2], headers=headers).status_code == 200


def test_missing_setting_deletes_nothing_and_change_applies_next_sweep(scenario, tmp_path):
    s = scenario
    old, mp4 = clip(s, tmp_path, 5, 'old')
    retain(s, None)
    assert sweep(s) == 0 and mp4.exists()
    retain(s, 30)
    assert sweep(s) == 0 and mp4.exists()
    retain(s, 4)
    assert sweep(s) == 1 and not mp4.exists()


def test_retention_is_per_org(scenario, tmp_path):
    s = scenario
    _, mp4 = clip(s, tmp_path, 5, 'old')
    with s['factory']() as db:
        other = db.get(User, s['seeded']['users']['foreign']).org_id
    retain(s, 1, org=other)
    retain(s, 30)
    assert sweep(s, org=other) == 0 and sweep(s) == 0 and mp4.exists()


def test_missing_file_is_not_an_error(scenario, tmp_path):
    s = scenario
    old, mp4 = clip(s, tmp_path, 5, 'old')
    mp4.unlink()
    retain(s, 3)
    assert sweep(s) == 1
    assert s['client'].get(urls(s, old)[1], headers=auth(s['client'], 'one')).status_code == 410


def test_path_outside_the_robot_history_root_is_refused(scenario, tmp_path):
    s = scenario
    old, mp4 = clip(s, tmp_path, 5, 'old')
    young, young_mp4 = clip(s, tmp_path, 4, 'young')
    outside = tmp_path / 'outside.mp4'
    outside.write_bytes(b'not ours')
    mp4.unlink()
    os.symlink(outside, mp4)  # a planted link must not lead the sweep out of the root
    retain(s, 3)
    assert sweep(s) == 1  # the refused clip is skipped, the sweep continues with the next one
    assert outside.read_bytes() == b'not ours' and mp4.is_symlink()
    assert not young_mp4.exists()
    with s['factory']() as db:
        (mark,) = db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRED')).all()
        assert mark.data['clip_ids'] == [young.data['joint_log']['video']['id']]


def test_clip_of_an_open_run_is_kept(scenario, tmp_path):
    s = scenario
    old, mp4 = clip(s, tmp_path, 5, 'old')
    with s['factory']() as db:
        db.get(Run, old.run_id).status = 'RUNNING'
        db.commit()
    retain(s, 3)
    assert sweep(s) == 0 and mp4.exists()


def test_sweep_is_bounded_per_call(scenario, tmp_path):
    s = scenario
    files = [clip(s, tmp_path, 9 - k, f'b{k}')[1] for k in range(3)]
    retain(s, 3)
    assert sweep(s, limit=2) == 2
    assert [f.exists() for f in files] == [False, False, True]
    assert sweep(s, limit=2) == 1 and not files[2].exists()


def test_agent_event_named_clip_expired_does_not_expire_a_clip(scenario, tmp_path):
    s = scenario
    old, _ = clip(s, tmp_path, 1, 'young')
    from apps.server.fh_server.event_messages import render
    with s['factory']() as db:
        db.add(render(db, Event(org_id=s['seeded']['org'], robot_id=s['seeded']['robots']['mine'],
                                category='RUN', code='CLIP_EXPIRED',
                                data={'clip_ids': [old.data['joint_log']['video']['id']]}), agent=True))
        db.commit()
    assert s['client'].get(urls(s, old)[1], headers=auth(s['client'], 'one')).status_code == 200


def test_robot_history_folder_linked_outside_the_root_is_refused(scenario, tmp_path):
    s = scenario
    _, mp4 = clip(s, tmp_path, 5, 'old')
    elsewhere = tmp_path / 'elsewhere'
    mp4.parent.rename(elsewhere)
    os.symlink(elsewhere, mp4.parent)  # the file itself is no link; its folder resolves out of the root
    retain(s, 3)
    assert sweep(s) == 0
    assert (elsewhere / mp4.name).exists()


def test_refused_clips_are_recorded_once_and_never_block_newer_ones(scenario, tmp_path):
    s = scenario
    refused = []
    for k in range(3):  # more refused clips than one sweep's batch
        event, mp4 = clip(s, tmp_path, 9 - k, f'r{k}')
        mp4.unlink()
        os.symlink(tmp_path / f'outside-{k}.mp4', mp4)
        refused.append(event.data['joint_log']['video']['id'])
    good, good_mp4 = clip(s, tmp_path, 4, 'good')
    retain(s, 3)
    assert sweep(s, limit=2) == 0
    assert sweep(s, limit=2) == 1 and not good_mp4.exists()
    assert sweep(s, limit=2) == 0
    with s['factory']() as db:
        marks = db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRE_REFUSED')).all()
        assert sorted(i for m in marks for i in m.data['clip_ids']) == sorted(refused)
        assert all(m.user_id is None for m in marks)
        (done,) = db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRED')).all()
        assert done.data['clip_ids'] == [good.data['joint_log']['video']['id']]
    rid = s['seeded']['robots']['mine']
    # a refused clip is not called expired: its link still fails like any unreadable file
    response = s['client'].get(f'/api/v1/robots/{rid}/records/clips/{refused[0]}', headers=auth(s['client'], 'one'))
    assert response.status_code == 200 and response.json()['status'] == 'READY'


def test_events_has_clip_filter_leaves_out_expired_clips(scenario, tmp_path):
    s = scenario
    old, _ = clip(s, tmp_path, 5, 'old')
    young, _ = clip(s, tmp_path, 1, 'young')
    retain(s, 3)
    sweep(s)
    headers = auth(s['client'], 'one')
    def ids(flag):
        response = s['client'].get('/api/v1/events', headers=headers, params={'has_clip': flag, 'limit': 100})
        assert response.status_code == 200, response.text
        return {r['id'] for r in response.json()['items']}
    assert str(young.id) in ids(True) and str(old.id) not in ids(True)
    assert str(old.id) in ids(False) and str(young.id) not in ids(False)


def planted(s, like, days_ago, joint_log):
    """A record pointing its video somewhere else, under a real finished history run (G6 · stuck clips)."""
    from apps.server.fh_server.event_messages import render
    joint_log = {**joint_log, 'video': {**like.data['joint_log']['video'], 'id': str(uuid4())}}
    with s['factory']() as db:
        row = render(db, Event(org_id=like.org_id, robot_id=like.robot_id, run_id=like.run_id, category='RUN',
                               code='RECORD_MARKED', at=now() - timedelta(days=days_ago),
                               data={'joint_log': joint_log}))
        db.add(row)
        db.commit()
        return row.id


def test_without_a_stored_setting_the_default_30_days_applies(scenario, tmp_path):
    """12/03 운영 점검 M04b: an org that never saved clip_retention_days still expires after 30 days."""
    s = scenario
    old, _ = clip(s, tmp_path, 40, 'old')
    _, young_mp4 = clip(s, tmp_path, 20, 'young')
    retain(s, None)
    assert sweep(s) == 1 and young_mp4.exists()
    with s['factory']() as db:
        (mark,) = db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRED')).all()
        assert mark.data['clip_ids'] == [old.data['joint_log']['video']['id']] and mark.data['retention_days'] == 30


def test_paths_inside_files_root_but_outside_this_robot_folder_are_refused(scenario, tmp_path):
    s = scenario
    like, _ = clip(s, tmp_path, 1, 'young')
    root = Path(s['client'].app.state.realtime.settings.files_root)
    other_robot = f"{H.HISTORY_DIR}/{s['seeded']['robots']['theirs']}/victim.json"
    elsewhere = 'maps/victim.json'
    for relative in (other_robot, elsewhere):
        (root / relative).parent.mkdir(parents=True, exist_ok=True)
        (root / relative).with_suffix('.mp4').write_bytes(b'not this robot clip')
        planted(s, like, 5, {'path': relative})
    retain(s, 3)
    assert sweep(s) == 0
    assert (root / other_robot).with_suffix('.mp4').exists() and (root / elsewhere).with_suffix('.mp4').exists()


def test_link_to_another_clip_in_the_same_robot_folder_is_refused(scenario, tmp_path):
    s = scenario
    _, old_mp4 = clip(s, tmp_path, 5, 'old')
    _, keep_mp4 = clip(s, tmp_path, 1, 'young')
    old_mp4.unlink()
    os.symlink(keep_mp4, old_mp4)
    retain(s, 3)
    assert sweep(s) == 0
    assert keep_mp4.exists() and old_mp4.is_symlink()


def test_clips_that_keep_failing_do_not_block_newer_ones(scenario, tmp_path):
    s = scenario
    like, _ = clip(s, tmp_path, 1, 'young')
    root = Path(s['client'].app.state.realtime.settings.files_root)
    folder = f"{H.HISTORY_DIR}/{s['seeded']['robots']['mine']}"
    for k in range(2):  # unlink raises OSError: the "file" is a folder
        (root / folder / f'stuck-{k}.mp4').mkdir(parents=True)
        planted(s, like, 9 - k, {'path': f'{folder}/stuck-{k}.json'})
    planted(s, like, 7, {})  # no joint_log.path at all
    good, good_mp4 = clip(s, tmp_path, 4, 'good')
    retain(s, 3)
    assert sweep(s, limit=2) == 0
    assert sweep(s, limit=2) == 1 and not good_mp4.exists()
    assert sweep(s, limit=2) == 0
    with s['factory']() as db:
        marks = db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRE_REFUSED')).all()
        assert sum(len(m.data['clip_ids']) for m in marks) == 3
    assert (root / folder / 'stuck-0.mp4').is_dir()


def test_hide_expiry_hides_the_clip_but_keeps_the_file(scenario, tmp_path):
    """B5 12/02: an expired clip answers 410 and leaves the lists, the .mp4 stays on disk."""
    s = scenario
    assert R.DELETE_FILES is False
    old, old_mp4 = clip(s, tmp_path, 5, 'old')
    young, young_mp4 = clip(s, tmp_path, 1, 'young')
    retain(s, 3)
    headers = auth(s['client'], 'admin')
    before = s['client'].get('/api/v1/org/clip-storage', headers=headers).json()
    assert before['clips'] == 2 and before['due'] == 1 and before['retention_days'] == 3
    assert before['bytes'] == old_mp4.stat().st_size + young_mp4.stat().st_size
    assert sweep(s) == 1
    assert old_mp4.exists() and young_mp4.exists()
    base, one, media = urls(s, old)
    assert s['client'].get(media, headers=headers).status_code == 410
    after = s['client'].get('/api/v1/org/clip-storage', headers=headers).json()
    assert after['clips'] == 1 and after['due'] == 0 and after['bytes'] == young_mp4.stat().st_size
    assert after['next_sweep_at'] is not None and after['free_bytes'] > 0


def test_hide_clip_storage_without_a_saved_period_uses_the_default(scenario, tmp_path):
    s = scenario
    _, old_mp4 = clip(s, tmp_path, 400, 'old')
    clip(s, tmp_path, 1, 'young')
    retain(s, None)
    headers = auth(s['client'], 'one')
    got = s['client'].get('/api/v1/org/clip-storage', headers=headers).json()
    assert got['retention_days'] == 30 and got['due'] == 1 and got['clips'] == 2
    assert sweep(s) == 1 and old_mp4.exists()  # hidden only, the file stays
    after = s['client'].get('/api/v1/org/clip-storage', headers=headers).json()
    assert after['due'] == 0 and after['clips'] == 1


def test_kept_live_clip_expires_like_a_history_clip(scenario, tmp_path):
    """단위 5 (12/03): a live incident clip (incident-records) follows the same clip_retention_days."""
    from apps.server.fh_server.models import Robot
    from apps.server.fh_server.record_files import retain_video, retained_dir
    s = scenario
    root = Path(s['client'].app.state.realtime.settings.files_root)
    rid = s['seeded']['robots']['mine']
    kept = {}
    with s['factory']() as db:
        robot = db.get(Robot, rid)
        for name, days in (('old', 5), ('young', 1)):
            at = now() - timedelta(days=days)
            row = Event(org_id=robot.org_id, robot_id=rid, at=at, category='SAFETY', code='STOP',
                        severity='WARN', message='시험')
            db.add(row)
            db.flush()
            video = tmp_path / f'{name}.mp4'
            video.write_bytes(b'\x00\x00\x00\x18ftypisom' + bytes(8))
            retain_video(root, robot, row, video, 'simulation_camera' if robot.simulation else 'go2_front',
                         at - timedelta(seconds=10), at + timedelta(seconds=5))
            (retained_dir(root, row) / 'poster.jpg').write_bytes(b'jpg')
            kept[name] = row
        db.commit()
    retain(s, 3)
    assert sweep(s) == 1
    old, young = kept['old'], kept['young']
    assert not (retained_dir(root, old) / 'clip.mp4').exists() and not (retained_dir(root, old) / 'poster.jpg').exists()
    assert (retained_dir(root, young) / 'clip.mp4').exists()
    assert sweep(s) == 0
    with s['factory']() as db:
        (mark,) = db.scalars(select(Event).where(Event.code == 'CLIP_EXPIRED')).all()
        assert mark.data['clip_ids'] == [str(UUID(int=old.id))]


def test_hide_kept_live_clip_answers_410_and_drops_from_has_clip(scenario, tmp_path):
    from apps.server.fh_server.models import Robot
    from apps.server.fh_server.record_files import retain_video
    s = scenario
    root = Path(s['client'].app.state.realtime.settings.files_root)
    rid = s['seeded']['robots']['mine']
    with s['factory']() as db:
        robot = db.get(Robot, rid)
        at = now() - timedelta(days=5)
        row = Event(org_id=robot.org_id, robot_id=rid, at=at, category='SAFETY', code='STOP', severity='WARN', message='시험')
        db.add(row)
        db.flush()
        video = tmp_path / 'old.mp4'
        video.write_bytes(b'\x00\x00\x00\x18ftypisom' + bytes(8))
        retain_video(root, robot, row, video, 'simulation_camera' if robot.simulation else 'go2_front',
                     at - timedelta(seconds=10), at + timedelta(seconds=5))
        event_id = row.id
        db.commit()
    headers = auth(s['client'], 'one')
    assert [e['id'] for e in s['client'].get('/api/v1/events', params={'has_clip': 'true'}, headers=headers).json()['items']] == [str(event_id)]
    retain(s, 3)
    assert sweep(s) == 1
    cid = UUID(int=event_id)
    base = f'/api/v1/robots/{rid}/records/clips'
    for url in (f'{base}/{cid}', f'{base}/{cid}/media'):
        assert s['client'].get(url, headers=headers).status_code == 410
    item, = s['client'].get(base, params={'event_id': str(event_id)}, headers=headers).json()['items']
    assert (item['status'], item['reason'], item['url']) == ('FAILED', 'CLIP_EXPIRED', None)
    assert s['client'].get('/api/v1/events', params={'has_clip': 'true'}, headers=headers).json()['items'] == []


def test_hide_clip_storage_counts_kept_live_clips(scenario, tmp_path):
    """S59 · H24 (12/05): 설정 > 기록과 클립 이 기록 탭에서 재생되는 보관 클립 (incident-records) 도 센다."""
    from apps.server.fh_server.models import Robot
    from apps.server.fh_server.record_files import retain_video
    s = scenario
    root = Path(s['client'].app.state.realtime.settings.files_root)
    rid = s['seeded']['robots']['mine']
    with s['factory']() as db:
        robot = db.get(Robot, rid)
        for days in (5, 1):
            at = now() - timedelta(days=days)
            row = Event(org_id=robot.org_id, robot_id=rid, at=at, category='SAFETY', code='STOP', severity='WARN',
                        message='시험')
            db.add(row)
            db.flush()
            video = tmp_path / f'{days}.mp4'
            video.write_bytes(b'\x00\x00\x00\x18ftypisom' + bytes(8 * days))
            retain_video(root, robot, row, video, 'simulation_camera' if robot.simulation else 'go2_front',
                         at - timedelta(seconds=10), at + timedelta(seconds=5))
        db.commit()
    _, history_mp4 = clip(s, tmp_path, 2, 'hist')
    retain(s, 3)
    headers = auth(s['client'], 'admin')
    got = s['client'].get('/api/v1/org/clip-storage', headers=headers).json()
    assert got['clips'] == 3 and got['due'] == 1
    assert got['bytes'] == 12 + 8 * 5 + 12 + 8 * 1 + history_mp4.stat().st_size
    assert sweep(s) == 1  # hidden only: the old kept clip leaves the count, its file stays
    after = s['client'].get('/api/v1/org/clip-storage', headers=headers).json()
    assert after['clips'] == 2 and after['due'] == 0 and after['bytes'] == 12 + 8 + history_mp4.stat().st_size

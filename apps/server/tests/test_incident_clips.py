import io
from datetime import datetime, timedelta, timezone
from zipfile import ZipFile

import pytest
from types import SimpleNamespace
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, Robot
from .test_maps import P, auth, maps


def test_camera_waits_for_a_frame_after_recovery():
    from apps.server.fh_server.incident_capture import CameraBuffer
    at = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
    camera = CameraBuffer()
    fall = SimpleNamespace(at=at)
    camera.frame(at - timedelta(seconds=1), b'before', (1, 1))
    camera.begin(fall)
    assert camera.frame(at, b'fall', (1, 1)) is None
    assert camera.frame(at + timedelta(seconds=8), b'down', (1, 1)) is None
    camera.recovered(at + timedelta(seconds=9))
    assert camera.frame(at + timedelta(seconds=8.5), b'still down', (1, 1)) is None
    recording = camera.frame(at + timedelta(seconds=9.2), b'upright', (1, 1))
    assert recording.event is fall
    assert recording.recovered_at == at + timedelta(seconds=9)
    assert recording.frames[-1][1] == b'upright'


def test_fast_rgb_source_keeps_the_ten_second_before_window():
    from apps.server.fh_server.incident_capture import CameraBuffer
    camera = CameraBuffer()
    at = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
    for index in range(240):
        camera.frame(at + timedelta(seconds=(index - 240) / 20), b'frame', (1, 1))
    camera.begin(SimpleNamespace(at=at))
    assert camera.capture.frames[0][0] == at - timedelta(seconds=10)
    assert len(camera.capture.frames) == 50


@pytest.mark.parametrize('simulation, source', [(False, 'go2_front'), (True, 'simulation_camera')])
def test_retained_fall_is_served_through_measured_recovery(maps, seeded, tmp_path, simulation, source):
    http, _, root = maps
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    at = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
    with Session(engine) as db:
        robot = db.get(Robot, rid)
        robot.simulation = simulation
        fall = Event(org_id=robot.org_id, robot_id=rid, at=at, category='SAFETY',
                     code='ROBOT_FALL', severity='ERROR', message='시험 넘어짐')
        db.add(fall)
        db.flush()
        event_id = str(fall.id)
        video = tmp_path / 'source.mp4'
        data = b'\x00\x00\x00\x18ftypisom' + bytes(range(32))
        video.write_bytes(data)
        from apps.server.fh_server.record_files import retain_video
        recovered = at + timedelta(seconds=12)
        with pytest.raises(ValueError):
            retain_video(root, robot, fall, video, source, at - timedelta(seconds=10),
                         recovered - timedelta(seconds=1), recovered)
        retain_video(root, robot, fall, video, source, at - timedelta(seconds=10), recovered, recovered)
        db.commit()
    engine.dispose()
    headers = auth(http, 'one')
    base = f'{P}/robots/{rid}/records/clips'
    response = http.get(base, params={'event_id': event_id}, headers=headers)
    assert response.status_code == 200
    clip, = response.json()['items']
    assert (clip['source'], clip['end_at'], clip['recovered_at']) == (source, '2026-12-01T12:00:12Z', '2026-12-01T12:00:12Z')
    assert http.get(clip['url'], headers=headers).content == data
    assert http.get(clip['url'], headers={**headers, 'Range': 'bytes=0-7'}).content == data[:8]
    assert http.get(clip['url'], headers=auth(http, 'two')).status_code == 404
    detail = http.get(f'{P}/events/{event_id}', headers=headers)
    assert detail.json()['data']['retained_clip'] is True
    exported = http.get(f'{P}/events/export.zip', headers=headers)
    assert exported.headers['x-clip-count'] == '1'
    with ZipFile(io.BytesIO(exported.content)) as archive:
        assert archive.read(f'clips/{event_id}/clip.mp4') == data


def test_retained_joint_log_is_bound_to_event_and_bundled(maps, seeded, tmp_path):
    from apps.contracts import models as C
    from apps.server.fh_server.record_files import retain_joints, retain_video

    http, _, root = maps
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    at = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
    with Session(engine) as db:
        robot = db.get(Robot, rid)
        event = Event(org_id=robot.org_id, robot_id=rid, at=at, category='SAFETY',
                      code='STOP', severity='WARN', message='시험 정지')
        db.add(event)
        db.flush()
        event_id = str(event.id)
        video = tmp_path / 'source.mp4'
        video.write_bytes(b'\x00\x00\x00\x18ftypisom' + bytes(range(32)))
        retain_video(root, robot, event, video, 'go2_front', at - timedelta(seconds=2), at + timedelta(seconds=2))
        frame = C.JointLogFrame(t=0, q=[0] * 12, base={'xyz': [0, 0, 0.3], 'wxyz': [1, 0, 0, 0]}, gait=None)
        replay = C.JointLogReplay(event_id=event_id, robot_id=rid, start_at=at - timedelta(seconds=1), rate_hz=1,
                joint_names=[f'{leg}_{part}_joint' for leg in ('FR', 'FL', 'RR', 'RL') for part in ('hip', 'thigh', 'calf')],
                frames=[frame, frame.model_copy(update={'t': 1}), frame.model_copy(update={'t': 2})])
        with pytest.raises(ValueError):
            retain_joints(root, event, replay.model_copy(update={'robot_id': seeded['robots']['theirs']}))
        retain_joints(root, event, replay)
        db.commit()
    engine.dispose()
    headers = auth(http, 'one')
    url = f'{P}/robots/{rid}/records/events/{event_id}/joint-log'
    assert http.get(url, headers=headers).json() == replay.model_dump(mode='json')
    assert http.get(url, headers=auth(http, 'two')).status_code == 404
    response = http.get(f'{P}/events/export.zip', headers=headers)
    with ZipFile(io.BytesIO(response.content)) as archive:
        assert C.JointLogReplay.model_validate_json(archive.read(f'clips/{event_id}/joints.json')) == replay

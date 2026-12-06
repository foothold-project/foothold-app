import os
import io
from datetime import datetime, timedelta, timezone
from zipfile import ZipFile

import pytest
from types import SimpleNamespace
from uuid import uuid4
from pathlib import Path
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, Robot
from .test_maps import P, auth, maps


def test_fast_rgb_source_is_thinned_and_keeps_the_ten_second_before_window():
    from apps.server.fh_server.incident_capture import CameraBuffer
    camera = CameraBuffer()
    at = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
    for index in range(240):
        camera.frame(at + timedelta(seconds=(index - 240) / 20), b'frame', (1, 1))
    before = camera.between(at - timedelta(seconds=10), at)
    assert before[0][0] == at - timedelta(seconds=10)
    assert len(before) == 50


def test_joint_window_is_resampled_on_one_clock():
    from apps.server.fh_server.incident_capture import uniform
    at = datetime(2026, 12, 1, 12, tzinfo=timezone.utc)
    samples = [(at + timedelta(seconds=s), [s] * 12, [0, 0, .3], [1, 0, 0, 0], None) for s in (0, .13, .31, .52)]
    ticks = uniform(samples, at - timedelta(seconds=.2), at + timedelta(seconds=.5))
    assert [round((t[0] - at).total_seconds(), 1) for t in ticks] == [0, .1, .2, .3, .4, .5]
    assert [t[1][0] for t in ticks] == [0, 0, .13, .13, .31, .31]


def test_scene_facts_take_the_state_at_the_event():
    from apps.server.fh_server import incident_capture as I
    at = datetime(2026, 12, 3, tzinfo=timezone.utc)
    # no speed reported: mean speed from the map pose over the 3 s before (0.5 m/s)
    places = [(at + timedelta(seconds=k / 10), 1 + k / 20, 2., 'f', 'sport', None) for k in range(-40, 5)]
    facts = I.scene_facts(places, at)
    assert facts['gait'] == 'sport' and facts['position_m'] == [1., 2.] and facts['floor_id'] == 'f'
    assert facts['prior_speed_mps'] == .5
    assert I.scene_facts(places, at + timedelta(seconds=30)) is None
    assert I.scene_facts([], at) is None


def test_clip_rule_matches_the_contract():
    """안전 사건 (category SAFETY) 안에서는 계약 규칙 그대로 (12/07 할 일 4 뒤 · 안전 밖은 test_only_safety_incidents_get_a_clip)."""
    from apps.server.fh_server.incident_capture import wanted
    row = lambda severity, data: {'code': 'JOINT_TEMP_SPIKE', 'category': 'SAFETY', 'severity': severity, 'data': data}
    assert wanted(row('ERROR', {})) and wanted(row('ERROR', {'clip': False}))
    assert wanted(row('WARN', {})) and not wanted(row('WARN', {'clip': False}))
    assert not wanted(row('INFO', {})) and not wanted(row('INFO', {'clip': True}))


@pytest.mark.parametrize('simulation, source', [(False, 'joint_replay'), (True, 'simulation_camera')])
def test_live_event_commit_keeps_video_joints_and_poster(maps, seeded, monkeypatch, simulation, source):
    """A committed live WARN event (any writer) gets clip.mp4 + joints.json from the robot's own states."""
    import asyncio
    from sqlalchemy.orm import sessionmaker
    from apps.server.fh_server import incident_capture as I

    http, _, root = maps
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine, expire_on_commit=False)
    with factory() as db:
        db.get(Robot, rid).simulation = simulation
        db.commit()
    monkeypatch.setattr(I, 'POST', timedelta(seconds=.3))
    rendered = []

    def render(render_cfg, ffmpeg, world, frames, directory):
        rendered.append(frames)
        video = Path(directory) / 'render.mp4'
        video.write_bytes(b'\x00\x00\x00\x18ftypisom' + bytes(32))
        return video
    monkeypatch.setattr(I, 'render_joints', render)

    def state(q, at):
        info = SimpleNamespace(joints=SimpleNamespace(names=list(reversed(I.JOINT_NAMES)), positions=[q] * 12),
                               quaternion=SimpleNamespace(wxyz=[1, 0, 0, 0]), position=None, fallen=False,
                               temperature=SimpleNamespace(joints=[40 + j for j in range(11)] + [None]))
        return SimpleNamespace(robot_info=info, pose=SimpleNamespace(x=1., y=2.), gait=SimpleNamespace(gait='start'),
                               speed=.4, posture=None), at

    async def scenario():
        recorder = I.IncidentRecorder(str(root), seeded['org'], '/nonexistent/ffmpeg', factory, ('python', 'sim'))
        try:
            recorder.attach()
            at = I.now()
            for k in range(-110, 3):
                recorder.state(str(rid), *state(k / 100, at + timedelta(seconds=k / 10)))
            ids = {}
            with factory() as db:
                org = db.get(Robot, rid).org_id
                for name, severity, when in (('warn', 'WARN', at), ('info', 'INFO', at),
                                             ('old', 'WARN', at - timedelta(hours=2)), ('server', 'WARN', at)):
                    code = 'SERVER_RETRY' if name == 'server' else 'TEST_' + name.upper()  # 팀장 12/05 17:20 영상 없음
                    row = Event(org_id=org, robot_id=rid, at=when, category='SAFETY', code=code,
                                severity=severity, message='시험')
                    db.add(row)
                    db.flush()
                    ids[name] = row.id
                db.commit()
            for _ in range(40):
                await asyncio.sleep(.1)
                if not recorder.pending and not recorder.tasks:
                    break
            return ids
        finally:
            recorder.close()
    ids = asyncio.run(scenario())
    engine.dispose()
    assert len(rendered) == 1 and rendered[0][0][2] == [1., 2., I.SIM_BASE_Z]
    headers = auth(http, 'one')
    base = f'{P}/robots/{rid}/records'
    clip, = http.get(f'{base}/clips', params={'event_id': str(ids['warn'])}, headers=headers).json()['items']
    assert (clip['status'], clip['source']) == ('READY', source)
    assert http.get(clip['url'], headers=headers).content.startswith(b'\x00\x00\x00\x18ftyp')
    joints = http.get(f'{base}/events/{ids["warn"]}/joint-log', headers=headers).json()
    assert joints['rate_hz'] == 10 and joints['joint_names'] == I.JOINT_NAMES
    assert joints['frames'][0]['t'] == 0 and abs(joints['frames'][1]['t'] - .1) < 1e-6
    assert joints['frames'][0]['temps'] == [40 + j for j in range(11)] + [None]   # 그때 관절 온도 (조정 12/03 17:22)
    detail = http.get(f'{P}/events/{ids["warn"]}', headers=headers).json()
    assert detail['data']['retained_video']['source'] == source
    assert detail['data']['scene'] == dict(gait='start', position_m=[1., 2.], floor_id=None, floor_name=None,
                                           prior_speed_mps=.4, measured=True, notified_users=0)
    for name in ('info', 'old', 'server'):
        assert http.get(f'{P}/events/{ids[name]}', headers=headers).json()['data'].get('retained_clip') is None


def test_kept_clips_of_server_and_schedule_events_are_hidden_not_deleted(tmp_path):
    """팀장 12/05 17:20: 이미 쌓인 서버 · 일정 사건 영상은 지우지 않고 읽는 길 (영상 · 관절 · 그림) 에서 숨긴다."""
    from uuid import uuid4
    from apps.server.fh_server.record_files import motionless, retained_assets, retained_dir, retained_still
    org, rid = uuid4(), uuid4()
    for ident, code in ((1, 'SERVER_CLOSED'), (2, 'JOINT_TEMP_SPIKE'), (3, 'SCHEDULE_RUN_FAILED'), (4, 'SHIFT_SUBSTITUTE_NONE')):
        event = SimpleNamespace(org_id=org, robot_id=rid, id=ident, code=code)
        directory = retained_dir(str(tmp_path), event)
        directory.mkdir(parents=True)
        for name in ('manifest.json', 'clip.mp4', 'joints.json', 'poster.jpg'):
            (directory / name).write_bytes(b'x')
        kept = retained_assets(str(tmp_path), event)
        assert (kept == {}) == motionless(code) and (directory / 'clip.mp4').exists()
        assert retained_still(str(tmp_path), event) is None
    assert sorted(code for code in ('SERVER_CLOSED', 'SCHEDULE_RUN_DUPLICATE', 'SHIFT_SUBSTITUTE_NONE',
                                    'ROBOT_FALL_OBSERVED', 'BATTERY_LOW', 'SIM_JOINT_HOT') if motionless(code)) == [
        'SCHEDULE_RUN_DUPLICATE', 'SERVER_CLOSED', 'SHIFT_SUBSTITUTE_NONE']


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


def test_mark_now_on_a_connected_robot_waits_for_its_live_clip(maps, seeded, monkeypatch):
    http, _, _ = maps
    rid = seeded['robots']['mine']
    monkeypatch.setattr(http.app.state.realtime, 'incidents', SimpleNamespace(live=lambda robot: str(robot) == str(rid)))
    response = http.post(f'{P}/robots/{rid}/records/mark-now', json={'severity': 'WARN', 'note': '지금'},
                         headers=auth(http, 'one'))
    assert response.status_code == 201, response.text
    clip = response.json()['clip']
    assert (clip['status'], clip['reason'], clip['url']) == ('PENDING', None, None)


def test_robot_mode_change_keeps_facts_and_one_picture_without_clip(maps, seeded, monkeypatch):
    """MODE_CHANGED (INFO, never a clip): scene.json + a still picture, served as data.scene · poster_url /still."""
    import asyncio
    from sqlalchemy.orm import sessionmaker
    from apps.server.fh_server import incident_capture as I
    from apps.server.fh_server.record_files import retained_dir

    http, _, root = maps
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine, expire_on_commit=False)

    def state(at, gait):
        info = SimpleNamespace(joints=SimpleNamespace(names=I.JOINT_NAMES, positions=[.1] * 12),
                               quaternion=SimpleNamespace(wxyz=[1, 0, 0, 0]), position=None, fallen=False)
        return SimpleNamespace(robot_info=info, pose=SimpleNamespace(x=3., y=4.), gait=SimpleNamespace(gait=gait),
                               speed=.2, posture=None), at

    async def scenario():
        recorder = I.IncidentRecorder(str(root), seeded['org'], '/nonexistent/ffmpeg', factory, None)
        try:
            recorder.attach()
            at = I.now()
            for k in range(-30, 3):
                recorder.state(str(rid), *state(at + timedelta(seconds=k / 10), 'start' if k < 0 else 'classic'))
            with factory() as db:
                row = Event(org_id=db.get(Robot, rid).org_id, robot_id=rid, at=at, category='RUN', code='MODE_CHANGED',
                            severity='INFO', message='시험', data={'from': 'start', 'to': 'classic', 'clip': False})
                db.add(row)
                db.commit()
                ident = row.id
            for _ in range(30):
                await asyncio.sleep(.1)
                if (retained_dir(str(root), SimpleNamespace(org_id=row.org_id, robot_id=rid, id=ident)) / 'scene.json').exists():
                    break
            return ident, row.org_id
        finally:
            recorder.close()
    ident, org = asyncio.run(scenario())
    engine.dispose()
    headers = auth(http, 'one')
    detail = http.get(f'{P}/events/{ident}', headers=headers).json()['data']
    assert detail['scene']['gait'] == 'classic' and detail['scene']['position_m'] == [3., 4.]
    assert detail['scene']['prior_speed_mps'] == .2 and 'retained_video' not in detail and 'poster_url' not in detail
    still = f'{P}/robots/{rid}/records/events/{ident}/still'
    assert http.get(still, headers=headers).status_code == 404
    (retained_dir(str(root), SimpleNamespace(org_id=org, robot_id=rid, id=ident)) / 'poster.jpg').write_bytes(b'\xff\xd8\xff')
    assert http.get(f'{P}/events/{ident}', headers=headers).json()['data']['poster_url'].endswith(f'/events/{ident}/still')
    got = http.get(still, headers=headers)
    assert got.status_code == 200 and got.headers['content-type'] == 'image/jpeg'


def test_robot_side_gait_change_is_recorded_once_and_user_change_is_not():
    from apps.server.fh_server.realtime import Realtime
    sent = []
    host = SimpleNamespace(audit=None, queue_audit=sent.append)
    peer = SimpleNamespace(state={}, pending_gait_records={})
    msg = lambda g: SimpleNamespace(gait=SimpleNamespace(gait=g))
    for g in ('start', 'start', 'classic', 'classic'):
        Realtime.record_robot_gait(host, 'r', peer, msg(g))
    assert [e.body['data'] for e in sent] == [{'action': 'classic', 'from': 'start', 'to': 'classic', 'source': 'robot', 'clip': False}]
    peer.pending_gait_records = {'q': {'target': 'sport'}}
    Realtime.record_robot_gait(host, 'r', peer, msg('sport'))
    assert len(sent) == 1


def test_sim_world_id_with_underscore_maps_to_its_world_folder():
    from apps.server.fh_server import incident_capture as I
    robot = lambda w, sim=True: SimpleNamespace(sim_world_id=w, simulation=sim)
    assert I.world_of(robot('factory_site')) == 'factory-site'
    assert I.world_of(robot('terrain_course/f1')) == 'terrain-course'
    assert I.world_of(robot('factory_site', sim=False)) is None and I.world_of(robot('../x')) is None


def test_incident_clip_is_drawn_from_the_robot_front_camera():
    """승인 화면 u8_2_fall (조정 12/03 17:12): 기록 상세 왼쪽은 로봇 시점. 카메라 없는 사건 클립은 Go2 머리에 붙은 앞 카메라로 그린다."""
    import importlib.util
    spec = importlib.util.spec_from_file_location('incident_video', Path(__file__).resolve().parents[1] / 'tools' / 'incident_video.py')
    video = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(video)
    found = video.with_front_camera({'go2.xml': b'<mujoco><worldbody><body name="base" pos="0 0 .445" childclass="go2"><geom/></body></worldbody></mujoco>',
                                     'world.xml': video.PLAIN_WORLD})
    assert found['go2.xml'] == (b'<mujoco><worldbody><body name="base" pos="0 0 .445" childclass="go2">' + video.FRONT + video.LAMP
                                + b'<geom/></body></worldbody></mujoco>')


def test_robot_view_dresses_bare_site_worlds_and_keeps_textured_ones():
    """조정 12/03 18:00 ⑦: 재질 없는 현장 세계(ui1-patrol-* 상자)는 바닥 · 벽 재질을 입히고, 제 재질이 있는 세계는 그대로."""
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
    import incident_video as V
    bare = (b'<mujoco><compiler angle="radian"/><worldbody><geom type="plane" group="1" size="0 0 .1" rgba=".45 .49 .51 1"/>'
            b'<geom type="box" group="1" pos="1 2 .5" size="1 1 .5" rgba=".45 .5 .55 1"/></worldbody></mujoco>')
    dressed = V.dress_world(bare)
    assert b'material="fh_floor_m"' in dressed and b'material="fh_wall_m"' in dressed and b'rgba=' not in dressed
    assert dressed.index(b'<asset>') < dressed.index(b'<worldbody>')
    assert V.dress_world(V.PLAIN_WORLD) == V.PLAIN_WORLD
    found = V.with_front_camera({'go2.xml': b'<mujoco><worldbody><body name="base" pos="0 0 .4"></body></worldbody></mujoco>', 'world.xml': bare})
    assert b'name="fh_front"' in found['go2.xml'] and b'name="fh_lamp"' in found['go2.xml'] and found['world.xml'] == dressed


def test_map_physics_file_is_handed_to_mujoco_once():
    """12/07 01:40: 무너진 집 (height.png 를 height.png · assets/height.png 둘로 받음) 은 MuJoCo 3.3 이 같은 파일 이름이라
    거절해 그 지도 사건 클립이 하나도 안 생겼다. meshdir 가 assets 이므로 assets/ 쪽 하나만 넘긴다."""
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
    import incident_video as V
    found = V.assets(Path('.'), Path('.'), 'collapsed-house-v2',
                     original=lambda *_: {'go2.xml': b'g', 'world.xml': b'w', 'assets/base.obj': b'm',
                                          'height.png': b'h', 'assets/height.png': b'h'})
    assert found == {'go2.xml': b'g', 'world.xml': b'w', 'assets/base.obj': b'm', 'assets/height.png': b'h'}


@pytest.mark.parametrize('last_s, want_after', [(8., 5.1), (3., 3.1)])
def test_early_recovery_keeps_five_seconds_after_the_fall(monkeypatch, tmp_path, last_s, want_after):
    """12/05 사건 65516: 회복 보고가 +0.6 초에 와서 영상이 사건 뒤 0.8 초에서 끊겼다. 끝은 사건 + 5 초 아래로 줄지 않고,
    그 사이 관절 기록이 모자라면 마지막 프레임을 늘이지 않고 있는 프레임까지만 담는다."""
    from apps.server.fh_server import incident_capture as I
    at = datetime(2026, 12, 4, 12, 51, 19, tzinfo=timezone.utc)
    robot = SimpleNamespace(id='r', org_id='o', simulation=True)

    class DB:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def get(self, model, key): return robot
    monkeypatch.setattr(I, 'world_of', lambda r: 'w')
    rendered, kept = [], []

    def render(cfg, ffmpeg, world, frames, directory):
        rendered.append(frames)
        video = Path(directory) / 'render.mp4'
        video.write_bytes(b'v')
        return video
    monkeypatch.setattr(I, 'render_joints', render)
    monkeypatch.setattr(I, 'retain_video', lambda root, rb, ev, video, source, first, stop, recovered:
                        kept.append((first, stop, recovered)))
    monkeypatch.setattr(I, 'retain_joints', lambda *a: None)
    monkeypatch.setattr(I, 'retained_dir', lambda root, ev: tmp_path)
    monkeypatch.setattr(I, 'poster', lambda *a: None)
    monkeypatch.setattr(I, 'keep_scene', lambda *a: None)
    ev = SimpleNamespace(id=65516, robot_id=uuid4(), org_id='o', at=at, code='ROBOT_FALL_OBSERVED')
    item = I.Pending(ev, at + I.MAX_DURATION, recovered_at=at + timedelta(seconds=.6))
    joints = [(at + timedelta(seconds=k / 10), [0.] * 12, [0, 0, .3], [1, 0, 0, 0], None, None)
              for k in range(-110, int(last_s * 10) + 1)]
    assert I.write_clip(lambda: DB(), str(tmp_path), 'ffmpeg', ('py', 'sim'), item, None, joints) == 'simulation_camera'
    first, stop, recovered = kept[0]
    assert (at - first).total_seconds() == pytest.approx(10.)
    assert (stop - at).total_seconds() == pytest.approx(want_after)
    assert recovered == at + timedelta(seconds=.6)
    assert rendered[0][-1][0] <= at + timedelta(seconds=last_s)   # 마지막 프레임을 늘이지 않음


@pytest.mark.parametrize('last_s, live, waits', [(3., True, True), (3., False, False), (6., True, False)])
def test_recorder_waits_for_five_seconds_of_joints_before_encoding(monkeypatch, tmp_path, last_s, live, waits):
    """팀장 H10: 앞으로의 사건은 사건 뒤 최소 5 초 자료를 남긴다. 인코딩 때 로봇 상태가 아직 들어오는데 사건 + 5 초까지
    오지 않았으면 미룬다. 상태가 끊긴 로봇은 기다리지 않고 있는 데까지 (자료를 지어내지 않음)."""
    import asyncio
    from apps.server.fh_server import incident_capture as I
    at = datetime(2026, 12, 5, 20, 0, 0, tzinfo=timezone.utc)
    rid = uuid4()
    last = at + timedelta(seconds=last_s)
    clock = last + timedelta(seconds=.5 if live else 4)
    monkeypatch.setattr(I, 'now', lambda: clock)
    saved = []

    async def run():
        recorder = I.IncidentRecorder(str(tmp_path), 'o', 'ffmpeg', None)
        try:
            recorder.save = lambda item, camera, joints: asyncio.sleep(0, saved.append(joints))
            recorder.joints[str(rid)] = [(last - timedelta(seconds=k / 10), [0.] * 12, [0, 0, .3], [1, 0, 0, 0], None, None)
                                         for k in range(50, -1, -1)]
            ev = SimpleNamespace(id=1, robot_id=rid, org_id='o', at=at, code='ROBOT_FALL_OBSERVED')
            item = I.Pending(ev, at + I.MAX_DURATION, recovered_at=at + timedelta(seconds=.6))
            recorder.pending[1] = item
            recorder.due(1)
            await asyncio.sleep(0)
            return item
        finally:
            recorder.close()
    item = asyncio.run(run())
    assert (saved == []) is waits
    if waits:
        assert item.handle is not None


@pytest.mark.parametrize('camera_last_s, want', [(4.18, 'joint_replay'), (4.8, 'go2_front')])
def test_front_camera_short_of_five_seconds_falls_back_to_joints(monkeypatch, tmp_path, camera_last_s, want):
    """Codex 12/05 21:42 막음 A (Go2 X 63145 재현): 관절은 +5 초까지, 앞 카메라는 +4.18 초까지면 앞 카메라 꼬리 +4.38 초를
    싣지 않고 +5 초에 닿는 관절 그림을 싣는다. 앞 카메라가 +5 초에 닿으면 그대로 앞 카메라."""
    from apps.server.fh_server import incident_capture as I
    at = datetime(2026, 12, 5, 21, 0, 0, tzinfo=timezone.utc)
    robot = SimpleNamespace(id='r', org_id='o', simulation=False)

    class DB:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def get(self, model, key): return robot
    monkeypatch.setattr(I, 'world_of', lambda r: None)
    kept = []

    def fake_video(directory, name):
        video = Path(directory) / name
        video.write_bytes(b'v')
        return video
    monkeypatch.setattr(I, 'render_joints', lambda cfg, ffmpeg, world, frames, directory: fake_video(directory, 'render.mp4'))
    monkeypatch.setattr(I, 'encode_camera', lambda ffmpeg, shots, directory:
                        (fake_video(directory, 'camera.mp4'), shots[-1][0] + I.FRAME_INTERVAL))
    monkeypatch.setattr(I, 'retain_video', lambda root, rb, ev, video, source, first, stop, recovered: kept.append((source, stop)))
    monkeypatch.setattr(I, 'retain_joints', lambda *a: None)
    monkeypatch.setattr(I, 'retained_dir', lambda root, ev: tmp_path)
    monkeypatch.setattr(I, 'poster', lambda *a: None)
    monkeypatch.setattr(I, 'keep_scene', lambda *a: None)
    ev = SimpleNamespace(id=63145, robot_id=uuid4(), org_id='o', at=at, code='ROBOT_COLLISION')
    item = I.Pending(ev, at + I.POST)
    joints = [(at + timedelta(seconds=k / 10), [0.] * 12, [0, 0, .3], [1, 0, 0, 0], None, None) for k in range(-110, 51)]
    camera = I.CameraBuffer()
    stamps = [-10 + k * .2 for k in range(int((camera_last_s + 10) / .2) + 1)]
    for s in stamps[:-1] + [camera_last_s]:
        camera.frame(at + timedelta(seconds=s), b'j', (640, 480))
    assert I.write_clip(lambda: DB(), str(tmp_path), 'ffmpeg', ('py', 'sim'), item, camera, joints) == want
    source, stop = kept[0]
    assert (stop - at).total_seconds() >= 5.0


@pytest.mark.parametrize('camera_age_s, waits', [(.5, True), (4., False)])
def test_recorder_waits_for_the_front_camera_to_reach_five_seconds(monkeypatch, tmp_path, camera_age_s, waits):
    """막음 A: 관절은 +5 초까지 왔어도 앞 카메라가 아직 들어오는 중에 +5 초에 못 미치면 인코딩을 미룬다 (LATE_WAIT 한도).
    카메라가 끊겼으면 기다리지 않는다 (write_clip 이 관절 그림으로 간다)."""
    import asyncio
    from apps.server.fh_server import incident_capture as I
    at = datetime(2026, 12, 5, 21, 0, 0, tzinfo=timezone.utc)
    rid = uuid4()
    camera_last = at + timedelta(seconds=4.18)
    clock = camera_last + timedelta(seconds=camera_age_s)
    monkeypatch.setattr(I, 'now', lambda: clock)
    saved = []

    async def run():
        recorder = I.IncidentRecorder(str(tmp_path), 'o', 'ffmpeg', None)
        try:
            recorder.save = lambda item, camera, joints: asyncio.sleep(0, saved.append(camera))
            recorder.joints[str(rid)] = [(at + timedelta(seconds=k / 10), [0.] * 12, [0, 0, .3], [1, 0, 0, 0], None, None)
                                         for k in range(-50, 61)]
            camera = recorder.cameras[str(rid)] = I.CameraBuffer()
            camera.frame(at, b'j', (640, 480))
            camera.frame(camera_last, b'j', (640, 480))
            ev = SimpleNamespace(id=2, robot_id=rid, org_id='o', at=at, code='ROBOT_COLLISION')
            item = I.Pending(ev, at + I.POST)
            recorder.pending[2] = item
            recorder.due(2)
            await asyncio.sleep(0)
            return item
        finally:
            recorder.close()
    item = asyncio.run(run())
    assert (saved == []) is waits
    if waits:
        assert item.handle is not None


def test_camera_missing_names_why_a_real_clip_is_drawn_from_joints():
    """REMAINING 4 (EDU 12 건 모두 관절 영상): 앞 카메라를 못 쓴 까닭을 이름으로 (no_frames · late_start · short · gap)."""
    from apps.server.fh_server import incident_capture as I
    at = datetime(2026, 12, 6, 6, 0, 0, tzinfo=timezone.utc)
    end = at + I.POST
    full = [(at + timedelta(seconds=-10 + k * .2), b'j') for k in range(76)]
    assert I.camera_missing(full, at, end) is None
    assert I.camera_missing([], at, end) == 'no_frames'
    assert I.camera_missing(full[60:], at, end) == 'late_start'
    assert I.camera_missing(full[:60], at, end) == 'short'
    assert I.camera_missing(full[:20] + full[30:], at, end) == 'gap'



def _jpeg(w, h, color):
    import io
    from PIL import Image
    out = io.BytesIO()
    Image.new('RGB', (w, h), color).save(out, 'JPEG')
    return out.getvalue()


SWITCHES = {   # Codex 19:17 1: 사건 (0 초) 앞뒤 출처 전환 · 초 → (원천, 가로, 세로)
    'd435i_only': lambda s: ('d435i_rgb', 480, 270),
    'd435i_to_go2_at_event': lambda s: ('d435i_rgb', 480, 270) if s < 0 else ('go2_front', 640, 360),
    'go2_blip_before_event': lambda s: ('go2_front', 640, 360) if -.6 <= s < 0 else ('d435i_rgb', 480, 270),
    'go2_to_d435i_1280': lambda s: ('go2_front', 640, 360) if s < -3 else ('d435i_rgb', 1280, 720),
}


def _fill(switch):
    import base64
    from apps.server.fh_server import incident_capture as I
    at = datetime(2026, 12, 6, 19, 0, 0, tzinfo=timezone.utc)
    rec = I.IncidentRecorder.__new__(I.IncidentRecorder)
    rec.cameras = {}
    jpegs = {}
    for k in range(76):   # -10 .. +5 초 · 5 fps
        s = round(-10 + k * .2, 1)
        source, w, h = SWITCHES[switch](s)
        jpeg = jpegs.setdefault((w, h), base64.b64encode(_jpeg(w, h, 'red' if source == 'go2_front' else 'blue')).decode())
        rec.video('r', SimpleNamespace(t='media.video', source=source, captured_at=at + timedelta(seconds=s), jpeg=jpeg, width=w, height=h))
    rec.video('r', SimpleNamespace(t='media.video', source='d435i_depth', captured_at=at + timedelta(seconds=5.1),
                                   jpeg=jpegs[next(iter(jpegs))], width=480, height=270))   # 다른 원천은 버린다
    return I, at, rec.cameras['r']


@pytest.mark.parametrize('switch', list(SWITCHES))
def test_source_switch_keeps_the_whole_front_camera_window(switch):
    """D435i ↔ go2_front 전환이 사건 앞뒤에 있어도 버퍼는 -10 ~ +5 초 76 장 그대로, camera_missing 은 None.
    옛 판: 사건 때 전환이면 앞 50 장만 (short), 사건 전 왕복이면 뒤 26 장만 (사건 전 10 초 없음)."""
    I, at, camera = _fill(switch)
    shots = camera.between(at - I.PRE - timedelta(seconds=1), at + I.POST)
    assert len(shots) == 76 and shots[0][0] == at - I.PRE and shots[-1][0] == at + I.POST
    assert I.camera_missing(shots, at, at + I.POST) is None


def _ffmpeg():
    import shutil
    from pathlib import Path
    found = shutil.which('ffmpeg') or os.environ.get('FH_TEST_FFMPEG')
    return found if found and Path(found).exists() else None


@pytest.mark.skipif(_ffmpeg() is None, reason='ffmpeg 없음 (FH_TEST_FFMPEG 로 지정)')
@pytest.mark.parametrize('switch', ['d435i_to_go2_at_event', 'go2_to_d435i_1280'])
def test_mixed_size_frames_encode_one_640x360_clip(tmp_path, switch):
    """실제 ffmpeg: 크기가 섞인 장이 한 MP4 (640x360 · 15 초 남짓) 로 들어간다."""
    import subprocess
    I, at, camera = _fill(switch)
    shots = camera.between(at - I.PRE - timedelta(seconds=1), at + I.POST)
    video, stop = I.encode_camera(_ffmpeg(), shots, tmp_path)
    probe = subprocess.run([_ffmpeg(), '-hide_banner', '-i', str(video)], capture_output=True, text=True).stderr
    assert '640x360' in probe and 'Duration: 00:00:15' in probe, probe


@pytest.mark.parametrize('height, want', [(None, .3), (.31, .31), (.07, .07), (-.06, .06)])
def test_sim_joint_window_keeps_the_measured_body_height(height, want):
    """팀장 12/07 00:45: 시뮬 사건 기록의 몸 z 가 늘 0.3 이라 넘어진 몸이 떠 있었다. 시뮬 에이전트가 보낸 sim_body_height_m 를
    쓰고 (없으면 0.3), 바닥 아래로는 두지 않는다. 실기 position (오돔) 은 그대로."""
    import asyncio
    from apps.server.fh_server import incident_capture as I
    rid = str(uuid4())
    info = SimpleNamespace(joints=SimpleNamespace(names=list(I.JOINT_NAMES), positions=[0.] * 12),
                           quaternion=SimpleNamespace(wxyz=[1, 0, 0, 0]), position=None, fallen=True,
                           temperature=None, sim_body_height_m=height)
    msg = SimpleNamespace(robot_info=info, pose=SimpleNamespace(x=1., y=2.), gait=None, speed=0., posture=None)

    async def run():
        recorder = I.IncidentRecorder('/nonexistent', 'o', 'ffmpeg', None)
        recorder.state(rid, msg)
        return recorder.joints[rid][-1][2]
    assert asyncio.run(run()) == [1., 2., want]


def test_go2_robot_info_sim_body_height_is_display_only():
    from apps.contracts import models as C
    base = dict(source='GO2_DDS', attitude=dict(roll=0., pitch=0.), error_code=None, fallen=False, fallen_source='imu_tilt_estimate')
    assert C.Go2RobotInfo.model_validate({**base, 'sim_body_height_m': .12}).sim_body_height_m == .12
    for bad in (float('nan'), 9., 'x', True):
        assert C.Go2RobotInfo.model_validate({**base, 'sim_body_height_m': bad}).sim_body_height_m is None
    assert 'sim_body_height_m' not in C.Go2RobotInfo.model_validate(base).model_dump()


def test_heat_guard_lie_down_is_one_warn_safety_row_until_cooled():
    """12/07: 서 있던 몸이 가장 뜨거운 관절 80 °C 이상에서 엎드림 (LYING) 에 닿으면 JOINT_HEAT_GUARD_DOWN (WARN) 한 줄. 50 °C 아래로
    식기 전에는 다시 남기지 않고, 새 연결의 첫 상태 (전 자세 모름) 에서는 남기지 않는다. 앉기 · 자세 바꾸는 중 · 79 °C 엎드림은
    남기지 않는다 (Codex 02:30 막음 2: 79 °C STANDING → TRANSITIONING → SITTING → STANDING 이 남았다)."""
    """12/07 조정 02:00: 서 있던 몸이 가장 뜨거운 관절 79 °C 이상에서 엎드리면 JOINT_HEAT_GUARD_DOWN (WARN) 한 줄. 50 °C 아래로
    식기 전에는 다시 남기지 않고, 새 연결의 첫 상태 (전 자세 모름) 에서는 남기지 않는다."""
    from apps.server.fh_server.event_messages import CATEGORIES, render_ko
    from apps.server.fh_server.realtime import Realtime
    sent = []
    host = SimpleNamespace(audit=None, queue_audit=lambda e: sent.append(e) or True)
    peer = SimpleNamespace(state={}, simulation=True)  # 시뮬 몸 (보호 80 °C). 실기 79 °C 는 아래 시험
    state = lambda posture, hot: {'posture': {'state': posture, 'mode': None},
                                  'robot_info': {'temperature': {'joints': [40.0] * 11 + [hot]}}}
    steps = (('LYING', 82.), ('STANDING', 79.), ('TRANSITIONING', 79.), ('SITTING', 79.), ('STANDING', 79.),  # Codex 재현: 없음
             ('TRANSITIONING', 79.5), ('LYING', 79.8),                                                   # 79 °C 엎드림: 없음
             ('STANDING', 80.2), ('TRANSITIONING', 80.4), ('SITTING', 81.), ('STANDING', 80.6),            # 80 °C 넘어도 앉기: 없음
             ('TRANSITIONING', 80.6), ('LYING', 80.8), ('LYING', 81.),                                    # 보호 엎드림: 한 줄
             ('LYING', 60.), ('STANDING', 49.), ('STANDING', 80.), ('LYING', 80.5))                       # 식은 뒤 다시: 한 줄
    for posture, hot in steps:
        Realtime.watch_heat_guard(host, 'r', peer, state(posture, hot))
    assert [(e.body['code'], e.body['severity'], e.body['data']) for e in sent] == [
        ('JOINT_HEAT_GUARD_DOWN', 'WARN', {'temperature_c': 80.8}), ('JOINT_HEAT_GUARD_DOWN', 'WARN', {'temperature_c': 80.5})]
    assert CATEGORIES['JOINT_HEAT_GUARD_DOWN'] == 'SAFETY'
    assert '관절 과열 보호로 엎드렸습니다' in render_ko('JOINT_HEAT_GUARD_DOWN', {'time': '02:00', 'robot': 'K-20', 'temperature': 80.8,
                                                                         'temperature_text': '80.8'})


@pytest.mark.parametrize('simulation, steps, want', [
    # 실기 Go2 X: 79 °C 에서 실제로 엎드리면 남는다 (11/30 실기 관측 · Codex 4 차), 앉기 · 자세 바꾸는 중은 아니다
    (False, (('STANDING', 79.), ('LYING', 79.)), [79.0]),
    (False, (('STANDING', 79.), ('TRANSITIONING', 79.), ('LYING', 79.2)), [79.2]),
    (False, (('STANDING', 79.), ('TRANSITIONING', 79.), ('SITTING', 79.), ('STANDING', 79.)), []),
    (False, (('STANDING', 78.9), ('LYING', 78.9)), []),
    # 시뮬 몸: 80 °C 에서 스스로 엎드린다. 79 °C 앉기 · 엎드리기 · 자세 바꾸는 중은 보호 동작이 아니다
    (True, (('STANDING', 79.), ('TRANSITIONING', 79.), ('SITTING', 79.), ('STANDING', 79.)), []),
    (True, (('STANDING', 79.), ('LYING', 79.5)), []),
    (True, (('STANDING', 80.), ('TRANSITIONING', 80.), ('LYING', 80.)), [80.0]),
])
def test_heat_guard_uses_each_body_own_guard_and_real_lying(simulation, steps, want):
    from apps.server.fh_server.realtime import Realtime
    sent = []
    host = SimpleNamespace(audit=None, queue_audit=lambda e: sent.append(e) or True)
    peer = SimpleNamespace(state={}, simulation=simulation)
    for posture, hot in steps:
        Realtime.watch_heat_guard(host, 'r', peer, {'posture': {'state': posture, 'mode': None},
                                                    'robot_info': {'temperature': {'joints': [40.0] * 11 + [hot]}}})
    assert [e.body['data']['temperature_c'] for e in sent] == want
    peer = SimpleNamespace(state={})
    state = lambda posture, hot: {'posture': {'state': posture, 'mode': None},
                                  'robot_info': {'temperature': {'joints': [40.0] * 11 + [hot]}}}
    for posture, hot in (('LYING', 82.), ('STANDING', 70.), ('STANDING', 80.2), ('TRANSITIONING', 80.4), ('LYING', 80.5),
                         ('LYING', 60.), ('STANDING', 49.), ('STANDING', 79.), ('LYING', 79.5)):
        Realtime.watch_heat_guard(host, 'r', peer, state(posture, hot))
    assert [(e.body['code'], e.body['severity'], e.body['data']) for e in sent] == [
        ('JOINT_HEAT_GUARD_DOWN', 'WARN', {'temperature_c': 80.4}), ('JOINT_HEAT_GUARD_DOWN', 'WARN', {'temperature_c': 79.5})]
    assert CATEGORIES['JOINT_HEAT_GUARD_DOWN'] == 'SAFETY'
    assert '관절 과열 보호로 엎드렸습니다' in render_ko('JOINT_HEAT_GUARD_DOWN', {'time': '02:00', 'robot': 'K-20', 'temperature': 80.4,
                                                                         'temperature_text': '80.4'})


@pytest.mark.parametrize('row, clip', [
    (dict(code='RUN_CONFIRMATION_UNANSWERED', severity='WARN', category='RUN', data={}), False),
    (dict(code='RUN_FAILED', severity='ERROR', category='RUN', data={}), False),
    (dict(code='LINK_LOST', severity='WARN', category='LINK', data={}), False),
    (dict(code='JOINT_TEMP_SPIKE', severity='WARN', category='SAFETY', data={}), True),
    (dict(code='JOINT_HEAT_GUARD_DOWN', severity='WARN', category='SAFETY', data={}), True),
    (dict(code='SIM_EVENT_INJECTED', severity='WARN', category='RUN', data={'kind': 'PUSH'}), True),
    (dict(code='RECORD_MARKED', severity='WARN', category='RUN', data={'clip': True}), True),
    (dict(code='ROBOT_FALL_OBSERVED', severity='ERROR', category='SAFETY', data={'clip': True}), True),
    (dict(code='DEMO_TEMP_WARNING', severity='WARN', category='RUN', data={}), True),
    (dict(code='STOP_PRESSED', severity='INFO', category='SAFETY', data={}), False),
])
def test_only_safety_incidents_get_a_clip(row, clip):
    """팀장 12/07 02:03 (조정 할 일 4): 영상 · 관절 클립은 안전 사건에만. 임무 · 연결 · 일정 시스템 줄은 글로만."""
    from apps.server.fh_server import incident_capture as I
    assert I.wanted(row) is clip

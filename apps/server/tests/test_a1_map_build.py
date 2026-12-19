"""A1 지도 만들기: 현장 «층 추가» 한 번 호출, 후처리 DONE → 층의 승인 지도 판 (2D · 3D) 자동 게시.

GLIM 은 가짜 dump (test_slam_post.write_dump) 로 대신한다. 실제 GLIM · 실기 bag 으로
끝까지 도는 기록은 FH_A1_REAL_BAG 을 준 test_a1_real_bag 에 있다.
"""
import hashlib
import os
import time
from pathlib import Path

import pytest

from apps.server.fh_server import slam_post_job as J
from .test_maps import P, auth, maps  # noqa: F401
from .test_mapping import setup, action  # noqa: F401
from .test_slam_mapping import agent_mapper, start  # noqa: F401
from .test_slam_post import dump_files


def test_site_floor_add_makes_one_building_and_rejects_a_repeated_level(maps):
    http, admin, _ = maps
    site = http.post(P + '/sites', headers=admin, json={'name': '인공지능사관학교'})
    assert site.status_code == 201, site.text
    sid = site.json()['id']
    one = http.post(P + f'/sites/{sid}/floors', headers=admin, json={'name': '1층', 'level': 1})
    two = http.post(P + f'/sites/{sid}/floors', headers=admin, json={'name': '2층', 'level': 2})
    assert one.status_code == 201 and two.status_code == 201, (one.text, two.text)
    again = http.post(P + f'/sites/{sid}/floors', headers=admin, json={'name': '1층 다시', 'level': 1})
    assert again.status_code == 409 and again.json()['error']['code'] == 'FLOOR_LEVEL_EXISTS'
    tree = next(s for s in http.get(P + '/sites', headers=admin).json()['items'] if s['id'] == sid)
    assert len(tree['buildings']) == 1 and tree['buildings'][0]['name'] == '인공지능사관학교'
    assert [f['name'] for f in tree['buildings'][0]['floors']] == ['1층', '2층']
    assert one.json()['building_id'] == two.json()['building_id'] == tree['buildings'][0]['id']
    assert http.post(P + '/sites/00000000-0000-0000-0000-000000000000/floors', headers=admin,
                     json={'name': '1층', 'level': 1}).status_code == 404


def _upload_dump(http, rid, session, files):
    agent = {'authorization': 'Bearer mapping-token'}
    base = P + f'/agent/robots/{rid}/slam/{session}/raw'
    manifest = []
    for name, data in files.items():
        r = http.put(base, params={'name': name, 'offset': 0}, headers=agent, content=data)
        assert r.status_code == 200, r.text
        manifest.append(dict(name=name, size=len(data), sha256=hashlib.sha256(data).hexdigest()))
    done = http.post(base + '/complete', headers=agent, json={'files': manifest})
    assert done.status_code == 202, done.text
    return done.json()


def test_done_post_job_becomes_the_floors_approved_2d_3d_map_once(setup, tmp_path):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    http.app.state.slam_post_spawn = lambda root: W.run_all(root) or True   # worker runs inside the request
    session = start(s)['session_id']
    assert action(s, 'save', session).status_code == 202
    queued = _upload_dump(http, rid, session, dump_files(tmp_path, np))
    assert queued['map_version_id'] is None

    status = P + f'/robots/{rid}/slam/{session}/post'
    job = http.get(status, headers=headers).json()
    assert job['state'] == 'DONE', job
    version_id = job['map_version_id']
    assert version_id, job

    admin = auth(http)
    versions = http.get(P + f'/floors/{floor}/map-versions', headers=admin).json()['items']
    mine = [v for v in versions if v['id'] == version_id]
    assert len(mine) == 1 and mine[0]['status'] == 'APPROVED' and mine[0]['source'] == 'SLAM'
    assert mine[0]['model_sha256'] and mine[0]['origin_kind'] == 'FIELD_SCAN' and mine[0]['point_count'] > 0
    tree = http.get(P + '/sites', headers=admin).json()['items']
    floors = [f for site in tree for b in site['buildings'] for f in b['floors']]
    assert next(f for f in floors if f['id'] == floor)['approved_version_id'] == version_id
    image = http.get(P + f'/map-versions/{version_id}/image', headers=admin)
    assert image.status_code == 200 and image.content[:8] == b'\x89PNG\r\n\x1a\n'
    post_png = http.get(status + '/files/topview.png', headers=headers).content
    assert image.content == post_png
    model = http.get(P + f'/map-versions/{version_id}/model', headers=admin)
    assert model.status_code == 200 and model.content[:4] == b'glTF'
    assert mine[0]['splat_sha256'] is None   # dump input: no camera, no 3DGS
    assert mine[0].get('splat_frames') is None
    assert http.get(P + f'/map-versions/{version_id}/splat', headers=admin).json()['error']['code'] == 'SPLAT_NOT_FOUND'

    # Polling again, and the background watcher, never add a second version.
    assert http.get(status, headers=headers).json()['map_version_id'] == version_id
    http.app.state.slam_post_publish_all()
    again = http.get(P + f'/floors/{floor}/map-versions', headers=admin).json()['items']
    assert len(again) == len(versions)


def test_done_3dgs_is_published_with_the_map_version(setup, tmp_path):
    """A18: the SPLAT stage's web file rides on the same approved version (GET .../splat, splat_sha256)."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    web = bytes(range(32)) * 3   # three Gaussians
    def worker(root):
        # The worker runs jobs in child processes; stand in for a camera bag's SPLAT stage on the finished job.
        W.run_all(root)
        for folder in (Path(root) / 'slam-post').iterdir():
            job = J.read(folder) if folder.is_dir() else None
            if job and job['state'] == 'DONE':
                (folder / 'out' / 'splat.splat').write_bytes(web)
                job['stages']['SPLAT'], job['splat'] = 'DONE', dict(status='DONE', gaussians=3, psnr_test=21.5, frames=240)
                J.write_json(folder / 'job.json', job)
        return True
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    http.app.state.slam_post_spawn = worker
    session = start(s)['session_id']
    assert action(s, 'save', session).status_code == 202
    _upload_dump(http, rid, session, dump_files(tmp_path, np))
    job = http.get(P + f'/robots/{rid}/slam/{session}/post', headers=headers).json()
    assert job['state'] == 'DONE' and job['stages']['SPLAT'] == 'DONE', job
    admin = auth(http)
    version = http.get(P + f"/map-versions/{job['map_version_id']}", headers=admin).json()
    assert version['splat_sha256'] == hashlib.sha256(web).hexdigest()
    assert version['splat_frames'] == 240   # camera colour frames behind the 3DGS (map open · 카메라)
    got = http.get(P + f"/map-versions/{job['map_version_id']}/splat", headers=admin)
    assert got.status_code == 200 and got.content == web and got.headers['etag'] == f'"{version["splat_sha256"]}"'
    assert http.get(P + f"/map-versions/{job['map_version_id']}/splat").status_code == 401


def test_watcher_publishes_without_anyone_polling(setup, tmp_path):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    http.app.state.slam_post_spawn = lambda root: W.run_all(root) or True
    session = start(s)['session_id']
    assert action(s, 'save', session).status_code == 202
    _upload_dump(http, rid, session, dump_files(tmp_path, np))
    http.app.state.slam_post_publish_all()   # what the lifespan watcher calls every 5 s
    admin = auth(http)
    approved = next(f for site in http.get(P + '/sites', headers=admin).json()['items']
                    for b in site['buildings'] for f in b['floors'] if f['id'] == floor)['approved_version_id']
    assert approved is not None
    job = http.get(P + f'/robots/{rid}/slam/{session}/post', headers=headers).json()
    assert job['map_version_id'] == approved


@pytest.mark.skipif(not os.environ.get('FH_A1_REAL_BAG'), reason='FH_A1_REAL_BAG (실기 bag 폴더) 와 FH_SLAM_GLIM_CMD 가 있어야 돈다')
def test_a1_real_bag(setup, tmp_path):
    """실기 Go2 X bag → raw 올림 → 실제 GLIM → 2D · 3D → 층의 승인 지도 판 → 지도 탭 API.

    FH_A1_REAL_BAG: bag_0.db3 가 든 폴더 (로봇 녹화기처럼 /utlidar/cloud · /utlidar/imu · /utlidar/robot_odom).
    FH_A1_OUT: 결과 사진 · 응답을 남길 폴더 (선택).
    """
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    spawned = []
    http.app.state.slam_post_spawn = lambda root: spawned.append(root) or __import__(
        'apps.server.fh_server.mapping_post', fromlist=['spawn_worker']).spawn_worker(root)
    session = start(s)['session_id']
    assert action(s, 'save', session).status_code == 202
    agent = {'authorization': 'Bearer mapping-token'}
    base = P + f'/agent/robots/{rid}/slam/{session}/raw'
    bag = Path(os.environ['FH_A1_REAL_BAG']) / 'bag_0.db3'
    meta = b'rosbag2_bagfile_information: {}\n'
    digest, offset, chunk = hashlib.sha256(), 0, 16 * 1024 * 1024
    t0 = time.monotonic()
    with bag.open('rb') as handle:
        while block := handle.read(chunk):
            peer.last_rx = rt.clock()
            r = http.put(base, params={'name': 'bag_0.db3', 'offset': offset}, headers=agent, content=block)
            assert r.status_code == 200, r.text
            digest.update(block)
            offset += len(block)
    assert http.put(base, params={'name': 'metadata.yaml', 'offset': 0}, headers=agent, content=meta).status_code == 200
    files = [dict(name='bag_0.db3', size=offset, sha256=digest.hexdigest()),
             dict(name='metadata.yaml', size=len(meta), sha256=hashlib.sha256(meta).hexdigest())]
    done = http.post(base + '/complete', headers=agent, json={'files': files})
    assert done.status_code == 202 and done.json()['state'] == 'QUEUED', done.text
    upload_s = time.monotonic() - t0
    status = P + f'/robots/{rid}/slam/{session}/post'
    seen = []
    deadline = time.monotonic() + float(os.environ.get('FH_A1_TIMEOUT_S', 3600))
    while time.monotonic() < deadline:
        job = http.get(status, headers=headers).json()
        mark = (job['state'], job['stage'], job['progress'])
        if not seen or seen[-1][1:] != mark:
            seen.append((round(time.monotonic() - t0, 1), *mark))
        if job['state'] in ('DONE', 'FAILED') and (job['state'] == 'FAILED' or job['map_version_id']):
            break
        time.sleep(2)
    out = Path(os.environ.get('FH_A1_OUT') or tmp_path)
    out.mkdir(parents=True, exist_ok=True)
    import json
    (out / 'post-progress.json').write_text(json.dumps(dict(upload_s=round(upload_s, 1), bytes=offset, seen=seen, job=job),
                                                        ensure_ascii=False, indent=1))
    assert job['state'] == 'DONE', job
    admin = auth(http)
    version = http.get(P + f'/map-versions/{job["map_version_id"]}', headers=admin)
    assert version.status_code == 200 and version.json()['status'] == 'APPROVED'
    (out / 'map-version.json').write_text(json.dumps(version.json(), ensure_ascii=False, indent=1))
    tree = http.get(P + '/sites', headers=admin).json()
    (out / 'sites.json').write_text(json.dumps(tree, ensure_ascii=False, indent=1))
    image = http.get(P + f'/map-versions/{job["map_version_id"]}/image', headers=admin)
    model = http.get(P + f'/map-versions/{job["map_version_id"]}/model', headers=admin)
    assert image.status_code == 200 and model.status_code == 200
    (out / 'map-image.png').write_bytes(image.content)
    (out / 'map-model.glb').write_bytes(model.content)
    (out / 'post-job.json').write_text(json.dumps(job, ensure_ascii=False, indent=1))
    if version.json().get('splat_sha256'):   # A18: bag with camera topics and FH_SLAM_SPLAT_CMD set
        splat = http.get(P + f'/map-versions/{job["map_version_id"]}/splat', headers=admin)
        assert splat.status_code == 200 and hashlib.sha256(splat.content).hexdigest() == version.json()['splat_sha256']
        (out / 'map-splat.splat').write_bytes(splat.content)
    root = Path(spawned[0])
    worker_log = J.job_dir(root, session) / 'worker.log'
    if worker_log.is_file():
        (out / 'worker.log').write_bytes(worker_log.read_bytes()[-200_000:])


def test_pause_stops_adding_points_and_resume_continues(setup, agent_mapper):
    """«잠시 멈춤» · «이어 하기»: server state, agent frame, and the agent's accumulator."""
    pytest.importorskip('numpy')
    from apps.agent.tests.test_slam_mapping import cloud, pose, FRONTEND, CLOUD
    from .test_slam_mapping import current
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    initial = start(s)
    session = initial['session_id']
    mapper = agent_mapper

    def deliver(op):
        frame = next(x for x in reversed(peer.queue._queue) if x.get('t') == 'slam' and x['op'] == op)
        mapper.command(frame)
        mapper.step()
        return frame

    def feed(stamp, x):
        sample = pose(stamp=stamp, frame='world_map')
        mapper.receive(FRONTEND, sample)
        mapper.receive(CLOUD, cloud([[x, 0, .3]], stamp=stamp, frame='world_map'))
        mapper.step()
        return len(mapper.core.cells)

    def call(op):
        peer.last_rx = rt.clock()
        return http.post(P + f'/robots/{rid}/slam/{op}', headers=headers, json={'session_id': session})

    try:
        deliver('start')
        mapper.services.status = 'STARTED'
        first = feed(1, 1.0)
        assert first > 0
        paused = call('pause')
        assert paused.status_code == 200 and paused.json()['paused'] is True, paused.text
        assert call('pause').json()['paused'] is True          # repeat: same answer, same frame re-sent
        sent = [x for x in peer.queue._queue if x.get('op') == 'pause']
        assert len(sent) == 2 and sent[0]['command_id'] == sent[1]['command_id']
        frame = deliver('pause')
        assert frame['command_id'] != initial['command_id'] and mapper.paused
        # The agent keeps reporting with the start command_id, so its progress is still accepted.
        assert str(mapper.command_id) == initial['command_id']
        assert current(s).get('pause_command_id') is None
        assert feed(2, 3.0) == first                            # no points while paused
        resumed = call('resume')
        assert resumed.status_code == 200 and resumed.json()['paused'] is False
        deliver('resume')
        assert not mapper.paused and feed(3, 5.0) > first
        assert current(s)['paused'] is False
        assert action(s, 'save', session).status_code == 202
        assert call('pause').status_code == 409                 # saving: nothing to pause
        # 팀장 11/30: 다른 운영자도 권한은 통과하고, 저장 중이라 상태 규칙 (409) 에서 막힌다.
        assert http.post(P + f'/robots/{rid}/slam/pause', headers=auth(http, 'two'),
                         json={'session_id': session}).status_code == 409
    finally:
        mapper.close()
        mapper.io.shutdown(wait=True)


# ---------- Codex 검토 2204b8b9 (P1 둘 · P2 다섯 · P3 하나), 항목마다 시험 하나 ----------

def _done_job(s, tmp_path, *, save=True):
    """A session whose post job is supervisor-confirmed DONE but not yet published (nobody polled)."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    http, headers, floor, rid, rt, peer, _ = s
    http.app.state.slam_post_spawn = lambda root: W.run_all(root) or True
    session = start(s)['session_id']
    if save:
        assert action(s, 'save', session).status_code == 202
    _upload_dump(http, rid, session, dump_files(tmp_path, np))
    return session


def _post(s, session):
    http, headers, _, rid, _, _, _ = s
    return http.get(P + f'/robots/{rid}/slam/{session}/post', headers=headers).json()


def _versions(s):
    http, _, floor, *_ = s
    return http.get(P + f'/floors/{floor}/map-versions', headers=auth(http)).json()['items']


def test_p1_delayed_scan_never_replaces_a_newer_approved_map(setup, tmp_path):
    from .test_maps import upload, save
    s = setup
    http, headers, floor, *_ = s
    session = _done_job(s, tmp_path)
    admin = auth(http)
    newer = save(http, admin, floor, upload(http, admin))         # an edit approved after the scan started
    assert newer.status_code == 201, newer.text
    job = _post(s, session)
    assert job['map_version_id'] is None and job['error_code'] == 'SLAM_POST_NOT_PUBLISHED_STALE', job
    assert [v['id'] for v in _versions(s)] == [newer.json()['id']]
    http.app.state.slam_post_publish_all()
    assert len(_versions(s)) == 1


def test_p1_cancelled_scan_is_not_published(setup, tmp_path):
    s = setup
    session = _done_job(s, tmp_path)
    assert action(s, 'cancel', session).status_code == 200
    job = _post(s, session)
    assert job['map_version_id'] is None and job['error_code'] == 'SLAM_POST_NOT_PUBLISHED_CANCELLED', job
    assert _versions(s) == []


def test_p1_locked_owner_is_rechecked_before_publication(setup, tmp_path):
    from sqlalchemy.orm import Session
    from apps.server.fh_server.models import User
    s = setup
    session = _done_job(s, tmp_path)
    with Session(s[6]) as db:
        for user in db.query(User).filter(User.role == 'OPERATOR'):
            user.locked = True
        db.commit()
    s[0].app.state.slam_post_publish_all()
    assert _versions(s) == []
    folder = next(p / session for p in Path(tmp_path).rglob('slam-post') if (p / session).is_dir())
    assert J.read(folder)['publish_error'] == 'OWNER_CHANGED'


def test_p2_unconfirmed_child_done_is_not_published(setup, tmp_path, monkeypatch):
    from apps.server.fh_server import slam_worker as W
    monkeypatch.setattr(W, 'confirm', lambda folder, attempt: None)   # supervisor has not finished its checks
    s = setup
    session = _done_job(s, tmp_path)
    job = _post(s, session)
    assert job['state'] == 'DONE' and job['map_version_id'] is None
    assert _versions(s) == []


def test_p2_publication_marker_never_overwrites_a_retry(setup, tmp_path, monkeypatch):
    import threading
    s = setup
    http = s[0]
    session = _done_job(s, tmp_path)
    root = None
    for path in Path(tmp_path).rglob('slam-post'):
        if (path / session).is_dir():
            root = path / session
    assert root is not None
    with J.locked(root):
        worker = threading.Thread(target=http.app.state.slam_post_publish_all)
        worker.start()
        time.sleep(1.0)            # the publisher reaches the marker write and waits for the lock
        assert worker.is_alive()   # it does not write job.json while the retry holds the lock
        J._retry(root)             # what POST .../post/retry does under the same lock
    worker.join(10)
    assert J.read(root)['state'] == 'QUEUED'


def test_p2_pause_is_rejected_once_a_save_started_even_in_unknown(setup):
    from sqlalchemy.orm import Session
    from apps.server.fh_server.models import MappingSession
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    session = start(s)['session_id']
    assert action(s, 'save', session).status_code == 202
    with Session(engine) as db:
        row = db.get(MappingSession, session)
        row.status = 'UNKNOWN'          # server-only GLIM mode reports UNKNOWN right after save
        db.commit()
    peer.last_rx = rt.clock()
    r = http.post(P + f'/robots/{rid}/slam/pause', headers=headers, json={'session_id': session})
    assert r.status_code == 409 and r.json()['error']['code'] == 'MAPPING_STATE_CONFLICT'


def test_p2_failed_publication_keeps_a_shared_model_file(setup, tmp_path, monkeypatch):
    from apps.server.fh_server import maps as M
    s = setup
    http = s[0]
    session = _done_job(s, tmp_path)
    first = _post(s, session)['map_version_id']
    assert first
    admin = auth(http)
    assert http.get(P + f'/map-versions/{first}/model', headers=admin).status_code == 200
    # Same points again (retry → same GLB bytes, same content path), and publication fails late.
    assert http.post(P + f'/robots/{s[3]}/slam/{session}/post/retry', headers=s[1]).status_code == 202

    def boom(db, floor):
        raise RuntimeError('late failure')
    monkeypatch.setattr(M, 'refresh_connectors', boom)
    http.app.state.slam_post_publish_all()
    assert len(_versions(s)) == 1
    assert http.get(P + f'/map-versions/{first}/model', headers=admin).status_code == 200


def test_late_publication_failure_keeps_new_shared_model_for_retry(setup, tmp_path, monkeypatch):
    from apps.server.fh_server import maps

    session = _done_job(setup, tmp_path)
    source = _job_folder(tmp_path, session) / 'out' / 'points.glb'
    digest = hashlib.sha256(source.read_bytes()).hexdigest()

    def boom(db, floor):
        raise RuntimeError('late publication failure')

    with monkeypatch.context() as patch:
        patch.setattr(maps, 'refresh_connectors', boom)
        setup[0].app.state.slam_post_publish_all()
    assert _versions(setup) == []
    blobs = list(tmp_path.rglob(f'{digest}.glb'))
    assert len(blobs) == 1
    assert hashlib.sha256(blobs[0].read_bytes()).hexdigest() == digest
    assert _post(setup, session)['map_version_id']
    assert len(_versions(setup)) == 1


def test_partial_shared_model_write_leaves_no_blob(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from apps.server.fh_server.sim_maps import attach_model

    data = b'synthetic point model bytes'
    version = SimpleNamespace(model_sha256=None, floor_id='fake-floor')
    original = Path.write_bytes

    def partial(path, payload):
        original(path, payload[:6])
        raise OSError('simulated file write failure')

    monkeypatch.setattr(Path, 'write_bytes', partial)
    with pytest.raises(OSError, match='simulated file write failure'):
        attach_model(version, data, tmp_path, prefix='maps/models')
    assert version.model_sha256 is None
    assert not list((tmp_path / 'maps' / 'models' / 'fake-floor').iterdir())


def test_p3_agent_report_cannot_clear_the_server_pause(setup):
    from .test_slam_mapping import report, current
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    initial = start(s)
    peer.last_rx = rt.clock()
    assert http.post(P + f'/robots/{rid}/slam/pause', headers=headers,
                     json={'session_id': initial['session_id']}).json()['paused'] is True
    peer.last_rx = rt.clock()
    assert report(s, initial, paused=False).status_code == 202
    assert current(s)['paused'] is True


def test_r2_p1_an_edit_of_the_scan_map_is_not_scan_owned(setup, tmp_path):
    """Codex r2 c7bd9eab P1: an edit reuses the scan version's upload; a later retry must not replace it."""
    from .test_maps import save
    s = setup
    http, headers, floor, rid, *_ = s
    session = _done_job(s, tmp_path)
    first = _post(s, session)['map_version_id']
    assert first
    admin = auth(http)
    scan = http.get(P + f'/map-versions/{first}', headers=admin).json()
    edit = save(http, admin, floor, scan['upload_id'], base=first)
    assert edit.status_code == 201, edit.text
    assert http.post(P + f'/robots/{rid}/slam/{session}/post/retry', headers=headers).status_code == 202
    job = _post(s, session)
    assert job['map_version_id'] is None and job['error_code'] == 'SLAM_POST_NOT_PUBLISHED_STALE', job
    approved = next(f for site in http.get(P + '/sites', headers=admin).json()['items']
                    for b in site['buildings'] for f in b['floors'] if f['id'] == floor)['approved_version_id']
    assert approved == edit.json()['id']


# ---------- Codex r2 c7bd9eab P2 넷 ----------

def _job_folder(tmp_path, session):
    return next(p / session for p in Path(tmp_path).rglob('slam-post') if (p / session).is_dir())


def test_r2_p2_unconfirmed_done_is_failed_for_a_retry_not_left_silent(setup, tmp_path, monkeypatch):
    from apps.server.fh_server import slam_worker as W
    from apps.server.fh_server import mapping_post as MP
    confirm = W.confirm
    monkeypatch.setattr(W, 'confirm', lambda folder, attempt: None)   # older worker · supervisor died
    s = setup
    session = _done_job(s, tmp_path)
    folder = _job_folder(tmp_path, session)
    assert J.unconfirmed(J.read(folder))
    started = []
    assert MP.resume_queued(folder.parent.parent, lambda root: started.append(root) or True)  # API restart wakes the worker
    W.run_all(folder.parent.parent)                                    # its startup sweep
    job = _post(s, session)
    assert job['state'] == 'FAILED' and job['error_code'] == 'SLAM_POST_WORKER_LOST', job
    monkeypatch.setattr(W, 'confirm', confirm)
    assert s[0].post(P + f'/robots/{s[3]}/slam/{session}/post/retry', headers=s[1]).status_code == 202
    assert _post(s, session)['map_version_id']
    # A DONE the child wrote just before a timeout is failed by recover() as well.
    job = J.read(folder)
    job.pop('confirmed_attempt')
    J.write_json(folder / 'job.json', job)
    W.recover(folder, job['attempts'] - 1, 'SLAM_POST_JOB_TIMEOUT', 'timeout')
    assert J.read(folder)['state'] == 'FAILED'


def test_r2_p2_reports_with_the_pause_frame_id_are_kept(setup):
    from sqlalchemy.orm import Session
    from apps.server.fh_server.models import MappingSession
    from .test_slam_mapping import report
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    initial = start(s)
    peer.last_rx = rt.clock()
    assert http.post(P + f'/robots/{rid}/slam/pause', headers=headers,
                     json={'session_id': initial['session_id']}).status_code == 200
    pause_id = next(x for x in peer.queue._queue if x.get('op') == 'pause')['command_id']

    def seq():
        with Session(engine) as db:
            return db.get(MappingSession, initial['session_id']).progress['update_seq']
    peer.last_rx = rt.clock()
    assert report(s, initial, update_seq=2, command_id=pause_id).status_code == 202   # agent before c7bd9eab
    assert seq() == 2
    assert report(s, initial, update_seq=3).status_code == 202                          # agent keeping the start id
    assert seq() == 3
    assert report(s, initial, update_seq=4, command_id='00000000-0000-4000-8000-000000000000').status_code == 202
    assert seq() == 3                                                                   # any other id still dropped


def test_r2_p2_output_read_failure_is_retried_and_shown(setup, tmp_path):
    s = setup
    session = _done_job(s, tmp_path)
    folder = _job_folder(tmp_path, session)
    png = folder / 'out' / 'topview.png'
    hidden = png.with_suffix('.hidden')
    png.rename(hidden)                                    # storage hiccup
    s[0].app.state.slam_post_publish_all()
    job = _post(s, session)
    assert job['map_version_id'] is None and job['error_code'] == 'SLAM_POST_PUBLISH_RETRYING', job
    assert J.read(folder).get('publish_error_key') is None
    hidden.rename(png)
    assert _post(s, session)['map_version_id']


def test_r2_p2_retry_before_any_upload_is_404(setup):
    s = setup
    http, headers, floor, rid, *_ = s
    session = start(s)['session_id']
    r = http.post(P + f'/robots/{rid}/slam/{session}/post/retry', headers=headers)
    assert r.status_code == 404 and r.json()['error']['code'] == 'SLAM_POST_NOT_FOUND', r.text


def test_post_status_reads_outputs_without_an_open_transaction(setup, tmp_path, monkeypatch):
    session = _done_job(setup, tmp_path)
    glb = _job_folder(tmp_path, session) / 'out' / 'points.glb'
    reads = []
    original = Path.read_bytes

    def capture(path):
        if path == glb:
            reads.append(setup[0].app.state.engine.pool.checkedout())
        return original(path)

    monkeypatch.setattr(Path, 'read_bytes', capture)
    assert _post(setup, session)['map_version_id']
    assert reads == [0]


@pytest.mark.parametrize('retry', [False, True], ids=['same-attempt', 'superseded-attempt'])
def test_concurrent_status_and_retry_during_output_read(setup, tmp_path, monkeypatch, retry):
    import threading

    http, headers, _, rid, *_ = setup
    session = _done_job(setup, tmp_path)
    folder = _job_folder(tmp_path, session)
    glb = folder / 'out' / 'points.glb'
    entered, release = threading.Event(), threading.Event()
    reads = []
    original = Path.read_bytes

    def pause(path):
        if path == glb:
            reads.append(path)
            entered.set()
            assert release.wait(10)
        return original(path)

    monkeypatch.setattr(Path, 'read_bytes', pause)
    http.app.state.slam_post_spawn = lambda root: True
    publisher = threading.Thread(target=http.app.state.slam_post_publish_all)
    publisher.start()
    try:
        assert entered.wait(5)
        assert _post(setup, session)['map_version_id'] is None
        if retry:
            response = http.post(P + f'/robots/{rid}/slam/{session}/post/retry', headers=headers)
            assert response.status_code == 202
    finally:
        release.set()
        publisher.join(10)
    assert not publisher.is_alive()
    assert reads == [glb]
    if retry:
        assert J.read(folder)['state'] == 'QUEUED'
        assert _versions(setup) == []
    else:
        published = _post(setup, session)['map_version_id']
        assert published
        assert [version['id'] for version in _versions(setup)] == [published]


def test_post_status_authentication_precedes_uuid_validation(setup):
    http, headers, _, robot, *_ = setup
    session = start(setup)['session_id']
    for robot_id, session_id in ((robot, session), ('invalid', session), (robot, 'invalid')):
        path = P + f'/robots/{robot_id}/slam/{session_id}/post'
        assert http.get(path).status_code == 401
        result = http.get(path, headers=headers)
        if (robot_id, session_id) == (robot, session):
            assert result.status_code == 200 and result.json() is None
            assert result.headers['cache-control'] == 'private, no-store'
        else:
            assert result.status_code == 400 and result.json()['error']['code'] == 'VALIDATION'


@pytest.mark.parametrize('phase', ['save-authentication', 'save-stale-authentication', 'logout-authentication',
                                  'update', 'compensation'])
def test_asgi_cancel_write_start_boundary(setup, monkeypatch, phase):
    import asyncio
    import threading

    import httpx
    from sqlalchemy import event, text
    from apps.server.fh_server.api import APIError

    http, headers, _, robot, rt, peer, _ = setup
    reply = start(setup)
    session, previous = reply['session_id'], reply['status']
    engine = http.app.state.engine
    entered, release = threading.Event(), threading.Event()
    updates = []
    during_auth = phase.endswith('authentication')
    logout = phase == 'logout-authentication'
    if phase == 'save-stale-authentication':
        with setup[6].begin() as db:
            db.execute(text("UPDATE sessions SET last_seen_at = now() - interval '2 minutes'"))

    def pause_sql(conn, cursor, statement, parameters, context, executemany):
        modifying = statement.startswith(('UPDATE mapping_sessions', 'UPDATE sessions'))
        if modifying:
            updates.append(statement.split()[1])
        target = 'FROM sessions' in statement if during_auth else statement.startswith('UPDATE mapping_sessions')
        if target and not entered.is_set():
            entered.set()
            assert release.wait(5)

    if phase == 'compensation':
        def fail_dispatch(*args, **kwargs):
            raise APIError(409, 'ROBOT_OFFLINE', 'test link dropped')
        monkeypatch.setattr(rt.mapping, 'dispatch', fail_dispatch)

    async def cancel_save():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=http.app),
                                     base_url='https://testserver') as client:
            path = '/auth/logout' if logout else f'/robots/{robot}/slam/save'
            request = asyncio.create_task(client.post(P + path, headers=headers, json={'session_id': session}))
            try:
                assert await asyncio.to_thread(entered.wait, 3)
                request.cancel()
                await asyncio.sleep(.05)
                assert not request.done()
            finally:
                release.set()
            with pytest.raises(asyncio.CancelledError):
                await request

    event.listen(engine, 'before_cursor_execute', pause_sql)
    try:
        peer.last_rx = rt.clock()
        http.portal.call(cancel_save)
    finally:
        release.set()
        event.remove(engine, 'before_cursor_execute', pause_sql)
    if during_auth:
        assert updates == []
    else:
        assert updates.count('mapping_sessions') == (1 if phase == 'update' else 2)
    status = http.get(P + f'/robots/{robot}/slam', headers=headers).json()['status']
    assert status == ('SAVING' if phase == 'update' else previous)
    frames = [frame for frame in peer.queue._queue if frame.get('op') == 'save']
    assert len(frames) == (1 if phase == 'update' else 0)


def test_cancel_while_preparing_rechecks_before_approval(setup, tmp_path, monkeypatch):
    import threading

    session = _done_job(setup, tmp_path)
    entered, release = threading.Event(), threading.Event()
    original = Path.open

    def pause(path, mode='r', *args, **kwargs):
        if path.name == 'image.png' and mode == 'xb':
            entered.set()
            assert release.wait(8)
        return original(path, mode, *args, **kwargs)

    monkeypatch.setattr(Path, 'open', pause)
    watcher = threading.Thread(target=setup[0].app.state.slam_post_publish_all)
    watcher.start()
    try:
        assert entered.wait(5)
        assert action(setup, 'cancel', session).status_code == 200
    finally:
        release.set()
        watcher.join(10)
    assert not watcher.is_alive()
    assert _post(setup, session)['error_code'] == 'SLAM_POST_NOT_PUBLISHED_CANCELLED'
    assert _versions(setup) == []
    assert not list(tmp_path.rglob('image.png'))


def test_publish_of_largest_outputs_finishes_inside_the_idle_transaction_limit(setup, tmp_path):
    """12/01: idle_in_transaction_session_timeout 30 s must not cut a map publish.

    Use the largest files it accepts (MAX_MODEL each for points.glb and splat.splat; real
    GLIM outputs so far are 0.9-1.2 MB GLB and 4.5-6.9 MB splat).
    """
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    from apps.server.fh_server.map_files import MAX_MODEL
    def worker(root):
        W.run_all(root)
        for folder in (Path(root) / 'slam-post').iterdir():
            job = J.read(folder) if folder.is_dir() else None
            if job and job['state'] == 'DONE':
                glb = folder / 'out' / 'points.glb'
                glb.write_bytes(glb.read_bytes().ljust(MAX_MODEL, b' '))
                (folder / 'out' / 'splat.splat').write_bytes(os.urandom(MAX_MODEL))
                job['stages']['SPLAT'], job['splat'] = 'DONE', dict(status='DONE', gaussians=MAX_MODEL // 32)
                J.write_json(folder / 'job.json', job)
        return True
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    http.app.state.slam_post_spawn = worker
    session = start(s)['session_id']
    assert action(s, 'save', session).status_code == 202
    started = time.monotonic()
    _upload_dump(http, rid, session, dump_files(tmp_path, np))
    job = http.get(P + f'/robots/{rid}/slam/{session}/post', headers=headers).json()
    print('publish_with_largest_outputs_s', round(time.monotonic() - started, 2))
    assert job['state'] == 'DONE' and job['map_version_id'], job
    version = http.get(P + f"/map-versions/{job['map_version_id']}", headers=auth(http)).json()
    assert version['model_sha256'] and version['splat_sha256']


def test_received_only_scan_is_listed_and_a_late_raw_upload_still_runs_glim(setup, tmp_path):
    """팀장 12/04 17:54: 실측 지도는 결재 없이 목록에 · 받은 범위만 보관한 세션도 원본이 오면 GLIM 후처리 (세션 83ad986e)."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    from .test_slam_mapping import bundle, post_bundle, report
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    http.app.state.slam_post_spawn = lambda root: W.run_all(root) or True
    initial = start(s)
    session = initial['session_id']
    save = action(s, 'save', session).json()
    assert report(s, save, status='UNKNOWN', phase='UNKNOWN', update_seq=1).status_code == 202
    body = bundle(session)
    body['slam_save'] = 'UNKNOWN'
    kept = post_bundle(s, body).json()
    assert kept['status'] == 'RECEIVED_ONLY'
    listed = {v['id']: v for v in _versions(s)}
    assert listed[kept['map_version_id']]['status'] == 'APPROVED'   # 결재 없이 목록에

    agent = {'authorization': 'Bearer mapping-token'}
    base = P + f'/agent/robots/{rid}/slam/{session}/raw'
    files = dump_files(tmp_path, np)
    total = sum(len(data) for data in files.values())
    manifest = []
    for i, (name, data) in enumerate(files.items()):
        r = http.put(base, params={'name': name, 'offset': 0, 'total': total}, headers=agent, content=data)
        assert r.status_code == 200, r.text
        manifest.append(dict(name=name, size=len(data), sha256=hashlib.sha256(data).hexdigest()))
        if i == 0:
            waiting = _post(s, session)
            assert waiting['state'] == 'WAITING_UPLOAD' and waiting['expected_bytes'] == total   # 올리는 중 %
            assert waiting['received_bytes'] == len(data)
    assert http.post(base + '/complete', headers=agent, json={'files': manifest}).status_code == 202
    job = _post(s, session)
    assert job['state'] == 'DONE' and job['map_version_id'] and job['expected_bytes'] is None, job
    assert job['map_version_id'] != kept['map_version_id']
    tree = http.get(P + '/sites', headers=auth(http)).json()['items']
    floors = [f for site in tree for b in site['buildings'] for f in b['floors']]
    assert next(f for f in floors if f['id'] == floor)['approved_version_id'] == job['map_version_id']


def test_new_published_map_tells_the_scanning_robot_once(setup, tmp_path):
    """팀장 12/05 22:04: 후처리 게시 (새 판) 가 끝나면 그 지도를 스캔한 로봇 에이전트에 map.registered 한 번
    (에이전트가 「지도 보정을 마치고 앱에 등록했습니다.」). 다시 돌아도 · 이미 있던 판이면 보내지 않는다."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    http.app.state.slam_post_spawn = lambda root: W.run_all(root) or True
    session = start(s)['session_id']
    assert action(s, 'save', session).status_code == 202
    _upload_dump(http, rid, session, dump_files(tmp_path, np))
    registered = lambda: [b for b in list(peer.queue._queue) if b.get('t') == 'map.registered']
    assert registered() == []                                  # 후처리 게시 전에는 없음
    http.app.state.slam_post_publish_all()
    http.app.state.slam_post_announce()                       # 감시 고리가 게시 뒤 부르는 것
    job = http.get(P + f'/robots/{rid}/slam/{session}/post', headers=headers).json()
    assert registered() == [{'t': 'map.registered', 'session_id': session, 'map_version_id': job['map_version_id']}]
    http.app.state.slam_post_publish_all()
    http.app.state.slam_post_announce()
    assert len(registered()) == 1

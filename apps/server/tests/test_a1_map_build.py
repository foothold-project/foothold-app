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
                job['stages']['SPLAT'], job['splat'] = 'DONE', dict(status='DONE', gaussians=3, psnr_test=21.5)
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
        assert call('pause').json()['paused'] is True          # repeat is the same answer, no second frame
        assert len([x for x in peer.queue._queue if x.get('op') == 'pause']) == 1
        frame = deliver('pause')
        assert frame['command_id'] != initial['command_id'] and mapper.paused
        assert feed(2, 3.0) == first                            # no points while paused
        resumed = call('resume')
        assert resumed.status_code == 200 and resumed.json()['paused'] is False
        deliver('resume')
        assert not mapper.paused and feed(3, 5.0) > first
        assert current(s)['paused'] is False
        assert action(s, 'save', session).status_code == 202
        assert call('pause').status_code == 409                 # saving: nothing to pause
        assert http.post(P + f'/robots/{rid}/slam/pause', headers=auth(http, 'two'),
                         json={'session_id': session}).status_code == 403
    finally:
        mapper.close()
        mapper.io.shutdown(wait=True)

"""Raw recording uploader against the server's real job-folder rules (no HTTP, no robot)."""
import hashlib
import json
from urllib.parse import parse_qs

import pytest

from foothold_agent.mapping import raw_upload as U
from apps.server.fh_server import slam_post_job as J


class FakeServer:
    """Routes Client.call to slam_post_job like mapping_post does; can drop after N chunks."""

    def __init__(self, root, fail_after=None):
        self.folder = J.job_dir(root, 'sess')
        J.ensure(self.folder, 'sess', 'robot')
        self.fail_after, self.puts = fail_after, 0

    def call(self, method, suffix='', data=None, kind='application/json', timeout=120):
        if method == 'GET':
            return {'files': J.raw_sizes(self.folder)}
        if method == 'PUT':
            if self.fail_after is not None and self.puts >= self.fail_after:
                raise U.UploadError(503, 'LINK', 'dropped')
            self.puts += 1
            query = parse_qs(suffix[1:])
            try:
                size = J.append_chunk(self.folder, query['name'][0], int(query['offset'][0]), data)
            except J.JobError as exc:
                raise U.UploadError(409, exc.code, str(exc)) from None
            return {'size': size}
        body = json.loads(data)
        job = J.complete(self.folder, body['files'], lambda p: hashlib.sha256(p.read_bytes()).hexdigest())
        return J.public(job, '/x')


def bag(tmp_path):
    folder = tmp_path / 'map-sess' / 'raw'
    folder.mkdir(parents=True)
    (folder / 'raw_0.db3').write_bytes(bytes(range(256)) * 100)  # 25,600 bytes
    (folder / 'metadata.yaml').write_text('rosbag2_bagfile_information: {}\n')
    return folder


def test_upload_resumes_after_link_drop(tmp_path):
    folder = bag(tmp_path)
    server = FakeServer(tmp_path / 'server', fail_after=2)
    with pytest.raises(U.UploadError):
        U.upload(server, folder, chunk=4096, log=lambda *_: None)
    assert J.raw_sizes(server.folder) == {'metadata.yaml': 32, 'raw_0.db3': 4096}  # 2 PUTs landed
    server.fail_after = None
    job = U.upload(server, folder, chunk=4096, log=lambda *_: None)
    assert job['state'] == 'QUEUED' and job['input_kind'] == 'rosbag'
    assert (server.folder / 'raw' / 'raw_0.db3').read_bytes() == (folder / 'raw_0.db3').read_bytes()
    # A second run after completion is a no-op completion, not a duplicate upload.
    assert U.upload(server, folder, chunk=4096, log=lambda *_: None)['state'] == 'QUEUED'


def test_glim_dump_layout_and_bad_names(tmp_path):
    dump = tmp_path / 'dump'
    (dump / '000000').mkdir(parents=True)
    for name in ('graph.txt', 'traj_imu.txt', '000000/points_compact.bin', '000000/data.txt'):
        (dump / name).write_bytes(b'x')
    server = FakeServer(tmp_path / 'server')
    assert U.upload(server, dump, log=lambda *_: None)['input_kind'] == 'glim_dump'
    (dump / 'a b.txt').write_text('x')
    with pytest.raises(ValueError):
        U.files_of(dump)


def test_base_url_from_agent_ws_url():
    assert U.base_url('wss://host:8830/api/v1/agent/ws', 'r1', 's1') == 'https://host:8830/api/v1/agent/robots/r1/slam/s1/raw'
    assert U.base_url('ws://10.0.0.2/api/v1/agent/ws', 'r1', 's1').startswith('http://10.0.0.2/')

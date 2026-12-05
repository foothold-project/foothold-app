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
    # The server only takes a real sqlite file as a rosbag (header), padded to 25,600 bytes.
    (folder / 'raw_0.db3').write_bytes((J.SQLITE_MAGIC + bytes(range(256)) * 100)[:25600])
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


def test_zero_byte_files_are_sent_too(tmp_path):
    """Codex P2: an empty file in the manifest must also exist on the server."""
    folder = bag(tmp_path)
    (folder / 'empty.yaml').write_bytes(b'')
    server = FakeServer(tmp_path / 'server')
    job = U.upload(server, folder, chunk=4096, log=lambda *_: None)
    assert job['state'] == 'QUEUED' and J.raw_sizes(server.folder)['empty.yaml'] == 0


def test_manual_recovery_uses_the_agent_settings(tmp_path, monkeypatch):
    """Codex P2: the CLI reads FOOTHOLD_AGENT_WS_URL / FOOTHOLD_AGENT_TOKEN / FOOTHOLD_ROBOT_ID like the agent."""
    import uuid
    folder = bag(tmp_path)
    robot, session = str(uuid.uuid4()), str(uuid.uuid4())
    for key in ('FH_SERVER_URL', 'FH_ROBOT_ID', 'FH_AGENT_TOKEN'):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv('FOOTHOLD_AGENT_WS_URL', 'wss://server.example:8830/api/v1/agent/ws')
    monkeypatch.setenv('FOOTHOLD_AGENT_TOKEN', 'secret-token')
    monkeypatch.setenv('FOOTHOLD_ROBOT_ID', robot)
    seen = {}
    monkeypatch.setattr(U, 'upload', lambda client, path: seen.update(base=client.base, token=client.token, path=path) or {'state': 'QUEUED'})
    assert U.main(['raw_upload', session, str(folder)]) == 0
    assert seen == {'base': f'https://server.example:8830/api/v1/agent/robots/{robot}/slam/{session}/raw',
                    'token': 'secret-token', 'path': folder}
    monkeypatch.setenv('FOOTHOLD_AGENT_WS_URL', 'ws://server.example/api/v1/agent/ws')  # plain WS off loopback
    assert U.main(['raw_upload', session, str(folder)]) == 2
    monkeypatch.delenv('FOOTHOLD_ROBOT_ID')
    assert U.main(['raw_upload', session, str(folder)]) == 2


def test_manual_recovery_reads_the_jetson_registration_file_without_env(tmp_path, monkeypatch):
    """12/04: Jetson 설치는 환경 변수 없이 private/agent.json 으로 돈다. 손 올리기도 같은 파일을 읽는다."""
    import uuid
    from foothold_agent.setup.storage import Credentials, save
    folder = bag(tmp_path)
    robot, session = str(uuid.uuid4()), str(uuid.uuid4())
    for key in ('FOOTHOLD_AGENT_WS_URL', 'FOOTHOLD_AGENT_TOKEN', 'FOOTHOLD_ROBOT_ID'):
        monkeypatch.delenv(key, raising=False)
    private = tmp_path / 'private'
    private.mkdir(mode=0o700)
    config = private / 'agent.json'
    save(Credentials(robot, '1234-5678', 'file-token', 'wss://server.example:8830/api/v1/agent/ws'), config)
    monkeypatch.setenv('FOOTHOLD_AGENT_CONFIG', str(config))
    seen = {}
    monkeypatch.setattr(U, 'upload', lambda client, path: seen.update(base=client.base, token=client.token) or {'state': 'QUEUED'})
    assert U.main(['raw_upload', session, str(folder)]) == 0
    assert seen == {'base': f'https://server.example:8830/api/v1/agent/robots/{robot}/slam/{session}/raw',
                    'token': 'file-token'}
    monkeypatch.setenv('FOOTHOLD_AGENT_CONFIG', str(private / 'missing.json'))
    assert U.main(['raw_upload', session, str(folder)]) == 2


def test_every_put_carries_the_whole_upload_size(tmp_path):
    """서버 (5731467ad) 는 ?total= 로 처리 화면에 올리는 중 % 를 보인다."""
    from urllib.parse import parse_qs
    folder = bag(tmp_path)
    (folder / 'empty.yaml').write_bytes(b'')
    whole = sum(p.stat().st_size for p in folder.rglob('*') if p.is_file())
    server = FakeServer(tmp_path / 'server')
    totals, call = [], server.call
    def spy(method, suffix='', *args, **kwargs):
        if method == 'PUT':
            totals.append(int(parse_qs(suffix[1:])['total'][0]))
        return call(method, suffix, *args, **kwargs)
    server.call = spy
    U.upload(server, folder, chunk=4096, log=lambda *_: None)
    assert totals and set(totals) == {whole}

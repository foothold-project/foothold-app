"""Upload a saved raw LiDAR/IMU recording (or a GLIM dump) for server post-processing.

Resumable: asks the server what it already holds, sends the rest in 8 MiB PUT
chunks at the exact offset, then completes with size + SHA-256 of every file.
The server runs GLIM offline, the 2D top view, 3D points and 3DGS
(apps/server/fh_server/mapping_post.py).

    python -m foothold_agent.mapping.raw_upload <session_id> [folder]

Folder defaults to ``$FH_MAPPING_RAW_RECORD_DIR/map-<session>/raw`` (raw_recording.py).
Server and credentials are the agent's own settings: FOOTHOLD_AGENT_WS_URL,
FOOTHOLD_AGENT_TOKEN (validated by link.client.Settings) and FOOTHOLD_ROBOT_ID, or without them the
Jetson registration file ($FOOTHOLD_AGENT_CONFIG, default ~/foothold-robot/private/agent.json).
Only reads files; never touches ROS, services or the robot.
"""
from foothold_agent import USER_AGENT
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit, urlunsplit
from urllib.request import ProxyHandler, Request, build_opener

CHUNK = 8 * 1024 * 1024
NAME = re.compile(r'^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}(/[A-Za-z0-9_][A-Za-z0-9_.-]{0,63})?$')


class UploadError(RuntimeError):
    def __init__(self, status, code, message):
        super().__init__(f'{status} {code}: {message}')
        self.status, self.code = status, code


def files_of(folder):
    folder = Path(folder)
    found = []
    for path in sorted(folder.rglob('*')):
        if path.is_symlink() or not path.is_file():
            continue
        name = path.relative_to(folder).as_posix()
        if not NAME.fullmatch(name):
            raise ValueError(f'올릴 수 없는 파일 이름: {name}')
        found.append((name, path))
    if not found:
        raise ValueError('올릴 파일이 없습니다.')
    return found


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        while block := handle.read(1 << 20):
            digest.update(block)
    return digest.hexdigest()


def base_url(ws_url, robot_id, session_id):
    url = urlsplit(ws_url)
    path = url.path.rsplit('/agent/ws', 1)[0] + f'/agent/robots/{robot_id}/slam/{session_id}/raw'
    return urlunsplit(('https' if url.scheme in ('wss', 'https') else 'http', url.netloc, path, '', ''))


class Client:
    def __init__(self, base, token, opener=None):
        self.base, self.token = base, token
        self.opener = opener or build_opener(ProxyHandler({}))

    def call(self, method, suffix='', data=None, kind='application/json', timeout=120):
        request = Request(self.base + suffix, data=data, method=method,
                          headers={'User-Agent': USER_AGENT, 'Authorization': 'Bearer ' + self.token, 'Content-Type': kind})
        try:
            with self.opener.open(request, timeout=timeout) as response:
                return json.loads(response.read(1_000_000) or b'null')
        except HTTPError as error:
            try:
                body = json.loads(error.read(8192)).get('error', {})
            except (ValueError, AttributeError):
                body = {}
            finally:
                error.close()
            raise UploadError(error.code, body.get('code', 'HTTP'), body.get('message', '')) from None


def upload(client, folder, *, chunk=CHUNK, log=print):
    entries = files_of(folder)
    held = (client.call('GET') or {}).get('files', {})
    # Whole upload size: the server shows upload progress (%) on the processing screen. Older servers ignore it.
    total = sum(path.stat().st_size for _, path in entries)
    for name, path in entries:
        size, offset = path.stat().st_size, held.get(name, 0)
        if offset > size:
            raise UploadError(409, 'SLAM_RAW_OFFSET_CONFLICT', f'{name}: 서버가 더 큰 파일을 갖고 있습니다.')
        if size == 0 and name not in held:
            # An empty file in the manifest must exist on the server too.
            client.call('PUT', f'?name={quote(name)}&offset=0&total={total}', b'', 'application/octet-stream')
        with open(path, 'rb') as handle:
            handle.seek(offset)
            while offset < size:
                data = handle.read(min(chunk, size - offset))
                result = client.call('PUT', f'?name={quote(name)}&offset={offset}&total={total}', data, 'application/octet-stream')
                offset = result['size']
                handle.seek(offset)
        log(f'{name} {size} bytes')
    manifest = [dict(name=name, size=path.stat().st_size, sha256=sha256(path)) for name, path in entries]
    return client.call('POST', '/complete', json.dumps({'files': manifest}).encode(), timeout=600)


def main(argv):
    if not 2 <= len(argv) <= 3:
        print(__doc__)
        return 2
    from uuid import UUID
    from foothold_agent.link.client import Settings
    try:
        session = str(UUID(argv[1]))
        if 'FOOTHOLD_AGENT_TOKEN' in os.environ:
            settings = Settings.from_env()
            robot = str(UUID(os.environ['FOOTHOLD_ROBOT_ID']))
        else:
            # Jetson 설치 (install_jetson_bundle) 는 환경 변수 대신 등록 파일을 쓴다: 같은 파일에서 읽는다
            from foothold_agent.setup.storage import load
            saved = load(Path(os.environ.get('FOOTHOLD_AGENT_CONFIG', '~/foothold-robot/private/agent.json')).expanduser())
            if saved is None:
                raise KeyError('agent.json')
            settings = Settings(url=saved.agent_ws_url, token=saved.agent_token)
            robot = str(UUID(saved.robot_id))
    except (KeyError, ValueError, TypeError, OSError):
        # Never echo the URL or token.
        print('FOOTHOLD_AGENT_WS_URL · FOOTHOLD_AGENT_TOKEN · FOOTHOLD_ROBOT_ID (에이전트 설정) 과 지도 작업 UUID 를 확인해 주세요.',
              file=sys.stderr)
        return 2
    root = Path(os.environ.get('FH_MAPPING_RAW_RECORD_DIR', '~/foothold-slam/sessions')).expanduser()
    folder = Path(argv[2]) if len(argv) == 3 else root / f'map-{session}' / 'raw'
    job = upload(Client(base_url(settings.url, robot, session), settings.token), folder)
    print(json.dumps({k: job.get(k) for k in ('state', 'input_kind', 'received_bytes', 'reason')}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

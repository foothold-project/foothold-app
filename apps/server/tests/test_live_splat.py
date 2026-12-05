"""지도 없는 실기의 카메라 3DGS 배경 (live-splat) 읽기: 파일 꼴 검사 · 권한 · 판 (version)."""
import json
import os
from uuid import uuid4

from apps.server.fh_server.live_splat import live_dir, live_state
from .test_maps import P, maps  # noqa: F401  (fixture)


def put(root, org, robot, data, meta=None):
    d = live_dir(root, org, robot)
    d.mkdir(parents=True, exist_ok=True)
    (d / 'live.splat').write_bytes(data)
    if meta is not None:
        (d / 'live.json').write_text(json.dumps(meta))
    return d


def test_live_state_reads_only_whole_32_byte_gaussians(tmp_path):
    org, robot = uuid4(), uuid4()
    assert live_state(tmp_path, org, robot) is None
    put(tmp_path, org, robot, b'')
    assert live_state(tmp_path, org, robot) is None              # 빈 파일
    put(tmp_path, org, robot, bytes(33))
    assert live_state(tmp_path, org, robot) is None              # 32 B 배수가 아님
    d = put(tmp_path, org, robot, bytes(64), {'frame': 'map', 'updated_at': 5})
    path, meta = live_state(tmp_path, org, robot)
    assert path == d / 'live.splat'
    assert meta['gaussians'] == 2 and meta['frame'] == 'odom' and meta['updated_at'] is None
    v1 = meta['version']
    put(tmp_path, org, robot, bytes(96))
    os.utime(d / 'live.splat', ns=(1, 10**18))
    assert live_state(tmp_path, org, robot)[1]['version'] != v1  # 새 파일 = 새 판


def test_live_splat_meta_and_body_for_a_readable_robot(maps, seeded):  # noqa: F811
    http, headers, files = maps
    robot = seeded['robots']['mine']
    assert http.get(f'{P}/robots/{robot}/live-splat/meta', headers=headers).status_code == 404
    data = bytes(range(32)) * 3
    put(files, seeded['org'], robot, data, {'frame': 'odom', 'updated_at': '2026-12-05T23:00:00+09:00'})
    meta = http.get(f'{P}/robots/{robot}/live-splat/meta', headers=headers)
    assert meta.status_code == 200, meta.text
    assert meta.json()['gaussians'] == 3 and meta.json()['frame'] == 'odom'
    body = http.get(f'{P}/robots/{robot}/live-splat', headers=headers)
    assert body.status_code == 200 and body.content == data
    assert body.headers['etag'] == '"' + meta.json()['version'] + '"'
    assert http.get(f'{P}/robots/{robot}/live-splat').status_code == 401
    assert http.get(f'{P}/robots/{uuid4()}/live-splat/meta', headers=headers).status_code == 404

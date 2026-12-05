"""실시간 TSDF 메시 선틀 (live-mesh, 팀장 12/06 02:47): 작업자가 쓰는 꼴 · 서버가 읽는 검사 · 권한 · 판. open3d 없이 numpy 만으로."""
from uuid import uuid4

import numpy as np

from apps.server.fh_server.live_splat import live_dir, live_mesh_state
from apps.server.tools.mesh_live import edges_of, encode, publish, split_floor, to_frame
from .test_maps import P, maps  # noqa: F401  (fixture)


def test_edges_of_faces_are_unique_and_skip_collapsed():
    F = np.array([[0, 1, 2], [2, 1, 3], [4, 4, 5]])
    E = edges_of(F)
    assert E.tolist() == [[0, 1], [0, 2], [1, 2], [1, 3], [2, 3], [4, 5]]   # 두 면이 나눈 1-2 는 한 번 · 4-4 는 버림
    assert edges_of(np.zeros((0, 3))).shape == (0, 2)


def test_split_floor_puts_floor_lines_last_and_counts_them():
    # 칸 (0.5 m) 마다 바닥: 왼쪽 칸 바닥 z 0, 오른쪽 칸 바닥 z 0.3 (높이 밀림). 2 · 5 만 그 칸 바닥 위 0.4 m
    V = np.array([[0.1, 0.1, 0.0], [0.2, 0.1, 0.02], [0.3, 0.1, 0.4], [1.1, 0.1, 0.3], [1.2, 0.1, 0.33], [1.3, 0.1, 0.7]])
    E, nf = split_floor(V, [[0, 1], [0, 2], [3, 4], [4, 5], [1, 3]])
    assert nf == 3 and E[-3:].tolist() == [[0, 1], [3, 4], [1, 3]] and E[:2].tolist() == [[0, 2], [4, 5]]
    data = encode(V, E, nf)
    assert np.frombuffer(data[4:16], '<u4').tolist() == [6, 5, 3]


def test_encode_header_and_body_match_what_the_server_and_web_read(tmp_path):
    V = np.array([[0, 0, 0], [1, 0, 0], [0, 1, .5]], float)
    T = np.eye(4); T[:3, 3] = [10, 20, 0]
    data = encode(to_frame(V, T), edges_of([[0, 1, 2]]))
    assert data[:4] == b'FHM1' and len(data) == 16 + 3 * 12 + 3 * 8
    assert np.frombuffer(data[4:16], '<u4').tolist() == [3, 3, 0]
    assert np.frombuffer(data[16:16 + 36], '<f4').reshape(3, 3)[2].tolist() == [10, 21, .5]
    out = live_dir(tmp_path, 'org', 'robot')
    publish(out, data, 1)
    path, meta = live_mesh_state(tmp_path, 'org', 'robot')
    assert path.read_bytes() == data
    assert meta['vertices'] == 3 and meta['lines'] == 3 and meta['faces'] == 1 and meta['frame'] == 'odom'
    assert not list(out.glob('.live*'))   # 임시 파일 남지 않음


def test_live_mesh_state_rejects_wrong_magic_length_or_empty(tmp_path):
    org, robot = uuid4(), uuid4()
    assert live_mesh_state(tmp_path, org, robot) is None
    d = live_dir(tmp_path, org, robot); d.mkdir(parents=True)
    good = encode(np.zeros((2, 3)), [[0, 1]])
    (d / 'live.mesh').write_bytes(b'XXXX' + good[4:])
    assert live_mesh_state(tmp_path, org, robot) is None             # 머리가 다름
    (d / 'live.mesh').write_bytes(good[:-1])
    assert live_mesh_state(tmp_path, org, robot) is None             # 길이가 머리 수와 다름
    (d / 'live.mesh').write_bytes(encode(np.zeros((2, 3)), np.zeros((0, 2))))
    assert live_mesh_state(tmp_path, org, robot) is None             # 선이 없음
    (d / 'live.mesh').write_bytes(good)
    assert live_mesh_state(tmp_path, org, robot)[1]['faces'] is None  # json 없으면 면 수 모름


def test_live_mesh_meta_and_body_for_a_readable_robot(maps, seeded):  # noqa: F811
    http, headers, files = maps
    robot = seeded['robots']['mine']
    assert http.get(f'{P}/robots/{robot}/live-mesh/meta', headers=headers).status_code == 404
    data = encode(np.array([[0, 0, 0], [1, 1, 0]]), [[0, 1]])
    publish(live_dir(files, seeded['org'], robot), data, 2)
    meta = http.get(f'{P}/robots/{robot}/live-mesh/meta', headers=headers)
    assert meta.status_code == 200, meta.text
    assert meta.json()['lines'] == 1 and meta.json()['faces'] == 2 and meta.json()['frame'] == 'odom'
    body = http.get(f'{P}/robots/{robot}/live-mesh', headers=headers)
    assert body.status_code == 200 and body.content == data
    assert body.headers['etag'] == '"' + meta.json()['version'] + '"'
    assert http.get(f'{P}/robots/{robot}/live-mesh').status_code == 401
    assert http.get(f'{P}/robots/{uuid4()}/live-mesh/meta', headers=headers).status_code == 404


def test_stale_or_stopped_worker_mesh_is_not_served(tmp_path):
    """Codex 12/06 막음 3: 작업자가 멈추면 (live-mesh.json 을 10 s 넘게 안 건드림) 없는 것으로 · 끝날 때 clear 가 지움"""
    import os, time
    from apps.server.fh_server.live_splat import MESH_STALE_S
    from apps.server.tools.mesh_live import alive, clear
    out = live_dir(tmp_path, 'org', 'robot')
    publish(out, encode(np.zeros((2, 3)), [[0, 1]]), 1)
    assert live_mesh_state(tmp_path, 'org', 'robot') is not None
    old = time.time() - MESH_STALE_S - 1
    for name in ('live.mesh', 'live-mesh.json'):
        os.utime(out / name, (old, old))
    assert live_mesh_state(tmp_path, 'org', 'robot') is None
    alive(out)                                                        # 입력이 살아 있으면 작업자가 1 초마다 건드림
    assert live_mesh_state(tmp_path, 'org', 'robot') is not None
    clear(out)
    assert not (out / 'live.mesh').exists() and live_mesh_state(tmp_path, 'org', 'robot') is None


def test_relay_inbox_to_worker_lidar_faces(tmp_path):
    """Codex 12/06 막음 1: 중계가 실기 라이다 (오돔 틀 · 자세) 를 inbox 에 쓰고 작업자가 읽어 6 면 가상 깊이로"""
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from apps.server.fh_server.drive_media import Relay as DriveMedia
    from apps.server.tools.mesh_live import lidar_faces, read_inbox
    y, z = np.meshgrid(np.linspace(-1, 1, 40), np.linspace(0, 1, 20))
    P = np.stack([np.full(y.size, 3.0), y.ravel() + 5, z.ravel()], 1).astype('<f4')   # 로봇 (1, 5, .3) 앞 2 m 벽
    msg = SimpleNamespace(epoch=3, captured_at=datetime.now(timezone.utc), pose=SimpleNamespace(model_dump=lambda: {'x': 1.0, 'y': 5.0, 'z': .3, 'yaw': 0.0}))
    me = SimpleNamespace(rt=SimpleNamespace(settings=SimpleNamespace(files_root=tmp_path)), mesh_written={})
    DriveMedia.mesh_inbox(me, 'rid', msg, P.tobytes())
    assert not (tmp_path / 'live-splat').exists()                     # 작업자가 없으면 (inbox 폴더 없음) 쓰지 않음
    (tmp_path / 'live-splat' / 'inbox').mkdir(parents=True)
    DriveMedia.mesh_inbox(me, 'rid', msg, P.tobytes())
    DriveMedia.mesh_inbox(me, 'rid', msg, b'')                        # 0.5 s 안의 다음 장은 건너뜀
    pose, Q, ep = read_inbox(tmp_path / 'live-splat' / 'inbox' / 'rid.pts')
    assert pose['x'] == 1.0 and np.allclose(Q, P) and ep == 3          # epoch 도 넘김 (재검수 막음 2: 바뀌면 작업자가 메시를 비움)
    faces = lidar_faces(Q, [pose['x'], pose['y'], pose['z']])
    assert len(faces) == 1                                            # +x 면 하나에만 점
    T, D = faces[0]
    assert np.allclose(T[:3, 3], [1, 5, .3]) and abs(np.median(D[D > 0]) - 2.0) < 0.05


def test_epoch_change_reaches_worker_inside_inbox_spacing_and_meta_carries_epoch(tmp_path):
    """Codex 12/06 셋째 재검수: epoch 1 판 127 ms 뒤 epoch 2 판 → 0.5 s 간격에 걸려 inbox 가 epoch 1 에 머물렀음. 새 epoch 첫 판은 바로 넘긴다"""
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from apps.server.fh_server.drive_media import Relay
    from apps.server.tools.mesh_live import read_inbox
    (tmp_path / 'live-splat' / 'inbox').mkdir(parents=True)
    me = SimpleNamespace(rt=SimpleNamespace(settings=SimpleNamespace(files_root=tmp_path)), mesh_written={})
    pts = np.zeros((30, 3), '<f4').tobytes()
    def frame(epoch, x):
        return SimpleNamespace(epoch=epoch, captured_at=datetime.now(timezone.utc), pose=SimpleNamespace(model_dump=lambda: {'x': x, 'y': 0., 'z': 0., 'yaw': 0.}))
    Relay.mesh_inbox(me, 'rid', frame(1, 0.), pts)
    Relay.mesh_inbox(me, 'rid', frame(1, 1.), pts)                    # 같은 epoch 0.5 s 안: 건너뜀
    assert read_inbox(tmp_path / 'live-splat/inbox/rid.pts')[2] == 1
    Relay.mesh_inbox(me, 'rid', frame(2, 2.), pts)                    # 새 epoch (127 ms 뒤): 바로
    pose, _, ep = read_inbox(tmp_path / 'live-splat/inbox/rid.pts')
    assert ep == 2 and pose['x'] == 2.
    out = live_dir(tmp_path, 'org', 'robot')
    publish(out, encode(np.zeros((2, 3)), [[0, 1]]), 1, 2)
    assert live_mesh_state(tmp_path, 'org', 'robot')[1]['epoch'] == 2   # 웹이 점 epoch 와 맞춰 봄

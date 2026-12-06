"""gs_live 작업자가 쓰는 .splat (32 B) 꼴과 갈아 끼우기: torch 없이 numpy 만으로."""
import json

import numpy as np

from apps.server.tools.gs_live import publish, to_splat
from apps.server.fh_server.live_splat import live_dir, live_state


def test_to_splat_packs_position_scale_color_alpha_rotation_most_opaque_first():
    means = np.array([[1, 2, 3], [4, 5, 6]], np.float32)
    log_scales = np.log(np.array([[.1, .2, .3], [.01, .01, .01]], np.float32))
    quats = np.array([[1, 0, 0, 0], [0, 0, 0, 2]], np.float32)            # 두 번째는 정규화 전
    opac = np.array([[0.], [10.]], np.float32)                             # 0.5 · 거의 1
    rgb = np.array([[0, 0, 0], [10, -10, 0]], np.float32)                  # 0.5 회색 · 빨강
    data = to_splat(means, log_scales, quats, opac, rgb)
    assert len(data) == 64
    rec = np.frombuffer(data, dtype=[('p', '<f4', 3), ('s', '<f4', 3), ('c', 'u1', 4), ('r', 'u1', 4)])
    # 크기 · 불투명이 큰 첫 번째(0.5 · 부피 큼)가 앞: 점수 = 알파 × 평균 크기
    assert rec['p'][0].tolist() == [1, 2, 3]
    assert np.allclose(rec['s'][0], [.1, .2, .3], atol=1e-6)
    assert rec['c'][0].tolist() == [128, 128, 128, 128]
    assert rec['c'][1].tolist()[:2] == [255, 0] and rec['c'][1][3] == 255
    assert rec['r'][0].tolist() == [255, 128, 128, 128] and rec['r'][1].tolist() == [128, 128, 128, 255]


def test_publish_replaces_whole_files_that_the_server_reads(tmp_path):
    out = live_dir(tmp_path, 'org', 'robot')
    publish(out, bytes(96), 3)
    path, meta = live_state(tmp_path, 'org', 'robot')
    assert path.read_bytes() == bytes(96) and meta['gaussians'] == 3 and meta['frame'] == 'odom'
    assert json.loads((out / 'live.json').read_text())['gaussians'] == 3
    assert sorted(p.name for p in out.iterdir()) == ['live.json', 'live.splat']   # 임시 파일이 남지 않음


def jpeg_bytes():
    import io
    from PIL import Image
    b = io.BytesIO()
    Image.new('RGB', (64, 48), (200, 30, 10)).save(b, 'JPEG')
    return b.getvalue()


def relay(tmp_path):
    from types import SimpleNamespace
    from apps.server.fh_server.drive_media import Relay
    me = SimpleNamespace(rt=SimpleNamespace(settings=SimpleNamespace(files_root=tmp_path)), mesh_written={}, gs_pose={}, gs_written={})
    return Relay, me


def video(at, jpeg):
    import base64
    from types import SimpleNamespace
    return SimpleNamespace(captured_at=at, source='d435i_rgb', width=64, height=48, jpeg=base64.b64encode(jpeg).decode())


def test_relay_keyframe_carries_jpeg_and_nearest_lidar_pose_only_when_worker_runs(tmp_path):
    """팀장 12/06 15:27: 실기 앞 카메라 + 라이다 오돔 자세 = 3DGS 키프레임. 작업자 (inbox 폴더) 가 없으면 아무것도 쓰지 않음"""
    from datetime import datetime, timedelta, timezone
    from apps.server.tools.gs_live import read_kf
    Relay, me = relay(tmp_path)
    t = datetime.now(timezone.utc)
    jp = jpeg_bytes()
    Relay.gs_inbox(me, 'rid', video(t, jp))                           # 자세 없음: 안 씀
    me.gs_pose['rid'] = t - timedelta(milliseconds=50), {'x': 1.0, 'y': 2.0, 'z': .3, 'yaw': .5}, 7
    Relay.gs_inbox(me, 'rid', video(t, jp))                           # inbox 폴더 없음: 안 씀
    assert not (tmp_path / 'live-splat').exists()
    (tmp_path / 'live-splat' / 'inbox').mkdir(parents=True)
    Relay.gs_inbox(me, 'rid', video(t, jp))
    head, rgb = read_kf(tmp_path / 'live-splat' / 'inbox' / 'rid.kf')
    assert head['pose'] == {'x': 1.0, 'y': 2.0, 'z': .3, 'yaw': .5} and head['epoch'] == 7 and head['source'] == 'd435i_rgb'
    assert rgb.shape == (48, 64, 3) and rgb[20, 30, 0] > 150
    assert sorted(p.name for p in (tmp_path / 'live-splat' / 'inbox').iterdir()) == ['rid.kf']   # 임시 파일 없음


def test_relay_keyframe_spacing_and_pose_gap(tmp_path):
    from datetime import datetime, timedelta, timezone
    Relay, me = relay(tmp_path)
    (tmp_path / 'live-splat' / 'inbox').mkdir(parents=True)
    t = datetime.now(timezone.utc)
    me.gs_pose['rid'] = t - timedelta(milliseconds=300), {'x': 0., 'y': 0., 'z': 0., 'yaw': 0.}, 1
    Relay.gs_inbox(me, 'rid', video(t, jpeg_bytes()))                 # 자세가 0.3 s 떨어짐 (> 0.2 s): 엉뚱한 자리에 붙지 않게 버림
    assert not (tmp_path / 'live-splat' / 'inbox' / 'rid.kf').exists()
    me.gs_pose['rid'] = t, {'x': 0., 'y': 0., 'z': 0., 'yaw': 0.}, 1
    Relay.gs_inbox(me, 'rid', video(t, jpeg_bytes()))
    first = (tmp_path / 'live-splat' / 'inbox' / 'rid.kf').stat().st_mtime_ns
    Relay.gs_inbox(me, 'rid', video(t, jpeg_bytes()))                 # 0.5 s 안 다음 장: 건너뜀
    assert (tmp_path / 'live-splat' / 'inbox' / 'rid.kf').stat().st_mtime_ns == first


def test_lidar_depth_projects_odom_points_into_camera():
    """라이다 점 (오돔 틀) → 카메라 깊이: 앞 2 m 벽은 2 m, 뒤 점은 버림, 같은 칸은 가까운 점"""
    from apps.server.tools.gs_live import camera_k, lidar_depth
    K, src = camera_k('d435i_rgb')
    assert src == (640, 480) and camera_k('go2_front') is None          # 내부값을 모르는 출처는 넣지 않음
    c2w = np.eye(4)                                                     # 카메라 = 원점, 광학 틀 (z 앞)
    y, x = np.meshgrid(np.linspace(-.5, .5, 30), np.linspace(-.6, .6, 30))
    wall = np.stack([x.ravel(), y.ravel(), np.full(x.size, 2.0)], 1)
    near = np.array([[0., 0., 1.0]])
    behind = np.array([[0., 0., -3.0]])
    D = lidar_depth(np.concatenate([wall, near, behind]), c2w, K, src)
    assert D.shape == (480, 640)
    assert abs(np.median(D[D > 0]) - 2.0) < 1e-6
    v, u = int(K[1, 2]), int(K[0, 2])
    assert abs(D[v, u] - 1.0) < 1e-6                                    # 가운데 칸은 1 m 점이 이김
    assert D[5, 5] == 0                                                 # 점이 없는 귀퉁이는 비움


def test_rgb_uplink_accepts_d435i_colour_and_go2_front_but_not_depth_source(tmp_path):
    """에이전트 D435iColor: rgb 는 D435i 컬러가 먼저, 끊기면 go2_front (팀장 12/06 17:04). 둘 다 받고 다른 출처는 막음"""
    import base64
    import pytest
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from apps.server.fh_server.drive_media import MediaReject, Relay
    sent = []
    me = SimpleNamespace(rt=SimpleNamespace(settings=SimpleNamespace(files_root=tmp_path), incidents=None, agents={}),
                         publishers={}, capture_fences={}, mesh_written={}, gs_pose={}, gs_written={},
                         publish=lambda key, header, payload=None: sent.append(header['source']))
    me.gs_inbox = lambda rid, msg: Relay.gs_inbox(me, rid, msg)
    rid = '6a3d0000-0000-4000-8000-000000000159'
    jp = jpeg_bytes()
    for seq, source in enumerate(('d435i_rgb', 'go2_front', 'go2_depth'), 1):
        header = dict(version='media/1', robot=rid, epoch=1, episode_id=None, channel='rgb', seq=seq,
                      captured_at=datetime.now(timezone.utc).isoformat(), t='media.video', source=source, frame='cam',
                      mime='image/jpeg', width=64, height=48, jpeg=base64.b64encode(jp).decode())
        if source == 'go2_depth':
            with pytest.raises(MediaReject):
                Relay.accept_frame(me, rid, 'rgb', header, None)
        else:
            me.publishers.clear()
            Relay.accept_frame(me, rid, 'rgb', header, None)
    assert sent == ['d435i_rgb', 'go2_front']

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

"""3DGS 학습기 입력: Point-LIO 판 지도 (8830 의 L1 · L2 기본 길) 결과 폴더도 읽는다 (12/06 0520 시험에서 graph.txt 없어 못 읽던 것)."""
import numpy as np

from apps.server.slam.train_splat import load_dump


def test_load_dump_reads_pointlio_folder_and_thins_the_seed(tmp_path):
    pts = np.arange(30, dtype='<f4').reshape(10, 3)
    pts[4] = np.nan
    pts.tofile(tmp_path / 'points.bin')
    (tmp_path / 'traj.txt').write_text('1.0 0 0 0 0 0 0 1\n1.2 0.1 0 0 0 0 0 1\n')
    points, traj = load_dump(tmp_path)
    assert points.shape == (9, 3) and np.isfinite(points).all() and traj.shape == (2, 8)
    few, _ = load_dump(tmp_path, seed_max=4)
    assert few.shape == (4, 3) and {tuple(p) for p in few} <= {tuple(p) for p in points}

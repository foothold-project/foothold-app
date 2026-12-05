"""Point-LIO map refinement inside the GLIM stage (12/05 otter): the refined map is used only when it is not worse,
and a missing, failing or worse refinement leaves the Point-LIO map in place without failing the job."""
import json

import pytest

from apps.server.fh_server import slam_post_job as J
from .test_slam_post import _pointlio_tool, _sqlite_bag, queued_job, room_points, tool


def _report(before, after):
    return {'metrics': {'pointlio': dict(zip(('revisit_within_5cm', 'start_end_xy_m'), before)),
                        'post': dict(zip(('revisit_within_5cm', 'start_end_xy_m'), after))}, 'loop_list': [{}, {}]}


@pytest.mark.parametrize('before, after, want', [
    ((0.0, 1.34), (0.86, 0.08), ('post', None)),                          # EDU L1 12/05
    ((0.38, 0.07), (0.06, 0.06), ('pointlio', 'REFINE_OVERLAP_DROPPED')),  # HESAI with floor fit
    ((0.39, 7.42), (0.33, 7.01), ('post', None)),                          # 6F: small drop kept
    ((0.30, 0.10), (0.30, 0.50), ('pointlio', 'REFINE_START_END_GREW')),
    ((0.30, float('nan')), (0.30, 0.1), ('pointlio', 'REFINE_REPORT_INVALID')),
])
def test_refine_choice(before, after, want):
    from apps.server.fh_server import slam_worker as W
    assert W.refine_choice(_report(before, after)) == want
    assert W.refine_choice({}) == ('pointlio', 'REFINE_REPORT_INVALID')


def _refine_tool(tmp_path, np, report, shift=0.0, fail=False):
    pts = room_points(np)
    pts[:, 0] += shift
    pts.astype('<f4').tofile(tmp_path / 'refined.bin')
    traj = np.c_[1795033208 + np.arange(16) * 0.2, np.linspace(-1.5, 1.5, 16) + shift, np.zeros(16), np.full(16, 0.3), np.zeros((16, 3)), np.ones(16)]
    np.savetxt(tmp_path / 'refined_traj.txt', traj, fmt='%.6f')
    (tmp_path / 'report.json').write_text(json.dumps(report))
    return tool(tmp_path, 'fake_refine.py', f'''
        import json, shutil, sys
        from pathlib import Path
        scans, out = sys.argv[1:3]
        assert scans.endswith('scans.npz') and Path(scans).is_file()
        (Path({str(tmp_path)!r}) / 'refine_argv.json').write_text(json.dumps(sys.argv[1:]))
        if {fail!r}:
            raise SystemExit(3)
        Path(out).mkdir(parents=True)
        shutil.copy({str(tmp_path / 'refined.bin')!r}, Path(out) / 'points.bin')
        shutil.copy({str(tmp_path / 'refined_traj.txt')!r}, Path(out) / 'traj.txt')
        shutil.copy({str(tmp_path / 'report.json')!r}, Path(out) / 'refine.json')
    ''')


def _with_scans(cmd, tmp_path):
    """The fake Point-LIO tool plus the scans.npz that pointlio_post place writes."""
    return tool(tmp_path, 'fake_pointlio_scans.py', f'''
        import subprocess, sys
        from pathlib import Path
        subprocess.check_call({cmd!r}.split() + sys.argv[1:])
        (Path(sys.argv[3]) / 'scans.npz').write_bytes(b'npz')
    ''')


@pytest.mark.parametrize('case', ['better', 'worse', 'fails', 'off'])
def test_refine_stage_uses_the_refined_map_only_when_not_worse(tmp_path, monkeypatch, case):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    monkeypatch.setenv('FH_SLAM_POINTLIO_CMD', _with_scans(_pointlio_tool(tmp_path, np), tmp_path))
    monkeypatch.delenv('FH_SLAM_SPLAT_CMD', raising=False)
    report = _report((0.0, 1.34), (0.86, 0.08)) if case != 'worse' else _report((0.38, 0.07), (0.06, 0.06))
    if case == 'off':
        monkeypatch.delenv('FH_SLAM_REFINE_CMD', raising=False)
    else:
        monkeypatch.setenv('FH_SLAM_REFINE_CMD', _refine_tool(tmp_path, np, report, shift=5.0, fail=case == 'fails'))
    _sqlite_bag(tmp_path / 'src', [0.3] * 30)
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': (tmp_path / 'src' / 'bag_0.db3').read_bytes()})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE' and job['stages']['GLIM'] == 'DONE', job
    used = case == 'better'
    assert job['refine']['used'] is used
    assert job['refine']['reason'] == {'better': None, 'worse': 'REFINE_OVERLAP_DROPPED', 'fails': 'REFINE_FAILED',
                                       'off': 'REFINE_NOT_CONFIGURED'}[case]
    if case != 'off':
        assert json.loads((tmp_path / 'refine_argv.json').read_text())[1].endswith('work/refine')
    # The refined room is 5 m along x: the top view origin tells which map was published.
    meta = json.loads((folder / 'out' / 'topview.json').read_text())
    assert (meta['origin'][0] > 1.0) is used, meta['origin']


def test_glb_carries_points_and_a_switchable_surface():
    """Map tab 3D: one GLB, node slam_points and node slam_mesh (indexed triangles), and plain points without a mesh."""
    np = pytest.importorskip('numpy')
    import struct
    from apps.server.fh_server import slam_worker as W
    from apps.server.fh_server.maps import check_glb
    pts = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 1]], np.float32)
    mesh = (pts.copy(), np.array([[0, 1, 2]], np.uint32), np.full((3, 3), 9, np.uint8))
    for m, names in ((None, ['slam_points']), (mesh, ['slam_points', 'slam_mesh'])):
        glb = W.glb_points(pts, np.zeros((3, 3), np.uint8), m)
        check_glb(glb)
        size = struct.unpack('<I', glb[12:16])[0]
        gltf = json.loads(glb[20:20 + size])
        assert [n['name'] for n in gltf['nodes']] == names
        blob_len = struct.unpack('<I', glb[20 + size:24 + size])[0]
        assert gltf['buffers'][0]['byteLength'] == blob_len and blob_len % 4 == 0
        for view in gltf['bufferViews']:
            assert view['byteOffset'] % 4 == 0 and view['byteOffset'] + view['byteLength'] <= blob_len
    assert gltf['meshes'][1]['primitives'][0]['mode'] == 4 and gltf['accessors'][4]['count'] == 3


def test_load_mesh_refuses_broken_faces(tmp_path):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    v = np.zeros((3, 3), np.float32)
    np.savez(tmp_path / 'mesh.npz', vertices=v, faces=np.array([[0, 1, 5]], np.uint32))
    assert W.load_mesh(tmp_path, 0.0) is None
    np.savez(tmp_path / 'mesh.npz', vertices=v, faces=np.array([[0, 1, 2]], np.uint32))
    assert W.load_mesh(tmp_path, 0.0)[2].shape == (3, 3)
    assert W.load_mesh(tmp_path / 'none', 0.0) is None

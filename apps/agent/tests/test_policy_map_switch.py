"""START F 후보 1 (Gamp3s2 m250) 묶음: SHA 확인 · 시험 벡터 재생 (parity.json 허용치) · 지도 켬/끔 전환 때 순환 상태 넘기기.

묶음은 저장소에 없다. FH_START_F_SRC (기본 ai-lx01 /home/jay/data/foothold/app_freeze_F_1126/start-F-Gamp3s2-m250-app) 가 있을 때만 돈다.
전환 규칙 (lead-lx 11/29 06:05): h_prop · h_terr 를 그대로 넘기고 first_after_reset 을 올리지 않는다. 끔에서 켬으로 가기 전에
map_off 에 새 깊이 (depth_tick 참) 를 3 초 넣어 지도를 채운다. 아래 시험이 그 근거 (같은 입력을 이어 돌린 결과와 비교).
"""
import json
import os
import shutil
from pathlib import Path

import numpy as np
import pytest

from foothold_agent.policy import start

BUNDLE = Path(os.environ.get('FH_START_F_SRC', '/home/jay/data/foothold/app_freeze_F_1126/start-F-Gamp3s2-m250-app'))
F_SHA = {'start-F-Gamp3s2-m250_map_on.onnx': 'b1437db3f03f4144776f2b78617ef9e48f1915f43ed3c20e49f000c1fb0a6da1',
         'start-F-Gamp3s2-m250_map_off.onnx': 'd2b1c4ed775d9be57bd3bf21ec7964ccc3cd647cac35936b3ff86a3c776c99cf'}
needs_bundle = pytest.mark.skipif(not (BUNDLE / 'parity.json').exists(), reason='START F 후보 1 묶음 없음')


def test_canon_table_names_candidate_one():
    for name, sha in F_SHA.items():
        assert start.MODEL_SHA256[name] == sha


def test_model_path_rejects_empty_and_mixed_bundles(tmp_path):
    with pytest.raises(ValueError):
        start.model_path(tmp_path, 'off')
    (tmp_path / 'start-m15500_map_off.onnx').write_bytes(b'x')
    (tmp_path / 'start-F-Gamp3s2-m250_map_off.onnx').write_bytes(b'x')
    with pytest.raises(ValueError):
        start.model_path(tmp_path, 'off')


@needs_bundle
def test_loaded_models_match_sha_and_tampered_model_is_refused(tmp_path):
    pytest.importorskip('onnxruntime')
    for mode, name in (('reconstruction', 'start-F-Gamp3s2-m250_map_on.onnx'), ('off', 'start-F-Gamp3s2-m250_map_off.onnx')):
        assert start.file_sha256(BUNDLE / name) == F_SHA[name]
        start.StartPolicy(BUNDLE, mode)
    bad = tmp_path / 'start-F-Gamp3s2-m250_map_off.onnx'
    shutil.copyfile(BUNDLE / bad.name, bad)
    with open(bad, 'r+b') as f:
        f.seek(-1, 2)
        last = f.read(1)
        f.seek(-1, 2)
        f.write(bytes([last[0] ^ 1]))
    with pytest.raises(ValueError, match='SHA-256'):
        start.StartPolicy(tmp_path, 'off')


@needs_bundle
@pytest.mark.parametrize('mode', ['reconstruction', 'off', 'gt'])
def test_vectors_within_parity_tolerance(mode):
    pytest.importorskip('onnxruntime')
    from foothold_agent.policy.bench import vector_check
    tolerance = json.loads((BUNDLE / 'parity.json').read_text())['real']['tolerance']
    result = vector_check(BUNDLE, mode)
    assert result['pass'] and result['action_max_err'] <= tolerance, result


def _sessions():
    ort = pytest.importorskip('onnxruntime')
    so = ort.SessionOptions()
    so.intra_op_num_threads = 2
    return (ort.InferenceSession(str(BUNDLE / 'start-F-Gamp3s2-m250_map_on.onnx'), so),
            ort.InferenceSession(str(BUNDLE / 'start-F-Gamp3s2-m250_map_off.onnx'), so))


def _roll(on, off, feeds, mode_of, depth_of):
    """GRU 상태를 되먹이며 돌린다. 전환 때도 h_prop · h_terr 를 그대로 넘기고 first_after_reset 은 0 번 스텝에만."""
    hp = np.zeros((1, 128), np.float32)
    ht = hp.copy()
    actions, states = [], []
    for i, feed in enumerate(feeds):
        f = dict(feed)
        f['h_prop'], f['h_terr'], f['first_after_reset'] = hp, ht, np.array([i == 0])
        f['depth_tick'] = np.array([i % start.DEPTH_EVERY == 0])
        if not depth_of(i):
            f['depth2'] = np.zeros_like(f['depth2'])
        states.append((hp, ht))
        a, hp, ht, _ = (on if mode_of(i) == 'on' else off).run(None, f)
        actions.append(a.ravel())
    return np.array(actions), states


def _feeds(steps):
    on, _ = _sessions()
    names = [i.name for i in on.get_inputs()]
    v = np.load(BUNDLE / 'test_vectors_flat20_reconstruction.npz')
    return [{n: v[f'step{k % 20:02d}_{n}'] for n in names} for k in range(steps)]


@needs_bundle
def test_map_off_action_ignores_depth():
    on, off = _sessions()
    feeds = _feeds(20)
    with_depth, _ = _roll(on, off, feeds, lambda i: 'off', lambda i: True)
    without, _ = _roll(on, off, feeds, lambda i: 'off', lambda i: False)
    assert np.abs(with_depth - without).max() == 0


@needs_bundle
def test_on_to_off_carry_equals_off_from_start():
    on, off = _sessions()
    feeds = _feeds(20)
    off_only, _ = _roll(on, off, feeds, lambda i: 'off', lambda i: True)
    switched, _ = _roll(on, off, feeds, lambda i: 'on' if i < 10 else 'off', lambda i: True)
    assert np.abs(switched[10:] - off_only[10:]).max() == 0


@needs_bundle
def test_off_filled_with_depth_then_on_equals_on_from_start():
    on, off = _sessions()
    feeds = _feeds(20)
    on_only, on_states = _roll(on, off, feeds, lambda i: 'on', lambda i: True)
    switched, states = _roll(on, off, feeds, lambda i: 'off' if i < 10 else 'on', lambda i: True)
    # map_off 가 깊이를 받으면 h_prop · h_terr 가 map_on 과 같은 값으로 이어진다
    for (a, b), (c, d) in zip(states, on_states):
        assert np.array_equal(a, c) and np.array_equal(b, d)
    assert np.abs(switched[10:] - on_only[10:]).max() == 0


@needs_bundle
def test_three_second_fill_converges_after_depth_loss():
    """깊이 없이 5 초 (끔) 뒤 3 초 채움 → 켬. 처음부터 켬과 행동 차이 0.1 아래 (행동 단위, 목표각 0.025 rad)."""
    on, off = _sessions()
    feeds = _feeds(400)
    on_only, _ = _roll(on, off, feeds, lambda i: 'on', lambda i: True)
    gaps = {}
    for fill in (50, 150):
        switch = 400 - 50
        got, _ = _roll(on, off, feeds, lambda i: 'off' if i < switch else 'on', lambda i: i >= switch - fill)
        gaps[fill] = float(np.abs(got[switch:] - on_only[switch:]).max())
    assert gaps[150] < .1, gaps

"""따라와 8 차 막음 (VERIFY-FOLLOWME8-CODEX) 재현: 같은 사람 박스 2 px · 음성 cmd 출처 표시."""
import cv2
import numpy as np
import pytest

from apps.contracts.models import AgentCommand
from apps.server.fh_server.agent_voice import voice_mark
from apps.server.fh_server.detect_worker import PersonTracks
from apps.server.fh_server.leases import Effect

cv2.setNumThreads(1)


def spec(seed):
    rng = np.random.default_rng(seed)
    texture = rng.integers(23, 235, (155, 112, 3), dtype=np.uint8)
    base = np.array([45, 105, 175]) + rng.integers(-20, 21, 3)
    stripe = np.array([171, 65, 39]) + rng.integers(-20, 21, 3)
    return texture, base, stripe, int(rng.integers(4, 11)), int(rng.integers(81, 98))


def picture(person, center, change='same'):
    texture, base, stripe, period, quality = person
    pic = np.full((360, 640, 3), 31, dtype=np.uint8)
    pic[102:257, center-56:center+56] = texture
    yy, _ = np.indices((57, 34))
    mask = (yy + (period // 2 if change == 'phase' else 0)) // period % 2 == 0
    pic[52:109, center-17:center+17] = np.where(mask[..., None], base, stripe)
    ok, jpg = cv2.imencode('.jpg', pic, [cv2.IMWRITE_JPEG_QUALITY, quality])
    assert ok
    return cv2.imdecode(jpg, cv2.IMREAD_COLOR)


def box(center, dy=0, depth=3.1):
    return dict(x0=(center-56)/640, y0=(40+dy)/360, x1=(center+56)/640, y1=(330+dy)/360,
                m=depth, label='사람', score=.99)


@pytest.mark.parametrize('seed', range(73060, 73072))
def test_same_person_keeps_track_when_box_drops_two_pixels(seed):
    # 8 차: 박스 위 · 아래만 2 px 내려가도 상단 무늬 위상이 달라 보여 8 초 뒤 PERSON_LOST.
    person, tracks, key = spec(seed), PersonTracks(cv2, np), ('t', 'go2_front', 1)
    first = box(320)
    tracks.update(key, 1., picture(person, 320), [first])
    assert first.get('track')
    kept = []
    for i in range(1, 12):
        center = 320 + 3 * min(i, 6)
        b = box(center, dy=2, depth=3.1 + .025 * i)
        tracks.update(key, 1. + .08 * i, picture(person, center), [b])
        kept.append(b.get('track') == first['track'])
    assert sum(kept) >= len(kept) - 1, kept


@pytest.mark.parametrize('seed', range(73060, 73072))
def test_phase_swap_with_box_jitter_is_still_a_different_person(seed):
    person, tracks, key = spec(seed), PersonTracks(cv2, np), ('t', 'go2_front', 1)
    first = box(320)
    tracks.update(key, 1., picture(person, 320), [first])
    swapped = box(323, dy=2)
    tracks.update(key, 1.08, picture(person, 323, 'phase'), [swapped])
    assert swapped.get('track') != first['track']


def test_voice_cmds_name_their_origin():
    rid, lease = 'r', '095063e7-fb57-4568-9c9e-cc4166466034'
    fence = '2b7c3c43-7f62-4d7a-a43e-35e1a5c0f6a1'
    turn = voice_mark([Effect('agent', rid, dict(t='cmd', lease_id=lease, seq=3, axes=[0, 0, .5]))],
                      voice='follow', follow_fence=fence)
    drive = voice_mark([Effect('agent', rid, dict(t='cmd', lease_id=lease, seq=4, axes=[.3, 0, 0]))], voice='drive')
    t_server = '2026-12-06T01:16:25.284262Z'
    assert AgentCommand.model_validate({**turn[0].body, 't_server': t_server}).follow_fence is not None
    assert AgentCommand.model_validate({**drive[0].body, 't_server': t_server}).voice == 'drive'
    assert 'voice' not in AgentCommand(lease_id=lease, seq=1, axes=[0, 0, 0], t_server=t_server).model_dump(mode='json')

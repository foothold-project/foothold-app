"""배관 층 L-A · L-C 승인 표 맞춤: 계단 아래 두 지점과 걷기 전환을 빼고 쉼판에서 시작 · 끝 (배터리 기록은 끝 쉼판으로)."""
import pytest

from apps.server.tools import overseas_1203 as P

STEPS = {'start': [{'action': 'GAIT_SWITCH', 'params': {'gait': 'start'}}],
         'ame2': [{'action': 'GAIT_SWITCH', 'params': {'gait': 'ame2'}}],
         'battery': [{'action': 'SENSOR_LOG', 'params': {'device': 'battery', 'seconds': 30}}],
         'confirm': [{'action': 'OPERATOR_CONFIRM', 'params': {'prompt': 'x'}}], 'move': []}


def pt(x, mission, name=None):
    return dict(floor_id='f', map_version_id='m', x=x, y=-62.82, yaw=0., name=name, mission_id=mission,
                mission_version=1, waypoint_ref=None)


def steps(p):
    return STEPS[p['mission_id']]


def l_c():
    return [pt(301.5, 'start'), pt(312.6, 'ame2'), pt(323.75, 'start'), pt(458., 'confirm'), pt(323.75, 'ame2'),
            pt(312.6, 'start'), pt(301.5, 'battery')]


def test_drops_stairs_and_gait_switches():
    out = P.aligned(l_c(), steps, ('move', 1))
    assert [(p['x'], p['mission_id']) for p in out] == [(323.75, 'move'), (458., 'confirm'), (323.75, 'battery')]
    assert not any(s['action'] == 'GAIT_SWITCH' for p in out for s in steps(p))


def test_stops_on_already_aligned_or_gait_left_in_middle():
    with pytest.raises(P.Stop):
        P.aligned(P.aligned(l_c(), steps, ('move', 1)), steps, ('move', 1))
    bad = l_c()
    bad[3] = pt(458., 'ame2')
    with pytest.raises(P.Stop):
        P.aligned(bad, steps, ('move', 1))


def test_l_a_keeps_only_the_approved_stretch():
    """mai 15:43: 592.25 동쪽 (ln-35 · rk-02 · rk-03, 덱 끝 1129.5) 은 승인 표 밖. 591.5 왕복의 같은 자리 두 지점은 하나로."""
    pts = [pt(301.5, 'start'), pt(312.6, 'ame2'), pt(323.75, 'start'), pt(458., 'confirm'), pt(591.5, 'move'),
           pt(610.5, 'confirm'), pt(1129.5, 'confirm'), pt(610.5, 'move'), pt(591.5, 'move'), pt(323.75, 'ame2'),
           pt(312.6, 'start'), pt(301.5, 'battery')]
    out = P.aligned(pts, steps, ('move', 1))
    assert [(p['x'], p['mission_id']) for p in out] == [(323.75, 'move'), (458., 'confirm'), (591.5, 'move'),
                                                        (323.75, 'battery')]



def test_deck_start_only_for_aligned_pipe_scenarios():
    """Codex pipefish 반려: 7 m 출발은 맞춘 L-A · L-C 의 쉼판 출발에만. L-B (땅 301.5) · 맞추기 전 판 · 다른 지도는 월드 바닥."""
    from apps.server.tools.s30_field_history import start_floor

    def spec(name, x):
        return dict(scenario=dict(name=name), spawn=(x, -62.82, 0.))
    assert start_floor(spec('L-A 배관대', 323.75), 0.) == 7.
    assert start_floor(spec('L-C 야간', 323.76), 0.) == 7.
    assert start_floor(spec('L-B 계기', 301.5), 0.) == 0.
    assert start_floor(spec('L-A 배관대', 301.5), 0.) == 0.   # v1 (계단 아래 출발)
    assert start_floor(spec('R-A 지붕', 323.75), 0.) == 0.


def test_photo_camera_stands_on_the_robots_level():
    """팀장 12/03: 예행 사진 카메라는 층 floor_z 가 아니라 그 순간 로봇 z. 땅 (0.32~0.35) → 0.0, 덱 (7.33) → 7.0."""
    from apps.server.tools.s30_field_history import camera_floor
    assert [camera_floor(z) for z in (0.32, 0.33, 0.35, 7.33, 7.29)] == [0., 0., 0., 7., 7.]
    assert str(camera_floor(0.32)) == '0.0'   # no -0.0 in the photo key

"""로봇별 속도 상한 (서버 t='limits', S19 · D22): 적용 출력의 몸통 평면 속도 |(vx, vy)| 만 자른다.

방향은 그대로 (후진 · 옆 · 대각선 축을 막지 않음), 돌기 wz 는 건드리지 않는다. null 이면 그대로.
가짜 sink 만. 로봇 · 시뮬 자식 · 네트워크 없음.
"""
import math

import pytest

from foothold_agent.safety.core import Z, cap_planar
from test_link_session import Harness
from test_server_teleop_relay import close, rig, server_cmd, server_lease


def speed(v):
    return math.hypot(v[0], v[1])


def test_cap_planar_keeps_direction_and_turn():
    assert cap_planar((1.5, 0., 1.2), None) == (1.5, 0., 1.2)
    assert cap_planar((.5, 0., 0.), .8) == (.5, 0., 0.)          # under the cap: unchanged
    assert cap_planar((1.5, 0., 1.2), .8) == pytest.approx((.8, 0., 1.2))
    assert cap_planar((-1.5, 0., -1.2), .8) == pytest.approx((-.8, 0., -1.2))  # reverse still moves
    assert cap_planar((0., -.5, 0.), .3) == pytest.approx((0., -.3, 0.))     # side still moves
    diagonal = cap_planar((1.2, .5, .4), .65)
    assert speed(diagonal) == pytest.approx(.65)
    assert diagonal[1] / diagonal[0] == pytest.approx(.5 / 1.2) and diagonal[2] == .4
    assert cap_planar((0., 0., 2.5), .1) == (0., 0., 2.5)          # turn in place untouched
    assert cap_planar(Z, .1) == Z


def test_session_limits_frame_caps_applied_and_null_restores():
    h = Harness()                       # default projection: full forward = (0.6, 0, 0)
    h.s.receive({'t': 'limits', 'max_speed_mps': .4})
    h.state()
    h.cmd([1, 0, 0])
    assert h.s.tick().motion[-1].velocity == pytest.approx((.4, 0., 0.))
    h.s.receive({'t': 'limits', 'max_speed_mps': None})
    h.state()
    h.cmd([1, 0, 0])
    assert h.s.tick().motion[-1].velocity == (.6, 0, 0)


@pytest.mark.parametrize('bad', [0, -1, 1.6, 'fast', True, float('nan'), float('inf')])
def test_invalid_limits_frame_keeps_the_previous_cap(bad):
    h = Harness()
    h.s.receive({'t': 'limits', 'max_speed_mps': .4})
    h.s.receive({'t': 'limits', 'max_speed_mps': bad})
    h.s.receive({'t': 'limits'})
    h.state()
    h.cmd([1, 0, 0])
    assert h.s.tick().motion[-1].velocity == pytest.approx((.4, 0., 0.))


def test_simulation_hub_path_caps_server_si_and_ack():
    """MuJoCo agent with a run config (mujoco_bridge build_hub: Observer + simulation Hub)."""
    h = rig()
    try:
        server_lease(h)
        assert server_cmd(h, Z) == list(Z)
        assert server_cmd(h, [1.5, 0, 1.2]) == [1.5, 0, 1.2]     # no cap yet: policy limits only
        h.observer.receive({'t': 'limits', 'max_speed_mps': .8})
        assert server_cmd(h, [1.5, 0, 1.2]) == pytest.approx([.8, 0, 1.2])
        assert server_cmd(h, [-1.5, 0, 0]) == pytest.approx([-.8, 0, 0])
        assert server_cmd(h, [0, -.5, 0]) == [0, -.5, 0]          # under the cap
        out = server_cmd(h, [1.2, .5, -.6])
        assert speed(out) == pytest.approx(.8) and out[2] == -.6
        h.observer.receive({'t': 'limits', 'max_speed_mps': None})
        assert server_cmd(h, [1.5, 0, 1.2]) == [1.5, 0, 1.2]
    finally:
        close(h)


def test_huge_integer_cap_is_refused_without_raising():
    # Codex b6f0d537 P3: a JSON integer past float range must not raise OverflowError out of the reader.
    from foothold_agent.safety.core import speed_cap
    assert speed_cap(10 ** 400) == (False, None)
    assert speed_cap(-10 ** 400) == (False, None)
    assert speed_cap(float('nan')) == (False, None)
    assert speed_cap(1) == (True, 1.0)

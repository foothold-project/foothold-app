"""HiPAN 추론기 (policy/hipan.py): 관측 칸 · 지도 자르기 · 명령 자르기 · 부목표 · 따라가기 · 되돌아감 까닭."""
import math

import pytest

np = pytest.importorskip('numpy')
from foothold_agent.mujoco_bridge.route import OccupancyMap  # noqa: E402
from foothold_agent.policy import hipan  # noqa: E402


def wall_map(wall_x=2.0):
    """10 x 4 m, 0.1 m 칸, x = wall_x 에 세로 벽 하나 (원점 0,0)."""
    w, h = 100, 40
    px = bytearray([254] * (w * h))
    c = int(wall_x / .1)
    for r in range(h):
        px[r * w + c] = 0
    return OccupancyMap(w, h, .1, (0., 0.), bytes(px))


NAV = dict(obs45=[0.] * 45, lin_b=[0., 0., 0.], base_height=.3)


def test_crop_sees_wall_ahead_and_floor_below():
    g = hipan.HeightGrid(wall_map(2.0))
    occ, elev = g.crop(1.5, 2.0, .32, 0.)
    # 몸 셀 x=3 (0 m), 벽은 앞 0.5 m = 셀 8 (칸 중심 0.5 m), 몸 높이 줄 (z 셀 3)
    assert occ[8, 5, 3] and not occ[3, 5, 3] and not occ[7, 5, 3]
    assert not occ[3, 5, 0] and hipan.HeightGrid(wall_map(2.0)).crop(1.5, 2.0, .25, 0.)[0][3, 5, 0]   # 몸 아래 0.3 m: 바닥 위 · 바닥 속
    assert elev[10, 10] == pytest.approx(-.32, abs=1e-6)   # 바닥 0 - 몸 높이
    assert elev[15, 10] == pytest.approx(min(hipan.WALL_H, .32 + hipan.Z_CAP) - .32, abs=.11)


def test_crop_turns_with_body_yaw():
    g = hipan.HeightGrid(wall_map(2.0))
    occ, _ = g.crop(1.65, 1.5, .32, math.pi / 2)           # 벽을 따라 북쪽을 봄: 벽은 몸 오른쪽 0.4 m (y 음 = 셀 1)
    assert not occ[8, 5, 3] and occ[3, 1, 3] and not occ[3, 9, 3]


def test_observation_layout():
    g = hipan.HeightGrid(wall_map())
    nav = dict(NAV, obs45=list(range(45)), lin_b=[.1, .2, .3])
    o = hipan.observation(g, nav, (1., 1., 0.), [.4, .0, .1], (3., 1.))
    assert o.shape == (1, 2401)
    assert o[0, 44] == 44 and list(o[0, 45:48]) == pytest.approx([.4, 0, .1])
    assert list(o[0, 48:54]) == pytest.approx([.1, .2, .3, 0, 1, 2])           # x_m = 선속도 · 각속도 (o45 앞 3)
    assert list(o[0, 54:56]) == pytest.approx([2., 0.])                       # 부목표 몸 틀


def test_observation_puts_v_des_after_subgoal_for_e_m5750():
    """E m5750 (HIPAN_VDES_OBS=1): 부목표 뒤 56 번 칸에 v_des, 나머지는 한 칸씩 밀린다 (2,402)."""
    g = hipan.HeightGrid(wall_map())
    nav = dict(NAV, obs45=list(range(45)), lin_b=[.1, .2, .3])
    base = hipan.observation(g, nav, (1., 1., 0.), [.4, .0, .1], (3., 1.))
    o = hipan.observation(g, nav, (1., 1., 0.), [.4, .0, .1], (3., 1.), hipan.v_des())
    assert o.shape == (1, 2402) and o[0, 56] == pytest.approx(.65) and hipan.v_des() == .65
    assert np.array_equal(o[0, :56], base[0, :56]) and np.array_equal(o[0, 57:], base[0, 56:])


class Spy:
    def __init__(self, v_des):
        self.v_des, self.width = v_des, 2401 + v_des
        self.seen = []

    def __call__(self, obs):
        self.seen.append(obs.shape[1])
        return np.zeros((1, 3), np.float32)


@pytest.mark.parametrize('v_des, width', [(True, 2402), (False, 2401)])
def test_follower_feeds_the_width_its_actor_wants(v_des, width):
    spy = Spy(v_des)
    f = hipan.HipanFollower(spy, hipan.HeightGrid(wall_map()), lambda: dict(NAV))
    f.start([(1.6, 1.)], (1., 1.))
    f.tick((1., 1., 0.), dt=.1)
    assert spy.seen == [width]


def test_clip_command_matches_training_box():
    assert hipan.clip_command([3., -2., 9.]) == [1.0, -0.8, 1.5]
    assert hipan.clip_command([.02, .01, .02]) == [0., 0., 0.]


def test_path_subgoals_spacing():
    subs = hipan.path_subgoals((0., 0.), [(10., 0.)], d=3.)
    assert [round(p[0], 6) for p in subs] == [3., 6., 9., 10.]


class Toward:
    """가짜 망: 부목표 쪽으로 0.5 m/s (관측 54:56 = 몸 틀 부목표)."""
    kind = 'fake'

    def __call__(self, obs):
        d = obs[0, 54:56]
        n = float(np.hypot(*d)) or 1.
        return np.array([[.5 * d[0] / n, .5 * d[1] / n, 0.]], np.float32)


def test_follower_arrives_with_fake_actor():
    f = hipan.HipanFollower(Toward(), hipan.HeightGrid(wall_map(9.5)), lambda: NAV)
    assert f.start([(4., 2.), (6., 2.)], (1., 2.))
    x, y, ticks = 1., 2., 0
    for _ in range(2000):
        out = f.tick((x, y, 0.), dt=.02)
        if out[0] == 'done':
            break
        x, y = x + out[1][0] * .02, y + out[1][1] * .02
    assert out == ('done', 'ARRIVED') and f.ticks >= 40 and math.hypot(x - 6, y - 2) <= hipan.GOAL_REACH


def test_follower_says_obs_missing_for_fallback():
    f = hipan.HipanFollower(Toward(), hipan.HeightGrid(wall_map(9.5)), lambda: None)
    f.start([(6., 2.)], (1., 2.))
    assert f.tick((1., 2., 0.), dt=.02) == ('done', 'HIPAN_OBS')


def test_follower_stall_gives_up():
    still = lambda obs: np.zeros((1, 3), np.float32)
    f = hipan.HipanFollower(still, hipan.HeightGrid(wall_map(9.5)), lambda: NAV)
    f.start([(6., 2.)], (1., 2.))
    outs = [f.tick((1., 2., 0.), dt=.02) for _ in range(int(hipan.STALL_S / .02) + 20)]
    assert ('done', 'HIPAN_STALL') in outs and all(o[1] == [0., 0., 0.] for o in outs[:outs.index(('done', 'HIPAN_STALL'))])


def test_nav_state_reads_child_line():
    raw = dict(base_height=.3, hipan=dict(obs45=[0] * 45, lin_b=[0, 0, 0]))
    assert hipan.nav_state(raw)['base_height'] == .3
    assert hipan.nav_state(dict(base_height=.3)) is None
    assert hipan.nav_state(dict(raw, hipan=dict(obs45=[0] * 44, lin_b=[0, 0, 0]))) is None


def test_numpy_conv_matches_direct_sum():
    a = hipan.Actor.__new__(hipan.Actor)
    a.np = np
    rng = np.random.default_rng(0)
    x, w, b = rng.normal(size=(1, 1, 5, 4)), rng.normal(size=(2, 1, 3, 3)), rng.normal(size=2)
    out = a._conv(x, w, b)
    xp = np.pad(x, [(0, 0), (0, 0), (1, 1), (1, 1)])
    ref = np.array([[[[np.sum(xp[0, 0, 2 * i:2 * i + 3, 2 * j:2 * j + 3] * w[o, 0]) + b[o]
                       for j in range(2)] for i in range(3)] for o in range(2)]])
    assert out.shape == ref.shape and np.allclose(out, ref)

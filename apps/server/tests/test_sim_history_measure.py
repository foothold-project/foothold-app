"""S4 measure(): alert / failure rules over a stepped state stream (fake kinematic body, no MuJoCo).
The real stream is apps/simagent/lockstep.mjs (tests/lockstep.test.mjs)."""
import hashlib
import math
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

# The tool drives the agent's own route code; the server suite runs without apps/agent on its path.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'agent'))
from apps.server.tools import sim_history as T  # noqa: E402
from foothold_agent.mujoco_bridge.route import Follower  # noqa: E402


class Body:
    """Unicycle with optional sideways drift, battery drain per second and a fall time.
    carried: while drifting the body is pushed sideways and ignores commands (a slip the follower cannot fight;
    the S8 375110e8 follower corrects ordinary drift before the body is 1.5 m off)."""

    def __init__(self, *, drift=0., drift_until=1e9, drain=.01, soc=50., fall_at=None, stuck=False, carried=False):
        self.s = dict(sim_t=0., x=0., y=0., z=.32, yaw=0., wxyz=[1., 0., 0., 0.], fallen=False,
                      battery_soc=soc, joint_q=[0.] * 12)
        self.drift, self.drift_until, self.drain, self.fall_at, self.stuck = drift, drift_until, drain, fall_at, stuck
        self.carried = carried

    def step(self, v, n):
        dt = n * .02
        s = dict(self.s)
        if self.carried and s['sim_t'] < self.drift_until:
            v = (0., 0., 0.)
        if not self.stuck:
            s['yaw'] += v[2] * dt
            s['x'] += v[0] * math.cos(s['yaw']) * dt
            s['y'] += v[0] * math.sin(s['yaw']) * dt + (self.drift * dt if s['sim_t'] < self.drift_until else 0.)
        s['sim_t'] = round(s['sim_t'] + dt, 6)
        s['battery_soc'] -= self.drain * dt
        s['fallen'] = self.fall_at is not None and s['sim_t'] >= self.fall_at
        self.s = s
        return s


def run(body, goals, **kw):
    kw.setdefault('battery_low_pct', 20)
    kw.setdefault('deviation_m', 1.5)
    return T.measure(body.step, body.s, None, goals, follower=Follower(), **kw)


def test_completes_with_measured_arrivals_and_frames():
    out = run(Body(), [(3., 0.), (3., 3.)])
    assert out['end']['status'] == 'COMPLETED' and out['end']['fail_code'] is None
    assert [a['idx'] for a in out['waypoints']] == [0, 1]
    assert 0 < out['waypoints'][0]['t'] < out['waypoints'][1]['t'] == out['end']['t']
    assert math.hypot(out['waypoints'][1]['pose'][0] - 3, out['waypoints'][1]['pose'][1] - 3) <= .25
    gaps = [b[0] - a[0] for a, b in zip(out['frames'], out['frames'][1:])]
    assert min(gaps) >= .1 - 1e-6 and not out['alerts']


def test_battery_low_once_at_the_crossing():
    out = run(Body(soc=20.3, drain=.05), [(6., 0.)])
    low = [a for a in out['alerts'] if a['code'] == 'BATTERY_LOW']
    assert len(low) == 1 and low[0]['soc'] < 20 and low[0]['battery_low_pct'] == 20
    assert 5 <= low[0]['t'] <= 7  # 0.3 % at 0.05 %/s



def test_drill_alerts_wait_until_armed_so_the_clip_shows_walking():
    """팀장 12/05: a drill starting below the limit alerts only after armed_at, with the robot walking before it."""
    out = run(Body(soc=19.5, drain=.01), [(10., 0.)], armed_at=12.)
    low = [a for a in out['alerts'] if a['code'] == 'BATTERY_LOW']
    assert len(low) == 1 and 12. <= low[0]['t'] <= 12.2
    before = [f for f in out['frames'] if low[0]['t'] - 10 <= f[0] <= low[0]['t']]
    assert before[-1][2][0] - before[0][2][0] > 3  # walked metres in the 10 s before the alert


def longest_off(frames, limit=1.5):
    """Longest stretch (s) with the body >= limit off the straight plan y = 0."""
    best, since = 0., None
    for t, _, xyz, _ in frames:
        if abs(xyz[1]) >= limit:
            since = t if since is None else since
            best = max(best, t - since)
        else:
            since = None
    return best


@pytest.mark.parametrize('drift, until', [(.5, 3.2), (.5, 3.4), (1., 1.8), (1., 2.5), (.5, 5.), (.5, 40.)])
def test_deviation_only_after_more_than_five_seconds_off_the_plan(drift, until):
    out = run(Body(drift=drift, drift_until=until, carried=True), [(30., 0.)])
    dev = [a for a in out['alerts'] if a['code'] == 'ROUTE_DEVIATION']
    off = longest_off(out['frames'])
    assert bool(dev) == (off > T.DEVIATION_HOLD_S + .1), (off, dev)
    if dev:
        assert len(dev) == 1 and dev[0]['distance_m'] >= 1.5 and dev[0]['deviation_m'] == 1.5
    else:
        assert off > 1  # it did leave the plan, just not long enough


@pytest.mark.parametrize('body, code, step', [
    (Body(fall_at=2.), 'ROBOT_FALLEN', 0),
    (Body(stuck=True), 'NAV_TIMEOUT', 0),
])
def test_failures_stop_the_episode(body, code, step):
    out = run(body, [(5., 0.), (5., 5.)])
    assert out['end'] == dict(status='FAILED', t=out['end']['t'], step=step, fail_code=code)
    if code == 'NAV_TIMEOUT':
        assert out['end']['t'] > T.GOAL_MIN_S


def test_no_path_fails_before_moving():
    class Wall:
        def plan(self, start, goal):
            return None
    body = Body()
    out = T.measure(body.step, body.s, Wall(), [(5., 0.)], battery_low_pct=20, deviation_m=1.5, follower=Follower())
    assert out['end']['fail_code'] == 'NO_PATH' and out['end']['t'] == 0


def test_world_to_simagent_map_id():
    assert T.mujoco_map('factory_site') == 'factory-site' and T.mujoco_map('collapsed_house_v2/l1') == 'collapsed-house-v2'


def test_cache_keeps_only_clip_windows():
    frames = [[t / 10, [0.] * 12, [0., 0., 0.], [1., 0., 0., 0.]] for t in range(0, 1000)]
    kept = T.clip_frames(frames, [50.])
    assert kept[0][0] == 40. and kept[-1][0] == 55. and len(kept) == 151
    assert T.clip_frames(frames, []) == []


def test_daily_pattern_drops_test_bursts_and_old_versions():
    a, b = 'gas', 'draft'
    slots = [(13, 57, b, 1), (14, 3, b, 1), (14, 9, b, 1), (15, 43, a, 1), (18, 39, a, 2), (21, 4, a, 3)]
    assert T.thin_slots(slots, 60) == [(13, 57, b, 1), (15, 43, a, 3), (18, 39, a, 3), (21, 4, a, 3)]
    assert len(T.thin_slots(slots, 0)) == 6


def plan(mode, target=None):
    return dict(waypoints=[dict(x=1., y=2.), dict(x=5., y=6.)], finish=dict(mode=mode, target=target))


def test_finish_leg_is_the_executor_destination():
    assert T.finish_goal(plan('RETURN_TO_START')) == (1., 2.)  # back to the first waypoint
    assert T.finish_goal(plan('GO_TO', dict(x=9., y=8., yaw=0.))) == (9., 8.)
    assert T.finish_goal(plan('STAY')) is None


def test_return_leg_is_measured_and_its_failure_keeps_the_waypoints():
    goals = [(3., 0.), (3., 3.)]
    out = run(Body(), goals + [T.finish_goal(dict(waypoints=[dict(x=3., y=0.)], finish=dict(mode='RETURN_TO_START')))])
    arrivals, end = T.episode_end(out, len(goals))
    assert end['status'] == 'COMPLETED' and len(out['waypoints']) == 3 and end['done'] == 2
    assert end['t'] > arrivals[-1]['t'] + 2  # the way back took time
    stuck = run(Body(), goals)
    stuck['end'] = dict(status='FAILED', t=99., step=2, fail_code='NAV_TIMEOUT')  # failed on the finish leg
    arrivals, end = T.episode_end(stuck, len(goals))
    assert end['step'] == 1 and end['done'] == 2 and len(arrivals) == 2


def test_cache_key_follows_the_spawn():
    p = dict(plan('STAY'), scenario_id='s', version=1, map_proof={})
    assert T.cache_name('r', p, 0, (20, 1.5), [0., 0., 0.]) != T.cache_name('r', p, 0, (20, 1.5), [1., 0., 0.])
    assert T.cache_name('r', p, 0, (20, 1.5), None) == T.cache_name('r', p, 0, (20, 1.5), None)


def test_map_bytes_must_match_the_proof(tmp_path):
    rows = [[255] * 4 for _ in range(4)]
    import struct, zlib
    raw = b''.join(b'\x00' + bytes(r) for r in rows)
    chunk = lambda k, d: struct.pack('!I', len(d)) + k + d + struct.pack('!I', zlib.crc32(k + d) & 0xffffffff)
    data = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!IIBBBBB', 4, 4, 8, 0, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))
    (tmp_path / 'm.png').write_bytes(data)
    row = SimpleNamespace(image_path='m.png', resolution=.5, origin_x=0., origin_y=0.)
    db = SimpleNamespace(get=lambda model, key: row)
    mid = '00000000-0000-4000-8000-000000000009'
    assert T.load_grid(db, tmp_path, mid, hashlib.sha256(data).hexdigest()) is not None
    with pytest.raises(T.MapMismatch):
        T.load_grid(db, tmp_path, mid, '0' * 64)  # a replaced PNG is never routed on


def test_write_run_without_history_fails():
    assert T.exit_code({'WRITTEN': 3, 'BUSY': 2}, False) == 0
    assert T.exit_code({'EXISTS': 3}, False) == 0
    assert T.exit_code({'BUSY': 5, 'OVERLAP': 1}, False) == 2
    assert T.exit_code({}, False) == 2  # no eligible scenario at all
    assert T.exit_code({'DRY_RUN': 4}, True) == 0
    assert T.exit_code({'WRITTEN': 3, 'REJECTED': 1}, False) == 1


def test_fallback_assignments_get_distinct_kept_starts():
    slots = [(*T.fallback_time(i), sid, 1) for i, sid in enumerate('abcd')]
    kept = T.thin_slots(slots, 60)
    assert len({(h, m) for h, m, _, _ in slots}) == 4 and {k[2] for k in kept} == set('abcd')
    assert T.thinned_out(slots, kept) == []
    assert T.thinned_out(slots, T.thin_slots(slots, 180)) == [('b', 1), ('d', 1)]  # reported, not silent

from datetime import datetime, timedelta, timezone

import pytest

from foothold_agent.go2_direct import server as drive_server
from test_go2_goal import GID, g, goal, rtt

SERVER_WALL_ORIGIN = datetime(2026, 12, 3, 15, 42, tzinfo=timezone.utc)


@pytest.mark.parametrize('agent_offset_s', [-540, 0, 540])
def test_nonzero_sdk_does_not_outlive_one_policy_snapshot(g, monkeypatch, agent_offset_s):
    monotonic_origin = g.now.value

    class AgentWall(datetime):
        @classmethod
        def now(cls, tz=None):
            instant = SERVER_WALL_ORIGIN + timedelta(seconds=(g.now.value - monotonic_origin + agent_offset_s))
            return instant.astimezone(tz) if tz is not None else instant.replace(tzinfo=None)

    monkeypatch.setattr(drive_server, 'datetime', AgentWall)
    rtt(g)
    goal(g, 5., 0., goal_auth=True, ttl_ms=500, t_server=SERVER_WALL_ORIGIN.isoformat())
    samples = {}
    for index in range(1, 35):
        g.now.value = monotonic_origin + index / 50
        if index == 24:
            # The same snapshot is checked at server t=.30 and expires
            # at t=.50. The heartbeat is in transit for .18 seconds.
            g.frame('goal.auth', goal_id=GID, seq=1, ttl_ms=200,
                    t_server=(SERVER_WALL_ORIGIN + timedelta(seconds=.30)).isoformat())
        if index in (1, 20, 30):
            g.frame('ping')
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
        method, axes = g.sink.client.calls[-1]
        assert method == 'Move'
        samples[index] = axes[0]

    nonzero_times = [index / 50 for index, vx in samples.items() if vx > 0.]
    last_nonzero = max(nonzero_times, default=None)
    print(f'wall_offset={agent_offset_s:+d}s delayed_at=.48 '
          f'sdk_vx@.46={samples[23]:.3f} sdk_vx@.52={samples[26]:.3f} '
          f'sdk_vx@.60={samples[30]:.3f} last_nonzero_s={last_nonzero}')
    assert g.session.lease_confirmed and g.session.goal.active and not g.session.core.latch
    if agent_offset_s <= 0:
        assert samples[23] > 0.
    # .52 is the first sample strictly beyond the .50 second deadline.
    assert samples[26] == 0. and samples[30] == 0.


def test_marked_initial_goal_requires_timestamp(g):
    rtt(g)
    goal(g, 5., 0., goal_auth=True, ttl_ms=350)
    for _ in range(10):
        g.now.value += .02
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
    velocity = g.sink.client.calls[-1][1][0]
    print(f'marked_initial_goal_without_t_server sdk_vx={velocity:.3f}')
    assert velocity == 0.


# 아래는 에이전트 쪽 덧붙임 (12/04 r5). 서버 시각은 시험 monotonic 에 묶고, 에이전트 벽시계를 ±9 분 틀어도 결과가 같아야 한다.
def _skew(monkeypatch, offset):
    class AgentWall(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.now(tz) + timedelta(seconds=offset)
    monkeypatch.setattr(drive_server, 'datetime', AgentWall)


def _server_at(g, base, delay):
    """서버가 delay 초 전에 적은 시각 (t_server). base = 시험 monotonic 0 에 해당하는 서버 시각."""
    return (base + timedelta(seconds=g.now.value - delay)).isoformat()


def _run(g, n, ping_base=None, ping_delay=.02):
    out = []
    for index in range(n):
        g.now.value += .02
        if index % 25 == 0:
            g.frame('ping', **({} if ping_base is None else {'t_server': _server_at(g, ping_base, ping_delay)}))
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
        out.append(g.sink.client.calls[-1][1][0])
    return out


@pytest.mark.parametrize('agent_offset_s', [-540, 0, 540])
@pytest.mark.parametrize('wire_delay', [.065, .18])
def test_delayed_initial_goal_after_server_pings_stays_zero(g, monkeypatch, agent_offset_s, wire_delay):
    # 서버 ping (최소 지연 .02 s) 이 기준을 채운 뒤, 권한 나이 .385+ 에 ttl 115 ms 로 보낸 첫 목표가 wire_delay 늦게 온다
    _skew(monkeypatch, agent_offset_s)
    base = SERVER_WALL_ORIGIN - timedelta(seconds=g.now.value)
    _run(g, 60, ping_base=base)
    rtt(g)
    goal(g, 5., 0., goal_auth=True, ttl_ms=115, t_server=_server_at(g, base, .02 + wire_delay))
    out = _run(g, 26, ping_base=base)
    print(f'offset={agent_offset_s:+d} wire_delay={wire_delay} sdk={max(out):.3f}')
    assert max(out) == 0.


@pytest.mark.parametrize('agent_offset_s', [-540, 0, 540])
def test_fresh_pulses_drive_and_delayed_pulse_holds_at_every_offset(g, monkeypatch, agent_offset_s):
    _skew(monkeypatch, agent_offset_s)
    base = SERVER_WALL_ORIGIN - timedelta(seconds=g.now.value)
    _run(g, 60, ping_base=base)
    rtt(g)
    goal(g, 5., 0., goal_auth=True, ttl_ms=480, t_server=_server_at(g, base, .02))
    moving = []
    for seq in range(1, 6):
        moving += _run(g, 10, ping_base=base)
        g.frame('goal.auth', goal_id=GID, seq=seq, ttl_ms=450, t_server=_server_at(g, base, .02))
    moving += _run(g, 10, ping_base=base)
    assert max(moving) > 0.
    # 서버가 ttl 150 ms 로 보낸 맥박이 .18 s 늦게 온다: 받는 순간 이미 만료, 0.5 s 안 (마지막 맥박 + .45) 에 선다
    g.frame('goal.auth', goal_id=GID, seq=9, ttl_ms=150, t_server=_server_at(g, base, .02 + .18))
    held = _run(g, 30, ping_base=base)
    assert held[-1] == 0. and all(v == 0. for v in held[24:])
    assert g.session.lease_confirmed and g.session.goal.active and not g.session.core.latch
    print(f'offset={agent_offset_s:+d} max_moving={max(moving):.3f} after_late_pulse={held[-1]:.3f}')

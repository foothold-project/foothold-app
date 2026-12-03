from datetime import datetime, timedelta, timezone

import pytest

# Codex 6차 시험 (r6-check.uQOqyU/test_r6_clock_bounds.py) 을 왕복 측정 (rtt.echo) 짝에 맞춘 것. 바꾼 곳은 「r6 짝」 주석.
from test_go2_goal import GID, g, goal, rtt

EPOCH = datetime(2026, 12, 3, 15, 53, tzinfo=timezone.utc)


def timestamp(seconds):
    return (EPOCH + timedelta(seconds=seconds)).isoformat()


def sdk_axis(g):
    method, axes = g.sink.client.calls[-1]
    assert method == 'Move'
    return axes[0]


def tick_at(g, origin, seconds):
    g.now.value = origin + seconds
    g.measured()
    g.client._emit(g.session.goal_tick())
    g.sink.drain()
    return sdk_axis(g)


@pytest.mark.parametrize('warm_ping', [False, True])
def test_delayed_first_goal_after_original_expiry(g, warm_ping):
    origin = g.now.value
    if warm_ping:
        g.frame('ping', t_server=timestamp(0.))
        rtt(g)   # r6 짝: 그 ping 답이 바로 되돌아와 왕복 0 을 잰 상태 (가장 너그러운 경우)
    for step in range(1, 29):
        tick_at(g, origin, step / 50)
    # Server queued at .385 with 115 ms, received after .18 s.
    g.now.value = origin + .565
    goal(g, 5., 0., goal_auth=True, ttl_ms=115, t_server=timestamp(.385))
    values = [tick_at(g, origin, .565 + step / 50) for step in range(1, 12)]
    print(f'warm_ping={warm_ping} goal_wire_age=.565 first_packet_extra_delay={.18 if warm_ping else 0.} '
          f'sdk_peak={max(values):.3f}')
    assert g.session.goal.active and g.session.lease_confirmed
    assert max(values) == 0.


@pytest.mark.parametrize('floor', [0., .12])
def test_continuous_motion_with_stable_nonzero_delay(g, floor):
    origin = g.now.value
    # The first ping was sent at -.20, and every valid frame sees the
    # same floor. All goal authority is backed by the snapshot at t=0.
    # r6 짝: ping 을 -.20 - 2 편도 에 보내 그 답의 왕복 (편도 두 번) 이 -.20 + floor 에 돌아오게 한다 (Codex 원본은 ping -.20)
    sent = -.20 - 2 * floor
    g.now.value = origin + sent + floor
    g.frame('ping', t_server=timestamp(sent))
    g.now.value = origin + sent + 3 * floor
    rtt(g, 2 * floor)
    g.now.value = origin + floor
    goal(g, 5., 0., goal_auth=True, ttl_ms=500, t_server=timestamp(0.))
    values = {}
    for step in range(round(floor * 50) + 1, 37):
        elapsed = step / 50
        g.now.value = origin + elapsed
        if step == round((.30 + floor) * 50):
            g.frame('goal.auth', goal_id=GID, seq=1, ttl_ms=200, t_server=timestamp(.30))
        values[step] = tick_at(g, origin, elapsed)
    print(f'floor_s={floor:.2f} sdk_at_.48={values[24]:.3f} sdk_at_.52={values[26]:.3f} '
          f'sdk_at_.60={values[30]:.3f} sdk_at_.64={values[32]:.3f}')
    # r6 짝: 편도 .12 에서는 왕복 .24 를 빼서 목표가 .38 에 서고 .42 맥박 (ttl .2) 도 쓰지 않는다. 0.5 초 안에서만 움직인다
    assert max(v for k, v in values.items() if k / 50 <= .38) > 0.
    if floor == 0.:
        assert values[24] > 0.
    assert all(v == 0. for k, v in values.items() if k / 50 > .5)
    assert values[32] == 0.
    assert values[26] == 0. and values[30] == 0.


@pytest.mark.parametrize('user_stop', [False, True])
def test_server_clock_backward_jump_recovers_after_window(g, user_stop):
    origin = g.now.value
    g.frame('ping', t_server=timestamp(0.))
    rtt(g)   # r6 짝
    goal(g, 5., 0., goal_auth=True, ttl_ms=450, t_server=timestamp(0.))
    values = {}
    for step in range(1, 1541):
        elapsed = step / 50
        g.now.value = origin + elapsed
        if step % 50 == 0:
            g.frame('ping', t_server=timestamp(elapsed - .8))
            rtt(g)   # r6 짝: 1 초마다 ping 답 왕복
        if step % 10 == 0:
            g.frame('goal.auth', goal_id=GID, seq=step // 10, ttl_ms=450,
                    t_server=timestamp(elapsed - .8))
        if user_stop and step == 30:
            g.frame('stop', stop_ref=1, cause='user_stop')
            g.sink.drain()
            assert g.session.core.latch and not g.session.goal.active
            assert g.sink.pending == (0., 0., 0.)
            continue
        if user_stop and step > 30:
            assert not g.session.goal.active and g.sink.pending == (0., 0., 0.)
            continue
        values[step] = tick_at(g, origin, elapsed)
    if user_stop:
        print('server_jump_s=-0.8 user_stop_cancels_and_latches later_pulses_no_resume')
        return
    first_resume = next(step / 50 for step, vx in values.items() if step > 500 and vx > 0.)
    print(f'server_jump_s=-0.8 sdk_at_.20={values[10]:.3f} sdk_at_.60={values[30]:.3f} '
          f'sdk_at_29.90={values[1495]:.3f} resume_at={first_resume:.2f}')
    assert values[10] > 0.
    assert values[30] == 0. and values[1495] == 0.
    assert 30. < first_resume < 30.8
    assert g.session.goal.active and g.session.lease_confirmed and not g.session.core.latch


# 아래는 에이전트 쪽 덧붙임 (12/04 r6): 왕복 측정 자체
def _drive(g, n):
    out = []
    for _ in range(n):
        g.now.value += .02
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
        out.append(sdk_axis(g))
    return out


def test_ping_reply_carries_probe_and_echo_sets_round_trip(g):
    g.frame('ping', ping_id='p1', t_server=timestamp(0.))
    sent = [m for m in g.client.sent if m.get('t') == 'ping'] if hasattr(g.client, 'sent') else None
    probe = g.session.rtt.next
    assert probe >= 1 and g.session.rtt.worst(g.now.value) is None
    g.now.value += .07
    g.frame('rtt.echo', probe=probe)
    assert abs(g.session.rtt.worst(g.now.value) - .07) < 1e-9
    g.frame('rtt.echo', probe=probe)   # 같은 순번 두 번: 무시
    assert len(g.session.rtt.seen) == 1
    print(f'ping_reply_probe={probe} rtt={g.session.rtt.worst(g.now.value):.3f} sent={sent}')


def test_goal_without_round_trip_never_moves(g):
    g.frame('ping', t_server=timestamp(0.))
    goal(g, 5., 0., goal_auth=True, ttl_ms=500, t_server=timestamp(0.))
    g.frame('goal.auth', goal_id=GID, seq=1, ttl_ms=500, t_server=timestamp(0.))
    out = _drive(g, 25)
    assert max(out) == 0.


def test_large_round_trip_shortens_and_unanswered_probe_holds(g):
    g.frame('ping', t_server=timestamp(0.))
    rtt(g, .30)
    goal(g, 5., 0., goal_auth=True, ttl_ms=450, t_server=timestamp(0.))
    out = _drive(g, 12)
    assert max(out[:6]) > 0. and out[-1] == 0.   # 450 - 300 = 150 ms 뒤 선다
    # 새 ping 답이 .6 s 째 돌아오지 않으면 그만큼을 왕복으로 친다: 신선한 맥박 (ttl 450) 도 쓰지 않는다
    g.session.ping_probe()
    _drive(g, 30)
    g.frame('goal.auth', goal_id=GID, seq=1, ttl_ms=450, t_server=timestamp(.6 + .24))
    assert max(_drive(g, 10)) == 0.

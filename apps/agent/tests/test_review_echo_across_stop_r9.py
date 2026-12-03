"""Codex 9차 반려 1 (222 ms 조건): STOP 이전에 보낸 ping 답 순번의 echo 가 STOP 뒤에 늦게 오면 (서버가 STOP 을 먼저 보내고
echo 를 뒤로 미룸 · 그 송신이 222 ms 늦음) 그 왕복 (약 0.55 s) 은 STOP 재배치가 늘린 값이다. 이를 최근 최대 왕복 (10 s 창) 에
넣으면 맥박 TTL 0.5 s 를 넘어 새 목표가 약 9.6 s 동안 움직이지 못했다. 그 echo 는 표본으로 쓰지 않고, 돌아오기 전까지는
지금처럼 기다린 시간을 왕복으로 친다 (늦을수록 서기)."""
from datetime import datetime, timedelta, timezone

import pytest

from test_go2_goal import g, goal, rtt  # noqa: F401 (fixture)

EPOCH = datetime(2026, 12, 4, 3, 44, tzinfo=timezone.utc)
GID2 = '33333333-3333-4333-8333-333333333333'


def stamp(origin, g):
    return (EPOCH + timedelta(seconds=g.now.value - origin)).isoformat()


def drive(g, origin, seconds, *, gid, pulse_seq, until_motion=False):
    """서버처럼 1 초마다 ping (바로 echo) · 0.2 초마다 goal.auth. 첫 0 초과 Core 출력 시각 (origin 기준) 을 돌려준다."""
    first = None
    start = g.now.value
    k = 0
    while g.now.value - start < seconds:
        g.now.value += .02
        k += 1
        if k % 50 == 0:
            g.frame('ping', t_server=stamp(origin, g))
            g.now.value += .004
            rtt(g, .004)
        if k % 10 == 0:
            pulse_seq[0] += 1
            g.frame('goal.auth', goal_id=gid, seq=pulse_seq[0], ttl_ms=500, t_server=stamp(origin, g))
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()
        if first is None and g.session.core.out[0] > 0:
            first = g.now.value - origin
            if until_motion:
                break
    return first


@pytest.mark.parametrize('cause', ['user_stop', 'drive_settings_changed'])
def test_echo_sent_before_stop_is_not_a_round_trip_sample(g, cause):
    from test_go2_goal import GID
    origin = g.now.value
    g.frame('ping', t_server=stamp(origin, g))
    rtt(g, .004)
    goal(g, 30., 0., goal_auth=True, ttl_ms=500, t_server=stamp(origin, g))
    seq = [0]
    assert drive(g, origin, 1., gid=GID, pulse_seq=seq) is not None   # 첫 목표는 움직인다

    probe = g.session.ping_probe()   # 서버 ping 의 답 (이 순번의 echo 가 서버 큐에 남는다)
    sent_at = g.now.value
    g.now.value += .1
    g.frame('stop', stop_ref=7, cause=cause)   # 서버가 STOP 을 echo 보다 먼저 보냄
    assert g.session.core.out == (0., 0., 0.)
    late_echo = sent_at + .55
    for _ in range(400):   # 정지 확인 · 풀기 (사람 STOP 은 화면 「조종 시작」, 그 밖은 스스로) 까지
        g.now.value += .02
        if probe is not None and g.now.value >= late_echo:
            g.frame('rtt.echo', probe=probe)   # 222 ms 송신 지연으로 늦게 온 STOP 이전 echo
            probe = None
            assert all(r < .5 for _, r in g.session.rtt.seen), g.session.rtt.seen
        g.measured()
        g.client._emit(g.session.tick())
        g.sink.drain()
        s = g.session
        if cause == 'user_stop' and s.core.latch and s.core.resume_pending is None:
            g.frame('unlock', lease_id='fake-lease', stop_gen=s.core.stop_gen)
        if probe is None and not s.core.latch and s.core.resume_pending is None:
            break
    assert probe is None and not g.session.core.latch
    if cause == 'user_stop':   # 화면의 손 뗌 심장 박동 (0) 이 풀기 뒤 손 뗌을 채운다
        g.frame('cmd', lease_id='fake-lease', seq=g.session.last_seq + 1, axes=[0, 0, 0])
    moved_from = g.now.value - origin
    goal(g, 30., 0., request_id=GID2, goal_id=GID2, goal_auth=True, ttl_ms=500, t_server=stamp(origin, g))
    seq2 = [0]
    first = drive(g, origin, 12., gid=GID2, pulse_seq=seq2, until_motion=True)
    print(f'cause={cause} first_motion_after_new_goal={None if first is None else round(first - moved_from, 3)}')
    assert first is not None and first - moved_from < 1.5   # 9 차 기준판 2.075 s 보다 빠르게 (반려판 9.657 s)
    assert g.session.goal.active


def test_echo_sent_before_stop_still_counts_while_missing(g):
    # 표본으로 쓰지 않는 echo 도 돌아오기 전까지는 기다린 시간이 왕복이다 (끊긴 링크를 0 왕복으로 보지 않는다).
    origin = g.now.value
    g.frame('ping', t_server=stamp(origin, g))
    rtt(g, .004)
    probe = g.session.ping_probe()
    g.frame('stop', stop_ref=7, cause='drive_settings_changed')
    g.now.value += .8
    assert g.session.rtt.worst(g.now.value) >= .8 - 1e-9
    g.frame('rtt.echo', probe=probe)
    assert g.session.rtt.worst(g.now.value) < .5

"""서버 스스로의 권한 확인 늦음 (agent_policy_stale · screen_policy_stale) 은 사람 STOP 이 아니다 (mai 12/01 01:10).

12/01 01:07:27 실기 Go2 X: 서버 과부하로 GO2_LOCK cause=agent_policy_stale source=server. 같은 때 8830 시뮬도
POLICY_STALE 로 거절. 규칙: 그런 STOP 은 0 으로 서기만 하고 잠그지 않는다. 서버는 조종권을 두므로 권한 확인이
돌아오면 「조종 시작」 (unlock) 없이 새 손 뗌 (0) 한 번 뒤 바로 이어 간다. 시뮬 · 실기 같다.
사람 STOP 과 조종권 빼앗김은 지금처럼 잠근다. 가짜 SDK · 시계만.
"""
import pytest

from foothold_agent.safety.lock_log import HOLD_CAUSES, SCREEN_END_CAUSES, SERVER_CAUSES, STALE_CAUSES, TAKEN_CAUSES
from test_link_session import Harness, F, N, zero
import test_server_teleop_relay as relay
from test_go2_server_drive import rig as drive_rig

STALE = sorted(STALE_CAUSES)


def test_stale_causes_are_server_causes_and_not_handovers():
    assert STALE_CAUSES == {'agent_policy_stale', 'screen_policy_stale'}
    assert STALE_CAUSES <= SERVER_CAUSES and not STALE_CAUSES & HOLD_CAUSES
    # 빼앗김 (잠금) 은 서버가 보내는 이름이고, 넘김 · 늦음과 겹치지 않는다 (mai 12/01 02:15)
    assert TAKEN_CAUSES <= SERVER_CAUSES and not TAKEN_CAUSES & (HOLD_CAUSES | STALE_CAUSES)
    assert SCREEN_END_CAUSES == {'screen_auth_revoked'} and SCREEN_END_CAUSES <= SERVER_CAUSES
    assert not SCREEN_END_CAUSES & (HOLD_CAUSES | STALE_CAUSES | TAKEN_CAUSES)


# link.session (실기 go2_direct 와 서버 길 공통)

@pytest.mark.parametrize('cause', STALE)
def test_session_stale_stop_stands_without_latch_and_resumes_without_unlock(cause):
    h = Harness()
    effects = h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': cause})
    assert not h.s.core.latch and not h.s.operator_stop and zero(effects)
    assert not any(m.kind == 'stop' for m in effects.motion)
    assert h.s.lease_id == 'lease-a' and h.s.core.controller is not None   # 조종권 그대로
    h.cmd(F)
    assert zero(h.s.tick())   # 새 손 뗌 전에는 0
    h.cmd(N)
    h.cmd(F)
    assert h.s.tick().motion[-1].velocity == (0.6, 0, 0)   # unlock 없이 같은 lease 로


@pytest.mark.parametrize('cause', STALE)
def test_session_old_server_lease_null_with_stale_cause_does_not_latch(cause):
    # 옛 서버는 lease null 뒤 stop 을 보냈다 (leases.revoke). 그래도 잠그지 않고, 새 lease 면 unlock 없이 움직인다.
    h = Harness()
    h.s.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': cause})
    h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': cause})
    assert not h.s.core.latch
    h.lease('lease-a')
    h.cmd(N)
    h.cmd(F)
    assert h.s.tick().motion[-1].velocity == (0.6, 0, 0)


def test_session_persons_stop_still_latches():
    h = Harness()
    h.s.receive({'t': 'stop', 'by_user_id': 'u', 'stop_ref': 1, 'cause': 'user_stop'})
    assert h.s.core.latch and h.s.operator_stop
    h.cmd(N)
    h.cmd(F)
    assert zero(h.s.tick())


@pytest.mark.parametrize('cause', ['access_revoked', 'robot_changed'])
def test_session_lease_taken_away_still_latches(cause):
    # 팀장 규칙 (Codex 12/06 4 차 막음 2): STOP 은 음성 · 앱 둘뿐. 빼앗김 · 회수도 잠그지 않고 (정지 세대 없음) 서기만
    h = Harness()
    gen = h.s.core.stop_gen
    h.s.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': cause})
    h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': cause})
    assert not h.s.core.latch and h.s.core.stop_gen == gen


# 화면이 닫힌 회수 (mai 12/01 02:20): 로그인 만료 (4401) · 과부하 닫기 (1013) 는 서버가 screen_auth_revoked 로
# lease null · stop 을 보낸다. 사람이 거둔 것이 아니라 실기도 서기만 한다. 거부 (4403) 는 access_revoked 로 와 잠근다.

def test_session_screen_closed_revoke_only_stands():
    h = Harness()
    h.s.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'screen_auth_revoked'})
    h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': 'screen_auth_revoked'})
    assert not h.s.core.latch and not h.s.operator_stop and h.s.core.controller is None
    h.lease('lease-b')   # 다시 로그인한 화면이 잡으면 unlock 없이 새 손 뗌 뒤 움직인다
    h.cmd(N)
    h.cmd(F)
    assert h.s.tick().motion[-1].velocity == (0.6, 0, 0)


# 실기 Go2 서버 조종 (DriveSession · Go2Sink, 가짜 SDK)

def go2_moving():
    now, sink, normal, emergency, session, client, measured, frame = drive_rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    return now, sink, normal, emergency, session, client, measured, frame


@pytest.mark.parametrize('cause', STALE)
def test_go2_stale_stop_stands_without_latch_and_resumes_without_unlock(cause):
    now, sink, normal, emergency, session, client, measured, frame = go2_moving()
    frame('stop', by_user_id=None, stop_ref=1, cause=cause)
    now.value += .05
    measured()
    sink.drain()
    assert normal.calls[-1] == ('Move', (0., 0., 0.))   # 출력 0 · 서 있음
    assert not sink.latched and not session.core.latch and not session.operator_stop
    assert session.lease_id == 'fake-lease'
    # 권한 확인이 돌아와 cmd 가 다시 온다: 손 뗌 한 번 뒤 「조종 시작」 없이 움직인다
    frame('cmd', lease_id='fake-lease', seq=2, axes=[0., 0., 0.])
    frame('cmd', lease_id='fake-lease', seq=3, axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0 and not sink.latched


def test_go2_persons_stop_still_latches():
    now, sink, normal, emergency, session, client, measured, frame = go2_moving()
    frame('stop', by_user_id='u', stop_ref=1, cause='user_stop')
    sink.drain()
    assert sink.latched and session.core.latch and session.operator_stop
    frame('cmd', lease_id='fake-lease', seq=2, axes=[0., 0., 0.])
    frame('cmd', lease_id='fake-lease', seq=3, axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert all(args in ((), (0., 0., 0.)) for method, args in normal.calls[-3:])


def test_go2_lease_taken_away_still_latches():
    now, sink, normal, emergency, session, client, measured, frame = go2_moving()
    frame('lease', lease_id=None, holder_type=None, cause='access_revoked')
    frame('stop', by_user_id=None, stop_ref=1, cause='access_revoked')
    sink.drain()
    # 팀장 규칙 (Codex 12/06 4 차 막음 2): STOP 은 음성 · 앱 둘뿐. 빼앗김 · 회수도 잠그지 않고 (정지 세대 없음) 서기만
    assert not session.core.latch
    assert 'StopMove' not in [m for m, _ in normal.calls + emergency.calls]


# 장면 (팀장 규칙 · app-lx 12/01 02:25): 실기 Go2 직접 조종 길도 lease null · stop 의 이름으로 가른다.
# 넘김 · 늦음 · 화면 닫힘은 0 · 서기 (sink · core 모두 잠금 없음), 새 lease 면 unlock 없이 손 뗌 뒤 움직인다.
# 빼앗김 · 사람 STOP 은 잠근다.

GO2_STANDS = ['lease_release', 'lease_transfer', 'screen_policy_stale', 'agent_policy_stale', 'screen_auth_revoked']


@pytest.mark.parametrize('cause', GO2_STANDS)
def test_go2_lease_null_handover_stands_and_new_lease_drives_without_unlock(cause):
    now, sink, normal, emergency, session, client, measured, frame = go2_moving()
    frame('lease', lease_id=None, holder_type=None, cause=cause)
    frame('stop', by_user_id=None, stop_ref=1, cause=cause)
    for _ in range(3):   # 시간이 흘러도 (피드백 · 감시 틱) 잠그지 않는다. 감시 틱은 넘김 정지 (StopMove) 를 낼 수 있다
        now.value += .05
        measured()
        sink.drain()
        sink.check_watchdog()
    assert normal.calls[-1] in (('Move', (0., 0., 0.)), ('StopMove', ()))   # 0 · 서 있음
    # 조용히 창 동안 sink 는 정지 출력을 쥐고 있지만 (내부 latched) 잠금으로 올리지 않는다: 세션 잠금 없음 ·
    # 피드백 stop_requested 없음. 새 lease 에서 풀린다 (아래).
    assert sink.feedback_context()[1] is False and not sink._operator_stop, cause
    assert not session.core.latch and not session.operator_stop, cause
    frame('lease', lease_id='lease-b', holder_type='USER')
    now.value += .05
    measured()
    frame('cmd', lease_id='lease-b', seq=0, axes=[0., 0., 0.])
    frame('cmd', lease_id='lease-b', seq=1, axes=[1.5, 0., 0.])
    now.value += .05
    measured()
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0, normal.calls[-3:]
    assert not sink.latched and not session.core.latch


@pytest.mark.parametrize('cause', ['user_stop'])   # 빼앗김 (robot_changed · access_revoked) 은 잠그지 않음 (Codex 12/06 4 차 막음 2)
def test_go2_lease_null_taken_or_persons_stop_latches(cause):
    now, sink, normal, emergency, session, client, measured, frame = go2_moving()
    frame('lease', lease_id=None, holder_type=None, cause=cause)
    frame('stop', by_user_id='u' if cause == 'user_stop' else None, stop_ref=1, cause=cause)
    now.value += .05
    measured()
    sink.drain()
    assert sink.latched and session.core.latch
    before = len(normal.calls)
    frame('lease', lease_id='lease-b', holder_type='USER')
    frame('cmd', lease_id='lease-b', seq=0, axes=[0., 0., 0.])
    frame('cmd', lease_id='lease-b', seq=1, axes=[1.5, 0., 0.])
    now.value += .05
    measured()
    sink.drain()
    assert all(args in ((), (0., 0., 0.)) for method, args in normal.calls[before:])   # 풀림 확인 · 손 뗌 전에는 0
    if cause == 'user_stop':
        assert sink.latched and session.core.latch
    else:
        # 12/06 08:10 켜짐이 잠그지 않아 켜짐 풀기 재시도 간격 (RECONNECT_RETRY_S) 이 이 회수 잠금 풀기를 늦추지 않는다:
        # 사람 STOP 이 아닌 회수 (robot_changed · access_revoked) 는 새 조종권이 확인되면 안쪽에서 스스로 풀린다
        # (팀장 12/04 02:42 · 12/06 04:29 _auto_unlock_frame). 예전 시험은 그 간격 안이라 잠겨 보였다
        assert not session.core.latch and not session._state()['latched']


# 시뮬 (Observer · Hub, 서버 길 조종)

@pytest.fixture
def sim():
    h = relay.rig()
    yield h
    relay.close(h)


@pytest.mark.parametrize('cause', STALE)
def test_sim_stale_stop_stands_without_latch_and_resumes_without_unlock(sim, cause):
    relay.server_lease(sim)
    relay.server_cmd(sim, relay.Z)
    assert relay.server_cmd(sim, [.5, 0, 0]) == [.5, 0, 0]
    sim.observer.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': cause})
    sim.state(False)
    assert not sim.hub.session.core.latch and list(sim.hub.session.core.out) == list(relay.Z)
    assert sim.hub.owner is not None   # 서버 조종권 (relay) 그대로
    assert relay.server_cmd(sim, [.5, 0, 0]) == list(relay.Z)   # 새 손 뗌 전에는 0
    assert relay.server_cmd(sim, relay.Z) == list(relay.Z)
    assert relay.server_cmd(sim, [.5, 0, 0]) == [.5, 0, 0]
    assert not sim.hub.session.core.latch


def test_sim_persons_stop_still_latches(sim):
    relay.server_lease(sim)
    relay.server_cmd(sim, relay.Z)
    sim.observer.receive({'t': 'stop', 'by_user_id': sim.user, 'stop_ref': 1, 'cause': 'user_stop'})
    sim.state(True)
    assert sim.hub.session.core.latch
    relay.server_cmd(sim, relay.Z)
    assert relay.server_cmd(sim, [.5, 0, 0]) == list(relay.Z)

"""Fake Go2 DDS packets and SDK calls, on the same Session and Gate used in setup."""
import logging
import struct

import pytest

from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.remote import RemoteActivity
from foothold_agent.go2_direct.server import DriveSession
from foothold_agent.go2_direct.sink import ZERO
from test_go2_direct import Clock
from test_go2_feedback import low, sport
from test_go2_server_drive import rig as drive_rig
from test_setup_pairing import rig as setup_rig
from test_phone import physical_h


def packet(*, lx=0., rx=0., ry=0., ly=0., keys=0):
    value = bytearray(40)
    struct.pack_into('<Hfff4xf', value, 2, keys, lx, rx, ry, ly)
    return value


def sample(feedback, seq, data, *, moving=False):
    msg = low(seq)
    msg.wireless_remote = data
    feedback.lowstate(msg)
    feedback.sportmodestate(sport(seq, velocity=(.4 if moving else 0., 0., 0.)))


@pytest.mark.parametrize('data', [packet(lx=-.3), packet(rx=.3), packet(ry=-.3),
                                  packet(ly=.3), packet(keys=1), packet(keys=1 << 15)])
def test_remote_activity_parses_official_layout_and_expires(data):
    now = Clock()
    remote = RemoteActivity(now, deadband=.25, hold_s=.5)
    for invalid in (None, b'', [999]*40, packet(ly=float('nan'))):
        remote.observe(invalid, now())
        assert remote.snapshot()[0] is None
    remote.observe(packet(lx=.25), now())
    assert remote.snapshot()[0] is False
    remote.observe(list(data), now())
    assert remote.snapshot()[0] is True
    now.value += .4
    remote.observe(packet(), now())
    assert remote.snapshot()[0] is True
    now.value += .11
    assert remote.snapshot()[0] is False
    now.value += .5
    assert remote.snapshot()[0] is None


def test_server_link_reports_remote_edges_and_reconnect_snapshot():
    now = Clock()
    feedback = Feedback('1234-5678', now=now)
    session = DriveSession(feedback, now=now)
    session.emit_history = True
    feedback.remote.observe(packet(lx=.8), now())
    hello, *messages = session.connect().messages
    assert hello['remote_held'] is True
    assert next(msg for msg in messages if msg['t'] == 'state')['remote_held'] is True
    assert [msg['data']['held'] for msg in messages if msg.get('code') == 'REMOTE_CONTROL_CHANGED'] == [True]
    assert not any(msg.get('code') == 'REMOTE_CONTROL_CHANGED' for msg in session.tick().messages)

    # Missing packets cannot be interpreted as the operator releasing the handset.
    now.value += feedback.remote.hold_s + .01
    assert session._state()['remote_held'] is True
    assert not any(msg.get('code') == 'REMOTE_CONTROL_CHANGED' for msg in session.tick().messages)
    assert session.connect().messages[0]['remote_held'] is True

    feedback.remote.observe(packet(), now())
    released = session.tick().messages
    assert [msg['data']['held'] for msg in released if msg.get('code') == 'REMOTE_CONTROL_CHANGED'] == [False]
    assert next(msg for msg in released if msg['t'] == 'state')['remote_held'] is False


def test_remote_takes_over_running_web_without_lease_change_or_cached_resume():
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    def cmd(seq, value):
        frame('cmd', seq=seq, lease_id='fake-lease', axes=list(value))
    forward = (1.5, 0., 0.)
    cmd(1, forward)
    now.value += .05
    sink.drain()
    assert normal.calls[-1][1][0] > 0
    normal.calls.clear()
    emergency.calls.clear()
    for seq in range(10, 30):
        now.value += .05
        sample(session.feedback, seq, packet(keys=1))
        assert session.feedback.consume(client)
        cmd(seq, forward if seq % 2 else ZERO)
        sink.drain()
        sink.check_watchdog()
        assert sink.pending == sink._ramp_velocity == ZERO
    assert session.connected and session.lease_confirmed and session.core.controller == 'fake-lease'
    assert not session.core.latch and not sink.latched and not normal.calls and not emergency.calls
    assert '리모컨' in session.core.reason and any('리모컨' in d['label'] for d in session._state()['devices_changed'])
    for seq in range(30, 42):
        now.value += .05
        sample(session.feedback, seq, packet())
        assert session.feedback.consume(client)
        cmd(seq, forward)
        sink.check_watchdog()
        sink.drain()
    assert not normal.calls and not emergency.calls and '손을' in session.core.reason
    # A duplicate seq, foreign lease, tick and simulated executor zero cannot re-arm.
    cmd(41, ZERO)
    frame('cmd', seq=450, lease_id='wrong', axes=list(ZERO))
    client._emit(session.executor_command('unbound', ZERO))
    client._emit(session.tick())
    cmd(42, forward)
    sink.drain()
    assert not normal.calls
    cmd(43, ZERO)
    cmd(44, forward)
    now.value += .05
    sink.drain()
    assert normal.calls[-1][1][0] > 0 and not sink.latched


@pytest.mark.parametrize('routine_cause', ['screen_hidden', 'remote_takeover'])
def test_setup_idle_and_web_watchdog_yield_but_operator_stop_persists_until_unlock(routine_cause):
    gate, session, client, inputs, wall, _, _, _, activate = setup_rig()
    session.receive(dict(t='field_approval', expires_at=wall()+600))
    activate()
    epoch, active = gate.epoch, gate.active
    sink = active.sink
    def frame(kind, **values):
        client._emit(session.receive(dict(t=kind, **values)))
    frame('lease', lease_id='fake-lease', holder_type='USER')
    sample(inputs.feedback, 100, packet(ly=.8), moving=True)
    inputs.feedback.consume(client)
    frame('stop', cause=routine_cause)
    sink.drain()
    sink.check_watchdog()
    assert sink.latched and not sink.client.calls and not sink.emergency_client.calls
    frame('stop', cause='user_stop')
    sink.check_watchdog()
    sink.drain()
    # 팀장 11/30 23:15: 손에 쥔 리모컨이 앱 STOP 잠금을 이긴다. 막대가 움직이는 동안 두 길 모두 정지 출력 0 회,
    # 잠금은 그대로 (손을 뗀 뒤 정지 출력 다시는 test_app_stop_yields_to_held_remote_* 가 잰다).
    assert not sink.client.calls and not sink.emergency_client.calls
    assert sink.latched and sink._operator_stop and session.operator_stop and session.core.latch
    assert '리모컨 조종 중' in sink.movement_reason()
    frame('stop', cause='lease_take')  # a later handover cannot demote the emergency (11/28 19:24)
    sink.client.calls.clear()
    sink.emergency_client.calls.clear()
    sink.check_watchdog()
    sink.drain()
    # A handover STOP no longer bumps the generation, so the held emergency STOP is not re-sent;
    # it stays an emergency (not an ordinary hold) and the Core latch stays.
    assert sink.latched and not sink._ordinary_hold and session.core.latch and session.operator_stop
    assert all(c == ('Move', ZERO) for c in sink.client.calls if c[0] == 'Move')
    assert session.connected and session.core.controller == 'fake-lease' and session.lease_confirmed
    assert gate.allowed() and gate.active is active and gate.epoch == epoch
    assert session._state()['battery']['soc'] == 75


def test_confirmed_ordinary_hold_quiets_both_lanes_and_new_requests_send_immediately():
    _, sink, normal, emergency, session, client, _, frame = drive_rig()
    # A handover STOP (lease_take, 11/28 19:24) is zero only: no StopMove, no latch.
    frame('stop', cause='lease_take')
    sink.drain()
    sink.check_watchdog()
    assert ('StopMove', ()) not in normal.calls + emergency.calls and not session.core.latch
    frame('stop', cause='drive_command_rejected')  # an ordinary (non-operator) STOP that latches
    for seq in range(100, 110):
        sample(session.feedback, seq, packet())
        session.feedback.consume(client)
        if seq == 100:
            sink.drain()
            sink.check_watchdog()
            normal.calls.clear()
            emergency.calls.clear()
        else:
            sink.drain()
            sink.check_watchdog()
    assert not normal.calls and not emergency.calls
    frame('stop', cause='drive_command_rejected')
    sink.drain()
    sink.check_watchdog()
    # 사람 STOP 이 아닌 정지: Move(0) 만 (팀장 「STOP 은 음성 · 앱 둘뿐」 · Codex 12/06 4 차 막음 2)
    assert normal.calls == emergency.calls == [('Move', ZERO)]


def test_remote_arrives_during_ordinary_stop_rejection_keeps_output_workers_healthy(caplog):
    _, sink, normal, _, session, _, _, frame = drive_rig()
    frame('stop', cause='screen_hidden')
    def reject():
        sample(session.feedback, 100, packet(ry=.5))
        return -1
    normal.StopMove = reject
    sink.drain()
    assert sink.error is None and session.connected and session.lease_confirmed
    assert 'GO2_REMOTE_OUTPUT_REJECTED method=StopMove code=-1' in caplog.text
    assert sink.pending == ZERO


def test_emergency_remote_failure_reported_and_retried_on_independent_lane(caplog):
    # 11/30 23:15 이후 막대가 이미 움직이는 동안에는 앱 STOP 이 보내지 않는다. 여기서는 리모컨이 비상 StopMove
    # 호출 도중에 잡혀 거절과 겹치는 경우: 연결은 살고, 리모컨 탓으로 볼 수 없는 움직임 (활동 뒤 2 s 넘음) 이면
    # 비상 길이 다시 보낸다 (3 회). 12/03: 활동 뒤 2 s 안의 몸 움직임은 리모컨 몫이라 보내지 않는다.
    now, sink, _, emergency, session, client, _, frame = drive_rig()
    frame('stop', cause='user_stop')
    emergency.calls.clear()
    seq = iter(range(100, 200))
    def reject():
        emergency.calls.append(('StopMove', ()))
        sample(session.feedback, next(seq), packet(keys=1), moving=True)
        session.feedback.consume(client)
        return -1
    emergency.StopMove = reject
    for _ in range(3):
        now.value += 2.1   # 앞 회의 리모컨 활동이 hold (0.5 s) 를 넘어 끝남
        sample(session.feedback, next(seq), packet(), moving=True)
        session.feedback.consume(client)
        assert sink.check_watchdog()
    assert emergency.calls.count(('StopMove', ())) == 3 and sink.latched and sink.error is None
    assert any(row.levelno == logging.CRITICAL and 'GO2_EMERGENCY_OUTPUT_FAILED' in row.message
               for row in caplog.records)
    assert session.connected and session.core.controller == 'fake-lease'


def test_app_stop_yields_to_held_remote_until_release_then_stops_again():
    """팀장 11/30 23:15: 손에 쥔 리모컨이 앱 STOP 잠금을 이기고, 손을 떼면 정지 출력이 다시 나가며 잠금은 남는다."""
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    forward = [1.5, 0., 0.]
    frame('cmd', seq=1, lease_id='fake-lease', axes=forward)
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    frame('stop', cause='user_stop')
    sink.drain()
    sink.check_watchdog()
    assert ('StopMove', ()) in normal.calls and ('StopMove', ()) in emergency.calls
    normal.calls.clear()
    emergency.calls.clear()
    seq = 2
    for tick in range(100, 115):
        now.value += .21   # STOP_RETRY_S 를 넘는 간격: 옛 규칙이면 매번 다시 보냄
        sample(session.feedback, tick, packet(ly=.8), moving=True)
        session.feedback.consume(client)
        frame('cmd', seq=seq, lease_id='fake-lease', axes=forward)
        seq += 1
        sink.drain()
        assert sink.check_watchdog()   # 비상 길도 돌았다
        if tick == 105:
            sink.emergency_stop()             # 명시 비상 정지 (재시도 아님) 도 같은 규칙
            sink.emergency_stop(force=True)
    assert not normal.calls and not emergency.calls
    assert sink.latched and sink._operator_stop and sink.pending == ZERO
    assert session.operator_stop and session.core.latch and sink.error is None
    reason = sink.movement_reason()
    assert reason and '리모컨 조종 중' in reason
    assert any('리모컨 조종 중' in d['label'] for d in session._state()['devices_changed'])
    # 손 뗌 (12/03 고침): 리모컨이 끝내고 선 몸에는 정지 출력을 다시 내지 않는다 (StopMove 는 Classic 을 100 으로 푼다).
    # 잠금은 그대로라 앱 속도는 버려진다.
    for tick in range(115, 130):
        now.value += .05
        sample(session.feedback, tick, packet())
        session.feedback.consume(client)
        frame('cmd', seq=seq, lease_id='fake-lease', axes=forward)   # 잠금 중 앱 속도는 버려짐
        seq += 1
        sink.drain()
        sink.check_watchdog()
    assert not normal.calls and not emergency.calls
    assert sink.latched and sink._operator_stop and session.operator_stop and session.core.latch
    assert sink.pending == ZERO and sink.movement_reason() == '비상정지가 걸려 있습니다'


def _remote_moving(now, session, seq):
    # 닫힘 · 고장 뒤라 세션 consume (sink.apply) 은 부르지 않는다. 리모컨 관측은 LowState 수신만으로 된다.
    now.value += .21
    sample(session.feedback, seq, packet(ly=.8), moving=True)


def test_close_stop_yields_to_held_remote():
    # 12/03 고침: 연결 프로그램 닫힘 (runtime revoke · link_lost) 도 손에 쥔 리모컨을 덮지 않는다.
    now, sink, _, emergency, session, client, _, _ = drive_rig()
    _remote_moving(now, session, 100)
    emergency.calls.clear()
    sink.close()
    for seq in range(101, 104):
        _remote_moving(now, session, seq)
        sink.check_watchdog()
    assert emergency.calls == []


def test_output_fault_stop_yields_to_held_remote():
    # 12/03 18:56: 출력 고장 정지도 손에 쥔 리모컨을 덮지 않는다 (막대가 호출 도중에 잡힘)
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    def broken(*args):
        normal.calls.append(('Move', args))
        _remote_moving(now, session, 100)   # 막대가 호출 도중에 잡힘
        raise PermissionError('fake')
    normal.Move = broken
    emergency.calls.clear()
    now.value += .05
    with pytest.raises(Exception):
        sink.drain()
    assert sink.error is not None
    for seq in range(101, 104):
        _remote_moving(now, session, seq)
        sink.check_watchdog()
    assert emergency.calls == []


def test_absent_remote_field_preserves_drive_and_wrong_robot_cannot_claim_remote():
    now, sink, normal, _, session, _, _, frame = drive_rig()
    assert session.feedback.remote.snapshot()[0] is None
    frame('cmd', seq=1, lease_id=session.lease_id, axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][1][0] > 0
    other = low(999, sn=(9, 9))
    other.wireless_remote = packet(keys=65535)
    session.feedback.lowstate(other)
    assert session.feedback.fault and session.feedback.remote.snapshot()[0] is None


def test_authorized_executor_zero_after_remote_release_cannot_restart_a_run():
    now, sink, normal, emergency, session, client, _, _ = drive_rig()
    session.holder_type, session.holder_run_id = 'RUN', 'run'
    session.run = dict(run_id='run', status='RUNNING', step=0)
    session.executor_t = now()
    normal.calls.clear()
    emergency.calls.clear()
    for seq in range(10, 25):
        now.value += .05
        sample(session.feedback, seq, packet(keys=int(seq == 10)))
        session.feedback.consume(client)
        client._emit(session.executor_command('run', ZERO))
        client._emit(session.executor_command('run', (1.5, 0., 0.)))
        sink.drain()
        sink.check_watchdog()
    assert not normal.calls and not emergency.calls
    assert sink.pending == session.core.out == ZERO and session.lease_confirmed
    assert session.holder_run_id == 'run' and not sink.latched


@pytest.mark.parametrize('origin', ['phone', 'cloud'])
def test_direct_phone_and_cloud_stop_keep_the_same_operator_and_observations(physical_h, origin):
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.go2_direct.phone import Go2Hub, PhoneSink
    from foothold_agent.go2_direct.sink import Go2Sink
    from foothold_agent.phone.observer import Observer
    from test_go2_direct import FakeSport

    h = physical_h
    sink = Go2Sink(FakeSport(), FakeSport(), now=h.clock, offline_test_mode=True, phone_watchdog=True)
    feedback = Feedback('1234-5678', now=h.clock)
    feedback.sink = sink
    adapter = PhoneSink(sink)
    hub = Go2Hub(h.verifier, adapter, feedback=feedback, policy_name='test', policy_version='1',
                 simulation=False, now=h.clock, wall=h.clock.wall)
    adapter.hub = h.hub = hub
    peer, _, _ = h.connect()
    assert h.take(peer)['ok']
    lease = hub.session.lease_id
    sample(feedback, 1, packet(keys=1))
    feedback.consume(hub)
    observer = Observer(hub)
    observer.receive(dict(t='stop', cause='screen_hidden', stop_ref=1))
    sink.check_watchdog()
    sink.drain()
    assert not sink.emergency_client.calls and not sink.client.calls
    assert '리모컨' in h.cmd(peer)['reason']
    if origin == 'phone':
        assert h.send(peer, 'stop')['ok']
    else:
        observer.receive(dict(t='stop', cause='user_stop', stop_ref=2))
    sink.check_watchdog()
    sink.drain()
    # 팀장 11/30 23:15: 손에 쥔 리모컨이 앱 STOP 잠금을 이긴다. 두 길 모두 정지 출력 없이 잠금만 남는다.
    assert not sink.emergency_client.calls and not sink.client.calls
    assert sink.latched and sink._operator_stop and hub.session.operator_stop
    assert '리모컨 조종 중' in h.cmd(peer)['reason']
    assert hub.owner is peer and hub.session.lease_id == lease and hub.session.connected
    assert hub.state(peer)['battery']['soc'] == 75
    # 12/03 20:45: 리모컨 막대 · 키가 쓰이는 중에는 정지 확인을 미루고 까닭을 돌려준다 (풀기 거절).
    sample(feedback, 2, packet(keys=1))
    feedback.consume(hub)
    assert hub.session.core.st['stop_requested'] is False
    assert feedback.stop_confirm['reason'] == 'remote_active' and feedback.stop_confirm['remote']
    assert not h.send(peer, 'unlock', lease_id=lease, stop_gen=hub.session.core.stop_gen)['ok']
    # 손을 뗀 뒤 (hold 0.5 s) 같은 「조종 시작」 이 풀린다. 그 뒤 손 뗌 0 을 이 폰에서 받아야 움직인다.
    for seq in range(3, 16):
        h.clock.t += .05
        sample(feedback, seq, packet())
        feedback.consume(hub)
        sink.drain()
    assert hub.session.core.st['stop_requested'] is True
    assert h.send(peer, 'unlock', lease_id=lease, stop_gen=hub.session.core.stop_gen)['ok']
    sample(feedback, 16, packet())
    feedback.consume(hub)
    sink.drain()
    assert not sink.latched and h.cmd(peer, 0)['applied'] == list(ZERO)
    assert h.cmd(peer)['applied'] == [1.5, 0., 0.]

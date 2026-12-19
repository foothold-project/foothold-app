"""Fake frames, clock, NIC and SDK only: diagnostic fields cannot change gates."""
import logging
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from foothold_agent.safety.core import Core, SCHEMA, Z
from foothold_agent.safety.lock_log import (HOLD_CAUSES, LockLog, SCREEN_END_CAUSES, SERVER_CAUSES, SERVER_LINK_CAUSES,
                                            STALE_CAUSES)
from foothold_agent.link.session import NO_LATCH_CAUSES, Session, MotionCommand
from foothold_agent.setup.runtime import Gate, GatedSession
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.sink import Go2Sink
from test_go2_direct import Clock, FakeSport, command, unlock


def records(caplog, *, kind=None):
    return [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_LOCK ')
            and (kind is None or f'kind={kind} ' in r.getMessage())]


# Normal handovers stand without a latch (owner 11/28 19:24): test_handover_hold.py.
# 서버 권한 확인 늦음 (STALE_CAUSES) · 화면 로그인 만료 · 과부하 닫기 (SCREEN_END_CAUSES) 도 서기만 (mai 12/01):
# test_policy_stale_hold.py.
# 12/06 NOLATCH3: 서버 연결 원인 (SERVER_LINK_CAUSES) 은 잠그지 않고 서기만: 아래 test_server_link_stop_stands_without_latch.
# 12/06 Codex 4 차 막음 2: 빼앗김 (TAKEN_CAUSES) · 현장 승인 회수도 잠그지 않고 서기만 (NO_LATCH_CAUSES): 아래 시험.
@pytest.mark.parametrize('cause', sorted(SERVER_CAUSES - NO_LATCH_CAUSES))
def test_server_stop_code_is_preserved_and_behavior_matches_legacy(cause, caplog):
    sessions = [Session(lambda: 100.), Session(lambda: 100.)]
    for session in sessions:
        session.connect()
        session.receive(dict(t='lease', lease_id='fake-lease', holder_type='USER'))
    caplog.clear()
    old = sessions[0].receive(dict(t='stop', stop_ref=12))
    caplog.clear()
    new = sessions[1].receive(dict(t='stop', stop_ref=12, cause=cause))
    if cause == 'unknown':
        pass   # 원인 모름은 지금처럼 잠그고 알린다 (스스로 풀지 않음)
    elif cause == 'user_stop':
        # 이름 붙은 사람 STOP 은 기동 잠금 위에서도 user_stop 으로 보고한다 (12/06 NOLATCH · Codex NOLATCH2 「팀장 규칙과 맞음」).
        # 원인 없는 옛 프레임과는 latch_cause 만 다르다.
        assert all(m.get('latched') is True and m.get('latch_cause') == 'user_stop' for m in new.messages if m.get('t') == 'state')
        new = type(new)(**{**new.__dict__, 'messages': tuple(
            {**m, 'latch_cause': o.get('latch_cause')} if m.get('t') == 'state' else m
            for m, o in zip(new.messages, old.messages))})
    else:
        # 팀장 12/04 02:42 · 12/06 04:29: 이름 붙은 사람 아닌 원인은 안에서만 잠그고 알리지 않는다.
        # 출력 · 세대 · 그 밖의 보고는 같다.
        assert all(m.get('latched') is False and m.get('latch_cause') is None for m in new.messages if m.get('t') == 'state')
        new = type(new)(**{**new.__dict__, 'messages': tuple(
            {**m, 'latched': o.get('latched'), 'latch_cause': o.get('latch_cause')} if m.get('t') == 'state' else m
            for m, o in zip(new.messages, old.messages))})
        # 원인 없는 옛 STOP 은 사람 STOP 으로 친다 (human=True) · 이름 붙은 사람 아닌 원인은 거짓 (리모컨 양보 · Codex 12/06 16:39)
        assert all(not m.human for m in new.motion) and any(m.human for m in old.motion if m.kind == 'stop')
        new = type(new)(**{**new.__dict__, 'motion': tuple(
            type(m)(m.kind, m.velocity, m.stop_generation, o.human) for m, o in zip(new.motion, old.motion))})
    assert new == old
    assert sessions[1].core.stop_gen == sessions[0].core.stop_gen
    assert sessions[1].core.latch and sessions[1].lease_confirmed
    assert any(f'kind=stop cause={cause} source=server ' in line for line in records(caplog))


@pytest.mark.parametrize('cause', sorted(SERVER_LINK_CAUSES | {'access_revoked', 'robot_changed', 'field_approval_revoked'}))
def test_server_link_stop_stands_without_latch(cause):
    # 12/06 NOLATCH3 (Codex 2): 새 서버 연결 · 끊김 · 조용함으로 서버가 보낸 STOP 은 사람 STOP 이 아니다. 잠금 · 세대 없이 0
    session = Session(lambda: 100.)
    session.connect()
    session.receive(dict(t='lease', lease_id='fake-lease', holder_type='USER'))
    gen = session.core.stop_gen
    effects = session.receive(dict(t='stop', stop_ref=12, cause=cause))
    assert not session.core.latch and session.core.stop_gen == gen and session.core.need_neutral
    assert session.core.out == Z and not any(m.kind == 'stop' for m in effects.motion)


@pytest.mark.parametrize('bad', [None, [], {}, 1, 'secret-value', 'user_stop\nTOKEN=x'])
def test_legacy_or_invalid_reason_is_unknown_and_still_stops(bad, caplog):
    session = Session(lambda: 100.)
    session.connect()
    caplog.clear()
    effects = session.receive(dict(t='stop', stop_ref=2, cause=bad))
    assert session.core.latch and session.stop_ref == 2
    assert all(m.velocity == Z for m in effects.motion)
    assert any('kind=stop cause=unknown source=server ' in x for x in records(caplog))
    assert all('secret' not in x and 'TOKEN' not in x for x in records(caplog))


def test_lease_null_without_second_stop_records_release_immediately(caplog):
    session = Session(lambda: 100.)
    session.connect()
    session.receive(dict(t='lease', lease_id='fake-lease', holder_type='USER'))
    caplog.clear()
    session.receive(dict(t='lease', lease_id=None, holder_type=None, cause='screen_hidden'))
    assert session.core.controller is None and session.core.latch and not session.lease_confirmed
    assert {x.split()[1] for x in records(caplog)} == {'kind=stop', 'kind=lock', 'kind=release'}
    assert all('cause=screen_hidden source=server ' in x for x in records(caplog))


def test_rolling_second_throttle_and_healthy_age(caplog):
    clock = Clock()
    log = LockLog(clock)
    log.healthy()
    for offset in (0., .05, .99, 1., 1.01, 1.99, 2.):
        clock.value = 1000.+offset
        log.emit('stop', 'input_deadman')
    assert [x.rsplit('=', 1)[-1] for x in records(caplog)] == ['0', '1000', '2000']
    log.emit('lock', 'input_deadman')
    log.emit('stop', 'feedback_lost')
    assert len(records(caplog)) == 5  # independent kind/cause keys


def test_logging_failure_never_prevents_stop_or_release(monkeypatch):
    session = Session(lambda: 100.)
    session.connect()
    session.receive(dict(t='lease', lease_id='fake-lease', holder_type='USER'))
    def fail(*args, **kwargs):
        raise OSError('fake logging failure')
    monkeypatch.setattr(logging.getLogger('foothold_agent.lock'), 'warning', fail)
    session.receive(dict(t='lease', lease_id=None, holder_type=None, cause='lease_expired'))
    session.receive(dict(t='stop', stop_ref=10, cause='lease_expired'))
    assert session.core.controller is None and session.core.latch and session.stop_ref == 10


def gated():
    clock = Clock()
    feedback = Feedback('fake', now=clock)
    inputs = NS(mac_identity=None, feedback=feedback, identity=lambda: 'fake')
    gate = Gate(NS(name='fake-nic'), 'fake', inputs, ready=True, nic_matches=lambda: True,
                now=clock, wall=clock)
    session = GatedSession(feedback, gate)
    session.now = clock
    session.core.now = clock
    session.core.lock_log.now = clock
    session.connected = True
    session.last_server = clock()
    session.lease_id = 'fake-lease'
    session.lease_confirmed = True
    session.core.take('fake-lease')
    gate.deadline = gate.last_expiry = clock()+60
    gate.active = NS(sink=NS(client=FakeSport(), emergency_client=FakeSport(),
                            apply=lambda *a, **kw: None, close=lambda: None))
    return clock, gate, session


@pytest.mark.parametrize('failure,expected', [
    ('expiry', 'approval_expired'), ('wall_expiry', 'approval_expired'),
    ('nic', 'nic_mismatch'), ('nic_delay', 'nic_check_delayed'),
    ('nic_error', 'nic_check_failed'), ('identity', 'identity_changed'),
    ('identity_error', 'identity_unavailable'), ('identity_epoch', 'identity_check_failed'),
    ('identity_conflict', 'identity_changed'), ('identity_delay', 'identity_check_delayed'),
    ('feedback', 'feedback_identity_conflict'), ('disconnect', 'connection_changed'),
    ('reconnect', 'connection_changed'), ('link', 'link_lost'), ('preflight', 'preflight_unavailable'),
])
def test_revoke_distinguishes_failed_operand(failure, expected, caplog):
    clock, gate, session = gated()
    if failure == 'expiry': gate.deadline = clock()
    elif failure == 'wall_expiry': gate.last_expiry = clock()
    elif failure.startswith('nic'):
        gate.nic_matches = lambda: False
        if failure != 'nic': gate.nic_cause = lambda: expected
    elif failure == 'identity': gate.inputs.identity = lambda: 'different'
    elif failure == 'identity_error':
        def unavailable(): raise PermissionError('private details must not be logged')
        gate.inputs.identity = unavailable
    elif failure in ('identity_epoch', 'identity_conflict', 'identity_delay'):
        gate.inputs.mac_identity = NS(failure_epoch=1, failure_cause=expected)
    elif failure == 'feedback': gate.inputs.feedback._fault = True
    elif failure == 'disconnect': session.connected = False
    elif failure == 'reconnect': session.reconnect_required = True
    elif failure == 'link': session.link_lost = True
    elif failure == 'preflight': gate.ready = False
    caplog.clear()
    assert not gate.allowed()
    # 12/06 08:10 연결 바뀜 · 끊김은 잠그지 않음: 속도 0 · 조종권 회수만 (팀장 12/01 · 12/04)
    assert gate.active is None and session.core.controller is None
    assert session.core.latch is (expected not in ('connection_changed', 'link_lost'))
    assert session.lease_id is None and not session.lease_confirmed
    assert any(f'kind=release cause={expected} source=agent ' in x for x in records(caplog))
    assert all('private' not in x and 'fake-lease' not in x for x in records(caplog))


@pytest.mark.parametrize('failure,expected', [('apply','output_apply_stalled'),
    ('drain','output_drain_stalled')])
def test_output_watchdog_subcause_does_not_change_hold(failure, expected, caplog):
    clock = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=clock, offline_test_mode=True, phone_watchdog=True)
    sink.select_source('phone')
    unlock(sink, clock)
    sink.apply(command(), source='phone', input_received_at=clock())
    caplog.clear()
    clock.value += .31
    if failure != 'apply': sink._last_apply = clock()
    if failure == 'input': sink._last_drain = clock()
    assert sink.check_watchdog()
    # 12/06 08:10 출력 멈춤은 잠그지 않음: 속도 0 · 손 뗌 한 번 · stop 기록 (팀장 12/01 · Codex VERIFY-FINAL7 3)
    assert not sink.latched and sink.pending == Z and sink._neutral_required
    assert any(f'kind=stop cause={expected} source=agent ' in x for x in records(caplog))
    assert not any('kind=lock ' in x for x in records(caplog))


def test_late_operator_input_zeroes_without_latch_and_resumes(caplog):
    """Owner 12/01 00:09 · 12/04: only app STOP and voice STOP latch. Input older than 0.30 s while
    apply and drain are alive: zero (stand), one stop record, no lock, no stall sequence; next input moves."""
    clock = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=clock, offline_test_mode=True, phone_watchdog=True)
    sink.select_source('phone')
    unlock(sink, clock)
    sink.apply(command(), source='phone', input_received_at=clock())
    sink.apply(command(velocity=(1., 0., 0.)), source='phone', input_received_at=clock())
    sequence = sink.output_safety()[0]
    caplog.clear()
    clock.value += .31
    sink._last_apply = sink._last_drain = clock()
    sink.check_watchdog()
    sink.drain()
    assert not sink.latched and sink.pending == Z and sink.output_safety() == (sequence, False)
    assert [x for x in records(caplog) if 'output_input_stale' in x and 'kind=stop' in x]
    assert not [x for x in records(caplog) if 'kind=lock' in x]
    sink.apply(command(velocity=(1., 0., 0.)), source='phone', input_received_at=clock())
    assert sink.pending == (1., 0., 0.) and not sink.latched
def test_output_input_gap_zeroes_without_lock(caplog):
    # 팀장 11/30 23:29: 입력만 낡으면 속도 0 · stop 줄 하나, 잠금 · lock 줄 없음 (test_go2_input_gap.py)
    clock = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=clock, offline_test_mode=True, phone_watchdog=True)
    sink.select_source('phone')
    unlock(sink, clock)
    sink.apply(command(), source='phone', input_received_at=clock())
    caplog.clear()
    clock.value += .31
    sink._last_apply = sink._last_drain = clock()
    sink.check_watchdog()
    assert not sink.latched and sink.pending == Z and sink._stall_sequence == 0
    assert not records(caplog, kind='lock')
    assert [x for x in records(caplog) if 'cause=output_input_stale source=agent ' in x and 'kind=stop ' in x]


def test_deadman_zero_does_not_latch_or_release(caplog):
    clock = Clock()
    core = Core(clock)
    core.ev = lambda *args: None
    core.take('fake')
    core.on_state(dict(schema=SCHEMA, episode=0, stop_requested=False,
                       reset_in_progress=False, policy_running=True))
    core.cmd('fake', Z)
    core.cmd('fake', (1., 0., 0.))
    assert core.applied() != Z
    clock.value += .301
    caplog.clear()
    assert core.applied() == Z
    assert not core.latch and core.controller == 'fake'
    assert len(records(caplog)) == 1 and 'kind=stop cause=input_deadman' in records(caplog)[0]


def test_idle_already_held_watchdog_is_not_a_new_output_incident(caplog):
    clock = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=clock, offline_test_mode=True)
    caplog.clear()
    for _ in range(3):
        clock.value += 1.
        sink.check_watchdog()
    # 12/06 08:10 켜짐은 잠그지 않음: 이미 0 · 손 뗌으로 선 출력이라 새 멈춤 · 기록 없음
    assert not sink.latched and sink._neutral_required and sink._stall_sequence == 0
    assert not records(caplog)


def test_local_phone_envelopes_do_not_claim_server_provenance(caplog):
    session = Session(lambda: 100., server_link=False)
    session.connect()
    caplog.clear()
    session.receive(dict(t='stop'))
    assert any('cause=other_stop source=agent ' in x for x in records(caplog))
    assert all('source=server' not in x for x in records(caplog))


@pytest.mark.parametrize('failure,expected', [('query','identity_check_failed'),
    ('slow','identity_check_delayed'), ('conflict','identity_changed')])
def test_identity_check_records_safe_failure_category(failure, expected):
    from foothold_agent.setup.identity import MacIdentity
    clock = Clock()
    inputs = NS(zero_identity_changed=lambda: False, observed_identity=lambda: '0-0')
    mac = '02:00:00:00:00:11'
    def query(_):
        if failure == 'query': raise PermissionError('private neighbor query failure')
        if failure == 'slow': clock.value += .201
        return ('02:00:00:00:00:12' if failure == 'conflict' else mac), []
    identity = MacIdentity('fake-nic', mac, inputs, query=query, now=clock)
    with pytest.raises(PermissionError): identity.check()
    assert identity.failure_cause == expected and identity.failure_epoch == 1
    assert identity.fault is (failure == 'conflict')

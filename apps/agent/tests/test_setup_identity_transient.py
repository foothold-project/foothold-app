"""Transient body checks use fake neighbours, clocks and motion outputs only."""
import asyncio
from dataclasses import replace
import subprocess
import threading
import time
from types import SimpleNamespace as NS

import pytest

from foothold_agent.link.client import Client
from foothold_agent.setup.identity import MacIdentity
from foothold_agent.setup.runtime import Inputs, run
from foothold_agent.setup.view import Status
from test_go2_feedback import low, sport
from test_setup_pairing import NIC_VALUE, credentials, OfflineSink, FakeSport, Clock
from test_setup_zero_identity import MAC, until


@pytest.mark.parametrize('failure', ['timeout', 'missing', 'stale', 'slow'])
def test_transient_invalidates_cached_identity_and_only_fresh_check_recovers(monkeypatch, caplog, failure):
    now = Clock()
    monkeypatch.setattr('foothold_agent.setup.runtime.time', NS(monotonic=now))
    inputs = Inputs()
    inputs.lowstate(low(1, sn=(0, 0)))
    bad = [False]
    def query(_):
        if bad[0]:
            if failure == 'timeout':
                raise subprocess.TimeoutExpired('fake-neighbor-query', .15)
            if failure == 'missing':
                raise PermissionError('no body neighbor')
            if failure == 'slow':
                now.value += .20
                inputs.lowstate(low(2, sn=(0, 0)))
        return MAC, []
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs, query=query, now=now)
    identity.check()
    assert inputs.identity() == identity.serial
    bad[0] = True
    if failure == 'stale':
        now.value += .201
    for _ in range(3):
        with pytest.raises((PermissionError, subprocess.TimeoutExpired)):
            identity.check()
        assert not identity.fault and not identity.valid()
        with pytest.raises(PermissionError):
            inputs.identity()
        now.value += 1
    assert identity.failure_epoch == 3
    assert [r.message for r in caplog.records] == ['기체 확인 잠시 안 됨']
    bad[0] = False
    inputs.lowstate(low(3, sn=(0, 0)))
    # Time and a new LowState alone cannot authorize the old cached MAC.
    assert not identity.valid()
    identity.check()
    assert identity.valid() and inputs.identity() == identity.serial
    identity.check()
    assert [r.message for r in caplog.records] == ['기체 확인 잠시 안 됨', '기체 확인 다시 확인됨']
    assert MAC not in caplog.text and '192.168.' not in caplog.text


@pytest.mark.parametrize('conflict', ['mac', 'serial', 'serial-returned-zero', 'stale-serial'])
def test_positive_conflict_stays_permanent_after_original_robot_returns(monkeypatch, conflict):
    now = Clock()
    monkeypatch.setattr('foothold_agent.setup.runtime.time', NS(monotonic=now))
    inputs = Inputs()
    inputs.lowstate(low(1, sn=(0, 0)))
    mac = [MAC]
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs,
                                                 query=lambda _: (mac[0], []), now=now)
    identity.check()
    if conflict == 'mac':
        mac[0] = '02:00:00:00:00:12'
    else:
        inputs.lowstate(low(2, sn=(9, 9)))
        if conflict == 'serial-returned-zero':
            inputs.lowstate(low(3, sn=(0, 0)))
        elif conflict == 'stale-serial':
            now.value += .201
    with pytest.raises(PermissionError):
        identity.check()
    mac[0] = MAC
    inputs.lowstate(low(4, sn=(0, 0)))
    for _ in range(3):
        with pytest.raises(PermissionError):
            identity.check()
        assert identity.fault and not identity.valid()


def test_runtime_timeout_keeps_transport_and_requires_approval_unlock_and_neutral():
    async def scenario():
        inputs, seen, stop = Inputs(), {}, asyncio.Event()
        fail = [False]
        queries = []
        def query(_):
            queries.append(True)
            if fail[0]:
                raise subprocess.TimeoutExpired('fake-neighbor-query', .15)
            return MAC, []
        identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs, query=query)
        tick = [0]
        def pulse():
            tick[0] += 1
            inputs.lowstate(low(tick[0], sn=(0, 0)))
            inputs.sportmodestate(sport(tick[0], error_code=100))
            seen['pulse'] = asyncio.get_running_loop().call_later(.01, pulse)
        pulse()
        def client_factory(session, gate, settings):
            class OfflineClient(Client):
                async def run(self):
                    self._emit(self.session.connect())
                    await stop.wait()
            seen['client'] = client = OfflineClient(session, gate, settings)
            return client
        recorder = NS(notice='', stopped=threading.Event(), start=lambda: None, close=lambda: None)
        status = Status()
        creds = replace(credentials(), robot_serial=identity.serial, identity_source='mac', robot_mac=MAC)
        task = asyncio.create_task(run(creds, NIC_VALUE, inputs, object(), ready=True,
            check_nic=lambda: True, status=status, stop=stop, client_factory=client_factory,
            connect=lambda *_: (FakeSport(), FakeSport()), sink_factory=OfflineSink,
            recorder_factory=lambda *a, **k: recorder, mapping_factory=lambda *a, **k: None,
            media_factory=lambda *a, **k: (_ for _ in ()).throw(RuntimeError('no camera'))))
        try:
            await until(lambda: 'client' in seen and seen['client'].session.connected)
            client = seen['client']
            session, gate = client.session, client.sink
            def frame(t, **kw):
                client._emit(session.receive(dict(t=t, **kw)))
            expiry = time.time()+60
            frame('field_approval', expires_at=expiry)
            await until(lambda: gate.active is not None)
            old_sink = gate.active.sink
            frame('stop', stop_ref=41)
            old_sink.check_watchdog()
            await until(lambda: session._state()['stop_ref'] == 41)
            frame('lease', lease_id='fake-lease', holder_type='USER')
            frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
            await until(lambda: not session.core.latch)
            frame('cmd', lease_id='fake-lease', seq=0, axes=[0, 0, 0])
            frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0, 0])
            assert old_sink.pending == (1.5, 0, 0) and not old_sink.latched
            fail[0] = True
            await until(lambda: gate.active is None)
            assert not identity.valid() and not identity.fault
            with pytest.raises(PermissionError):
                inputs.identity()
            assert session.connected and not task.done() and status.snapshot()['connected']
            assert status.snapshot()['mode'] == '로봇 확인 잠시 안 됨 · 이동 잠김'
            assert any(d['label'] == '로봇 확인 잠시 안 됨 · 이동 잠김'
                       for d in session.identity['devices'])
            # 관문 닫힘은 사람 STOP 이 아니다: Move(0) 만 (Codex 12/06 4 차 막음 2)
            assert old_sink.latched and old_sink.emergency_client.calls[-1] == ('Move', (0., 0., 0.))
            before = len(queries)
            fail[0] = False
            await until(identity.valid)
            assert len(queries) > before and session.core.latch and gate.active is None
            frame('cmd', lease_id='fake-lease', seq=0, axes=[1.5, 0, 0])
            assert session.core.latch and gate.active is None
            frame('field_approval', expires_at=expiry+1)
            await until(lambda: gate.active is not None)
            sink = gate.active.sink
            frame('stop', stop_ref=42)
            sink.check_watchdog()
            await until(lambda: session._state()['stop_ref'] == 42)
            frame('lease', lease_id='fake-lease', holder_type='USER')
            before = len(queries)
            frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
            await until(lambda: not session.core.latch)
            assert len(queries) > before  # ResumeGate queried the body again
            frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0, 0])
            assert sink.pending == (0, 0, 0)
            frame('cmd', lease_id='fake-lease', seq=2, axes=[0, 0, 0])
            frame('cmd', lease_id='fake-lease', seq=3, axes=[1.5, 0, 0])
            assert sink.pending == (1.5, 0, 0)
            assert session.connected and not task.done()
        finally:
            stop.set()
            seen['pulse'].cancel()
            await asyncio.wait_for(task, 2)
    asyncio.run(scenario())


def test_recovery_between_gate_ticks_cannot_keep_old_approval():
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.setup.runtime import Gate, GatedSession
    inputs = Inputs()
    inputs.lowstate(low(1, sn=(0, 0)))
    fail = [False]
    def query(_):
        if fail[0]:
            raise TimeoutError('fake query')
        return MAC, []
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs, query=query)
    identity.check()
    inputs.feedback = Feedback('0-0')
    inputs.lowstate(low(2, sn=(0, 0)))
    inputs.sportmodestate(sport(2))
    gate = Gate(NIC_VALUE, identity.serial, inputs, ready=True, nic_matches=lambda: True)
    session = GatedSession(inputs.feedback, gate)
    session.connect()
    session.receive(dict(t='field_approval', expires_at=time.time()+60))
    gate.activate(object(), connect=lambda *_: (FakeSport(), FakeSport()), sink_factory=OfflineSink)
    sink = gate.active.sink
    fail[0] = True
    with pytest.raises(TimeoutError):
        identity.verify_resume(None, '0-0')
    fail[0] = False
    identity.check()
    assert identity.valid()  # failure and recovery both occurred before gate.allowed()
    # 다른 기체 증거 없는 한 번 실패는 1.0 s 유예 안에서 견딘다 (BODY_GRACE_S · 조정 12/08 16:39: 한 번 놓침으로 조종권을 거두지 않음)
    assert gate.allowed() and gate.active is not None and gate.active.sink is sink
    fail[0] = True
    with pytest.raises(TimeoutError):
        identity.verify_resume(None, '0-0')
    identity.ok_at -= 1.1   # 성공한 확인이 1.0 s 넘게 없음
    assert not gate.allowed() and gate.active is None
    assert session.connected and session.core.latch and session.lease_id is None
    assert sink.latched and sink.emergency_client.calls[-1] == ('Move', (0., 0., 0.))   # StopMove 없음 (Codex 12/06 4 차 막음 2)


def test_refresh_counts_executor_queue_time_as_transient(monkeypatch):
    async def scenario():
        now = Clock()
        monkeypatch.setattr('foothold_agent.setup.runtime.time', NS(monotonic=now))
        inputs = Inputs()
        inputs.lowstate(low(1, sn=(0, 0)))
        identity = MacIdentity(NIC_VALUE.name, MAC, inputs, query=lambda _: (MAC, []), now=now)
        async def queued(function, *args, **kwargs):
            now.value += .201
            inputs.lowstate(low(2, sn=(0, 0)))
            return function(*args, **kwargs)
        monkeypatch.setattr('foothold_agent.setup.identity.asyncio.to_thread', queued)
        with pytest.raises(PermissionError):
            await identity.refresh()
        assert not identity.fault and not identity.valid()
    asyncio.run(scenario())


def test_body_check_stays_fresh_while_the_event_loop_is_blocked():
    # Go2 X 12/08 16:26 순정 Sports 점검 0b · 4 줄: 기체 확인을 이벤트 루프가 50 ms 마다 띄워, 루프가 부하로 밀리자
    # body_refresh_ms 214 · 212 로 .20 s 한도를 넘겨 identity_unavailable → 출력 · 조종권을 거뒀다. 확인은 자기 실에서 돈다.
    from foothold_agent.setup.runtime import _identity_refresher
    inputs = Inputs()
    halt = threading.Event()
    seq = [0]

    def dds():   # DDS 실처럼 루프와 따로 LowState 가 온다
        while not halt.is_set():
            seq[0] += 1
            inputs.lowstate(low(seq[0], sn=(0, 0)))
            time.sleep(.005)
    feeder = threading.Thread(target=dds, daemon=True)
    feeder.start()
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs, query=lambda _: (MAC, []))
    refresher = threading.Thread(target=_identity_refresher, args=(identity, halt), daemon=True)
    try:
        time.sleep(.05)
        refresher.start()
        time.sleep(.1)
        stale = []
        t0 = time.monotonic()
        while time.monotonic() - t0 < .35:   # 이 실 (이벤트 루프 자리) 은 아무것도 띄우지 않는다
            if not identity.valid():
                stale.append(round(time.monotonic() - identity.checked, 3))
            time.sleep(.01)
        assert stale == [] and inputs.identity() == identity.serial
    finally:
        halt.set()
        refresher.join(1)
        feeder.join(1)
    assert not refresher.is_alive()


def _grace_rig():
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.setup.runtime import Gate, GatedSession
    clock = Clock()
    inputs = Inputs()
    inputs.lowstate(low(1, sn=(0, 0)))
    fail = [False]
    def query(_):
        if fail[0]:
            raise TimeoutError('fake query')
        return MAC, []
    identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs, query=query, now=clock)
    identity.check()
    inputs.feedback = Feedback('0-0')
    inputs.lowstate(low(2, sn=(0, 0)))
    inputs.sportmodestate(sport(2))
    gate = Gate(NIC_VALUE, identity.serial, inputs, ready=True, nic_matches=lambda: True)
    session = GatedSession(inputs.feedback, gate)
    session.connect()
    session.receive(dict(t='field_approval', expires_at=time.time()+60))
    gate.activate(object(), connect=lambda *_: (FakeSport(), FakeSport()), sink_factory=OfflineSink)
    assert gate.active is not None
    return clock, inputs, identity, fail, gate, session


@pytest.mark.parametrize('noticed', ['gate', 'thread', 'success'])
def test_gap_over_one_second_latches_even_if_a_later_check_recovers(noticed):
    # Codex 12/08 16:43 막음 1: 실패가 이어져 995 ms 는 유예로 유지, 1,005 ms 에 시작한 새 확인이 1,010 ms 에 성공한 뒤
    # 첫 관문 검사에서 기존 조종권 · 출력이 살아 있었다. 공백 초과는 알아챈 순간 래치 (뒤 성공이 지우지 않음).
    clock, inputs, identity, fail, gate, session = _grace_rig()
    fail[0] = True
    clock.value += .995
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert gate.allowed() and gate.active is not None   # 995 ms: 유예
    clock.value += .006                                   # 1,001 ms
    if noticed == 'gate':
        pass
    elif noticed == 'thread':
        identity.watch()                                   # 확인 실이 관문보다 먼저 알아챔
    clock.value += .004                                   # 1,005 ms 에 새 확인 시작
    fail[0] = False
    identity.check(started=clock())
    clock.value += .005                                   # 1,010 ms 성공 뒤 첫 관문 검사
    inputs.lowstate(low(4, sn=(0, 0)))
    assert identity.valid()
    assert not gate.allowed() and gate.active is None and session.core.latch and session.lease_id is None


def test_unlock_paths_need_a_fresh_body_check_not_the_grace():
    # Codex 12/08 16:43 막음 2: 유지용 유예가 STOP 풀기까지 허용했다. 풀기 · 조종 시작 · 이어 가기는 지금 새로 성공한 확인만.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    fail[0] = True
    clock.value += .3
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert not identity.valid() and gate.allowed()        # 유지는 유예로
    session.unlock_verified({'t': 'unlock'})
    assert gate.active is None and session.lease_id is None   # 풀기는 거부하고 거둠
    # 거절 까닭은 확인이 다시 돼도 「확인 늦음」 으로 남는다 (서버 BODY_LINK · 조정 12/08 16:56)
    fail[0] = False
    identity.check(started=clock())
    inputs.lowstate(low(4, sn=(0, 0)))
    assert gate.closed_cause() == 'identity_check_delayed'


def test_check_finishing_past_one_second_latches_before_success_counts():
    # Codex 12/08 16:57 막음 1: 998 ms 에 시작해 1,010 ms 에 끝난 조회가 성공으로 쳐져 기존 출력이 이어졌다.
    # 공백은 마지막 성공 완료 ~ 이번 성공 완료로 잰다: 완료 때 1.0 s 를 넘었으면 반영 전에 래치.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    fail[0] = True
    clock.value += .995
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert gate.allowed() and gate.active is not None    # 995 ms 관문 검사: 유예
    fail[0] = False
    started = clock.value = clock.value + .003            # 998 ms 시작
    def slow(_):
        clock.value += .012                               # 1,010 ms 완료
        return MAC, []
    identity.query = slow
    identity.check(started=started)
    inputs.lowstate(low(4, sn=(0, 0)))
    assert identity.valid()
    assert not gate.allowed() and gate.active is None and session.core.latch and session.lease_id is None


def _reapprove(gate, session):
    session.receive(dict(t='field_approval', expires_at=time.time()+60))
    gate.activate(object(), connect=lambda *_: (FakeSport(), FakeSport()), sink_factory=OfflineSink)


def _recovered(clock, inputs, identity, n=3, seq=10):
    for i in range(n):
        clock.value += .05
        identity.check(started=clock())
        inputs.lowstate(low(seq+i, sn=(0, 0)))


def test_recovered_short_failure_still_accepts_stop_unlock():
    # Codex 12/08 16:57 막음 2: 확인 한 번 실패 → 주기 확인 세 번 성공 뒤에도 STOP 풀기 · 새 조종이 거절됐다.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    fail[0] = True
    clock.value += .05
    with pytest.raises(TimeoutError):
        identity.check()
    fail[0] = False
    _recovered(clock, inputs, identity)
    assert identity.valid() and gate.allowed()
    assert gate.fresh() and gate.active is not None       # STOP 풀기 · 이어 가기 관문 통과
    session.unlock_verified({'t': 'unlock'})
    assert gate.active is not None and gate.closed_by != 'identity_check_delayed'


def test_after_a_latch_new_control_starts_once_checks_recover():
    # 래치는 그때 있던 출력만 거둔다. 그 뒤 새 성공 확인이 있으면 「조종 시작」 다시 누름 (새 승인 · 새 조종권) 은 받는다.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    fail[0] = True
    clock.value += 1.01
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert not gate.allowed() and gate.active is None      # 공백 초과: 거둠
    clock.value += .05
    with pytest.raises(TimeoutError):
        identity.check()                                   # 거둔 뒤에도 한 번 더 실패 (부하)
    fail[0] = False
    _recovered(clock, inputs, identity)
    _reapprove(gate, session)
    assert gate.active is not None
    fail[0] = True
    clock.value += .05
    with pytest.raises(TimeoutError):
        identity.check()                                   # 새 출력 뒤 짧은 실패 한 번 (유예 안)
    fail[0] = False
    _recovered(clock, inputs, identity, seq=20)
    assert gate.fresh() and gate.active is not None        # 새 조종권 (lease) · STOP 풀기 관문 통과
    session.receive({'t': 'lease', 'lease_id': 'lease-again'})
    assert gate.active is not None and gate.closed_by != 'identity_check_delayed'


@pytest.mark.parametrize('how', ['gap', 'conflict'])
def test_cause_after_a_body_check_latch_stays_body_link_not_approval_off(how):
    # 조정 12/08 17:24 (sim-rehearsal-1722 결함): 1.0 s 넘김으로 거둔 뒤 확인이 다시 되면 까닭이 approval_revoked 로 바뀌어
    # 앱이 「현장 승인이 꺼져 있어 …」 를 냈다. 기체 확인 까닭은 유지 (BODY_LINK), 다른 기체 · 진짜 승인 취소는 그대로.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    if how == 'gap':
        fail[0] = True
        clock.value += 1.01
        with pytest.raises(TimeoutError):
            identity.check()
        inputs.lowstate(low(3, sn=(0, 0)))
        assert not gate.allowed() and gate.active is None
        fail[0] = False
        _recovered(clock, inputs, identity)
        assert gate.closed_cause() in ('identity_unavailable', 'identity_check_failed', 'identity_check_delayed')
    else:
        gate.revoke_with_cause('identity_changed')     # 다른 기체 증거 뒤 다시 맞음: 예전처럼 새 승인 필요
        assert gate.closed_cause() == 'approval_revoked'
        gate.revoke_with_cause('approval_revoked')     # 서버의 진짜 승인 취소
        assert gate.closed_cause() == 'approval_revoked'


def _activate(gate):
    gate.activate(object(), connect=lambda *_: (FakeSport(), FakeSport()), sink_factory=OfflineSink)


def test_new_lease_after_a_body_check_latch_is_taken_without_waiting_for_the_next_approval():
    # 결함 3 (demo-fix-1405 18:03 예행): 1.1 s 막음으로 거둔 뒤 확인이 회복돼도 출력이 없어 「조종 시작」 의 새 lease 를
    # receive 가 버렸다 (서버는 다시 보내지 않음). 15 s 뒤 승인 표지로 출력만 생겨 모든 동작이 「조종권 없음」.
    # 서버 승인은 그대로이므로 확인이 회복되면 출력을 (잠긴 채 · lease 없이) 다시 만들고, 화면 까닭은 새 lease 까지 본체 까닭.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    assert session.lease_id == 'lease-1'
    fail[0] = True
    clock.value += 1.01
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert not gate.allowed() and gate.active is None and session.lease_id is None
    _activate(gate)
    assert gate.active is None                                  # 확인이 안 된 동안은 다시 만들지 않음
    fail[0] = False
    _recovered(clock, inputs, identity)
    _activate(gate)                                              # 실행 루프의 다음 바퀴 (새 승인 표지 없이)
    assert gate.active is not None
    state = session._state()
    assert state['field_gate'] == 'CLOSED' and state['field_gate_cause'] == 'body_link_revoked'
    session.receive({'t': 'lease', 'lease_id': 'lease-2', 'holder_type': 'USER'})   # 「조종 시작」 한 번
    assert session.lease_id == 'lease-2' and session.lease_confirmed and gate.active is not None
    assert session._state()['field_gate'] == 'OPEN'
    session.receive(dict(t='field_approval', expires_at=time.time()+120))   # 뒤이은 승인 표지는 갱신만
    assert session.lease_id == 'lease-2' and gate.active is not None
    session.receive({'t': 'lease', 'lease_id': None})            # 보통 반납 뒤에는 본체 까닭을 다시 내지 않음
    assert session._state()['field_gate'] == 'OPEN'


def test_server_approval_off_after_a_body_check_latch_does_not_rebuild_output():
    clock, inputs, identity, fail, gate, session = _grace_rig()
    fail[0] = True
    clock.value += 1.01
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert not gate.allowed() and gate.active is None
    session.receive(dict(t='field_approval', expires_at=None))   # 서버가 현장 승인을 거둠
    fail[0] = False
    _recovered(clock, inputs, identity)
    _activate(gate)
    assert gate.active is None and gate.closed_cause() == 'approval_revoked'


def _latched_and_recovered():
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    fail[0] = True
    clock.value += 1.01
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert not gate.allowed() and gate.active is None
    return clock, inputs, identity, fail, gate, session


def test_start_pressed_before_the_output_is_rebuilt_is_taken_once_it_is():
    # Codex 18:03 막음 2: 몸이 돌아온 뒤 출력이 다시 생기기 전에 한 번 누른 「조종 시작」 의 lease 를 버리지 않는다.
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    session.receive({'t': 'lease', 'lease_id': 'lease-2', 'holder_type': 'USER'})   # 확인 회복 전 · 출력 없음
    assert session.lease_id is None
    fail[0] = False
    _recovered(clock, inputs, identity)
    _activate(gate)
    session.tick()
    assert session.lease_id == 'lease-2' and gate.active is not None
    assert session._state()['field_gate'] == 'OPEN'


def test_parked_start_is_dropped_when_the_server_clears_the_lease():
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    session.receive({'t': 'lease', 'lease_id': 'lease-2', 'holder_type': 'USER'})
    session.receive({'t': 'lease', 'lease_id': None})              # 서버가 그 lease 를 거둠
    fail[0] = False
    _recovered(clock, inputs, identity)
    _activate(gate)
    session.tick()
    assert session.lease_id is None


def test_transient_body_check_without_a_revoke_does_not_report_a_revoke():
    # Codex 18:03 막음 1: 거두지 않은 잠깐의 확인 실패 (유예 안 · 재연결 등) 는 body_link_revoked 가 아니다 (서버가 lease 를 풀지 않음)
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    fail[0] = True
    clock.value += .3
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert gate.allowed()
    assert session._state().get('field_gate_cause') != 'body_link_revoked'
    gate.active = None   # 출력이 없는 동안 (재연결 직후처럼) 확인이 늦어도
    assert session._state().get('field_gate_cause') != 'body_link_revoked'


def test_internal_unlock_retry_during_a_short_check_gap_does_not_revoke():
    # demo-fix-1405 18:18 예행: 0.6 s 막음 중 내부 풀기 재시도 (fresh) 가 조종권을 거뒀다. 시도만 미룬다.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    fail[0] = True
    clock.value += .3
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    assert session._submit_reconnect_unlock({'t': 'unlock', 'lease_id': 'lease-1', 'stop_gen': session.core.stop_gen}) == ()
    assert gate.active is not None and session.lease_id == 'lease-1'


def test_rebuilt_output_starts_latched_so_the_inner_unlock_can_confirm_the_stop():
    # demo-fix-1405 18:56 run9: 다시 만든 출력이 잠기지 않은 채라 stop_requested 가 오지 않아 ResumeGate.request 가
    # 조용히 멈췄다 (다시 잡은 뒤 첫 W 가 Move 를 내지 않음). 새 출력은 정지로 잠긴 채 시작한다.
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    fail[0] = False
    _recovered(clock, inputs, identity)
    _activate(gate)
    assert gate.active is not None and gate.active.sink.feedback_context()[1] is True


def test_start_pressed_while_the_sdk_is_being_built_is_taken_once_the_output_is_up():
    # Codex 18:52 막음 A: prepare_activation 뒤 · finish_activation 전 (SDK 초기화 중) 의 「조종 시작」 도 둔다.
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    fail[0] = False
    _recovered(clock, inputs, identity)
    epoch = gate.epoch
    assert gate.prepare_activation() is not None and gate.pending is None and gate.rearm is None
    session.receive({'t': 'lease', 'lease_id': 'lease-2', 'holder_type': 'USER'})   # SDK 초기화 중
    assert session.lease_id is None and session.parked_lease is not None
    gate.finish_activation((FakeSport(), FakeSport()), epoch=epoch, sink_factory=OfflineSink)
    session.tick()
    assert session.lease_id == 'lease-2' and gate.active is not None and gate.activating is None


def test_new_approval_during_a_short_check_gap_without_output_waits_instead_of_revoking():
    # Codex 18:52 막음 B: 재연결 직후 (출력 · lease 없음) 300 ms 확인 실패 중 새 승인. 회수 (body_link_revoked) 로 보고하지 않는다.
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.disconnect()
    assert gate.active is None and session.lease_id is None
    session.connect()
    fail[0] = True
    clock.value += .3
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    session.receive(dict(t='field_approval', expires_at=time.time()+90))
    state = session._state()
    assert state['field_gate'] == 'CLOSED' and state['field_gate_cause'] != 'body_link_revoked'
    assert gate.rearm is not None and gate.body_hold is False
    fail[0] = False
    _recovered(clock, inputs, identity)
    _activate(gate)
    assert gate.active is not None and gate.active.sink.feedback_context()[1] is True   # 잠긴 채


def test_held_output_lost_over_a_second_is_still_reported_as_revoked_after_a_new_approval():
    # 막음 B 의 고침이 실제 회수 (출력을 쥔 채 1 s 넘게 끊김) 는 바꾸지 않는다.
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    session.receive(dict(t='field_approval', expires_at=time.time()+90))
    assert session._state()['field_gate_cause'] == 'body_link_revoked'


def test_rebuild_canceled_by_approval_off_does_not_latch_a_later_output():
    # Codex 18:52 차이 C: 다시 만드는 중 승인 철회로 epoch 가 바뀌면 그 「잠긴 채 시작」 표시도 버린다.
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    fail[0] = False
    _recovered(clock, inputs, identity)
    epoch = gate.epoch
    assert gate.prepare_activation() is not None
    session.receive(dict(t='field_approval', expires_at=None))
    gate.finish_activation((FakeSport(), FakeSport()), epoch=epoch, sink_factory=OfflineSink)
    assert gate.active is None
    _reapprove(gate, session)
    assert gate.active is not None and gate.active.sink.feedback_context()[1] is False


def test_reconnect_lease_before_approval_during_a_check_gap_is_taken_once_the_output_is_up():
    # Codex 19:20 막음 B: 사람 STOP 뒤 재연결 · 300 ms 확인 실패 중 실제 인사 순서 stop → lease → field_approval.
    # 승인보다 먼저 온 같은 lease 를 버리면 서버 · 화면만 쥐고 에이전트는 lease 없음 (조종 시작이 아무것도 안 보냄).
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    session.voice_stop()
    session.disconnect()
    assert gate.active is None and session.lease_id is None
    session.connect()
    fail[0] = True
    clock.value += .3
    with pytest.raises(TimeoutError):
        identity.check()
    inputs.lowstate(low(3, sn=(0, 0)))
    session.receive({'t': 'stop', 'cause': 'agent_connected', 'stop_ref': 3})
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    assert session.lease_id is None and session.parked_lease is not None and session.stop_ref == 0
    session.receive(dict(t='field_approval', expires_at=time.time()+90))
    assert session._state()['field_gate_cause'] != 'body_link_revoked'
    fail[0] = False
    _recovered(clock, inputs, identity)
    _activate(gate)
    session.tick()
    assert session.lease_id == 'lease-1' and session.lease_confirmed and gate.active is not None
    assert session.operator_stop and session._state()['latched']   # 사람 STOP 은 unlock 까지 잠김
    # Codex 20:14 막음 1: 재연결 인사의 STOP 도 회복 뒤 처리해 서버가 보낸 stop_ref 를 보고한다 (화면 stop_applied)
    assert session.stop_ref == 3 and session.parked_stop is None   # 보고는 정지 확인 뒤 이 값


def test_parked_lease_does_not_survive_a_disconnect():
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    session.receive({'t': 'lease', 'lease_id': 'lease-2', 'holder_type': 'USER'})
    assert session.parked_lease is not None
    session.disconnect()
    assert session.parked_lease is None


def test_server_close_clears_parked_lease_and_stop_like_a_disconnect():
    # Codex 20:14 막음 2: 서버가 1012 로 닫으면 Client 는 transport_closed() 를 부른다. disconnect() 와 같이 지운다.
    clock, inputs, identity, fail, gate, session = _latched_and_recovered()
    session.receive({'t': 'stop', 'cause': 'agent_connected', 'stop_ref': 2})
    session.receive({'t': 'lease', 'lease_id': 'lease-2', 'holder_type': 'USER'})
    assert session.parked_lease is not None and session.parked_stop is not None
    session.transport_closed(1012, retry=True)
    assert session.parked_lease is None and session.parked_stop is None

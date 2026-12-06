"""Approval initialization with fake SDK, DDS callbacks and server frames only."""
import asyncio
import builtins
from dataclasses import replace
import socket
import sys
import threading
import time
from types import SimpleNamespace as NS

import pytest

from foothold_agent.go2_direct.sdk import connect_approved
from foothold_agent.go2_readonly.sdk import Subscriptions
from foothold_agent.link.client import Client
from foothold_agent.setup.identity import MacIdentity
from foothold_agent.setup.runtime import Inputs, run
from foothold_agent.setup.view import Status
from test_setup_pairing import credentials, NIC_VALUE, OfflineSink, FakeSport, low, sport, rig, SERIAL

MAC = '02:00:00:00:00:11'


async def until(predicate, task):
    async with asyncio.timeout(3):
        while not predicate():
            if task.done():
                task.result()
                pytest.fail('runtime ended before expected state')
            await asyncio.sleep(.005)


@pytest.mark.parametrize('zero', [False, True])
def test_slow_sdk_initialization_keeps_connection_identity_and_approval(zero, monkeypatch):
    exercise_initialization(monkeypatch, zero=zero)


def test_slow_initialization_does_not_prematurely_close_new_output(monkeypatch):
    # On the old loop, MAC expiry immediately closed the freshly created sink;
    # a failing SDK STOP during that close escaped run() as OutputError.
    exercise_initialization(monkeypatch, zero=True, stop_result=-1)


def test_setup_keeps_depth_recording_without_forwarding_reader_to_approved_media(monkeypatch):
    exercise_initialization(monkeypatch, zero=True, depth=True)


@pytest.mark.parametrize('change', ['mac', 'serial', 'nic', 'disconnect', 'revoke', 'expiry'])
def test_invalidated_initialization_never_installs_output(change, monkeypatch):
    exercise_initialization(monkeypatch, zero=True, change=change)


@pytest.mark.parametrize('zero', [False, True])
@pytest.mark.parametrize('code,velocity,ready,still,level', [
    (0, (0., 0., .05), True, True, 'OK'),
    (100, (0., 0., .05), True, True, 'ACCEPTED'),
    (100, (0., 0., .07), True, False, 'ACCEPTED'),
    (100, (.03, 0., .05), True, False, 'ACCEPTED'),
    (101, (0., 0., .05), False, True, 'ERROR'),
    (0xFFFFFFFF, (0., 0., .05), False, True, 'ERROR'),
])
def test_setup_fixed_agile_allowlist_and_stillness(zero, code, velocity, ready, still, level,
                                                 monkeypatch, caplog):
    # An inherited manual-trial list cannot widen the installation policy.
    monkeypatch.setenv('FH_GO2_ACCEPT_ERROR_CODES', '101,4294967295')
    inputs = Inputs()
    sn = (0, 0) if zero else (1234, 5678)
    creds = credentials()
    if zero:
        inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs,
                                         query=lambda _: (MAC, ['192.168.123.161']))
        creds = replace(creds, robot_serial=inputs.mac_identity.serial,
                        identity_source='mac', robot_mac=MAC)

    async def scenario():
        stop, seen, states = asyncio.Event(), {}, []
        sequence = 0
        def pulse():
            nonlocal sequence
            sequence += 1
            inputs.lowstate(low(sequence, sn=sn))
            inputs.sportmodestate(sport(sequence, error_code=code, velocity=velocity))
            seen['pulse'] = asyncio.get_running_loop().call_later(.01, pulse)
        class FakeClient(Client):
            async def run(self):
                seen['client'] = self
                self._emit(self.session.connect())
                while not stop.is_set():
                    self._emit(self.session.receive(dict(t='ping', seq=sequence)))
                    await asyncio.sleep(.02)
            def on_robot_state(self, value):
                states.append(value)
                super().on_robot_state(value)
        class Media:
            source = NS(close=lambda: None)
            async def run(self):
                await stop.wait()
        recorder = NS(notice='', stopped=threading.Event(), start=lambda: None, close=lambda: None)
        pulse()
        task = asyncio.create_task(run(creds, NIC_VALUE, inputs, object(), ready=True,
            check_nic=lambda: True, status=Status(), stop=stop, client_factory=FakeClient,
            connect=lambda *args: (FakeSport(), FakeSport()), sink_factory=OfflineSink,
            recorder_factory=lambda *args, **kwargs: recorder, media_factory=lambda *args: Media()))
        try:
            await until(lambda: 'client' in seen and inputs.feedback.sample() is not None, task)
            client = seen['client']
            assert inputs.feedback.accept_error_codes == frozenset({100})
            assert not inputs.feedback.error_allowed(100)  # no server sink before approval
            assert inputs.feedback.telemetry()['status_code']['level'] != 'ACCEPTED'
            assert not states and client.sink.active is None
            client._emit(client.session.receive(dict(t='field_approval', expires_at=time.time()+60)))
            # Only callbacks taken after sink installation can confirm its
            # STOP generation; the preapproval sample cannot do that.
            # 12/06 08:10: 출력기 · Core 는 켜질 때 잠그지 않아 확인할 STOP 이 없다 (stop_requested 는 늘 거짓)
            await until(lambda: states and states[-1]['body_still'] is still
                        and any(d['key'] == 'go2-sport'
                                for d in client.session._device_snapshot()), task)
            assert states[-1]['policy_running'] is ready
            assert states[-1]['body_still'] is still
            assert states[-1]['stop_requested'] is False
            assert inputs.feedback.consume(client) is ready
            device = next(d for d in client.session._device_snapshot() if d['key'] == 'go2-sport')
            assert device['state'] == ('ERROR' if level == 'ERROR' else 'OK')
            assert device['status_code'] == dict(raw=code, level=level,
                reason='EXPLICIT_SERVER_ALLOWLIST' if level == 'ACCEPTED' else None)
            assert not client.sink.active.sink.latched and not client.session.core.latch   # 켜짐은 잠그지 않음 (12/06 08:10)
            assert client.session.lease_id is None  # evidence never grants control/unlocks
            violations = {v['axis']: v for v in states[-1]['still_violations']}
            if velocity[2] == .07:
                assert violations == {'vz': dict(axis='vz', value=.07, limit=.06, unit='m/s')}
            elif velocity[0] == .03:
                assert violations == {'vx': dict(axis='vx', value=.03, limit=.02, unit='m/s')}
            else:
                assert not violations
        finally:
            stop.set()
            seen['pulse'].cancel()
            await asyncio.wait_for(task, 3)
    asyncio.run(scenario())
    assert [r.getMessage() for r in caplog.records
            if r.name == 'foothold_agent.setup.runtime'] == ['서버 시험 운동 상태 허용: 100(Agile)']


def exercise_initialization(monkeypatch, *, zero, change=None, stop_result=0, depth=False):
    entered, release, finished = threading.Event(), threading.Event(), threading.Event()
    if not zero:
        release.set()  # normal serial keeps its established synchronous factory
    made, outputs, queries, media = [], [], [], []
    current, nic_ok = [MAC], [True]
    sequence, sn = [0], [(0, 0) if zero else (1234, 5678)]
    inputs = Inputs()

    class Sport(FakeSport):
        def __init__(self):
            super().__init__()
            self.result = stop_result
            made.append(self)
        def SetTimeout(self, timeout):
            assert timeout == .1
        def Init(self):
            entered.set()
            release.wait(2)  # bounded fake Init; no SDK worker can hang the suite

    original_import = builtins.__import__
    def fake_import(name, *args, **kwargs):
        if name == 'unitree_sdk2py.go2.sport.sport_client':
            return NS(SportClient=Sport)
        assert not name.startswith(('unitree_sdk2py', 'cyclonedds')), 'real DDS/SDK forbidden'
        return original_import(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', fake_import)
    monkeypatch.setattr(socket, 'if_nameindex', lambda: [(7, NIC_VALUE.name)])

    async def scenario():
        status, stop, seen = Status(), asyncio.Event(), {}
        def pulse():
            sequence[0] += 1
            inputs.lowstate(low(sequence[0], sn=sn[0]))
            inputs.sportmodestate(sport(sequence[0]))
            seen['pulse'] = asyncio.get_running_loop().call_later(.01, pulse)
        pulse()
        creds = credentials()
        if zero:
            def query(_nic):
                queries.append(True)
                return current[0], ['192.168.123.161']
            inputs.mac_identity = MacIdentity(NIC_VALUE.name, MAC, inputs, query=query)
            creds = replace(creds, robot_serial=inputs.mac_identity.serial,
                            identity_source='mac', robot_mac=MAC)
        class FakeClient(Client):
            # Use the real Client.run + watchdog; replace only socket transport.
            async def _network(self):
                seen['client'] = self
                self._emit(self.session.connect())
                seen['pings'] = 0
                while not stop.is_set():
                    seen['pings'] += 1
                    self._emit(self.session.receive(dict(t='ping', seq=seen['pings'])))
                    await asyncio.sleep(.02)
        def sdk(*args):
            pair = connect_approved(*args)
            finished.set()
            return pair
        def sink_factory(*args, **kwargs):
            sink = OfflineSink(*args, **kwargs)
            outputs.append(sink)
            return sink
        depth_source = NS() if depth else None
        def media_factory(_credentials, approval, subscriptions, recorder, enabled):
            # View media start on the connected session, before any field approval.
            assert enabled() and approval.robot_serial == creds.robot_serial
            if depth:
                # Media share the run's recorder behind the approval-scoped view.
                assert depth_source.recorder is recorder.recorder and not depth_source.recording_allowed()
            item = NS(closed=False, enabled=enabled)
            media.append(item)
            class Publisher:
                source = NS(close=lambda: setattr(item, 'closed', True))
                async def run(self):
                    await stop.wait()
            return Publisher()
        subscriptions = Subscriptions(inputs, NIC_VALUE.name)
        subscriptions._started = True  # already-running fake DDS; never .start()
        recorder = NS(notice='', stopped=threading.Event(), start=lambda: None, close=lambda: None)
        task = asyncio.create_task(run(creds, NIC_VALUE, inputs, subscriptions, ready=True,
            check_nic=lambda: nic_ok[0], status=status, stop=stop, client_factory=FakeClient,
            connect=sdk, sink_factory=sink_factory, media_factory=media_factory,
            depth_source=depth_source,
            recorder_factory=lambda *args, **kwargs: recorder))
        try:
            await until(lambda: 'client' in seen and inputs.feedback.sample() is not None, task)
            client = seen['client']
            client._emit(client.session.receive(dict(t='field_approval', expires_at=time.time()+60)))
            await until(entered.is_set, task)
            before_pings, before_queries = seen['pings'], len(queries)
            # Longer than the unchanged MAC/feedback freshness limit.
            await asyncio.sleep(.25)
            assert client.session.connected and not task.done()
            assert seen['pings'] > before_pings
            if zero:
                assert not outputs
                assert inputs.mac_identity.valid() and len(queries) > before_queries
            if change == 'mac': current[0] = '02:00:00:00:00:12'
            elif change == 'serial': sn[0] = (9, 9)
            elif change == 'nic': nic_ok[0] = False
            elif change == 'disconnect': client._emit(client.session.disconnect())
            elif change == 'revoke': client.sink.revoke()
            elif change == 'expiry': client.sink.deadline = float('-inf')
            if change:
                await asyncio.sleep(.15)
            release.set()
            await until(finished.is_set, task)
            if change:
                await asyncio.sleep(.1)
                assert not outputs and client.sink.active is None
                # View media never install output; they stop only with the
                # connection or body evidence, not with the approval.
                assert len(media) == 1
                if change == 'disconnect':
                    assert media[0].closed and not media[0].enabled()
                elif change in ('mac', 'serial', 'nic'):
                    assert not media[0].enabled()
                else:
                    assert media[0].enabled() and not media[0].closed
                # 12/06 08:10 연결 끊김 (disconnect) 은 잠그지 않음: 0 · 조종권 회수만. 승인 · 몸 확인 실패는 예전처럼 잠금
                # 승인 거둠 (revoke) 도 잠그지 않음 (Codex 12/06 4 차 막음 2)
                assert client.session.core.latch is (change not in ('disconnect', 'revoke')) and client.session.lease_id is None
                if change in ('mac', 'serial'): assert inputs.mac_identity.fault
                assert all(not sport_client.calls for sport_client in made)
            else:
                await until(lambda: bool(media), task)
                await asyncio.sleep(.25)
                assert client.sink.active is not None and client.session.connected and not task.done()
                assert len(media) == 1 and media[0].enabled() and not media[0].closed
                if depth:
                    assert depth_source.recording_allowed()
                assert status.snapshot()['connected'] and status.snapshot()['field_approval_expires_at']
                assert not outputs[0].latched and not client.session.core.latch   # 켜짐은 잠그지 않음 (12/06 08:10)
                assert client.session.lease_id is None
                assert inputs.feedback.serial == ('0-0' if zero else creds.robot_serial)
        finally:
            # Explicit shutdown still exercises the unchanged successful STOP.
            for sport_client in made:
                sport_client.result = 0
            release.set()
            stop.set()
            seen['pulse'].cancel()
            await asyncio.wait_for(task, 3)
        assert all(item.closed and not item.enabled() for item in media)
        assert all(args == (0, 0, 0) for obj in made for method, args in obj.calls if method == 'Move')
    asyncio.run(scenario())


@pytest.mark.parametrize('error_type,message,reason', [
    (PermissionError, None, 'connection_failed'),
    (RuntimeError, None, 'connection_failed'),
    (AttributeError, None, 'connection_failed'),
    (ImportError, None, 'connection_failed'),
    (type('untrusted_private_type', (Exception,), {}), None, 'connection_failed'),
    (RuntimeError, 'motion output failed', 'motion_output_failed'),
    (RuntimeError, 'emergency SDK output failed', 'emergency_sdk_output_failed'),
])
def test_serve_diagnostic_is_one_fixed_line_without_exception_values(error_type, message, reason, monkeypatch, capsys):
    from foothold_agent.setup import __main__ as setup
    private = '192.0.2.123 02:00:00:00:00:99 fake-private-token 7654-3210'
    async def fail(*_args):
        try:
            raise ValueError(private)
        except ValueError as cause:
            raise error_type(message or private) from cause
    monkeypatch.setattr(setup, 'connect', fail)
    monkeypatch.setattr(setup, 'install_stop_handlers', lambda _: lambda: None)
    async def scenario():
        stop = asyncio.Event()
        stop.set()
        status = Status()
        assert not await setup.serve(NS(), status, stop=stop)
        assert not status.snapshot()['connected']
        assert private not in str(status.snapshot())
    asyncio.run(scenario())
    output = capsys.readouterr().err
    name = 'Exception' if error_type.__name__ == 'untrusted_private_type' else error_type.__name__
    assert output.splitlines()[0] == f'SETUP_FAILURE type={name} reason={reason} cause_type=ValueError'
    assert len(output.splitlines()) == 2
    for value in private.split() + ['Traceback', 'untrusted_private_type']:
        assert value not in output


@pytest.mark.parametrize('private_type', [False, True])
def test_serve_reports_first_explicit_cause_without_manual_stand_hint(private_type, monkeypatch, capsys):
    from foothold_agent.setup import __main__ as setup
    from foothold_agent.go2_direct.sink import OutputError
    from foothold_agent.link.client import LocalPortError
    cause_type = type('private_serial_in_type', (Exception,), {}) if private_type else TimeoutError
    async def fail(*_args):
        try:
            try:
                raise cause_type('private SDK message')
            except Exception as error:
                raise OutputError('normal SDK output failed') from error
        except OutputError as error:
            raise LocalPortError('motion sink failed') from error
    monkeypatch.setattr(setup, 'connect', fail)
    monkeypatch.setattr(setup, 'install_stop_handlers', lambda _: lambda: None)
    async def scenario():
        stop, status = asyncio.Event(), Status()
        stop.set()
        assert not await setup.serve(NS(), status, stop=stop)
        state = status.snapshot()
        assert not state['connected']
        assert '로봇 정지 명령을 보내지 못했습니다' in state['mode']
        assert '먼저 세워 주세요' not in state['mode']
        assert 'private' not in str(state)
    asyncio.run(scenario())
    output = capsys.readouterr().err
    root_name = 'Exception' if private_type else 'TimeoutError'
    assert output.splitlines()[0] == ('SETUP_FAILURE type=LocalPortError '
        f'reason=motion_sink_failed cause_type={root_name}')
    assert 'private' not in output


def test_setup_gate_preserves_first_worker_fault_behind_closed_adapter():
    from foothold_agent.setup.runtime import Gate
    from foothold_agent.go2_direct.sink import OutputError
    from foothold_agent.link.client import LocalPortError
    original = TimeoutError('private SDK message')
    def closed(_command):
        raise OutputError('adapter closed or failed')
    gate = Gate(NIC_VALUE, '1234-5678', Inputs(), ready=True, nic_matches=lambda: True)
    gate.allowed = lambda: True
    gate.active = NS(apply=closed, sink=NS(error=original))
    client = Client(NS(), gate, credentials().link)
    from foothold_agent.link.session import Effects, MotionCommand
    with pytest.raises(LocalPortError) as caught:
        client._emit(Effects((MotionCommand(),)))
    assert caught.value.__cause__.__cause__ is original


@pytest.fixture
def sport_readers(monkeypatch):
    opened = []

    class Sport(FakeSport):
        def __init__(self):
            super().__init__()
            opened.append(self)

        def SetTimeout(self, timeout):
            assert timeout == .1

        def Init(self):
            pass

    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.go2.sport.sport_client', NS(SportClient=Sport))
    monkeypatch.setattr(socket, 'if_nameindex', lambda: [(7, NIC_VALUE.name)])
    return Sport, opened


def test_reapproval_reuses_two_sport_readers_and_keeps_old_boundaries_revoked(sport_readers):
    _, opened = sport_readers
    gate, session, client, inputs, *_ = rig()
    gate.wall, gate.now = time.time, time.monotonic
    subscriptions = Subscriptions(inputs, NIC_VALUE.name)
    subscriptions._started = True

    def activate(sequence):
        inputs.lowstate(low(sequence))
        inputs.sportmodestate(sport(sequence))
        client._emit(session.receive(dict(t='field_approval', expires_at=time.time()+60+sequence)))
        gate.activate(subscriptions, sink_factory=OfflineSink)
        sink = gate.active.sink
        assert not sink.latched and session.lease_id is None # 출력기는 잠그지 않고 뜬다 (12/06 08:10)
        return sink.client, sink.emergency_client

    old = activate(2)
    assert not session.core.latch   # 켜짐 · 첫 승인은 잠그지 않음 (12/06 08:10). 아래 gate.revoke() (approval_revoked) 는 예전처럼 Core 를 잠금
    try:
        gate.revoke()
        current = activate(3)
        assert len(opened) == 2 and opened[0] is not opened[1]
        for previous, new, transport in zip(old, current, opened):
            assert previous is not new
            assert previous.client is new.client is transport
            before = len(transport.calls)
            with pytest.raises(PermissionError):
                previous.Move(.1, 0, 0)
            assert len(transport.calls) == before
        assert old[1].StopMove() == 0
        assert opened[1].calls[-1] == ('StopMove', ())
    finally:
        gate.revoke()


def test_partial_sport_initialization_retries_same_reader_only_for_same_participant(sport_readers, monkeypatch):
    from foothold_agent.go2_direct.approval import Approval

    fake_sport, opened = sport_readers
    attempts = []

    def initialize(client):
        attempts.append(client)
        if len(attempts) == 2:
            raise RuntimeError('second reader initialization failed')

    monkeypatch.setattr(fake_sport, 'Init', initialize)
    subscriptions = Subscriptions(Inputs(), NIC_VALUE.name)
    subscriptions._started = True
    approval = Approval(NIC_VALUE.name, SERIAL, time.time()+60)
    with pytest.raises(RuntimeError, match='second reader initialization failed'):
        connect_approved(approval, SERIAL, subscriptions)
    with pytest.raises(PermissionError):
        connect_approved(approval, 'other', subscriptions)
    pair = connect_approved(approval, SERIAL, subscriptions)
    assert [boundary.client for boundary in pair] == opened
    assert attempts == [opened[0], opened[1], opened[1]]

    other = Subscriptions(Inputs(), NIC_VALUE.name)
    other._started = True
    next_pair = connect_approved(approval, SERIAL, other)
    assert len(opened) == 4 and [boundary.client for boundary in next_pair] == opened[2:]


def test_view_media_follows_connection_session_not_field_approval(monkeypatch):
    """rgb · lidar 보기 매체는 현장 승인 없이 연결 세션에 묶여 흐르고, 운동 길은 승인 없이 열리지 않는다."""
    inputs = Inputs()

    async def scenario():
        stop, seen, sequence = asyncio.Event(), dict(up=True), [0]
        media, sdk_calls, recorded = [], [], []

        def pulse():
            sequence[0] += 1
            inputs.lowstate(low(sequence[0]))
            inputs.sportmodestate(sport(sequence[0]))
            seen['pulse'] = asyncio.get_running_loop().call_later(.01, pulse)

        class FakeClient(Client):
            async def run(self):
                seen['client'] = self
                self._emit(self.session.connect())
                while not stop.is_set():
                    if seen['up']:
                        self._emit(self.session.receive(dict(t='ping', seq=sequence[0])))
                    await asyncio.sleep(.02)

        def connect(*args):
            sdk_calls.append(args)
            return FakeSport(), FakeSport()

        def media_factory(_credentials, approval, subscriptions, shared, enabled):
            item = NS(enabled=enabled, closed=False, recorder=shared, approval=approval)
            media.append(item)
            class Publisher:
                source = NS(close=lambda: setattr(item, 'closed', True))
                async def run(self):
                    await stop.wait()
            return Publisher()

        recorder = NS(notice='', stopped=threading.Event(), start=lambda: recorded.append('start'),
                      rgb=lambda data: recorded.append(('rgb', data)),
                      lidar=lambda raw: recorded.append(('lidar', raw)), close=lambda: None)
        pulse()
        task = asyncio.create_task(run(credentials(), NIC_VALUE, inputs, object(), ready=True,
            check_nic=lambda: True, status=Status(), stop=stop, client_factory=FakeClient,
            connect=connect, sink_factory=OfflineSink, media_factory=media_factory,
            recorder_factory=lambda *args, **kwargs: recorder))
        try:
            # 1. 승인 없음: 보기 매체는 시작하고, 운동 SDK · 출력 · 승인은 그대로 닫혀 있다.
            await until(lambda: 'client' in seen and bool(media), task)
            client = seen['client']
            gate = client.sink
            await asyncio.sleep(.1)
            assert len(media) == 1 and media[0].enabled() and not media[0].closed
            assert media[0].approval.robot_serial == SERIAL and media[0].approval.nic == NIC_VALUE.name
            assert not sdk_calls and gate.active is None and gate.pending is None and not gate.allowed()
            assert not client.session.core.latch and client.session.lease_id is None # 켜짐 · 첫 승인 · 연결 바뀜은 잠그지 않음 (12/06 08:10)
            assert gate.last_expiry == float('-inf')  # 보기 매체가 승인 값을 만들지 않는다
            # 디스크 기록은 지금처럼 승인 동안만.
            media[0].recorder.start(); media[0].recorder.rgb(b'view'); media[0].recorder.lidar(('raw',))
            assert recorded == []
            # 2. 승인이 켜져도 보기 매체는 같은 발행기로 이어진다.
            client._emit(client.session.receive(dict(t='field_approval', expires_at=time.time()+60)))
            await until(lambda: gate.active is not None, task)
            assert len(sdk_calls) == 1
            assert len(media) == 1 and media[0].enabled() and not media[0].closed
            media[0].recorder.rgb(b'approved')
            assert ('rgb', b'approved') in recorded
            # 3. 승인이 꺼져도 끊기지 않는다.
            gate.revoke()
            await until(lambda: gate.active is None, task)
            await asyncio.sleep(.06)
            assert len(media) == 1 and media[0].enabled() and not media[0].closed
            recorded.clear()
            media[0].recorder.rgb(b'revoked')
            assert recorded == []
            # 4. 다시 켜도 같은 발행기.
            client._emit(client.session.receive(dict(t='field_approval', expires_at=time.time()+90)))
            await until(lambda: gate.active is not None, task)
            assert len(media) == 1 and media[0].enabled() and not media[0].closed
            # 5. 연결이 끊기면 보기 매체도 닫히고 운동 승인도 풀린다.
            seen['up'] = False
            client._emit(client.session.disconnect())
            await until(lambda: media[0].closed, task)
            assert not media[0].enabled() and gate.active is None
            # 6. 새 연결 세션에서 깨끗이 다시 붙는다. 운동은 새 승인 없이는 닫힌 채.
            calls = len(sdk_calls)
            seen['up'] = True
            client._emit(client.session.connect())
            await until(lambda: len(media) == 2, task)
            await asyncio.sleep(.1)
            assert media[1].enabled() and not media[1].closed and not media[0].enabled()
            assert len(sdk_calls) == calls and gate.active is None and not gate.allowed()
        finally:
            stop.set()
            seen['pulse'].cancel()
            await asyncio.wait_for(task, 3)
        assert media[-1].closed

    asyncio.run(scenario())


def test_view_media_wait_for_verified_nic():
    """첫 NIC 확인이 끝나기 전 · 실패한 동안에는 보기 매체를 켜지 않는다 (Codex P2)."""
    inputs = Inputs()
    entered, release, answer = threading.Event(), threading.Event(), [False]

    def check_nic():
        entered.set()
        release.wait(2)
        return answer[0]

    async def scenario():
        stop, seen, sequence, media = asyncio.Event(), {}, [0], []

        def pulse():
            sequence[0] += 1
            inputs.lowstate(low(sequence[0]))
            inputs.sportmodestate(sport(sequence[0]))
            seen['pulse'] = asyncio.get_running_loop().call_later(.01, pulse)

        class FakeClient(Client):
            async def run(self):
                seen['client'] = self
                self._emit(self.session.connect())
                while not stop.is_set():
                    self._emit(self.session.receive(dict(t='ping', seq=sequence[0])))
                    await asyncio.sleep(.02)

        def media_factory(_credentials, approval, subscriptions, shared, enabled):
            item = NS(enabled=enabled)
            media.append(item)
            class Publisher:
                source = NS(close=lambda: None)
                async def run(self):
                    await stop.wait()
            return Publisher()

        recorder = NS(notice='', stopped=threading.Event(), start=lambda: None, close=lambda: None)
        pulse()
        task = asyncio.create_task(run(credentials(), NIC_VALUE, inputs, object(), ready=True,
            check_nic=check_nic, status=Status(), stop=stop, client_factory=FakeClient,
            connect=lambda *args: (FakeSport(), FakeSport()), sink_factory=OfflineSink,
            media_factory=media_factory, recorder_factory=lambda *args, **kwargs: recorder))
        try:
            await until(lambda: 'client' in seen and seen['client'].session.connected and entered.is_set(), task)
            await asyncio.sleep(.1)    # 첫 확인이 아직 끝나지 않음
            assert not media
            release.set()              # 늦게 돌아온 확인이 실패
            await asyncio.sleep(.15)
            assert not media
            answer[0] = True           # 맞는 NIC 확인 뒤에만
            await until(lambda: bool(media), task)
            assert media[0].enabled()
            answer[0] = False
            await until(lambda: not media[0].enabled(), task)
        finally:
            release.set()
            stop.set()
            seen['pulse'].cancel()
            await asyncio.wait_for(task, 3)

    asyncio.run(scenario())

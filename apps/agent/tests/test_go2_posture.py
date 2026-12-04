"""No SDK imports, DDS or robot access: measured posture and real output boundary."""
import asyncio
import threading
import time
from types import SimpleNamespace as NS
import pytest

from foothold_agent.go2_direct.approval import Approval
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.sdk import SportBoundary
from foothold_agent.go2_direct.server import DriveSession, ServerSink
from foothold_agent.go2_direct.sink import Go2Sink, OutputError, ZERO
from foothold_agent.link.client import Client, Settings
from test_go2_direct import Clock, FakeSport, command
from test_go2_feedback import low, sport
from test_setup_pairing import rig as gate_rig, OfflineSink, SERIAL


class Sport(FakeSport):
    posture_code = 0

    def StandUp(self):
        self.calls.append(('StandUp', ()))
        return self.posture_code

    def BalanceStand(self):
        self.calls.append(('BalanceStand', ()))
        return self.posture_code

    def StandDown(self):
        self.calls.append(('StandDown', ()))
        return self.posture_code


def rig(mode=5, auto=True):
    clock, normal, emergency = Clock(), Sport(), Sport()
    feedback = Feedback(SERIAL, now=clock)
    sink = Go2Sink(normal, emergency, now=clock, offline_test_mode=True)
    feedback.sink = sink
    session = DriveSession(feedback, now=clock)
    if not auto:
        # 켜질 때 잠금의 자동 풀기 (팀장 12/04 02:42) 를 막아 「조종 시작」 전 잠금을 앞 조건으로 쓰는 시험용
        session.auto_unlock_blocked = lambda: True
    client = Client(session, ServerSink(sink, session), Settings('ws://127.0.0.1/ws', 'fake-token'))
    client._emit(session.connect())
    count = 0

    def measured(mode=mode, **values):
        nonlocal count
        count += 1
        feedback.lowstate(low(count))
        feedback.sportmodestate(sport(count, mode=mode, **values))
        return feedback.consume(client)

    def frame(t, **values):
        client._emit(session.receive(dict(t=t, **values)))

    measured()
    frame('lease', lease_id='fake-lease', holder_type='USER')
    measured()
    sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    return clock, sink, normal, emergency, session, client, measured, frame


def request(frame, action='stand_up', request_id='request'):
    frame('posture', request_id=request_id, lease_id='fake-lease', action=action)


def test_real_sport_boundaries_renew_past_thirty_minutes_and_revoke():
    gate, session, client, inputs, wall, clock, _, _, _ = gate_rig()
    made = []

    def connect(approval, *_):
        pair = tuple(SportBoundary(Sport(), approval, now=clock, wall=wall) for _ in range(2))
        made.extend(pair)
        return pair

    session.receive(dict(t='field_approval', expires_at=wall()+1800))
    gate.activate(object(), connect=connect, sink_factory=OfflineSink)
    active, epoch = gate.active, gate.epoch
    for _ in range(62):
        wall.value += 60; clock.value += 60
        inputs.lowstate(low()); inputs.sportmodestate(sport())
        session.receive(dict(t='field_approval', expires_at=wall()+1800))
        assert gate.allowed() and gate.active is active and gate.epoch == epoch
        for boundary in made:
            assert boundary.Move(1.5, 0., 0.) == 0
    assert clock() > 3600 and len(made) == 2
    gate.revoke()
    for boundary in made:
        with pytest.raises(PermissionError):
            boundary.Move(1.5, 0., 0.)
        with pytest.raises(PermissionError):
            boundary.StandUp()
        assert boundary.StopMove() == 0


def test_boundary_identity_and_expiry_apply_to_posture_too():
    clock = Clock()
    boundary = SportBoundary(Sport(), Approval('fake-nic', SERIAL, 1100), now=clock, wall=clock)
    with pytest.raises(PermissionError):
        boundary.renew(Approval('other-nic', SERIAL, 1200), deadline=1200)
    clock.value = 1100
    for call in (lambda: boundary.Move(1., 0., 0.), boundary.StandUp, boundary.StandDown, boundary.BalanceStand):
        with pytest.raises(PermissionError): call()
    assert boundary.Move(*ZERO) == boundary.StopMove() == 0


@pytest.mark.parametrize('mode,height,state', [(5,.1,'LYING'), (0,.3,'STANDING'),
    (1,.3,'STANDING'), (3,.3,'STANDING'), (8,.15,'TRANSITIONING'),
    (7,.1,'UNKNOWN'), (6,.3,'UNKNOWN'), (42,.3,'UNKNOWN'), (0,.17,'UNKNOWN')])
def test_documented_modes_and_freshness(mode, height, state):
    clock, sink, _, _, session, _, measured, _ = rig()
    measured(mode, body_height=height)
    assert session._state()['posture'] == dict(state=state, mode=mode)
    clock.value += .201
    assert session._state()['posture'] == dict(state='UNKNOWN', mode=None)


def test_stationary_lying_keeps_session_stop_confirmation_without_sport_output():
    _, sink, normal, emergency, session, _, measured, frame = rig()
    normal.result = emergency.result = 42
    frame('stop', stop_ref=25)
    measured()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.])
    sink.drain(); sink.emergency_stop()
    measured()
    assert session.connected and session.lease_confirmed and sink.error is None
    assert session._state()['stop_ref'] == 25
    assert session.core.intent == sink.pending == ZERO
    assert normal.calls == emergency.calls == []


def test_standing_stop_rejection_remains_fatal():
    _, sink, normal, emergency, _, _, _, frame = rig(0)
    normal.result = emergency.result = 42
    frame('stop', stop_ref=25)
    with pytest.raises(OutputError): sink.drain()
    assert sink.error is not None
    assert normal.calls[:2] == [('Move', ZERO), ('StopMove', ())]


def test_standing_stop_sends_move_zero_after_action_in_sport_like_state():
    # 11/26 실기 (Sport 모드): 순정 동작 뒤 남은 _posture_stop_only 로 StopMove 만 나가 로봇이 계속 걸었다.
    _, sink, normal, emergency, _, _, measured, frame = rig(0)
    sink._posture_stop_only = True   # 끝난 순정 동작이 남긴 값 (잠금 해제 전)
    measured(0, error_code=100, velocity=(.4, 0., 0.))   # 서서 걷는 중 · 0 이 아닌 운동 상태
    frame('stop', stop_ref=30)
    sink.drain(); sink.emergency_stop()
    for client in (normal, emergency):
        assert client.calls[:2] == [('Move', ZERO), ('StopMove', ())]


def test_stand_up_waits_for_measurements_then_balance_then_fresh_confirmation():
    _, sink, normal, _, session, _, measured, frame = rig()
    request(frame)
    assert sink.posture_result['status'] == 'RUNNING'
    sink.drain()
    assert ('StandUp', ()) in normal.calls
    measured(8); sink.drain()
    assert ('BalanceStand', ()) not in normal.calls
    measured(0); sink.drain()
    assert normal.calls[-1] == ('BalanceStand', ())
    sink.drain()
    assert sink.posture_result['status'] == 'RUNNING'
    measured(1); sink.drain()
    assert sink.posture_result['status'] == 'SUCCEEDED'
    assert session.core.latch and sink.latched
    assert not any(name == 'Move' and velocity != ZERO for name, velocity in normal.calls)


def test_posture_result_log_line_factory(caplog):
    # 순정 길도 결과마다 한 줄 (거절 포함): 다음 실기 기록 (~/foothold-robot-run.log) 에서 까닭을 본다.
    _, sink, normal, _, _, _, measured, frame = rig()
    with caplog.at_level('WARNING', logger='foothold_agent.go2_direct.sink'):
        measured(0)
        request(frame, request_id='wrong')
        measured(5)
        request(frame, request_id='ok')
        sink.drain()
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_POSTURE_RESULT')]
    assert lines == ['GO2_POSTURE_RESULT request_id=wrong action=stand_up status=REJECTED code=WRONG_POSTURE',
                     'GO2_POSTURE_RESULT request_id=ok action=stand_up status=RUNNING code=STARTED']
    assert ('StandUp', ()) in normal.calls


def test_stand_down_stops_before_lowering_and_requires_measured_lying():
    _, sink, normal, _, session, _, measured, frame = rig(0)
    request(frame, 'stand_down')
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    assert session.core.latch and sink.latched
    sink.drain()
    index = normal.calls.index(('StandDown', ()))
    assert normal.calls[index-1] == ('StopMove', ())
    assert sink.posture_result['status'] == 'RUNNING'
    measured(5, body_height=.1); sink.drain()
    assert sink.posture_result == dict(request_id='request', action='stand_down',
        status='SUCCEEDED', code='CONFIRMED', sdk_code=0)


def test_stand_down_prestop_rejection_keeps_code_and_faults_standing_output():
    _, sink, normal, _, _, _, measured, frame = rig(0)
    count = 0
    def stop():
        nonlocal count
        count += 1
        normal.calls.append(('StopMove', ()))
        return 43 if count == 2 else 0
    normal.StopMove = stop
    request(frame, 'stand_down')
    measured(0)  # fresh evidence for the STOP generation created by request
    with pytest.raises(OutputError): sink.drain()
    assert sink.posture_result['status'] == 'FAILED'
    assert sink.posture_result['sdk_code'] == 43
    assert sink.error is not None and ('StandDown', ()) not in normal.calls


@pytest.mark.parametrize('condition,code', [('lease','NOT_AUTHORIZED'), ('gate','NOT_AUTHORIZED'),
    ('input','MOVING'), ('ramp','MOVING'), ('measured','MOVING'), ('posture','WRONG_POSTURE')])
def test_posture_conditions(condition, code):
    _, sink, normal, _, session, _, measured, frame = rig()
    if condition == 'lease': session.lease_confirmed = False
    if condition == 'gate': session.posture_gate = lambda: False
    if condition == 'input': session.core.intent = (1.5, 0., 0.)
    if condition == 'ramp': sink._ramp_velocity = (.1, 0., 0.)
    if condition == 'measured': measured(5, velocity=(.1, 0., 0.))
    if condition == 'posture': measured(0)
    # Preserve intent until receive's normal _advance validates it: direct sink
    # test for ramp/measurement; session's nonzero output is separately covered.
    if condition == 'input':
        session.core.out = (.1, 0., 0.)
        sink.pending = (.1, 0., 0.)
    request(frame)
    assert sink.posture_result['status'] == 'REJECTED'
    assert sink.posture_result['code'] == code
    sink.drain()
    assert not any(name in ('StandUp', 'StandDown', 'BalanceStand') for name, _ in normal.calls)


def test_duplicate_is_rejected_and_stop_cancels_remaining_stages_only_stopmove():
    _, sink, normal, emergency, _, _, measured, frame = rig()
    request(frame)
    sink.drain()
    request(frame, request_id='duplicate')
    assert sink.posture_result['code'] == 'BUSY'
    frame('stop', stop_ref=20)
    sink.check_watchdog()
    # 받아들인 StandUp 뒤라도 엎드린 채 가만한 표본에는 StopMove 를 내지 않는다 (Codex 12/04 7 차 3).
    # 몸이 일어서기 시작한 표본이 오면 빚진 정지가 나간다.
    assert emergency.calls == []
    measured(1, body_height=.20); sink.check_watchdog(); sink.drain()
    assert ('StopMove', ()) in emergency.calls
    assert sink.posture_result['code'] == 'STOPPED'
    assert ('BalanceStand', ()) not in normal.calls
    assert not any(name == 'Damp' for name, _ in normal.calls+emergency.calls)


def test_stop_during_blocked_posture_rpc_uses_independent_stopmove_lane():
    _, sink, normal, emergency, _, _, measured, frame = rig()
    entered, release = threading.Event(), threading.Event()
    def stand_up():
        normal.calls.append(('StandUp', ()))
        entered.set()
        assert release.wait(1)
        return 0
    normal.StandUp = stand_up
    request(frame)
    worker = threading.Thread(target=sink.drain)
    worker.start()
    try:
        assert entered.wait(1)
        before = time.monotonic()
        frame('stop', stop_ref=20)
        sink.check_watchdog()
        assert time.monotonic()-before < .1
        assert emergency.calls == []   # 엎드린 채 가만한 표본: StandUp 이 SDK 안에 있어도 StopMove 없음 (7 차 3)
        assert sink.posture_result['code'] == 'STOPPED'
    finally:
        release.set(); worker.join(1)
    assert not worker.is_alive() and ('BalanceStand', ()) not in normal.calls
    measured(1, body_height=.20); sink.check_watchdog(); sink.drain()
    assert ('StopMove', ()) in emergency.calls   # 일어서는 표본에서 빚진 정지


def test_watchdog_cancels_posture_without_releasing_joint_forces():
    clock, sink, _, emergency, _, _, _, frame = rig()
    request(frame)
    sink.drain()
    clock.value += .301
    sink.check_watchdog()
    assert sink.posture_result['code'] == 'WATCHDOG'
    # Stale posture cannot excuse a rejected StopMove; this fake accepts it.
    assert emergency.calls == [('StopMove', ())]


@pytest.mark.parametrize('failure', ['sdk', 'authority', 'timeout'])
def test_posture_failure_reports_without_disconnecting(failure):
    clock, sink, normal, _, session, _, measured, frame = rig()
    request(frame)
    if failure == 'sdk': normal.posture_code = 73
    sink.drain()
    if failure == 'authority': session.lease_confirmed = False
    elif failure == 'timeout':
        clock.value += 16
        measured()
    sink.drain()
    assert sink.posture_result['status'] == 'FAILED'
    if failure == 'sdk': assert sink.posture_result['sdk_code'] == 73
    assert session.connected and sink.error is None


@pytest.mark.parametrize('motion_state', [0, 1004])
def test_lying_approval_keeps_live_workers_transport_camera_and_mapping(motion_state):
    from foothold_agent.setup.runtime import Inputs, run
    from foothold_agent.setup.view import Status
    from test_setup_pairing import credentials, NIC_VALUE
    from test_setup_approval_runtime import until

    async def scenario():
        stop, seen = asyncio.Event(), {}
        inputs, clients = Inputs(), (Sport(), Sport())
        for client in clients: client.result = 42
        counts = dict(media=0, mapping=0)
        sequence = 0

        def pulse():
            nonlocal sequence
            sequence += 1
            inputs.lowstate(low(sequence))
            inputs.sportmodestate(sport(sequence, mode=5, body_height=.1, error_code=motion_state))
            seen['pulse'] = asyncio.get_running_loop().call_later(.01, pulse)

        class FakeClient(Client):
            async def _network(self):
                seen['client'] = self
                self._emit(self.session.connect())
                while not stop.is_set():
                    self._emit(self.session.receive(dict(t='ping')))
                    await asyncio.sleep(.02)

        async def observe(kind, enabled):
            while not stop.is_set():
                if enabled(): counts[kind] += 1
                await asyncio.sleep(.01)

        def mapping(session, *_args, enabled, **_kwargs):
            session.mapping = NS(suspend=lambda: None, close=lambda: None)
            return asyncio.create_task(observe('mapping', enabled))

        def media(*args):
            return NS(source=NS(close=lambda: None), run=lambda: observe('media', args[-1]))

        recorder = NS(notice='', stopped=threading.Event(), start=lambda: None, close=lambda: None)
        pulse()
        task = asyncio.create_task(run(credentials(), NIC_VALUE, inputs, object(), ready=True,
            check_nic=lambda: True, status=Status(), stop=stop, client_factory=FakeClient,
            connect=lambda *_args: clients, mapping_factory=mapping, media_factory=media,
            recorder_factory=lambda *_args, **_kw: recorder))
        try:
            await until(lambda: 'client' in seen and inputs.feedback.sample() is not None, task)
            client = seen['client']
            client._emit(client.session.receive(dict(t='field_approval', expires_at=time.time()+60)))
            await until(lambda: client.sink.active is not None and counts['media'] > 3 and counts['mapping'] > 3, task)
            active = client.sink.active
            client._emit(client.session.receive(dict(t='lease', lease_id='fake-lease', holder_type='USER')))
            client._emit(client.session.receive(dict(t='cmd', lease_id='fake-lease', seq=1, axes=[1.5,0,0])))
            await asyncio.sleep(.15)
            assert client.sink.active is active and client.session.connected
            assert active.sink.error is None and active.sink.pending == ZERO
            assert counts['media'] > 10 and counts['mapping'] > 10
            assert all(sdk_client.calls == [] for sdk_client in clients)
        finally:
            stop.set()
            seen['pulse'].cancel()
            await asyncio.wait_for(task, 3)
    asyncio.run(scenario())


@pytest.mark.parametrize('unlocked', [False, True])
def test_lease_change_during_posture_rpc_never_waits_and_never_stops_lying_body(unlocked):
    # Codex 12/04 7 차 1 · 3: 자세 SDK 호출 중 회수 · 인수는 수신 실을 막지 않는다. 엎드린 채 가만한 표본에는 StopMove
    # 를 내지 않고, 받아들인 StandUp 뒤 몸이 일어서기 시작하면 빚진 정지가 나간다.
    _, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, body_height=.07)
    calls, entered, release = [], threading.Event(), threading.Event()
    stand = normal.StandUp
    def stand_up():
        calls.append('StandUp'); entered.set()
        assert release.wait(2)
        return stand()
    normal.StandUp = stand_up
    emergency_stop, normal_stop = emergency.StopMove, normal.StopMove
    emergency.StopMove = lambda: (calls.append('StopMove'), emergency_stop())[1]
    normal.StopMove = lambda: (calls.append('StopMove'), normal_stop())[1]
    request(frame)
    worker = threading.Thread(target=sink.drain); worker.start()
    try:
        assert entered.wait(2)
        before = time.monotonic()
        frame('lease', lease_id=None)
        frame('stop', cause='lease_transfer')
        frame('lease', lease_id='new-lease', holder_type='USER')
        assert time.monotonic()-before < .1 and session.lease_id == 'new-lease'
        assert sink.posture_result['code'] == 'LEASE_CHANGED'
        sink.check_watchdog()
    finally:
        release.set(); worker.join(2)
    for _ in range(3):
        measured(0, body_height=.07); sink.check_watchdog(); sink.drain()
    assert calls == ['StandUp']
    if unlocked:
        # 새 조종권이 잠금을 푼 뒤에도 빚진 정지는 이동 출력 (Move 0) 으로 대신하지 않는다 (판정 12/04 09:00)
        frame('unlock', lease_id='new-lease', stop_gen=session.core.stop_gen)
        measured(0, body_height=.07); sink.drain()
        assert not sink.latched and calls == ['StandUp']
        normal_move = normal.Move
        normal.Move = lambda *args: (calls.append('Move'), normal_move(*args))[1]
    measured(1, body_height=.20); sink.check_watchdog(); sink.drain()
    assert calls[0] == 'StandUp' and 'StopMove' in calls[1:], calls   # 서 있는 몸의 정지 짝 (Move 0 · StopMove) 은 허용
    assert not sink._posture_stop_owed


def test_handset_activity_cancels_posture_before_any_sdk_call():
    _, sink, normal, emergency, _, _, measured, frame = rig(0)
    measured(0, body_height=.07)
    request(frame)
    from test_go2_remote_priority import packet
    sink.remote.observe(packet(ly=.8), sink.now())
    for _ in range(3):
        sink.drain(); sink.check_watchdog()
    assert sink.posture_result['code'] == 'REMOTE_ACTIVE'
    assert not normal.calls and not emergency.calls


def test_posture_sdk_exception_on_lying_body_sends_no_stopmove():
    # 래퍼가 Unitree 호출 전에 예외 (승인 기한 등): 몸에 닿았는지 모르는 자세는 StopMove 를 빚지지 않는다. 엎드린 채면
    # 쉬는 자세 생략 관문이 정지를 생략한다 (12/03 엎드린 몸 StopMove 뒤 일어섬).
    _, sink, normal, emergency, _, _, measured, frame = rig(0)
    measured(0, body_height=.07)
    def stand_up():
        normal.calls.append(('StandUp', ()))
        raise RuntimeError('approval expired')
    normal.StandUp = stand_up
    request(frame)
    for _ in range(3):
        sink.drain(); measured(0, body_height=.07); sink.check_watchdog()
    assert sink.posture_result['code'] == 'SDK_REJECTED' and not sink._posture_stop_owed
    assert ('StopMove', ()) not in normal.calls and ('StopMove', ()) not in emergency.calls


# Codex 12/04 8 차: 마지막 대조와 SDK 진입은 한 원자 구간 (sdk_entry 관문). 아래는 Codex 재현 (final-call-gap ·
# lying-paths) 을 옮긴 것이다.
def _paused_drain(sink, where, barrier, resume):
    import inspect, sys
    lines, start = inspect.getsourcelines(Go2Sink._posture_step)
    target = start + next(i for i, line in enumerate(lines) if line.strip() == where)

    def trace(frame, event, arg):
        if event == 'line' and frame.f_lineno == target and frame.f_code.co_filename == Go2Sink._posture_step.__code__.co_filename:
            barrier.set()
            assert resume.wait(4)
        return trace
    sys.settrace(trace)
    try:
        sink.drain()
    finally:
        sys.settrace(None)


def _record(normal, emergency):
    calls = []
    for name, client in (('StandUp', normal),):
        original = client.StandUp
        client.StandUp = lambda original=original: (calls.append('StandUp'), original())[1]
    for lane, client in (('normal', normal), ('emergency', emergency)):
        original = client.StopMove
        client.StopMove = lambda original=original, lane=lane: (calls.append('StopMove:' + lane), original())[1]
    return calls


@pytest.mark.parametrize('inject', ['user_stop', 'hand', 'recall'])
def test_cancel_before_the_atomic_check_never_reaches_sdk(inject):
    # Codex final-call-gap: 「result = call()」 줄 (원자 대조 앞) 에서 멈춘 사이 사람 STOP · 손 리모컨 · 회수가 오면 수신 실은
    # 기다리지 않고, 풀린 뒤 원자 대조가 버려 StandUp 0 · 엎드린 몸 StopMove 0.
    from test_go2_remote_priority import packet
    _, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, body_height=.07)
    calls = _record(normal, emergency)
    request(frame)
    barrier, resume = threading.Event(), threading.Event()
    worker = threading.Thread(target=_paused_drain, args=(sink, 'result = call()', barrier, resume))
    worker.start()
    try:
        assert barrier.wait(2)
        before = time.monotonic()
        if inject == 'user_stop':
            frame('stop', cause='user_stop', stop_ref=71)
        elif inject == 'hand':
            sink.remote.observe(packet(ly=.8), sink.now())
        else:
            frame('lease', lease_id=None); frame('stop', cause='lease_transfer')
            frame('lease', lease_id='new-lease', holder_type='USER')
        assert time.monotonic() - before < .1   # 수신 실은 원자 구간 밖 장벽을 기다리지 않는다
    finally:
        resume.set(); worker.join(2)
    assert not worker.is_alive()
    for _ in range(3):
        measured(0, body_height=.07); sink.check_watchdog(); sink.drain()
    assert calls == [], calls


def test_cancel_inside_the_atomic_window_waits_for_sdk_entry():
    # 원자 구간 안 (대조 · 표시 뒤, SDK 함수 앞) 에서 멈추면 회수 적용 (cancel_posture) 은 SDK 함수가 열릴 때까지 기다린다:
    # StandUp 진입이 회수 적용보다 앞서고, 적용 뒤에는 어떤 자세도 진입하지 않는다. 회수 확인 (stop_seen) 은 반환까지 미룬다.
    _, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, body_height=.07)
    calls = _record(normal, emergency)
    order = []
    stand = normal.StandUp
    normal.StandUp = lambda: (order.append('entered'), stand())[1]
    request(frame)
    barrier, resume = threading.Event(), threading.Event()
    worker = threading.Thread(target=_paused_drain, args=(sink, 'return self._enter_sdk(raw)', barrier, resume))
    worker.start()
    try:
        assert barrier.wait(2)
        assert sink.posture_in_sdk and sink.sdk_entry.locked()
        def change():
            frame('lease', lease_id=None); frame('stop', cause='lease_transfer')
            order.append('cancel_applied')
        changer = threading.Thread(target=change); changer.start()
        changer.join(.1)
        assert changer.is_alive() and order == []   # 진입 순간까지 기다림
    finally:
        resume.set(); worker.join(2)
    changer.join(2)
    assert not changer.is_alive() and order == ['entered', 'cancel_applied']
    assert not sink.sdk_entry.locked() and not sink.posture_in_sdk
    assert calls == ['StandUp']


@pytest.mark.parametrize('velocity', [0., .3], ids=['still', 'moving'])
def test_lying_body_gets_no_stopmove_on_any_lane(velocity):
    # Codex lying-paths 1: 엎드린 몸 (mode 0 · 0.07 m) 은 움직임 표본이어도 사람 STOP 에 StopMove 0
    _, sink, normal, emergency, _, _, measured, frame = rig(0)
    calls = _record(normal, emergency)
    measured(0, body_height=.07, velocity=(velocity, 0., 0.))
    assert sink._posture_sample()['state'] == 'LYING'
    frame('stop', cause='user_stop', stop_ref=71)
    sink.check_watchdog(); sink.drain()
    assert calls == [], calls


def test_fresh_lying_sample_before_standdown_prestop_sends_no_stopmove():
    # Codex lying-paths 2: 서 있을 때 고른 StandDown 의 앞 정지 직전에 엎드림 표본이 오면 StopMove 0 · StandDown 0
    _, sink, normal, emergency, _, _, measured, frame = rig(1)
    measured(1, body_height=.30)
    calls = _record(normal, emergency)
    request(frame, 'stand_down')
    barrier, resume = threading.Event(), threading.Event()
    worker = threading.Thread(target=_paused_drain,
                              args=(sink, "code = self._call(self.client, 'StopMove')", barrier, resume))
    worker.start()
    try:
        assert barrier.wait(2)
        before = list(calls)   # 서 있을 때 이미 나간 정지 (자세 요청 잠금) 는 서 있는 몸이라 허용
        calls.clear()
        measured(0, body_height=.07)
        assert sink._posture_sample()['state'] == 'LYING'
    finally:
        resume.set(); worker.join(2)
    print(f'before barrier (standing): {before}', flush=True)
    assert not [c for c in calls if c.startswith('StopMove')], calls
    assert ('StandDown', ()) not in normal.calls


@pytest.mark.parametrize('lane', ['prestop', 'normal', 'emergency'])
def test_lying_sample_cannot_slip_between_stopmove_check_and_sdk_entry(lane):
    # Codex 12/04 10 차 가: StopMove 의 엎드림 대조와 SDK 진입은 표본 수신 잠금 안 한 원자 구간. 그 사이 장벽에서 엎드림
    # 표본을 쓰려는 실은 진입 순간까지 기다리고, 저장된 뒤에는 StopMove 가 없다.
    import inspect, sys
    from concurrent.futures import ThreadPoolExecutor
    _, sink, normal, emergency, _, _, measured, frame = rig(1)
    measured(1, body_height=.30)
    order = []
    for client in (normal, emergency):
        inner = client.StopMove
        client.StopMove = lambda inner=inner: (order.append('StopMove'), inner())[1]
    if lane == 'prestop':
        request(frame, 'stand_down'); operation = sink.drain
    else:
        frame('stop', cause='user_stop', stop_ref=71)
        operation = sink.drain if lane == 'normal' else sink.check_watchdog
    lines, start = inspect.getsourcelines(Go2Sink._call)
    line = start + next(i for i, s in enumerate(lines) if s.strip() == 'started = time.monotonic()')
    paused, resume = threading.Event(), threading.Event()

    def run():
        def trace(f, event, arg):
            if event == 'line' and f.f_code is Go2Sink._call.__code__ and f.f_lineno == line and f.f_locals['method'] == 'StopMove':
                paused.set(); assert resume.wait(3)
            return trace
        sys.settrace(trace)
        try:
            operation()
        finally:
            sys.settrace(None)

    def write():
        measured(0, body_height=.07); order.append('lying_stored')
    with ThreadPoolExecutor(2) as pool:
        worker = pool.submit(run)
        assert paused.wait(3)
        writer = pool.submit(write)
        time.sleep(.1)
        assert not writer.done()
        resume.set(); worker.result(3); writer.result(3)
    sink.check_watchdog(); sink.drain()
    assert order[0] == 'StopMove' and 'StopMove' not in order[order.index('lying_stored'):], order


@pytest.mark.parametrize('start', [False, True], ids=['stock', 'start'])
def test_stopmove_sample_lock_is_never_reacquired_on_one_thread(monkeypatch, start):
    # Codex 12/04 11 차 가: 순정 정지 길을 고른 뒤 START 로 바뀌어도 표본 잠금을 같은 실에서 다시 잡지 않는다 (교착 감시)
    from foothold_agent.go2_direct import sink as sink_module
    _, sink, normal, emergency, _, _, measured, frame = rig(1)
    measured(1, body_height=.30)
    feedback = sink.posture_feedback.__self__
    inner = feedback._lock

    class Guard:
        owner = None
        def __enter__(self):
            assert self.owner != threading.get_ident(), 'Feedback._lock re-acquired on the same thread'
            inner.acquire(); self.owner = threading.get_ident()
        def __exit__(self, *a):
            self.owner = None; inner.release()
    feedback._lock = Guard()
    if start:
        monkeypatch.setattr(sink_module, 'start_active', lambda: True)
        sink.runner = NS(status=lambda: dict(phase='policy'))
    lock, sample = sink._hold_sample_lock()
    assert lock is feedback._lock and sample['state'] in ('STANDING', 'UNKNOWN', 'TRANSITIONING')
    lock.__exit__(None, None, None)
    for client in (normal, emergency):
        sink._call(client, 'StopMove')   # 두 길 모두 끝까지 (교착 없이) 돈다
